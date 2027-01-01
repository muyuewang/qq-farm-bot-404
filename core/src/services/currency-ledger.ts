export {};
const path = require('node:path');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');
const ledgerStore = require('./ledger-store');
const { CONFIG } = require('../config/config');

/**
 * 货币流水：金币、点券、钻石、金豆的逐笔变化。
 *
 * 服务端推送（ItemNotify / BasicNotify / RechargeInfoNotify）不带变动原因，同一笔变化还可能被
 * 多条推送重复报告。因此这里按「余额观测」记账：每次拿到权威余额就与上次已知余额比较，差值非零
 * 才记一笔，重复推送自然得到差值 0。原因由调用方按推送到达时正在处理的请求推断后传入。
 *
 * 写入发生在账号 worker 内，读取发生在主进程 API 内，两边只通过磁盘文件交互：
 * data/currency-ledger/<账号>/<YYYY-MM-DD>.ndjson 逐行追加，state.json 保存各货币最后余额。
 */

export type LedgerCurrency = 'gold' | 'coupon' | 'diamond' | 'goldBean' | 'restaurantCoin' | 'restaurantCoupon' | 'restaurantClock';

export interface LedgerAttribution {
    key: string;
    label: string;
    /** 汇总里按「动作 + 商品」分行时展示的组名；缺省回退到 label。 */
    summary?: string;
    method?: string;
    candidates?: string[];
    /**
     * 这笔动作能产生的余额变化方向：`out` 只会扣款、`in` 只会入账、`none` 不产生四币变动（纯经验/物品）。
     * 缺省表示两者都可能（沿用旧的「显式归因优先」行为）。
     */
    direction?: 'in' | 'out' | 'none';
}

export interface LedgerEntry {
    id: string;
    ts: number;
    currency: LedgerCurrency;
    delta: number;
    balanceBefore: number;
    balanceAfter: number;
    reasonKey: string;
    reason: string;
    /** 汇总行的原因文案（不带单笔数量/价格，避免整组显示成第一笔的明细）。 */
    summaryLabel?: string;
    method?: string;
    candidates?: string[];
}

export interface RequestTrace {
    serviceName: string;
    methodName: string;
    at: number;
    /** 业务动作显式声明的归因，优先级高于按方法名推断。 */
    ledgerAttribution?: LedgerAttribution | { key: string; label: string; summary?: string; method?: string; direction?: 'in' | 'out' | 'none' };
}

const FARM_CURRENCIES: LedgerCurrency[] = ['gold', 'coupon', 'diamond', 'goldBean'];
const RESTAURANT_CURRENCIES: LedgerCurrency[] = ['restaurantCoin', 'restaurantCoupon', 'diamond', 'restaurantClock'];
const CURRENCIES: LedgerCurrency[] = [...new Set([...FARM_CURRENCIES, ...RESTAURANT_CURRENCIES])];
const RESTAURANT_ITEM_CURRENCIES: Record<number, LedgerCurrency> = {
    1034: 'restaurantCoin',
    1036: 'restaurantCoupon',
    1035: 'restaurantClock',
    1004: 'diamond',
};
const RESTAURANT_INCOME_ATTRIBUTION: Partial<Record<LedgerCurrency, LedgerAttribution>> = {
    restaurantCoin: { key: 'restaurant.income', label: '餐厅收入', summary: '餐厅收入' },
    restaurantCoupon: { key: 'restaurant.coupon_income', label: '厨神券收入', summary: '厨神券收入' },
    restaurantClock: { key: 'restaurant.clock_income', label: '时钟收入', summary: '时钟收入' },
};
const restaurantAttributionHints = new Map<string, { attribution: LedgerAttribution; expiresAt: number }>();

/** 领奖类动作完成后，若仓库余额随后出现无法逐项拆分的正向余量，优先归到该动作而不是「餐厅收入」。 */
function setRestaurantLedgerHint(accountId: string, attribution: LedgerAttribution, now: number = Date.now(), ttlMs = 15000): void {
    if (!accountId || !attribution?.key || !attribution?.label) return;
    restaurantAttributionHints.set(String(accountId), { attribution, expiresAt: now + ttlMs });
}

function consumeRestaurantLedgerHint(accountId: string, now: number = Date.now()): LedgerAttribution | null {
    const key = String(accountId);
    const hint = restaurantAttributionHints.get(key);
    restaurantAttributionHints.delete(key);
    return hint && hint.expiresAt >= now ? hint.attribution : null;
}
const NAMESPACE = 'currency-ledger';
const RETENTION_DAYS = 30;
const RECENT_WINDOW_MS = 2000;
const MAX_QUERY_LIMIT = 500;
/**
 * 不可能引起货币变化的方法：只读查询、心跳、上报、标记已读、设置与清除标记。
 * `AntiData` 是 ACE 心跳，`Mark*` / `Set*` / `Clear*` / `Report*` 都是纯状态写入，
 * 都不能拿来解释余额变化——把它们当变动原因只会让流水页出现与实际无关的条目。
 *
 * 不能再用 `Refresh*` 这种通配前缀：`ShopService.RefreshShopBuy` 是真的花钱购买，
 * 被扫进只读名单后会从归因候选里消失，流水只能显示「服务端推送」或错记到别的请求。
 * 真正只读的 `RefreshShopInfo` / `RefreshVipInfo` 逐个登记；新方法默认按写请求参与归因。
 */
const READ_ONLY_METHOD = /^(Get|All|Query|List|Fetch|Load|Check|Heartbeat|Sync|Ping|Bag|ShopInfo|TaskInfo|CareerInfoGet|AntiData|Mark|Set|Clear|Report|ClientReport|Request)/;
const NON_MONETARY_REFRESH_METHODS = new Set(['RefreshShopInfo', 'RefreshVipInfo']);

/**
 * 只在场景之间切换的请求：进入/离开好友农场、加载主场景。
 * 它们不是业务写操作，却在巡查好友时高频在途，一旦被当成「候选写请求」，
 * 几乎每条流水都会挂上 VisitService.Enter / Leave，既误导悬停说明又浪费存储。
 * 只用于归因筛选，不改变 describeMethod 对这些方法的静态中文名（旧条目仍可读）。
 */
const SCENE_ONLY_METHODS = new Set([
    'VisitService.Enter', 'VisitService.Leave', 'VisitService.EnterHomestead', 'VisitService.LeaveHomestead',
    'GlobalSceneService.PlayerSceneLogin', 'GlobalSceneService.LeaveScene', 'GlobalSceneService.EnterScene',
]);

