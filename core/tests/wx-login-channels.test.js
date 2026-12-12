const test = require('node:test');
const assert = require('node:assert/strict');

const { getChannel, listChannels, defaultChannel, CHANNELS, isChannelAvailable } = require('../dist/services/wx-login/channels/registry');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { pbBytes, pbVarint } = require('../dist/services/wx-login/channels/pb');
const { guidRegistrar, newAppStoreGuid, YYB_CLIENT_UA, WEIXIN_REFERER } = require('../dist/services/wx-login/channels/appstore');
const { encodeClientFrame, parseWsUrl } = require('../dist/services/wx-login/channels/ws');
const { ChannelExchangeError } = require('../dist/services/wx-login/channels/types');
const { describeChannelError } = require('../dist/services/wx-login/service');

/** 替换 guid 注册入口为桩，测试不连真实 WebSocket 网关。 */
function stubGuidRegistrar(task) {
    const original = guidRegistrar.current;
    const registered = [];
    guidRegistrar.current = async (guid) => { registered.push(guid); };
    return Promise.resolve(task()).finally(() => { guidRegistrar.current = original; }).then((value) => ({ value, registered }));
}

function makeLoginBuffer(hostAppId, ticket = 'ticket') {
    return Buffer.concat([
        pbBytes(1, Buffer.from(ticket)),
        pbBytes(2, Buffer.alloc(6, 0x22)),
        pbBytes(3, hostAppId),
    ]).toString('base64');
}

function jsonResponse(body) {
    return { status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from(body) };
}

test('渠道注册表按默认优先排序，应用宝恢复可用', () => {
    const ids = listChannels().map(item => item.id);
    assert.deepEqual(ids, ['appstore', 'gameassist', 'ldplayer', 'qbbrowser', 'pcmgr']);
    assert.equal(defaultChannel(), 'appstore');
    assert.equal(getChannel().id, 'appstore');
    assert.equal(getChannel('ldplayer').canRefresh, false);
    assert.equal(getChannel('appstore').canRefresh, true);
    assert.deepEqual(
        Object.fromEntries(listChannels().map(item => [item.id, item.available])),
        { gameassist: true, ldplayer: true, appstore: true, qbbrowser: false, pcmgr: false },
    );
    assert.equal(isChannelAvailable('gameassist'), true);
    assert.equal(isChannelAvailable('ldplayer'), true);
    assert.equal(isChannelAvailable('qbbrowser'), false);
    assert.equal(isChannelAvailable('pcmgr'), false);
    assert.equal(isChannelAvailable('appstore'), true);
    assert.equal(isChannelAvailable('unknown'), false);
    assert.equal(getChannel('unknown').id, 'appstore');
    assert.equal(CHANNELS.pcmgr.hostAppId, 'wx5cd60c5d4817a188');
});

test('各渠道 OAuth 参数符合渠道要求', () => {
    const gameassist = getChannel('gameassist').buildOAuth();
    const url = new URL(gameassist.url);
    assert.equal(url.searchParams.get('appid'), 'wxef99873dbfab493c');
    assert.match(url.searchParams.get('scope'), /snsapi_runtime_pcsdk/);
    assert.match(gameassist.state, /^\d+$/, 'gameassist state must be numeric');
    assert.match(url.searchParams.get('redirect_uri'), /syzslogin\/syzs_oauth/);

    const qb = new URL(getChannel('qbbrowser').buildOAuth().url);
    assert.equal(qb.searchParams.get('appid'), 'wx0dbc1ae97f156c38');
    assert.equal(qb.searchParams.get('redirect_uri'), 'https://go.browser.qq.com/wx-login.html');
    assert.match(qb.searchParams.get('scope'), /snsapi_runtime_pcsdk/);

    const pcmgr = new URL(getChannel('pcmgr').buildOAuth().url);
    assert.equal(pcmgr.searchParams.get('appid'), 'wx5cd60c5d4817a188');
    assert.equal(pcmgr.searchParams.get('redirect_uri'), 'https://security.guanjia.qq.com/login');
});

