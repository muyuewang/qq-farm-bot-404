/**
 * 货币流水的纯展示逻辑（不依赖 Vue / DOM，可直接用 node:test 测）：
 * - 服务器时区的时间与日期展示（账本按服务端时区切天，跨时区用户不能看本地时间）；
 * - 按天分组（用服务端返回的 day 字段，不自行猜测时区）；
 * - 汇总拆成「经营」与「未归因（离线校准/服务端推送）」两桶；后端老版本没返回 operating/unattributed 时兜底从 reasons 推算。
 */

export type LedgerCurrency = 'gold' | 'coupon' | 'diamond' | 'goldBean'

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

export interface CurrencySummaryLike extends MetricBucket {
  operating?: MetricBucket
  unattributed?: MetricBucket
}

export interface LedgerEntryLike {
  id: string
  ts: number
  currency: string
  delta: number
  balanceBefore: number
  balanceAfter: number
  reasonKey: string
  reason: string
  summaryLabel?: string
  method?: string
  candidates?: string[]
  day?: string
}

/** 与后端 currency-ledger.ts 保持一致的未归因原因键：不是经营收支，不参与经营净收益。 */
export const UNATTRIBUTED_REASON_KEYS = ['login_sync', 'server_push', 'balance_refresh'] as const

export function isUnattributedReason(reasonKey: string): boolean {
  return (UNATTRIBUTED_REASON_KEYS as readonly string[]).includes(reasonKey)
}

function emptyBucket(): MetricBucket {
  return { income: 0, expense: 0, net: 0, count: 0, reasons: [] }
}

function finish(bucket: Omit<MetricBucket, 'net'> & { net?: number }): MetricBucket {
  return { ...bucket, net: bucket.income - bucket.expense }
}

/**
 * 取某币种汇总的「经营」桶：
 * 老接口只给 reasons，没有 operating 字段时从 reasons 里剔除未归因原因键后累加得到。
 */
export function operatingOf(summary: CurrencySummaryLike | undefined | null): MetricBucket {
  if (!summary)
    return emptyBucket()
  if (summary.operating)
    return finish({ ...summary.operating, reasons: [...(summary.operating.reasons || [])] })
  const reasons = (summary.reasons || []).filter(reason => !isUnattributedReason(reason.reasonKey))
  return finish({
    income: reasons.reduce((sum, r) => sum + (r.income || 0), 0),
    expense: reasons.reduce((sum, r) => sum + (r.expense || 0), 0),
    count: reasons.reduce((sum, r) => sum + (r.count || 0), 0),
    reasons,
  })
}

/** 取某币种汇总的「未归因」桶（登录校准、服务端推送、余额刷新）。 */
export function unattributedOf(summary: CurrencySummaryLike | undefined | null): MetricBucket {
  if (!summary)
    return emptyBucket()
  if (summary.unattributed)
    return finish({ ...summary.unattributed, reasons: [...(summary.unattributed.reasons || [])] })
  const reasons = (summary.reasons || []).filter(reason => isUnattributedReason(reason.reasonKey))
  return finish({
    income: reasons.reduce((sum, r) => sum + (r.income || 0), 0),
    expense: reasons.reduce((sum, r) => sum + (r.expense || 0), 0),
    count: reasons.reduce((sum, r) => sum + (r.count || 0), 0),
    reasons,
  })
}

/** 带符号格式化：正数加 +，0 显示 0，负数保留 -；fmt 为数字格式化函数（如 formatWanAmount）。 */
export function signedText(value: number, fmt: (n: number) => string): string {
  const n = Number(value) || 0
  if (n === 0)
    return '0'
  return `${n > 0 ? '+' : '-'}${fmt(Math.abs(n))}`
}

