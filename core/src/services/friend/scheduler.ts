/**
 * 好友巡查调度 - 循环管理、每日重置、经验限制、自动接受好友、启动捣乱
 */

const { CONFIG } = require('../../config/config');
const crypto = require('node:crypto');
const { getUserState, getGatewayLoad, networkEvents } = require('../../utils/network');
const { isGatewayHealthyForBusiness, isGatewayYieldError } = require('../../utils/low-priority-gate');
const { toNum, getSystemDateKey, getServerTimeSec, log, logWarn, randomDelay, sleep } = require('../../utils/utils');
const { getDataFile } = require('../../config/runtime-paths');
const { createScheduler } = require('../scheduler');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { readJsonFile, writeJsonFileAtomic } = require('../json-db');
const { runWithRequestClass } = require('../../utils/request-context');
const { recordOperation } = require('../stats');
const { setOperationLimitsCallback } = require('../farm');
const {
    isAutomationOn,
    getFriendBlacklist,
    getPlantBlacklist,
    getStealDelaySeconds,
    getStealBlacklist,
    getStealMatureDelayMinutes,
    getAutoAcceptFriendMinLevel,
    getAutoAcceptRequireOwnLevel,
    getAutoAcceptHarvestStealEnabled,
    getAutoAcceptHarvestStealHarvest,
    getAutoAcceptHarvestStealSteal,
} = require('../../models/store');
const { sellAllFruits } = require('../warehouse');
const { getCareerInfo } = require('../career');
const {
    getAllFriends,
    acceptFriends,
    rejectFriends,
    getApplications,
    enterFriendFarm,
    leaveFriendFarm,
} = require('./api');
const {
    isHarvestStealFilterEnabled,
    evaluateLevelFilter,
    evaluateHarvestStealFilter,
} = require('./application-filter');
const {
    extractReplyFriends,
    postToMaster,
    clearAllInvalidKnownFriendGidCooldowns,
} = require('./gid-manager');
const {
    visitFriend,
    analyzeFriendLands,
    runStealWithFallback,
    inFriendQuietHours,
    cacheFriendsListFromReply,
    clearFriendsListCache,
} = require('./visit-strategy');
const { buildFriendVisitPlan } = require('./visit-plan');
const { getFriendDogState, flushFriendPetCacheNow } = require('./pet-cache');
const { observeFriendStealRipe, resolveFriendStealRipe } = require('./steal-ripe-cache');

// 延迟引用 pet-sync，它反向依赖本模块的 isFriendCheckRunning
function petSyncRef(): any {
    return require('./pet-sync');
}

// ============ 内部状态 ============
let isCheckingFriends: boolean = false;
let friendLoopRunning: boolean = false;
let externalSchedulerMode: boolean = false;
let friendLoopGeneration = 0;
let lastResetDate: string = '';  // 上次重置日期 (YYYY-MM-DD)
const friendScheduler: any = createScheduler('friend');

const operationLimits: Map<number, any> = new Map();

let canGetHelpExp: boolean = true;
let helpAutoDisabledByLimit: boolean = false;

// 「成熟后延迟」是一段持续窗口：窗口内每轮巡查都会命中同一批好友，逐轮打日志会按
// 12–15 秒一条的速度把实时日志和 ndjson 刷满。人数变化时立即上报，人数不变则 10 分钟补一次。
const STEAL_DELAYED_LOG_INTERVAL_MS: number = 10 * 60 * 1000;
let lastStealDelayedLogAt: number = 0;
let lastStealDelayedLogCount: number = -1;

function logStealDelayedThrottled(count: number): void {
    if (count <= 0) {
        // 回到零后清掉计数，下次再有好友进入延迟窗口时能立刻看到第一条。
        lastStealDelayedLogCount = 0;
        return;
    }
    const now: number = Date.now();
    const changed: boolean = count !== lastStealDelayedLogCount;
    if (!changed && now - lastStealDelayedLogAt < STEAL_DELAYED_LOG_INTERVAL_MS) return;
    lastStealDelayedLogAt = now;
    lastStealDelayedLogCount = count;
    log('好友', `成熟后延迟未到点，本轮跳过 ${count} 位好友的偷菜`, {
        module: 'friend',
        event: '好友巡查跳过',
        reason: 'steal_mature_delay',
        count,
    });
}

let badOperationLimitReached: boolean = false;

// Captured PutWeeds/PutInsects replies both consume operation 10003.
// PutInsects additionally reports 10004, but 10003 is the shared daily quota.
const BAD_SHARED_LIMIT_ID: number = 10003;
const BAD_DAILY_STATE_VERSION: number = 1;
// 一轮最多对多少位「没可偷也没可帮」的好友做纯捣乱访问（按等级降序）
const MAX_BAD_ONLY_VISITS_PER_ROUND: number = 20;

