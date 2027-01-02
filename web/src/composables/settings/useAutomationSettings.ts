import type { Ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useSettingStore } from '@/stores/setting'
import {
  DEFAULT_MYSTERY_SHOP_BUY_TYPES,
  DEFAULT_MYSTERY_SHOP_SEED_TIERS,
  normalizeMysteryShopBuyTypes,
  normalizeMysteryShopSeedIds,
  normalizeMysteryShopSeedTiers,
} from '@/utils/mystery-shop'
import { migrateRanchMasterFields, migrateRanchUpgradeFields, RANCH_AUTOMATION_DEFAULTS } from '@/utils/ranch'

type AlertType = 'primary' | 'danger'

// 取值必须与后端 FertilizerLandType 完全一致，否则保存时会被后端过滤丢弃。
const allFertilizerLandTypes = ['blue-crystal', 'purple-gold', 'gold', 'black', 'red', 'normal']
// 默认不勾选蓝晶土地，与后端 DEFAULT_FERTILIZER_LAND_TYPES 保持一致，蓝晶需用户显式开启。
const defaultFertilizerLandTypes = allFertilizerLandTypes.filter(type => type !== 'blue-crystal')
// 旧版本前端把紫金土地存成了 'purple'，后端不认这个值；读取时迁移，避免用户已有勾选静默丢失。
const legacyFertilizerLandTypes: Record<string, string> = { purple: 'purple-gold' }

const defaultAutomation = {
  farm: false,
  task: false,
  sell: false,
  friend: false,
  friend_auto_accept: true,
  farm_push: false,
  farm_illustrated: true,
  land_upgrade: false,
  friend_steal: false,
  friend_help: false,
  friend_bad: false,
  friend_golden_bug: false,
  friend_help_exp_limit: false,
  friend_close_help_harvest: true,
  friend_close_help_plant: true,
  star_passport_claim: false,
  star_solar_claim: false,
  star_record_claim: false,
  qingmei_seed_claim: false,
  qingmei_wine_brew: false,
  qixi_dew_use: false,
  qixi_bridge_build: false,
  qixi_sachet_gift: false,
  qixi_friend_priority: [] as number[],
  rain_poem_bottle_buy: false,
  rain_poem_weather_collect: false,
  rain_poem_summon_use: false,
  rain_poem_prank_use: false,
  rain_poem_research_unlock: false,
  charity_flower_share_claim: false,
  charity_flower_donate: false,
  charity_flower_reward_claim: false,
  charity_flower_public_fund_claim: false,
  wish_sign_draw: false,
  wish_sign_choice: 1,
  wish_sign_claim: false,
  share_reward_share: false,
  share_reward_daily: false,
  share_reward_milestones: false,
  pet_diary_adopt: false,
  milk_tea_share_daily: false,
  milk_tea_share_rewards: false,
  milk_tea_fund_rewards: false,
  milk_tea_cashier: false,
  milk_tea_wages: false,
  milk_tea_upgrade: false,
  milk_tea_craft: false,
  milk_tea_boost: false,
  milk_tea_hire: false,
  milk_tea_hire_duration: 1,
  milk_tea_hire_talent: 0,
  milk_tea_seed_buy: false,
  pet_diary_feed: false,
  pet_diary_draw: false,
  pet_diary_story_claim: false,
  pet_diary_seed_claim: false,
  pet_diary_solar_claim: false,
  pet_diary_treasure_open: false,
  pet_diary_compensation_claim: false,
  pet_diary_charm_equip: false,
  pet_diary_battle: false,
  golden_bug_clear: true,
  farm_auto_clean_interaction_items: false,
  farm_auto_ignite_fireworks: false,
  fertilizer_gift: false,
  open_companion_gift: true,
  fertilizer_buy_organic: false,
  fertilizer_buy_normal: false,
  mall_coupon_gift_buy: false,
  mystery_shop_auto_buy: false,
  mystery_shop_buy_types: [...DEFAULT_MYSTERY_SHOP_BUY_TYPES],
  mystery_shop_seed_tiers: [...DEFAULT_MYSTERY_SHOP_SEED_TIERS],
  mystery_shop_seed_ids: [] as number[],
  mystery_shop_allow_gold: true,
  mystery_shop_allow_coupon: false,
  mystery_shop_allow_gold_bean: false,
  rare_shop_auto_refresh: false,
  rare_shop_allow_gold: true,
  rare_shop_only_locked_mutant_illustrated: false,
  rare_shop_purchase_notify: false,
  // 好友互动自动化默认关闭；开启后也只对勾选的好友放道具。
  close_friend_auto_enabled: false,
  close_friend_auto_interval_minutes: 30,
  close_friend_auto_place_item: true,
  close_friend_auto_claim_reward: true,
  close_friend_auto_gids: [] as number[],
  fertilizer: 'none',
  skip_own_weed_bug: false,
  fertilizer_multi_season: false,
  fertilizer_land_types: [...defaultFertilizerLandTypes],
  fertilizer_smart_seconds: 300,
  // 宠物旅行：开启主开关后按下面粒度调整，同游白名单为空即谁都不邀请 / 不接受。
  travel_auto_enabled: false,
  travel_auto_claim_letter: true,
  travel_auto_claim_settle: true,
  travel_auto_claim_pass: true,
  travel_auto_claim_initial: true,
  travel_auto_claim_card: true,
  travel_auto_start_trip: true,
  travel_auto_buy_food: true,
  travel_auto_buy_allow_gold: true,
  travel_auto_buy_allow_coupon: false,
  travel_auto_buy_allow_diamond: false,
  travel_auto_guard_swap: true,
  travel_auto_dog_priority: [] as string[],
  travel_auto_food_count: 1,
  travel_auto_toy_count: 1,
  travel_auto_invite: false,
  travel_auto_accept_invite: false,
  travel_auto_invite_uids: [] as string[],
  travel_auto_accept_uids: [] as string[],
  ...RANCH_AUTOMATION_DEFAULTS,
}

