const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createWxCredentialStore } = require('../dist/services/wx-login/credential-store');
const { createWxKickoutRecoveryService } = require('../dist/runtime/wx-kickout-recovery');
const { WxLoginService } = require('../dist/services/wx-login/service');
const { APPSTORE2_REFRESH_TOKEN_URL } = require('../dist/services/wx-login/appstore2/qr-flow');
const {
    PREFLIGHT_TICK_MS,
    MAX_CONSECUTIVE_PREFLIGHT_FAILURES,
    msUntilNextPreflightDay,
} = require('../dist/services/wx-login/appstore2/keepalive-policy');
const { DEFAULT_WX_KICKOUT_RELOGIN } = require('../dist/services/wx-login/reconnect-config');
const { TARGET_APP_ID } = require('../dist/services/wx-login/constants');

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOST = 'wxd44977328b36e647';
const GUID = '0123456789abcdef0123456789abcdef';

function fakeScheduler(nowRef) {
    const tasks = new Map();
    const unrefCalls = [];
    return {
        tasks,
        unrefCalls,
        setTimeoutTask(name, delay, fn) {
            tasks.set(name, { name, delay, fn, nextRunAt: nowRef.value + delay });
            return { name, unref() { unrefCalls.push(name); } };
        },
        clear(name) {
            return tasks.delete(name);
        },
        has(name) {
            return tasks.has(name);
        },
        getDelay(name) {
            return tasks.get(name)?.delay;
        },
        async run(name) {
            const task = tasks.get(name);
            if (!task) return false;
            try {
                await task.fn();
            } finally {
                if (tasks.get(name) === task) tasks.delete(name);
            }
            return true;
        },
        getSnapshot() {
            return {
                tasks: [...tasks.values()].map(task => ({
                    name: task.name,
                    delayMs: task.delay,
                    nextRunAt: task.nextRunAt,
                })),
            };
        },
    };
}

function makeCredential(overrides = {}) {
    return {
        openid: 'openid-1',
        loginBuffer: 'lb1',
        refreshToken: 'rt1',
        accessToken: 'at1',
        loginType: 'WX',
        expiresAt: NOW + 7200 * MINUTE,
        expiresIn: 7200 * 60,
        observedAt: NOW - 10_000,
        provider: 'appstore2',
        hostAppId: HOST,
        providerData: { guid: GUID },
        ...overrides,
    };
}

function jsonReply(value, status = 200) {
    return {
        status,
        headers: new Headers(),
        arrayBuffer: async () => Buffer.from(JSON.stringify(value)),
    };
}