const OP_NAMES: Record<number, string> = {
    10001: '浇水',
    10002: '除虫',
    10003: '捣乱共享额度',
    10004: '放虫',
    10005: '帮助操作 #10005',
    10006: '帮助操作 #10006',
    10007: '帮助操作 #10007',
    10008: '铲除',
};

// ============ 操作限制相关 ============

function getBadDailyStateFile(): string {
    const accountId: string = String(process.env.FARM_ACCOUNT_ID || 'default');
    const token: string = crypto.createHash('sha256').update(accountId, 'utf8').digest('hex');
    return getDataFile(`friend-bad-state-${token}.json`);
}

function loadBadDailyStop(today: string): boolean {
    const state: any = readJsonFile(getBadDailyStateFile(), () => ({}));
    return Number(state?.version) === BAD_DAILY_STATE_VERSION
        && String(state?.date || '') === today
        && state?.stopped === true;
}

function persistBadDailyStop(today: string): void {
    writeJsonFileAtomic(getBadDailyStateFile(), {
        version: BAD_DAILY_STATE_VERSION,
        date: today,
        stopped: true,
    });
}

/**
 * 检查是否需要重置每日限制 (0点刷新)
 */
export function checkDailyReset(): void {
    const today: string = getSystemDateKey();
    if (lastResetDate !== today) {
        if (lastResetDate !== '') {
            log('系统', '跨日重置，清空操作限制缓存');
        }
        operationLimits.clear();
        canGetHelpExp = true;
        badOperationLimitReached = loadBadDailyStop(today);
        if (helpAutoDisabledByLimit) {
            helpAutoDisabledByLimit = false;
            log('好友', '新的一天已开始，自动恢复帮忙操作功能', {
                module: 'friend',
                event: '好友巡查循环',
                result: 'ok',
            });
        }
        lastResetDate = today;
    }
}

export function isBadOperationLimitReached(): boolean {
    checkDailyReset();
    return badOperationLimitReached;
}

export function markBadOperationLimitReached(method: string = ''): boolean {
    checkDailyReset();
    if (badOperationLimitReached) return false;
    badOperationLimitReached = true;
    try {
        persistBadDailyStop(lastResetDate || getSystemDateKey());
    } catch (e: any) {
        logWarn('好友', `保存当日捣乱停用状态失败: ${e.message}`);
    }
    log('好友', '今日放虫/放草次数已达上限，停止两类操作', {
        module: 'friend',
        event: '放虫放草次数上限',
        result: 'limit',
        code: 1001046,
        method: String(method || ''),
    });
    return true;
}

export function autoDisableHelpByExpLimit(): void {
    if (!canGetHelpExp) return;
    canGetHelpExp = false;
    helpAutoDisabledByLimit = true;
    log('好友', '今日帮助经验已达上限，自动停止帮忙', {
        module: 'friend',
        event: '好友巡查循环',
        result: 'ok',
    });
}

/**
 * 更新操作限制状态
 */
export function updateOperationLimits(limits: any[]): void {
    if (!limits || limits.length === 0) return;
    checkDailyReset();
    for (const limit of limits) {
        const id: number = toNum(limit.id);
        if (id > 0) {
            const data: any = {
                dayTimes: toNum(limit.day_times),
                dayTimesLimit: toNum(limit.day_times_lt),
                dayExpTimes: toNum(limit.day_exp_times),
                dayExpTimesLimit: toNum(limit.day_ex_times_lt), // 协议字段名为 day_ex_times_lt
            };
            operationLimits.set(id, data);
            if (id === BAD_SHARED_LIMIT_ID && data.dayTimesLimit > 0 && data.dayTimes >= data.dayTimesLimit) {
                markBadOperationLimitReached('operation_limit');
            }
        }
    }
}

export function canGetExpByCandidates(opIds: number[] = []): boolean {
    const ids: number[] = Array.isArray(opIds) ? opIds : [opIds];
    for (const id of ids) {
        if (canGetExp(toNum(id))) return true;
    }
    return false;
}

/**
 * 检查某操作是否还能获得经验
 */
export function canGetExp(opId: number): boolean {
    const limit: any = operationLimits.get(opId);
    if (!limit) return false;  // 没有限制信息，保守起见不帮助（等待限制数据）
    if (limit.dayExpTimesLimit <= 0) return true;  // 没有经验上限
    return limit.dayExpTimes < limit.dayExpTimesLimit;
}

/**
 * 检查某操作是否还有次数
 */
export function canOperate(opId: number): boolean {
    checkDailyReset();
    if ((opId === BAD_SHARED_LIMIT_ID || opId === 10004) && badOperationLimitReached) return false;
    const limit: any = operationLimits.get(opId);
    if (!limit) return true;
    if (limit.dayTimesLimit <= 0) return true;
    return limit.dayTimes < limit.dayTimesLimit;
}

