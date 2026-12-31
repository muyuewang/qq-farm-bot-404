const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('../json-db');
const { getUserState } = require('../../utils/network');
const { getServerTimeSec, log } = require('../../utils/utils');
const { stopOnGatewayYield } = require('./round');
const { roleName, tsMs } = require('./model');
const FOOD_COIN = 1034;
const WEEK = 7 * 86400_000;
const WAGE_NO_CLAIMABLE_CODE = 1054321;
const WAGE_SETTLE_BUFFER_MS = 60_000;
const WAGE_RETRY_COOLDOWN_MS = 30 * 60_000;
const WAGE_TERMINAL_AFTER_END_MS = 2 * 3600_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const skipped = (detail: string) => ({ changed: false, detail });
const priceKey = (role: number, cfg: number, tier: number) => `price:${role}:${cfg}:${tier}:`;

function isNoClaimableWageError(cause: any): boolean {
    if (cause?.outcomeUnknown) return false;
    const numericCode = Number(cause?.code);
    if (numericCode === WAGE_NO_CLAIMABLE_CODE) return true;
    const msg = String(cause?.message || cause || '');
    return /\bcode=1054321\b/.test(msg) || msg.includes('无待领工资');
}

function logWageSkip(message: string, extra: Record<string, any> = {}): void {
    try {
        log?.('餐厅', message, { module: 'restaurant', event: 'restaurant_auto_claim_reward', result: 'skip', ...extra });
    } catch { /* 日志失败不影响自动化 */ }
}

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

const ROLE_IDS = [1, 2, 3] as const;
type StaffRole = typeof ROLE_IDS[number];

function isStaffRole(value: unknown): value is StaffRole {
    return value === 1 || value === 2 || value === 3;
}

function quotaMaxOf(slots: any[], role: number): number {
    if (!Array.isArray(slots)) return 0;
    const row = slots.find((q: any) => Number(q?.role ?? q?.job) === role);
    if (!row) return 0;
    const raw = Object.hasOwn(row, 'field3') ? Number(row.field3) : Number(row.max);
    return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
}

/**
 * 计算在岗员工切换岗位时应达到的最终人数。
 * 与雇佣目标不同，这里按完整容量计算最终配比；未勾选的岗位保留现有员工，
 * 只在勾选岗位之间重新分配剩余容量。
 */
export function computeRebalanceTargets(state: any, roles: number[]): RoleTargets | null {
    const capacity = Number(state?.employ?.capacity || 0);
    if (!positive(capacity)) return null;
    const stoveCount = countStoves(state);
    if (stoveCount === null) return null;

    const allowed = new Set(roles.map(Number).filter(isStaffRole));
    if (!allowed.size) return null;
    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const counts = { 1: 0, 2: 0, 3: 0 };
    for (const employee of employees) {
        const role = Number(employee?.role ?? employee?.job);
        if (isStaffRole(role)) counts[role] += 1;
    }
    const fixedCount = ROLE_IDS.filter(role => !allowed.has(role)).reduce((sum, role) => sum + counts[role], 0);
    const remaining = Math.max(0, capacity - fixedCount);

    const guardMax = quotaMaxOf(state?.employ?.slots, 3);
    const guardTarget = allowed.has(3) && remaining >= 2
        ? (guardMax > 0 ? Math.min(1, guardMax) : 1)
        : 0;

    const chefMax = quotaMaxOf(state?.employ?.slots, 1);
    let chefTarget = allowed.has(1)
        ? Math.min(stoveCount, Math.max(0, remaining - guardTarget))
        : 0;
    if (chefMax > 0) chefTarget = Math.min(chefTarget, chefMax);

    const waiterMax = quotaMaxOf(state?.employ?.slots, 2);
    let waiterTarget = allowed.has(2)
        ? Math.max(0, remaining - chefTarget - guardTarget)
        : 0;
    if (waiterMax > 0) waiterTarget = Math.min(waiterTarget, waiterMax);

    return { 1: chefTarget, 2: waiterTarget, 3: guardTarget, stoveCount };
}

