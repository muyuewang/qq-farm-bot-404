<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import CurrencyLedgerPanel from '@/components/ledger/CurrencyLedgerPanel.vue'
import OperationLedgerPanel from '@/components/ledger/OperationLedgerPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import { useAccountStore } from '@/stores/account'
import { useCurrencyLedgerStore } from '@/stores/currency-ledger'
import { useOperationLedgerStore } from '@/stores/operation-ledger'

type TabKey = 'currency' | 'farm' | 'ranch' | 'restaurant'

const TABS: Array<{ key: TabKey, label: string }> = [
  { key: 'currency', label: '货币' },
  { key: 'farm', label: '农作物' },
  { key: 'ranch', label: '牧场' },
  { key: 'restaurant', label: '餐厅' },
]

const DAY_OPTIONS = [
  { value: 1, label: '今日' },
  { value: 3, label: '3 天' },
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
]

const accountStore = useAccountStore()
const currencyStore = useCurrencyLedgerStore()
const operationStore = useOperationLedgerStore()
const route = useRoute()
const router = useRouter()

const TAB_KEYS: TabKey[] = ['currency', 'farm', 'ranch', 'restaurant']
function tabFromQuery(value: unknown): TabKey | null {
  const key = String(value || '')
  return (TAB_KEYS as string[]).includes(key) ? key as TabKey : null
}
// URL 记忆：?tab=farm&days=7&currency=gold&reason=...&keyword=...；刷新/分享链接后恢复同名筛选
const activeTab = ref<TabKey>(tabFromQuery(route.query.tab) ?? 'currency')

const currentDays = computed(() =>
  activeTab.value === 'currency' ? currencyStore.days : operationStore.days,
)

const isLoading = computed(() =>
  activeTab.value === 'currency' ? currencyStore.loading : operationStore.loading,
)

const tabOptions = TABS.map(tab => ({ value: tab.key, label: tab.label }))
const activeTabModel = computed({
  get: () => activeTab.value,
  set: (value: string | number) => switchTab(value as TabKey),
})

const daysModel = computed({
  get: () => currentDays.value,
  set: (value: string | number) => setDays(Number(value)),
})

/** 把当前 tab / 时间范围 / 货币 / 原因 / 关键字写回地址栏（不产生历史记录，不触发组件重建）。 */
function syncQuery() {
  const query: Record<string, string> = {}
  if (activeTab.value !== 'currency')
    query.tab = activeTab.value
  const days = activeTab.value === 'currency' ? currencyStore.days : operationStore.days
  if (days !== 1)
    query.days = String(days)
  if (activeTab.value === 'currency') {
    if (currencyStore.currency)
      query.currency = currencyStore.currency
    if (currencyStore.reason)
      query.reason = currencyStore.reason
    if (currencyStore.keyword.trim())
      query.keyword = currencyStore.keyword.trim()
  }
  else if (operationStore.op) {
    query.op = operationStore.op
  }
  const current = route.query as Record<string, any>
  const same = Object.keys(query).length === Object.keys(current).filter(k => current[k] !== undefined && current[k] !== '').length
    && Object.entries(query).every(([k, v]) => String(current[k] ?? '') === v)
  if (!same)
    router.replace({ query }).catch(() => {})
}

function switchTab(key: TabKey) {
  if (activeTab.value === key)
    return
  activeTab.value = key
  if (key === 'currency') {
    currencyStore.fetch()
  }
  else {
    operationStore.open(key)
  }
  syncQuery()
}

function setDays(value: number) {
  if (activeTab.value === 'currency')
    currencyStore.setDays(value)
  else
    operationStore.setDays(value)
  syncQuery()
}

function refresh() {
  if (activeTab.value === 'currency')
    currencyStore.fetch()
  else
    operationStore.fetch()
}

