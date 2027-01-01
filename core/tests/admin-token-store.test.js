const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createAdminTokenStore, hashToken } = require('../dist/models/admin-token-store');
const { createAdminContext } = require('../dist/controllers/admin/context');
const { createAuthRequired } = require('../dist/controllers/admin/middleware');
const { mountAuthRoutes } = require('../dist/controllers/admin/auth-routes');
const { setupSocketIO } = require('../dist/controllers/admin/socket');
const adminStore = require('../dist/models/admin-store');

function createTempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-token-store-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** 轻量级进程内路由调用器：直接跑 mountAuthRoutes 注册的中间件与路由链，不监听端口。 */
function createMockApp() {
    const stack = [];
    const app = {
        use(prefix, fn) {
            if (typeof prefix === 'function') stack.push({ type: 'use', prefix: '', handlers: [prefix] });
            else stack.push({ type: 'use', prefix, handlers: [fn] });
        },
        get(p, ...handlers) { stack.push({ type: 'route', method: 'GET', path: p, handlers }); },
        post(p, ...handlers) { stack.push({ type: 'route', method: 'POST', path: p, handlers }); },
    };

    async function dispatch(method, fullPath, { headers = {}, body = {} } = {}) {
        const normalizedHeaders = {};
        for (const [k, v] of Object.entries(headers)) normalizedHeaders[k.toLowerCase()] = v;
        const req = { method, path: fullPath, headers: normalizedHeaders, body, ip: '127.0.0.1' };
        const res = {
            statusCode: 200,
            body: null,
            headersSent: false,
            status(code) { this.statusCode = code; return this; },
            json(payload) { this.body = payload; this.headersSent = true; return this; },
        };

        const chain = [];
        for (const layer of stack) {
            if (layer.type === 'use') {
                if (!layer.prefix || fullPath === layer.prefix || fullPath.startsWith(`${layer.prefix}/`)) {
                    const subPath = layer.prefix ? (fullPath.slice(layer.prefix.length) || '/') : fullPath;
                    for (const fn of layer.handlers) chain.push({ fn, subPath });
                }
            } else if (layer.method === method && layer.path === fullPath) {
                for (const fn of layer.handlers) chain.push({ fn, subPath: fullPath });
            }
        }

        let idx = 0;
        const next = async () => {
            if (res.headersSent || idx >= chain.length) return;
            const { fn, subPath } = chain[idx++];
            req.path = subPath;
            let calledNext = false;
            await fn(req, res, () => { calledNext = true; });
            if (calledNext && !res.headersSent) await next();
        };
        await next();
        return { status: res.statusCode, data: res.body, req };
    }

    return { app, dispatch };
}

test('token 持久化落盘仅保存 SHA-256 哈希，不包含明文 token，且重启后仍有效', t => {
    const dir = createTempDir(t);
    const filePath = path.join(dir, 'admin-tokens.json');
    const plainToken = 'plain-secret-admin-token-0123456789abcdef';

    const store1 = createAdminTokenStore({ filePath });
    store1.add(plainToken);
    assert.equal(store1.has(plainToken), true);
    assert.equal(store1.size, 1);

    const raw = fs.readFileSync(filePath, 'utf8');
    assert.equal(raw.includes(plainToken), false, '磁盘文件严禁出现明文 token');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.tokens.length, 1);
    assert.equal(parsed.tokens[0].hash, hashToken(plainToken));
    assert.equal(typeof parsed.tokens[0].createdAt, 'number');
    assert.equal(typeof parsed.tokens[0].expiresAt, 'number');
    assert.ok(parsed.tokens[0].expiresAt > parsed.tokens[0].createdAt);

    if (process.platform !== 'win32') {
        const mode = fs.statSync(filePath).mode & 0o777;
        assert.equal(mode, 0o600, '持久化文件权限应为 0600');
    }

    // 模拟项目重启：重新实例化 store 读取同一文件
    const store2 = createAdminTokenStore({ filePath });
    assert.equal(store2.size, 1);
    assert.equal(store2.has(plainToken), true);
    assert.equal(store2.has('wrong-token'), false);
});

