<script setup lang="ts">
import { computed } from 'vue'
import StrategySettingsTab from '@/components/settings/StrategySettingsTab.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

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

const selectedLandTypeCount = computed(() =>
  Array.isArray(automation.value.automation.fertilizer_land_types)
    ? automation.value.automation.fertilizer_land_types.length
    : 0,
)

const fertilizerEnabled = computed({
  get: () => automation.value.automation.fertilizer !== 'none' || automation.value.automation.land_upgrade === true,
  set: (enabled: boolean) => {
    automation.value.automation.fertilizer = enabled
      ? (automation.value.automation.fertilizer === 'none' ? 'normal' : automation.value.automation.fertilizer)
      : 'none'
  },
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
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            种植与选种策略
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            控制农场自动种植总开关、选种优先级与巡田频率。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.farm"
          label="农场自动种植"
          :disabled="saving"
        />
      </div>

      <StrategySettingsTab
        v-model:settings="strategy"
        :current-account-name="null"
        :current-account-id="currentAccountId"
        :loading="false"
        :saving="saving"
        :show-actions="false"
        timing-section="planting"
        title="选种策略与巡田频率"
        :planting-strategy-options="plantingStrategyOptions"
        :bag-fallback-strategy-options="bagFallbackStrategyOptions"
        :strategy-preview-label="strategyPreviewLabel"
      />
    </section>

    <!-- 分区 2：自动收获与出售 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-3 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            自动收获与出售
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            管理 2×2 优先、果实出售、除虫清理、烟花与图鉴领奖。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.sell"
          label="自动卖果实"
          :disabled="saving"
        />
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <BaseSwitch v-model="strategy.prioritize2x2Crops" label="优先种植 2×2 作物" />
        <BaseSwitch v-model="automation.automation.golden_bug_clear" label="祛除黄金虫" />
        <BaseSwitch v-model="automation.automation.farm_auto_clean_interaction_items" label="自动清理自家农场互动道具" />
        <BaseSwitch v-model="automation.automation.farm_auto_ignite_fireworks" label="自动点燃自家农场烟花" />
        <BaseSwitch v-model="automation.automation.farm_push" label="推送触发巡田" />
        <BaseSwitch v-model="automation.automation.farm_illustrated" label="图鉴自动领奖（普通/超变）" />
        <BaseSwitch v-model="automation.automation.skip_own_weed_bug" label="保留自己农场的草虫" />
      </div>
      <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        自动清理与自动点燃烟花各自独立控制，按约 10 分钟周期巡检自家农场；静默时段不运行，不消耗背包库存。烟花（6001/6002）仅受「自动点燃自家农场烟花」控制。
      </p>
    </section>

    <!-- 分区 3：土地升级与化肥管理 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            土地升级与化肥管理
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            配置土地升级、施肥范围、施肥策略及化肥自动补充。
          </p>
        </div>
        <BaseSwitch
          v-model="fertilizerEnabled"
          label="自动施肥"
          :disabled="saving"
        />
      </div>

      <div class="rounded-lg bg-gray-50/70 p-3 space-y-3 dark:bg-gray-900/25">
        <div class="text-xs text-gray-600 font-medium dark:text-gray-400">
          土地与补肥开关
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseSwitch v-model="automation.automation.land_upgrade" label="升级土地" />
          <BaseSwitch v-model="automation.automation.fertilizer_gift" label="填充化肥" />
          <BaseSwitch v-model="automation.automation.open_companion_gift" label="自动打开同气连枝礼包" />
          <BaseSwitch v-model="automation.automation.fertilizer_buy_organic" label="购买有机肥" />
          <BaseSwitch v-model="automation.automation.fertilizer_buy_normal" label="购买无机肥" />
        </div>
      </div>

      <div class="space-y-3">
        <div class="flex items-center justify-between gap-3">
          <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
            施肥范围
          </div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            已选 {{ selectedLandTypeCount }}/{{ fertilizerLandTypeOptions.length }}
          </div>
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

      <div class="space-y-3">
        <div class="grid gap-3 sm:grid-cols-2">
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
        <BaseSwitch v-model="automation.automation.fertilizer_multi_season" label="多季补肥" />
      </div>

      <div
        v-if="automation.automation.fertilizer_buy_organic || automation.automation.fertilizer_buy_normal"
        class="border-t border-gray-100 pt-3 space-y-3 dark:border-gray-700"
      >
        <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
          自动补肥参数
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseInput v-if="automation.automation.fertilizer_buy_organic" v-model.number="automation.fertilizerBuyOrganicCount" label="有机肥购买数量" type="number" min="1" />
          <BaseInput v-if="automation.automation.fertilizer_buy_organic" v-model.number="automation.fertilizerBuyOrganicThresholdHours" label="有机肥触发阈值（小时）" type="number" min="1" />
          <BaseInput v-if="automation.automation.fertilizer_buy_normal" v-model.number="automation.fertilizerBuyNormalCount" label="无机肥购买数量" type="number" min="1" />
          <BaseInput v-if="automation.automation.fertilizer_buy_normal" v-model.number="automation.fertilizerBuyNormalThresholdHours" label="无机肥触发阈值（小时）" type="number" min="1" />
          <BaseInput v-model.number="automation.fertilizerBuyCheckIntervalMinutes" label="检测间隔（分钟）" type="number" min="1" />
        </div>
      </div>
    </section>
  </div>
</template>