function isSceneOnlyMethod(serviceName: unknown, methodName: unknown): boolean {
    const svc = serviceShortName(serviceName);
    const method = String(methodName || '');
    if (!method) return false;
    if (svc === 'GlobalSceneService') return true;
    return SCENE_ONLY_METHODS.has(`${svc}.${method}`);
}

/** 不能作为货币变动原因的请求：只读/心跳/上报，或纯场景切换。 */
function isNonAttributableMethod(serviceName: unknown, methodName: unknown): boolean {
    return isNonMonetaryMethod(String(methodName || ''), String(serviceName || '')) || isSceneOnlyMethod(serviceName, methodName);
}

/** `login_sync` / `server_push` / `balance_refresh` 不是经营收支，单独归入未归因，不参与经营净收益。 */
const UNATTRIBUTED_REASON_KEYS = new Set(['login_sync', 'server_push', 'balance_refresh']);
function isUnattributedReason(reasonKey: unknown): boolean {
    return UNATTRIBUTED_REASON_KEYS.has(String(reasonKey || ''));
}

const ATTRIBUTION_LOGIN_SYNC: LedgerAttribution = { key: 'login_sync', label: '登录校准（离线期间的变化）' };
const ATTRIBUTION_BALANCE_REFRESH: LedgerAttribution = { key: 'balance_refresh', label: '余额刷新（未收到推送的变化）' };
const ATTRIBUTION_SERVER_PUSH: LedgerAttribution = { key: 'server_push', label: '服务端推送（无对应请求）' };
/** 只读方法的旧兜底文案；正常不会进入流水，保留用于读取历史条目与兼容旧测试。 */
const ATTRIBUTION_READ_ONLY_FALLBACK: LedgerAttribution = { key: 'read_only_fallback', label: '其他变动（未匹配到对应请求）' };
/** 兜底：连服务名都没有中文映射，只能说明这是一笔未登记的写操作。 */
const ATTRIBUTION_UNKNOWN_METHOD: LedgerAttribution = { key: 'unknown_method', label: '其他变动（未登记的请求）' };

/** 服务名到中文，用于未登记写方法的兜底文案，避免把 `XxxService.Method` 直接露给用户。 */
const SERVICE_LABELS: Record<string, string> = {
    ItemService: '道具',
    PlantService: '种植',
    ShopService: '商店',
    CardBookService: '明信片',
    MysteryShopService: '神秘商人',
    TravelService: '宠物旅行',
    MallService: '商城',
    TaskService: '任务',
    EmailService: '邮件',
    ShareService: '分享',
    ActivityService: '活动',
    DogService: '狗狗',
    VisitService: '好友农场',
    RanchService: '牧场',
    AnimalService: '牧场动物',
    HomesteadService: '牧场建筑',
    FeedMachineService: '牧场饲料机',
    RanchLabService: '牧场培育',
    // 节令：V2 服务（GetSolarTermsV2 / AnswerSolarTerms / ClaimSolarTermsV2 / ClaimSolarSeason）
    SolarTermsV2Service: '节令',
    IllustratedService: '图鉴',
    CollectionService: '藏品',
    CloseFriendService: '密友',
    FriendService: '好友',
    GiftCodeService: '兑换码',
    GuideService: '引导',
    QQVipService: 'QQ 会员',
    SeasonService: '赛季',
    SolarTermsService: '节气',
    CareerService: '生涯',
    InteractService: '互动',
    WeatherService: '天气',
    RestaurantService: '餐厅',
    RestaurantRecipeService: '餐厅菜品',
    RestaurantStaffService: '餐厅员工',
    RestaurantStudyService: '餐厅偷师',
    RestaurantBuildService: '餐厅装修',
    RestaurantSocialService: '餐厅互动',
    RestaurantOrderService: '餐厅订单',
    UserService: '账号设置',
    GlobalSceneService: '场景',
    RandomDropService: '随机掉落',
    AceService: 'ACE 防护',
};

