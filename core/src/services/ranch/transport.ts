export {};

const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { getAmbientSendContext, runWithSendContext } = require('./context');
const { logWarn } = require('../../utils/utils');
const { error } = require('./model');
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');

const ROUTES: Record<string, [string, string, string, string?]> = {
    cells: ['homesteadpb.HomesteadService', 'AllCells', 'RanchAllCells'],
    buildings: ['homesteadpb.HomesteadService', 'GetBuildingList', 'RanchGetBuildingList'],
    facility: ['homesteadpb.HomesteadService', 'GetFacilityDetail', 'RanchGetFacilityDetail'],
    // 21 级开放的棚需要单独激活（state=3 → 1），光靠 upgrade 不会自动解锁。
    activateShed: ['homesteadpb.HomesteadService', 'ActivateFacility', 'RanchActivateFacility'],
    activateFacility: ['homesteadpb.HomesteadService', 'ActivateFacility', 'RanchActivateFacility'],
    lab: ['ranchlabpb.RanchLabService', 'GetLabInfo', 'RanchGetLabInfo'],
    research: ['ranchlabpb.RanchLabService', 'ResearchAnimal', 'RanchResearchAnimal'],
    decor: ['ranchdecorpb.RanchDecorService', 'GetRanchDecorPanel', 'RanchGetRanchDecorPanel'],
    placeDecor: ['ranchdecorpb.RanchDecorService', 'PlaceDecor', 'RanchPlaceDecor'],
    recallDecor: ['ranchdecorpb.RanchDecorService', 'RecallDecor', 'RanchRecallDecor'],
    // 方法名与消息名以 2026-12-20 抓包为准：ClaimDecorRewards（复数），
    // proto 消息 ClaimDecorRewardsRequest/Reply 自动注册为 RanchClaimDecorRewards*。
    claimDecorReward: ['ranchdecorpb.RanchDecorService', 'ClaimDecorRewards', 'RanchClaimDecorRewards'],
    upgrade: ['homesteadpb.HomesteadService', 'UpgradeBuilding', 'RanchUpgradeBuilding'],
    // 沙漏（1006）加速：扣的是沙漏秒数，减的是建筑升级剩余时间。
    speedUpUpgrade: ['homesteadpb.HomesteadService', 'SpeedUpBuildingUpgrade', 'RanchSpeedUpBuildingUpgrade'],
    completeUpgrade: ['homesteadpb.HomesteadService', 'CompleteBuildingUpgrade', 'RanchCompleteBuildingUpgrade'],
    addGrass: ['homesteadpb.FeedMachineService', 'AddFeed', 'RanchAddFeed'],
    animals: ['animalpb.AnimalService', 'GetRanchDetail', 'RanchGetRanchDetail'],
    enterFriend: ['visitpb.VisitService', 'EnterHomestead', 'RanchEnterHomestead'],
    leaveFriend: ['visitpb.VisitService', 'LeaveHomestead', 'RanchLeaveHomestead'],
    steal: ['animalpb.AnimalService', 'StealProduce', 'RanchStealProduce'],
    place: ['animalpb.AnimalService', 'PlaceAnimal', 'RanchPlaceAnimal'],
    produce: ['animalpb.AnimalService', 'TriggerProduce', 'RanchTriggerProduce'],
    harvest: ['animalpb.AnimalService', 'HarvestRanch', 'RanchHarvestRanch'],
    feed: ['animalpb.AnimalService', 'FeedAnimal', 'RanchFeedAnimal'],
    clean: ['animalpb.RanchService', 'CleanAllRanch', 'RanchCleanAllRanch'],
    stroke: ['animalpb.RanchService', 'StrokeAnimal', 'RanchStrokeAnimal'],
    opTimes: ['animalpb.RanchService', 'GetRanchOpTimes', 'RanchGetRanchOpTimes'],
    release: ['animalpb.AnimalService', 'DonateAnimal', 'RanchDonateAnimal'],
    putMosquito: ['animalpb.RanchService', 'PutHazard', 'RanchPutHazard'],
    bag: ['itempb.ItemService', 'GetBag', 'RanchGetBag'],
    bagTabs: ['itempb.ItemService', 'GetBagTab', 'RanchGetBagTab'],
    // 上锁/解锁走同一对 RPC，方向由动作名决定。第 4 段必须显式给回包类型，
    // 否则 rpc 会按 `${type}Reply` 找不到消息（LockItems 的回复叫 LockItemsReply，
    // 但 type 本身不是消息名），解码直接抛错。
    lockItems: ['itempb.ItemService', 'LockItems', 'LockItems', 'LockItemsReply'],
    unlockItems: ['itempb.ItemService', 'UnlockItems', 'UnlockItems', 'UnlockItemsReply'],
    sell: ['itempb.ItemService', 'Sell', 'RanchSell'],
    useCan: ['itempb.ItemService', 'Use', 'RanchUse'],
    useItem: ['itempb.ItemService', 'Use', 'Use', 'UseReply'],
    // 读取集市轮次状态：RotationShopNotify 只推送到访，具体场次/时间要从 ShopProfiles 拉。
    shopProfiles: ['shoppb.ShopService', 'ShopProfiles', 'ShopProfiles'],
    shop: ['shoppb.ShopService', 'ShopInfo', 'ShopInfo'],
    buy: ['shoppb.ShopService', 'BuyGoods', 'BuyGoods'],
    market: ['shoppb.ShopService', 'RotationShopInfo', 'RanchRotationShopInfo'],
    exchange: ['shoppb.ShopService', 'RotationBuyGoods', 'RanchRotationBuyGoods'],
    tasks: ['taskpb.TaskService', 'TaskInfo', 'TaskInfo'],
    claimTask: ['taskpb.TaskService', 'ClaimTaskReward', 'ClaimTaskReward'],
    claimTasks: ['taskpb.TaskService', 'BatchClaimTaskReward', 'BatchClaimTaskReward'],
    reportTask: ['taskpb.TaskService', 'ClientReportProgress', 'ClientReportProgress'],
    book: ['illustratedpb.IllustratedService', 'GetIllustratedListV2', 'RanchGetIllustratedListV2'],
    bookLevels: ['illustratedpb.IllustratedService', 'GetIllustratedLevelListV2', 'GetIllustratedLevelListV2'],
    clearBookNew: ['illustratedpb.IllustratedService', 'ClearNewUnlockedFruitsV2', 'ClearNewUnlockedFruitsV2'],
    weightBook: ['illustratedpb.IllustratedService', 'GetRanchWeightScoreV2', 'RanchGetRanchWeightScoreV2'],
    claimBook: ['illustratedpb.IllustratedService', 'ClaimAllRewardsV2', 'RanchClaimAllRewardsV2'],
    claimWeight: ['illustratedpb.IllustratedService', 'ClaimRanchWeightScoreRewardV2', 'RanchClaimRanchWeightScoreRewardV2'],
    checkShare: ['sharepb.ShareService', 'CheckCanShare', 'CheckCanShare'],
    reportShare: ['sharepb.ShareService', 'ReportShare', 'RanchReportShare'],
    claimShare: ['sharepb.ShareService', 'ClaimShareReward', 'RanchClaimShareReward'],
    activities: ['activitypb.ActivityService', 'List', 'ActivityList'],
    canShop: ['mallpb.MallService', 'GetMallListBySlotType', 'GetMallListBySlotType', 'GetMallListBySlotTypeResponse'],
    buyCan: ['mallpb.MallService', 'Purchase', 'Purchase', 'PurchaseResponse'],
};

