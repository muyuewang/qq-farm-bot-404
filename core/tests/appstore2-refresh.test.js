const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    APPSTORE2_REFRESH_TOKEN_URL,
    APPSTORE2_CHECK_LOGIN_URL,
    APPSTORE2_LOGIN_BUFFER_URL,
    refreshAppstore2OAuthToken,
} = require('../dist/services/wx-login/appstore2/qr-flow');
const { classifyProtocolError } = require('../dist/services/wx-login/appstore2/recovery-policy');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { pbBytes } = require('../dist/services/wx-login/channels/pb');
const { getChannel } = require('../dist/services/wx-login/channels/registry');
const { WxLoginService, WxCredentialRefreshError } = require('../dist/services/wx-login/service');
const { createWxCredentialStore } = require('../dist/services/wx-login/credential-store');
const { createCredentialHandoff } = require('../dist/services/wx-login/credential-handoff');
const { bindWxCredentialFromCode } = require('../dist/services/wx-login/credential-binding');

const NOW = 1_800_000_000_000;
const HOST = 'wxd44977328b36e647';
const GUID = '0123456789abcdef0123456789abcdef';
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';

function md5(value) {
    return crypto.createHash('md5').update(value).digest('hex');
}

function makeLoginBuffer(ticket = 'new-ticket') {
    return Buffer.concat([
        pbBytes(1, Buffer.from(ticket)),
        pbBytes(2, Buffer.alloc(6, 0x22)),
        pbBytes(3, Buffer.from(HOST)),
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

function makeSnapshot(overrides = {}) {
    return {
        openid: 'openid-1',
        loginBuffer: 'old-login-buffer',
        refreshToken: 'refresh-old',
        accessToken: 'access-old',
        loginType: 'WX',
        expiresAt: NOW + 7200 * 1000,
        expiresIn: 7200,
        observedAt: NOW - 10_000,
        provider: 'appstore2',
        hostAppId: HOST,
        providerData: { guid: GUID },
        ...overrides,
    };
}

function makeChannelCredential(overrides = {}) {
    return {
        ...makeSnapshot(),
        unionid: '',
        nickname: '',
        ...overrides,
    };
}

function assertSignedHeaders(record, { business, accessKey, payload }) {
    const headers = record.headers;
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('ual-access-businessid'), business);
    assert.equal(headers.get('ual-access-timestamp'), String(NOW));
    const nonce = headers.get('ual-access-nonce');
    assert.match(nonce, /^\d{4}$/);
    assert.equal(
        headers.get('ual-access-signature'),
        md5(`${payload}${headers.get('ual-access-timestamp')}${accessKey}${nonce}`),
    );
}

test('应用宝2只滚 token：首端点 -109 回退 check_login，保留旧 buffer 且绝不请求换 buffer 或 Code', async t => {
    const calls = installFetch(t, async ({ url, init, headers }) => {
        const payload = String(init.body);
        assert.equal(init.method, 'POST');
        assert.equal(headers.get('cookie'), 'openid=openid-1; accesstoken=access-old; refreshtoken=refresh-old');
        assert.deepEqual(JSON.parse(payload), {
            userInfo: {
                openId: 'openid-1',
                refreshToken: 'refresh-old',
                accessToken: 'access-old',
                loginType: 'WX',
            },
        });
        if (url.href === APPSTORE2_REFRESH_TOKEN_URL) {
            assert.equal(url.pathname, '/pc_yyb_auth/pcyyb_refresh_token_auth');
            assertSignedHeaders({ headers }, {
                business: 'pc_yyb_auth',
                accessKey: LOGIN_BUFFER_ACCESS_KEY,
                payload,
            });
            return jsonReply({ code: -109, msg: 'RefreshToken empty token' });
        }
        if (url.href === APPSTORE2_CHECK_LOGIN_URL) {
            assert.equal(url.pathname, '/pc_yyb/pcyyb_check_login');
            assertSignedHeaders({ headers }, {
                business: 'pc_yyb',
                accessKey: '',
                payload,
            });
            return jsonReply({
                code: 0,
                user_info: {
                    access_token: 'access-new',
                    refresh_token: 'refresh-new',
                    expires_in: '7200',
                },
            });
        }
        throw new Error(`token-only refresh must not request ${url.href}`);
    });
    const service = new WxLoginService();
    let persisted = null;
    const result = await service.refreshOAuthToken(makeSnapshot(), {
        now: () => NOW,
        onCredentialsRefreshed: checkpoint => {
            persisted = checkpoint;
        },
    });

    assert.deepEqual(calls.map(call => call.url.href), [
        APPSTORE2_REFRESH_TOKEN_URL,
        APPSTORE2_CHECK_LOGIN_URL,
    ]);
    assert.equal(calls.some(call => call.url.href === APPSTORE2_LOGIN_BUFFER_URL), false);
    assert.equal(calls.some(call => call.url.pathname.includes('login_buffer')), false);
    assert.equal(result.provider, 'appstore2');
    assert.equal(result.openid, 'openid-1');
    assert.equal(result.accessToken, 'access-new');
    assert.equal(result.refreshToken, 'refresh-new');
    assert.equal(result.loginBuffer, 'old-login-buffer', '只滚 token 不替换原登录缓冲');
    assert.equal(result.expiresIn, 7200);
    assert.equal(result.expiresAt, NOW + 7200 * 1000);
    assert.equal(result.observedAt, NOW);
    assert.equal(result.rotated, true);
    assert.equal(result.hostAppId, HOST);
    assert.deepEqual(result.providerData, { guid: GUID });
    assert.deepEqual(persisted, result, '返回前必须先通过回调交出含新 token 的检查点');
});

test('应用宝2只滚 token：兼容 camelCase/嵌套 data 响应，未返回新 refresh token 时沿用旧值并标记未轮换', async t => {
    const calls = installFetch(t, async () => jsonReply({
        code: 0,
        data: {
            userInfo: {
                accessToken: 'access-camel',
                expiresIn: 1800,
            },
        },
    }));
    const result = await refreshAppstore2OAuthToken(
        { openid: 'openid-1', refreshToken: 'refresh-keep', accessToken: 'access-old' },
        { now: () => NOW },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.get('cookie'), 'openid=openid-1; accesstoken=access-old; refreshtoken=refresh-keep');
    assert.equal(result.openid, 'openid-1');
    assert.equal(result.accessToken, 'access-camel');
    assert.equal(result.refreshToken, 'refresh-keep');
    assert.equal(result.expiresIn, 1800);
    assert.equal(result.expiresAt, NOW + 1800 * 1000);
    assert.equal(result.refreshedAt, NOW);
    assert.equal(result.refreshTokenRotated, false);
});

test('应用宝2 token 续期失败：仅 -109 回退，最终拒绝按恢复策略分类且不误重试', async t => {
    let scenario = 'both109';
    const calls = installFetch(t, async () => {
        if (scenario === 'both109') return jsonReply({ code: -109, msg: 'refresh token revoked' });
        if (scenario === 'access') return jsonReply({ code: -101, msg: 'access token invalid' });
        if (scenario === 'http503') return reply('gateway unavailable', { status: 503 });
        if (scenario === 'badJson') return reply('not-json');
        throw new Error(`unexpected scenario ${scenario}`);
    });

    await assert.rejects(
        () => refreshAppstore2OAuthToken({ openid: 'openid-1', refreshToken: 'rt-1' }, { now: () => NOW }),
        error => {
            assert.equal(error.wxStage, 'refresh_token');
            assert.match(error.message, /code=-109/);
            const classified = classifyProtocolError(error);
            assert.equal(classified.kind, 'refresh_rejected');
            assert.equal(classified.definitive, true);
            return true;
        },
    );
    assert.deepEqual(calls.map(call => call.url.href), [
        APPSTORE2_REFRESH_TOKEN_URL,
        APPSTORE2_CHECK_LOGIN_URL,
    ]);

    calls.length = 0;
    scenario = 'access';
    await assert.rejects(
        () => refreshAppstore2OAuthToken({ openid: 'openid-1', refreshToken: 'rt-1' }, { now: () => NOW }),
        error => {
            const classified = classifyProtocolError(error);
            assert.equal(classified.kind, 'access_rejected');
            assert.equal(classified.definitive, false);
            assert.match(error.message, /code=-101/);
            return true;
        },
    );
    assert.equal(calls.length, 1, '非 -109 不得回退第二个端点');

    calls.length = 0;
    scenario = 'http503';
    await assert.rejects(
        () => refreshAppstore2OAuthToken({ openid: 'openid-1', refreshToken: 'rt-1' }, { now: () => NOW }),
        error => {
            assert.equal(error.wxStage, 'refresh_token');
            assert.equal(error.wxCode, 503);
            assert.match(error.message, /Unable to refresh WeChat token \(HTTP 503\)/);
            return true;
        },
    );
    assert.equal(calls.length, 1, 'HTTP 失败不切换端点');

    calls.length = 0;
    scenario = 'badJson';
    await assert.rejects(
        () => refreshAppstore2OAuthToken({ openid: 'openid-1', refreshToken: 'rt-1' }, { now: () => NOW }),
        /Unable to parse WeChat token refresh response/,
    );
    assert.equal(calls.length, 1);

    calls.length = 0;
    scenario = 'none';
    await assert.rejects(
        () => refreshAppstore2OAuthToken({ openid: 'openid-1', refreshToken: '' }, { now: () => NOW }),
        /缺少刷新凭证（refresh token）/,
    );
    assert.equal(calls.length, 0, '缺少 refresh token 时不得发网络请求');
});

test('应用宝2完整刷新：先通过 onRotated 落盘新 token 检查点，再带新凭据获取新 loginBuffer', async t => {
    let persisted = null;
    let bufferCalls = 0;
    const calls = installFetch(t, async ({ url, init, headers }) => {
        const payload = String(init.body);
        if (url.href === APPSTORE2_REFRESH_TOKEN_URL) {
            assert.equal(init.method, 'POST');
            assert.equal(headers.get('cookie'), 'openid=openid-1; accesstoken=access-old; refreshtoken=refresh-old');
            assertSignedHeaders({ headers }, {
                business: 'pc_yyb_auth',
                accessKey: LOGIN_BUFFER_ACCESS_KEY,
                payload,
            });
            return jsonReply({
                code: 0,
                user_info: {
                    access_token: 'access-2',
                    refresh_token: 'refresh-2',
                    expires_in: 3600,
                },
            });
        }
        if (url.href === APPSTORE2_LOGIN_BUFFER_URL) {
            bufferCalls += 1;
            assert.equal(init.method, 'POST');
            assert.ok(persisted, '换 buffer 前必须先回调落盘检查点');
            assert.equal(persisted.refreshToken, 'refresh-2');
            assert.equal(persisted.accessToken, 'access-2');
            assert.equal(persisted.loginBuffer, 'old-login-buffer', '检查点保留旧 buffer，等新 buffer 成功再替换');
            assert.equal(persisted.rotated, true);
            assert.equal(headers.get('cookie'), 'openid=openid-1; accesstoken=access-2; refreshtoken=refresh-2');
            assertSignedHeaders({ headers }, {
                business: 'pc_yyb_auth',
                accessKey: LOGIN_BUFFER_ACCESS_KEY,
                payload,
            });
            const parsed = JSON.parse(payload);
            assert.deepEqual(parsed.extInfo.listS.access_token.value, ['access-2']);
            assert.deepEqual(parsed.extInfo.listS.unionid.value, ['openid-1']);
            return jsonReply({
                code: 0,
                ext_info: { list_s: { login_buffer: { value: [makeLoginBuffer('ticket-2')] } } },
            });
        }
        throw new Error(`unexpected refresh request ${url.href}`);
    });
    const events = [];
    const service = new WxLoginService();
    const result = await service.refreshLoginBuffer(makeSnapshot(), {
        now: () => NOW,
        onCredentialsRefreshed: checkpoint => {
            persisted = checkpoint;
            events.push('persist');
            assert.equal(bufferCalls, 0, '落盘必须先于换 buffer');
        },
    });

    assert.deepEqual(events, ['persist']);
    assert.equal(bufferCalls, 1);
    assert.deepEqual(calls.map(call => call.url.href), [
        APPSTORE2_REFRESH_TOKEN_URL,
        APPSTORE2_LOGIN_BUFFER_URL,
    ]);
    assert.equal(result.provider, 'appstore2');
    assert.equal(result.openid, 'openid-1');
    assert.equal(result.accessToken, 'access-2');
    assert.equal(result.refreshToken, 'refresh-2');
    assert.equal(result.loginBuffer, makeLoginBuffer('ticket-2'));
    assert.equal(result.hostAppId, HOST);
    assert.equal(result.loginType, 'WX');
    assert.equal(result.expiresIn, 3600);
    assert.equal(result.expiresAt, NOW + 3600 * 1000);
    assert.equal(result.observedAt, NOW);
    assert.equal(result.rotated, true);
    assert.deepEqual(result.providerData, { guid: GUID });
});

test('应用宝2完整刷新：换 buffer 失败后新 token 检查点仍可落盘并附在错误上', async t => {
    let persisted = null;
    let bufferCalls = 0;
    installFetch(t, async ({ url }) => {
        if (url.href === APPSTORE2_REFRESH_TOKEN_URL) {
            return jsonReply({
                code: 0,
                user_info: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 7200 },
            });
        }
        if (url.href === APPSTORE2_LOGIN_BUFFER_URL) {
            bufferCalls += 1;
            assert.ok(persisted, '换 buffer 前已落盘轮换结果');
            assert.equal(persisted.refreshToken, 'refresh-2');
            assert.equal(persisted.loginBuffer, 'old-login-buffer');
            return reply('gateway unavailable', { status: 500 });
        }
        throw new Error(`unexpected refresh request ${url.href}`);
    });
    let caught;
    try {
        await new WxLoginService().refreshLoginBuffer(makeSnapshot(), {
            now: () => NOW,
            onCredentialsRefreshed: checkpoint => {
                persisted = checkpoint;
            },
        });
    } catch (error) {
        caught = error;
    }
    assert.ok(caught instanceof WxCredentialRefreshError);
    assert.match(caught.message, /Unable to obtain WeChat login buffer \(HTTP 500\)/);
    assert.equal(bufferCalls, 1);
    assert.ok(persisted);
    assert.equal(persisted.accessToken, 'access-2');
    assert.equal(persisted.refreshToken, 'refresh-2');
    assert.equal(persisted.loginBuffer, 'old-login-buffer');
    assert.equal(persisted.rotated, true);
    assert.deepEqual(caught.rotatedCredential, persisted, '错误对象保留已轮换 token 检查点供调用方恢复');
});

test('应用宝2完整刷新：取消发生在换 buffer 前时只保留已轮换 token，不再发第二请求', async t => {
    const calls = installFetch(t, async ({ url }) => {
        assert.equal(url.href, APPSTORE2_REFRESH_TOKEN_URL, '取消后不得请求 loginBuffer');
        return jsonReply({
            code: 0,
            user_info: { access_token: 'access-cancel', refresh_token: 'refresh-cancel', expires_in: 7200 },
        });
    });
    let persisted = null;
    let caught;
    try {
        await new WxLoginService().refreshLoginBuffer(makeSnapshot(), {
            now: () => NOW,
            shouldContinue: () => false,
            onCredentialsRefreshed: checkpoint => {
                persisted = checkpoint;
            },
        });
    } catch (error) {
        caught = error;
    }
    assert.equal(calls.length, 1);
    assert.ok(caught instanceof WxCredentialRefreshError);
    assert.match(caught.message, /微信凭证刷新已取消/);
    assert.ok(persisted);
    assert.equal(persisted.refreshToken, 'refresh-cancel');
    assert.equal(persisted.loginBuffer, 'old-login-buffer');
    assert.equal(persisted.rotated, true);
    assert.deepEqual(caught.rotatedCredential, persisted);
});

test('应用宝2直接渠道刷新：buffer 失败错误附 rotated，onRotated 在新 buffer 前仅调用一次', async t => {
    installFetch(t, async ({ url }) => {
        if (url.href === APPSTORE2_REFRESH_TOKEN_URL) {
            return jsonReply({
                code: 0,
                user_info: { access_token: 'access-direct', refresh_token: 'refresh-direct', expires_in: 7200 },
            });
        }
        if (url.href === APPSTORE2_LOGIN_BUFFER_URL) return reply('temporarily unavailable', { status: 503 });
        throw new Error(`unexpected request ${url.href}`);
    });
    const rotatedCalls = [];
    let caught;
    try {
        await getChannel('appstore2').refresh(makeChannelCredential(), {
            jar: new CookieJar(),
            state: '',
            now: () => NOW,
            onRotated: credential => {
                rotatedCalls.push(credential);
            },
        });
    } catch (error) {
        caught = error;
    }
    assert.equal(rotatedCalls.length, 1);
    assert.equal(rotatedCalls[0].accessToken, 'access-direct');
    assert.equal(rotatedCalls[0].refreshToken, 'refresh-direct');
    assert.equal(rotatedCalls[0].loginBuffer, 'old-login-buffer');
    assert.ok(caught);
    assert.equal(caught.wxStage, 'login_buffer');
    assert.equal(caught.wxCode, 503);
    assert.deepEqual(caught.rotated, {
        openid: 'openid-1',
        accessToken: 'access-direct',
        refreshToken: 'refresh-direct',
        expiresIn: 7200,
        expiresAt: NOW + 7200 * 1000,
        refreshedAt: NOW,
    });
});

test('旧应用宝不暴露只滚 token 能力，应用宝2同时暴露完整与仅 token 刷新', async t => {
    const calls = installFetch(t, async ({ url }) => {
        throw new Error(`must not call network for unsupported old channel: ${url.href}`);
    });
    const legacy = getChannel('appstore');
    assert.equal(typeof legacy.refresh, 'function');
    assert.equal(legacy.refreshTokensOnly, undefined, '旧应用宝不能暴露新的 token-only 路径');
    const appstore2 = getChannel('appstore2');
    assert.equal(typeof appstore2.refresh, 'function');
    assert.equal(typeof appstore2.refreshTokensOnly, 'function');
    await assert.rejects(
        () => new WxLoginService().refreshOAuthToken(makeSnapshot({ provider: 'appstore' }), { now: () => NOW }),
        /应用宝渠道不支持只滚动 token/,
    );
    assert.equal(calls.length, 0);
});

test('应用宝2凭据库：轮换更新沿用指纹解除阻断，扫码重新绑定后 provider 与 guid 保持独立', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-appstore2-refresh-store-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'data', 'wx-credentials.json');
    const store = createWxCredentialStore({ filePath, now: () => NOW });
    const initial = makeSnapshot();
    store.set('acct-2', initial);
    store.markBlocked('acct-2');
    assert.equal(store.isBlocked('acct-2'), true);

    store.set('acct-2', {
        ...initial,
        accessToken: 'access-rotated',
        refreshToken: 'refresh-rotated',
        observedAt: NOW + 1000,
    });
    const rotated = store.get('acct-2');
    assert.equal(rotated.provider, 'appstore2');
    assert.equal(rotated.refreshToken, 'refresh-rotated');
    assert.equal(store.isBlocked('acct-2'), false, '新 token 改变凭据指纹后沿用旧阻断自动解除');

    const handoff = createCredentialHandoff({ now: () => NOW + 2000 });
    const rebound = {
        ...initial,
        loginBuffer: makeLoginBuffer('rebound-ticket'),
        accessToken: 'access-rebound',
        refreshToken: 'refresh-rebound',
        observedAt: NOW + 3000,
        provider: 'appstore2',
        providerData: { guid: GUID },
    };
    assert.equal(handoff.register('rebind-code', rebound), true);
    const status = bindWxCredentialFromCode('acct-2', 'rebind-code', {
        platform: 'wx',
        wxid: rebound.openid,
    }, {
        credentialStore: store,
        credentialHandoff: handoff,
        findAccount: () => ({ id: 'acct-2', platform: 'wx' }),
    });
    assert.equal(status.bound, true);
    assert.equal(status.provider, 'appstore2');
    assert.equal(status.credentialReady, true);
    assert.equal(status.autoReconnect, true);
    assert.equal(store.get('acct-2').loginBuffer, rebound.loginBuffer);
    assert.equal(store.get('acct-2').refreshToken, 'refresh-rebound');
    assert.deepEqual(store.get('acct-2').providerData, { guid: GUID });
    assert.equal(handoff.consume('rebind-code'), null);
});