/**
 * 获取某操作剩余次数
 */
export function getRemainingTimes(opId: number): number {
    checkDailyReset();
    if ((opId === BAD_SHARED_LIMIT_ID || opId === 10004) && badOperationLimitReached) return 0;
    const limit: any = operationLimits.get(opId);
    if (!limit || limit.dayTimesLimit <= 0) return 999;
    return Math.max(0, limit.dayTimesLimit - limit.dayTimes);
}

export function getRemainingBadOperationTimes(): number {
    checkDailyReset();
    if (badOperationLimitReached) return 0;
    const limit: any = operationLimits.get(BAD_SHARED_LIMIT_ID);
    if (!limit || limit.dayTimesLimit <= 0) return 999;
    return Math.max(0, limit.dayTimesLimit - limit.dayTimes);
}

/**
 * 获取操作限制详情 (供管理面板使用)
 */
export function getOperationLimits(): Record<string, any> {
    const result: Record<string, any> = {};
    for (const id of [10001, 10002, 10003, 10004, 10005, 10006, 10007, 10008]) {
        const limit: any = operationLimits.get(id);
        if (limit) {
            result[id] = {
                name: OP_NAMES[id] || `#${id}`,
                ...limit,
                remaining: getRemainingTimes(id),
            };
        }
    }
    return result;
}

// ============ 帮助经验状态访问器 ============

export function getCanGetHelpExp(): boolean {
    return canGetHelpExp;
}

export function setCanGetHelpExp(val: boolean): void {
    canGetHelpExp = val;
}

// ============ 好友巡查主循环 ============

interface CheckFriendsOptions {
    onlyHelp?: boolean;
    onlySteal?: boolean;
    onlyBad?: boolean;
    ignoreExpLimit?: boolean;
}

// 好友巡查与面板的好友天气扫描共用“进入好友农场”这一游戏状态，
// 扫描靠这个标志让位，保证好友任务优先执行。
export function isFriendCheckRunning(): boolean {
    return isCheckingFriends;
}

