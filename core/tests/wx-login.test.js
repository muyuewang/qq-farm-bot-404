const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { WxLoginService } = require('../dist/services/wx-login/service');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { loginBufferHostAppId } = require('../dist/services/wx-login/channels/types');

const APPSTORE_HOST = 'wxd44977328b36e647';

function pbBytes(field, value) {
    const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    const tag = Buffer.from([(field << 3) | 2]);
    return Buffer.concat([tag, Buffer.from([body.length]), body]);
}

/** 生成一个结构合法的 loginBuffer：1=ticket 2=device 3=hostAppId。 */
function makeLoginBuffer(hostAppId, ticket = 'ticket') {
    return Buffer.concat([
        pbBytes(1, Buffer.from(ticket)),
        pbBytes(2, Buffer.alloc(6, 0x22)),
        pbBytes(3, hostAppId),
    ]).toString('base64');
}

function makeSession(jar, overrides = {}) {
    jar.set('yybadaccess.3g.qq.com', 'openid', 'openid-value');
    jar.set('yybadaccess.3g.qq.com', 'accesstoken', 'access-token-value');
    jar.set('yybadaccess.3g.qq.com', 'refreshtoken', 'refresh-token-value');
    return {
        channel: 'appstore',
        state: 'a'.repeat(32),
        jar,
        uuid: 'uuid',
        oauthCode: 'oauth-code',
        ...overrides,
    };
}

test('应用宝 confirm 通过回调 cookie 取凭据并换取 loginBuffer', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    const responses = [
        '{}',
        JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: [makeLoginBuffer(APPSTORE_HOST)] } } } }),
        JSON.stringify({ code: 0, nick_name: 'wechat-nickname' }),
    ];

    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const body = responses.shift();
        assert.notEqual(body, undefined);
        return {
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => Buffer.from(body),
        };
    };

    try {
        const session = makeSession(new CookieJar());
        const result = await new WxLoginService().confirm(session);

        assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
            '/pc_yyb/pcyyb_oauth',
            '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth',
            '/pc_yyb/pcyyb_get_user_info',
        ]);
        assert.equal(result.credential.provider, 'appstore');
        assert.equal(result.credential.hostAppId, APPSTORE_HOST);
        assert.equal(result.credential.refreshToken, 'refresh-token-value');
        assert.equal(session.nickname, 'wechat-nickname');
        // OAuth 网关校验：桌面客户端 UA、微信 Referer、guid 头、state 与 Cookie guid 一致。
        const callbackHeaders = calls[0].init.headers;
        assert.equal(callbackHeaders.get('User-Agent'), 'YYBAppClient/5.10.8200.6949');
        assert.equal(callbackHeaders.get('Referer'), 'https://open.weixin.qq.com/');
        assert.equal(callbackHeaders.get('Ual-Access-Guid'), 'a'.repeat(32));
        assert.match(callbackHeaders.get('Cookie'), /guid=a{32}/);
        assert.match(String(calls[0].url), /[?&]state=a{32}$/);
        // guid 随凭据留痕，供会话审计与风控。
        assert.equal(session.providerData?.guid, 'a'.repeat(32));
        const infoHeaders = calls[2].init.headers;
        const timestamp = infoHeaders.get('Ual-Access-Timestamp');
        const nonce = infoHeaders.get('Ual-Access-Nonce');
        assert.equal(infoHeaders.get('Ual-Access-Access-Token'), 'access-token-value');
        assert.equal(infoHeaders.get('Ual-Access-Openid'), 'openid-value');
        assert.equal(
            infoHeaders.get('Ual-Access-Signature'),
            crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex'),
        );
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('应用宝 403 明确提示授权回调失败，不再暴露裸 HTTP 状态', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        status: 403,
        headers: new Headers(),
        arrayBuffer: async () => Buffer.from(JSON.stringify({ code: -107, msg: 'RC_NO_AUTH_ERR' })),
    });
    try {
        await assert.rejects(
            () => new WxLoginService().confirm(makeSession(new CookieJar())),
            error => {
                assert.match(error.message, /应用宝微信授权回调失败/);
                return true;
            },
        );
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('loginBuffer 宿主声明可解析，未知渠道票据会被拒绝', async () => {
    const buffer = makeLoginBuffer('wx0dbc1ae97f156c38', 'ticket-x');
    assert.equal(loginBufferHostAppId(buffer), 'wx0dbc1ae97f156c38');

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        status: 200,
        headers: new Headers(),
        arrayBuffer: async () => Buffer.from(JSON.stringify({ code: 200, data: Buffer.from('not-a-buffer').toString('base64') })),
    });
    try {
        const service = new WxLoginService();
        const session = { channel: 'ldplayer', state: 's', jar: new CookieJar(), uuid: 'u', oauthCode: 'c' };
        await assert.rejects(() => service.confirm(session), /雷电模拟器换取登录票据失败/);
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});
