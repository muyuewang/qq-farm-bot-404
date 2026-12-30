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
    if (reply?.results?.length !== 1) return;
    const [result] = reply.results;
    const staff = result.staff;
    const source = Number(target.source ?? 1);
    if (Number(result.code) !== 0 || Number(result.source) !== source || Number(staff?.job) !== Number(target.job)) return;
    if (source === 1) {
        if (target.target_id || !employmentId(staff?.staff_id) ||
            Number(staff.cfg_id) !== Number(target.cfg_id) ||
            (staff.profile?.source != null && Number(staff.profile.source) !== 1)) return;
    } else if (source === 2) {
        const wantGid = employmentId(target.target_id);
        const gotGid = employmentId(result.gid) || employmentId(staff?.profile?.gid);
        if (!wantGid || gotGid !== wantGid ||
            (!employmentId(staff?.staff_id) && !employmentId(staff?.employment_id)) ||
            (staff.profile?.source != null && Number(staff.profile.source) !== 2)) return;
    } else {
        return;
    }
    const end = tsMs(staff.end_at);
    if (positive(end) && end > getServerTimeSec() * 1000) return end;
}

// Candidate quotes have no currency field. Keep recording manual NPC receipts for compatibility.
export function recordManualHire(target: any, reply: any): void {
    if (Number(target.source ?? 1) !== 1 || !matchingEmployee(target, reply)) return;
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
    if (rows.length !== 1) return false;
    const count = Number(rows[0].count);
    if (!Number.isSafeInteger(count) || count < 0 || count !== staffs.filter(s => Number(s.job ?? s.role) === role).length) return false;
    // 服务端 StaffQuota.max === 0 表示该岗位（如厨师/服务员）无单岗硬上限，仅受总人数 capacity 限制；
    // 只有 max > 0（如安保 max=1）才受单岗配额限制。
    const rawMax = Object.hasOwn(rows[0], 'field3') ? Number(rows[0].field3) : Number(rows[0].max);
    if (!Number.isSafeInteger(rawMax) || rawMax < 0) return false;
    return rawMax === 0 || count < rawMax;
}

// Re-read raw candidates: the public DTO maps absent wages to 0 and can infer an NPC source.
export async function verifyOffer(target: any, policy: any, rpc: any) {
    const source = Number(target.source ?? 1);
    const employer = (await rpc('employOverview'))?.employer_state;
    if (!vacancy(employer?.staffs, Number(employer?.max_staffs), employer?.quotas, target.job)) throw Error('员工名额已变化');
    const candidates = (await rpc('candidates'))?.candidates || [];
    let matches: any[] = [];
    if (source === 1) {
        if (employer.staffs.some((s: any) => Number(s.cfg_id) === Number(target.cfg_id))) throw Error('员工名额已变化');
        matches = candidates.filter((c: any) => Number(c.cfg_id) === Number(target.cfg_id) &&
            Number(c.target?.source) === 1 && String(c.target?.gid ?? '0') === '0' && !c.shop && !c.employer_shop &&
            Number(c.working_job) === Number(target.job) && Number(c.state) === 1);
    } else if (source === 2) {
        const targetGid = employmentId(target.target_id);
        if (!targetGid || employer.staffs.some((s: any) => employmentId(s.profile?.gid) === targetGid)) throw Error('员工名额已变化');
        matches = candidates.filter((c: any) => Number(c.target?.source) === 2 &&
            employmentId(c.target?.gid) === targetGid && !c.employer_shop &&
            (Number(c.working_job) === 0 || Number(c.working_job) === Number(target.job)) && Number(c.state) === 1);
    } else {
        throw Error('员工报价或候选已变化');
    }
    const costs = matches[0]?.hire_costs?.filter((t: any) => Number(t.tier_id) === Number(target.tier_id)) || [];
    if (matches.length !== 1 || costs.length !== 1 || !Object.hasOwn(costs[0], 'wage') ||
        String(costs[0].wage) !== String(policy.wage) || Number(costs[0].hire_sec) !== policy.seconds ||
        employmentId(getUserState().gid) !== policy.gid) throw Error('员工报价或候选已变化');
}

