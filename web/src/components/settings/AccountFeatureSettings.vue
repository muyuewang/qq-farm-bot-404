<script setup lang="ts">
import type { SettingsExpandCommand } from '@/components/settings/settings-view-context'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from 'vue'
import ActivitySettingsPanel from '@/components/settings/panels/ActivitySettingsPanel.vue'
import FarmSettingsPanel from '@/components/settings/panels/FarmSettingsPanel.vue'
import FriendSettingsPanel from '@/components/settings/panels/FriendSettingsPanel.vue'
import RanchSettingsPanel from '@/components/settings/panels/RanchSettingsPanel.vue'
import ShopSettingsPanel from '@/components/settings/panels/ShopSettingsPanel.vue'
import RestaurantStrategyPanel from '@/components/settings/RestaurantStrategyPanel.vue'
import { SETTINGS_VIEW_CONTEXT_KEY } from '@/components/settings/settings-view-context'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import {
  CHARITY_FLOWER_ACTIVITY_WINDOW,
  CHUANSHU_ACTIVITY_WINDOW,
  isWithinActivityWindowMs,
  MILK_TEA_ACTIVITY_WINDOW,
  MILK_TEA_BUSINESS_WINDOW,
  PET_DIARY_ACTIVITY_WINDOW,
  QINGMEI_ACTIVITY_WINDOW,
  RAIN_POEM_ACTIVITY_WINDOW,
  SHARE_REWARD_ACTIVITY_WINDOW,
  WISH_SIGN_ACTIVITY_WINDOW,
} from '@/constants/activity-windows'
import { isRanchActionActive, RANCH_AUTOMATION_SWITCHES } from '@/utils/ranch'
import { RESTAURANT_AUTOMATION_SWITCH_KEYS } from '@/utils/restaurant-automation'

export type SceneKey = 'farm' | 'friends' | 'ranch' | 'restaurant' | 'shop' | 'activity'

const SCENE_STORAGE_KEY = 'settings-account-scene'
const SCENE_KEYS: SceneKey[] = ['farm', 'friends', 'ranch', 'restaurant', 'shop', 'activity']

const props = defineProps<{
  currentAccountName: string | null
  currentAccountId: string | number | null | undefined
  loading: boolean
  saving: boolean
  savedVersion?: number
  bulkSaving?: boolean
  bulkDisabled?: boolean
  plantingStrategyOptions: any[]
  bagFallbackStrategyOptions: any[]
  strategyPreviewLabel: string | null
  fertilizerLandTypeOptions: any[]
  fertilizerOptions: any[]
}>()

const emit = defineEmits<{
  save: [scene: SceneKey, quiet?: boolean]
  saveAll: []
  openNotificationSettings: []
}>()

const strategy = defineModel<any>('strategy', { required: true })
const automation = defineModel<any>('automation', { required: true })
const rootRef = ref<HTMLElement | null>(null)
const restaurantPanelRef = ref<InstanceType<typeof RestaurantStrategyPanel> | null>(null)

function getInitialScene(): SceneKey {
  try {
    const saved = localStorage.getItem(SCENE_STORAGE_KEY)
    if (saved && SCENE_KEYS.includes(saved as SceneKey))
      return saved as SceneKey
  }
  catch {}
  return 'farm'
}

const activeScene = ref<SceneKey>(getInitialScene())

// ==================== 搜索 / 仅看已开启 / 全部展开收起 ====================
const searchQuery = ref('')
const onlyEnabled = ref(false)
const expandCommand = ref<SettingsExpandCommand>({ seq: 0, mode: 'expand' })
const sectionVisibility = reactive<Record<string, boolean>>({})

function setSectionVisible(id: string, visible: boolean) {
  sectionVisibility[id] = visible
}

function sendExpandCommand(mode: SettingsExpandCommand['mode'], targetId?: string) {
  expandCommand.value = {
    seq: expandCommand.value.seq + 1,
    mode,
    targetId,
  }
}

function clearFilters() {
  searchQuery.value = ''
  onlyEnabled.value = false
}

provide(SETTINGS_VIEW_CONTEXT_KEY, {
  expandCommand,
  searchQuery,
  onlyEnabled,
  setSectionVisible,
})

