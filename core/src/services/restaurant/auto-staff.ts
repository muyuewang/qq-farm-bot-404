const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('../json-db');
const { getUserState } = require('../../utils/network');
const { getServerTimeSec, log } = require('../../utils/utils');
const { stopOnGatewayYield } = require('./round');
const { roleName, tsMs } = require('./model');
const FOOD_COIN = 1034;
const WEEK = 7 * 86400_000;
const SEAT_DEBOUNCE_MS = 60_000;
const WAGE_NO_CLAIMABLE_CODE = 1054321;
const WAGE_SETTLE_BUFFER_MS = 60_000;
const WAGE_RETRY_COOLDOWN_MS = 30 * 60_000;
const WAGE_TERMINAL_AFTER_END_MS = 2 * 3600_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const skipped = (detail: string) => ({ changed: false, detail });
const priceKey = (role: number, cfg: number, tier: number) => `price:${role}:${cfg}:${tier}:`;

function hasBrief(shop: any): boolean {
    if (!shop || typeof shop !== 'object') return false;
    const name = String(shop.name ?? shop.shop_name ?? '').trim();
    const level = Number(shop.level ?? shop.shop_level ?? 0);
    return Boolean(name || (Number.isFinite(level) && level > 0));
}

/** 判断映射后的候选人是否为系统机器人（兼容 protobuf 省略默认 source=0 的情况）。 */
function isRobotCandidate(c: any): boolean {
    const rawSource = Number(c?.type ?? c?.person?.source ?? 0);
    if (rawSource !== 1 && rawSource !== 0) return false;
    const personSource = c?.person?.source;
    if (personSource != null && Number(personSource) !== 0 && Number(personSource) !== 1) return false;
    if (hasBrief(c?.host) || hasBrief(c?.employerShop)) return false;
    if (c?.person?.uid && String(c.person.uid) !== '0') return false;
    return positive(Number(c?.staffCfgId));
}

/** 判断原始 RPC 候选人是否为系统机器人（兼容 target.source 缺省为 0）。 */
function isRawRobotCandidate(c: any): boolean {
    const src = c?.target?.source;
    if (src != null && Number(src) !== 0 && Number(src) !== 1) return false;
    if (c?.target?.gid != null && String(c.target.gid) !== '' && String(c.target.gid) !== '0') return false;
    if (hasBrief(c?.shop) || hasBrief(c?.employer_shop)) return false;
    return positive(Number(c?.cfg_id));
}

/** 判断原始 RPC 候选人是否为可雇佣好友（兼容 target.source 缺省为 0 但携带 shop 信息）。 */
function isRawFriendCandidate(c: any, targetGid?: string): boolean {
    const gid = employmentId(c?.target?.gid);
    if (!gid) return false;
    if (targetGid && gid !== targetGid) return false;
    const src = c?.target?.source;
    const rawSource = src == null ? 0 : Number(src);
    if (rawSource !== 2 && !(rawSource === 0 && hasBrief(c?.shop))) return false;
    if (hasBrief(c?.employer_shop)) return false;
    return true;
}

/** 判断在岗员工是否为系统机器人。 */
function isRobotEmployee(emp: any): boolean {
    const rawSource = Number(emp?.type ?? emp?.source ?? emp?.person?.source ?? 0);
    if (rawSource === 1) return true;
    if (rawSource === 2) return false;
    const uid = String(emp?.person?.uid ?? emp?.profile?.gid ?? '');
    const cfgId = Number(emp?.staffCfgId ?? emp?.cfg_id ?? 0);
    return (!uid || uid === '0') && positive(cfgId);
}

function isNoClaimableWageError(cause: any): boolean {
    if (cause?.outcomeUnknown) return false;
    const numericCode = Number(cause?.code);
    if (numericCode === WAGE_NO_CLAIMABLE_CODE) return true;
    const msg = String(cause?.message || cause || '');
    return /\bcode=1054321\b/.test(msg) || msg.includes('无待领工资');
}

function logWageSkip(message: string, extra: Record<string, any> = {}): void {
    try {
        log?.('餐厅', message, { module: 'restaurant', event: 'restaurant_auto_claim_reward', result: 'skipped', ...extra });
    } catch { /* 日志失败不影响自动化 */ }
}

// Only local calls can attach this policy. Manual panel requests use their original contract.
export const AUTO_STAFF = Symbol('restaurant.auto.staff');

const TARGET_COOLDOWN_MS = 180_000;
const WAKE_RETRY_DELAYS_MS = [10_000, 25_000, 60_000] as const;

export interface PlaceholderEntry {
    employmentId?: string;
    staffId?: string;
    cfgId?: number;
    uid?: string;
    name: string;
    role: number;
    source: 1 | 2;
    hiredAtMs: number;
    endAtMs: number;
    reason: 'no_specialty_fallback' | 'robot_no_buff';
}

export type StaffAutoReasonCode =
    | ''
    | 'no_role_enabled'
    | 'placeholder_hired_waiting_replacement'
    | 'replacement_candidate_unavailable'
    | 'placeholder_replace_disabled'
    | 'placeholder_replace_budget_insufficient'
    | 'no_candidates'
    | 'all_candidates_busy_or_resting'
    | 'no_qualified_specialty'
    | 'budget_insufficient'
    | 'slots_full_dismiss_disabled'
    | 'all_blacklisted'
    | 'daily_hire_limit_reached'
    | 'market_unavailable'
    | 'candidate_refresh_delayed'
    | 'replace_hire_failed_after_dismiss'
    | 'outcome_unknown';

export interface StaffAutoStatus {
    status: 'idle' | 'hired' | 'replaced' | 'placeholder_waiting' | 'watching' | 'blocked' | 'unknown_outcome';
    reasonCode: StaffAutoReasonCode;
    reasonText: string;
    updatedAtMs: number;
    nextWakeAtMs: number;
    placeholderCount: number;
    nextWatchTarget?: {
        kind: 'employee_expire' | 'candidate_ready';
        name: string;
        state: number;
        endAtMs: number;
        peakGrade: number;
    } | null;
    lastAction?: {
        action: 'hire' | 'hire_placeholder' | 'replace' | 'replace_placeholder';
        hiredName: string;
        role: number;
        buffSummary: string;
        wage: number;
        durationHours: number;
        replacedName?: string;
        atMs: number;
    } | null;
}

export function employmentId(value: unknown): string {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
    const str = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(str) && BigInt(str) <= 9223372036854775807n ? str : '';
}

function currentNowMs(): number {
    const sec = Number(getServerTimeSec());
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : Date.now();
}

function isPlainObject(value: unknown): value is Record<string, any> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function history() {
    const gid = employmentId(getUserState().gid);
    if (!gid) throw Error('餐厅账号未确认');
    const file = getDataFile(`restaurant-staff-${gid}.json`);
    const raw: Record<string, any> = readJsonFileStrict(file, () => {
        const legacy = readJsonFileStrict(getDataFile('restaurant-staff'), () => ({}));
        // 继承旧冷却记录，但不能把其他账号的手动雇佣报价视为当前账号已授权。
        if (!isPlainObject(legacy)) throw Error('餐厅雇佣记录无效，请核对');
        return Object.fromEntries(Object.entries(legacy).filter(([key]) => !key.startsWith('price:')));
    });
    if (!isPlainObject(raw)) throw Error('餐厅雇佣记录无效，请核对');
    for (const [key, val] of Object.entries(raw)) {
        if (key === 'placeholders') {
            if (!isPlainObject(val)) throw Error('餐厅雇佣记录无效，请核对');
            continue;
        }
        if (!positive(val)) throw Error('餐厅雇佣记录无效，请核对');
    }
    const now = currentNowMs();
    for (const [key, expires] of Object.entries(raw)) {
        if (key === 'placeholders') continue;
        if (key.startsWith('seat:')) {
            if (expires <= now || expires > now + SEAT_DEBOUNCE_MS) delete raw[key];
        } else if (expires <= now || expires > now + WEEK) {
            delete raw[key];
        }
    }
    const placeholders: Record<string, PlaceholderEntry> = isPlainObject(raw.placeholders) ? raw.placeholders : {};
    const save = () => {
        if (Object.keys(placeholders).length > 0) raw.placeholders = placeholders;
        else delete raw.placeholders;
        writeJsonFileAtomic(file, raw);
    };
    return { gid, data: raw as Record<string, any>, placeholders, save };
}

function employeePlaceholderKeys(emp: any): string[] {
    const keys: string[] = [];
    const empId = employmentId(emp?.employmentId ?? emp?.employment_id);
    const staffId = employmentId(emp?.instanceId ?? emp?.staff_id ?? emp?.id);
    const cfgId = Number(emp?.staffCfgId ?? emp?.cfg_id ?? 0);
    const uid = employmentId(emp?.person?.uid ?? emp?.profile?.gid);
    if (empId) keys.push(`emp:${empId}`);
    if (staffId) keys.push(`staff:${staffId}`);
    if (positive(cfgId)) keys.push(`cfg:${cfgId}`);
    if (uid) keys.push(`uid:${uid}`);
    return keys;
}

function findPlaceholderEntry(emp: any, placeholders?: Record<string, PlaceholderEntry>): { key: string; entry: PlaceholderEntry } | null {
    if (!emp || !isPlainObject(placeholders)) return null;
    const keys = employeePlaceholderKeys(emp);
    for (const key of keys) {
        const entry = placeholders[key];
        if (entry && typeof entry === 'object') return { key, entry };
    }
    const empId = employmentId(emp?.employmentId ?? emp?.employment_id);
    const staffId = employmentId(emp?.instanceId ?? emp?.staff_id ?? emp?.id);
    const cfgId = Number(emp?.staffCfgId ?? emp?.cfg_id ?? 0);
    const uid = employmentId(emp?.person?.uid ?? emp?.profile?.gid);
    for (const [key, entry] of Object.entries(placeholders)) {
        if (!entry || typeof entry !== 'object') continue;
        if (empId && entry.employmentId === empId) return { key, entry };
        if (staffId && entry.staffId === staffId) return { key, entry };
        if (positive(cfgId) && Number(entry.cfgId) === cfgId) return { key, entry };
        if (uid && entry.uid === uid) return { key, entry };
    }
    return null;
}

/** 判断在岗员工是否为占位员工（命中本地占位记录，或为无特长系统机器人）。 */
export function isPlaceholderEmployee(emp: any, placeholders?: Record<string, PlaceholderEntry>): boolean {
    if (!emp) return false;
    if (findPlaceholderEntry(emp, placeholders)) return true;
    const buffs = Array.isArray(emp.buffs) ? emp.buffs : [];
    return isRobotEmployee(emp) && buffs.length === 0;
}

export function getPlaceholderInfo(
    emp: any,
    placeholders?: Record<string, PlaceholderEntry>,
): { isPlaceholder: boolean; placeholderReason: 'no_specialty_fallback' | 'robot_no_buff' | '' } {
    if (!emp) return { isPlaceholder: false, placeholderReason: '' };
    const matched = findPlaceholderEntry(emp, placeholders);
    if (matched) {
        return {
            isPlaceholder: true,
            placeholderReason: matched.entry.reason === 'robot_no_buff' ? 'robot_no_buff' : 'no_specialty_fallback',
        };
    }
    const buffs = Array.isArray(emp.buffs) ? emp.buffs : [];
    if (isRobotEmployee(emp) && buffs.length === 0) {
        return { isPlaceholder: true, placeholderReason: 'robot_no_buff' };
    }
    return { isPlaceholder: false, placeholderReason: '' };
}

/** 安全读取当前账号的占位员工映射（只读快照用，失败不抛错）。 */
export function loadPlaceholdersForGid(gidInput?: string): Record<string, PlaceholderEntry> {
    try {
        const gid = employmentId(gidInput || getUserState().gid);
        if (!gid) return {};
        const file = getDataFile(`restaurant-staff-${gid}.json`);
        const raw = readJsonFileStrict(file, () => ({}));
        return isPlainObject(raw?.placeholders) ? { ...raw.placeholders } : {};
    } catch {
        return {};
    }
}