const METHOD_LABELS: Record<string, string> = {
    'ShopService.BuyGoods': '商店购买',
    'MallService.Purchase': '商城购买',
    'MallService.ClaimMonthCardReward': '月卡奖励',
    'ItemService.Sell': '出售',
    'ItemService.Use': '使用道具',
    'ItemService.BatchUse': '批量使用道具',
    'RestaurantRecipeService.RestockDish': '餐厅补货',
    'RestaurantRecipeService.ReplaceDish': '餐厅换菜',
    'RestaurantRecipeService.ResearchRecipe': '菜品研发',
    'RestaurantRecipeService.TrialRecipe': '餐厅试做',
    'RestaurantRecipeService.RevealRecipe': '查看配方',
    'RestaurantStaffService.HireStaff': '雇佣员工',
    'RestaurantStaffService.DismissStaff': '解雇员工',
    'RestaurantStaffService.ChangeStaffJob': '调整员工岗位',
    'RestaurantStaffService.ClaimWage': '领取餐厅工资',
    'RestaurantStaffService.ResignEmployment': '辞去兼职',
    'RestaurantStudyService.DispatchStudy': '派遣偷师',
    'RestaurantStudyService.RecallStudy': '召回偷师',
    'RestaurantStudyService.PayStudyTuition': '结清偷师学费',
    'RestaurantBuildService.SaveLayout': '保存装修',
    'RestaurantBuildService.UpgradeFurniture': '升级餐厅设施',
    'RestaurantOrderService.ProcessOrders': '处理餐厅订单',
    'RestaurantSocialService.CleanTrash': '清理餐厅垃圾',
    'RestaurantSocialService.CleanSocialItems': '清理餐厅社交物品',
    'PlantService.Plant': '种植',
    'PlantService.Harvest': '收获',
    'PlantService.Fertilize': '施肥',
    'PlantService.Farming': '一键务农',
    'PlantService.WaterLand': '浇水',
    'PlantService.RemovePlant': '铲除',
    'PlantService.PutSocialItem': '放置互动道具',
    'PlantService.UnlockLand': '解锁土地',
    'PlantService.UpgradeLand': '升级土地',
    'TaskService.ClaimTaskReward': '任务奖励',
    'TaskService.ClaimDailyReward': '活跃奖励',
    'EmailService.ClaimEmail': '邮件领取',
    'EmailService.BatchClaimEmail': '邮件批量领取',
    'ShareService.ClaimShareReward': '分享奖励',
    'QQVipService.ClaimQQVipRewards': 'QQ 会员礼包',
    'SeasonService.ClaimBattlePassRewards': '赛季通行证奖励',
    'SolarTermsService.ClaimSolarTerms': '节气奖励',
    'GuideService.ClaimWeakGuideReward': '引导奖励',
    'ActivityService.Operate': '活动操作',
    'DogService.AddFood': '狗粮投喂',
    'DogService.ActivateDog': '激活狗狗',
    'DogService.ClaimSkillGifts': '狗狗技能礼物',
    'VisitService.Enter': '访问好友农场',
    'VisitService.Leave': '离开好友农场',
    'VisitService.EnterHomestead': '访问好友牧场',
    'VisitService.LeaveHomestead': '离开好友牧场',
    // 牧场：建筑、动物、清洁。放牧类操作会消耗饲料或产出物品，必须能单独归因。
    'HomesteadService.UpgradeBuilding': '升级牧场建筑',
    'HomesteadService.ActivateFacility': '激活牧场设施',
    'HomesteadService.SpeedUpBuildingUpgrade': '沙漏加速建筑',
    'HomesteadService.CompleteBuildingUpgrade': '完成建筑升级',
    'FeedMachineService.AddFeed': '饲料机加料',
    'AnimalService.PlaceAnimal': '放置动物',
    'AnimalService.FeedAnimal': '喂养动物',
    'AnimalService.TriggerProduce': '牧场催产',
    'AnimalService.HarvestRanch': '收获牧场产出',
    'AnimalService.StealProduce': '偷取好友产出',
    'AnimalService.DonateAnimal': '放生动物',
    'RanchService.CleanAllRanch': '清理牧场',
    'RanchService.StrokeAnimal': '抚摸动物',
    'RanchService.PutHazard': '放置蚊虫',
    // 牧场培育所 / 节令 V2：写操作同样会消耗金币、点券、金豆等
    'RanchLabService.ResearchAnimal': '培育闪耀动物',
    'SolarTermsV2Service.AnswerSolarTerms': '节气答题',
    'SolarTermsV2Service.ClaimSolarTermsV2': '领取节气奖励',
    'SolarTermsV2Service.ClaimSolarSeason': '领取季度奖励',
    // 图鉴与藏品
    'IllustratedService.ClaimAllRewardsV2': '图鉴奖励',
    'IllustratedService.ClaimRanchWeightScoreRewardV2': '牧场重量奖励',
    'CollectionService.UpgradeCollection': '藏品升星',
    'CollectionService.ClaimCollectionReward': '藏品奖励',
    'CollectionService.SwitchSceneDisplay': '更换展台藏品',
    // 商店
    'ShopService.RotationBuyGoods': '集市购买',
    'ShopService.RefreshShopBuy': '稀有商店购买',
    // 宠物旅行：静态文案作为未显式标注请求与历史条目的通用兜底
    'TravelService.BuyGoods': '购买行囊食物',
    'TravelService.ClaimLetter': '领取宠物来信',
    'TravelService.ClaimSettle': '领取游历结算',
    'TravelService.ClaimInitialItem': '领取出行初始道具',
    'TravelService.PlaceItem': '宠物出发',
    'TravelService.SendInvite': '邀请同游',
    'CardBookService.UnlockCardByFragment': '碎片解锁明信片',
    'CardBookService.ClaimCardGift': '收取好友赠卡',
    'CardBookService.AgreeCardRequest': '同意好友求卡',
    'CardBookService.RejectCardRequest': '谢绝好友求卡',
    'CardBookService.ClearNewCards': '新明信片标为已读',
    'CardBookService.ClaimBookProgressReward': '领取明信片图鉴奖励',
    'CardBookService.GiftCard': '赠送明信片',
    'CardBookService.RequestCard': '向好友索要明信片',
    // 神秘商人：真实写请求走 sendMsgNoReply，同样需要显式归因
    'MysteryShopService.Buy': '神秘商人购买',
    // 任务
    'TaskService.BatchClaimTaskReward': '批量任务奖励',
    // 道具与邮件
    'ItemService.LockItems': '锁定道具',
    'ItemService.UnlockItems': '解锁道具',
    'EmailService.BatchDeleteEmail': '批量删除邮件',
    // 好友与密友
    'FriendService.AcceptFriends': '通过好友申请',
    'FriendService.RejectFriends': '拒绝好友申请',
    'FriendService.DelFriend': '删除好友',
    'CloseFriendService.ApplyCloseFriend': '申请密友',
    'CloseFriendService.AcceptCloseFriend': '通过密友申请',
    'CloseFriendService.RejectCloseFriend': '拒绝密友申请',
    'CloseFriendService.DissolveCloseFriend': '解除密友关系',
    'CloseFriendService.ClaimCloseFriendReward': '密友奖励',
    'DogService.WithdrawDog': '收回看护犬',
    'DogService.DeployDog': '派驻看护犬',
    // 其他
    'GiftCodeService.RedeemGiftCode': '兑换码',
};

// ============ 公共工具 ============

const { accountKey, dateKeyOf } = ledgerStore;

function isCurrency(value: unknown): value is LedgerCurrency {
    return CURRENCIES.includes(value as LedgerCurrency);
}

/** 服务全名取最后一段：`gamepb.shoppb.ShopService` → `ShopService`。 */
function serviceShortName(serviceName: unknown): string {
    return String(serviceName || '').split('.').pop() || '';
}

/** 是否为不可能引起货币变化的方法（只读查询、心跳、上报、标记已读等）。 */
function isNonMonetaryMethod(methodName: string, serviceName = ''): boolean {
    const name = String(methodName || '');
    if (!name) return false;
    const svc = serviceShortName(serviceName);
    // 已登记为写操作的方法永远不按前缀当只读（RefreshShopBuy 不能再看方法名被误杀）
    if (svc && Object.hasOwn(METHOD_LABELS, `${svc}.${name}`)) return false;
    return NON_MONETARY_REFRESH_METHODS.has(name) || READ_ONLY_METHOD.test(name);
}

/**
 * 方法名转中文归因。未登记的方法不再把 `XxxService.Method` 露给用户：
 * 真写操作按服务名给「XX操作」兜底；连服务名都不认识的给「未登记的请求」。
 */
function describeMethod(serviceName: string, methodName: string): LedgerAttribution {
    const svc = serviceShortName(serviceName);
    const method = `${svc}.${methodName || ''}`;
    const known = METHOD_LABELS[method];
    if (known) return { key: method, label: known, method };
    if (isNonMonetaryMethod(methodName, serviceName)) return { ...ATTRIBUTION_READ_ONLY_FALLBACK, method };
    const service = SERVICE_LABELS[svc];
    return { key: method, label: service ? `${service}操作` : ATTRIBUTION_UNKNOWN_METHOD.label, method };
}

