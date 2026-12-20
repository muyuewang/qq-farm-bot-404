const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createNativeWxLoginGetter,
    getNativeWxLoginCode,
    __test: t,
} = require('../dist/services/wx-login/appstore2/native-protocol');
const cache = require('../dist/services/wx-login/appstore2/session-cache');
const { loginBudget } = require('../dist/services/wx-login/appstore2/login-budget');

const NOW = 1_800_000_000_000;
const APP_ID = 'wx5306c5978fdb76e4';
const LOGIN_BUFFER = 'login-buffer-for-appstore2-native-tests';

function makeSession(patch = {}) {
    return {
        sendKey: Buffer.from('send-key'),
        recvKey: Buffer.from('recv-key'),
        f9: Buffer.alloc(0),
        uin: 123_456n,
        deviceId: Buffer.from('device-id'),
        hostAppId: Buffer.from('wxd44977328b36e647'),
        psk: Buffer.alloc(32, 1),
        ticket: Buffer.alloc(16, 2),
        ...patch,
    };
}

function budgetReturning(result, calls) {
    return {
        windowMs: 10 * 60_000,
        take(accountId, now) {
            calls?.push({ accountId, now });
            return result;
        },
    };
}

test('应用宝2 原生取码：生产导出存在且默认依赖延迟到真正调用时使用', () => {
    assert.equal(typeof getNativeWxLoginCode, 'function');
    assert.equal(typeof createNativeWxLoginGetter, 'function');
});

test('应用宝2 原生取码：缓存命中直接取码，不扣预算、不建立新会话', async () => {
    cache.clearSessionCache();
    loginBudget.reset();
    const key = cache.sessionCacheKey(LOGIN_BUFFER, APP_ID);
    const cachedSession = makeSession({ uin: 111n });
    cache.setCachedSession(key, cachedSession, NOW);
    const budgetCalls = [];
    let establishCalls = 0;
    let requestCalls = 0;
    let seenSession = null;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        // 即使预算已耗尽，缓存命中路径也不应触碰它。
        budget: budgetReturning({ allowed: false, used: 3, retryAfterMs: 60_000 }, budgetCalls),
        establishSession: async () => {
            establishCalls += 1;
            return makeSession({ uin: 222n });
        },
        requestCodeOnSession: async (session, appId) => {
            requestCalls += 1;
            seenSession = session;
            assert.equal(appId, APP_ID);
            return 'code-from-cache';
        },
    });

    assert.equal(await getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-cache-hit' }), 'code-from-cache');
    assert.equal(seenSession, cachedSession);
    assert.equal(budgetCalls.length, 0, '缓存命中不能扣登录预算');
    assert.equal(establishCalls, 0, '缓存命中不能重新握手');
    assert.equal(requestCalls, 1);
    assert.equal(loginBudget.peek('acct-cache-hit', NOW).used, 0);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：缓存会话普通失败时失效缓存，扣一次预算并重建会话', async () => {
    cache.clearSessionCache();
    loginBudget.reset();
    const key = cache.sessionCacheKey(LOGIN_BUFFER, APP_ID);
    const cachedSession = makeSession({ uin: 111n });
    const freshSession = makeSession({ uin: 222n });
    cache.setCachedSession(key, cachedSession, NOW);
    const budgetCalls = [];
    let establishCalls = 0;
    const seen = [];
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: budgetReturning({ allowed: true, used: 1, retryAfterMs: 0 }, budgetCalls),
        establishSession: async () => {
            establishCalls += 1;
            return freshSession;
        },
        requestCodeOnSession: async (session) => {
            seen.push(session.uin);
            if (session === cachedSession) throw new Error('ShortLink AppData decrypt/parse failed');
            return 'code-after-rebuild';
        },
    });

    assert.equal(await getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-rebuild' }), 'code-after-rebuild');
    assert.deepEqual(seen, [111n, 222n]);
    assert.equal(establishCalls, 1);
    assert.deepEqual(budgetCalls, [{ accountId: 'acct-rebuild', now: NOW }]);
    assert.equal(cache.getCachedSession(key, NOW), freshSession);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：缓存会话遇到业务拒绝时原样抛出，不扣预算也不重建', async () => {
    cache.clearSessionCache();
    const key = cache.sessionCacheKey(LOGIN_BUFFER, APP_ID);
    const cachedSession = makeSession({ uin: 111n });
    cache.setCachedSession(key, cachedSession, NOW);
    let budgetCalls = 0;
    let establishCalls = 0;
    let requestCalls = 0;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: {
            windowMs: 10 * 60_000,
            take() {
                budgetCalls += 1;
                return { allowed: true, used: 1, retryAfterMs: 0 };
            },
        },
        establishSession: async () => {
            establishCalls += 1;
            return makeSession();
        },
        requestCodeOnSession: async () => {
            requestCalls += 1;
            throw new Error('wx.login jslogin_business rejected: code=-14');
        },
    });

    await assert.rejects(
        () => getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-business' }),
        /wx\.login jslogin_business rejected: code=-14/,
    );
    await assert.rejects(
        () => getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-business' }),
        /wx\.login jslogin_business rejected: code=-14/,
    );
    assert.equal(requestCalls, 2);
    assert.equal(budgetCalls, 0);
    assert.equal(establishCalls, 0);
    assert.equal(cache.getCachedSession(key, NOW), cachedSession, '业务拒绝不表示会话损坏，缓存保留');
    cache.clearSessionCache();
});