/** 清理已离岗或已过期的占位记录。 */
export function prunePlaceholders(employees: any[], nowMsInput?: number): Record<string, PlaceholderEntry> {
    try {
        const { placeholders, save } = history();
        const nowMs = positive(Number(nowMsInput)) ? Number(nowMsInput) : currentNowMs();
        const activeList = (Array.isArray(employees) ? employees : []).filter((e: any) => e && !e.expired);
        let changed = false;
        for (const [key, entry] of Object.entries(placeholders)) {
            const endAtMs = Number(entry?.endAtMs || 0);
            if (endAtMs > 0 && endAtMs <= nowMs) {
                delete placeholders[key];
                changed = true;
                continue;
            }
            if (activeList.length > 0) {
                const stillPresent = activeList.some((emp: any) => {
                    const keys = employeePlaceholderKeys(emp);
                    if (keys.includes(key)) return true;
                    const empId = employmentId(emp?.employmentId ?? emp?.employment_id);
                    const staffId = employmentId(emp?.instanceId ?? emp?.staff_id ?? emp?.id);
                    const cfgId = Number(emp?.staffCfgId ?? emp?.cfg_id ?? 0);
                    const uid = employmentId(emp?.person?.uid ?? emp?.profile?.gid);
                    return Boolean(
                        (empId && entry?.employmentId === empId)
                        || (staffId && entry?.staffId === staffId)
                        || (positive(cfgId) && Number(entry?.cfgId) === cfgId)
                        || (uid && entry?.uid === uid),
                    );
                });
                if (!stillPresent) {
                    delete placeholders[key];
                    changed = true;
                }
            }
        }
        if (changed) save();
        return { ...placeholders };
    } catch {
        return {};
    }
}

function recordPlaceholderEntry(placeholders: Record<string, PlaceholderEntry>, entry: PlaceholderEntry): void {
    const key = entry.employmentId
        ? `emp:${entry.employmentId}`
        : entry.staffId
            ? `staff:${entry.staffId}`
            : positive(Number(entry.cfgId))
                ? `cfg:${entry.cfgId}`
                : entry.uid
                    ? `uid:${entry.uid}`
                    : '';
    if (!key) return;
    placeholders[key] = entry;
}

function removePlaceholderForEmploymentId(placeholders: Record<string, PlaceholderEntry>, empId: string, emp?: any): boolean {
    let removed = false;
    const id = employmentId(empId);
    for (const [key, entry] of Object.entries(placeholders)) {
        if ((id && (key === `emp:${id}` || entry?.employmentId === id))
            || (emp && employeePlaceholderKeys(emp).includes(key))) {
            delete placeholders[key];
            removed = true;
        }
    }
    return removed;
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
            (staff.profile?.source != null && Number(staff.profile.source) !== 0 && Number(staff.profile.source) !== 1)) return;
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

/**
 * 手动招聘前置校验：实时拉取 employOverview，拦截已达总人数上限、单岗配额上限或已在岗重复招聘。
 */
export async function verifyManualHire(target: any, rpc: any) {
    const overview = await rpc('employOverview');
    const employer = overview?.employer_state;
    const capacity = Number(employer?.max_staffs);
    if (!employer || !positive(capacity)) {
        throw Object.assign(Error('员工名额数据不可用，请刷新后重试'), { code: 'RESTAURANT_EMPLOYEE_UNKNOWN' });
    }
    const staffs = Array.isArray(employer.staffs) ? employer.staffs : [];
    const quotas = Array.isArray(employer.quotas) ? employer.quotas : [];
    const nowMs = getServerTimeSec() * 1000;
    const activeStaffs = staffs.filter((s: any) => {
        const endMs = tsMs(s?.end_at);
        return !(positive(endMs) && endMs <= nowMs);
    });
    const totalQuotaCount = quotas.reduce((sum: number, q: any) => {
        const c = Number(q?.count);
        return sum + (Number.isSafeInteger(c) && c > 0 ? c : 0);
    }, 0);
    const occupied = Math.max(activeStaffs.length, totalQuotaCount);
    if (occupied >= capacity) {
        throw Object.assign(Error(`员工已满（${occupied}/${capacity}），无法继续招聘`), { code: 'RESTAURANT_STAFF_FULL' });
    }

    const role = Number(target?.job);
    const quotaRow = quotas.find((q: any) => Number(q?.job ?? q?.role) === role);
    if (quotaRow) {
        const rawMax = Object.hasOwn(quotaRow, 'field3') ? Number(quotaRow.field3) : Number(quotaRow.max);
        const roleActive = activeStaffs.filter((s: any) => Number(s?.job ?? s?.role) === role).length;
        const quotaCount = Number(quotaRow.count);
        const roleOccupied = Math.max(roleActive, Number.isSafeInteger(quotaCount) && quotaCount >= 0 ? quotaCount : 0);
        if (Number.isSafeInteger(rawMax) && rawMax > 0 && roleOccupied >= rawMax) {
            throw Object.assign(Error(`${roleName(role)}岗位名额已满（${roleOccupied}/${rawMax}）`), { code: 'RESTAURANT_ROLE_FULL' });
        }
    }

    const source = Number(target?.source ?? 1);
    if (source === 1 && positive(Number(target?.cfg_id))) {
        if (activeStaffs.some((s: any) => Number(s?.cfg_id) === Number(target.cfg_id))) {
            throw Object.assign(Error('该系统员工已在本店在岗，无需重复招聘'), { code: 'RESTAURANT_ALREADY_HIRED' });
        }
    } else if (source === 2) {
        const targetGid = employmentId(target?.target_id);
        if (targetGid && activeStaffs.some((s: any) => employmentId(s?.profile?.gid) === targetGid)) {
            throw Object.assign(Error('该好友已在本店在岗，无需重复招聘'), { code: 'RESTAURANT_ALREADY_HIRED' });
        }
    }
}

// Re-read raw candidates: the public DTO maps absent wages to 0 and can infer an NPC source.
export async function verifyOffer(target: any, policy: any, rpc: any) {
    const offerError = (detail: string) =>
        Object.assign(Error(`员工报价或候选已变化（${detail}）`), { code: 'RESTAURANT_OFFER_CHANGED' });
    const vacancyError = () =>
        Object.assign(Error('员工名额已变化'), { code: 'RESTAURANT_VACANCY_CHANGED' });
    const source = Number(target.source ?? 1);
    const employer = (await rpc('employOverview'))?.employer_state;
    if (!vacancy(employer?.staffs, Number(employer?.max_staffs), employer?.quotas, target.job)) throw vacancyError();
    const candidates = (await rpc('candidates'))?.candidates || [];
    let matches: any[] = [];
    if (source === 1) {
        if (employer.staffs.some((s: any) => Number(s.cfg_id) === Number(target.cfg_id))) throw vacancyError();
        matches = candidates.filter((c: any) => Number(c.cfg_id) === Number(target.cfg_id) &&
            isRawRobotCandidate(c) &&
            (Number(c.working_job) === 0 || Number(c.working_job) === Number(target.job)) && Number(c.state) === 1);
    } else if (source === 2) {
        const targetGid = employmentId(target.target_id);
        if (!targetGid || employer.staffs.some((s: any) => employmentId(s.profile?.gid) === targetGid)) throw vacancyError();
        matches = candidates.filter((c: any) => isRawFriendCandidate(c, targetGid) &&
            (Number(c.working_job) === 0 || Number(c.working_job) === Number(target.job)) && Number(c.state) === 1);
    } else {
        throw offerError('来源不支持');
    }
    if (matches.length === 0) throw offerError('候选已不可雇佣');
    if (matches.length > 1) throw offerError('候选重复');
    const costs = matches[0]?.hire_costs?.filter((t: any) => Number(t.tier_id) === Number(target.tier_id)) || [];
    if (costs.length !== 1) throw offerError('档位已变更');
    if (!Object.hasOwn(costs[0], 'wage') || String(costs[0].wage) !== String(policy.wage)) throw offerError('报价已变更');
    if (Number(costs[0].hire_sec) !== policy.seconds) throw offerError('时长已变更');
    if (employmentId(getUserState().gid) !== policy.gid) throw offerError('账号已变更');
}

export function confirmHire(target: any, reply: any, policy: any) {
    const end = matchingEmployee(target, reply);
    if (!end) throw Object.assign(Error('自动雇佣结果未确认，请核对在岗员工和费用'), { outcomeUnknown: true });
    policy.end = end;
    policy.hiredStaff = reply?.results?.[0]?.staff || null;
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
    durationSec: number;
    hours: number;
    gradeGain: number;
    newTypeCount: number;
    peakGrade: number;
    exactRoleMatch: number;
    roleSpecialistCompetition: number;
    hasMatchingBuff: number;
    backupGrade: number;
    specialty: string;
    tier: 1 | 2 | 3;
    isPlaceholderFallback: boolean;
}

export interface DismissReplacePlan {
    dismissEmploymentId: string;
    dismissName: string;
    dismissRole: number;
    dismissPriority: 0 | 1 | 2 | 3;
    dismissIsRobot: 0 | 1;
    dismissIsPlaceholder: boolean;
    dismissReason: string;
    dismissMaxGrade: number;
    dismissExpireAtMs: number;
    preMove?: {
        employmentId: string;
        name: string;
        fromRole: StaffRole;
        toRole: StaffRole;
    };
    hire: HirePlanChoice;
}