export async function checkFriends(options: CheckFriendsOptions = {}): Promise<boolean> {
    const state: any = getUserState();
    if (!isAutomationOn('friend')) return false;

    const accountId: string = process.env.FARM_ACCOUNT_ID || '';

    const helpEnabled: boolean = !!isAutomationOn('friend_help');
    const stealEnabled: boolean = !!isAutomationOn('friend_steal');
    const badEnabled: boolean = !!isAutomationOn('friend_bad');
    const closeHelpHarvestEnabled: boolean = !!isAutomationOn('friend_close_help_harvest');
    const closeHelpPlantEnabled: boolean = !!isAutomationOn('friend_close_help_plant');

    const onlyHelp: boolean = options.onlyHelp || false;
    const onlySteal: boolean = options.onlySteal || false;
    const onlyBad: boolean = options.onlyBad || false;
    const ignoreExpLimit: boolean = options.ignoreExpLimit || false;

    const effectiveHelpEnabled: boolean = onlyHelp ? true : (onlySteal || onlyBad ? false : helpEnabled);
    const effectiveStealEnabled: boolean = onlySteal ? true : (onlyHelp || onlyBad ? false : stealEnabled);
    const effectiveBadEnabled: boolean = onlyBad ? true : (onlyHelp || onlySteal ? false : badEnabled);
    const effectiveCloseHelpHarvest: boolean = onlySteal || onlyBad ? false : closeHelpHarvestEnabled;
    const effectiveCloseHelpPlant: boolean = onlySteal || onlyBad ? false : closeHelpPlantEnabled;

    const hasAnyFriendOp: boolean = effectiveHelpEnabled || effectiveStealEnabled || effectiveBadEnabled
        || effectiveCloseHelpHarvest || effectiveCloseHelpPlant;
    if (isCheckingFriends || !state.gid || !hasAnyFriendOp) return false;
    if (inFriendQuietHours()) return false;

    isCheckingFriends = true;
    checkDailyReset();
    const generation = friendLoopGeneration;
    const roundDate = getSystemDateKey();
    const canContinue = (): boolean => generation === friendLoopGeneration
        && !!getUserState().gid && isAutomationOn('friend') && !inFriendQuietHours()
        && getSystemDateKey() === roundDate && isGatewayHealthyForBusiness(getGatewayLoad());

    // 名单新鲜度复核（复核点一）用的当前名单判定；读配置异常按命中处理，异常时不偷。
    function isStealBlacklisted(gid: number): boolean {
        try {
            return getStealBlacklist(accountId).includes(gid);
        } catch {
            return true;
        }
    }

    async function waitStealGap(target: any): Promise<void> {
        let remainingMs = getStealDelaySeconds(accountId) * 1000;
        // 等待期间名单可能被改：一旦命中不偷名单就提前结束等待，不把「只需帮忙」的访问拖满偷菜间隔。
        while (remainingMs > 0 && canContinue() && isAutomationOn('friend_steal')
            && !getFriendBlacklist(accountId).includes(target.gid)
            && !isStealBlacklisted(target.gid)) {
            const sliceMs = Math.min(remainingMs, 1000);
            await sleep(sliceMs);
            remainingMs -= sliceMs;
        }
    }

    try {
        const friendsReply: any = await runExclusiveAutomationTask('friend_list', () => (
            canContinue() ? getAllFriends() : null
        ), { detached: true });
        if (!canContinue()) return false;
        // 巡查结果同时刷新面板好友列表缓存，避免页面再次请求同一份列表。
        cacheFriendsListFromReply(friendsReply);
        const friends: any[] = extractReplyFriends(friendsReply);
        if (friends.length === 0) {
            log('好友', '没有好友', { module: 'friend', event: '好友扫描', result: 'empty' });
            return false;
        }

        // 密友 4 级帮收 / 帮种：复用好友巡查的同一次进入，不另起定时器，避免和好友访问并发。
        const closeFriendHelp: Map<number, { gid: number; name: string; level: number; harvest: boolean; plant: boolean }> = new Map();
        if (effectiveCloseHelpHarvest || effectiveCloseHelpPlant) {
            try {
                const closeFriend = require('../close-friend');
                const fetched = await runExclusiveAutomationTask('friend_close_help_list', () => (
                    canContinue() ? closeFriend.fetchHelpableCloseFriends() : new Map()
                ), { detached: true });
                for (const item of fetched.values()) {
                    const harvest = !!item.harvest && effectiveCloseHelpHarvest;
                    const plant = !!item.plant && effectiveCloseHelpPlant;
                    if (!harvest && !plant) continue;
                    closeFriendHelp.set(item.gid, { ...item, harvest, plant });
                }
            } catch (e: any) {
                logWarn('密友', `读取可帮密友失败: ${e && e.message ? e.message : e}`);
            }
        }
        if (closeFriendHelp.size > 0) {
            // 密友不一定出现在普通好友列表摘要里；补一条最小记录，交给巡访计划统一进农场。
            const knownGids = new Set(friends.map((item: any) => Number(item && item.gid) || 0));
            for (const item of closeFriendHelp.values()) {
                if (knownGids.has(item.gid)) continue;
                friends.push({ gid: item.gid, name: item.name, level: 0, plant: null });
            }
        }

        const blacklist: Set<number> = new Set(getFriendBlacklist(accountId));
        // 不偷名单：计划层命中只取消偷菜（帮忙/捣乱照旧），执行前两处再复核新鲜度（设计档 §2.3）。
        const stealBlacklistSet: Set<number> = new Set(getStealBlacklist(accountId));
        // 成熟观测每轮都刷新（零额外 RPC），与延迟取值无关；延迟为 0 时判定只是不读它。
        const nowSec: number = getServerTimeSec();
        observeFriendStealRipe(accountId, friends, nowSec);
        const matureDelaySec: number = getStealMatureDelayMinutes(accountId) * 60;

        // 经验满不帮时，本轮只帮当天缓存已确认是护主犬的好友；缓存没结论的交给每日宠物同步补齐。
        const stopWhenExpLimit: boolean = !!isAutomationOn('friend_help_exp_limit') && !ignoreExpLimit;
        const protectDogBypassEnabled: boolean = !!isAutomationOn('friend_help_protect_dog_ignore_exp_limit');
        const helpAllowedForAll: boolean = !stopWhenExpLimit || canGetHelpExp;

        // 一次算清每位好友这轮要做哪几件事，然后每位好友只进一次农场把三件事一起做完。
        const plan: any = buildFriendVisitPlan({
            friends,
            myGid: state.gid,
            blacklist,
            stealBlacklist: stealBlacklistSet,
            stealEnabled: effectiveStealEnabled,
            helpEnabled: effectiveHelpEnabled,
            badEnabled: effectiveBadEnabled && !isBadOperationLimitReached(),
            helpAllowedForAll,
            protectDogBypassEnabled,
            getDogState: getFriendDogState,
            badBudget: getRemainingBadOperationTimes(),
            maxBadOnlyVisits: MAX_BAD_ONLY_VISITS_PER_ROUND,
            matureDelaySec,
            nowSec,
            resolveRipe: resolveFriendStealRipe,
            closeFriendHelp,
        });

        const totalActions: any = {
            steal: 0, farming: 0, putBug: 0, putWeed: 0,
            closeHarvest: 0, closePlant: 0,
        };

        if (plan.skippedExpLimit > 0) {
            log('好友', `经验已达上限，本轮跳过 ${plan.skippedExpLimit} 位非护主犬好友（未进农场，其中 ${plan.skippedUnknownDog} 位宠物待同步）`, {
                module: 'friend',
                event: '好友巡查跳过',
                reason: 'protect_dog_cache_filtered',
                count: plan.skippedExpLimit,
                unknownDog: plan.skippedUnknownDog,
            });
        }

        logStealDelayedThrottled(plan.stealDelayed);

        if (plan.visits.length === 0) return false;

        log('好友', `开始好友巡查，本轮 ${plan.visits.length} 位（可偷 ${plan.stealCount} / 需帮 ${plan.helpCount} / 密友帮 ${plan.closeHelpCount} / 纯捣乱 ${plan.badOnlyCount}）`, {
            module: 'friend',
            event: '开始好友巡查',
            count: plan.visits.length,
            steal: plan.stealCount,
            help: plan.helpCount,
            closeHelp: plan.closeHelpCount,
            bad: plan.badOnlyCount,
        });

        // 经验在本轮中途满掉之后被跳过的好友数
        let midRoundExpSkipped: number = 0;
        let attemptedStealVisit = false;

        for (const target of plan.visits) {
            if (!canContinue()) return false;
            if (getFriendBlacklist(accountId).includes(target.gid)) continue;
            if (attemptedStealVisit && target.wantSteal && isAutomationOn('friend_steal') && !isStealBlacklisted(target.gid)) {
                // 首位可偷好友立即访问，后续等待不持有自动化锁。
                await waitStealGap(target);
            }
            if (!canContinue()) return false;
            if (getFriendBlacklist(accountId).includes(target.gid)) continue;
            if (target.wantBad) {
                // 纯捣乱的好友都排在队尾，额度一用完这一轮就可以收工
                if (isBadOperationLimitReached() || getRemainingBadOperationTimes() <= 0) {
                    log('好友', '放虫放草次数已用完，停止执行', { module: 'friend', event: '放虫放草次数用完' });
                    break;
                }
            } else if (target.wantHelp && !target.wantSteal
                && !target.wantCloseHelpHarvest && !target.wantCloseHelpPlant
                && stopWhenExpLimit && !canGetHelpExp) {
                // 帮忙是这次进农场的唯一目的，但经验在本轮中途满了：不是护主犬就别进去了
                if (!protectDogBypassEnabled || getFriendDogState(target.gid) !== 'protect') {
                    midRoundExpSkipped += 1;
                    continue;
                }
            }

            try {
                await runExclusiveAutomationTask('friend_visit', async () => {
                    if (!canContinue() || getFriendBlacklist(accountId).includes(target.gid)) return;
                    // 名单新鲜度复核（复核点一）：进农场前重读一次不偷名单，命中只取消偷菜。
                    const allowSteal = target.wantSteal && isAutomationOn('friend_steal') && !isStealBlacklisted(target.gid);
                    const allowHelp = target.wantHelp && isAutomationOn('friend_help');
                    const allowBad = target.wantBad && isAutomationOn('friend_bad');
                    const allowCloseHelpHarvest = !!target.wantCloseHelpHarvest && isAutomationOn('friend_close_help_harvest');
                    const allowCloseHelpPlant = !!target.wantCloseHelpPlant && isAutomationOn('friend_close_help_plant');
                    if (!allowSteal && !allowHelp && !allowBad && !allowCloseHelpHarvest && !allowCloseHelpPlant) return;
                    if (allowSteal) attemptedStealVisit = true;
                    await visitFriend(target, totalActions, state.gid, state.accountId, {
                        allowSteal,
                        allowHelp,
                        allowBad,
                        ignoreExpLimit,
                        allowCloseHelpHarvest,
                        allowCloseHelpPlant,
                    });
                }, { detached: true });
            } catch (e: any) {
                if (isGatewayYieldError(e) || String(e.message).includes('stage=pending')) throw e;
                log('好友', `巡查好友失败: ${target.name}, 错误: ${e.message}`, {
                    module: 'friend', event: '好友巡查失败', friendName: target.name, error: e.message,
                });
            }

            // 普通访问快速让位，捣乱仍保留较慢间隔。
            if (target.wantBad) await randomDelay(2000, 3500);
            else await randomDelay(200, 350);
        }

        if (!canContinue()) return false;
        if (midRoundExpSkipped > 0) {
            log('好友', `本轮帮助经验在中途达到上限，跳过剩余 ${midRoundExpSkipped} 位非护主犬好友`, {
                module: 'friend', event: '好友巡查跳过', reason: 'exp_limit', count: midRoundExpSkipped,
            });
        }

        // 偷菜后自动出售
        if (totalActions.steal > 0) {
            try {
                await runExclusiveAutomationTask('friend_sell', () => (
                    canContinue() ? sellAllFruits() : undefined
                ), { detached: true });
            } catch {
                // ignore
            }
        }

        // 生成总结日志
        const summary: string[] = [];
        if (totalActions.steal > 0) summary.push(`偷${totalActions.steal}`);
        if (totalActions.farming > 0) summary.push(`一键务农${totalActions.farming}`);
        if (totalActions.putBug > 0) summary.push(`放虫${totalActions.putBug}`);
        if (totalActions.putWeed > 0) summary.push(`放草${totalActions.putWeed}`);
        if (totalActions.closeHarvest > 0) summary.push(`密友帮收${totalActions.closeHarvest}`);
        if (totalActions.closePlant > 0) summary.push(`密友帮种${totalActions.closePlant}`);

        const totalVisited: number = plan.visits.length;
        if (summary.length > 0) {
            log('好友', `巡查完成 → ${summary.join('/')}`, {
                module: 'friend', event: '好友巡查循环', result: 'ok', visited: totalVisited, summary
            });
        }
        return summary.length > 0;

    } catch (err: any) {
        logWarn('好友', `巡查异常: ${err.message}`);
        return false;
    } finally {
        isCheckingFriends = false;
    }
}

