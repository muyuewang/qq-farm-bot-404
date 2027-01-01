<script setup lang="ts">
import type { LedgerCurrency, LedgerEntry } from '@/stores/currency-ledger'
import type { MetricBucket } from '@/utils/currency-ledger-view'
import { computed, onUnmounted, ref, watch } from 'vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useCurrencyLedgerStore } from '@/stores/currency-ledger'
import { formatWanAmount } from '@/utils/number-format'
import {
  formatExact,
  formatInTimeZone,
  groupLedgerByDay,
  ledgerDayLabel,
  operatingOf,
  reasonOptionsFor,
  signedText,
  unattributedOf,
  unattributedText,
} from '@/utils/currency-ledger-view'

// 纯展示组件：拉取、刷新、时间范围由页面统一调度，这里只处理货币/原因/关键字筛选
const store = useCurrencyLedgerStore()

type CurrencyDef = { value: LedgerCurrency, label: string, icon: string }
const FARM_CURRENCIES: CurrencyDef[] = [
  { value: 'gold', label: '金币', icon: '/game-config/resource-icons/gold.png' },
  { value: 'coupon', label: '点券', icon: '/game-config/resource-icons/coupon.png' },
  { value: 'diamond', label: '钻石', icon: '/game-config/resource-icons/diamond.png' },
  { value: 'goldBean', label: '金豆', icon: '/game-config/resource-icons/gold-bean.png' },
]
const RESTAURANT_CURRENCIES: CurrencyDef[] = [
  { value: 'restaurantCoin', label: '美食金币', icon: '/restaurant-assets/items/1034.png' },
  { value: 'restaurantCoupon', label: '厨神券', icon: '/restaurant-assets/items/1036.png' },
  { value: 'restaurantClock', label: '时钟', icon: '/restaurant-assets/items/1035.png' },
]
const CURRENCIES: CurrencyDef[] = [...FARM_CURRENCIES, ...RESTAURANT_CURRENCIES]
const CURRENCY_OPTIONS: Array<{ value: LedgerCurrency | '', label: string, icon: string }> = [
  { value: '', label: '全部', icon: '' },
  ...CURRENCIES,
]
const CURRENCY_META = Object.fromEntries(CURRENCIES.map(c => [c.value, c]))

function currencyLabel(c: string) {
  return CURRENCY_META[c]?.label ?? c
}

function currencyIcon(c: string) {
  return CURRENCY_META[c]?.icon ?? ''
}

// ===== 原因筛选与关键字 =====
const reasonChoices = computed(() => reasonOptionsFor(store.reasonOptions, store.currency))
const reasonSelectOptions = computed(() => [
  { label: '全部原因', value: '' },
  ...reasonChoices.value,
])

function onReasonSelect(value: string | number | undefined) {
  store.setReason(String(value ?? ''))
}

function onKeywordInput(event: Event) {
  store.setKeyword((event.target as HTMLInputElement).value)
}

// ===== 汇总卡：经营（不含离线校准/未归因）与未归因分开 =====
interface SummaryCard {
  currency: LedgerCurrency
  label: string
  icon: string
  operating: MetricBucket
  unattributed: MetricBucket
  /** 卡片上直接展示的原因条数（其余折叠） */
  topReasons: MetricBucket['reasons']
  restCount: number
}

const expandedCards = ref<Record<string, boolean>>({})

const summaryCards = computed<SummaryCard[]>(() => CURRENCIES
  .filter(c => !store.currency || store.currency === c.value)
  .map((c) => {
    const s = store.summary[c.value]
    if (!s)
      return null
    const operating = operatingOf(s)
    const unattributed = unattributedOf(s)
    // 经营桶里按金额从大到小取前三，其余折叠；展开后可见全部
    const sortedReasons = [...operating.reasons].sort((a, b) => (b.income + b.expense) - (a.income + a.expense))
    const topReasons = expandedCards.value[c.value] ? sortedReasons : sortedReasons.slice(0, 3)
    return {
      currency: c.value,
      label: c.label,
      icon: c.icon,
      operating,
      unattributed,
      topReasons,
      restCount: Math.max(0, sortedReasons.length - 3),
    }
  })
  .filter((card): card is SummaryCard => !!card))

function toggleCard(currency: string) {
  expandedCards.value = { ...expandedCards.value, [currency]: !expandedCards.value[currency] }
}

// ===== 明细按天分组 =====
const dayGroups = computed(() => groupLedgerByDay(store.entries))

function formatTime(ts: number) {
  // 账本按服务器时区切天，时间也用同一时区显示，避免跨时区用户看到「今天」分组里写着昨天的时间
  return formatInTimeZone(ts, store.timeZone || undefined)
}

