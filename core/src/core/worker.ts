export {};
/**
 * 子进程 Worker - 负责运行单个账号的挂机逻辑
 */
const { parentPort, workerData } = require('node:worker_threads');

const { CONFIG, updateRuntimeConfig } = require('../config/config');
const { getLevelExpProgress, loadConfigs } = require('../config/gameConfig');
const { getAutomation, getPreferredSeed, getConfigSnapshot, applyConfigSnapshot, getFertilizerBuyCheckIntervalMinutes } = require('../models/store');
const { checkAndClaimEmails, configureEmailClaim, getEmailDailyState } = require('../services/email');
const { checkFarm, startFarmCheckLoop, stopFarmCheckLoop, refreshFarmCheckLoop, startFertilizerBuyCheckTimer, checkFertilizerBuyOnce, getLandsDetail, getAvailableSeeds, purchaseSeed, runFarmOperation, runFertilizerByConfig, fertilizeOwnLand, markAltHarvestReleased } = require('../services/farm');
const { checkFriends, enqueuePriorityAltSteal, startFriendCheckLoop, stopFriendCheckLoop, refreshFriendCheckLoop, getFriendsList, getFriendsListCacheOnly, getFriendLandsDetail, doFriendOperation, deleteFriend } = require('../services/friend');
const { getInteractRecords } = require('../services/interact');
const { processInviteCodes } = require('../services/invite');
const { autoBuyFertilizer, checkAndBuyFertilizerBoth, buyFreeGifts, getFreeGiftDailyState } = require('../services/mall');
const { performDailyMonthCardGift, getMonthCardDailyState } = require('../services/monthcard');
const { performDailyVipGift, getVipDailyState } = require('../services/qqvip');
const { runExclusiveAutomationTask } = require('../services/automation-lock');
const ranchAutomation = require('../services/ranch/automation');
const illustratedAutomation = require('../services/illustrated-automation');
const { isRanchMarketEnabled, isRanchActionActive, isRanchMarketCurrencyEnabled, RANCH_MARKET_SWITCH_BY_CURRENCY } = require('../config/ranch-automation');
const { createScheduler, getSchedulerRegistrySnapshot } = require('../services/scheduler');
const { checkDailyShareStatus, getShareDailyState } = require('../services/share');
const { refreshActivityWindows } = require('../services/activity-windows');
const { normalizeNotificationTypes, normalizeNotificationSettings, DEFAULT_NOTIFICATION_TYPES, DEFAULT_NOTIFICATION_SETTINGS, withNotificationAutomation } = require('../config/notification-types');
const { buildDailyReportCandidate, buildActivityReminderCandidate, collectAdaptedFarmActivities, collectSolarTermActivities, collectRestaurantActivities } = require('../services/routine-notices');
const { startTravelTimer, hydrateTravelFeatureLockState } = require('../services/travel-auto');
const { fertilizerBuyTimerConfigChanged, isFertilizerBuyTimerEnabled } = require('../config/farm-fertilizer-buy-policy');
const { startPetCareTimer } = require('../services/pet-care-auto');
const { createQingMeiAutomation, isQingMeiAutomationEnabled, QINGMEI_CHECK_INTERVAL_MS } = require('../services/qingmei-auto');
const { isRareShopAutomationEnabled } = require('../services/rare-shop-auto');
const { resetSessionGains, recordOperation, initStatsWithPersistence, saveStats } = require('../services/stats');
const { ATTRIBUTION_LOGIN_SYNC, observeBalance: observeLedgerBalance } = require('../services/currency-ledger');
const { initStatusBar, setStatusPlatform, statusData } = require('../services/status');
const { setRecordGoldExpHook } = require('../services/status');
const { cleanupTaskSystem, checkAndClaimTasks, getTaskClaimDailyState, getTaskDailyStateLikeApp, getGrowthTaskStateLikeApp } = require('../services/task');
const {
    sellAllFruits,
    getBag,
    getBagItems,
    openFertilizerGiftPacksSilently,
    openCharitySettlementGiftPacksSilently,
    openCompanionGiftPacksSilently,
} = require('../services/warehouse');
const { checkAndClaimDogSkillGifts } = require('../services/dog-skill-gifts');
const { isGatewayHealthyForBusiness, isGatewayIdleForLowPriority, nextBusinessBackoffMs } = require('../utils/low-priority-gate');
const { connect, cleanup, getWs, setAutoReloginCapable, getUserState, networkEvents, getGatewayLoad } = require('../utils/network');
const { loadProto } = require('../utils/proto');
const { runWithRequestClass, runWithLedgerSource } = require('../utils/request-context');
const { setLogHook, log, logWarn, toNum, getSystemDateKey, formatSystemDateTime24 } = require('../utils/utils');

// Extend CONFIG with the unified friend-task interval used by this worker.
interface WorkerRuntimeConfig {
    friendCheckIntervalMin: number;
    friendCheckIntervalMax: number;
    [key: string]: any;
}

const workerConfig = CONFIG as WorkerRuntimeConfig;
const { WorkerSession } = require('./worker-session');
const session = new WorkerSession();

// 节令(30min)、神秘商人(2h) 都在登录就绪那一刻注册，周期互为整数倍，
// 所以每隔 2 小时必然在同一秒一起到期；相位错开后续任何一秒都只有一个低频任务到期。
const SOLAR_TERM_CLAIM_PHASE_MS = 19 * 60 * 1000;
const MYSTERY_SHOP_CHECK_PHASE_MS = 37 * 60 * 1000;
// 稀有商店 30 分钟一轮，相位取 7 分钟，避开节令(19)/神秘商人(37)。
const RARE_SHOP_CHECK_PHASE_MS = 7 * 60 * 1000;

if (parentPort && workerData && workerData.accountId && !process.env.FARM_ACCOUNT_ID) {
    process.env.FARM_ACCOUNT_ID = String(workerData.accountId);
}

function sendToMaster(payload: Record<string, any>): void {
    if (process.send) {
        process.send(payload);
        return;
    }
    if (parentPort) {
        parentPort.postMessage(payload);
    }
}

function onMasterMessage(handler: (msg: any) => void): void {
    if (process.send) {
        process.on('message', handler);
    }
    if (parentPort) {
        parentPort.on('message', handler);
    }
}

function exitWorker(code: number = 0): void {
    if (parentPort) {
        try {
            parentPort.close();
        } catch {}
        return;
    }
    process.exit(code);
}

// 捕获日志发送给主进程
setLogHook((tag: string, msg: string, isWarn: boolean, meta: any) => {
    sendToMaster({
        type: 'log',
        data: {
            time: formatSystemDateTime24(),
            tag,
            msg,
            isWarn,
            meta: meta || {},
        }
    });
});

// 捕获金币经验变化
setRecordGoldExpHook((gold: number, exp: number) => {
    // 更新内部统计
    const { recordGoldExp } = require('../services/stats');
    recordGoldExp(gold, exp);

    // 发送给主进程
    sendToMaster({ type: 'stat_update', data: { gold, exp } });
});

let appliedConfigRevision: number = 0;
let unifiedSchedulerRunning: boolean = false;
let unifiedTickGeneration: number | null = null;
let farmTaskRunning: boolean = false;
let nextFarmRunAt: number = 0;
let nextFarmTotalMs: number = 0;
let friendTaskRunning: boolean = false;
let nextFriendRunAt: number = 0;
let nextFriendTotalMs: number = 0;
// 网关卡住时各定时任务的退避时长（毫秒），0 表示按正常间隔跑
const businessBackoffMs: Record<string, number> = { farm: 0, friend: 0, ranch: 0 };
let lastStatusHash: string = '';
let lastStatusSentAt: number = 0;
let onSellGain: ((deltaGold: any) => void) | null = null;
let onFarmHarvested: (() => Promise<void>) | null = null;
let onDogSkillGiftPending: ((count: any) => void) | null = null;
let harvestSellRunning: boolean = false;
let onWsError: ((payload: any) => void) | null = null;
let onDisconnected: ((payload: any) => void) | null = null;
let wsErrorHandledAt: number = 0;
let lastDailyRunDate: string = '';
let notificationTypes: any = { ...DEFAULT_NOTIFICATION_TYPES };
let notificationSettings: any = { ...DEFAULT_NOTIFICATION_SETTINGS };
let routineNoticeCheckRunning = false;
let routineFarmWindowCache: { at: number; data: any[] } = { at: 0, data: [] };
let routineSolarEventCache: { at: number; data: any[] } = { at: 0, data: [] };
let ranchRoutineQueued = false;
let initialFarmCheckDone = false;
let initialFriendCheckDone = false;
let ranchDeferredUntil = 0;

let restaurantDeferredUntil = 0;
function restaurantNextRunAt(): number {
    // 只需等首轮自家农场巡查结束即可运行；不死等 5–10 分钟的首轮好友巡查，
    // restaurantHasTime 已保证不会打断正在进行或即将到期的好友任务。
    if (!unifiedSchedulerRunning || !initialFarmCheckDone || farmTaskRunning || friendTaskRunning
        || !getAutomation().restaurant_auto_enabled) return Infinity;
    return Math.max(restaurantDeferredUntil, require('../services/restaurant-automation').nextRunAt());
}
function restaurantHasTime(): boolean {
    return unifiedSchedulerRunning && session.loginReady && !farmTaskRunning && !friendTaskRunning
        && Date.now() < Math.min(nextFarmRunAt, nextFriendRunAt) && isGatewayHealthyForBusiness(getGatewayLoad());
}
function requestRestaurantTick(): void {
    if (Date.now() < restaurantNextRunAt()) return;
    if (!restaurantHasTime() || !isGatewayIdleForLowPriority(getGatewayLoad())) {
        restaurantDeferredUntil = Date.now() + 3000;
        return;
    }
    // 自动餐厅巡查是低优先级长轮次，和宠物等后台补数一样只在网关空闲时发送。
    // 手动餐厅操作不经过这里，仍按前台班次处理。
    void runWithRequestClass('background', () => require('../services/restaurant-automation').runRestaurantTick())
        .catch((err: any) => logWarn('餐厅', err.message));
}

