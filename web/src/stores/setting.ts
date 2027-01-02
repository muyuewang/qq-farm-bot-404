import type { RanchFeedStage } from '@/utils/ranch'
import type { PushMessageFormat } from '@/utils/push-channels'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { normalizePushFormat } from '@/utils/push-channels'

export interface AutomationConfig {
  farm?: boolean
  farm_push?: boolean
  farm_illustrated?: boolean
  land_upgrade?: boolean
  friend?: boolean
  friend_auto_accept?: boolean
  task?: boolean
  star_passport_claim?: boolean
  star_solar_claim?: boolean
  star_record_claim?: boolean
  qingmei_seed_claim?: boolean
  qingmei_wine_brew?: boolean
  qixi_dew_use?: boolean
  qixi_bridge_build?: boolean
  qixi_sachet_gift?: boolean
  qixi_friend_priority?: number[]
  rain_poem_bottle_buy?: boolean
  rain_poem_weather_collect?: boolean
  rain_poem_summon_use?: boolean
  rain_poem_prank_use?: boolean
  rain_poem_research_unlock?: boolean
  charity_flower_share_claim?: boolean
  charity_flower_donate?: boolean
  charity_flower_reward_claim?: boolean
  charity_flower_public_fund_claim?: boolean
  wish_sign_draw?: boolean
  wish_sign_choice?: number
  wish_sign_claim?: boolean
  share_reward_share?: boolean
  share_reward_daily?: boolean
  share_reward_milestones?: boolean
  pet_diary_adopt?: boolean
  milk_tea_share_daily?: boolean
  milk_tea_share_rewards?: boolean
  milk_tea_fund_rewards?: boolean
  milk_tea_cashier?: boolean
  milk_tea_wages?: boolean
  milk_tea_upgrade?: boolean
  milk_tea_craft?: boolean
  milk_tea_boost?: boolean
  milk_tea_hire?: boolean
  milk_tea_hire_duration?: number
  milk_tea_hire_talent?: number
  milk_tea_seed_buy?: boolean
  pet_diary_feed?: boolean
  pet_diary_draw?: boolean
  pet_diary_story_claim?: boolean
  pet_diary_seed_claim?: boolean
  pet_diary_solar_claim?: boolean
  pet_diary_treasure_open?: boolean
  pet_diary_compensation_claim?: boolean
  pet_diary_charm_equip?: boolean
  pet_diary_battle?: boolean
  sell?: boolean
  fertilizer_gift?: boolean
  fertilizer_buy_organic?: boolean
  fertilizer_buy_normal?: boolean
  mall_coupon_gift_buy?: boolean
  /** 自动领取四川图鉴进度达标档位的奖励 */
  travel_auto_claim_book_progress?: boolean
  /** 文创藏品收集到后自动激活（0→1 星，只激活不升星） */
  travel_auto_activate_collection?: boolean
  /** 藏品评分达标后自动领取档位奖励（一次打包领所有达标档） */
  travel_auto_claim_collection_score?: boolean
  /** 宠物旅行自动出行宠物犬优先顺序（dog_id 数组；空数组=按旅行加点降序） */
  travel_auto_dog_priority?: string[]
  /** 自动出发（自己带行囊出游）；关闭后只接受白名单同游邀请 */
  travel_auto_start_trip?: boolean
  /** 自动出发每次携带的食物份数（1~9，默认 1） */
  travel_auto_food_count?: number
  /** 自动出发每次携带的玩具份数（0~9，默认 1；0 表示不带玩具） */
  travel_auto_toy_count?: number
  pet_auto_feed?: boolean
  /** 目标看护天数（1~30） */
  pet_auto_feed_target_days?: number
  /** 允许自动用点券买狗粮 */
  pet_auto_feed_use_coupon?: boolean
  /** 琼酿换万金：每日自动领取黑布林种子 */
  qingmei_auto_claim_seed?: boolean
  /** 琼酿换万金：自动酿造并分享出售 */
  qingmei_auto_brew_sell?: boolean
  /** 琼酿换万金：自动用点券买特惠商城每日限购黑布林礼包 */
  qingmei_auto_buy_coupon?: boolean
  /** 琼酿换万金：自动用钻石买特惠商城永久限购黑布林礼包 */
  qingmei_auto_buy_diamond?: boolean
  mystery_shop_auto_buy?: boolean
  mystery_shop_buy_types?: ('seed' | 'fertilizer' | 'golden_bug')[]
  mystery_shop_seed_tiers?: number[]
  mystery_shop_seed_ids?: number[]
  mystery_shop_allow_gold?: boolean
  mystery_shop_allow_coupon?: boolean
  mystery_shop_allow_gold_bean?: boolean
  rare_shop_auto_refresh?: boolean
  rare_shop_allow_gold?: boolean
  rare_shop_only_locked_mutant_illustrated?: boolean
  rare_shop_purchase_notify?: boolean
  // 好友互动自动化：主开关 + 子开关 + 选定好友的 GID 列表（普通好友即可）。
  close_friend_auto_enabled?: boolean
  close_friend_auto_interval_minutes?: number
  close_friend_auto_place_item?: boolean
  close_friend_auto_claim_reward?: boolean
  close_friend_auto_gids?: number[]
  fertilizer?: string
  fertilizer_multi_season?: boolean
  fertilizer_land_types?: string[]
  fertilizer_smart_seconds?: number
  // 牧场牧草机余量低于该百分比时才会自动补满（1–100），后端默认 20。
  ranch_grass_threshold_percent?: number
  ranch_market_organic?: boolean
  // 集市兑换按货币拆成独立开关；旧 ranch_market_organic 只用于兼容旧配置。
  ranch_market_organic_poop?: boolean
  ranch_market_organic_pinecone?: boolean
  /** 只买正在打折的松果换化肥（折后价低于原价且在折扣期内）；不打折不买。 */
  ranch_market_discount_pinecone?: boolean
  // 动物腾栏后顺带补领普通与巨大图鉴奖励。
  ranch_illustrated?: boolean
  // 培育所自动培育、闪耀动物自动放置与自动领取掉落礼包。
  ranch_lab_auto?: boolean
  // 自动培育是否允许使用点券次数、每周点券次数上限、方案、参与动物与固定动物。
  ranch_lab_allow_coupon?: boolean
  ranch_lab_coupon_limit?: number
  ranch_lab_plan?: string
  ranch_lab_animals?: number[]
  ranch_lab_animal?: number
  // 自动放养背包里的闪耀幼崽到空栏位，不替换已有动物。
  ranch_shine_stock?: boolean
  ranch_decor_place?: boolean
  ranch_decor_gift?: boolean
  ranch_open_shiny_gift?: boolean
  // 罐头的使用时机，四种取值见 utils/ranch.ts 的 RANCH_FEED_STAGES。
  ranch_feed_normal_stage?: RanchFeedStage
  ranch_feed_organic_stage?: RanchFeedStage
  // 21 级后服务端下发的一级棚需要单独解锁；免费但会改动账号状态，默认关闭。
  ranch_activate_shed?: boolean
  // 背包幼崽的放养优先顺序，只允许放对应设施能养的幼崽；空数组表示按等级从高到低。
  ranch_coop_cub_priority?: number[]
  ranch_shed_cub_priority?: number[]
  friend_steal?: boolean
  friend_help?: boolean
  friend_bad?: boolean
  friend_golden_bug?: boolean
  friend_help_exp_limit?: boolean
  friend_close_help_harvest?: boolean
  friend_close_help_plant?: boolean
  open_companion_gift?: boolean
  golden_bug_clear?: boolean
  skip_own_weed_bug?: boolean
  skip_auto_social_cleanup?: boolean
  /** 独立定时清理自家农场普通互动道具（不含烟花）。 */
  farm_auto_clean_interaction_items?: boolean
  /** 独立定时点燃自家农场烟花（6001/6002）。 */
  farm_auto_ignite_fireworks?: boolean
}

