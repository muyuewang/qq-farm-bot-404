export interface CountdownSlotState {
  /** 服务端周期标识（通常是 nextRunAt 毫秒时间戳）；旧版后端缺省时为 null。 */
  cycleKey: number | null
  /** 基于单调时钟 (performance.now()) 的本轮截止时刻（毫秒）。 */
  deadlineMonoMs: number
  /** 本轮总时长（毫秒），用于圆环分母，至少 1000ms。 */
  totalMs: number
  /** 当前剩余毫秒数。 */
  remainMs: number
  /** 当前展示用整数剩余秒数。 */
  remainSec: number
  /** 当前展示用整数总秒数。 */
  totalSec: number
  /** 是否已接收过至少一次有效同步。 */
  initialized: boolean
}

export interface CountdownSyncInput {
  remainSec: number
  remainMs?: number | null
  totalSec?: number | null
  totalMs?: number | null
  cycleKey?: number | null
  disabled?: boolean
}

export interface UptimeAnchorState {
  baseSec: number
  syncedAtMonoMs: number | null
}

/** 同周期状态推送允许吸收的轻微网络/取整正偏移（毫秒），避免圆环和秒数倒退回跳。 */
const SAME_CYCLE_FORWARD_JITTER_MS = 2500
/** 同周期服务端明显提前时允许向下校准的阈值（毫秒）。 */
const SAME_CYCLE_BACKWARD_SNAP_MS = 1200
/** 兼容旧版无 cycleKey 后端时，判定为「换周期或改间隔」的最小跳变幅度（毫秒）。 */
const LEGACY_CYCLE_CHANGE_THRESHOLD_MS = 2500