export function confirmHire(target: any, reply: any, policy: any) {
    const end = matchingEmployee(target, reply);
    if (!end) throw Object.assign(Error('自动雇佣结果未确认，请核对在岗员工和费用'), { outcomeUnknown: true });
    policy.end = end;
}

function buffMatchesRole(buff: any, role: number): boolean {
    const type = Number(buff?.type);
    if (!positive(type)) return false;
    const scopeRole = Number(buff?.scopeRole ?? buff?.scope_role ?? 0);
    const scopeKind = Number(buff?.scopeKind ?? buff?.scope_kind ?? 0);
    if (scopeKind === 1 || scopeRole === 0) return true;
    return scopeRole === role;
}

function buffIsRoleSpecific(buff: any, role: number): boolean {
    const scopeRole = Number(buff?.scopeRole ?? buff?.scope_role ?? 0);
    const scopeKind = Number(buff?.scopeKind ?? buff?.scope_kind ?? 0);
    return scopeKind !== 1 && scopeRole > 0 && scopeRole === role;
}

function collectActiveBuffs(state: any): Map<number, { grade: number; effectValue: number }> {
    const active = new Map<number, { grade: number; effectValue: number }>();
    const record = (buff: any) => {
        const type = Number(buff?.type);
        if (!positive(type)) return;
        const grade = Math.max(0, Number(buff?.grade) || 0);
        const effectValue = Math.max(0, Number(buff?.effectValue ?? buff?.effect_value) || 0);
        const prev = active.get(type);
        if (!prev || grade > prev.grade || (grade === prev.grade && effectValue > prev.effectValue)) {
            active.set(type, { grade, effectValue });
        }
    };
    for (const b of state?.employ?.activeBuffs || []) record(b);
    for (const emp of state?.employees || []) {
        if (emp?.expired) continue;
        const role = Number(emp?.role);
        for (const b of emp?.buffs || []) {
            if (buffMatchesRole(b, role)) record(b);
        }
    }
    return active;
}

function evaluateBuffsForRole(
    buffs: any[],
    role: number,
    activeByType: Map<number, { grade: number; effectValue: number }>,
) {
    let gradeGain = 0;
    let newTypeCount = 0;
    let peakGrade = 0;
    let exactRoleMatch = 0;
    let hasMatchingBuff = 0;
    let backupGrade = 0;
    const matchedNames: string[] = [];

    for (const b of buffs || []) {
        if (!buffMatchesRole(b, role)) continue;
        hasMatchingBuff = 1;
        const type = Number(b.type);
        const grade = Math.max(1, Number(b.grade) || 1);
        const effectValue = Math.max(0, Number(b.effectValue ?? b.effect_value) || 0);
        if (grade > backupGrade) backupGrade = grade;
        if (b.name) matchedNames.push(String(b.name));

        const cur = activeByType.get(type);
        if (!cur) {
            gradeGain += grade;
            newTypeCount += 1;
            if (grade > peakGrade) peakGrade = grade;
            if (buffIsRoleSpecific(b, role)) exactRoleMatch = 1;
        } else if (grade > cur.grade) {
            gradeGain += grade - cur.grade;
            if (grade > peakGrade) peakGrade = grade;
            if (buffIsRoleSpecific(b, role)) exactRoleMatch = 1;
        } else if (grade === cur.grade && effectValue > cur.effectValue) {
            gradeGain += 0.5;
            if (grade > peakGrade) peakGrade = grade;
            if (buffIsRoleSpecific(b, role)) exactRoleMatch = 1;
        }
    }

    return {
        gradeGain,
        newTypeCount,
        peakGrade,
        exactRoleMatch,
        hasMatchingBuff,
        backupGrade,
        specialty: matchedNames.join('、'),
    };
}

export interface HirePlanChoice {
    source: 1 | 2;
    role: number;
    roleCount: number;
    seat: string;
    cfg: number;
    targetId: string;
    name: string;
    optionId: number;
    wage: number;
    gradeGain: number;
    newTypeCount: number;
    peakGrade: number;
    exactRoleMatch: number;
    roleSpecialistCompetition: number;
    hasMatchingBuff: number;
    backupGrade: number;
    specialty: string;
}