/**
 * 牧场 RPC。`attribution` 可选：未显式声明的写请求仍走 currency-ledger 的静态方法映射
 * （AnimalService.FeedAnimal → 「喂养动物」等），只有静态表里没有具体文案的动作
 * （如 RanchLabService.ResearchAnimal 培育）才需要在这里显式传入，带出动物名/花费明细。
 */
async function rpc(route: string, input: any = {}, writing = false, attribution?: any, rpcOptions?: { expectedErrorCodes?: readonly number[] }): Promise<any> {
    const [service, method, type, replyType] = ROUTES[route];
    const request = types[`${type}Request`];
    const body = request.encode(request.fromObject(input)).finish();
    const context = getAmbientSendContext();
    const options: any = {
        beforeSend: () => context?.check(`gamepb.${service}`, method) || null,
        onSent: () => { if (writing) context?.onSent(`gamepb.${service}`, method); },
    };
    if (attribution) {
        options.ledgerAttribution = { ...attribution, method: `${String(service).split('.').pop()}.${method}` };
    }
    if (Array.isArray(rpcOptions?.expectedErrorCodes) && rpcOptions.expectedErrorCodes.length > 0) {
        options.expectedErrorCodes = rpcOptions.expectedErrorCodes;
    }
    const reply = await network.sendMsgAsync(`gamepb.${service}`, method, body, options);
    return types[replyType || `${type}Reply`].decode(reply.body);
}

function isUnlocked(): boolean {
    return network.getUserState().unlockedSceneIds.includes(2);
}

function inScene(run: (cells: any) => Promise<any>): Promise<any> {
    return runExclusiveAutomationTask('ranch.scene', async () => {
        if (!isUnlocked()) throw error('RANCH_LOCKED', '牧场尚未解锁，请先在游戏中完成开启条件');
        const previous = network.getUserState().globalSceneId;
        const socket = network.getWs();
        let result: any;
        try {
            const scene = previous === 2 ? null : await network.loginGameScene(2);
            const cells = scene ? types.RanchSceneData.decode(scene.big_farm_scene_ext_data).homestead_cells : null;
            result = await run(cells);
            return result;
        } finally {
            if (previous !== 2 && network.getWs() === socket) {
                try {
                    // 调用方取消后仍在原队列任务中恢复场景。
                    await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                } catch (error: any) {
                    /**
                     * 农场与牧场共用同一条 WebSocket 和全局场景，无法并行：进入牧场后必须在 finally
                     * 切回原场景。恢复场景用的 PlayerSceneLogin 恰恰是网关拥塞时最容易超时的请求。
                     * 旧实现一失败就 invalidateGameScene 强制断线重登，会形成「拥塞 → 场景恢复超时
                     * → 断线重连 → 后台任务再次挤满网关」的死循环。
                     * 这里改为失败后重试一次，仍失败只标记需要刷新核对，把连接留给其它模块继续用。
                     */
                    let restored = false;
                    let lastError: any = error;
                    for (let attempt = 0; attempt < 2 && !restored; attempt++) {
                        try {
                            await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                            restored = true;
                        } catch (retryError: any) {
                            lastError = retryError;
                            logWarn('牧场', `恢复场景 ${previous} 重试仍失败：${retryError.message}`, { module: 'ranch', event: 'ranch_scene_restore_retry', result: 'error' });
                        }
                    }
                    if (!restored) {
                        logWarn('牧场', `恢复场景 ${previous} 失败：${lastError?.message || lastError}`, { module: 'ranch', event: 'ranch_scene_restore', result: 'error' });
                        if (result) Object.assign(result, {
                            sceneRestored: false,
                            refreshRequired: true,
                            notice: '场景恢复未确认，请刷新页面核对操作结果',
                        });
                    }
                }
            }
        }
    }, { skipGap: true });
}

module.exports = { rpc, inScene, isUnlocked };
