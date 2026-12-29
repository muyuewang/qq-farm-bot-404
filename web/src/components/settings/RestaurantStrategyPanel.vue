<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import { clampRestaurantCheckMinutes as clampCheckMinutes, RESTAURANT_AUTOMATION_GROUPS as GROUPS, RESTAURANT_AUTOMATION_SWITCH_KEYS } from '@/utils/restaurant-automation'

/**
 * 餐厅策略设置：按业务分组显示餐厅自动化开关。
 * 只编辑「设置 → 账号设置」传入的 automation，由卡片统一保存；总开关在卡片上。
 */
const model = defineModel<Record<string, any>>({ required: true })
const { currentAccountId } = storeToRefs(useAccountStore())
const toast = useToastStore()

const clampCount = (value: unknown): number => Math.max(1, Math.min(20, Math.floor(Number(value) || 1)))

const checkMinutes = computed({
  get: () => clampCheckMinutes(model.value.restaurant_check_minutes),
  set: (value: unknown) => { model.value.restaurant_check_minutes = clampCheckMinutes(value) },
})
const voucherCount = computed({
  get: () => clampCount(model.value.restaurant_auto_buy_takeout_voucher_count),
  set: (value: unknown) => { model.value.restaurant_auto_buy_takeout_voucher_count = clampCount(value) },
})
const diamondCount = computed({
  get: () => clampCount(model.value.restaurant_auto_buy_takeout_diamond_count),
  set: (value: unknown) => { model.value.restaurant_auto_buy_takeout_diamond_count = clampCount(value) },
})
const running = ref(false)

async function runAutomation() {
  const accountId = currentAccountId.value
  if (!accountId || running.value)
    return
  running.value = true
  try {
    // 按当前表单（含未保存的改动）试跑一轮，后端仍按同一套前置校验执行。
    const switches = Object.fromEntries(['restaurant_auto_enabled', ...RESTAURANT_AUTOMATION_SWITCH_KEYS].map(key => [key, model.value[key] === true]))
    const res = await api.post('/api/restaurant/run-automation', {
      ...switches,
      restaurant_auto_buy_takeout_voucher_count: voucherCount.value,
      restaurant_auto_buy_takeout_diamond_count: diamondCount.value,
    }, {
      headers: { 'x-account-id': accountId },
      timeout: 120000,
      skipErrorToast: true,
    } as any)
    if (!res.data?.ok)
      throw new Error(res.data?.error || '执行失败')
    const data = res.data.data || {}
    if (data.skipped === 'not_created')
      toast.info('餐厅尚未创建，自动化已跳过')
    else
      toast.success(`餐厅自动化执行完成：成功 ${data.completed || 0} 项，失败 ${data.failed || 0} 项，跳过 ${data.skipped || 0} 项`)
  }
  catch (cause) {
    toast.error(getApiErrorMessage(cause, '餐厅自动化执行失败'))
  }
  finally {
    running.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <SettingsSection
      id="restaurant-strategy"
      title="巡查节奏"
      subtitle="总开关在卡片上；按下方业务分组启用具体自动化"
      icon="i-carbon-settings-adjust"
      tone="amber"
    >
      <label class="block text-sm font-medium">
        巡查间隔（分钟）
        <input v-model.number="checkMinutes" type="number" min="1" max="60" class="ml-2 w-16 border border-gray-300 rounded px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800">
        <span class="ml-2 text-xs text-gray-500 dark:text-gray-400">间隔越短越及时，但每轮都要进出餐厅场景，会和农场、牧场任务争抢场景</span>
      </label>
      <details class="automation-notes">
        <summary>运行细节</summary>
        <p>
          总开关默认关闭；开启后每 {{ checkMinutes }} 分钟只读一次官方餐厅快照，再按开关逐笔执行可回包闭口的日常动作。
          外卖购买默认关闭，厨神券（点券）与钻石分别控制，避免误消耗充值货币。
        </p>
      </details>
      <div class="flex flex-wrap items-center justify-end gap-2 pt-2">
        <BaseButton variant="secondary" size="sm" :loading="running" @click="runAutomation">
          立即执行一轮自动化
        </BaseButton>
      </div>
    </SettingsSection>

    <SettingsSection
      v-for="group in GROUPS"
      :id="group.id"
      :key="group.id"
      :title="group.title"
      :subtitle="group.subtitle"
      :icon="group.icon"
      :tone="group.tone"
    >
      <div class="automation-grid automation-grid--wide">
        <div v-for="[key, label] in group.items" :key="key" class="automation-setting-item">
          <BaseSwitch v-model="model[key]" :label="label" />
        </div>
      </div>
      <div v-if="group.id === 'restaurant-takeout'" class="mt-3 flex flex-wrap gap-4 text-sm">
        <label class="text-sm font-medium">
          厨神券小份外卖份数
          <input v-model.number="voucherCount" type="number" min="1" max="20" class="ml-2 w-16 rounded border border-gray-300 px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800">
        </label>
        <label class="text-sm font-medium">
          钻石中 / 大份外卖份数（每类）
          <input v-model.number="diamondCount" type="number" min="1" max="20" class="ml-2 w-16 rounded border border-gray-300 px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800">
        </label>
      </div>
    </SettingsSection>
  </div>
</template>
