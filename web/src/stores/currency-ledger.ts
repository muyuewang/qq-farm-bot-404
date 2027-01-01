import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

export type LedgerCurrency = 'gold' | 'coupon' | 'diamond' | 'goldBean' | 'restaurantCoin' | 'restaurantCoupon' | 'restaurantClock'

export interface LedgerEntry {
  id: string
  ts: number
  currency: LedgerCurrency
  delta: number
  balanceBefore: number
  balanceAfter: number
  reasonKey: string
  reason: string
  summaryLabel?: string
  method?: string
  candidates?: string[]
  /** 服务器时区的 YYYY-MM-DD（按天分组用） */
  day?: string
}

export interface ReasonSummary {
  reasonKey: string
  reason: string
  income: number
  expense: number
  count: number
}

export interface MetricBucket {
  income: number
  expense: number
  net: number
  count: number
  reasons: ReasonSummary[]
}

export interface CurrencySummary {
  /** 全部条目（含登录校准/服务端推送），兼容旧字段 */
  income: number
  expense: number
  net: number
  count: number
  reasons: ReasonSummary[]
  /** 经营口径：不含未归因项 */
  operating?: MetricBucket
  /** 未归因：登录校准（离线期间的变化）、服务端推送、余额刷新 */
  unattributed?: MetricBucket
}

export interface ReasonOption {
  currency: string
  reasonKey: string
  reason: string
  count: number
  unattributed: boolean
}

const PAGE_SIZE = 200