const SCENE_KEYWORDS: Record<SceneKey, string[]> = {
  farm: ['农场', '种植', '选种', '巡田', '收获', '卖果实', '出售', '烟花', '黄金虫', '图鉴', '施肥', '化肥', '补肥', '升级土地', '有机肥', '无机肥', '2×2', '草虫', '大小号', '小号', '大号', '等待偷取'],
  friends: ['好友', '偷菜', '不偷名单', '帮忙', '捣乱', '黄金虫', '密友', '互动道具', '好友申请', '自动通过', '帮收', '帮种', '巡查间隔'],
  ranch: ['牧场', '牧草', '罐头', '闪耀', '幼崽', '补栏', '窝', '棚', '图鉴', '松果', '点券', '抚摸', '蚊子', '实验室', '奖励'],
  restaurant: ['餐厅', '外卖', '菜谱', '研发', '补货', '厨房', '设施升级', '桌椅', '灶台', '偷师', '员工', '招聘', '裁员', '班次', '装修', '厨神券', '礼包商店', '限时商店', '垃圾'],
  shop: ['商店', '神秘商人', '稀有商店', '自动刷新', '自动购买', '超变', '广告', '金币'],
  activity: ['活动', '日常任务', '节令', '狗粮', '宠物', '看护', '旅行', '川蜀', '同游', '白名单', '明信片', '琼酿', '黑布林', '奶茶', '公益', '小红花', '秋祈', '快乐不独享', '雨落成诗', '萌宠', '比熊'],
}

const crossSceneMatches = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q)
    return []
  return scenes.filter(scene =>
    scene.key !== activeScene.value
    && SCENE_KEYWORDS[scene.key].some(word => word.toLowerCase().includes(q) || q.includes(word.toLowerCase())),
  )
})

function jumpToScene(key: SceneKey) {
  activeScene.value = key
}

function scrollToTop() {
  const scrollParent = rootRef.value?.closest('.app-scroll') as HTMLElement | null
  if (scrollParent)
    scrollParent.scrollTo({ top: 0, behavior: 'auto' })
  else if (typeof window !== 'undefined')
    window.scrollTo({ top: 0, behavior: 'auto' })
}

watch(activeScene, async (nextScene) => {
  try {
    localStorage.setItem(SCENE_STORAGE_KEY, nextScene)
  }
  catch {}
  for (const key of Object.keys(sectionVisibility))
    delete sectionVisibility[key]
  await nextTick()
  scrollToTop()
})

type SceneTone = 'emerald' | 'sky' | 'lime' | 'orange' | 'amber' | 'violet'

const sceneToneClass: Record<SceneTone, string> = {
  emerald: 'bg-emerald-50 text-emerald-600 ring-1 ring-inset ring-emerald-200/70 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800/60',
  sky: 'bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-200/70 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-800/60',
  lime: 'bg-lime-50 text-lime-700 ring-1 ring-inset ring-lime-200/70 dark:bg-lime-950/40 dark:text-lime-300 dark:ring-lime-800/60',
  orange: 'bg-orange-50 text-orange-600 ring-1 ring-inset ring-orange-200/70 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-800/60',
  amber: 'bg-amber-50 text-amber-600 ring-1 ring-inset ring-amber-200/70 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-800/60',
  violet: 'bg-violet-50 text-violet-600 ring-1 ring-inset ring-violet-200/70 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-800/60',
}

interface SceneMeta {
  key: SceneKey
  title: string
  description: string
  icon: string
  tone: SceneTone
}

const scenes: SceneMeta[] = [
  { key: 'farm', title: '农场', description: '选种、收获、出售、土地升级与化肥', icon: 'i-carbon-sprout', tone: 'emerald' },
  { key: 'friends', title: '好友与偷菜', description: '偷菜规则、好友互动、密友与申请过滤', icon: 'i-carbon-user-multiple', tone: 'sky' },
  { key: 'ranch', title: '牧场', description: '栏舍养殖、牧草罐头、闪耀实验室与奖励', icon: 'i-carbon-wheat', tone: 'lime' },
  { key: 'restaurant', title: '餐厅', description: '每日领取、外卖、菜品厨房、偷师与员工', icon: 'i-carbon-restaurant', tone: 'orange' },
  { key: 'shop', title: '商店与商人', description: '神秘商人自动购买与稀有商店自动刷新', icon: 'i-carbon-store', tone: 'amber' },
  { key: 'activity', title: '日常与活动', description: '日常任务、宠物看护与限时活动自动化', icon: 'i-carbon-events', tone: 'violet' },
]

