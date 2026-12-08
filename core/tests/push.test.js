const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    buildDingTalkWebhook,
    createDingTalkSign,
    isPushResultSuccess,
} = require('../dist/services/push');
const { formatSystemDateTime24 } = require('../dist/utils/utils');
const { updateRuntimeConfig } = require('../dist/config/config');

const ROOT = path.resolve(__dirname, '../..');
function readRepoFile(relative) {
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

// core/src/services/push.ts

test('buildDingTalkWebhook converts a legacy access token to an official webhook', () => {
    const url = new URL(buildDingTalkWebhook('', 'legacy-token'));

    assert.equal(url.origin, 'https://oapi.dingtalk.com');
    assert.equal(url.pathname, '/robot/send');
    assert.equal(url.searchParams.get('access_token'), 'legacy-token');
});

test('buildDingTalkWebhook keeps a complete webhook address', () => {
    const endpoint = 'https://oapi.dingtalk.com/robot/send?access_token=complete-token';

    assert.equal(buildDingTalkWebhook(endpoint, ''), endpoint);
});

test('buildDingTalkWebhook appends the documented timestamp and signature', () => {
    const endpoint = 'https://oapi.dingtalk.com/robot/send?access_token=signed-token';
    const secret = 'SEC-test-secret';
    const timestamp = 1_700_000_000_000;
    const expectedSign = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}\n${secret}`, 'utf8')
        .digest('base64');
    const url = new URL(buildDingTalkWebhook(endpoint, '', secret, timestamp));

    assert.equal(createDingTalkSign(secret, timestamp), expectedSign);
    assert.equal(url.searchParams.get('timestamp'), String(timestamp));
    assert.equal(url.searchParams.get('sign'), expectedSign);
});

test('buildDingTalkWebhook rejects non-DingTalk endpoints', () => {
    assert.throws(
        () => buildDingTalkWebhook('https://example.com/robot/send?access_token=test', ''),
        /钉钉 Webhook 地址格式无效/,
    );
});

test('isPushResultSuccess 把各渠道业务成功码统一视为成功', () => {
    // Issue #62：bark 实际已收到通知，但 { code: 200 } 被判成失败
    assert.equal(isPushResultSuccess({ code: 200, message: 'success' }), true);
    assert.equal(isPushResultSuccess({ code: '200' }), true);
    assert.equal(isPushResultSuccess({ code: 200, msg: '请求成功' }), true);
    assert.equal(isPushResultSuccess({ code: 0 }), true);
    assert.equal(isPushResultSuccess({ errcode: 0, errmsg: 'ok' }), true);
    assert.equal(isPushResultSuccess({ status: 200 }), true);
    assert.equal(isPushResultSuccess({ status: 'success' }), true);
    assert.equal(isPushResultSuccess({}), true);
});

test('isPushResultSuccess 不把失败返回当成成功', () => {
    assert.equal(isPushResultSuccess({ error: { message: 'push failed' } }), false);
    assert.equal(isPushResultSuccess({ code: 400, message: 'failed' }), false);
    assert.equal(isPushResultSuccess({ errcode: 310000, errmsg: 'sign not match' }), false);
    assert.equal(isPushResultSuccess({ status: 500 }), false);
    assert.equal(isPushResultSuccess(null), false);
    assert.equal(isPushResultSuccess('ok'), false);
});

test('下线提醒测试消息时间按系统时区输出，不使用 UTC', () => {
    // 用户 21:47 收到消息，正文却显示 13:47，说明时间用了 toISOString（UTC）
    updateRuntimeConfig({ timeZone: 'Asia/Shanghai' });
    assert.equal(formatSystemDateTime24(0), '1970-01-01 08:00:00');
    updateRuntimeConfig({ timeZone: 'UTC' });
    assert.equal(formatSystemDateTime24(0), '1970-01-01 00:00:00');
    updateRuntimeConfig({ timeZone: 'Asia/Shanghai' });
});

test('推送成功判定接入各渠道业务码', () => {
    const source = readRepoFile('core/src/services/push.ts');
    assert.match(source, /const PUSH_SUCCESS_CODES = new Set\(\[[^\]]*'200'/);
    assert.match(source, /function isPushResultSuccess\(raw: any\): boolean/);
    assert.match(source, /const ok: boolean = isPushResultSuccess\(raw\);/);
    assert.match(source, /isPushResultSuccess,/);
});

test('下线提醒测试接口使用系统时区时间戳', () => {
    const source = readRepoFile('core/src/controllers/admin/account-routes.ts');
    assert.match(source, /const ts = formatSystemDateTime24\(\)/);
    assert.doesNotMatch(source, /toISOString\(\)\.replace\('T', ' '\)/);
});
