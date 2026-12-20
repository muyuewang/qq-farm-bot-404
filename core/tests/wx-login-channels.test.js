const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 设备身份会落盘；测试用临时文件，不读写真实的 core/data。
process.env.WX_DEVICE_IDENTITY_FILE = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'wx-identity-')), 'device-identity.json');

const { getChannel, listChannels, defaultChannel, CHANNELS, isChannelAvailable } = require('../dist/services/wx-login/channels/registry');
const { CookieJar } = require('../dist/services/wx-login/channels/http');
const { pbBytes, pbVarint } = require('../dist/services/wx-login/channels/pb');
const { guidRegistrar, newAppStoreGuid, YYB_CLIENT_UA, WEIXIN_REFERER } = require('../dist/services/wx-login/channels/appstore');
const { SYZS_CLIENT_UA } = require('../dist/services/wx-login/channels/gameassist');
const {
    getDeviceGuid,
    getDeviceIdentity,
    getAppstoreDeviceCookies,
    getGameassistDeviceCookies,
    resetDeviceIdentityCache,
} = require('../dist/services/wx-login/channels/device-identity');
const { encodeClientFrame, parseWsUrl } = require('../dist/services/wx-login/channels/ws');
const { ChannelExchangeError } = require('../dist/services/wx-login/channels/types');
const { WxLoginService, describeChannelError } = require('../dist/services/wx-login/service');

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
    assert.deepEqual(ids, ['appstore', 'appstore2', 'gameassist', 'ldplayer', 'qbbrowser', 'pcmgr']);
    assert.equal(defaultChannel(), 'appstore');
    assert.equal(getChannel().id, 'appstore');
    assert.equal(getChannel('appstore').label, '应用宝');
    assert.equal(getChannel('appstore2').label, '应用宝2');
    assert.equal(getChannel('appstore2').hostAppId, 'wxd44977328b36e647');
    assert.equal(getChannel('appstore2').canRefresh, true);
    assert.equal(getChannel('ldplayer').canRefresh, false);
    assert.equal(getChannel('appstore').canRefresh, true);
    assert.deepEqual(
        Object.fromEntries(listChannels().map(item => [item.id, item.available])),
        { appstore: true, appstore2: false, gameassist: true, ldplayer: true, qbbrowser: false, pcmgr: false },
    );
    assert.equal(isChannelAvailable('gameassist'), true);
    assert.equal(isChannelAvailable('ldplayer'), true);
    assert.equal(isChannelAvailable('qbbrowser'), false);
    assert.equal(isChannelAvailable('pcmgr'), false);
    assert.equal(isChannelAvailable('appstore'), true);
    assert.equal(isChannelAvailable('appstore2'), false, '阶段 3～5 未完成前应用宝2保持不可用');
    assert.equal(isChannelAvailable('unknown'), false);
    assert.equal(getChannel('unknown').id, 'appstore');
    assert.equal(CHANNELS.pcmgr.hostAppId, 'wx5cd60c5d4817a188');
});