function ranchNextRunAt(): number {
    // 首轮农场和好友巡查先完成；长好友轮次的访问间隔也不插入场景切换。
    if (!unifiedSchedulerRunning || ranchRoutineQueued || farmTaskRunning || friendTaskRunning
        || !initialFarmCheckDone || !initialFriendCheckDone) return Infinity;
    // doneToday 现在也覆盖「互动次数已用完、等次日重置」的情况，
    // 此时 nextCheckAt 就是重置时间，不能再直接返回 Infinity，否则第二天不会自己醒来。
    return Math.max(ranchAutomation.getRoutineState().nextCheckAt, ranchDeferredUntil);
}

function wakeRanchMarketExchange({ id }: { id: 7002 | 1008 }): void {
    // 便便与松果拆成独立开关后按到账币种分别判断；同时受自家牧场总开关门控。
    // 松果到账还要认「只买折扣松果」开关：否则只开它时到账不会唤醒。
    if (!session.loginReady) return;
    const auto = getAutomation();
    if (!isRanchMarketEnabled(auto) || !isRanchMarketCurrencyEnabled(auto, id)) return;
    ranchAutomation.requestMarketCheck();
    scheduleUnifiedNextTick();
}

function onRanchMarketVisitChanged(rotation: any): void {
    if (!session.loginReady || !isRanchMarketEnabled(getAutomation())) return;
    if (ranchAutomation.noteMarketVisit(rotation)) scheduleUnifiedNextTick();
}

// 图鉴奖励红点：普通、巨大或闪耀图鉴的可领状态变化时补排一次巡检。
function onRanchBookReward(kind: 'normal' | 'giant' | 'shiny', available: boolean): void {
    if (ranchAutomation.noteBookReward(kind, available) && session.loginReady
        && isRanchActionActive(getAutomation(), 'ranch_illustrated')) scheduleUnifiedNextTick();
}

// 设施变更通知：开启一级棚激活或自动培育时关心（培育所激活可解除未激活冷却）。
function onRanchFacilitiesChanged(facilities: any[]): void {
    const auto = getAutomation();
    if (!session.loginReady || (!isRanchActionActive(auto, 'ranch_activate_shed') && !isRanchActionActive(auto, 'ranch_lab_auto'))) return;
    if (ranchAutomation.noteRanchFacilities(facilities)) scheduleUnifiedNextTick();
}

function runRanchRoutine(detached = false): Promise<void> {
    if (!session.loginReady || Date.now() < ranchNextRunAt()) return Promise.resolve();
    const generation = session.runtimeGeneration;
    ranchRoutineQueued = true;
    return runExclusiveAutomationTask('ranch_routine', async () => {
        if (!session.loginReady || generation !== session.runtimeGeneration) return;
        // 排队期间农场可能已到期，拿到锁后重新判断，避免空切一次牧场。
        if (farmTaskRunning || friendTaskRunning || Date.now() >= Math.min(nextFarmRunAt, nextFriendRunAt)) return;
        const deferMs = nextBusinessTickDeferMs('ranch');
        if (deferMs > 0) {
            ranchDeferredUntil = Date.now() + deferMs;
            return;
        }
        if (!isGatewayIdleForLowPriority(getGatewayLoad())) {
            ranchDeferredUntil = Date.now() + 1000;
            return;
        }
        const state = ranchAutomation.getRoutineState();
        if (state.doneToday || Date.now() < state.nextCheckAt) return;
        await runWithRequestClass('friend', () => ranchAutomation.run({
            farmDeadline: () => Math.min(nextFarmRunAt, friendTaskRunning ? Date.now() : nextFriendRunAt),
            canContinue: () => session.loginReady && generation === session.runtimeGeneration && isGatewayHealthyForBusiness(getGatewayLoad()),
        }));
    }, { detached }).finally(() => {
        ranchRoutineQueued = false;
        scheduleUnifiedNextTick();
    });
}
const workerScheduler = createScheduler('worker');
let illustratedRoutineQueued = false;

// 农场图鉴没有可靠的奖励推送：挂在 30 秒例程里按账号节流，每五分钟核对一次。
function queueIllustratedRoutine(): void {
    if (illustratedRoutineQueued || !illustratedAutomation.isDue()) return;
    const generation = session.runtimeGeneration;
    illustratedRoutineQueued = true;
    runExclusiveAutomationTask('illustrated_rewards', async () => {
        if (!session.loginReady || generation !== session.runtimeGeneration || !isGatewayIdleForLowPriority(getGatewayLoad())) return;
        await runWithRequestClass('friend', () => illustratedAutomation.run({
            canContinue: () => session.loginReady && generation === session.runtimeGeneration,
        }));
    }).catch((cause: any) => logWarn('图鉴', `自动领奖检查失败：${cause.message}`))
        .finally(() => { illustratedRoutineQueued = false; });
}

async function runDailyRoutines(force: boolean = false): Promise<void> {
    if (!session.loginReady) return;
    try {
        await checkAndClaimEmails();
        await openCharitySettlementGiftPacksSilently();
        await checkDailyShareStatus(force);
        await performDailyMonthCardGift(force);
        await buyFreeGifts(force);
        await performDailyVipGift(force);
    } catch (e: any) {
        log('系统', `每日任务调度失败: ${e.message}`, { module: 'system', event: '每日任务', result: 'error' });
    }
}

function stopDailyRoutineTimer(): void {
    workerScheduler.clear('daily_routine_interval');
}

function startDailyRoutineTimer(runImmediately: boolean = true): void {
    stopDailyRoutineTimer();
    lastDailyRunDate = getSystemDateKey();
    // 登录时检查日常任务，邮箱仍遵守配置的领取时间。
    if (runImmediately) queuePeriodicCheck('daily_routines', () => runDailyRoutines(true));
    workerScheduler.setIntervalTask('daily_routine_interval', 30 * 1000, () => {
        if (!session.loginReady) return;
        // 图鉴按自己的五分钟节流，不受「今天日常已跑过」影响。
        queueIllustratedRoutine();
        const today = getSystemDateKey();
        if (today === lastDailyRunDate) {
            const email = getEmailDailyState();
            if (!email.doneToday && email.result !== 'running' && Date.now() >= email.nextCheckAt) {
                queuePeriodicCheck('email_claim', async () => {
                    if (session.loginReady) await checkAndClaimEmails();
                });
            }
            return;
        }
        if (!isGatewayHealthyForBusiness(getGatewayLoad())) return;
        lastDailyRunDate = today;
        queuePeriodicCheck('daily_routines', () => runDailyRoutines(true));
    });
}

function normalizeIntervalRangeSec(minSec: any, maxSec: any, fallbackSec: any): { min: number; max: number } {
    const fallback = Math.max(1, Number.parseInt(fallbackSec, 10) || 1);
    let min = Math.max(1, Number.parseInt(minSec, 10) || fallback);
    let max = Math.max(1, Number.parseInt(maxSec, 10) || fallback);
    if (min > max) [min, max] = [max, min];
    return { min, max };
}

function applyIntervalsToRuntime(intervals: any): void {
    const data = (intervals && typeof intervals === 'object') ? intervals : {};

    const farmLegacy = Math.max(1, Number.parseInt(data.farm, 10) || 2);
    const farmRange = normalizeIntervalRangeSec(data.farmMin, data.farmMax, farmLegacy);
    CONFIG.farmCheckIntervalMin = farmRange.min * 1000;
    CONFIG.farmCheckIntervalMax = farmRange.max * 1000;
    CONFIG.farmCheckInterval = CONFIG.farmCheckIntervalMin;

    // 好友帮助、偷菜、放虫放草共用一个好友任务间隔。
    const helpMin = Number.parseInt(data.helpMin, 10) || 12;
    const helpMax = Number.parseInt(data.helpMax, 10) || 15;
    const stealMin = Number.parseInt(data.stealMin, 10) || 12;
    const stealMax = Number.parseInt(data.stealMax, 10) || 15;
    const friendMin = data.friendMin ?? Math.min(helpMin, stealMin);
    const friendMax = data.friendMax ?? Math.min(helpMax, stealMax);
    const friendRange = normalizeIntervalRangeSec(friendMin, friendMax, 12);
    workerConfig.friendCheckIntervalMin = friendRange.min * 1000;
    workerConfig.friendCheckIntervalMax = friendRange.max * 1000;
}

function randomIntervalMs(minMs: number, maxMs: number): number {
    const minSec = Math.max(1, Math.floor(Math.max(1000, Number(minMs) || 1000) / 1000));
    const maxSec = Math.max(minSec, Math.floor(Math.max(1000, Number(maxMs) || minSec * 1000) / 1000));
    if (maxSec === minSec) return minSec * 1000;
    const sec = minSec + Math.floor(Math.random() * (maxSec - minSec + 1));
    return sec * 1000;
}

function setNextFarmSchedule(delayMs: number, now: number = Date.now()): void {
    const normalizedDelayMs = Math.max(1000, Math.round(Number(delayMs) || 1000));
    nextFarmTotalMs = normalizedDelayMs;
    nextFarmRunAt = now + normalizedDelayMs;
}

function setNextFriendSchedule(delayMs: number, now: number = Date.now()): void {
    const normalizedDelayMs = Math.max(1000, Math.round(Number(delayMs) || 1000));
    nextFriendTotalMs = normalizedDelayMs;
    nextFriendRunAt = now + normalizedDelayMs;
}

function resetUnifiedSchedule(options: { farm?: boolean; friend?: boolean } = {}): void {
    const resetFarm = options.farm !== false;
    const resetFriend = options.friend !== false;
    const now = Date.now();
    // 正在执行中的班次不能被配置同步提前填上未来倒计时，否则结束后 finally 会二次重排导致圆环跳回 100%。
    if (resetFarm && !farmTaskRunning) {
        const farmMs = randomIntervalMs(
            CONFIG.farmCheckIntervalMin || CONFIG.farmCheckInterval || 2000,
            CONFIG.farmCheckIntervalMax || CONFIG.farmCheckInterval || 2000
        );
        setNextFarmSchedule(farmMs, now);
        businessBackoffMs.farm = 0;
    }
    if (resetFriend && !friendTaskRunning) {
        const friendMs = randomIntervalMs(
            workerConfig.friendCheckIntervalMin || 12000,
            workerConfig.friendCheckIntervalMax || 15000
        );
        setNextFriendSchedule(friendMs, now);
        businessBackoffMs.friend = 0;
    }
}

