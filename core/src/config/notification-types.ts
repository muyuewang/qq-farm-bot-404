export {};
/**
 * 通知类型开关：全部为全局开关，对当前实例内所有账号生效。
 * 只有下线通知默认开启，其余新增提醒默认关闭，避免升级后突然收到推送。
 */

export interface NotificationTypes {
    offline: boolean;
    mysteryArrival: boolean;
    mysteryPurchase: boolean;
    rareShopPurchase: boolean;
}

export type PushNotificationType = keyof NotificationTypes;

export interface PushNotificationCandidate {
    type?: PushNotificationType;
    dedupeKey?: string;
    title?: string;
    content?: string;
}

export const DEFAULT_NOTIFICATION_TYPES: NotificationTypes = {
    offline: true,
    mysteryArrival: false,
    mysteryPurchase: false,
    rareShopPurchase: false,
};

export function normalizeNotificationTypes(input?: Partial<NotificationTypes> | null): NotificationTypes {
    const src: Record<string, any> = (input && typeof input === 'object') ? input as Record<string, any> : {};
    return {
        offline: src.offline !== false,
        mysteryArrival: src.mysteryArrival === true,
        mysteryPurchase: src.mysteryPurchase === true,
        rareShopPurchase: src.rareShopPurchase === true,
    };
}

export interface LegacyNotificationFlags {
    mysteryArrival?: boolean;
    mysteryPurchase?: boolean;
    rareShopPurchase?: boolean;
}

/** 旧配置没有 notificationTypes 时，用账号级旧字段决定对应全局开关，避免原已开启的提醒静默失效。 */
export function resolveNotificationTypes(
    input: Partial<NotificationTypes> | null | undefined,
    legacy: LegacyNotificationFlags = {},
): NotificationTypes {
    if (input && typeof input === 'object') return normalizeNotificationTypes(input);
    return normalizeNotificationTypes({
        offline: true,
        mysteryArrival: legacy.mysteryArrival === true,
        mysteryPurchase: legacy.mysteryPurchase === true,
        rareShopPurchase: legacy.rareShopPurchase === true,
    });
}

export function isNotificationTypeEnabled(types: NotificationTypes, type: PushNotificationType | undefined): boolean {
    return !type || types[type] === true;
}

/** 把全局通知类型覆盖到账号自动化快照上，供 Worker 判断商人巡查与提醒是否需要执行。 */
export function withNotificationAutomation(
    automation: any = {},
    input?: Partial<NotificationTypes> | null,
): any {
    const types = normalizeNotificationTypes(input);
    return {
        ...(automation || {}),
        mystery_shop_arrival_notify: types.mysteryArrival,
        mystery_shop_purchase_notify: types.mysteryPurchase,
        rare_shop_purchase_notify: types.rareShopPurchase,
    };
}

module.exports = {
    DEFAULT_NOTIFICATION_TYPES,
    normalizeNotificationTypes,
    resolveNotificationTypes,
    isNotificationTypeEnabled,
    withNotificationAutomation,
};
