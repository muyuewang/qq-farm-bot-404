const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
    APPSTORE2_OAUTH_APP_ID,
    APPSTORE2_CLIENT_UA,
    createAppstore2LoginStrategy,
    appstore2Request,
} = require('../dist/services/wx-login/appstore2/qr-flow');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { pbBytes } = require('../dist/services/wx-login/channels/pb');
const { getChannel } = require('../dist/services/wx-login/channels/registry');
const { WxLoginService, getWxCredentialSnapshot } = require('../dist/services/wx-login/service');

const NOW = 1_800_000_000_000;
const GUID = '0123456789abcdef0123456789abcdef';
const LOGIN_BUFFER_HOST = 'wxd44977328b36e647';
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';

function md5(value) {
    return crypto.createHash('md5').update(value).digest('hex');
}

function makeLoginBuffer(hostAppId = LOGIN_BUFFER_HOST, ticket = 'ticket-value') {
    return Buffer.concat([
        pbBytes(1, Buffer.from(ticket)),
        pbBytes(2, Buffer.alloc(6, 0x22)),
        pbBytes(3, hostAppId),
    ]).toString('base64');
}

function reply(body, { status = 200, cookies = [], headers = {} } = {}) {
    const actualHeaders = new Headers(headers);
    for (const cookie of cookies) actualHeaders.append('set-cookie', cookie);
    return {
        status,
        headers: actualHeaders,
        arrayBuffer: async () => Buffer.from(body),
    };
}

function jsonReply(value, options = {}) {
    return reply(JSON.stringify(value), options);
}

function fakeRegistration() {
    const state = { active: true, releaseCalls: 0 };
    return {
        guid: GUID,
        state,
        release() {
            state.releaseCalls += 1;
            state.active = false;
        },
        active: () => state.active,
    };
}

function installFetch(t, handler) {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
        const record = {
            rawUrl: String(url),
            url: new URL(String(url)),
            init,
            headers: new Headers(init.headers || {}),
        };
        calls.push(record);
        return handler(record, calls);
    };
    t.after(() => {
        globalThis.fetch = original;
    });
    return calls;
}

function serviceForStrategy(strategy) {
    const base = getChannel('appstore2');
    const fakeChannel = { ...base, login: strategy };
    return new WxLoginService(channelId => (channelId === 'appstore2' ? fakeChannel : getChannel(channelId)));
}

