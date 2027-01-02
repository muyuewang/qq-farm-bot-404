import type { AccountConfig, AutomationConfig, BagSeedFallbackStrategy, FertilizerLandType, FertilizerMode, IntervalConfig, PlantingStrategy, QuietHoursConfig } from '../types/config';
const { parseHourOfDay } = require('../utils/hour-of-day');
const { RANCH_AUTOMATION_DEFAULTS, normalizeRanchSetting, migrateRanchMarketAutomation, migrateRanchUpgradeAutomation, migrateRanchMasterAutomation } = require('./ranch-automation');
const { normalizeTravelSwitches } = require('./travel-activity-window');
const { normalizeTravelDogPriority } = require('./travel-dog-priority');
const { normalizeTravelFoodCount, normalizeTravelToyCount } = require('./travel-carry');
const { normalizeQingMeiSwitches } = require('./qingmei-activity-window');
const { RESTAURANT_CHECK_MINUTES_DEFAULT, normalizeRestaurantCheckMinutes, RESTAURANT_LIMITS, normalizeRestaurantNumber } = require('./restaurant-automation');
const { normalizeOption: normalizeRestaurantOption, migrateRestaurantReplacementPolicy } = require('./restaurant-policy');
const {
    MYSTERY_SHOP_BUY_TYPES,
    MYSTERY_SHOP_SEED_TIERS,
    normalizeMysteryShopBuyTypes,
    normalizeMysteryShopSeedTiers,
    normalizeMysteryShopSeedIds,
} = require('./mystery-shop-policy');


const ALLOWED_PLANTING_STRATEGIES: PlantingStrategy[] = ['preferred', 'level', 'max_exp', 'max_fert_exp', 'max_profit', 'max_fert_profit', 'bag_priority', 'bag_smart', 'task_priority'];
const ALLOWED_BAG_SEED_FALLBACK_STRATEGIES: BagSeedFallbackStrategy[] = ALLOWED_PLANTING_STRATEGIES.filter((s): s is BagSeedFallbackStrategy => s !== 'bag_priority' && s !== 'bag_smart' && s !== 'task_priority');
const DEFAULT_FERTILIZER_LAND_TYPES: FertilizerLandType[] = ['purple-gold', 'gold', 'black', 'red', 'normal'];
// 合法施肥策略：normal_ripen / organic_ripen 是「只临熟催熟」模式，播种与多季补肥阶段不动化肥。
const FERTILIZER_MODES = new Set<FertilizerMode>(['both', 'normal', 'organic', 'smart', 'none', 'normal_ripen', 'organic_ripen']);
const ALL_FERTILIZER_LAND_TYPES: FertilizerLandType[] = ['blue-crystal', ...DEFAULT_FERTILIZER_LAND_TYPES];
const FERTILIZER_LAND_TYPE_SET: Set<string> = new Set(ALL_FERTILIZER_LAND_TYPES);
const INTERVAL_MAX_SEC: number = 86400;
const DEFAULT_KNOWN_FRIEND_GID_SYNC_COOLDOWN_SEC: number = 300;
const DEFAULT_FRIENDS_LIST_CACHE_TTL_SEC: number = 60;

