const assert = require('node:assert/strict');
const test = require('node:test');

const { HeartbeatMonitor } = require('../dist/utils/network-heartbeat');
const { ShareInfoCache } = require('../dist/utils/network-share-info');

test('HeartbeatMonitor 累计失败次数并把静默时长交给注入策略', () => {
    let now = 1000;
    const decisions = [];
    const monitor = new HeartbeatMonitor({
        now: () => now,
        shouldTerminate: (misses, inboundSilenceMs) => {
            decisions.push([misses, inboundSilenceMs]);
            return misses >= 3;
        },
    });
    now = 7000;
    assert.deepEqual(monitor.noteFailure(now), {
        misses: 1,
        silentMisses: 1,
        inboundSilenceMs: 6000,
        heartbeatSilenceMs: 6000,
        shouldTerminate: false,
    });
    monitor.noteFailure(9000);
    assert.equal(monitor.noteFailure(11000).shouldTerminate, true);
    assert.deepEqual(decisions, [[1, 6000], [2, 8000], [3, 10000]]);
});

test('入站消息只刷新入站时钟，心跳成功才清零失败次数', () => {
    let now = 1000;
    const monitor = new HeartbeatMonitor({
        now: () => now,
        shouldTerminate: () => false,
    });
    monitor.noteFailure(4000);
    monitor.noteInbound(5000);
    let silence = monitor.getSilence(9000);
    assert.equal(silence.inboundMs, 4000);
    assert.equal(silence.heartbeatMs, 8000);
    assert.equal(monitor.getMissCount(), 1, '收到普通消息不代表心跳恢复');
    monitor.noteSuccess(9500);
    assert.equal(monitor.getMissCount(), 0);
    silence = monitor.getSilence(10500);
    assert.equal(silence.heartbeatMs, 1000);
});

test('ShareInfoCache 按自然日隔离并规范化 ID', () => {
    let dateKey = '2026-11-30';
    const cache = new ShareInfoCache({
        dateKey: () => dateKey,
        normalizeId: key => key === 'hash' ? '123' : key,
    });
    cache.apply({ '456': { share_count: '3', is_claimed: false } });
    assert.deepEqual(cache.get(456), { shareCount: '3', claimed: false, dateKey });
    assert.deepEqual(cache.get(999), { shareCount: '0', claimed: false, dateKey });
    dateKey = '2026-12-01';
    assert.deepEqual(cache.get(456), { shareCount: '0', claimed: false, dateKey }, '跨天后旧数据必须视为过期');
    cache.apply({ hash: { share_count: '7', is_claimed: true } });
    assert.deepEqual(cache.get(123), { shareCount: '7', claimed: true, dateKey });
    cache.clear();
    assert.equal(cache.get(123).shareCount, '0');
});