export interface StaffCountdownWatch {
    key: string;
    kind?: 'employee_expire' | 'candidate_ready';
    employmentId?: string;
    isPlaceholder?: boolean;
    source: 1 | 2;
    cfg: number;
    targetId: string;
    name: string;
    state: 2 | 3;
    availableUntilMs: number;
    endAtMs?: number;
    role: number;
    peakGrade: number;
    gradeGain: number;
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

const VALID_HIRE_HOURS = [6, 12, 24] as const;
const MAX_AUTO_DISMISS_PER_ROUND = 2;

function validHireHours(value: unknown, fallback: number): number {
    const n = Number(value);
    return VALID_HIRE_HOURS.includes(n as any) ? n : fallback;
}

/** 按特长净增益最高品阶解析目标招聘时长（小时）；关闭按等级匹配时沿用统一班次。 */
export function resolveTargetHireHours(auto: any, effectiveGrade: number): number {
    const baseHours = validHireHours(auto?.restaurant_hire_hours, 6);
    if (auto?.restaurant_hire_duration_by_grade !== true) return baseHours;
    if (effectiveGrade >= 3) return validHireHours(auto?.restaurant_hire_hours_grade3, 24);
    if (effectiveGrade === 2) return validHireHours(auto?.restaurant_hire_hours_grade2, 12);
    if (effectiveGrade === 1) return validHireHours(auto?.restaurant_hire_hours_grade1, 6);
    return validHireHours(auto?.restaurant_hire_hours_grade0, 6);
}

/** 为候选人选择最接近目标时长且符合单次/余额预算的可用档位；开启降级时按 targetHours -> 12 -> 6 向下回落。 */
export function selectHireTierForCandidate(
    options: any[],
    targetHours: number,
    budget: { cap: number; perAction: number; availableCoins: number },
    allowFallback: boolean,
): { optionId: number; wage: number; durationSec: number; hours: number } | null {
    const affordable = (Array.isArray(options) ? options : []).filter((tier: any) => {
        const wage = Number(tier?.wage);
        const durationSec = Number(tier?.durationSec);
        const optionId = Number(tier?.optionId);
        if (!tier?.wagePresent || !positive(optionId)) return false;
        if (![21600, 43200, 86400].includes(durationSec)) return false;
        if (wage === 0) return true;
        if (!positive(wage) || !positive(budget.cap) || wage > budget.cap) return false;
        if (budget.perAction > 0 && wage > budget.perAction) return false;
        return wage <= budget.availableCoins;
    });
    if (!affordable.length) return null;

    const preferredHours = allowFallback
        ? [24, 12, 6].filter(h => h <= targetHours)
        : [targetHours];

    for (const h of preferredHours) {
        const matches = affordable
            .filter((t: any) => Number(t.durationSec) === h * 3600)
            .sort((a: any, b: any) => Number(a.wage) - Number(b.wage));
        if (matches.length) {
            return {
                optionId: Number(matches[0].optionId),
                wage: Number(matches[0].wage),
                durationSec: h * 3600,
                hours: h,
            };
        }
    }
    return null;
}

function collectBuffsFromEmployees(employees: any[]): Map<number, { grade: number; effectValue: number }> {
    const active = new Map<number, { grade: number; effectValue: number }>();
    for (const emp of employees || []) {
        if (emp?.expired) continue;
        const role = Number(emp?.role ?? emp?.job);
        for (const b of emp?.buffs || []) {
            if (!buffMatchesRole(b, role)) continue;
            const type = Number(b?.type);
            if (!positive(type)) continue;
            const grade = Math.max(0, Number(b?.grade) || 0);
            const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
            const prev = active.get(type);
            if (!prev || grade > prev.grade || (grade === prev.grade && effectValue > prev.effectValue)) {
                active.set(type, { grade, effectValue });
            }
        }
    }
    return active;
}

function clearSeatLocksForRole(data: Record<string, number>, role: number): void {
    const prefix = role > 0 ? `seat:${role}:` : 'seat:';
    for (const key of Object.keys(data)) {
        if (key.startsWith(prefix)) delete data[key];
    }
}

/** 手动解雇员工后清理对应岗位的本地席位冷却锁及占位记录，避免后续自动招聘无法补位。 */
export function clearSeatLocksOnManualDismiss(role = 0, dismissedEmploymentId = ''): void {
    const { data, placeholders, save } = history();
    const before = Object.keys(data).length;
    clearSeatLocksForRole(data, isStaffRole(role) ? role : 0);
    const removedPlaceholder = dismissedEmploymentId
        ? removePlaceholderForEmploymentId(placeholders, dismissedEmploymentId)
        : false;
    if (Object.keys(data).length !== before || removedPlaceholder) save();
}

function sourcePreferenceRank(source: number): number {
    if (source === 2) return 0;
    if (source === 1) return 1;
    return 2;
}

function stableCandidateKey(choice: { source: number; targetId?: string; cfg?: number }): string {
    return choice.source === 2 ? `f:${choice.targetId || ''}` : `n:${choice.cfg || 0}`;
}

/** 根据当前在岗空位、灶台配比、已激活特长、候选人特长品阶与岗位对口关系，选出最优的单次雇佣方案（3 级分层）。 */
export function selectBestHirePlan(
    state: any,
    auto: any,
    ctx: {
        gid: string;
        lockedSeats?: Record<string, number>;
        availableCoins: number;
        nowMs?: number;
        cooldownKeys?: Set<string>;
    },
): HirePlanChoice | null {
    const roles: number[] = Array.isArray(auto?.restaurant_hire_roles) ? auto.restaurant_hire_roles : [1, 2, 3];
    const baseHours = auto?.restaurant_hire_hours ?? 6;
    const cap = auto?.restaurant_hire_limit ?? 0;
    const perAction = auto?.restaurant_coin_limit ?? 0;
    const requireSpecialty = auto?.restaurant_auto_hire_require_specialty === true;
    const allowNoBuff = !requireSpecialty && auto?.restaurant_hire_allow_no_buff !== false;
    const durationByGrade = auto?.restaurant_hire_duration_by_grade === true;
    const minGrade = Number(auto?.restaurant_dismiss_min_grade) === 3 ? 3 : 2;
    if (![6, 12, 24].includes(baseHours) || !roles.length || !state?.employ) return null;

    const targets = computeRoleTargets(state, roles);
    const lockedSeats = ctx.lockedSeats || {};
    const nowMs = positive(Number(ctx.nowMs)) ? Number(ctx.nowMs) : currentNowMs();
    const openRoles: Array<{ role: number; count: number; seat: string }> = [];
    for (const role of [...new Set(roles)]) {
        if (![1, 2, 3].includes(role)) continue;
        if (!vacancy(state.employees, state.employ.capacity, state.employ.slots, role)) continue;
        const count = (state.employees || []).filter((s: any) => Number(s.role) === role).length;
        if (targets && count >= targets[role as 1 | 2 | 3]) continue;
        const seat = `seat:${role}:${count}`;
        const exp = Number(lockedSeats[seat] || 0);
        if (exp > nowMs && exp <= nowMs + SEAT_DEBOUNCE_MS) continue;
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
    const cooldownKeys = ctx.cooldownKeys;

    const rawChoices: HirePlanChoice[] = [];
    for (const c of state.candidates || []) {
        if (Number(c.state) !== 1) continue;
        let source: 1 | 2;
        let cfg = 0;
        let targetId = '';
        if (isRobotCandidate(c)) {
            if (employedCfgIds.has(Number(c.staffCfgId))) continue;
            source = 1;
            cfg = Number(c.staffCfgId);
        } else if (Number(c.type ?? c.person?.source) === 2) {
            const friendGid = employmentId(c.person?.uid);
            if (!friendGid || hasBrief(c.employerShop) || blockedGids.has(friendGid) || employedFriendGids.has(friendGid)) continue;
            source = 2;
            targetId = friendGid;
        } else {
            continue;
        }

        const candKey = source === 2 ? `f:${targetId}` : `n:${cfg}`;
        if (cooldownKeys?.has(candKey)) continue;

        for (const open of openRoles) {
            const workingJob = Number(c.workingJob || 0);
            if (workingJob > 0 && workingJob !== open.role) continue;
            const score = evaluateBuffsForRole(c.buffs || [], open.role, activeByType);
            const tierLevel: 1 | 2 | 3 = score.gradeGain > 0
                ? (score.peakGrade >= minGrade ? 1 : 2)
                : 3;
            const isPlaceholderFallback = tierLevel === 3;
            if (requireSpecialty && tierLevel !== 1) continue;
            if (!allowNoBuff && isPlaceholderFallback) continue;

            const effectiveGrade = score.gradeGain > 0 ? score.peakGrade : 0;
            const targetHours = resolveTargetHireHours(auto, effectiveGrade);
            const tier = selectHireTierForCandidate(
                c.options || [],
                targetHours,
                { cap, perAction, availableCoins: ctx.availableCoins },
                durationByGrade,
            );
            if (!tier) continue;

            rawChoices.push({
                source: source as 1 | 2,
                role: open.role,
                roleCount: open.count,
                seat: open.seat,
                cfg,
                targetId,
                name: String(c.name || (cfg > 0 ? `员工 ${cfg}` : `好友 ${targetId}`)),
                optionId: tier.optionId,
                wage: tier.wage,
                durationSec: tier.durationSec,
                hours: tier.hours,
                gradeGain: score.gradeGain,
                newTypeCount: score.newTypeCount,
                peakGrade: score.peakGrade,
                exactRoleMatch: score.exactRoleMatch,
                roleSpecialistCompetition: 0,
                hasMatchingBuff: score.hasMatchingBuff,
                backupGrade: score.backupGrade,
                specialty: score.specialty,
                tier: tierLevel,
                isPlaceholderFallback,
            });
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
            set.add(stableCandidateKey(ch));
        }
    }
    for (const ch of rawChoices) {
        if (!ch.exactRoleMatch && ch.hasMatchingBuff) {
            ch.roleSpecialistCompetition = specialistsPerRole.get(ch.role)?.size || 0;
        }
    }

    rawChoices.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.tier < 3) {
            return b.gradeGain - a.gradeGain
                || b.newTypeCount - a.newTypeCount
                || b.peakGrade - a.peakGrade
                || b.exactRoleMatch - a.exactRoleMatch
                || a.roleSpecialistCompetition - b.roleSpecialistCompetition
                || sourcePreferenceRank(a.source) - sourcePreferenceRank(b.source)
                || a.roleCount - b.roleCount
                || a.wage - b.wage
                || b.durationSec - a.durationSec
                || stableCandidateKey(a).localeCompare(stableCandidateKey(b));
        }
        return b.hasMatchingBuff - a.hasMatchingBuff
            || b.backupGrade - a.backupGrade
            || sourcePreferenceRank(a.source) - sourcePreferenceRank(b.source)
            || a.roleCount - b.roleCount
            || a.wage - b.wage
            || a.durationSec - b.durationSec
            || stableCandidateKey(a).localeCompare(stableCandidateKey(b));
    });
    return rawChoices[0] || null;
}

/**
 * 满员（或无直接可雇空位）时，评估是否存在值得「解雇旧员工 + 雇佣高阶特长候选」的净提升方案。
 * 淘汰优先级：
 * 0) 占位员工（本地占位记录或无特长机器人，受 restaurant_auto_replace_placeholder 控制，不受 restaurant_auto_dismiss=false 阻断）；
 * 1) 无有效特长员工；
 * 2) 全部有效特长已被其他在岗员工覆盖或被新候选人同类型严格升级的员工；
 * 3) 低阶特长员工（严格低于门槛品阶及新候选品阶）。
 * 绝不解雇会造成任何特长丢失或降级的核心员工，绝不因无特长候选辞退任何员工，且必须在解雇前确认新候选人预算充足。
 */