test('应用宝2完整扫码：长连接注册、扫码状态、单次 302 回调、签名换 buffer 与昵称', async t => {
    const registration = fakeRegistration();
    const strategy = createAppstore2LoginStrategy({
        registerQr: async () => registration,
        now: () => NOW,
    });
    const service = serviceForStrategy(strategy);
    let pollCount = 0;
    const calls = installFetch(t, async ({ url, init, headers }) => {
        if (url.hostname === 'open.weixin.qq.com' && url.pathname === '/connect/qrconnect') {
            assert.equal(init.method, 'GET');
            return reply(
                '<html><img src="https://open.weixin.qq.com/connect/qrcode/uuid-123"></html>',
                { cookies: ['page_cookie=qr-cookie; Path=/'] },
            );
        }
        if (url.hostname === 'open.weixin.qq.com' && url.pathname === '/connect/qrcode/uuid-123') {
            assert.match(headers.get('cookie') || '', /page_cookie=qr-cookie/);
            return reply(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
        }
        if (url.hostname === 'long.open.weixin.qq.com' && url.pathname === '/connect/l/qrconnect') {
            pollCount += 1;
            assert.equal(url.searchParams.get('uuid'), 'uuid-123');
            assert.equal(headers.get('user-agent'), 'Mozilla/5.0');
            assert.match(headers.get('cookie') || '', /page_cookie=qr-cookie/);
            if (pollCount === 1) return reply('wx_errcode=408;');
            if (pollCount === 2) return reply('wx_errcode=404;');
            return reply("wx_errcode=405; wx_code='oauth-code-1';");
        }
        if (url.pathname === '/pc_yyb/pcyyb_oauth') {
            assert.equal(init.redirect, 'manual');
            assert.equal(init.method, 'GET');
            assert.equal(headers.get('user-agent'), APPSTORE2_CLIENT_UA);
            assert.equal(headers.get('referer'), 'https://open.weixin.qq.com/');
            assert.equal(headers.get('ual-access-guid'), GUID);
            assert.equal(headers.get('cookie'), `guid=${GUID}`, 'OAuth 回调只能从该会话 guid 的 Cookie 起步');
            assert.equal(url.searchParams.get('login_type'), 'WX');
            assert.equal(url.searchParams.get('code'), 'oauth-code-1');
            assert.equal(url.searchParams.get('state'), GUID);
            return reply('{"code":0}', {
                status: 302,
                headers: { location: 'https://yybadaccess.3g.qq.com/pc_yyb/landing' },
                cookies: [
                    'openid=openid-2; Path=/; Domain=.qq.com',
                    'accesstoken=access-token-2; Path=/; Domain=.qq.com',
                    'refreshtoken=refresh-token-2; Path=/; Domain=.qq.com',
                    'logintype=WX; Path=/; Domain=.qq.com',
                    'expires_in=3600; Path=/; Domain=.qq.com',
                ],
            });
        }
        if (url.pathname === '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth') {
            assert.equal(init.method, 'POST');
            assert.equal(headers.get('content-type'), 'application/json');
            assert.equal(headers.get('ual-access-businessid'), 'pc_yyb_auth');
            const payload = String(init.body);
            const timestamp = headers.get('ual-access-timestamp');
            const nonce = headers.get('ual-access-nonce');
            assert.equal(headers.get('ual-access-timestamp'), String(NOW));
            assert.match(nonce, /^\d{4}$/);
            assert.equal(
                headers.get('ual-access-signature'),
                md5(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`),
            );
            assert.match(headers.get('cookie') || '', /openid=openid-2/);
            assert.match(headers.get('cookie') || '', /accesstoken=access-token-2/);
            const parsed = JSON.parse(payload);
            assert.deepEqual(parsed.extInfo.listS.unionid.value, ['openid-2']);
            assert.deepEqual(parsed.extInfo.listS.user_id.value, ['openid-2']);
            assert.deepEqual(parsed.extInfo.listS.access_token.value, ['access-token-2']);
            assert.deepEqual(parsed.extInfo.listI.user_type.value, [0]);
            return jsonReply({
                code: 0,
                ext_info: { list_s: { login_buffer: { value: [makeLoginBuffer()] } } },
            });
        }
        if (url.pathname === '/pc_yyb/pcyyb_get_user_info') {
            assert.equal(init.method, 'GET');
            assert.equal(headers.get('ual-access-openid'), 'openid-2');
            assert.equal(headers.get('ual-access-access-token'), 'access-token-2');
            assert.equal(headers.get('ual-access-login-type'), '2');
            assert.equal(headers.get('ual-access-businessid'), 'pc_yyb');
            assert.equal(headers.get('ual-access-guid'), GUID);
            const timestamp = headers.get('ual-access-timestamp');
            const nonce = headers.get('ual-access-nonce');
            assert.equal(timestamp, String(NOW));
            assert.equal(headers.get('ual-access-signature'), md5(`${timestamp}${nonce}`), '昵称接口签名 key 为空');
            return jsonReply({ code: 0, nick_name: '应用宝二昵称' });
        }
        throw new Error(`unexpected fetch ${url.href}`);
    });

    const { session, qr } = await service.createQrSession('appstore2');
    assert.deepEqual(qr, Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    assert.equal(session.channel, 'appstore2');
    assert.equal(session.state, GUID);
    assert.equal(session.guid, GUID);
    assert.equal(session.uuid, 'uuid-123');
    assert.equal(session.registration, registration);
    assert.equal(registration.state.releaseCalls, 0);
    const qrPage = calls[0];
    assert.equal(qrPage.url.pathname, '/connect/qrconnect');
    assert.equal(qrPage.url.searchParams.get('appid'), APPSTORE2_OAUTH_APP_ID);
    assert.equal(qrPage.url.searchParams.get('redirect_uri'), 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth?login_type=WX');
    assert.equal(qrPage.url.searchParams.get('response_type'), 'code');
    assert.equal(qrPage.url.searchParams.get('scope'), 'snsapi_login,snsapi_runtime_pcsdk');
    assert.equal(qrPage.url.searchParams.get('state'), GUID);
    assert.equal(qrPage.url.searchParams.get('fast_login'), '1');
    assert.equal(qrPage.url.searchParams.get('self_redirect'), 'true');

    assert.equal(await service.poll(session), 'waiting');
    assert.equal(await service.poll(session), 'scanned');
    assert.equal(await service.poll(session), 'authorized');
    assert.equal(session.oauthCode, 'oauth-code-1');
    assert.equal(registration.state.releaseCalls, 0, '扫码确认前注册连接保持存活');

    const result = await service.confirm(session);
    assert.equal(result.openid, 'openid-2');
    assert.equal(result.loginBuffer, makeLoginBuffer());
    assert.equal(result.credential.provider, 'appstore2');
    assert.equal(result.credential.accessToken, 'access-token-2');
    assert.equal(result.credential.refreshToken, 'refresh-token-2');
    assert.equal(result.credential.loginType, 'WX');
    assert.equal(result.credential.expiresIn, 3600);
    assert.equal(result.credential.expiresAt, NOW + 3600 * 1000);
    assert.equal(result.credential.observedAt, NOW);
    assert.equal(result.credential.hostAppId, LOGIN_BUFFER_HOST);
    assert.deepEqual(result.credential.providerData, { guid: GUID });
    assert.equal(registration.state.releaseCalls, 1, 'OAuth 回调完成即释放注册连接');
    assert.equal(registration.state.active, false);
    assert.equal(session.oauthCallbackComplete, true);
    assert.equal(session.oauthCode, undefined, '一次性 OAuth code 消费后不留在会话');
    assert.equal(session.cookies.size, 0, '成功拿到 loginBuffer 后清空回调 Cookie');
    assert.equal(session.nickname, '应用宝二昵称');
    assert.equal(session.hostAppId, LOGIN_BUFFER_HOST);
    assert.equal(session.providerData.guid, GUID);

    const snapshot = getWxCredentialSnapshot(session);
    assert.equal(snapshot.provider, 'appstore2');
    assert.equal(snapshot.openid, 'openid-2');
    assert.equal(snapshot.loginBuffer, makeLoginBuffer());
    assert.equal(snapshot.hostAppId, LOGIN_BUFFER_HOST);
    assert.deepEqual(snapshot.providerData, { guid: GUID });
    assert.equal(
        calls.filter(call => call.url.pathname === '/pc_yyb/pcyyb_oauth').length,
        1,
        '即使 302 带 location 也不跟随落地页，回调只请求一次',
    );
    assert.equal(calls.some(call => call.url.pathname === '/pc_yyb/landing'), false);
    assert.deepEqual(
        calls.map(call => call.url.pathname),
        [
            '/connect/qrconnect',
            '/connect/qrcode/uuid-123',
            '/connect/l/qrconnect',
            '/connect/l/qrconnect',
            '/connect/l/qrconnect',
            '/pc_yyb/pcyyb_oauth',
            '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth',
            '/pc_yyb/pcyyb_get_user_info',
        ],
    );

    service.destroy(session);
    assert.equal(session.registration, undefined);
    assert.equal(session.cookies, undefined);
    assert.equal(session.loginBuffer, undefined);
    assert.equal(registration.state.releaseCalls, 2, 'destroy 幂等调用 release，不产生额外协议请求');
});

test('应用宝2扫码：注册连接在扫码期间断开时轮询与确认立即拒绝', async t => {
    const registration = fakeRegistration();
    const strategy = createAppstore2LoginStrategy({
        registerQr: async () => registration,
        now: () => NOW,
    });
    const calls = installFetch(t, async () => {
        throw new Error('registration inactive should not call fetch');
    });
    const session = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar: new CookieJar(),
        cookies: new Map([['page_cookie', 'qr-cookie']]),
        uuid: 'uuid-inactive',
        registration,
    };
    registration.state.active = false;
    await assert.rejects(
        () => strategy.poll(session),
        error => error.wxStage === 'qr_registration' && /微信扫码连接已断开/.test(error.message),
    );
    session.oauthCode = 'oauth-code-inactive';
    await assert.rejects(
        () => strategy.confirm(session),
        error => error.wxStage === 'qr_registration' && /微信扫码连接已断开/.test(error.message),
    );
    assert.equal(calls.length, 0);
    assert.equal(registration.state.releaseCalls, 0);
});

test('应用宝2扫码：OAuth 回调拒绝后只消费一次 code，重试不再请求上游', async t => {
    const registration = fakeRegistration();
    const strategy = createAppstore2LoginStrategy({
        registerQr: async () => registration,
        now: () => NOW,
    });
    const calls = installFetch(t, async ({ url }) => {
        assert.equal(url.pathname, '/pc_yyb/pcyyb_oauth');
        return jsonReply({ code: -107, msg: 'RC_NO_AUTH_ERR' }, { status: 403 });
    });
    const session = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar: new CookieJar(),
        cookies: new Map([['page_cookie', 'qr-cookie']]),
        uuid: 'uuid-reject',
        registration,
        oauthCode: 'one-shot-code',
    };

    await assert.rejects(
        () => strategy.confirm(session),
        error => {
            assert.match(error.message, /微信授权兑换失败（HTTP 403）/);
            assert.equal(error.wxStage, 'oauth_callback');
            assert.equal(error.wxCode, 403);
            assert.equal(error.upstreamCode, -107);
            assert.equal(error.message.includes('RC_NO_AUTH_ERR'), false, '错误文案不回显上游正文');
            assert.equal(error.message.includes('one-shot-code'), false, '错误文案不含 OAuth code');
            return true;
        },
    );
    assert.equal(calls.length, 1);
    assert.equal(registration.state.releaseCalls, 1);
    assert.equal(session.oauthCode, undefined);
    assert.equal(session.oauthCallbackAttempted, true);
    assert.equal(session.oauthCallbackComplete, undefined);
    assert.equal(session.cookies.has('openid'), false);

    await assert.rejects(
        () => strategy.confirm(session),
        error => error.wxStage === 'oauth_callback' && /扫码授权会话已失效/.test(error.message),
    );
    assert.equal(calls.length, 1, '已尝试过的单次 code 绝不能重放');
    assert.equal(registration.state.releaseCalls, 1);
});

test('应用宝2扫码：OAuth 回调网络失败和缺少凭据都不重放 code', async t => {
    let mode = 'network';
    const calls = installFetch(t, async () => {
        if (mode === 'network') throw new Error('ECONNRESET');
        return reply('{"code":0}', { status: 200 });
    });
    const networkRegistration = fakeRegistration();
    const networkStrategy = createAppstore2LoginStrategy({
        registerQr: async () => networkRegistration,
        now: () => NOW,
    });
    const networkSession = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar: new CookieJar(),
        cookies: new Map(),
        uuid: 'uuid-network',
        registration: networkRegistration,
        oauthCode: 'network-fail-code',
    };
    await assert.rejects(
        () => networkStrategy.confirm(networkSession),
        error => {
            assert.match(error.message, /微信授权兑换网络异常/);
            assert.equal(error.wxStage, 'oauth_callback');
            assert.equal(error.message.includes('network-fail-code'), false);
            return true;
        },
    );
    assert.equal(calls.length, 1);
    assert.equal(networkRegistration.state.releaseCalls, 1);
    assert.equal(networkSession.oauthCode, undefined);
    assert.equal(networkSession.oauthCallbackAttempted, true);

    mode = 'missing';
    const missingRegistration = fakeRegistration();
    const missingStrategy = createAppstore2LoginStrategy({
        registerQr: async () => missingRegistration,
        now: () => NOW,
    });
    const missingSession = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar: new CookieJar(),
        cookies: new Map(),
        uuid: 'uuid-missing',
        registration: missingRegistration,
        oauthCode: 'missing-credential-code',
    };
    await assert.rejects(
        () => missingStrategy.confirm(missingSession),
        error => {
            assert.match(error.message, /微信授权兑换未返回凭据/);
            assert.equal(error.wxStage, 'oauth_callback');
            assert.equal(error.wxCode, 200);
            assert.equal(error.upstreamCode, 0);
            return true;
        },
    );
    assert.equal(calls.length, 2);
    assert.equal(missingRegistration.state.releaseCalls, 1);
    assert.equal(missingSession.oauthCode, undefined);
    assert.equal(missingSession.oauthCallbackAttempted, true);
    assert.equal(missingSession.oauthCallbackComplete, undefined);
    await assert.rejects(() => missingStrategy.confirm(missingSession), /扫码授权会话已失效/);
    assert.equal(calls.length, 2);
});

test('应用宝2扫码：回调成功后换 buffer 失败保留 Cookie，重试只续接 buffer 不重放回调', async t => {
    const registration = fakeRegistration();
    const strategy = createAppstore2LoginStrategy({
        registerQr: async () => registration,
        now: () => NOW,
    });
    let callbackCalls = 0;
    let bufferCalls = 0;
    let userInfoCalls = 0;
    const calls = installFetch(t, async ({ url }) => {
        if (url.pathname === '/pc_yyb/pcyyb_oauth') {
            callbackCalls += 1;
            return reply('{"code":0}', {
                status: 302,
                cookies: [
                    'openid=openid-retry; Path=/; Domain=.qq.com',
                    'accesstoken=access-retry; Path=/; Domain=.qq.com',
                    'refreshtoken=refresh-retry; Path=/; Domain=.qq.com',
                    'logintype=WX; Path=/; Domain=.qq.com',
                    'expires_in=7200; Path=/; Domain=.qq.com',
                ],
            });
        }
        if (url.pathname === '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth') {
            bufferCalls += 1;
            if (bufferCalls === 1) return reply('gateway unavailable', { status: 500 });
            return jsonReply({
                code: 0,
                ext_info: { list_s: { login_buffer: { value: [makeLoginBuffer(LOGIN_BUFFER_HOST, 'retry-ticket')] } } },
            });
        }
        if (url.pathname === '/pc_yyb/pcyyb_get_user_info') {
            userInfoCalls += 1;
            return jsonReply({ code: 0, nickname: '重试昵称' });
        }
        throw new Error(`unexpected fetch ${url.href}`);
    });
    const session = {
        channel: 'appstore2',
        state: GUID,
        guid: GUID,
        jar: new CookieJar(),
        cookies: new Map([['page_cookie', 'qr-cookie']]),
        uuid: 'uuid-retry',
        registration,
        oauthCode: 'retry-oauth-code',
    };

    await assert.rejects(
        () => strategy.confirm(session),
        /Unable to obtain WeChat login buffer \(HTTP 500\)/,
    );
    assert.equal(callbackCalls, 1);
    assert.equal(bufferCalls, 1);
    assert.equal(userInfoCalls, 0);
    assert.equal(registration.state.releaseCalls, 1);
    assert.equal(session.oauthCode, undefined);
    assert.equal(session.oauthCallbackComplete, true);
    assert.equal(session.loginBuffer, undefined);
    assert.equal(session.cookies.get('openid'), 'openid-retry', '失败后保留回调 Cookie 以续接票据');
    assert.equal(session.cookies.get('accesstoken'), 'access-retry');
    assert.equal(session.cookies.get('refreshtoken'), 'refresh-retry');

    const credential = await strategy.confirm(session);
    assert.equal(credential.openid, 'openid-retry');
    assert.equal(credential.loginBuffer, makeLoginBuffer(LOGIN_BUFFER_HOST, 'retry-ticket'));
    assert.equal(credential.refreshToken, 'refresh-retry');
    assert.equal(credential.nickname, '重试昵称');
    assert.equal(callbackCalls, 1, '换 buffer 重试不能再次请求 OAuth 回调');
    assert.equal(bufferCalls, 2);
    assert.equal(userInfoCalls, 1);
    assert.equal(registration.state.releaseCalls, 1, '注册连接已在首次回调结束释放');
    assert.equal(session.cookies.size, 0);
    assert.equal(calls.filter(call => call.url.pathname === '/pc_yyb/pcyyb_oauth').length, 1);
});

test('应用宝2扫码：建码失败与非 2xx 响应会释放注册连接', async t => {
    let mode = 'page';
    let requestCount = 0;
    installFetch(t, async () => {
        requestCount += 1;
        if (mode === 'page') return reply('bad gateway', { status: 502 });
        if (mode === 'parse') return reply('<html>no qr here</html>');
        if (requestCount === 2) {
            return reply('<img src="https://open.weixin.qq.com/connect/qrcode/uuid-img-fail">');
        }
        return reply('not found', { status: 404 });
    });

    const pageFailure = fakeRegistration();
    const pageStrategy = createAppstore2LoginStrategy({
        registerQr: async () => pageFailure,
        now: () => NOW,
    });
    await assert.rejects(() => pageStrategy.createQrSession(), /Unable to create WeChat QR session \(HTTP 502\)/);
    assert.equal(pageFailure.state.releaseCalls, 1);
    assert.equal(pageFailure.state.active, false);

    mode = 'parse';
    const parseFailure = fakeRegistration();
    const parseStrategy = createAppstore2LoginStrategy({
        registerQr: async () => parseFailure,
        now: () => NOW,
    });
    await assert.rejects(() => parseStrategy.createQrSession(), /Unable to parse the WeChat QR session/);
    assert.equal(parseFailure.state.releaseCalls, 1);

    mode = 'image';
    requestCount = 1;
    const imageFailure = fakeRegistration();
    const imageStrategy = createAppstore2LoginStrategy({
        registerQr: async () => imageFailure,
        now: () => NOW,
    });
    await assert.rejects(() => imageStrategy.createQrSession(), /Unable to download WeChat QR image \(HTTP 404\)/);
    assert.equal(imageFailure.state.releaseCalls, 1);
});

test('应用宝2请求助手：同源重定向携带 Cookie，POST 302 改 GET，跨站与 manual 不乱跳', async t => {
    const seen = [];
    installFetch(t, async ({ url, init, headers }) => {
        seen.push({ path: url.pathname, method: init.method, body: init.body, cookie: headers.get('cookie') });
        if (url.pathname === '/start') {
            return reply('', {
                status: 302,
                headers: { location: '/next' },
                cookies: ['hop=yes; Path=/'],
            });
        }
        if (url.pathname === '/next') return reply('final-body');
        if (url.pathname === '/submit') {
            return reply('', { status: 302, headers: { location: '/done' } });
        }
        if (url.pathname === '/done') return reply('done');
        if (url.pathname === '/cross') {
            return reply('', { status: 302, headers: { location: 'https://evil.example/steal' } });
        }
        if (url.pathname === '/manual') {
            return reply('', { status: 302, headers: { location: '/never-follow' } });
        }
        if (url.pathname === '/loop') {
            return reply('', { status: 302, headers: { location: '/loop' } });
        }
        throw new Error(`unexpected path ${url.pathname}`);
    });
    const jar = new Map();
    const result = await appstore2Request('https://open.weixin.qq.com/start', jar);
    assert.equal(result.status, 200);
    assert.equal(result.body.toString(), 'final-body');
    assert.equal(jar.get('hop'), 'yes');
    assert.deepEqual(seen.slice(0, 2).map(call => call.path), ['/start', '/next']);
    assert.equal(seen[1].cookie, 'hop=yes');

    const postResult = await appstore2Request(
        'https://open.weixin.qq.com/submit',
        new Map(),
        { method: 'POST', body: 'payload' },
    );
    assert.equal(postResult.body.toString(), 'done');
    const postCalls = seen.slice(2, 4);
    assert.deepEqual(postCalls.map(call => call.method), ['POST', 'GET']);
    assert.equal(postCalls[0].body, 'payload');
    assert.equal(postCalls[1].body, undefined, '302 后 POST 必须改为无 body 的 GET');

    await assert.rejects(
        () => appstore2Request('https://open.weixin.qq.com/cross', new Map()),
        /跨站跳转/,
    );
    const manual = await appstore2Request(
        'https://open.weixin.qq.com/manual',
        new Map(),
        { redirect: 'manual' },
    );
    assert.equal(manual.status, 302);
    assert.equal(seen.some(call => call.path === '/never-follow'), false);

    const beforeLoop = seen.length;
    await assert.rejects(
        () => appstore2Request('https://open.weixin.qq.com/loop', new Map()),
        /Too many redirects/,
    );
    assert.equal(seen.length - beforeLoop, 6, '初始请求加最多 5 次重定向跳转');
});
