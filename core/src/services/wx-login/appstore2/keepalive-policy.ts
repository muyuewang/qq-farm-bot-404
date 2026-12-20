export {};

/**
 * 应用宝2后台预检与掉线重连的纯策略：
 * - 每账号每分钟检查一次；token 剩余寿命 <= 5 分钟时只滚令牌；
 * - 失败按剩余寿命动态退避，每日失败上限 8 次、连续失败 3 次熔断；
 * - 成功只清连续失败与退避，不占失败额度；
 * - 掉线先用保存的 loginBuffer 换 Code，只有明确被拒/未返回 Code 才值得刷新。
 *
 * 这里不访问网络和存储，状态只在当前进程内；旧应用宝不使用本模块。
 */

const { classifyProtocolError, computeRefreshBackoff, REFRESH_BACKOFF_MS, EXPIRED_RETRY_BACKOFF_MS } = require('./recovery-policy');

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const PREFLIGHT_TICK_MS = MINUTE_MS;
const PREFLIGHT_AHEAD_MS = 5 * MINUTE_MS;
const PREFLIGHT_MIN_INTERVAL_MS = MINUTE_MS;
const MAX_DAILY_PREFLIGHT_FAILURES = 8;
const MAX_CONSECUTIVE_PREFLIGHT_FAILURES = 3;
/** 参考实现按 UTC+8 自然日统计预检失败次数。 */
const PREFLIGHT_DAY_OFFSET_MS = 8 * 60 * MINUTE_MS;

export interface PreflightState {
  date: string;
  failuresToday: number;
  failures: number;
  lastAttemptAt: number;
  retryAt: number;
}

export interface PreflightGovernor {
  canAttempt: (accountId: string, now?: number) => boolean;
  recordAttempt: (accountId: string, now?: number) => void;
  recordSuccess: (accountId: string, now?: number) => void;
  recordFailure: (accountId: string, error: unknown, now?: number, remainingMs?: number) => PreflightState;
  snapshot: (accountId: string, now?: number) => PreflightState;
  resetAccount: (accountId: string) => void;
  reset: () => void;
}

function preflightDay(now: number): string {
  return new Date(now + PREFLIGHT_DAY_OFFSET_MS).toISOString().slice(0, 10);
}

function msUntilNextPreflightDay(now: number): number {
  const shifted = now + PREFLIGHT_DAY_OFFSET_MS;
  const next = (Math.floor(shifted / DAY_MS) + 1) * DAY_MS - PREFLIGHT_DAY_OFFSET_MS;
  return Math.max(1_000, next - now);
}

/** 到期时间未知（0/缺失）返回 undefined，区别于已过期的 <= 0。 */
function credentialRemainingMs(credential: { expiresAt?: number } | null | undefined, now: number): number | undefined {
  const expiresAt = Number(credential?.expiresAt) || 0;
  return expiresAt > 0 ? expiresAt - now : undefined;
}

function isPreflightDue(
  credential: { expiresAt?: number } | null | undefined,
  now: number,
  aheadMs: number = PREFLIGHT_AHEAD_MS,
): boolean {
  const remaining = credentialRemainingMs(credential, now);
  return remaining === undefined || remaining <= aheadMs;
}

