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
