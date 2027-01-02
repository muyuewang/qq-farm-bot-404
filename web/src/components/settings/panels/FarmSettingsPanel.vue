<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import StrategySettingsTab from '@/components/settings/StrategySettingsTab.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useAccountStore } from '@/stores/account'

const props = defineProps<{
  currentAccountId: string | number | null | undefined
  saving: boolean
  plantingStrategyOptions: any[]
  bagFallbackStrategyOptions: any[]
  strategyPreviewLabel: string | null
  fertilizerLandTypeOptions: any[]
  fertilizerOptions: any[]
}>()

const strategy = defineModel<any>('strategy', { required: true })
const automation = defineModel<any>('automation', { required: true })
const accountStore = useAccountStore()

const altMainAccountOptions = computed(() => {
  const currentId = String(props.currentAccountId ?? '').trim()
  return [
    { label: '不绑定大号', value: '' },
    ...(accountStore.accounts || [])
      .filter(acc => String(acc?.id ?? '').trim() && String(acc.id).trim() !== currentId)
      .map(acc => ({
        label: `${acc.name || acc.nick || acc.id}${acc.running ? '' : '（未运行）'}`,
        value: String(acc.id),
      })),
  ]
})

watch(() => automation.value?.altBindMainAccountId, (nextMainId) => {
  if (!String(nextMainId || '').trim() && automation.value?.altWaitStealEnabled)
    automation.value.altWaitStealEnabled = false
})

const altWaitStealActive = computed(() =>
  automation.value?.altWaitStealEnabled === true
  && String(automation.value?.altBindMainAccountId || '').trim() !== '',
)

const selectedLandTypeCount = computed(() =>
  Array.isArray(automation.value.automation.fertilizer_land_types)
    ? automation.value.automation.fertilizer_land_types.length
    : 0,
)

const lastFertilizerMode = ref('normal')

watch(
  () => automation.value?.automation?.fertilizer,
  (mode) => {
    if (typeof mode === 'string' && mode && mode !== 'none')
      lastFertilizerMode.value = mode
  },
  { immediate: true },
)

const fertilizerEnabled = computed({
  get: () => automation.value.automation.fertilizer !== 'none',
  set: (enabled: boolean) => {
    automation.value.automation.fertilizer = enabled
      ? (lastFertilizerMode.value || 'normal')
      : 'none'
  },
})

const harvestEnabledCount = computed(() => {
  const auto = automation.value?.automation || {}
  return [
    auto.sell === true,
    strategy.value?.prioritize2x2Crops === true,
    auto.golden_bug_clear === true,
    auto.farm_auto_clean_interaction_items === true,
    auto.farm_auto_ignite_fireworks === true,
    auto.farm_push === true,
    auto.farm_illustrated === true,
    auto.skip_own_weed_bug === true,
  ].filter(Boolean).length
})

const landEnabledCount = computed(() => {
  const auto = automation.value?.automation || {}
  return [
    fertilizerEnabled.value,
    auto.land_upgrade === true,
    auto.fertilizer_gift === true,
    auto.open_companion_gift === true,
    auto.fertilizer_buy_organic === true,
    auto.fertilizer_buy_normal === true,
    auto.fertilizer_multi_season === true,
  ].filter(Boolean).length
})

function isFertilizerLandSelected(value: string | number) {
  return Array.isArray(automation.value.automation.fertilizer_land_types)
    && automation.value.automation.fertilizer_land_types.includes(value)
}

function toggleFertilizerLand(value: string | number) {
  const current = Array.isArray(automation.value.automation.fertilizer_land_types)
    ? automation.value.automation.fertilizer_land_types
    : []
  automation.value.automation.fertilizer_land_types = current.includes(value)
    ? current.filter((item: string | number) => item !== value)
    : [...current, value]
}
</script>