test('模拟项目重启后，原 token 对 HTTP 鉴权中间件与 Socket.IO 握手均保持有效', async t => {
    const dir = createTempDir(t);
    const filePath = path.join(dir, 'admin-tokens.json');
    const token = 'restart-persistent-token-abcdef0123456789';

    // 重启前：签发并写入 token
    const ctxBefore = createAdminContext({}, { tokenStore: { filePath } });
    ctxBefore.tokens.add(token);

    // 重启后：重新创建 AdminContext
    const ctxAfter = createAdminContext({}, { tokenStore: { filePath } });
    const authRequired = createAuthRequired(ctxAfter);

    // 1. HTTP 鉴权中间件放行重启前的 token，拒绝无效 token
    let passed = false;
    const reqOk = { headers: { 'x-admin-token': token } };
    const resOk = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    authRequired(reqOk, resOk, () => { passed = true; });
    assert.equal(passed, true);
    assert.equal(reqOk.adminToken, token);

    let passedBad = false;
    const reqBad = { headers: { 'x-admin-token': 'invalid' } };
    const resBad = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    authRequired(reqBad, resBad, () => { passedBad = true; });
    assert.equal(passedBad, false);
    assert.equal(resBad.statusCode, 401);

    // 2. Socket.IO 鉴权中间件放行重启前的 token（支持 auth.token 与 x-admin-token header），拒绝无效 token
    ctxAfter.server = http.createServer();
    setupSocketIO(ctxAfter);
    t.after(() => ctxAfter.io?.close());

    const middlewares = ctxAfter.io._nsps.get('/')._fns;
    assert.ok(Array.isArray(middlewares) && middlewares.length > 0);
    const authMw = middlewares[0];

    const runHandshake = handshake => new Promise(resolve => {
        const fakeSocket = { handshake, data: {} };
        authMw(fakeSocket, err => resolve({ err, socket: fakeSocket }));
    });

    const wsOkAuth = await runHandshake({ auth: { token }, headers: {} });
    assert.equal(wsOkAuth.err, undefined);
    assert.equal(wsOkAuth.socket.data.adminToken, token);

    const wsOkHeader = await runHandshake({ auth: {}, headers: { 'x-admin-token': token } });
    assert.equal(wsOkHeader.err, undefined);
    assert.equal(wsOkHeader.socket.data.adminToken, token);

    const wsBad = await runHandshake({ auth: { token: 'bad-token' }, headers: {} });
    assert.ok(wsBad.err instanceof Error);
    assert.equal(wsBad.err.message, 'Unauthorized');
});