/** 请求显式归因规范化；缺方法名时用实际发送的请求补上，便于悬停排查。 */
function explicitAttributionOf(trace: RequestTrace): LedgerAttribution | null {
    const hint = trace?.ledgerAttribution;
    if (!hint) return null;
    // 声明「不产生四币变动」的动作（收获、帮收、免费礼包）不是余额变化的原因，
    // 不能作为显式归因压过其它请求；仍按普通写请求参与下面的写请求推断。
    if (hint.direction === 'none') return null;
    const key = String(hint.key || '').trim();
    const label = String(hint.label || '').trim();
    if (!key || !label) return null;
    const method = String(hint.method || '').trim()
        || (trace.methodName ? `${serviceShortName(trace.serviceName)}.${trace.methodName}` : '');
    const out: LedgerAttribution = { key, label };
    if (hint.summary) out.summary = String(hint.summary);
    if (method) out.method = method;
    if (hint.direction === 'in' || hint.direction === 'out') out.direction = hint.direction;
    return out;
}

/** 余额变化方向与显式归因声明的方向是否相容：未声明方向的旧归因一律相容。 */
function directionCompatible(attribution: LedgerAttribution, direction?: 'in' | 'out'): boolean {
    if (!direction) return true;
    if (!attribution.direction) return true;
    return attribution.direction === direction;
}

/** 声明「不产生四币变动」的动作（direction:'none'）：不进入候选，也不参与写请求推断。 */
function isNonCausalTrace(trace: RequestTrace): boolean {
    return trace?.ledgerAttribution?.direction === 'none';
}

function newestFirst(a: RequestTrace, b: RequestTrace): number {
    return (Number(b.at) || 0) - (Number(a.at) || 0);
}

function withCandidates(primary: LedgerAttribution, chosen: RequestTrace, all: RequestTrace[]): LedgerAttribution {
    const candidates = all
        .filter(item => item !== chosen)
        .filter(item => !isNonCausalTrace(item))
        .filter(item => explicitAttributionOf(item) || !isNonAttributableMethod(item.serviceName || '', item.methodName))
        .map(item => explicitAttributionOf(item)?.method || describeMethod(item.serviceName, item.methodName).method)
        .filter(Boolean)
        .filter((method, index, list) => list.indexOf(method) === index)
        .slice(0, 3);
    return candidates.length > 0 ? { ...primary, candidates } : primary;
}

/**
 * 推送不带原因，只能看它到达时网关上在处理哪些请求：服务端通常先推送物品变化再回包，
 * 所以优先取仍在等待回包的请求，其次取 2 秒内刚完成的请求。
 *
 * 优先级：在途显式归因 > 最近显式归因 > 写请求（在途优先于刚完成）> 服务端推送。
 * 显式归因是业务动作在发请求时直接声明的，不受方法名前缀判定影响。
 * 后台巡检（AllLands / AllCells / GetIllustratedListV2 / AntiData）与心跳仍被排除，
 * 避免刚完成的收获、出售、领奖被误记成「查询土地」。
 */
function pickAttribution(pending: RequestTrace[], recent: RequestTrace[], now: number, direction?: 'in' | 'out'): LedgerAttribution {
    const pendingTraces = (Array.isArray(pending) ? pending : []).filter(item => item && item.methodName);
    const recentTraces = (Array.isArray(recent) ? recent : [])
        .filter(item => item && item.methodName && now - (Number(item.at) || 0) <= RECENT_WINDOW_MS);

    const explicitForDirection = (item: RequestTrace) => {
        const explicit = explicitAttributionOf(item);
        return explicit && directionCompatible(explicit, direction) ? explicit : null;
    };
    const pendingExplicit = pendingTraces.filter(item => explicitForDirection(item)).sort(newestFirst);
    if (pendingExplicit.length > 0) {
        return withCandidates(explicitForDirection(pendingExplicit[0])!, pendingExplicit[0], pendingTraces);
    }
    const recentExplicit = recentTraces.filter(item => explicitForDirection(item)).sort(newestFirst);
    if (recentExplicit.length > 0) {
        return withCandidates(explicitForDirection(recentExplicit[0])!, recentExplicit[0], recentTraces);
    }

    const rank = (list: RequestTrace[]) => list
        .slice()
        .sort((a, b) => {
            const readA = isNonAttributableMethod(a.serviceName || '', a.methodName) ? 1 : 0;
            const readB = isNonAttributableMethod(b.serviceName || '', b.methodName) ? 1 : 0;
            return readA - readB || b.at - a.at;
        });
    const writesOf = (list: RequestTrace[]) => rank(list)
        .filter(item => !isNonCausalTrace(item))
        .filter(item => !isNonAttributableMethod(item.serviceName || '', item.methodName));
    const pendingWrites = writesOf(pendingTraces);
    const recentWrites = writesOf(recentTraces);
    const chosen = pendingWrites.length > 0 ? pendingWrites : recentWrites;
    if (chosen.length === 0) return { ...ATTRIBUTION_SERVER_PUSH };
    const primary = describeMethod(chosen[0].serviceName, chosen[0].methodName);
    const candidates = chosen.slice(1, 4).map(item => describeMethod(item.serviceName, item.methodName).method!);
    return candidates.length > 0 ? { ...primary, candidates } : primary;
}

// ============ 写入（账号 worker 内） ============

interface WriterState {
    balances: Partial<Record<LedgerCurrency, number>>;
    seen: Set<LedgerCurrency>;
}

const writers: Map<string, WriterState> = new Map();
let sequence = 0;

function statePath(accountId: string): string {
    return path.join(ledgerStore.namespaceDir(NAMESPACE, accountId), 'state.json');
}

function writerFor(accountId: string): WriterState {
    let state = writers.get(accountId);
    if (!state) {
        const saved = readJsonFile(statePath(accountId), () => ({}));
        const balances: Partial<Record<LedgerCurrency, number>> = {};
        for (const currency of CURRENCIES) {
            const value = Number(saved?.balances?.[currency]);
            if (Number.isFinite(value) && value >= 0) balances[currency] = value;
        }
        state = { balances, seen: new Set() };
        writers.set(accountId, state);
    }
    return state;
}

function saveState(accountId: string, state: WriterState, now: number): void {
    writeJsonFileAtomic(statePath(accountId), { balances: state.balances, updatedAt: now }, 0);
}

/**
 * 记录一次权威余额。与上次已知余额不同时追加一笔流水并返回它，否则返回 null。
 * 本次进程内首次观测到某货币时，差值来自离线期间（手机上操作等），统一标为登录校准。
 */