export interface RoleTargets {
    1: number;
    2: number;
    3: number;
    stoveCount: number;
}

/** 统计餐厅当前布局中已摆放的灶台数量；未读取到布局时返回 null。 */
export function countStoves(state: any): number | null {
    const placements = state?.layout?.placements;
    if (!Array.isArray(placements) || !placements.length) return null;
    let count = 0;
    for (const p of placements) {
        const typeCode = Number(p?.furnitureTypeCode || 0);
        const typeName = String(p?.furnitureType || '');
        const baseId = String(p?.baseId || p?.itemId || p?.furnitureCfgId || '');
        if (typeCode === 2 || typeName === '灶台' || baseId === '18020001' || baseId.startsWith('18020001')) {
            count += 1;
        }
    }
    return count > 0 ? count : null;
}

/**
 * 按餐厅灶台数计算各岗位目标人数：
 * - 厨师（1）= 灶台数量（不超过总容量及服务端单岗上限）
 * - 安保（3）= 1 人（允许雇佣安保且总容量 >= 2 时）
 * - 服务员（2）= 剩余全部名额（同时预留厨师和安保的空位，避免服务员占满或全员厨师）
 */
export function computeRoleTargets(state: any, roles: number[]): RoleTargets | null {
    const capacity = Number(state?.employ?.capacity || 0);
    if (!positive(capacity)) return null;
    const stoveCount = countStoves(state);
    if (stoveCount === null) return null;

    const allowed = new Set(roles.map(Number).filter(r => [1, 2, 3].includes(r)));
    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const curChef = employees.filter((s: any) => Number(s?.role ?? s?.job) === 1).length;
    const curGuard = employees.filter((s: any) => Number(s?.role ?? s?.job) === 3).length;

    const quotas = Array.isArray(state?.employ?.slots) ? state.employ.slots : [];
    const quotaMax = (role: number): number => {
        const row = quotas.find((q: any) => Number(q?.role ?? q?.job) === role);
        if (!row) return 0;
        const raw = Object.hasOwn(row, 'field3') ? Number(row.field3) : Number(row.max);
        return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
    };

    const guardMax = quotaMax(3);
    const guardTarget = allowed.has(3) && capacity >= 2
        ? (guardMax > 0 ? Math.min(1, guardMax) : 1)
        : 0;
    const reservedGuard = Math.max(curGuard, guardTarget);

    const chefMax = quotaMax(1);
    const chefCapByCapacity = Math.max(0, capacity - reservedGuard);
    let chefTarget = 0;
    if (allowed.has(1)) {
        chefTarget = Math.min(stoveCount, chefCapByCapacity);
        if (chefMax > 0) chefTarget = Math.min(chefTarget, chefMax);
    }
    const reservedChef = Math.max(curChef, chefTarget);

    const waiterMax = quotaMax(2);
    let waiterTarget = allowed.has(2)
        ? Math.max(0, capacity - reservedChef - reservedGuard)
        : 0;
    if (waiterMax > 0) waiterTarget = Math.min(waiterTarget, waiterMax);

    return { 1: chefTarget, 2: waiterTarget, 3: guardTarget, stoveCount };
}

