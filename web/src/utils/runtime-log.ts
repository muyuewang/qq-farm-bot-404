export type RuntimeLogLevel = 'info' | 'warn' | 'error'
export type RuntimeLogSource = 'business' | 'account' | 'system'

export interface RuntimeLogEntry {
  id: string
  ts: number
  time: string
  tag: string
  msg: string
  level: RuntimeLogLevel
  source: RuntimeLogSource
  module: string
  event: string
  meta: Record<string, any>
  action?: string
  repeatCount?: number
  lastTs?: number
}

const ERROR_ACTION_RE = /error|failed|failure|blocked|kickout|offline_delete|watchdog_stopped|ws_400/i
const WARN_ACTION_RE = /warn|offline|reconnect/i

function parseLogTimestamp(input: any) {
  const direct = Number(input?.ts ?? input?.timestamp)
  if (Number.isFinite(direct) && direct > 0)
    return direct

  const raw = String(input?.time || '')
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(' ', 'T')
    : raw
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : 0
}

function inferLevel(input: any): RuntimeLogLevel {
  const explicit = String(input?.level || '').toLowerCase()
  if (explicit === 'error' || explicit === 'warn' || explicit === 'info')
    return explicit
  if (String(input?.tag || '') === '错误' || ERROR_ACTION_RE.test(String(input?.action || '')))
    return 'error'
  if (input?.isWarn || String(input?.tag || '') === '警告' || WARN_ACTION_RE.test(String(input?.action || '')))
    return 'warn'
  return 'info'
}

function inferSource(input: any, isAccountLog: boolean): RuntimeLogSource {
  if (isAccountLog)
    return 'account'
  if (input?.source === 'system' || input?.meta?.module === 'system' || ['系统', '错误'].includes(String(input?.tag || '')))
    return 'system'
  return 'business'
}

/** 日志的模块信息多数落在 tag 上（meta.module 常为空），与后端 runtime-state 保持一致。 */
export const LOG_TAG_MODULE: Record<string, string> = {
  农场: 'farm',
  好友: 'friend',
  仓库: 'warehouse',
  牧场: 'ranch',
  任务: 'task',
  系统: 'system',
  错误: 'system',
  QQ机器人: 'qqbot',
}

export function runtimeLogModule(log: RuntimeLogEntry): string {
  return log.module || LOG_TAG_MODULE[log.tag] || ''
}

/** 一级模块对应的子模块选项；农场/牧场下好友与仓库降为子模块。 */
export const LOG_SUBMODULES: Record<string, { label: string, value: string }[]> = {
  farm: [
    { label: '全部子模块', value: '' },
    { label: '好友', value: 'friend' },
    { label: '仓库', value: 'warehouse' },
    { label: '土地', value: 'land' },
  ],
  ranch: [
    { label: '全部子模块', value: '' },
    { label: '好友', value: 'friend' },
    { label: '仓库', value: 'warehouse' },
  ],
}

/** 子模块筛选：按事件白名单（土地/牧场子模块）或降级模块（好友/仓库）匹配。 */
const SUBMODULE_EVENTS: Record<string, string[]> = {
  'farm:land': ['farm_cycle', 'plant_seed', '土地推送通知', '种植种子', '农场循环', '铲除植物', '收获后状态分类'],
  'ranch:friend': ['ranch_cleanFriend', 'ranch_steal', 'ranch_produceFriend', '好友牧场清理', '牧场产物偷取', '帮好友生产'],
  'ranch:warehouse': ['ranch_sell', 'ranch_feed', 'ranch_useItem', '出售牧场产物', '牧场罐头喂养'],
}
const SUBMODULE_MODULE: Record<string, string> = { 'farm:friend': 'friend', 'farm:warehouse': 'warehouse' }
const SUBMODULE_TAG: Record<string, string> = { 'farm:friend': '好友', 'farm:warehouse': '仓库' }

export function matchesRuntimeSubmodule(log: RuntimeLogEntry, parent: string, submodule: string): boolean {
  if (!submodule)
    return true
  const key = `${parent}:${submodule}`
  const event = log.event || ''
  if (SUBMODULE_EVENTS[key]?.includes(event))
    return true
  const module = runtimeLogModule(log)
  return module === SUBMODULE_MODULE[key] || log.tag === SUBMODULE_TAG[key]
}

export function normalizeRuntimeLog(input: any, isAccountLog = false): RuntimeLogEntry {
  const raw = input && typeof input === 'object' ? input : {}
  const ts = parseLogTimestamp(raw)
  const level = inferLevel(raw)
  const source = inferSource(raw, isAccountLog)
  const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {}
  const action = String(raw.action || '')
  const tag = isAccountLog
    ? (level === 'error' ? '错误' : level === 'warn' ? '警告' : '系统')
    : String(raw.tag || (level === 'error' ? '错误' : '系统'))
  const msg = String(raw.reason && !String(raw.msg || '').includes(String(raw.reason))
    ? `${raw.msg || ''}（${raw.reason}）`
    : raw.msg || '')
  const fingerprint = [source, raw.accountId || raw.id || '', ts, action, tag, msg].join('|')

  return {
    ...raw,
    id: String(raw.logId || fingerprint),
    ts,
    time: String(raw.time || ''),
    tag,
    msg,
    level,
    source,
    module: String(meta.module || LOG_TAG_MODULE[tag] || (source === 'account' ? 'system' : '')),
    event: String(meta.event || action),
    meta,
    ...(action ? { action } : {}),
  }
}

