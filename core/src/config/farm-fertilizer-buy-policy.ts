export {};
/**
 * 买肥定时器的配置变化判定。
 *
 * 定时器只在登录后的 startFarmCheckLoop 里注册，普通配置同步走 refreshFarmCheckLoop，
 * 不会重建它。因此配置下发时需要按这些键判断是否重建，避免每次无关同步都重置周期，
 * 也避免「刚打开购买有机肥却要等账号重连或服务重启才生效」。
 */
const FERTILIZER_BUY_TIMER_KEYS = ['fertilizer_buy_organic', 'fertilizer_buy_normal'] as const;

/** 与 isAutomationOn 的 truthy 语义保持一致。 */
function isFertilizerBuyTimerEnabled(automation: any): boolean {
    return FERTILIZER_BUY_TIMER_KEYS.some(key => !!automation?.[key]);
}

/** 只有买肥开关状态变化才需要重建定时器；其它配置变化不动周期。 */
function fertilizerBuyTimerConfigChanged(prev: any, next: any): boolean {
    return FERTILIZER_BUY_TIMER_KEYS.some(key => !!prev?.[key] !== !!next?.[key]);
}

module.exports = {
    FERTILIZER_BUY_TIMER_KEYS,
    isFertilizerBuyTimerEnabled,
    fertilizerBuyTimerConfigChanged,
};