const BUSINESS_TICK_LABEL: Record<string, string> = { farm: '农场定时任务', friend: '好友定时任务', ranch: '牧场定时任务' };

function describeGatewayStall(load: any): string {
    const parts: string[] = [];
    const misses = Number(load && load.heartbeatMisses) || 0;
    const oldest = Number(load && load.oldestPendingAgeMs) || 0;
    if (load?.awaitingGatewayReply) parts.push('请求超时后尚无回包');
    if (misses > 0) parts.push(`心跳漏 ${misses} 次`);
    if (oldest > 0) parts.push(`最老在途 ${(oldest / 1000).toFixed(1)}s`);
    // 与 network 层日志同一套措辞：「在途 / 排队」两个词不要在同一个面板里换三种写法。
    parts.push(`在途 ${Number(load && load.pending) || 0}`);
    parts.push(`排队 ${Number(load && load.queued) || 0}`);
    return parts.join(' · ');
}

/**
 * 网关卡住（心跳漏拍或有在途请求超过 5 秒没回包）时定时任务整轮让路，把连接留给心跳和 ACE 上报。
 * 返回本轮需要推迟的毫秒数，0 表示可以正常跑。日志只在进入/退出退避时各打一次，避免刷屏。
 */
function nextBusinessTickDeferMs(kind: string): number {
    const load = getGatewayLoad();
    if (isGatewayHealthyForBusiness(load)) {
        if (businessBackoffMs[kind] > 0) {
            businessBackoffMs[kind] = 0;
            log('系统', `网关已恢复，${BUSINESS_TICK_LABEL[kind]}回到正常间隔`, {
                module: 'system',
                event: '网关退避',
                result: 'resume',
                requestClass: kind,
            });
        }
        return 0;
    }

    const firstDefer = businessBackoffMs[kind] === 0;
    const backoffMs = nextBusinessBackoffMs(businessBackoffMs[kind]);
    businessBackoffMs[kind] = backoffMs;
    if (firstDefer) {
        logWarn('系统', `网关无回包 · ${BUSINESS_TICK_LABEL[kind]}退避 ${Math.round(backoffMs / 1000)}s · ${describeGatewayStall(load)}`, {
            module: 'system',
            event: '网关退避',
            result: 'defer',
            requestClass: kind,
            backoffMs,
        });
    }
    return backoffMs;
}

async function runFarmTick(auto: any): Promise<void> {
    if (farmTaskRunning) return;
    const generation = session.runtimeGeneration;
    const farmDeferMs = nextBusinessTickDeferMs('farm');
    if (farmDeferMs > 0) {
        setNextFarmSchedule(farmDeferMs);
        return;
    }
    farmTaskRunning = true;
    try {
        // 自己农场的定时任务统一挂在 farm 班次：优先级高于好友任务，低于用户前台操作。
        await runWithRequestClass('farm', async () => {
            if (auto.farm) await checkFarm();
            if (auto.task) await checkAndClaimTasks();
            if (auto.email !== false) await openCharitySettlementGiftPacksSilently();
            if (auto.fertilizer_gift) await openFertilizerGiftPacksSilently();
            if (auto.open_companion_gift) await openCompanionGiftPacksSilently();
        });
    } catch {
        // ignore
    } finally {
        if (generation === session.runtimeGeneration) {
            // 在本轮结束时现算下次间隔，确保巡查中途修改的时间配置立刻生效。
            const farmMs = randomIntervalMs(
                CONFIG.farmCheckIntervalMin || CONFIG.farmCheckInterval || 2000,
                CONFIG.farmCheckIntervalMax || CONFIG.farmCheckInterval || 2000
            );
            setNextFarmSchedule(farmMs);
            farmTaskRunning = false;
            initialFarmCheckDone = true;
            syncStatus();
        }
    }
}

// ============ 好友统一任务：偷菜、帮助、放虫放草 ============
async function runFriendTick(auto: any): Promise<void> {
    if (friendTaskRunning) return;
    const generation = session.runtimeGeneration;
    const nextFriendIntervalMs = () => randomIntervalMs(
        workerConfig.friendCheckIntervalMin || 12000,
        workerConfig.friendCheckIntervalMax || 15000
    );
    // friend 总开关仍控制好友任务总入口；关闭时也要推进到期时间，避免调度器每秒空转。
    if (!auto.friend) {
        setNextFriendSchedule(nextFriendIntervalMs());
        initialFriendCheckDone = true;
        return;
    }

    const friendDeferMs = nextBusinessTickDeferMs('friend');
    if (friendDeferMs > 0) {
        setNextFriendSchedule(friendDeferMs);
        return;
    }

    friendTaskRunning = true;
    try {
        // checkFriends 内部保留各自开关、经验上限、黑名单和每日捣乱次数判断。
        // 好友农场任务排在自己农场之后，前台操作永远优先于它。
        await runWithRequestClass('friend', () => checkFriends());
    } catch (e: any) {
        log('系统', `好友统一任务执行失败: ${e.message}`, { module: 'system', event: '好友统一任务', result: 'error' });
    } finally {
        if (generation === session.runtimeGeneration) {
            setNextFriendSchedule(nextFriendIntervalMs());
            friendTaskRunning = false;
            initialFriendCheckDone = true;
            scheduleUnifiedNextTick();
            syncStatus();
        }
    }
}

async function runUnifiedTick(): Promise<void> {
    if (!unifiedSchedulerRunning || !session.loginReady) return;
    const generation = session.runtimeGeneration;
    const now = Date.now();
    const dueFarm = now >= nextFarmRunAt;
    const dueFriend = now >= nextFriendRunAt;
    if (!dueFarm && !dueFriend && now < Math.min(ranchNextRunAt(), restaurantNextRunAt())) return;

    const auto = getAutomation();
    // 好友按单次访问持锁，等待间隔不阻塞后续农场巡查。
    if (dueFarm) await runExclusiveAutomationTask('farm_tick', () => runFarmTick(auto));
    if (!unifiedSchedulerRunning || !session.loginReady || generation !== session.runtimeGeneration) return;
    if (dueFriend && !friendTaskRunning) void runFriendTick(auto);
    requestRestaurantTick();
    void runRanchRoutine(true).catch((error: any) => logWarn('牧场', `牧场例程失败：${error.message}`));
}

function scheduleUnifiedNextTick(): void {
    if (!unifiedSchedulerRunning) return;
    // 牧场离场可提前唤醒，但正在等待连接的农场巡查不能再排一轮。
    if (unifiedTickGeneration === session.runtimeGeneration) return;
    workerScheduler.clear('unified_next_tick');
    if (!session.loginReady) return;

    const now = Date.now();
    const nextAt = Math.min(
        farmTaskRunning ? Number.POSITIVE_INFINITY : (Number(nextFarmRunAt) || (now + 1000)),
        friendTaskRunning ? Number.POSITIVE_INFINITY : (Number(nextFriendRunAt) || (now + 1000)),
        ranchNextRunAt(),
        restaurantNextRunAt(),
    );
    if (!Number.isFinite(nextAt)) return;
    const delayMs = Math.max(1000, nextAt - now); // 最低 1 秒

    const generation = session.runtimeGeneration;
    workerScheduler.setTimeoutTask('unified_next_tick', delayMs, async () => {
        if (generation !== session.runtimeGeneration || !unifiedSchedulerRunning || unifiedTickGeneration === generation) return;
        unifiedTickGeneration = generation;
        try {
            await runUnifiedTick();
        } finally {
            if (unifiedTickGeneration === generation) unifiedTickGeneration = null;
            if (generation === session.runtimeGeneration) scheduleUnifiedNextTick();
        }
    });
}

function startUnifiedScheduler(): void {
    if (unifiedSchedulerRunning) return;
    initialFarmCheckDone = false;
    initialFriendCheckDone = false;
    ranchDeferredUntil = 0;
    businessBackoffMs.ranch = 0;
    unifiedSchedulerRunning = true;
    resetUnifiedSchedule();
    scheduleUnifiedNextTick();
    syncStatus();
}

function stopUnifiedScheduler(): void {
    unifiedSchedulerRunning = false;
    restaurantDeferredUntil = 0;
    require('../services/restaurant-automation').resetSchedule?.();
    farmTaskRunning = false;
    friendTaskRunning = false;
    nextFarmRunAt = 0;
    nextFarmTotalMs = 0;
    nextFriendRunAt = 0;
    nextFriendTotalMs = 0;
    workerScheduler.clear('unified_next_tick');
}

// 周期检查只保留一个待执行项，执行时再读取配置。注册定时器时可能仍处于登录任务内。
// 心跳失拍或网关存在卡顿在途请求时整轮让路，并统一按 farm 班次执行，避免把保活探测中的连接重新打满。
function queuePeriodicCheck(name: string, check: () => Promise<void>): void {
    if (!isGatewayHealthyForBusiness(getGatewayLoad())) return;
    runExclusiveAutomationTask(name, async () => {
        if (!session.loginReady || !isGatewayHealthyForBusiness(getGatewayLoad())) return;
        await runWithRequestClass('farm', check);
    }, { detached: true, coalesce: true }).catch(() => null);
}

function stopMysteryShopTimer(): void {
    workerScheduler.clear('mystery_shop_initial');
    workerScheduler.clear('mystery_shop_interval');
    workerScheduler.clear('mystery_shop_after_save');
}


/**
 * 登录完成后的启动序列。
 *
 * 以前这里是四个错峰定时器（2s / 8s / 45s / 60s），结果每日礼包和任务要等到登录一分钟后
 * 才领，而且那时农场和好友循环已经在跑，几件事叠在一起反而把连接打满。
 * 现在改成登录动作一结束就**串行**跑完：串行意味着同一时刻只有一个业务请求在飞，
 * 既领得及时，也不会和心跳抢连接。
 */
