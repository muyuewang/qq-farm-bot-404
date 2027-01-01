export {};

/**
 * 面板只读接口：只拉取游戏状态、不写服务端数据，可以与后台自动化任务并发执行。
 * 它们不能排进 runExclusiveAutomationTask 的全局互斥队列——好友巡查 / 旅行自动化等
 * 长任务会把队列占满，面板每个只读请求都要等「在途任务 + 排队任务 + 任务间隔」，
 * 个人页、宠物页打开就要等几十秒。真正需要互斥的写操作在各自服务内已自行加锁。
 */
const READ_ONLY_PANEL_METHODS: ReadonlySet<string> = new Set([
    'rawProto',
    'getSchedulers',
    'getAnalytics',
    'getLands',
    'getIllustratedSnapshot',
    'getCollectionsSnapshot',
    'getSolarCalendar',
    'getFriends',
    'getFriendsCache',
    'getInteractRecords',
    'getFriendLands',
    'getFriendInteractionItems',
    'getSelfInteractionItems',
    'getSeeds',
    'getBag',
    'getBagSeeds',
    'getDiamondBalance',
    'getDogSkillGiftStatus',
    'getPetInfo',
    'getPetPurchaseOffers',
    'getPetProtectLogs',
    'getDailyGiftOverview',
    'getRanchState',
    'getRestaurantState',
    'getRestaurantFriends',
    'getRestaurantCareer',
    'getRestaurantBag',
    'getRestaurantTasks',
    'getRestaurantAutomationReport',
    'previewRestaurantAutomation',
    'runRestaurantAutomation',
    'getRanchActivityDirectorySnapshot',
    'getActivityDirectorySnapshot',
    'getActivityCenterSnapshot',
    'getCurrentSeasonEvent',
    'getCurrentStellarActivity',
    'getCurrentStarSandShop',
    'getCurrentSolarTerms',
    'getCurrentQixiActivity',
    'getCurrentCharityRedFlowerActivity',
    'getCurrentWeatherActivity',
    'getCurrentQingMeiActivity',
    'getCurrentYishuHuanfuActivity',
    'getWinterWishActivity',
    'getPetDiary',
    'getPetDiaryRecords',
    'getPetDiaryFriend',
    'getTravelActivity',
    'getTravelTrip',
    'getTravelMemory',
    'getTravelInvites',
    'getTravelMap',
    'getTravelDiaries',
    'getTravelPass',
    'getTravelCardHolders',
    'getTravelCardInbox',
    'getWeatherFriends',
    'getAutumnActivity',
    'getMugeActivity',
    'getMilkTeaActivity',
    'getShareRewardActivity',
    'getPropsShop',
    'getMallCatalog',
    'getDecorState',
    'getPetDecor',
    'getRareShop',
    'getMysteryShop',
    'getCloseFriendOverview',
    'queryYishuHuanfuCatalog',
    'queryYishuHuanfuRecords',
    'queryYishuHuanfuShop',
]);

export interface WorkerApiDispatcherDependencies {
    isReady: () => boolean;
    isGatewayHealthy: () => boolean;
    applyRuntimeConfig: (snapshot: any, syncNow?: boolean) => number;
    getAutomation: () => any;
    runExclusiveAutomationTask: (name: string, task: () => Promise<void>, options?: { skipGap?: boolean }) => Promise<void>;
    sendToMaster: (payload: Record<string, any>) => void;
    getDailyGiftOverview: (propagateErrors?: boolean) => Promise<any>;
    getSchedulerRegistrySnapshot: () => any;
    services: Record<string, (...args: any[]) => any>;
}

export class WorkerApiDispatcher {
    private readonly overviewReads = new Map<string, Promise<any>>();

    constructor(private readonly dependencies: WorkerApiDispatcherDependencies) {}

