export {};

import type { NotificationSettings, NotificationTypes, PushNotificationCandidate } from '../config/notification-types';

const { normalizeNotificationTypes, normalizeNotificationSettings, parseNotificationTimeMinutes } = require('../config/notification-types');
const { getSystemDateKey, getSystemClockMinutes, formatSystemDateTime24 } = require('../utils/utils');
const { TRAVEL_ACTIVITY_BEGIN_SEC, TRAVEL_ACTIVITY_END_SEC } = require('../config/travel-activity-window');

/** 活动下线提醒提前量：结束前 30 分钟。 */
const ACTIVITY_END_ADVANCE_SEC = 30 * 60;

interface AdaptedActivityDefinition {
    key: string;
    title: string;
    ids: string[];
    names: string[];
    fallback?: { startTime: number; endTime: number };
}

/**
 * 已适配活动白名单。
 * 只提醒这里登记、且当前处于有效期内的活动；未适配的活动一律不提醒。
 * 牧场当前没有已适配活动。
 */
const ADAPTED_FARM_ACTIVITIES: readonly AdaptedActivityDefinition[] = [
    {
        key: 'winterwish',
        title: '雪乡围炉',
        ids: ['2026122200', '2026122201', '2026122202', '2026122204', '2026122205'],
        names: ['雪乡围炉'],
    },
    {
        key: 'chuanshu',
        title: '川蜀纪行',
        ids: ['2026122500', '2026122501'],
        names: ['川蜀纪行'],
        fallback: { startTime: TRAVEL_ACTIVITY_BEGIN_SEC, endTime: TRAVEL_ACTIVITY_END_SEC },
    },
];

interface AdaptedActivityWindow {
    key: string;
    title: string;
    startTime: number;
    endTime: number;
}

function buildDailyReportCandidate(options: {
    notificationTypes?: Partial<NotificationTypes> | null;
    notificationSettings?: Partial<NotificationSettings> | null;
    stats?: any;
    nowMs?: number;
}): PushNotificationCandidate | null {
    const types = normalizeNotificationTypes(options.notificationTypes);
    if (!types.dailyReport) return null;
    const settings = normalizeNotificationSettings(options.notificationSettings);
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const reportMinutes = parseNotificationTimeMinutes(settings.dailyReportTime);
    if (getSystemClockMinutes(nowMs) < reportMinutes) return null;
    const day = getSystemDateKey(nowMs);
    const stats = options.stats || {};
    const farm = stats.operations || {};
    const ranch = stats.ranchOperations || {};
    const lines: string[] = [];
    lines.push(`农场：收获 ${farm.harvest || 0}、种植 ${farm.plant || 0}、偷取 ${farm.steal || 0}、帮忙 ${farm.helpFarming || 0}。`);
    if (settings.dailyReportIncludeRanch) {
        lines.push(`牧场：收获 ${ranch.harvest || 0}、生产 ${ranch.produce || 0}、偷取 ${ranch.steal || 0}、帮忙 ${ranch.helpFarming || 0}。`);
    }
    if (settings.dailyReportIncludeRestaurant) {
        lines.push(`餐厅：新增经验 ${stats.sessionRestaurantExpGained || 0}，美食金币净变动 ${stats.sessionRestaurantCoinGained || 0}，厨神券净变动 ${stats.sessionRestaurantCouponGained || 0}。`);
    }
    lines.push(`本次运行新增经验 ${stats.sessionExpGained || 0}，金币净变动 ${stats.sessionGoldGained || 0}。`);
    return {
        type: 'dailyReport',
        dedupeKey: `daily-report:${day}`,
        title: `${day} 运行日报`,
        content: lines.join('\n'),
    };
}

function isActivityReminderDue(endTimeSec: number, startTimeSec: number, settings: Partial<NotificationSettings> | null | undefined, nowMs: number): boolean {
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isFinite(endTimeSec) || endTimeSec <= 0) return false;
    if (startTimeSec > 0 && nowSec < startTimeSec) return false;
    if (nowSec > endTimeSec) return false;
    const normalized = normalizeNotificationSettings(settings);
    const configuredMinutes = parseNotificationTimeMinutes(normalized.activityEndTime);
    const endMs = endTimeSec * 1000;
    const lastDayKey = getSystemDateKey(endMs);
    const nowDayKey = getSystemDateKey(nowMs);
    if (nowDayKey === lastDayKey && getSystemClockMinutes(nowMs) >= configuredMinutes) return true;
    return nowMs >= endMs - ACTIVITY_END_ADVANCE_SEC * 1000;
}