const DEFAULT_ACCOUNT_CONFIG: AccountConfig = {
    automation: {
        ...RANCH_AUTOMATION_DEFAULTS,
        farm: true,
        farm_harvest_tiangong: true,
        farm_push: true,
        farm_illustrated: true,
        land_upgrade: true,
        friend: true,
        friend_auto_accept: true,
        friend_help_exp_limit: true,
        friend_steal: true,
        friend_help: true,
        friend_bad: true,
        friend_help_protect_dog_ignore_exp_limit: true,
        friend_close_help_harvest: true,
        friend_close_help_plant: true,
        task: true,
        fertilizer_gift: false,
        // 每日自动打开同气连枝礼包（101351）：当天开过就不再翻背包，跨日再开。
        open_companion_gift: true,
        fertilizer_buy_organic: false,
        fertilizer_buy_normal: false,
        mystery_shop_auto_buy: false,
        mystery_shop_buy_types: [...MYSTERY_SHOP_BUY_TYPES],
        mystery_shop_seed_tiers: [...MYSTERY_SHOP_SEED_TIERS],
        mystery_shop_seed_ids: [],
        mystery_shop_allow_gold: true,
        mystery_shop_allow_coupon: false,
        mystery_shop_allow_gold_bean: false,
        mystery_shop_arrival_notify: false,
        mystery_shop_purchase_notify: false,
        // 稀有商店：每天自动看一次广告换架，只花金币。
        rare_shop_auto_refresh: false,
        rare_shop_allow_gold: true,
        rare_shop_only_locked_mutant_illustrated: false,
        rare_shop_purchase_notify: false,
        // 好友互动自动化：主开关默认关；开开关也只对用户勾选的好友放道具，不遍历全部好友。
        close_friend_auto_enabled: false,
        close_friend_auto_interval_minutes: 30,
        close_friend_auto_place_item: true,
        close_friend_auto_claim_reward: true,
        close_friend_auto_gids: [],
        sell: true,
        // 新账号默认不施肥：催熟模式拆分后，'smart' 语义变成「普通 + 临熟有机」，
        // 会真的消耗化肥，保持保守默认交给用户主动开启。
        fertilizer: 'none',
        fertilizer_multi_season: true,
        fertilizer_land_types: [...DEFAULT_FERTILIZER_LAND_TYPES],
        fertilizer_smart_seconds: 300,
        skip_own_weed_bug: true,
        // 默认跟随一键务农清掉黄金虫/足球/乌云：这三类只有农场主自己能清，留着会一直占着地块。
        golden_bug_clear: true,
        // 独立 10 分钟巡检自动清理自家互动道具与点燃烟花：默认关，由用户主动开启。
        farm_auto_clean_interaction_items: false,
        farm_auto_ignite_fireworks: false,
        // 放黄金虫会消耗背包道具，默认关，由用户主动开启并自行设定保留数量。
        friend_golden_bug: false,
        // 节令奖励是纯收益，但会让每次刷新多一次查询，默认仍交给用户开启。
        star_solar_claim: false,
        // 宠物旅行是限时活动的写动作，主开关默认关；子开关保持可用，开启主开关后即可按下面粒度调整。
        travel_auto_enabled: false,
        travel_auto_claim_letter: true,
        travel_auto_claim_settle: true,
        travel_auto_claim_pass: true,
        travel_auto_claim_initial: true,
        // 自动出发（自己带行囊出游）开关：默认开；关闭后不主动自己出发，只接受白名单同游邀请
        travel_auto_start_trip: true,
        travel_auto_buy_food: true,
        travel_auto_buy_allow_gold: true,
        travel_auto_buy_allow_coupon: false,
        travel_auto_buy_allow_diamond: false,
        travel_auto_guard_swap: true,
        /** 自动出行宠物犬优先顺序（TravelPetDog.dog_id 数组；空数组=按旅行加点降序） */
        travel_auto_dog_priority: [] as string[],
        /** 自动出发每次携带的食物份数（默认 1，1~9） */
        travel_auto_food_count: 1,
        /** 自动出发每次携带的玩具份数（默认 1，0~9，0 表示不带玩具） */
        travel_auto_toy_count: 1,
        travel_auto_claim_card: true,
        /** 图鉴进度达标就自动领取对应档位奖励（幂等，已领的不会重复发） */
        travel_auto_claim_book_progress: true,
        /** 文创藏品收集到后自动激活（0→1 星，只激活不额外升星） */
        travel_auto_activate_collection: true,
        /** 藏品评分达标后自动领取档位奖励（一次打包领所有达标档） */
        travel_auto_claim_collection_score: true,
        // 同游邀请 / 接受默认关：必须先填白名单，否则等于给全部好友发邀请
        travel_auto_invite: false,
        travel_auto_accept_invite: false,
        travel_auto_invite_uids: [] as string[],
        travel_auto_accept_uids: [] as string[],
        // QQ 餐厅日常自动化：默认关闭，由餐厅策略设置单独开启。
        restaurant_auto_enabled: false,
        restaurant_auto_task: false,
        restaurant_auto_activity_claim: false,
        /** 商城「每日福利」等免费限购商品：随餐厅自动化一并自动领取，默认开启 */
        restaurant_auto_mall_free: true,
        restaurant_auto_mall_daily_welfare: true,
        restaurant_auto_mall_opening_share: true,
        restaurant_auto_clean_trash: false,
        restaurant_auto_clean_social_items: false,
        restaurant_auto_use_items: false,
        restaurant_auto_use_decor: false,
        restaurant_auto_gift_decor: false,
        restaurant_decor_gift_gids: [] as string[],
        /** 自动购买外卖（厨神券 / 钻石拆分为独立开关与份数，默认关闭、每类 1 份） */
        restaurant_auto_buy_takeout: false,
        restaurant_auto_buy_takeout_count: 1,
        restaurant_auto_buy_takeout_voucher: false,
        restaurant_auto_buy_takeout_voucher_count: 1,
        restaurant_auto_buy_takeout_diamond: false,
        restaurant_auto_buy_takeout_diamond_count: 1,
        restaurant_auto_buy_takeout_limited_voucher: false,
        restaurant_auto_buy_takeout_limited_diamond: false,
        restaurant_auto_buy_takeout_limited_diamond_count: 1,
        restaurant_check_minutes: RESTAURANT_CHECK_MINUTES_DEFAULT,
        restaurant_interval_minutes: 30,
        restaurant_max_actions: 10,
        restaurant_max_seconds: 20,
        restaurant_restock_target: 100,
        restaurant_coin_limit: 5000,
        restaurant_coin_daily: 20000,
        restaurant_voucher_daily: 0,
        restaurant_diamond_daily: 0,
        restaurant_voucher_reserve: 0,
        restaurant_diamond_reserve: 0,
        restaurant_auto_friend_clean: false,
        restaurant_coin_reserve: 10000,
        restaurant_daily_coin_limit: 0,
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 0,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_auto_dismiss: false,
        restaurant_dismiss_min_grade: 2,
        restaurant_auto_replace_placeholder: true,
        restaurant_auto_hire_require_specialty: false,
        restaurant_staff_wake_enabled: true,
        restaurant_friend_gids: [] as string[],
        restaurant_friend_blacklist: [] as string[],
        restaurant_quiet_enabled: false,
        restaurant_quiet_start: '23:00',
        restaurant_quiet_end: '07:00',
        restaurant_study_limit: 0,
        restaurant_restock_threshold: 30,
        restaurant_restock_count: 0,
        restaurant_dish_strategy: 'level',
        restaurant_main_dish: 0,
        restaurant_side_dish: 0,
        restaurant_fallback_strategy: 'none',
        // 直接换菜实测会按美食金币全额返还剩余库存，默认优先换菜；旧默认由迁移函数处理。
        restaurant_inventory_first: false,
        restaurant_allow_stock_loss: true,
        restaurant_replacement_default_v2: true,
        restaurant_decor_budget: 0,
        restaurant_auto_reveal_hint: false,
        restaurant_auto_study: false,
        restaurant_auto_study_fast: false,
        restaurant_auto_recall_study: false,
        restaurant_auto_research_recipe: false,
        restaurant_auto_select_dish: false,
        restaurant_auto_hire: false,
        restaurant_auto_restock: false,
        restaurant_auto_claim_reward: false,
        restaurant_auto_patrol: false,
        restaurant_auto_mooch: false,
        restaurant_auto_mooch_dish: false,
        restaurant_auto_place_items: false,
        restaurant_auto_upgrade_facilities: false,
        // 默认跟随一键务农清理别人放置的道具（点燃烟花还能拿经验）；
        // 想留着自己点掉或录屏时再打开这个跳过开关。
        skip_auto_social_cleanup: false,
        show_manual_fertilizer: true,
        // 宠物看护：看护剩余时长不足目标天数时自动买狗粮并喂食；默认只花金币，点券需另开开关，钻石永不自动花。
        pet_auto_feed: true,
        pet_auto_feed_target_days: 3,
        pet_auto_feed_use_coupon: false,
        /** 琼酿换万金：每日自动领取黑布林种子 */
        qingmei_auto_claim_seed: true,
        /** 琼酿换万金：自动酿造并分享出售 */
        qingmei_auto_brew_sell: true,
        /** 琼酿换万金：自动用点券买特惠商城每日限购黑布林礼包（涉及付费货币，默认关） */
        qingmei_auto_buy_coupon: false,
        /** 琼酿换万金：自动用钻石买特惠商城永久限购黑布林礼包（涉及付费货币，默认关） */
        qingmei_auto_buy_diamond: false,
    },
    plantingStrategy: 'max_exp',
    prioritize2x2Crops: false,
    prioritizeGrowthTasks: false,
    preferredSeedId: 0,
    intervals: {
        farm: 2,
        farmMin: 20,
        farmMax: 25,
        friendMin: 20,
        friendMax: 25,
        helpMin: 20,
        helpMax: 25,
        stealMin: 20,
        stealMax: 25,
    },
    friendQuietHours: {
        enabled: false,
        start: '01:00',
        end: '07:30',
        continueFarm: true,
    },
    knownFriendGids: [],
    knownFriendGidSyncCooldownSec: DEFAULT_KNOWN_FRIEND_GID_SYNC_COOLDOWN_SEC,
    friendsListCacheTtlSec: DEFAULT_FRIENDS_LIST_CACHE_TTL_SEC,
    friendBlacklist: [],
    // 牧场拜访黑名单：与农场好友黑名单分开存，牧场好友名单单独按场景同步。
    ranchFriendBlacklist: [],
    plantBlacklist: [
        20002,
        20003,
        20059,
        20065,
        20064,
        20060,
        20061,
    ],
    stealBlacklist: [],
    stealDelaySeconds: 1,
    stealMatureDelayMinutes: 0,
    plantOrderRandom: true,
    plantDelaySeconds: 2,
    fertilizerBuyOrganicCount: 1,
    fertilizerBuyOrganicThresholdHours: 10,
    fertilizerBuyNormalCount: 1,
    fertilizerBuyNormalThresholdHours: 10,
    fertilizerBuyCheckIntervalMinutes: 60,
    emailClaimHour: 10,
    bagSeedPriority: [],
    bagSeedKnownIds: [],
    bagSeedMultiLandReservationEnabled: false,
    goldenBugKeepCount: 0,
    goldenBugRoundLimit: 24,
    bagSeedLandTypes: {},
    bagSeedFallbackStrategy: 'level',
    autoAcceptFriendMinLevel: 0,
    autoAcceptRequireOwnLevel: false,
    autoAcceptHarvestStealEnabled: true,
    autoAcceptHarvestStealHarvest: 8,
    autoAcceptHarvestStealSteal: 1,
    altBindMainAccountId: '',
    altWaitStealEnabled: false,
    altWaitStealTimeoutMinutes: 15,
};