const ranchKeys = RANCH_AUTOMATION_SWITCHES.map(item => item.key)
const ranchEnabledCount = computed(() =>
  ranchKeys.filter(key => isRanchActionActive(key, automation.value?.automation || {})).length,
)
const restaurantEnabledCount = computed(() =>
  RESTAURANT_AUTOMATION_SWITCH_KEYS.filter(key => automation.value?.automation?.[key] === true).length,
)

const nowMs = ref(Date.now())
let nowTimer: ReturnType<typeof window.setInterval> | null = null

function isFertilizerActive(auto: Record<string, any>): boolean {
  return typeof auto.fertilizer === 'string' && auto.fertilizer.trim() !== '' && auto.fertilizer !== 'none'
}

const QINGMEI_KEYS = ['qingmei_auto_claim_seed', 'qingmei_auto_brew_sell', 'qingmei_auto_buy_coupon', 'qingmei_auto_buy_diamond'] as const
const RAIN_POEM_KEYS = ['rain_poem_bottle_buy', 'rain_poem_weather_collect', 'rain_poem_summon_use', 'rain_poem_prank_use', 'rain_poem_research_unlock'] as const
const CHARITY_FLOWER_KEYS = ['charity_flower_share_claim', 'charity_flower_donate', 'charity_flower_reward_claim', 'charity_flower_public_fund_claim'] as const
const WISH_SIGN_KEYS = ['wish_sign_draw', 'wish_sign_claim'] as const
const SHARE_REWARD_KEYS = ['share_reward_share', 'share_reward_daily', 'share_reward_milestones'] as const
const MILK_TEA_BASE_KEYS = ['mall_coupon_gift_buy', 'milk_tea_cashier', 'milk_tea_wages', 'milk_tea_share_daily', 'milk_tea_share_rewards', 'milk_tea_fund_rewards'] as const
const MILK_TEA_BUSINESS_KEYS = ['milk_tea_upgrade', 'milk_tea_craft', 'milk_tea_boost', 'milk_tea_hire', 'milk_tea_seed_buy'] as const
const PET_DIARY_KEYS = ['pet_diary_adopt', 'pet_diary_feed', 'pet_diary_draw', 'pet_diary_story_claim', 'pet_diary_seed_claim', 'pet_diary_solar_claim', 'pet_diary_treasure_open', 'pet_diary_compensation_claim', 'pet_diary_charm_equip', 'pet_diary_battle'] as const

function countEnabledKeys(auto: Record<string, any>, keys: readonly string[]): number {
  return keys.filter(key => auto[key] === true).length
}

