<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ActivitySettingsPanel from '@/components/settings/panels/ActivitySettingsPanel.vue'
import FarmSettingsPanel from '@/components/settings/panels/FarmSettingsPanel.vue'
import FriendSettingsPanel from '@/components/settings/panels/FriendSettingsPanel.vue'
import RanchSettingsPanel from '@/components/settings/panels/RanchSettingsPanel.vue'
import ShopSettingsPanel from '@/components/settings/panels/ShopSettingsPanel.vue'
import RestaurantStrategyPanel from '@/components/settings/RestaurantStrategyPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { CHUANSHU_ACTIVITY_WINDOW, isWithinActivityWindowMs } from '@/constants/activity-windows'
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
  const showChuanshuActivity = isWithinActivityWindowMs(CHUANSHU_ACTIVITY_WINDOW, Date.now())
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
      <!-- 顶部账号与保存操作条 -->
      <div class="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] px-4 py-3 shadow-[var(--shadow-1)]">
        <div class="min-w-0 flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
          <span class="text-gray-900 font-semibold dark:text-gray-100">账号设置</span>
          <span class="h-1 w-1 rounded-full bg-gray-300 dark:bg-gray-600" />
          <span class="truncate">{{ currentAccountName ? `正在配置：${currentAccountName}` : '请先在账号管理中选择账号' }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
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

      <!-- 主体：桌面端左侧垂直导航 + 右侧平铺面板；移动端顶部横向可滚动导航 -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-[224px_minmax(0,1fr)] lg:items-start">
        <nav
          aria-label="账号设置场景"
          class="min-w-0 flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-20 lg:flex-col lg:overflow-visible lg:pb-0"
        >
          <button
            v-for="scene in scenes"
            :key="scene.key"
            type="button"
            :aria-current="activeScene === scene.key ? 'page' : undefined"
            class="min-w-0 flex shrink-0 items-center gap-2.5 border rounded-xl px-3 py-2.5 text-left transition lg:w-full"
            :class="activeScene === scene.key
              ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_10%,transparent)] text-gray-900 shadow-sm dark:text-gray-100'
              : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800'"
            @click="activeScene = scene.key"
          >
            <span class="h-8 w-8 flex shrink-0 items-center justify-center rounded-lg" :class="sceneToneClass[scene.tone]">
              <span class="text-lg" :class="scene.icon" aria-hidden="true" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{{ scene.title }}</span>
              <span class="mt-0.5 hidden items-center gap-1.5 text-[11px] text-gray-500 lg:flex dark:text-gray-400">
                <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="isSceneEnabled(scene.key) ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'" />
                <span class="truncate">{{ sceneBadgeText(scene.key) }}</span>
              </span>
            </span>
            <span
              class="h-2 w-2 shrink-0 rounded-full lg:hidden"
              :class="isSceneEnabled(scene.key) ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'"
            />
          </button>
        </nav>

        <div class="min-w-0 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2 px-1">
            <div class="min-w-0 flex items-center gap-2.5">
              <span class="h-9 w-9 flex shrink-0 items-center justify-center rounded-xl" :class="sceneToneClass[activeSceneMeta.tone]">
                <span class="text-xl" :class="activeSceneMeta.icon" aria-hidden="true" />
              </span>
              <div class="min-w-0">
                <h3 class="text-base text-gray-900 font-semibold dark:text-gray-100">
                  {{ activeSceneMeta.title }}
                </h3>
                <p class="text-xs text-gray-500 dark:text-gray-400">
                  {{ activeSceneMeta.description }}
                </p>
              </div>
            </div>
            <span class="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-300">
              {{ sceneBadgeText(activeScene) }}
            </span>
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
            <section class="border border-gray-200 rounded-xl bg-white p-4 dark:border-gray-700 dark:bg-gray-800/80">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
                      餐厅自动化总开关
                    </h4>
                    <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                      {{ automation.automation.restaurant_auto_enabled === true ? `生效 ${restaurantEnabledCount}/${RESTAURANT_AUTOMATION_SWITCH_KEYS.length} 项` : '总开关已关闭' }}
                    </span>
                  </div>
                  <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                    总开关仅负责暂停/恢复，关闭后下方子项配置原样保留。
                  </p>
                </div>
                <BaseSwitch
                  aria-label="餐厅自动化"
                  :model-value="automation.automation.restaurant_auto_enabled === true"
                  :disabled="saving"
                  @update:model-value="setRestaurantEnabled(!!$event)"
                />
              </div>
            </section>
            <RestaurantStrategyPanel v-model="automation.automation" />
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
        </div>
      </div>
    </template>
  </div>
</template>
