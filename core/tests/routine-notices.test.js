const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
    DEFAULT_NOTIFICATION_SETTINGS,
    DEFAULT_NOTIFICATION_TYPES,
    NOTIFICATION_TYPE_GROUPS,
    normalizeNotificationSettings,
    normalizeNotificationTypes,
} = require('../dist/config/notification-types');
const {
    buildDailyReportCandidate,
    buildActivityReminderCandidate,
    collectAdaptedFarmActivities,
    collectSolarTermActivities,
    collectRestaurantActivities,
} = require('../dist/services/routine-notices');
const { createReloginReminderService } = require('../dist/runtime/relogin-reminder');
const fs = require('node:fs');
const path = require('node:path');

test('通知调度源码与配置契约存在', () => {
    const root = path.resolve(__dirname, '../..');
    for (const file of ['core/src/services/routine-notices.ts', 'core/src/config/notification-types.ts']) {
        assert.ok(fs.readFileSync(path.join(root, file), 'utf8').length > 0, file);
    }
});

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
function shanghaiMs(year, month, day, hour, minute = 0) {
    return Date.UTC(year, month - 1, day, hour, minute) - SHANGHAI_OFFSET_MS;
}

test('通知默认值与分组：全局、农场、牧场、餐厅', () => {
    assert.deepEqual(DEFAULT_NOTIFICATION_TYPES, {
        offline: true,
        dailyReport: false,
        activityEndReminder: false,
        mysteryArrival: false,
        mysteryPurchase: false,
        rareShopPurchase: false,
        restaurant_staff_hired: false,
        restaurant_staff_blocked: false,
    });
    assert.deepEqual(DEFAULT_NOTIFICATION_SETTINGS, {
        dailyReportTime: '20:00',
        activityEndTime: '20:00',
        dailyReportIncludeRanch: true,
        dailyReportIncludeRestaurant: true,
    });
    assert.deepEqual(NOTIFICATION_TYPE_GROUPS.global, ['dailyReport', 'activityEndReminder']);
    assert.deepEqual(NOTIFICATION_TYPE_GROUPS.farm, ['mysteryArrival', 'mysteryPurchase', 'rareShopPurchase']);
    assert.deepEqual(NOTIFICATION_TYPE_GROUPS.ranch, []);
    assert.deepEqual(NOTIFICATION_TYPE_GROUPS.restaurant, ['restaurant_staff_hired', 'restaurant_staff_blocked']);
    assert.equal(normalizeNotificationTypes({ dailyReport: true }).dailyReport, true);
    assert.equal(normalizeNotificationTypes({}).dailyReport, false);
});

test('通知时间支持手动填写与边界归一化', () => {
    assert.equal(normalizeNotificationSettings({ dailyReportTime: '22:23' }).dailyReportTime, '22:23');
    assert.equal(normalizeNotificationSettings({ dailyReportTime: '7:5' }).dailyReportTime, '07:05');
    assert.equal(normalizeNotificationSettings({ dailyReportTime: '24:00' }).dailyReportTime, '20:00');
    assert.equal(normalizeNotificationSettings({ activityEndTime: '12:60' }).activityEndTime, '20:00');
    assert.equal(normalizeNotificationSettings({ dailyReportIncludeRanch: false }).dailyReportIncludeRanch, false);
    assert.equal(normalizeNotificationSettings({}).dailyReportIncludeRestaurant, true);
});

