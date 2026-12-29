const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = relative => fs.readFileSync(path.join(__dirname, '../..', relative), 'utf8');

test('core/src/config/restaurant-automation.ts 餐厅巡查间隔默认 30 分钟，取整并钳到 1–60', () => {
    const { RESTAURANT_CHECK_MINUTES_DEFAULT, normalizeRestaurantCheckMinutes } = require('../dist/config/restaurant-automation');
    assert.equal(RESTAURANT_CHECK_MINUTES_DEFAULT, 30);
    assert.equal(normalizeRestaurantCheckMinutes(5), 5);
    assert.equal(normalizeRestaurantCheckMinutes('12'), 12);
    assert.equal(normalizeRestaurantCheckMinutes(2.7), 2);
    assert.equal(normalizeRestaurantCheckMinutes(0), 1);
    assert.equal(normalizeRestaurantCheckMinutes(-3), 1);
    assert.equal(normalizeRestaurantCheckMinutes(61), 60);
    assert.equal(normalizeRestaurantCheckMinutes(undefined), 30);
    assert.equal(normalizeRestaurantCheckMinutes('abc'), 30);
    assert.equal(normalizeRestaurantCheckMinutes(true), 30, '布尔值不能被当成 1 分钟');
});

test('core/src/config/account-config-rules.ts 账号配置带默认巡查间隔并规范化用户输入', () => {
    const { normalizeAccountConfig, DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_check_minutes, 30);
    assert.equal(normalizeAccountConfig({ automation: {} }).automation.restaurant_check_minutes, 30);
    assert.equal(normalizeAccountConfig({ automation: { restaurant_check_minutes: 5 } }).automation.restaurant_check_minutes, 5);
    assert.equal(normalizeAccountConfig({ automation: { restaurant_check_minutes: 99 } }).automation.restaurant_check_minutes, 60);
});

function recordingScheduler() {
    const tasks = new Map();
    const calls = [];
    return {
        calls,
        has: name => tasks.has(name),
        clear: (name) => { calls.push(['clear', name]); tasks.delete(name); },
        setTimeoutTask: (name, ms) => { calls.push(['timeout', name, ms]); tasks.set(name, ms); },
        setIntervalTask: (name, ms) => { calls.push(['interval', name, ms]); tasks.set(name, ms); },
    };
}

function loadAutomationWithConfig(t, getAutomationValue) {
    const storeId = require.resolve('../dist/models/store');
    const automationId = require.resolve('../dist/services/restaurant-automation');
    const saved = [storeId, automationId].map(id => require.cache[id]);
    t.after(() => [storeId, automationId].forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    require.cache[storeId] = { id: storeId, filename: storeId, loaded: true, exports: { getAutomation: () => getAutomationValue() } };
    delete require.cache[automationId];
    return require(automationId);
}

test('core/src/services/restaurant-automation.ts 定时器按配置间隔挂载，间隔变化时只替换周期任务', (t) => {
    let auto = { restaurant_auto_enabled: true, restaurant_check_minutes: 5 };
    const automation = loadAutomationWithConfig(t, () => auto);
    const scheduler = recordingScheduler();
    const ready = () => true;

    automation.startRestaurantTimer(scheduler, ready);
    assert.deepEqual(scheduler.calls.filter(([kind]) => kind !== 'clear'), [
        ['timeout', 'restaurant_initial', 30_000],
        ['interval', 'restaurant_interval', 5 * 60_000],
    ]);

    scheduler.calls.length = 0;
    automation.startRestaurantTimer(scheduler, ready);
    assert.deepEqual(scheduler.calls, [], '普通配置同步不重置周期');

    auto = { ...auto, restaurant_check_minutes: 12 };
    automation.startRestaurantTimer(scheduler, ready);
    assert.deepEqual(scheduler.calls.filter(([kind]) => kind !== 'clear'), [['interval', 'restaurant_interval', 12 * 60_000]], '改间隔不触发首跑');

    scheduler.calls.length = 0;
    auto = { ...auto, restaurant_auto_enabled: false };
    automation.startRestaurantTimer(scheduler, ready);
    assert.equal(scheduler.has('restaurant_interval'), false);
    auto = { ...auto, restaurant_auto_enabled: true };
    automation.startRestaurantTimer(scheduler, ready);
    assert.deepEqual(scheduler.calls.filter(([kind]) => kind !== 'clear'), [
        ['timeout', 'restaurant_initial', 30_000],
        ['interval', 'restaurant_interval', 12 * 60_000],
    ], '关后重开按当前间隔重新挂载');
});

test('web/src/components/settings/RestaurantStrategyPanel.vue 策略设置可填巡查间隔并随策略一起保存', () => {
    const panel = read('web/src/components/settings/RestaurantStrategyPanel.vue');
    assert.match(panel, /v-model\.number="checkMinutes"/);
    assert.match(panel, /min="1" max="60"/);
    assert.match(panel, /model\.value\.restaurant_check_minutes = clampCheckMinutes\(value\)/);
    assert.match(panel, /每 \{\{ checkMinutes \}\} 分钟/);
    assert.doesNotMatch(panel, /每 30 分钟只读一次/);
});