function toPositiveFinite(value: unknown): number | null {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function toNonNegativeFinite(value: unknown): number | null {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : null
}

function toTotalSec(totalMs: number): number {
  return Math.max(1, Math.ceil(Math.max(1000, totalMs) / 1000))
}

function toRemainSec(remainMs: number): number {
  return Math.max(0, Math.ceil(Math.max(0, remainMs) / 1000))
}

export function createCountdownSlot(): CountdownSlotState {
  return {
    cycleKey: null,
    deadlineMonoMs: 0,
    totalMs: 1000,
    remainMs: 0,
    remainSec: 0,
    totalSec: 1,
    initialized: false,
  }
}

export function resetCountdownSlot(state: CountdownSlotState): CountdownSlotState {
  state.cycleKey = null
  state.deadlineMonoMs = 0
  state.totalMs = 1000
  state.remainMs = 0
  state.remainSec = 0
  state.totalSec = 1
  state.initialized = false
  return state
}

/**
 * 将服务端推送的 nextChecks 单项状态同步到本地单调倒计时槽位。
 *
 * 关键约束：
 * 1. 同周期内绝不因为 3s 状态推送的网络/取整误差把 total 重写成当前 remain，避免圆环反复弹回 100%。
 * 2. 修改巡查间隔（变长或变短）或进入新一轮时，服务端 cycleKey / total 变化会立刻切换到新分母。
 * 3. 计时基于单调时钟 (performance.now())，修改系统墙钟时间或浏览器切后台节流都不会导致乱跳。
 */
export function syncCountdownSlot(
  state: CountdownSlotState,
  input: CountdownSyncInput,
  receivedMonoMs: number,
  nowMonoMs: number = receivedMonoMs,
): CountdownSlotState {
  if (input.disabled)
    return resetCountdownSlot(state)

  const anchorMono = Number.isFinite(receivedMonoMs) ? receivedMonoMs : nowMonoMs
  const elapsedSinceReceipt = Math.max(0, nowMonoMs - anchorMono)

  const rawRemainMs = toNonNegativeFinite(input.remainMs)
    ?? (Math.max(0, Number(input.remainSec) || 0) * 1000)
  const effectiveRemainMs = Math.max(0, rawRemainMs - elapsedSinceReceipt)
  const targetDeadlineMonoMs = nowMonoMs + effectiveRemainMs

  const explicitTotalMs = toPositiveFinite(input.totalMs)
    ?? (() => {
      const totalSec = toPositiveFinite(input.totalSec)
      return totalSec !== null ? totalSec * 1000 : null
    })()

  const rawCycleKey = toPositiveFinite(input.cycleKey)
  const incomingCycleKey = rawCycleKey !== null ? Math.trunc(rawCycleKey) : null

  // 服务端明确已进入「检查中」（剩余为 0）：立即归零并等待下一轮。
  if (rawRemainMs <= 0) {
    state.cycleKey = null
    state.deadlineMonoMs = nowMonoMs
    if (explicitTotalMs !== null)
      state.totalMs = Math.max(1000, explicitTotalMs)
    else
      state.totalMs = Math.max(1000, state.totalMs)
    state.totalSec = toTotalSec(state.totalMs)
    state.remainMs = 0
    state.remainSec = 0
    state.initialized = true
    return state
  }

  // 新版后端：带有权威 cycleKey（nextRunAt）与本轮总时长。
  if (incomingCycleKey !== null) {
    const isNewCycle = !state.initialized || state.cycleKey !== incomingCycleKey
    if (isNewCycle) {
      state.cycleKey = incomingCycleKey
      state.deadlineMonoMs = targetDeadlineMonoMs
      state.totalMs = Math.max(1000, explicitTotalMs ?? 0, rawRemainMs)
      state.totalSec = toTotalSec(state.totalMs)
      state.remainMs = effectiveRemainMs
      state.remainSec = toRemainSec(effectiveRemainMs)
      state.initialized = true
      return state
    }

    // 同周期心跳：保持原有分母，除非服务端显式下发了不同的周期总时长。
    if (explicitTotalMs !== null && Math.abs(explicitTotalMs - state.totalMs) >= 1000) {
      state.totalMs = Math.max(1000, explicitTotalMs, rawRemainMs)
      state.totalSec = toTotalSec(state.totalMs)
    }

    const driftMs = targetDeadlineMonoMs - state.deadlineMonoMs
    if (driftMs > SAME_CYCLE_FORWARD_JITTER_MS || driftMs < -SAME_CYCLE_BACKWARD_SNAP_MS)
      state.deadlineMonoMs = targetDeadlineMonoMs

    return tickCountdownSlot(state, nowMonoMs)
  }

  // 兼容旧版后端（无 cycleKey）：只在大跨度跳变或结束重开时切换周期，忽略 1~2s 抖动。
  const currentRemainMs = state.initialized ? Math.max(0, state.deadlineMonoMs - nowMonoMs) : 0
  const explicitTotalChanged = explicitTotalMs !== null && Math.abs(explicitTotalMs - state.totalMs) >= 1000
  const isLegacyNewCycle = !state.initialized
    || (currentRemainMs <= 0 && effectiveRemainMs > 0)
    || effectiveRemainMs > currentRemainMs + LEGACY_CYCLE_CHANGE_THRESHOLD_MS
    || effectiveRemainMs + LEGACY_CYCLE_CHANGE_THRESHOLD_MS < currentRemainMs
    || explicitTotalChanged

  if (isLegacyNewCycle) {
    state.cycleKey = null
    state.deadlineMonoMs = targetDeadlineMonoMs
    state.totalMs = Math.max(1000, explicitTotalMs ?? 0, rawRemainMs)
    state.totalSec = toTotalSec(state.totalMs)
    state.remainMs = effectiveRemainMs
    state.remainSec = toRemainSec(effectiveRemainMs)
    state.initialized = true
    return state
  }

  if (targetDeadlineMonoMs < state.deadlineMonoMs - SAME_CYCLE_BACKWARD_SNAP_MS)
    state.deadlineMonoMs = targetDeadlineMonoMs

  return tickCountdownSlot(state, nowMonoMs)
}

export function tickCountdownSlot(state: CountdownSlotState, nowMonoMs: number): CountdownSlotState {
  if (!state.initialized)
    return state
  const remainMs = Math.max(0, state.deadlineMonoMs - nowMonoMs)
  state.remainMs = remainMs
  state.remainSec = toRemainSec(remainMs)
  return state
}

export function getCountdownProgress(remainSec: number, totalSec: number): number {
  return Math.max(0, Math.min(100, (remainSec / Math.max(1, totalSec)) * 100))
}

export function getCountdownAngleDeg(remainSec: number, totalSec: number): number {
  return Number(((getCountdownProgress(remainSec, totalSec) / 100) * 360).toFixed(2))
}

export function getCountdownRingStyle(remainSec: number, totalSec: number, color: string) {
  const angleDeg = getCountdownAngleDeg(remainSec, totalSec)
  return {
    background: `conic-gradient(${color} 0deg ${angleDeg}deg, color-mix(in srgb, ${color} 14%, transparent) ${angleDeg}deg 360deg)`,
  }
}

/** 关闭态不画进度：一圈中性灰，和「检查中」的彩色环区分开。 */
export function getDisabledRingStyle() {
  return { background: 'conic-gradient(var(--text-3) 0%, var(--surface-3) 0)' }
}

export function createUptimeAnchor(): UptimeAnchorState {
  return {
    baseSec: 0,
    syncedAtMonoMs: null,
  }
}

export function resolveUptimeSec(anchor: UptimeAnchorState, nowMonoMs: number): number {
  if (anchor.syncedAtMonoMs === null)
    return anchor.baseSec
  const elapsedSec = Math.floor(Math.max(0, nowMonoMs - anchor.syncedAtMonoMs) / 1000)
  return anchor.baseSec + elapsedSec
}

export function syncUptimeAnchor(
  anchor: UptimeAnchorState,
  uptimeSec: number,
  connected: boolean,
  receivedMonoMs: number,
  nowMonoMs: number = receivedMonoMs,
): number {
  const normalized = Math.max(0, Math.floor(Number(uptimeSec) || 0))
  if (!connected) {
    anchor.baseSec = normalized
    anchor.syncedAtMonoMs = null
    return normalized
  }

  const anchorMono = Number.isFinite(receivedMonoMs) ? receivedMonoMs : nowMonoMs
  if (anchor.syncedAtMonoMs === null) {
    anchor.baseSec = normalized
    anchor.syncedAtMonoMs = anchorMono
    return resolveUptimeSec(anchor, nowMonoMs)
  }

  const projected = resolveUptimeSec(anchor, nowMonoMs)
  const expectedAtNow = normalized + Math.floor(Math.max(0, nowMonoMs - anchorMono) / 1000)
  if (Math.abs(expectedAtNow - projected) > 2) {
    anchor.baseSec = normalized
    anchor.syncedAtMonoMs = anchorMono
  }
  return resolveUptimeSec(anchor, nowMonoMs)
}