async function runStartupSequence(canContinue: () => boolean = () => session.loginReady): Promise<void> {
    if (!session.loginReady || !canContinue()) return;

    // 这个序列跑在登录初始化的 await 链上（心跳和 ACE 此时已经启动），
    // 抛出去会被 network.ts 当成「登录初始化失败」直接掐掉连接，所以整段自己兜住异常。
    try {
        // 登录期要领的东西按 farm 班次串行跑完：邮件 / 每日分享 / 月卡 / 免费礼包 / VIP → 任务。
        await runWithRequestClass('farm', async () => {
            if (!session.loginReady || !canContinue()) return;
            await runExclusiveAutomationTask('daily_routines', () => runDailyRoutines(true));

            if (!session.loginReady || !canContinue()) return;
            try {
                await checkAndClaimTasks();
            } catch (e: any) {
                log('系统', `登录后领取任务失败: ${e.message}`, { module: 'system', event: '启动序列', result: 'error' });
            }
        });

        if (!session.loginReady || !canContinue()) return;
        // 登录串行部分跑完，才挂上主循环和后续周期性定时器，避免启动期任务叠跑。
        startFarmCheckLoop({ externalScheduler: true });
        startFriendCheckLoop({ externalScheduler: true });
        startUnifiedScheduler();
        startDailyRoutineTimer(false);
        startMysteryShopTimer();
        startRareShopTimer();
        startCloseFriendTimer();
        startSolarTermClaimTimer();
        startQingMeiTimer();
        startRestaurantTimer();
        startTravelTimer(workerScheduler, () => session.loginReady);
        startPetCareTimer(workerScheduler, () => session.loginReady);
        startRoutineNoticeTimer();
    } catch (e: any) {
        log('系统', `登录启动序列执行失败: ${e.message}`, { module: 'system', event: '启动序列', result: 'error' });
    }
}

function runMysteryShopTick(): Promise<void> {
    if (!session.loginReady) return Promise.resolve();
    const {
        isMysteryShopWatchEnabled,
        checkMysteryShopTick,
    } = require('../services/mystery-shop-auto');
    const automation = getNotificationAwareAutomation();
    if (!isMysteryShopWatchEnabled(automation)) return Promise.resolve();
    return runWithLedgerSource('神秘商人自动', () => checkMysteryShopTick({ getAutomation: () => automation })).then((result: any) => {
        const candidates = Array.isArray(result?.notifications) && result.notifications.length
            ? result.notifications
            : (result?.push?.title && result?.push?.content ? [{ title: result.push.title, content: result.push.content }] : []);
        if (candidates.length) sendToMaster({ type: 'push_notify', candidates });
    });
}

function startMysteryShopTimer(): void {
    const {
        isMysteryShopWatchEnabled,
        AUTO_BUY_CHECK_INTERVAL_MS,
    } = require('../services/mystery-shop-auto');
    stopMysteryShopTimer();
    if (!session.loginReady || !isMysteryShopWatchEnabled(getNotificationAwareAutomation())) return;
    // 登录或商店配置变化时立即检查，避免等到下一周期时商人已离开。
    // 检查走 runExclusiveAutomationTask 串行队列，不会与农场/好友任务并发。
    workerScheduler.setIntervalTask('mystery_shop_interval', AUTO_BUY_CHECK_INTERVAL_MS, () => {
        queuePeriodicCheck('mystery_shop', runMysteryShopTick);
    }, { runImmediately: true, phaseMs: MYSTERY_SHOP_CHECK_PHASE_MS });
}

function stopRareShopTimer(): void {
    workerScheduler.clear('rare_shop_interval');
}

function runRareShopTick(): Promise<void> {
    if (!session.loginReady) return Promise.resolve();
    const { checkRareShopTick } = require('../services/rare-shop-auto');
    if (!isRareShopAutomationEnabled(getAutomation())) return Promise.resolve();
    return runWithLedgerSource('稀有商店自动', () => checkRareShopTick({ automation: getNotificationAwareAutomation() })).then((result: any) => {
        if (result?.push?.title && result?.push?.content) {
            sendToMaster({
                type: 'push_notify',
                candidates: [{ type: 'rareShopPurchase', title: result.push.title, content: result.push.content }],
            });
        }
    });
}

function startRareShopTimer(): void {
    const { RARE_SHOP_CHECK_INTERVAL_MS } = require('../services/rare-shop-auto');
    stopRareShopTimer();
    if (!session.loginReady || !isRareShopAutomationEnabled(getAutomation())) return;
    // 稀有商店每 30 分钟检查一次；首次注册后立即检查，避免开启开关后要等半小时。
    // 每日是否已刷新由 rare-shop-auto 的日期状态控制，不会重复看广告。
    workerScheduler.setIntervalTask('rare_shop_interval', RARE_SHOP_CHECK_INTERVAL_MS, () => {
        queuePeriodicCheck('rare_shop', runRareShopTick);
    }, { runImmediately: true, phaseMs: RARE_SHOP_CHECK_PHASE_MS });
}

function getNotificationAwareAutomation(): any {
    return withNotificationAutomation(getAutomation() || {}, notificationTypes);
}

const ROUTINE_NOTICE_INTERVAL_MS = 60 * 1000;
const ROUTINE_ACTIVITY_CACHE_MS = 5 * 60 * 1000;

function startRoutineNoticeTimer(): void {
    workerScheduler.clear('routine_notices_interval');
    if (!session.loginReady) return;
    workerScheduler.setIntervalTask('routine_notices_interval', ROUTINE_NOTICE_INTERVAL_MS, () => {
        void runRoutineNoticeCheck();
    }, { runImmediately: true, phaseMs: 15 * 1000 });
}

async function refreshRoutineFarmWindows(nowMs: number): Promise<any[]> {
    if (nowMs - routineFarmWindowCache.at < ROUTINE_ACTIVITY_CACHE_MS) return routineFarmWindowCache.data;
    try {
        const windows = await require('../services/activity-windows').getActivityWindows();
        routineFarmWindowCache = { at: Date.now(), data: Array.isArray(windows) ? windows : [] };
    } catch { /* 活动列表读取失败时沿用旧缓存 */ }
    return routineFarmWindowCache.data;
}

async function refreshRoutineSolarEvents(nowMs: number): Promise<any[]> {
    if (nowMs - routineSolarEventCache.at < ROUTINE_ACTIVITY_CACHE_MS) return routineSolarEventCache.data;
    try {
        const calendar = await require('../services/solar-calendar').getSolarCalendar();
        routineSolarEventCache = { at: Date.now(), data: Array.isArray(calendar?.events) ? calendar.events : [] };
    } catch { /* 节令日历读取失败时沿用旧缓存 */ }
    return routineSolarEventCache.data;
}

async function runRoutineNoticeCheck(): Promise<void> {
    if (!session.loginReady || routineNoticeCheckRunning) return;
    const types = normalizeNotificationTypes(notificationTypes);
    if (!types.dailyReport && !types.activityEndReminder) return;
    routineNoticeCheckRunning = true;
    try {
        const nowMs = Number(require('../utils/utils').getServerTimeSec()) * 1000 || Date.now();
        if (types.dailyReport) {
            const stats = require('../services/stats').getRoutineReportStats();
            const candidate = buildDailyReportCandidate({ notificationTypes: types, notificationSettings, stats, nowMs });
            if (candidate) sendToMaster({ type: 'push_notify', candidates: [candidate] });
        }
        if (types.activityEndReminder) {
            const activities: any[] = [];
            activities.push(...collectAdaptedFarmActivities(await refreshRoutineFarmWindows(nowMs), nowMs));
            activities.push(...collectSolarTermActivities(await refreshRoutineSolarEvents(nowMs), nowMs));
            try {
                const unlockedScenes = require('../utils/network').getUserState()?.unlockedSceneIds;
                if (Array.isArray(unlockedScenes) && unlockedScenes.includes(3)) {
                    const summary = await require('../services/restaurant/state').getRestaurantActivitySummary();
                    activities.push(...collectRestaurantActivities(summary, nowMs));
                }
            } catch { /* 餐厅未创建/读取失败时不提醒餐厅活动 */ }
            for (const activity of activities) {
                const candidate = buildActivityReminderCandidate(activity, { notificationSettings, nowMs });
                if (candidate) sendToMaster({ type: 'push_notify', candidates: [candidate], global: true, logLabel: '活动下线提醒' });
            }
        }
    } catch { /* 提醒检查失败不影响主流程 */ } finally {
        routineNoticeCheckRunning = false;
    }
}

// 节令窗口通常 6~7 天，半小时查一次足够；开启后先等 20 秒，让登录序列把场景稳定下来。
const SOLAR_TERM_CLAIM_INTERVAL_MS = 30 * 60 * 1000;
const SOLAR_TERM_CLAIM_FIRST_RUN_DELAY_MS = 20 * 1000;

function stopSolarTermClaimTimer(): void {
    workerScheduler.clear('solar_term_claim_interval');
    workerScheduler.clear('solar_term_claim_first_run');
    workerScheduler.clear('solar_term_claim_after_save');
}

function isSolarTermClaimEnabled(automation: any): boolean {
    return !!(automation && automation.star_solar_claim);
}

// 题库缺失导致跳过的节令只提示一次：节令窗口好几天，每半小时重复同一条没有意义。
const solarQuizSkipNotified = new Set<string>();

