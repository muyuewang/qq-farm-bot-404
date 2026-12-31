import type { StudyHostDishMark, StudyHostMark } from './auto-budget';

const { getSystemClockMinutes } = require('../../utils/utils');
const { getUserState, getWs } = require('../../utils/network');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');
const { currentRound, stopOnGatewayYield } = require('./round');
const { inScene, rpc } = require('./transport');
const model = require('./model');
const catalog = require('./catalog');
const { activeStudyTaskTargets } = require('./study-targets');

const FOOD_COIN = 1034;
const RESTAURANT_TRASH = 390001;
const HOST_TYPE_BOT = 1;
const STUDY_FAST_SCAN_LIMIT = 8;
/** 扫描多好友比等级时至少为最终派遣保留的剩余单轮时长（毫秒）。 */
const STUDY_DISPATCH_RESERVE_MS = 4500;
/** 尚未找到候选时继续扫描下一位好友所需的最低剩余时长（毫秒）。 */
const STUDY_SCAN_RESERVE_MS = 2500;
/** 偷师状态仍为 1 但剩余秒数为 0 时，等待服务端翻态的重试延迟（毫秒）。 */
const STUDY_PENDING_FLIP_RETRY_MS = 10_000;
/** 本轮因单轮时长将尽未扫完白名单时，短延迟续扫（毫秒）。 */
const STUDY_INCOMPLETE_RETRY_MS = 30_000;
/** 极速模式下因好友暂满/暂不可偷未派出时的补醒重试间隔（毫秒）。 */
const STUDY_BUSY_RETRY_MS = 5 * 60_000;
/** 临时接待位已满或刚偷过时的短降权窗口（毫秒）；若无其他可偷好友仍会兜底尝试。 */
const STUDY_HOST_BUSY_COOLDOWN_MS = 2 * 60_000;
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
const STUDY_HOST_UNAVAILABLE_CODES = new Set([1054106, 1054108]);
const STUDY_NOT_OPEN_CODE = 1054101;
const STUDY_ALREADY_DISPATCHED_CODE = 1054105;
const STUDY_TUITION_DUE_CODE = 1054111;
const ITEM_USE_BAD_REQUEST_CODE = 1000020;
const STUDY_EXPECTED_ERROR_CODES = [
    STUDY_NOT_OPEN_CODE,
    STUDY_ALREADY_DISPATCHED_CODE,
    1054106,
    1054108,
    1054003,
    1005030,
] as const;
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

function taskRobotGids(snapshot: any): Set<string> {
    const ids = new Set<string>();
    for (const f of snapshot?.friends || []) {
        if (Number(f?.hostType || 0) > 0) {
            const id = validId(f.gid);
            if (id) ids.add(id);
        }
    }
    for (const target of activeStudyTaskTargets(snapshot?.tasks || [])) {
        if (target.gid) ids.add(target.gid);
    }
    return ids;
}

// Each account worker rotates visiting and studying independently, including failed visits.
const cursor = { patrol: '', study: '' };
function hosts(snapshot: any, auto: any, kind: keyof typeof cursor, options?: { limit?: number }): string[] {
    if (!Array.isArray(auto.restaurant_friend_gids) || !Array.isArray(snapshot.friends)) return [];
    const blocked = new Set((auto.restaurant_friend_blacklist || []).map(validId));
    blocked.add(validId(getUserState()?.gid));
    // 任务机器人只能以 host_type=1 在偷师 taskQueue 中访问；绝不能当成普通好友（host_type=0）巡查或重复偷师，否则服务端报 1000020。
    for (const robotGid of taskRobotGids(snapshot)) blocked.add(robotGid);
    const known = new Set(snapshot.friends.map((f: any) => validId(f.gid)));
    const list = [...new Set<string>(auto.restaurant_friend_gids.map(validId))]
        .filter(id => id && known.has(id) && !blocked.has(id));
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
    byCuisine: Map<number, {
        doneAtMyLevel: boolean;
        minUnmasteredLevel: number;
        nextHigherLevel: number;
    }>;
}