function observeBalance(accountId: string, currency: LedgerCurrency, balance: number, attribution?: LedgerAttribution | null, now: number = Date.now()): LedgerEntry | null {
    try {
        const nextBalance = Number(balance);
        if (!accountId || !isCurrency(currency) || !Number.isFinite(nextBalance) || nextBalance < 0) return null;
        const state = writerFor(accountId);
        const previous = state.balances[currency];
        const firstInSession = !state.seen.has(currency);
        state.seen.add(currency);
        state.balances[currency] = nextBalance;
        if (currency === 'restaurantCoin' || currency === 'restaurantCoupon') {
            try {
                const { observeRestaurantCurrency } = require('./stats');
                observeRestaurantCurrency(currency, nextBalance);
            } catch { /* 统计旁路失败不影响流水 */ }
        }
        if (previous === undefined) {
            saveState(accountId, state, now);
            return null;
        }
        const delta = nextBalance - previous;
        if (delta === 0) return null;
        const reason = firstInSession ? ATTRIBUTION_LOGIN_SYNC : (attribution || ATTRIBUTION_SERVER_PUSH);
        const entry: LedgerEntry = {
            id: `${now}-${process.pid}-${++sequence}`,
            ts: now,
            currency,
            delta,
            balanceBefore: previous,
            balanceAfter: nextBalance,
            reasonKey: reason.key,
            reason: reason.label,
        };
        if (reason.method) entry.method = reason.method;
        if (reason.summary) entry.summaryLabel = reason.summary;
        if (reason.candidates && reason.candidates.length > 0) entry.candidates = reason.candidates;
        ledgerStore.pruneBefore(NAMESPACE, accountId, now, RETENTION_DAYS);
        ledgerStore.appendEntry(NAMESPACE, accountId, now, entry);
        saveState(accountId, state, now);
        return entry;
    } catch {
        // 流水只是旁路记录，任何磁盘错误都不能影响推送处理
        return null;
    }
}

/**
 * 只有增量的推送：仅在本次进程已建立可信余额后才换算成余额记账；
 * 登录后背包尚未初始化时 userState 里的点券/金豆还是 0，不能拿来当基线。
 */
function observeDelta(accountId: string, currency: LedgerCurrency, delta: number, attribution?: LedgerAttribution | null, now: number = Date.now()): LedgerEntry | null {
    const change = Number(delta);
    if (!accountId || !isCurrency(currency) || !Number.isFinite(change) || change === 0) return null;
    const state = writerFor(accountId);
    const previous = state.balances[currency];
    if (previous === undefined || !state.seen.has(currency)) return null;
    return observeBalance(accountId, currency, Math.max(0, previous + change), attribution, now);
}

/** 用餐厅仓库快照建立/校准美食金币、厨神券、时钟余额。 */
function observeRestaurantBag(accountId: string, items: any[], attribution?: LedgerAttribution | null): void {
    if (!accountId) return;
    const hint = consumeRestaurantLedgerHint(accountId);
    for (const item of Array.isArray(items) ? items : []) {
        const id = Number(item?.itemId ?? item?.id ?? item?.item_id);
        const currency = RESTAURANT_ITEM_CURRENCIES[id];
        const count = Number(item?.count);
        if (!currency || !Number.isFinite(count) || count < 0) continue;
        const state = writerFor(accountId);
        const previous = state.balances[currency];
        const seen = state.seen.has(currency);
        // 基线已建立后，仓库余额的正向增量（订单/离线售卖等）统一归为餐厅收入，
        // 避免只显示「余额刷新」；负向未归因变化仍按余额刷新处理。
        const income = seen && previous !== undefined && count > previous
            ? hint || RESTAURANT_INCOME_ATTRIBUTION[currency]
            : undefined;
        observeBalance(accountId, currency, count, income || attribution || ATTRIBUTION_BALANCE_REFRESH);
    }
}

/** 把一次已确认餐厅操作消耗/获得的餐厅货币记账；钻石沿用全局充值通知记账，避免重复。 */
function applyRestaurantCurrencyDeltas(
    accountId: string,
    costs: any[],
    rewards: any[],
    attribution: LedgerAttribution,
    now: number = Date.now(),
): void {
    if (!accountId) return;
    const totals = new Map<LedgerCurrency, number>();
    const add = (list: any[], sign: number) => {
        for (const item of Array.isArray(list) ? list : []) {
            const id = Number(item?.itemId ?? item?.id);
            const currency = id === 1004 ? undefined : RESTAURANT_ITEM_CURRENCIES[id];
            const amount = Math.abs(Number(item?.amount ?? item?.count));
            if (!currency || !Number.isFinite(amount) || amount <= 0) continue;
            totals.set(currency, (totals.get(currency) || 0) + sign * amount);
        }
    };
    add(costs, -1);
    add(rewards, 1);
    for (const [currency, delta] of totals) {
        if (delta === 0) continue;
        const state = writerFor(accountId);
        if (!state.seen.has(currency)) {
            // 进程刚启动、还没读仓库时，只要上次真人运行留下过余额基线，也能先把
            // 已确认的餐厅收入/支出归到具体动作；首次运行没有基线则留给仓库首次观测。
            if (state.balances[currency] === undefined) continue;
            state.seen.add(currency);
        }
        observeDelta(accountId, currency, delta, attribution, now);
    }
}

function resetLedgerWritersForTest(): void {
    writers.clear();
    restaurantAttributionHints.clear();
    ledgerStore.resetPrunedStateForTest();
}

// ============ 读取（主进程 API） ============

export interface LedgerQuery {
    days?: number;
    currency?: string;
    /** 读取范围：farm（默认，农场/牧场四货币）或 restaurant（餐厅货币） */
    scope?: string;
    limit?: number;
    before?: string;
    now?: number;
    /** 只看某个归因分组（reasonKey）；空串或缺省表示全部 */
    reason?: string;
    /** 对原因文案 / 汇总组名 / 方法名做不区分大小写的包含匹配；空串或缺省表示不过滤 */
    keyword?: string;
}

interface ReasonSummary {
    reasonKey: string;
    reason: string;
    income: number;
    expense: number;
    count: number;
}

interface CurrencySummary {
    /** 全部条目（含未归因），保持旧字段语义不变 */
    income: number;
    expense: number;
    net: number;
    count: number;
    reasons: ReasonSummary[];
    /** 经营口径：排除登录校准 / 服务端推送 / 余额刷新这些未归因项 */
    operating: MetricBucket;
    /** 未归因项：登录校准（离线期间的变化）、服务端推送、余额刷新 */
    unattributed: MetricBucket;
}

