import type { RanchAutomationConfig } from '../config/ranch-automation';
import type { MysteryShopBuyType, MysteryShopSeedTier } from '../config/mystery-shop-policy';
import type { NotificationSettings, NotificationTypes } from '../config/notification-types';
import type { PushMessageFormat } from '../config/push-channels';
export {};
export type PlantingStrategy =
  | 'preferred'
  | 'level'
  | 'max_exp'
  | 'max_fert_exp'
  | 'max_profit'
  | 'max_fert_profit'
  | 'bag_priority'
  | 'bag_smart'
  | 'task_priority';

// 任务作物优先只决定"先种任务需要的种子"，后续补种仍走第二优先策略；
// bag_smart 自带“背包与商店比较、剩余回退 max_exp”逻辑，同样不能作为第二优先回退项。
export type BagSeedFallbackStrategy = Exclude<PlantingStrategy, 'bag_priority' | 'bag_smart' | 'task_priority'>;

export type FertilizerMode = 'both' | 'normal' | 'organic' | 'smart' | 'none' | 'normal_ripen' | 'organic_ripen';

export type FertilizerLandType = 'blue-crystal' | 'purple-gold' | 'gold' | 'black' | 'red' | 'normal';

export interface AutomationConfig extends RanchAutomationConfig {
  farm: boolean;
  farm_harvest_tiangong: boolean;
  farm_push: boolean;
  farm_illustrated: boolean;
  land_upgrade: boolean;
  friend: boolean;
  friend_auto_accept: boolean;
  friend_help_exp_limit: boolean;
  friend_steal: boolean;
  friend_help: boolean;
  friend_bad: boolean;
  friend_help_protect_dog_ignore_exp_limit: boolean;
  /** 密友关系等级 >= 4 且对方未关闭权限时，巡查好友顺带帮收成熟作物 */
  friend_close_help_harvest: boolean;
  /** 密友关系等级 >= 4 且对方未关闭权限时，巡查好友用自己背包种子帮种空地 */
  friend_close_help_plant: boolean;
  task: boolean;
  fertilizer_gift: boolean;
  /** 每日自动打开同气连枝礼包（101351，农场侧）。 */
  open_companion_gift: boolean;
  fertilizer_buy_organic: boolean;
  fertilizer_buy_normal: boolean;
  mystery_shop_auto_buy: boolean;
  mystery_shop_buy_types: MysteryShopBuyType[];
  mystery_shop_seed_tiers: MysteryShopSeedTier[];
  mystery_shop_seed_ids: number[];
  mystery_shop_allow_gold: boolean;
  mystery_shop_allow_coupon: boolean;
  mystery_shop_allow_gold_bean: boolean;
  mystery_shop_arrival_notify: boolean;
  mystery_shop_purchase_notify: boolean;
  rare_shop_auto_refresh: boolean;
  rare_shop_allow_gold: boolean;
  rare_shop_only_locked_mutant_illustrated: boolean;
  rare_shop_purchase_notify: boolean;
  /**
   * 好友互动自动化（密友玩法）：对选定好友放农场级互动道具、领取密友互动与等级的奖励。
   * 默认关闭；即便开启，放道具也只针对 close_friend_auto_gids 里显式勾选的好友，不遍历全部好友。
   */
  close_friend_auto_enabled: boolean;
  close_friend_auto_interval_minutes: number;
  close_friend_auto_place_item: boolean;
  close_friend_auto_claim_reward: boolean;
  close_friend_auto_gids: number[];
  sell: boolean;
  fertilizer: FertilizerMode;
  fertilizer_multi_season: boolean;
  fertilizer_land_types: FertilizerLandType[];
  fertilizer_smart_seconds: number;
  skip_own_weed_bug: boolean;
  /**
   * 巡田自动务农时清掉地里已放置的地块级互动道具（黄金虫 301101、足球 301102、乌云 5006）。
   * 这三类只有农场主自己能清，好友帮助清不掉；关掉后自动模式留着不处理，手动「一键务农」不受影响。
   */
  golden_bug_clear: boolean;
  /**
   * 独立定时巡检自家农场场上生效中的普通互动道具（青蛙/小兔子/发疯大葱）与地块级道具（黄金虫/足球/乌云）。
   * 不消耗背包库存，每 10 分钟检查一次，静默时段不运行；默认关闭，由用户主动开启。
   */
  farm_auto_clean_interaction_items: boolean;
  /**
   * 独立定时巡检自家农场场上生效中的烟花（6001/6002）并点燃。
   * 与普通互动道具清理分别控制；默认关闭，由用户主动开启。
   */
  farm_auto_ignite_fireworks: boolean;
  /**
   * 好友捣乱时优先用背包里的黄金虫（301101）代替普通虫。
   * 受 goldenBugKeepCount（背包保留数量）与 goldenBugRoundLimit（单轮上限）约束，
   * 且只在「好友捣乱」主开关开启时才会用——不会因为开了这个细分开关就额外去放虫。
   */
  friend_golden_bug: boolean;
  /**
   * 自动领取节令小札 / 节令奖励。
   * 只领服务端明确可领取（V2 窗口开放且未领）的那几条，不猜状态、不重复提交。
   */
  star_solar_claim: boolean;
  /** 宠物旅行自动化主开关；关闭时所有旅行写动作都不排程。 */
  travel_auto_enabled: boolean;
  travel_auto_claim_letter: boolean;
  travel_auto_claim_settle: boolean;
  travel_auto_claim_pass: boolean;
  /** 出行初始道具（见面礼）：空请求、服务端幂等，重复调用不会重复发奖。 */
  travel_auto_claim_initial: boolean;
  /**
   * 自动出发（自己带行囊出游，单人 PlaceItem）。默认开；显式关闭后不主动自己出发，
   * 只保留对白名单同游邀请的接受（需同时开启 travel_auto_accept_invite 并勾选好友）。
   * 总开关 travel_auto_enabled 仍决定整条旅行自动化是否排程。
   */
  travel_auto_start_trip: boolean;
  travel_auto_buy_food: boolean;
  /** 库存为 0 时允许用来买食物的货币：默认只开金币。 */
  travel_auto_buy_allow_gold: boolean;
  travel_auto_buy_allow_coupon: boolean;
  travel_auto_buy_allow_diamond: boolean;
  travel_auto_guard_swap: boolean;
  /** 自动出行宠物犬优先顺序（狗 id 数组；空数组=按旅行加点降序，同分按 id 降序）。 */
  travel_auto_dog_priority: string[];
  /** 自动出发时每次携带的食物份数（1~9，默认 1；实际不超过所选食物的 placeMax 与可买/库存上限）。 */
  travel_auto_food_count: number;
  /** 自动出发时每次携带的玩具份数（0~9，默认 1；0 表示不带玩具，实际不超过食物份数与库存）。 */
  travel_auto_toy_count: number;
  /** 自动收取好友赠来的明信片（重复卡会由服务端折成碎片，一并收下） */
  travel_auto_claim_card: boolean;
  /** 自动领取四川图鉴（卡册）进度达标但还没领的档位奖励 */
  travel_auto_claim_book_progress: boolean;
  /** 自动激活文创藏品（0→1 星，只激活不升星） */
  travel_auto_activate_collection: boolean;
  /** 藏品总评分达标后自动领取对应档位的评分奖励（一次打包领取所有达标档） */
  travel_auto_claim_collection_score: boolean;
  /** 自动邀请同游：只在出发后 60 分钟窗口内、且只邀请白名单里的好友 */
  travel_auto_invite: boolean;
  /** 自动接受同游邀请：只接受白名单里的好友，自己已在旅行中时不接受 */
  travel_auto_accept_invite: boolean;
  /** 自动邀请白名单（好友 uid；空列表=一个都不邀请，不是「全部」） */
  travel_auto_invite_uids: string[];
  /** 自动接受白名单（好友 uid；空列表=一个都不接受） */
  travel_auto_accept_uids: string[];
  /** QQ 餐厅日常自动化：总开关默认关闭 */
  restaurant_max_actions: number;
  restaurant_max_seconds: number;
  restaurant_restock_threshold: number;
  restaurant_restock_target: number;
  restaurant_coin_reserve: number;
  restaurant_coin_limit: number;
  restaurant_coin_daily: number;
  restaurant_voucher_daily: number;
  restaurant_diamond_daily: number;
  restaurant_voucher_reserve: number;
  restaurant_diamond_reserve: number;
  restaurant_auto_friend_clean: boolean;
  restaurant_auto_enabled: boolean;
  restaurant_auto_task: boolean;
  restaurant_auto_activity_claim: boolean;
  restaurant_auto_mall_free: boolean;
  restaurant_auto_mall_daily_welfare: boolean;
  restaurant_auto_mall_opening_share: boolean;
  restaurant_auto_clean_trash: boolean;
  restaurant_auto_clean_social_items: boolean;
  restaurant_auto_use_items: boolean;
  restaurant_auto_use_decor: boolean;
  restaurant_auto_gift_decor: boolean;
  restaurant_decor_gift_gids: string[];
  restaurant_auto_buy_takeout: boolean;
  restaurant_auto_buy_takeout_count: number;
  restaurant_auto_buy_takeout_voucher: boolean;
  restaurant_auto_buy_takeout_voucher_count: number;
  restaurant_auto_buy_takeout_diamond: boolean;
  restaurant_auto_buy_takeout_diamond_count: number;
  restaurant_auto_buy_takeout_limited_voucher: boolean;
  restaurant_auto_buy_takeout_limited_diamond: boolean;
  restaurant_auto_buy_takeout_limited_diamond_count: number;
  restaurant_check_minutes: number;
  restaurant_interval_minutes: number;
  restaurant_daily_coin_limit: number;
  restaurant_hire_hours: number;
  restaurant_hire_limit: number;
  restaurant_hire_roles: number[];
  restaurant_hire_allow_no_buff: boolean;
  restaurant_hire_duration_by_grade: boolean;
  restaurant_hire_hours_grade0: number;
  restaurant_hire_hours_grade1: number;
  restaurant_hire_hours_grade2: number;
  restaurant_hire_hours_grade3: number;
  restaurant_auto_dismiss: boolean;
  restaurant_dismiss_min_grade: number;
  /** 允许自动替换无特长/占位员工（默认开启，不受「高阶特长自动辞退」限制） */
  restaurant_auto_replace_placeholder: boolean;
  /** 仅雇佣有特长员工（默认关闭；开启后不雇佣无特长占位员工，空位将等待高阶候选） */
  restaurant_auto_hire_require_specialty: boolean;
  /** 启用员工/高阶候选到期后准点唤醒（默认开启） */
  restaurant_staff_wake_enabled: boolean;
  restaurant_friend_gids: string[];
  restaurant_friend_blacklist: string[];
  restaurant_quiet_enabled: boolean;
  restaurant_quiet_start: string;
  restaurant_quiet_end: string;
  restaurant_study_limit: number;
  restaurant_restock_count: number;
  restaurant_dish_strategy: 'level' | 'exp' | 'profit' | 'preferred';
  restaurant_main_dish: number;
  restaurant_side_dish: number;
  restaurant_fallback_strategy: 'level' | 'exp' | 'profit' | 'none';
  restaurant_inventory_first: boolean;
  restaurant_allow_stock_loss: boolean;
  restaurant_replacement_default_v2: boolean;
  restaurant_decor_budget: number;
  restaurant_auto_reveal_hint: boolean;
  restaurant_auto_study: boolean;
  restaurant_auto_study_fast: boolean;
  restaurant_auto_recall_study: boolean;
  restaurant_auto_research_recipe: boolean;
  restaurant_auto_select_dish: boolean;
  restaurant_auto_hire: boolean;
  restaurant_auto_restock: boolean;
  restaurant_auto_claim_reward: boolean;
  restaurant_auto_patrol: boolean;
  restaurant_auto_mooch: boolean;
  restaurant_auto_mooch_dish: boolean;
  restaurant_auto_place_items: boolean;
  /** 餐厅设施自动升级：餐厅等级与美食金币足够时，自动调用 UpgradeFurniture 将桌椅与灶台从 1 级升至 5 级（不改动装修布局、不买摆件/地毯/皮肤，仅用美食金币、不花钻石） */
  restaurant_auto_upgrade_facilities: boolean;
  /**
   * 巡田自动务农时跳过清理农场里已放置的互动道具（烟花 / 小兔子 / 大葱 / 青蛙）。
   * 关掉自动清理后，这些道具会留在场上等农场主手动点燃，方便和朋友互动；
   * 但同种道具同时在场上限为 1，不清理就无法继续放置。
   */
  skip_auto_social_cleanup: boolean;
  show_manual_fertilizer: boolean;
  /** 宠物看护：看护时长不足目标天数时自动买狗粮并喂食 */
  pet_auto_feed: boolean;
  /** 目标看护天数（1~30，默认 3） */
  pet_auto_feed_target_days: number;
  /** 允许自动用点券买狗粮（默认关闭，钻石永不自动花） */
  pet_auto_feed_use_coupon: boolean;
  /** 琼酿换万金：每日自动领取黑布林种子 */
  qingmei_auto_claim_seed: boolean;
  /** 琼酿换万金：自动酿造并分享出售 */
  qingmei_auto_brew_sell: boolean;
  /** 琼酿换万金：自动用点券购买特惠商城的每日限购黑布林礼包（默认关闭） */
  qingmei_auto_buy_coupon: boolean;
  /** 琼酿换万金：自动用钻石购买特惠商城的永久限购黑布林礼包（默认关闭） */
  qingmei_auto_buy_diamond: boolean;
}