function runSolarTermClaimTick(): Promise<void> {
    if (!session.loginReady) return Promise.resolve();
    if (!isSolarTermClaimEnabled(getAutomation())) return Promise.resolve();
    return require('../services/activity-center').claimClaimableSolarTerms()
        .then((result: any) => {
            const claimed: any[] = Array.isArray(result?.claimed) ? result.claimed : [];
            const answered: any[] = Array.isArray(result?.answered) ? result.answered : [];
            const failed: any[] = Array.isArray(result?.failed) ? result.failed : [];
            // 没有可领、可答的节令是常态（窗口没开或今天已完成），不写日志，否则半小时一条噪声。
            if (answered.length > 0) {
                const names: string = answered.map((item: any) => item.name || `节令${item.id}`).join(' / ');
                log('活动', `节令自动答题 ${answered.length} 题 · ${names}`, {
                    module: 'activity',
                    event: '节令自动领取',
                    result: 'success',
                    stage: 'answer',
                    terms: answered.map((item: any) => item.id),
                });
            }
            if (claimed.length > 0) {
                const names: string = claimed.map((item: any) => item.name || `节令${item.id}`).join(' / ');
                log('活动', `节令自动领取 ${claimed.length} 个 · ${names}`, {
                    module: 'activity',
                    event: '节令自动领取',
                    result: 'success',
                    stage: 'claim',
                    terms: claimed.map((item: any) => item.id),
                });
            }
            for (const item of Array.isArray(result?.quizSkipped) ? result.quizSkipped : []) {
                const key = `${item?.id}:${item?.reason}`;
                if (solarQuizSkipNotified.has(key)) continue;
                solarQuizSkipNotified.add(key);
                const name: string = item?.name || `节令${item?.id}`;
                logWarn('活动', `节令答题跳过 · ${name} · ${item?.reason || '未知原因'}`, {
                    module: 'activity',
                    event: '节令自动领取',
                    result: 'skip',
                    stage: 'answer',
                    termId: item?.id,
                });
            }
            for (const item of failed) {
                const name: string = item?.name || (item?.id ? `节令${item.id}` : '节令');
                const stage: string = item?.stage === 'answer' ? '答题' : '领取';
                logWarn('活动', `节令自动${stage}失败 · ${name} · ${item?.reason || '未知原因'}`, {
                    module: 'activity',
                    event: '节令自动领取',
                    result: 'error',
                    stage: item?.stage || 'claim',
                    termId: item?.id,
                });
            }
        })
        .catch((e: any) => {
            logWarn('活动', `节令自动领取失败: ${e.message}`, {
                module: 'activity',
                event: '节令自动领取',
                result: 'error',
            });
        });
}

function startSolarTermClaimTimer(): void {
    stopSolarTermClaimTimer();
    if (!session.loginReady || !isSolarTermClaimEnabled(getAutomation())) return;
    workerScheduler.setTimeoutTask('solar_term_claim_first_run', SOLAR_TERM_CLAIM_FIRST_RUN_DELAY_MS, () => {
        queuePeriodicCheck('solar_term_claim', runSolarTermClaimTick);
    });
    workerScheduler.setIntervalTask('solar_term_claim_interval', SOLAR_TERM_CLAIM_INTERVAL_MS, () => {
        queuePeriodicCheck('solar_term_claim', runSolarTermClaimTick);
    }, { phaseMs: SOLAR_TERM_CLAIM_PHASE_MS });
}

// 琼酿换万金 10 分钟一轮，相位取 46 分钟，避开节令/神秘商人/稀有商店/旅行的到期时刻。
const QINGMEI_CHECK_PHASE_MS = 46 * 60 * 1000;
let qingMeiAutomation: any = null;

async function runQingMeiTick(): Promise<void> {
    if (!session.loginReady) return;
    const automation = getAutomation() || {};
    if (!isQingMeiAutomationEnabled(automation)) return;
    if (!qingMeiAutomation) {
        const {
            getCurrentQingMeiActivity,
            claimQingMeiDailySeed,
            purchaseQingMeiMallOffer,
            startQingMeiBrew,
            continueQingMeiBrew,
            settleQingMeiBrew,
        } = require('../services/activity-center');
        const { getServerTimeSec } = require('../utils/utils');
        qingMeiAutomation = createQingMeiAutomation({
            getActivity: getCurrentQingMeiActivity,
            claimSeed: claimQingMeiDailySeed,
            purchaseMallOffer: (kind: 'coupon' | 'diamond') => purchaseQingMeiMallOffer(kind),
            startBrew: (ingredients: Array<{ uid: string, count: number }>) => startQingMeiBrew(ingredients),
            continueBrew: continueQingMeiBrew,
            settleBrew: settleQingMeiBrew,
            getServerTimeSec,
            log,
        });
    }
    try {
        await runWithLedgerSource('琼酿换万金自动', () => qingMeiAutomation.runQingMeiAutomation({
            claimSeed: automation.qingmei_auto_claim_seed === true,
            brewSell: automation.qingmei_auto_brew_sell === true,
            buyCoupon: automation.qingmei_auto_buy_coupon === true,
            buyDiamond: automation.qingmei_auto_buy_diamond === true,
        }));
    } catch (e: any) {
        log('活动', `琼酿换万金自动任务失败: ${e.message}`, {
            module: 'activity',
            event: '琼酿换万金自动',
            result: 'error',
        });
    }
}

function stopQingMeiTimer(): void {
    workerScheduler.clear('qingmei_initial');
    workerScheduler.clear('qingmei_interval');
}

function startQingMeiTimer(): void {
    stopQingMeiTimer();
    if (!session.loginReady || !isQingMeiAutomationEnabled(getAutomation())) return;
    // 首跑 260s，避开登录后节令/旅行/宠物等首轮同步。
    workerScheduler.setTimeoutTask('qingmei_initial', 260000, () => {
        queuePeriodicCheck('qingmei', runQingMeiTick);
    });
    workerScheduler.setIntervalTask('qingmei_interval', QINGMEI_CHECK_INTERVAL_MS, () => {
        queuePeriodicCheck('qingmei', runQingMeiTick);
    }, { phaseMs: QINGMEI_CHECK_PHASE_MS });
}

function startRestaurantTimer(changed = false): void {
    const generation = session.runtimeGeneration;
    const ra = require('../services/restaurant-automation');
    ra.setRestaurantPushNotifier?.((candidates: any[]) => {
        if (Array.isArray(candidates) && candidates.length) {
            sendToMaster({ type: 'push_notify', candidates });
        }
    });
    ra.startRestaurantTimer(workerScheduler,
        () => session.loginReady && generation === session.runtimeGeneration, scheduleUnifiedNextTick, restaurantHasTime, changed);
}

// 好友互动自动化首跑延后 2.5 分钟：登录后先让农场主循环跑完一轮，
// 再进好友农场放道具，避免一上来就多个场景切换互相打断。
const CLOSE_FRIEND_FIRST_RUN_DELAY_MS = 150 * 1000;

function stopCloseFriendTimer(): void {
    workerScheduler.clear('close_friend_interval');
    workerScheduler.clear('close_friend_first_run');
    workerScheduler.clear('close_friend_after_save');
}

function runCloseFriendTick(): Promise<void> {
    if (!session.loginReady) return Promise.resolve();
    const automation = getAutomation();
    const { checkCloseFriendTick, isCloseFriendAutomationEnabled } = require('../services/close-friend-auto');
    if (!isCloseFriendAutomationEnabled(automation)) return Promise.resolve();
    return checkCloseFriendTick(automation);
}

function startCloseFriendTimer(): void {
    const { closeFriendAutoIntervalMs, isCloseFriendAutomationEnabled } = require('../services/close-friend-auto');
    stopCloseFriendTimer();
    if (!session.loginReady || !isCloseFriendAutomationEnabled(getAutomation())) return;
    const intervalMs = closeFriendAutoIntervalMs(getAutomation());
    workerScheduler.setTimeoutTask('close_friend_first_run', CLOSE_FRIEND_FIRST_RUN_DELAY_MS, () => {
        queuePeriodicCheck('close_friend', runCloseFriendTick);
    });
    workerScheduler.setIntervalTask('close_friend_interval', intervalMs, () => {
        queuePeriodicCheck('close_friend', runCloseFriendTick);
    });
}

