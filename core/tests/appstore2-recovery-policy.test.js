const test = require('node:test');
const assert = require('node:assert/strict');

const policy = require('../dist/services/wx-login/appstore2/recovery-policy');

const MINUTE = 60_000;

function info(message) {
    return policy.classifyProtocolError(new Error(message));
}

test('应用宝2错误分类：业务拒绝、access 失效与 refresh 吊销互不混淆', () => {
    const app = info('wx.login jslogin_business rejected: code=-14');
    assert.deepEqual(
        { kind: app.kind, code: app.code, definitive: app.definitive, businessRejected: app.businessRejected },
        { kind: 'application_rejected', code: -14, definitive: false, businessRejected: true },
    );
    assert.equal(app.retryable, true);
    assert.equal(app.needsRescan, false);
    assert.equal(policy.isApplicationRequestRejection(new Error('wx.login jslogin_business rejected: code=-14')), true);
    assert.equal(policy.isBusinessResponseRejection(new Error('wx.login jslogin_business rejected: code=-14')), true);

    const ticket = info('ManualAuth rejected: code=-10 message=ticket expired');
    assert.equal(ticket.kind, 'ticket_rejected');
    assert.equal(ticket.definitive, false, 'ticket 被拒允许重新取一次，不等于 refresh token 吊销');
    assert.equal(ticket.businessRejected, true);
    assert.equal(policy.isBusinessResponseRejection(new Error('ManualAuth rejected: code=-10')), true);

    const access = info('微信授权续期失败：code=-101 msg=access_token invalid');
    assert.equal(access.kind, 'access_rejected');
    assert.equal(access.code, -101);
    assert.equal(access.definitive, false);
    assert.equal(access.retryable, true);
    assert.equal(access.businessRejected, false);
    for (const code of [-101, 40014, 42001]) {
        const result = info(`WeChat refresh_token failed: code=${code} access_token invalid`);
        assert.equal(result.kind, 'access_rejected', `${code} 应归为 access token 失效`);
        assert.equal(result.definitive, false);
        assert.equal(result.needsRescan, false);
    }

    for (const code of [-109, 42007, 40030, 42002]) {
        const result = info(`WeChat refresh_token failed: code=${code} unknown`);
        assert.equal(result.kind, 'refresh_rejected', `${code} 应归为 refresh token 吊销`);
        assert.equal(result.code, code);
        assert.equal(result.definitive, true);
        assert.equal(result.needsRescan, true);
        assert.equal(result.retryable, false);
    }
});

test('应用宝2错误分类：40188 scope 与明确吊销文案判为不可自动恢复', () => {
    const scope = info('微信授权续期失败：code=40188 msg=invalid scope');
    assert.equal(scope.kind, 'scope_rejected');
    assert.equal(scope.code, 40188);
    assert.equal(scope.definitive, true);
    assert.equal(scope.retryable, false);
    assert.equal(scope.businessRejected, false);

    for (const message of [
        '账号缺少微信刷新凭证，请重新扫码登录',
        'refresh_token is invalid',
        '刷新令牌已过期',
        'refresh-token revoked',
        '账号缺少凭据，需重新登录',
        'refresh token expired',
    ]) {
        const result = info(message);
        assert.equal(result.definitive, true, message);
        assert.equal(result.kind, 'refresh_rejected', message);
        assert.equal(result.needsRescan, true, message);
    }
    // access token 过期并不等于 refresh token 被吊销。
    assert.equal(info('access token expired').definitive, false);
    assert.equal(policy.looksRevoked('access_token expired'), false);
});

test('应用宝2错误分类：传输错误保持可重试，不误判为凭证吊销', () => {
    for (const message of [
        '网络超时',
        'socket hang up',
        '微信授权续期请求失败（HTTP 502）',
        'ECONNRESET',
        '未返回 access_token',
    ]) {
        const result = info(message);
        assert.equal(result.kind, 'transient', message);
        assert.equal(result.definitive, false, message);
        assert.equal(result.needsRescan, false, message);
        assert.equal(result.retryable, true, message);
        assert.equal(result.businessRejected, false, message);
    }
    const http = info('微信授权续期请求失败（HTTP 502）');
    assert.equal(http.code, 502, 'HTTP 状态码可提取用于诊断，但未知业务码仍归为临时错误');
});

test('应用宝2错误分类：支持多种数字码写法和未知业务码', () => {
    for (const code of [-109, 40030, 42001, -101, -14, -10, 40188]) {
        for (const key of ['code', 'ret', 'retcode', 'errcode', 'errorcode']) {
            assert.equal(policy.classifyProtocolError(new Error(`${key}:${code}`)).code, code);
        }
    }
    const unknown = info('gateway failure code=12345');
    assert.equal(unknown.kind, 'transient');
    assert.equal(unknown.code, 12345);
    assert.equal(unknown.definitive, false);
    assert.equal(info('HTTP 503').code, 503);
    assert.equal(info('plain transport error').code, null);
});

test('应用宝2错误分类：-14 修复闸门在成功后的两分钟内不重复登录', () => {
    const error = new Error('wx.login jslogin_business rejected: code=-14');
    const now = 1_800_000_000_000;
    assert.equal(policy.FRESH_SESSION_WINDOW_MS, 2 * MINUTE);
    assert.equal(policy.shouldRepairAfterApplicationRejection(error, 0, now), true, '没有成功记录时可以修一次');
    assert.equal(
        policy.shouldRepairAfterApplicationRejection(error, now, now),
        false,
        '刚成功过的会话上出现 -14 更可能是应用侧拒绝',
    );
    assert.equal(
        policy.shouldRepairAfterApplicationRejection(error, now - 2 * MINUTE + 1, now),
        false,
    );
    assert.equal(
        policy.shouldRepairAfterApplicationRejection(error, now - 2 * MINUTE, now),
        true,
        '正好到窗口边界时允许修复',
    );
    assert.equal(
        policy.shouldRepairAfterApplicationRejection(error, now, now, 0),
        true,
        '窗口关闭时不做该抑制',
    );
    assert.equal(
        policy.shouldRepairAfterApplicationRejection(new Error('network timeout'), 0, now),
        false,
        '只有 -14 才进入该修复判断',
    );
});

test('应用宝2错误分类：按剩余寿命退避，吊销直接停止', () => {
    const revoked = { definitive: true, kind: 'refresh_rejected' };
    const transient = { definitive: false, kind: 'transient' };
    assert.equal(policy.computeRefreshBackoff(60 * MINUTE, revoked), 0);
    assert.equal(policy.computeRefreshBackoff(0, revoked), 0);

    assert.equal(policy.computeRefreshBackoff(0, transient), 15 * MINUTE);
    assert.equal(policy.computeRefreshBackoff(-1_000, transient), 15 * MINUTE);
    assert.equal(policy.computeRefreshBackoff(Number.NaN, transient), 15 * MINUTE);
    assert.equal(policy.computeRefreshBackoff(Number.POSITIVE_INFINITY, transient), 15 * MINUTE);
    assert.equal(policy.computeRefreshBackoff(2 * MINUTE, transient), MINUTE, '剩余寿命的一半');
    assert.equal(policy.computeRefreshBackoff(61_001, transient), 30_500, '向下取整');
    assert.equal(policy.computeRefreshBackoff(20_000, transient), 30_000, '下限 30 秒');
    assert.equal(policy.computeRefreshBackoff(100 * MINUTE, transient), 5 * MINUTE, '上限 5 分钟');
    assert.equal(policy.computeRefreshBackoff(5 * MINUTE), 2.5 * MINUTE, '未传分类时按普通失败处理');
});
