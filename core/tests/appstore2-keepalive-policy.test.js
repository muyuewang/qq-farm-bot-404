const test = require('node:test');
const assert = require('node:assert/strict');

const {
    PREFLIGHT_TICK_MS,
    PREFLIGHT_AHEAD_MS,
    PREFLIGHT_MIN_INTERVAL_MS,
    MAX_DAILY_PREFLIGHT_FAILURES,
    MAX_CONSECUTIVE_PREFLIGHT_FAILURES,
    preflightDay,
    msUntilNextPreflightDay,
    credentialRemainingMs,
    isPreflightDue,
    createPreflightGovernor,
    nextPreflightDelayMs,
    shouldRefreshAfterCodeFailure,
} = require('../dist/services/wx-login/appstore2/keepalive-policy');

// 1800000000000 = UTC 08:00 = UTC+8 16:00，足够远离 UTC+8 自然日边界。
const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

test('应用宝2预检常量与 5 分钟到期窗口：每分钟检查，仅剩余不足 5 分钟才到期', () => {
    assert.equal(PREFLIGHT_TICK_MS, MINUTE);
    assert.equal(PREFLIGHT_AHEAD_MS, 5 * MINUTE);
    assert.equal(PREFLIGHT_MIN_INTERVAL_MS, MINUTE);
    assert.equal(MAX_DAILY_PREFLIGHT_FAILURES, 8);
    assert.equal(MAX_CONSECUTIVE_PREFLIGHT_FAILURES, 3);
    assert.equal(credentialRemainingMs({ expiresAt: NOW + 20_000 }, NOW), 20_000);
    assert.equal(credentialRemainingMs({ expiresAt: NOW - 20_000 }, NOW), -20_000);
    assert.equal(credentialRemainingMs({ expiresAt: 0 }, NOW), undefined);
    assert.equal(credentialRemainingMs({}, NOW), undefined);
    assert.equal(isPreflightDue({ expiresAt: NOW + 5 * MINUTE + 1 }, NOW), false);
    assert.equal(isPreflightDue({ expiresAt: NOW + 5 * MINUTE }, NOW), true);
    assert.equal(isPreflightDue({ expiresAt: NOW + 30_000 }, NOW), true);
    assert.equal(isPreflightDue({ expiresAt: NOW }, NOW), true);
    assert.equal(isPreflightDue({ expiresAt: NOW - 30_000 }, NOW), true);
    assert.equal(isPreflightDue({}, NOW), true, '缺失到期信息时仍尝试一次由上游裁决');
});

test('应用宝2预检限速：两次尝试至少间隔一分钟，正常唤醒为 60 秒', () => {
    const gov = createPreflightGovernor(() => NOW);
    assert.equal(gov.canAttempt('acct-1', NOW), true);
    gov.recordAttempt('acct-1', NOW);
    assert.equal(gov.canAttempt('acct-1', NOW + 59_999), false);
    assert.equal(gov.canAttempt('acct-1', NOW + 60_000), true);
    const snap = gov.snapshot('acct-1', NOW + 60_000);
    assert.equal(snap.failures, 0);
    assert.equal(snap.failuresToday, 0);
    assert.equal(snap.lastAttemptAt, NOW);
    assert.equal(nextPreflightDelayMs(gov.snapshot('fresh', NOW), NOW), 60_000);
    assert.equal(nextPreflightDelayMs(gov.snapshot('acct-1', NOW), NOW), 60_000);
    gov.resetAccount('acct-1');
    assert.equal(gov.snapshot('acct-1', NOW).lastAttemptAt, 0);
});