test('运行日报按设定时间触发，并可按开关包含牧场/餐厅', () => {
    const stats = {
        operations: { harvest: 5, plant: 3, steal: 2, helpFarming: 1 },
        ranchOperations: { harvest: 4, produce: 2, steal: 1, helpFarming: 3 },
        sessionExpGained: 10,
        sessionGoldGained: 20,
        sessionRestaurantExpGained: 30,
        sessionRestaurantCoinGained: 40,
        sessionRestaurantCouponGained: 50,
    };
    const before = buildDailyReportCandidate({
        notificationTypes: { dailyReport: true },
        notificationSettings: { dailyReportTime: '20:00', dailyReportIncludeRanch: true, dailyReportIncludeRestaurant: true },
        stats,
        nowMs: shanghaiMs(2027, 6, 1, 19, 59),
    });
    assert.equal(before, null);
    const full = buildDailyReportCandidate({
        notificationTypes: { dailyReport: true },
        notificationSettings: { dailyReportTime: '20:00', dailyReportIncludeRanch: true, dailyReportIncludeRestaurant: true },
        stats,
        nowMs: shanghaiMs(2027, 6, 1, 20, 0),
    });
    assert.ok(full);
    assert.equal(full.type, 'dailyReport');
    assert.equal(full.dedupeKey, 'daily-report:2027-06-01');
    assert.match(full.content, /农场：收获 5、种植 3、偷取 2、帮忙 1/);
    assert.match(full.content, /牧场：收获 4、生产 2、偷取 1、帮忙 3/);
    assert.match(full.content, /餐厅：新增经验 30，美食金币净变动 40，厨神券净变动 50/);
    assert.match(full.content, /本次运行新增经验 10，金币净变动 20/);
    const minimal = buildDailyReportCandidate({
        notificationTypes: { dailyReport: true },
        notificationSettings: { dailyReportTime: '20:00', dailyReportIncludeRanch: false, dailyReportIncludeRestaurant: false },
        stats,
        nowMs: shanghaiMs(2027, 6, 1, 21, 0),
    });
    assert.ok(minimal);
    assert.doesNotMatch(minimal.content, /牧场：/);
    assert.doesNotMatch(minimal.content, /餐厅：/);
    const disabled = buildDailyReportCandidate({
        notificationTypes: { dailyReport: false },
        stats,
        nowMs: shanghaiMs(2027, 6, 1, 21, 0),
    });
    assert.equal(disabled, null);
});

test('活动下线提醒：最后一天设定时间或结束前30分钟取更早，且仅在活动进行中', () => {
    const endTime = Math.floor(shanghaiMs(2027, 6, 2, 23, 59) / 1000);
    const startTime = Math.floor(shanghaiMs(2027, 5, 20, 10, 0) / 1000);
    const activity = { key: 'winterwish', title: '雪乡围炉', startTime, endTime };
    const at = (ms) => buildActivityReminderCandidate(activity, { notificationSettings: { activityEndTime: '20:00' }, nowMs: ms });
    assert.equal(at(shanghaiMs(2027, 6, 1, 20, 0)), null, '非最后一天不提醒');
    assert.equal(at(shanghaiMs(2027, 6, 2, 19, 59)), null, '最后一天设定时间前不提醒');
    const due = at(shanghaiMs(2027, 6, 2, 20, 0));
    assert.ok(due);
    assert.equal(due.type, 'activityEndReminder');
    assert.equal(due.dedupeKey, `activity-end:winterwish:${endTime}`);
    assert.match(due.content, /雪乡围炉/);

    const earlyEnd = Math.floor(shanghaiMs(2027, 6, 2, 18, 0) / 1000);
    const early = { ...activity, endTime: earlyEnd };
    assert.equal(
        buildActivityReminderCandidate(early, { notificationSettings: { activityEndTime: '20:00' }, nowMs: shanghaiMs(2027, 6, 2, 17, 29) }),
        null,
    );
    assert.ok(buildActivityReminderCandidate(early, { notificationSettings: { activityEndTime: '20:00' }, nowMs: shanghaiMs(2027, 6, 2, 17, 30) }));

    const morning = { ...activity, endTime: Math.floor(shanghaiMs(2027, 6, 2, 12, 0) / 1000) };
    const dueMorning = buildActivityReminderCandidate(morning, { notificationSettings: { activityEndTime: '10:00' }, nowMs: shanghaiMs(2027, 6, 2, 10, 0) });
    assert.ok(dueMorning, '设定时间早于结束前30分钟时按设定时间提醒');
    assert.equal(buildActivityReminderCandidate(morning, { notificationSettings: { activityEndTime: '10:00' }, nowMs: shanghaiMs(2027, 6, 2, 9, 59) }), null);
    assert.equal(buildActivityReminderCandidate(activity, { notificationSettings: { activityEndTime: '10:00' }, nowMs: shanghaiMs(2027, 5, 19, 23, 0) }), null, '未开始不提醒');
    assert.equal(buildActivityReminderCandidate(activity, { notificationSettings: { activityEndTime: '10:00' }, nowMs: shanghaiMs(2027, 6, 3, 0, 1) }), null, '已结束不提醒');
});

