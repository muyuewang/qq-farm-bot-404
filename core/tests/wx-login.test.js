const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 设备身份会落盘；测试用临时文件，不读写真实的 core/data。
process.env.WX_DEVICE_IDENTITY_FILE = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'wx-identity-')), 'device-identity.json');

const { WxLoginService } = require('../dist/services/wx-login/service');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { loginBufferHostAppId } = require('../dist/services/wx-login/channels/types');
const { YYB_CLIENT_UA } = require('../dist/services/wx-login/channels/appstore');
const { getAppstoreDeviceCookies, getDeviceGuid, seedDeviceCookies } = require('../dist/services/wx-login/channels/device-identity');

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

/** 造一个带 set-cookie 的 fetch 响应（httpRequest 会自己吸进 CookieJar）。 */
function reply(body, cookies = [], status = 200) {
    const headers = new Headers();
    for (const cookie of cookies) headers.append('set-cookie', cookie);
    return {
        status,
        headers,
        arrayBuffer: async () => Buffer.from(body),
    };
}

test('应用宝 confirm 通过回调 cookie 取凭据并换取 loginBuffer', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    const responses = [
        () => reply('{"code":0,"msg":"RC_SUCCESS"}', [
            'openid=openid-value; Path=/; Domain=.qq.com',
            'accesstoken=access-token-value; Path=/; Domain=.qq.com',
            'refreshtoken=refresh-token-value; Path=/; Domain=.qq.com',
        ], 302),
        () => reply(JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: [makeLoginBuffer(APPSTORE_HOST)] } } } })),
        () => reply(JSON.stringify({ code: 0, nick_name: 'wechat-nickname' })),
    ];

    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const next = responses.shift();
        assert.notEqual(next, undefined);
        return next();
    };

    try {
        const jar = new CookieJar();
        seedDeviceCookies(jar, getAppstoreDeviceCookies());
        const guid = getDeviceGuid();
        const session = makeSession(jar, { state: guid });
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
        // OAuth 网关校验：桌面客户端 UA、微信 Referer、state=设备 guid、qq.com 设备 Cookie 全套；
        // 不再额外发 Ual-Access-* 请求头（官方客户端回调请求里也没有）。
        const callbackHeaders = calls[0].init.headers;
        const callbackCookie = callbackHeaders.get('Cookie') || '';
        assert.equal(callbackHeaders.get('User-Agent'), YYB_CLIENT_UA);
        assert.equal(callbackHeaders.get('Referer'), 'https://open.weixin.qq.com/');
        assert.equal(callbackHeaders.get('Sec-Fetch-Dest'), 'iframe');
        assert.equal(callbackHeaders.get('Ual-Access-Guid'), null);
        assert.match(callbackCookie, new RegExp(`guid=${guid}`));
        assert.match(callbackCookie, /qimei36=/);
        assert.match(callbackCookie, /_qimei_fingerprint=/);
        assert.match(callbackCookie, /appid=wxd44977328b36e647/);
        assert.match(callbackCookie, /androws_version=5\.10\.8100\.6910/);
        assert.match(String(calls[0].url), new RegExp(`[?&]state=${guid}$`));
        // guid 随凭据留痕，供会话审计与风控。
        assert.equal(session.providerData?.guid, guid);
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

test('轮询走 lp 域名，带官方 last 参数与渠道请求头', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    const bodies = [
        "window.wx_errcode=408;window.wx_code='';",
        "window.wx_errcode=404;window.wx_code='';",
        "window.wx_errcode=405;window.wx_code='wx-code';",
    ];
    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        return reply(bodies.shift());
    };
    try {
        const session = {
            channel: 'appstore',
            state: 'c'.repeat(32),
            jar: new CookieJar(),
            uuid: 'uuid-value',
            requestHeaders: { 'User-Agent': YYB_CLIENT_UA, 'Referer': 'https://pc.syzs.qq.com/' },
        };
        const service = new WxLoginService();
        assert.equal(await service.poll(session), 'waiting');
        assert.equal(await service.poll(session), 'scanned');
        assert.equal(await service.poll(session), 'authorized');
        assert.equal(session.oauthCode, 'wx-code');
        assert.equal(new URL(calls[0].url).host, 'lp.open.weixin.qq.com');
        assert.equal(new URL(calls[0].url).searchParams.has('last'), false);
        assert.equal(new URL(calls[1].url).searchParams.has('last'), false, '408 等待态不能带 last');
        assert.equal(new URL(calls[2].url).searchParams.get('last'), '404');
        assert.equal(calls[2].init.headers.get('User-Agent'), YYB_CLIENT_UA);
        assert.equal(calls[2].init.headers.get('Referer'), 'https://open.weixin.qq.com/');
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('应用宝 403 明确提示授权回调失败，并带上 HTTP 状态', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => reply('', [], 403);
    try {
        await assert.rejects(
            () => new WxLoginService().confirm(makeSession(new CookieJar())),
            error => {
                assert.match(error.message, /应用宝微信授权回调失败（HTTP 403）/);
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