/** 根据当前在岗空位、灶台配比、已激活特长、候选人特长品阶与岗位对口关系，选出最优的单次雇佣方案。 */
export function selectBestHirePlan(
    state: any,
    auto: any,
    ctx: { gid: string; lockedSeats?: Record<string, number>; availableCoins: number },
): HirePlanChoice | null {
    const roles: number[] = Array.isArray(auto?.restaurant_hire_roles) ? auto.restaurant_hire_roles : [1, 2, 3];
    const hours = auto?.restaurant_hire_hours ?? 6;
    const cap = auto?.restaurant_hire_limit ?? 0;
    const perAction = auto?.restaurant_coin_limit ?? 0;
    if (![6, 12, 24].includes(hours) || !roles.length || !state?.employ) return null;

    const targets = computeRoleTargets(state, roles);
    const lockedSeats = ctx.lockedSeats || {};
    const openRoles: Array<{ role: number; count: number; seat: string }> = [];
    for (const role of [...new Set(roles)]) {
        if (![1, 2, 3].includes(role)) continue;
        if (!vacancy(state.employees, state.employ.capacity, state.employ.slots, role)) continue;
        const count = (state.employees || []).filter((s: any) => Number(s.role) === role).length;
        if (targets && count >= targets[role as 1 | 2 | 3]) continue;
        const seat = `seat:${role}:${count}`;
        if (lockedSeats[seat]) continue;
        openRoles.push({ role, count, seat });
    }
    if (!openRoles.length) return null;

    const blockedGids = new Set((auto?.restaurant_friend_blacklist || []).map(employmentId).filter(Boolean));
    if (ctx.gid) blockedGids.add(ctx.gid);
    const employedCfgIds = new Set(
        (state.employees || []).map((s: any) => Number(s.staffCfgId)).filter(positive),
    );
    const employedFriendGids = new Set(
        (state.employees || []).map((s: any) => employmentId(s.person?.uid)).filter(Boolean),
    );
    const activeByType = collectActiveBuffs(state);

    const rawChoices: HirePlanChoice[] = [];
    for (const c of state.candidates || []) {
        if (Number(c.state) !== 1) continue;
        const source = Number(c.type ?? c.person?.source);
        let cfg = 0;
        let targetId = '';
        if (source === 1) {
            if (c.person?.source !== 1 || c.host || c.employerShop ||
                (c.person.uid && c.person.uid !== '0') || !positive(c.staffCfgId) ||
                employedCfgIds.has(Number(c.staffCfgId))) continue;
            cfg = Number(c.staffCfgId);
        } else if (source === 2) {
            const friendGid = employmentId(c.person?.uid);
            if (!friendGid || c.employerShop || blockedGids.has(friendGid) || employedFriendGids.has(friendGid)) continue;
            targetId = friendGid;
        } else {
            continue;
        }

        const tiers = (c.options || []).filter((tier: any) => {
            const { wage, durationSec, optionId } = tier;
            if (!tier.wagePresent || !positive(optionId) || durationSec !== hours * 3600) return false;
            if (wage === 0) return true;
            if (!positive(wage) || !positive(cap) || wage > cap) return false;
            if (perAction > 0 && wage > perAction) return false;
            return wage <= ctx.availableCoins;
        });
        if (!tiers.length) continue;

        for (const open of openRoles) {
            const workingJob = Number(c.workingJob || 0);
            if (source === 1 && workingJob !== open.role) continue;
            if (source === 2 && workingJob > 0 && workingJob !== open.role) continue;
            const score = evaluateBuffsForRole(c.buffs || [], open.role, activeByType);
            for (const tier of tiers) {
                rawChoices.push({
                    source: source as 1 | 2,
                    role: open.role,
                    roleCount: open.count,
                    seat: open.seat,
                    cfg,
                    targetId,
                    name: String(c.name || (cfg > 0 ? `员工 ${cfg}` : `好友 ${targetId}`)),
                    optionId: Number(tier.optionId),
                    wage: Number(tier.wage),
                    gradeGain: score.gradeGain,
                    newTypeCount: score.newTypeCount,
                    peakGrade: score.peakGrade,
                    exactRoleMatch: score.exactRoleMatch,
                    roleSpecialistCompetition: 0,
                    hasMatchingBuff: score.hasMatchingBuff,
                    backupGrade: score.backupGrade,
                    specialty: score.specialty,
                });
            }
        }
    }
    if (!rawChoices.length) return null;

    // 统计每个空岗位有多少“专岗且能带来实际增益”的好友候选；
    // 当需要把全局特长（scopeRole=0）放入多个空岗之一时，优先放进缺少专岗候选的岗位，把专岗留给对应专才。
    const specialistsPerRole = new Map<number, Set<string>>();
    for (const ch of rawChoices) {
        if (ch.exactRoleMatch && ch.gradeGain > 0) {
            let set = specialistsPerRole.get(ch.role);
            if (!set) {
                set = new Set();
                specialistsPerRole.set(ch.role, set);
            }
            set.add(ch.source === 2 ? `f:${ch.targetId}` : `n:${ch.cfg}`);
        }
    }
    for (const ch of rawChoices) {
        if (!ch.exactRoleMatch && ch.hasMatchingBuff) {
            ch.roleSpecialistCompetition = specialistsPerRole.get(ch.role)?.size || 0;
        }
    }

    rawChoices.sort((a, b) =>
        (b.gradeGain > 0 ? 1 : 0) - (a.gradeGain > 0 ? 1 : 0)
        || b.gradeGain - a.gradeGain
        || b.newTypeCount - a.newTypeCount
        || b.peakGrade - a.peakGrade
        || b.exactRoleMatch - a.exactRoleMatch
        || a.roleSpecialistCompetition - b.roleSpecialistCompetition
        || b.hasMatchingBuff - a.hasMatchingBuff
        || b.backupGrade - a.backupGrade
        || a.roleCount - b.roleCount
        || a.wage - b.wage,
    );
    return rawChoices[0] || null;
}

