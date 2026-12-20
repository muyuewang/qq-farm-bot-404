const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    getChannel,
    listChannels,
    isChannelAvailable,
} = require('../dist/services/wx-login/channels/registry');
const { createWxCredentialStore } = require('../dist/services/wx-login/credential-store');
const {
    sanitizeWxCredentialError,
    credentialResponseError,
} = require('../dist/services/wx-login/credential-errors');
const { mountWxLoginRoutes } = require('../dist/controllers/admin/wx-login-routes');

const ROOT = path.resolve(__dirname, '../..');

function read(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function createFakeExpress() {
    const handlers = new Map();
    const app = {
        use() {},
        get(route, handler) { handlers.set(`GET ${route}`, handler); },
        post(route, handler) { handlers.set(`POST ${route}`, handler); },
        delete(route, handler) { handlers.set(`DELETE ${route}`, handler); },
    };
    mountWxLoginRoutes(app, {});
    return handlers;
}

function createFakeResponse() {
    return {
        statusCode: 200,
        body: null,
        headers: {},
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        type(value) {
            this.headers['content-type'] = value;
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        },
    };
}

test('发布门禁：真人验收前应用宝2保持不可选，渠道列表、默认渠道与顺序不变', () => {
    const channels = listChannels();
    assert.deepEqual(channels.map(item => item.id), [
        'appstore',
        'appstore2',
        'gameassist',
        'ldplayer',
        'qbbrowser',
        'pcmgr',
    ]);
    assert.equal(getChannel().id, 'appstore');
    assert.equal(getChannel().label, '应用宝');
    assert.equal(channels[0].available, true);
    assert.equal(channels[1].label, '应用宝2');
    assert.equal(channels[1].available, false);
    assert.equal(isChannelAvailable('appstore2'), false);
    assert.equal(isChannelAvailable('appstore'), true);
    assert.equal(isChannelAvailable('gameassist'), true);
    assert.equal(isChannelAvailable('ldplayer'), true);
});

test('发布门禁API：渠道列表可用性正确，人工验收前直接创建应用宝2任务返回400且不含会话/凭据', async () => {
    assert.equal(isChannelAvailable('appstore2'), false, '门禁未放开时禁止调用会发真实网络请求的路径');
    const handlers = createFakeExpress();
    const getChannels = handlers.get('GET /api/wx-login/channels');
    const createTask = handlers.get('POST /api/wx-login/tasks');
    assert.equal(typeof getChannels, 'function');
    assert.equal(typeof createTask, 'function');

    const listRes = createFakeResponse();
    getChannels({}, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.body.ok, true);
    const apiChannels = listRes.body.data.channels;
    assert.deepEqual(apiChannels.map(item => item.id), [
        'appstore',
        'appstore2',
        'gameassist',
        'ldplayer',
        'qbbrowser',
        'pcmgr',
    ]);
    assert.deepEqual(Object.keys(apiChannels[0]).sort(), [
        'available',
        'can_refresh',
        'description',
        'host_app_id',
        'id',
        'label',
    ]);
    assert.equal(apiChannels[1].available, false);
    assert.equal(apiChannels[1].label, '应用宝2');
    assert.equal(apiChannels[1].can_refresh, true);
    assert.doesNotMatch(
        JSON.stringify(listRes.body),
        /loginBuffer|refreshToken|accessToken|oauthCode|session|registration/i,
    );

    const rejectRes = createFakeResponse();
    await createTask({ body: { channel: 'appstore2' } }, rejectRes);
    assert.equal(rejectRes.statusCode, 400);
    assert.equal(rejectRes.body.ok, false);
    assert.match(rejectRes.body.error, /该扫码渠道当前不可用/);
    assert.deepEqual(Object.keys(rejectRes.body).sort(), ['error', 'ok']);
});

test('发布门禁：API 公共任务与一次性响应不返回 session/token/loginBuffer/OAuth code/注册对象', () => {
    const routes = read('core/src/controllers/admin/wx-login-routes.ts');
    const publicStart = routes.indexOf('function publicTask(');
    const publicEnd = routes.indexOf('function cleanupTasks', publicStart);
    const publicBody = routes.slice(routes.indexOf('return {', publicStart), publicEnd);
    assert.ok(publicStart >= 0 && publicEnd > publicStart);
    assert.doesNotMatch(publicBody, /session|loginBuffer|refreshToken|accessToken|oauthCode|guid|registration|cookies/i);

    const dataStart = routes.indexOf('const data = {');
    assert.ok(dataStart >= 0);
    const dataEnd = routes.indexOf('};', dataStart);
    assert.ok(dataEnd > dataStart);
    const responseFields = [...routes.slice(dataStart, dataEnd).matchAll(/^\s*([a-z_]+):/gm)].map(match => match[1]);
    assert.deepEqual(responseFields, [
        'openid',
        'app_id',
        'code',
        'nickname',
        'auto_relogin_ready',
        'err_msg',
    ]);
    for (const field of responseFields) {
        assert.doesNotMatch(field, /loginBuffer|refreshToken|accessToken|oauthCode|guid|registration|cookies|session/i);
    }

    const flow = read('core/src/services/wx-login/appstore2/qr-flow.ts');
    for (const line of flow.split('\n')) {
        const messageArgument = /new Error\(([^)]*)\)/.exec(line)?.[1];
        if (messageArgument === undefined) continue;
        assert.doesNotMatch(
            messageArgument,
            /oauthCode|session\.cookies|cookieHeader|callback\.body|response\.body|password|accessToken|refreshToken/,
            `错误文案不得拼接凭据或响应正文: ${messageArgument}`,
        );
    }
});