const ALLOWED_AUTOMATION_KEYS: Set<string> = new Set(Object.keys(DEFAULT_ACCOUNT_CONFIG.automation));

// ============ Normalization Helpers ============

function normalizeKnownFriendGids(input: unknown, fallback: number[] = []): number[] {
    const source: unknown[] = Array.isArray(input) ? input : fallback;
    const normalized: number[] = [];
    for (const item of source) {
        const value = Number.parseInt(item as string, 10);
        if (!Number.isFinite(value) || value <= 0) continue;
        if (normalized.includes(value)) continue;
        normalized.push(value);
    }
    return normalized;
}

function normalizeKnownFriendGidSyncCooldownSec(input: unknown, fallback: number = DEFAULT_KNOWN_FRIEND_GID_SYNC_COOLDOWN_SEC): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(30, Math.min(INTERVAL_MAX_SEC, base));
}

function normalizeFriendsListCacheTtlSec(input: unknown, fallback: number = DEFAULT_FRIENDS_LIST_CACHE_TTL_SEC): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(10, Math.min(INTERVAL_MAX_SEC, base));
}

function normalizeEmailClaimHour(input: unknown, fallback: number = DEFAULT_ACCOUNT_CONFIG.emailClaimHour): number {
    return parseHourOfDay(input) ?? parseHourOfDay(fallback) ?? DEFAULT_ACCOUNT_CONFIG.emailClaimHour;
}

// 好友互动自动化的执行间隔（分钟）：太短会把网关打满，太长则放着道具一直不执行。
const CLOSE_FRIEND_AUTO_INTERVAL_MIN_MINUTES = 5;
const CLOSE_FRIEND_AUTO_INTERVAL_MAX_MINUTES = 1440;

function normalizeCloseFriendAutoIntervalMinutes(input: unknown, fallback: number = DEFAULT_ACCOUNT_CONFIG.automation.close_friend_auto_interval_minutes): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(CLOSE_FRIEND_AUTO_INTERVAL_MIN_MINUTES, Math.min(CLOSE_FRIEND_AUTO_INTERVAL_MAX_MINUTES, base));
}

function normalizeAutoAcceptFriendMinLevel(input: unknown, fallback: number = 0): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(0, Math.min(200, base));
}

function normalizeAutoAcceptHarvestStealHarvest(input: unknown, fallback: number = 8): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(0, Math.min(9999, base));
}

function normalizeAutoAcceptHarvestStealSteal(input: unknown, fallback: number = 1): number {
    const value = Number.parseInt(input as string, 10);
    const base = Number.isFinite(value) ? value : fallback;
    return Math.max(1, Math.min(9999, base));
}

function normalizeAltBindMainAccountId(input: unknown, fallback: string = ''): string {
    if (input === undefined || input === null) return String(fallback || '').trim();
    return String(input).trim();
}

function normalizeAltWaitStealTimeoutMinutes(input: unknown, fallback: number = DEFAULT_ACCOUNT_CONFIG.altWaitStealTimeoutMinutes): number {
    const parsed = Number.parseInt(String(input ?? ''), 10);
    const base = Number.isFinite(parsed) ? parsed : fallback;
    return Math.max(1, Math.min(240, Math.floor(base)));
}

function normalizeBagSeedPriority(input: unknown): number[] {
    if (!Array.isArray(input)) return [];
    const normalized: number[] = [];
    for (const item of input) {
        const value = Number.parseInt(item as string, 10);
        if (!Number.isFinite(value) || value <= 0) continue;
        if (normalized.includes(value)) continue;
        normalized.push(value);
    }
    return normalized;
}