test('login 签发持久化 token，logout 删除单个 token 并同步落盘，重启后该 token 失效而其他会话仍有效', async t => {
    const dir = createTempDir(t);
    const filePath = path.join(dir, 'admin-tokens.json');
    const tokenB = 'session-b-token-222222222222222222222222';

    const origValidateAdmin = adminStore.validateAdmin;
    t.after(() => { adminStore.validateAdmin = origValidateAdmin; });
    adminStore.validateAdmin = (username, password) => {
        if (username === 'admin' && password === 'secret') return { username: 'admin', mustChangePassword: false };
        return { error: 'invalid', message: '用户名或密码错误' };
    };

    const ctx = createAdminContext({}, { tokenStore: { filePath } });
    ctx.tokens.add(tokenB);

    const { app, dispatch } = createMockApp();
    mountAuthRoutes(app, ctx);

    // 1. POST /api/login 签发 tokenA 并落盘
    const loginRes = await dispatch('POST', '/api/login', { body: { username: 'admin', password: 'secret' } });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.ok, true);
    const tokenA = loginRes.data.data.token;
    assert.ok(tokenA && tokenA.length >= 32);

    const rawAfterLogin = fs.readFileSync(filePath, 'utf8');
    assert.equal(rawAfterLogin.includes(tokenA), false, 'login 落盘文件不含明文 token');
    assert.equal(rawAfterLogin.includes(hashToken(tokenA)), true);

    const disconnected = [];
    ctx.io = {
        sockets: {
            sockets: new Map([
                ['s1', { data: { adminToken: tokenA }, disconnect: force => disconnected.push(['s1', force]) }],
                ['s2', { data: { adminToken: tokenB }, disconnect: force => disconnected.push(['s2', force]) }],
            ]),
        },
    };

    // 2. POST /api/logout 仅移除 tokenA 并断开 s1
    const logoutRes = await dispatch('POST', '/api/logout', { headers: { 'x-admin-token': tokenA } });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.data.ok, true);
    assert.deepEqual(disconnected, [['s1', true]], 'logout 应只断开当前 token 的 Socket.IO 会话');

    // 3. 重启后验证：tokenA 失效，tokenB 仍然有效
    const ctxAfterRestart = createAdminContext({}, { tokenStore: { filePath } });
    assert.equal(ctxAfterRestart.tokens.has(tokenA), false);
    assert.equal(ctxAfterRestart.tokens.has(tokenB), true);
    assert.equal(ctxAfterRestart.tokens.size, 1);
});