test('Cookie 罐按域隔离，父域 cookie 可被子域读取', () => {
    const jar = new CookieJar();
    const headers = new Headers();
    headers.append('set-cookie', 'openid=oid; Path=/; Domain=.qq.com');
    headers.append('set-cookie', 'scoped=value; Path=/');
    jar.absorb('https://yybadaccess.3g.qq.com/any', headers);
    assert.equal(jar.get('yybadaccess.3g.qq.com', 'openid'), 'oid');
    assert.equal(jar.get('other.qq.com', 'openid'), 'oid');
    assert.equal(jar.get('example.com', 'openid'), undefined);
    assert.equal(jar.get('yybadaccess.3g.qq.com', 'scoped'), 'value');
    assert.equal(jar.get('other.qq.com', 'scoped'), undefined);
});

test('Cookie 罐去掉带双引号的值外层引号', () => {
    const jar = new CookieJar();
    const headers = new Headers();
    headers.append('set-cookie', 'scope="snsapi_login,snsapi_runtime_pcsdk"; Path=/');
    headers.append('set-cookie', 'guid="abc123"; Path=/');
    jar.absorb('https://yybadaccess.3g.qq.com/any', headers);
    assert.equal(jar.get('yybadaccess.3g.qq.com', 'scope'), 'snsapi_login,snsapi_runtime_pcsdk');
    assert.equal(jar.get('yybadaccess.3g.qq.com', 'guid'), 'abc123');
});

test('应用宝：guid 先注册再进 OAuth 地址，state 就是 guid', async () => {
    const { value: spec, registered } = await stubGuidRegistrar(async () => getChannel('appstore').buildOAuth());
    assert.equal(registered.length, 1);
    assert.match(registered[0], /^[0-9a-f]{32}$/);
    const url = new URL(spec.url);
    assert.equal(url.searchParams.get('appid'), 'wxd44977328b36e647');
    assert.match(url.searchParams.get('redirect_uri'), /pcyyb_oauth/);
    assert.equal(url.searchParams.get('state'), registered[0], 'OAuth state 必须等于注册的 guid');
    assert.equal(spec.state, registered[0]);
    assert.equal(url.searchParams.get('fast_login'), '1');
});

test('应用宝 guid 与客户端常量形态', () => {
    assert.match(newAppStoreGuid(), /^[0-9a-f]{32}$/);
    assert.notEqual(newAppStoreGuid(), newAppStoreGuid(), '每次扫码用新 guid');
    assert.equal(YYB_CLIENT_UA, 'YYBAppClient/5.10.8200.6949');
    assert.equal(WEIXIN_REFERER, 'https://open.weixin.qq.com/');
});

test('guid 注册与 state 校验失败转成可操作的中文提示', () => {
    const channel = getChannel('appstore');
    const noPong = new ChannelExchangeError('appstore', 'guid_register', 'WeChat client GUID registration did not receive pong');
    assert.match(describeChannelError(channel, noPong), /扫码会话激活未收到网关应答/);
    const badState = new ChannelExchangeError('appstore', 'oauth_callback', 'WeChat authorization state is invalid');
    assert.match(describeChannelError(channel, badState), /状态校验失败，请重新打开二维码/);
});

test('WebSocket 帧编码与 URL 解析', () => {
    const frame = encodeClientFrame(0x9, Buffer.from('{"guid":"ab"}'));
    assert.equal(frame[0], 0x89);
    assert.equal(frame[1] & 0x80, 0x80, '客户端帧必须带掩码');
    assert.equal(frame[1] & 0x7f, 13);
    assert.equal(frame.length, 2 + 4 + 13);
    const long = encodeClientFrame(0x9, Buffer.alloc(300));
    assert.equal(long[1] & 0x7f, 126);
    assert.equal(long.readUInt16BE(2), 300);
    const parsed = parseWsUrl('wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe');
    assert.deepEqual(parsed, { host: 'yybadaccessuse.3g.qq.com', port: 443, path: '/pcyyb/subscribe', tls: true });
    assert.deepEqual(parseWsUrl('ws://localhost:9000/x?a=1'), { host: 'localhost', port: 9000, path: '/x?a=1', tls: false });
    assert.throws(() => parseWsUrl('http://example.com'), /unsupported WebSocket scheme/);
});