function createHarness(t, options = {}) {
    const nowRef = { value: NOW };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appstore2-recovery-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const credentialStore = createWxCredentialStore({
        filePath: path.join(dir, 'data', 'wx-credentials.json'),
        now: () => nowRef.value,
    });
    const accounts = [{
        id: '1',
        name: '应用宝2账号',
        code: 'old-code',
        platform: 'wx',
        autoStart: options.autoStart ?? true,
    }];
    const settings = {
        wxKickoutRelogin: {
            ...DEFAULT_WX_KICKOUT_RELOGIN,
            ...(options.settings || {}),
        },
    };
    const logs = [];
    const accountLogs = [];
    const issued = [];
    const tokenRefreshes = [];
    const bufferRefreshes = [];
    const started = [];
    let running = options.running ?? false;
    const scheduler = fakeScheduler(nowRef);
    const store = {
        getAccounts: () => ({ accounts: accounts.map(account => ({ ...account })) }),
        addOrUpdateAccount: patch => {
            const account = accounts.find(item => String(item.id) === String(patch.id));
            if (account) Object.assign(account, patch);
            return { accounts: accounts.map(item => ({ ...item })) };
        },
        getLoginSettings: () => JSON.parse(JSON.stringify(settings)),
    };
    credentialStore.set('1', makeCredential({
        expiresAt: options.expiresAt ?? (NOW + 7200 * MINUTE),
        ...(options.credential || {}),
    }));
    const defaultIssueCode = async (loginBuffer, appId, issueOptions = {}) => {
        issued.push({ loginBuffer, appId, options: issueOptions });
        if (typeof options.issueCodeImpl === 'function') {
            return options.issueCodeImpl(loginBuffer, appId, issueOptions);
        }
        return `new-code-${issued.length}`;
    };
    const defaultTokenRefresh = async (credential, refreshOptions = {}) => {
        tokenRefreshes.push({ refreshToken: credential.refreshToken, accessToken: credential.accessToken });
        if (typeof options.tokenRefreshImpl === 'function') {
            return options.tokenRefreshImpl({ credential, refreshOptions, nowRef, credentialStore });
        }
        const checkpoint = {
            ...credential,
            accessToken: 'at2',
            refreshToken: 'rt2',
            expiresIn: 7200 * 60,
            expiresAt: nowRef.value + 7200 * MINUTE,
            observedAt: nowRef.value,
            rotated: true,
        };
        if (typeof refreshOptions.onCredentialsRefreshed === 'function') {
            await refreshOptions.onCredentialsRefreshed(checkpoint);
        }
        if (typeof refreshOptions.shouldContinue === 'function' && !refreshOptions.shouldContinue()) {
            const error = new Error('微信凭证刷新已取消');
            error.rotatedCredential = checkpoint;
            throw error;
        }
        return checkpoint;
    };
    const defaultLoginBufferRefresh = async (credential, refreshOptions = {}) => {
        bufferRefreshes.push({ refreshToken: credential.refreshToken, accessToken: credential.accessToken });
        if (typeof options.refreshLoginBufferImpl === 'function') {
            return options.refreshLoginBufferImpl({ credential, refreshOptions, nowRef, credentialStore });
        }
        const checkpoint = {
            ...credential,
            accessToken: 'at-buffer',
            refreshToken: 'rt-buffer',
            expiresIn: 7200 * 60,
            expiresAt: nowRef.value + 7200 * MINUTE,
            observedAt: nowRef.value,
            rotated: true,
        };
        if (typeof refreshOptions.onCredentialsRefreshed === 'function') {
            await refreshOptions.onCredentialsRefreshed(checkpoint);
        }
        return { ...checkpoint, loginBuffer: 'lb2' };
    };
    const service = createWxKickoutRecoveryService({
        store,
        credentialStore,
        scheduler,
        now: () => nowRef.value,
        random: () => 0,
        isAccountRunning: () => running,
        startWorker: account => {
            started.push({ ...account });
            return typeof options.startWorkerImpl === 'function' ? options.startWorkerImpl(account) : true;
        },
        issueCode: defaultIssueCode,
        refreshOAuthToken: options.useRealTokenRefresh
            ? (credential, refreshOptions = {}) => new WxLoginService().refreshOAuthToken(credential, refreshOptions)
            : (credential, refreshOptions = {}) => defaultTokenRefresh(credential, refreshOptions),
        refreshLoginBuffer: defaultLoginBufferRefresh,
        log: (tag, msg, extra = {}) => { logs.push({ tag, msg, extra }); },
        addAccountLog: (action, msg, accountId, accountName, extra = {}) => {
            accountLogs.push({ action, msg, accountId, accountName, extra });
        },
    });
    return {
        service,
        scheduler,
        store,
        accounts,
        settings,
        credentialStore,
        nowRef,
        logs,
        accountLogs,
        issued,
        tokenRefreshes,
        bufferRefreshes,
        started,
        setRunning: value => { running = !!value; },
    };
}

test('应用宝2预检：每账号每分钟检查，剩余 5 分钟才只滚 token，不换 buffer/不取 Code/不重启', async t => {
    const h = createHarness(t, { running: true, expiresAt: NOW + 6 * MINUTE });
    assert.equal(h.service.rescheduleAll(), 1);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);
    assert.ok(h.scheduler.unrefCalls.includes('wx_keepalive_1'), '预检定时器必须 unref');

    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 0, '剩余 6 分钟尚未进入 5 分钟续期窗口');
    assert.equal(h.bufferRefreshes.length, 0);
    assert.equal(h.issued.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);

    h.nowRef.value += MINUTE;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1);
    assert.equal(h.tokenRefreshes[0].refreshToken, 'rt1');
    assert.equal(h.tokenRefreshes[0].accessToken, 'at1');
    assert.equal(h.bufferRefreshes.length, 0, '预检绝不能请求 loginBuffer');
    assert.equal(h.issued.length, 0, '预检绝不申请游戏 Code');
    assert.equal(h.started.length, 0, '预检绝不重启 Worker');
    assert.equal(h.accounts[0].code, 'old-code');
    const record = h.credentialStore.get('1');
    assert.equal(record.provider, 'appstore2');
    assert.equal(record.refreshToken, 'rt2');
    assert.equal(record.accessToken, 'at2');
    assert.equal(record.loginBuffer, 'lb1', '只滚 token 保留原登录缓冲');
    assert.equal(record.expiresAt, h.nowRef.value + 7200 * MINUTE);
    assert.equal(record.observedAt, h.nowRef.value);
    assert.equal(record.lastSuccessAt, h.nowRef.value);
    assert.equal(record.fingerprint, h.credentialStore.get('1').fingerprint);
    assert.equal(h.service.getStatus('1').blocked, false);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);
    const success = h.accountLogs.find(entry => entry.action === 'auto_code_preflight');
    assert.ok(success);
    assert.equal(success.extra.provider, 'appstore2');
    assert.match(success.msg, /仅滚动令牌/);
    assert.equal(JSON.stringify(success).includes('rt2'), false, '日志不得记录 token 原文');
    assert.equal(JSON.stringify(success).includes('at2'), false);
});