interface MetricBucket {
    income: number;
    expense: number;
    net: number;
    count: number;
    reasons: ReasonSummary[];
}

function emptyBucket(): MetricBucket {
    return { income: 0, expense: 0, net: 0, count: 0, reasons: [] };
}

function accumulate(bucket: MetricBucket, reasonMaps: Map<string, ReasonSummary>, entry: LedgerEntry): void {
    const reason = reasonMaps.get(entry.reasonKey) || {
        reasonKey: entry.reasonKey,
        reason: entry.summaryLabel || entry.reason,
        income: 0,
        expense: 0,
        count: 0,
    };
    if (entry.delta > 0) {
        bucket.income += entry.delta;
        reason.income += entry.delta;
    } else {
        bucket.expense += -entry.delta;
        reason.expense += -entry.delta;
    }
    bucket.count += 1;
    reason.count += 1;
    reasonMaps.set(entry.reasonKey, reason);
}

function finishBucket(bucket: MetricBucket, reasonMaps: Map<string, ReasonSummary>): void {
    bucket.net = bucket.income - bucket.expense;
    bucket.reasons = Array.from(reasonMaps.values())
        .sort((a, b) => (b.expense + b.income) - (a.expense + a.income));
}

function summarize(entries: LedgerEntry[]): Record<string, CurrencySummary> {
    const summary: Record<string, any> = {};
    const reasonMaps: Record<string, Map<string, ReasonSummary>> = {};
    const operatingMaps: Record<string, Map<string, ReasonSummary>> = {};
    const unattributedMaps: Record<string, Map<string, ReasonSummary>> = {};
    for (const entry of entries) {
        const bucket = summary[entry.currency] || (summary[entry.currency] = {
            income: 0, expense: 0, net: 0, count: 0, reasons: [],
            operating: emptyBucket(), unattributed: emptyBucket(),
        });
        const reasons = reasonMaps[entry.currency] || (reasonMaps[entry.currency] = new Map());
        accumulate(bucket, reasons, entry);
        const target = isUnattributedReason(entry.reasonKey) ? 'unattributed' : 'operating';
        const maps = target === 'unattributed' ? unattributedMaps : operatingMaps;
        const map = maps[entry.currency] || (maps[entry.currency] = new Map());
        accumulate(bucket[target], map, entry);
    }
    for (const currency of Object.keys(summary)) {
        finishBucket(summary[currency], reasonMaps[currency]);
        finishBucket(summary[currency].operating, operatingMaps[currency] || new Map());
        finishBucket(summary[currency].unattributed, unattributedMaps[currency] || new Map());
    }
    return summary;
}

/**
 * 历史流水兼容（只改变读取时的展示字段，不改磁盘上的原始条目）：
 * - 旧兜底逻辑可能直接写裸英文方法名（label = method），读取时按当前映射重新解析；
 * - 旧版本把写操作记成「其他变动（未匹配到对应请求）」：方法名已登记为具体写操作时按新映射重解析，
 *   依然查不到文案的（未知服务 / 只读兜底）保持原样，不做猜测；
 * - 偷取好友作物走的是 PlantService.Harvest，被护主犬看护扣金币时旧账记成了「收获」（且只可能是负数）；
 *   读取时把金币负数的那部分重解析为偷取扣款，正数/其它币种/其它情况保持「收获」；
 * - 买种子的扣款曾因 ShopService.BuyGoods 与 PlantService.Plant 紧邻被记成「种植」：金币负数交给调用方
 *   提供的 `legacySeedPurchase` 查询（按时间与金额匹配农场流水的 buy_seed）确认后才改名为购买种子，
 *   匹配不上就不动。
 */
export interface FriendlyReasonContext {
    /** 返回匹配到的历史买种子记录；没有匹配返回 null */
    legacySeedPurchase?: (entry: LedgerEntry) => { seedId?: number; seedName?: string; count?: number; totalCost?: number } | null;
    /** 返回该笔正数金币/金豆是否其实来自紧随收获/偷取之后的出售入账 */
    saleProceeds?: (entry: LedgerEntry) => boolean;
}

const ATTRIBUTION_STEAL_HARVEST: LedgerAttribution = { key: 'steal.harvest', label: '偷取好友作物（被护主犬看护扣款）', summary: '偷取好友作物' };
const ATTRIBUTION_FARM_BUY_SEED_PREFIX = '农场 购买种子';
/** 2026-12-28 版新写入的显式收获/偷取归因键（自动/手工两种）。 */
const HARVEST_EXPLICIT_KEY = /^(farm|steal)\.(auto|manual)\.harvest$/;

/**
 * 读取时把自动/手工两种来源的键合并到同一业务分组，方便按「偷取好友作物」/「购买种子「X」」整体汇总与筛选：
 * - `steal.auto.harvest` / `steal.manual.harvest` → `steal.harvest`
 * - `help.auto.harvest` / `help.manual.harvest` → `help.harvest`
 * - `farm.auto.buy_seed:20100` / `farm.manual.buy_seed:20100` → `farm.buy_seed:20100`
 * 只改展示用的 reasonKey（及沿用已有 summaryLabel），不改原始条目、不合并别的域。
 */
function normalizeReasonGroup(entry: LedgerEntry): LedgerEntry {
    const key = String(entry.reasonKey || '');
    let folded = key;
    if (/^steal\.(auto|manual)\.harvest$/.test(key)) folded = 'steal.harvest';
    else if (/^help\.(auto|manual)\.harvest$/.test(key)) folded = 'help.harvest';
    else if (/^farm\.(auto|manual)\.buy_seed:/.test(key)) folded = key.replace(/^farm\.(auto|manual)\./, 'farm.');
    return folded === key ? entry : { ...entry, reasonKey: folded };
}

