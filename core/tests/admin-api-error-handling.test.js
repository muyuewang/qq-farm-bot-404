const assert = require('node:assert/strict');
const test = require('node:test');

const { handleApiError } = require('../dist/controllers/admin/middleware.js');

function createResponse() {
    return {
        // Express 的 res.json() 未显式设置状态码时默认返回 200。
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

test('账号未就绪类运行时错误按业务失败返回 200，不伪装成 500 Internal Server Error', () => {
    const messages = [
        '账号未运行',
        '账号未连接',
        '账号已离线',
        '账号连接已断开',
        '连接未打开: FarmService.GetAllLands',
        '账号尚未登录: FarmService.GetAllLands',
        'API Timeout',
        'Request Timeout',
    ];
    for (const message of messages) {
        const res = createResponse();
        handleApiError(res, new Error(message));
        assert.equal(res.statusCode, 200, message);
        assert.deepEqual(res.body, { ok: false, error: message }, message);
    }
});

test('core/src/controllers/admin/middleware.ts 将网关让路标记为可恢复的查询失败', () => {
    const res = createResponse();
    handleApiError(res, Object.assign(new Error('网关暂未回包'), { name: 'GatewayBusyError' }));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: false, error: '网关暂未回包', gatewayBackoff: true });
});

test('真正未知的异常仍返回 500，避免把程序错误吞成账号状态', () => {
    const res = createResponse();
    handleApiError(res, new TypeError('unexpected broken state'));
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, 'unexpected broken state');
});