export function selectBestDismissReplacePlan(
    state: any,
    auto: any,
    ctx: {
        gid: string;
        availableCoins: number;
        placeholders?: Record<string, PlaceholderEntry>;
        cooldownKeys?: Set<string>;
    },
): DismissReplacePlan | null {
    const allowFullDismiss = auto?.restaurant_auto_dismiss === true;
    const allowReplacePlaceholder = auto?.restaurant_auto_replace_placeholder !== false;
    const roles: number[] = Array.isArray(auto?.restaurant_hire_roles) ? auto.restaurant_hire_roles : [1, 2, 3];
    const allowedRoles = [...new Set(roles.map(Number).filter(isStaffRole))];
    const baseHours = auto?.restaurant_hire_hours ?? 6;
    const cap = auto?.restaurant_hire_limit ?? 0;
    const perAction = auto?.restaurant_coin_limit ?? 0;
    const durationByGrade = auto?.restaurant_hire_duration_by_grade === true;
    const minGrade = Number(auto?.restaurant_dismiss_min_grade) === 3 ? 3 : 2;
    if (![6, 12, 24].includes(baseHours) || !allowedRoles.length || !state?.employ) return null;

    const employees = Array.isArray(state.employees) ? state.employees : [];
    const candidates = Array.isArray(state.candidates) ? state.candidates : [];
    if (!employees.length || !candidates.length) return null;

    const blockedGids = new Set((auto?.restaurant_friend_blacklist || []).map(employmentId).filter(Boolean));
    if (ctx.gid) blockedGids.add(ctx.gid);
    const employedCfgIds = new Set(employees.map((s: any) => Number(s.staffCfgId)).filter(positive));
    const employedFriendGids = new Set(employees.map((s: any) => employmentId(s.person?.uid)).filter(Boolean));
    const currentActive = collectActiveBuffs(state);
    const placeholders = ctx.placeholders || {};
    const cooldownKeys = ctx.cooldownKeys;

    const dismissibleEmployees = employees.filter((emp: any) =>
        Boolean(employmentId(emp?.employmentId ?? emp?.employment_id))
        && emp?.expired !== true
        && isStaffRole(Number(emp?.role ?? emp?.job)),
    );
    if (!dismissibleEmployees.length) return null;
    if (!allowFullDismiss && !(allowReplacePlaceholder && dismissibleEmployees.some((emp: any) => isPlaceholderEmployee(emp, placeholders)))) {
        return null;
    }

    const slots = Array.isArray(state.employ.slots) ? state.employ.slots : [];
    const capacity = Number(state.employ.capacity || 0);
    if (!positive(capacity)) return null;

    const plans: DismissReplacePlan[] = [];

    for (const c of candidates) {
        if (Number(c.state) !== 1) continue;
        let source: 1 | 2;
        let cfg = 0;
        let targetId = '';
        if (isRobotCandidate(c)) {
            if (employedCfgIds.has(Number(c.staffCfgId))) continue;
            source = 1;
            cfg = Number(c.staffCfgId);
        } else if (Number(c.type ?? c.person?.source) === 2) {
            const friendGid = employmentId(c.person?.uid);
            if (!friendGid || hasBrief(c.employerShop) || blockedGids.has(friendGid) || employedFriendGids.has(friendGid)) continue;
            source = 2;
            targetId = friendGid;
        } else {
            continue;
        }

        const candKey = source === 2 ? `f:${targetId}` : `n:${cfg}`;
        if (cooldownKeys?.has(candKey)) continue;

        const workingJob = Number(c.workingJob || 0);
        const candRoles = allowedRoles.filter(r => workingJob === 0 || workingJob === r);
        if (!candRoles.length) continue;

        for (const candRole of candRoles) {
            const scoreVsCurrent = evaluateBuffsForRole(c.buffs || [], candRole, currentActive);
            if (scoreVsCurrent.gradeGain <= 0 || scoreVsCurrent.peakGrade < minGrade) continue;

            const targetHours = resolveTargetHireHours(auto, scoreVsCurrent.peakGrade);
            const tier = selectHireTierForCandidate(
                c.options || [],
                targetHours,
                { cap, perAction, availableCoins: ctx.availableCoins },
                durationByGrade,
            );
            if (!tier) continue;

            // 构建新候选人在目标岗位上带来的特长映射，用于判断旧员工特长是否会被新候选人严格升级。
            const candBuffByType = new Map<number, { grade: number; effectValue: number }>();
            for (const b of c.buffs || []) {
                if (!buffMatchesRole(b, candRole)) continue;
                const type = Number(b?.type);
                if (!positive(type)) continue;
                const grade = Math.max(1, Number(b?.grade) || 1);
                const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
                const prev = candBuffByType.get(type);
                if (!prev || grade > prev.grade || (grade === prev.grade && effectValue > prev.effectValue)) {
                    candBuffByType.set(type, { grade, effectValue });
                }
            }

            for (const emp of dismissibleEmployees) {
                const empId = employmentId(emp.employmentId ?? emp.employment_id);
                const empRole = Number(emp.role ?? emp.job);
                const empBuffs = Array.isArray(emp.buffs) ? emp.buffs : [];
                const empIsRobot = isRobotEmployee(emp);
                const empIsPlaceholder = isPlaceholderEmployee(emp, placeholders);
                const activeEmpBuffs = empBuffs.filter((b: any) => buffMatchesRole(b, empRole));
                const anyAllowedBuff = empBuffs.some((b: any) => allowedRoles.some(r => buffMatchesRole(b, r)));

                let dismissPriority: 0 | 1 | 2 | 3 | null = null;
                let dismissReason = '';
                let dismissMaxGrade = 0;

                if (empIsPlaceholder) {
                    if (!allowReplacePlaceholder && !allowFullDismiss) continue;
                    dismissPriority = 0;
                    dismissReason = empIsRobot ? '无特长机器人占位' : '占位员工待替换';
                    dismissMaxGrade = 0;
                } else {
                    if (!allowFullDismiss) continue;
                    if (!activeEmpBuffs.length && !anyAllowedBuff) {
                        dismissPriority = 1;
                        dismissReason = empIsRobot ? '无特长机器人占位' : '无有效特长';
                        dismissMaxGrade = 0;
                    } else {
                        const others = employees.filter((other: any) => other !== emp && !other?.expired);
                        const othersActive = collectBuffsFromEmployees(others);
                        let safeToDismiss = true;
                        let allCoveredByOthers = true;
                        for (const b of activeEmpBuffs) {
                            const type = Number(b?.type);
                            const grade = Math.max(1, Number(b?.grade) || 1);
                            const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
                            if (grade > dismissMaxGrade) dismissMaxGrade = grade;
                            const other = othersActive.get(type);
                            const coveredByOther = Boolean(
                                other && (other.grade > grade || (other.grade === grade && other.effectValue >= effectValue)),
                            );
                            if (!coveredByOther) {
                                allCoveredByOthers = false;
                                const incoming = candBuffByType.get(type);
                                const upgradedByIncoming = Boolean(incoming && incoming.grade > grade);
                                if (!upgradedByIncoming) {
                                    safeToDismiss = false;
                                }
                            }
                        }
                        if (safeToDismiss) {
                            dismissPriority = !activeEmpBuffs.length ? 1 : 2;
                            dismissReason = !activeEmpBuffs.length
                                ? '当前岗位特长未生效'
                                : allCoveredByOthers ? '特长重复低阶' : '同特长低阶升级替换';
                        } else if (allowFullDismiss && dismissMaxGrade > 0 && dismissMaxGrade < minGrade && dismissMaxGrade < scoreVsCurrent.peakGrade) {
                            // 仅当在岗员工最高特长严格低于门槛品阶及新候选品阶时，作为兜底第 3 优先级替换，绝不解雇核心高阶员工。
                            dismissPriority = 3;
                            dismissReason = `低阶特长（${dismissMaxGrade}级）替换为高阶特长`;
                        } else {
                            continue;
                        }
                    }
                }

                // 模拟解雇后的阵容与岗位空位；若跨岗位裁员（如解雇无特长服务员、拟招 3 级厨师/安保），
                // 支持先将目标岗位中一位不损失核心特长的可换岗员工调到被腾空岗位（preMove），再雇佣新候选人。
                const employeesAfter = employees.filter((x: any) => x !== emp);
                const slotsAfter = slots.map((q: any) => (
                    Number(q?.role ?? q?.job) === empRole
                        ? { ...q, count: Math.max(0, Number(q.count) - 1) }
                        : q
                ));
                const stateAfter = {
                    ...state,
                    employees: employeesAfter,
                    employ: { ...state.employ, slots: slotsAfter },
                };
                const targetsAfter = computeRoleTargets(stateAfter, allowedRoles);
                let countAfterInCandRole = employeesAfter.filter((s: any) => Number(s?.role ?? s?.job) === candRole).length;
                let preMove: DismissReplacePlan['preMove'] = undefined;
                const directOpen = vacancy(employeesAfter, capacity, slotsAfter, candRole)
                    && (!targetsAfter || countAfterInCandRole < targetsAfter[candRole as 1 | 2 | 3]);

                if (!directOpen) {
                    if (empRole === candRole || !isStaffRole(empRole) || !allowedRoles.includes(empRole)) continue;
                    if (!vacancy(employeesAfter, capacity, slotsAfter, empRole)) continue;
                    const movers = employeesAfter.filter((m: any) =>
                        Number(m?.role ?? m?.job) === candRole
                        && m?.expired !== true
                        && m?.canChangeJob !== false
                        && m?.can_change_job !== false
                        && Boolean(employmentId(m?.employmentId ?? m?.employment_id)),
                    );
                    let bestMover: { emp: any; id: string; score: number } | null = null;
                    for (const m of movers) {
                        const mId = employmentId(m.employmentId ?? m.employment_id);
                        const employeesAfterMove = employeesAfter.map((x: any) => (
                            x === m ? { ...x, role: empRole, job: empRole } : x
                        ));
                        const slotsAfterMove = slotsAfter.map((q: any) => {
                            const r = Number(q?.role ?? q?.job);
                            if (r === candRole) return { ...q, count: Math.max(0, Number(q.count) - 1) };
                            if (r === empRole) return { ...q, count: Number(q.count) + 1 };
                            return q;
                        });
                        if (!vacancy(employeesAfterMove, capacity, slotsAfterMove, candRole)) continue;
                        const stateAfterMove = {
                            ...state,
                            employees: employeesAfterMove,
                            employ: { ...state.employ, slots: slotsAfterMove },
                        };
                        const targetsAfterMove = computeRoleTargets(stateAfterMove, allowedRoles);
                        const countAfterMove = employeesAfterMove.filter((s: any) => Number(s?.role ?? s?.job) === candRole).length;
                        if (targetsAfterMove && countAfterMove >= targetsAfterMove[candRole as 1 | 2 | 3]) continue;

                        // 确保调出该员工不会丢失任何未被其他员工或新候选人覆盖的专岗特长
                        const afterMoveBuffs = collectBuffsFromEmployees(employeesAfterMove);
                        let safeMove = true;
                        for (const b of m.buffs || []) {
                            if (!buffMatchesRole(b, candRole) || buffMatchesRole(b, empRole)) continue;
                            const type = Number(b?.type);
                            const grade = Math.max(1, Number(b?.grade) || 1);
                            const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
                            const kept = afterMoveBuffs.get(type);
                            const coveredByKept = Boolean(
                                kept && (kept.grade > grade || (kept.grade === grade && kept.effectValue >= effectValue)),
                            );
                            const incoming = candBuffByType.get(type);
                            const coveredByIncoming = Boolean(
                                incoming && (incoming.grade > grade || (incoming.grade === grade && incoming.effectValue >= effectValue)),
                            );
                            if (!coveredByKept && !coveredByIncoming) {
                                safeMove = false;
                                break;
                            }
                        }
                        if (!safeMove) continue;
                        const mScore = roleBuffScore(m.buffs, candRole) - roleBuffScore(m.buffs, empRole);
                        if (!bestMover || mScore < bestMover.score || (mScore === bestMover.score && mId < bestMover.id)) {
                            bestMover = { emp: m, id: mId, score: mScore };
                        }
                    }
                    if (!bestMover) continue;
                    preMove = {
                        employmentId: bestMover.id,
                        name: String(bestMover.emp?.name || bestMover.emp?.person?.name || `员工 #${bestMover.id}`),
                        fromRole: candRole,
                        toRole: empRole,
                    };
                    countAfterInCandRole = Math.max(0, countAfterInCandRole - 1);
                }

                const expireAtMs = Number(emp?.expireAtMs || tsMs(emp?.expireAt) || 0);
                plans.push({
                    dismissEmploymentId: empId,
                    dismissName: String(emp?.name || emp?.person?.name || `员工 #${empId}`),
                    dismissRole: empRole,
                    dismissPriority,
                    dismissIsRobot: empIsRobot ? 0 : 1,
                    dismissIsPlaceholder: empIsPlaceholder,
                    dismissReason,
                    dismissMaxGrade,
                    dismissExpireAtMs: expireAtMs > 0 ? expireAtMs : Number.MAX_SAFE_INTEGER,
                    ...(preMove ? { preMove } : {}),
                    hire: {
                        source: source as 1 | 2,
                        role: candRole,
                        roleCount: countAfterInCandRole,
                        seat: `seat:${candRole}:${countAfterInCandRole}`,
                        cfg,
                        targetId,
                        name: String(c.name || (cfg > 0 ? `员工 ${cfg}` : `好友 ${targetId}`)),
                        optionId: tier.optionId,
                        wage: tier.wage,
                        durationSec: tier.durationSec,
                        hours: tier.hours,
                        gradeGain: scoreVsCurrent.gradeGain,
                        newTypeCount: scoreVsCurrent.newTypeCount,
                        peakGrade: scoreVsCurrent.peakGrade,
                        exactRoleMatch: scoreVsCurrent.exactRoleMatch,
                        roleSpecialistCompetition: 0,
                        hasMatchingBuff: scoreVsCurrent.hasMatchingBuff,
                        backupGrade: scoreVsCurrent.backupGrade,
                        specialty: scoreVsCurrent.specialty,
                        tier: 1,
                        isPlaceholderFallback: false,
                    },
                });
            }
        }
    }

    if (!plans.length) return null;
    plans.sort((a, b) =>
        b.hire.gradeGain - a.hire.gradeGain
        || b.hire.peakGrade - a.hire.peakGrade
        || a.dismissPriority - b.dismissPriority
        || a.dismissIsRobot - b.dismissIsRobot
        || a.dismissMaxGrade - b.dismissMaxGrade
        || a.dismissExpireAtMs - b.dismissExpireAtMs
        || sourcePreferenceRank(a.hire.source) - sourcePreferenceRank(b.hire.source)
        || a.hire.wage - b.hire.wage,
    );
    return plans[0] || null;
}

const watchedCountdownsByGid = new Map<string, Map<string, StaffCountdownWatch>>();
const allStaffWatchesByGid = new Map<string, StaffCountdownWatch[]>();
const staffAutoStatusByGid = new Map<string, StaffAutoStatus>();
const targetCooldownByGid = new Map<string, Map<string, number>>();
const wakeRetryStateByGid = new Map<string, { targetKey: string; count: number }>();

/** 获取当前已记录的高阶候选倒计时列表（按最早可雇时间排序）。 */
export function getStaffCountdownWatches(gid?: string): StaffCountdownWatch[] {
    if (gid) {
        const map = watchedCountdownsByGid.get(String(gid));
        return map ? [...map.values()].sort((a, b) => a.availableUntilMs - b.availableUntilMs) : [];
    }
    const all: StaffCountdownWatch[] = [];
    for (const map of watchedCountdownsByGid.values()) all.push(...map.values());
    return all.sort((a, b) => a.availableUntilMs - b.availableUntilMs);
}