function entryTitle(entry: LedgerEntry) {
  const lines = [`${formatExact(entry.balanceBefore)} → ${formatExact(entry.balanceAfter)}`]
  // 主列表显示中文归因，真实接口名只放在悬停提示里，便于排查但不再占据版面
  if (entry.method && entry.method !== entry.reason)
    lines.push(`请求: ${entry.method}`)
  if (entry.candidates?.length)
    lines.push(`同时进行: ${entry.candidates.join(', ')}`)
  return lines.join('\n')
}

const emptyText = computed(() => {
  if (store.hasFilter)
    return '当前筛选条件下没有明细，试试清空原因或关键字。'
  return '暂无货币流水，运行后每笔金币、点券、钻石、金豆变化会自动记录。餐厅货币的美食金币、厨神券与时钟变化也会自动记录。'
})

function deltaClass(delta: number) {
  return delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'
}

function bucketDeltaClass(bucket: MetricBucket) {
  return bucket.net >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'
}

// 导出失败提示 8 秒后自动消失，不打断操作
let hintTimer: ReturnType<typeof setTimeout> | null = null
const exportHint = ref('')
async function handleExport() {
  const ok = await store.exportCsv()
  exportHint.value = ok ? '' : (store.loadMoreError || '导出失败')
  if (hintTimer)
    clearTimeout(hintTimer)
  if (exportHint.value)
    hintTimer = setTimeout(() => { exportHint.value = '' }, 8000)
}

watch(() => store.currency, () => {
  expandedCards.value = {}
})