test('应用宝2恢复协调器与真实 WxLoginService 联动：预检结果确实写入凭据库且不请求 buffer', async t => {
    const originalFetch = globalThis.fetch;
    const fetchCalls = [];
    globalThis.fetch = async (url, init = {}) => {
        const parsed = new URL(String(url));
        fetchCalls.push({ path: parsed.pathname, method: init.method });
        if (String(url) === APPSTORE2_REFRESH_TOKEN_URL) {
            return jsonReply({
                code: 0,
                user_info: { access_token: 'at-real', refresh_token: 'rt-real', expires_in: 3600 },
            });
        }
        throw new Error(`unexpected real network request ${url}`);
    };
    t.after(() => { globalThis.fetch = originalFetch; });

    const h = createHarness(t, {
        running: true,
        autoStart: true,
        expiresAt: NOW + MINUTE,
        useRealTokenRefresh: true,
    });
    assert.equal(h.service.rescheduleAll(), 1);
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].method, 'POST');
    assert.match(fetchCalls[0].path, /pcyyb_refresh_token_auth$/);
    assert.equal(h.issued.length, 0);
    assert.equal(h.started.length, 0);
    const record = h.credentialStore.get('1');
    assert.equal(record.provider, 'appstore2');
    assert.equal(record.refreshToken, 'rt-real');
    assert.equal(record.accessToken, 'at-real');
    assert.equal(record.loginBuffer, 'lb1');
    assert.equal(record.expiresAt, NOW + 3600 * 1000);
    assert.equal(record.observedAt, NOW);
    assert.equal(record.lastSuccessAt, NOW);
    assert.deepEqual(record.providerData, { guid: GUID });
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), true);
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight_failed'), false);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
});

test('应用宝2预检常开：自动连回开关关闭只停连回排程，仍按到期窗口静默滚 token', async t => {
    const h = createHarness(t, {
        running: true,
        autoStart: true,
        settings: { enabled: false },
        expiresAt: NOW + MINUTE,
    });
    assert.equal(h.service.rescheduleAll(), 1);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.service.onTerminalEvent('1', 'kickoff', {}), false);
    assert.equal(h.scheduler.has('relogin_1'), false);
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1);
    assert.equal(h.bufferRefreshes.length, 0);
    assert.equal(h.issued.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.credentialStore.get('1').refreshToken, 'rt2');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
});

test('应用宝2预检：标记为失效/阻断后停止自动重试并提示重新扫码，重新绑定解除', async t => {
    const h = createHarness(t, {
        running: true,
        expiresAt: NOW + 4 * MINUTE,
        tokenRefreshImpl: async () => {
            throw new Error('WeChat refresh_token failed: code=-109 credential response rejected');
        },
    });
    assert.equal(h.service.rescheduleAll(), 1);
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1);
    assert.equal(h.credentialStore.isBlocked('1'), true);
    assert.equal(h.service.getStatus('1').blocked, true);
    assert.equal(h.scheduler.has('wx_keepalive_1'), false, '明确吊销后不再保留预检定时期');
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.started.length, 0);
    const failed = h.accountLogs.find(entry => entry.action === 'auto_code_preflight_failed');
    assert.ok(failed);
    assert.equal(failed.extra.kind, 'refresh_rejected');
    assert.equal(failed.extra.needsRescan, true);
    assert.equal(failed.extra.provider, 'appstore2');
    assert.equal(h.logs.some(entry => entry.tag === '错误' && entry.msg.includes('重新扫码')), true);
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), false);
    assert.equal(h.credentialStore.get('1').refreshToken, 'rt1', '失败回滚前旧值未被误判为轮换成功');

    h.credentialStore.set('1', makeCredential({
        loginBuffer: 'lb-new',
        refreshToken: 'rt-new',
        accessToken: 'at-new',
        expiresAt: h.nowRef.value + 7200 * MINUTE,
        observedAt: h.nowRef.value + 1,
    }));
    const status = h.service.bindCredential('1');
    assert.equal(status.blocked, false);
    assert.equal(status.bound, true);
    assert.equal(status.provider, 'appstore2');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);
});

