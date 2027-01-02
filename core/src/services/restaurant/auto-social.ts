import type { StudyHostDishMark, StudyHostMark } from './auto-budget';

const { getSystemClockMinutes } = require('../../utils/utils');
const { getUserState, getWs } = require('../../utils/network');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');
const { currentRound, stopOnGatewayYield } = require('./round');
const { inScene, rpc } = require('./transport');
const model = require('./model');
const catalog = require('./catalog');
const { activeStudyTaskTargets, isBotAvatarUrl } = require('./study-targets');

const FOOD_COIN = 1034;
const RESTAURANT_TRASH = 390001;
const HOST_TYPE_BOT = 1;
const STUDY_FAST_SCAN_LIMIT = 8;
const STUDY_WHITELIST_LIMIT = 100;
/** 扫描多好友比等级时至少为最终派遣保留的剩余单轮时长（毫秒）。 */
const STUDY_DISPATCH_RESERVE_MS = 4500;
/** 尚未找到候选时继续扫描下一位好友所需的最低剩余时长（毫秒）。 */
const STUDY_SCAN_RESERVE_MS = 2500;
/** 偷师状态仍为 1 但剩余秒数为 0 时，等待服务端翻态的重试延迟（毫秒）。 */
const STUDY_PENDING_FLIP_RETRY_MS = 10_000;
/** 本轮因单轮时长将尽未扫完白名单时，短延迟续扫（毫秒）。 */
const STUDY_INCOMPLETE_RETRY_MS = 30_000;
/** 极速模式下因好友接待位已满（1054106）暂未派出时的补醒重试间隔（毫秒）。 */
const STUDY_BUSY_RETRY_MS = 5 * 60_000;
/** 仅扫描未派出时的最小补醒间隔（毫秒），防止网关断连后高频重试。 */
const STUDY_SCAN_ONLY_MIN_RETRY_MS = 25_000;
/** 访问好友餐厅的串行 RPC 最小间隔（毫秒，默认 250ms <= 4 req/s）。 */
const DEFAULT_VISIT_RPC_MIN_INTERVAL_MS = 250;
/** 连续访问不同好友之间的最小间隔（毫秒，默认 350ms）。 */
const DEFAULT_VISIT_HOST_GAP_MS = 350;