test('仅收集已适配的农场/节令/餐厅活动窗口', () => {
    const nowMs = shanghaiMs(2027, 1, 1, 12, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const farm = collectAdaptedFarmActivities([
        { id: '2026122200', name: '雪乡围炉', beginTime: nowSec - 3600, endTime: nowSec + 3600 },
        { id: '2026122501', name: '川蜀纪行', beginTime: nowSec - 3600, endTime: nowSec + 7200 },
        { id: '999999', name: '未适配活动', beginTime: nowSec - 3600, endTime: nowSec + 3600 },
        { id: '2026122200', name: '雪乡围炉', beginTime: nowSec - 7200, endTime: nowSec - 1 },
    ], nowMs);
    assert.deepEqual(farm.map(item => item.key).sort(), ['chuanshu', 'winterwish']);
    const solar = collectSolarTermActivities([
        { id: 401, name: '冬至', startTime: nowSec - 60, endTime: nowSec + 600 },
        { id: 402, name: '小寒', startTime: nowSec + 1000, endTime: nowSec + 2000 },
    ], nowMs);
    assert.equal(solar.length, 1);
    assert.equal(solar[0].title, '节令小札·冬至');
    const restaurant = collectRestaurantActivities({
        opening: { title: '开业大吉', beginSec: nowSec - 10, endSec: nowSec + 10 },
        battlePass: { title: '爆单计划', beginSec: nowSec + 100, endSec: nowSec + 200 },
    }, nowMs);
    assert.deepEqual(restaurant.map(item => item.key), ['restaurant-opening']);
});

test('所有通知串行排队并保持最小发送间隔，禁用类型不发送', async () => {
    const sentAt = [];
    const store = {
        getOfflineReminder: () => ({
            notificationTypes: { ...DEFAULT_NOTIFICATION_TYPES, mysteryArrival: true, rareShopPurchase: true },
            channel: 'webhook',
            endpoint: 'https://example.test/hook',
            params: {},
        }),
    };
    const service = createReloginReminderService({
        store,
        sendPushooMessage: async (payload) => {
            sentAt.push({ at: Date.now(), title: payload.title });
            return { ok: true };
        },
        log: () => {},
        sendIntervalMs: 50,
        sendJitterMs: 0,
    });
    const fire = (candidate, i) => service.sendConfiguredPush({
        accountId: `a${i}`,
        accountName: `账号${i}`,
        candidates: [candidate],
    });
    await Promise.all([
        fire({ type: 'mysteryArrival', title: '商人到货一', content: '内容' }, 1),
        fire({ type: 'mysteryArrival', title: '商人到货二', content: '内容' }, 2),
        fire({ type: 'rareShopPurchase', title: '稀有购买', content: '内容' }, 3),
        fire({ type: 'dailyReport', title: '未启用的日报', content: '内容' }, 4),
    ]);
    assert.equal(sentAt.length, 3);
    assert.ok(sentAt[1].at - sentAt[0].at >= 40, '第二条应在最小间隔后发送');
    assert.ok(sentAt[2].at - sentAt[1].at >= 40, '第三条应在最小间隔后发送');
    assert.ok(!sentAt.some(item => item.title.includes('未启用')));
});