// ============ 循环控制 ============

/**
 * 好友巡查循环 - 本次完成后等待指定秒数再开始下次
 */
async function friendCheckLoop(): Promise<void> {
    if (externalSchedulerMode) return;
    if (!friendLoopRunning) return;
    await checkFriends();
    if (!friendLoopRunning) return;
    friendScheduler.setTimeoutTask('friend_check_loop', Math.max(0, CONFIG.friendCheckInterval), () => friendCheckLoop());
}

interface StartOptions {
    externalScheduler?: boolean;
}

export function startFriendCheckLoop(options: StartOptions = {}): void {
    if (friendLoopRunning) return;
    externalSchedulerMode = !!options.externalScheduler;
    friendLoopRunning = true;

    // 注册操作限制更新回调，从农场检查中获取限制信息
    setOperationLimitsCallback(updateOperationLimits);

    // 监听好友申请推送 (微信同玩)
    networkEvents.on('friendApplicationReceived', onFriendApplicationReceived);

    if (!externalSchedulerMode) {
        // 延迟 5 秒后启动循环，等待登录和首次农场检查完成
        friendScheduler.setTimeoutTask('friend_check_loop', 5000, () => friendCheckLoop());
    }

    // 启动时检查一次待处理的好友申请
    friendScheduler.setTimeoutTask('friend_check_bootstrap_applications', 3000, () => (
        runExclusiveAutomationTask('friend_applications_bootstrap', checkAndAcceptApplications).catch(() => null)
    ));

    // 好友宠物每日同步（自带启动错峰与定时重试）
    petSyncRef().startFriendPetSyncTimer();
}