/** 获取全部倒计时观察项（含在岗员工到期与高阶候选休息/打工结束）。 */
export function getAllStaffCountdownWatches(gid?: string): StaffCountdownWatch[] {
    if (gid) return [...(allStaffWatchesByGid.get(String(gid)) || [])];
    const all: StaffCountdownWatch[] = [];
    for (const list of allStaffWatchesByGid.values()) all.push(...list);
    return all.sort((a, b) => a.availableUntilMs - b.availableUntilMs);
}

export function getStaffAutoStatus(gid?: string): StaffAutoStatus | null {
    const key = String(gid || employmentId(getUserState().gid) || '');
    if (key && staffAutoStatusByGid.has(key)) return staffAutoStatusByGid.get(key) || null;
    if (!gid && staffAutoStatusByGid.size === 1) return [...staffAutoStatusByGid.values()][0] || null;
    return null;
}

export function clearStaffAutoStatus(gid?: string): void {
    if (gid) {
        staffAutoStatusByGid.delete(String(gid));
        allStaffWatchesByGid.delete(String(gid));
        wakeRetryStateByGid.delete(String(gid));
        targetCooldownByGid.delete(String(gid));
    } else {
        staffAutoStatusByGid.clear();
        allStaffWatchesByGid.clear();
        wakeRetryStateByGid.clear();
        targetCooldownByGid.clear();
    }
}

/** 清理已记录的高阶候选倒计时（关闭自动化、切号或停止调度时调用）。 */
export function clearStaffCountdownWatches(gid?: string): void {
    if (gid) {
        watchedCountdownsByGid.delete(String(gid));
        allStaffWatchesByGid.delete(String(gid));
        wakeRetryStateByGid.delete(String(gid));
    } else {
        watchedCountdownsByGid.clear();
        allStaffWatchesByGid.clear();
        wakeRetryStateByGid.clear();
    }
}

export function markTargetCooldown(gid: string, candKey: string, nowMs = currentNowMs(), durationMs = TARGET_COOLDOWN_MS): void {
    if (!gid || !candKey) return;
    let map = targetCooldownByGid.get(gid);
    if (!map) {
        map = new Map();
        targetCooldownByGid.set(gid, map);
    }
    map.set(candKey, nowMs + durationMs);
}

export function getActiveTargetCooldowns(gid: string, nowMs = currentNowMs()): Set<string> {
    const map = targetCooldownByGid.get(gid);
    const active = new Set<string>();
    if (!map) return active;
    for (const [key, expires] of map.entries()) {
        if (expires > nowMs) active.add(key);
        else map.delete(key);
    }
    return active;
}

function hasReplaceableStaffForCountdown(
    state: any,
    auto: any,
    allowedRoles: StaffRole[],
    minGrade: number,
    placeholders?: Record<string, PlaceholderEntry>,
): boolean {
    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const capacity = Number(state?.employ?.capacity || 0);
    if (!positive(capacity)) return false;
    if (employees.length < capacity) return true;
    const allowFullDismiss = auto?.restaurant_auto_dismiss === true;
    const allowReplacePlaceholder = auto?.restaurant_auto_replace_placeholder !== false;
    const activeEmployees = employees.filter((emp: any) =>
        Boolean(employmentId(emp?.employmentId ?? emp?.employment_id))
        && emp?.expired !== true
        && isStaffRole(Number(emp?.role ?? emp?.job)),
    );
    for (const emp of activeEmployees) {
        if (isPlaceholderEmployee(emp, placeholders)) {
            if (allowReplacePlaceholder || allowFullDismiss) return true;
            continue;
        }
        const empRole = Number(emp.role ?? emp.job);
        const empBuffs = Array.isArray(emp.buffs) ? emp.buffs : [];
        const activeEmpBuffs = empBuffs.filter((b: any) => buffMatchesRole(b, empRole));
        const anyAllowedBuff = empBuffs.some((b: any) => allowedRoles.some(r => buffMatchesRole(b, r)));
        if (!activeEmpBuffs.length && !anyAllowedBuff) {
            if (allowFullDismiss || isRobotEmployee(emp)) return true;
            continue;
        }
        if (!allowFullDismiss) continue;
        const maxGrade = activeEmpBuffs.reduce((m: number, b: any) => Math.max(m, Math.max(1, Number(b?.grade) || 1)), 0);
        if (maxGrade < minGrade) return true;
        const othersActive = collectBuffsFromEmployees(employees.filter((o: any) => o !== emp && !o?.expired));
        const allCovered = activeEmpBuffs.every((b: any) => {
            const other = othersActive.get(Number(b?.type));
            const grade = Math.max(1, Number(b?.grade) || 1);
            const effectValue = Math.max(0, Number(b?.effectValue ?? b?.effect_value) || 0);
            return Boolean(other && (other.grade > grade || (other.grade === grade && other.effectValue >= effectValue)));
        });
        if (allCovered) return true;
    }
    return false;
}

/** 扫描当前在岗员工到期时间（含占位员工），用于在离岗后准点唤醒补位。 */
export function collectEmployeeExpireWatches(
    state: any,
    auto: any,
    ctx: { gid: string; nowMs?: number; placeholders?: Record<string, PlaceholderEntry> },
): StaffCountdownWatch[] {
    if (auto?.restaurant_auto_hire !== true || !state?.employ) return [];
    const nowMs = positive(Number(ctx.nowMs)) ? Number(ctx.nowMs) : currentNowMs();
    const employees = Array.isArray(state.employees) ? state.employees : [];
    const placeholders = ctx.placeholders || {};
    const list: StaffCountdownWatch[] = [];
    for (const emp of employees) {
        if (!emp || emp.expired) continue;
        const expireAtMs = Number(emp?.expireAtMs || tsMs(emp?.expireAt) || 0);
        if (!positive(expireAtMs) || expireAtMs <= nowMs || expireAtMs > nowMs + WEEK) continue;
        const empId = employmentId(emp?.employmentId ?? emp?.employment_id);
        const cfg = Number(emp?.staffCfgId ?? emp?.cfg_id ?? 0);
        const uid = employmentId(emp?.person?.uid ?? emp?.profile?.gid);
        const source: 1 | 2 = isRobotEmployee(emp) ? 1 : 2;
        const key = empId ? `emp:${empId}` : (source === 2 && uid ? `emp:f:${uid}` : `emp:n:${cfg}`);
        const role = Number(emp?.role ?? emp?.job ?? 0);
        const buffs = Array.isArray(emp?.buffs) ? emp.buffs : [];
        const peakGrade = buffs.reduce((m: number, b: any) => Math.max(m, Math.max(0, Number(b?.grade) || 0)), 0);
        list.push({
            key,
            kind: 'employee_expire',
            employmentId: empId || undefined,
            isPlaceholder: isPlaceholderEmployee(emp, placeholders),
            source,
            cfg,
            targetId: uid,
            name: String(emp?.name || emp?.person?.name || `员工 ${empId || cfg}`),
            state: 2,
            availableUntilMs: expireAtMs,
            endAtMs: expireAtMs,
            role,
            peakGrade,
            gradeGain: 0,
            specialty: buffs.map((b: any) => b?.name).filter(Boolean).join('、'),
        });
    }
    return list.sort((a, b) => a.availableUntilMs - b.availableUntilMs);
}

/**
 * 扫描人才市场中处于倒计时（打工中 state=2 / 休息中 state=3）的高阶特长候选人，
 * 返回值得在倒计时结束后自动唤醒并雇佣/替换的倒计时观察列表（按结束时间升序）。
 */
export function collectHighBuffCountdowns(
    state: any,
    auto: any,
    ctx: { gid: string; availableCoins?: number; nowMs?: number; placeholders?: Record<string, PlaceholderEntry> },
): StaffCountdownWatch[] {
    const roles: number[] = Array.isArray(auto?.restaurant_hire_roles) ? auto.restaurant_hire_roles : [1, 2, 3];
    const allowedRoles = [...new Set(roles.map(Number).filter(isStaffRole))];
    const baseHours = auto?.restaurant_hire_hours ?? 6;
    const cap = auto?.restaurant_hire_limit ?? 0;
    const perAction = auto?.restaurant_coin_limit ?? 0;
    const durationByGrade = auto?.restaurant_hire_duration_by_grade === true;
    const minGrade = Number(auto?.restaurant_dismiss_min_grade) === 3 ? 3 : 2;
    if (![6, 12, 24].includes(baseHours) || !allowedRoles.length || !state?.employ) return [];
    if (!hasReplaceableStaffForCountdown(state, auto, allowedRoles, minGrade, ctx.placeholders)) return [];

    const nowMs = positive(Number(ctx.nowMs)) ? Number(ctx.nowMs) : currentNowMs();
    const employees = Array.isArray(state.employees) ? state.employees : [];
    const blockedGids = new Set((auto?.restaurant_friend_blacklist || []).map(employmentId).filter(Boolean));
    if (ctx.gid) blockedGids.add(ctx.gid);
    const employedCfgIds = new Set(employees.map((s: any) => Number(s.staffCfgId)).filter(positive));
    const employedFriendGids = new Set(employees.map((s: any) => employmentId(s.person?.uid)).filter(Boolean));
    const activeByType = collectActiveBuffs(state);
    const byKey = new Map<string, StaffCountdownWatch>();

    for (const c of state.candidates || []) {
        const st = Number(c?.state);
        if (st !== 2 && st !== 3) continue;
        const availableUntilMs = Number(c?.availableUntilMs || tsMs(c?.availableUntil) || 0);
        if (!positive(availableUntilMs) || availableUntilMs <= nowMs || availableUntilMs > nowMs + WEEK) continue;

        let source: 1 | 2;
        let cfg = 0;
        let targetId = '';
        if (isRobotCandidate(c)) {
            if (employedCfgIds.has(Number(c.staffCfgId))) continue;
            source = 1;
            cfg = Number(c.staffCfgId);
        } else if (Number(c?.type ?? c?.person?.source) === 2) {
            const friendGid = employmentId(c?.person?.uid);
            if (!friendGid || blockedGids.has(friendGid) || employedFriendGids.has(friendGid)) continue;
            source = 2;
            targetId = friendGid;
        } else {
            continue;
        }

        const workingJob = Number(c?.workingJob || 0);
        const candRoles = allowedRoles.filter(r => workingJob === 0 || workingJob === r);
        if (!candRoles.length) continue;

        let bestForCand: StaffCountdownWatch | null = null;
        const key = source === 2 ? `f:${targetId}` : `n:${cfg}`;
        for (const role of candRoles) {
            const score = evaluateBuffsForRole(c.buffs || [], role, activeByType);
            if (score.gradeGain <= 0 || score.peakGrade < minGrade) continue;
            // 若协议返回了报价档位且提供了当前金币余额，先校验至少有一档在预算内，避免无意义的唤醒。
            if (Array.isArray(c.options) && c.options.length > 0 && ctx.availableCoins !== undefined) {
                const targetHours = resolveTargetHireHours(auto, score.peakGrade);
                const tier = selectHireTierForCandidate(
                    c.options,
                    targetHours,
                    { cap, perAction, availableCoins: ctx.availableCoins },
                    durationByGrade,
                );
                if (!tier) continue;
            }
            const candidateWatch: StaffCountdownWatch = {
                key,
                kind: 'candidate_ready',
                source,
                cfg,
                targetId,
                name: String(c.name || (cfg > 0 ? `员工 ${cfg}` : `好友 ${targetId}`)),
                state: st as 2 | 3,
                availableUntilMs,
                endAtMs: availableUntilMs,
                role,
                peakGrade: score.peakGrade,
                gradeGain: score.gradeGain,
                specialty: score.specialty,
            };
            if (!bestForCand
                || candidateWatch.gradeGain > bestForCand.gradeGain
                || (candidateWatch.gradeGain === bestForCand.gradeGain && candidateWatch.peakGrade > bestForCand.peakGrade)) {
                bestForCand = candidateWatch;
            }
        }
        if (!bestForCand) continue;
        const prev = byKey.get(key);
        if (!prev || bestForCand.availableUntilMs < prev.availableUntilMs || bestForCand.gradeGain > prev.gradeGain) {
            byKey.set(key, bestForCand);
        }
    }

    return [...byKey.values()].sort((a, b) =>
        a.availableUntilMs - b.availableUntilMs
        || b.peakGrade - a.peakGrade
        || b.gradeGain - a.gradeGain,
    );
}