let visibilityHandler: () => void
// 自动刷新：页面可见且停留在流水页时低频重拉（自动巡检持续产生新流水，不必手动点刷新）
const AUTO_REFRESH_MS = 30000
const autoRefreshEnabled = ref(true)
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null
// 农/牧场流水写入频率低，沿用计划里的 60 秒；货币 30 秒
let operationRefreshTimer: ReturnType<typeof setInterval> | null = null
const OPERATION_REFRESH_MS = 60000

function stopAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer)
    autoRefreshTimer = null
  }
  if (operationRefreshTimer) {
    clearInterval(operationRefreshTimer)
    operationRefreshTimer = null
  }
}

function startAutoRefresh() {
  stopAutoRefresh()
  if (!autoRefreshEnabled.value)
    return
  autoRefreshTimer = setInterval(() => {
    if (document.hidden)
      return
    if (activeTab.value === 'currency') {
      // 已有加载/加载更多/导出在进行时不叠加请求
      if (!currencyStore.loading && !currencyStore.loadingMore && !currencyStore.exporting)
        currencyStore.fetch()
    }
  }, AUTO_REFRESH_MS)
  operationRefreshTimer = setInterval(() => {
    if (document.hidden || activeTab.value === 'currency')
      return
    if (!operationStore.loading && !operationStore.loadingMore && !operationStore.exporting)
      operationStore.fetch()
  }, OPERATION_REFRESH_MS)
}

watch(autoRefreshEnabled, (on) => {
  if (on)
    startAutoRefresh()
  else
    stopAutoRefresh()
})

watch(() => accountStore.currentAccountId, () => {
  currencyStore.fetch()
  operationStore.fetch()
})
// 筛选变化写回 URL（tab/天/币种/原因/关键字/动作）
watch(
  () => [currencyStore.currency, currencyStore.reason, currencyStore.keyword, operationStore.op],
  () => syncQuery(),
)

onMounted(() => {
  // 从 URL 恢复筛选（刷新页面/分享链接后保持所见即所得）
  const initialDays = Number(route.query.days)
  if ([1, 3, 7, 30].includes(initialDays)) {
    currencyStore.days = initialDays
    operationStore.days = initialDays
  }
  if (activeTab.value === 'currency') {
    const qCurrency = String(route.query.currency || '')
    if (['gold', 'coupon', 'diamond', 'goldBean', ''].includes(qCurrency))
      currencyStore.currency = qCurrency as any
    currencyStore.reason = String(route.query.reason || '')
    currencyStore.keyword = String(route.query.keyword || '')
  }
  else {
    operationStore.scene = activeTab.value
    operationStore.op = String(route.query.op || '')
  }
  refresh()
  visibilityHandler = () => {
    if (!document.hidden)
      refresh()
  }
  document.addEventListener('visibilitychange', visibilityHandler)
  startAutoRefresh()
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', visibilityHandler)
  stopAutoRefresh()
})
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
      <SegmentedTabs v-model="activeTabModel" :options="tabOptions" aria-label="流水类型" />

      <div class="flex flex-wrap items-center gap-2">
        <SegmentedTabs v-model="daysModel" :options="DAY_OPTIONS" aria-label="时间范围" />
        <label class="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-2)]" title="页面可见时货币每 30 秒、农/牧场每 60 秒自动刷新一次">
          <input v-model="autoRefreshEnabled" type="checkbox" class="accent-[var(--theme-primary)]">
          自动刷新
        </label>
        <BaseButton variant="secondary" size="sm" :loading="isLoading" @click="refresh">
          刷新
        </BaseButton>
      </div>
    </div>

    <!-- 货币流水 -->
    <CurrencyLedgerPanel v-if="activeTab === 'currency'" />

    <!-- 农作物流水 -->
    <OperationLedgerPanel v-else-if="activeTab === 'farm'" scene="farm" />

    <!-- 牧场流水 -->
    <OperationLedgerPanel v-else-if="activeTab === 'ranch'" scene="ranch" />

    <!-- 餐厅流水 -->
    <OperationLedgerPanel v-else-if="activeTab === 'restaurant'" scene="restaurant" />
  </section>
</template>