test('应用宝2预检：动态退避按剩余寿命推进，连续三次失败熔断到 UTC+8 自然日', async t => {
    const h = createHarness(t, {
        running: true,
        expiresAt: NOW + 4 * MINUTE,
        tokenRefreshImpl: async () => {
            throw new Error('socket read timeout');
        },
    });
    assert.equal(h.service.rescheduleAll(), 1);
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), 2 * MINUTE, '剩余 4 分钟退避 2 分钟');
    assert.equal(h.service.getStatus('1').blocked, false);
    let failed = h.accountLogs.filter(entry => entry.action === 'auto_code_preflight_failed').at(-1);
    assert.equal(failed.extra.failures, 1);
    assert.equal(failed.extra.failuresToday, 1);
    assert.equal(failed.extra.kind, 'transient');

    h.nowRef.value += 2 * MINUTE - 1_000;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1, '退避截止前不得提前尝试');
    assert.ok(h.scheduler.getDelay('wx_keepalive_1') <= 1_000);

    h.nowRef.value += 1_000;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 2);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), MINUTE, '剩余 2 分钟时动态退避为 1 分钟');

    h.nowRef.value += MINUTE;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 3);
    failed = h.accountLogs.filter(entry => entry.action === 'auto_code_preflight_failed').at(-1);
    assert.equal(failed.extra.failures, MAX_CONSECUTIVE_PREFLIGHT_FAILURES);
    assert.equal(failed.extra.failuresToday, 3);
    assert.equal(failed.extra.kind, 'transient');
    assert.equal(h.service.getStatus('1').blocked, false, '临时失败不能伪装成凭证吊销');
    assert.equal(
        h.scheduler.getDelay('wx_keepalive_1'),
        msUntilNextPreflightDay(h.nowRef.value),
        '连续失败 3 次后熔断到次日',
    );

    h.nowRef.value += 15 * MINUTE;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 3, '熔断当日不再发续期请求');

    const remaining = h.scheduler.getDelay('wx_keepalive_1');
    h.nowRef.value += remaining;
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 4, '下一个自然日额度重置后恢复预检');
    failed = h.accountLogs.filter(entry => entry.action === 'auto_code_preflight_failed').at(-1);
    assert.equal(failed.extra.failures, 1);
    assert.equal(failed.extra.failuresToday, 1);
});

test('应用宝2预检：token 保存失败或凭据缓存未更新都只记失败，绝不报告续期成功', async t => {
    {
        const h = createHarness(t, { running: true, expiresAt: NOW + 4 * MINUTE });
        const realUpdate = h.credentialStore.update.bind(h.credentialStore);
        h.credentialStore.update = (id, patch) => {
            if (patch && (Object.hasOwn(patch, 'refreshToken') || Object.hasOwn(patch, 'accessToken'))) return null;
            return realUpdate(id, patch);
        };
        assert.equal(h.service.rescheduleAll(), 1);
        await h.scheduler.run('wx_keepalive_1');
        assert.equal(h.tokenRefreshes.length, 1);
        assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), false);
        const failed = h.accountLogs.find(entry => entry.action === 'auto_code_preflight_failed');
        assert.ok(failed);
        assert.match(failed.msg, /保存失败/);
        assert.equal(failed.extra.failures, 1);
        assert.equal(h.credentialStore.get('1').refreshToken, 'rt1');
        assert.equal(h.scheduler.has('wx_keepalive_1'), true);
        assert.equal(h.scheduler.getDelay('wx_keepalive_1'), 2 * MINUTE);
    }
    {
        const h = createHarness(t, { running: true, expiresAt: NOW + 4 * MINUTE });
        h.credentialStore.update = (id, patch) => {
            const current = h.credentialStore.get(id);
            return current ? { ...current, ...patch } : null;
        };
        assert.equal(h.service.rescheduleAll(), 1);
        await h.scheduler.run('wx_keepalive_1');
        assert.equal(h.tokenRefreshes.length, 1);
        assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), false);
        const failed = h.accountLogs.find(entry => entry.action === 'auto_code_preflight_failed');
        assert.ok(failed);
        assert.match(failed.msg, /缓存未更新/);
        assert.equal(failed.extra.failures, 1);
        assert.equal(h.credentialStore.get('1').refreshToken, 'rt1');
        assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    }
});