test('change-password 清空所有 token 并同步落盘，断开所有 Socket.IO 会话且重启后全部失效', async t => {
    const dir = createTempDir(t);
    const filePath = path.join(dir, 'admin-tokens.json');
    const tokenA = 'session-a-token-aaaaaaaaaaaaaaaaaaaaaaaa';
    const tokenB = 'session-b-token-bbbbbbbbbbbbbbbbbbbbbbbb';

    const ctx = createAdminContext({}, { tokenStore: { filePath } });
    ctx.tokens.add(tokenA);
    ctx.tokens.add(tokenB);

    const disconnected = [];
    ctx.io = {
        sockets: {
            sockets: new Map([
                ['s1', { data: { adminToken: tokenA }, disconnect: force => disconnected.push(['s1', force]) }],
                ['s2', { data: { adminToken: tokenB }, disconnect: force => disconnected.push(['s2', force]) }],
            ]),
        },
    };

    const origChangePassword = adminStore.changePassword;
    t.after(() => { adminStore.changePassword = origChangePassword; });
    adminStore.changePassword = (oldPwd, newPwd) => {
        if (oldPwd === 'old-pass' && newPwd === 'new-pass-123') return { ok: true };
        return { ok: false, error: '原密码错误' };
    };

    const { app, dispatch } = createMockApp();
    mountAuthRoutes(app, ctx);

    // 改密失败不应清空会话
    const failRes = await dispatch('POST', '/api/user/change-password', {
        headers: { 'x-admin-token': tokenA },
        body: { oldPassword: 'wrong', newPassword: 'new-pass-123' },
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.ok, false);
    assert.equal(ctx.tokens.size, 2);
    assert.equal(disconnected.length, 0);

    // 改密成功：清空内存与磁盘所有 token，并断开所有 Socket.IO 会话
    const okRes = await dispatch('POST', '/api/user/change-password', {
        headers: { 'x-admin-token': tokenA },
        body: { oldPassword: 'old-pass', newPassword: 'new-pass-123' },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.ok, true);
    assert.equal(ctx.tokens.size, 0);
    assert.deepEqual(disconnected, [['s1', true], ['s2', true]]);

    // 重启后全部失效
    const ctxAfterRestart = createAdminContext({}, { tokenStore: { filePath } });
    assert.equal(ctxAfterRestart.tokens.has(tokenA), false);
    assert.equal(ctxAfterRestart.tokens.has(tokenB), false);
    assert.equal(ctxAfterRestart.tokens.size, 0);
});

test('过期 token 自动失效与清理，超过最大会话数上限时淘汰最旧会话', t => {
    const dir = createTempDir(t);
    const filePath = path.join(dir, 'admin-tokens.json');
    let now = 1_700_000_000_000;

    const store = createAdminTokenStore({
        filePath,
        ttlMs: 10_000,
        maxTokens: 3,
        now: () => now,
    });

    store.add('t1');
    now += 1000;
    store.add('t2');
    now += 1000;
    store.add('t3');
    assert.equal(store.size, 3);

    // 超出 maxTokens=3，最旧的 t1 被淘汰
    now += 1000;
    store.add('t4');
    assert.equal(store.size, 3);
    assert.equal(store.has('t1'), false);
    assert.equal(store.has('t2'), true);
    assert.equal(store.has('t3'), true);
    assert.equal(store.has('t4'), true);

    // 推进时间使 t2 过期，t3/t4 仍有效
    now += 8500; // t2 createdAt=1000, expiresAt=11000; 当前 now=11500
    assert.equal(store.has('t2'), false, '过期 token 校验时应自动失效');
    assert.equal(store.has('t3'), true);
    assert.equal(store.has('t4'), true);
    assert.equal(store.size, 2);

    // 模拟重启加载：再次推进使 t3 也过期，启动加载时应自动清理
    now += 1000; // t3 createdAt=2000, expiresAt=12000; 当前 now=12500
    const reloaded = createAdminTokenStore({
        filePath,
        ttlMs: 10_000,
        maxTokens: 3,
        now: () => now,
    });
    assert.equal(reloaded.has('t3'), false);
    assert.equal(reloaded.has('t4'), true);
    assert.equal(reloaded.size, 1);

    const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(onDisk.tokens.length, 1);
    assert.equal(onDisk.tokens[0].hash, hashToken('t4'));
});

test('缺失、空文件、损坏 JSON 或异常结构均安全降级为空集合，不抛错', t => {
    const dir = createTempDir(t);

    // 1. 缺失文件
    const missingPath = path.join(dir, 'missing.json');
    const sMissing = createAdminTokenStore({ filePath: missingPath });
    assert.equal(sMissing.size, 0);
    assert.equal(sMissing.has('anything'), false);

    // 2. 空文件
    const emptyPath = path.join(dir, 'empty.json');
    fs.writeFileSync(emptyPath, '   \n', 'utf8');
    const sEmpty = createAdminTokenStore({ filePath: emptyPath });
    assert.equal(sEmpty.size, 0);

    // 3. 损坏 JSON
    const brokenPath = path.join(dir, 'broken.json');
    fs.writeFileSync(brokenPath, '{broken json', 'utf8');
    const sBroken = createAdminTokenStore({ filePath: brokenPath });
    assert.equal(sBroken.size, 0);
    // 降级后仍可正常写入恢复
    sBroken.add('recovered-token');
    assert.equal(sBroken.has('recovered-token'), true);
    assert.equal(createAdminTokenStore({ filePath: brokenPath }).has('recovered-token'), true);

    // 4. 字段异常（非法 hash、非数字时间等）
    const malformedPath = path.join(dir, 'malformed.json');
    fs.writeFileSync(malformedPath, JSON.stringify({
        version: 1,
        tokens: [
            null,
            { hash: 'not-a-sha256', createdAt: Date.now(), expiresAt: Date.now() + 60_000 },
            { hash: hashToken('bad-ts'), createdAt: 'NaN', expiresAt: 'NaN' },
            { hash: hashToken('valid-token'), createdAt: Date.now(), expiresAt: Date.now() + 60_000 },
        ],
    }), 'utf8');
    const sMalformed = createAdminTokenStore({ filePath: malformedPath });
    assert.equal(sMalformed.size, 1);
    assert.equal(sMalformed.has('valid-token'), true);
});