function applyRuntimeConfig(snapshot: any, syncNow: boolean = false): number {
    const rev = Number((snapshot || {}).__revision || 0);
    if (rev > 0 && rev < appliedConfigRevision) {
        if (syncNow) syncStatus();
        return appliedConfigRevision;
    }

    const prevAuto = getAutomation();
    const prevNotificationTypes = { ...notificationTypes };
    const prevNotificationSettings = { ...notificationSettings };
    if (snapshot && snapshot.notificationTypes && typeof snapshot.notificationTypes === 'object') {
        notificationTypes = normalizeNotificationTypes(snapshot.notificationTypes);
    }
    if (snapshot && snapshot.notificationSettings && typeof snapshot.notificationSettings === 'object') {
        notificationSettings = normalizeNotificationSettings(snapshot.notificationSettings);
    }
    const notificationTypesChanged = JSON.stringify(prevNotificationTypes) !== JSON.stringify(notificationTypes);
    const notificationSettingsChanged = JSON.stringify(prevNotificationSettings) !== JSON.stringify(notificationSettings);
    const prevFertilizerBuyInterval = getFertilizerBuyCheckIntervalMinutes();
    const accountId = process.env.FARM_ACCOUNT_ID || '';
    if (typeof snapshot?.autoReloginCapable === 'boolean') {
        setAutoReloginCapable(snapshot.autoReloginCapable);
    }
    if (snapshot && snapshot.systemTimeZone !== undefined) {
        updateRuntimeConfig({ timeZone: snapshot.systemTimeZone });
    }
    if (!session.loginReady && snapshot && snapshot.systemServerUrl !== undefined) {
        updateRuntimeConfig({ serverUrl: String(snapshot.systemServerUrl || '') });
    }
    if (!session.loginReady && snapshot?.systemDeviceInfo) {
        updateRuntimeConfig({ deviceInfo: snapshot.systemDeviceInfo });
    }
    if (!session.loginReady && snapshot?.systemWxClientVersion !== undefined) {
        updateRuntimeConfig({ wxClientVersion: String(snapshot.systemWxClientVersion || '') });
    }
    if (!session.loginReady && snapshot && snapshot.systemClientVersion !== undefined) {
        updateRuntimeConfig({ clientVersion: String(snapshot.systemClientVersion || '') });
    }
    const appliedSnapshot = applyConfigSnapshot(snapshot || {}, { persist: false, accountId });
    configureEmailClaim({ hour: appliedSnapshot.emailClaimHour, accountId });
    const nextRanchAuto = getAutomation();
    // 幼崽优先顺序是数组，直接 !== 永远为真，改用值比较避免每次下发都重置调度。
    const ranchChanged = Object.keys(nextRanchAuto).some((key: string) => key.startsWith('ranch_')
        && JSON.stringify((nextRanchAuto as any)[key]) !== JSON.stringify((prevAuto as any)[key]));
    if (ranchChanged) ranchAutomation.resetSchedule();
    if (rev > appliedConfigRevision) appliedConfigRevision = rev;

    // 优先使用本次下发的间隔，避免 worker 内部 store 漂移导致回退默认值
    const prevFarmIntervalMin = CONFIG.farmCheckIntervalMin;
    const prevFarmIntervalMax = CONFIG.farmCheckIntervalMax;
    const prevFriendIntervalMin = workerConfig.friendCheckIntervalMin;
    const prevFriendIntervalMax = workerConfig.friendCheckIntervalMax;
    const incomingIntervals = (snapshot && snapshot.intervals && typeof snapshot.intervals === 'object')
        ? snapshot.intervals
        : null;
    if (incomingIntervals) {
        applyIntervalsToRuntime(incomingIntervals);
    }
    const farmIntervalChanged = CONFIG.farmCheckIntervalMin !== prevFarmIntervalMin
        || CONFIG.farmCheckIntervalMax !== prevFarmIntervalMax;
    const friendIntervalChanged = workerConfig.friendCheckIntervalMin !== prevFriendIntervalMin
        || workerConfig.friendCheckIntervalMax !== prevFriendIntervalMax;

    if (session.loginReady) {
        refreshFarmCheckLoop(200);
        refreshFriendCheckLoop(200);
        if (unifiedSchedulerRunning) {
            const nextAutoForSchedule = getAutomation();
            const farmJustEnabled = prevAuto?.farm === false && nextAutoForSchedule?.farm !== false;
            const friendJustEnabled = prevAuto?.friend === false && nextAutoForSchedule?.friend !== false;
            const helpJustEnabled = prevAuto?.friend_help === false && nextAutoForSchedule?.friend_help !== false;
            const stealJustEnabled = prevAuto?.friend_steal === false && nextAutoForSchedule?.friend_steal !== false;
            // 无关配置同步（如好友列表 GID 同步、黑名单、餐厅/牧场开关）不得重置正在倒数的巡查圆环；
            // 只有对应巡查间隔变化、开关刚开启或尚未排期时才重排该班次。
            const shouldResetFarm = farmIntervalChanged || farmJustEnabled || nextFarmRunAt <= 0;
            const shouldResetFriend = friendIntervalChanged || friendJustEnabled || helpJustEnabled || stealJustEnabled || nextFriendRunAt <= 0;
            if (shouldResetFarm || shouldResetFriend) {
                resetUnifiedSchedule({ farm: shouldResetFarm, friend: shouldResetFriend });
            }
            scheduleUnifiedNextTick();
        }

        const hasAutomationPayload = !!(snapshot && snapshot.automation && typeof snapshot.automation === 'object');
        if (hasAutomationPayload) {
            const nextAuto = getAutomation();

            // 买肥定时器只在登录后的 startFarmCheckLoop 注册，配置下发时必须按相关配置变化重建；
            // 无关配置同步不能重置正在倒数的周期，刚打开开关则立即检查一次。
            const nextFertilizerBuyInterval = getFertilizerBuyCheckIntervalMinutes();
            if (fertilizerBuyTimerConfigChanged(prevAuto, nextAuto) || prevFertilizerBuyInterval !== nextFertilizerBuyInterval) {
                startFertilizerBuyCheckTimer();
                workerScheduler.setTimeoutTask('fertilizer_buy_after_save', 800, () => {
                    if (!session.loginReady || !isFertilizerBuyTimerEnabled(getAutomation())) return;
                    queuePeriodicCheck('fertilizer_buy_check', () => checkFertilizerBuyOnce());
                });
            }

            const prevFertilizerMode = String(prevAuto && prevAuto.fertilizer ? prevAuto.fertilizer : '').toLowerCase();
            const nextFertilizerMode = String(nextAuto && nextAuto.fertilizer ? nextAuto.fertilizer : '').toLowerCase();
            const fertilizerChanged = prevFertilizerMode !== nextFertilizerMode;
            if (fertilizerChanged && (nextFertilizerMode === 'both' || nextFertilizerMode === 'organic' || nextFertilizerMode === 'smart')) {
                workerScheduler.setTimeoutTask('fertilizer_immediate_after_save', 600, async () => {
                    if (!session.loginReady) return;
                    try {
                        await runExclusiveAutomationTask('fertilizer_immediate', () => runFertilizerByConfig([], { skipNormal: true }));
                    } catch (e: any) {
                        log('施肥', `保存配置后立即施肥失败: ${e.message}`, {
                            module: 'farm',
                            event: '施肥',
                            result: 'error',
                        });
                    }
                });
            }

            // 这两个定时器注册后会立即检查，普通配置同步不能触发首跑或重置周期。
            if (require('../services/mystery-shop-auto').mysteryShopConfigChanged(prevAuto, nextAuto))
                startMysteryShopTimer();
            if (require('../services/rare-shop-auto').rareShopConfigChanged(prevAuto, nextAuto))
                startRareShopTimer();
            startCloseFriendTimer();
            startSolarTermClaimTimer();
            startQingMeiTimer();
            const restaurantChanged = Object.keys(nextAuto).some((k: string) => k.startsWith('restaurant_')
                && nextAuto[k] !== prevAuto?.[k]);
            if (restaurantChanged) startRestaurantTimer(true);
            if (!!prevAuto?.star_solar_claim !== !!nextAuto?.star_solar_claim) {
                // 刚打开就查一次：节令窗口只有几天，不该为了等一个半小时的间隔错过可领的。
                workerScheduler.setTimeoutTask('solar_term_claim_after_save', 800, () => {
                    if (!session.loginReady || !isSolarTermClaimEnabled(getAutomation())) return;
                    queuePeriodicCheck('solar_term_claim', runSolarTermClaimTick);
                });
            }
            if (require('../services/close-friend-auto').closeFriendAutoConfigChanged(prevAuto, nextAuto)) {
                // 刚保存配置就给一次立即执行的机会，避免开了开关还要等满一个间隔。
                workerScheduler.setTimeoutTask('close_friend_after_save', 800, () => {
                    if (!session.loginReady) return;
                    const { isCloseFriendAutomationEnabled } = require('../services/close-friend-auto');
                    if (!isCloseFriendAutomationEnabled(getAutomation())) return;
                    queuePeriodicCheck('close_friend', runCloseFriendTick);
                });
            }
            startTravelTimer(workerScheduler, () => session.loginReady);
            startPetCareTimer(workerScheduler, () => session.loginReady);
        }
        if (notificationTypesChanged) {
            // 商人到货可在未开启自动购买时单独开启；通知开关变化后重启神秘商人定时器以立即生效。
            startMysteryShopTimer();
        }
        if ((notificationTypesChanged || notificationSettingsChanged)
            && (notificationTypes.dailyReport || notificationTypes.activityEndReminder)) {
            // 刚开启/修改提醒后尽快检查一次，避免等到下一个整分钟或错过补发。
            workerScheduler.setTimeoutTask('routine_notices_after_save', 1500, () => {
                if (!session.loginReady) return;
                void runRoutineNoticeCheck();
            });
        }
    }

    if (syncNow) syncStatus();
    return appliedConfigRevision;
}

function formatAltReleaseReason(reason: string, stolenCount: number): string {
    switch (reason) {
        case 'main_stolen':
            return `大号已偷取 ${stolenCount} 块`;
        case 'nothing_to_steal':
            return '大号无可偷地块';
        case 'main_offline':
            return '大号离线或已断开';
        case 'main_steal_disabled':
            return '大号未开启自动偷菜';
        case 'skipped':
            return '大号当前跳过偷菜';
        case 'timeout':
            return '等待大号偷取超时';
        case 'failed':
            return '大号偷取异常';
        case 'disabled':
            return '未开启等待大号偷取';
        default:
            return '大号处理完成';
    }
}

// 接收主进程指令
onMasterMessage(async (msg: any) => {
    try {
        if (msg.type === 'start') {
            await startBot(msg.config);
        } else if (msg.type === 'stop') {
            await stopBot();
        } else if (msg.type === 'api_call') {
            handleApiCall(msg);
        } else if (msg.type === 'config_sync') {
            applyRuntimeConfig(msg.config || {}, true);
        } else if (msg.type === 'reload_config') {
            if (typeof loadConfigs === 'function') loadConfigs();
        } else if (msg.type === 'alt_harvest_release') {
            const batchKey = String(msg.batchKey || '');
            const reason = String(msg.reason || 'main_done');
            const stolenCount = Math.max(0, Number(msg.stolenCount) || 0);
            markAltHarvestReleased(batchKey, reason, stolenCount);
            log('收获', `收到大号放行通知（${formatAltReleaseReason(reason, stolenCount)}），准备立即收获`, {
                module: 'farm',
                event: '小号放行收获',
                result: reason,
                batchKey,
                stolenCount,
            });
            workerScheduler.setTimeoutTask('alt_harvest_release_check', 1500, () => {
                if (!session.loginReady) return;
                runExclusiveAutomationTask('alt_harvest_release', async () => {
                    await runWithRequestClass('farm', checkFarm);
                }, { detached: true }).catch(() => null);
            });
        } else if (msg.type === 'priority_steal_alt') {
            if (session.loginReady) {
                enqueuePriorityAltSteal(msg);
            } else {
                sendToMaster({
                    type: 'alt_steal_done',
                    altAccountId: msg.altAccountId,
                    altGid: msg.altGid,
                    batchKey: msg.batchKey,
                    landIds: Array.isArray(msg.landIds) ? msg.landIds : [],
                    stolenCount: 0,
                    result: 'main_not_ready',
                });
            }
        }
    } catch (e: any) {
        sendToMaster({
            type: 'error',
            error: {
                message: String(e?.message || e || 'Worker error'),
                code: e?.code,
                errorMessage: e?.errorMessage ?? e?.error_message,
                name: String(e?.name || 'Error'),
            },
        });
    }
});