/**
 * seedId -> 允许的土地类型。缺 key、空数组、全类型三者等价于不限制，统一省略该 key。
 */
function normalizeBagSeedLandTypes(input: unknown): Record<string, FertilizerLandType[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    const normalized: Record<string, FertilizerLandType[]> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        const seedId = Number.parseInt(key, 10);
        if (!Number.isFinite(seedId) || seedId <= 0) continue;
        if (!Array.isArray(value)) continue;
        const types: FertilizerLandType[] = [];
        for (const item of value) {
            const type = String(item || '').trim().toLowerCase();
            if (!FERTILIZER_LAND_TYPE_SET.has(type)) continue;
            if (types.includes(type as FertilizerLandType)) continue;
            types.push(type as FertilizerLandType);
        }
        if (types.length === 0 || types.length === ALL_FERTILIZER_LAND_TYPES.length) continue;
        normalized[String(seedId)] = types;
    }
    return normalized;
}

function normalizeBagSeedFallbackStrategy(input: unknown, fallback: BagSeedFallbackStrategy = 'level'): BagSeedFallbackStrategy {
    const strategy = String(input || '').trim();
    if (ALLOWED_BAG_SEED_FALLBACK_STRATEGIES.includes(strategy as BagSeedFallbackStrategy)) return strategy as BagSeedFallbackStrategy;
    return fallback;
}

function normalizeFertilizerLandTypes(input: unknown, fallback: FertilizerLandType[] = DEFAULT_FERTILIZER_LAND_TYPES): FertilizerLandType[] {
    const source: unknown[] = Array.isArray(input) ? input : fallback;
    const normalized: FertilizerLandType[] = [];
    for (const item of source) {
        const value = String(item || '').trim().toLowerCase();
        if (!FERTILIZER_LAND_TYPE_SET.has(value)) continue;
        if (normalized.includes(value as FertilizerLandType)) continue;
        normalized.push(value as FertilizerLandType);
    }
    return normalized;
}

