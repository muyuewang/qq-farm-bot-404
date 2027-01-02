const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-notification-'));
process.env.FARM_DATA_DIR = tempDir;

const {
    DEFAULT_NOTIFICATION_TYPES,
    normalizeNotificationTypes,
    resolveNotificationTypes,
    withNotificationAutomation,
} = require('../dist/config/notification-types');
const { createReloginReminderService } = require('../dist/runtime/relogin-reminder');
const { isPushChannelUnconfigured } = require('../dist/config/push-channels');
const { DEFAULT_OFFLINE_REMINDER } = require('../dist/models/store/shared-state');
const { normalizeOfflineReminder } = require('../dist/models/store/global-config');
const { mountAccountRoutes } = require('../dist/controllers/admin/account-routes');
const { isMysteryShopWatchEnabled } = require('../dist/services/mystery-shop-auto');
const { resetNotificationDedupeCacheForTests } = require('../dist/services/notification-dedupe');

after(() => {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
});

function makeConfig(notificationTypes = {}, overrides = {}) {
    return {
        notificationTypes: { ...DEFAULT_NOTIFICATION_TYPES, ...notificationTypes },
        params: {},
        channel: 'webhook',
        pushFormat: 'text',
        endpoint: 'https://example.test/hook',
        token: '',
        secret: '',
        title: '账号下线提醒',
        msg: '账号下线',
        reloginUrlMode: 'none',
        offlineDeleteSec: 0,
        smtpHost: '',
        smtpPort: 465,
        smtpUser: '',
        smtpPass: '',
        senderName: '',
        recipientEmail: '',
        emailContent: '',
        ...overrides,
    };
}

function createService(configRef, sent, logs = []) {
    const store = {
        getOfflineReminder: () => configRef.current,
    };
    const log = (tag, msg, extra) => logs.push({ tag, msg, extra });
    const sendPushooMessage = async (payload) => {
        sent.push(payload);
        return { ok: true, code: 'ok', msg: 'ok' };
    };
    return createReloginReminderService({ store, sendPushooMessage, log, sendIntervalMs: 0, sendJitterMs: 0 });
}

test('通知类型默认只有下线通知开启，其余新增提醒默认关闭', () => {
    const defaults = normalizeNotificationTypes();
    assert.deepEqual(defaults, {
        offline: true,
        dailyReport: false,
        activityEndReminder: false,
        mysteryArrival: false,
        mysteryPurchase: false,
        rareShopPurchase: false,
        restaurant_staff_hired: false,
        restaurant_staff_blocked: false,
    });
    assert.equal(normalizeNotificationTypes({ offline: false, mysteryArrival: true }).offline, false);
    assert.equal(normalizeNotificationTypes({ mysteryArrival: true }).mysteryArrival, true);
});

test('旧账号通知开关迁移到全局开关，已有通知类型时不覆盖', () => {
    const migrated = resolveNotificationTypes(undefined, {
        mysteryArrival: true,
        mysteryPurchase: false,
        rareShopPurchase: true,
    });
    assert.equal(migrated.offline, true);
    assert.equal(migrated.mysteryArrival, true);
    assert.equal(migrated.mysteryPurchase, false);
    assert.equal(migrated.rareShopPurchase, true);
    const existing = resolveNotificationTypes({ offline: false, mysteryPurchase: true }, { mysteryArrival: true });
    assert.equal(existing.offline, false);
    assert.equal(existing.mysteryPurchase, true);
    assert.equal(existing.mysteryArrival, false);
});

test('全局开关对推送类型进行过滤，未启用的候选不会发送', async () => {
    const configRef = { current: makeConfig() };
    const sent = [];
    const service = createService(configRef, sent);
    await service.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.equal(sent.length, 0);

    configRef.current = makeConfig({ mysteryArrival: true });
    await service.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '神秘商人到货 测试账号');
    assert.equal(sent[0].content, '到货内容');
});

