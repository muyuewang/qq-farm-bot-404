export {};

import { currentRound, checkpoint, guard } from './round';
const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');
const { log, logWarn } = require('../../utils/utils');

function error(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

const ROUTES: Record<string, [string, string, string, string]> = {
    create: ['restaurantpb.RestaurantService', 'CreateRestaurant', 'RestaurantCreateRestaurantRequest', 'RestaurantCreateRestaurantReply'],
    rename: ['restaurantpb.RestaurantService', 'RenameRestaurant', 'RestaurantRenameRestaurantRequest', 'RestaurantRenameRestaurantReply'],
    get: ['restaurantpb.RestaurantService', 'GetRestaurant', 'RestaurantGetRestaurantRequest', 'RestaurantGetRestaurantReply'],
    recipeAll: ['restaurantpb.RestaurantRecipeService', 'GetAllRecipeProgress', 'RestaurantGetAllRecipeProgressRequest', 'RestaurantRecipeProgressOverview'],
    recipeViewed: ['restaurantpb.RestaurantRecipeService', 'MarkRecipeViewed', 'RestaurantMarkRecipeViewedRequest', 'RestaurantMarkRecipeViewedReply'],
    restock: ['restaurantpb.RestaurantRecipeService', 'RestockDish', 'RestaurantRestockDishRequest', 'RestaurantRestockDishReply'],
    replaceDish: ['restaurantpb.RestaurantRecipeService', 'ReplaceDish', 'RestaurantReplaceDishRequest', 'RestaurantReplaceDishReply'],
    trial: ['restaurantpb.RestaurantRecipeService', 'TrialRecipe', 'RestaurantTrialRecipeRequest', 'RestaurantTrialRecipeReply'],
    revealRecipe: ['restaurantpb.RestaurantRecipeService', 'RevealRecipe', 'RestaurantRevealRecipeRequest', 'RestaurantRevealRecipeReply'],
    research: ['restaurantpb.RestaurantRecipeService', 'ResearchRecipe', 'RestaurantResearchRecipeRequest', 'RestaurantResearchRecipeReply'],
    researchableRedDot: ['restaurantpb.RestaurantRecipeService', 'MarkResearchableRedDot', 'RestaurantMarkResearchableRedDotRequest', 'RestaurantMarkResearchableRedDotReply'],
    researchPopupViewed: ['restaurantpb.RestaurantRecipeService', 'MarkResearchPopupViewed', 'RestaurantMarkResearchPopupViewedRequest', 'RestaurantMarkResearchPopupViewedReply'],
    orders: ['restaurantpb.RestaurantOrderService', 'ProcessOrders', 'RestaurantProcessOrdersRequest', 'RestaurantProcessOrdersReply'],
    employOverview: ['restaurantpb.RestaurantStaffService', 'GetEmployOverview', 'RestaurantGetEmployOverviewRequest', 'RestaurantGetEmployOverviewResponse'],
    candidates: ['restaurantpb.RestaurantStaffService', 'GetStaffCandidates', 'RestaurantGetStaffCandidatesRequest', 'RestaurantGetStaffCandidatesResponse'],
    records: ['restaurantpb.RestaurantStaffService', 'GetEmploymentRecords', 'RestaurantGetEmploymentRecordsRequest', 'RestaurantGetEmploymentRecordsResponse'],
    hire: ['restaurantpb.RestaurantStaffService', 'HireStaff', 'RestaurantHireStaffRequest', 'RestaurantHireStaffResponse'],
    previewDismissStaff: ['restaurantpb.RestaurantStaffService', 'PreviewDismissStaff', 'RestaurantPreviewDismissStaffRequest', 'RestaurantPreviewDismissStaffResponse'],
    dismissStaff: ['restaurantpb.RestaurantStaffService', 'DismissStaff', 'RestaurantDismissStaffRequest', 'RestaurantDismissStaffResponse'],
    previewResignEmployment: ['restaurantpb.RestaurantStaffService', 'PreviewResignEmployment', 'RestaurantPreviewResignEmploymentRequest', 'RestaurantPreviewResignEmploymentResponse'],
    resignEmployment: ['restaurantpb.RestaurantStaffService', 'ResignEmployment', 'RestaurantResignEmploymentRequest', 'RestaurantResignEmploymentResponse'],
    claimWage: ['restaurantpb.RestaurantStaffService', 'ClaimWage', 'RestaurantClaimWageRequest', 'RestaurantClaimWageResponse'],
    decorRewards: ['restaurantpb.RestaurantBuildService', 'GetDecorLevelRewards', 'RestaurantGetDecorLevelRewardsRequest', 'RestaurantGetDecorLevelRewardsReply'],
    hostLearners: ['restaurantpb.RestaurantStudyService', 'GetHostLearners', 'RestaurantGetHostLearnersRequest', 'RestaurantGetHostLearnersReply'],
    studyCandidates: ['restaurantpb.RestaurantStudyService', 'GetStudyCandidates', 'RestaurantGetStudyCandidatesRequest', 'RestaurantGetStudyCandidatesReply'],
    dispatchStudy: ['restaurantpb.RestaurantStudyService', 'DispatchStudy', 'RestaurantDispatchStudyRequest', 'RestaurantDispatchStudyReply'],
    recallStudy: ['restaurantpb.RestaurantStudyService', 'RecallStudy', 'RestaurantRecallStudyRequest', 'RestaurantRecallStudyReply'],
    studyDispatches: ['restaurantpb.RestaurantStudyService', 'GetStudyDispatches', 'RestaurantGetStudyDispatchesRequest', 'RestaurantGetStudyDispatchesReply'],
    visitorView: ['restaurantpb.RestaurantService', 'GetRestaurantVisitorView', 'RestaurantGetRestaurantVisitorViewRequest', 'RestaurantGetRestaurantVisitorViewReply'],
    cleanTrash: ['restaurantpb.RestaurantSocialService', 'CleanTrash', 'RestaurantCleanTrashRequest', 'RestaurantCleanTrashReply'],
    cleanSocialItems: ['restaurantpb.RestaurantSocialService', 'CleanSocialItems', 'RestaurantCleanSocialItemsRequest', 'RestaurantCleanSocialItemsReply'],
    trustCheckStart: ['restaurantpb.RestaurantSocialService', 'TrustCheckStart', 'RestaurantTrustCheckStartRequest', 'RestaurantTrustCheckStartReply'],
    trustCheckDecide: ['restaurantpb.RestaurantSocialService', 'TrustCheckDecide', 'RestaurantTrustCheckDecideRequest', 'RestaurantTrustCheckDecideReply'],
    trustCheckMarkViewed: ['restaurantpb.RestaurantSocialService', 'TrustCheckMarkViewed', 'RestaurantTrustCheckMarkViewedRequest', 'RestaurantTrustCheckMarkViewedReply'],
    buildInventory: ['restaurantpb.RestaurantBuildService', 'GetBuildInventory', 'RestaurantGetBuildInventoryRequest', 'RestaurantGetBuildInventoryReply'],
    furnitureLimits: ['restaurantpb.RestaurantBuildService', 'GetFurnitureLimits', 'RestaurantGetFurnitureLimitsRequest', 'RestaurantGetFurnitureLimitsReply'],
    previewLayout: ['restaurantpb.RestaurantBuildService', 'PreviewSaveLayout', 'RestaurantPreviewSaveLayoutRequest', 'RestaurantPreviewSaveLayoutReply'],
    saveLayout: ['restaurantpb.RestaurantBuildService', 'SaveLayout', 'RestaurantSaveLayoutRequest', 'RestaurantSaveLayoutReply'],
    tasks: ['taskpb.TaskService', 'TaskInfo', 'TaskInfoRequest', 'TaskInfoReply'],
    claimTask: ['taskpb.TaskService', 'ClaimTaskReward', 'ClaimTaskRewardRequest', 'ClaimTaskRewardReply'],
    bag: ['itempb.ItemService', 'GetBag', 'RestaurantGetBagRequest', 'RestaurantGetBagReply'],
    bagTabs: ['itempb.ItemService', 'GetBagTab', 'RestaurantGetBagTabRequest', 'RestaurantGetBagTabReply'],
    fullBag: ['itempb.ItemService', 'Bag', 'BagRequest', 'BagReply'],
    useItem: ['itempb.ItemService', 'Use', 'UseRequest', 'UseReply'],
    claimDailyReward: ['taskpb.TaskService', 'ClaimDailyReward', 'ClaimDailyRewardRequest', 'ClaimDailyRewardReply'],
    enterFriend: ['visitpb.VisitService', 'EnterScene', 'RestaurantEnterSceneRequest', 'RestaurantEnterSceneReply'],
    leaveFriend: ['visitpb.VisitService', 'LeaveScene', 'RestaurantLeaveSceneRequest', 'RestaurantLeaveSceneReply'],
    mallProfiles: ['mallpb.MallService', 'GetMallProfiles', 'GetMallProfilesRequest', 'GetMallProfilesReply'],
    mallList: ['mallpb.MallService', 'GetMallListBySlotType', 'GetMallListBySlotTypeRequest', 'GetMallListBySlotTypeResponse'],
    mallBuy: ['mallpb.MallService', 'Purchase', 'PurchaseRequest', 'PurchaseResponse'],
    // ranchpb.ReportShareRequest 与官方 gamepb.sharepb.ReportShareRequest 线格式一致（share_id/params/channel/doc_id）。
    reportShare: ['sharepb.ShareService', 'ReportShare', 'RanchReportShareRequest', 'RanchReportShareReply'],
    activityList: ['activitypb.ActivityService', 'List', 'ActivityListRequest', 'ActivityListReply'],
    activityOperate: ['activitypb.ActivityService', 'Operate', 'RestaurantActivityOperateRequest', 'ActivityOperateReply'],
};

async function rpc(route: string, input: any = {}, writing = false): Promise<any> {
    const round = currentRound();
    const cleanup = route === 'leaveFriend';
    const count = writing && !cleanup && route !== 'enterFriend';
    if (round && !cleanup) checkpoint(count);
    const entry = ROUTES[route];
    if (!entry) throw error('RESTAURANT_UNKNOWN_ROUTE', `未知餐厅协议：${route}`);
    const [service, method, requestKey, replyKey] = entry;
    const requestType = types[requestKey];
    const replyType = types[replyKey];
    if (!requestType || !replyType) throw error('RESTAURANT_PROTO_MISSING', `餐厅协议类型缺失：${method}`);
    const body = requestType.encode(requestType.fromObject(input)).finish();
    const context = getAmbientSendContext();
    const reply = await network.sendMsgAsync(`gamepb.${service}`, method, body, {
        beforeSend: () => cleanup ? null : (round && guard(count)) || context?.check(`gamepb.${service}`, method) || null,
        onSent: () => { if (round && count) round.writes++; if (writing) context?.onSent(`gamepb.${service}`, method); },
    });
    return replyType.decode(reply.body);
}

function isUnlocked(): boolean {
    const ids = network.getUserState().unlockedSceneIds;
    return Array.isArray(ids) && ids.includes(3);
}

/** 餐厅是独立游戏场景（scene 3），所有餐厅协议都在该场景内串行执行，并在结束后恢复原场景。 */
async function inScene<T>(run: (scene: any) => Promise<T>, query?: { deadline: number }): Promise<T> {
    if (currentRound?.()) {
        checkpoint();
        return run(null);
    }
    const queuedAt = Date.now();
    let startedAt = 0;
    let enteredAt = 0;
    let finishedAt = 0;
    let restored = true;
    let success = false;
    const execute = async () => {
        startedAt = Date.now();
        const previous = Number(network.getUserState().globalSceneId) || 1;
        const socket = network.getWs();
        let result: any;
        try {
            const scene = previous === 3 ? null : await network.loginGameScene(3);
            enteredAt = Date.now();
            result = await run(scene);
            success = true;
            return result;
        } finally {
            finishedAt = Date.now();
            if (previous !== 3 && network.getWs() === socket) {
                restored = false;
                let lastError: any = null;
                for (let attempt = 0; attempt < 2 && !restored; attempt++) {
                    try {
                        await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                        restored = true;
                    } catch (retryError: any) {
                        lastError = retryError;
                        logWarn('餐厅', `恢复场景 ${previous} 重试仍失败：${retryError.message}`, { module: 'restaurant', event: 'restaurant_scene_restore_retry' });
                    }
                }
                if (!restored) {
                    logWarn('餐厅', `恢复场景 ${previous} 失败：${lastError?.message || lastError}`, { module: 'restaurant', event: 'restaurant_scene_restore' });
                    if (result && typeof result === 'object') {
                        Object.assign(result, { sceneRestored: false, refreshRequired: true, notice: '场景恢复未确认，请刷新页面核对操作结果' });
                    }
                }
            }
        }
    };
    try {
        return await runExclusiveAutomationTask('restaurant.scene', execute, query
            ? { interactive: true, skipGap: true, deadline: query.deadline }
            : {});
    } finally {
        if (query) {
            const now = Date.now();
            const queueMs = (startedAt || now) - queuedAt;
            const enterMs = startedAt ? (enteredAt || finishedAt || now) - startedAt : 0;
            const readMs = enteredAt ? (finishedAt || now) - enteredAt : 0;
            const restoreMs = finishedAt ? now - finishedAt : 0;
            const result = !startedAt ? 'queue_timeout' : !enteredAt ? 'enter_failed'
                : !success ? 'read_failed' : !restored ? 'restore_failed' : 'success';
            const write = result === 'success' ? log : logWarn;
            write('餐厅', `读取餐厅 ${result}，排队 ${queueMs}ms，进入 ${enterMs}ms，读取 ${readMs}ms，恢复 ${restoreMs}ms`, {
                module: 'restaurant', event: 'restaurant_read', result, queueMs, enterMs, readMs, restoreMs,
            });
        }
    }
}

module.exports = { rpc, inScene, isUnlocked, error, ROUTES };
