const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('../json-db');
const { getUserState } = require('../../utils/network');
const { getServerTimeSec } = require('../../utils/utils');
const { roleName, tsMs } = require('./model');
const FOOD_COIN = 1034;
const WEEK = 7 * 86400_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const skipped = (detail: string) => ({ changed: false, detail });
const priceKey = (role: number, cfg: number, tier: number) => `price:${role}:${cfg}:${tier}:`;

// Only local calls can attach this policy. Manual panel requests use their original contract.
export const AUTO_STAFF = Symbol('restaurant.auto.staff');

export function employmentId(value: unknown): string {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
    const str = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(str) && BigInt(str) <= 9223372036854775807n ? str : '';
}

function history() {
    const gid = employmentId(getUserState().gid);
    if (!gid) throw Error('餐厅账号未确认');
    const file = getDataFile(`restaurant-staff-${gid}.json`);
    const data: Record<string, number> = readJsonFileStrict(file, () => {
        const legacy = readJsonFileStrict(getDataFile('restaurant-staff'), () => ({}));
        // 继承旧冷却记录，但不能把其他账号的手动雇佣报价视为当前账号已授权。
        if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) throw Error('餐厅雇佣记录无效，请核对');
        return Object.fromEntries(Object.entries(legacy).filter(([key]) => !key.startsWith('price:')));
    });
    if (!data || Array.isArray(data) || typeof data !== 'object' || !Object.values(data).every(positive))
        throw Error('餐厅雇佣记录无效，请核对');
    const now = getServerTimeSec() * 1000;
    for (const [key, expires] of Object.entries(data)) {
        if (expires <= now || expires > now + WEEK) delete data[key];
    }
    return { gid, data, save: () => writeJsonFileAtomic(file, data) };
}

function matchingEmployee(target: any, reply: any) {
    if (target.source !== 1 || target.target_id || reply?.results?.length !== 1) return;
    const [result] = reply.results;
    const staff = result.staff;
    if (Number(result.code) !== 0 || Number(result.source) !== 1 || !employmentId(staff?.staff_id) ||
        Number(staff.cfg_id) !== target.cfg_id || Number(staff.job) !== target.job ||
        (staff.profile?.source != null && Number(staff.profile.source) !== 1)) return;
    const end = tsMs(staff.end_at);
    if (positive(end) && end > getServerTimeSec() * 1000) return end;
}

// Candidate quotes have no currency field. Only a matching, recent manual receipt can qualify a paid tier.
export function recordManualHire(target: any, reply: any): void {
    if (!matchingEmployee(target, reply)) return;
    const { data, save } = history();
    const prefix = priceKey(target.job, target.cfg_id, target.tier_id);
    for (const key of Object.keys(data)) if (key.startsWith(prefix)) delete data[key];
    const amount = Number(reply.total_cost?.count);
    if (Number(reply.total_cost?.id) === FOOD_COIN && positive(amount))
        data[prefix + amount] = getServerTimeSec() * 1000 + WEEK;
    save();
}

function vacancy(staffs: any[], capacity: number, quotas: any[], role: number) {
    if (!positive(capacity) || !Array.isArray(staffs) || staffs.length >= capacity || !Array.isArray(quotas)) return false;
    const rows = quotas.filter(q => Number(q.job ?? q.role) === role);
    if (rows.length !== 1 || !positive(Number(rows[0].max))) return false;
    const count = Number(rows[0].count);
    return count === staffs.filter(s => Number(s.job ?? s.role) === role).length && count < Number(rows[0].max);
}

// Re-read raw candidates: the public DTO maps absent wages to 0 and can infer an NPC source.
export async function verifyOffer(target: any, policy: any, rpc: any) {
    const employer = (await rpc('employOverview'))?.employer_state;
    if (!vacancy(employer?.staffs, Number(employer?.max_staffs), employer?.quotas, target.job) ||
        employer.staffs.some((s: any) => Number(s.cfg_id) === target.cfg_id)) throw Error('员工名额已变化');
    const candidates = (await rpc('candidates'))?.candidates || [];
    const matches = candidates.filter((c: any) => Number(c.cfg_id) === target.cfg_id &&
        Number(c.target?.source) === 1 && String(c.target?.gid ?? '0') === '0' && !c.shop && !c.employer_shop &&
        Number(c.working_job) === target.job && Number(c.state) === 1);
    const costs = matches[0]?.hire_costs?.filter((t: any) => Number(t.tier_id) === target.tier_id) || [];
    if (matches.length !== 1 || costs.length !== 1 || !Object.hasOwn(costs[0], 'wage') ||
        String(costs[0].wage) !== String(policy.wage) || Number(costs[0].hire_sec) !== policy.seconds ||
        employmentId(getUserState().gid) !== policy.gid) throw Error('员工报价或候选已变化');
}