export function useAutomationSettings({
  currentAccountId,
  showAlert,
}: {
  currentAccountId: Ref<string | number | null | undefined>
  showAlert: (message: string, type?: AlertType) => void
}) {
  const settingStore = useSettingStore()
  const { settings } = storeToRefs(settingStore)

  const localAutomationSettings = ref({
    automation: {
      ...defaultAutomation,
      fertilizer: 'normal',
    },
    autoAcceptFriendMinLevel: 0,
    fertilizerBuyOrganicCount: 10,
    fertilizerBuyOrganicThresholdHours: 10,
    fertilizerBuyNormalCount: 10,
    fertilizerBuyNormalThresholdHours: 10,
    fertilizerBuyCheckIntervalMinutes: 30,
    goldenBugKeepCount: 0,
    goldenBugRoundLimit: 24,
    stealDelaySeconds: 0,
    stealMatureDelayMinutes: 0,
    stealBlacklist: [] as number[],
    altBindMainAccountId: '',
    altWaitStealEnabled: false,
    altWaitStealTimeoutMinutes: 15,
  })

  const automationSaving = ref(false)

  const fertilizerLandTypeOptions = [
    { label: '蓝晶土地', value: 'blue-crystal' },
    { label: '紫金土地', value: 'purple-gold' },
    { label: '金土地', value: 'gold' },
    { label: '黑土地', value: 'black' },
    { label: '红土地', value: 'red' },
    { label: '普通土地', value: 'normal' },
  ]

  // 与 core/src/types/config.ts 的 FertilizerMode 严格一致：后端只认这 7 个值，
  // 其它写法会被 normalizeFertilizerMode 静默回退，所以前端不提供无效选项。
  // 后两个「催熟」模式只在临熟阶段动化肥，播种与多季补肥完全不施肥。
  const fertilizerOptions = [
    { label: '普通 + 有机', value: 'both' },
    { label: '普通 + 临熟有机催熟', value: 'smart' },
    { label: '仅普通化肥', value: 'normal' },
    { label: '仅有机化肥', value: 'organic' },
    { label: '普通化肥催熟（只临熟）', value: 'normal_ripen' },
    { label: '有机化肥催熟（只临熟）', value: 'organic_ripen' },
    { label: '不施肥', value: 'none' },
  ]

  function normalizeFertilizerLandTypes(input: unknown) {
    const source = Array.isArray(input) ? input : defaultFertilizerLandTypes
    const normalized: string[] = []
    for (const item of source) {
      const raw = String(item || '').trim().toLowerCase()
      const value = legacyFertilizerLandTypes[raw] || raw
      if (!allFertilizerLandTypes.includes(value))
        continue
      if (normalized.includes(value))
        continue
      normalized.push(value)
    }
    return normalized
  }

  function syncLocalAutomationSettings() {
    if (settings.value) {
      const savedAutomation = settings.value.automation as Record<string, any> | undefined
      localAutomationSettings.value.automation = savedAutomation
        ? {
            ...defaultAutomation,
            ...savedAutomation,
          }
        : { ...defaultAutomation }
      // 旧服务端配置没有牧场总开关/分组总开关时，与后端迁移规则一致：
      // 已有对应动作开启就视为开启，避免合并默认值后把仍保存着 true 的子动作误门控掉。
      if (savedAutomation) {
        const merged = localAutomationSettings.value.automation as Record<string, any>
        for (const key of ['ranch_enabled', 'ranch_own_enabled', 'ranch_friend_enabled', 'ranch_reward_enabled'] as const) {
          if (typeof savedAutomation[key] !== 'boolean')
            merged[key] = undefined
        }
        // 旧配置只有 ranch_upgrade 总开关：先清掉合并进来的默认值，再按旧值补齐两项，供总开关迁移推导。
        for (const key of ['ranch_upgrade_housing', 'ranch_upgrade_grass_machine'] as const) {
          if (typeof savedAutomation[key] !== 'boolean')
            merged[key] = undefined
        }
        migrateRanchUpgradeFields(merged)
        migrateRanchMasterFields(merged)
      }

      localAutomationSettings.value.automation.fertilizer_land_types = normalizeFertilizerLandTypes(localAutomationSettings.value.automation.fertilizer_land_types)
      localAutomationSettings.value.automation.qixi_friend_priority = normalizeQixiFriendPriority(localAutomationSettings.value.automation.qixi_friend_priority)
      localAutomationSettings.value.automation.mystery_shop_buy_types = normalizeMysteryShopBuyTypes(localAutomationSettings.value.automation.mystery_shop_buy_types)
      localAutomationSettings.value.automation.mystery_shop_seed_tiers = normalizeMysteryShopSeedTiers(localAutomationSettings.value.automation.mystery_shop_seed_tiers)
      localAutomationSettings.value.automation.mystery_shop_seed_ids = normalizeMysteryShopSeedIds(localAutomationSettings.value.automation.mystery_shop_seed_ids)
      if (localAutomationSettings.value.automation.fertilizer_smart_seconds === undefined) {
        localAutomationSettings.value.automation.fertilizer_smart_seconds = 300
      }
      localAutomationSettings.value.autoAcceptFriendMinLevel = settings.value.autoAcceptFriendMinLevel ?? 0
      localAutomationSettings.value.fertilizerBuyOrganicCount = settings.value.fertilizerBuyOrganicCount ?? 10
      localAutomationSettings.value.fertilizerBuyOrganicThresholdHours = settings.value.fertilizerBuyOrganicThresholdHours ?? 10
      localAutomationSettings.value.fertilizerBuyNormalCount = settings.value.fertilizerBuyNormalCount ?? 10
      localAutomationSettings.value.fertilizerBuyNormalThresholdHours = settings.value.fertilizerBuyNormalThresholdHours ?? 10
      localAutomationSettings.value.fertilizerBuyCheckIntervalMinutes = settings.value.fertilizerBuyCheckIntervalMinutes ?? 30
      localAutomationSettings.value.goldenBugKeepCount = settings.value.goldenBugKeepCount ?? 0
      localAutomationSettings.value.goldenBugRoundLimit = settings.value.goldenBugRoundLimit ?? 24
      localAutomationSettings.value.stealDelaySeconds = settings.value.stealDelaySeconds ?? 0
      localAutomationSettings.value.stealMatureDelayMinutes = settings.value.stealMatureDelayMinutes ?? 0
      localAutomationSettings.value.stealBlacklist = Array.isArray(settings.value.stealBlacklist) ? settings.value.stealBlacklist : []
      localAutomationSettings.value.altBindMainAccountId = typeof settings.value.altBindMainAccountId === 'string' ? settings.value.altBindMainAccountId : ''
      localAutomationSettings.value.altWaitStealEnabled = settings.value.altWaitStealEnabled === true
      localAutomationSettings.value.altWaitStealTimeoutMinutes = settings.value.altWaitStealTimeoutMinutes ?? 15
    }
  }

  function normalizeQixiFriendPriority(value: unknown) {
    if (!Array.isArray(value))
      return []
    return [...new Set(value.map(Number).filter(gid => Number.isSafeInteger(gid) && gid > 0))]
  }

  async function saveAutomationSettings() {
    if (!currentAccountId.value)
      return
    const accountId = String(currentAccountId.value)
    automationSaving.value = true
    try {
      localAutomationSettings.value.automation.qixi_friend_priority = normalizeQixiFriendPriority(localAutomationSettings.value.automation.qixi_friend_priority)
      const fullSettings = {
        ...settings.value,
        automation: localAutomationSettings.value.automation,
        autoAcceptFriendMinLevel: localAutomationSettings.value.autoAcceptFriendMinLevel,
        fertilizerBuyOrganicCount: localAutomationSettings.value.fertilizerBuyOrganicCount,
        fertilizerBuyOrganicThresholdHours: localAutomationSettings.value.fertilizerBuyOrganicThresholdHours,
        fertilizerBuyNormalCount: localAutomationSettings.value.fertilizerBuyNormalCount,
        fertilizerBuyNormalThresholdHours: localAutomationSettings.value.fertilizerBuyNormalThresholdHours,
        fertilizerBuyCheckIntervalMinutes: localAutomationSettings.value.fertilizerBuyCheckIntervalMinutes,
        goldenBugKeepCount: localAutomationSettings.value.goldenBugKeepCount,
        goldenBugRoundLimit: localAutomationSettings.value.goldenBugRoundLimit,
        stealDelaySeconds: localAutomationSettings.value.stealDelaySeconds,
        stealMatureDelayMinutes: localAutomationSettings.value.stealMatureDelayMinutes,
        altBindMainAccountId: localAutomationSettings.value.altBindMainAccountId,
        altWaitStealEnabled: localAutomationSettings.value.altWaitStealEnabled,
        altWaitStealTimeoutMinutes: localAutomationSettings.value.altWaitStealTimeoutMinutes,
      }
      const res = await settingStore.saveSettings(accountId, fullSettings)
      if (res.ok) {
        showAlert('自动控制设置已保存', 'primary')

        // 如果启用了自动购买化肥，立即检测并购买
        if (localAutomationSettings.value.automation.fertilizer_buy_organic || localAutomationSettings.value.automation.fertilizer_buy_normal) {
          try {
            const buyRes = await api.post('/api/fertilizer/check-and-buy', {
              buyOrganic: localAutomationSettings.value.automation.fertilizer_buy_organic,
              buyNormal: localAutomationSettings.value.automation.fertilizer_buy_normal,
              organicCount: localAutomationSettings.value.fertilizerBuyOrganicCount,
              organicThresholdHours: localAutomationSettings.value.fertilizerBuyOrganicThresholdHours,
              normalCount: localAutomationSettings.value.fertilizerBuyNormalCount,
              normalThresholdHours: localAutomationSettings.value.fertilizerBuyNormalThresholdHours,
            }, {
              headers: { 'x-account-id': accountId },
            })
            if (buyRes.data?.ok) {
              const totalBought = (buyRes.data.organicBought || 0) + (buyRes.data.normalBought || 0)
              if (totalBought > 0) {
                showAlert(`已自动购买 ${totalBought} 个化肥`, 'primary')
              }
            }
          }
          catch (e) {
            console.error('检测购买化肥失败', e)
          }
        }
      }
      else {
        showAlert(`保存失败: ${res.error}`, 'danger')
      }
    }
    finally {
      automationSaving.value = false
    }
  }

  return {
    localAutomationSettings,
    automationSaving,
    fertilizerLandTypeOptions,
    fertilizerOptions,
    syncLocalAutomationSettings,
    saveAutomationSettings,
  }
}
