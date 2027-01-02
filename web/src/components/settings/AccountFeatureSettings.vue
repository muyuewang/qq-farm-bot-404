<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ActivitySettingsPanel from '@/components/settings/panels/ActivitySettingsPanel.vue'
import FarmSettingsPanel from '@/components/settings/panels/FarmSettingsPanel.vue'
import FriendSettingsPanel from '@/components/settings/panels/FriendSettingsPanel.vue'
import RanchSettingsPanel from '@/components/settings/panels/RanchSettingsPanel.vue'
import ShopSettingsPanel from '@/components/settings/panels/ShopSettingsPanel.vue'
import RestaurantStrategyPanel from '@/components/settings/RestaurantStrategyPanel.vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import {
  CHARITY_FLOWER_ACTIVITY_WINDOW,
  CHUANSHU_ACTIVITY_WINDOW,
  isWithinActivityWindowMs,
  MILK_TEA_ACTIVITY_WINDOW,
  PET_DIARY_ACTIVITY_WINDOW,
  QINGMEI_ACTIVITY_WINDOW,
  RAIN_POEM_ACTIVITY_WINDOW,
  SHARE_REWARD_ACTIVITY_WINDOW,
  WISH_SIGN_ACTIVITY_WINDOW,
} from '@/constants/activity-windows'
import { isRanchActionActive, isRanchGroupOn, RANCH_AUTOMATION_SWITCHES } from '@/utils/ranch'
import { RESTAURANT_AUTOMATION_SWITCH_KEYS } from '@/utils/restaurant-automation'

export type SceneKey = 'farm' | 'friends' | 'ranch' | 'restaurant' | 'shop' | 'activity'

interface TocItem {
  id: string
  label: string
  enabled?: boolean
}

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

