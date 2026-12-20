const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    CHANNELS,
    getChannel,
    listChannels,
    defaultChannel,
    isChannelAvailable,
} = require('../dist/services/wx-login/channels/registry');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { WxLoginService, getWxCredentialSnapshot } = require('../dist/services/wx-login/service');
const { createWxCredentialStore } = require('../dist/services/wx-login/credential-store');
const { createCredentialHandoff } = require('../dist/services/wx-login/credential-handoff');
const { scheduleUnrefTimer } = require('../dist/services/wx-login/appstore2/task-expiry');

const NOW = 1_800_000_000_000;
const GUID = 'fedcba9876543210fedcba9876543210';
const HOST = 'wxd44977328b36e647';

test('应用宝2渠道注册：旧应用宝仍是应用宝与默认，应用宝2占第二项并在开放后可选', () => {
    const channels = listChannels();
    assert.deepEqual(channels.map(item => item.id), [
        'appstore',
        'appstore2',
        'gameassist',
        'ldplayer',
        'qbbrowser',
        'pcmgr',
    ]);
    const legacy = channels.find(item => item.id === 'appstore');
    const appstore2 = channels.find(item => item.id === 'appstore2');
    assert.equal(legacy.label, '应用宝');
    assert.equal(legacy.available, true);
    assert.equal(appstore2.label, '应用宝2');
    assert.equal(appstore2.available, true);
    assert.equal(appstore2.host_app_id, HOST);
    assert.equal(appstore2.can_refresh, true);
    assert.equal(defaultChannel(), 'appstore');
    assert.equal(getChannel().id, 'appstore');
    assert.equal(getChannel('appstore2'), CHANNELS.appstore2);
    assert.equal(isChannelAvailable('appstore2'), true);
    assert.equal(isChannelAvailable('appstore'), true);

    assert.throws(
        () => CHANNELS.appstore2.buildOAuth(),
        /应用宝2使用独立扫码会话/,
        '误入旧 buildOAuth 必须显式失败，不能悄悄走旧应用宝设备 Cookie 流程',
    );
    assert.throws(
        () => CHANNELS.appstore2.exchange('fake-code', { jar: new CookieJar(), state: GUID }),
        /应用宝2使用独立授权兑换流程/,
        '误入旧 exchange 必须显式失败',
    );
});

test('应用宝2服务分派：扫码生命周期与取码走渠道策略，确认后字段映射与销毁隔离', async () => {
    const calls = [];
    let releaseCalls = 0;
    let registrationActive = true;
    const registration = {
        guid: GUID,
        release() {
            releaseCalls += 1;
            registrationActive = false;
        },
        active: () => registrationActive,
    };
    const jar = new CookieJar();
    jar.set('open.weixin.qq.com', 'page_cookie', 'qr-cookie');
    const session = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar,
        cookies: new Map([['qr_cookie', 'qr-value']]),
        uuid: 'uuid-fake',
        registration,
    };
    const credential = {
        provider: 'appstore2',
        openid: 'openid-fake',
        unionid: 'unionid-fake',
        nickname: '假昵称',
        loginBuffer: 'fake-login-buffer-2',
        accessToken: 'access-fake',
        refreshToken: 'refresh-fake',
        loginType: 'WX',
        expiresAt: NOW + 7200 * 1000,
        expiresIn: 7200,
        observedAt: NOW,
        hostAppId: HOST,
        providerData: { guid: GUID },
    };
    const fakeLogin = {
        async createQrSession() {
            calls.push('create');
            return { session, qr: Buffer.from([0x51, 0x52]) };
        },
        async poll(seen) {
            calls.push('poll');
            assert.equal(seen, session);
            return 'scanned';
        },
        async confirm(seen) {
            calls.push('confirm');
            assert.equal(seen, session);
            seen.oauthCode = undefined;
            return credential;
        },
        async issueCode(seen, appId, options) {
            calls.push(['issue', appId, options, seen.loginBuffer]);
            return `code-for-${appId}`;
        },
    };
    const fakeChannel = { ...getChannel('appstore2'), login: fakeLogin };
    const service = new WxLoginService(channelId => (
        channelId === 'appstore2' ? fakeChannel : getChannel(channelId)
    ));

    const created = await service.createQrSession('appstore2');
    assert.equal(created.session, session);
    assert.deepEqual(created.qr, Buffer.from([0x51, 0x52]));
    assert.equal(await service.poll(session), 'scanned');

    const result = await service.confirm(session);
    assert.equal(result.openid, 'openid-fake');
    assert.equal(result.loginBuffer, 'fake-login-buffer-2');
    assert.equal(result.credential.provider, 'appstore2');
    assert.equal(session.openid, 'openid-fake');
    assert.equal(session.unionid, 'unionid-fake');
    assert.equal(session.nickname, '假昵称');
    assert.equal(session.loginBuffer, 'fake-login-buffer-2');
    assert.equal(session.accessToken, 'access-fake');
    assert.equal(session.refreshToken, 'refresh-fake');
    assert.equal(session.loginType, 'WX');
    assert.equal(session.expiresAt, NOW + 7200 * 1000);
    assert.equal(session.expiresIn, 7200);
    assert.equal(session.observedAt, NOW);
    assert.equal(session.hostAppId, HOST);
    assert.deepEqual(session.providerData, { guid: GUID });
    assert.equal(session.cookies.size, 0, '确认完成后清理短期扫码 Cookie');
    assert.equal(session.jar.entries('open.weixin.qq.com').size, 0, '确认完成后清理旧式 CookieJar');
    assert.equal(getWxCredentialSnapshot(session).provider, 'appstore2');

    assert.equal(
        await service.issueCode(session, 'wx-farm-app', { accountId: 'acct-2' }),
        'code-for-wx-farm-app',
    );
    assert.equal(
        await service.issueCode({ provider: 'appstore2', loginBuffer: 'snapshot-buffer' }, 'wx-farm-app'),
        'code-for-wx-farm-app',
    );
    assert.deepEqual(calls, [
        'create',
        'poll',
        'confirm',
        ['issue', 'wx-farm-app', { accountId: 'acct-2' }, 'fake-login-buffer-2'],
        ['issue', 'wx-farm-app', {}, 'snapshot-buffer'],
    ]);
    assert.equal(releaseCalls, 0, '确认成功后由注册会话在回调结束时释放，不依赖 service.confirm 释放');

    session.oauthCallbackAttempted = true;
    session.oauthCallbackComplete = true;
    service.destroy(session);
    assert.equal(releaseCalls, 1);
    assert.equal(registrationActive, false);
    assert.equal(session.registration, undefined);
    assert.equal(session.cookies, undefined);
    assert.equal(session.oauthCallbackAttempted, undefined);
    assert.equal(session.oauthCallbackComplete, undefined);
    assert.equal(session.loginBuffer, undefined);
    assert.equal(session.openid, undefined);
});