export interface IntervalConfig {
  farm: number;
  farmMin: number;
  farmMax: number;
  friendMin: number;
  friendMax: number;
  helpMin: number;
  helpMax: number;
  stealMin: number;
  stealMax: number;
  [key: string]: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  continueFarm: boolean;
}

export interface AccountConfig {
  automation: AutomationConfig;
  plantingStrategy: PlantingStrategy;
  /** 优先种植 2×2 作物（独立开关，可与任意策略叠加）。 */
  prioritize2x2Crops: boolean;
  /** 任务作物优先（独立开关，可与任意策略叠加；策略为 task_priority 时同样生效）。 */
  prioritizeGrowthTasks: boolean;
  preferredSeedId: number;
  intervals: IntervalConfig;
  friendQuietHours: QuietHoursConfig;
  knownFriendGids: number[];
  knownFriendGidSyncCooldownSec: number;
  friendsListCacheTtlSec: number;
  friendBlacklist: number[];
  ranchFriendBlacklist: number[];
  plantBlacklist: number[];
  /** 不自动偷的好友 gid 名单：只停偷菜，帮助与捣乱照旧，手动偷取不受影响。 */
  stealBlacklist: number[];
  stealDelaySeconds: number;
  /** 成熟后延迟 N 分钟才偷（0 = 成熟即偷）；范围 0–1440，上限一天。 */
  stealMatureDelayMinutes: number;
  plantOrderRandom: boolean;
  plantDelaySeconds: number;
  fertilizerBuyOrganicCount: number;
  fertilizerBuyOrganicThresholdHours: number;
  fertilizerBuyNormalCount: number;
  fertilizerBuyNormalThresholdHours: number;
  fertilizerBuyCheckIntervalMinutes: number;
  /** 每天检查邮箱奖励的时间（0-23 点，默认 10 点）；到点后每天只触发一次。 */
  emailClaimHour: number;
  bagSeedPriority: number[];
  /** 是否为明确排在前面的多格背包种子保留尚未连成布局的空地。 */
  bagSeedMultiLandReservationEnabled: boolean;
  /** 背包种子优先级面板已见过的种子 ID（用于排序展示与新增种子识别）。 */
  bagSeedKnownIds: number[];
  /** 金虫放置：背包保留数量（低于该数量的金虫不投放）。 */
  goldenBugKeepCount: number;
  /** 金虫放置：单轮投放上限。 */
  goldenBugRoundLimit: number;
  /** seedId -> 允许种植的土地类型。缺 key 视为不限制。 */
  bagSeedLandTypes: Record<string, FertilizerLandType[]>;
  bagSeedFallbackStrategy: BagSeedFallbackStrategy;
  autoAcceptFriendMinLevel: number;
  autoAcceptRequireOwnLevel: boolean;
  autoAcceptHarvestStealEnabled: boolean;
  autoAcceptHarvestStealHarvest: number;
  autoAcceptHarvestStealSteal: number;
  /** 绑定的大号账号 ID（空字符串表示未绑定）。 */
  altBindMainAccountId: string;
  /** 是否启用小号成熟等待大号偷取后再自动收获。 */
  altWaitStealEnabled: boolean;
  /** 等待大号偷取的最长分钟数（1..240，默认 15），超时自动放行收获。 */
  altWaitStealTimeoutMinutes: number;
}

