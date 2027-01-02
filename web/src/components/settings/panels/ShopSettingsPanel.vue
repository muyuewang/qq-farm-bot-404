<script setup lang="ts">
import { computed } from 'vue'
import MysteryShopAutomationFields from '@/components/settings/MysteryShopAutomationFields.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { mysteryShopSelectionSummary } from '@/utils/mystery-shop'

defineProps<{
  saving: boolean
}>()

const emit = defineEmits<{
  openNotificationSettings: []
}>()

const automation = defineModel<any>('automation', { required: true })

const merchantTags = computed(() => {
  const selection = mysteryShopSelectionSummary(automation.value.automation)
  return [
    automation.value.automation.mystery_shop_auto_buy ? '自动购买' : '未开启购买',
    selection.buyTypes.length ? `类型：${selection.buyTypes.join('、')}` : '未选类型',
    selection.buyTypes.includes('种子') && (selection.seedRequirements.join('、') || '未选种子要求'),
    selection.currencies.length ? `货币：${selection.currencies.join('、')}` : '未选货币',
  ].filter(Boolean) as string[]
})

const rareShopTags = computed(() => {
  const currencies = [
    automation.value.automation.rare_shop_allow_gold !== false && '金币',
  ].filter(Boolean)
  return [
    automation.value.automation.rare_shop_auto_refresh === true ? '自动刷新并购买' : '未开启自动购买',
    automation.value.automation.rare_shop_only_locked_mutant_illustrated === true && '仅未解锁超变图鉴',
    currencies.join('、') || '未选货币',
  ].filter(Boolean) as string[]
})
</script>

<template>
  <div class="space-y-4">
    <!-- 卡片 1：神秘商人 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            神秘商人
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            配置自动购买的商品类型、种子要求和允许使用的货币范围。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.mystery_shop_auto_buy"
          label="自动购买"
          :disabled="saving"
        />
      </div>

      <div class="flex flex-wrap gap-2">
        <span
          v-for="tag in merchantTags"
          :key="tag"
          class="max-w-full truncate rounded-md bg-gray-50 px-2.5 py-1 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300"
        >
          {{ tag }}
        </span>
      </div>

      <MysteryShopAutomationFields v-model="automation.automation" />

      <div class="flex flex-wrap items-center justify-between gap-2 border border-sky-200 rounded-lg bg-sky-50/70 px-3 py-2.5 text-xs text-sky-700 leading-5 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-300">
        <span>到货、购买等提醒已统一移到「设置 → 通知与离线 → 通知提醒」。</span>
        <button
          type="button"
          class="cursor-pointer font-medium underline underline-offset-2"
          @click="emit('openNotificationSettings')"
        >
          前往通知提醒
        </button>
      </div>
    </section>

    <!-- 卡片 2：稀有商店 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            稀有商店
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            自动购买稀有种子并看广告刷新货架。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.rare_shop_auto_refresh"
          label="自动刷新稀有商店并购买"
          :disabled="saving"
        />
      </div>

      <div class="flex flex-wrap gap-2">
        <span
          v-for="tag in rareShopTags"
          :key="tag"
          class="max-w-full truncate rounded-md bg-gray-50 px-2.5 py-1 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300"
        >
          {{ tag }}
        </span>
      </div>

      <div class="rounded-lg bg-gray-50/70 p-3 space-y-2 dark:bg-gray-900/25">
        <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
          自动流程
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          到点后会先购买当前货架的可用稀有种子，再看广告刷新，并购买新货架；每个货架轮次只刷新一次，广告次数用完、暂不可用或无法完成广告观看后本轮次不再重试。
        </p>
      </div>

      <div class="border border-gray-100 rounded-lg p-3 space-y-2 dark:border-gray-700">
        <BaseSwitch
          v-model="automation.automation.rare_shop_only_locked_mutant_illustrated"
          label="只购买未解锁超变图鉴的作物"
        />
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          开启后只购买至少还有一项超变图鉴未解锁的作物；全部解锁或无法确认时不买。读取图鉴状态失败时本轮跳过，不购买也不刷新。
        </p>
      </div>

      <div class="border border-gray-100 rounded-lg p-3 space-y-2 dark:border-gray-700">
        <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
          允许使用的货币
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseSwitch v-model="automation.automation.rare_shop_allow_gold" label="金币" />
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          自动购买只使用金币，且只买余额足够的货架；关闭总开关后不会自动购买或刷新。
        </p>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 border border-sky-200 rounded-lg bg-sky-50/70 px-3 py-2.5 text-xs text-sky-700 leading-5 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-300">
        <span>购买提醒已统一移到「设置 → 通知与离线 → 通知提醒」。</span>
        <button
          type="button"
          class="cursor-pointer font-medium underline underline-offset-2"
          @click="emit('openNotificationSettings')"
        >
          前往通知提醒
        </button>
      </div>
    </section>
  </div>
</template>
