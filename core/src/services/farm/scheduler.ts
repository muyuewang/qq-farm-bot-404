export {};
/**
 * 农场循环调度 - 循环管理、可变状态
 */

const { parentPort } = require('node:worker_threads');
const { CONFIG } = require('../../config/config');
const { getPlantById, getItemById, getFruitName, getPlantByFruitId } = require('../../config/gameConfig');
const { isAutomationOn, getAutomation, getFertilizerBuyOrganicCount, getFertilizerBuyOrganicThresholdHours, getFertilizerBuyNormalCount, getFertilizerBuyNormalThresholdHours, getFertilizerBuyCheckIntervalMinutes, getAltBindMainAccountId, isAltWaitStealEnabled, getAltWaitStealTimeoutMinutes } = require('../../models/store');
const { buildAltHarvestBatchKey, evaluateAltHarvestDeferral, clearAltHarvestWait } = require('./alt-harvest-wait');
const { getUserState, networkEvents } = require('../../utils/network');
const { toNum, log, logWarn, randomDelay } = require('../../utils/utils');
const { runWithRequestClass } = require('../../utils/request-context');
const { createScheduler } = require('../scheduler');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { recordOperation } = require('../stats');
const farmLedger = require('../operation-ledger');

/** 从 HarvestReply.items 汇总本次入包的果实（只取果实类物品 id，名字按果实配置）。 */
function harvestFruitGains(reply: any): Array<{ id: number; name: string; count: number }> {
    const items: any[] = Array.isArray(reply?.items) ? reply.items : [];
    const merged = new Map<number, { id: number; name: string; count: number }>();
    for (const item of items) {
        const id = toNum(item?.id);
        const count = toNum(item?.count);
        if (!(id > 0) || !(count > 0)) continue;
        const info = getItemById(id);
        // 果实：type 6（果实）/ 17（变异果实，名字自带前缀）；其它（经验、种子等）不算果实收益
        const type = Number(info?.type) || 0;
        if (type !== 6 && type !== 17 && !getPlantByFruitId(id)) continue;
        const row = merged.get(id) || { id, name: String(info?.name || '') || getFruitName(id), count: 0 };
        row.count += count;
        merged.set(id, row);
    }
    return Array.from(merged.values());
}
const { getAllLands, harvest, farming, unlockLand, upgradeLand } = require('./api');
const {
    analyzeLands,
    getCleanableFarmSocialEventItemIds,
    getNormalFertilizerTargetsFromLands,
    resolveRemovableHarvestedLands,
    getLandTypeByLevel,
    normalizeFertilizerLandTypes,
    filterLandIdsByTypes,
    ALL_FERTILIZER_LAND_TYPES,
} = require('./land-analysis');
const { autoPlantEmptyLands, getRemainingPlantDelayMs, runFertilizerByConfig } = require('./planting');
const { isRipeningOnlyMode, runRipeningFertilizer } = require('./ripening');
const { checkAndBuyFertilizerBoth } = require('../mall');
// 延迟加载以打破循环依赖: visit-strategy → farm/index → scheduler → visit-strategy
function inFarmQuietHours() {
    return require('../friend/visit-strategy').inFarmQuietHours();
}

// ============ 内部状态 ============
let isCheckingFarm: boolean = false;
let isFirstFarmCheck: boolean = true;
let farmLoopRunning: boolean = false;
let externalSchedulerMode: boolean = false;
let farmLoopGeneration = 0;
let automaticPlantPacing: any = { lastPlantAt: null, defer: true };
const farmScheduler = createScheduler('farm');
let lastPushTime: number = 0;

// ============ 自动清理自家农场互动道具 / 点燃烟花 ============
/** 独立自动清理互动道具的巡检间隔：即使关闭「自动种植收获」也可按周期检查。 */
const AUTO_CLEAN_INTERACTION_ITEMS_INTERVAL_MS = 10 * 60_000;

function isAutoCleanInteractionItemsEnabled(): boolean {
    return isAutomationOn('farm_auto_clean_interaction_items');
}

function isAutoIgniteFireworksEnabled(): boolean {
    return isAutomationOn('farm_auto_ignite_fireworks');
}

function isAnyAutoPlacementCleanupEnabled(): boolean {
    return isAutoCleanInteractionItemsEnabled() || isAutoIgniteFireworksEnabled();
}

function scheduleAutoCleanInteractionItems(delayMs: number): void {
    if (!farmLoopRunning || !isAnyAutoPlacementCleanupEnabled()) return;
    farmScheduler.setTimeoutTask('farm_auto_clean_interaction_items', Math.max(0, delayMs), async () => {
        if (!farmLoopRunning || !isAnyAutoPlacementCleanupEnabled()) return;
        await runExclusiveAutomationTask('farm_auto_clean_interaction_items', async () => {
            await runWithRequestClass('farm', checkAutoCleanInteractionItemsOnce);
        }, { detached: true });
    });
}