export function confirmHire(target: any, reply: any, policy: any) {
    const end = matchingEmployee(target, reply);
    if (!end) throw Object.assign(Error('自动雇佣结果未确认，请核对在岗员工和费用'), { outcomeUnknown: true });
    policy.end = end;
}

export async function autoHire(auto: any, guard: any) {
    const roles: number[] = auto.restaurant_hire_roles ?? [1, 2, 3];
    const hours = auto.restaurant_hire_hours ?? 6;
    const cap = auto.restaurant_hire_limit ?? 0;
    if (auto.restaurant_auto_hire !== true || ![6, 12, 24].includes(hours) || !Array.isArray(roles) || !roles.length)
        return skipped('未开启自动雇佣或未选择岗位');
    const { getRestaurantState, operateRestaurant } = require('./index');
    const state = await getRestaurantState('work');
    if (!state?.exists || state.candidateError || !state.employ) return skipped('人才市场或岗位数据不可用');
    const { gid, data, save } = history();
    const choices = [];
    for (const role of roles) {
        if (![1, 2, 3].includes(role) || !vacancy(state.employees, state.employ.capacity, state.employ.slots, role)) continue;
        const count = state.employees.filter((s: any) => s.role === role).length;
        const seat = `seat:${role}:${count}`;
        if (data[seat]) continue;
        for (const c of state.candidates || []) {
            if (!c.hireable || c.type !== 1 || c.person?.source !== 1 || c.host || c.employerShop ||
                (c.person.uid && c.person.uid !== '0') || c.workingJob !== role || !positive(c.staffCfgId) ||
                state.employees.some((s: any) => s.staffCfgId === c.staffCfgId)) continue;
            for (const tier of c.options || []) {
                const { wage, durationSec, optionId } = tier;
                if (!tier.wagePresent || !positive(optionId) || durationSec !== hours * 3600) continue;
                if (wage !== 0 && (!positive(wage) || !positive(cap) || wage > cap ||
                    !data[priceKey(role, c.staffCfgId, optionId) + wage])) continue;
                choices.push({ count, role, seat, cfg: c.staffCfgId, wage, optionId });
            }
        }
    }
    const best = choices.sort((a, b) => a.wage - b.wage || a.count - b.count)[0];
    if (!best) return skipped('没有符合岗位、时长和费用限制的系统员工');
    const { role, cfg, optionId, wage } = best;
    if (wage > 0 && !(await guard.availableCoins() >= wage)) return skipped('雇佣预算不足');
    const policy = { gid, wage, seconds: hours * 3600, end: 0 };
    const result = await guard.perform({
        key: `hire:${role}:${cfg}:${optionId}`, label: '雇佣' + roleName(role), currency: FOOD_COIN, amount: wage,
    }, () => operateRestaurant('hire', { staffCfgId: cfg, role, source: 1, optionId, [AUTO_STAFF]: policy }));
    if (!result) return skipped('雇佣已被费用或重复提交保护拦截');
    data[best.seat] = policy.end;
    save();
    return { changed: true, detail: result.notice };
}

export async function autoClaimWage(guard: any) {
    const { getRestaurantState, operateRestaurant } = require('./index');
    const state = await getRestaurantState('work');
    if (!state?.exists || !state.employ?.records?.length) return skipped('暂无兼职工资记录');
    const { gid, data, save } = history();
    const now = getServerTimeSec() * 1000;
    const blocked = new Set<string>();
    for (const record of state.employ.records) {
        const id = employmentId(record.employmentId);
        if (!id || blocked.has(id) || data['wage:' + id] || record.claimedAt !== 0 || !positive(record.endMs) ||
            record.endMs > now || record.claimableRewards?.length !== 1) continue;
        const [reward] = record.claimableRewards;
        if (!positive(reward.itemId) || !positive(reward.amount)) continue;
        const result = await guard.perform({
            key: 'wage:' + id, label: '领取兼职工资', currency: FOOD_COIN, amount: 0,
        }, () => operateRestaurant('claimWage', { employmentIds: [id], [AUTO_STAFF]: { gid, reward } }));
        if (!result) {
            blocked.add(id);
            continue;
        }
        data['wage:' + id] = now + WEEK;
        save();
        return { changed: true, detail: result.notice };
    }
    return skipped(blocked.size ? '工资领取处于重复提交保护中' : '没有已结束且可领取的兼职工资');
}