    // 每个账号独立，多个标签页共用同一轮读取。仅三个无参查询走这里，不占用自动化互斥锁。
    private async readOverview(method: string, read: () => Promise<any>): Promise<any> {
        const checkHealth = () => {
            if (!this.dependencies.isReady()) throw new Error('账号未连接');
            if (!this.dependencies.isGatewayHealthy()) {
                const busy = new Error('网关暂未回包，概览查询已让路');
                busy.name = 'GatewayBusyError';
                throw busy;
            }
        };
        checkHealth();
        const existing = this.overviewReads.get(method);
        if (existing) return existing;

        const previous = Array.from(this.overviewReads.values()).at(-1);
        const request = (async () => {
            if (previous) {
                // 上一项的业务错误只返回给自己的调用方，轮到本项时重新检查网络。
                await previous.catch(() => {});
                checkHealth();
            }
            return read();
        })();
        this.overviewReads.set(method, request);
        try {
            return await request;
        } finally {
            this.overviewReads.delete(method);
        }
    }

    async handle(msg: any): Promise<void> {
        const { id, method, args } = msg;
        let result: any = null;
        let error: { message: string; code?: string | number; errorMessage?: string; name?: string } | string | null = null;
        const d = this.dependencies;
        const requireService = (name: string) => require(name);
        try {
            if (method === 'applyRuntimeConfigSnapshot') {
                const appliedRevision = d.applyRuntimeConfig((args && args[0]) || {}, true);
                result = { appliedRevision };
            } else {
                if (!d.isReady()) throw new Error('账号未连接');
                const dispatchPanelMethod = async () => {
                    if (!d.isReady()) throw new Error('账号未连接');
                    const getLandsDetail = d.services.getLandsDetail;
                    const getFriendsList = d.services.getFriendsList;
                    const getFriendsListCacheOnly = d.services.getFriendsListCacheOnly;
                    const getFriendLandsDetail = d.services.getFriendLandsDetail;
                    const getInteractRecords = d.services.getInteractRecords;
                    const doFriendOperation = d.services.doFriendOperation;
                    const deleteFriend = d.services.deleteFriend;
                    const getAvailableSeeds = d.services.getAvailableSeeds;
                    const purchaseSeed = d.services.purchaseSeed;
                    const autoBuyFertilizer = d.services.autoBuyFertilizer;
                    const checkAndBuyFertilizerBoth = d.services.checkAndBuyFertilizerBoth;
                    const runFarmOperation = d.services.runFarmOperation;
                    const fertilizeOwnLand = d.services.fertilizeOwnLand;
                    const getDailyGiftOverview = d.getDailyGiftOverview;
        switch (method) {
                case 'getRanchState':
                    // 打包版的 fork 使用 JSON IPC，会把缺省的好友 GID 编码成 null。
                    result = await require('../services/ranch').getRanchState(args[0], args[1], args[2] ?? undefined);
                    break;
                case 'getRestaurantState':
                    result = await require('../services/restaurant').getRestaurantState(args[0] || 'overview', msg.queueDeadline);
                    break;
                case 'operateRestaurant':
                    result = await require('../services/restaurant').operateRestaurant(args[0], args[1] || {});
                    break;
                case 'getRestaurantFriends':
                    result = await require('../services/restaurant/state').getRestaurantFriendsLive(args[0] === true);
                    break;
                case 'getRestaurantCareer':
                    result = await require('../services/restaurant/state').getRestaurantCareerLive();
                    break;
                case 'getRestaurantBag':
                    result = await require('../services/restaurant/state').getRestaurantBagLive();
                    break;
                case 'getRestaurantTasks':
                    result = await require('../services/restaurant/state').getRestaurantTasksLive();
                    break;
                case 'getRestaurantAutomationReport':
                    result = await require('../services/restaurant/auto-budget').automationReport();
                    break;
                case 'previewRestaurantAutomation':
                    result = await require('../services/restaurant/auto-budget').automationPreview();
                    break;
                case 'reviewRestaurantAutomation':
                    result = await require('../services/restaurant/auto-budget').automationReport(args[0]);
                    break;
                case 'runRestaurantAutomation':
                    result = await require('../services/restaurant-automation').runRestaurantAutomation(args[0], args[1] || {});
                    break;
                case 'clearRanchIllustratedNew':
                    result = await require('../services/ranch/book').clearGiantBookNew();
                    break;
                case 'prepareRanchAction':
                    result = await require('../services/ranch').prepareRanchAction(args[0], args[1]);
                    break;
                case 'operateRanch':
                    result = await require('../services/ranch').operateRanch(args[0], args[1]);
                    break;
                case 'getLands':
                    result = await getLandsDetail(args[0] === true);
                    break;
                case 'getIllustratedSnapshot':
                    result = await this.readOverview(method, () => require('../services/illustrated').getIllustratedSnapshot());
                    break;
                case 'getCollectionsSnapshot':
                    result = await require('../services/collections').getCollectionsSnapshot();
                    break;
                case 'operateCollections':
                    result = await require('../services/collections').operateCollections(args[0], args[1]);
                    break;
                case 'claimIllustratedRewards':
                    result = await require('../services/illustrated').claimIllustratedRewards(args[0]);
                    break;
                case 'clearIllustratedNew':
                    result = await require('../services/illustrated').clearIllustratedNew(args[0]);
                    break;
                case 'getSolarCalendar':
                    result = await require('../services/solar-calendar').getSolarCalendar();
                    break;
                case 'operateSolarCalendar':
                    result = await require('../services/solar-calendar').operateSolarCalendar(args[0], args[1]);
                    break;
                case 'getFriends':
                    result = await getFriendsList(args[0] === true, 'normal', args[1] === true);
                    break;
                case 'getFriendsCache':
                    result = getFriendsListCacheOnly();
                    break;
                case 'clearFriendsCache':
                    require('../services/friend').clearFriendsListCache();
                    result = { ok: true };
                    break;
                case 'getInteractRecords':
                    result = await getInteractRecords();
                    break;
                case 'getFriendLands':
                    result = await getFriendLandsDetail(args[0], args[1] === true);
                    break;
                case 'getFriendInteractionItems':
                    result = await require('../services/friend-interaction-items').getFriendInteractionItems(args[0] === true);
                    break;
                case 'useFriendInteractionItemBatch':
                    result = await require('../services/friend-interaction-items').useFriendInteractionItemBatch(args[0], args[1], args[2], args[3] === true);
                    break;
                case 'useFriendFarmInteractionItem':
                    result = await require('../services/friend-interaction-items').useFriendFarmInteractionItem(args[0], args[1], args[2] === true);
                    break;
                case 'getSelfInteractionItems':
                    result = await require('../services/friend-interaction-items').getSelfInteractionItems(args[0] === true);
                    break;
                case 'useSelfInteractionItemBatch':
                    result = await require('../services/friend-interaction-items').useSelfInteractionItemBatch(args[0], args[1], args[2] === true);
                    break;
                case 'useSelfFarmPlacementItem':
                    result = await require('../services/friend-interaction-items').useSelfFarmPlacementItem(args[0], args[1] === true, args[2] || {});
                    break;
                case 'cleanOwnFarmPlacementItems':
                    result = await require('../services/friend-interaction-items').cleanOwnFarmPlacementItems(args[0]);
                    break;
                case 'getCloseFriendOverview':
                    result = await require('../services/close-friend').getCloseFriendOverview({ force: args[0] === true });
                    break;
                case 'applyCloseFriend':
                    result = await require('../services/close-friend').applyCloseFriend(args[0], args[1]);
                    break;
                case 'acceptCloseFriend':
                    result = await require('../services/close-friend').acceptCloseFriend(args[0]);
                    break;
                case 'rejectCloseFriend':
                    result = await require('../services/close-friend').rejectCloseFriend(args[0]);
                    break;
                case 'dissolveCloseFriend':
                    result = await require('../services/close-friend').dissolveCloseFriend(args[0]);
                    break;
                case 'setCloseFriendRemark':
                    result = await require('../services/close-friend').setCloseFriendRemark(args[0], args[1]);
                    break;
                case 'claimCloseFriendReward':
                    result = await require('../services/close-friend').claimCloseFriendReward(args[0], args[1]);
                    break;
                case 'markCloseFriendInteractionsViewed':
                    result = await require('../services/close-friend').markInteractionsViewed(args[0]);
                    break;
                case 'markCloseFriendApplicationsViewed':
                    result = await require('../services/close-friend').markApplicationsViewed(args[0]);
                    break;
                case 'doFriendOp':
                    result = await doFriendOperation(args[0], args[1], args[2] === true);
                    break;
                case 'delFriend':
                    result = await deleteFriend(args[0]);
                    break;
                case 'getSeeds':
                    result = await getAvailableSeeds(args[0] === true);
                    break;
                case 'purchaseSeed':
                    result = await purchaseSeed(args[0], args[1]);
                    break;
                case 'getBag':
                    result = await this.readOverview(method, () => require('../services/warehouse').getBagDetail());
                    break;
                case 'getBagSeeds':
                    result = await require('../services/warehouse').getBagSeeds();
                    break;
                case 'getDiamondBalance':
                    result = await this.readOverview(method, () => require('../services/pay').getDiamondBalance());
                    break;
                case 'useItem': {
                    const { useItem: _useItem } = require('../services/warehouse');
                    const itemId = Number(args[0]) || 0;
                    const count = Math.max(1, Number(args[1]) || 1);
                    const uid = Number(args[2]) || 0;
                    result = await _useItem(itemId, count, [], uid);
                    break;
        }
                case 'sellItems': {
                    const { sellItems: _sell } = require('../services/warehouse');
                    const sellList = Array.isArray(args[0]) ? args[0] : [];
                    result = await _sell(sellList.map((it: any) => ({
                        id: it.id,
                        count: it.count,
                        uid: it.uid || 0,
                        expire_time: it.expireTime ?? it.expire_time,
                    })));
                    break;
        }
                case 'setItemsLocked':
                    result = await require('../services/warehouse').setItemsLocked(args[0], args[1] === true);
                    break;
                case 'getDogSkillGiftStatus': {
                    const dogGifts = require('../services/dog-skill-gifts');
                    const info = await dogGifts.getDogInfo();
                    result = { pendingCount: dogGifts.getPendingGiftCount(info) };
                    break;
        }
                case 'claimDogSkillGifts':
                    result = await require('../services/dog-skill-gifts').checkAndClaimDogSkillGifts(undefined, true);
                    break;
                case 'getPetInfo':
                    result = await require('../services/pets').getPetInfo();
                    break;
                case 'getPetPurchaseOffers':
                    result = await require('../services/pets').getPetPurchaseOffers();
                    break;
                case 'purchasePet':
                    result = await require('../services/pets').purchasePet(args[0], args[1], args[2]);
                    break;
                case 'activateDog':
                    result = await require('../services/pets').activateDog(args[0]);
                    break;
                case 'deployDog':
                    result = await require('../services/pets').deployDog(args[0]);
                    break;
                case 'withdrawDog':
                    result = await require('../services/pets').withdrawDog();
                    break;
                case 'useDogFood':
                    result = await require('../services/pets').useDogFood(args[0], args[1], args[2]);
                    break;
                case 'getPetProtectLogs':
                    result = await require('../services/pets').getProtectLogs();
                    break;
                case 'setAutomation': {
                    const payload = args && args[0] ? args[0] : {};
                    d.applyRuntimeConfig({ automation: { [payload.key]: payload.value } }, true);
                    result = d.getAutomation();
                    break;
        }
                case 'doFarmOp':
                    result = await runFarmOperation(args[0], args[1], args[2] === true); // opType, optional targetLandId
                    break;
                case 'fertilizeOwnLand':
                    result = await fertilizeOwnLand(args[0], args[1]);
                    break;
                case 'fertilizeAllOwnLands':
                    result = await require('../services/farm').fertilizeAllOwnLands(args[0], args[1]);
                    break;
                case 'buyFertilizer': {
                    const fertilizerType = args[0] || 'organic';
                    const fertilizerCount = Number(args[1]) || 0;
                    result = await autoBuyFertilizer(true, fertilizerType, fertilizerCount, args[2] === true);
                    break;
        }
                case 'checkAndBuyFertilizer': {
                    const options = args[0] || {};
                    result = await checkAndBuyFertilizerBoth(options, args[1] === true);
                    break;
        }
                case 'getAnalytics': {
                    const { getPlantRankings } = require('../services/analytics');
                    result = getPlantRankings(args[0]); // sortBy
                    break;
        }
                case 'getDailyGiftOverview':
                    result = await getDailyGiftOverview(args[0] === true);
                    break;
                case 'getRanchActivityDirectorySnapshot':
                    result = await require('../services/activity-center').getRanchActivityDirectorySnapshot();
                    break;
                case 'getActivityDirectorySnapshot':
                    result = await require('../services/activity-center').getActivityDirectorySnapshot();
                    break;
                case 'getActivityCenterSnapshot':
                    result = await require('../services/activity-center').getActivityCenterSnapshot();
                    break;
                case 'getCurrentSeasonEvent':
                    result = await require('../services/activity-center').getCurrentSeasonEvent();
                    break;
                case 'getCurrentStellarActivity':
                    result = await require('../services/activity-center').getCurrentStellarActivity();
                    break;
                case 'getCurrentStarSandShop':
                    result = await require('../services/activity-center').getCurrentStarSandShop();
                    break;
                case 'getCurrentSolarTerms':
                    result = await require('../services/activity-center').getCurrentSolarTerms();
                    break;
                case 'getCurrentQixiActivity':
                    result = await require('../services/activity-center').getCurrentQixiActivity();
                    break;
                case 'getCurrentCharityRedFlowerActivity':
                    result = await require('../services/activity-center').getCurrentCharityRedFlowerActivity();
                    break;
                case 'getPetDiary':
                    result = await require('../services/activity-center').getPetDiary();
                    break;
                case 'operatePetDiary':
                    result = await require('../services/activity-center').operatePetDiary(args[0], args[1]);
                    break;
                case 'getPetDiaryRecords':
                    result = await require('../services/activity-center').getPetDiaryRecords(args[0]);
                    break;
                case 'getPetDiaryFriend':
                    result = await require('../services/activity-center').getPetDiaryFriend(args[0]);
                    break;
                case 'claimCharityRedFlowerSeeds':
                    result = await require('../services/activity-center').claimCharityRedFlowerSeeds();
                    break;
                case 'donateCharityRedFlowerLove':
                    result = await require('../services/activity-center').donateCharityRedFlowerLove();
                    break;
                case 'claimCharityRedFlowerDailyGift':
                    result = await require('../services/activity-center').claimCharityRedFlowerDailyGift();
                    break;
                case 'claimCharityRedFlowerProgressReward':
                    result = await require('../services/activity-center').claimCharityRedFlowerProgressReward(args[0]);
                    break;
                case 'getCurrentWeatherActivity':
                    result = await require('../services/activity-center').getCurrentWeatherActivity();
                    break;
                case 'buyWeatherBottle':
                    result = await require('../services/activity-center').buyWeatherBottle(args[0]);
                    break;
                case 'collectWeatherBottle':
                    result = await require('../services/activity-center').collectWeatherBottle(args[0]);
                    break;
                case 'lightWeatherResearch':
                    result = await require('../services/activity-center').lightWeatherResearch(args[0]);
                    break;
                case 'summonWeatherRain':
                    result = await require('../services/activity-center').summonWeatherRain();
                    break;
                case 'claimBattlePassRewards':
                    result = await require('../services/activity-center').claimBattlePassRewards();
                    break;
                case 'exchangeStarSandGoods':
                    result = await require('../services/activity-center').exchangeStarSandGoods(args[0], args[1]);
                    break;
                case 'lightConstellation':
                    result = await require('../services/activity-center').lightConstellation();
                    break;
                case 'claimSolarTerm':
                    result = await require('../services/activity-center').claimSolarTerm(String(args[0] || ''));
                    break;
                case 'answerSolarTerm':
                    result = await require('../services/activity-center').answerSolarTerm(args[0], args[1], args[2]);
                    break;
                case 'getCurrentQingMeiActivity':
                    result = await require('../services/activity-center').getCurrentQingMeiActivity();
                    break;
                case 'claimQingMeiDailySeed':
                    result = await require('../services/activity-center').claimQingMeiDailySeed();
                    break;
                case 'purchaseQingMeiMallOffer':
                    result = await require('../services/activity-center').purchaseQingMeiMallOffer(args[0]);
                    break;
                case 'startQingMeiBrew':
                    result = await require('../services/activity-center').startQingMeiBrew(args[0]);
                    break;
                case 'continueQingMeiBrew':
                    result = await require('../services/activity-center').continueQingMeiBrew();
                    break;
                case 'settleQingMeiBrew':
                    result = await require('../services/activity-center').settleQingMeiBrew();
                    break;
                case 'claimQixiBridgeRewards':
                    result = await require('../services/activity-center').claimQixiBridgeRewards();
                    break;
                case 'giftQixiSachet':
                    result = await require('../services/activity-center').giftQixiSachet(args[0], args[1]);
                    break;
                case 'redeemGiftCode':
                    result = await require('../services/giftcode').redeemGiftCode(args[0]);
                    break;
                case 'exchangeWeatherCollectorBottle':
                    result = await require('../services/activity-center').exchangeWeatherCollectorBottle();
                    break;
                case 'getWeatherFriends':
                    result = await require('../services/activity-center').getWeatherFriends();
                    break;
                case 'scanWeatherFriends':
                    result = await require('../services/activity-center').scanWeatherFriends(args[0]);
                    break;
                case 'useWeatherCollectorBottle':
                    result = await require('../services/activity-center').useWeatherCollectorBottle(args[0]);
                    break;
                case 'useWeatherSummonBottle':
                    result = await require('../services/activity-center').useWeatherSummonBottle();
                    break;
                case 'useWeatherFrogBottle':
                    result = await require('../services/activity-center').useWeatherFrogBottle(args[0]);
                    break;
                case 'useWeatherCloudBottle':
                    result = await require('../services/activity-center').useWeatherCloudBottle(args[0], args[1]);
                    break;
                case 'advanceWeatherResearch':
                    result = await require('../services/activity-center').advanceWeatherResearch(args[0]);
                    break;
                case 'getAutumnActivity':
                    result = await require('../services/autumn-activities').getAutumnActivity(args[0]);
                    break;
                case 'getMugeActivity':
                    result = await require('../services/muge-activity').getMugeActivity();
                    break;
                case 'operateMugeActivity':
                    result = await require('../services/muge-activity').operateMugeActivity(args[0], args[1]);
                    break;
                case 'getMilkTeaActivity':
                    result = await require('../services/milk-tea').getMilkTeaActivity(args[0], args[1]);
                    break;
                case 'operateMilkTeaActivity':
                    result = await require('../services/milk-tea').operateMilkTeaActivity(args[0], args[1]);
                    break;
                case 'getShareRewardActivity':
                    result = await require('../services/share-reward-activity').getShareRewardActivity(args[0]);
                    break;
                case 'operateShareRewardActivity':
                    result = await require('../services/share-reward-activity').operateShareRewardActivity(args[0], args[1], args[2]);
                    break;
                case 'operateAutumnActivity':
                    result = await require('../services/autumn-activities').operateAutumnActivity(args[0], args[1], args[2]);
                    break;
                // 川蜀纪行 · 宠物旅行：服务层签名首参为 accountId 占位，worker 侧传 undefined。
                case 'getTravelActivity':
                    result = await require('../services/activity-center').getTravelActivity();
                    break;
                case 'getTravelTrip':
                    result = await require('../services/activity-center').getTravelTrip();
                    break;
                case 'getTravelMemory':
                    result = await require('../services/activity-center').getTravelMemory();
                    break;
                case 'getTravelInvites':
                    result = await require('../services/activity-center').getTravelInvites();
                    break;
                case 'getTravelCardInbox':
                    result = await require('../services/activity-center').getTravelCardInbox();
                    break;
                // 明信片社交：赠卡 / 求卡 / 收取赠卡 / 同意 / 谢绝 / 标已读（CardBookService）
                case 'giftTravelCard':
                    result = await require('../services/activity-center').giftTravelCard(undefined, args[0], args[1]);
                    break;
                case 'requestTravelCard':
                    result = await require('../services/activity-center').requestTravelCard(undefined, args[0], args[1]);
                    break;
                case 'claimTravelCardGift':
                    result = await require('../services/activity-center').claimTravelCardGift(undefined, args[0]);
                    break;
                case 'agreeTravelCardRequest':
                    result = await require('../services/activity-center').agreeTravelCardRequest(undefined, args[0]);
                    break;
                case 'declineTravelCardRequest':
                    result = await require('../services/activity-center').declineTravelCardRequest(undefined, args[0]);
                    break;
                case 'markTravelCardsRead':
                    result = await require('../services/activity-center').markTravelCardsRead(undefined, args[0]);
                    break;
                case 'claimBookProgressReward':
                    result = await require('../services/activity-center').claimBookProgressReward(undefined, args[0]);
                    break;
                case 'getTravelMap':
                    result = await require('../services/activity-center').getTravelMap();
                    break;
                case 'getTravelDiaries':
                    result = await require('../services/activity-center').getTravelDiaries();
                    break;
                case 'getTravelPass':
                    result = await require('../services/activity-center').getTravelPass();
                    break;
                case 'getTravelCardHolders':
                    result = await require('../services/activity-center').getTravelCardHolders(args[0]);
                    break;
                case 'claimTravelPass':
                    result = await require('../services/activity-center').claimTravelPass();
                    break;
                case 'placeTravelItem':
                    result = await require('../services/activity-center').placeTravelItem(undefined, args[0]);
                    break;
                case 'sendTravelInvite':
                    result = await require('../services/activity-center').sendTravelInvite(undefined, args[0]);
                    break;
                case 'claimTravelInitialItem':
                    result = await require('../services/activity-center').claimTravelInitialItem();
                    break;
                case 'claimTravelLetter':
                    result = await require('../services/activity-center').claimTravelLetter();
                    break;
                case 'claimTravelSettle':
                    result = await require('../services/activity-center').claimTravelSettle();
                    break;
                case 'buyTravelFood':
                    result = await require('../services/activity-center').buyTravelFood(undefined, args[0], args[1]);
                    break;
                case 'unlockTravelCard':
                    result = await require('../services/activity-center').unlockTravelCard(undefined, args[0]);
                    break;
                case 'withdrawTravelDog':
                    result = await require('../services/activity-center').withdrawTravelDog();
                    break;
                case 'deployTravelDog':
                    result = await require('../services/activity-center').deployTravelDog(undefined, args[0]);
                    break;
                case 'getCurrentYishuHuanfuActivity':
                    result = await require('../services/activity-center').getCurrentYishuHuanfuActivity();
                    break;
                case 'getWinterWishActivity':
                    result = await require('../services/activity-center').getWinterWishActivity();
                    break;
                case 'drawWinterWish':
                    result = await require('../services/activity-center').drawWinterWish(args[0]);
                    break;
                case 'exchangeWinterWishGoods':
                    result = await require('../services/activity-center').exchangeWinterWishGoods(args[0], args[1]);
                    break;
                case 'queryYishuHuanfuCatalog':
                    result = await require('../services/activity-center').queryYishuHuanfuCatalog();
                    break;
                case 'queryYishuHuanfuRecords':
                    result = await require('../services/activity-center').queryYishuHuanfuRecords();
                    break;
                case 'claimYishuHuanfuCommission':
                    result = await require('../services/activity-center').claimYishuHuanfuCommission();
                    break;
                case 'claimYishuHuanfuSeeds':
                    result = await require('../services/activity-center').claimYishuHuanfuSeeds();
                    break;
                case 'sellYishuHuanfuSweetPotato':
                    result = await require('../services/activity-center').sellYishuHuanfuSweetPotato(args[0], args[1]);
                    break;
                case 'queryYishuHuanfuShop':
                    result = await require('../services/activity-center').queryYishuHuanfuShop(args[0]);
                    break;
                case 'scanYishuHuanfuFriendShops':
                    result = await require('../services/activity-center').scanYishuHuanfuFriendShops(args[0]);
                    break;
                case 'exchangeYishuHuanfuGoods':
                    result = await require('../services/activity-center').exchangeYishuHuanfuGoods(args[0], args[1]);
                    break;
                case 'refreshYishuHuanfuQuote':
                    result = await require('../services/activity-center').refreshYishuHuanfuQuote();
                    break;
                case 'shareYishuHuanfuShop':
                    result = await require('../services/activity-center').shareYishuHuanfuShop();
                    break;
                case 'importYishuHuanfuShareKey':
                    result = await require('../services/activity-center').importYishuHuanfuShareKey(args[0], args[1]);
                    break;
                case 'forgetYishuHuanfuShareKey':
                    result = await require('../services/activity-center').forgetYishuHuanfuShareKey(args[0]);
                    break;
                case 'getPropsShop':
                    result = await require('../services/commerce').getPropsShop();
                    break;
                case 'purchaseProps':
                    result = await require('../services/commerce').purchaseProps(args[0], args[1], args[2]);
                    break;
                case 'getMallCatalog':
                    result = await require('../services/commerce').getMallCatalog(args[0], args[1]);
                    break;
                case 'purchaseMallProduct':
                    result = await require('../services/commerce').purchaseMallProduct(args[0], args[1], args[2], args[3]);
                    break;
                case 'getRareShop':
                    result = await require('../services/commerce').getRareShop();
                    break;
                case 'refreshRareShop':
                    result = await require('../services/commerce').refreshRareShop();
                    break;
                case 'purchaseRareShop':
                    result = await require('../services/commerce').purchaseRareShop(args[0], args[1], args[2]);
                    break;
                case 'getMysteryShop':
                    result = await require('../services/commerce').getMysteryShop();
                    break;
                case 'purchaseMysteryOffer':
                    result = await require('../services/commerce').purchaseMysteryOffer(args[0]);
                    break;
                case 'getDecorState':
                    result = await require('../services/skin-shop').getDecorState();
                    break;
                case 'getPetDecor':
                    result = await require('../services/skin-shop').getPetDecor();
                    break;
                case 'equipSkin':
                    result = await require('../services/skin-shop').equipSkin(args[0], args[1]);
                    break;
                case 'buyShopGoods':
                    result = await require('../services/skin-shop').buyShopGoods(args[0], args[1], args[2], args[3]);
                    break;
                case 'rawProto': {
                    // 调试抓包：在持有连接的 worker 线程裸发任意协议，返回原始回包 hex。
                    const { sendMsgAsync } = require('../utils/network');
                    const service = String((args && args[0]) || '');
                    const methodName = String((args && args[1]) || '');
                    const hex = String((args && args[2]) || '').replace(/[^0-9a-fA-F]/g, '');
                    const timeoutMs = Math.min(Math.max(Number(args && args[3]) || 20000, 1000), 60000);
                    if (!service || !methodName) throw new Error('rawProto: 缺少 service/method');
                    const body = Buffer.from(hex, 'hex');
                    let reply: Buffer = Buffer.alloc(0);
                    let serverErrorCode = 0;
                    let serverErrorMessage = '';
                    try {
                        const sent = await sendMsgAsync(service, methodName, body, timeoutMs);
                        reply = Buffer.from((sent && sent.body) || []);
                        serverErrorCode = Number((sent && sent.meta && sent.meta.error_code) || 0);
                    } catch (e: any) {
                        if (e && e.name === 'GatewayError') {
                            serverErrorCode = Number(e.code) || 0;
                            serverErrorMessage = String(e.errorMessage || '');
                        } else {
                            throw e;
                        }
                    }
                    result = {
                        service, method: methodName, sentLen: body.length, sentHex: body.toString('hex'),
                        replyLen: reply.length, replyHex: reply.toString('hex'), replyB64: reply.toString('base64'),
                        serverErrorCode, serverErrorMessage,
                    };
                    break;
                }
                case 'getSchedulers':
                    result = d.getSchedulerRegistrySnapshot();
                    break;
                default:
                    error = 'Unknown method';
                }
                };
                if (READ_ONLY_PANEL_METHODS.has(method)) {
                    // 只读接口不进自动化互斥队列。
                    await dispatchPanelMethod();
                } else {
                    await d.runExclusiveAutomationTask(`api:${method}`, dispatchPanelMethod, { skipGap: true });
                }
            }
        } catch (e: any) {
            error = {
                message: String(e?.message || e || 'Worker API error'),
                code: e?.code,
                errorMessage: e?.errorMessage ?? e?.error_message,
                name: String(e?.name || 'Error'),
            };
        }
        d.sendToMaster({ type: 'api_response', id, result, error });
    }
}