onUnmounted(() => {
  if (hintTimer)
    clearTimeout(hintTimer)
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center gap-2">
      <div class="segmented overflow-x-auto">
        <button
          v-for="opt in CURRENCY_OPTIONS"
          :key="opt.value"
          class="segmented-item"
          :class="{ 'is-active': store.currency === opt.value }"
          :aria-pressed="store.currency === opt.value"
          @click="store.setCurrency(opt.value)"
        >
          <img v-if="opt.icon" :src="opt.icon" :alt="opt.label" class="h-4 w-4 object-contain">
          {{ opt.label }}
        </button>
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <div class="relative">
          <div class="i-carbon-search absolute left-2.5 top-1/2 text-sm text-gray-400 -translate-y-1/2" />
          <input
            :value="store.keyword"
            type="search"
            placeholder="搜索原因 / 商品 / 方法…"
            aria-label="搜索流水"
            class="h-8 w-56 border border-gray-300 rounded-lg bg-white pl-8 pr-3 text-sm dark:border-gray-600 dark:bg-gray-800 focus:border-[var(--theme-primary)] focus:outline-none focus:shadow-[0_0_0_1px_color-mix(in_srgb,var(--theme-primary)_24%,transparent)]"
            @input="onKeywordInput"
          >
        </div>
        <BaseSelect
          size="sm"
          class="min-w-[140px] max-w-64"
          placeholder="全部原因"
          :model-value="store.reason"
          :options="reasonSelectOptions"
          @update:model-value="onReasonSelect"
        />
        <button
          v-if="store.hasFilter"
          class="h-8 rounded-lg px-2 text-xs text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-700 dark:hover:text-gray-200"
          @click="store.clearFilters()"
        >
          清空筛选
        </button>
        <button
          class="flex h-8 items-center gap-1 border border-gray-200 rounded-lg bg-white px-3 text-xs text-gray-600 transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300 disabled:opacity-50"
          :disabled="store.exporting || store.entries.length === 0"
          :title="store.hasFilter ? '导出当前筛选条件下的全部明细（CSV）' : '导出当前时间范围的全部明细（CSV）'"
          @click="handleExport"
        >
          <span v-if="store.exporting" class="i-svg-spinners-ring-resize" />
          <div v-else class="i-carbon-download" />
          {{ store.exporting ? '导出中…' : '导出 CSV' }}
        </button>
      </div>
    </div>
    <p v-if="exportHint" class="text-xs text-red-500">
      {{ exportHint }}
    </p>

    <div v-if="summaryCards.length" class="grid gap-2 lg:grid-cols-4 sm:grid-cols-2">
      <div
        v-for="card in summaryCards"
        :key="card.currency"
        class="ui-card px-3 py-2.5"
      >
        <div class="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
          <img :src="card.icon" :alt="card.label" class="h-4 w-4 object-contain">
          {{ card.label }}
          <span class="ml-auto text-gray-400">{{ card.operating.count }} 笔</span>
        </div>
        <div class="mt-1 text-lg font-bold tabular-nums" :class="bucketDeltaClass(card.operating)" :title="`经营净收益 = 收入 ${formatExact(card.operating.income)} − 支出 ${formatExact(card.operating.expense)}`">
          {{ signedText(card.operating.net, formatWanAmount) }}
        </div>
        <div class="text-xs text-gray-400 dark:text-gray-500">
          经营净额 · 收入 {{ formatWanAmount(card.operating.income) }} · 支出 {{ formatWanAmount(card.operating.expense) }}
        </div>
        <div
          v-if="card.unattributed.count > 0"
          class="mt-1 flex items-center justify-between gap-2 text-xs text-gray-400 dark:text-gray-500"
          :title="`不含在经营净额内：登录校准（离线期间的变化）${formatExact(card.unattributed.income)} / -${formatExact(card.unattributed.expense)}，共 ${card.unattributed.count} 笔`"
        >
          <span class="truncate">未归因（离线校准等）{{ card.unattributed.count }} 笔</span>
          <span class="shrink-0 tabular-nums">{{ unattributedText(card.unattributed, formatWanAmount) }}</span>
        </div>
        <div v-if="card.topReasons.length" class="mt-2 border-t border-gray-100 pt-1.5 space-y-0.5 dark:border-gray-700">
          <div v-for="reason in card.topReasons" :key="reason.reasonKey" class="flex items-center justify-between gap-2 text-xs">
            <span class="truncate text-gray-500 dark:text-gray-400" :title="reason.reason">{{ reason.reason }}</span>
            <span class="shrink-0 tabular-nums" :class="reason.income >= reason.expense ? 'text-[var(--success)]' : 'text-[var(--danger)]'" :title="`收入 ${formatExact(reason.income)} · 支出 ${formatExact(reason.expense)} · ${reason.count} 笔`">
              {{ signedText(reason.income - reason.expense, formatWanAmount) }}
            </span>
          </div>
          <button
            v-if="card.restCount > 0"
            class="w-full pt-0.5 text-left text-[11px] text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-300"
            @click="toggleCard(card.currency)"
          >
            {{ expandedCards[card.currency] ? '收起 ▴' : `展开其余 ${card.restCount} 项 ▾` }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="store.loading && store.entries.length === 0" class="flex justify-center py-12">
      <div class="i-svg-spinners-90-ring-with-bg text-4xl text-blue-500" />
    </div>
    <div v-else-if="store.error" class="rounded-lg bg-red-50 p-8 text-center text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ store.error }}
      <button class="ml-2 underline" @click="store.fetch()">
        重试
      </button>
    </div>
    <div v-else-if="store.isEmpty" class="border border-gray-200 rounded-lg border-dashed bg-white px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700 dark:bg-gray-900/30 dark:text-gray-400">
      {{ emptyText }}
    </div>

    <div v-else class="space-y-2">
      <template v-if="store.hasFilter && store.matched !== null">
        <p class="text-xs text-gray-400">
          筛选后 {{ store.matched }} 笔（上方汇总仍为当前时间范围全量）
        </p>
      </template>
      <div
        v-for="group in dayGroups"
        :key="group.day"
        class="overflow-hidden border border-gray-200 rounded-lg bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800"
      >
        <div class="flex items-center justify-between border-b border-gray-100 bg-gray-50 px-3 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-400">
          <span>{{ ledgerDayLabel(group.day, store.today) }}</span>
          <span>已加载 {{ group.entries.length }} 笔</span>
        </div>
        <div
          v-for="entry in group.entries"
          :key="entry.id"
          class="flex items-center justify-between gap-3 border-b border-gray-100 px-3 py-2.5 last:border-b-0 dark:border-gray-700/60"
        >
          <div class="min-w-0 flex items-center gap-2.5">
            <img :src="currencyIcon(entry.currency)" :alt="currencyLabel(entry.currency)" class="h-5 w-5 shrink-0 object-contain">
            <span class="shrink-0 text-sm text-gray-600 font-medium dark:text-gray-300">{{ currencyLabel(entry.currency) }}</span>
            <div class="min-w-0">
              <div class="truncate text-sm" :title="entryTitle(entry)">
                {{ entry.reason }}
              </div>
              <div class="text-xs text-gray-400 tabular-nums">
                {{ formatTime(entry.ts) }}
              </div>
            </div>
          </div>
          <div class="shrink-0 text-right">
            <div class="text-sm font-semibold tabular-nums" :class="deltaClass(entry.delta)" :title="formatExact(entry.delta)">
              {{ signedText(entry.delta, formatWanAmount) }}
            </div>
            <div class="text-xs text-gray-400 tabular-nums" :title="`变动前 ${formatExact(entry.balanceBefore)}`">
              余 {{ formatWanAmount(entry.balanceAfter) }}
            </div>
          </div>
        </div>
      </div>

      <div v-if="store.hasMore" class="flex justify-center pt-1">
        <button
          class="flex items-center gap-1.5 border border-gray-200 rounded-lg bg-white px-4 py-2 text-sm text-gray-600 dark:border-gray-700 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-700"
          :disabled="store.loadingMore"
          @click="store.fetchMore()"
        >
          <span v-if="store.loadingMore" class="i-svg-spinners-ring-resize" />
          {{ store.loadingMore ? '加载中…' : '加载更多' }}
        </button>
      </div>
      <p v-if="store.loadMoreError" class="text-center text-xs text-red-500">
        {{ store.loadMoreError }}
      </p>
    </div>
  </div>
</template>