/** 未归因行的净额文案：与经营分开显示，不混进「经营净收益」。 */
export function unattributedText(bucket: MetricBucket, fmt: (n: number) => string): string {
  return signedText(bucket.net, fmt)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 把时间戳按指定 IANA 时区格式化为 `MM-DD HH:mm:ss`。
 * 时区缺省或 Intl 不支持时退回本地时间（与旧版一致），保证不抛错。
 */
export function formatInTimeZone(ts: number, timeZone?: string): string {
  const date = new Date(ts)
  if (!timeZone) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const map: Record<string, string> = {}
    for (const part of parts) {
      if (part.type !== 'literal')
        map[part.type] = part.value
    }
    return `${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`
  }
  catch {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
}

/** 与操作流水的 dayLabel 一致：今天 / 昨天 / 同年 MM-DD / 跨年 YYYY-MM-DD。 */
function shiftDay(day: string, offset: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match)
    return ''
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + offset))
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

export function ledgerDayLabel(day: string, today: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
    return '日期未知'
  const short = day.slice(5)
  if (today && day === today)
    return `今天 · ${short}`
  if (today && day === shiftDay(today, -1))
    return `昨天 · ${short}`
  return today && day.slice(0, 4) === today.slice(0, 4) ? short : day
}

export interface LedgerDayGroup<E extends LedgerEntryLike = LedgerEntryLike> {
  day: string
  entries: E[]
}

/** 按服务端给出的 `day` 字段分组；明细已是时间倒序，因此分组天然按天倒序。 */
export function groupLedgerByDay<E extends LedgerEntryLike>(entries: readonly E[]): LedgerDayGroup<E>[] {
  const groups: LedgerDayGroup<E>[] = []
  for (const entry of entries) {
    const day = entry.day || ''
    const last = groups[groups.length - 1]
    if (last && last.day === day)
      last.entries.push(entry)
    else
      groups.push({ day, entries: [entry] })
  }
  return groups
}

/** 精确数字（悬停提示用）：千分位整数，负数带符号。 */
export function formatExact(value: number): string {
  const n = Number(value) || 0
  return n.toLocaleString('zh-CN')
}

export interface ReasonOption {
  currency: string
  reasonKey: string
  reason: string
  count: number
  unattributed: boolean
}

/**
 * 原因筛选下拉：选中某币种时只列该币种的原因；「全部」时按币种合并同名原因（出售在金币/点券下笔数相加），
 * 并在标签上标「多币种」——后端 reason 筛选按 reasonKey 精确匹配、本身跨币种，合并后的笔数才与筛选结果一致。
 */
export function reasonOptionsFor(options: readonly ReasonOption[], currency: string): Array<{ label: string, value: string }> {
  const byValue = new Map<string, ReasonOption>()
  for (const option of options) {
    if (currency && option.currency !== currency)
      continue
    const existing = byValue.get(option.reasonKey)
    if (!existing) {
      byValue.set(option.reasonKey, { ...option })
      continue
    }
    // 同名原因在「全部」下合并笔数；若来自不同币种，标签带「多币种」以免误以为只是单币种
    const mergedCount = existing.count + option.count
    const multi = existing.currency !== option.currency
    byValue.set(option.reasonKey, {
      ...existing,
      count: mergedCount,
      currency: multi ? '' : existing.currency,
      unattributed: existing.unattributed && option.unattributed,
    })
  }
  const out: Array<{ label: string, value: string }> = []
  for (const option of byValue.values()) {
    const { label, value } = formatReasonOption(option, !currency)
    out.push({ label, value })
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
}

export function formatReasonOption(option: ReasonOption, withCurrency: boolean): { label: string, value: string } {
  const prefix: Record<string, string> = { gold: '金币', coupon: '点券', diamond: '钻石', goldBean: '金豆' }
  const tag = withCurrency ? (option.currency ? `[${prefix[option.currency] || option.currency}] ` : '[多币种] ') : ''
  const suffix = option.unattributed ? ' · 未归因' : ''
  return { label: `${tag}${option.reason}（${option.count} 笔${suffix}）`, value: option.reasonKey }
}