export function matchesRuntimeLog(log: RuntimeLogEntry, filter: {
  module?: string
  event?: string
  keyword?: string
  level?: string
}) {
  if (filter.module) {
    const isSystem = log.source === 'system' || log.source === 'account'
    const modules = filter.module.split(',').map(part => part.trim()).filter(Boolean)
    if (modules.some(name => name === 'system' ? isSystem : runtimeLogModule(log) === name) === false)
      return false
  }
  if (filter.event && log.event !== filter.event)
    return false
  if (filter.level && log.level !== filter.level)
    return false

  const keywords = String(filter.keyword || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!keywords.length)
    return true
  const searchText = [log.tag, log.msg, log.module, log.event, log.action].filter(Boolean).join(' ').toLowerCase()
  return keywords.every(keyword => searchText.includes(keyword))
}

export function isQuietRuntimeLog(log: RuntimeLogEntry) {
  if (log.level !== 'info')
    return false
  if (log.meta?.result === 'none')
    return true
  return /暂无|无需|跳过|等待|未发现|没有可|本轮无|检查完成/.test(log.msg)
}

function repeatSignature(log: RuntimeLogEntry) {
  return [log.source, log.level, log.module, log.event, log.tag, log.msg].join('|')
}

export function compactRuntimeLogs(logs: RuntimeLogEntry[], windowMs = 2 * 60 * 1000) {
  const result: RuntimeLogEntry[] = []
  for (const log of logs) {
    const previous = result[result.length - 1]
    const previousLastTs = previous?.lastTs || previous?.ts || 0
    if (previous && repeatSignature(previous) === repeatSignature(log) && log.ts - previousLastTs <= windowMs) {
      previous.repeatCount = (previous.repeatCount || 1) + 1
      previous.lastTs = log.ts
      continue
    }
    result.push({ ...log, repeatCount: 1, lastTs: log.ts })
  }
  return result
}

/**
 * 场景面板（牧场、餐厅）的日志判据：后台巡检写 module=<scene>，
 * 任务/手工动作只带 event=<scene>_* 前缀（例如牧场 daily.ts 写的是 module: 'task'），只按 module 过滤会漏，因此两者取并集。
 * 从末尾倒扫、凑够 limit 条即停；实时缓冲里场景日志很少、通常凑不满，
 * 所以先按原始字段（与 normalizeRuntimeLog 推导 module/event 的规则一致）粗筛，不为每条农场日志做归一化。
 */
export function recentSceneLogs(raw: any[], scene: string, limit: number, accept?: (entry: any) => boolean): RuntimeLogEntry[] {
  const picked: RuntimeLogEntry[] = []
  const prefix = `${scene}_`
  for (let i = (raw?.length || 0) - 1; i >= 0 && picked.length < limit; i--) {
    const entry = raw[i]
    const meta = entry?.meta && typeof entry.meta === 'object' ? entry.meta : {}
    const moduleName = String(meta.module || LOG_TAG_MODULE[String(entry?.tag || '')] || '')
    const event = String(meta.event || entry?.action || '')
    if ((moduleName !== scene && !event.startsWith(prefix)) || (accept && !accept(entry)))
      continue
    // 页面读取餐厅的成功计时只用于排查，不占面板；与 core/src/runtime/scene-log-store.ts 一致。
    if (event === 'restaurant_read' && meta.result === 'success')
      continue
    picked.push(normalizeRuntimeLog(entry))
  }
  return picked.reverse()
}

/**
 * 合并服务端按场景留存的历史与实时推送（各自已由 recentSceneLogs 截过）：
 * 同一条日志两边都有时按 id 去重，按时间升序取最近 limit 条。
 */
export function mergeSceneLogs(lists: RuntimeLogEntry[][], limit: number): RuntimeLogEntry[] {
  const byId = new Map<string, RuntimeLogEntry>()
  for (const list of lists) {
    for (const entry of list)
      byId.set(entry.id, entry)
  }
  return [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-limit)
}

/** 自动化日志带 result 位，折成徽标；没有 result 的普通日志不显示徽标。 */
export function runtimeLogBadge(log: RuntimeLogEntry): { text: string, class: string } | null {
  const result = String(log.meta?.result || '')
  if (result === 'ok')
    return { text: '完成', class: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' }
  if (result === 'skipped')
    return { text: '跳过', class: 'bg-gray-100 text-gray-600 dark:bg-gray-700/60 dark:text-gray-300' }
  if (result === 'error')
    return { text: '失败', class: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' }
  return null
}

export function runtimeLogRowClass(log: RuntimeLogEntry): string {
  if (log.level === 'error')
    return 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/20'
  if (log.level === 'warn')
    return 'border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/20'
  return 'border-transparent hover:bg-white/55 dark:hover:bg-gray-800/45'
}

/** 「YYYY-MM-DD HH:mm:ss」只留时分秒；格式不符时原样返回。 */
export function formatRuntimeLogClock(time: string): string {
  if (!time)
    return ''
  const parts = time.split(' ')
  return parts.length > 1 ? parts[1]! : time
}