export function stopFriendCheckLoop(): void {
    friendLoopRunning = false;
    friendLoopGeneration++;
    externalSchedulerMode = false;
    petSyncRef().stopFriendPetSyncTimer();
    flushFriendPetCacheNow();
    clearAllInvalidKnownFriendGidCooldowns();
    clearFriendsListCache();
    networkEvents.off('friendApplicationReceived', onFriendApplicationReceived);
    friendScheduler.clearAll();
}

export function refreshFriendCheckLoop(delayMs: number = 200): void {
    if (!friendLoopRunning || externalSchedulerMode) return;
    friendScheduler.setTimeoutTask('friend_check_loop', Math.max(0, delayMs), () => friendCheckLoop());
}

// ============ 自动同意好友申请 (微信同玩) ============

let applicationQueue: Promise<void> = Promise.resolve();

function getApplicationFilterConfig(): any {
    return {
        minLevel: getAutoAcceptFriendMinLevel(),
        requireOwnLevel: getAutoAcceptRequireOwnLevel(),
        ownLevel: toNum((getUserState() || {}).level),
        harvestStealEnabled: getAutoAcceptHarvestStealEnabled(),
        harvestPart: getAutoAcceptHarvestStealHarvest(),
        stealPart: getAutoAcceptHarvestStealSteal(),
    };
}

function enqueueApplications(applications: any[]): void {
    applicationQueue = applicationQueue
        .then(() => runExclusiveAutomationTask('friend_applications_push', () => processFriendApplications(applications)))
        .catch((e: any) => {
            logWarn('申请', `处理好友申请失败: ${e && e.message ? e.message : e}`);
        });
}

/**
 * 处理服务器推送的好友申请
 */
export function onFriendApplicationReceived(applications: any[]): void {
    if (!Array.isArray(applications) || applications.length === 0) return;
    const names: string = applications.map((a: any) => a.name || `GID:${toNum(a.gid)}`).join(', ');
    log('申请', `收到 ${applications.length} 个好友申请: ${names}`);
    enqueueApplications(applications);
}