/** 合并追踪「在岗员工到期」与「高阶候选打工/休息结束」两类倒计时，按最早到期时间升序返回。 */
export function collectStaffCountdownWatches(
    state: any,
    auto: any,
    ctx: { gid: string; availableCoins?: number; nowMs?: number; placeholders?: Record<string, PlaceholderEntry> },
): StaffCountdownWatch[] {
    const candidateWatches = collectHighBuffCountdowns(state, auto, ctx);
    const employeeWatches = collectEmployeeExpireWatches(state, auto, ctx);
    return [...candidateWatches, ...employeeWatches].sort((a, b) =>
        a.availableUntilMs - b.availableUntilMs
        || b.peakGrade - a.peakGrade
        || b.gradeGain - a.gradeGain,
    );
}

/** 自动解雇前复核在岗状态与待雇替换候选人报价，避免先裁员却雇不到人。 */
export async function verifyDismissStaff(staffId: string, policy: any, rpc: any) {
    const gid = employmentId(getUserState().gid);
    if (!policy || policy.gid !== gid || policy.employmentId !== staffId)
        throw Error('解雇员工或账号已变化');
    const overview = await rpc('employOverview');
    const employer = overview?.employer_state;
    const staffs = Array.isArray(employer?.staffs) ? employer.staffs : [];
    const staff = staffs.find((s: any) => employmentId(s?.employment_id ?? s?.employmentId) === staffId);
    if (!staff) throw Error('员工已不在岗，取消自动解雇');
    const endMs = tsMs(staff.end_at);
    if (positive(endMs) && endMs <= getServerTimeSec() * 1000)
        throw Error('员工已到期，无需解雇');

    if (policy.preMove) {
        const pm = policy.preMove;
        const mover = staffs.find((s: any) => employmentId(s?.employment_id ?? s?.employmentId) === pm.employmentId);
        if (!mover || mover.can_change_job === false || Number(mover.job ?? mover.role) !== Number(pm.fromRole)) {
            throw Error('跨岗调位员工状态已变化，取消自动解雇');
        }
    }

    if (policy.replacement) {
        const rep = policy.replacement;
        const candidates = (await rpc('candidates'))?.candidates || [];
        let matches: any[] = [];
        if (Number(rep.source) === 1) {
            matches = candidates.filter((c: any) => Number(c.cfg_id) === Number(rep.cfg) &&
                isRawRobotCandidate(c) &&
                (Number(c.working_job) === 0 || Number(c.working_job) === Number(rep.role)) && Number(c.state) === 1);
        } else if (Number(rep.source) === 2) {
            const targetGid = employmentId(rep.targetId);
            matches = candidates.filter((c: any) => isRawFriendCandidate(c, targetGid) &&
                (Number(c.working_job) === 0 || Number(c.working_job) === Number(rep.role)) && Number(c.state) === 1);
        }
        const costs = matches[0]?.hire_costs?.filter((t: any) => Number(t.tier_id) === Number(rep.optionId)) || [];
        if (matches.length !== 1 || costs.length !== 1 || !Object.hasOwn(costs[0], 'wage') ||
            String(costs[0].wage) !== String(rep.wage) || Number(costs[0].hire_sec) !== Number(rep.seconds)) {
            throw Error('替换候选人已变化或报价已变动，取消自动解雇');
        }
    }
    return { staff };
}

/** 校验 DismissStaff 回执中的员工编号，未确认时标记结果未知。 */
export function confirmDismissStaff(staffId: string, reply: any, policy: any) {
    const gotId = employmentId(reply?.employment_id ?? reply?.employmentId);
    if (!gotId || gotId !== staffId || (policy && policy.employmentId !== staffId))
        throw Object.assign(Error('解雇员工回执未确认，请核对在岗员工状态'), { outcomeUnknown: true });
}

const pushDedupeByGid = new Map<string, Map<string, number>>();
const PLACEHOLDER_NOTIFY_DEDUPE_MS = 30 * 60_000;
const BLOCKED_NOTIFY_DEDUPE_MS = 6 * 3600_000;
const URGENT_NOTIFY_DEDUPE_MS = 10 * 60_000;

function allowDedupedPush(gid: string, dedupeKey: string, ttlMs: number, nowMs: number): boolean {
    let map = pushDedupeByGid.get(gid);
    if (!map) {
        map = new Map();
        pushDedupeByGid.set(gid, map);
    }
    const prev = map.get(dedupeKey) || 0;
    if (prev > 0 && nowMs - prev < ttlMs) return false;
    map.set(dedupeKey, nowMs);
    return true;
}