test('雷电换票据直接产出 loginBuffer，并派生稳定标识', async () => {
    const originalFetch = globalThis.fetch;
    const buffer = makeLoginBuffer('wx56135c126042c9e7');
    globalThis.fetch = async () => jsonResponse(JSON.stringify({ code: 200, data: buffer }));
    try {
        const credential = await getChannel('ldplayer').exchange('code-value', { jar: new CookieJar(), state: 's' });
        assert.equal(credential.loginBuffer, buffer);
        assert.equal(credential.provider, 'ldplayer');
        assert.equal(credential.hostAppId, 'wx56135c126042c9e7');
        assert.equal(credential.refreshToken, '');
        assert.match(credential.openid, /^ld:[0-9a-f]{16}$/);
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('雷电票据宿主不一致时拒绝', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => jsonResponse(JSON.stringify({ code: 200, data: makeLoginBuffer('wx0dbc1ae97f156c38') }));
    try {
        await assert.rejects(
            () => getChannel('ldplayer').exchange('code-value', { jar: new CookieJar(), state: 's' }),
            /unexpected host app id/,
        );
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('QQ 浏览器 WXAuth 走 PBProxy 帧，再换 loginBuffer', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    const authBody = Buffer.concat([
        pbBytes(1, pbVarint(1, 0)),
        pbBytes(2, 'openid-qb'),
        pbBytes(3, 'refresh-qb'),
        pbBytes(4, 'access-qb'),
        pbVarint(5, 7200),
        pbBytes(7, 'union-qb'),
    ]);
    // 真网关会省略取值为 0 的 proto3 字段，这里刻意不写 f5/f7 以覆盖该分支。
    const envelope = Buffer.concat([
        pbVarint(1, 100),
        pbBytes(2, 'trpc.mtt.wx_auth.wx_auth'),
        pbBytes(3, 'WXAuth'),
        pbBytes(4, authBody),
    ]);
    const frame = Buffer.alloc(4 + envelope.length);
    frame.writeUInt32BE(frame.length, 0);
    envelope.copy(frame, 4);

    const buffer = makeLoginBuffer('wx0dbc1ae97f156c38');
    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url).startsWith('https://pbprxpc.qq.com/'))
            return { status: 200, headers: new Headers(), arrayBuffer: async () => frame };
        return jsonResponse(JSON.stringify({ login_buffer: buffer }));
    };
    try {
        const credential = await getChannel('qbbrowser').exchange('wx-code', { jar: new CookieJar(), state: 's' });
        assert.equal(credential.provider, 'qbbrowser');
        assert.equal(credential.openid, 'openid-qb');
        assert.equal(credential.unionid, 'union-qb');
        assert.equal(credential.refreshToken, 'refresh-qb');
        assert.equal(credential.accessToken, 'access-qb');
        assert.equal(credential.expiresIn, 7200);
        assert.equal(credential.hostAppId, 'wx0dbc1ae97f156c38');

        const sent = Buffer.from(await calls[0].init.body);
        assert.equal(sent.readUInt32BE(0), sent.length);
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('手游助手回调 JSON 可解析，并复用应用宝取票据接口', async () => {
    const originalFetch = globalThis.fetch;
    const buffer = makeLoginBuffer('wxd44977328b36e647');
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url).includes('syzs_oauth')) {
            return jsonResponse(JSON.stringify({
                openId: 'openid-syzs',
                accessToken: 'access-syzs',
                refreshToken: 'refresh-syzs',
                scope: 'snsapi_login,snsapi_runtime_pcsdk',
                expireTime: Math.floor(Date.now() / 1000) + 3600,
            }));
        }
        return jsonResponse(JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: [buffer] } } } }));
    };
    try {
        const credential = await getChannel('gameassist').exchange('wx-code', { jar: new CookieJar(), state: '123' });
        assert.equal(credential.openid, 'openid-syzs');
        assert.equal(credential.refreshToken, 'refresh-syzs');
        assert.equal(credential.hostAppId, 'wxd44977328b36e647');
        assert.equal(credential.provider, 'gameassist');
        assert.ok(credential.expiresIn > 3000 && credential.expiresIn <= 3600);
        assert.match(String(calls[1].url), /pcyyb_get_wx_login_buffer_auth/);
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('手游助手回调缺少运行时授权时拒绝', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => jsonResponse(JSON.stringify({
        openId: 'openid-syzs',
        accessToken: 'access-syzs',
        scope: 'snsapi_login',
    }));
    try {
        await assert.rejects(
            () => getChannel('gameassist').exchange('wx-code', { jar: new CookieJar(), state: '1' }),
            /missing snsapi_runtime_pcsdk scope/,
        );
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});