test('下线通知标题与内容留空时使用默认文案', async () => {
    const configRef = { current: makeConfig({}, { title: '', msg: '' }) };
    const sent = [];
    const service = createService(configRef, sent);
    await service.triggerOfflineReminder({
        accountId: 'a1',
        accountName: '测试账号',
        reason: 'kickout:被顶下线',
        detail: '第一行\n第二行\n第三行\n最后一行',
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '测试账号已下线');
    assert.match(sent[0].content, /下线时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    assert.match(sent[0].content, /下线原因：被踢下线：第二行/);
    assert.match(sent[0].content, /最后一行/);
    assert.doesNotMatch(sent[0].content, /第一行/);
});

test('商人购买与到货候选按各自开关挑选，未知类型不发送', async () => {
    const configRef = { current: makeConfig({ mysteryArrival: true }) };
    const sent = [];
    const service = createService(configRef, sent);
    await service.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [
            { type: 'mysteryPurchase', title: '神秘商人已自动购买', content: '购买内容' },
            { type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' },
        ],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '神秘商人到货 测试账号');
    await service.sendConfiguredPush({
        accountId: 'a1',
        candidates: [{ type: 'notARealType', title: '未知', content: '内容' }],
    });
    assert.equal(sent.length, 1);
});

test('下线通知开关只控制推送，离线删除配置仍可读取', async () => {
    const configRef = { current: makeConfig({ offline: false }, { offlineDeleteSec: 120 }) };
    const sent = [];
    const logs = [];
    const service = createService(configRef, sent, logs);
    assert.equal(service.getOfflineAutoDeleteMs(), 120000);
    await service.triggerOfflineReminder({ accountId: 'a1', accountName: '测试账号', reason: 'disconnect' });
    assert.equal(sent.length, 0);

    configRef.current = makeConfig({ offline: true }, { offlineDeleteSec: 120 });
    await service.triggerOfflineReminder({ accountId: 'a1', accountName: '测试账号', reason: 'disconnect' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '账号下线提醒 测试账号');
});

test('带 dedupeKey 的通知跨实例只发送一次，不同账号互不影响', async () => {
    resetNotificationDedupeCacheForTests();
    const configRef = { current: makeConfig({ mysteryArrival: true }) };
    const sent = [];
    const service = createService(configRef, sent);
    const candidates = [{ type: 'mysteryArrival', dedupeKey: 'test:2026-12-31', title: '测试提醒', content: '测试内容' }];
    await service.sendConfiguredPush({ accountId: 'a1', accountName: '账号一', candidates });
    await service.sendConfiguredPush({ accountId: 'a1', accountName: '账号一', candidates });
    assert.equal(sent.length, 1);

    resetNotificationDedupeCacheForTests();
    const secondService = createService(configRef, sent);
    await secondService.sendConfiguredPush({ accountId: 'a1', accountName: '账号一', candidates });
    assert.equal(sent.length, 1, '重启后同账号同 dedupeKey 不应重复发送');
    await secondService.sendConfiguredPush({ accountId: 'a2', accountName: '账号二', candidates });
    assert.equal(sent.length, 2, '另一个账号仍应发送自己的提醒');
});

test('开启商人到货后，即使关闭自动购买也视为需要巡查', () => {
    const automation = withNotificationAutomation({ mystery_shop_auto_buy: false }, { mysteryArrival: true });
    assert.equal(isMysteryShopWatchEnabled(automation), true);
    assert.equal(automation.mystery_shop_arrival_notify, true);
    assert.equal(automation.mystery_shop_purchase_notify, false);
    const disabled = withNotificationAutomation({ mystery_shop_auto_buy: false }, {});
    assert.equal(isMysteryShopWatchEnabled(disabled), false);
});

test('所有提醒共用全局推送格式，配置为 Markdown 时传入发送器', async () => {
    const configRef = { current: makeConfig({ mysteryArrival: true, dailyReport: true }, { pushFormat: 'markdown' }) };
    const sent = [];
    const service = createService(configRef, sent);
    await service.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].format, 'markdown');
});

test('目标格式失败并自动回退纯文本时，日志明确提示', async () => {
    const configRef = { current: makeConfig({ mysteryArrival: true }, { pushFormat: 'html' }) };
    const logs = [];
    const store = { getOfflineReminder: () => configRef.current };
    const service = createReloginReminderService({
        store,
        sendPushooMessage: async () => ({ ok: true, code: 'ok', msg: 'ok', requestedFormat: 'html', usedFormat: 'text', fallbackUsed: true }),
        log: (tag, msg, extra) => logs.push({ tag, msg, extra }),
        sendIntervalMs: 0,
        sendJitterMs: 0,
    });
    await service.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.ok(logs.some(item => /回退纯文本/.test(item.msg)));
});

test('默认下线提醒渠道为 none 且 normalizeOfflineReminder 保留 none', () => {
    assert.equal(DEFAULT_OFFLINE_REMINDER.channel, 'none');
    assert.equal(isPushChannelUnconfigured(DEFAULT_OFFLINE_REMINDER), true);
    assert.equal(normalizeOfflineReminder({ channel: 'none' }).channel, 'none');
    assert.equal(normalizeOfflineReminder({ channel: '', endpoint: '' }).channel, 'none');
    assert.equal(normalizeOfflineReminder({ channel: 'webhook', endpoint: '' }).channel, 'webhook');
});

test('旧版未填写凭据的 webhook 配置视为未配置：静默跳过、不报错误且不消耗 dedupeKey', async () => {
    resetNotificationDedupeCacheForTests();
    const configRef = {
        current: makeConfig({ offline: true, mysteryArrival: true }, { channel: 'webhook', endpoint: '' }),
    };
    const sent = [];
    const logs = [];
    const service = createService(configRef, sent, logs);
    const candidates = [{ type: 'mysteryArrival', dedupeKey: 'unconfigured:2026-12-31', title: '神秘商人到货', content: '到货内容' }];

    await service.triggerOfflineReminder({ accountId: 'a1', accountName: '测试账号', reason: 'disconnect' });
    await service.sendConfiguredPush({ accountId: 'a1', accountName: '测试账号', candidates });

    assert.equal(sent.length, 0);
    assert.equal(logs.filter(item => item.tag === '错误').length, 0);
    assert.equal(logs.filter(item => item.tag === '系统' && /未配置推送渠道/.test(item.msg)).length, 1);

    // 补齐有效配置后，同 dedupeKey 仍可正常发送，证明未配置跳过未消耗去重键
    configRef.current = makeConfig({ offline: true, mysteryArrival: true }, { channel: 'webhook', endpoint: 'https://example.test/hook' });
    await service.sendConfiguredPush({ accountId: 'a1', accountName: '测试账号', candidates });
    assert.equal(sent.length, 1);
});

test('部分配置或错误配置不算未配置，仍记录错误日志', async () => {
    const sent = [];
    const smtpLogs = [];
    const smtpService = createService(
        { current: makeConfig({ mysteryArrival: true }, { channel: 'smtp', endpoint: '', smtpHost: 'smtp.qq.com' }) },
        sent,
        smtpLogs,
    );
    await smtpService.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.equal(sent.length, 0);
    assert.ok(smtpLogs.some(item => item.tag === '错误' && /SMTP/.test(item.msg)));

    const meowLogs = [];
    const meowService = createService(
        { current: makeConfig({ mysteryArrival: true }, { channel: 'meowpush', endpoint: '', token: 'bad' }) },
        sent,
        meowLogs,
    );
    await meowService.sendConfiguredPush({
        accountId: 'a1',
        accountName: '测试账号',
        candidates: [{ type: 'mysteryArrival', title: '神秘商人到货', content: '到货内容' }],
    });
    assert.equal(sent.length, 0);
    assert.ok(meowLogs.some(item => item.tag === '错误' && /mp/.test(item.msg)));
});

test('离线提醒接口允许保存 channel: none，但测试推送 channel: none 返回 400', async () => {
    const postHandlers = {};
    const mockApp = {
        get() {},
        delete() {},
        post(route, handler) { postHandlers[route] = handler; },
    };
    mountAccountRoutes(mockApp, { provider: { broadcastConfig() {} } });

    const runPost = async (route, body) => {
        let statusCode = 200;
        let payload = null;
        const res = {
            status(code) { statusCode = code; return this; },
            json(data) { payload = data; return this; },
        };
        await postHandlers[route]({ body }, res);
        return { statusCode, payload };
    };

    const saveRes = await runPost('/api/settings/offline-reminder', { channel: 'none' });
    assert.equal(saveRes.statusCode, 200);
    assert.equal(saveRes.payload?.ok, true);
    assert.equal(saveRes.payload?.data?.channel, 'none');

    const testRes = await runPost('/api/settings/offline-reminder/test', { channel: 'none' });
    assert.equal(testRes.statusCode, 400);
    assert.equal(testRes.payload?.ok, false);
    assert.match(String(testRes.payload?.error || ''), /推送渠道/);
});

test('推送提醒配置、分发、Worker 与文档接线保持一致', () => {
    const root = path.resolve(__dirname, '../..');
    const readSource = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
    const files = [
        'core/src/config/notification-types.ts',
        'core/src/config/push-channels.ts',
        'core/src/services/push-extra.ts',
        'core/src/services/push.ts',
        'core/src/services/notification-dedupe.ts',
        'core/src/runtime/relogin-reminder.ts',
        'core/src/runtime/runtime-state.ts',
        'core/src/runtime/worker-manager.ts',
        'core/src/controllers/admin/account-routes.ts',
        'core/src/models/store/global-config.ts',
        'core/src/models/store/shared-state.ts',
        'core/src/core/worker.ts',
        'core/src/services/mystery-shop-auto.ts',
        'core/src/types/config.ts',
        'README.md',
        'docs/CHANGELOG.md',
        'docs/updater.md',
        'docs/wechat-connection.md',
    ];
    for (const file of files) assert.ok(readSource(file).length > 0, file);
    const reminder = readSource('core/src/runtime/relogin-reminder.ts');
    assert.match(reminder, /normalizeNotificationTypes/);
    assert.match(reminder, /claimNotificationDedupeKey/);
    assert.match(reminder, /candidates: \[\{ type: 'offline'/);
    const worker = readSource('core/src/core/worker.ts');
    assert.match(worker, /buildDailyReportCandidate/);
    assert.match(worker, /runRoutineNoticeCheck/);
    assert.match(worker, /global: true/);
    assert.match(worker, /withNotificationAutomation/);
    assert.match(worker, /type: 'rareShopPurchase'/);
    const route = readSource('core/src/controllers/admin/account-routes.ts');
    assert.match(route, /broadcastConfig\?\.\(''\)/);
    const snapshot = readSource('core/src/runtime/runtime-state.ts');
    assert.match(snapshot, /notificationTypes: offlineReminder\?\.notificationTypes/);
    assert.match(snapshot, /notificationSettings: offlineReminder\?\.notificationSettings/);
    assert.match(readSource('README.md'), /通知提醒/);
    assert.match(readSource('docs/CHANGELOG.md'), /通知提醒/);
    const pushChannels = readSource('core/src/config/push-channels.ts');
    assert.match(pushChannels, /validatePushChannelConfig/);
    assert.match(pushChannels, /gotify/);
    assert.match(pushChannels, /PUSH_CHANNEL_FORMATS/);
    assert.match(pushChannels, /normalizePushFormat/);
    const pushExtra = readSource('core/src/services/push-extra.ts');
    assert.match(pushExtra, /sendGotifyMessage/);
    assert.match(pushExtra, /sendQywxamMessage/);
    assert.match(readSource('core/src/services/push.ts'), /format === 'markdown' \|\| format === 'html'/);
    assert.match(readSource('core/src/services/push.ts'), /fallbackUsed: true/);
    assert.match(readSource('core/src/runtime/relogin-reminder.ts'), /format: channelCfg\.pushFormat/);
    assert.match(readSource('core/src/models/store/global-config.ts'), /normalizePushFormat\(channel, src\.pushFormat\)/);
    assert.match(readSource('core/src/models/store/shared-state.ts'), /pushFormat: 'text'/);
    assert.match(readSource('core/src/types/config.ts'), /pushFormat: PushMessageFormat/);
    assert.match(readSource('core/src/controllers/admin/account-routes.ts'), /normalizePushFormat\(channel, cfg\.pushFormat\)/);
});