async function startBot(config: any): Promise<void> {
    if (session.isRunning) return;
    session.beginStart();

    const { code, platform, autoReloginCapable, systemTimeZone, systemServerUrl, systemClientVersion, systemWxClientVersion, systemDeviceInfo } = config;

    if (systemTimeZone !== undefined) updateRuntimeConfig({ timeZone: systemTimeZone });
    if (systemServerUrl !== undefined) updateRuntimeConfig({ serverUrl: String(systemServerUrl || '') });
    if (systemDeviceInfo) updateRuntimeConfig({ deviceInfo: systemDeviceInfo });
    if (systemWxClientVersion !== undefined) updateRuntimeConfig({ wxClientVersion: String(systemWxClientVersion || '') });
    if (systemClientVersion !== undefined) updateRuntimeConfig({ clientVersion: String(systemClientVersion || '') });
    CONFIG.platform = platform || 'qq';
    if (typeof autoReloginCapable === 'boolean') {
        setAutoReloginCapable(autoReloginCapable);
    } else {
        setAutoReloginCapable(CONFIG.platform === 'qq' ? false : undefined);
    }
    // 注意：间隔配置由 applyIntervalsToRuntime 统一处理，不要在这里覆盖

    await loadProto();

    log('系统', '正在连接服务器...');

    // 加载保存的配置
    applyRuntimeConfig(getConfigSnapshot(), false);

    initStatusBar();
    setStatusPlatform(CONFIG.platform);

    if (onWsError) {
        networkEvents.off('ws_error', onWsError);
        onWsError = null;
    }
    onWsError = (payload: any) => {
        if ((Number(payload?.code) || 0) !== 400) return;
        const now = Date.now();
        if (now - wsErrorHandledAt < 4000) return;
        wsErrorHandledAt = now;
        log('系统', '连接被拒绝，可能需要更新 Code');
        sendToMaster({
            type: 'ws_error',
            code: 400,
            message: payload?.message || '',
        });
        if (session.isRunning) {
            handleTerminalDisconnect({
                source: 'ws_error',
                code: 400,
                reason: payload?.message || '连接被拒绝',
                phase: 'connecting',
            });
        }
    };
    networkEvents.on('ws_error', onWsError);

    if (onDisconnected) {
        networkEvents.off('disconnected', onDisconnected);
    }
    onDisconnected = (payload: any) => {
        handleTerminalDisconnect(payload);
    };
    networkEvents.on('disconnected', onDisconnected);
    networkEvents.on('kickout', onKickout);

    const generation = session.runtimeGeneration;
    const canContinueLogin = (): boolean => session.isRunning && !session.shutdownStarted && generation === session.runtimeGeneration;
    const onLoginSuccess = async (): Promise<void> => {
        if (!canContinueLogin() || session.loginReady) return;
        session.markLoginReady();
        // 每次登录都重新排队一次集市检查：轮次状态属于本次会话，不能沿用上次连接的判断。
        ranchAutomation.resetSchedule();
        if (onSellGain) {
            networkEvents.off('sell', onSellGain);
        }
        onSellGain = (deltaGold: any) => {
            const delta = Number(deltaGold || 0);
            if (!Number.isFinite(delta) || delta <= 0) return;
            recordOperation('sell', 1);
        };
        networkEvents.on('sell', onSellGain);

        if (onFarmHarvested) {
            networkEvents.off('farmHarvested', onFarmHarvested);
        }
        onFarmHarvested = async () => {
            if (harvestSellRunning) return;
            if (!getAutomation().sell) return;
            harvestSellRunning = true;
            try {
                await runExclusiveAutomationTask('harvest_sell', sellAllFruits);
            } catch (e: any) {
                log('仓库', `收获后自动出售失败: ${e.message}`, { module: 'warehouse', event: '收获后出售', result: 'error' });
            } finally {
                harvestSellRunning = false;
            }
        };
        networkEvents.on('farmHarvested', onFarmHarvested);

        networkEvents.off('ranchMarketStockReady', wakeRanchMarketExchange);
        networkEvents.on('ranchMarketStockReady', wakeRanchMarketExchange);
        networkEvents.off('ranchMarketVisitChanged', onRanchMarketVisitChanged);
        networkEvents.on('ranchMarketVisitChanged', onRanchMarketVisitChanged);
        networkEvents.off('ranchBookReward', onRanchBookReward);
        networkEvents.on('ranchBookReward', onRanchBookReward);
        networkEvents.off('ranchFacilitiesChanged', onRanchFacilitiesChanged);
        networkEvents.on('ranchFacilitiesChanged', onRanchFacilitiesChanged);

        if (onDogSkillGiftPending) {
            networkEvents.off('dogSkillGiftPending', onDogSkillGiftPending);
        }
        onDogSkillGiftPending = (count: any) => {
            const pendingCount = Math.max(0, toNum(count));
            if (pendingCount <= 0 || !session.loginReady) return;
            runExclusiveAutomationTask('dog_skill_gifts', () => checkAndClaimDogSkillGifts(pendingCount)).catch(() => null);
        };
        networkEvents.on('dogSkillGiftPending', onDogSkillGiftPending);

        try {
            await runExclusiveAutomationTask('activity_windows_refresh', refreshActivityWindows);
        } catch (e: any) {
            logWarn('仓库', `活动时间初始化失败: ${e?.message || e}`);
        }
        if (!canContinueLogin()) return;

        // 登录后只拉一次背包，同时初始化点券（1002）和金豆豆（1005）
        let loginBagLoaded = false;
        try {
            const bagReply = await runExclusiveAutomationTask('login_bag_init', getBag);
            const items = getBagItems(bagReply);
            let coupon = 0;
            let goldBean = 0;
            for (const it of (items || [])) {
                const id = toNum(it && it.id);
                if (id === 1002) {
                    coupon = toNum(it.count);
                } else if (id === 1005) {
                    goldBean = toNum(it.count);
                }
            }
            const state = getUserState();
            state.coupon = Math.max(0, coupon);
            state.goldBean = Math.max(0, goldBean);
            loginBagLoaded = true;
        } catch {
            // ignore
        }
        // 登录成功后，以当前金币/经验/点券作为统计基线，并清空会话增量
        const latest = getUserState();
        const accountId = process.env.FARM_ACCOUNT_ID || '';
        initStatsWithPersistence(accountId, Number(latest.gold || 0), Number(latest.exp || 0), Number(latest.coupon || 0));
        hydrateTravelFeatureLockState({ accountId, gid: latest.gid });
        resetSessionGains();
        // 货币流水：用登录时的权威余额校准。与上次运行保存的余额不同的部分记为「登录校准」，
        // 即离线期间（例如手机上操作）的变化；背包拉取失败时点券/金豆不可信，留给后续推送校准。
        if (accountId) {
            observeLedgerBalance(accountId, 'gold', Number(latest.gold || 0), ATTRIBUTION_LOGIN_SYNC);
            if (loginBagLoaded) {
                observeLedgerBalance(accountId, 'coupon', Number(latest.coupon || 0), ATTRIBUTION_LOGIN_SYNC);
                observeLedgerBalance(accountId, 'goldBean', Number(latest.goldBean || 0), ATTRIBUTION_LOGIN_SYNC);
            }
        }

        // 登录成功后启动各模块
        await runExclusiveAutomationTask('invite_codes', processInviteCodes);
        if (!canContinueLogin()) return;
        if (getAutomation().fertilizer_gift) {
            await runExclusiveAutomationTask('fertilizer_gifts_login', openFertilizerGiftPacksSilently).catch(() => 0);
            if (!canContinueLogin()) return;
        }

        if (!canContinueLogin()) return;
        // 立即发送一次状态，再串行跑启动序列（不阻塞状态上报）
        syncStatus();
        await runExclusiveAutomationTask('startup_sequence', () => runStartupSequence(canContinueLogin));
    };

    connect(code, onLoginSuccess);

    // 启动定时状态同步
    workerScheduler.setIntervalTask('status_sync', 3000, syncStatus, { preventOverlap: true });
}

function detachRuntimeListeners(): void {
    networkEvents.off('kickout', onKickout);
    if (onDisconnected) {
        networkEvents.off('disconnected', onDisconnected);
        onDisconnected = null;
    }
    if (onWsError) {
        networkEvents.off('ws_error', onWsError);
        onWsError = null;
    }
    if (onSellGain) {
        networkEvents.off('sell', onSellGain);
        onSellGain = null;
    }
    if (onFarmHarvested) {
        networkEvents.off('farmHarvested', onFarmHarvested);
        onFarmHarvested = null;
    }
    networkEvents.off('ranchMarketStockReady', wakeRanchMarketExchange);
    networkEvents.off('ranchMarketVisitChanged', onRanchMarketVisitChanged);
    networkEvents.off('ranchBookReward', onRanchBookReward);
    networkEvents.off('ranchFacilitiesChanged', onRanchFacilitiesChanged);
    if (onDogSkillGiftPending) {
        networkEvents.off('dogSkillGiftPending', onDogSkillGiftPending);
        onDogSkillGiftPending = null;
    }
}

function quiesceBot(reason: string): void {
    session.quiesce();
    stopUnifiedScheduler();
    stopFarmCheckLoop();
    stopFriendCheckLoop();
    stopDailyRoutineTimer();
    cleanupTaskSystem();
    workerScheduler.clearAll();
    detachRuntimeListeners();
    cleanup(reason);
    syncStatus(true);
}

async function stopBot(): Promise<void> {
    if (!session.shutdownStarted) {
        saveStats();
        quiesceBot('主动停止');
    }
    exitWorker(0);
}

function handleTerminalDisconnect(payload: any): void {
    if (session.shutdownStarted) return;
    const source = String(payload?.source || 'ws_close');
    const code = Number(payload?.code) || 0;
    const reason = String(payload?.reason || '连接已断开');
    const phase = String(payload?.phase || 'unknown');
    log('系统', `连接已断开，不再使用旧 Code 重连 (source=${source}, code=${code}, phase=${phase})`, {
        source, disconnectCode: code, reason, phase, diagnostics: payload?.diagnostics || null,
    });
    saveStats();
    quiesceBot(`连接断开: ${source}`);
    sendToMaster({
        type: 'account_disconnected',
        source,
        code,
        reason,
        phase,
        connectionId: Number(payload?.connectionId) || 0,
        diagnostics: payload?.diagnostics || null,
        at: Number(payload?.at) || Date.now(),
    });
    setTimeout(exitWorker, 300, 0);
}