test('应用宝2 原生取码：新会话取码遇业务拒绝时保留会话缓存并消耗本次预算', async () => {
    cache.clearSessionCache();
    const key = cache.sessionCacheKey(LOGIN_BUFFER, APP_ID);
    const freshSession = makeSession({ uin: 333n });
    let budgetCalls = 0;
    let establishCalls = 0;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: {
            windowMs: 10 * 60_000,
            take() {
                budgetCalls += 1;
                return { allowed: true, used: 1, retryAfterMs: 0 };
            },
        },
        establishSession: async () => {
            establishCalls += 1;
            return freshSession;
        },
        requestCodeOnSession: async () => {
            throw new Error('wx.login jslogin_business rejected: code=-14');
        },
    });

    await assert.rejects(() => getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-fresh-business' }), /code=-14/);
    assert.equal(budgetCalls, 1);
    assert.equal(establishCalls, 1);
    assert.equal(cache.getCachedSession(key, NOW), freshSession);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：新会话取码遇普通失败会丢弃缓存，下次重新握手', async () => {
    cache.clearSessionCache();
    const key = cache.sessionCacheKey(LOGIN_BUFFER, APP_ID);
    const first = makeSession({ uin: 444n });
    const second = makeSession({ uin: 555n });
    let budgetCalls = 0;
    let establishCalls = 0;
    let requestCalls = 0;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: {
            windowMs: 10 * 60_000,
            take() {
                budgetCalls += 1;
                return { allowed: true, used: budgetCalls, retryAfterMs: 0 };
            },
        },
        establishSession: async () => {
            establishCalls += 1;
            return establishCalls === 1 ? first : second;
        },
        requestCodeOnSession: async () => {
            requestCalls += 1;
            if (requestCalls === 1) throw new Error('ShortLink AppData decrypt/parse failed');
            return 'code-on-second';
        },
    });

    await assert.rejects(
        () => getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-discard' }),
        /ShortLink AppData decrypt\/parse failed/,
    );
    assert.equal(cache.getCachedSession(key, NOW), null);
    assert.equal(await getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-discard' }), 'code-on-second');
    assert.equal(establishCalls, 2);
    assert.equal(budgetCalls, 2);
    assert.equal(cache.getCachedSession(key, NOW), second);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：预算耗尽直接拒绝，不建立握手也不申请 Code', async () => {
    cache.clearSessionCache();
    let establishCalls = 0;
    let requestCalls = 0;
    const budgetCalls = [];
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: budgetReturning(
            { allowed: false, used: 3, retryAfterMs: 61_001 },
            budgetCalls,
        ),
        establishSession: async () => {
            establishCalls += 1;
            return makeSession();
        },
        requestCodeOnSession: async () => {
            requestCalls += 1;
            return 'must-not-run';
        },
    });

    await assert.rejects(
        () => getCode(LOGIN_BUFFER, APP_ID, { accountId: 'acct-exhausted' }),
        /登录预算已用尽（10 分钟内已登录 3 次）：62 秒后自动恢复，本次不再打上游/,
    );
    assert.deepEqual(budgetCalls, [{ accountId: 'acct-exhausted', now: NOW }]);
    assert.equal(establishCalls, 0);
    assert.equal(requestCalls, 0);
    assert.equal(cache.getCachedSession(cache.sessionCacheKey(LOGIN_BUFFER, APP_ID), NOW), null);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：缺少 accountId 时不扣预算，仍可握手取码', async () => {
    cache.clearSessionCache();
    let budgetCalls = 0;
    let establishCalls = 0;
    let requestCalls = 0;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        budget: {
            windowMs: 10 * 60_000,
            take() {
                budgetCalls += 1;
                return { allowed: false, used: 3, retryAfterMs: 60_000 };
            },
        },
        establishSession: async () => {
            establishCalls += 1;
            return makeSession({ uin: BigInt(600 + establishCalls) });
        },
        requestCodeOnSession: async () => {
            requestCalls += 1;
            return `code-${requestCalls}`;
        },
    });

    assert.equal(await getCode(`${LOGIN_BUFFER}-anonymous`, APP_ID), 'code-1');
    assert.equal(await getCode(`${LOGIN_BUFFER}-empty`, APP_ID, { accountId: '' }), 'code-2');
    assert.equal(budgetCalls, 0);
    assert.equal(establishCalls, 2);
    cache.clearSessionCache();
});