function createPreflightGovernor(nowFn: () => number = Date.now): PreflightGovernor {
  const states = new Map<string, PreflightState>();

  function keyOf(accountId: unknown): string {
    return String(accountId || '').trim();
  }

  function stateOf(accountId: unknown, at?: number): PreflightState {
    const key = keyOf(accountId);
    const now = Number.isFinite(at) ? Number(at) : nowFn();
    const date = preflightDay(now);
    const existing = states.get(key);
    if (existing && existing.date === date) return existing;
    const fresh: PreflightState = { date, failuresToday: 0, failures: 0, lastAttemptAt: 0, retryAt: 0 };
    states.set(key, fresh);
    return fresh;
  }

  return {
    canAttempt(accountId: string, now: number = nowFn()): boolean {
      const state = stateOf(accountId, now);
      if (state.failuresToday >= MAX_DAILY_PREFLIGHT_FAILURES) return false;
      if (state.failures >= MAX_CONSECUTIVE_PREFLIGHT_FAILURES) return false;
      if (state.retryAt > now) return false;
      return !state.lastAttemptAt || now - state.lastAttemptAt >= PREFLIGHT_MIN_INTERVAL_MS;
    },
    recordAttempt(accountId: string, now: number = nowFn()): void {
      stateOf(accountId, now).lastAttemptAt = now;
    },
    recordSuccess(accountId: string, now: number = nowFn()): void {
      const state = stateOf(accountId, now);
      state.failures = 0;
      state.retryAt = 0;
    },
    recordFailure(accountId: string, error: unknown, now: number = nowFn(), remainingMs?: number): PreflightState {
      const state = stateOf(accountId, now);
      const info = classifyProtocolError(error);
      state.failuresToday += 1;
      state.failures += 1;
      state.lastAttemptAt = now;
      if (info.definitive) {
        state.failures = MAX_CONSECUTIVE_PREFLIGHT_FAILURES;
        state.retryAt = now + EXPIRED_RETRY_BACKOFF_MS;
        return { ...state };
      }
      // 剩余寿命未知的传输错误用默认退避；0/负数表示已过期，使用 15 分钟。
      state.retryAt = now + (remainingMs === undefined
        ? REFRESH_BACKOFF_MS
        : computeRefreshBackoff(remainingMs, info));
      return { ...state };
    },
    snapshot(accountId: string, now: number = nowFn()): PreflightState {
      return { ...stateOf(accountId, now) };
    },
    resetAccount(accountId: string): void {
      states.delete(keyOf(accountId));
    },
    reset(): void {
      states.clear();
    },
  };
}

/**
 * 下一次唤醒延迟：
 * - 正常/成功/未到窗口：60 秒后检查；
 * - 临时失败：至少等动态退避，同时尊重一分钟最小尝试间隔；
 * - 当日失败上限或连续失败熔断：等到下一个 UTC+8 自然日再重置额度。
 */
function nextPreflightDelayMs(state: PreflightState, now: number): number {
  if (
    state.failuresToday >= MAX_DAILY_PREFLIGHT_FAILURES
    || state.failures >= MAX_CONSECUTIVE_PREFLIGHT_FAILURES
  ) {
    return msUntilNextPreflightDay(now);
  }
  const gate = state.lastAttemptAt ? state.lastAttemptAt + PREFLIGHT_MIN_INTERVAL_MS : 0;
  const earliest = Math.max(state.retryAt || 0, gate);
  return earliest > now ? earliest - now : PREFLIGHT_TICK_MS;
}

/**
 * 掉线重连先用 loginBuffer 换 Code。只有明确被拒或服务端未返回 Code 才值得滚一次 token：
 * - -14 应用侧拒绝、-109/42007/40030/42002 吊销、40188 scope 失效均不滚 token；
 * - 网络/超时等临时错误不滚 token；
 * - 仅 ManualAuth/ticket 被拒或未返回 Code、且仍有 refresh token 才允许刷新。
 */
function shouldRefreshAfterCodeFailure(error: unknown, hasRefreshToken: boolean): boolean {
  if (!hasRefreshToken) return false;
  const info = classifyProtocolError(error);
  if (info.definitive || info.kind === 'application_rejected') return false;
  const message = String((error as any)?.message || error || '');
  return /ManualAuth rejected/i.test(message)
    || /服务端未返回\s*(?:新的?\s*)?[Cc]ode|response field 2 is missing/.test(message);
}

module.exports = {
  PREFLIGHT_TICK_MS,
  PREFLIGHT_AHEAD_MS,
  PREFLIGHT_MIN_INTERVAL_MS,
  MAX_DAILY_PREFLIGHT_FAILURES,
  MAX_CONSECUTIVE_PREFLIGHT_FAILURES,
  PREFLIGHT_DAY_OFFSET_MS,
  preflightDay,
  msUntilNextPreflightDay,
  credentialRemainingMs,
  isPreflightDue,
  createPreflightGovernor,
  nextPreflightDelayMs,
  shouldRefreshAfterCodeFailure,
};