/**
 * 基于官方菜谱全量目录与自身 recipeAll 进度，计算当前餐厅等级下：
 * 1) 哪些菜系已经把当前等级可学的主菜全部偷师完；
 * 2) 每个菜系尚未学完的最低主菜等级门槛（低于该等级的好友不可能提供未学主菜）。
 */
function buildCuisineStudyProgress(
    myLevel: number,
    isStudyable: (recipeId: number) => boolean,
): CuisineStudyProgress | null {
    if (!positive(myLevel)) return null;
    const dishes = Object.entries(catalog.dishes || {});
    if (!dishes.length) return null;
    let minUnmasteredSideLevel = Infinity;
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
            if (level <= myLevel && isStudyable(dishId) && level < minUnmasteredSideLevel) {
                minUnmasteredSideLevel = level;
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
            }
        } else if (stat.nextHigherLevel === 0 || level < stat.nextHigherLevel) {
            stat.nextHigherLevel = level;
        }
    }
    return {
        sideDoneAtMyLevel: !Number.isFinite(minUnmasteredSideLevel),
        minUnmasteredSideLevel,
        byCuisine,
    };
}

interface PlannedStudyHost {
    gid: string;
    tier: 'task_target' | 'learnable' | 'unscanned' | 'busy_learnable' | 'busy_unknown' | 'last_host' | 'stale_recheck';
    friendLevel: number;
    hostRestaurantLevel: number;
    maxDishLevel: number;
    hasMain: boolean;
    bestLevel: number;
    isHigherLevel: boolean;
    isLowerOrEqualKnownLevel: boolean;
    order: number;
    hostType?: number;
    taskRecipeId?: number;
}