export interface IntervalsConfig {
  farm?: number
  friend?: number
  farmMin?: number
  farmMax?: number
  friendMin?: number
  friendMax?: number
  helpMin?: number
  helpMax?: number
}

export interface FriendQuietHoursConfig {
  enabled?: boolean
  start?: string
  end?: string
}

export interface NotificationTypesConfig {
  offline: boolean
  dailyReport: boolean
  activityEndReminder: boolean
  mysteryArrival: boolean
  mysteryPurchase: boolean
  rareShopPurchase: boolean
  restaurant_staff_hired?: boolean
  restaurant_staff_blocked?: boolean
  [key: string]: boolean | undefined
}

export interface NotificationSettingsConfig {
  dailyReportTime: string
  activityEndTime: string
  dailyReportIncludeRanch: boolean
  dailyReportIncludeRestaurant: boolean
}

export interface OfflineConfig {
  notificationTypes: NotificationTypesConfig
  notificationSettings: NotificationSettingsConfig
  channel: string
  pushFormat: PushMessageFormat
  params: Record<string, string>
  reloginUrlMode: string
  endpoint: string
  token: string
  secret: string
  title: string
  msg: string
  offlineDeleteSec: number
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpPass: string
  senderName: string
  recipientEmail: string
  emailContent: string
}