test('应用宝2 原生取码：真实预算与缓存串联时三次失败后第四次不再握手', async () => {
    cache.clearSessionCache();
    loginBudget.reset();
    let establishCalls = 0;
    let requestCalls = 0;
    const buffer = `${LOGIN_BUFFER}-real-budget`;
    const getCode = createNativeWxLoginGetter({
        now: () => NOW,
        establishSession: async () => {
            establishCalls += 1;
            return makeSession({ uin: BigInt(700 + establishCalls) });
        },
        requestCodeOnSession: async () => {
            requestCalls += 1;
            throw new Error('ShortLink AppData decrypt/parse failed');
        },
    });

    for (let attempt = 1; attempt <= 3; attempt++) {
        await assert.rejects(
            () => getCode(buffer, APP_ID, { accountId: 'acct-real-budget' }),
            /ShortLink AppData decrypt\/parse failed/,
        );
        assert.equal(establishCalls, attempt);
        assert.equal(requestCalls, attempt);
        assert.equal(cache.getCachedSession(cache.sessionCacheKey(buffer, APP_ID), NOW), null);
    }
    await assert.rejects(
        () => getCode(buffer, APP_ID, { accountId: 'acct-real-budget' }),
        /登录预算已用尽（10 分钟内已登录 3 次）：600 秒后自动恢复，本次不再打上游/,
    );
    assert.equal(establishCalls, 3, '第四次预算拒绝不能发起 ManualAuth');
    assert.equal(requestCalls, 3, '第四次预算拒绝不能发起短链取码');
    assert.equal(loginBudget.peek('acct-real-budget', NOW).used, 3);
    loginBudget.reset();
    cache.clearSessionCache();
});

test('应用宝2 短链接入点：普通错误向下一个目标重试，业务拒绝立即停止', async () => {
    const session = makeSession();
    const targets = [
        { host: 'first.example', port: 80, source: 'dns' },
        { host: 'second.example', port: 80, source: 'dns' },
    ];
    const calls = [];
    const code = await t.tryShortTargets(session, APP_ID, {
        resolveTargets: async (kind) => {
            assert.equal(kind, 'short');
            return targets;
        },
        requestOnSession: async (_session, appId, target) => {
            calls.push(target.host);
            assert.equal(appId, APP_ID);
            if (target.host === 'first.example') throw new Error('socket read timeout');
            return 'second-target-code';
        },
    });
    assert.equal(code, 'second-target-code');
    assert.deepEqual(calls, ['first.example', 'second.example']);

    const businessCalls = [];
    await assert.rejects(
        () => t.tryShortTargets(session, APP_ID, {
            resolveTargets: async () => targets,
            requestOnSession: async (_session, _appId, target) => {
                businessCalls.push(target.host);
                throw new Error('wx.login jslogin_business rejected: code=-14');
            },
        }),
        /wx\.login jslogin_business rejected: code=-14/,
    );
    assert.deepEqual(businessCalls, ['first.example'], '业务拒绝不能再换接入点重复请求');

    await assert.rejects(
        () => t.tryShortTargets(session, APP_ID, { resolveTargets: async () => [] }),
        /Unable to request wx\.login code: no HTTPDNS target available/,
    );
});

test('应用宝2 短链接入点：全部普通失败时汇总各目标错误且限制长度', async () => {
    await assert.rejects(
        () => t.tryShortTargets(makeSession(), APP_ID, {
            resolveTargets: async () => [
                { host: 'a.example', port: 80, source: 'dns' },
                { host: 'b.example', port: 8080, source: 'dns' },
            ],
            requestOnSession: async (_session, _appId, target) => {
                throw new Error(`${target.host} ${'x'.repeat(300)}`);
            },
        }),
        error => {
            assert.match(error.message, /^Unable to request wx\.login code: a\.example:80 a\.example /);
            assert.match(error.message, /; b\.example:8080 b\.example /);
            assert.equal(error.message.includes('x'.repeat(121)), false, '每个接入点错误最多保留 120 字符');
            return true;
        },
    );
});
