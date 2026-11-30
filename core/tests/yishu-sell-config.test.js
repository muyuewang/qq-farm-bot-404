// core/src/config/yishu-sell-config.ts
const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeYishuSellAfterTime } = require('../dist/config/yishu-sell-config');
const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/models/store/shared-state');

test('以薯换福出售时间归一化：空值与非法格式表示不限时间', () => {
    assert.equal(normalizeYishuSellAfterTime(''), '');
    assert.equal(normalizeYishuSellAfterTime('  '), '');
    assert.equal(normalizeYishuSellAfterTime('invalid'), '');
    assert.equal(normalizeYishuSellAfterTime(null), '');
});

test('以薯换福出售时间归一化：支持中英文冒号和空格并补齐位数', () => {
    assert.equal(normalizeYishuSellAfterTime('7:5'), '07:05');
    assert.equal(normalizeYishuSellAfterTime('7 : 5'), '07:05');
    assert.equal(normalizeYishuSellAfterTime('7：5'), '07:05');
});

test('以薯换福出售时间归一化：小时分钟超界时钳制到合法范围', () => {
    assert.equal(normalizeYishuSellAfterTime('25:90'), '23:59');
    assert.equal(normalizeYishuSellAfterTime('-1:60'), '');
});

test('账号配置应用路径保留默认值、显式空串与归一化结果', () => {
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.yishu_sell_after_time, '14:00');
    assert.equal(normalizeAccountConfig({ automation: {} }).automation.yishu_sell_after_time, '14:00');
    assert.equal(normalizeAccountConfig({ automation: { yishu_sell_after_time: '7：5' } }).automation.yishu_sell_after_time, '07:05');
    assert.equal(normalizeAccountConfig({ automation: { yishu_sell_after_time: '' } }).automation.yishu_sell_after_time, '');
    assert.equal(normalizeAccountConfig({ automation: { yishu_sell_after_time: 'bad' } }).automation.yishu_sell_after_time, '');
});