export interface OfflineConfigSavePayload extends Partial<Omit<OfflineConfig, 'notificationTypes' | 'notificationSettings'>> {
  notificationTypes?: Partial<NotificationTypesConfig>
  notificationSettings?: Partial<NotificationSettingsConfig>
  confirmed?: boolean
  confirmText?: string
}

export interface UIConfig {
  theme?: string
}

export interface SettingsState {
  plantingStrategy: string
  prioritize2x2Crops: boolean
  prioritizeGrowthTasks: boolean
  bagSeedPriority: number[]
  bagSeedKnownIds: number[]
  bagSeedFallbackStrategy: string
  autoAcceptFriendMinLevel: number
  intervals: IntervalsConfig
  friendQuietHours: FriendQuietHoursConfig
  automation: AutomationConfig
  ui: UIConfig
  offlineReminder: OfflineConfig
  fertilizerBuyOrganicCount: number
  fertilizerBuyOrganicThresholdHours: number
  fertilizerBuyNormalCount: number
  fertilizerBuyNormalThresholdHours: number
  fertilizerBuyCheckIntervalMinutes: number
  goldenBugKeepCount: number
  goldenBugRoundLimit: number
  /** 同一轮两位好友之间的偷菜间隔（秒，0–300）。 */
  stealDelaySeconds: number
  /** 成熟后延迟 N 分钟才偷（0–1440，0 = 成熟即偷）。 */
  stealMatureDelayMinutes: number
  /** 不偷的好友 gid 名单（只读展示，供摘要显示人数；写入走名单端点）。 */
  stealBlacklist: number[]
  /** 绑定的大号账号 ID（空字符串表示未绑定）。 */
  altBindMainAccountId: string
  /** 成熟后等待大号偷取再自动收获。 */
  altWaitStealEnabled: boolean
  /** 等待大号偷取的最大时长（分钟，1–240）。 */
  altWaitStealTimeoutMinutes: number
}

function createDefaultOfflineReminder(): OfflineConfig {
  return {
    notificationTypes: {
      offline: true,
      dailyReport: false,
      activityEndReminder: false,
      mysteryArrival: false,
      mysteryPurchase: false,
      rareShopPurchase: false,
      restaurant_staff_hired: false,
      restaurant_staff_blocked: false,
    },
    notificationSettings: {
      dailyReportTime: '20:00',
      activityEndTime: '20:00',
      dailyReportIncludeRanch: true,
      dailyReportIncludeRestaurant: true,
    },
    params: {},
    channel: 'smtp',
    pushFormat: 'text',
    reloginUrlMode: 'none',
    endpoint: '',
    token: '',
    secret: '',
    title: '',
    msg: '',
    offlineDeleteSec: 0,
    smtpHost: '',
    smtpPort: 465,
    smtpUser: '',
    smtpPass: '',
    senderName: '',
    recipientEmail: '',
    emailContent: '',
  }
}

function normalizeOfflineReminder(input: Partial<OfflineConfig> | null | undefined): OfflineConfig {
  const defaults = createDefaultOfflineReminder()
  const channel = String(input?.channel ?? defaults.channel).trim().toLowerCase()
  return {
    ...defaults,
    ...(input || {}),
    channel,
    pushFormat: normalizePushFormat(channel, input?.pushFormat),
    notificationTypes: {
      ...defaults.notificationTypes,
      ...(input?.notificationTypes || {}),
    },
    notificationSettings: {
      ...defaults.notificationSettings,
      ...(input?.notificationSettings || {}),
    },
    params: {
      ...(input?.params || {}),
    },
  }
}

