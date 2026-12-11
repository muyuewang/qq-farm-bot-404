const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    describeWxHttpFailure,
    logWxLoginFailure,
} = require('../dist/services/wx-login/credential-errors');
const { sanitizeMeta } = require('../dist/services/logger');
const { WxLoginService } = require('../dist/services/wx-login/service');

const ROUTES = fs.readFileSync(path.join(__dirname, '../src/controllers/admin/wx-login-routes.ts'), 'utf8');

test('回调 403 的 code/msg 转成结构化日志字段', () => {
    const detail = describeWxHttpFailure(
        'oauth_callback',
        403,
        Buffer.from('{"code":-107,"msg":"RC_NO_AUTH_ERR","user_info":null}'),
    );
    assert.deepEqual(detail, {
        stage: 'oauth_callback',
        status: 403,
        code: -107,
        msg: 'RC_NO_AUTH_ERR',
    });
});

test('日志详情不携带凭据原文，超长或非 JSON 回包被安全处理', () => {
    const body = JSON.stringify({
        code: -107,
        msg: `RC_NO_AUTH_ERR ${'x'.repeat(500)}\naccess_token=SECRET_ACCESS`,
        access_token: 'SECRET_ACCESS',
        login_buffer: 'SECRET_BUFFER',
        wx_code: 'SECRET_CODE',
    });
    const detail = describeWxHttpFailure('oauth_callback', 403, body);
    assert.equal(detail.code, -107);
    assert.ok(detail.msg.length <= 120, 'msg 必须限长');
    assert.ok(!detail.msg.includes('\n'), 'msg 不能含换行');
    assert.ok(!JSON.stringify(detail).includes('SECRET_'), '不能带出凭据原文');
    assert.deepEqual(describeWxHttpFailure('oauth_callback', 502, '<html>forbidden</html>'), {
        stage: 'oauth_callback',
        status: 502,
        code: null,
        msg: '',
    });
    assert.equal(describeWxHttpFailure('oauth_callback', 0, '').status, 0);
});

test('confirm 回调 403 抛出的错误保留阶段详情', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        status: 403,
        headers: new Headers(),
        arrayBuffer: async () => Buffer.from('{"code":-107,"msg":"RC_NO_AUTH_ERR"}'),
    });
    try {
        const session = { cookies: new Map(), uuid: 'uuid', oauthCode: 'oauth-code' };
        await assert.rejects(() => new WxLoginService().confirm(session), (error) => {
            assert.match(error.message, /WeChat authorization callback failed \(HTTP 403\)/);
            assert.deepEqual(error.wxFailure, {
                stage: 'oauth_callback',
                status: 403,
                code: -107,
                msg: 'RC_NO_AUTH_ERR',
            });
            return true;
        });
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('扫码登录失败写入模块日志，且诊断码不会被日志脱敏规则抹掉', () => {
    const logged = [];
    const logger = { error: (message, meta) => logged.push({ message, meta }) };
    const error = Object.assign(new Error('WeChat authorization callback failed (HTTP 403)'), {
        wxFailure: describeWxHttpFailure('oauth_callback', 403, '{"code":-107,"msg":"RC_NO_AUTH_ERR"}'),
    });

    logWxLoginFailure(logger, 'confirm', error, 'task-1');

    assert.equal(logged.length, 1);
    assert.equal(logged[0].message, '微信扫码登录失败');
    assert.equal(logged[0].meta.stage, 'oauth_callback');
    assert.equal(logged[0].meta.wxMsg, 'RC_NO_AUTH_ERR');
    assert.equal(logged[0].meta.taskId, 'task-1');
    const safe = sanitizeMeta(logged[0].meta);
    assert.equal(safe.statusCode, 403);
    assert.equal(safe.errorCode, -107);
    assert.ok(!JSON.stringify(safe).includes('[REDACTED]'), '诊断字段不能落在脱敏名单里');
    assert.match(safe.error, /HTTP 403/);
});

test('业务码错误没有 wxFailure 时仍能记录阶段与错误码', () => {
    const logged = [];
    const logger = { error: (message, meta) => logged.push({ message, meta }) };
    const error = Object.assign(new Error('WeChat login_buffer failed: code=-101 credential response rejected'), {
        wxStage: 'login_buffer',
        wxCode: -101,
    });

    logWxLoginFailure(logger, 'code', error);

    assert.equal(logged.length, 1);
    const safe = sanitizeMeta(logged[0].meta);
    assert.equal(safe.stage, 'login_buffer');
    assert.equal(safe.errorCode, -101);
    assert.equal(safe.statusCode, 0);
    assert.equal(safe.taskId, '');
    assert.ok(!JSON.stringify(safe).includes('[REDACTED]'));
});

test('没有数字码时省略 errorCode，避免日志出现脱敏噪声', () => {
    const logged = [];
    const logger = { error: (message, meta) => logged.push({ message, meta }) };
    logWxLoginFailure(logger, 'poll', new Error('Unrecognized WeChat QR polling response'));
    const safe = sanitizeMeta(logged[0].meta);
    assert.equal(safe.errorCode, undefined);
    assert.equal(safe.stage, 'poll');
    assert.ok(!JSON.stringify(safe).includes('[REDACTED]'));
});

test('扫码路由的四个失败分支都接入失败日志', () => {
    assert.match(ROUTES, /createModuleLogger\('wx-login'\)/);
    assert.match(ROUTES, /logWxLoginFailure\(/);
    assert.ok((ROUTES.match(/logWxLoginFailure\(/g) || []).length >= 4);
});