function buildActivityReminderCandidate(activity: AdaptedActivityWindow, options: {
    notificationSettings?: Partial<NotificationSettings> | null;
    nowMs?: number;
}): PushNotificationCandidate | null {
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    if (!isActivityReminderDue(activity.endTime, activity.startTime, options.notificationSettings, nowMs)) return null;
    return {
        type: 'activityEndReminder',
        dedupeKey: `activity-end:${activity.key}:${activity.endTime}`,
        title: '活动即将结束',
        content: `「${activity.title}」将于 ${formatSystemDateTime24(activity.endTime * 1000)} 结束，请及时完成。`,
    };
}

function collectAdaptedFarmActivities(windows: any[], nowMs: number): AdaptedActivityWindow[] {
    const nowSec = Math.floor(nowMs / 1000);
    const result: AdaptedActivityWindow[] = [];
    for (const definition of ADAPTED_FARM_ACTIVITIES) {
        const matches = (Array.isArray(windows) ? windows : []).filter((window: any) => {
            const id = String(window?.id ?? '').trim();
            const name = String(window?.name ?? '');
            return definition.ids.includes(id) || definition.names.some(keyword => name.includes(keyword));
        });
        let startTime = 0;
        let endTime = 0;
        for (const window of matches) {
            const begin = Number(window?.beginTime) || 0;
            const end = Number(window?.endTime) || 0;
            if (end <= 0) continue;
            if (begin > 0 && nowSec < begin) continue;
            if (nowSec > end) continue;
            if (startTime <= 0 || (begin > 0 && begin < startTime)) startTime = begin;
            if (end > endTime) endTime = end;
        }
        if (endTime <= 0 && definition.fallback) {
            const { startTime: begin, endTime: end } = definition.fallback;
            if ((begin <= 0 || nowSec >= begin) && nowSec <= end) {
                startTime = begin;
                endTime = end;
            }
        }
        if (endTime > 0) result.push({ key: definition.key, title: definition.title, startTime, endTime });
    }
    return result;
}

function collectSolarTermActivities(events: any[], nowMs: number): AdaptedActivityWindow[] {
    const nowSec = Math.floor(nowMs / 1000);
    const result: AdaptedActivityWindow[] = [];
    for (const event of Array.isArray(events) ? events : []) {
        const id = Number(event?.id);
        const startTime = Number(event?.startTime) || 0;
        const endTime = Number(event?.endTime) || 0;
        if (!Number.isFinite(id) || id <= 0 || endTime <= 0) continue;
        if (startTime > 0 && nowSec < startTime) continue;
        if (nowSec > endTime) continue;
        const termName = String(event?.name || `节令${id}`);
        result.push({
            key: `solar:${id}`,
            title: `节令小札·${termName}`,
            startTime,
            endTime,
        });
    }
    return result;
}

function collectRestaurantActivities(activities: any, nowMs: number): AdaptedActivityWindow[] {
    const nowSec = Math.floor(nowMs / 1000);
    const result: AdaptedActivityWindow[] = [];
    const list: Array<{ key: string; data: any; fallbackTitle: string }> = [
        { key: 'restaurant-opening', data: activities?.opening, fallbackTitle: '开业大吉' },
        { key: 'restaurant-battlepass', data: activities?.battlePass, fallbackTitle: '爆单计划' },
    ];
    for (const { key, data, fallbackTitle } of list) {
        const startTime = Number(data?.beginSec) || 0;
        const endTime = Number(data?.endSec) || 0;
        if (!data || endTime <= 0) continue;
        if (startTime > 0 && nowSec < startTime) continue;
        if (nowSec > endTime) continue;
        result.push({
            key,
            title: String(data?.title || fallbackTitle),
            startTime,
            endTime,
        });
    }
    return result;
}

module.exports = {
    ACTIVITY_END_ADVANCE_SEC,
    ADAPTED_FARM_ACTIVITIES,
    buildDailyReportCandidate,
    isActivityReminderDue,
    buildActivityReminderCandidate,
    collectAdaptedFarmActivities,
    collectSolarTermActivities,
    collectRestaurantActivities,
};