export async function autoHire(auto: any, guard: any) {
    const roles: number[] = auto.restaurant_hire_roles ?? [1, 2, 3];
    const hours = auto.restaurant_hire_hours ?? 6;
    if (auto.restaurant_auto_hire !== true || ![6, 12, 24].includes(hours) || !Array.isArray(roles) || !roles.length)
        return skipped('未开启自动雇佣或未选择岗位');
    const { getRestaurantState, operateRestaurant } = require('./index');
    const { gid, data, save } = history();
    const notices: string[] = [];
    const maxRounds = 10;
    let lastSkip = '没有符合岗位、时长和费用限制的可雇佣员工';

    for (let step = 0; step < maxRounds; step++) {
        const state = await getRestaurantState('work');
        if (!state?.exists || state.candidateError || !state.employ) {
            if (notices.length) break;
            return skipped('人才市场或岗位数据不可用');
        }
        const availableCoins = await guard.availableCoins();
        const best = selectBestHirePlan(state, auto, { gid, lockedSeats: data, availableCoins });
        if (!best) {
            if (!notices.length) {
                const targets = computeRoleTargets(state, roles);
                const curChef = (state.employees || []).filter((s: any) => Number(s?.role ?? s?.job) === 1).length;
                if (targets && curChef > targets[1]) {
                    lastSkip = `当前厨师 ${curChef} 人已超过灶台数（${targets.stoveCount}），已停止继续雇佣厨师`;
                } else {
                    lastSkip = '没有符合岗位、时长和费用限制的可雇佣员工';
                }
            }
            break;
        }
        const policy = { gid, wage: best.wage, seconds: hours * 3600, end: 0 };
        const key = best.source === 2
            ? `hire:2:${best.role}:${best.targetId}:${best.optionId}`
            : `hire:${best.role}:${best.cfg}:${best.optionId}`;
        const hirePayload: any = {
            role: best.role,
            source: best.source,
            optionId: best.optionId,
            [AUTO_STAFF]: policy,
        };
        if (best.source === 1) hirePayload.staffCfgId = best.cfg;
        else hirePayload.targetId = best.targetId;

        let result: any;
        try {
            result = await guard.perform({
                key,
                label: '雇佣' + roleName(best.role),
                currency: FOOD_COIN,
                amount: best.wage,
            }, () => operateRestaurant('hire', hirePayload));
        } catch (err: any) {
            if (notices.length && (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'DEADLINE_EXCEEDED')) break;
            throw err;
        }
        if (!result) {
            if (!notices.length) lastSkip = '雇佣已被费用或重复提交保护拦截';
            break;
        }
        data[best.seat] = policy.end;
        save();
        const tag = best.specialty ? `（${best.specialty}）` : '';
        notices.push(`${result.notice}${tag}`);
    }

    if (!notices.length) return skipped(lastSkip);
    return { changed: true, detail: notices.join('；') };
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