test('应用宝2动态退避：按剩余寿命计算 30 秒～5 分钟，已过期 15 分钟，未知 5 分钟', () => {
    const gov = createPreflightGovernor(() => NOW);
    const transient = () => new Error('socket read timeout');
    const retryDelay = (id, remainingMs, now = NOW) => {
        gov.recordAttempt(id, now);
        return gov.recordFailure(id, transient(), now, remainingMs).retryAt - now;
    };
    assert.equal(retryDelay('four-minutes', 4 * MINUTE), 2 * MINUTE);
    assert.equal(retryDelay('ten-minutes', 10 * MINUTE), 5 * MINUTE);
    assert.equal(retryDelay('tiny-positive', 10_000), 30_000);
    assert.equal(retryDelay('one-minute', 60_000), 30_000);
    assert.equal(retryDelay('expired', 0), 15 * MINUTE);
    assert.equal(retryDelay('negative', -5_000), 15 * MINUTE);
    assert.equal(retryDelay('unknown', undefined), 5 * MINUTE);

    assert.equal(nextPreflightDelayMs(gov.snapshot('four-minutes', NOW), NOW), 2 * MINUTE);
    assert.equal(nextPreflightDelayMs(gov.snapshot('tiny-positive', NOW), NOW), 60_000, '退避 30 秒仍受一分钟最小间隔约束');
    assert.equal(nextPreflightDelayMs(gov.snapshot('expired', NOW), NOW), 15 * MINUTE);
    assert.equal(nextPreflightDelayMs(gov.snapshot('unknown', NOW), NOW), 5 * MINUTE);
    assert.equal(gov.snapshot('four-minutes', NOW).failures, 1);
    assert.equal(gov.snapshot('four-minutes', NOW).failuresToday, 1);
    assert.equal(gov.canAttempt('four-minutes', NOW + 2 * MINUTE - 1), false);
    assert.equal(gov.canAttempt('four-minutes', NOW + 2 * MINUTE), true);
});

test('应用宝2连续失败 3 次熔断，成功只清连续失败与退避', () => {
    const gov = createPreflightGovernor(() => NOW);
    const transient = () => new Error('socket read timeout');
    gov.recordAttempt('acct', NOW);
    gov.recordFailure('acct', transient(), NOW, 4 * MINUTE);
    assert.equal(gov.canAttempt('acct', NOW + 2 * MINUTE), true);
    gov.recordAttempt('acct', NOW + 2 * MINUTE);
    gov.recordFailure('acct', transient(), NOW + 2 * MINUTE, 4 * MINUTE);
    assert.equal(gov.snapshot('acct', NOW + 2 * MINUTE).failures, 2);
    assert.equal(gov.canAttempt('acct', NOW + 4 * MINUTE), true);
    gov.recordAttempt('acct', NOW + 4 * MINUTE);
    const tripped = gov.recordFailure('acct', transient(), NOW + 4 * MINUTE, 4 * MINUTE);
    assert.equal(tripped.failures, 3);
    assert.equal(tripped.failuresToday, 3);
    assert.equal(gov.canAttempt('acct', NOW + 5 * MINUTE), false);
    assert.equal(gov.canAttempt('acct', NOW + 30 * MINUTE), false);
    const delay = nextPreflightDelayMs(gov.snapshot('acct', NOW + 4 * MINUTE), NOW + 4 * MINUTE);
    assert.equal(delay, msUntilNextPreflightDay(NOW + 4 * MINUTE));

    const reset = createPreflightGovernor(() => NOW);
    reset.recordAttempt('acct', NOW);
    reset.recordFailure('acct', transient(), NOW, 10 * MINUTE);
    reset.recordSuccess('acct', NOW + MINUTE);
    const afterSuccess = reset.snapshot('acct', NOW + MINUTE);
    assert.equal(afterSuccess.failures, 0);
    assert.equal(afterSuccess.retryAt, 0);
    assert.equal(afterSuccess.failuresToday, 1, '成功不抹掉当日已失败次数');
});

