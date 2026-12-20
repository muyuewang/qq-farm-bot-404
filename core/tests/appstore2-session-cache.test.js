const test = require('node:test');
const assert = require('node:assert/strict');

const cache = require('../dist/services/wx-login/appstore2/session-cache');

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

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

test('应用宝2会话缓存：键只包含摘要与 AppID，不泄露 loginBuffer 明文', () => {
    const secret = 'super-secret-login-buffer';
    const key = cache.sessionCacheKey(secret, 'wx5306c5978fdb76e4');
    const [digest, appId] = key.split('|');
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(digest.includes(secret), false);
    assert.equal(appId, 'wx5306c5978fdb76e4');
    assert.equal(key, cache.sessionCacheKey(secret, 'wx5306c5978fdb76e4'));
    assert.notEqual(cache.sessionCacheKey('other', 'wx5306c5978fdb76e4'), key);
    assert.notEqual(cache.sessionCacheKey(secret, 'other-app'), key);
    assert.equal(cache.DEFAULT_SESSION_TTL_MS, 20 * MINUTE);
    assert.equal(cache.MAX_ENTRIES, 64);
});

test('应用宝2会话缓存：命中返回会话，未命中返回 null', () => {
    cache.clearSessionCache();
    const key = cache.sessionCacheKey('lb-1', 'app-a');
    assert.equal(cache.getCachedSession(key, NOW), null);
    const session = makeSession();
    cache.setCachedSession(key, session, NOW);
    const hit = cache.getCachedSession(key, NOW + MINUTE);
    assert.equal(hit, session);
    assert.equal(hit.uin, 123_456n);
    assert.equal(hit.sendKey.toString(), 'send-key');
    assert.equal(hit.ticket.length, 16);
    assert.deepEqual(cache.sessionCacheStats(), { size: 1, keys: [key] });
});

test('应用宝2会话缓存：TTL 边界失效并删除过期项，也支持自定义 TTL', () => {
    cache.clearSessionCache();
    const key = cache.sessionCacheKey('lb-ttl', 'app-a');
    cache.setCachedSession(key, makeSession(), NOW);
    assert.ok(cache.getCachedSession(key, NOW + cache.DEFAULT_SESSION_TTL_MS - 1));
    assert.equal(cache.getCachedSession(key, NOW + cache.DEFAULT_SESSION_TTL_MS), null);
    assert.equal(cache.sessionCacheStats().size, 0, '过期命中会顺手删除条目');

    cache.setCachedSession(key, makeSession(), NOW);
    assert.ok(cache.getCachedSession(key, NOW + 5_000, 10_000));
    assert.equal(cache.getCachedSession(key, NOW + 10_000, 10_000), null);
});

test('应用宝2会话缓存：缺少关键字节字段或会话为空时不入缓存', () => {
    cache.clearSessionCache();
    const invalid = [
        null,
        undefined,
        makeSession({ sendKey: Buffer.alloc(0) }),
        makeSession({ recvKey: Buffer.alloc(0) }),
        makeSession({ ticket: Buffer.alloc(0) }),
        makeSession({ psk: Buffer.alloc(0) }),
        makeSession({ sendKey: 'not-a-buffer' }),
        makeSession({ ticket: null }),
    ];
    invalid.forEach((session, index) => {
        const key = cache.sessionCacheKey(`lb-invalid-${index}`, 'app-a');
        cache.setCachedSession(key, session, NOW);
        assert.equal(cache.getCachedSession(key, NOW), null, `非法会话 #${index} 不应可读`);
    });
    assert.equal(cache.sessionCacheStats().size, 0);
});

test('应用宝2会话缓存：invalidate 与 clear 能主动丢弃会话', () => {
    cache.clearSessionCache();
    const a = cache.sessionCacheKey('lb-a', 'app');
    const b = cache.sessionCacheKey('lb-b', 'app');
    cache.setCachedSession(a, makeSession(), NOW);
    cache.setCachedSession(b, makeSession(), NOW);
    cache.invalidateCachedSession(a);
    assert.equal(cache.getCachedSession(a, NOW), null);
    assert.ok(cache.getCachedSession(b, NOW));
    cache.clearSessionCache();
    assert.deepEqual(cache.sessionCacheStats(), { size: 0, keys: [] });
    cache.invalidateCachedSession('not-there');
    assert.equal(cache.sessionCacheStats().size, 0);
});

test('应用宝2会话缓存：最多 64 条并按 FIFO 淘汰，更新已有键不额外逐出', () => {
    cache.clearSessionCache();
    const keys = Array.from({ length: cache.MAX_ENTRIES }, (_, index) => cache.sessionCacheKey(`lb-${index}`, 'app'));
    keys.forEach((key, index) => cache.setCachedSession(key, makeSession({ uin: BigInt(index + 1) }), NOW + index));
    assert.equal(cache.sessionCacheStats().size, cache.MAX_ENTRIES);

    // 更新最早的一项：变为最新使用顺序，不应因为容量已满而逐出另一项。
    cache.setCachedSession(keys[0], makeSession({ uin: 999n }), NOW + 1000);
    assert.equal(cache.sessionCacheStats().size, cache.MAX_ENTRIES);
    assert.equal(cache.getCachedSession(keys[1], NOW + 1000).uin, 2n, '第二项仍在');
    assert.equal(cache.getCachedSession(keys[0], NOW + 1000).uin, 999n);

    const overflow = cache.sessionCacheKey('lb-overflow', 'app');
    cache.setCachedSession(overflow, makeSession({ uin: 1000n }), NOW + 1001);
    assert.equal(cache.sessionCacheStats().size, cache.MAX_ENTRIES);
    assert.equal(cache.getCachedSession(keys[1], NOW + 1001), null, '此刻最旧的 keys[1] 被逐出');
    assert.equal(cache.getCachedSession(keys[0], NOW + 1001).uin, 999n);
    assert.equal(cache.getCachedSession(overflow, NOW + 1001).uin, 1000n);
    cache.clearSessionCache();
});