function syncAutoCleanInteractionItemsTimer(): void {
    if (!farmLoopRunning || !isAnyAutoPlacementCleanupEnabled()) {
        farmScheduler.clear('farm_auto_clean_interaction_items_interval');
        farmScheduler.clear('farm_auto_clean_interaction_items');
        return;
    }
    if (farmScheduler.has('farm_auto_clean_interaction_items_interval')) return;
    farmScheduler.setIntervalTask('farm_auto_clean_interaction_items_interval', AUTO_CLEAN_INTERACTION_ITEMS_INTERVAL_MS, () => {
        scheduleAutoCleanInteractionItems(0);
    });
    scheduleAutoCleanInteractionItems(20_000);
}

/**
 * 独立清理自家农场场上生效中的互动道具与烟花（不消耗背包库存）：
 * - farm_auto_clean_interaction_items：青蛙/小兔子/发疯大葱 + 地块互动道具（黄金虫/足球/乌云）；
 * - farm_auto_ignite_fireworks：仅点燃场上生效中的烟花（6001/6002）。
 */
async function checkAutoCleanInteractionItemsOnce(): Promise<boolean> {
    if (!isAnyAutoPlacementCleanupEnabled() || inFarmQuietHours()) return false;
    const gid = toNum(getUserState().gid);
    if (gid <= 0) return false;
    let landsReply: any;
    try {
        landsReply = await getAllLands();
    } catch (e: any) {
        logWarn('农场', `自动清理互动道具读取土地失败: ${e.message}`, {
            module: 'farm', event: '自动清理互动道具', result: 'error',
        });
        return false;
    }
    const lands = Array.isArray(landsReply?.lands) ? landsReply.lands : [];
    if (lands.length === 0) return false;
    const status = analyzeLands(lands, false, gid);
    const cleanItems = isAutoCleanInteractionItemsEnabled();
    const igniteFireworks = isAutoIgniteFireworksEnabled();
    const normalSocialIds: number[] = cleanItems ? getCleanableFarmSocialEventItemIds(landsReply, { includeFireworks: false }) : [];
    const fireworkIds: number[] = igniteFireworks ? getCleanableFarmSocialEventItemIds(landsReply, { onlyFireworks: true }) : [];
    const socialEventItemIds = [...new Set([...normalSocialIds, ...fireworkIds])];
    let farmingLandIds: number[] = cleanItems ? [...new Set<number>(status.needInteractionCleanup)] : [];
    if (socialEventItemIds.length === 0 && farmingLandIds.length === 0) return false;
    if (farmingLandIds.length === 0 && socialEventItemIds.length > 0) {
        const fallbackLandId = status.growing[0] || status.harvestable[0] || status.dead[0] || 0;
        if (fallbackLandId > 0) farmingLandIds = [fallbackLandId];
        else return false;
    }
    try {
        await farming(farmingLandIds, socialEventItemIds);
        const parts: string[] = [];
        if (cleanItems && status.needInteractionCleanup.length) parts.push(`地块道具${status.needInteractionCleanup.length}`);
        if (normalSocialIds.length) parts.push(`互动道具${normalSocialIds.length}`);
        if (fireworkIds.length) parts.push(`点燃烟花${fireworkIds.length}`);
        log('农场', `自动清理场上道具完成：${parts.join('/') || '已处理'}`, {
            module: 'farm', event: '自动清理互动道具', result: 'ok', socialEventItemIds, landIds: farmingLandIds,
        });
        recordOperation('farming', farmingLandIds.length);
        return true;
    } catch (e: any) {
        logWarn('农场', `自动清理互动道具失败: ${e.message}`, {
            module: 'farm', event: '自动清理互动道具', result: 'error',
        });
        return false;
    }
}

// ============ 农场循环 ============

function canContinueFarm(generation: number): boolean {
    return generation === farmLoopGeneration
        && !!getUserState().gid && isAutomationOn('farm') && !inFarmQuietHours();
}

function schedulePlantContinuation(generation: number, pacing: any, delayMs?: number): void {
    if (!farmLoopRunning || !canContinueFarm(generation) || pacing !== automaticPlantPacing || !pacing.deferred) return;
    farmScheduler.setTimeoutTask('farm_plant_continue', delayMs ?? getRemainingPlantDelayMs(pacing), async () => {
        // 计时器会继承创建时的异步上下文，必须独立入队，不能当作旧锁的重入。
        await runExclusiveAutomationTask('farm_plant_continue', async () => {
            if (!farmLoopRunning || !canContinueFarm(generation) || pacing !== automaticPlantPacing) return;
            await checkFarm();
        }, { detached: true });
    });
}