watch(activeScene, (nextScene) => {
  try {
    localStorage.setItem(SCENE_STORAGE_KEY, nextScene)
  }
  catch {}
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

function isSceneEnabled(key: SceneKey): boolean {
  const auto = automation.value?.automation || {}
  if (key === 'farm')
    return auto.farm === true || auto.fertilizer !== 'none' || auto.land_upgrade === true
  if (key === 'friends')
    return auto.friend === true
  if (key === 'ranch')
    return auto.ranch_enabled === true
  if (key === 'restaurant')
    return auto.restaurant_auto_enabled === true
  if (key === 'shop')
    return auto.mystery_shop_auto_buy === true || auto.rare_shop_auto_refresh === true
  const showChuanshuActivity = isWithinActivityWindowMs(CHUANSHU_ACTIVITY_WINDOW, nowMs.value)
  const activityKeys = [
    'task',
    'pet_auto_feed',
    'star_solar_claim',
    ...(showChuanshuActivity ? ['travel_auto_enabled'] : []),
  ]
  return activityKeys.some(activityKey => auto[activityKey] === true)
}

function sceneBadgeText(key: SceneKey): string {
  const auto = automation.value?.automation || {}
  if (key === 'ranch')
    return auto.ranch_enabled === true ? `${ranchEnabledCount.value}/${ranchKeys.length}` : '已暂停'
  if (key === 'restaurant')
    return auto.restaurant_auto_enabled === true ? `${restaurantEnabledCount.value}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length}` : '已关闭'
  if (key === 'shop') {
    const count = (auto.mystery_shop_auto_buy === true ? 1 : 0) + (auto.rare_shop_auto_refresh === true ? 1 : 0)
    return count > 0 ? `${count}/2` : '未开启'
  }
  return isSceneEnabled(key) ? '已开启' : '未开启'
}

const activeSceneMeta = computed<SceneMeta>(() => scenes.find(item => item.key === activeScene.value) ?? scenes[0]!)

// ==================== 左侧页内目录（ScrollSpy） ====================
const tocItems = computed<TocItem[]>(() => {
  const auto = automation.value?.automation || {}
  const now = nowMs.value

  if (activeScene.value === 'farm') {
    return [
      { id: 'farm-planting', label: '种植与选种策略', enabled: auto.farm === true },
      { id: 'farm-harvest', label: '自动收获与出售', enabled: auto.sell === true },
      { id: 'farm-land', label: '土地升级与化肥', enabled: auto.fertilizer !== 'none' || auto.land_upgrade === true },
    ]
  }
  if (activeScene.value === 'friends') {
    const anyInteract = auto.friend_help === true
      || auto.friend_bad === true
      || auto.friend_golden_bug === true
      || auto.friend_close_help_harvest === true
      || auto.friend_close_help_plant === true
    return [
      { id: 'friend-master', label: '好友巡查总开关', enabled: auto.friend === true },
      { id: 'friend-steal', label: '偷菜设置', enabled: auto.friend === true && auto.friend_steal === true },
      { id: 'friend-interact', label: '好友帮助与捣乱', enabled: auto.friend === true && anyInteract },
      { id: 'friend-close', label: '好友互动自动化', enabled: auto.close_friend_auto_enabled === true },
      { id: 'friend-timing', label: '申请与巡查节奏', enabled: auto.friend_auto_accept === true },
    ]
  }
  if (activeScene.value === 'ranch') {
    const ranchOn = auto.ranch_enabled === true
    const items: TocItem[] = [
      { id: 'ranch-overview', label: '牧场总览', enabled: ranchOn },
      { id: 'ranch-rhythm', label: '巡查节奏与牧草' },
      { id: 'ranch-group-own', label: '自家牧场', enabled: ranchOn && isRanchGroupOn('own', auto) },
      { id: 'ranch-group-friend', label: '好友牧场', enabled: ranchOn && isRanchGroupOn('friend', auto) },
      { id: 'ranch-group-reward', label: '每日奖励', enabled: ranchOn && isRanchGroupOn('reward', auto) },
    ]
    if (auto.ranch_lab_auto === true)
      items.push({ id: 'ranch-lab', label: '闪耀实验室', enabled: ranchOn && isRanchGroupOn('own', auto) })
    if (auto.ranch_buy === true)
      items.push({ id: 'ranch-buy', label: '补栏与商店策略', enabled: ranchOn && isRanchGroupOn('own', auto) })
    return items
  }
  if (activeScene.value === 'restaurant') {
    return [
      { id: 'restaurant-master', label: '总开关', enabled: auto.restaurant_auto_enabled === true },
      { id: 'restaurant-strategy', label: '餐厅策略设置' },
      { id: 'restaurant-safety', label: '安全与预算' },
      { id: 'restaurant-claim', label: '每日领取与福利', enabled: auto.restaurant_auto_task === true || auto.restaurant_auto_activity_claim === true || auto.restaurant_auto_mall_daily_welfare === true },
      { id: 'restaurant-takeout', label: '外卖与道具', enabled: auto.restaurant_auto_use_items === true || auto.restaurant_auto_use_decor === true || auto.restaurant_auto_gift_decor === true },
      { id: 'restaurant-mall-gift', label: '礼包商店', enabled: auto.restaurant_auto_buy_takeout_voucher === true || auto.restaurant_auto_buy_takeout_diamond === true },
      { id: 'restaurant-mall-limited', label: '限时商店', enabled: auto.restaurant_auto_buy_takeout_limited_voucher === true || auto.restaurant_auto_buy_takeout_limited_diamond === true },
      { id: 'restaurant-kitchen', label: '菜品与厨房', enabled: auto.restaurant_auto_select_dish === true || auto.restaurant_auto_restock === true },
      { id: 'restaurant-facility', label: '基础设施升级', enabled: auto.restaurant_auto_upgrade_facilities === true },
      { id: 'restaurant-study', label: '偷师学习', enabled: auto.restaurant_auto_study === true },
      { id: 'restaurant-social', label: '巡查与清洁', enabled: auto.restaurant_auto_patrol === true || auto.restaurant_auto_clean_trash === true },
      { id: 'restaurant-staff', label: '员工管理', enabled: auto.restaurant_auto_hire === true },
      { id: 'restaurant-decor', label: '装修搭配建议' },
    ]
  }
  if (activeScene.value === 'shop') {
    return [
      { id: 'shop-merchant', label: '神秘商人', enabled: auto.mystery_shop_auto_buy === true },
      { id: 'shop-rare', label: '稀有商店', enabled: auto.rare_shop_auto_refresh === true },
    ]
  }
  const activityItems: TocItem[] = [
    { id: 'activity-daily', label: '日常任务', enabled: auto.task === true || auto.star_solar_claim === true },
    { id: 'activity-pet', label: '宠物看护', enabled: auto.pet_auto_feed === true },
  ]
  if (isWithinActivityWindowMs(QINGMEI_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-qingmei', label: '琼酿换万金', enabled: auto.qingmei_auto_claim_seed === true || auto.qingmei_auto_brew_sell === true })
  if (isWithinActivityWindowMs(CHUANSHU_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-chuanshu', label: '川蜀纪行 · 旅行', enabled: auto.travel_auto_enabled === true })
  if (isWithinActivityWindowMs(RAIN_POEM_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-rain-poem', label: '雨落成诗' })
  if (isWithinActivityWindowMs(CHARITY_FLOWER_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-charity-flower', label: '公益小红花' })
  if (isWithinActivityWindowMs(WISH_SIGN_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-wish-sign', label: '秋祈良愿' })
  if (isWithinActivityWindowMs(SHARE_REWARD_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-share-reward', label: '快乐不独享' })
  if (isWithinActivityWindowMs(MILK_TEA_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-milk-tea', label: '奶茶热销中' })
  if (isWithinActivityWindowMs(PET_DIARY_ACTIVITY_WINDOW, now))
    activityItems.push({ id: 'activity-pet-diary', label: '萌宠成长日记' })
  return activityItems
})

const activeAnchorId = ref('')
let sectionObserver: IntersectionObserver | null = null

function setupScrollSpy() {
  if (sectionObserver) {
    sectionObserver.disconnect()
    sectionObserver = null
  }
  const items = tocItems.value
  if (!items.length) {
    activeAnchorId.value = ''
    return
  }
  if (!items.some(item => item.id === activeAnchorId.value))
    activeAnchorId.value = items[0]?.id || ''

  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined')
    return

  const intersectingIds = new Set<string>()
  sectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const id = entry.target.id
        if (entry.isIntersecting)
          intersectingIds.add(id)
        else
          intersectingIds.delete(id)
      }
      const firstVisible = tocItems.value.find(item => intersectingIds.has(item.id))
      if (firstVisible)
        activeAnchorId.value = firstVisible.id
    },
    {
      rootMargin: '-96px 0px -65% 0px',
      threshold: 0,
    },
  )

  for (const item of items) {
    const el = document.getElementById(item.id)
    if (el)
      sectionObserver.observe(el)
  }
}

function scrollToSection(id: string) {
  activeAnchorId.value = id
  const el = document.getElementById(id)
  if (el)
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

watch(
  [activeScene, () => tocItems.value.map(item => item.id).join(','), () => props.loading],
  async () => {
    if (props.loading)
      return
    await nextTick()
    setupScrollSpy()
  },
  { immediate: true },
)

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
  if (sectionObserver) {
    sectionObserver.disconnect()
    sectionObserver = null
  }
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
  <div class="space-y-4">
    <div v-if="loading" class="py-12 text-center text-gray-500">
      <span class="i-svg-spinners-ring-resize mb-2 inline-block text-2xl" />
      <div>加载中...</div>
    </div>
    <div v-else-if="!currentAccountId" class="py-12 text-center text-gray-500">
      请先选择账号
    </div>
    <template v-else>
      <!-- 顶部 6 场景轻量横向吸顶导航条 -->
      <div class="sticky top-0 z-20 -mx-4 border-b border-gray-200/80 bg-[var(--surface-1)]/95 px-4 sm:-mx-5 sm:px-5 dark:border-gray-700/80">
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
                :class="isSceneEnabled(scene.key) ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'"
              />
            </button>
          </nav>

          <div class="hidden shrink-0 items-center gap-1.5 text-xs text-gray-500 xl:flex dark:text-gray-400">
            <span class="i-carbon-user-avatar text-sm text-gray-400" aria-hidden="true" />
            <span class="max-w-[180px] truncate">{{ currentAccountName ? `正在配置：${currentAccountName}` : '未选择账号' }}</span>
          </div>
        </div>

        <!-- 移动端（< lg）页内快捷跳转胶囊（分区数 >= 3 时显示） -->
        <div
          v-if="tocItems.length >= 3"
          class="flex items-center gap-1.5 overflow-x-auto border-t border-gray-100 py-2 lg:hidden dark:border-gray-800"
        >
          <button
            v-for="item in tocItems"
            :key="item.id"
            type="button"
            class="flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition"
            :class="activeAnchorId === item.id
              ? 'bg-[color-mix(in_srgb,var(--theme-primary)_14%,transparent)] text-[var(--theme-primary)] font-medium'
              : 'bg-gray-100/80 text-gray-600 hover:bg-gray-200/70 dark:bg-gray-800 dark:text-gray-300'"
            @click="scrollToSection(item.id)"
          >
            <span
              v-if="item.enabled !== undefined"
              class="h-1.5 w-1.5 shrink-0 rounded-full"
              :class="item.enabled ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'"
            />
            <span class="whitespace-nowrap">{{ item.label }}</span>
          </button>
        </div>
      </div>

      <!-- 主体：桌面端左侧固定 188px ScrollSpy 锚点目录 + 右侧平铺卡片内容 -->
      <div class="grid grid-cols-1 gap-5 lg:grid-cols-[188px_minmax(0,1fr)]">
        <aside class="hidden lg:block">
          <nav
            aria-label="页内目录"
            class="sticky top-[64px] max-h-[calc(100vh-148px)] overflow-y-auto pr-1 space-y-1"
          >
            <div class="mb-2 flex items-center justify-between px-2.5">
              <span class="text-xs text-gray-400 font-medium dark:text-gray-500">{{ activeSceneMeta.title }}目录</span>
              <span class="text-[11px] text-gray-400 dark:text-gray-500">{{ sceneBadgeText(activeScene) }}</span>
            </div>
            <button
              v-for="item in tocItems"
              :key="item.id"
              type="button"
              :aria-current="activeAnchorId === item.id ? 'location' : undefined"
              class="w-full flex items-center justify-between gap-2 border-l-2 rounded-r-lg px-2.5 py-1.5 text-left text-xs transition"
              :class="activeAnchorId === item.id
                ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_10%,transparent)] text-[var(--theme-primary)] font-medium'
                : 'border-transparent text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800/70 dark:hover:text-gray-200'"
              @click="scrollToSection(item.id)"
            >
              <span class="truncate">{{ item.label }}</span>
              <span
                v-if="item.enabled !== undefined"
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :class="item.enabled ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'"
              />
            </button>
          </nav>
        </aside>

        <div class="min-w-0 space-y-4">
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
            >
              <template #extra>
                <span class="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                  {{ automation.automation.restaurant_auto_enabled === true ? `生效 ${restaurantEnabledCount}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length} 项` : '总开关已关闭' }}
                </span>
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
              ? 'sticky bottom-0 z-20 border-[var(--surface-border)] bg-[var(--surface-1)]/95 shadow-[0_-6px_20px_rgba(15,23,42,0.08)] dark:shadow-[0_-6px_20px_rgba(0,0,0,0.32)]'
              : 'border-gray-200/80 bg-gray-50/70 dark:border-gray-700/80 dark:bg-gray-800/60'"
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
