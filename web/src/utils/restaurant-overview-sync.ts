export interface RestaurantSyncLogLike {
  id?: string | number
  ts?: number
  level?: string
  msg?: string
  meta?: {
    module?: string
    event?: string
    result?: string
    [key: string]: unknown
  } | null
}

export type RestaurantSyncLogInput = RestaurantSyncLogLike | { log?: RestaurantSyncLogLike | null } | null | undefined

const RESTAURANT_OVERVIEW_SYNC_EVENTS = new Set([
  'restaurant_auto',
  'restaurant_restock',
  'restaurant_replaceDish',
  'restaurant_clean',
  'restaurant_processOrders',
  'restaurant_task_claim',
  'restaurant_activity_claim',
  'restaurant_battle_pass_claim',
  'restaurant_daily_reward_claim',
  'restaurant_study_dispatch',
  'restaurant_study_recall',
  'restaurant_study_pay_tuition',
  'restaurant_research',
  'restaurant_hire',
  'restaurant_change_staff_job',
  'restaurant_rebalance_staff',
  'restaurant_mall_buy',
  'restaurant_layout_save',
  'restaurant_use_item',
  'restaurant_rename',
  'restaurant_create',
  'restaurant_resign',
  'restaurant_claim_wage',
])

function unwrapLog(entry: RestaurantSyncLogInput): RestaurantSyncLogLike | null {
  if (!entry || typeof entry !== 'object')
    return null
  if ('log' in entry && entry.log && typeof entry.log === 'object')
    return entry.log
  return entry as RestaurantSyncLogLike
}

function logKey(log: RestaurantSyncLogLike): string {
  if (log.id !== undefined && log.id !== null && String(log.id) !== '')
    return String(log.id)
  return `${Number(log.ts || 0)}:${String(log.meta?.event || '')}:${String(log.msg || '')}`
}

export function isRestaurantOverviewSyncLog(entry: RestaurantSyncLogInput): boolean {
  const log = unwrapLog(entry)
  if (!log)
    return false
  const level = String(log.level || 'info').toLowerCase()
  if (level === 'error' || level === 'warn')
    return false
  const event = String(log.meta?.event || '').trim()
  const isAutoEvent = event === 'restaurant_auto' || event.startsWith('restaurant_auto_')
  if (!event || (!isAutoEvent && !RESTAURANT_OVERVIEW_SYNC_EVENTS.has(event)))
    return false
  const result = String(log.meta?.result || '').trim().toLowerCase()
  if (result === 'skip' || result === 'skipped' || result === 'error' || result === 'warn' || result === 'pending')
    return false
  if (isAutoEvent) {
    if (result)
      return result === 'ok'
    return !/(?:失败|异常|跳过|暂停)/.test(String(log.msg || ''))
  }
  return true
}

export interface RestaurantOverviewLogSyncOptions {
  debounceMs?: number
  canSync: () => boolean
  isBusy: () => boolean
  onSync: () => void | Promise<void>
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
}

export interface RestaurantOverviewLogSyncController {
  onLogs: (entries: readonly RestaurantSyncLogInput[], snapshotFetchedAt?: number) => boolean
  flushIfPending: () => boolean
  reset: (entries?: readonly RestaurantSyncLogInput[]) => void
  dispose: () => void
}

export function createRestaurantOverviewLogSync(
  options: RestaurantOverviewLogSyncOptions,
): RestaurantOverviewLogSyncController {
  const debounceMs = Math.max(0, Number(options.debounceMs ?? 1200))
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? (handle => clearTimeout(handle))

  let initialized = false
  let disposed = false
  let pendingRetry = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const seenKeys = new Set<string>()

  function clearPendingTimer() {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
  }

  function rememberKeys(entries: readonly RestaurantSyncLogInput[]) {
    for (const entry of entries) {
      const log = unwrapLog(entry)
      if (!log)
        continue
      seenKeys.add(logKey(log))
    }
    if (seenKeys.size > 200) {
      const recent = new Set<string>()
      for (const entry of entries) {
        const log = unwrapLog(entry)
        if (log)
          recent.add(logKey(log))
      }
      seenKeys.clear()
      for (const key of recent)
        seenKeys.add(key)
    }
  }

  function runSync() {
    if (disposed)
      return false
    if (!options.canSync()) {
      pendingRetry = false
      return false
    }
    if (options.isBusy()) {
      pendingRetry = true
      return false
    }
    pendingRetry = false
    void options.onSync()
    return true
  }

  function scheduleSync(): boolean {
    if (disposed || !options.canSync())
      return false
    clearPendingTimer()
    timer = setTimer(() => {
      timer = null
      runSync()
    }, debounceMs)
    return true
  }

  function onLogs(entries: readonly RestaurantSyncLogInput[], snapshotFetchedAt = 0): boolean {
    if (disposed)
      return false
    const list = Array.isArray(entries) ? entries : []
    const watermark = Number(snapshotFetchedAt || 0)

    if (!initialized) {
      if (!list.length)
        return false
      initialized = true
      rememberKeys(list)
      const hasNewerStateLog = watermark > 0 && list.some((entry) => {
        const log = unwrapLog(entry)
        if (!log || !isRestaurantOverviewSyncLog(log))
          return false
        const ts = Number(log.ts || 0)
        return ts > watermark
      })
      return hasNewerStateLog ? scheduleSync() : false
    }

    let shouldSync = false
    for (const entry of list) {
      const log = unwrapLog(entry)
      if (!log)
        continue
      const key = logKey(log)
      if (seenKeys.has(key))
        continue
      seenKeys.add(key)
      if (!isRestaurantOverviewSyncLog(log))
        continue
      const ts = Number(log.ts || 0)
      if (watermark > 0 && ts > 0 && ts < watermark)
        continue
      shouldSync = true
    }
    rememberKeys(list)
    return shouldSync ? scheduleSync() : false
  }

  function flushIfPending(): boolean {
    if (disposed || !pendingRetry || timer !== null)
      return false
    return runSync()
  }

  function reset(entries?: readonly RestaurantSyncLogInput[]) {
    clearPendingTimer()
    pendingRetry = false
    seenKeys.clear()
    initialized = false
    if (Array.isArray(entries) && entries.length) {
      initialized = true
      rememberKeys(entries)
    }
  }

  function dispose() {
    disposed = true
    clearPendingTimer()
    pendingRetry = false
    seenKeys.clear()
  }

  return { onLogs, flushIfPending, reset, dispose }
}