/**
 * 检查并处理所有待处理的好友申请
 */
async function checkAndAcceptApplications(): Promise<void> {
    if (!isAutomationOn('friend_auto_accept')) return;
    try {
        const reply: any = await getApplications();
        const applications: any[] = reply.applications || [];
        if (applications.length === 0) return;

        const names: string = applications.map((a: any) => a.name || `GID:${toNum(a.gid)}`).join(', ');
        log('申请', `发现 ${applications.length} 个待处理申请: ${names}`);
        await processFriendApplications(applications);
    } catch {
        // 静默失败，可能是 QQ 平台不支持
    }
}

async function processFriendApplications(applications: any[]): Promise<void> {
    if (!isAutomationOn('friend_auto_accept')) return;
    const list: any[] = Array.isArray(applications) ? applications : [];
    if (list.length === 0) return;

    const config = getApplicationFilterConfig();
    const checkRatio = isHarvestStealFilterEnabled(config);
    const accountId: string = process.env.FARM_ACCOUNT_ID || '';
    const blacklist: Set<number> = new Set(getFriendBlacklist(accountId));
    const toAccept: number[] = [];
    const toReject: Array<{ gid: number; name: string; reason: string }> = [];

    for (let i = 0; i < list.length; i++) {
        const app: any = list[i];
        const gid: number = toNum(app && app.gid);
        const name: string = (app && app.name) || `GID:${gid}`;
        const level: number = toNum(app && app.level);
        if (!gid) continue;

        if (blacklist.has(gid)) {
            toReject.push({ gid, name, reason: '已在本地黑名单' });
            continue;
        }

        const levelDecision = evaluateLevelFilter(level, config);
        if (levelDecision.action === 'reject') {
            toReject.push({ gid, name, reason: levelDecision.reason || '等级不足' });
            continue;
        }

        if (!checkRatio) {
            toAccept.push(gid);
            continue;
        }

        try {
            const career = await getCareerInfo(gid);
            const ratioDecision = evaluateHarvestStealFilter(career.harvest, career.steal, config);
            if (ratioDecision.action === 'reject') {
                toReject.push({ gid, name, reason: ratioDecision.reason || '收偷比不足' });
            } else {
                toAccept.push(gid);
            }
        } catch (e: any) {
            logWarn('申请', `${name} 生涯查询失败，暂不处理: ${e && e.message ? e.message : e}`);
        }

        if (i < list.length - 1 && checkRatio) {
            await randomDelay(150, 300);
        }
    }

    for (const item of toReject) {
        log('申请', `拒绝 ${item.name}: ${item.reason}`);
    }

    await rejectFriendsWithRetry(toReject.map((item) => item.gid));
    await acceptFriendsWithRetry(toAccept);
}

async function rejectFriendsWithRetry(gids: number[]): Promise<void> {
    if (gids.length === 0) return;
    try {
        await rejectFriends(gids);
        log('申请', `已拒绝 ${gids.length} 人`);
    } catch (e: any) {
        logWarn('申请', `拒绝失败: ${e.message}`);
    }
}

/**
 * 同意好友申请 (带重试)
 */
async function acceptFriendsWithRetry(gids: number[]): Promise<void> {
    if (gids.length === 0) return;
    try {
        const reply: any = await acceptFriends(gids);
        const friends: any[] = reply.friends || [];
        if (friends.length > 0) {
            const names: string = friends.map((f: any) => f.name || f.remark || `GID:${toNum(f.gid)}`).join(', ');
            log('申请', `已同意 ${friends.length} 人: ${names}`);
        }
    } catch (e: any) {
        logWarn('申请', `同意失败: ${e.message}`);
    }
}

// ============ 公开状态查询 ============

// 检查帮助经验是否已达上限（用于外部判断是否需要执行帮助巡查）
export function isHelpExpLimitReached(): boolean {
    return helpAutoDisabledByLimit;
}

// ============ 大小号联动：优先偷取绑定小号 ============

let priorityAltStealQueue: Promise<void> = Promise.resolve();
const priorityAltStealActiveKeys = new Set<string>();

function reportAltStealDone(payload: {
    altAccountId: string;
    altGid: number;
    batchKey: string;
    landIds: number[];
    stolenCount: number;
    result: 'stolen' | 'nothing_to_steal' | 'skipped' | 'failed';
}): void {
    postToMaster({
        type: 'alt_steal_done',
        altAccountId: payload.altAccountId,
        altGid: payload.altGid,
        batchKey: payload.batchKey,
        landIds: payload.landIds,
        stolenCount: Math.max(0, Number(payload.stolenCount) || 0),
        result: payload.result,
    });
}

