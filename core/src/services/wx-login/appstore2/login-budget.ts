export {};

/**
 * 应用宝2登录预算：限制同一账号触发完整 OAuth 登录握手的频率。
 *
 * 会话缓存命中时不需要经过这里；只有新建 ticket / ManualAuth 才消耗额度。
 * 状态仅存在当前进程内。
 */

const DEFAULT_LOGIN_BUDGET = 3;
const DEFAULT_LOGIN_WINDOW_MS = 10 * 60_000;
const MAX_TRACKED_ACCOUNTS = 4096;

export interface LoginBudgetResult {
  /** 本次是否允许发起完整握手。 */
  allowed: boolean;
  /** 当前窗口内已用次数；不允许时为已用满的次数。 */
  used: number;
  /** 额度用尽时距离最早一次记录滑出窗口的毫秒数；有余量时为 0。 */
  retryAfterMs: number;
}

function prune(uses: number[], cutoff: number): number[] {
  let drop = 0;
  while (drop < uses.length && uses[drop] <= cutoff) drop += 1;
  return drop ? uses.slice(drop) : uses;
}

function createLoginBudget(limit = DEFAULT_LOGIN_BUDGET, windowMs = DEFAULT_LOGIN_WINDOW_MS) {
  const buckets = new Map<string, number[]>();

  function bucketOf(accountId: string, now: number): number[] {
    const key = String(accountId || '');
    let uses = buckets.get(key);
    if (!uses) {
      // 防止异常账号 ID 无界增长；达到上限时整体清空，重新计数。
      if (buckets.size >= MAX_TRACKED_ACCOUNTS) buckets.clear();
      uses = [];
      buckets.set(key, uses);
    }
    const cutoff = now - windowMs;
    const pruned = prune(uses, cutoff);
    if (pruned !== uses) buckets.set(key, pruned);
    return pruned;
  }

  return {
    limit,
    windowMs,
    /** 检查并占用一次额度。 */
    take(accountId: string, now: number = Date.now()): LoginBudgetResult {
      if (!(limit > 0)) return { allowed: true, used: 0, retryAfterMs: 0 };
      const uses = bucketOf(accountId, now);
      if (uses.length < limit) {
        uses.push(now);
        return { allowed: true, used: uses.length, retryAfterMs: 0 };
      }
      const oldest = uses[0];
      return {
        allowed: false,
        used: uses.length,
        retryAfterMs: Math.max(1, oldest + windowMs - now),
      };
    },
    /** 只读查询，不消耗额度。 */
    peek(accountId: string, now: number = Date.now()): LoginBudgetResult {
      if (!(limit > 0)) return { allowed: true, used: 0, retryAfterMs: 0 };
      const uses = bucketOf(accountId, now);
      const allowed = uses.length < limit;
      return {
        allowed,
        used: uses.length,
        retryAfterMs: allowed ? 0 : Math.max(1, uses[0] + windowMs - now),
      };
    },
    reset(): void {
      buckets.clear();
    },
  };
}

/** 进程级共享表：账号之间额度互相独立。 */
const loginBudget = createLoginBudget();

module.exports = {
  DEFAULT_LOGIN_BUDGET,
  DEFAULT_LOGIN_WINDOW_MS,
  MAX_TRACKED_ACCOUNTS,
  createLoginBudget,
  loginBudget,
};
