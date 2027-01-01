// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/config/farm-fertilizer-buy-policy.ts
//   core/src/services/farm/index.ts
//   core/src/core/worker.ts
//
// 买肥定时器只在登录后的 startFarmCheckLoop 注册，配置保存走 refreshFarmCheckLoop；
// 因此配置下发时必须按买肥开关/检测间隔的变化重建定时器并立即检查一次。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    FERTILIZER_BUY_TIMER_KEYS,
    isFertilizerBuyTimerEnabled,
    fertilizerBuyTimerConfigChanged,
} = require('../dist/config/farm-fertilizer-buy-policy');

const source = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

test('只有买肥开关状态变化才要求重建定时器', () => {
    assert.deepEqual(FERTILIZER_BUY_TIMER_KEYS, ['fertilizer_buy_organic', 'fertilizer_buy_normal']);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer_buy_organic: false }, { fertilizer_buy_organic: true }), true);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer_buy_organic: true }, { fertilizer_buy_organic: false }), true);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer_buy_normal: false }, { fertilizer_buy_normal: true }), true);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer_buy_organic: true }, { fertilizer_buy_organic: true }), false);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer: 'normal_ripen' }, { fertilizer: 'smart' }), false, '施肥策略变化不重置买肥周期');
    assert.equal(fertilizerBuyTimerConfigChanged({ restaurant_auto_enabled: true }, { restaurant_auto_enabled: false }), false);
    assert.equal(fertilizerBuyTimerConfigChanged(undefined, null), false);
    assert.equal(fertilizerBuyTimerConfigChanged(null, { fertilizer_buy_organic: true }), true);
});

test('开关判断与 isAutomationOn 的 truthy 语义一致', () => {
    assert.equal(isFertilizerBuyTimerEnabled({ fertilizer_buy_organic: true }), true);
    assert.equal(isFertilizerBuyTimerEnabled({ fertilizer_buy_normal: 1 }), true);
    assert.equal(isFertilizerBuyTimerEnabled({ fertilizer_buy_organic: false, fertilizer_buy_normal: false }), false);
    assert.equal(isFertilizerBuyTimerEnabled(undefined), false);
    assert.equal(fertilizerBuyTimerConfigChanged({ fertilizer_buy_organic: 'yes' }, { fertilizer_buy_organic: true }), false);
});

test('静态契约：配置下发时按变化重建买肥定时器并立即检查', () => {
    const worker = source('core/worker.ts');
    assert.match(worker, /fertilizerBuyTimerConfigChanged\(prevAuto, nextAuto\)/);
    assert.match(worker, /prevFertilizerBuyInterval !== nextFertilizerBuyInterval/);
    assert.match(worker, /startFertilizerBuyCheckTimer\(\)/);
    assert.match(worker, /fertilizer_buy_after_save/);
    assert.match(worker, /checkFertilizerBuyOnce\(\)/);
    assert.ok(worker.indexOf('startFertilizerBuyCheckTimer()') < worker.indexOf('fertilizer_buy_after_save'));
});

test('静态契约：farm barrel 导出定时器与立即检查入口', () => {
    const barrel = source('services/farm/index.ts');
    assert.match(barrel, /startFertilizerBuyCheckTimer: scheduler\.startFertilizerBuyCheckTimer/);
    assert.match(barrel, /checkFertilizerBuyOnce: scheduler\.checkFertilizerBuyOnce/);
    const policy = source('config/farm-fertilizer-buy-policy.ts');
    assert.match(policy, /module\.exports/);
    assert.match(policy, /fertilizerBuyTimerConfigChanged/);
});