function planStudyHosts(
    snapshot: any,
    auto: any,
    lastHost: string,
    myLevel: number,
    preferMain: boolean,
    studyHosts: Record<string, StudyHostMark>,
    isStudyable: (recipeId: number) => boolean,
    now: number,
): {
    primary: PlannedStudyHost[];
    fallback: PlannedStudyHost[];
    totalWhitelist: number;
    skippedExhausted: number;
    skippedLocked: number;
    skippedCuisineDone: number;
    skippedHostLevelLow: number;
    knownLearnableCount: number;
} {
    const rotated = hosts(snapshot, auto, 'study');
    const selfFarmLevel = Number(getUserState()?.level || 0);
    const friendLevelByGid = new Map<string, number>();
    for (const f of snapshot.friends || []) {
        const id = validId(f?.gid);
        if (id) friendLevelByGid.set(id, Number(f?.level || 0));
    }
    const cuisineProgress = buildCuisineStudyProgress(myLevel, isStudyable);

    const knownLearnable: PlannedStudyHost[] = [];
    const unscanned: PlannedStudyHost[] = [];
    const busyLearnable: PlannedStudyHost[] = [];
    const busyUnknown: PlannedStudyHost[] = [];
    const lastHostFallback: PlannedStudyHost[] = [];
    const staleRecheck: PlannedStudyHost[] = [];
    let skippedExhausted = 0;
    let skippedLocked = 0;
    let skippedCuisineDone = 0;
    let skippedHostLevelLow = 0;

    rotated.forEach((gid, order) => {
        const mark = studyHosts[gid];
        const friendLevel = friendLevelByGid.get(gid) || 0;
        const hostRestaurantLevel = Number(mark?.hostRestaurantLevel || 0);
        const maxDishLevel = Number(mark?.maxDishLevel || 0);
        const knownRestLevel = Math.max(hostRestaurantLevel, maxDishLevel);
        const isHigherLevel = (myLevel > 0 && knownRestLevel > myLevel)
            || (selfFarmLevel > 0 && friendLevel > selfFarmLevel);
        const isLowerOrEqualKnownLevel = (myLevel > 0 && hostRestaurantLevel > 0 && hostRestaurantLevel <= myLevel)
            || (hostRestaurantLevel <= 0 && selfFarmLevel > 0 && friendLevel > 0 && friendLevel <= selfFarmLevel
                && !(myLevel > 0 && maxDishLevel > myLevel));
        const isLast = !!lastHost && gid === lastHost;
        const isBusyNow = !!mark?.busyUntil && now < mark.busyUntil;
        const hostFarmLevelGrew = Number(mark?.hostFarmLevel || 0) > 0 && friendLevel > Number(mark?.hostFarmLevel || 0);

        const makeEntry = (
            tier: PlannedStudyHost['tier'],
            hasMain = false,
            bestLevel = 0,
        ): PlannedStudyHost => ({
            gid,
            tier,
            friendLevel,
            hostRestaurantLevel,
            maxDishLevel,
            hasMain,
            bestLevel,
            isHigherLevel,
            isLowerOrEqualKnownLevel,
            order,
        });

        // 1) 若本地档案明确记录了该好友还有当前等级未掌握的具体菜品，优先直奔目标不误杀。
        if (mark?.status === 'learnable') {
            const stillLearnable = (mark.learnableDishes || []).filter((d) =>
                positive(d.recipeId)
                && positive(d.level)
                && (myLevel <= 0 || d.level <= myLevel)
                && isStudyable(d.recipeId));
            if (stillLearnable.length > 0) {
                const hasMain = stillLearnable.some(d => d.isMain);
                const bestLevel = Math.max(...stillLearnable.map(d => d.level));
                if (isLast) lastHostFallback.push(makeEntry('last_host', hasMain, bestLevel));
                else if (isBusyNow) busyLearnable.push(makeEntry('busy_learnable', hasMain, bestLevel));
                else knownLearnable.push(makeEntry('learnable', hasMain, bestLevel));
                return;
            }
        }

        // 2) 菜系完学与好友等级低于未学门槛剪枝：
        //    - 我当前等级已把该菜系全部偷师完（且无未学配餐）→ 在我升级有新菜谱前不看该菜系的人；
        //    - 我已学完该菜系某等级以下的所有菜谱，而好友等级低于未学最低门槛 → 除非对方等级涨上来，否则不看。
        const hostCuisineId = Number(mark?.cuisineId || 0);
        const cuisineStat = cuisineProgress && hostCuisineId > 0
            ? cuisineProgress.byCuisine.get(hostCuisineId)
            : undefined;
        if (cuisineProgress && cuisineStat) {
            const effectiveHostLevel = hostRestaurantLevel > 0
                ? hostRestaurantLevel
                : (mark?.status === 'exhausted' && maxDishLevel > 0 ? maxDishLevel : 0);
            const sideCovered = cuisineProgress.sideDoneAtMyLevel
                || mark?.hasLearnableSide === false
                || (effectiveHostLevel > 0 && effectiveHostLevel < cuisineProgress.minUnmasteredSideLevel && !hostFarmLevelGrew);

            if (cuisineStat.doneAtMyLevel && sideCovered) {
                skippedCuisineDone += 1;
                return;
            }
            if (!cuisineStat.doneAtMyLevel
                && effectiveHostLevel > 0
                && effectiveHostLevel < cuisineStat.minUnmasteredLevel
                && sideCovered
                && !hostFarmLevelGrew) {
                skippedHostLevelLow += 1;
                return;
            }
        }

        if (mark?.status === 'learnable') {
            // 本地记录的可学菜已全部学完且未命中菜系剪枝，复核一次对方是否还有其他可学菜。
            if (isLast) lastHostFallback.push(makeEntry('last_host'));
            else unscanned.push(makeEntry('unscanned'));
            return;
        }

        if (mark?.status === 'exhausted') {
            const nextUnlock = Number(mark.nextUnlockLevel || 0);
            const unlockedByMyLevel = myLevel > Number(mark.myLevel || 0)
                && (!(nextUnlock > 0) || myLevel >= nextUnlock);
            if (unlockedByMyLevel || hostFarmLevelGrew) {
                if (isLast) lastHostFallback.push(makeEntry('last_host'));
                else unscanned.push(makeEntry('unscanned'));
                return;
            }
            if (now - Number(mark.checkedAt || 0) >= STUDY_EXHAUSTED_RECHECK_MS) {
                staleRecheck.push(makeEntry('stale_recheck'));
            } else {
                skippedExhausted += 1;
            }
            return;
        }

        if (mark?.status === 'locked') {
            const permanentRefused = Number(mark.lastCode) === ITEM_USE_BAD_REQUEST_CODE;
            if (!permanentRefused && (hostFarmLevelGrew || now - Number(mark.checkedAt || 0) >= STUDY_LOCKED_RECHECK_MS)) {
                staleRecheck.push(makeEntry('stale_recheck'));
            } else {
                skippedLocked += 1;
            }
            return;
        }

        // 未扫描过，或上次仅遇到临时接待位满/刚偷过（busy）
        if (isLast) lastHostFallback.push(makeEntry('last_host'));
        else if (isBusyNow) busyUnknown.push(makeEntry('busy_unknown'));
        else unscanned.push(makeEntry('unscanned'));
    });

    const compareLearnable = (a: PlannedStudyHost, b: PlannedStudyHost) =>
        (preferMain ? Number(b.hasMain) - Number(a.hasMain) : 0)
        || (b.bestLevel - a.bestLevel)
        || (Number(b.isHigherLevel) - Number(a.isHigherLevel))
        || (b.hostRestaurantLevel - a.hostRestaurantLevel)
        || (b.friendLevel - a.friendLevel)
        || (a.order - b.order);

    const compareExplore = (a: PlannedStudyHost, b: PlannedStudyHost) =>
        (Number(b.isHigherLevel) - Number(a.isHigherLevel))
        || (b.hostRestaurantLevel - a.hostRestaurantLevel)
        || (b.friendLevel - a.friendLevel)
        || (b.maxDishLevel - a.maxDishLevel)
        || (a.order - b.order);

    knownLearnable.sort(compareLearnable);
    busyLearnable.sort(compareLearnable);
    unscanned.sort(compareExplore);
    busyUnknown.sort(compareExplore);
    staleRecheck.sort(compareExplore);

    return {
        primary: [...knownLearnable, ...unscanned, ...busyLearnable, ...busyUnknown],
        fallback: [...lastHostFallback, ...staleRecheck],
        totalWhitelist: rotated.length,
        skippedExhausted,
        skippedLocked,
        skippedCuisineDone,
        skippedHostLevelLow,
        knownLearnableCount: knownLearnable.length + busyLearnable.length,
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
    try {
        let entered: any;
        try {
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
        return await run();
    } finally {
        if (leave) {
            if (getWs() !== socket) throw exitFailed();
            // Exiting must still run after the usual operation budget or deadline expires.
            try {
                const reply = await runWithSendContext({ check: () => null, onSent: () => {} },
                    () => rpc('leaveFriend', host, true));
                if (!reply) throw exitFailed();
            } catch { throw exitFailed(); }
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
    const place = auto.restaurant_auto_place_items === true;
    if (!clean && !place && auto.restaurant_auto_patrol !== true) return skipped('未开启好友巡查');
    if (quiet(auto)) return skipped('好友静默时段');
    const stack = snapshot.bag?.allItems?.find((item: any) => item.itemId === RESTAURANT_TRASH);
    let stock = place && !snapshot.bagError && snapshot.bag?.bagType === 3 && stack?.canUse === true &&
        !stack.locked && !stack.is_locked && placeItemBlockedDay !== todayKey() ? Number(stack.realCount ?? stack.count) : 0;
    if (!positive(stock)) stock = 0;
    if (!clean && !stock && auto.restaurant_auto_patrol !== true) return skipped('暂无餐厅垃圾道具');
    const allIds = hosts(snapshot, auto, 'patrol', { limit: 0 });
    if (!allIds.length) return skipped('暂无白名单内可访问的好友');
    const friendLevelByGid = new Map<string, number>();
    for (const f of snapshot.friends || []) {
        const id = validId(f?.gid);
        if (id) friendLevelByGid.set(id, Number(f?.level || 0));
    }
    const now = Date.now();
    const studyHosts: Record<string, StudyHostMark> = guard?.getStudyHosts?.() || {};
    const ids = allIds
        .filter(gid => !isEnterSceneLocked(studyHosts[gid], friendLevelByGid.get(gid) || 0, now))
        .slice(0, 3);
    if (!ids.length) return skipped('白名单内好友暂不可进入餐厅（未创建或不可访问）');
    const myLevel = Number(snapshot.info?.level || 0);
    return inRestaurant(async () => {
        let visited = 0, cleaned = 0, placed = 0;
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
                    const reply = await rpc('cleanTrash', { host_gid: gid, trash_ids: Buffer.alloc(0) }, true);
                    if (positive(Number(reply?.cleaned_count))) cleaned += Number(reply.cleaned_count);
                }
                if (stock > 0 && !quiet(auto)) {
                    try {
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
                            placeItemBlockedDay = todayKey();
                            stock = 0;
                        }
                    }
                }
            }, {
                onRefused: (code: number) => {
                    recordLockedHost(guard, studyHosts, gid, code, friendLevelByGid.get(gid) || 0, myLevel);
                },
            });
            if (!clean && !stock && auto.restaurant_auto_patrol !== true) break;
        }
        return { changed: visited > 0, detail: `巡查 ${visited} 位好友，清理 ${cleaned} 处，放置餐厅垃圾 ${placed} 份` };
    });
}