test('应用宝2掉线重连：沿用 wxKickoutRelogin 延迟与预算，先用 loginBuffer 换 Code，零 OAuth 并启动 Worker', async t => {
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        settings: {
            delayMinutes: 3,
            validUntil: new Date(NOW + 60 * MINUTE).toISOString(),
            dailyLimit: 2,
        },
    });
    assert.equal(h.service.onTerminalEvent('1', 'kickout', { reason: 'ws_kick' }), true);
    assert.equal(h.scheduler.getDelay('relogin_1'), 3 * MINUTE, '使用现有自定义延迟设置而非参考实现独立小时窗口');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.issued.length, 0);
    assert.equal(h.started.length, 0);

    await h.scheduler.run('relogin_1');
    assert.equal(h.issued.length, 1);
    assert.equal(h.issued[0].loginBuffer, 'lb1');
    assert.equal(h.issued[0].appId, TARGET_APP_ID);
    assert.deepEqual(h.issued[0].options, { provider: 'appstore2', accountId: '1' });
    assert.equal(h.tokenRefreshes.length, 0, 'buffer 可直接换 Code 时绝不进入 OAuth 预检');
    assert.equal(h.bufferRefreshes.length, 0, 'buffer 可直接换 Code 时绝不走完整刷新');
    assert.equal(h.accounts[0].code, 'new-code-1');
    assert.equal(h.started.length, 1);
    assert.equal(h.started[0].code, 'new-code-1');
    assert.equal(h.service.getStatus('1').attempts, 1);
    assert.equal(h.service.getStatus('1').failures, 0);
    assert.equal(h.credentialStore.get('1').lastSuccessAt, NOW);
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_relogin' && entry.extra.provider === 'appstore2'), true);
    assert.equal(JSON.stringify(h.accountLogs).includes('lb1'), false, '日志不记录 loginBuffer 原文');
});

test('应用宝2掉线重连：buffer 被 ManualAuth 拒绝才完整刷新，新 token 落盘后才取新 buffer/Code', async t => {
    const events = [];
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        expiresAt: NOW + MINUTE,
        issueCodeImpl: async loginBuffer => {
            if (loginBuffer === 'lb1') {
                events.push('issue-old-buffer');
                throw new Error('ManualAuth rejected: code=-10 message=ticket expired');
            }
            assert.equal(loginBuffer, 'lb2');
            events.push('issue-new-buffer');
            return 'fresh-code-after-refresh';
        },
        refreshLoginBufferImpl: async ({ credential, refreshOptions, nowRef, credentialStore }) => {
            events.push('refresh-full-start');
            assert.equal(credential.loginBuffer, 'lb1');
            assert.equal(credential.refreshToken, 'rt1');
            const checkpoint = {
                ...credential,
                accessToken: 'at-full-new',
                refreshToken: 'rt-full-new',
                expiresIn: 7200 * 60,
                expiresAt: nowRef.value + 7200 * MINUTE,
                observedAt: nowRef.value,
                rotated: true,
            };
            if (typeof refreshOptions.onCredentialsRefreshed === 'function') {
                await refreshOptions.onCredentialsRefreshed(checkpoint);
            }
            const persisted = credentialStore.get('1');
            assert.equal(persisted.accessToken, 'at-full-new', '换 buffer 前新 token 必须已写入凭据库');
            assert.equal(persisted.refreshToken, 'rt-full-new');
            assert.equal(persisted.loginBuffer, 'lb1');
            assert.deepEqual(events, ['issue-old-buffer', 'refresh-full-start']);
            events.push('return-new-buffer');
            return { ...checkpoint, loginBuffer: 'lb2' };
        },
    });
    assert.equal(await h.service.refreshAccountCode('1', 'kickoff'), true);
    assert.deepEqual(events, ['issue-old-buffer', 'refresh-full-start', 'return-new-buffer', 'issue-new-buffer']);
    assert.equal(h.bufferRefreshes.length, 1);
    assert.equal(h.tokenRefreshes.length, 0, '完整刷新走既有 refreshLoginBuffer，不误用只滚 token 预检');
    assert.equal(h.issued.length, 2);
    assert.deepEqual(h.issued.map(item => item.loginBuffer), ['lb1', 'lb2']);
    assert.deepEqual(h.issued.map(item => item.options), [
        { provider: 'appstore2', accountId: '1' },
        { provider: 'appstore2', accountId: '1' },
    ]);
    const record = h.credentialStore.get('1');
    assert.equal(record.refreshToken, 'rt-full-new');
    assert.equal(record.accessToken, 'at-full-new');
    assert.equal(record.loginBuffer, 'lb2');
    assert.equal(record.lastSuccessAt, NOW);
    assert.equal(h.accounts[0].code, 'fresh-code-after-refresh');
    assert.equal(h.started.length, 1);
    assert.equal(h.service.getStatus('1').attempts, 1);
    assert.equal(h.service.getStatus('1').failures, 0);
});