function getSceneActiveCount(key: SceneKey): number {
  const auto = automation.value?.automation || {}
  if (key === 'farm') {
    return [
      auto.farm === true,
      auto.sell === true,
      isFertilizerActive(auto),
      auto.land_upgrade === true,
      auto.fertilizer_buy_organic === true,
      auto.fertilizer_buy_normal === true,
      auto.farm_auto_clean_interaction_items === true,
      auto.farm_auto_ignite_fireworks === true,
      auto.farm_illustrated === true,
    ].filter(Boolean).length
  }
  if (key === 'friends') {
    let count = 0
    if (auto.friend === true) {
      count += countEnabledKeys(auto, [
        'friend_steal',
        'friend_help',
        'friend_bad',
        'friend_golden_bug',
        'friend_close_help_harvest',
        'friend_close_help_plant',
      ])
    }
    if (auto.close_friend_auto_enabled === true)
      count += 1
    if (auto.friend_auto_accept === true)
      count += 1
    return count
  }
  if (key === 'ranch')
    return auto.ranch_enabled === true ? ranchEnabledCount.value : 0
  if (key === 'restaurant')
    return auto.restaurant_auto_enabled === true ? restaurantEnabledCount.value : 0
  if (key === 'shop')
    return (auto.mystery_shop_auto_buy === true ? 1 : 0) + (auto.rare_shop_auto_refresh === true ? 1 : 0)

  const now = nowMs.value
  const showChuanshuActivity = isWithinActivityWindowMs(CHUANSHU_ACTIVITY_WINDOW, now)
  const baseActivityKeys = [
    'task',
    'star_solar_claim',
    'pet_auto_feed',
    ...(showChuanshuActivity ? ['travel_auto_enabled'] : []),
  ]
  let count = countEnabledKeys(auto, baseActivityKeys)
  if (isWithinActivityWindowMs(QINGMEI_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, QINGMEI_KEYS)
  if (isWithinActivityWindowMs(RAIN_POEM_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, RAIN_POEM_KEYS)
  if (isWithinActivityWindowMs(CHARITY_FLOWER_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, CHARITY_FLOWER_KEYS)
  if (isWithinActivityWindowMs(WISH_SIGN_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, WISH_SIGN_KEYS)
  if (isWithinActivityWindowMs(SHARE_REWARD_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, SHARE_REWARD_KEYS)
  if (isWithinActivityWindowMs(MILK_TEA_ACTIVITY_WINDOW, now)) {
    count += countEnabledKeys(auto, MILK_TEA_BASE_KEYS)
    if (isWithinActivityWindowMs(MILK_TEA_BUSINESS_WINDOW, now))
      count += countEnabledKeys(auto, MILK_TEA_BUSINESS_KEYS)
  }
  if (isWithinActivityWindowMs(PET_DIARY_ACTIVITY_WINDOW, now))
    count += countEnabledKeys(auto, PET_DIARY_KEYS)
  return count
}

function isSceneEnabled(key: SceneKey): boolean {
  return getSceneActiveCount(key) > 0
}

function sceneBadgeText(key: SceneKey): string {
  const auto = automation.value?.automation || {}
  if (key === 'ranch')
    return auto.ranch_enabled === true ? `${ranchEnabledCount.value}/${ranchKeys.length}` : '已暂停'
  if (key === 'restaurant')
    return auto.restaurant_auto_enabled === true ? `${restaurantEnabledCount.value}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length}` : '已关闭'
  if (key === 'shop') {
    const count = getSceneActiveCount('shop')
    return count > 0 ? `${count}/2` : '未开启'
  }
  const count = getSceneActiveCount(key)
  return count > 0 ? `已开 ${count} 项` : '未开启'
}

function sceneStatusTitle(key: SceneKey): string {
  const auto = automation.value?.automation || {}
  if (key === 'ranch') {
    if (auto.ranch_enabled !== true)
      return '牧场总开关已暂停'
    return ranchEnabledCount.value > 0 ? `已生效 ${ranchEnabledCount.value}/${ranchKeys.length} 项` : '总开关已开，但暂无生效子项'
  }
  if (key === 'restaurant') {
    if (auto.restaurant_auto_enabled !== true)
      return '餐厅总开关已关闭'
    return restaurantEnabledCount.value > 0 ? `已生效 ${restaurantEnabledCount.value}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length} 项` : '总开关已开，但暂无生效子项'
  }
  const count = getSceneActiveCount(key)
  return count > 0 ? `当前有 ${count} 项自动功能开启` : '当前暂无自动功能开启'
}

const isFiltering = computed(() => searchQuery.value.trim().length > 0 || onlyEnabled.value)

const hasAnyVisibleSection = computed(() => {
  if (!isFiltering.value)
    return true
  const entries = Object.values(sectionVisibility)
  if (!entries.length)
    return true
  return entries.some(visible => visible !== false)
})

// ==================== 底部保存条：脏状态检测与还原 ====================
const baselineSnapshot = ref('')

function serializeFormSnapshot(): string {
  try {
    return JSON.stringify({
      strategy: strategy.value ?? {},
      automation: automation.value ?? {},
    })
  }
  catch {
    return ''
  }
}

function captureBaseline() {
  if (props.loading || !props.currentAccountId)
    return
  baselineSnapshot.value = serializeFormSnapshot()
}

const currentSnapshot = computed(() => serializeFormSnapshot())
const hasUnsavedChanges = computed(() =>
  !props.loading
  && !!props.currentAccountId
  && baselineSnapshot.value !== ''
  && currentSnapshot.value !== baselineSnapshot.value,
)

function revertChanges() {
  if (!baselineSnapshot.value)
    return
  try {
    const parsed = JSON.parse(baselineSnapshot.value)
    if (parsed && typeof parsed === 'object') {
      if (parsed.strategy !== undefined)
        strategy.value = parsed.strategy
      if (parsed.automation !== undefined)
        automation.value = parsed.automation
    }
  }
  catch {}
}

watch(
  [() => props.currentAccountId, () => props.loading, () => props.savedVersion],
  async ([, loading]) => {
    if (loading) {
      baselineSnapshot.value = ''
      return
    }
    await nextTick()
    captureBaseline()
  },
  { immediate: true },
)

onMounted(() => {
  nowTimer = window.setInterval(() => {
    nowMs.value = Date.now()
  }, 60000)
})

onBeforeUnmount(() => {
  if (nowTimer)
    window.clearInterval(nowTimer)
})

function handleSave(quiet = false) {
  emit('save', activeScene.value, quiet)
}

function setRestaurantEnabled(enabled: boolean) {
  automation.value.automation.restaurant_auto_enabled = enabled
  emit('save', 'restaurant', true)
}
</script>

<template>
  <div ref="rootRef">
    <div v-if="loading" class="py-12 text-center text-gray-500">
      <span class="i-svg-spinners-ring-resize mb-2 inline-block text-2xl" />
      <div>加载中...</div>
    </div>
    <div v-else-if="!currentAccountId" class="py-12 text-center text-gray-500">
      请先选择账号
    </div>
    <template v-else>
      <!-- 顶部 6 场景轻量横向吸顶导航条 -->
      <div class="sticky top-0 z-20 -mx-4 -mt-4 border-b border-[var(--surface-border)] bg-[var(--surface-1)]/95 px-4 pt-1 shadow-[0_1px_3px_rgba(15,23,42,0.05)] sm:-mx-5 sm:-mt-5 sm:px-5 dark:shadow-[0_1px_3px_rgba(0,0,0,0.28)]">
        <div class="flex items-center justify-between gap-3">
          <nav
            aria-label="账号设置场景"
            class="min-w-0 flex flex-1 items-center gap-1 overflow-x-auto"
          >
            <button
              v-for="scene in scenes"
              :key="scene.key"
              type="button"
              :aria-current="activeScene === scene.key ? 'page' : undefined"
              :title="sceneStatusTitle(scene.key)"
              class="relative flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm transition"
              :class="activeScene === scene.key
                ? 'border-[var(--theme-primary)] text-[var(--theme-primary)] font-semibold'
                : 'border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-900 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-200'"
              @click="activeScene = scene.key"
            >
              <span class="h-6 w-6 flex shrink-0 items-center justify-center rounded-md" :class="sceneToneClass[scene.tone]">
                <span class="text-sm" :class="scene.icon" aria-hidden="true" />
              </span>
              <span class="whitespace-nowrap">{{ scene.title }}</span>
              <span
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :title="sceneStatusTitle(scene.key)"
                :class="isSceneEnabled(scene.key) ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'"
              />
            </button>
          </nav>

          <div class="hidden shrink-0 items-center gap-1.5 text-xs text-gray-500 xl:flex dark:text-gray-400">
            <span class="i-carbon-user-avatar text-sm text-gray-400" aria-hidden="true" />
            <span class="max-w-[180px] truncate">{{ currentAccountName ? `正在配置：${currentAccountName}` : '未选择账号' }}</span>
          </div>
        </div>

        <!-- 统一顶部轻量搜索与筛选工具行（桌面端与移动端一致） -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 py-2 dark:border-gray-800">
          <div class="relative min-w-[160px] flex-1 sm:max-w-xs">
            <span class="i-carbon-search pointer-events-none absolute left-2.5 top-1/2 text-xs text-gray-400 -translate-y-1/2" aria-hidden="true" />
            <input
              v-model="searchQuery"
              type="search"
              placeholder="搜索设置项…"
              aria-label="搜索设置项"
              class="w-full border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] py-1.5 pl-7 pr-7 text-xs text-gray-800 transition dark:text-gray-100 focus:border-[var(--theme-primary)] focus:bg-[var(--surface-1)] focus:outline-none"
            >
            <button
              v-if="searchQuery"
              type="button"
              aria-label="清除搜索"
              class="absolute right-2 top-1/2 text-xs text-gray-400 -translate-y-1/2 hover:text-gray-600 dark:hover:text-gray-200"
              @click="searchQuery = ''"
            >
              ×
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <span class="hidden rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] text-gray-500 sm:inline-flex dark:bg-gray-800 dark:text-gray-400">
              {{ sceneBadgeText(activeScene) }}
            </span>
            <button
              type="button"
              class="shrink-0 flex items-center gap-1.5 border rounded-lg px-2.5 py-1.5 text-xs transition"
              :class="onlyEnabled
                ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_12%,transparent)] text-[var(--theme-primary)] font-medium'
                : 'border-[var(--surface-border)] bg-[var(--surface-1)] text-gray-600 hover:bg-[var(--surface-2)] dark:text-gray-300'"
              @click="onlyEnabled = !onlyEnabled"
            >
              <span
                class="h-1.5 w-1.5 rounded-full"
                :class="onlyEnabled ? 'bg-[var(--theme-primary)]' : 'bg-gray-300 dark:bg-gray-600'"
              />
              <span>仅看已开启</span>
            </button>
            <button
              type="button"
              class="shrink-0 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2.5 py-1.5 text-xs text-gray-600 transition hover:bg-[var(--surface-2)] dark:text-gray-300"
              @click="sendExpandCommand('expand')"
            >
              全部展开
            </button>
            <button
              type="button"
              class="shrink-0 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2.5 py-1.5 text-xs text-gray-600 transition hover:bg-[var(--surface-2)] dark:text-gray-300"
              @click="sendExpandCommand('collapse')"
            >
              全部收起
            </button>
          </div>
        </div>

        <!-- 跨场景匹配提示 -->
        <div
          v-if="crossSceneMatches.length"
          class="flex flex-wrap items-center gap-1.5 pb-2"
        >
          <span class="text-[11px] text-gray-400 dark:text-gray-500">其他场景：</span>
          <button
            v-for="scene in crossSceneMatches"
            :key="scene.key"
            type="button"
            class="rounded-full bg-[color-mix(in_srgb,var(--theme-primary)_10%,transparent)] px-2.5 py-0.5 text-[11px] text-[var(--theme-primary)] transition hover:bg-[color-mix(in_srgb,var(--theme-primary)_18%,transparent)]"
            @click="jumpToScene(scene.key)"
          >
            在「{{ scene.title }}」找到 →
          </button>
        </div>
      </div>

      <!-- 主体：凹陷底色画布 + 单栏宽敞平铺卡片内容（已去掉冗余左侧目录） -->
      <div class="-mx-4 -mb-4 rounded-b-[var(--r-lg)] bg-[var(--surface-inset)] px-4 pb-5 pt-4 sm:-mx-5 sm:-mb-5 sm:px-5 sm:pb-5 sm:pt-4">
      <div class="min-w-0 space-y-4">
        <div
          v-if="isFiltering && !hasAnyVisibleSection"
          class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] px-5 py-10 text-center shadow-[var(--shadow-1)]"
        >
          <p class="text-sm text-gray-600 dark:text-gray-300">
            当前场景没有匹配的设置项
          </p>
          <p v-if="crossSceneMatches.length" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            你可以点击上方「在『{{ crossSceneMatches[0]?.title }}』找到 →」跳转查看。
          </p>
          <BaseButton class="mt-3" variant="secondary" size="sm" @click="clearFilters">
            清除筛选
          </BaseButton>
        </div>

          <FarmSettingsPanel
            v-if="activeScene === 'farm'"
            v-model:strategy="strategy"
            v-model:automation="automation"
            :current-account-id="currentAccountId"
            :saving="saving"
            :planting-strategy-options="plantingStrategyOptions"
            :bag-fallback-strategy-options="bagFallbackStrategyOptions"
            :strategy-preview-label="strategyPreviewLabel"
            :fertilizer-land-type-options="fertilizerLandTypeOptions"
            :fertilizer-options="fertilizerOptions"
          />

          <FriendSettingsPanel
            v-else-if="activeScene === 'friends'"
            v-model:strategy="strategy"
            v-model:automation="automation"
            :current-account-id="currentAccountId"
            :saving="saving"
          />

          <RanchSettingsPanel
            v-else-if="activeScene === 'ranch'"
            v-model:automation="automation"
            :current-account-id="currentAccountId"
            :saving="saving"
            @save="(quiet) => emit('save', 'ranch', quiet)"
          />

          <div v-else-if="activeScene === 'restaurant'" class="space-y-4">
            <SettingsSection
              id="restaurant-master"
              title="餐厅自动化总开关"
              subtitle="总开关仅负责暂停/恢复，关闭后下方子项配置原样保留"
              icon="i-carbon-restaurant"
              tone="orange"
              always-visible
              :active="automation.automation.restaurant_auto_enabled === true"
              :badge="automation.automation.restaurant_auto_enabled === true ? `生效 ${restaurantEnabledCount}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length} 项` : '总开关已关闭'"
            >
              <template #extra>
                <BaseSwitch
                  aria-label="餐厅自动化"
                  :model-value="automation.automation.restaurant_auto_enabled === true"
                  :disabled="saving"
                  @update:model-value="setRestaurantEnabled(!!$event)"
                />
              </template>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
                  开启后将按下方「餐厅策略设置」中的巡查周期与各业务开关自动执行，也可随时手动触发一轮。
                </p>
                <BaseButton
                  variant="secondary"
                  size="sm"
                  :loading="Boolean(restaurantPanelRef?.running)"
                  :disabled="!restaurantPanelRef?.canRunAutomation"
                  @click="restaurantPanelRef?.runAutomation()"
                >
                  立即执行一轮自动化
                </BaseButton>
              </div>
            </SettingsSection>
            <RestaurantStrategyPanel ref="restaurantPanelRef" v-model="automation.automation" />
          </div>

          <ShopSettingsPanel
            v-else-if="activeScene === 'shop'"
            v-model:automation="automation"
            :saving="saving"
            @open-notification-settings="emit('openNotificationSettings')"
          />

          <ActivitySettingsPanel
            v-else
            v-model:automation="automation"
            :current-account-id="currentAccountId"
            :saving="saving"
          />

          <!-- 底部保存条：无改动时安静居底，有未保存改动时 sticky 粘性浮起（不加全屏 backdrop-filter） -->
          <div
            class="flex flex-wrap items-center justify-between gap-3 border rounded-xl px-4 py-3 transition-shadow"
            :class="hasUnsavedChanges
              ? 'sticky bottom-0 z-20 border-[var(--theme-primary)]/45 bg-[var(--surface-1)]/95 shadow-[0_-6px_20px_rgba(15,23,42,0.10)] dark:shadow-[0_-6px_20px_rgba(0,0,0,0.38)]'
              : 'border-[var(--surface-border)] bg-[var(--surface-1)] shadow-[var(--shadow-1)]'"
          >
            <div class="min-w-0 flex items-center gap-2 text-xs">
              <template v-if="hasUnsavedChanges">
                <span class="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                <span class="text-amber-700 font-medium dark:text-amber-300">有未保存的更改</span>
              </template>
              <template v-else>
                <span class="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                <span class="text-gray-500 dark:text-gray-400">
                  {{ currentAccountName ? `正在配置：${currentAccountName}` : '当前配置已同步' }}
                </span>
              </template>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <BaseButton
                v-if="hasUnsavedChanges"
                variant="ghost"
                size="sm"
                :disabled="saving || bulkSaving"
                @click="revertChanges"
              >
                还原更改
              </BaseButton>
              <BaseButton
                variant="secondary"
                size="sm"
                :loading="bulkSaving"
                :disabled="bulkDisabled || saving"
                @click="emit('saveAll')"
              >
                一键保存到所有账号
              </BaseButton>
              <BaseButton
                size="sm"
                :loading="saving"
                :disabled="bulkSaving"
                @click="handleSave(false)"
              >
                保存设置
              </BaseButton>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