test('应用宝2凭据库：provider 独立持久化、不归一为旧应用宝，并具备后续续期标识', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-appstore2-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'data', 'wx-credentials.json');
    const store = createWxCredentialStore({ filePath, now: () => NOW });
    const credential = {
        openid: 'openid-appstore2',
        loginBuffer: 'lb-appstore2',
        refreshToken: 'rt-appstore2',
        accessToken: 'at-appstore2',
        loginType: 'WX',
        expiresAt: NOW + 7200 * 1000,
        expiresIn: 7200,
        observedAt: NOW,
        provider: 'appstore2',
        hostAppId: HOST,
        providerData: { guid: GUID },
    };
    store.set('acct-appstore2', credential);
    assert.equal(store.describe('acct-appstore2').provider, 'appstore2');
    assert.equal(store.describe('acct-appstore2').credentialReady, true);
    assert.equal(store.describe('acct-appstore2').autoReconnect, true);
    assert.equal(JSON.stringify(store.describe('acct-appstore2')).includes('lb-appstore2'), false);

    const reloaded = createWxCredentialStore({ filePath, now: () => NOW });
    const loaded = reloaded.get('acct-appstore2');
    assert.equal(loaded.provider, 'appstore2');
    assert.deepEqual(loaded.providerData, { guid: GUID });
    assert.equal(loaded.hostAppId, HOST);
    assert.equal(loaded.refreshToken, 'rt-appstore2');
    const handoff = createCredentialHandoff({ now: () => NOW });
    assert.equal(handoff.register('one-time-code-2', loaded), true);
    assert.equal(handoff.consume('one-time-code-2').provider, 'appstore2');

    reloaded.set('legacy-unknown', { ...credential, provider: 'mystery' });
    assert.equal(reloaded.get('legacy-unknown').provider, 'appstore', '未知 provider 的旧回退规则不变');
});

test('应用宝2任务到期定时器：可 unref 且能按时触发或显式取消', async () => {
    let fired = 0;
    // 被 unref 的定时器不会单独保活事件循环；测试里用普通定时器撑住等待窗口。
    const keepAlive = setTimeout(() => {}, 200);
    try {
        await new Promise(resolve => {
            const timer = scheduleUnrefTimer(15, () => {
                fired += 1;
                resolve();
            });
            assert.equal(typeof timer.hasRef, 'function');
            assert.equal(timer.hasRef(), false, '到期清理定时器不能独立拖住进程退出');
        });
    }
    finally {
        clearTimeout(keepAlive);
    }
    assert.equal(fired, 1);

    let canceled = 0;
    const timer = scheduleUnrefTimer(15, () => { canceled += 1; });
    clearTimeout(timer);
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(canceled, 0);
});