<template>
  <div class="space-y-4">
    <!-- 分区 1：种植与选种策略 -->
    <SettingsSection
      id="farm-planting"
      title="种植与选种策略"
      subtitle="控制农场自动种植总开关、选种优先级与巡田频率"
      icon="i-carbon-sprout"
      tone="green"
      collapsible
      default-collapsed
      :active="automation.automation.farm === true"
      :badge="automation.automation.farm === true ? '已开启' : '未开启'"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.farm"
          label="农场自动种植"
          :disabled="saving"
        />
      </template>

      <StrategySettingsTab
        v-model:settings="strategy"
        :current-account-name="null"
        :current-account-id="currentAccountId"
        :loading="false"
        :saving="saving"
        :show-header="false"
        :show-actions="false"
        timing-section="planting"
        :planting-strategy-options="plantingStrategyOptions"
        :bag-fallback-strategy-options="bagFallbackStrategyOptions"
        :strategy-preview-label="strategyPreviewLabel"
      />
    </SettingsSection>

    <!-- 分区：大小号绑定 -->
    <SettingsSection
      id="farm-alt-bind"
      title="大小号绑定"
      subtitle="小号成熟后等待绑定的大号偷取再自动收获"
      icon="i-carbon-user-multiple"
      tone="sky"
      collapsible
      default-collapsed
      :active="altWaitStealActive"
      :badge="altWaitStealActive ? '等大号偷取' : '未开启'"
    >
      <div class="space-y-4">
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          将当前小号绑定到指定大号；支持多个小号绑定同一个大号。
        </p>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseSelect
            v-model="automation.altBindMainAccountId"
            label="绑定大号"
            :options="altMainAccountOptions"
            :disabled="saving"
          />
          <BaseInput
            v-model.number="automation.altWaitStealTimeoutMinutes"
            label="大号未启动时等待时长（分钟）"
            type="number"
            min="1"
            max="240"
            :disabled="saving || !automation.altBindMainAccountId || !automation.altWaitStealEnabled"
          />
        </div>
        <div class="flex items-start justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">成熟后等待大号偷取再自动收获</span>
          <BaseSwitch
            v-model="automation.altWaitStealEnabled"
            class="shrink-0"
            aria-label="成熟后等待大号偷取再自动收获"
            :disabled="saving || !automation.altBindMainAccountId"
          />
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          开启后，小号作物成熟时会立即通知已启动的大号直接偷取，偷完后即刻通知小号收获（手动收获不受影响）；若大号未启动或离线，将按上方等待时长等待大号上线并偷取，超时或大号未开启自动偷菜时小号会自动放行收获。
        </p>
      </div>
    </SettingsSection>

    <!-- 分区 2：自动收获与出售 -->
    <SettingsSection
      id="farm-harvest"
      title="自动收获与出售"
      subtitle="管理 2×2 优先、果实出售、除虫清理、烟花与图鉴领奖"
      icon="i-carbon-shopping-bag"
      tone="amber"
      collapsible
      default-collapsed
      :active="harvestEnabledCount > 0"
      :badge="harvestEnabledCount > 0 ? `已开 ${harvestEnabledCount}/8 项` : '未开启'"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.sell"
          label="自动卖果实"
          :disabled="saving"
        />
      </template>

      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">优先种植 2×2 作物</span>
            <BaseSwitch v-model="strategy.prioritize2x2Crops" class="shrink-0" aria-label="优先种植 2×2 作物" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">祛除黄金虫</span>
            <BaseSwitch v-model="automation.automation.golden_bug_clear" class="shrink-0" aria-label="祛除黄金虫" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动清理自家农场互动道具</span>
            <BaseSwitch v-model="automation.automation.farm_auto_clean_interaction_items" class="shrink-0" aria-label="自动清理自家农场互动道具" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动点燃自家农场烟花</span>
            <BaseSwitch v-model="automation.automation.farm_auto_ignite_fireworks" class="shrink-0" aria-label="自动点燃自家农场烟花" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">推送触发巡田</span>
            <BaseSwitch v-model="automation.automation.farm_push" class="shrink-0" aria-label="推送触发巡田" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">图鉴自动领奖（普通/超变）</span>
            <BaseSwitch v-model="automation.automation.farm_illustrated" class="shrink-0" aria-label="图鉴自动领奖（普通/超变）" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">保留自己农场的草虫</span>
            <BaseSwitch v-model="automation.automation.skip_own_weed_bug" class="shrink-0" aria-label="保留自己农场的草虫" />
          </div>
        </div>
        <p class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
          自动清理与自动点燃烟花各自独立控制，按约 10 分钟周期巡检自家农场；静默时段不运行，不消耗背包库存。烟花（6001/6002）仅受「自动点燃自家农场烟花」控制。
        </p>
      </div>
    </SettingsSection>

    <!-- 分区 3：土地升级与化肥管理 -->
    <SettingsSection
      id="farm-land"
      title="土地升级与化肥管理"
      subtitle="配置土地升级、施肥范围、施肥策略及化肥自动补充"
      icon="i-carbon-layers"
      tone="sky"
      collapsible
      default-collapsed
      :active="landEnabledCount > 0"
      :badge="landEnabledCount > 0 ? `已开 ${landEnabledCount}/7 项` : '未开启'"
    >
      <template #extra>
        <BaseSwitch
          v-model="fertilizerEnabled"
          label="自动施肥"
          :disabled="saving"
        />
      </template>

      <div class="space-y-4">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">升级土地</span>
            <BaseSwitch v-model="automation.automation.land_upgrade" class="shrink-0" aria-label="升级土地" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">填充化肥</span>
            <BaseSwitch v-model="automation.automation.fertilizer_gift" class="shrink-0" aria-label="填充化肥" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动打开同气连枝礼包</span>
            <BaseSwitch v-model="automation.automation.open_companion_gift" class="shrink-0" aria-label="自动打开同气连枝礼包" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">购买有机肥</span>
            <BaseSwitch v-model="automation.automation.fertilizer_buy_organic" class="shrink-0" aria-label="购买有机肥" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">购买无机肥</span>
            <BaseSwitch v-model="automation.automation.fertilizer_buy_normal" class="shrink-0" aria-label="购买无机肥" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">多季补肥</span>
            <BaseSwitch v-model="automation.automation.fertilizer_multi_season" class="shrink-0" aria-label="多季补肥" />
          </div>
        </div>

        <div class="space-y-2.5 border-t border-gray-100 pt-3.5 dark:border-gray-700/60">
          <div class="flex items-center justify-between gap-3">
            <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
              施肥范围
            </div>
            <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-300">
              已选 {{ selectedLandTypeCount }}/{{ fertilizerLandTypeOptions.length }}
            </span>
          </div>
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
            <button
              v-for="option in fertilizerLandTypeOptions"
              :key="option.value"
              type="button"
              class="min-h-11 flex items-center justify-between gap-2 border rounded-lg px-3 py-2 text-left text-sm transition"
              :class="isFertilizerLandSelected(option.value)
                ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_10%,transparent)] text-gray-900 shadow-sm dark:text-gray-100'
                : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-700/60'"
              @click="toggleFertilizerLand(option.value)"
            >
              <span class="truncate font-medium">{{ option.label }}</span>
              <span
                class="grid h-5 w-5 shrink-0 place-items-center border rounded-full text-xs transition"
                :class="isFertilizerLandSelected(option.value)
                  ? 'border-[var(--theme-primary)] bg-[var(--theme-primary)] text-white'
                  : 'border-gray-300 text-transparent dark:border-gray-600'"
              >
                <span class="i-carbon-checkmark text-sm" />
              </span>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseSelect v-model="automation.automation.fertilizer" label="施肥策略" :options="fertilizerOptions" />
          <BaseInput
            v-if="['smart', 'normal_ripen', 'organic_ripen'].includes(automation.automation.fertilizer)"
            v-model.number="automation.automation.fertilizer_smart_seconds"
            label="临熟判定秒数"
            type="number"
            min="30"
            max="3600"
          />
        </div>

        <div
          v-if="automation.automation.fertilizer_buy_organic || automation.automation.fertilizer_buy_normal"
          class="border-t border-gray-100 pt-3.5 space-y-3 dark:border-gray-700/70"
        >
          <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
            自动补肥参数
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseInput v-if="automation.automation.fertilizer_buy_organic" v-model.number="automation.fertilizerBuyOrganicCount" label="有机肥购买数量" type="number" min="1" />
            <BaseInput v-if="automation.automation.fertilizer_buy_organic" v-model.number="automation.fertilizerBuyOrganicThresholdHours" label="有机肥触发阈值（小时）" type="number" min="1" />
            <BaseInput v-if="automation.automation.fertilizer_buy_normal" v-model.number="automation.fertilizerBuyNormalCount" label="无机肥购买数量" type="number" min="1" />
            <BaseInput v-if="automation.automation.fertilizer_buy_normal" v-model.number="automation.fertilizerBuyNormalThresholdHours" label="无机肥触发阈值（小时）" type="number" min="1" />
            <BaseInput v-model.number="automation.fertilizerBuyCheckIntervalMinutes" label="检测间隔（分钟）" type="number" min="1" />
          </div>
        </div>
      </div>
    </SettingsSection>
  </div>
</template>