test('应用宝2掉线重连：buffer 网络失败不做 OAuth，记入既有预算与失败次数且不启动 Worker', async t => {
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        issueCodeImpl: async () => {
            throw new Error('socket read timeout');
        },
        refreshLoginBufferImpl: async () => {
            throw new Error('buffer must not be refreshed for transient buffer error');
        },
        tokenRefreshImpl: async () => {
            throw new Error('token must not be rolled for transient buffer error');
        },
    });
    assert.equal(await h.service.refreshAccountCode('1', 'kickoff'), false);
    assert.equal(h.issued.length, 1);
    assert.equal(h.issued[0].loginBuffer, 'lb1');
    assert.equal(h.tokenRefreshes.length, 0);
    assert.equal(h.bufferRefreshes.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.accounts[0].code, 'old-code');
    assert.equal(h.service.getStatus('1').attempts, 1);
    assert.equal(h.service.getStatus('1').failures, 1);
    assert.equal(h.service.getStatus('1').blocked, false);
    const failed = h.accountLogs.find(entry => entry.action === 'auto_relogin_failed');
    assert.ok(failed);
    assert.equal(failed.extra.provider, 'appstore2');
    assert.equal(failed.extra.kind, 'transient');
});

test('应用宝2掉线重连：临时失败消耗既有 wxKickoutRelogin 每日次数，耗尽后停止重排且不换 OAuth 路径', async t => {
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        settings: { dailyLimit: 1 },
        issueCodeImpl: async () => {
            throw new Error('socket read timeout');
        },
        refreshLoginBufferImpl: async () => {
            throw new Error('buffer must not be refreshed for transient code error');
        },
        tokenRefreshImpl: async () => {
            throw new Error('token must not be rolled for transient code error');
        },
    });
    assert.equal(h.service.onTerminalEvent('1', 'kickout', {}), true);
    assert.equal(h.scheduler.has('relogin_1'), true);
    await h.scheduler.run('relogin_1');
    assert.equal(h.issued.length, 1);
    assert.equal(h.tokenRefreshes.length, 0);
    assert.equal(h.bufferRefreshes.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.accounts[0].code, 'old-code');
    assert.equal(h.service.getStatus('1').attempts, 1);
    assert.equal(h.service.getStatus('1').failures, 1);
    assert.equal(h.service.getStatus('1').dailyLimit, 1);
    assert.equal(h.scheduler.has('relogin_1'), false, '达到本次设置上限后不得继续排程');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true, '自动连回达上限不影响预检常开');
    const blocked = h.accountLogs.filter(entry => entry.action === 'auto_relogin_blocked');
    assert.ok(blocked.length >= 1);
    assert.equal(blocked.every(entry => entry.extra.provider === 'appstore2'), true);
});

test('应用宝2掉线重连：完整刷新被吊销时阻断凭据并停止自动连回', async t => {
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        issueCodeImpl: async () => {
            throw new Error('ManualAuth rejected: code=-101 message=access token invalid');
        },
        refreshLoginBufferImpl: async () => {
            throw new Error('WeChat refresh_token failed: code=-109 credential response rejected');
        },
    });
    assert.equal(await h.service.refreshAccountCode('1', 'kickoff'), false);
    assert.equal(h.issued.length, 1);
    assert.equal(h.bufferRefreshes.length, 1);
    assert.equal(h.started.length, 0);
    assert.equal(h.credentialStore.isBlocked('1'), true);
    assert.equal(h.service.getStatus('1').blocked, true);
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_relogin_blocked' && entry.extra.provider === 'appstore2'), true);
});