function onKickout(payload: any): void {
    if (session.shutdownStarted) return;
    const reason = payload && payload.reason ? payload.reason : '未知';
    const reasonCode = Number(payload?.reasonCode) || 0;
    const diagnostics = payload?.diagnostics || null;
    log('系统', `检测到踢下线，准备自动停止账号。原因: ${reason} (${reasonCode})`, { reasonCode, diagnostics });
    saveStats();
    quiesceBot(`踢下线: ${reason}`);
    sendToMaster({ type: 'account_kicked', reason, reasonCode, diagnostics });
    setTimeout(exitWorker, 300, 0);
}

// 处理来自 Admin 面板的直接调用请求，具体路由由 WorkerApiDispatcher 管理。
const workerApiDispatcher = new (require('./worker-api').WorkerApiDispatcher)({
    isReady: () => session.isApiReady(),
    isGatewayHealthy: () => isGatewayHealthyForBusiness(getGatewayLoad()),
    applyRuntimeConfig,
    getAutomation,
    runExclusiveAutomationTask,
    sendToMaster,
    getDailyGiftOverview,
    getSchedulerRegistrySnapshot,
    services: {
        getLandsDetail, getFriendsList, getFriendsListCacheOnly, getFriendLandsDetail,
        getInteractRecords, doFriendOperation, deleteFriend, getAvailableSeeds, purchaseSeed,
        autoBuyFertilizer, checkAndBuyFertilizerBoth, runFarmOperation, fertilizeOwnLand,
        getDailyGiftOverview,
    },
});

async function handleApiCall(msg: any): Promise<void> {
    await workerApiDispatcher.handle(msg);
}

async function getDailyGiftOverview(propagateErrors: boolean = false): Promise<any> {
    const auto = getAutomation() || {};
    const task = getTaskDailyStateLikeApp
        ? await getTaskDailyStateLikeApp(propagateErrors)
        : (getTaskClaimDailyState ? getTaskClaimDailyState() : { doneToday: false, lastClaimAt: 0 });
    const growthTask = getGrowthTaskStateLikeApp
        ? await getGrowthTaskStateLikeApp(propagateErrors)
        : { doneToday: false, completedCount: 0, totalCount: 0, tasks: [] };
    const email = getEmailDailyState ? getEmailDailyState() : { doneToday: false, lastCheckAt: 0 };
    const free = getFreeGiftDailyState ? getFreeGiftDailyState() : { doneToday: false, lastClaimAt: 0 };
    const share = getShareDailyState ? getShareDailyState() : { doneToday: false, lastClaimAt: 0 };
    const vip = getVipDailyState ? getVipDailyState() : { doneToday: false, lastClaimAt: 0 };
    const month = getMonthCardDailyState ? getMonthCardDailyState() : { doneToday: false, lastClaimAt: 0 };

    return {
        date: getSystemDateKey(),
        timeZone: CONFIG.timeZone,
        growth: {
            key: 'growth_task',
            label: '成长任务',
            doneToday: !!growthTask.doneToday,
            completedCount: Number(growthTask.completedCount || 0),
            totalCount: Number(growthTask.totalCount || 0),
            currentTask: growthTask.currentTask || null,
            tasks: Array.isArray(growthTask.tasks) ? growthTask.tasks : [],
        },
        ranch: (() => {
            const rewardOn = auto.ranch_enabled === true && auto.ranch_reward_enabled === true;
            return require('../services/ranch/daily').getOverview(
                rewardOn && !!auto.ranch_task, rewardOn && !!auto.ranch_share, rewardOn && !!auto.ranch_daily_benefit);
        })(),
        gifts: [
            {
                key: 'task_claim',
                label: '每日任务',
                enabled: !!auto.task,
                doneToday: !!task.doneToday,
                lastAt: Number(task.lastClaimAt || 0),
                completedCount: Number(task.completedCount || 0),
                totalCount: Number(task.totalCount || 3),
            },
            // 以下功能默认启用，enabled 固定为 true
            {
                key: 'email_rewards',
                label: '邮箱奖励',
                enabled: true,
                doneToday: email.doneToday,
                lastAt: email.lastCheckAt,
                nextAt: email.nextCheckAt,
                scheduledHour: email.scheduledHour,
                result: email.result,
                lastError: email.lastError,
            },
            { key: 'mall_free_gifts', label: '商城免费礼包', enabled: true, doneToday: !!free.doneToday, lastAt: Number(free.lastClaimAt || 0) },
            {
                key: 'daily_share',
                label: '分享礼包',
                enabled: true,
                mode: 'auto_claim',
                doneToday: !!share.doneToday,
                checkedToday: !!share.checkedToday,
                checkStatus: String(share.checkStatus || 'unchecked'),
                canShare: typeof share.canShare === 'boolean' ? share.canShare : null,
                lastAt: Number(share.lastClaimAt || share.lastCheckAt || 0),
            },
            {
                key: 'vip_daily_gift',
                label: '会员礼包',
                enabled: true,
                doneToday: !!vip.doneToday,
                lastAt: Math.max(Number(vip.lastClaimAt || 0), Number(vip.lastCheckAt || 0)),
                isVip: typeof vip.isVip === 'boolean' ? vip.isVip : null,
                hasGift: typeof vip.hasGift === 'boolean' ? vip.hasGift : null,
                canClaim: typeof vip.canClaim === 'boolean' ? vip.canClaim : null,
                result: vip.result || '',
                lastError: vip.lastError || '',
            },
            {
                key: 'month_card_gift',
                label: '月卡礼包',
                enabled: true,
                doneToday: !!month.doneToday,
                lastAt: Number(month.lastClaimAt || month.lastCheckAt || 0),
                hasCard: Object.hasOwn(month, 'hasCard') ? !!month.hasCard : undefined,
                hasClaimable: Object.hasOwn(month, 'hasClaimable') ? !!month.hasClaimable : undefined,
                result: month.result || '',
            },
        ],
    };
}

function syncStatus(force: boolean = false): void {
    if (!process.send && !parentPort) return;

    const userState = getUserState();
    const ws = getWs();
    const connected = !!(session.loginReady && ws && ws.readyState === 1);

    let expProgress: any = null;
    const level = (userState.level ?? statusData.level ?? 0);
    const exp = (userState.exp ?? statusData.exp ?? 0);

    if (level > 0 && exp >= 0) {
        expProgress = getLevelExpProgress(level, exp);
    }

    const limits = require('../services/friend').getOperationLimits();
    const fullStats = require('../services/stats').getStats(statusData, userState, connected, limits);
    fullStats.connection.gatewayBackoff = connected && !isGatewayHealthyForBusiness(getGatewayLoad());
    const nowMs = Date.now();
    const farmRemainMs = farmTaskRunning ? 0 : Math.max(0, Number(nextFarmRunAt || 0) - nowMs);
    const friendRemainMs = friendTaskRunning ? 0 : Math.max(0, Number(nextFriendRunAt || 0) - nowMs);
    const farmRemainSec = Math.max(0, Math.ceil(farmRemainMs / 1000));
    const friendRemainSec = Math.max(0, Math.ceil(friendRemainMs / 1000));
    const farmTotalMs = nextFarmTotalMs > 0 ? Math.max(farmRemainMs, nextFarmTotalMs) : Math.max(1000, farmRemainMs);
    const friendTotalMs = nextFriendTotalMs > 0 ? Math.max(friendRemainMs, nextFriendTotalMs) : Math.max(1000, friendRemainMs);
    const farmTotalSec = Math.max(1, Math.ceil(farmTotalMs / 1000));
    const friendTotalSec = Math.max(1, Math.ceil(friendTotalMs / 1000));
    const visitStrategy = require('../services/friend/visit-strategy');
    const friendQuiet = !!visitStrategy.inFriendQuietHours();
    const farmQuiet = !!visitStrategy.inFarmQuietHours();
    const auto = getAutomation();
    // 偷菜、帮助关掉以后好友班次仍然在跑（放虫放草、密友互动还挂在同一轮），
    // 但首页不该继续给一个「马上要检查」的倒计时——那会让人以为关掉的开关没生效。
    // 关闭态统一用 -1 下发，前端据此显示「已关闭」，也不再让计时器往前走。
    const friendOff = auto.friend === false;
    const helpOff = friendOff || auto.friend_help === false;
    const stealOff = friendOff || auto.friend_steal === false;
    fullStats.nextChecks = {
        farmRemainSec,
        farmRemainMs,
        farmTotalSec,
        farmTotalMs,
        farmNextRunAt: farmTaskRunning ? 0 : Number(nextFarmRunAt || 0),
        helpRemainSec: helpOff ? -1 : friendRemainSec,
        helpRemainMs: helpOff ? -1 : friendRemainMs,
        helpTotalSec: helpOff ? 0 : friendTotalSec,
        helpTotalMs: helpOff ? 0 : friendTotalMs,
        stealRemainSec: stealOff ? -1 : friendRemainSec,
        stealRemainMs: stealOff ? -1 : friendRemainMs,
        stealTotalSec: stealOff ? 0 : friendTotalSec,
        stealTotalMs: stealOff ? 0 : friendTotalMs,
        friendRemainSec,
        friendRemainMs,
        friendTotalSec,
        friendTotalMs,
        friendNextRunAt: friendTaskRunning ? 0 : Number(nextFriendRunAt || 0),
        farmQuiet,
        friendQuiet,
        helpQuiet: helpOff ? false : friendQuiet,
        stealQuiet: stealOff ? false : friendQuiet,
        helpDisabled: helpOff,
        stealDisabled: stealOff,
    };

    fullStats.automation = auto;
    fullStats.preferredSeed = getPreferredSeed();
    fullStats.levelProgress = expProgress;
    const levelForecastService = require('../services/level-forecast');
    fullStats.levelForecast = levelForecastService.getLevelForecast(
        userState, expProgress, fullStats, fullStats.automation, farmQuiet,
    );
    fullStats.farmRate = levelForecastService.getTheoreticalFarmRate(userState);
    fullStats.configRevision = appliedConfigRevision;
    const hash = JSON.stringify(fullStats);
    const now = Date.now();
    if (force || hash !== lastStatusHash || now - lastStatusSentAt > 8000) {
        lastStatusHash = hash;
        lastStatusSentAt = now;
        sendToMaster({ type: 'status_sync', data: fullStats });
    }
}
