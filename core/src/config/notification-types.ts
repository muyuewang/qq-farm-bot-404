export {};
/**
 * 通知类型开关：全部为全局开关，对当前实例内所有账号生效。
 * 只有下线通知默认开启，其余新增提醒默认关闭，避免升级后突然收到推送。
 */

export interface NotificationTypes {
    offline: boolean;
    dailyReport: boolean;
    activityEndReminder: boolean;
    mysteryArrival: boolean;
    mysteryPurchase: boolean;
    rareShopPurchase: boolean;
    restaurant_staff_hired: boolean;
    restaurant_staff_blocked: boolean;
}

export interface NotificationSettings {
    /** 运行日报发送时间 HH:mm（系统时区）。 */
    dailyReportTime: string;
    /** 活动下线提醒在活动最后一天的触发时间 HH:mm（系统时区）。 */
    activityEndTime: string;
    /** 运行日报是否包含牧场数据。 */
    dailyReportIncludeRanch: boolean;
    /** 运行日报是否包含餐厅数据。 */
    dailyReportIncludeRestaurant: boolean;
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
    dailyReport: false,
    activityEndReminder: false,
    mysteryArrival: false,
    mysteryPurchase: false,
    rareShopPurchase: false,
    restaurant_staff_hired: false,
    restaurant_staff_blocked: false,
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
    dailyReportTime: '20:00',
    activityEndTime: '20:00',
    dailyReportIncludeRanch: true,
    dailyReportIncludeRestaurant: true,
};

/** 通知提醒页四个分组；后端只负责默认值/过滤，分组元数据供测试与后续扩展对齐。 */
export const NOTIFICATION_TYPE_GROUPS = {
    global: ['dailyReport', 'activityEndReminder'],
    farm: ['mysteryArrival', 'mysteryPurchase', 'rareShopPurchase'],
    ranch: [],
    restaurant: ['restaurant_staff_hired', 'restaurant_staff_blocked'],
} as const;

export function normalizeNotificationTypes(input?: Partial<NotificationTypes> | null): NotificationTypes {
    const src: Record<string, any> = (input && typeof input === 'object') ? input as Record<string, any> : {};
    return {
        offline: src.offline !== false,
        dailyReport: src.dailyReport === true,
        activityEndReminder: src.activityEndReminder === true,
        mysteryArrival: src.mysteryArrival === true,
        mysteryPurchase: src.mysteryPurchase === true,
        rareShopPurchase: src.rareShopPurchase === true,
        restaurant_staff_hired: src.restaurant_staff_hired === true,
        restaurant_staff_blocked: src.restaurant_staff_blocked === true,
    };
}

export function normalizeNotificationTime(value: unknown, fallback: string): string {
    const text = String(value ?? '').trim();
    const match = /^(\d{1,2}):(\d{1,2})$/.exec(text);
    if (!match) return fallback;
    const hour = Number.parseInt(match[1], 10);
    const minute = Number.parseInt(match[2], 10);
    if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return fallback;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseNotificationTimeMinutes(value: unknown, fallbackMinutes: number = 20 * 60): number {
    const normalized = normalizeNotificationTime(value, '');
    if (!normalized) return fallbackMinutes;
    const [hour, minute] = normalized.split(':').map(part => Number.parseInt(part, 10));
    return hour * 60 + minute;
}

export function normalizeNotificationSettings(input?: Partial<NotificationSettings> | null): NotificationSettings {
    const src: Record<string, any> = (input && typeof input === 'object') ? input as Record<string, any> : {};
    return {
        dailyReportTime: normalizeNotificationTime(src.dailyReportTime, DEFAULT_NOTIFICATION_SETTINGS.dailyReportTime),
        activityEndTime: normalizeNotificationTime(src.activityEndTime, DEFAULT_NOTIFICATION_SETTINGS.activityEndTime),
        dailyReportIncludeRanch: src.dailyReportIncludeRanch !== false,
        dailyReportIncludeRestaurant: src.dailyReportIncludeRestaurant !== false,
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
    DEFAULT_NOTIFICATION_SETTINGS,
    NOTIFICATION_TYPE_GROUPS,
    normalizeNotificationTypes,
    normalizeNotificationSettings,
    normalizeNotificationTime,
    parseNotificationTimeMinutes,
    resolveNotificationTypes,
    isNotificationTypeEnabled,
    withNotificationAutomation,
};