function roleBuffScore(buffs: any[], role: StaffRole): number {
    let score = 0;
    for (const b of Array.isArray(buffs) ? buffs : []) {
        if (!buffIsRoleSpecific(b, role)) continue;
        const grade = Math.max(1, Number(b?.grade) || 1);
        const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
        score += grade * 1_000_000 + Math.min(effectValue, 999_999);
    }
    return score;
}

export interface RoleChangePlan {
    employmentId: string;
    name: string;
    from: StaffRole;
    to: StaffRole;
}

/**
 * 为当前在岗员工生成可执行的换岗计划：
 * 1. 先消除超出灶台配比上限的岗位，把人调到仍有缺口的岗位；
 * 2. 再在不突破目标人数的前提下，把岗位特长更对口的人换到对应岗位；
 * 3. 只调整可换岗（有雇佣编号且 canChangeJob !== false）且属于允许岗位的员工；
 * 4. 按目标岗位配额模拟排序，避免目标岗位满员时先调入后调出。
 */
export function planRoleRebalance(state: any, roles: number[]): RoleChangePlan[] {
    const targets = computeRebalanceTargets(state, roles);
    if (!targets) return [];
    const allowed = new Set<StaffRole>(roles.map(Number).filter(isStaffRole));
    if (!allowed.size) return [];
    const employees = Array.isArray(state?.employees) ? state.employees : [];
    if (!employees.length) return [];

    interface Item {
        employmentId: string;
        name: string;
        original: StaffRole;
        assigned: StaffRole;
        movable: boolean;
        scores: Record<StaffRole, number>;
    }
    const items: Item[] = [];
    const counts: Record<StaffRole, number> = { 1: 0, 2: 0, 3: 0 };
    for (const employee of employees) {
        const role = Number(employee?.role ?? employee?.job);
        if (!isStaffRole(role)) continue;
        counts[role] += 1;
        const id = employmentId(employee?.employmentId ?? employee?.employment_id);
        const rawCanChange = employee?.canChangeJob ?? employee?.can_change_job;
        items.push({
            employmentId: id,
            name: String(employee?.name || employee?.person?.name || `员工 ${id || roleName(role)}`),
            original: role,
            assigned: role,
            movable: !!id && rawCanChange !== false && employee?.expired !== true && allowed.has(role),
            scores: {
                1: roleBuffScore(employee?.buffs, 1),
                2: roleBuffScore(employee?.buffs, 2),
                3: roleBuffScore(employee?.buffs, 3),
            },
        });
    }
    if (!items.some(item => item.movable)) return [];
    const initialCounts = { ...counts };

    for (let guard = 0; guard < 64; guard++) {
        let best: { item: Item; from: StaffRole; to: StaffRole; gain: number; deficit: number } | null = null;
        for (const item of items) {
            if (!item.movable) continue;
            const from = item.assigned;
            if (counts[from] <= targets[from]) continue;
            for (const to of ROLE_IDS) {
                if (!allowed.has(to) || to === from || counts[to] >= targets[to]) continue;
                const gain = item.scores[to] - item.scores[from];
                const deficit = targets[to] - counts[to];
                if (!best
                    || gain > best.gain
                    || (gain === best.gain && deficit > best.deficit)
                    || (gain === best.gain && deficit === best.deficit && item.employmentId < best.item.employmentId)) {
                    best = { item, from, to, gain, deficit };
                }
            }
        }
        if (!best) break;
        counts[best.from] -= 1;
        counts[best.to] += 1;
        best.item.assigned = best.to;
    }

    const maxOptimizeSteps = Math.max(64, items.length * items.length * 2);
    for (let guard = 0; guard < maxOptimizeSteps; guard++) {
        let bestMove: { item: Item; from: StaffRole; to: StaffRole; gain: number } | null = null;
        for (const item of items) {
            if (!item.movable) continue;
            const from = item.assigned;
            for (const to of ROLE_IDS) {
                if (!allowed.has(to) || to === from || counts[to] >= targets[to]) continue;
                const gain = item.scores[to] - item.scores[from];
                if (gain > 0 && (!bestMove || gain > bestMove.gain
                    || (gain === bestMove.gain && item.employmentId < bestMove.item.employmentId))) {
                    bestMove = { item, from, to, gain };
                }
            }
        }
        let bestSwap: { a: Item; b: Item; gain: number } | null = null;
        for (let i = 0; i < items.length; i++) {
            const a = items[i];
            if (!a.movable) continue;
            for (let j = i + 1; j < items.length; j++) {
                const b = items[j];
                if (!b.movable || a.assigned === b.assigned) continue;
                const ra = a.assigned;
                const rb = b.assigned;
                if (!allowed.has(ra) || !allowed.has(rb)) continue;
                const gain = (a.scores[rb] + b.scores[ra]) - (a.scores[ra] + b.scores[rb]);
                if (gain > 0 && (!bestSwap || gain > bestSwap.gain)) bestSwap = { a, b, gain };
            }
        }
        if (bestSwap && (!bestMove || bestSwap.gain > bestMove.gain)) {
            const fromA = bestSwap.a.assigned;
            const fromB = bestSwap.b.assigned;
            bestSwap.a.assigned = fromB;
            bestSwap.b.assigned = fromA;
        } else if (bestMove) {
            counts[bestMove.from] -= 1;
            counts[bestMove.to] += 1;
            bestMove.item.assigned = bestMove.to;
        } else {
            break;
        }
    }

    const pending = items
        .filter(item => item.movable && item.assigned !== item.original)
        .map(item => ({ item, from: item.original, to: item.assigned }));
    if (!pending.length) return [];

    const slots = Array.isArray(state?.employ?.slots) ? state.employ.slots : [];
    const sim = { ...initialCounts };
    const ordered: RoleChangePlan[] = [];
    while (pending.length) {
        const index = pending.findIndex(move => {
            const max = quotaMaxOf(slots, move.to);
            return max === 0 || sim[move.to] < max;
        });
        if (index < 0) break;
        const [move] = pending.splice(index, 1);
        sim[move.from] -= 1;
        sim[move.to] += 1;
        ordered.push({
            employmentId: move.item.employmentId,
            name: move.item.name,
            from: move.from,
            to: move.to,
        });
    }
    return ordered;
}