function readPaceMs(envKey: string, fallback: number): number {
    const raw = process.env[envKey];
    if (raw === undefined || raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function visitRpcMinIntervalMs(): number {
    return readPaceMs('RESTAURANT_VISIT_RPC_INTERVAL_MS', DEFAULT_VISIT_RPC_MIN_INTERVAL_MS);
}

function visitHostGapMs(): number {
    return readPaceMs('RESTAURANT_VISIT_HOST_GAP_MS', DEFAULT_VISIT_HOST_GAP_MS);
}

function sleepMs(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise(resolve => setTimeout(resolve, ms));
}

let visitPaceChain: Promise<void> = Promise.resolve();
let lastVisitRpcAt = 0;
let lastHostVisitEndAt = 0;

export function resetVisitPacer(): void {
    visitPaceChain = Promise.resolve();
    lastVisitRpcAt = 0;
    lastHostVisitEndAt = 0;
}

async function paceVisitDelay(kind: 'rpc' | 'host'): Promise<void> {
    const prev = visitPaceChain;
    let release!: () => void;
    visitPaceChain = new Promise<void>(resolve => { release = resolve; });
    await prev;
    try {
        const interval = kind === 'host' ? visitHostGapMs() : visitRpcMinIntervalMs();
        if (interval > 0) {
            const ref = kind === 'host' ? lastHostVisitEndAt : lastVisitRpcAt;
            if (ref > 0) {
                const elapsed = Date.now() - ref;
                if (elapsed >= 0 && elapsed < interval) {
                    await sleepMs(interval - elapsed);
                }
            }
        }
        if (kind === 'rpc') {
            lastVisitRpcAt = Date.now();
        }
    } finally {
        release();
    }
}
/** 临时接待位已满（1054106）时的短降权窗口（毫秒），优先切给其他好友。 */
const STUDY_HOST_BUSY_COOLDOWN_MS = 2 * 60_000;
/** 补查跨轮续扫时，刚在短窗口内查过的好友后置，确保续扫先看剩余未查好友。 */
const STUDY_RESCUE_FRESH_WINDOW_MS = 2 * 60_000;
/** 已确认当前等级无可学菜的好友，在自身未升级时的周期复查间隔（毫秒）。 */
const STUDY_EXHAUSTED_RECHECK_MS = 6 * 60 * 60_000;
/** 已确认未开放偷师或餐厅未创建的好友复查间隔（毫秒）。 */
const STUDY_LOCKED_RECHECK_MS = 24 * 60 * 60_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const skipped = (detail: string, extra?: { studyEndAtMs?: number; retryAfterMs?: number; incomplete?: boolean; blocked?: boolean }) => ({
    changed: false,
    detail,
    ...(extra?.studyEndAtMs ? { studyEndAtMs: extra.studyEndAtMs } : {}),
    ...(extra?.retryAfterMs ? { retryAfterMs: extra.retryAfterMs } : {}),
    ...(extra?.incomplete ? { incomplete: true } : {}),
    ...(extra?.blocked ? { blocked: true } : {}),
});

function errorCode(cause: any): number {
    const direct = Number(cause?.code);
    if (Number.isSafeInteger(direct) && direct > 0) return direct;
    const match = String(cause?.message || cause || '').match(/code=(\d+)/);
    return match ? Number(match[1]) : 0;
}
const FRIEND_UNREACHABLE_CODES = new Set([1054003, 1005030]);
const ENTER_SCENE_REFUSED_CODE_LIST = [1054003, 1005030, 1000020] as const;
const ENTER_SCENE_REFUSED_CODES = new Set<number>(ENTER_SCENE_REFUSED_CODE_LIST);
const STUDY_HOST_FULL_CODE = 1054106;
const STUDY_LAST_HOST_CODE = 1054108;
const STUDY_NOT_OPEN_CODE = 1054101;
const STUDY_ALREADY_DISPATCHED_CODE = 1054105;
const STUDY_TUITION_DUE_CODE = 1054111;
const ITEM_USE_BAD_REQUEST_CODE = 1000020;
const STUDY_EXPECTED_ERROR_CODES = [
    STUDY_NOT_OPEN_CODE,
    STUDY_ALREADY_DISPATCHED_CODE,
    STUDY_HOST_FULL_CODE,
    STUDY_LAST_HOST_CODE,
    1054003,
    1005030,
] as const;

/**
 * 判断该好友是否仍处于「上次已在该好友处偷师（1054108）」的连续禁入状态：
 * 只要服务端仍视其为上次偷师目标（lastHost 未变或暂无新派驻覆盖），等待短冷却重打同一好友无意义；
 * 一旦在其他好友处成功偷师（lastHost 切走或清除标记），立刻自动恢复候选资格。
 */
function isRecentHostBlocked(mark: StudyHostMark | undefined, gid: string, lastHost: string): boolean {
    if (Number(mark?.lastCode || 0) !== STUDY_LAST_HOST_CODE) return false;
    return !lastHost || gid === lastHost;
}

/** 仅 1054106（临时接待位已满）走 2 分钟短冷却；兼容旧档中 1054108 遗留的 busyUntil 不再按满位冷却处理。 */
function isFullBusyNow(mark: StudyHostMark | undefined, now: number): boolean {
    if (Number(mark?.lastCode || 0) === STUDY_LAST_HOST_CODE) return false;
    const busyUntil = Number(mark?.busyUntil || 0);
    return busyUntil > 0 && now < busyUntil;
}
// 记录因待缴学费无法自动结清（非金币、服务端拒绝或未返回金额）而进入阻塞终态的派遣，避免每轮无意义重复打 RPC。
const blockedTuitionDispatches = new Map<string, string>();
export function clearStudyTuitionBlock(dispatchId?: string): void {
    if (dispatchId) blockedTuitionDispatches.delete(String(dispatchId));
    else blockedTuitionDispatches.clear();
}
function isTuitionDueError(cause: any): boolean {
    return errorCode(cause) === STUDY_TUITION_DUE_CODE || String(cause?.message || cause || '').includes('有待缴学费');
}
function extractDispatchTuition(record: any): { itemId: number; amount: number; name: string } | null {
    const t = record?.tuition;
    if (!t || typeof t !== 'object') return null;
    const itemId = Number(t.itemId ?? t.id ?? 0);
    const rawAmount = t.amount ?? t.count;
    const amount = Number(rawAmount);
    if (!Number.isSafeInteger(itemId) || itemId <= 0 || !Number.isSafeInteger(amount) || amount <= 0) return null;
    const name = String(t.name || (itemId === FOOD_COIN ? '美食金币' : `道具 ${itemId}`));
    return { itemId, amount, name };
}
function isFriendUnreachable(cause: any): boolean {
    const msg = String(cause?.message || cause || '');
    return FRIEND_UNREACHABLE_CODES.has(errorCode(cause)) || msg.includes('餐厅未创建') || msg.includes('非双方同玩好友');
}
function isEnterSceneRefused(cause: any): boolean {
    const msg = String(cause?.message || cause || '');
    return ENTER_SCENE_REFUSED_CODES.has(errorCode(cause)) || msg.includes('餐厅未创建') || msg.includes('非双方同玩好友');
}
let placeItemBlockedDay = '';
const moochQuotaBlockedDay = new Map<string, string>();
const moochCheckedUntil = new Map<string, number>();
const MOOCH_FRIEND_RECHECK_MS = 5 * 60_000;
const MOOCH_QUOTA_STOP_CODES = new Set([1054601, 1054606, 1054610]);
const MOOCH_EXPECTED_ERROR_CODES = [
    1054601, 1054602, 1054603, 1054604, 1054605, 1054606,
    1054607, 1054608, 1054609, 1054610, 1054611, 1054612,
] as const;
function todayKey(): string {
    return require('../../utils/utils').getSystemDateKey();
}

function validId(value: unknown): string {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
    const text = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(text) && BigInt(text) <= 9223372036854775807n ? text : '';
}

function quiet(auto: any): boolean {
    if (auto.restaurant_quiet_enabled !== true) return false;
    const minutes = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
        ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : NaN;
    const start = minutes(auto.restaurant_quiet_start), end = minutes(auto.restaurant_quiet_end);
    const now = getSystemClockMinutes();
    if (![start, end, now].every(Number.isInteger) || start === end) return true;
    return start < end ? now >= start && now < end : now >= start || now < end;
}

function isBotFriend(friend: any): boolean {
    return Number(friend?.hostType || 0) > 0 || isBotAvatarUrl(friend?.avatarUrl);
}

function activeTaskRobotGids(snapshot: any): Set<string> {
    const ids = new Set<string>();
    for (const target of activeStudyTaskTargets(snapshot?.tasks || [])) {
        if (target.gid) ids.add(target.gid);
    }
    return ids;
}

function allRobotGids(snapshot: any): Set<string> {
    const ids = activeTaskRobotGids(snapshot);
    for (const f of snapshot?.friends || []) {
        if (isBotFriend(f)) {
            const id = validId(f.gid);
            if (id) ids.add(id);
        }
    }
    return ids;
}

// Each account worker rotates visiting and studying independently, including failed visits.
const cursor = { patrol: '', study: '' };
function hosts(snapshot: any, auto: any, kind: keyof typeof cursor, options?: { limit?: number; gids?: string[] }): string[] {
    if (!Array.isArray(snapshot.friends)) return [];
    if (kind === 'patrol' && !Array.isArray(auto.restaurant_friend_gids)) return [];
    const blocked = new Set((auto.restaurant_friend_blacklist || []).map(validId));
    blocked.add(validId(getUserState()?.gid));
    if (kind === 'patrol') {
        // 巡查必须跳过所有机器人，避免以 host_type=0 进入触发 1000020。
        for (const robotGid of allRobotGids(snapshot)) blocked.add(robotGid);
    } else {
        // 正在进行定向任务的机器人由 taskQueue 单独携带 taskRecipeId 处理，避免重复进入。
        for (const robotGid of activeTaskRobotGids(snapshot)) blocked.add(robotGid);
    }
    const known = new Set(snapshot.friends.map((f: any) => validId(f.gid)));
    const configured = Array.isArray(options?.gids)
        ? options.gids
        : (Array.isArray(auto.restaurant_friend_gids) ? auto.restaurant_friend_gids : []);
    const list = [...new Set<string>(configured.map(validId))]
        .filter(id => id && known.has(id) && !blocked.has(id));
    if (kind === 'study' && !Array.isArray(options?.gids)) {
        // 机器人好友（含兜底补录的 hostType > 0 虚拟 NPC 餐厅）默认纳入偷师名单（受黑名单约束），
        // 访问时按快照 hostType 自动携带 host_type=1；这些动态目标不写回配置白名单。
        const inList = new Set(list);
        for (const f of snapshot.friends) {
            if (!isBotFriend(f)) continue;
            const id = validId(f.gid);
            if (id && !blocked.has(id) && !inList.has(id)) {
                inList.add(id);
                list.push(id);
            }
        }
    }
    const offset = list.indexOf(cursor[kind]) + 1;
    const rotated = [...list.slice(offset), ...list.slice(0, offset)];
    const limit = options?.limit ?? (kind === 'patrol' ? 3 : 0);
    return limit > 0 ? rotated.slice(0, limit) : rotated;
}

function isEnterSceneLocked(mark: StudyHostMark | undefined, friendFarmLevel: number, now: number): boolean {
    if (mark?.status !== 'locked') return false;
    const code = Number(mark.lastCode || 0);
    // 1054101 只是偷师未开放，好友餐厅本身已创建，仍可正常进入巡查；只有进场被拒（1054003/1005030/1000020）才跳过巡查。
    if (!ENTER_SCENE_REFUSED_CODES.has(code)) return false;
    if (code === ITEM_USE_BAD_REQUEST_CODE) return true;
    const hostFarmLevelGrew = Number(mark.hostFarmLevel || 0) > 0 && friendFarmLevel > Number(mark.hostFarmLevel || 0);
    if (hostFarmLevelGrew) return false;
    return now - Number(mark.checkedAt || 0) < STUDY_LOCKED_RECHECK_MS;
}

function recordLockedHost(
    guard: any,
    studyHosts: Record<string, StudyHostMark>,
    gid: string,
    code: number,
    friendFarmLevel: number,
    myLevel: number,
): void {
    const prev = studyHosts[gid];
    const hostFarmLevel = friendFarmLevel || Number(prev?.hostFarmLevel || 0);
    const mark: StudyHostMark = {
        status: 'locked',
        checkedAt: Date.now(),
        myLevel,
        ...(prev?.cuisineId ? { cuisineId: prev.cuisineId } : {}),
        ...(prev?.hostRestaurantLevel ? { hostRestaurantLevel: prev.hostRestaurantLevel } : {}),
        ...(hostFarmLevel > 0 ? { hostFarmLevel } : {}),
        lastCode: code,
    };
    studyHosts[gid] = mark;
    try { guard?.saveStudyHost?.(gid, mark); } catch { /* 档案落盘异常不影响主流程 */ }
}

interface CuisineStudyProgress {
    sideDoneAtMyLevel: boolean;
    minUnmasteredSideLevel: number;
    minUnmasteredOverall: number;
    hasUnmasteredMain: boolean;
    byCuisine: Map<number, {
        doneAtMyLevel: boolean;
        minUnmasteredLevel: number;
        nextHigherLevel: number;
    }>;
}

/**
 * 基于官方菜谱全量目录与自身 recipeAll 进度，计算当前餐厅等级下：
 * 1) 哪些菜系已经把当前等级可学的主菜全部偷师完；
 * 2) 每个菜系及全局尚未学完的最低菜谱等级门槛（仅按餐厅等级判断）。
 */
function buildCuisineStudyProgress(
    myLevel: number,
    isStudyable: (recipeId: number) => boolean,
): CuisineStudyProgress | null {
    if (!positive(myLevel)) return null;
    const dishes = Object.entries(catalog.dishes || {});
    if (!dishes.length) return null;
    let minUnmasteredSideLevel = Infinity;
    let minUnmasteredOverall = Infinity;
    const byCuisine = new Map<number, {
        doneAtMyLevel: boolean;
        minUnmasteredLevel: number;
        nextHigherLevel: number;
    }>();
    for (const [idText, raw] of dishes) {
        const meta: any = raw;
        const dishId = Number(idText);
        const level = Number(meta?.level || 0);
        if (!positive(dishId) || !positive(level)) continue;
        if (meta?.type === 'side') {
            if (level <= myLevel && isStudyable(dishId)) {
                if (level < minUnmasteredSideLevel) minUnmasteredSideLevel = level;
                if (level < minUnmasteredOverall) minUnmasteredOverall = level;
            }
            continue;
        }
        const cuisineId = Number(meta?.cuisineId || 0);
        if (!positive(cuisineId)) continue;
        let stat = byCuisine.get(cuisineId);
        if (!stat) {
            stat = { doneAtMyLevel: true, minUnmasteredLevel: Infinity, nextHigherLevel: 0 };
            byCuisine.set(cuisineId, stat);
        }
        if (level <= myLevel) {
            if (isStudyable(dishId)) {
                stat.doneAtMyLevel = false;
                if (level < stat.minUnmasteredLevel) stat.minUnmasteredLevel = level;
                if (level < minUnmasteredOverall) minUnmasteredOverall = level;
            }
        } else if (stat.nextHigherLevel === 0 || level < stat.nextHigherLevel) {
            stat.nextHigherLevel = level;
        }
    }
    let hasUnmasteredMain = false;
    for (const stat of byCuisine.values()) {
        if (!stat.doneAtMyLevel) {
            hasUnmasteredMain = true;
            break;
        }
    }
    return {
        sideDoneAtMyLevel: !Number.isFinite(minUnmasteredSideLevel),
        minUnmasteredSideLevel,
        minUnmasteredOverall,
        hasUnmasteredMain,
        byCuisine,
    };
}

function requiredRestaurantLevelForHost(
    mark: StudyHostMark | undefined,
    cuisineProgress: CuisineStudyProgress | null,
    fallbackCuisineId = 0,
): { done: boolean; requiredLevel: number } {
    if (!cuisineProgress) return { done: false, requiredLevel: 1 };
    const hostCuisineId = Number(mark?.cuisineId || fallbackCuisineId || 0);
    const cuisineStat = hostCuisineId > 0 ? cuisineProgress.byCuisine.get(hostCuisineId) : undefined;
    if (cuisineStat) {
        const mainLevel = cuisineStat.doneAtMyLevel ? Infinity : cuisineStat.minUnmasteredLevel;
        const sideLevel = (cuisineProgress.sideDoneAtMyLevel || mark?.hasLearnableSide === false)
            ? Infinity
            : cuisineProgress.minUnmasteredSideLevel;
        const requiredLevel = Math.min(mainLevel, sideLevel);
        return Number.isFinite(requiredLevel)
            ? { done: false, requiredLevel }
            : { done: true, requiredLevel: Infinity };
    }
    return Number.isFinite(cuisineProgress.minUnmasteredOverall)
        ? { done: false, requiredLevel: cuisineProgress.minUnmasteredOverall }
        : { done: true, requiredLevel: Infinity };
}

/**
 * 极速偷师每轮独立计算内部候选名单，不复用巡查白名单，也不落盘或展示：
 * 1) 所有机器人好友（含任务机器人与 img_botHead 机器人）；
 * 2) 餐厅等级或菜系档案尚未完整的普通好友先纳入一次，等实查后实时收敛；
 * 3) 已知菜系属于当前等级尚未学完的菜系且餐厅等级达到门槛的好友；
 * 4) 所有菜系主菜均已学完但仍有未学配菜时，改按配菜门槛筛选。
 */
function buildFastStudyWhitelist(
    snapshot: any,
    auto: any,
    studyHosts: Record<string, StudyHostMark>,
    cuisineProgress: CuisineStudyProgress | null,
): string[] {
    const blocked = new Set((auto.restaurant_friend_blacklist || []).map(validId));
    blocked.add(validId(getUserState()?.gid));
    const next: string[] = [];
    const inList = new Set<string>();
    const tryAdd = (gid: string) => {
        if (!gid || blocked.has(gid) || inList.has(gid) || next.length >= STUDY_WHITELIST_LIMIT) return;
        inList.add(gid);
        next.push(gid);
    };

    for (const robotGid of activeTaskRobotGids(snapshot)) {
        tryAdd(robotGid);
    }
    for (const f of snapshot?.friends || []) {
        const gid = validId(f?.gid);
        if (!gid || blocked.has(gid) || inList.has(gid)) continue;
        if (isBotFriend(f)) {
            tryAdd(gid);
            continue;
        }
        if (f?.virtual) continue;
        const mark = studyHosts[gid];
        if (mark?.status === 'locked') continue;
        const friendRestLevel = Number(f?.restaurantLevel || 0);
        const knownRestLevel = friendRestLevel > 0
            ? friendRestLevel
            : Math.max(Number(mark?.hostRestaurantLevel || 0), Number(mark?.maxDishLevel || 0));
        // 没有饭店档案时先用实查补齐菜系/等级，之后按实时规则收敛。
        if (knownRestLevel <= 0 || !cuisineProgress) {
            tryAdd(gid);
            continue;
        }
        const friendCuisineId = Number(f?.cuisineId || f?.restaurantCuisineId || 0);
        const hostCuisineId = friendCuisineId > 0 ? friendCuisineId : Number(mark?.cuisineId || 0);
        if (cuisineProgress.hasUnmasteredMain) {
            // 必须是尚未学完的相应菜系的人，且餐厅等级 >= 我们该菜系未学菜谱的最低等级。
            if (hostCuisineId <= 0) {
                // 菜系未知时先实查一次，拿到真实菜系后下一轮自动按门槛收敛。
                tryAdd(gid);
                continue;
            }
            const cuisineStat = cuisineProgress.byCuisine.get(hostCuisineId);
            if (!cuisineStat || cuisineStat.doneAtMyLevel) continue;
            if (knownRestLevel >= cuisineStat.minUnmasteredLevel) {
                tryAdd(gid);
            }
        } else if (!cuisineProgress.sideDoneAtMyLevel && mark?.hasLearnableSide !== false) {
            if (knownRestLevel >= cuisineProgress.minUnmasteredSideLevel) {
                tryAdd(gid);
            }
        }
    }
    return next;
}

interface PlannedStudyHost {
    gid: string;
    tier: 'task_target' | 'learnable' | 'unscanned' | 'busy_learnable' | 'busy_unknown' | 'last_host' | 'stale_recheck' | 'rescue_recheck';
    hostRestaurantLevel: number;
    maxDishLevel: number;
    hasMain: boolean;
    bestLevel: number;
    meetsUnmasteredLevel: boolean;
    order: number;
    checkedAt?: number;
    hasSidePotential?: boolean;
    hostType?: number;
    taskRecipeId?: number;
}

function compareRescueHost(a: PlannedStudyHost, b: PlannedStudyHost, preferMain: boolean, now: number): number {
    const aFresh = Number(a.checkedAt || 0) > 0 && now - Number(a.checkedAt || 0) < STUDY_RESCUE_FRESH_WINDOW_MS ? 1 : 0;
    const bFresh = Number(b.checkedAt || 0) > 0 && now - Number(b.checkedAt || 0) < STUDY_RESCUE_FRESH_WINDOW_MS ? 1 : 0;
    return (aFresh - bFresh)
        || (Number(Boolean(b.hasSidePotential)) - Number(Boolean(a.hasSidePotential)))
        || comparePlannedStudyHost(a, b, preferMain);
}

/**
 * 极速偷师遇到临时满位（1054106）或上次刚偷过（1054108）时，
 * 把未进入预筛名单的其余非锁定、非黑名单好友也纳入兜底补查队列（不受 100 人截断限制），
 * 直到找到可偷目标或扫完所有可用好友。
 */
function buildFastStudyOverflowRescue(
    snapshot: any,
    auto: any,
    lastHost: string,
    preferMain: boolean,
    studyHosts: Record<string, StudyHostMark>,
    cuisineProgress: CuisineStudyProgress | null,
    now: number,
    alreadyPlannedGids: Set<string>,
): PlannedStudyHost[] {
    if (!Array.isArray(snapshot?.friends) || !snapshot.friends.length) return [];
    const blocked = new Set((auto.restaurant_friend_blacklist || []).map(validId));
    blocked.add(validId(getUserState()?.gid));
    for (const robotGid of activeTaskRobotGids(snapshot)) blocked.add(robotGid);
    const robotGids = allRobotGids(snapshot);
    const friendByGid = new Map<string, any>();
    const rawGids: string[] = [];
    for (const f of snapshot.friends) {
        const gid = validId(f?.gid);
        if (!gid || blocked.has(gid) || alreadyPlannedGids.has(gid) || friendByGid.has(gid)) continue;
        if (f?.virtual && !isBotFriend(f)) continue;
        friendByGid.set(gid, f);
        rawGids.push(gid);
    }
    if (!rawGids.length) return [];
    const offset = rawGids.indexOf(cursor.study) + 1;
    const rotated = [...rawGids.slice(offset), ...rawGids.slice(0, offset)];
    const overflow: PlannedStudyHost[] = [];
    rotated.forEach((gid, order) => {
        const f = friendByGid.get(gid);
        const mark = studyHosts[gid];
        const isLast = !!lastHost && gid === lastHost;
        if (isLast || isRecentHostBlocked(mark, gid, lastHost) || isFullBusyNow(mark, now)) return;
        const liveRestLevel = Number(f?.restaurantLevel || 0);
        const hostLeveledUp = liveRestLevel > 0 && Number(mark?.hostRestaurantLevel || 0) > 0
            && liveRestLevel > Number(mark.hostRestaurantLevel);
        if (mark?.status === 'locked') {
            const permanentRefused = Number(mark.lastCode) === ITEM_USE_BAD_REQUEST_CODE;
            const unlockedByTime = !permanentRefused && now - Number(mark.checkedAt || 0) >= STUDY_LOCKED_RECHECK_MS;
            const unlockedByLevel = !permanentRefused && hostLeveledUp;
            if (!unlockedByTime && !unlockedByLevel) return;
        }
        const hostType = robotGids.has(gid) ? HOST_TYPE_BOT : 0;
        const hostRestaurantLevel = Math.max(Number(mark?.hostRestaurantLevel || 0), liveRestLevel);
        const maxDishLevel = Number(mark?.maxDishLevel || 0);
        const knownRestLevel = Math.max(hostRestaurantLevel, maxDishLevel);
        const hostCuisineId = Number(f?.cuisineId || f?.restaurantCuisineId || mark?.cuisineId || 0);
        const req = requiredRestaurantLevelForHost(mark, cuisineProgress, hostCuisineId);
        const meetsUnmasteredLevel = !req.done && knownRestLevel > 0 && knownRestLevel >= req.requiredLevel;
        const hasSidePotential = Boolean(
            cuisineProgress
            && !cuisineProgress.sideDoneAtMyLevel
            && mark?.hasLearnableSide !== false
            && (knownRestLevel <= 0 || knownRestLevel >= cuisineProgress.minUnmasteredSideLevel),
        );
        overflow.push({
            gid,
            tier: 'rescue_recheck',
            hostRestaurantLevel,
            maxDishLevel,
            hasMain: false,
            bestLevel: 0,
            meetsUnmasteredLevel,
            order,
            checkedAt: Number(mark?.checkedAt || 0),
            hasSidePotential,
            ...(hostType > 0 ? { hostType } : {}),
        });
    });
    overflow.sort((a, b) => compareRescueHost(a, b, preferMain, now));
    return overflow;
}

function planStudyHosts(
    snapshot: any,
    auto: any,
    lastHost: string,
    myLevel: number,
    preferMain: boolean,
    studyHosts: Record<string, StudyHostMark>,
    isStudyable: (recipeId: number) => boolean,
    cuisineProgress: CuisineStudyProgress | null,
    now: number,
    studyGids?: string[],
): {
    primary: PlannedStudyHost[];
    fallback: PlannedStudyHost[];
    rescue: PlannedStudyHost[];
    totalWhitelist: number;
    skippedExhausted: number;
    skippedLocked: number;
    skippedCuisineDone: number;
    skippedHostLevelLow: number;
    skippedFull: number;
    skippedRecent: number;
    earliestBusyUntil: number;
    knownLearnableCount: number;
} {
    const rotated = hosts(snapshot, auto, 'study', studyGids ? { gids: studyGids } : undefined);
    const robotGids = allRobotGids(snapshot);
    const friendRestLevelByGid = new Map<string, number>();
    const friendCuisineByGid = new Map<string, number>();
    for (const f of snapshot.friends || []) {
        const id = validId(f?.gid);
        if (!id) continue;
        if (Number(f?.restaurantLevel || 0) > 0) {
            friendRestLevelByGid.set(id, Number(f.restaurantLevel));
        }
        const cid = Number(f?.cuisineId || f?.restaurantCuisineId || 0);
        if (cid > 0) friendCuisineByGid.set(id, cid);
    }

    const knownLearnable: PlannedStudyHost[] = [];
    const unscanned: PlannedStudyHost[] = [];
    const lastHostFallback: PlannedStudyHost[] = [];
    const staleRecheck: PlannedStudyHost[] = [];
    const rescueRecheck: PlannedStudyHost[] = [];
    let skippedExhausted = 0;
    let skippedLocked = 0;
    let skippedCuisineDone = 0;
    let skippedHostLevelLow = 0;
    let skippedFull = 0;
    let skippedRecent = 0;
    let earliestBusyUntil = 0;
    let busyFullLearnableCount = 0;

    const noteFullSkip = (busyUntil: number, isLearnable: boolean) => {
        skippedFull += 1;
        if (isLearnable) busyFullLearnableCount += 1;
        if (busyUntil > 0 && (earliestBusyUntil === 0 || busyUntil < earliestBusyUntil)) {
            earliestBusyUntil = busyUntil;
        }
    };

    rotated.forEach((gid, order) => {
        const mark = studyHosts[gid];
        const hostType = robotGids.has(gid) ? HOST_TYPE_BOT : 0;
        const liveRestLevel = friendRestLevelByGid.get(gid) || 0;
        const liveCuisineId = friendCuisineByGid.get(gid) || 0;
        const hostRestaurantLevel = Math.max(Number(mark?.hostRestaurantLevel || 0), liveRestLevel);
        const maxDishLevel = Number(mark?.maxDishLevel || 0);
        const knownRestLevel = Math.max(hostRestaurantLevel, maxDishLevel);
        const hostCuisineId = Number(mark?.cuisineId || liveCuisineId || 0);
        const hostLeveledUp = liveRestLevel > 0 && Number(mark?.hostRestaurantLevel || 0) > 0
            && liveRestLevel > Number(mark.hostRestaurantLevel);
        const req = requiredRestaurantLevelForHost(mark, cuisineProgress, hostCuisineId);
        const meetsUnmasteredLevel = !req.done && knownRestLevel > 0 && knownRestLevel >= req.requiredLevel;
        const isLast = !!lastHost && gid === lastHost;
        const busyUntil = Number(mark?.busyUntil || 0);
        const recentBlocked = isRecentHostBlocked(mark, gid, lastHost);
        const fullBusyNow = isFullBusyNow(mark, now);

        const makeEntry = (
            tier: PlannedStudyHost['tier'],
            hasMain = false,
            bestLevel = 0,
        ): PlannedStudyHost => ({
            gid,
            tier,
            hostRestaurantLevel,
            maxDishLevel,
            hasMain,
            bestLevel,
            meetsUnmasteredLevel,
            order,
            checkedAt: Number(mark?.checkedAt || 0),
            ...(hostType > 0 ? { hostType } : {}),
        });
        const addRescueRecheck = () => {
            // 恢复补查不重复打扰当前 lastHost，也不绕过已知未开放/不可进入状态。
            if (!isLast && !recentBlocked && !fullBusyNow) rescueRecheck.push(makeEntry('rescue_recheck'));
        };

        // 1) 若本地档案明确记录了该好友还有当前等级未掌握的具体菜品，优先直奔目标不误杀。
        if (mark?.status === 'learnable') {
            const stillLearnable = (mark.learnableDishes || []).filter((d) =>
                positive(d.recipeId)
                && positive(d.level)
                && (myLevel <= 0 || d.level <= myLevel)
                && isStudyable(d.recipeId));
            if (stillLearnable.length > 0) {
                const hasMain = stillLearnable.some(d => d.isMain);
                const bestLevel = preferMain && hasMain
                    ? Math.max(...stillLearnable.filter(d => d.isMain).map(d => d.level))
                    : Math.max(...stillLearnable.map(d => d.level));
                if (recentBlocked) {
                    // 服务端已返回 1054108 且仍为上次偷师目标：不反复重打，等切到别的好友成功后再自动恢复。
                    skippedRecent += 1;
                } else if (fullBusyNow) {
                    // 临时接待位已满仍在冷却期内：先跳过看其他人，冷却结束后自动恢复主队列。
                    noteFullSkip(busyUntil, true);
                } else if (isLast) {
                    lastHostFallback.push(makeEntry('last_host', hasMain, bestLevel));
                } else {
                    knownLearnable.push(makeEntry('learnable', hasMain, bestLevel));
                }
                return;
            }
        }

        // 2) 仅按餐厅等级做菜系完学与未学门槛剪枝（不看农场等级）：
        //    - 我当前等级已把该菜系全部偷师完（且无未学配餐）→ 在我升级有新菜谱前不看该菜系的人；
        //    - 我已学完该菜系某等级以下的所有菜谱，而好友餐厅等级低于未学最低门槛 → 不看。
        const cuisineStat = cuisineProgress && hostCuisineId > 0
            ? cuisineProgress.byCuisine.get(hostCuisineId)
            : undefined;
        if (cuisineProgress && cuisineStat) {
            const effectiveHostLevel = hostRestaurantLevel > 0
                ? hostRestaurantLevel
                : (mark?.status === 'exhausted' && maxDishLevel > 0 ? maxDishLevel : 0);
            const sideCovered = cuisineProgress.sideDoneAtMyLevel
                || mark?.hasLearnableSide === false
                || (effectiveHostLevel > 0 && effectiveHostLevel < cuisineProgress.minUnmasteredSideLevel);

            if (cuisineStat.doneAtMyLevel && sideCovered) {
                skippedCuisineDone += 1;
                addRescueRecheck();
                return;
            }
            if (!cuisineStat.doneAtMyLevel
                && effectiveHostLevel > 0
                && effectiveHostLevel < cuisineStat.minUnmasteredLevel
                && sideCovered) {
                skippedHostLevelLow += 1;
                addRescueRecheck();
                return;
            }
        }

        if (mark?.status === 'learnable') {
            // 本地记录的可学菜已全部学完且未命中菜系剪枝，复核一次对方是否还有其他可学菜。
            if (recentBlocked) skippedRecent += 1;
            else if (fullBusyNow) noteFullSkip(busyUntil, false);
            else if (isLast) lastHostFallback.push(makeEntry('last_host'));
            else unscanned.push(makeEntry('unscanned'));
            return;
        }

        if (mark?.status === 'exhausted') {
            const nextUnlock = Number(mark.nextUnlockLevel || 0);
            const unlockedByMyLevel = myLevel > Number(mark.myLevel || 0)
                && (!(nextUnlock > 0) || myLevel >= nextUnlock);
            if (unlockedByMyLevel || hostLeveledUp) {
                if (recentBlocked) skippedRecent += 1;
                else if (fullBusyNow) noteFullSkip(busyUntil, false);
                else if (isLast) lastHostFallback.push(makeEntry('last_host'));
                else unscanned.push(makeEntry('unscanned'));
                return;
            }
            if (now - Number(mark.checkedAt || 0) >= STUDY_EXHAUSTED_RECHECK_MS) {
                staleRecheck.push(makeEntry('stale_recheck'));
            } else {
                skippedExhausted += 1;
                addRescueRecheck();
            }
            return;
        }

        if (mark?.status === 'locked') {
            const permanentRefused = Number(mark.lastCode) === ITEM_USE_BAD_REQUEST_CODE;
            if (!permanentRefused && (now - Number(mark.checkedAt || 0) >= STUDY_LOCKED_RECHECK_MS || hostLeveledUp)) {
                staleRecheck.push(makeEntry('stale_recheck'));
            } else {
                skippedLocked += 1;
            }
            return;
        }

        // 未扫描过，或上次仅遇到临时接待位满（1054106）/ 上次刚偷过（1054108）
        if (recentBlocked) skippedRecent += 1;
        else if (fullBusyNow) noteFullSkip(busyUntil, false);
        else if (isLast) lastHostFallback.push(makeEntry('last_host'));
        else unscanned.push(makeEntry('unscanned'));
    });

    const primary = [...knownLearnable, ...unscanned].sort((a, b) => comparePlannedStudyHost(a, b, preferMain));
    lastHostFallback.sort((a, b) => comparePlannedStudyHost(a, b, preferMain));
    staleRecheck.sort((a, b) => comparePlannedStudyHost(a, b, preferMain));
    rescueRecheck.sort((a, b) => compareRescueHost(a, b, preferMain, now));

    return {
        primary,
        fallback: [...lastHostFallback, ...staleRecheck],
        rescue: rescueRecheck,
        totalWhitelist: rotated.length,
        skippedExhausted,
        skippedLocked,
        skippedCuisineDone,
        skippedHostLevelLow,
        skippedFull,
        skippedRecent,
        earliestBusyUntil,
        knownLearnableCount: knownLearnable.length + busyFullLearnableCount,
    };
}

/** 从偷师派驻列表中计算最早需要唤醒结算的时间戳（毫秒）；无进行中/待结算任务返回 0。 */
export function extractActiveStudyEndMs(dispatches: any[], now: number = Date.now()): number {
    if (!Array.isArray(dispatches)) return 0;
    let earliest = 0;
    for (const d of dispatches) {
        const status = Number(d?.status);
        let endMs = 0;
        if (status === 2) {
            const id = validId(d?.dispatchId);
            if (id && blockedTuitionDispatches.has(id)) continue;
            endMs = now;
        } else if (status === 1) {
            const remainingSec = Number(d?.remainingSec);
            const startMs = Number(d?.startMs);
            const durationSec = Number(d?.durationSec);
            if (Number.isFinite(remainingSec) && remainingSec > 0) {
                endMs = now + remainingSec * 1000;
            } else if (Number.isFinite(startMs) && startMs > 0 && Number.isFinite(durationSec) && durationSec > 0) {
                const plannedEnd = startMs + durationSec * 1000;
                endMs = plannedEnd > now ? plannedEnd : now + STUDY_PENDING_FLIP_RETRY_MS;
            } else {
                endMs = now + STUDY_PENDING_FLIP_RETRY_MS;
            }
        }
        if (endMs > 0 && (earliest === 0 || endMs < earliest)) earliest = endMs;
    }
    return earliest;
}

function exitFailed() {
    return Object.assign(Error('好友餐厅离场未确认，停止本轮巡查'), { code: 'RESTAURANT_FRIEND_LEAVE_UNCONFIRMED' });
}

async function visit<T>(
    gid: string,
    run: () => Promise<T>,
    hooks?: { onEnterSent?: () => void; onRefused?: (code: number) => void; hostType?: number },
): Promise<T | undefined> {
    const hostType = Number(hooks?.hostType || 0);
    const host = {
        host_gid: gid,
        global_scene_id: 3,
        ...(Number.isSafeInteger(hostType) && hostType > 0 ? { host_type: hostType } : {}),
    };
    const parent = getAmbientSendContext();
    const socket = getWs();
    let leave = false;
    await paceVisitDelay('host');
    try {
        let entered: any;
        try {
            await paceVisitDelay('rpc');
            entered = await runWithSendContext({
                check: (service: string, method: string) => parent?.check(service, method) || null,
                onSent(service: string, method: string) {
                    leave = true;
                    hooks?.onEnterSent?.();
                    parent?.onSent(service, method);
                },
            }, () => rpc('enterFriend', { ...host, reason: 2 }, true, {
                expectedErrorCodes: ENTER_SCENE_REFUSED_CODE_LIST,
            }));
        } catch (error: any) {
            // 服务端明确拒绝进入（含 1000020 如农场 NPC 小果无法进餐厅）说明未入场，不补发 LeaveScene；超时等无错误码场景保持保守离场。
            if (isEnterSceneRefused(error)) {
                leave = false;
                hooks?.onRefused?.(errorCode(error) || 1054003);
                return;
            }
            if (errorCode(error) > 0) {
                leave = false;
            }
            throw error;
        }
        leave = true;
        if (Number(entered?.global_scene_id) !== 3 || getWs() !== socket) return;
        await paceVisitDelay('rpc');
        return await run();
    } finally {
        try {
            if (leave) {
                if (getWs() !== socket) throw exitFailed();
                // Exiting must still run after the usual operation budget or deadline expires.
                await paceVisitDelay('rpc');
                try {
                    const reply = await runWithSendContext({ check: () => null, onSent: () => {} },
                        () => rpc('leaveFriend', host, true));
                    if (!reply) throw exitFailed();
                } catch { throw exitFailed(); }
            }
        } finally {
            lastHostVisitEndAt = Date.now();
        }
    }
}

async function inRestaurant(run: () => Promise<{ changed: boolean; detail: string }>) {
    const result = await inScene(run);
    if (result?.sceneRestored === false) throw exitFailed();
    return result;
}

function syncStudyHostFromVisitor(
    guard: any,
    gid: string,
    restaurant: any,
    friendFarmLevel: number,
    myLevel: number,
): void {
    if (!guard?.getStudyHosts || !guard?.saveStudyHost) return;
    const brief = restaurant?.brief;
    const hostRestaurantLevel = Number(brief?.level || 0);
    const cuisineId = Number(brief?.cuisine_id || 0);
    if (!(hostRestaurantLevel > 0 || cuisineId > 0)) return;
    try {
        const prev: StudyHostMark | undefined = guard.getStudyHosts()[gid];
        const leveledUp = hostRestaurantLevel > 0 && Number(prev?.hostRestaurantLevel || 0) > 0
            && hostRestaurantLevel > Number(prev?.hostRestaurantLevel || 0);
        const cuisineChanged = cuisineId > 0 && Number(prev?.cuisineId || 0) > 0
            && cuisineId !== Number(prev?.cuisineId || 0);
        if (!prev) {
            guard.saveStudyHost(gid, {
                status: 'busy',
                checkedAt: 0,
                myLevel,
                ...(cuisineId > 0 ? { cuisineId } : {}),
                ...(hostRestaurantLevel > 0 ? { hostRestaurantLevel } : {}),
                ...(friendFarmLevel > 0 ? { hostFarmLevel: friendFarmLevel } : {}),
            });
            return;
        }
        const shouldReopen = cuisineChanged
            || (leveledUp && (prev.status === 'exhausted' || prev.status === 'locked'))
            || (hostRestaurantLevel > 0 && prev.status === 'locked' && Number(prev.lastCode) !== ITEM_USE_BAD_REQUEST_CODE);
        const next: StudyHostMark = {
            ...prev,
            ...(cuisineId > 0 ? { cuisineId } : {}),
            ...(hostRestaurantLevel > 0 ? { hostRestaurantLevel } : {}),
            ...(friendFarmLevel > 0 ? { hostFarmLevel: friendFarmLevel } : {}),
        };
        if (shouldReopen) {
            next.status = 'busy';
            delete next.busyUntil;
            delete next.learnableDishes;
            delete next.hasLearnableSide;
        }
        guard.saveStudyHost(gid, next);
    } catch { /* 巡查顺手同步档案失败不影响好友巡查 */ }
}

export async function runFriendPatrol(snapshot: any, auto: any, guard?: any) {
    const clean = auto.restaurant_auto_mooch === true;
    const mooch = auto.restaurant_auto_mooch_dish === true;
    const place = auto.restaurant_auto_place_items === true;
    if (!clean && !mooch && !place && auto.restaurant_auto_patrol !== true) return skipped('未开启好友巡查');
    if (quiet(auto)) return skipped('好友静默时段');
    const myGid = validId(getUserState().gid) || 'self';
    const day = todayKey();
    const stack = snapshot.bag?.allItems?.find((item: any) => item.itemId === RESTAURANT_TRASH);
    let stock = place && !snapshot.bagError && snapshot.bag?.bagType === 3 && stack?.canUse === true &&
        !stack.locked && !stack.is_locked && placeItemBlockedDay !== day ? Number(stack.realCount ?? stack.count) : 0;
    if (!positive(stock)) stock = 0;
    if (!clean && !mooch && !stock && auto.restaurant_auto_patrol !== true) return skipped('暂无餐厅垃圾道具');
    const allIds = hosts(snapshot, auto, 'patrol', { limit: 0 });
    if (!allIds.length) return skipped('暂无白名单内可访问的好友');
    const friendLevelByGid = new Map<string, number>();
    const friendBriefByGid = new Map<string, any>();
    for (const f of snapshot.friends || []) {
        const id = validId(f?.gid);
        if (id) {
            friendLevelByGid.set(id, Number(f?.level || 0));
            friendBriefByGid.set(id, f);
        }
    }
    const now = Date.now();
    const studyHosts: Record<string, StudyHostMark> = guard?.getStudyHosts?.() || {};
    const unlockedIds = allIds.filter(gid => !isEnterSceneLocked(studyHosts[gid], friendLevelByGid.get(gid) || 0, now));
    // 优先拜访场景 3 好友列表已标记可蹭饭 (canMooch) 或可清垃圾 (canCleanTrash) 的好友，避免盲轮询漏目标。
    const canMoochNow = mooch && moochQuotaBlockedDay.get(myGid) !== day;
    const priorityIds = unlockedIds.filter(gid => {
        const f = friendBriefByGid.get(gid);
        const moochEligible = canMoochNow && f?.canMooch === true && (moochCheckedUntil.get(`${myGid}:${gid}`) || 0) <= now;
        return moochEligible || (clean && (f?.canCleanTrash === true || Number(f?.trashCount || 0) > 0));
    });
    const restIds = unlockedIds.filter(gid => !priorityIds.includes(gid));
    const ids = [...priorityIds, ...restIds].slice(0, 3);
    if (!ids.length) return skipped('白名单内好友暂不可进入餐厅（未创建或不可访问）');
    const myLevel = Number(snapshot.info?.level || 0);
    return inRestaurant(async () => {
        let visited = 0, cleaned = 0, placed = 0;
        let mooched = 0, moochDishes = 0, moochCoins = 0, moochExp = 0, moochCaught = 0, moochLost = 0;
        const moochSkipReasons: string[] = [];
        for (const gid of ids) {
            if (quiet(auto)) break;
            cursor.patrol = gid;
            await visit(gid, async () => {
                const restaurant = (await rpc('visitorView', { host_gid: gid }))?.restaurant;
                if (!restaurant) return;
                visited++;
                syncStudyHostFromVisitor(guard, gid, restaurant, friendLevelByGid.get(gid) || 0, myLevel);
                const social = restaurant.social;
                if (clean && social?.can_clean_trash === true && social.trashes?.length && !quiet(auto)) {
                    await paceVisitDelay('rpc');
                    const reply = await rpc('cleanTrash', { host_gid: gid, trash_ids: Buffer.alloc(0) }, true);
                    if (positive(Number(reply?.cleaned_count))) cleaned += Number(reply.cleaned_count);
                }
                // 白名单全部蹭饭（与农场偷菜一致，不因有保安而跳过）。
                if (mooch && !quiet(auto)) {
                    if (moochQuotaBlockedDay.get(myGid) === day) {
                        moochSkipReasons.push('quota_day');
                    } else if (!social?.mooch_status) {
                        moochSkipReasons.push('no_status');
                    } else if (social.mooch_status.can_mooch !== true) {
                        moochCheckedUntil.set(`${myGid}:${gid}`, now + MOOCH_FRIEND_RECHECK_MS);
                        const nextMs = Number(social.mooch_status.next_mooch_at_ms || 0);
                        const nextStr = nextMs > 0 ? `@${new Date(nextMs).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}` : '';
                        moochSkipReasons.push(`block=${Number(social.mooch_status.block_reason || 0)}/en=${social.mooch_status.enabled ? 1 : 0}${nextStr}`);
                    } else {
                        try {
                            await paceVisitDelay('rpc');
                            const reply = await rpc('moochDish', { host_gid: gid }, true, { expectedErrorCodes: MOOCH_EXPECTED_ERROR_CODES });
                            mooched++;
                            moochCheckedUntil.set(`${myGid}:${gid}`, now + MOOCH_FRIEND_RECHECK_MS);
                            moochDishes += (reply?.dishes || []).reduce((sum: number, d: any) => sum + Number(d?.count || 0), 0);
                            moochCoins += Number(reply?.coin || 0);
                            moochExp += Number(reply?.exp || 0);
                            if (reply?.guard_catch?.is_moocher_guard === true) moochCaught++;
                            moochLost += (reply?.lost_items || []).reduce((sum: number, it: any) => sum + Number(it?.count || 0), 0);
                        } catch (cause: any) {
                            if (stopOnGatewayYield(cause)) throw cause;
                            const code = errorCode(cause);
                            moochSkipReasons.push(`err=${code || 'unknown'}`);
                            if (MOOCH_QUOTA_STOP_CODES.has(code)) {
                                moochQuotaBlockedDay.set(myGid, day);
                            }
                        }
                    }
                }
                if (stock > 0 && !quiet(auto)) {
                    try {
                        await paceVisitDelay('rpc');
                        const reply = await rpc('useItem', {
                            item: { id: RESTAURANT_TRASH, uid: stack?.uid, count: 1 }, target: { host_gid: gid },
                        }, true, { expectedErrorCodes: [ITEM_USE_BAD_REQUEST_CODE] });
                        if (reply?.used_items?.length !== 1 || Number(reply.used_items[0].id) !== RESTAURANT_TRASH ||
                            Number(reply.used_items[0].count) !== 1) throw Error('放置餐厅垃圾未确认，请核对库存');
                        stock--;
                        placed++;
                    } catch (cause: any) {
                        if (errorCode(cause) === ITEM_USE_BAD_REQUEST_CODE) {
                            // 参数错误不会因换好友或下一轮而好转，当天不再请求。
                            placeItemBlockedDay = day;
                            stock = 0;
                        }
                    }
                }
            }, {
                onRefused: (code: number) => {
                    recordLockedHost(guard, studyHosts, gid, code, friendLevelByGid.get(gid) || 0, myLevel);
                },
            });
            if (!clean && !mooch && !stock && auto.restaurant_auto_patrol !== true) break;
        }
        const moochNote = mooched > 0
            ? `，蹭饭 ${mooched} 次（菜品 ${moochDishes}、金币 +${moochCoins}、经验 +${moochExp}${moochCaught ? `、遇保安 ${moochCaught} 次${moochLost ? `损失 ${moochLost}` : ''}` : ''}）`
            : (mooch && moochSkipReasons.length ? `，蹭饭 0 次（${[...new Set(moochSkipReasons)].join(',')}）` : '');
        return { changed: visited > 0 || mooched > 0, detail: `巡查 ${visited} 位好友，清理 ${cleaned} 处，放置餐厅垃圾 ${placed} 份${moochNote}` };
    });
}

function tuition(item: any): number | undefined {
    if (Number(item?.id) !== FOOD_COIN || !Object.hasOwn(item, 'count') || !/^\d+$/.test(String(item.count))) return;
    const fee = Number(item.count);
    return Number.isSafeInteger(fee) ? fee : undefined;
}

/**
 * 选菜优先级：主菜 > 配菜 → 普通好友 > 机器人 → 菜谱等级高到低 → 熟练度高到低 → 学费低到高。
 */
function compareStudyCandidate(a: any, b: any, preferMain = false, aHostType = 0, bHostType = 0): number {
    const mainRank = preferMain
        ? Number(b.dish?.type === 'main') - Number(a.dish?.type === 'main')
        : 0;
    const hostRank = (aHostType > 0 ? 1 : 0) - (bHostType > 0 ? 1 : 0);
    return mainRank
        || hostRank
        || (b.level - a.level)
        || (b.totalProficiency - a.totalProficiency)
        || ((a.fee ?? 0) - (b.fee ?? 0));
}

/**
 * 扫描队列优先级分桶（数字越小越先扫描）：
 * preferMain 开启时：
 *   0: 已知可学主菜的普通好友
 *   1: 未扫描的普通好友（可能含主菜）
 *   2: 已知可学主菜的机器人
 *   3: 未扫描的机器人（可能含主菜，主菜优先于好友配菜）
 *   4: 已知仅配菜的普通好友
 *   5: 已知仅配菜的机器人
 * preferMain 关闭时：
 *   0: 已知可学的普通好友 → 1: 未扫描普通好友 → 2: 已知可学的机器人 → 3: 未扫描机器人
 */
function studyHostBucket(entry: PlannedStudyHost, preferMain: boolean): number {
    const isBot = Number(entry.hostType || 0) > 0;
    const isKnown = entry.tier === 'learnable' || entry.tier === 'task_target';
    if (preferMain) {
        if (isKnown && entry.hasMain) return isBot ? 2 : 0;
        if (!isKnown) return isBot ? 3 : 1;
        return isBot ? 5 : 4;
    }
    if (isKnown) return isBot ? 2 : 0;
    return isBot ? 3 : 1;
}

function comparePlannedStudyHost(a: PlannedStudyHost, b: PlannedStudyHost, preferMain = false): number {
    return (studyHostBucket(a, preferMain) - studyHostBucket(b, preferMain))
        || (b.bestLevel - a.bestLevel)
        || (Number(b.meetsUnmasteredLevel) - Number(a.meetsUnmasteredLevel))
        || (b.hostRestaurantLevel - a.hostRestaurantLevel)
        || (b.maxDishLevel - a.maxDishLevel)
        || (a.order - b.order);
}

/** 判断后续候选 entry 在理论上是否还可能超越当前最优候选 best，避免提前截断高优先级好友或漏掉主菜。 */
function canExceedBestViable(
    entry: PlannedStudyHost,
    best: { chosen: any; hostType: number },
    preferMain: boolean,
): boolean {
    const bestIsMain = !preferMain || best.chosen?.dish?.type === 'main';
    const bestIsBot = Number(best.hostType || 0) > 0;
    const bestLevel = Number(best.chosen?.level || 0);
    const entryIsBot = Number(entry.hostType || 0) > 0;
    const entryIsKnown = entry.tier === 'learnable' || entry.tier === 'task_target';

    if (bestIsMain) {
        // 已拿到主菜：已知仅配菜的候选不可能超越。
        if (preferMain && entryIsKnown && !entry.hasMain) return false;
        // 已拿到普通好友主菜：任何机器人都不可能超越（好友优先于机器人）。
        if (!bestIsBot && entryIsBot) return false;
        // 同身份档位（同为好友或同为机器人）且明确知道对方上限低于当前最优等级，则不可能超越。
        if (bestIsBot === entryIsBot && bestLevel > 0) {
            if (entryIsKnown && entry.bestLevel > 0 && entry.bestLevel < bestLevel) return false;
            if (!entryIsKnown && entry.hostRestaurantLevel > 0 && entry.hostRestaurantLevel < bestLevel) return false;
        }
        return true;
    }

    // 当前最优还只是配菜（preferMain=true）：任何未扫描目标或已知主菜目标都可能出主菜，必须继续看。
    if (!entryIsKnown || entry.hasMain) return true;
    // 同为仅配菜：好友优先于机器人，同身份下等级低于当前最优则不可能超越。
    if (!bestIsBot && entryIsBot) return false;
    if (bestIsBot === entryIsBot && bestLevel > 0 && entry.bestLevel > 0 && entry.bestLevel < bestLevel) return false;
    return true;
}

export async function runStudy(snapshot: any, auto: any, guard: any, onAttempt?: () => void) {
    if (auto.restaurant_auto_study !== true || quiet(auto)) return skipped('偷师未开启或处于好友静默时段');
    if (snapshot.studyError || snapshot.recipeError || !Array.isArray(snapshot.studyDispatches) ||
        !Array.isArray(snapshot.recipes)) return skipped('偷师或菜谱进度未确认');
    const active = snapshot.studyDispatches.filter((d: any) => [1, 2].includes(Number(d.status)));
    // 服务端同一时间只允许在一家偷师（否则回 1054105），有派驻未结算就不再派，但把结束时间回传用于准点唤醒。
    if (active.length > 0) {
        return skipped('已有偷师进行中，等待结束', { studyEndAtMs: extractActiveStudyEndMs(active) });
    }
    const lastHost = validId(snapshot.studyDispatches.slice()
        .sort((a: any, b: any) => Number(b.startMs || 0) - Number(a.startMs || 0))[0]?.hostGid);
    // 未学过的其他菜系菜谱不会出现在自己的 recipeAll 列表里，不能因为 recipes 里没有 notMastered 就跳过偷师。
    const recipeById = new Map<number, any>(snapshot.recipes.map((r: any) => [Number(r.recipeId), r]));
    const isStudyable = (recipeId: number): boolean => {
        if (active.some((d: any) => Number(d.recipeId) === recipeId)) return false;
        const existing = recipeById.get(recipeId);
        if (!existing) return true;
        return existing.notMastered === true && !existing.mastered && !existing.levelLocked;
    };
    const limit = positive(auto.restaurant_study_limit) ? auto.restaurant_study_limit : 0;
    const perAction = positive(auto.restaurant_coin_limit) ? auto.restaurant_coin_limit : 0;
    const fastStudy = auto.restaurant_auto_study_fast === true;
    const preferMain = fastStudy;
    const myLevel = Number(snapshot.info?.level || 0);
    const now = Date.now();
    const studyHosts: Record<string, StudyHostMark> = guard?.getStudyHosts?.() || {};
    const cuisineProgress = buildCuisineStudyProgress(myLevel, isStudyable);
    // 极速偷师使用每轮实时计算的内部候选名单，不读写巡查与清洁的 restaurant_friend_gids。
    const fastStudyWhitelist = fastStudy
        ? buildFastStudyWhitelist(snapshot, auto, studyHosts, cuisineProgress)
        : undefined;
    const blockedTargets = new Set<string>((auto.restaurant_friend_blacklist || []).map(validId));
    blockedTargets.add(validId(getUserState()?.gid));
    // 餐厅任务指定的是机器人餐厅；即使它出现在普通好友列表里，也必须使用 host_type=1。
    const taskTargets = activeStudyTaskTargets(snapshot.tasks || [])
        .filter(target => !blockedTargets.has(target.gid))
        .map(target => ({ ...target, hostType: HOST_TYPE_BOT }));
    let taskFullSkipped = 0;
    let taskRecentSkipped = 0;
    let taskEarliestBusyUntil = 0;
    const taskQueue: PlannedStudyHost[] = [];
    taskTargets.forEach((target, order) => {
        const mark = studyHosts[target.gid];
        if (isRecentHostBlocked(mark, target.gid, lastHost)) {
            taskRecentSkipped += 1;
            return;
        }
        if (isFullBusyNow(mark, now)) {
            const busyUntil = Number(mark?.busyUntil || 0);
            taskFullSkipped += 1;
            if (taskEarliestBusyUntil === 0 || busyUntil < taskEarliestBusyUntil) {
                taskEarliestBusyUntil = busyUntil;
            }
            return;
        }
        const dish: any = catalog.dishes?.[String(target.recipeId)] || {};
        taskQueue.push({
            gid: target.gid,
            tier: 'task_target',
            hostRestaurantLevel: Number(mark?.hostRestaurantLevel || 0),
            maxDishLevel: Number(mark?.maxDishLevel || 0),
            hasMain: dish.type === 'main',
            bestLevel: Number(dish.level || 0),
            meetsUnmasteredLevel: true,
            order,
            hostType: target.hostType,
            taskRecipeId: target.recipeId,
        });
    });
    const plan = planStudyHosts(snapshot, auto, lastHost, myLevel, preferMain, studyHosts, isStudyable, cuisineProgress, now, fastStudyWhitelist);
    const alreadyPlannedGids = new Set<string>([
        ...(fastStudyWhitelist || []),
        ...taskQueue.map(e => e.gid),
    ]);
    const overflowRescue = fastStudy
        ? buildFastStudyOverflowRescue(snapshot, auto, lastHost, preferMain, studyHosts, cuisineProgress, now, alreadyPlannedGids)
        : [];
    const allRescue = [...plan.rescue, ...overflowRescue];
    const totalSkippedFull = plan.skippedFull + taskFullSkipped;
    const totalSkippedRecent = plan.skippedRecent + taskRecentSkipped;
    const earliestBusyUntil = [plan.earliestBusyUntil, taskEarliestBusyUntil]
        .filter(t => t > now)
        .reduce((min, t) => (min === 0 || t < min ? t : min), 0);
    if (!taskQueue.length && !taskFullSkipped && !taskRecentSkipped && !plan.totalWhitelist && !overflowRescue.length) return skipped('暂无白名单内可访问的好友');
    const hasTaskTargets = taskQueue.length > 0;
    const primaryQueue = hasTaskTargets
        ? [...taskQueue, ...plan.primary].sort((a, b) => comparePlannedStudyHost(a, b, preferMain))
        : plan.primary;
    const hasTransientBlock = totalSkippedFull > 0 || totalSkippedRecent > 0;
    const queue = [...primaryQueue, ...allRescue, ...plan.fallback];
    if (!primaryQueue.length && !plan.fallback.length && !(hasTransientBlock && allRescue.length)) {
        const parts: string[] = [];
        if (totalSkippedFull) parts.push(`接待位已满冷却中 ${totalSkippedFull} 位`);
        if (totalSkippedRecent) parts.push(`上次刚偷过 ${totalSkippedRecent} 位`);
        if (plan.skippedCuisineDone) parts.push(`菜系当前等级已学完 ${plan.skippedCuisineDone} 位`);
        if (plan.skippedHostLevelLow) parts.push(`好友餐厅等级低于未学门槛 ${plan.skippedHostLevelLow} 位`);
        if (plan.skippedExhausted) parts.push(`已学完 ${plan.skippedExhausted} 位`);
        if (plan.skippedLocked) parts.push(`未开放/不可进入 ${plan.skippedLocked} 位`);
        if (totalSkippedRecent > 0 && totalSkippedFull === 0) {
            const otherParts = parts.filter(p => !p.startsWith('上次刚偷过'));
            const suffix = otherParts.length ? `（其余好友：${otherParts.join('，')}）` : '';
            return skipped(`上次刚偷过（${totalSkippedRecent} 位）且当前没有其他可偷好友${suffix}`);
        }
        const retryAfterMs = fastStudy && totalSkippedFull > 0
            ? Math.max(STUDY_SCAN_ONLY_MIN_RETRY_MS, Math.min(STUDY_BUSY_RETRY_MS, earliestBusyUntil > now ? earliestBusyUntil - now : STUDY_BUSY_RETRY_MS))
            : 0;
        return skipped(
            `当前等级（Lv.${myLevel || '?'}）白名单内暂无可偷师好友（${parts.join('，') || '均无可学菜品'}）`,
            retryAfterMs ? { retryAfterMs } : undefined,
        );
    }
    const coins = limit ? await guard.availableCoins() : 0;
    const maxAllowedFee = perAction > 0 ? Math.min(limit, perAction, coins) : Math.min(limit, coins);
    const saveMark = (gid: string, mark: StudyHostMark) => {
        studyHosts[gid] = mark;
        try { guard?.saveStudyHost?.(gid, mark); } catch { /* 档案落盘异常不影响本次偷师 */ }
    };
    const markHostFull = (gid: string) => {
        const prev = studyHosts[gid];
        const ts = Date.now();
        if (prev?.status === 'learnable') {
            saveMark(gid, {
                ...prev,
                checkedAt: ts,
                lastCode: STUDY_HOST_FULL_CODE,
                busyUntil: ts + STUDY_HOST_BUSY_COOLDOWN_MS,
            });
            return;
        }
        saveMark(gid, {
            status: 'busy',
            checkedAt: ts,
            myLevel,
            ...(prev?.cuisineId ? { cuisineId: prev.cuisineId } : {}),
            ...(prev?.hostRestaurantLevel ? { hostRestaurantLevel: prev.hostRestaurantLevel } : {}),
            ...(prev?.maxDishLevel ? { maxDishLevel: prev.maxDishLevel } : {}),
            lastCode: STUDY_HOST_FULL_CODE,
            busyUntil: ts + STUDY_HOST_BUSY_COOLDOWN_MS,
        });
    };
    const markRecentHost = (gid: string) => {
        const prev = studyHosts[gid];
        const ts = Date.now();
        if (prev?.status === 'learnable') {
            const next: StudyHostMark = {
                ...prev,
                checkedAt: ts,
                lastCode: STUDY_LAST_HOST_CODE,
            };
            delete next.busyUntil;
            saveMark(gid, next);
            return;
        }
        saveMark(gid, {
            status: 'busy',
            checkedAt: ts,
            myLevel,
            ...(prev?.cuisineId ? { cuisineId: prev.cuisineId } : {}),
            ...(prev?.hostRestaurantLevel ? { hostRestaurantLevel: prev.hostRestaurantLevel } : {}),
            ...(prev?.maxDishLevel ? { maxDishLevel: prev.maxDishLevel } : {}),
            lastCode: STUDY_LAST_HOST_CODE,
        });
    };
    const clearRecentHostMarks = (dispatchedGid: string) => {
        for (const [otherGid, mark] of Object.entries(studyHosts)) {
            if (otherGid === dispatchedGid) continue;
            if (Number(mark?.lastCode || 0) !== STUDY_LAST_HOST_CODE) continue;
            const next: StudyHostMark = { ...mark };
            delete next.lastCode;
            delete next.busyUntil;
            saveMark(otherGid, next);
        }
    };
    const markLocked = (gid: string, code: number) => {
        recordLockedHost(guard, studyHosts, gid, code, 0, myLevel);
    };
    const markFromCandidates = (gid: string, mapped: any[]) => {
        const prev = studyHosts[gid];
        const maxDishLevel = mapped.reduce((m, c) => Math.max(m, Number(c.level || 0)), 0);
        const inferredCuisineId = Number(mapped.find((c: any) => c.dish?.type === 'main' && Number(c.dish?.cuisineId) > 0)?.dish?.cuisineId || 0);
        const cuisineId = inferredCuisineId || Number(prev?.cuisineId || 0);
        const hostRestaurantLevel = Number(prev?.hostRestaurantLevel || 0) > 0
            ? Math.max(Number(prev?.hostRestaurantLevel || 0), maxDishLevel)
            : 0;
        const learnableDishes: StudyHostDishMark[] = [];
        let nextUnlockLevel = 0;
        let hasLearnableSide = false;
        for (const c of mapped) {
            if (!positive(c.recipeId) || !positive(c.level) || !positive(c.proficiencyCap)
                || !(c.totalProficiency >= 0 && c.totalProficiency < c.proficiencyCap)
                || !positive(c.expectedProficiency) || !positive(c.durationSec)
                || !isStudyable(c.recipeId)) continue;
            if (myLevel <= 0 || c.level <= myLevel) {
                const isMain = c.dish?.type === 'main';
                if (!isMain) hasLearnableSide = true;
                learnableDishes.push({ recipeId: c.recipeId, level: c.level, isMain });
            } else if (nextUnlockLevel === 0 || c.level < nextUnlockLevel) {
                nextUnlockLevel = c.level;
            }
        }
        const ts = Date.now();
        const sharedMeta = {
            ...(cuisineId > 0 ? { cuisineId } : {}),
            ...(hostRestaurantLevel > 0 ? { hostRestaurantLevel } : {}),
            ...(prev?.hostFarmLevel ? { hostFarmLevel: prev.hostFarmLevel } : {}),
            ...(nextUnlockLevel > 0 ? { nextUnlockLevel } : {}),
            ...(maxDishLevel > 0 ? { maxDishLevel } : {}),
            hasLearnableSide,
        };
        if (learnableDishes.length > 0) {
            saveMark(gid, {
                status: 'learnable',
                checkedAt: ts,
                myLevel,
                learnableDishes,
                ...sharedMeta,
            });
        } else {
            saveMark(gid, {
                status: 'exhausted',
                checkedAt: ts,
                myLevel,
                ...sharedMeta,
            });
        }
    };

    return inRestaurant(async () => {
        let unreachable = 0;
        let hostFullCount = 0;
        let recentHostCount = 0;
        let locked = 0;
        let overBudget = 0;
        let stopAll = false;
        let deadlineStopped = false;
        let scanned = 0;
        let recheckScanned = 0;
        let attemptedAny = false;
        let dispatchedNow: any = null;
        const viable: Array<{ gid: string; chosen: any; hostType: number }> = [];

        const recordViable = (gid: string, chosen: any, hostType: number) => {
            const idx = viable.findIndex(v => v.gid === gid);
            if (idx >= 0) viable[idx] = { gid, chosen, hostType };
            else viable.push({ gid, chosen, hostType });
            viable.sort((a, b) => compareStudyCandidate(a.chosen, b.chosen, preferMain, a.hostType, b.hostType));
        };
        const dropViable = (gid: string) => {
            const idx = viable.findIndex(v => v.gid === gid);
            if (idx >= 0) viable.splice(idx, 1);
        };

        const dispatchInCurrentScene = async (gid: string, chosen: any, hostType = 0) => {
            const label = `偷师「${chosen.dish.name}」（好友 ${gid}）`;
            let durationSec = Number(chosen.durationSec) || 0;
            let result: any = null;
            try {
                result = await guard.perform({
                    key: `study:${gid}:${chosen.recipeId}`, label, amount: chosen.fee, currency: FOOD_COIN,
                }, async () => {
                    await paceVisitDelay('rpc');
                    const receipt = await rpc('dispatchStudy', {
                        host_gid: gid,
                        dish_id: chosen.recipeId,
                        ...(Number.isSafeInteger(hostType) && hostType > 0 ? { host_type: hostType } : {}),
                    }, true, { expectedErrorCodes: STUDY_EXPECTED_ERROR_CODES });
                    const item = receipt?.preview?.max_tuition;
                    if (!validId(receipt?.dispatch_id) || !positive(Number(item?.id)) || !Object.hasOwn(item, 'count') ||
                        !/^\d+$/.test(String(item.count)) || !Number.isSafeInteger(Number(item.count))) {
                        throw Object.assign(Error('派遣编号或学费未确认，请核对'), { outcomeUnknown: true });
                    }
                    const planSec = Number(receipt?.preview?.plan_study_sec);
                    if (Number.isFinite(planSec) && planSec > 0) durationSec = planSec;
                    // Preserve the actual currency and amount: the shared budget guard handles mismatches.
                    const costs = tuition(item) === 0 ? [] : [{ itemId: Number(item.id), amount: Number(item.count) }];
                    return { completed: 1, costs };
                });
            } catch (cause: any) {
                const code = errorCode(cause);
                const msg = String(cause?.message || cause || '');
                if (code === STUDY_ALREADY_DISPATCHED_CODE || msg.includes('正在其他好友家偷师')) {
                    stopAll = true;
                    return undefined;
                }
                if (code === STUDY_NOT_OPEN_CODE || msg.includes('偷师未开放')) {
                    locked += 1;
                    markLocked(gid, code || STUDY_NOT_OPEN_CODE);
                    return undefined;
                }
                if (code === STUDY_HOST_FULL_CODE) {
                    hostFullCount += 1;
                    markHostFull(gid);
                    return undefined;
                }
                if (code === STUDY_LAST_HOST_CODE) {
                    recentHostCount += 1;
                    markRecentHost(gid);
                    return undefined;
                }
                if (isFriendUnreachable(cause)) {
                    unreachable += 1;
                    markLocked(gid, code || 1054003);
                    return undefined;
                }
                throw cause;
            }
            if (!result) {
                overBudget += 1;
                return undefined;
            }
            clearRecentHostMarks(gid);
            const studyEndAtMs = durationSec > 0 ? Date.now() + durationSec * 1000 : 0;
            return {
                changed: true,
                detail: `已派遣${label}（Lv.${chosen.level}），预计最多 ${chosen.fee} 美食金币`,
                ...(studyEndAtMs ? { studyEndAtMs } : {}),
            };
        };

        const primaryEnd = primaryQueue.length;
        const compareAcrossHosts = fastStudy || hasTaskTargets;
        const hasUnmasteredMain = !cuisineProgress || cuisineProgress.hasUnmasteredMain;
        const transientFailureSeen = (): boolean => hostFullCount + recentHostCount + totalSkippedFull + totalSkippedRecent > 0;
        const entryCouldHaveMain = (candidateEntry: PlannedStudyHost | undefined, index: number): boolean => {
            if (!candidateEntry) return false;
            const rescueActive = candidateEntry.tier === 'rescue_recheck' && transientFailureSeen();
            if (index >= primaryEnd && !rescueActive) return false;
            if (rescueActive) return true;
            const isKnown = candidateEntry.tier === 'learnable' || candidateEntry.tier === 'task_target';
            return !isKnown || candidateEntry.hasMain;
        };
        const seekingMainAt = (index: number): boolean => (
            preferMain
            && hasUnmasteredMain
            && viable.length > 0
            && viable[0]?.chosen?.dish?.type !== 'main'
            && entryCouldHaveMain(queue[index], index)
        );
        let queueIndex = 0;
        while (queueIndex < queue.length && !stopAll && !quiet(auto) && !deadlineStopped) {
            for (; queueIndex < queue.length; queueIndex++) {
                const entry = queue[queueIndex];
                const gid = entry.gid;
                const hostType = Number(entry.hostType || 0);
                if (quiet(auto) || stopAll) break;
                const rescueActive = entry.tier === 'rescue_recheck' && transientFailureSeen();
                if (entry.tier === 'rescue_recheck' && !rescueActive) continue;
                // 主队列已找到可偷师候选时，不再打扰 lastHost 或刷新已学完的好友。
                if (queueIndex >= primaryEnd && viable.length > 0 && !rescueActive) break;
                const seekingMain = seekingMainAt(queueIndex);
                // 极速模式下已拿到候选后：达到对比窗口上限，或后续队列中已不可能出现更高优先级候选时，先尝试已收集的目标；
                // 但只要当前仅拿到配菜且仍有未学完主菜与可能出主菜的后续好友，不得在 8 人处截断而漏掉主菜。
                if (compareAcrossHosts && viable.length > 0) {
                    if (!seekingMain && scanned >= STUDY_FAST_SCAN_LIMIT && !rescueActive) break;
                    if (!canExceedBestViable(entry, viable[0], preferMain)) break;
                }
                const round = currentRound();
                if (round) {
                    const leftMs = round.deadline - Date.now();
                    if (seekingMain) {
                        if (leftMs < STUDY_SCAN_RESERVE_MS) {
                            deadlineStopped = true;
                            break;
                        }
                    } else if (viable.length > 0 && leftMs < STUDY_DISPATCH_RESERVE_MS) {
                        break;
                    } else if (viable.length === 0 && leftMs < STUDY_SCAN_RESERVE_MS) {
                        deadlineStopped = true;
                        break;
                    }
                }

                cursor.study = gid;
                scanned += 1;
                if (rescueActive) recheckScanned += 1;
                const nextEntry = queue[queueIndex + 1];

                await visit(gid, async () => {
                    let candidates: any[] = [];
                    try {
                        const reply = await rpc('studyCandidates', {
                            host_gid: gid,
                            ...(Number.isSafeInteger(hostType) && hostType > 0 ? { host_type: hostType } : {}),
                        }, false, { expectedErrorCodes: STUDY_EXPECTED_ERROR_CODES });
                        candidates = reply?.candidates || [];
                    } catch (cause: any) {
                        const msg = String(cause?.message || cause || '');
                        const code = errorCode(cause);
                        if (code === STUDY_ALREADY_DISPATCHED_CODE || msg.includes('正在其他好友家偷师')) {
                            stopAll = true;
                            return;
                        }
                        if (code === STUDY_NOT_OPEN_CODE || msg.includes('偷师未开放')) {
                            locked += 1;
                            markLocked(gid, code || STUDY_NOT_OPEN_CODE);
                            return;
                        }
                        if (code === STUDY_HOST_FULL_CODE) {
                            hostFullCount += 1;
                            markHostFull(gid);
                            return;
                        }
                        if (code === STUDY_LAST_HOST_CODE) {
                            recentHostCount += 1;
                            markRecentHost(gid);
                            return;
                        }
                        if (isFriendUnreachable(cause)) {
                            unreachable += 1;
                            markLocked(gid, code || 1054003);
                            return;
                        }
                        throw cause;
                    }
                    const mapped = candidates.map((c: any) => ({
                        ...model.mapStudyCandidate(c), fee: tuition(c.preview?.max_tuition),
                    }));
                    markFromCandidates(gid, mapped);

                    const eligible = mapped.filter((c: any) => isStudyable(c.recipeId) && positive(c.level) && c.level <= myLevel &&
                        positive(c.proficiencyCap) && c.totalProficiency >= 0 && c.totalProficiency < c.proficiencyCap &&
                        positive(c.expectedProficiency) && positive(c.durationSec) && c.fee !== undefined);
                    const selectable = entry.taskRecipeId
                        ? eligible.filter((c: any) => c.recipeId === entry.taskRecipeId)
                        : eligible;
                    const choices = selectable.filter((c: any) =>
                        !guard?.isPending?.(`study:${gid}:${c.recipeId}`)
                        && (c.fee === 0 || c.fee <= maxAllowedFee));
                    if (selectable.length > 0 && choices.length === 0) {
                        overBudget += 1;
                        return;
                    }
                    const chosen = choices.sort((a: any, b: any) => compareStudyCandidate(a, b, preferMain))[0];
                    if (!chosen || quiet(auto)) return;
                    recordViable(gid, chosen, hostType);
                    const isBestNow = viable[0]?.gid === gid;
                    const seekingNextMain = seekingMainAt(queueIndex + 1);
                    const nextIsRescue = nextEntry?.tier === 'rescue_recheck' && transientFailureSeen();
                    const nextWillStopIfFound = !nextEntry
                        || (queueIndex + 1 >= primaryEnd && !nextIsRescue)
                        || (compareAcrossHosts && !seekingNextMain && scanned >= STUDY_FAST_SCAN_LIMIT)
                        || (compareAcrossHosts && !canExceedBestViable(nextEntry, viable[0], preferMain));
                    // 跨好友比较；兜底补查（rescue_recheck）阶段只要扫到可偷菜就立刻趁在场派遣，不再拖延；
                    // 主队列普通好友已经找到满级主菜或后续已不可能超越当前最优时趁在场直接派遣。
                    const priorityCapReached = myLevel > 0 && chosen.level >= myLevel && (!preferMain || chosen.dish?.type === 'main');
                    // 机器人目标不能在普通好友尚未比较完时凭满级短路，否则会抢占普通好友主菜优先级。
                    if (rescueActive || !compareAcrossHosts || (isBestNow && (nextWillStopIfFound || (!hostType && priorityCapReached)))) {
                        dispatchedNow = await dispatchInCurrentScene(gid, chosen, hostType);
                        if (!dispatchedNow) dropViable(gid);
                    }
                }, {
                    onEnterSent: () => { attemptedAny = true; },
                    onRefused: (code: number) => {
                        unreachable += 1;
                        if (!entry.taskRecipeId) markLocked(gid, code);
                    },
                    hostType,
                });
                if (stopAll) {
                    if (attemptedAny) onAttempt?.();
                    return skipped('已在其他好友餐厅偷师，等本次结束后再派');
                }
                if (dispatchedNow) {
                    if (attemptedAny) onAttempt?.();
                    return dispatchedNow;
                }
            }
            if (stopAll) {
                if (attemptedAny) onAttempt?.();
                return skipped('已在其他好友餐厅偷师，等本次结束后再派');
            }
            if (deadlineStopped) break;

            // 已收集的候选若在二次进场时变满或刚偷过，继续从刚才的中断位置扫描剩余好友。
            for (const target of [...viable]) {
                if (stopAll || quiet(auto)) break;
                const outcome = await visit(
                    target.gid,
                    () => dispatchInCurrentScene(target.gid, target.chosen, target.hostType),
                    { hostType: target.hostType },
                );
                if (stopAll) {
                    if (attemptedAny) onAttempt?.();
                    return skipped('已在其他好友餐厅偷师，等本次结束后再派');
                }
                if (outcome) {
                    if (attemptedAny) onAttempt?.();
                    return outcome;
                }
            }
            viable.length = 0;
        }

        if (deadlineStopped) {
            const activeTotal = transientFailureSeen()
                ? queue.length
                : queue.filter(e => e.tier !== 'rescue_recheck').length;
            return skipped(`本轮时长将尽（已核查 ${scanned}/${Math.max(scanned, activeTotal)} 位好友），稍后继续扫描剩余白名单`, {
                retryAfterMs: STUDY_INCOMPLETE_RETRY_MS,
                incomplete: true,
            });
        }
        if (attemptedAny) onAttempt?.();
        const totalFull = hostFullCount + totalSkippedFull;
        const totalRecent = recentHostCount + totalSkippedRecent;
        const shouldRetryFull = fastStudy && totalFull > 0;
        const fullRetryMs = totalSkippedFull > 0 && earliestBusyUntil > Date.now()
            ? Math.max(STUDY_SCAN_ONLY_MIN_RETRY_MS, Math.min(STUDY_BUSY_RETRY_MS, earliestBusyUntil - Date.now()))
            : STUDY_BUSY_RETRY_MS;
        const retryExtra = shouldRetryFull ? { retryAfterMs: fullRetryMs } : undefined;
        const recheckNote = recheckScanned > 0 ? `，已补查剩余 ${recheckScanned} 位` : '';
        if (totalFull > 0 && totalRecent > 0) {
            return skipped(
                `好友餐厅接待位已满（${totalFull} 位）、上次刚偷过（${totalRecent} 位）${recheckNote}，稍后再试其他好友`,
                retryExtra,
            );
        }
        if (totalFull > 0) {
            return skipped(`好友餐厅接待位已满（${totalFull} 位）${recheckNote}，稍后再试`, retryExtra);
        }
        if (totalRecent > 0) {
            const otherParts: string[] = [];
            if (overBudget > 0) otherParts.push(`超预算 ${overBudget} 位`);
            if (plan.skippedCuisineDone > 0) otherParts.push(`菜系已学完 ${plan.skippedCuisineDone} 位`);
            if (plan.skippedHostLevelLow > 0) otherParts.push(`等级低于门槛 ${plan.skippedHostLevelLow} 位`);
            const otherExhausted = plan.skippedExhausted + Math.max(0, scanned - hostFullCount - recentHostCount - locked - unreachable - overBudget);
            if (otherExhausted > 0) otherParts.push(`无可学 ${otherExhausted} 位`);
            if (locked + plan.skippedLocked > 0) otherParts.push(`未开放 ${locked + plan.skippedLocked} 位`);
            if (unreachable > 0) otherParts.push(`不可进入 ${unreachable} 位`);
            const extraNote = otherParts.length ? `（其余好友：${otherParts.join('，')}）` : '';
            return skipped(`上次刚偷过（${totalRecent} 位）${recheckNote}且当前没有其他可偷好友${extraNote}`);
        }
        if (overBudget) return skipped(`发现可偷师菜品但超出学费上限或可用美食金币不足（${overBudget} 位）`);
        if (locked && scanned === locked) return skipped(`偷师未开放（餐厅等级不足，${locked} 位）`);
        if (unreachable && scanned === unreachable) return skipped(`好友餐厅暂不可进入（${unreachable} 位）`);
        const summaryParts: string[] = [];
        if (plan.skippedCuisineDone > 0) summaryParts.push(`菜系当前等级已学完 ${plan.skippedCuisineDone} 位`);
        if (plan.skippedHostLevelLow > 0) summaryParts.push(`好友等级低于未学门槛 ${plan.skippedHostLevelLow} 位`);
        const totalExhausted = plan.skippedExhausted + Math.max(0, scanned - hostFullCount - recentHostCount - locked - unreachable - overBudget);
        if (totalExhausted > 0) summaryParts.push(`已学完/无可学 ${totalExhausted} 位`);
        if (locked + plan.skippedLocked > 0) summaryParts.push(`未开放/不可进入 ${locked + plan.skippedLocked} 位`);
        if (unreachable > 0) summaryParts.push(`暂不可进入 ${unreachable} 位`);
        return skipped(
            summaryParts.length
                ? `当前等级（Lv.${myLevel || '?'}）暂无可偷师菜品（${summaryParts.join('，')}）`
                : '没有符合条件和学费限制的偷师菜品',
        );
    });
}

export async function runRecall(snapshot: any, auto: any, guard?: any) {
    if (auto.restaurant_auto_recall_study !== true || snapshot.studyError) return skipped('未开启召回或进度未知');
    const dispatches = new Map<string, any>();
    for (const d of snapshot.studyDispatches || []) {
        const id = validId(d.dispatchId);
        if (id && Number(d.status) === 2 && !dispatches.has(id)) dispatches.set(id, d);
    }
    // 清理已不在待结算列表中的阻塞缓存（例如用户已在游戏内手动结清学费）。
    for (const cachedId of [...blockedTuitionDispatches.keys()]) {
        if (!dispatches.has(cachedId)) blockedTuitionDispatches.delete(cachedId);
    }
    if (!dispatches.size) return skipped('暂无已完成待结算的偷师');
    return inRestaurant(async () => {
        let done = 0;
        let paidCount = 0;
        const blockedReasons: string[] = [];

        const settleTuition = async (id: string, dishName: string, feeInfo: { itemId: number; amount: number; name: string } | null) => {
            if (!feeInfo) {
                const reason = `偷师「${dishName}」(#${id}) 有待缴学费但未返回金额，请进游戏结清后召回`;
                blockedTuitionDispatches.set(id, reason);
                blockedReasons.push(reason);
                return;
            }
            if (feeInfo.itemId !== FOOD_COIN) {
                const reason = `偷师「${dishName}」(#${id}) 待缴学费为 ${feeInfo.name} ×${feeInfo.amount}（非美食金币），请手动结清`;
                blockedTuitionDispatches.set(id, reason);
                blockedReasons.push(reason);
                return;
            }
            if (!guard || typeof guard.perform !== 'function') {
                const reason = `偷师「${dishName}」(#${id}) 有待缴学费 ${feeInfo.name} ×${feeInfo.amount}，请进游戏或面板结清`;
                blockedTuitionDispatches.set(id, reason);
                blockedReasons.push(reason);
                return;
            }
            try {
                const result = await guard.perform({
                    key: `study_tuition:${id}`,
                    label: `结清偷师学费「${dishName}」`,
                    amount: feeInfo.amount,
                    currency: FOOD_COIN,
                }, async () => {
                    const reply = await rpc('payStudyTuition', { dispatch_id: id }, true);
                    const costItem = reply?.cost;
                    const actualId = Number(costItem?.id || 0);
                    const actualCount = Number(costItem?.count ?? NaN);
                    const hasValidCost = actualId === FOOD_COIN
                        && Object.hasOwn(costItem || {}, 'count')
                        && /^\d+$/.test(String(costItem.count))
                        && Number.isSafeInteger(actualCount);
                    if (!reply?.gain_result && !hasValidCost) {
                        throw Object.assign(Error('偷师学费结清结果未确认，请核对余额'), { outcomeUnknown: true });
                    }
                    return {
                        completed: 1,
                        costs: [{ itemId: FOOD_COIN, amount: hasValidCost ? actualCount : feeInfo.amount }],
                        reply,
                    };
                });
                if (!result) {
                    // 金币余额/保留线/单次或日预算不足时不发 RPC，也不永久锁死，等余额或预算满足后可自动恢复。
                    blockedReasons.push(`偷师「${dishName}」(#${id}) 待缴学费 ${feeInfo.name} ×${feeInfo.amount} 超出当前可用美食金币或预算限制，请提高预算或手动结清`);
                    return;
                }
                blockedTuitionDispatches.delete(id);
                done++;
                paidCount++;
            } catch (cause: any) {
                if (cause?.outcomeUnknown || stopOnGatewayYield(cause)) throw cause;
                const reason = `偷师「${dishName}」(#${id}) 自动结清学费（${feeInfo.name} ×${feeInfo.amount}）失败：${cause?.message || cause}，请进游戏结清`;
                blockedTuitionDispatches.set(id, reason);
                blockedReasons.push(reason);
            }
        };

        for (const [id, d] of [...dispatches.entries()].slice(0, 3)) {
            const cachedBlock = blockedTuitionDispatches.get(id);
            if (cachedBlock) {
                blockedReasons.push(cachedBlock);
                continue;
            }
            const dishName = String(d?.dish?.name || `#${id}`);
            const upfrontTuition = extractDispatchTuition(d);
            if (upfrontTuition) {
                await settleTuition(id, dishName, upfrontTuition);
                continue;
            }
            try {
                const reply = await rpc('recallStudy', { dispatch_id: id }, true, {
                    expectedErrorCodes: [STUDY_TUITION_DUE_CODE],
                });
                if (!reply?.gain_result) throw Error('偷师召回结果未确认，请核对');
                blockedTuitionDispatches.delete(id);
                done++;
            } catch (cause: any) {
                if (!isTuitionDueError(cause)) throw cause;
                // 服务端报 1054111（有待缴学费，需先结清）：立即重读一次派遣列表确认最新学费金额后按预算自动结清。
                let liveTuition: { itemId: number; amount: number; name: string } | null = null;
                try {
                    const liveReply = await rpc('studyDispatches');
                    const liveRecord = (liveReply?.records || []).find((r: any) => validId(r?.dispatch_id) === id);
                    liveTuition = extractDispatchTuition(liveRecord);
                } catch { /* 读取失败按未知学费进入阻塞提示 */ }
                await settleTuition(id, dishName, liveTuition);
            }
        }

        if (done > 0) {
            const parts: string[] = [];
            if (paidCount > 0) parts.push(`已结清学费并结算 ${paidCount} 个偷师任务`);
            if (done > paidCount) parts.push(`已召回 ${done - paidCount} 个偷师任务`);
            if (blockedReasons.length) parts.push(`另有阻塞：${blockedReasons.join('；')}`);
            return {
                changed: true,
                detail: parts.join('，'),
                ...(blockedReasons.length ? { blocked: true } : {}),
            };
        }
        if (blockedReasons.length > 0) {
            return skipped(blockedReasons.join('；'), { blocked: true });
        }
        return skipped('暂无已完成待结算的偷师');
    });
}