function normalizeTimeString(v: unknown, fallback: string): string {
    const s = String(v || '').trim();
    const m = s.match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return fallback;
    const hh = Math.max(0, Math.min(23, Number.parseInt(m[1], 10)));
    const mm = Math.max(0, Math.min(59, Number.parseInt(m[2], 10)));
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeIntervals(intervals: Partial<IntervalConfig> | undefined): IntervalConfig {
    const src = (intervals && typeof intervals === 'object') ? intervals : {} as Partial<IntervalConfig>;
    const toSec = (v: unknown, d: number): number => Math.max(1, Number.parseInt(v as string, 10) || d);
    const farm = toSec(src.farm, 2);

    let farmMin = toSec(src.farmMin, farm);
    let farmMax = toSec(src.farmMax, farm);
    if (farmMin > farmMax) [farmMin, farmMax] = [farmMax, farmMin];

    let helpMin = toSec(src.helpMin, 10);
    let helpMax = toSec(src.helpMax, 10);
    if (helpMin > helpMax) [helpMin, helpMax] = [helpMax, helpMin];

    let stealMin = toSec(src.stealMin, 10);
    let stealMax = toSec(src.stealMax, 10);
    if (stealMin > stealMax) [stealMin, stealMax] = [stealMax, stealMin];

    // 新配置使用统一好友任务间隔；旧账号自动取帮助/偷菜两组间隔中较快的一组。
    let friendMin = toSec(src.friendMin, Math.min(helpMin, stealMin));
    let friendMax = toSec(src.friendMax, Math.min(helpMax, stealMax));
    if (friendMin > friendMax) [friendMin, friendMax] = [friendMax, friendMin];

    return {
        ...src,
        farm,
        farmMin,
        farmMax,
        friendMin,
        friendMax,
        helpMin,
        helpMax,
        stealMin,
        stealMax,
    } as IntervalConfig;
}

function cloneAccountConfig(base: Partial<AccountConfig> = DEFAULT_ACCOUNT_CONFIG): AccountConfig {
    const srcAutomation = (base && base.automation && typeof base.automation === 'object')
        ? migrateRanchMasterAutomation(migrateRanchUpgradeAutomation(migrateRanchMarketAutomation(base.automation)))
        : {} as Partial<AutomationConfig>;
    const automation: AutomationConfig = { ...DEFAULT_ACCOUNT_CONFIG.automation };
    for (const key of Object.keys(automation) as Array<keyof AutomationConfig>) {
        if (key === 'fertilizer_land_types') {
            automation[key] = normalizeFertilizerLandTypes(srcAutomation[key], DEFAULT_FERTILIZER_LAND_TYPES);
            continue;
        }
        if (key === 'mystery_shop_buy_types') {
            automation[key] = srcAutomation[key] === undefined
                ? [...DEFAULT_ACCOUNT_CONFIG.automation.mystery_shop_buy_types]
                : normalizeMysteryShopBuyTypes(srcAutomation[key]);
            continue;
        }
        if (key === 'mystery_shop_seed_tiers') {
            automation[key] = srcAutomation[key] === undefined
                ? [...DEFAULT_ACCOUNT_CONFIG.automation.mystery_shop_seed_tiers]
                : normalizeMysteryShopSeedTiers(srcAutomation[key]);
            continue;
        }
        if (key === 'mystery_shop_seed_ids') {
            automation[key] = normalizeMysteryShopSeedIds(srcAutomation[key]);
            continue;
        }
        // 宠物犬出行顺序是数组，必须走专用归一化并复制，避免各账号共享同一个引用。
        if (key === 'travel_auto_dog_priority') {
            automation[key] = normalizeTravelDogPriority((srcAutomation as any)[key]);
            continue;
        }
        // 旅行携带份数是数值项，不能被布尔兜底吃掉，读旧配置时也一并归一化。
        if (key === 'travel_auto_food_count') {
            automation[key] = normalizeTravelFoodCount((srcAutomation as any)[key]);
            continue;
        }
        if (key === 'travel_auto_toy_count') {
            automation[key] = normalizeTravelToyCount((srcAutomation as any)[key]);
            continue;
        }
        // 幼崽优先顺序是数组，浅拷贝会让各账号共享同一个引用。
        if (key === 'ranch_coop_cub_priority' || key === 'ranch_shed_cub_priority'
            || key === 'ranch_lab_animals'
            || key === 'travel_auto_invite_uids' || key === 'travel_auto_accept_uids') {
            automation[key] = [...((srcAutomation as any)[key] ?? automation[key])];
            continue;
        }
        // 选定好友同样是数组，且必须只保留合法 GID。
        if (key === 'close_friend_auto_gids') {
            automation[key] = normalizeKnownFriendGids((srcAutomation as any)[key], []);
            continue;
        }
        if (srcAutomation[key] !== undefined) (automation as any)[key] = (srcAutomation as any)[key];
    }
    // 限时活动结束后把历史开关一并归一化为关闭，配置保存时写回，定时任务也不会再被拉起。
    normalizeTravelSwitches(automation as Record<string, any>);
    normalizeQingMeiSwitches(automation as Record<string, any>);

    const rawBlacklist: number[] = Array.isArray(base.friendBlacklist) ? base.friendBlacklist : [];
    const rawRanchFriendBlacklist: number[] = Array.isArray(base.ranchFriendBlacklist) ? base.ranchFriendBlacklist : [];

    const knownFriendGids = normalizeKnownFriendGids(base.knownFriendGids);
    const knownFriendGidSyncCooldownSec = normalizeKnownFriendGidSyncCooldownSec(base.knownFriendGidSyncCooldownSec);
    const friendsListCacheTtlSec = normalizeFriendsListCacheTtlSec(base.friendsListCacheTtlSec);

    const rawPlantBlacklist: number[] = Array.isArray(base.plantBlacklist) ? base.plantBlacklist : [];
    // 不偷名单与 friendBlacklist 同层，但要按 normalizeKnownFriendGids 的循环写法去重：
    // friendBlacklist 那套 map(Number).filter 只过滤不去重，会留下重复 gid。
    const stealBlacklist = normalizeKnownFriendGids(base.stealBlacklist, []);

    return {
        ...DEFAULT_ACCOUNT_CONFIG,
        ...base,
        automation,
        intervals: { ...(base.intervals || DEFAULT_ACCOUNT_CONFIG.intervals) },
        friendQuietHours: { ...DEFAULT_ACCOUNT_CONFIG.friendQuietHours, ...(base.friendQuietHours || {}) },
        knownFriendGids,
        knownFriendGidSyncCooldownSec,
        friendsListCacheTtlSec,
        friendBlacklist: rawBlacklist.map(Number).filter(n => Number.isFinite(n) && n > 0),
        ranchFriendBlacklist: rawRanchFriendBlacklist.map(Number).filter(n => Number.isFinite(n) && n > 0),
        plantingStrategy: ALLOWED_PLANTING_STRATEGIES.includes(String(base.plantingStrategy || '') as PlantingStrategy)
            ? String(base.plantingStrategy) as PlantingStrategy
            : DEFAULT_ACCOUNT_CONFIG.plantingStrategy,
        prioritize2x2Crops: base.prioritize2x2Crops !== undefined ? !!base.prioritize2x2Crops : DEFAULT_ACCOUNT_CONFIG.prioritize2x2Crops,
        prioritizeGrowthTasks: base.prioritizeGrowthTasks !== undefined ? !!base.prioritizeGrowthTasks : DEFAULT_ACCOUNT_CONFIG.prioritizeGrowthTasks,
        preferredSeedId: Math.max(0, Number.parseInt(String(base.preferredSeedId), 10) || 0),
        plantBlacklist: rawPlantBlacklist.map(Number).filter(n => Number.isFinite(n) && n > 0),
        stealBlacklist,
        stealDelaySeconds: Math.max(0, Math.min(300, Number(base.stealDelaySeconds) || 0)),
        stealMatureDelayMinutes: Math.max(0, Math.min(1440, Number(base.stealMatureDelayMinutes) || 0)),
        plantOrderRandom: !!(base.plantOrderRandom),
        plantDelaySeconds: Math.max(0, Math.min(60, Number(base.plantDelaySeconds) || 0)),
        fertilizerBuyOrganicCount: Math.max(0, Math.min(10000, Number(base.fertilizerBuyOrganicCount) || 0)),
        fertilizerBuyOrganicThresholdHours: Math.max(0, Math.min(990, Number(base.fertilizerBuyOrganicThresholdHours) || 0)),
        fertilizerBuyNormalCount: Math.max(0, Math.min(10000, Number(base.fertilizerBuyNormalCount) || 0)),
        fertilizerBuyNormalThresholdHours: Math.max(0, Math.min(990, Number(base.fertilizerBuyNormalThresholdHours) || 0)),
        fertilizerBuyCheckIntervalMinutes: Math.max(1, Math.min(1440, Number(base.fertilizerBuyCheckIntervalMinutes) || 30)),
        emailClaimHour: normalizeEmailClaimHour(base.emailClaimHour, DEFAULT_ACCOUNT_CONFIG.emailClaimHour),
        bagSeedPriority: normalizeBagSeedPriority(base.bagSeedPriority),
        bagSeedKnownIds: normalizeBagSeedPriority(base.bagSeedKnownIds),
        bagSeedMultiLandReservationEnabled: base.bagSeedMultiLandReservationEnabled !== undefined
            ? !!base.bagSeedMultiLandReservationEnabled
            : DEFAULT_ACCOUNT_CONFIG.bagSeedMultiLandReservationEnabled,
        goldenBugKeepCount: Math.max(0, Math.min(9999, Number(base.goldenBugKeepCount) || 0)),
        goldenBugRoundLimit: Math.max(1, Math.min(100, Number(base.goldenBugRoundLimit) || 24)),
        bagSeedLandTypes: normalizeBagSeedLandTypes(base.bagSeedLandTypes),
        bagSeedFallbackStrategy: normalizeBagSeedFallbackStrategy(base.bagSeedFallbackStrategy),
        autoAcceptFriendMinLevel: normalizeAutoAcceptFriendMinLevel(base.autoAcceptFriendMinLevel, DEFAULT_ACCOUNT_CONFIG.autoAcceptFriendMinLevel),
        autoAcceptRequireOwnLevel: !!base.autoAcceptRequireOwnLevel,
        autoAcceptHarvestStealEnabled: base.autoAcceptHarvestStealEnabled !== undefined
            ? !!base.autoAcceptHarvestStealEnabled
            : DEFAULT_ACCOUNT_CONFIG.autoAcceptHarvestStealEnabled,
        autoAcceptHarvestStealHarvest: normalizeAutoAcceptHarvestStealHarvest(base.autoAcceptHarvestStealHarvest, DEFAULT_ACCOUNT_CONFIG.autoAcceptHarvestStealHarvest),
        autoAcceptHarvestStealSteal: normalizeAutoAcceptHarvestStealSteal(base.autoAcceptHarvestStealSteal, DEFAULT_ACCOUNT_CONFIG.autoAcceptHarvestStealSteal),
        altBindMainAccountId: normalizeAltBindMainAccountId(base.altBindMainAccountId, DEFAULT_ACCOUNT_CONFIG.altBindMainAccountId),
        altWaitStealEnabled: normalizeAltBindMainAccountId(base.altBindMainAccountId, DEFAULT_ACCOUNT_CONFIG.altBindMainAccountId)
            ? !!base.altWaitStealEnabled
            : false,
        altWaitStealTimeoutMinutes: normalizeAltWaitStealTimeoutMinutes(base.altWaitStealTimeoutMinutes, DEFAULT_ACCOUNT_CONFIG.altWaitStealTimeoutMinutes),
    };
}

function normalizeFertilizerMode(value: unknown, fallback: FertilizerMode): FertilizerMode {
    return FERTILIZER_MODES.has(value as FertilizerMode) ? value as FertilizerMode : fallback;
}

function normalizeAccountConfig(input: unknown, fallback: AccountConfig = DEFAULT_ACCOUNT_CONFIG, source: 'stored' | 'patch' = 'stored'): AccountConfig {
    const src: Record<string, any> = (input && typeof input === 'object') ? input as Record<string, any> : {};
    const cfg = cloneAccountConfig(fallback || DEFAULT_ACCOUNT_CONFIG);

    if (src.automation && typeof src.automation === 'object') {
        // 旧配置只有 ranch_market_organic 和 ranch_upgrade 两个总开关，先迁移成独立开关再逐项归一化。
        // 三组总开关只在读取旧配置时由组内已有动作推导；patch 缺省字段表示保持当前值，
        // 不能被单键补丁（/api/automation 会逐键提交）覆盖。
        const srcAutomation = migrateRanchUpgradeAutomation(migrateRanchMarketAutomation(src.automation));
        // 老账号如果本来就没开补栏和设施升级，说明是纯手动玩家，一级棚激活保持关闭。
        if (source === 'stored' && srcAutomation.ranch_activate_shed === undefined && srcAutomation.ranch_upgrade === false
            && srcAutomation.ranch_upgrade_housing !== true && srcAutomation.ranch_upgrade_grass_machine !== true
            && srcAutomation.ranch_buy === false) {
            cfg.automation.ranch_activate_shed = false;
        }
        const automationPatch = source === 'stored'
            ? migrateRestaurantReplacementPolicy(migrateRanchMasterAutomation(srcAutomation))
            : srcAutomation;
        for (const [k, v] of Object.entries(automationPatch)) {
            if (!ALLOWED_AUTOMATION_KEYS.has(k)) continue;
            if (k === 'fertilizer') {
                cfg.automation.fertilizer = normalizeFertilizerMode(v, cfg.automation.fertilizer);
            } else if (k === 'fertilizer_land_types') {
                cfg.automation.fertilizer_land_types = normalizeFertilizerLandTypes(v, cfg.automation.fertilizer_land_types);
            } else if (k.startsWith('ranch_')) {
                (cfg.automation as any)[k] = normalizeRanchSetting(k, v);
            } else if (k === 'fertilizer_smart_seconds') {
                cfg.automation.fertilizer_smart_seconds = Math.max(30, Math.min(3600, Number(v) || 300));
            } else if (k === 'travel_auto_invite_uids' || k === 'travel_auto_accept_uids') {
                // 白名单是数组项，落入布尔兜底会写成 true，等于给所有好友发邀请。
                (cfg.automation as any)[k] = Array.isArray(v)
                    ? [...new Set(v.map(uid => String(uid ?? '').trim()).filter(uid => /^[1-9]\d{4,19}$/.test(uid)))]
                    : [];
            } else if (k === 'travel_auto_dog_priority') {
                // 宠物犬优先顺序同样是数组项，不能被布尔归一化吃掉。
                (cfg.automation as any)[k] = normalizeTravelDogPriority(v);
            } else if (k === 'travel_auto_food_count') {
                // 旅行携带份数是数值项，不能被布尔归一化吃掉。
                (cfg.automation as any)[k] = normalizeTravelFoodCount(v);
            } else if (k === 'travel_auto_toy_count') {
                (cfg.automation as any)[k] = normalizeTravelToyCount(v);
            } else if (k === 'close_friend_auto_interval_minutes') {
                // 数值档位同样不能落布尔兜底，否则间隔会被写成 true。
                (cfg.automation as any)[k] = normalizeCloseFriendAutoIntervalMinutes(v);
            } else if (k === 'close_friend_auto_gids') {
                (cfg.automation as any)[k] = normalizeKnownFriendGids(v, []);
            } else if (k === 'mystery_shop_buy_types') {
                cfg.automation.mystery_shop_buy_types = normalizeMysteryShopBuyTypes(v);
            } else if (k === 'mystery_shop_seed_tiers') {
                cfg.automation.mystery_shop_seed_tiers = normalizeMysteryShopSeedTiers(v);
            } else if (k === 'mystery_shop_seed_ids') {
                cfg.automation.mystery_shop_seed_ids = normalizeMysteryShopSeedIds(v);
            } else if (k === 'pet_auto_feed_target_days') {
                // 目标天数同样是数值，落布尔兜底会写成 true。
                const parsed = Math.floor(Number(v));
                (cfg.automation as any)[k] = Number.isFinite(parsed) && parsed > 0 ? Math.min(30, parsed) : DEFAULT_ACCOUNT_CONFIG.automation.pet_auto_feed_target_days;
            } else if (k === 'restaurant_auto_buy_takeout_count'
                || k === 'restaurant_auto_buy_takeout_voucher_count'
                || k === 'restaurant_auto_buy_takeout_diamond_count'
                || k === 'restaurant_auto_buy_takeout_limited_diamond_count') {
                (cfg.automation as any)[k] = Math.max(1, Math.min(20, Math.floor(Number(v)) || 1));
            } else if (k === 'restaurant_check_minutes') {
                cfg.automation.restaurant_check_minutes = normalizeRestaurantCheckMinutes(v);
            } else if (Object.hasOwn(RESTAURANT_LIMITS, k)) {
                (cfg.automation as any)[k] = normalizeRestaurantNumber(k, v);
            } else if (k === 'restaurant_auto_buy_takeout') {
                // 旧版合并购买开关不再授权支出。
                (cfg.automation as any)[k] = false;
            } else if (k === 'restaurant_interval_minutes') {
                (cfg.automation as any)[k] = normalizeRestaurantOption(k, v, cfg.automation.restaurant_interval_minutes);
            } else if (k.startsWith('restaurant_')) {
                (cfg.automation as any)[k] = normalizeRestaurantOption(k, v, (cfg.automation as any)[k]);
            } else {
                (cfg.automation as any)[k] = !!v;
            }
        }
    }

    if (src.plantingStrategy && ALLOWED_PLANTING_STRATEGIES.includes(src.plantingStrategy)) {
        cfg.plantingStrategy = src.plantingStrategy;
    }

    if (src.prioritize2x2Crops !== undefined && src.prioritize2x2Crops !== null) {
        cfg.prioritize2x2Crops = src.prioritize2x2Crops === true;
    }
    if (src.prioritizeGrowthTasks !== undefined && src.prioritizeGrowthTasks !== null) {
        cfg.prioritizeGrowthTasks = src.prioritizeGrowthTasks === true;
    }

    if (src.preferredSeedId !== undefined && src.preferredSeedId !== null) {
        cfg.preferredSeedId = Math.max(0, Number.parseInt(src.preferredSeedId, 10) || 0);
    }

    if (src.intervals && typeof src.intervals === 'object') {
        for (const [type, sec] of Object.entries(src.intervals)) {
            if (cfg.intervals[type] === undefined) continue;
            cfg.intervals[type] = Math.max(1, Number.parseInt(sec as string, 10) || cfg.intervals[type] || 1);
        }
        cfg.intervals = normalizeIntervals(cfg.intervals);
    } else {
        cfg.intervals = normalizeIntervals(cfg.intervals);
    }

    if (src.friendQuietHours && typeof src.friendQuietHours === 'object') {
        const old: Partial<QuietHoursConfig> = cfg.friendQuietHours || {};
        cfg.friendQuietHours = {
            enabled: src.friendQuietHours.enabled !== undefined ? !!src.friendQuietHours.enabled : !!old.enabled,
            start: normalizeTimeString(src.friendQuietHours.start, old.start || '23:00'),
            end: normalizeTimeString(src.friendQuietHours.end, old.end || '07:00'),
            continueFarm: src.friendQuietHours.continueFarm !== undefined
                ? !!src.friendQuietHours.continueFarm
                : (old.continueFarm !== undefined ? !!old.continueFarm : true),
        };
    }

    if (Array.isArray(src.friendBlacklist)) {
        cfg.friendBlacklist = src.friendBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (Array.isArray(src.ranchFriendBlacklist)) {
        cfg.ranchFriendBlacklist = src.ranchFriendBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (src.knownFriendGids !== undefined) {
        cfg.knownFriendGids = normalizeKnownFriendGids(src.knownFriendGids, cfg.knownFriendGids);
    }

    if (src.knownFriendGidSyncCooldownSec !== undefined) {
        cfg.knownFriendGidSyncCooldownSec = normalizeKnownFriendGidSyncCooldownSec(
            src.knownFriendGidSyncCooldownSec,
            cfg.knownFriendGidSyncCooldownSec,
        );
    }

    if (src.friendsListCacheTtlSec !== undefined) {
        cfg.friendsListCacheTtlSec = normalizeFriendsListCacheTtlSec(
            src.friendsListCacheTtlSec,
            cfg.friendsListCacheTtlSec,
        );
    }

    if (Array.isArray(src.plantBlacklist)) {
        cfg.plantBlacklist = src.plantBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (Array.isArray(src.stealBlacklist)) {
        cfg.stealBlacklist = normalizeKnownFriendGids(src.stealBlacklist, []);
    }

    if (src.stealDelaySeconds !== undefined && src.stealDelaySeconds !== null) {
        cfg.stealDelaySeconds = Math.max(0, Math.min(300, Number(src.stealDelaySeconds) || 0));
    }

    if (src.stealMatureDelayMinutes !== undefined && src.stealMatureDelayMinutes !== null) {
        cfg.stealMatureDelayMinutes = Math.max(0, Math.min(1440, Number(src.stealMatureDelayMinutes) || 0));
    }

    if (src.plantOrderRandom !== undefined && src.plantOrderRandom !== null) {
        cfg.plantOrderRandom = !!src.plantOrderRandom;
    }

    if (src.plantDelaySeconds !== undefined && src.plantDelaySeconds !== null) {
        cfg.plantDelaySeconds = Math.max(0, Math.min(60, Number(src.plantDelaySeconds) || 0));
    }

    if (src.fertilizerBuyOrganicCount !== undefined && src.fertilizerBuyOrganicCount !== null) {
        cfg.fertilizerBuyOrganicCount = Math.max(0, Math.min(10000, Number(src.fertilizerBuyOrganicCount) || 0));
    }

    if (src.fertilizerBuyOrganicThresholdHours !== undefined && src.fertilizerBuyOrganicThresholdHours !== null) {
        cfg.fertilizerBuyOrganicThresholdHours = Math.max(0, Math.min(990, Number(src.fertilizerBuyOrganicThresholdHours) || 0));
    }

    if (src.fertilizerBuyNormalCount !== undefined && src.fertilizerBuyNormalCount !== null) {
        cfg.fertilizerBuyNormalCount = Math.max(0, Math.min(10000, Number(src.fertilizerBuyNormalCount) || 0));
    }

    if (src.fertilizerBuyNormalThresholdHours !== undefined && src.fertilizerBuyNormalThresholdHours !== null) {
        cfg.fertilizerBuyNormalThresholdHours = Math.max(0, Math.min(990, Number(src.fertilizerBuyNormalThresholdHours) || 0));
    }

    if (src.fertilizerBuyCheckIntervalMinutes !== undefined && src.fertilizerBuyCheckIntervalMinutes !== null) {
        cfg.fertilizerBuyCheckIntervalMinutes = Math.max(1, Math.min(1440, Number(src.fertilizerBuyCheckIntervalMinutes) || 30));
    }

    if (src.emailClaimHour !== undefined && src.emailClaimHour !== null) {
        cfg.emailClaimHour = normalizeEmailClaimHour(src.emailClaimHour, cfg.emailClaimHour);
    }

    if (src.bagSeedPriority !== undefined && src.bagSeedPriority !== null) {
        cfg.bagSeedPriority = normalizeBagSeedPriority(src.bagSeedPriority);
    }

    if (src.bagSeedKnownIds !== undefined && src.bagSeedKnownIds !== null) {
        cfg.bagSeedKnownIds = normalizeBagSeedPriority(src.bagSeedKnownIds);
    }

    if (src.goldenBugKeepCount !== undefined && src.goldenBugKeepCount !== null) {
        cfg.goldenBugKeepCount = Math.max(0, Math.min(9999, Number(src.goldenBugKeepCount) || 0));
    }

    if (src.goldenBugRoundLimit !== undefined && src.goldenBugRoundLimit !== null) {
        cfg.goldenBugRoundLimit = Math.max(1, Math.min(100, Number(src.goldenBugRoundLimit) || 24));
    }

    if (src.bagSeedMultiLandReservationEnabled !== undefined && src.bagSeedMultiLandReservationEnabled !== null) {
        cfg.bagSeedMultiLandReservationEnabled = !!src.bagSeedMultiLandReservationEnabled;
    }

    if (src.bagSeedLandTypes !== undefined && src.bagSeedLandTypes !== null) {
        cfg.bagSeedLandTypes = normalizeBagSeedLandTypes(src.bagSeedLandTypes);
    }

    if (src.bagSeedFallbackStrategy !== undefined && src.bagSeedFallbackStrategy !== null) {
        cfg.bagSeedFallbackStrategy = normalizeBagSeedFallbackStrategy(src.bagSeedFallbackStrategy, cfg.bagSeedFallbackStrategy);
    }

    if (src.autoAcceptFriendMinLevel !== undefined && src.autoAcceptFriendMinLevel !== null) {
        cfg.autoAcceptFriendMinLevel = normalizeAutoAcceptFriendMinLevel(src.autoAcceptFriendMinLevel, cfg.autoAcceptFriendMinLevel);
    }

    if (src.autoAcceptRequireOwnLevel !== undefined && src.autoAcceptRequireOwnLevel !== null) {
        cfg.autoAcceptRequireOwnLevel = !!src.autoAcceptRequireOwnLevel;
    }

    if (src.autoAcceptHarvestStealEnabled !== undefined && src.autoAcceptHarvestStealEnabled !== null) {
        cfg.autoAcceptHarvestStealEnabled = !!src.autoAcceptHarvestStealEnabled;
    }

    if (src.autoAcceptHarvestStealHarvest !== undefined && src.autoAcceptHarvestStealHarvest !== null) {
        cfg.autoAcceptHarvestStealHarvest = normalizeAutoAcceptHarvestStealHarvest(src.autoAcceptHarvestStealHarvest, cfg.autoAcceptHarvestStealHarvest);
    }

    if (src.autoAcceptHarvestStealSteal !== undefined && src.autoAcceptHarvestStealSteal !== null) {
        cfg.autoAcceptHarvestStealSteal = normalizeAutoAcceptHarvestStealSteal(src.autoAcceptHarvestStealSteal, cfg.autoAcceptHarvestStealSteal);
    }

    if (src.altBindMainAccountId !== undefined && src.altBindMainAccountId !== null) {
        cfg.altBindMainAccountId = normalizeAltBindMainAccountId(src.altBindMainAccountId, '');
    }

    if (src.altWaitStealEnabled !== undefined && src.altWaitStealEnabled !== null) {
        cfg.altWaitStealEnabled = !!src.altWaitStealEnabled;
    }

    if (src.altWaitStealTimeoutMinutes !== undefined && src.altWaitStealTimeoutMinutes !== null) {
        cfg.altWaitStealTimeoutMinutes = normalizeAltWaitStealTimeoutMinutes(src.altWaitStealTimeoutMinutes, cfg.altWaitStealTimeoutMinutes);
    }

    // 当未绑定大号时，确保等待偷取逻辑不生效。
    if (!cfg.altBindMainAccountId) {
        cfg.altWaitStealEnabled = false;
    }

    return cfg;
}

export {
    ALLOWED_PLANTING_STRATEGIES,
    ALLOWED_BAG_SEED_FALLBACK_STRATEGIES,
    DEFAULT_FERTILIZER_LAND_TYPES,
    FERTILIZER_LAND_TYPE_SET,
    INTERVAL_MAX_SEC,
    DEFAULT_KNOWN_FRIEND_GID_SYNC_COOLDOWN_SEC,
    DEFAULT_FRIENDS_LIST_CACHE_TTL_SEC,
    DEFAULT_ACCOUNT_CONFIG,
    ALLOWED_AUTOMATION_KEYS,
    normalizeKnownFriendGids,
    normalizeKnownFriendGidSyncCooldownSec,
    normalizeFriendsListCacheTtlSec,
    normalizeEmailClaimHour,
    normalizeBagSeedPriority,
    normalizeBagSeedLandTypes,
    normalizeBagSeedFallbackStrategy,
    normalizeFertilizerMode,
    normalizeFertilizerLandTypes,
    normalizeTimeString,
    normalizeIntervals,
    normalizeAutoAcceptFriendMinLevel,
    normalizeAutoAcceptHarvestStealHarvest,
    normalizeAutoAcceptHarvestStealSteal,
    normalizeAltBindMainAccountId,
    normalizeAltWaitStealTimeoutMinutes,
    normalizeTravelDogPriority,
    normalizeTravelFoodCount,
    normalizeTravelToyCount,
    cloneAccountConfig,
    normalizeAccountConfig,
};