async function checkFarm(): Promise<boolean> {
    const state = getUserState();
    if (isCheckingFarm || !state.gid || !isAutomationOn('farm')) return false;
    if (inFarmQuietHours()) return false;
    const generation = farmLoopGeneration;
    const pacing = automaticPlantPacing;
    farmScheduler.clear('farm_plant_continue');
    pacing.deferred = false;
    isCheckingFarm = true;

    try {
        // 复用手动操作逻辑
        const result = await runFarmOperation('all', null, false, { generation, pacing });
        isFirstFarmCheck = false;
        return !!(result && result.hadWork);
    } catch (err: any) {
        logWarn('巡田', `检查失败: ${err.message}`);
        return false;
    } finally {
        isCheckingFarm = false;
        schedulePlantContinuation(generation, pacing);
    }
}

async function runMultiSeasonFertilizer(growingLandIds: any[], propagateErrors: boolean = false): Promise<void> {
    if (!isAutomationOn('fertilizer_multi_season')) return;
    // 不施肥与只临熟催熟模式都不在多季补肥阶段动化肥。
    const mode = getAutomation().fertilizer;
    if (mode === 'none' || isRipeningOnlyMode(mode)) return;
    const multiSeasonTargets: number[] = [...new Set(
        (Array.isArray(growingLandIds) ? growingLandIds : []).map((v: any) => toNum(v)).filter(Boolean),
    )];
    if (multiSeasonTargets.length === 0) return;

    log('施肥', `检测到多季作物进入后续季，准备执行多季补肥，目标地块 ${multiSeasonTargets.length} 块`, {
        module: 'farm',
        event: '多季节施肥',
        result: 'trigger',
        count: multiSeasonTargets.length,
        landIds: multiSeasonTargets,
    });
    try {
        await runFertilizerByConfig(multiSeasonTargets, { reason: 'multi_season', propagateErrors });
    } catch (e: any) {
        logWarn('施肥', `多季补肥执行失败: ${e.message}`, {
            module: 'farm',
            event: '多季节施肥',
            result: 'error',
        });
        if (propagateErrors) throw e;
    }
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

function autoHarvestLandIds(status: any): number[] {
    if (getAutomation().farm_harvest_tiangong !== false) return status.harvestable;
    const tiangongLandIds = new Set(status.harvestableInfo
        .filter((info: any) => Number(getItemById(getPlantById(info.plantId)?.seed_id)?.rarity) === 4)
        .map((info: any) => info.landId));
    return status.harvestable.filter((id: number) => !tiangongLandIds.has(id));
}

/**
 * 小号绑定大号自动收获延后拦截：仅用于自动巡田与施肥后跟随收获，绝不拦截手动 harvest。
 */
function applyAltHarvestDeferral(harvestable: number[], harvestableInfo: any[] = []): number[] {
    if (!Array.isArray(harvestable) || harvestable.length === 0) return [];
    const enabled = typeof isAltWaitStealEnabled === 'function' ? isAltWaitStealEnabled() : false;
    const mainAccountId = typeof getAltBindMainAccountId === 'function' ? getAltBindMainAccountId() : '';
    const timeoutMinutes = typeof getAltWaitStealTimeoutMinutes === 'function' ? getAltWaitStealTimeoutMinutes() : 15;
    const batchKey = buildAltHarvestBatchKey(harvestableInfo, harvestable);
    const decision = evaluateAltHarvestDeferral({
        landIds: harvestable,
        batchKey,
        enabled,
        mainAccountId,
        timeoutMinutes,
    });
    if (decision.action === 'harvest') {
        return harvestable;
    }
    if (decision.shouldNotifyMaster) {
        const state = getUserState();
        sendToMaster({
            type: 'alt_harvest_ready',
            altGid: toNum(state.gid),
            altName: String(state.name || ''),
            landIds: [...harvestable],
            batchKey: decision.batchKey,
            timeoutMinutes,
        });
    }
    if (decision.shouldLog) {
        log('收获', `小号成熟，已通知大号直接偷取（${harvestable.length} 块地；大号未启动时最多等 ${timeoutMinutes} 分钟后自动收获）`, {
            module: 'farm',
            event: '小号等待偷取',
            result: 'wait',
            count: harvestable.length,
            landIds: [...harvestable],
            batchKey: decision.batchKey,
            timeoutMinutes,
        });
    }
    const delayMs = Math.max(1000, decision.remainingMs + 500);
    farmScheduler.setTimeoutTask('alt_harvest_wait_timeout', delayMs, () => {
        runExclusiveAutomationTask('alt_harvest_wait_timeout', async () => {
            await runWithRequestClass('farm', checkFarm);
        }, { detached: true }).catch(() => null);
    });
    return [];
}

/**
 * smart 有机肥可能让作物在本轮成熟。施肥后只重查并收获一次，避免形成请求循环。
 * 跟随收获也会走多季补肥：这批作物进入下一季后，主循环里的补肥已经跑完了。
 */
async function harvestMatureOwnLandsOnce(actions: string[], propagateErrors: boolean = false): Promise<number> {
    let latest: any;
    try {
        latest = await getAllLands();
    } catch (e: any) {
        logWarn('收获', `施肥后刷新土地失败: ${e.message}`);
        if (propagateErrors) throw e;
        return 0;
    }

    const lands = Array.isArray(latest && latest.lands) ? latest.lands : [];
    if (lands.length === 0) return 0;

    const ownGid = toNum(getUserState().gid);
    const analysis = analyzeLands(lands, false, ownGid);
    const harvestable = applyAltHarvestDeferral(autoHarvestLandIds(analysis), analysis.harvestableInfo);
    if (harvestable.length === 0) return 0;

    try {
        const harvestReply = await harvest(harvestable);
        clearAltHarvestWait(harvestable);
        farmScheduler.clear('alt_harvest_wait_timeout');
        actions.push(`施肥后收获${harvestable.length}`);
        recordOperation('harvest', harvestable.length);
                farmLedger.recordHarvest({
                    harvestCount: harvestable.length,
            harvestInfo: analysis.harvestableInfo
                .filter((info: any) => harvestable.includes(toNum(info.landId)))
                .map((info: any) => ({ landId: toNum(info.landId), plantId: toNum(info.plantId), name: info.name, exp: toNum(info.exp), ...(toNum(info.fruitNum) > 0 ? { fruitNum: toNum(info.fruitNum) } : {}) })),
            fruitGains: harvestFruitGains(harvestReply),
                });
        networkEvents.emit('farmHarvested', {
            count: harvestable.length,
            landIds: [...harvestable],
            opType: 'fertilizer_followup',
        });
        log('收获', `施肥后立即收获 ${harvestable.length} 块土地`, {
            module: 'farm',
            event: '施肥后收获作物',
            result: 'ok',
            count: harvestable.length,
            landIds: [...harvestable],
        });
        const classified = await resolveRemovableHarvestedLands(harvestable, harvestReply);
        await runMultiSeasonFertilizer(classified.growing, propagateErrors);
        return harvestable.length;
    } catch (e: any) {
        logWarn('收获', `施肥后立即收获失败: ${e.message}`, {
            module: 'farm',
            event: '施肥后收获作物',
            result: 'error',
        });
        if (propagateErrors) throw e;
        return 0;
    }
}

/**
 * 手动/自动执行农场操作
 * @param opType - 'all', 'harvest', 'clear', 'plant', 'upgrade'
 */
async function runFarmOperation(
    opType: string,
    targetLandIdInput: unknown = null,
    propagateErrors: boolean = false,
    automatic?: { generation: number; pacing: any },
): Promise<{ hadWork: boolean; actions: string[] }> {
    const landsReply = await getAllLands();
    if (automatic && !canContinueFarm(automatic.generation)) return { hadWork: false, actions: [] };
    if (!landsReply.lands || landsReply.lands.length === 0) {
        if (opType !== 'all') {
            log('农场', '没有土地数据');
        }
        return { hadWork: false, actions: [] };
    }

    const lands = landsReply.lands;
    // 本轮刚读的地块快照，供补肥与催熟复用；任何写操作（除草/收获/种植/解锁升级）后必须置空，
    // 否则会对着已经变化的地块施化肥。
    let fertilizerSnapshot: any[] | undefined = lands;

    const state = getUserState();
    const status = analyzeLands(lands, isFirstFarmCheck, state.gid);
    // 普通互动道具（青蛙 / 小兔子 / 发疯大葱）与烟花（6001/6002）分开控制：
    // 自动巡田只清理已开启对应开关的类别；手动「一键务农」不受限制。
    // 兼容旧开关 skip_auto_social_cleanup：打开后自动模式跳过全部社交事件清理。
    const allowAutoItems = opType !== 'all' || isAutoCleanInteractionItemsEnabled();
    const allowAutoFireworks = opType !== 'all' || isAutoIgniteFireworksEnabled();
    const skipAutoSocialCleanup = opType === 'all' && isAutomationOn('skip_auto_social_cleanup');
    const normalSocialIds: number[] = allowAutoItems && !skipAutoSocialCleanup
        ? getCleanableFarmSocialEventItemIds(landsReply, { includeFireworks: false })
        : [];
    const fireworkSocialIds: number[] = allowAutoFireworks && !skipAutoSocialCleanup
        ? getCleanableFarmSocialEventItemIds(landsReply, { onlyFireworks: true })
        : [];
    const socialEventItemIds: number[] = [...new Set([...normalSocialIds, ...fireworkSocialIds])];
    const hasTargetLandId = targetLandIdInput !== null
        && targetLandIdInput !== undefined
        && String(targetLandIdInput).trim() !== '';
    const targetLandId = toNum(targetLandIdInput);
    if (hasTargetLandId && (!Number.isSafeInteger(targetLandId) || targetLandId <= 0)) {
        throw new Error('地块编号无效');
    }
    if (hasTargetLandId && opType !== 'clear') {
        throw new Error('指定地块仅支持单点务农');
    }

    // 摘要
    const statusParts: string[] = [];
    if (status.harvestable.length) statusParts.push(`收:${status.harvestable.length}`);
    // 黄金虫（301101）/ 足球（301102）/ 乌云（5006）只有农场主自己能清，好友帮不了。
    // 这层清理挂在「一键务农」里，开关关掉时自动巡田不再顺手清，manual clear 仍照旧清。
    const clearInteractionItems = opType !== 'all' || isAutomationOn('golden_bug_clear');
    const interactionCleanupLandIds: number[] = clearInteractionItems ? status.needInteractionCleanup : [];
    const farmingCount = new Set([...status.needWeed, ...status.needBug, ...interactionCleanupLandIds]).size
        + socialEventItemIds.length;
    if (farmingCount > 0) statusParts.push(`农:${farmingCount}`);
    if (status.needWater.length) statusParts.push(`水:${status.needWater.length}`);
    if (status.dead.length) statusParts.push(`枯:${status.dead.length}`);
    if (status.empty.length) statusParts.push(`空:${status.empty.length}`);
    if (status.unlockable.length) statusParts.push(`解:${status.unlockable.length}`);
    if (status.upgradable.length) statusParts.push(`升:${status.upgradable.length}`);
    statusParts.push(`长:${status.growing.length}`);

    const actions: string[] = [];

    // 执行一键务农 (除草+除虫+浇水) - 串行执行以降低并发压力
    if (opType === 'all' || opType === 'clear') {
        // 检查是否跳过一键务农（仅自动模式生效，手动clear不受影响）
        const skipOwnWeedBug = opType === 'all' && isAutomationOn('skip_own_weed_bug');
        let farmingLandIds = [...new Set([
            ...(skipOwnWeedBug ? [] : status.needWeed),
            ...(skipOwnWeedBug ? [] : status.needBug),
            ...(skipOwnWeedBug ? [] : status.needWater),
            ...interactionCleanupLandIds,
        ])];

        const validSingleLandIds = new Set<number>([
            ...status.growing,
            ...status.harvestable,
            ...status.dead,
        ]);
        if (hasTargetLandId) {
            if (!validSingleLandIds.has(targetLandId)) {
                throw new Error(`土地#${targetLandId} 当前不能执行务农`);
            }
            const targetNeedsFarming = farmingLandIds.includes(targetLandId);
            farmingLandIds = targetNeedsFarming || socialEventItemIds.length > 0 ? [targetLandId] : [];
        } else if (socialEventItemIds.length > 0 && farmingLandIds.length === 0) {
            // 青蛙/小兔子/大葱/烟花属于农场级事件，但 Farming 仍需携带一块有效作物地；官方单点抓包也是该结构。
            const fallbackLandId = status.growing[0] || status.harvestable[0] || status.dead[0] || 0;
            if (fallbackLandId > 0) farmingLandIds = [fallbackLandId];
        }

        if (farmingLandIds.length > 0) {
            fertilizerSnapshot = undefined;
            try {
                await farming(farmingLandIds, socialEventItemIds);
                const parts: string[] = [];
                if (!skipOwnWeedBug && status.needWeed.length) parts.push(`草${status.needWeed.length}`);
                if (!skipOwnWeedBug && status.needBug.length) parts.push(`虫${status.needBug.length}`);
                if (!skipOwnWeedBug && status.needWater.length) parts.push(`水${status.needWater.length}`);
                if (interactionCleanupLandIds.length) parts.push(`道具${interactionCleanupLandIds.length}`);
                if (normalSocialIds.length) parts.push(`互动${normalSocialIds.length}`);
                if (fireworkSocialIds.length) parts.push(`烟花${fireworkSocialIds.length}`);
                actions.push(hasTargetLandId
                    ? `单点务农#${targetLandId}${parts.length ? `(${parts.join('/')})` : ''}`
                    : `一键务农${parts.join('/')}`);
                recordOperation('farming', farmingLandIds.length);
            } catch (e: any) {
                logWarn(hasTargetLandId ? '单点务农' : '一键务农', e.message);
                if (hasTargetLandId || propagateErrors) throw e;
            }
        }
    }

    // 执行收获
    let harvestedLandIds: number[] = [];
    let harvestReply: any = null;
    let postHarvest: any = null;
    if (opType === 'all' || opType === 'harvest') {
        const harvestable = opType === 'all'
            ? applyAltHarvestDeferral(autoHarvestLandIds(status), status.harvestableInfo)
            : status.harvestable;
        if (harvestable.length > 0) {
            fertilizerSnapshot = undefined;
            try {
                harvestReply = await harvest(harvestable);
                clearAltHarvestWait(harvestable);
                farmScheduler.clear('alt_harvest_wait_timeout');
                log('收获', `收获完成 ${harvestable.length} 块土地`, {
                    module: 'farm',
                    event: '收获作物',
                    result: 'ok',
                    count: harvestable.length,
                    landIds: [...harvestable],
                });
                actions.push(`收获${harvestable.length}`);
                recordOperation('harvest', harvestable.length);
                farmLedger.recordHarvest({
                    harvestCount: harvestable.length,
                    harvestInfo: status.harvestableInfo
                        .filter((info: any) => harvestable.includes(toNum(info.landId)))
                        .map((info: any) => ({ landId: toNum(info.landId), plantId: toNum(info.plantId), name: info.name, exp: toNum(info.exp), ...(toNum(info.fruitNum) > 0 ? { fruitNum: toNum(info.fruitNum) } : {}) })),
                    fruitGains: harvestFruitGains(harvestReply),
                });
                harvestedLandIds = [...harvestable];
                networkEvents.emit('farmHarvested', {
                    count: harvestable.length,
                    landIds: [...harvestable],
                    opType,
                });
            } catch (e: any) {
                logWarn('收获', e.message, {
                    module: 'farm',
                    event: '收获作物',
                    result: 'error',
                });
                if (propagateErrors) throw e;
            }
        }
    }

    // 执行种植
    if (opType === 'all' || opType === 'plant') {
        const allEmptyLands: number[] = [...new Set(status.empty)] as number[];
        let allDeadLands: number[] = [...new Set(status.dead)] as number[];

        if (opType === 'all' && harvestedLandIds.length > 0) {
            // 收获后延迟再铲除枯地
            await randomDelay(1000, 1500);
            postHarvest = await resolveRemovableHarvestedLands(harvestedLandIds, harvestReply);
            allDeadLands = [...new Set([...allDeadLands, ...postHarvest.removable])];
        }
        // 注意：如果是单纯点"一键种植"，harvestedLandIds 为空，只种当前的空地/死地
        if (allDeadLands.length > 0 || allEmptyLands.length > 0) {
            try {
                if (automatic && !canContinueFarm(automatic.generation)) return { hadWork: actions.length > 0, actions };
                fertilizerSnapshot = undefined;
                const plantResult = await autoPlantEmptyLands(allDeadLands, allEmptyLands, {
                    propagateErrors, knownLands: lands,
                    pacing: automatic ? automatic.pacing : { lastPlantAt: null, delaySeconds: 0 },
                });
                const plantedCount = Array.isArray(plantResult?.plantedLands) ? plantResult.plantedLands.length : 0;
                const deferredCount = Array.isArray(plantResult?.deferredLandIds) ? plantResult.deferredLandIds.length : 0;
                if (plantedCount > 0) {
                    actions.push(`种植${plantedCount}`);
                    recordOperation('plant', plantedCount);
                }
                if (deferredCount > 0) actions.push(`预留${deferredCount}`);
            } catch (e: any) {
                logWarn('种植', e.message);
                if (propagateErrors) throw e;
            }
        }
    }
    if (opType === 'all' && postHarvest && Array.isArray(postHarvest.growing) && postHarvest.growing.length > 0) {
        await runMultiSeasonFertilizer(postHarvest.growing, propagateErrors);
    }

    // 执行土地解锁/升级（手动 upgrade 总是执行；自动 all 受开关控制）
    const shouldAutoUpgrade = opType === 'all' && isAutomationOn('land_upgrade');
    if (shouldAutoUpgrade || opType === 'upgrade') {
        if (status.unlockable.length > 0 || status.upgradable.length > 0) fertilizerSnapshot = undefined;
        if (status.unlockable.length > 0) {
            let unlocked: number = 0;
            for (const landId of status.unlockable) {
                try {
                    await unlockLand(landId, false);
                    log('解锁', `土地#${landId} 解锁成功`, {
                        module: 'farm', event: '解锁土地', result: 'ok', landId
                    });
                    unlocked++;
                } catch (e: any) {
                    logWarn('解锁', `土地#${landId} 解锁失败: ${e.message}`, {
                        module: 'farm', event: '解锁土地', result: 'error', landId
                    });
                    if (propagateErrors) throw e;
                }
                await randomDelay(1000, 1500);
            }
            if (unlocked > 0) {
                actions.push(`解锁${unlocked}`);
            }
        }

        if (status.upgradable.length > 0) {
            let upgraded: number = 0;
            for (const landId of status.upgradable) {
                try {
                    // 带上升级前的等级，账本里能读出「土地#n LvX → LvX+1」而不是只写「升级土地」
                    const beforeLand = lands.find((land: any) => toNum(land?.id) === toNum(landId));
                    const fromLevel = beforeLand ? toNum(beforeLand.level) : 0;
                    const reply = await upgradeLand(landId, fromLevel > 0 ? { fromLevel } : undefined);
                    const newLevel = reply.land ? toNum(reply.land.level) : '?';
                    log('升级', `土地#${landId} 升级成功 → 等级${newLevel}`, {
                        module: 'farm', event: '升级土地', result: 'ok', landId, level: newLevel
                    });
                    upgraded++;
                } catch (e: any) {
                    log('升级', `土地#${landId} 升级失败: ${e.message}`, {
                        module: 'farm', event: '升级土地', result: 'error', landId
                    });
                    if (propagateErrors) throw e;
                }
                await randomDelay(1000, 1500);
            }
            if (upgraded > 0) {
                actions.push(`升级${upgraded}`);
                recordOperation('upgrade', upgraded);
            }
        }
    }

    if (opType === 'all') {
        if (automatic && !canContinueFarm(automatic.generation)) return { hadWork: actions.length > 0, actions };
        const automation = getAutomation();
        const fertilizerConfig = automation.fertilizer || 'none';
        const canApplyNormal = fertilizerConfig === 'normal'
            || fertilizerConfig === 'both'
            || fertilizerConfig === 'smart';
        if (isAutomationOn('fertilizer_multi_season') && canApplyNormal) {
            try {
                const latest = fertilizerSnapshot ?? (await getAllLands())?.lands;
                const latestLands = Array.isArray(latest) ? latest : [];
                fertilizerSnapshot = latestLands;
                let targets = getNormalFertilizerTargetsFromLands(latestLands);
                // 先按施肥土地范围过滤，避免范围外地块每轮都触发"检测到但目标为空"的无效调用。
                // 过滤规则与 runFertilizerByConfig 内部一致：勾满全部类型视为不限制；确认不了土地类型时跳过本轮。
                const selectedLandTypes = normalizeFertilizerLandTypes(getAutomation().fertilizer_land_types);
                if (selectedLandTypes.length > 0 && selectedLandTypes.length < ALL_FERTILIZER_LAND_TYPES.length) {
                    const landTypeById = new Map<number, string>();
                    for (const land of latestLands) {
                        if (!land) continue;
                        const landId = toNum(land.id);
                        if (!landId) continue;
                        landTypeById.set(landId, getLandTypeByLevel(land.level));
                    }
                    targets = landTypeById.size > 0
                        ? filterLandIdsByTypes(targets, landTypeById, selectedLandTypes)
                        : [];
                }
                if (targets.length > 0) {
                    log('施肥', `巡田补肥：检测到 ${targets.length} 块地仍可施普通化肥`, {
                        module: 'farm',
                        event: '多季节施肥',
                        result: 'trigger',
                        count: targets.length,
                        landIds: targets,
                    });
                    fertilizerSnapshot = undefined;
                    const result = await runFertilizerByConfig(targets, { reason: 'multi_season', propagateErrors });
                    if (result.normal > 0) actions.push(`补肥${result.normal}`);
                }
            } catch (e: any) {
                logWarn('施肥', `巡田补肥失败: ${e.message}`, {
                    module: 'farm',
                    event: '多季节施肥',
                    result: 'error',
                });
                if (propagateErrors) throw e;
            }
        }
        if (fertilizerConfig === 'smart' || isRipeningOnlyMode(fertilizerConfig)) {
            try {
                const count = await runRipeningFertilizer(getAutomation(), fertilizerSnapshot, propagateErrors);
                if (count > 0) {
                    actions.push(`催熟${count}`);
                    await harvestMatureOwnLandsOnce(actions, propagateErrors);
                }
            } catch (e: any) {
                logWarn('施肥', `巡田时施肥失败: ${e.message}`);
                if (propagateErrors) throw e;
            }
        }
    }
    // 日志
    const actionStr = actions.length > 0 ? ` → ${actions.join('/')}` : '';
    if (actions.length > 0) {
         log('农场', `[${statusParts.join(' ')}]${actionStr}`, {
             module: 'farm', event: '农场循环', opType, actions
         });
    }
    return { hadWork: actions.length > 0, actions };
}

function scheduleNextFarmCheck(delayMs: number = CONFIG.farmCheckInterval): void {
    if (externalSchedulerMode) return;
    if (!farmLoopRunning) return;
    farmScheduler.setTimeoutTask('farm_check_loop', Math.max(0, delayMs), async () => {
        if (!farmLoopRunning) return;
        await runExclusiveAutomationTask('farm_check_loop', checkFarm);
        if (!farmLoopRunning) return;
        scheduleNextFarmCheck(CONFIG.farmCheckInterval);
    });
}

function startFarmCheckLoop(options: { externalScheduler?: boolean } = {}): void {
    if (farmLoopRunning) return;
    farmLoopGeneration++;
    externalSchedulerMode = !!options.externalScheduler;
    farmLoopRunning = true;
    networkEvents.on('landsChanged', onLandsChangedPush);
    networkEvents.on('farmSocialEventsChanged', onFarmSocialEventsChangedPush);
    if (!externalSchedulerMode) {
        scheduleNextFarmCheck(2000);
    }
    // 启动化肥自动购买检测定时器
    startFertilizerBuyCheckTimer();
    // 启动互动道具独立清理定时器（与自动巡田解耦）
    syncAutoCleanInteractionItemsTimer();
}

function onLandsChangedPush(lands: any[]): void {
    if (!isAutomationOn('farm_push')) {
        return;
    }
    if (isCheckingFarm) return;
    const now: number = Date.now();
    if (now - lastPushTime < 500) return;
    lastPushTime = now;
    log('农场', `收到推送: ${lands.length}块土地变化，检查中...`, {
        module: 'farm', event: '土地推送通知', result: 'trigger_check', count: lands.length
    });
    farmScheduler.setTimeoutTask('farm_push_check', 100, async () => {
        if (!isCheckingFarm) await runExclusiveAutomationTask('farm_push_check', checkFarm);
    });
}

function onFarmSocialEventsChangedPush(events: any[]): void {
    if (!isAutomationOn('farm_push')) {
        if (isAnyAutoPlacementCleanupEnabled() && Array.isArray(events) && events.length > 0) {
            scheduleAutoCleanInteractionItems(500);
        }
        return;
    }
    if (isCheckingFarm) return;
    const now: number = Date.now();
    if (now - lastPushTime < 500) return;
    lastPushTime = now;
    const count = Array.isArray(events) ? events.length : 0;
    log('农场', `收到农场社交事件推送: ${count}个，检查中...`, {
        module: 'farm', event: '农场社交事件通知', result: 'trigger_check', count
    });
    farmScheduler.setTimeoutTask('farm_push_check', 100, async () => {
        if (!isCheckingFarm) await runExclusiveAutomationTask('farm_push_check', checkFarm);
    });
}

function stopFarmCheckLoop(): void {
    farmLoopRunning = false;
    farmLoopGeneration++;
    automaticPlantPacing = { lastPlantAt: null, defer: true };
    externalSchedulerMode = false;
    farmScheduler.clearAll();
    networkEvents.removeListener('landsChanged', onLandsChangedPush);
    networkEvents.removeListener('farmSocialEventsChanged', onFarmSocialEventsChangedPush);
    // 停止化肥自动购买检测定时器
    stopFertilizerBuyCheckTimer();
}

function refreshFarmCheckLoop(delayMs: number = 200): void {
    if (!farmLoopRunning) return;
    if (farmScheduler.has('farm_plant_continue')) {
        farmScheduler.clear('farm_plant_continue');
        schedulePlantContinuation(farmLoopGeneration, automaticPlantPacing, delayMs);
    }
    scheduleNextFarmCheck(delayMs);
    syncAutoCleanInteractionItemsTimer();
}

// ============ 化肥自动购买定时检测 ============
function startFertilizerBuyCheckTimer(): void {
    farmScheduler.clear('fertilizer_buy_check');

    // 检查是否有开启的化肥购买功能
    if (!isAutomationOn('fertilizer_buy_organic') && !isAutomationOn('fertilizer_buy_normal')) {
        return;
    }

    // 设置定时检测
    const intervalMinutes: number = getFertilizerBuyCheckIntervalMinutes();
    const intervalMs: number = intervalMinutes * 60 * 1000;

    farmScheduler.setIntervalTask('fertilizer_buy_check', intervalMs, () => {
        runExclusiveAutomationTask('fertilizer_buy_check', checkFertilizerBuyOnce).catch(() => null);
    });

    log('农场', `化肥自动购买检测定时器已启动，间隔 ${intervalMinutes} 分钟`, {
        module: 'farm',
        event: '购买化肥计时器',
        result: 'start',
        intervalMinutes,
    });
}

function stopFertilizerBuyCheckTimer(): void {
    farmScheduler.clear('fertilizer_buy_check');
    log('农场', '化肥自动购买检测定时器已停止', {
        module: 'farm',
        event: '购买化肥计时器',
        result: 'stop',
    });
}

async function checkFertilizerBuyOnce(): Promise<void> {
    if (!isAutomationOn('fertilizer_buy_organic') && !isAutomationOn('fertilizer_buy_normal')) {
        return;
    }

    try {
        const options = {
            buyOrganic: isAutomationOn('fertilizer_buy_organic'),
            buyNormal: isAutomationOn('fertilizer_buy_normal'),
            organicCount: getFertilizerBuyOrganicCount(),
            organicThresholdHours: getFertilizerBuyOrganicThresholdHours(),
            normalCount: getFertilizerBuyNormalCount(),
            normalThresholdHours: getFertilizerBuyNormalThresholdHours(),
        };

        await checkAndBuyFertilizerBoth(options);
    } catch (e: any) {
        logWarn('农场', `化肥自动购买检测失败: ${e.message}`, {
            module: 'farm',
            event: 'fertilizer_auto_buy',
            result: 'error',
            error: e.message,
        });
    }
}

module.exports = {
    checkFarm,
    runFarmOperation,
    scheduleNextFarmCheck,
    startFarmCheckLoop,
    onLandsChangedPush,
    onFarmSocialEventsChangedPush,
    stopFarmCheckLoop,
    refreshFarmCheckLoop,
    startFertilizerBuyCheckTimer,
    stopFertilizerBuyCheckTimer,
    checkFertilizerBuyOnce,
    checkAutoCleanInteractionItemsOnce,
    isAutoCleanInteractionItemsEnabled,
    isAutoIgniteFireworksEnabled,
    syncAutoCleanInteractionItemsTimer,
};