function friendlyReason(entry: LedgerEntry, context?: FriendlyReasonContext): LedgerEntry {
    const label = String(entry.reason || '');
    if (!label) return entry;
    if (!/[\u4e00-\u9fa5]/.test(label)) {
        const match = /^([A-Za-z0-9]+Service)\.([A-Za-z0-9_]+)$/.exec(label);
        if (!match) return entry;
        const resolved = describeMethod(match[1], match[2]);
        if (resolved.label === label) return entry;
        return { ...entry, reasonKey: resolved.key, reason: resolved.label };
    }
    if (label === ATTRIBUTION_READ_ONLY_FALLBACK.label || label === ATTRIBUTION_UNKNOWN_METHOD.label) {
        const method = /^([A-Za-z0-9]+Service)\.([A-Za-z0-9_]+)$/.exec(String(entry.method || ''));
        if (!method) return entry;
        const resolved = describeMethod(method[1], method[2]);
        // 仍解析不出具体业务文案（未知服务、只读兜底、或解析结果与原标签相同）就不改写，保持旧兜底
        if (resolved.label === label || resolved.label === ATTRIBUTION_READ_ONLY_FALLBACK.label || resolved.label === ATTRIBUTION_UNKNOWN_METHOD.label) return entry;
        return { ...entry, reasonKey: resolved.key, reason: resolved.label };
    }
    // 旧账：偷取好友作物被护主犬看护扣除的金币被记成了「收获」（只可能是金币负数）
    if (entry.reasonKey === 'PlantService.Harvest' && entry.currency === 'gold' && Number(entry.delta) < 0) {
        return {
            ...entry,
            reasonKey: ATTRIBUTION_STEAL_HARVEST.key,
            reason: ATTRIBUTION_STEAL_HARVEST.label,
            summaryLabel: ATTRIBUTION_STEAL_HARVEST.summary,
            method: entry.method || 'PlantService.Harvest',
        };
    }
    // 2026-12-28 凌晨版写入的显式收获/偷取归因：显式归因压过了正在进行的出售请求，
    // 把紧随其后的出售入账记成了「收获/偷取」。收获本身不产生金币/金豆：凡带显式收获/偷取键的正数金币/金豆，
    // 只要同账号农场流水里有「几乎同时、金额吻合」的出售记录，就改回出售；匹配不上保持原样（绝不误伤）。
    if (HARVEST_EXPLICIT_KEY.test(String(entry.reasonKey || '')) && Number(entry.delta) > 0
        && (entry.currency === 'gold' || entry.currency === 'goldBean') && context?.saleProceeds?.(entry)) {
        return {
            ...entry,
            reasonKey: 'ItemService.Sell',
            reason: '出售',
            summaryLabel: undefined,
            method: 'ItemService.Sell',
            candidates: undefined,
        };
    }
    // 旧账：买种子扣款被记成「种植」——必须能从农场流水匹配到同额同刻的 buy_seed 才改名
    if (entry.reasonKey === 'PlantService.Plant' && entry.currency === 'gold' && Number(entry.delta) < 0 && context?.legacySeedPurchase) {
        const matched = context.legacySeedPurchase(entry);
        if (matched) {
            const seedName = String(matched.seedName || '');
            if (seedName) {
                const amount = Math.abs(Number(entry.delta));
                const count = Number(matched.count) || 0;
                return {
                    ...entry,
                    reasonKey: `farm.buy_seed:${Number(matched.seedId) || 0}`,
                    reason: `${ATTRIBUTION_FARM_BUY_SEED_PREFIX}「${seedName}」×${count}（金币 ${amount}）`,
                    summaryLabel: `${ATTRIBUTION_FARM_BUY_SEED_PREFIX}「${seedName}」`,
                    method: 'ShopService.BuyGoods',
                };
            }
        }
    }
    return entry;
}

/** 历史「种植」扣款 → 农场流水里买种子记录的匹配器（同账号、金额一致、时间相差 20 秒内取最近一条）。 */
function buildLegacySeedPurchaseMatcher(accountId: string, startKey: string, entries: LedgerEntry[]): FriendlyReasonContext['legacySeedPurchase'] {
    const need = entries.some(entry => entry.reasonKey === 'PlantService.Plant' && entry.currency === 'gold' && Number(entry.delta) < 0);
    if (!need) return undefined;
    let farmEntries: any[] = [];
    try {
        farmEntries = ledgerStore.readEntries('farm-ledger', accountId, startKey, (entry: any) => entry && entry.op === 'buy_seed');
    } catch {
        return undefined;
    }
    if (!farmEntries.length) return undefined;
    const buySeeds = farmEntries
        .map((row: any) => ({ ts: Number(row.ts) || 0, seedId: Number(row.seedId) || 0, seedName: String(row.seedName || ''), count: Number(row.count) || 0, totalCost: Number(row.totalCost) || 0 }))
        .filter(row => row.ts > 0 && row.totalCost > 0 && row.seedName);
    if (!buySeeds.length) return undefined;
    return (entry: LedgerEntry) => {
        const amount = Math.abs(Number(entry.delta));
        let best: typeof buySeeds[number] | null = null;
        let bestGap = Infinity;
        for (const row of buySeeds) {
            if (Math.abs(row.totalCost - amount) > Math.max(1, Math.round(row.totalCost * 0.02))) continue;
            const gap = Math.abs(row.ts - Number(entry.ts));
            if (gap <= 20000 && gap < bestGap) { best = row; bestGap = gap; }
        }
        return best;
    };
}

/**
 * 2026-12-28 凌晨版错账的匹配器：带显式收获/偷取键的正数金币/金豆其实是紧随其后的出售入账。
 * 证据（满足任一才算，绝不凭「harvest 出正数」就改）：
 * - 该条的候选里有 `ItemService.Sell`（当时出售请求在途或刚完成，被显式收获归因抢走）；
 * - 或同账号农场流水在 ±1.5 秒内有 `sell` 记录，金币金额与扣掉 3168 这类种子价差后吻合（±2% 或 ±5000 内）。
 * 金豆行金额很小、是出售同时附带的入账，只要 ±1.5 秒内有 sell 或候选含 Sell 就归出售。
 */
function buildSaleProceedsMatcher(accountId: string, startKey: string, entries: LedgerEntry[]): FriendlyReasonContext['saleProceeds'] {
    const suspects = entries.filter(entry => HARVEST_EXPLICIT_KEY.test(String(entry.reasonKey || '')) && Number(entry.delta) > 0
        && (entry.currency === 'gold' || entry.currency === 'goldBean'));
    if (!suspects.length) return undefined;
    let sells: Array<{ ts: number; gold: number }> = [];
    try {
        sells = ledgerStore.readEntries('farm-ledger', accountId, startKey, (entry: any) => entry && entry.op === 'sell')
            .map((row: any) => ({ ts: Number(row.ts) || 0, gold: Number(row.goldEarned) || 0 }))
            .filter(row => row.ts > 0);
    } catch {
        sells = [];
    }
    return (entry: LedgerEntry) => {
        const candidates = Array.isArray(entry.candidates) ? entry.candidates : [];
        if (candidates.includes('ItemService.Sell')) return true;
        if (!sells.length) return false;
        const amount = Number(entry.delta);
        const near = sells.filter(sell => Math.abs(sell.ts - Number(entry.ts)) <= 1500);
        if (!near.length) return false;
        if (entry.currency === 'goldBean') return true;
        return near.some((sell) => {
            const diff = Math.abs(sell.gold - amount);
            // 余额通知可能比回包早到几十到几百毫秒，金额偶尔会差一笔种子价（净额推送），用 2% 或 5000 的较小容差兜住
            return diff <= Math.max(1, Math.min(Math.round(sell.gold * 0.02), 5000));
        });
    };
}