export const useCurrencyLedgerStore = defineStore('currencyLedger', () => {
  const accountStore = useAccountStore()

  const entries = ref<LedgerEntry[]>([])
  const summary = ref<Record<string, CurrencySummary>>({})
  const reasonOptions = ref<ReasonOption[]>([])
  const hasMore = ref(false)
  const nextCursor = ref('')
  const loading = ref(false)
  const loadingMore = ref(false)
  const exporting = ref(false)
  const error = ref('')
  // 「加载更多」失败单独记录：已加载的列表仍然有效，不能被整页错误态替换掉
  const loadMoreError = ref('')
  const days = ref(1)
  const currency = ref<LedgerCurrency | ''>('')
  // 原因筛选（reasonKey 精确匹配）与关键字搜索（匹配原因/汇总组/请求方法）
  const reason = ref('')
  const keyword = ref('')
  // 服务端时区的「今天」与 IANA 时区名（用于按天分组与时间显示）
  const today = ref('')
  const timeZone = ref('')
  const matched = ref<number | null>(null)
  // 每次筛选或账号变化都换代，旧请求晚到的结果直接丢弃，避免串号或串筛选
  let generation = 0

  const isEmpty = computed(() => !loading.value && !error.value && entries.value.length === 0)
  const hasFilter = computed(() => !!reason.value || !!keyword.value.trim())

  function buildParams(before = '') {
    const params: Record<string, string | number> = { days: days.value, limit: PAGE_SIZE }
    if (currency.value)
      params.currency = currency.value
    if (reason.value)
      params.reason = reason.value
    if (keyword.value.trim())
      params.keyword = keyword.value.trim()
    if (before)
      params.before = before
    return params
  }

  async function fetch() {
    const accountId = accountStore.currentAccountId
    const current = ++generation
    entries.value = []
    summary.value = {}
    reasonOptions.value = []
    hasMore.value = false
    nextCursor.value = ''
    matched.value = null
    error.value = ''
    loadMoreError.value = ''
    loadingMore.value = false
    if (!accountId) {
      loading.value = false
      return
    }
    loading.value = true
    try {
      const { data } = await api.get('/api/currency-ledger', {
        headers: { 'x-account-id': accountId },
        params: buildParams(),
      })
      if (current !== generation)
        return
      if (!data?.ok)
        throw new Error(data?.error || '流水读取失败')
      entries.value = data.data.entries || []
      summary.value = data.data.summary || {}
      reasonOptions.value = data.data.reasonOptions || []
      matched.value = typeof data.data.matched === 'number' ? data.data.matched : null
      today.value = data.data.today || ''
      timeZone.value = data.data.timeZone || ''
      hasMore.value = !!data.data.hasMore
      nextCursor.value = data.data.nextCursor || ''
    }
    catch (e: any) {
      if (current === generation)
        error.value = e?.response?.data?.error || e?.message || '流水读取失败'
    }
    finally {
      if (current === generation)
        loading.value = false
    }
  }

  async function fetchMore() {
    const accountId = accountStore.currentAccountId
    if (!accountId || !hasMore.value || !nextCursor.value || loading.value || loadingMore.value)
      return
    const current = generation
    loadingMore.value = true
    loadMoreError.value = ''
    try {
      const { data } = await api.get('/api/currency-ledger', {
        headers: { 'x-account-id': accountId },
        params: buildParams(nextCursor.value),
      })
      if (current !== generation)
        return
      if (!data?.ok)
        throw new Error(data?.error || '流水读取失败')
      // 游标已不在查询范围内（例如「今日」跨过零点、旧记录被清理），翻页无法接续：保留已加载的明细、回到首页重拉。
      if (data.data.cursorInvalid) {
        loadMoreError.value = '列表已刷新（跨天或有新记录），已重新加载第一页'
        fetch()
        return
      }
      entries.value = [...entries.value, ...(data.data.entries || [])]
      hasMore.value = !!data.data.hasMore
      nextCursor.value = data.data.nextCursor || ''
    }
    catch (e: any) {
      if (current === generation)
        loadMoreError.value = e?.response?.data?.error || e?.message || '流水读取失败'
    }
    finally {
      if (current === generation)
        loadingMore.value = false
    }
  }

  function setDays(value: number) {
    if (days.value === value)
      return
    days.value = value
    fetch()
  }

  function setCurrency(value: LedgerCurrency | '') {
    if (currency.value === value)
      return
    currency.value = value
    // 切币种后该原因可能不在新币种里，清掉原因筛选避免空结果
    reason.value = ''
    fetch()
  }

  function setReason(value: string) {
    if (reason.value === value)
      return
    reason.value = value
    fetch()
  }

  let keywordTimer: ReturnType<typeof setTimeout> | null = null
  /** 关键字输入防抖 300ms 后发请求。 */
  function setKeyword(value: string) {
    keyword.value = value
    if (keywordTimer)
      clearTimeout(keywordTimer)
    keywordTimer = setTimeout(() => {
      keywordTimer = null
      fetch()
    }, 300)
  }

  function clearFilters() {
    if (keywordTimer) {
      clearTimeout(keywordTimer)
      keywordTimer = null
    }
    reason.value = ''
    keyword.value = ''
    fetch()
  }

  /** 下载当前筛选条件下的全部明细为 CSV（服务端流式拼全量，不受单页 200 条限制）。 */
  async function exportCsv() {
    const accountId = accountStore.currentAccountId
    if (!accountId || exporting.value)
      return
    exporting.value = true
    try {
      const params: Record<string, string | number> = { days: days.value }
      if (currency.value)
        params.currency = currency.value
      if (reason.value)
        params.reason = reason.value
      if (keyword.value.trim())
        params.keyword = keyword.value.trim()
      const res = await api.get('/api/currency-ledger/export', {
        headers: { 'x-account-id': accountId },
        params,
        responseType: 'blob',
        timeout: 60000,
      } as any)
      const blob = res.data instanceof Blob ? res.data : new Blob([res.data], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `货币流水-${accountId}-${days.value}天.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      return true
    }
    catch (e: any) {
      loadMoreError.value = e?.response?.data?.error || e?.message || '导出失败'
      return false
    }
    finally {
      exporting.value = false
    }
  }

  return {
    entries, summary, reasonOptions, hasMore, loading, loadingMore, exporting, error, loadMoreError, days, currency, reason, keyword,
    today, timeZone, matched, isEmpty, hasFilter, fetch, fetchMore, setDays, setCurrency, setReason, setKeyword, clearFilters, exportCsv,
  }
})