test('发布门禁：日志错误脱敏不泄露 token/loginBuffer 原文，业务响应错误只保留数字码', () => {
    const secrets = ['accessSecret123', 'refreshSecret456', 'bufferSecret789', 'bearerSecret000'];
    const message = [
        `access_token=${secrets[0]}`,
        `refresh_token=${secrets[1]}`,
        `login_buffer=${secrets[2]}`,
        `Bearer ${secrets[3]}`,
    ].join(' ');
    const clean = sanitizeWxCredentialError(new Error(message));
    for (const secret of secrets) assert.equal(clean.includes(secret), false, `脱敏失败: ${secret}`);
    assert.match(clean, /\[REDACTED\]/);

    const error = credentialResponseError('login_buffer', {
        code: '-109',
        msg: `refreshToken=${secrets[1]} buffer=${secrets[2]}`,
    });
    assert.equal(error.wxStage, 'login_buffer');
    assert.equal(error.wxCode, -109);
    for (const secret of secrets) assert.equal(error.message.includes(secret), false);
    assert.match(error.message, /code=-109 credential response rejected/);
});

test('回滚数据边界：应用宝2不可用只影响新扫码，既有 provider=appstore2 不被静默归一为旧渠道', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appstore2-gate-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, 'data', 'wx-credentials.json');
    const store = createWxCredentialStore({ filePath, now: () => 1_800_000_000_000 });
    const snapshot = {
        openid: 'openid-gate',
        loginBuffer: 'lb-gate',
        refreshToken: 'rt-gate',
        accessToken: 'at-gate',
        loginType: 'WX',
        expiresAt: 1_800_000_720_000,
        expiresIn: 7200,
        observedAt: 1_800_000_000_000,
        provider: 'appstore2',
        hostAppId: 'wxd44977328b36e647',
        providerData: { guid: '0123456789abcdef0123456789abcdef' },
    };
    store.set('acct-gate', snapshot);
    assert.equal(isChannelAvailable('appstore2'), false);
    assert.equal(getChannel().id, 'appstore', '渠道门禁不影响旧应用宝默认性');
    assert.equal(getChannel('appstore2').id, 'appstore2');

    const reloaded = createWxCredentialStore({ filePath, now: () => 1_800_000_000_000 });
    const record = reloaded.get('acct-gate');
    assert.equal(record.provider, 'appstore2', '回滚前既有新渠道账号必须保持原 provider，等用户明确重扫');
    assert.deepEqual(record.providerData, { guid: '0123456789abcdef0123456789abcdef' });
    assert.equal(reloaded.describe('acct-gate').provider, 'appstore2');
    assert.equal(reloaded.describe('acct-gate').autoReconnect, true);
    assert.equal(reloaded.listAccountIds().includes('acct-gate'), true);

    // 旧应用宝凭据仍用旧 provider 且不需要迁移。
    store.set('acct-legacy', { ...snapshot, provider: 'appstore', loginBuffer: 'lb-legacy' });
    const legacy = store.get('acct-legacy');
    assert.equal(legacy.provider, 'appstore');
    assert.equal(getChannel(legacy.provider).label, '应用宝');
});

test('验收/回滚资料与自检工具就绪：文档覆盖人工门禁与回滚，livecheck 支持应用宝2且释放会话', () => {
    const outline = read('docs/appstore2-implementation-outline.md');
    assert.match(outline, /阶段 6/);
    assert.match(outline, /自动验收/);
    assert.match(outline, /人工真实验收/);
    const doc = read('docs/appstore2-acceptance.md');
    assert.match(doc, /阶段 6/);
    assert.match(doc, /暂不开放|尚未开放|待人工验收/);
    assert.match(doc, /wx-login-livecheck\.cjs appstore2/);
    assert.match(doc, /wx-credentials\.json/);
    assert.match(doc, /provider.*appstore2/i);
    assert.match(doc, /回滚/);
    assert.match(doc, /UNAVAILABLE/);
    assert.match(doc, /重新扫码/);
    assert.match(doc, /真实环境|真实扫码/);

    const tool = read('tools/wx-login-livecheck.cjs');
    assert.match(tool, /\[appstore\|appstore2\|gameassist\|ldplayer\]/);
    assert.match(tool, /process\.once\('exit', cleanup\)/);
    assert.match(tool, /service\.destroy\(session\)/);
    assert.match(tool, /credential\.refreshToken/);
    assert.match(tool, /session\.registration\.active/);
    assert.match(tool, /registration active after confirm/);
    assert.doesNotMatch(tool, /log\([^\n]*(?:result\.refreshtoken\s*\|\||access_token|loginBuffer\s*\))/);
});