test('应用宝2掉线重连：中文文案的 login_buffer -101 连续 3 次后阻断凭据并提示重扫', async t => {
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        settings: { dailyLimit: 0 },
        issueCodeImpl: async () => {
            throw new Error('ManualAuth rejected: code=-101 message=access token invalid');
        },
        refreshLoginBufferImpl: async () => {
            const error = new Error('应用宝2换取登录票据失败（代码 -101）');
            error.wxStage = 'login_buffer';
            error.wxCode = -101;
            throw error;
        },
    });
    assert.equal(h.service.onTerminalEvent('1', 'kickout', {}), true);
    await h.scheduler.run('relogin_1');
    assert.equal(h.service.getStatus('1').blocked, false);
    assert.equal(h.scheduler.has('relogin_1'), true);
    await h.scheduler.run('relogin_1');
    assert.equal(h.service.getStatus('1').blocked, false);
    await h.scheduler.run('relogin_1');
    assert.equal(h.service.getStatus('1').blocked, true);
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_relogin_blocked' && entry.extra.provider === 'appstore2'), true);
    assert.equal(h.logs.some(entry => /连续 3 次换取登录票据被拒/.test(entry.msg) && /重新扫码/.test(entry.msg)), true);
});

test('应用宝2启动前换 Code：新渠道同样 buffer 优先、不启动 Worker、不调用旧原生或新预检刷新', async t => {
    const h = createHarness(t, { running: false, autoStart: false });
    const prepared = await h.service.refreshCodeForStartup('1');
    assert.ok(prepared);
    assert.equal(prepared.code, 'new-code-1');
    assert.equal(h.issued.length, 1);
    assert.deepEqual(h.issued[0].options, { provider: 'appstore2', accountId: '1' });
    assert.equal(h.tokenRefreshes.length, 0);
    assert.equal(h.bufferRefreshes.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.accounts[0].code, 'new-code-1');
    assert.equal(h.service.getStatus('1').attempts, 0, '启动前换码不占自动连回每日预算');
    assert.equal(h.accounts[0].autoStart, true, '与旧启动前换码一致，成功后写入自动启动标记');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 0, '账号尚未真正运行时，预检到点只跳过不滚 token');
});

test('应用宝2同账号并发换码共享 singleflight：只签发一次 Code、只启动一次 Worker', async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let entered = 0;
    let resolveEntered;
    const enteredPromise = new Promise(resolve => { resolveEntered = resolve; });
    const h = createHarness(t, {
        running: false,
        autoStart: true,
        issueCodeImpl: async () => {
            entered += 1;
            resolveEntered();
            await gate;
            return 'single-code';
        },
    });
    const first = h.service.refreshAccountCode('1', 'kickoff');
    const second = h.service.refreshCodeForStartup('1');
    await enteredPromise;
    await Promise.resolve();
    assert.equal(entered, 1);
    assert.equal(h.issued.length, 1);
    release();
    const [relogged, startupAccount] = await Promise.all([first, second]);
    assert.equal(relogged, true);
    assert.ok(startupAccount);
    assert.equal(h.issued.length, 1, '并发启动与连回只能打一次 Code 请求');
    assert.equal(h.started.length, 1);
    assert.equal(h.accounts[0].code, 'single-code');
    assert.equal(h.tokenRefreshes.length, 0);
    assert.equal(h.bufferRefreshes.length, 0);
});

