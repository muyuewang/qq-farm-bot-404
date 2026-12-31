/** 餐厅日常自动化的巡查间隔（分钟）。默认沿用上游的 30 分钟：一轮包含好友巡查、偷师等长动作，太密会长期占住场景锁。 */
export const RESTAURANT_CHECK_MINUTES_DEFAULT = 30;
export const RESTAURANT_CHECK_MINUTES_LIMITS = { min: 1, max: 60 } as const;

/** 与上游餐厅数值项一致：非数字回落默认，其余取整后钳到 1–60，不因越界拒绝整份配置。 */
export function normalizeRestaurantCheckMinutes(value: unknown): number {
    if (typeof value === 'boolean') return RESTAURANT_CHECK_MINUTES_DEFAULT;
    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed)) return RESTAURANT_CHECK_MINUTES_DEFAULT;
    return Math.min(RESTAURANT_CHECK_MINUTES_LIMITS.max, Math.max(RESTAURANT_CHECK_MINUTES_LIMITS.min, parsed));
}

// 额度为 0 时不授权相应货币的自动支出。
export const RESTAURANT_LIMITS = {
    restaurant_max_actions: [10, 1, 30],
    restaurant_max_seconds: [20, 5, 90],
    restaurant_restock_threshold: [30, 0, 100],
    restaurant_restock_target: [100, 1, 100],
    restaurant_coin_reserve: [10000, 0, 1000000000],
    restaurant_coin_limit: [5000, 0, 1000000000],
    restaurant_coin_daily: [20000, 0, 1000000000],
    restaurant_voucher_daily: [0, 0, 1000000],
    restaurant_diamond_daily: [0, 0, 1000000],
    restaurant_voucher_reserve: [0, 0, 1000000],
    restaurant_diamond_reserve: [0, 0, 1000000],
};
export const RESTAURANT_DEFAULTS = Object.fromEntries(Object.entries(RESTAURANT_LIMITS).map(([k, v]) => [k, v[0]])) as Record<keyof typeof RESTAURANT_LIMITS, number>;
export function normalizeRestaurantNumber(key: string, value: unknown): number {
    const [fallback, min, max] = RESTAURANT_LIMITS[key as keyof typeof RESTAURANT_LIMITS];
    if (value === undefined) return fallback;
    const n = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
    if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
    if (key.endsWith('_reserve')) return max;
    if (key.endsWith('_daily') || key.endsWith('_limit')) return 0;
    return fallback;
}