export const useSettingStore = defineStore('setting', () => {
  const settings = ref<SettingsState>({
    plantingStrategy: 'max_exp',
    prioritize2x2Crops: false,
    prioritizeGrowthTasks: false,
    bagSeedPriority: [],
    bagSeedKnownIds: [],
    bagSeedFallbackStrategy: 'level',
    autoAcceptFriendMinLevel: 0,
    intervals: {},
    friendQuietHours: { enabled: false, start: '23:00', end: '07:00' },
    automation: {},
    ui: {},
    offlineReminder: createDefaultOfflineReminder(),
    fertilizerBuyOrganicCount: 10,
    fertilizerBuyOrganicThresholdHours: 10,
    fertilizerBuyNormalCount: 10,
    fertilizerBuyNormalThresholdHours: 10,
    fertilizerBuyCheckIntervalMinutes: 30,
    goldenBugKeepCount: 0,
    goldenBugRoundLimit: 24,
    stealDelaySeconds: 0,
    stealMatureDelayMinutes: 0,
    stealBlacklist: [],
    altBindMainAccountId: '',
    altWaitStealEnabled: false,
    altWaitStealTimeoutMinutes: 15,
  })
  const loading = ref(false)
  let fetchRequestId = 0

  function isCurrentAccount(accountId: string) {
    const accountStore = useAccountStore()
    const currentId = String((accountStore.currentAccountId as { value?: string })?.value ?? accountStore.currentAccountId ?? '')
    return currentId === String(accountId)
  }

  function clearSettingsState() {
    settings.value = {
      plantingStrategy: 'max_exp',
      prioritize2x2Crops: false,
      prioritizeGrowthTasks: false,
      bagSeedPriority: [],
      bagSeedKnownIds: [],
      bagSeedFallbackStrategy: 'level',
      autoAcceptFriendMinLevel: 0,
      intervals: {},
      friendQuietHours: { enabled: false, start: '23:00', end: '07:00' },
      automation: {},
      ui: {},
      offlineReminder: createDefaultOfflineReminder(),
      fertilizerBuyOrganicCount: 10,
      fertilizerBuyOrganicThresholdHours: 10,
      fertilizerBuyNormalCount: 10,
      fertilizerBuyNormalThresholdHours: 10,
      fertilizerBuyCheckIntervalMinutes: 30,
      goldenBugKeepCount: 0,
      goldenBugRoundLimit: 24,
      stealDelaySeconds: 0,
      stealMatureDelayMinutes: 0,
      stealBlacklist: [],
      altBindMainAccountId: '',
      altWaitStealEnabled: false,
      altWaitStealTimeoutMinutes: 15,
    }
    loading.value = false
  }

  async function fetchSettings(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    const requestId = ++fetchRequestId
    loading.value = true
    try {
      const { data } = await api.get('/api/settings', {
        headers: { 'x-account-id': accountId },
      })
      if (requestId !== fetchRequestId || !isCurrentAccount(requestedId))
        return
      if (data && data.ok && data.data) {
        const d = data.data
        settings.value.plantingStrategy = d.plantingStrategy || d.strategy || 'max_exp'
        settings.value.prioritize2x2Crops = d.prioritize2x2Crops === true
        settings.value.prioritizeGrowthTasks = d.prioritizeGrowthTasks === true
        settings.value.intervals = d.intervals || {}
        settings.value.friendQuietHours = d.friendQuietHours || { enabled: false, start: '23:00', end: '07:00' }
        settings.value.automation = d.automation || {}
        settings.value.ui = d.ui || {}
        settings.value.autoAcceptFriendMinLevel = d.autoAcceptFriendMinLevel ?? 0
        settings.value.offlineReminder = normalizeOfflineReminder(d.offlineReminder)
        settings.value.fertilizerBuyOrganicCount = d.fertilizerBuyOrganicCount ?? 10
        settings.value.fertilizerBuyOrganicThresholdHours = d.fertilizerBuyOrganicThresholdHours ?? 10
        settings.value.fertilizerBuyNormalCount = d.fertilizerBuyNormalCount ?? 10
        settings.value.fertilizerBuyNormalThresholdHours = d.fertilizerBuyNormalThresholdHours ?? 10
        settings.value.fertilizerBuyCheckIntervalMinutes = d.fertilizerBuyCheckIntervalMinutes ?? 30
        settings.value.goldenBugKeepCount = d.goldenBugKeepCount ?? 0
        settings.value.goldenBugRoundLimit = d.goldenBugRoundLimit ?? 24
        settings.value.stealDelaySeconds = d.stealDelaySeconds ?? 0
        settings.value.stealMatureDelayMinutes = d.stealMatureDelayMinutes ?? 0
        settings.value.stealBlacklist = Array.isArray(d.stealBlacklist) ? d.stealBlacklist : []
        settings.value.altBindMainAccountId = typeof d.altBindMainAccountId === 'string' ? d.altBindMainAccountId : ''
        settings.value.altWaitStealEnabled = d.altWaitStealEnabled === true
        settings.value.altWaitStealTimeoutMinutes = d.altWaitStealTimeoutMinutes ?? 15
        settings.value.bagSeedPriority = d.bagSeedPriority ?? []
        settings.value.bagSeedKnownIds = d.bagSeedKnownIds ?? []
        settings.value.bagSeedFallbackStrategy = d.bagSeedFallbackStrategy ?? 'level'
      }
    }
    finally {
      if (requestId === fetchRequestId)
        loading.value = false
    }
  }

  async function saveSettings(accountId: string, newSettings: any) {
    if (!accountId)
      return { ok: false, error: '未选择账号' }
    loading.value = true
    try {
      const settingsPayload = {
        automation: newSettings.automation,
        plantingStrategy: newSettings.plantingStrategy,
        prioritize2x2Crops: newSettings.prioritize2x2Crops === true,
        prioritizeGrowthTasks: newSettings.prioritizeGrowthTasks === true,
        bagSeedPriority: newSettings.bagSeedPriority ?? [],
        bagSeedKnownIds: newSettings.bagSeedKnownIds ?? [],
        bagSeedFallbackStrategy: newSettings.bagSeedFallbackStrategy ?? 'level',
        autoAcceptFriendMinLevel: newSettings.autoAcceptFriendMinLevel ?? 0,
        intervals: newSettings.intervals,
        friendQuietHours: newSettings.friendQuietHours,
        fertilizerBuyOrganicCount: newSettings.fertilizerBuyOrganicCount ?? 10,
        fertilizerBuyOrganicThresholdHours: newSettings.fertilizerBuyOrganicThresholdHours ?? 10,
        fertilizerBuyNormalCount: newSettings.fertilizerBuyNormalCount ?? 10,
        fertilizerBuyNormalThresholdHours: newSettings.fertilizerBuyNormalThresholdHours ?? 10,
        fertilizerBuyCheckIntervalMinutes: newSettings.fertilizerBuyCheckIntervalMinutes ?? 30,
        goldenBugKeepCount: newSettings.goldenBugKeepCount ?? 0,
        goldenBugRoundLimit: newSettings.goldenBugRoundLimit ?? 24,
        stealDelaySeconds: newSettings.stealDelaySeconds ?? 0,
        stealMatureDelayMinutes: newSettings.stealMatureDelayMinutes ?? 0,
        altBindMainAccountId: typeof newSettings.altBindMainAccountId === 'string' ? newSettings.altBindMainAccountId : '',
        altWaitStealEnabled: newSettings.altWaitStealEnabled === true,
        altWaitStealTimeoutMinutes: newSettings.altWaitStealTimeoutMinutes ?? 15,
      }

      const { data: saveResult } = await api.post('/api/settings/save', settingsPayload, {
        headers: { 'x-account-id': accountId },
      })
      // worker 尚未确认应用时后端返回 202 / ok:false / unconfirmed:true，
      // 不能当成保存成功，否则 UI 会提示已生效但配置其实还没落地。
      const unconfirmed = saveResult?.unconfirmed === true || saveResult?.status === 'unconfirmed'

      await fetchSettings(accountId)
      if (unconfirmed) {
        return { ok: false, error: saveResult?.error || '配置已提交，等待后台确认后生效', unconfirmed: true }
      }
      return { ok: true }
    }
    finally {
      loading.value = false
    }
  }

  async function saveOfflineConfig(config: OfflineConfigSavePayload) {
    loading.value = true
    try {
      const { data } = await api.post('/api/settings/offline-reminder', config)
      if (data && data.ok) {
        settings.value.offlineReminder = normalizeOfflineReminder(data.data || config)
        return { ok: true }
      }
      return { ok: false, error: '保存失败' }
    }
    finally {
      loading.value = false
    }
  }

  return {
    settings,
    loading,
    clearSettingsState,
    fetchSettings,
    saveSettings,
    saveOfflineConfig,
  }
})
