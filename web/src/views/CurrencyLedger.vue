<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import CurrencyLedgerPanel from '@/components/ledger/CurrencyLedgerPanel.vue'
import OperationLedgerPanel from '@/components/ledger/OperationLedgerPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import { useAccountStore } from '@/stores/account'
import { useCurrencyLedgerStore } from '@/stores/currency-ledger'
import { useOperationLedgerStore } from '@/stores/operation-ledger'

type TabKey = 'currency' | 'farm' | 'ranch'

const TABS: Array<{ key: TabKey, label: string }> = [
  { key: 'currency', label: '货币' },
  { key: 'farm', label: '农作物' },
  { key: 'ranch', label: '牧场' },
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

const activeTab = ref<TabKey>('currency')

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
}

function setDays(value: number) {
  if (activeTab.value === 'currency')
    currencyStore.setDays(value)
  else
    operationStore.setDays(value)
}

function refresh() {
  if (activeTab.value === 'currency')
    currencyStore.fetch()
  else
    operationStore.fetch()
}

let visibilityHandler: () => void

watch(() => accountStore.currentAccountId, () => {
  currencyStore.fetch()
  operationStore.fetch()
})

onMounted(() => {
  currencyStore.fetch()
  visibilityHandler = () => {
    if (!document.hidden)
      refresh()
  }
  document.addEventListener('visibilitychange', visibilityHandler)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', visibilityHandler)
})
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
      <SegmentedTabs v-model="activeTabModel" :options="tabOptions" aria-label="流水类型" />

      <div class="flex flex-wrap items-center gap-2">
        <SegmentedTabs v-model="daysModel" :options="DAY_OPTIONS" aria-label="时间范围" />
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
  </section>
</template>