export async function autoHire(auto: any, guard: any) {
    const roles: number[] = auto.restaurant_hire_roles ?? [1, 2, 3];
    const hours = auto.restaurant_hire_hours ?? 6;
    const minGrade = Number(auto?.restaurant_dismiss_min_grade) === 3 ? 3 : 2;
    if (auto.restaurant_auto_hire !== true || ![6, 12, 24].includes(hours) || !Array.isArray(roles) || !roles.length) {
        const curGid = employmentId(getUserState().gid);
        if (curGid) {
            staffAutoStatusByGid.set(curGid, {
                status: auto.restaurant_auto_hire !== true ? 'idle' : 'blocked',
                reasonCode: auto.restaurant_auto_hire !== true ? '' : 'no_role_enabled',
                reasonText: auto.restaurant_auto_hire !== true ? '自动雇佣未开启' : '未选择允许自动雇佣的岗位',
                updatedAtMs: currentNowMs(),
                nextWakeAtMs: 0,
                placeholderCount: 0,
            });
        }
        return skipped('未开启自动雇佣或未选择岗位');
    }
    const { getRestaurantState, operateRestaurant } = require('./index');
    const { gid, data, placeholders, save } = history();
    const notices: string[] = [];
    const notifications: Array<{ type: 'restaurant_staff_hired' | 'restaurant_staff_blocked'; title: string; content: string }> = [];
    const inFlightTargets = new Set<string>();
    const maxRounds = 10;
    let lastSkip = '没有符合岗位、时长和费用限制的可雇佣员工';
    let explicitReasonCode: StaffAutoReasonCode = '';
    let explicitReasonText = '';
    let explicitStatus: StaffAutoStatus['status'] | '' = '';
    let lastAction: StaffAutoStatus['lastAction'] = null;
    let rebalanced = false;
    let dismissCount = 0;
    let offerChangeRetries = 0;
    let lastOfferChangeReason = '';
    const MAX_OFFER_CHANGE_RETRIES = 3;
    let lastState: any = null;
    let lastAvailableCoins: number | undefined = undefined;

    for (let step = 0; step < maxRounds; step++) {
        let state = await getRestaurantState('work');
        if (!state?.exists || !state.employ) {
            if (notices.length) break;
            explicitStatus = 'blocked';
            explicitReasonCode = 'market_unavailable';
            explicitReasonText = '获取人才市场数据失败，将在下次刷新自动重试。';
            break;
        }
        lastState = state;
        const nowMs = currentNowMs();
        // 清理已离岗/过期占位记录
        const activeEmps = (Array.isArray(state.employees) ? state.employees : []).filter((e: any) => e && !e.expired);
        let pruned = false;
        for (const [pKey, entry] of Object.entries(placeholders)) {
            const endMs = Number(entry?.endAtMs || 0);
            const stillHere = activeEmps.some((emp: any) =>
                employeePlaceholderKeys(emp).includes(pKey)
                || (entry?.employmentId && employmentId(emp?.employmentId ?? emp?.employment_id) === entry.employmentId),
            );
            if ((endMs > 0 && endMs <= nowMs) || (activeEmps.length > 0 && !stillHere)) {
                delete placeholders[pKey];
                pruned = true;
            }
        }
        if (pruned) save();

        if (!rebalanced) {
            if (planRoleRebalance(state, roles).length) {
                const rebalance = await operateRestaurant('rebalanceStaffJobs', {
                    roles,
                    [AUTO_STAFF]: { gid, roles },
                });
                if (rebalance?.completed > 0) {
                    clearSeatLocksForRole(data, 0);
                    save();
                    if (rebalance.notice) notices.push(rebalance.notice);
                }
                state = await getRestaurantState('work');
                if (!state?.exists || !state.employ) {
                    if (notices.length) break;
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'market_unavailable';
                    explicitReasonText = '获取人才市场数据失败，将在下次刷新自动重试。';
                    break;
                }
                lastState = state;
            }
            rebalanced = true;
        }
        if (state.candidateError) {
            if (notices.length) break;
            explicitStatus = 'blocked';
            explicitReasonCode = 'market_unavailable';
            explicitReasonText = '获取人才市场数据失败，已进入自动重试退避，请稍后刷新查看。';
            break;
        }
        const availableCoins = await guard.availableCoins();
        lastAvailableCoins = availableCoins;
        const cooldownKeys = new Set<string>([...getActiveTargetCooldowns(gid, nowMs), ...inFlightTargets]);
        let best = selectBestHirePlan(state, auto, { gid, lockedSeats: data, availableCoins, nowMs, cooldownKeys });
        let replacedContext: {
            dismissName: string;
            dismissRole: number;
            dismissIsPlaceholder: boolean;
            dismissSpecialty: string;
        } | null = null;

        if (!best && dismissCount < MAX_AUTO_DISMISS_PER_ROUND) {
            const replacePlan = selectBestDismissReplacePlan(state, auto, { gid, availableCoins, placeholders, cooldownKeys });
            if (replacePlan) {
                const dismissPolicy: any = {
                    gid,
                    employmentId: replacePlan.dismissEmploymentId,
                    ...(replacePlan.preMove ? { preMove: replacePlan.preMove } : {}),
                    replacement: {
                        source: replacePlan.hire.source,
                        role: replacePlan.hire.role,
                        cfg: replacePlan.hire.cfg,
                        targetId: replacePlan.hire.targetId,
                        optionId: replacePlan.hire.optionId,
                        wage: replacePlan.hire.wage,
                        seconds: replacePlan.hire.durationSec,
                    },
                };
                const dismissedEmpObj = (state.employees || []).find(
                    (e: any) => employmentId(e?.employmentId ?? e?.employment_id) === replacePlan.dismissEmploymentId,
                );
                const dismissSpecialty = (dismissedEmpObj?.buffs || []).map((b: any) => b?.name).filter(Boolean).join('、') || '无特长';

                let dismissRes: any;
                try {
                    dismissRes = await guard.perform({
                        key: `dismiss:${replacePlan.dismissEmploymentId}`,
                        label: `解雇${roleName(replacePlan.dismissRole)}`,
                        currency: FOOD_COIN,
                        amount: 0,
                    }, () => operateRestaurant('dismissStaff', {
                        employmentId: replacePlan.dismissEmploymentId,
                        name: replacePlan.dismissName,
                        [AUTO_STAFF]: dismissPolicy,
                    }));
                } catch (err: any) {
                    const msg = String(err?.message || err || '');
                    // 占位替换复核失败：保持占位员工在岗不动，不视作严重异常
                    if (replacePlan.dismissIsPlaceholder && /替换候选人已变化|报价已变动|不可雇佣|已变化/.test(msg)) {
                        explicitStatus = 'placeholder_waiting';
                        explicitReasonCode = 'replacement_candidate_unavailable';
                        explicitReasonText = `目标高阶候选人【${replacePlan.hire.name}】复核时已不可雇佣，已保持占位员工【${replacePlan.dismissName}】在岗并继续监听下一位。`;
                        lastSkip = explicitReasonText;
                        break;
                    }
                    if (notices.length && (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'DEADLINE_EXCEEDED')) break;
                    throw err;
                }
                if (!dismissRes) {
                    if (!notices.length) lastSkip = '自动裁员已被动作额度或重复提交保护拦截';
                    break;
                }
                dismissCount += 1;
                removePlaceholderForEmploymentId(placeholders, replacePlan.dismissEmploymentId, dismissedEmpObj);
                clearSeatLocksForRole(data, 0);
                save();
                notices.push(`${dismissRes.notice}（${replacePlan.dismissReason}）`);
                if (replacePlan.preMove) {
                    const pm = replacePlan.preMove;
                    let moveRes: any;
                    try {
                        moveRes = await guard.perform({
                            key: `job:${pm.employmentId}:${pm.toRole}`,
                            label: `跨岗调位至${roleName(pm.toRole)}`,
                            currency: FOOD_COIN,
                            amount: 0,
                        }, () => operateRestaurant('changeStaffJob', {
                            employmentId: pm.employmentId,
                            job: pm.toRole,
                            [AUTO_STAFF]: { gid, employmentId: pm.employmentId, to: pm.toRole },
                        }));
                    } catch (err: any) {
                        if (notices.length && (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'DEADLINE_EXCEEDED')) break;
                        throw err;
                    }
                    if (!moveRes) {
                        if (!notices.length) lastSkip = '跨岗调位已被动作额度或重复提交保护拦截';
                        break;
                    }
                    clearSeatLocksForRole(data, 0);
                    save();
                    if (moveRes.notice) notices.push(moveRes.notice);
                }
                best = replacePlan.hire;
                replacedContext = {
                    dismissName: replacePlan.dismissName,
                    dismissRole: replacePlan.dismissRole,
                    dismissIsPlaceholder: replacePlan.dismissIsPlaceholder,
                    dismissSpecialty,
                };
                rebalanced = false;
            }
        }

        if (!best) {
            if (!notices.length) {
                const employees = Array.isArray(state.employees) ? state.employees : [];
                const capacity = Number(state.employ?.capacity || 0);
                const targets = computeRoleTargets(state, roles);
                const curChef = employees.filter((s: any) => Number(s?.role ?? s?.job) === 1).length;
                const candidates = Array.isArray(state.candidates) ? state.candidates : [];
                const blockedSet = new Set((auto?.restaurant_friend_blacklist || []).map(employmentId).filter(Boolean));
                if (gid) blockedSet.add(gid);
                const availState1 = candidates.filter((c: any) => Number(c?.state) === 1);
                const activePlaceholders = employees.filter((e: any) => !e?.expired && isPlaceholderEmployee(e, placeholders));
                const allowReplacePlaceholder = auto?.restaurant_auto_replace_placeholder !== false;
                const requireSpecialty = auto?.restaurant_auto_hire_require_specialty === true;
                const allowNoBuff = !requireSpecialty && auto?.restaurant_hire_allow_no_buff !== false;

                if (positive(capacity) && employees.length >= capacity) {
                    if (activePlaceholders.length > 0 && !allowReplacePlaceholder) {
                        explicitStatus = 'placeholder_waiting';
                        explicitReasonCode = 'placeholder_replace_disabled';
                        explicitReasonText = '当前存在占位员工，但未开启「自动替换占位员工」，已保持占位。';
                        lastSkip = explicitReasonText;
                    } else if (activePlaceholders.length > 0 && ((auto?.restaurant_hire_limit ?? 0) <= 0 || availableCoins <= 0)) {
                        explicitStatus = 'placeholder_waiting';
                        explicitReasonCode = 'placeholder_replace_budget_insufficient';
                        explicitReasonText = '当前存在占位员工，但美食币预算不足，已保持占位暂缓替换。';
                        lastSkip = explicitReasonText;
                        if (allowDedupedPush(gid, 'blocked:placeholder_budget', BLOCKED_NOTIFY_DEDUPE_MS, nowMs)) {
                            notifications.push({
                                type: 'restaurant_staff_blocked',
                                title: '餐厅占位员工暂缓替换',
                                content: explicitReasonText,
                            });
                        }
                    } else if (activePlaceholders.length > 0) {
                        explicitStatus = 'placeholder_waiting';
                        explicitReasonCode = 'placeholder_hired_waiting_replacement';
                        explicitReasonText = `当前暂无合格高阶人选，已由占位员工【${activePlaceholders[0].name || '占位员工'}】占位，正在持续监听高阶候选人。`;
                        lastSkip = explicitReasonText;
                    } else if (auto.restaurant_auto_dismiss === true) {
                        explicitStatus = 'watching';
                        explicitReasonCode = 'no_qualified_specialty';
                        lastSkip = `在岗已满（${employees.length}/${capacity}），暂无可带来 ${minGrade} 级及以上特长净增益且可安全替换的候选`;
                        explicitReasonText = lastSkip;
                    } else {
                        explicitStatus = 'blocked';
                        explicitReasonCode = 'slots_full_dismiss_disabled';
                        explicitReasonText = `餐厅员工岗位已满（${employees.length}/${capacity}），且未开启「满员自动替换」，已暂缓自动雇佣。`;
                        lastSkip = `在岗已满（${employees.length}/${capacity}），未开启满员自动裁员替换`;
                    }
                } else if (targets && curChef > targets[1]) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'no_role_enabled';
                    explicitReasonText = `当前厨师 ${curChef} 人已超过灶台数（${targets.stoveCount}），已停止继续雇佣厨师`;
                    lastSkip = explicitReasonText;
                } else if (!candidates.length) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'no_candidates';
                    explicitReasonText = '当前人才市场暂无候选人，已保持监听，将在下次刷新自动重试。';
                    lastSkip = explicitReasonText;
                } else if (!availState1.length) {
                    explicitStatus = 'watching';
                    explicitReasonCode = 'all_candidates_busy_or_resting';
                    explicitReasonText = '当前所有候选人均在打工或休息中，将在倒计时结束后自动复核并雇佣。';
                    lastSkip = explicitReasonText;
                } else if (availState1.every((c: any) => Number(c?.type ?? c?.person?.source) === 2 && blockedSet.has(employmentId(c?.person?.uid)))) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'all_blacklisted';
                    explicitReasonText = '当前可雇佣好友均在黑名单中，已跳过自动雇佣。';
                    lastSkip = explicitReasonText;
                } else if ((auto?.restaurant_hire_limit ?? 0) <= 0 || availableCoins <= 0) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'budget_insufficient';
                    explicitReasonText = `美食币预算不足（可用 ${availableCoins}，单次上限 ${auto?.restaurant_coin_limit ?? 0}），已暂缓自动雇佣。`;
                    lastSkip = explicitReasonText;
                    if (allowDedupedPush(gid, 'blocked:budget', BLOCKED_NOTIFY_DEDUPE_MS, nowMs)) {
                        notifications.push({
                            type: 'restaurant_staff_blocked',
                            title: '餐厅自动雇佣预算不足',
                            content: explicitReasonText,
                        });
                    }
                } else if (!allowNoBuff) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'no_qualified_specialty';
                    explicitReasonText = `当前可雇佣候选人均未达到高级特长要求（≥${minGrade}阶且产生净增益），且已关闭无特长兜底，已暂缓雇佣。`;
                    lastSkip = explicitReasonText;
                    if (allowDedupedPush(gid, `blocked:no_specialty:${minGrade}`, BLOCKED_NOTIFY_DEDUPE_MS, nowMs)) {
                        notifications.push({
                            type: 'restaurant_staff_blocked',
                            title: '餐厅暂无合格高阶候选人',
                            content: explicitReasonText,
                        });
                    }
                } else if (offerChangeRetries > 0 && lastOfferChangeReason) {
                    explicitStatus = 'watching';
                    explicitReasonCode = 'candidate_refresh_delayed';
                    explicitReasonText = `复核时${lastOfferChangeReason}，将在下次巡检继续复核。`;
                    lastSkip = explicitReasonText;
                } else {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'budget_insufficient';
                    lastSkip = `在岗 ${employees.length}/${capacity || '?'}，候选不满足岗位、时长或单次费用上限`;
                    explicitReasonText = lastSkip;
                }
            }
            break;
        }

        const candKey = stableCandidateKey(best);
        inFlightTargets.add(candKey);
        const policy: any = { gid, wage: best.wage, seconds: best.durationSec, end: 0, hiredStaff: null };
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
            if (err?.outcomeUnknown) {
                markTargetCooldown(gid, candKey, nowMs, TARGET_COOLDOWN_MS);
                const unknownText = `自动雇佣 ${best.name} 请求超时、结果未知，已暂停该目标 3 分钟并在下次刷新自动核对。`;
                staffAutoStatusByGid.set(gid, {
                    status: 'unknown_outcome',
                    reasonCode: 'outcome_unknown',
                    reasonText: unknownText,
                    updatedAtMs: nowMs,
                    nextWakeAtMs: 0,
                    placeholderCount: Object.keys(placeholders).length,
                });
                if (allowDedupedPush(gid, `blocked:outcome_unknown:${candKey}`, URGENT_NOTIFY_DEDUPE_MS, nowMs)) {
                    err.staffNotifications = [{
                        type: 'restaurant_staff_blocked',
                        title: '餐厅自动雇佣结果未知',
                        content: unknownText,
                    }];
                }
                throw err;
            }
            // 解雇成功后雇佣失败：严禁重复解雇，尝试拉取最新候选按空位阶梯补招，仍失败则告警
            if (replacedContext) {
                markTargetCooldown(gid, candKey, nowMs, TARGET_COOLDOWN_MS);
                let fallbackHired = false;
                try {
                    const retryState = await getRestaurantState('work');
                    if (retryState?.exists && retryState.employ && !retryState.candidateError) {
                        lastState = retryState;
                        const retryCoins = await guard.availableCoins();
                        const retryCooldowns = new Set<string>([...getActiveTargetCooldowns(gid, nowMs), ...inFlightTargets]);
                        const fallbackBest = selectBestHirePlan(retryState, auto, {
                            gid,
                            lockedSeats: data,
                            availableCoins: retryCoins,
                            nowMs,
                            cooldownKeys: retryCooldowns,
                        });
                        if (fallbackBest) {
                            const fbPolicy: any = { gid, wage: fallbackBest.wage, seconds: fallbackBest.durationSec, end: 0, hiredStaff: null };
                            const fbPayload: any = {
                                role: fallbackBest.role,
                                source: fallbackBest.source,
                                optionId: fallbackBest.optionId,
                                [AUTO_STAFF]: fbPolicy,
                                ...(fallbackBest.source === 1 ? { staffCfgId: fallbackBest.cfg } : { targetId: fallbackBest.targetId }),
                            };
                            const fbRes = await guard.perform({
                                key: fallbackBest.source === 2
                                    ? `hire:2:${fallbackBest.role}:${fallbackBest.targetId}:${fallbackBest.optionId}`
                                    : `hire:${fallbackBest.role}:${fallbackBest.cfg}:${fallbackBest.optionId}`,
                                label: '补招' + roleName(fallbackBest.role),
                                currency: FOOD_COIN,
                                amount: fallbackBest.wage,
                            }, () => operateRestaurant('hire', fbPayload));
                            if (fbRes) {
                                fallbackHired = true;
                                data[fallbackBest.seat] = currentNowMs() + SEAT_DEBOUNCE_MS;
                                if (fallbackBest.isPlaceholderFallback) {
                                    recordPlaceholderEntry(placeholders, {
                                        employmentId: employmentId(fbPolicy.hiredStaff?.employment_id ?? fbPolicy.hiredStaff?.employmentId) || undefined,
                                        staffId: employmentId(fbPolicy.hiredStaff?.staff_id) || undefined,
                                        cfgId: fallbackBest.source === 1 ? fallbackBest.cfg : undefined,
                                        uid: fallbackBest.source === 2 ? fallbackBest.targetId : undefined,
                                        name: fallbackBest.name,
                                        role: fallbackBest.role,
                                        source: fallbackBest.source,
                                        hiredAtMs: currentNowMs(),
                                        endAtMs: Number(fbPolicy.end || 0),
                                        reason: fallbackBest.source === 1 ? 'robot_no_buff' : 'no_specialty_fallback',
                                    });
                                }
                                save();
                                notices.push(`补招成功：${fbRes.notice}`);
                            }
                        }
                    }
                } catch { /* 补招失败进入告警 */ }
                if (!fallbackHired) {
                    explicitStatus = 'blocked';
                    explicitReasonCode = 'replace_hire_failed_after_dismiss';
                    explicitReasonText = `已解雇 ${replacedContext.dismissName}，但雇佣 ${best.name} 失败（${err?.message || err}），当前空出岗位，已等待下次刷新补招。`;
                    lastSkip = explicitReasonText;
                    if (allowDedupedPush(gid, `blocked:after_dismiss:${candKey}`, URGENT_NOTIFY_DEDUPE_MS, nowMs)) {
                        notifications.push({
                            type: 'restaurant_staff_blocked',
                            title: '餐厅替换员工后补招失败',
                            content: explicitReasonText,
                        });
                    }
                }
                break;
            }
            const errMsg = String(err?.message || err || '');
            const isVacancyChanged = err?.code === 'RESTAURANT_VACANCY_CHANGED' || errMsg.includes('员工名额已变化');
            const isOfferChanged = err?.code === 'RESTAURANT_OFFER_CHANGED' || errMsg.includes('员工报价或候选已变化');
            if (isVacancyChanged || isOfferChanged) {
                if (isVacancyChanged) inFlightTargets.delete(candKey);
                // 报价或候选变化时保持 candKey 在 inFlightTargets 内，本轮跳过该失效候选、直接刷新市场顺位尝试下一位
                offerChangeRetries += 1;
                lastOfferChangeReason = errMsg || '候选或报价已变化';
                if (offerChangeRetries <= MAX_OFFER_CHANGE_RETRIES) {
                    lastSkip = `复核时${lastOfferChangeReason}，已重新拉取最新市场`;
                    continue;
                }
                explicitReasonCode = 'candidate_refresh_delayed';
                explicitReasonText = `复核时${lastOfferChangeReason}，将在下次巡检继续复核。`;
                lastSkip = explicitReasonText;
                break;
            }
            if (notices.length && (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'DEADLINE_EXCEEDED')) break;
            throw err;
        }
        if (!result) {
            if (!notices.length) lastSkip = '雇佣已被费用或重复提交保护拦截';
            break;
        }
        const hiredNowMs = currentNowMs();
        data[best.seat] = hiredNowMs + SEAT_DEBOUNCE_MS;
        const hiredEmpId = employmentId(policy.hiredStaff?.employment_id ?? policy.hiredStaff?.employmentId) || undefined;
        const hiredStaffId = employmentId(policy.hiredStaff?.staff_id) || undefined;
        if (best.isPlaceholderFallback && !replacedContext) {
            recordPlaceholderEntry(placeholders, {
                employmentId: hiredEmpId,
                staffId: hiredStaffId,
                cfgId: best.source === 1 ? best.cfg : undefined,
                uid: best.source === 2 ? best.targetId : undefined,
                name: best.name,
                role: best.role,
                source: best.source,
                hiredAtMs: hiredNowMs,
                endAtMs: Number(policy.end || 0),
                reason: best.source === 1 ? 'robot_no_buff' : 'no_specialty_fallback',
            });
        }
        save();

        const tag = best.specialty ? `（${best.specialty}）` : '';
        notices.push(`${result.notice}${tag}`);
        const sourceLabel = best.source === 2 ? '好友' : '系统';
        const buffSummary = best.specialty || '无特长';
        if (replacedContext) {
            const actionType = replacedContext.dismissIsPlaceholder ? 'replace_placeholder' : 'replace';
            lastAction = {
                action: actionType,
                hiredName: best.name,
                role: best.role,
                buffSummary,
                wage: best.wage,
                durationHours: best.hours,
                replacedName: replacedContext.dismissName,
                atMs: hiredNowMs,
            };
            notifications.push(replacedContext.dismissIsPlaceholder
                ? {
                    type: 'restaurant_staff_hired',
                    title: '餐厅自动替换占位员工成功',
                    content: `已用【${roleName(best.role)}】${best.name}（${buffSummary}，${best.hours} 小时，${best.wage} 美食币）直接替换占位员工 ${replacedContext.dismissName}。`,
                }
                : {
                    type: 'restaurant_staff_hired',
                    title: '餐厅自动替换员工成功',
                    content: `已将【${roleName(replacedContext.dismissRole)}】${replacedContext.dismissName}（${replacedContext.dismissSpecialty}）替换为【${roleName(best.role)}】${best.name}（${buffSummary}），雇佣时长 ${best.hours} 小时，花费 ${best.wage} 美食币。`,
                });
        } else if (best.isPlaceholderFallback) {
            lastAction = {
                action: 'hire_placeholder',
                hiredName: best.name,
                role: best.role,
                buffSummary: '无特长占位',
                wage: best.wage,
                durationHours: best.hours,
                atMs: hiredNowMs,
            };
            if (allowDedupedPush(gid, `placeholder_hired:${best.role}:${candKey}`, PLACEHOLDER_NOTIFY_DEDUPE_MS, hiredNowMs)) {
                notifications.push({
                    type: 'restaurant_staff_hired',
                    title: '餐厅兜底占位雇佣',
                    content: `当前暂无满足高级特长（≥${minGrade}阶）的可雇佣人选，已先为【${roleName(best.role)}】雇佣无特长员工 ${best.name}（${sourceLabel}）占位，雇佣时长 ${best.hours} 小时，花费 ${best.wage} 美食币；后续出现可替换的高阶人选时将自动替换。`,
                });
            }
        } else {
            lastAction = {
                action: 'hire',
                hiredName: best.name,
                role: best.role,
                buffSummary,
                wage: best.wage,
                durationHours: best.hours,
                atMs: hiredNowMs,
            };
            notifications.push({
                type: 'restaurant_staff_hired',
                title: '餐厅自动雇佣成功',
                content: `已为【${roleName(best.role)}】雇佣 ${best.name}（${buffSummary}），雇佣时长 ${best.hours} 小时，花费 ${best.wage} 美食币。`,
            });
        }
    }

    // 若本轮执行了雇佣/替换，尝试取一次最新快照校准观察列表与占位计数
    if (notices.length) {
        try {
            const refreshed = await getRestaurantState('work');
            if (refreshed?.exists && refreshed.employ) lastState = refreshed;
        } catch { /* 沿用上一份状态 */ }
    }

    const finalNowMs = currentNowMs();
    let watchedCountdowns: StaffCountdownWatch[] = [];
    let allWatches: StaffCountdownWatch[] = [];
    let nextStaffWakeAtMs = 0;
    let placeholderCount = 0;
    if (lastState?.exists && lastState.employ && !lastState.candidateError) {
        const activeList = (Array.isArray(lastState.employees) ? lastState.employees : []).filter((e: any) => e && !e.expired);
        placeholderCount = activeList.filter((e: any) => isPlaceholderEmployee(e, placeholders)).length;
        watchedCountdowns = collectHighBuffCountdowns(lastState, auto, { gid, availableCoins: lastAvailableCoins, nowMs: finalNowMs, placeholders });
        allWatches = collectStaffCountdownWatches(lastState, auto, { gid, availableCoins: lastAvailableCoins, nowMs: finalNowMs, placeholders });
        if (watchedCountdowns.length) {
            const map = new Map<string, StaffCountdownWatch>();
            for (const w of watchedCountdowns) map.set(w.key, w);
            watchedCountdownsByGid.set(gid, map);
        } else {
            watchedCountdownsByGid.delete(gid);
        }
        allStaffWatchesByGid.set(gid, allWatches);
        if (allWatches.length) nextStaffWakeAtMs = allWatches[0].availableUntilMs;

        // 服务端结算滞后检测：倒计时已归零但候选人仍处于 state=2/3 时，启用 +10s/+25s/+60s 短重试（最多 3 次）
        if (!notices.length) {
            const delayedCand = (lastState.candidates || []).find((c: any) => {
                const st = Number(c?.state);
                if (st !== 2 && st !== 3) return false;
                const endMs = Number(c?.availableUntilMs || tsMs(c?.availableUntil) || 0);
                return positive(endMs) && endMs <= finalNowMs;
            });
            if (delayedCand) {
                const dKey = Number(delayedCand?.type ?? delayedCand?.person?.source) === 2
                    ? `f:${employmentId(delayedCand?.person?.uid)}`
                    : `n:${Number(delayedCand?.staffCfgId || 0)}`;
                const prevRetry = wakeRetryStateByGid.get(gid);
                const count = prevRetry && prevRetry.targetKey === dKey ? prevRetry.count : 0;
                if (count < WAKE_RETRY_DELAYS_MS.length) {
                    const retryDelay = WAKE_RETRY_DELAYS_MS[count];
                    wakeRetryStateByGid.set(gid, { targetKey: dKey, count: count + 1 });
                    const retryWakeAt = finalNowMs + retryDelay;
                    nextStaffWakeAtMs = nextStaffWakeAtMs > 0 ? Math.min(nextStaffWakeAtMs, retryWakeAt) : retryWakeAt;
                } else {
                    explicitStatus = placeholderCount > 0 ? 'placeholder_waiting' : 'blocked';
                    explicitReasonCode = 'candidate_refresh_delayed';
                    explicitReasonText = `候选人【${delayedCand.name || '候选人'}】倒计时已结束，但服务端状态尚未刷新，将在常规巡检中继续复核。`;
                    lastSkip = explicitReasonText;
                }
            } else {
                wakeRetryStateByGid.delete(gid);
            }
        } else {
            wakeRetryStateByGid.delete(gid);
        }
    }

    const firstWatch = allWatches[0] || null;
    const nextWatchTarget = firstWatch
        ? {
            kind: (firstWatch.kind || 'candidate_ready') as 'employee_expire' | 'candidate_ready',
            name: firstWatch.name,
            state: firstWatch.state,
            endAtMs: firstWatch.availableUntilMs,
            peakGrade: firstWatch.peakGrade,
        }
        : null;

    let finalStatus: StaffAutoStatus['status'];
    let finalReasonCode: StaffAutoReasonCode = explicitReasonCode;
    let finalReasonText = explicitReasonText || lastSkip;
    if (explicitReasonCode === 'replace_hire_failed_after_dismiss') {
        finalStatus = 'blocked';
        finalReasonCode = 'replace_hire_failed_after_dismiss';
        finalReasonText = explicitReasonText || lastSkip;
    } else if (notices.length) {
        if (placeholderCount > 0) {
            finalStatus = 'placeholder_waiting';
            finalReasonCode = 'placeholder_hired_waiting_replacement';
            finalReasonText = `当前已有 ${placeholderCount} 名占位员工在岗，正在持续监听高阶候选人，出现可替换人选将直接替换。`;
        } else if (lastAction?.action === 'replace' || lastAction?.action === 'replace_placeholder') {
            finalStatus = 'replaced';
            finalReasonCode = '';
            finalReasonText = notices.join('；');
        } else {
            finalStatus = 'hired';
            finalReasonCode = '';
            finalReasonText = notices.join('；');
        }
    } else if (explicitStatus) {
        finalStatus = explicitStatus;
    } else if (placeholderCount > 0) {
        finalStatus = 'placeholder_waiting';
        finalReasonCode = 'placeholder_hired_waiting_replacement';
    } else if (allWatches.length > 0) {
        finalStatus = 'watching';
        finalReasonCode = finalReasonCode || 'all_candidates_busy_or_resting';
    } else {
        finalStatus = 'blocked';
    }

    const staffAutoStatus: StaffAutoStatus = {
        status: finalStatus,
        reasonCode: finalReasonCode,
        reasonText: finalReasonText,
        updatedAtMs: finalNowMs,
        nextWakeAtMs: nextStaffWakeAtMs,
        placeholderCount,
        nextWatchTarget,
        lastAction,
    };
    staffAutoStatusByGid.set(gid, staffAutoStatus);

    const wakeExtra: any = {
        ...(nextStaffWakeAtMs > 0 ? { nextStaffWakeAtMs, watchedCountdowns } : {}),
        allStaffWatches: allWatches,
        staffAutoStatus,
        ...(notifications.length ? { notifications } : {}),
    };
    if (!notices.length) {
        const watchNote = watchedCountdowns.length
            ? `；已跟踪 ${watchedCountdowns.length} 位倒计时高阶候选（${watchedCountdowns[0].name}）`
            : '';
        return { changed: false, detail: `${lastSkip}${watchNote}`, ...wakeExtra };
    }
    return { changed: true, detail: notices.join('；'), ...wakeExtra };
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
