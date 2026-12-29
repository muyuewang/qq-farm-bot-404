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

test('core/src/services/restaurant-automation.ts 使用统一调度，只在间隔或开关变化时重排', t => {
    let auto = { restaurant_auto_enabled: true, restaurant_check_minutes: 5 };
    const service = loadAutomationWithConfig(t, () => auto);
    const scheduler = recordingScheduler();
    let wakes = 0;
    const setup = () => service.startRestaurantTimer(scheduler, () => true, () => wakes++);
    const clock = t.mock.method(Date, 'now', () => 100000);
    setup();
    assert.equal(service.nextRunAt(), 130000);
    clock.mock.mockImplementation(() => 105000);
    setup();
    assert.equal(wakes, 1);
    assert.equal(service.nextRunAt(), 130000);
    auto.restaurant_check_minutes = 12;
    setup();
    assert.equal(service.nextRunAt(), 105000 + 12 * 60000);
    auto.restaurant_auto_enabled = false;
    setup();
    assert.equal(service.nextRunAt(), Infinity);
    auto.restaurant_auto_enabled = true;
    setup();
    assert.equal(service.nextRunAt(), 135000);
    assert.deepEqual(scheduler.calls, [], '餐厅不再注册独立的周期定时器');
});

test('web/src/components/settings/RestaurantStrategyPanel.vue 策略设置可填巡查间隔并随策略一起保存', () => {
    const panel = read('web/src/components/settings/RestaurantStrategyPanel.vue');
    assert.match(panel, /v-model\.number="checkMinutes"/);
    assert.match(panel, /min="1" max="60"/);
    assert.match(panel, /model\.value\.restaurant_check_minutes = clampCheckMinutes\(value\)/);
    assert.match(panel, /每 \{\{ checkMinutes \}\} 分钟/);
    assert.doesNotMatch(panel, /每 30 分钟只读一次/);
});
