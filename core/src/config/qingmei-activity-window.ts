export {};

/**
 * 琼酿换万金活动窗口（服务端 UTC+8 秒级时间戳）。
 * 2026-12-18 14:00 ~ 2026-12-25 24:00。
 * 自动化排程与配置归一化共用这一份字面量，避免两侧时间漂移。
 */
export const QINGMEI_ACTIVITY_BEGIN_SEC = 1797573600;
export const QINGMEI_ACTIVITY_END_SEC = 1798214399;

/** 当前是否处于活动有效期内。 */
export function isQingMeiActivityActive(nowSec = Date.now() / 1000): boolean {
    return nowSec >= QINGMEI_ACTIVITY_BEGIN_SEC && nowSec <= QINGMEI_ACTIVITY_END_SEC;
}

const QINGMEI_AUTOMATION_SWITCHES = [
    'qingmei_auto_claim_seed',
    'qingmei_auto_brew_sell',
    'qingmei_auto_buy_coupon',
    'qingmei_auto_buy_diamond',
] as const;

/** 活动结束后把该活动的持久化开关全部归一化为关闭，防止历史配置再次拉起定时任务。 */
export function normalizeQingMeiSwitches(automation: Record<string, any>, nowSec = Date.now() / 1000): void {
    if (isQingMeiActivityActive(nowSec)) return;
    for (const key of QINGMEI_AUTOMATION_SWITCHES) {
        if (automation[key] !== undefined) automation[key] = false;
    }
}