export interface OfflineReminder {
  notificationTypes: NotificationTypes;
  notificationSettings: NotificationSettings;
  channel: string;
  pushFormat: PushMessageFormat;
  /** 新增推送渠道的扩展参数（如 Ntfy topic、PushMe 等）。 */
  params: Record<string, string>;
  /** 离线提醒是否附加重登录链接：none / qq_link / qr_link。 */
  reloginUrlMode: string;
  endpoint: string;
  token: string;
  secret: string;
  title: string;
  msg: string;
  offlineDeleteSec: number;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  senderName: string;
  recipientEmail: string;
  emailContent: string;
}

export interface UIConfig {
  theme: 'light' | 'dark';
}

export interface WxKickoutReloginConfig {
  enabled: boolean;
  /** 0 = 使用 5min → 30min → 1h → 3h 的递增退避。 */
  delayMinutes: number;
  /** 每日自动连回上限；0 = 不限次数，同时取消连续失败熔断。 */
  dailyLimit: number;
  /** 自定义延迟的绝对有效期 ISO 时间；空串 = 一直生效。 */
  validUntil: string;
}

export interface LoginSettings {
  wechatQrLogin: boolean;
  qqQrLogin: boolean;
  napCatEndpoint: string;
  napCatSignature: string;
  wxKickoutRelogin: WxKickoutReloginConfig;
}

export interface DeviceInfo {
  os: string;
  clientVersion: string;
  sysSoftware: string;
  network: string;
  memory: string;
  deviceId: string;
  userAgent: string;
}

export interface SystemConfig {
  serverUrl: string;
  clientVersion: string;
  clientVersionUpdatedAt?: number;
  wxClientVersion: string;
  wxClientVersionUpdatedAt?: number;
  platform: string;
  os: string;
  timeZone: string;
  deviceInfo: DeviceInfo;
}

export interface GlobalConfig {
  accountConfigs: Record<string, AccountConfig>;
  defaultAccountConfig: AccountConfig;
  ui: UIConfig;
  loginSettings: LoginSettings;
  offlineReminder: OfflineReminder;
  systemConfig: SystemConfig | null;
}