function matchesKeyword(entry: LedgerEntry, keyword: string): boolean {
    if (!keyword) return true;
    const needle = keyword.toLowerCase();
    const hay = [entry.reason, entry.summaryLabel, entry.method, entry.reasonKey]
        .filter(Boolean).join('\n').toLowerCase();
    return hay.includes(needle);
}

/**
 * reason 筛选匹配。除精确 reasonKey 外支持两种分组写法：
 * - `prefix:<reasonKey>`：按 reasonKey 前缀（例如历史「收获」的旧分组覆盖正数收获 + 已重解析为偷取的负数）；
 * - `<业务键>:*`：按冒号前的业务前缀（例如 `farm.buy_seed:*` 合并所有种子的重解析记录）。
 */
function matchesReasonFilter(reasonKey: string, filter: string): boolean {
    const key = String(reasonKey || '');
    if (filter.startsWith('prefix:')) {
        const prefix = filter.slice('prefix:'.length);
        if (key.startsWith(prefix)) return true;
        // 旧账「收获」金币负数读取时已重解析为偷取扣款：合并筛选也要把它带上
        return prefix === 'PlantService.Harvest' && key === 'steal.harvest';
    }
    if (filter.endsWith(':*')) return key.startsWith(`${filter.slice(0, -1)}`);
    return key === filter;
}

function readLedger(accountId: string, query: LedgerQuery = {}) {
    const now = Number.isFinite(Number(query.now)) ? Number(query.now) : Date.now();
    const days = ledgerStore.clampInt(query.days, 1, RETENTION_DAYS, 1);
    const limit = ledgerStore.clampInt(query.limit, 1, MAX_QUERY_LIMIT, 100);
    const currency = isCurrency(query.currency) ? query.currency : '';
    const scopeCurrencies = query.scope === 'restaurant'
        ? RESTAURANT_CURRENCIES
        : query.scope === 'farm' ? FARM_CURRENCIES : CURRENCIES;
    const reasonFilter = String(query.reason || '').trim();
    const keyword = String(query.keyword || '').trim().slice(0, 80);
    const startKey = dateKeyOf(now - (days - 1) * ledgerStore.DAY_MS);

    let entries: LedgerEntry[] = ledgerStore.readEntries(NAMESPACE, accountId, startKey, (entry: any) => scopeCurrencies.includes(entry.currency));
    if (currency) entries = entries.filter(entry => entry.currency === currency);
    const legacySeedPurchase = buildLegacySeedPurchaseMatcher(accountId, startKey, entries);
    const saleProceeds = buildSaleProceedsMatcher(accountId, startKey, entries);
    entries = entries.map(entry => normalizeReasonGroup(friendlyReason(entry, { legacySeedPurchase, saleProceeds })));
    entries.sort((a, b) => (b.ts - a.ts) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
    // 汇总覆盖整个时间范围（币种筛选之内），不随原因/关键字收窄——筛选标签上的笔数不能跟着变
    const summary = summarize(entries);
    const reasonOptions = Object.entries(summary).flatMap(([cur, bucket]) =>
        bucket.reasons.map(reason => ({ currency: cur, reasonKey: reason.reasonKey, reason: reason.reason, count: reason.count, unattributed: isUnattributedReason(reason.reasonKey) })));
    // 历史兼容选项：旧账里被记成「收获」的偷取扣款读取时已重解析为 steal.harvest；
    // 想一次筛出「历史上被记成收获的全部金币行」（正数收获 + 全部偷取扣款，含新写入的显式归因）用该前缀选项。
    const goldReasons = summary.gold?.reasons || [];
    const legacyHarvestCount = goldReasons.find((r: any) => r.reasonKey === 'PlantService.Harvest')?.count || 0;
    const stealReason = goldReasons.find((r: any) => r.reasonKey === 'steal.harvest');
    if (stealReason) {
        reasonOptions.push({
            currency: 'gold', reasonKey: `prefix:PlantService.Harvest`, reason: '收获（正数收获 + 历史误记为收获的偷取扣款）',
            count: legacyHarvestCount + stealReason.count, unattributed: false,
        });
    }
    let filtered = entries;
    if (reasonFilter) filtered = filtered.filter(entry => matchesReasonFilter(entry.reasonKey, reasonFilter));
    if (keyword) filtered = filtered.filter(entry => matchesKeyword(entry, keyword));

    // 游标失效（超出保留期被清理、筛选范围变化等）时返回空页并标记 cursorInvalid，
    // 调用方据此重新从首页拉取，而不是把它当成「确实没有更多数据」。
    const page = ledgerStore.paginate(filtered, limit, query.before);
    const timeZone = String(CONFIG.timeZone || '');
    // 每条明细附带服务器时区的所属日期，前端按天分组时与服务端切天口径一致
    const pageEntries = page.entries.map(entry => ({ ...entry, day: dateKeyOf(entry.ts) }));
    return {
        days,
        startDate: startKey,
        today: dateKeyOf(now),
        currency,
        reason: reasonFilter,
        keyword,
        matched: filtered.length,
        timeZone,
        entries: pageEntries,
        hasMore: page.hasMore,
        cursorInvalid: page.cursorInvalid,
        nextCursor: page.nextCursor,
        summary,
        reasonOptions,
    };
}

module.exports = {
    ATTRIBUTION_BALANCE_REFRESH,
    ATTRIBUTION_LOGIN_SYNC,
    ATTRIBUTION_UNKNOWN_METHOD,
    CURRENCIES,
    RETENTION_DAYS,
    accountKey,
    dateKeyOf,
    describeMethod,
    friendlyReason,
    isNonMonetaryMethod,
    isSceneOnlyMethod,
    isUnattributedReason,
    observeBalance,
    observeDelta,
    observeRestaurantBag,
    applyRestaurantCurrencyDeltas,
    setRestaurantLedgerHint,
    pickAttribution,
    readLedger,
    resetLedgerWritersForTest,
    UNATTRIBUTED_REASON_KEYS,
};