/** 调整前复核官方当前状态，避免对不可换岗、已离岗或目标岗位已满的员工提交请求。 */
export async function verifyStaffJobChange(staffId: string, job: number, policy: any, rpc: any) {
    const overview = await rpc('employOverview');
    const employer = overview?.employer_state;
    const staffs = Array.isArray(employer?.staffs) ? employer.staffs : [];
    const staff = staffs.find((s: any) => employmentId(s?.employment_id ?? s?.employmentId) === staffId);
    if (!staff) throw Error('员工已不在岗，请刷新后重试');
    if (staff.can_change_job === false) throw Error('该员工当前不可调整岗位');
    const from = Number(staff.job ?? staff.role);
    if (!isStaffRole(from)) throw Error('员工当前岗位无法确认');
    if (from === job) throw Error(`员工已在${roleName(job)}岗位`);
    if (policy) {
        const gid = employmentId(getUserState().gid);
        if (policy.gid !== gid || policy.employmentId !== staffId || Number(policy.to) !== job)
            throw Error('员工岗位或账号已变化');
    }
    const quotas = Array.isArray(employer?.quotas) ? employer.quotas : [];
    const row = quotas.find((q: any) => Number(q?.job) === job);
    if (row) {
        const rawMax = Number(row.max ?? row.field3 ?? 0);
        const count = staffs.filter((s: any) => Number(s.job ?? s.role) === job).length;
        if (Number.isSafeInteger(rawMax) && rawMax > 0 && count >= rawMax)
            throw Error(`${roleName(job)}岗位名额已满`);
    }
    return { staff, from: from as StaffRole };
}