test('应用宝2每日失败上限 8 次且成功不占额度，到 UTC+8 自然日重置', () => {
    const gov = createPreflightGovernor(() => NOW);
    const transient = () => new Error('socket read timeout');
    for (let i = 0; i < 7; i += 1) {
        gov.recordAttempt('acct', NOW);
        gov.recordFailure('acct', transient(), NOW, 10 * MINUTE);
        gov.recordSuccess('acct', NOW);
    }
    assert.equal(gov.snapshot('acct', NOW + MINUTE).failuresToday, 7);
    assert.equal(gov.snapshot('acct', NOW + MINUTE).failures, 0);
    assert.equal(gov.canAttempt('acct', NOW + MINUTE), true, '成功不占失败额度');

    gov.recordAttempt('acct', NOW);
    gov.recordFailure('acct', transient(), NOW, 10 * MINUTE);
    gov.recordSuccess('acct', NOW);
    assert.equal(gov.snapshot('acct', NOW + MINUTE).failuresToday, 8);
    assert.equal(gov.snapshot('acct', NOW + MINUTE).failures, 0, '当日额度已满，仍不应被误记为连续失败');
    assert.equal(gov.canAttempt('acct', NOW + MINUTE), false);
    assert.equal(gov.canAttempt('acct', NOW + 2 * MINUTE), false);
    const delay = nextPreflightDelayMs(gov.snapshot('acct', NOW + MINUTE), NOW + MINUTE);
    assert.equal(delay, msUntilNextPreflightDay(NOW + MINUTE));
    const nextDay = NOW + MINUTE + delay;
    assert.notEqual(preflightDay(nextDay), preflightDay(NOW + MINUTE));
    assert.equal(gov.canAttempt('acct', nextDay), true);
    const fresh = gov.snapshot('acct', nextDay);
    assert.equal(fresh.failuresToday, 0);
    assert.equal(fresh.failures, 0);
    assert.equal(fresh.retryAt, 0);
});

test('应用宝2明确吊销与 scope 失效立即熔断并停止自动重试，不等动态退避', () => {
    for (const message of [
        'WeChat refresh_token failed: code=-109 credential response rejected',
        'WeChat refresh_token failed: code=42007 credential response rejected',
        'WeChat refresh_token failed: code=40030 credential response rejected',
        'WeChat refresh_token failed: code=42002 credential response rejected',
        'WeChat refresh_token failed: code=40188 invalid scope',
    ]) {
        const gov = createPreflightGovernor(() => NOW);
        gov.recordAttempt('acct', NOW);
        const snap = gov.recordFailure('acct', new Error(message), NOW, 4 * MINUTE);
        assert.equal(snap.failures, 3, message);
        assert.equal(snap.failuresToday, 1, message);
        assert.equal(snap.retryAt, NOW + 15 * MINUTE, message);
        assert.equal(gov.canAttempt('acct', NOW + 15 * MINUTE), false, '吊销不能只等 15 分钟再自动重试');
        assert.equal(gov.canAttempt('acct', NOW + 25 * MINUTE), false);
        assert.equal(
            nextPreflightDelayMs(snap, NOW),
            msUntilNextPreflightDay(NOW),
            '额度用满后只等自然日重置；调用方同时应阻断并提示重扫',
        );
    }
});

test('应用宝2掉线刷新判定：仅 ManualAuth 被拒/未返回 Code 才滚动 token，网络与业务拒绝不进入 OAuth', () => {
    const yes = [
        new Error('ManualAuth rejected: code=-10 message=ticket expired'),
        new Error('ManualAuth rejected: code=-101 message=access token invalid'),
        new Error('ManualAuth rejected: code=unknown message=unknown rejection'),
        new Error('服务端未返回 Code'),
        new Error('服务端未返回 code'),
        new Error('服务端未返回新的 Code'),
        new Error('wx.login response field 2 is missing'),
    ];
    for (const error of yes) assert.equal(shouldRefreshAfterCodeFailure(error, true), true, error.message);
    assert.equal(shouldRefreshAfterCodeFailure(yes[0], false), false, '没有 refresh token 时无法进入 OAuth 刷新');

    const no = [
        new Error('wx.login jslogin_business rejected: code=-14'),
        new Error('wx.login jslogin_result rejected: code=-14'),
        new Error('wx.login jslogin_result rejected: code=42001'),
        new Error('ManualAuth rejected: code=-109 message=refresh token revoked'),
        new Error('ManualAuth rejected: code=42007 message=refresh token expired'),
        new Error('ManualAuth rejected: code=40030 message=refresh token invalid'),
        new Error('ManualAuth rejected: code=42002 message=refresh token revoked'),
        new Error('ManualAuth rejected: code=40188 invalid scope'),
        new Error('socket read timeout'),
        new Error('Unable to establish WeChat protocol session: connection reset'),
    ];
    for (const error of no) assert.equal(shouldRefreshAfterCodeFailure(error, true), false, error.message);
});
