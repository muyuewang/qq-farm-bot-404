const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createDataProvider } = require('../dist/runtime/data-provider');
const { mountFarmRoutes } = require('../dist/controllers/admin/farm-routes');

test('旧自动化接口一次提交 118 项只落盘、递增版本和通知一次，确认失败不误报成功', async () => {
    let persisted;
    let writes = 0;
    let revision = 0;
    let calls = 0;
    const provider = createDataProvider({
        getAccounts: () => ({ accounts: [{ id: '1' }] }),
        workers: { 1: {} },
        store: {
            applyConfigSnapshot(snapshot, options) {
                assert.equal(options.accountId, '1');
                writes++;
                persisted = snapshot;
            },
            getConfigSnapshot: () => persisted,
        },
        nextConfigRevision: () => ++revision,
        buildConfigSnapshotForAccount: () => ({ ...persisted, __revision: revision }),
        callWorkerApi: async (id, method, config) => {
            calls++;
            assert.equal(id, '1');
            assert.equal(method, 'applyRuntimeConfigSnapshot');
            if (calls > 1) throw new Error('API Timeout');
            return { appliedRevision: config.__revision };
        },
    });
    let save;
    mountFarmRoutes({
        get() {}, delete() {},
        post(url, fn) { if (url === '/api/automation') save = fn; },
    }, { provider });
    const res = {
        status(code) { this.code = code; return this; },
        json(data) { this.body = data; },
    };
    const headers = { 'x-account-id': '1' };
    const body = Object.fromEntries(Array.from({ length: 118 }, (_, i) => ['key' + i, true]));
    await save({ headers, body }, res);
    assert.deepEqual([writes, revision, calls], [1, 1, 1]);
    assert.deepEqual(res.body.data.automation, body);
    assert.equal(res.body.ok, true);
    await save({ headers, body: { farm: false } }, res);
    assert.equal(res.code, 202);
    assert.equal(res.body.unconfirmed, true);
    assert.equal(res.body.ok, false);
    await save({ headers, body: [] }, res);
    assert.equal(res.code, 400);
    assert.deepEqual([writes, revision, calls], [2, 2, 2]);
});

test('无关配置同步不重置商店定时器，变更只启动对应商店一次', () => {
    const filename = path.resolve(__dirname, '../dist/core/worker.js');
    const starts = [];
    const noop = () => {};
    let automation = {};
    const modules = {
        'node:worker_threads': {},
        '../config/config': { CONFIG: {} },
        '../config/notification-types': require('../dist/config/notification-types'),
        '../models/store': {
            getAutomation: () => automation,
            applyConfigSnapshot(snapshot) { automation = snapshot.automation; return snapshot; },
            getFertilizerBuyCheckIntervalMinutes: () => 60,
        },
        '../services/email': { configureEmailClaim: noop },
        '../services/status': { setRecordGoldExpHook: noop },
        './worker-api': { WorkerApiDispatcher: class {} },
        './worker-session': require('../dist/core/worker-session'),
        '../services/scheduler': { createScheduler: () => ({
            clear: noop,
            setIntervalTask(name, ms, fn, options) {
                assert.equal(options.runImmediately, true);
                starts.push(name);
            },
        }) },
        '../config/farm-fertilizer-buy-policy': require('../dist/config/farm-fertilizer-buy-policy'),
        '../services/rare-shop-auto': require('../dist/services/rare-shop-auto'),
        '../services/mystery-shop-auto': require('../dist/services/mystery-shop-auto'),
        '../services/close-friend-auto': require('../dist/services/close-friend-auto'),
        '../services/qingmei-auto': { isQingMeiAutomationEnabled: () => false },
        '../services/travel-auto': { startTravelTimer: noop },
        '../services/pet-care-auto': { startPetCareTimer: noop },
        '../services/restaurant-automation': { startRestaurantTimer: noop },
        '../services/farm': { refreshFarmCheckLoop: noop, startFertilizerBuyCheckTimer: noop, checkFertilizerBuyOnce: async () => {} },
        '../services/friend': { refreshFriendCheckLoop: noop },
        '../utils/utils': { setLogHook: noop },
    };
    const configure = vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}
        ;session.markLoginReady(); applyRuntimeConfig`, {
        exports: {}, process: { env: {}, on: noop, send: noop },
        require: key => modules[key] || {},
    }, { filename });
    const shops = { rare_shop_auto_refresh: true, mystery_shop_auto_buy: true };
    configure({ automation: shops });
    for (let i = 0; i < 118; i++)
        configure({ automation: { ...shops, farm: !!(i % 2) } });
    assert.deepEqual(starts, ['mystery_shop_interval', 'rare_shop_interval']);
    configure({ automation: { ...shops, rare_shop_purchase_notify: true } });
    assert.deepEqual(starts.slice(2), ['rare_shop_interval']);
    configure({ automation: {} });
    assert.equal(starts.length, 3);
});

test('餐厅排队超时不切场景，读取失败仍恢复原场景并记录分段耗时', async () => {
    const filename = path.resolve(__dirname, '../dist/services/restaurant/transport.js');
    const scenes = [];
    const records = [];
    const record = (tag, msg, meta) => records.push(meta);
    const modules = {
        '../../utils/network': {
            getUserState: () => ({ globalSceneId: 2 }),
            getWs: () => 'test',
            loginGameScene: async id => scenes.push(id),
        },
        '../automation-lock': require('../dist/services/automation-lock'),
        '../ranch/context': { runWithSendContext: (_, fn) => fn() },
        '../../utils/utils': { log: record, logWarn: record },
    };
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module: mod, exports: mod.exports, require: key => modules[key] || {},
    }, { filename });
    const { inScene } = mod.exports;
    await assert.rejects(inScene(assert.fail, { deadline: Date.now() - 1 }), { code: 'AUTOMATION_QUEUE_TIMEOUT' });
    assert.deepEqual(scenes, []);
    await assert.rejects(inScene(async () => { throw new Error('fixture'); }, { deadline: Date.now() + 1000 }), /fixture/);
    assert.deepEqual(scenes, [3, 2]);
    assert.deepEqual(records.map(item => item.result), ['queue_timeout', 'read_failed']);
    for (const key of ['queueMs', 'enterMs', 'readMs', 'restoreMs'])
        assert.ok(Number.isFinite(records[1][key]));
});