function tuition(item: any): number | undefined {
    if (Number(item?.id) !== FOOD_COIN || !Object.hasOwn(item, 'count') || !/^\d+$/.test(String(item.count))) return;
    const fee = Number(item.count);
    return Number.isSafeInteger(fee) ? fee : undefined;
}

function compareStudyCandidate(a: any, b: any, preferMain = false, aHostType = 0, bHostType = 0): number {
    const mainRank = preferMain
        ? Number(b.dish?.type === 'main') - Number(a.dish?.type === 'main')
        : 0;
    return mainRank
        || (b.level - a.level)
        || (aHostType - bHostType)
        || (b.totalProficiency - a.totalProficiency)
        || ((a.fee ?? 0) - (b.fee ?? 0));
}

function comparePlannedStudyHost(a: PlannedStudyHost, b: PlannedStudyHost, preferMain = false): number {
    return (preferMain ? Number(b.hasMain) - Number(a.hasMain) : 0)
        || (b.bestLevel - a.bestLevel)
        || ((a.hostType || 0) - (b.hostType || 0))
        || (b.hostRestaurantLevel - a.hostRestaurantLevel)
        || (b.friendLevel - a.friendLevel)
        || (a.order - b.order);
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
    const blockedTargets = new Set<string>((auto.restaurant_friend_blacklist || []).map(validId));
    blockedTargets.add(validId(getUserState()?.gid));
    // 餐厅任务指定的是机器人餐厅；即使它出现在普通好友列表里，也必须使用 host_type=1。
    const taskTargets = activeStudyTaskTargets(snapshot.tasks || [])
        .filter(target => !blockedTargets.has(target.gid))
        .map(target => ({ ...target, hostType: HOST_TYPE_BOT }));
    const taskQueue: PlannedStudyHost[] = taskTargets.map((target, order) => {
        const dish: any = catalog.dishes?.[String(target.recipeId)] || {};
        return {
            gid: target.gid,
            tier: 'task_target',
            friendLevel: 0,
            hostRestaurantLevel: 0,
            maxDishLevel: 0,
            hasMain: dish.type === 'main',
            bestLevel: Number(dish.level || 0),
            isHigherLevel: false,
            isLowerOrEqualKnownLevel: false,
            order,
            hostType: target.hostType,
            taskRecipeId: target.recipeId,
        };
    });
    const plan = planStudyHosts(snapshot, auto, lastHost, myLevel, preferMain, studyHosts, isStudyable, now);
    if (!taskQueue.length && !plan.totalWhitelist) return skipped('暂无白名单内可访问的好友');
    const hasTaskTargets = taskQueue.length > 0;
    const primaryQueue = hasTaskTargets
        ? [...taskQueue, ...plan.primary].sort((a, b) => comparePlannedStudyHost(a, b, preferMain))
        : plan.primary;
    const queue = [...primaryQueue, ...plan.fallback];
    if (!queue.length) {
        const parts: string[] = [];
        if (plan.skippedCuisineDone) parts.push(`菜系当前等级已学完 ${plan.skippedCuisineDone} 位`);
        if (plan.skippedHostLevelLow) parts.push(`好友等级低于未学门槛 ${plan.skippedHostLevelLow} 位`);
        if (plan.skippedExhausted) parts.push(`已学完 ${plan.skippedExhausted} 位`);
        if (plan.skippedLocked) parts.push(`未开放/不可进入 ${plan.skippedLocked} 位`);
        return skipped(`当前等级（Lv.${myLevel || '?'}）白名单内暂无可偷师好友（${parts.join('，') || '均无可学菜品'}）`);
    }
    const friendLevelByGid = new Map<string, number>();
    for (const f of snapshot.friends || []) {
        const id = validId(f?.gid);
        if (id) friendLevelByGid.set(id, Number(f?.level || 0));
    }
    const coins = limit ? await guard.availableCoins() : 0;
    const maxAllowedFee = perAction > 0 ? Math.min(limit, perAction, coins) : Math.min(limit, coins);
    const saveMark = (gid: string, mark: StudyHostMark) => {
        studyHosts[gid] = mark;
        try { guard?.saveStudyHost?.(gid, mark); } catch { /* 档案落盘异常不影响本次偷师 */ }
    };
    const markBusy = (gid: string, code: number) => {
        const prev = studyHosts[gid];
        const ts = Date.now();
        const hostFarmLevel = friendLevelByGid.get(gid) || Number(prev?.hostFarmLevel || 0);
        if (prev?.status === 'learnable') {
            saveMark(gid, {
                ...prev,
                checkedAt: ts,
                ...(hostFarmLevel > 0 ? { hostFarmLevel } : {}),
                lastCode: code,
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
            ...(hostFarmLevel > 0 ? { hostFarmLevel } : {}),
            ...(prev?.maxDishLevel ? { maxDishLevel: prev.maxDishLevel } : {}),
            lastCode: code,
            busyUntil: ts + STUDY_HOST_BUSY_COOLDOWN_MS,
        });
    };
    const markLocked = (gid: string, code: number) => {
        recordLockedHost(guard, studyHosts, gid, code, friendLevelByGid.get(gid) || 0, myLevel);
    };
    const markFromCandidates = (gid: string, mapped: any[]) => {
        const prev = studyHosts[gid];
        const maxDishLevel = mapped.reduce((m, c) => Math.max(m, Number(c.level || 0)), 0);
        const inferredCuisineId = Number(mapped.find((c: any) => c.dish?.type === 'main' && Number(c.dish?.cuisineId) > 0)?.dish?.cuisineId || 0);
        const cuisineId = inferredCuisineId || Number(prev?.cuisineId || 0);
        const hostRestaurantLevel = Number(prev?.hostRestaurantLevel || 0) > 0
            ? Math.max(Number(prev?.hostRestaurantLevel || 0), maxDishLevel)
            : 0;
        const hostFarmLevel = friendLevelByGid.get(gid) || Number(prev?.hostFarmLevel || 0);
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
            ...(hostFarmLevel > 0 ? { hostFarmLevel } : {}),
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
        let unavailable = 0;
        let locked = 0;
        let overBudget = 0;
        let stopAll = false;
        let deadlineStopped = false;
        let scanned = 0;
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
                if (STUDY_HOST_UNAVAILABLE_CODES.has(code)) {
                    unavailable += 1;
                    markBusy(gid, code);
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
            const studyEndAtMs = durationSec > 0 ? Date.now() + durationSec * 1000 : 0;
            return {
                changed: true,
                detail: `已派遣${label}（Lv.${chosen.level}），预计最多 ${chosen.fee} 美食金币`,
                ...(studyEndAtMs ? { studyEndAtMs } : {}),
            };
        };

        const primaryEnd = primaryQueue.length;
        const compareAcrossHosts = fastStudy || hasTaskTargets;
        let queueIndex = 0;
        while (queueIndex < queue.length && !stopAll && !quiet(auto)) {
            for (; queueIndex < queue.length; queueIndex++) {
                const entry = queue[queueIndex];
                const gid = entry.gid;
                const hostType = Number(entry.hostType || 0);
                if (quiet(auto) || stopAll) break;
                // 主队列已找到可偷师候选时，不再打扰 lastHost 或刷新已学完的好友。
                if (queueIndex >= primaryEnd && viable.length > 0) break;
                // 极速模式下已拿到候选后：达到对比窗口上限，或遇到已知等级不高于咱们的未探明好友时，先尝试已收集的目标。
                if (compareAcrossHosts && viable.length > 0) {
                    if (scanned >= STUDY_FAST_SCAN_LIMIT) break;
                    if (entry.tier !== 'learnable' && entry.isLowerOrEqualKnownLevel) break;
                }
                const round = currentRound();
                if (round) {
                    const leftMs = round.deadline - Date.now();
                    if (viable.length > 0 && leftMs < STUDY_DISPATCH_RESERVE_MS) break;
                    if (viable.length === 0 && leftMs < STUDY_SCAN_RESERVE_MS) {
                        deadlineStopped = true;
                        break;
                    }
                }

                cursor.study = gid;
                scanned += 1;
                const nextEntry = queue[queueIndex + 1];
                const nextWillStopIfFound = !nextEntry
                    || (queueIndex + 1 >= primaryEnd)
                    || (compareAcrossHosts && scanned >= STUDY_FAST_SCAN_LIMIT)
                    || (compareAcrossHosts && nextEntry.tier !== 'learnable' && nextEntry.isLowerOrEqualKnownLevel);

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
                        if (STUDY_HOST_UNAVAILABLE_CODES.has(code)) {
                            unavailable += 1;
                            markBusy(gid, code);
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
                    // 跨好友比较；已经找到满级菜品或即将结束对比窗口时趁在场直接派遣。
                    const priorityCapReached = myLevel > 0 && chosen.level >= myLevel && (!preferMain || chosen.dish?.type === 'main');
                    // 存在机器人目标时不能在普通好友尚未比较完时凭满级短路，否则同等级会错误地先选机器人。
                    if (!compareAcrossHosts || (isBestNow && (nextWillStopIfFound || (!hasTaskTargets && priorityCapReached)))) {
                        dispatchedNow = await dispatchInCurrentScene(gid, chosen, hostType);
                        if (!dispatchedNow) dropViable(gid);
                    }
                }, {
                    onEnterSent: () => { attemptedAny = true; },
                    onRefused: (code: number) => {
                        unreachable += 1;
                        if (!hostType) markLocked(gid, code);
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
            return skipped(`本轮时长将尽（已核查 ${scanned}/${queue.length} 位好友），稍后继续扫描剩余白名单`, {
                retryAfterMs: STUDY_INCOMPLETE_RETRY_MS,
                incomplete: true,
            });
        }
        if (attemptedAny) onAttempt?.();
        const shouldRetryBusy = fastStudy && (unavailable > 0 || plan.knownLearnableCount > 0);
        const retryExtra = shouldRetryBusy ? { retryAfterMs: STUDY_BUSY_RETRY_MS } : undefined;
        if (unavailable) return skipped(`好友餐厅接待位已满或刚偷过（${unavailable} 位），稍后再试`, retryExtra);
        if (overBudget) return skipped(`发现可偷师菜品但超出学费上限或可用美食金币不足（${overBudget} 位）`);
        if (locked && scanned === locked) return skipped(`偷师未开放（餐厅等级不足，${locked} 位）`);
        if (unreachable && scanned === unreachable) return skipped(`好友餐厅暂不可进入（${unreachable} 位）`);
        const summaryParts: string[] = [];
        if (plan.skippedCuisineDone > 0) summaryParts.push(`菜系当前等级已学完 ${plan.skippedCuisineDone} 位`);
        if (plan.skippedHostLevelLow > 0) summaryParts.push(`好友等级低于未学门槛 ${plan.skippedHostLevelLow} 位`);
        const totalExhausted = plan.skippedExhausted + (scanned - unavailable - locked - unreachable - overBudget);
        if (totalExhausted > 0) summaryParts.push(`已学完/无可学 ${totalExhausted} 位`);
        if (locked + plan.skippedLocked > 0) summaryParts.push(`未开放/不可进入 ${locked + plan.skippedLocked} 位`);
        if (unreachable > 0) summaryParts.push(`暂不可进入 ${unreachable} 位`);
        return skipped(
            summaryParts.length
                ? `当前等级（Lv.${myLevel || '?'}）暂无可偷师菜品（${summaryParts.join('，')}）`
                : '没有符合条件和学费限制的偷师菜品',
            retryExtra,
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