test('各渠道 OAuth 参数符合渠道要求', () => {
    const gameassist = getChannel('gameassist').buildOAuth();
    const url = new URL(gameassist.url);
    assert.equal(url.searchParams.get('appid'), 'wxef99873dbfab493c');
    assert.match(url.searchParams.get('scope'), /snsapi_runtime_pcsdk/);
    assert.match(gameassist.state, /^\d+\.\d{14}$/, 'gameassist state must be the official numeric float string');
    assert.match(url.searchParams.get('redirect_uri'), /syzslogin\/syzs_oauth/);
    assert.equal(gameassist.headers['User-Agent'], SYZS_CLIENT_UA);
    assert.equal(gameassist.headers['Referer'], 'https://pc.syzs.qq.com/');
    assert.equal(gameassist.cookies.guid, getDeviceGuid(), 'qr page / poll / callback need the device guid cookie');
    assert.equal(gameassist.cookies.appid, 'wxef99873dbfab493c');
    assert.deepEqual(gameassist.cookies, getGameassistDeviceCookies());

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

test('应用宝：OAuth state 为设备 guid，并带整套设备 Cookie', async () => {
    const spec = await getChannel('appstore').buildOAuth();
    const url = new URL(spec.url);
    assert.match(url.hostname, /open\.weixin\.qq\.com$/);
    assert.equal(url.searchParams.get('appid'), 'wxd44977328b36e647');
    assert.match(url.searchParams.get('redirect_uri'), /pcyyb_oauth/);
    assert.equal(url.searchParams.get('state'), getDeviceGuid(), 'appstore scan state must equal the device guid');
    assert.equal(spec.state, getDeviceGuid());
    assert.equal(url.searchParams.get('fast_login'), '1');
    assert.equal(url.searchParams.get('self_redirect'), 'true');
    assert.equal(spec.headers['User-Agent'], YYB_CLIENT_UA);
    assert.equal(spec.headers['Referer'], 'https://pc.yyb.qq.com/');
    assert.deepEqual(spec.cookies, getAppstoreDeviceCookies(), 'must carry the client qq.com device cookies');
    assert.equal(spec.cookies.guid, spec.state, 'cookie guid must match state');
    assert.match(spec.cookies.qimei36, /^[0-9a-f]{36}$/);
    assert.equal(spec.cookies.appid, 'wxd44977328b36e647');
});

test('应用宝 guid 与客户端常量形态', () => {
    assert.match(newAppStoreGuid(), /^[0-9a-f]{32}$/);
    assert.notEqual(newAppStoreGuid(), newAppStoreGuid(), '每次扫码用新 guid');
    assert.equal(YYB_CLIENT_UA, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.8100.6910 Safari/537.36');
    assert.equal(WEIXIN_REFERER, 'https://open.weixin.qq.com/');
});

test('设备身份：首次生成并持久化，重启复用，重新安装换新指纹', () => {
    const file = process.env.WX_DEVICE_IDENTITY_FILE;
    resetDeviceIdentityCache();
    fs.rmSync(file, { force: true });
    const first = getDeviceIdentity();
    assert.match(first.guid, /^[0-9a-f]{32}$/);
    assert.match(first.qimei36, /^[0-9a-f]{36}$/);
    assert.match(first.appstoreClientId, /^[0-9a-f-]{36}$/);
    assert.equal(first.guid, getDeviceGuid());
    assert.equal(fs.existsSync(file), true, '设备身份需落盘到本机数据文件');

    // 模拟重启：清空内存缓存后从文件读回同一份身份。
    resetDeviceIdentityCache();
    assert.deepEqual(getDeviceIdentity(), first);

    // 删除文件模拟全新安装：生成不一样的设备指纹，仓库里没有任何固定值。
    fs.rmSync(file, { force: true });
    resetDeviceIdentityCache();
    const second = getDeviceIdentity();
    assert.notEqual(second.guid, first.guid, '不同安装实例应生成不同 guid');
    assert.notEqual(second.qimei36, first.qimei36);

    // 文件损坏时重新生成，不把残缺身份发到网关。
    fs.writeFileSync(file, '{bad json');
    resetDeviceIdentityCache();
    assert.match(getDeviceIdentity().guid, /^[0-9a-f]{32}$/);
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
            // 官方回调是 302 + JSON，不能被跟随到落地页。
            return { status: 302, headers: new Headers(), arrayBuffer: async () => Buffer.from(JSON.stringify({
                openId: 'openid-syzs',
                accessToken: 'access-syzs',
                refreshToken: 'refresh-syzs',
                scope: 'snsapi_login,snsapi_runtime_pcsdk',
                expireTime: Math.floor(Date.now() / 1000) + 3600,
            })) };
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
        assert.equal(calls.length, 2, '302 回调不能被跟随到落地页');
        assert.match(String(calls[1].url), /pcyyb_get_wx_login_buffer_auth/);
        const callbackHeaders = calls[0].init.headers;
        assert.equal(callbackHeaders.get('User-Agent'), SYZS_CLIENT_UA);
        assert.equal(callbackHeaders.get('Referer'), 'https://open.weixin.qq.com/');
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

test('service：应用宝扫码会话注入设备 Cookie（state=设备 guid），雷电不能走自动连回', async () => {
    const service = new WxLoginService();
    const originalFetch = globalThis.fetch;
    const pageCalls = [];
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('open.weixin.qq.com')) {
            pageCalls.push({ url: String(url), init });
            return {
                status: 200,
                headers: new Headers(),
                arrayBuffer: async () => Buffer.from('<img src="https://open.weixin.qq.com/connect/qrcode/uuid-value">'),
            };
        }
        return { status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from([0x89, 0x50]) };
    };
    try {
        const { session } = await service.createQrSession('appstore');
        assert.equal(session.channel, 'appstore');
        assert.equal(session.state, getDeviceGuid(), '扫码会话 state 必须是设备 guid');
        const qrPage = pageCalls.find(call => call.url.includes('/connect/qrconnect?'));
        const cookieHeader = qrPage.init.headers.get('Cookie') || '';
        assert.match(cookieHeader, new RegExp(`guid=${getDeviceGuid()}`), '二维码页需带设备 guid Cookie');
        assert.match(cookieHeader, /qimei36=/, '二维码页需带 qimei 设备指纹 Cookie');
        assert.match(cookieHeader, /appid=wxd44977328b36e647/);
        assert.equal(qrPage.init.headers.get('User-Agent'), YYB_CLIENT_UA);
        // 会话 CookieJar 里也保留了身份 Cookie，后续回调尝试会带上。
        assert.equal(session.jar.get('yybadaccess.3g.qq.com', 'guid'), getDeviceGuid());
        assert.equal(getChannel('ldplayer').canRefresh, false, '雷电没有刷新能力，不能走自动连回');
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});