/** 校验 ChangeStaffJob 回执中的员工编号和目标岗位，未确认时标记结果未知。 */
export function confirmStaffJobChange(staffId: string, job: number, reply: any) {
    const staff = reply?.staff;
    if (!staff || employmentId(staff.employment_id ?? staff.employmentId) !== staffId || Number(staff.job) !== job)
        throw Object.assign(Error('员工岗位调整回执未确认，请核对在岗状态'), { outcomeUnknown: true });
    return staff;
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
    let rebalanced = false;

    for (let step = 0; step < maxRounds; step++) {
        let state = await getRestaurantState('work');
        if (!state?.exists || !state.employ) {
            if (notices.length) break;
            return skipped('人才市场或岗位数据不可用');
        }
        if (!rebalanced) {
            if (planRoleRebalance(state, roles).length) {
                const rebalance = await operateRestaurant('rebalanceStaffJobs', {
                    roles,
                    [AUTO_STAFF]: { gid, roles },
                });
                if (rebalance?.completed > 0 && rebalance.notice) notices.push(rebalance.notice);
                state = await getRestaurantState('work');
                if (!state?.exists || !state.employ) {
                    if (notices.length) break;
                    return skipped('人才市场或岗位数据不可用');
                }
            }
            rebalanced = true;
        }
        if (state.candidateError) {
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
    const hasPendingRewards = Array.isArray(state.employ.pendingRewards)
        && state.employ.pendingRewards.some((r: any) => positive(r?.itemId) && positive(r?.amount));
    if (!hasPendingRewards) return skipped('暂无待领取的兼职工资');
    const { gid, data, save } = history();
    const now = getServerTimeSec() * 1000;
    const blocked = new Set<string>();
    let skippedNoWage = 0;
    for (const record of state.employ.records) {
        const id = employmentId(record.employmentId);
        if (!id || blocked.has(id) || data['wage:' + id] || data['wage_cool:' + id] || record.claimedAt !== 0 ||
            !positive(record.endMs) || record.endMs + WAGE_SETTLE_BUFFER_MS > now ||
            record.claimableRewards?.length !== 1) continue;
        const [reward] = record.claimableRewards;
        if (!positive(reward.itemId) || !positive(reward.amount)) continue;
        let result: any;
        try {
            result = await guard.perform({
                key: 'wage:' + id, label: '领取兼职工资', currency: FOOD_COIN, amount: 0,
            }, () => operateRestaurant('claimWage', { employmentIds: [id], [AUTO_STAFF]: { gid, reward } }));
        } catch (cause: any) {
            if (stopOnGatewayYield(cause)) throw cause;
            if (!isNoClaimableWageError(cause)) throw cause;
            skippedNoWage += 1;
            const retriedBefore = Boolean(data['wage_seen:' + id]);
            const pastSettleWindow = now - record.endMs >= WAGE_TERMINAL_AFTER_END_MS;
            if (retriedBefore || pastSettleWindow) {
                data['wage:' + id] = now + WEEK;
                delete data['wage_cool:' + id];
                delete data['wage_seen:' + id];
                save();
                logWageSkip(`兼职记录 #${id} 无待领工资（code=1054321，reason=${record.reason || 0}），已跳过后续自动领取`, {
                    employmentId: id, reason: record.reason || 0, endAt: record.endAt || 0,
                });
            } else {
                data['wage_cool:' + id] = now + WAGE_RETRY_COOLDOWN_MS;
                data['wage_seen:' + id] = now + WEEK;
                save();
                logWageSkip(`兼职记录 #${id} 暂未结算或无待领工资（code=1054321，reason=${record.reason || 0}），30 分钟后复查一次`, {
                    employmentId: id, reason: record.reason || 0, endAt: record.endAt || 0,
                });
            }
            continue;
        }
        if (!result) {
            blocked.add(id);
            continue;
        }
        data['wage:' + id] = now + WEEK;
        delete data['wage_cool:' + id];
        delete data['wage_seen:' + id];
        save();
        return { changed: true, detail: result.notice };
    }
    if (skippedNoWage > 0) return skipped('当前兼职记录暂无可领工资，已跳过或进入冷却');
    return skipped(blocked.size ? '工资领取处于重复提交保护中' : '没有已结束且可领取的兼职工资');
}
