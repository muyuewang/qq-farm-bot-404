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
  餐厅: 'restaurant',
  任务: 'task',
  活动: 'activity',
  宠物: 'pet',
  系统: 'system',
  错误: 'system',
  QQ机器人: 'qqbot',
}

/** 英文事件标识到中文展示名映射，避免日志行里在模块标签后裸露英文事件 key。 */
export const RUNTIME_EVENT_LABELS: Record<string, string> = {
  // 餐厅
  restaurant_read: '读取餐厅',
  restaurant_read_failed: '读取餐厅失败',
  restaurant_auto: '餐厅巡查',
  restaurant_auto_task: '餐厅任务',
  restaurant_auto_activity: '餐厅活动',
  restaurant_auto_mall_free: '餐厅免费福利',
  restaurant_auto_buy_takeout: '餐厅购买外卖',
  restaurant_auto_restock: '餐厅选菜补货',
  restaurant_auto_clean_trash: '餐厅打扫垃圾',
  restaurant_auto_clean_social: '餐厅清理社交',
  restaurant_auto_use_items: '餐厅使用外卖',
  restaurant_auto_gift_decor: '餐厅好友送花',
  restaurant_auto_use_decor: '餐厅摆放装饰',
  restaurant_auto_research: '餐厅研发菜谱',
  restaurant_auto_claim_reward: '餐厅领取工资',
  restaurant_auto_upgrade_facilities: '餐厅设施升级',
  restaurant_auto_hire: '餐厅雇佣员工',
  restaurant_auto_recall_study: '餐厅召回偷师',
  restaurant_auto_patrol: '餐厅好友巡查',
  restaurant_auto_study: '餐厅自动偷师',
  restaurant_scene_restore: '餐厅恢复场景',
  restaurant_scene_restore_retry: '餐厅恢复重试',
  restaurant_create: '创建餐厅',
  restaurant_rename: '餐厅改名',
  restaurant_replace: '餐厅换菜',
  restaurant_restock: '餐厅补货',
  restaurant_clean: '餐厅清理',
  restaurant_hire: '餐厅雇佣',
  restaurant_change_staff_job: '餐厅调整岗位',
  restaurant_rebalance_staff: '餐厅按配比调岗',
  restaurant_dismiss_staff: '餐厅解雇员工',
  restaurant_claim_wage: '餐厅领工资',
  restaurant_resign: '餐厅辞职',
  restaurant_study_dispatch: '餐厅派遣偷师',
  restaurant_study_recall: '餐厅召回偷师',
  restaurant_study_pay_tuition: '餐厅结清偷师学费',
  restaurant_trial: '餐厅试配',
  restaurant_reveal: '餐厅配方提示',
  restaurant_research: '餐厅研发',
  restaurant_layout_save: '餐厅保存装修',
  restaurant_mall_buy: '餐厅商城购买',
  restaurant_use_item: '餐厅使用道具',
  restaurant_task_claim: '餐厅领任务',
  restaurant_daily_reward_claim: '餐厅每日礼包',
  restaurant_activity_claim: '餐厅活动领奖',
  restaurant_battle_pass_claim: '餐厅爆单领奖',
  restaurant_battle_pass_empty_claim: '餐厅爆单空领',
  restaurant_activity_entry_skip: '餐厅活动跳过',
  restaurant_activity_field_skip: '餐厅活动字段跳过',
  restaurant_activity_field_fallback: '餐厅活动降级解码',
  restaurant_activity_operate_field_skip: '餐厅活动操作跳过',
  // 牧场补充
  ranch_giant_book_read: '牧场巨兽图鉴',
  ranch_giant_book_target: '牧场图鉴目标',
  ranch_scene_restore_retry: '牧场恢复重试',
  ranch_task_report: '牧场任务同步',
  // 好友 / 任务 / 商城 / 系统
  close_friend_auto: '密友互动',
  interact_records: '互动记录',
  illustrated_claim: '图鉴奖励',
  charity_settlement_gift_open: '慈善礼盒',
  open_companion_gift: '伴手礼盒',
  check_fertilizer: '化肥检查',
  check_fertilizer_normal: '普通化肥',
  check_fertilizer_organic: '有机化肥',
  fertilizer_auto_buy: '自动买肥',
  rare_shop_refreshed: '稀有商店刷新',
  antidata_received: '安全数据接收',
  antidata_roundtrip: '安全数据上报',
  antidata_failed: '安全数据失败',
  tsdk_host_limitation: '环境探测跳过',
  tsdk_task_failed: '安全任务失败',
  connection_summary: '连接统计',
  heartbeat_recovered: '心跳恢复',
}

export function formatRuntimeEventLabel(event: string, extraMap?: Record<string, string>): string {
  const key = String(event || '').trim()
  if (!key)
    return ''
  return extraMap?.[key] || RUNTIME_EVENT_LABELS[key] || key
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

const BADGE_OK = { text: '完成', class: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' }
const BADGE_SKIPPED = { text: '跳过', class: 'bg-gray-100 text-gray-600 dark:bg-gray-700/60 dark:text-gray-300' }
const BADGE_WARN = { text: '警告', class: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' }
const BADGE_ERROR = { text: '失败', class: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' }

const SKIPPED_RESULTS = new Set([
  'skipped',
  'skip',
  'none',
  'ignored',
  'already_claimed',
  'unavailable',
  'locked',
  'not_open',
])

const WARN_RESULTS = new Set(['warn', 'degraded', 'tolerated'])

/** 自动化与场景日志按 result 语义折成徽标；无 result 的 warn/error 兜底展示警告/失败，普通 info 不误标为完成。 */
export function runtimeLogBadge(log: RuntimeLogEntry): { text: string, class: string } | null {
  const result = String(log.meta?.result || '').trim().toLowerCase()
  if (result) {
    if (result === 'ok' || result === 'success')
      return BADGE_OK
    if (SKIPPED_RESULTS.has(result))
      return BADGE_SKIPPED
    if (result === 'error' || result === 'failed' || result === 'queue_timeout' || result.endsWith('_failed') || result.endsWith('_error'))
      return BADGE_ERROR
    if (WARN_RESULTS.has(result))
      return BADGE_WARN
    return null
  }
  if (log.level === 'error')
    return BADGE_ERROR
  if (log.level === 'warn')
    return BADGE_WARN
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