test('应用宝2生命周期：手动停止退出预检、手动启动恢复、绑定重置、删除与停服清理且只有一组句柄', async t => {
    const h = createHarness(t, { running: false, autoStart: true, expiresAt: NOW + MINUTE });
    assert.equal(h.service.rescheduleAll(), 1);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.tasks.size, 1);

    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 0, '定时器到点但账号未运行时不续期');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);

    h.accounts[0].autoStart = false;
    h.service.onManualStop('1');
    assert.equal(h.scheduler.has('wx_keepalive_1'), false);
    assert.equal(h.tokenRefreshes.length, 0);
    assert.equal(await h.scheduler.run('wx_keepalive_1'), false);

    h.setRunning(true);
    h.service.onManualStart('1');
    h.service.onManualStart('1');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.tasks.size, 1);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS);
    assert.equal(h.service.rescheduleAll(), 1);
    assert.equal(h.scheduler.tasks.size, 1, '重复启动/重排仍只保留一个预检任务');
    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.tokenRefreshes.length, 1);

    h.credentialStore.markBlocked('1');
    assert.equal(h.credentialStore.isBlocked('1'), true);
    const bound = h.service.bindCredential('1');
    assert.equal(bound.blocked, false);
    assert.equal(bound.provider, 'appstore2');
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.tasks.size, 1);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), PREFLIGHT_TICK_MS, '绑定后预检状态重置');

    h.service.forgetAccount('1');
    assert.equal(h.scheduler.has('wx_keepalive_1'), false);
    assert.equal(h.scheduler.tasks.size, 0);
    assert.equal(h.credentialStore.get('1'), null);
    assert.equal(h.service.rescheduleAll(), 0);
});

test('停服清理：应用宝2预检和连回定时器全部撤销，在途结果不会重新挂定时器', async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let entered = 0;
    let resolveEntered;
    const enteredPromise = new Promise(resolve => { resolveEntered = resolve; });
    const h = createHarness(t, {
        running: true,
        autoStart: true,
        expiresAt: NOW + MINUTE,
        tokenRefreshImpl: async ({ credential, refreshOptions, nowRef }) => {
            entered += 1;
            resolveEntered();
            await gate;
            const checkpoint = {
                ...credential,
                accessToken: 'at-late',
                refreshToken: 'rt-late',
                expiresAt: nowRef.value + 7200 * MINUTE,
                observedAt: nowRef.value,
                rotated: true,
            };
            if (typeof refreshOptions.onCredentialsRefreshed === 'function') {
                await refreshOptions.onCredentialsRefreshed(checkpoint);
            }
            return checkpoint;
        },
    });
    assert.equal(h.service.onTerminalEvent('1', 'kickout', {}), true);
    const keepaliveTask = h.scheduler.tasks.get('wx_keepalive_1');
    const runningPreflight = keepaliveTask.fn();
    await enteredPromise;
    assert.equal(entered, 1);
    h.service.shutdown();
    assert.equal(h.scheduler.has('wx_keepalive_1'), false);
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.scheduler.tasks.size, 0);
    release();
    await runningPreflight;
    assert.equal(h.scheduler.has('wx_keepalive_1'), false, '停服后在途预检不得重新挂定时器');
    assert.equal(h.scheduler.has('relogin_1'), false);
    assert.equal(h.credentialStore.get('1').refreshToken, 'rt-late', '已轮换 token 仍应落盘');
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), false);
    assert.equal(h.service.rescheduleAll(), 0);
    h.service.onManualStart('1');
    assert.equal(h.scheduler.has('wx_keepalive_1'), false);
});

test('旧应用宝保持旧保活分支：35～45 分钟提前量+旧 refreshLoginBuffer，不进入新预检/新协议', async t => {
    const h = createHarness(t, {
        running: true,
        autoStart: true,
        credential: { provider: 'appstore' },
        expiresAt: NOW + 40 * MINUTE,
    });
    assert.equal(h.service.rescheduleAll(), 1);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.equal(h.scheduler.getDelay('wx_keepalive_1'), 5 * MINUTE);
    assert.equal(h.accounts[0].platform, 'wx');

    await h.scheduler.run('wx_keepalive_1');
    assert.equal(h.bufferRefreshes.length, 1);
    assert.equal(h.bufferRefreshes[0].refreshToken, 'rt1');
    assert.equal(h.tokenRefreshes.length, 0, '旧应用宝绝不调用 refreshOAuthToken 新路径');
    assert.equal(h.issued.length, 0);
    assert.equal(h.started.length, 0);
    assert.equal(h.credentialStore.get('1').provider, 'appstore');
    assert.equal(h.credentialStore.get('1').refreshToken, 'rt-buffer');
    assert.equal(h.credentialStore.get('1').loginBuffer, 'lb2');
    assert.equal(h.accountLogs.some(entry => entry.action === 'auto_code_preflight'), false);
    assert.equal(h.scheduler.has('wx_keepalive_1'), true);
    assert.ok(h.scheduler.getDelay('wx_keepalive_1') > 60 * MINUTE, '旧分支仍按到期前 35～45 分钟重排');
});