export function enqueuePriorityAltSteal(msg: any): void {
    const altAccountId = String(msg?.altAccountId || '').trim();
    const altGid = toNum(msg?.altGid);
    const altName = String(msg?.altName || (altGid > 0 ? `GID:${altGid}` : altAccountId)).trim();
    const batchKey = String(msg?.batchKey || '').trim();
    const landIds: number[] = Array.isArray(msg?.landIds)
        ? msg.landIds.map((id: any) => toNum(id)).filter((id: number) => id > 0)
        : [];

    if (!altAccountId || altGid <= 0) {
        if (altAccountId) {
            reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'skipped' });
        }
        return;
    }

    const dedupeKey = `${altAccountId}::${batchKey}`;
    if (priorityAltStealActiveKeys.has(dedupeKey)) {
        return;
    }
    priorityAltStealActiveKeys.add(dedupeKey);

    priorityAltStealQueue = priorityAltStealQueue
        .then(() => runExclusiveAutomationTask('priority_steal_alt', async () => {
            await runWithRequestClass('friend', async () => {
                const state: any = getUserState();
                const myGid = toNum(state?.gid);
                const accountId = String(state?.accountId || process.env.FARM_ACCOUNT_ID || '').trim();

                if (!myGid || myGid === altGid) {
                    reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'skipped' });
                    return;
                }
                if (!isAutomationOn('friend') || !isAutomationOn('friend_steal')) {
                    reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'skipped' });
                    return;
                }
                if (inFriendQuietHours() || !isGatewayHealthyForBusiness(getGatewayLoad())) {
                    reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'skipped' });
                    return;
                }
                if (getFriendBlacklist(accountId).includes(altGid) || getStealBlacklist(accountId).includes(altGid)) {
                    reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'skipped' });
                    return;
                }

                let entered = false;
                try {
                    const enterReply: any = await enterFriendFarm(altGid);
                    entered = true;
                    const lands: any[] = Array.isArray(enterReply?.lands) ? enterReply.lands : [];
                    const plantBlacklist: number[] = getPlantBlacklist(accountId);
                    // 对绑定小号绕过 stealMatureDelayMinutes 延迟，直接分析可偷地块。
                    const analyzed: any = analyzeFriendLands(lands, myGid, altName, { plantBlacklist });
                    const stealable: number[] = Array.isArray(analyzed?.stealable) ? analyzed.stealable : [];
                    const requestedSet = new Set<number>(landIds);
                    const matched = requestedSet.size > 0
                        ? stealable.filter((id: number) => requestedSet.has(id))
                        : stealable;
                    const targetLandIds = matched.length > 0 ? matched : stealable;
                    if (targetLandIds.length === 0) {
                        reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'nothing_to_steal' });
                        return;
                    }
                    const plantIdByLand = new Map<number, number>(
                        (analyzed?.stealableInfo || []).map((info: any) => [toNum(info.landId), toNum(info.plantId)]),
                    );
                    const outcome = await runStealWithFallback(altGid, targetLandIds, plantIdByLand);
                    const stolenCount = Math.max(0, Number(outcome?.ok) || 0);
                    if (stolenCount > 0) {
                        recordOperation('steal', stolenCount);
                        log('好友', `优先偷取绑定小号 ${altName} 完成：偷 ${stolenCount} 块`, {
                            module: 'friend',
                            event: '优先偷取小号',
                            result: 'ok',
                            friendName: altName,
                            friendGid: altGid,
                            altAccountId,
                            batchKey,
                            count: stolenCount,
                        });
                        if (isAutomationOn('sell')) {
                            try {
                                await sellAllFruits();
                            } catch { /* ignore sell error */ }
                        }
                    }
                    reportAltStealDone({
                        altAccountId,
                        altGid,
                        batchKey,
                        landIds,
                        stolenCount,
                        result: stolenCount > 0 ? 'stolen' : 'nothing_to_steal',
                    });
                } catch (e: any) {
                    logWarn('好友', `优先偷取绑定小号 ${altName} 失败: ${e?.message || e}`, {
                        module: 'friend',
                        event: '优先偷取小号',
                        result: 'error',
                        friendName: altName,
                        friendGid: altGid,
                        altAccountId,
                        batchKey,
                    });
                    reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'failed' });
                } finally {
                    if (entered) {
                        try { await leaveFriendFarm(altGid); } catch { /* ignore */ }
                    }
                }
            });
        }, { detached: true }))
        .catch((e: any) => {
            logWarn('好友', `优先偷取队列异常: ${e?.message || e}`);
            reportAltStealDone({ altAccountId, altGid, batchKey, landIds, stolenCount: 0, result: 'failed' });
        })
        .finally(() => {
            priorityAltStealActiveKeys.delete(dedupeKey);
        });
}

