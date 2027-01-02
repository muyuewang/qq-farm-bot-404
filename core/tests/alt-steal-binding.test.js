const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    DEFAULT_ACCOUNT_CONFIG,
    normalizeAccountConfig,
    normalizeAltBindMainAccountId,
    normalizeAltWaitStealTimeoutMinutes,
} = require('../dist/config/account-config-rules');
const {
    buildAltHarvestBatchKey,
    evaluateAltHarvestDeferral,
    markAltHarvestReleased,
    clearAltHarvestWait,
    resetAltHarvestWaitState,
} = require('../dist/services/farm/alt-harvest-wait');
const { createAltStealCoordinator } = require('../dist/runtime/alt-steal-coordinator');
const { buildFriendVisitPlan } = require('../dist/services/friend/visit-plan');
const { mountAccountRoutes } = require('../dist/controllers/admin/account-routes');
const store = require('../dist/models/store');

// ==================== 1. 配置归一化与路由自绑定/循环绑定校验 ====================

test('配置归一化：默认值、超时 clamp (1..240) 与未绑定时强制关闭等待开关', () => {
    assert.equal(DEFAULT_ACCOUNT_CONFIG.altBindMainAccountId, '');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.altWaitStealEnabled, false);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.altWaitStealTimeoutMinutes, 15);

    assert.equal(normalizeAltBindMainAccountId('  acc-main  '), 'acc-main');
    assert.equal(normalizeAltBindMainAccountId(null), '');
    assert.equal(normalizeAltWaitStealTimeoutMinutes(0), 1);
    assert.equal(normalizeAltWaitStealTimeoutMinutes(-5), 1);
    assert.equal(normalizeAltWaitStealTimeoutMinutes(999), 240);
    assert.equal(normalizeAltWaitStealTimeoutMinutes('30'), 30);
    assert.equal(normalizeAltWaitStealTimeoutMinutes('invalid', 15), 15);

    const noMain = normalizeAccountConfig({
        altBindMainAccountId: '   ',
        altWaitStealEnabled: true,
        altWaitStealTimeoutMinutes: 300,
    });
    assert.equal(noMain.altBindMainAccountId, '');
    assert.equal(noMain.altWaitStealEnabled, false);
    assert.equal(noMain.altWaitStealTimeoutMinutes, 240);

    const withMain = normalizeAccountConfig({
        altBindMainAccountId: 'main-1',
        altWaitStealEnabled: true,
        altWaitStealTimeoutMinutes: 0,
    });
    assert.equal(withMain.altBindMainAccountId, 'main-1');
    assert.equal(withMain.altWaitStealEnabled, true);
    assert.equal(withMain.altWaitStealTimeoutMinutes, 1);
});

test('POST /api/settings/save 拒绝自绑定、循环绑定链，且未绑定时关闭等待开关', async () => {
    const routes = new Map();
    const mockApp = {
        get: () => {},
        delete: () => {},
        post: (routePath, handler) => routes.set(routePath, handler),
    };
    const savedCalls = [];
    const ctx = {
        provider: {
            getAccounts: () => ({
                accounts: [
                    { id: 'acc-a', name: 'A' },
                    { id: 'acc-b', name: 'B' },
                    { id: 'acc-c', name: 'C' },
                ],
            }),
            saveSettings: async (id, body) => {
                savedCalls.push({ id, body });
                return { saved: true, confirmed: true, status: 'confirmed', ...body };
            },
        },
    };
    mountAccountRoutes(mockApp, ctx);
    const saveHandler = routes.get('/api/settings/save');
    assert.equal(typeof saveHandler, 'function');

    const origGetAltBind = store.getAltBindMainAccountId;
    const bindingMap = { 'acc-a': '', 'acc-b': 'acc-c', 'acc-c': 'acc-a' };
    store.getAltBindMainAccountId = (id) => bindingMap[String(id)] || '';

    function invoke(accountId, body) {
        return new Promise((resolve) => {
            const req = {
                headers: { 'x-account-id': accountId },
                body,
                query: {},
                params: {},
            };
            const res = {
                statusCode: 200,
                status(code) {
                    this.statusCode = code;
                    return this;
                },
                json(payload) {
                    resolve({ statusCode: this.statusCode, payload });
                },
            };
            Promise.resolve(saveHandler(req, res)).catch((err) => resolve({ statusCode: 500, error: err }));
        });
    }

    try {
        // 自绑定：A -> A
        const selfRes = await invoke('acc-a', { altBindMainAccountId: 'acc-a', altWaitStealEnabled: true });
        assert.equal(selfRes.statusCode, 400);
        assert.match(selfRes.payload.error, /不能将账号绑定为自己的大号/);

        // 循环绑定链：A -> B -> C -> A
        const cycleRes = await invoke('acc-a', { altBindMainAccountId: 'acc-b', altWaitStealEnabled: true });
        assert.equal(cycleRes.statusCode, 400);
        assert.match(cycleRes.payload.error, /不能形成循环绑定关系/);

        // 正常绑定（断环后 A -> B，B -> ''）
        bindingMap['acc-b'] = '';
        const okRes = await invoke('acc-a', { altBindMainAccountId: 'acc-b', altWaitStealEnabled: true });
        assert.equal(okRes.statusCode, 200);
        assert.equal(okRes.payload.ok, true);
        assert.equal(savedCalls.at(-1).body.altBindMainAccountId, 'acc-b');
        assert.equal(savedCalls.at(-1).body.altWaitStealEnabled, true);

        // 清空大号时强制 altWaitStealEnabled = false
        const clearRes = await invoke('acc-a', { altBindMainAccountId: '', altWaitStealEnabled: true });
        assert.equal(clearRes.statusCode, 200);
        assert.equal(savedCalls.at(-1).body.altBindMainAccountId, '');
        assert.equal(savedCalls.at(-1).body.altWaitStealEnabled, false);
    } finally {
        store.getAltBindMainAccountId = origGetAltBind;
    }
});

// ==================== 2. 小号延后收获状态机 ====================

test('alt-harvest-wait：首次成熟等待、60s 节流通知、放行后立即收获、超时兜底、新批次重新等待', () => {
    resetAltHarvestWaitState();

    const batch1Key = buildAltHarvestBatchKey(
        [{ landId: 3, plantId: 101 }, { landId: 1, plantId: 102 }],
        [3, 1],
    );
    assert.equal(batch1Key, '1:102,3:101');

    // 首次检测到成熟：等待并通知 master、记录日志
    const r1 = evaluateAltHarvestDeferral({
        landIds: [1, 3],
        batchKey: batch1Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 10,
        now: 1_000_000,
    });
    assert.equal(r1.action, 'wait');
    assert.equal(r1.shouldNotifyMaster, true);
    assert.equal(r1.shouldLog, true);

    // 30 秒内再次巡田：继续等待，不重复通知、不重复记日志
    const r2 = evaluateAltHarvestDeferral({
        landIds: [1, 3],
        batchKey: batch1Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 10,
        now: 1_030_000,
    });
    assert.equal(r2.action, 'wait');
    assert.equal(r2.shouldNotifyMaster, false);
    assert.equal(r2.shouldLog, false);

    // 超过 60 秒：允许重新通知 master，但不重复记日志
    const r3 = evaluateAltHarvestDeferral({
        landIds: [1, 3],
        batchKey: batch1Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 10,
        now: 1_061_000,
    });
    assert.equal(r3.action, 'wait');
    assert.equal(r3.shouldNotifyMaster, true);
    assert.equal(r3.shouldLog, false);

    // 收到 master 放行后：同一批次直接收获
    assert.equal(markAltHarvestReleased(batch1Key, 'main_stolen', 2, 1_065_000), true);
    const r4 = evaluateAltHarvestDeferral({
        landIds: [1, 3],
        batchKey: batch1Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 10,
        now: 1_066_000,
    });
    assert.equal(r4.action, 'harvest');
    assert.equal(r4.releaseReason, 'main_stolen');
    assert.equal(r4.stolenCount, 2);

    // 清理后新一轮成熟作物生成新 batchKey，重新进入等待并测试本地超时兜底
    clearAltHarvestWait([1, 3]);
    const batch2Key = buildAltHarvestBatchKey([{ landId: 2, plantId: 205 }], [2]);
    assert.notEqual(batch2Key, batch1Key);

    const r5 = evaluateAltHarvestDeferral({
        landIds: [2],
        batchKey: batch2Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 5,
        now: 2_000_000,
    });
    assert.equal(r5.action, 'wait');
    assert.equal(r5.shouldNotifyMaster, true);

    // 超过 5 分钟本地超时：自动放行收获
    const r6 = evaluateAltHarvestDeferral({
        landIds: [2],
        batchKey: batch2Key,
        enabled: true,
        mainAccountId: 'main-1',
        timeoutMinutes: 5,
        now: 2_000_000 + 5 * 60_000,
    });
    assert.equal(r6.action, 'harvest');
    assert.equal(r6.releaseReason, 'local_timeout');

    resetAltHarvestWaitState();
});

test('手动收获 (opType === "harvest") 绝不走延后收获拦截逻辑', () => {
    const schedulerSrc = fs.readFileSync(
        path.join(__dirname, '../src/services/farm/scheduler.ts'),
        'utf8',
    );
    // 确保仅 opType === 'all' 经过 applyAltHarvestDeferral，手动 opType === 'harvest' 直接走 status.harvestable
    assert.match(schedulerSrc, /const\s+harvestable\s*=\s*opType\s*===\s*'all'[\s\S]*?\?\s*applyAltHarvestDeferral\([\s\S]*?:\s*status\.harvestable;/);
});

// ==================== 3. Master 协调器 ====================

function createMockWorker(accountId, { connected = true, gid = 1000, name = accountId } = {}) {
    const sent = [];
    return {
        id: accountId,
        name,
        nick: name,
        stopping: false,
        terminalHandled: false,
        status: {
            connection: { connected },
            status: { gid },
        },
        process: {
            send(msg) {
                sent.push(msg);
            },
        },
        sent,
    };
}

test('Master 协调器：小号成熟 -> 通知大号 -> 大号完成 -> 放行小号', () => {
    let fakeNow = 100_000;
    const timers = [];
    const workers = {
        main1: createMockWorker('main1', { connected: true, gid: 10001 }),
        alt1: createMockWorker('alt1', { connected: true, gid: 20001 }),
    };
    const configs = {
        main1: { automation: { friend: true, friend_steal: true } },
        alt1: { altBindMainAccountId: 'main1', altWaitStealEnabled: true, altWaitStealTimeoutMinutes: 10 },
    };
    const coord = createAltStealCoordinator({
        workers,
        getAccountConfig: (id) => configs[id],
        now: () => fakeNow,
        setTimer: (fn, ms) => {
            const handle = { fn, ms, cleared: false };
            timers.push(handle);
            return handle;
        },
        clearTimer: (h) => { h.cleared = true; },
    });

    const res1 = coord.handleAltHarvestReady('alt1', {
        altGid: 20001,
        altName: '小号1',
        landIds: [1, 2],
        batchKey: '1:101,2:102',
    });
    assert.equal(res1.action, 'notified');
    assert.equal(workers.main1.sent.length, 1);
    assert.equal(workers.main1.sent[0].type, 'priority_steal_alt');
    assert.equal(workers.main1.sent[0].altAccountId, 'alt1');
    assert.equal(workers.main1.sent[0].altGid, 20001);

    // 60s 内同批次节流
    fakeNow += 20_000;
    const resThrottle = coord.handleAltHarvestReady('alt1', {
        altGid: 20001,
        landIds: [1, 2],
        batchKey: '1:101,2:102',
    });
    assert.equal(resThrottle.action, 'throttled');
    assert.equal(workers.main1.sent.length, 1);

    // 大号回报偷取完成 -> 立即放行小号并清理定时器
    const doneRes = coord.handleAltStealDone('main1', {
        altAccountId: 'alt1',
        batchKey: '1:101,2:102',
        result: 'stolen',
        stolenCount: 2,
    });
    assert.equal(doneRes.action, 'released');
    assert.equal(doneRes.reason, 'main_stolen');
    assert.equal(timers[0].cleared, true);
    assert.equal(workers.alt1.sent.length, 1);
    assert.equal(workers.alt1.sent[0].type, 'alt_harvest_release');
    assert.equal(workers.alt1.sent[0].reason, 'main_stolen');
    assert.equal(workers.alt1.sent[0].stolenCount, 2);
    assert.equal(coord.getPendingSnapshot().length, 0);
});

test('Master 协调器：大号未启动时等待并在上线后立刻偷取，关闭偷菜则立即放行，main_not_ready 不误放行', () => {
    const timers = [];
    const workers = {
        main1: createMockWorker('main1', { connected: false, gid: 10001 }),
        alt1: createMockWorker('alt1', { connected: true, gid: 20001 }),
    };
    const configs = {
        main1: { automation: { friend: true, friend_steal: true } },
        alt1: { altBindMainAccountId: 'main1', altWaitStealEnabled: true, altWaitStealTimeoutMinutes: 10 },
    };
    const coord = createAltStealCoordinator({
        workers,
        getAccountConfig: (id) => configs[id],
        setTimer: (fn, ms) => {
            const handle = { fn, ms, cleared: false };
            timers.push(handle);
            return handle;
        },
        clearTimer: (h) => { h.cleared = true; },
    });

    // 大号未启动/未连接 -> 保留等待并启动超时定时器，不立刻放行
    const rOffline = coord.handleAltHarvestReady('alt1', { altGid: 20001, landIds: [1], batchKey: '1:101' });
    assert.equal(rOffline.action, 'waiting_main');
    assert.equal(workers.alt1.sent.length, 0);
    assert.equal(workers.main1.sent.length, 0);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 10 * 60_000);
    assert.equal(coord.getPendingSnapshot().length, 1);

    // 大号在等待期间启动上线 -> handleWorkerReady 立刻补发 priority_steal_alt
    workers.main1.status.connection.connected = true;
    const readyRes = coord.handleWorkerReady('main1');
    assert.deepEqual(readyRes.notifiedAlts, ['alt1']);
    assert.equal(workers.main1.sent.length, 1);
    assert.equal(workers.main1.sent[0].type, 'priority_steal_alt');

    // 若大号刚连上尚未 loginReady，回报 main_not_ready 不误放行小号，保留等待
    const notReadyRes = coord.handleAltStealDone('main1', {
        altAccountId: 'alt1',
        batchKey: '1:101',
        result: 'main_not_ready',
    });
    assert.equal(notReadyRes.action, 'waiting_main');
    assert.equal(workers.alt1.sent.length, 0);
    assert.equal(coord.getPendingSnapshot().length, 1);

    // 大号再次 ready 补发后完成偷取 -> 立刻放行小号
    const readyAgain = coord.handleWorkerReady('main1');
    assert.deepEqual(readyAgain.notifiedAlts, ['alt1']);
    const doneRes = coord.handleAltStealDone('main1', {
        altAccountId: 'alt1',
        batchKey: '1:101',
        result: 'stolen',
        stolenCount: 1,
    });
    assert.equal(doneRes.action, 'released');
    assert.equal(doneRes.reason, 'main_stolen');
    assert.equal(timers[0].cleared, true);
    assert.equal(workers.alt1.sent[0].type, 'alt_harvest_release');

    // 大号在线但关闭偷菜 -> 立即放行
    configs.main1.automation.friend_steal = false;
    const rDisabled = coord.handleAltHarvestReady('alt1', { altGid: 20001, landIds: [2], batchKey: '2:202' });
    assert.equal(rDisabled.action, 'released');
    assert.equal(rDisabled.reason, 'main_steal_disabled');
    assert.equal(workers.alt1.sent[1].reason, 'main_steal_disabled');
});

test('Master 协调器：1 大号多小号独立追踪、大号下线保留等待并在重连后补发、超时兜底放行', () => {
    const timers = [];
    const workers = {
        main1: createMockWorker('main1', { connected: true, gid: 10001 }),
        alt1: createMockWorker('alt1', { connected: true, gid: 20001 }),
        alt2: createMockWorker('alt2', { connected: true, gid: 20002 }),
    };
    const configs = {
        main1: { automation: { friend: true, friend_steal: true } },
        alt1: { altBindMainAccountId: 'main1', altWaitStealEnabled: true, altWaitStealTimeoutMinutes: 10 },
        alt2: { altBindMainAccountId: 'main1', altWaitStealEnabled: true, altWaitStealTimeoutMinutes: 15 },
    };
    const coord = createAltStealCoordinator({
        workers,
        getAccountConfig: (id) => configs[id],
        setTimer: (fn, ms) => {
            const handle = { fn, ms, cleared: false };
            timers.push(handle);
            return handle;
        },
        clearTimer: (h) => { h.cleared = true; },
    });

    coord.handleAltHarvestReady('alt1', { altGid: 20001, landIds: [1], batchKey: '1:101' });
    coord.handleAltHarvestReady('alt2', { altGid: 20002, landIds: [2], batchKey: '2:202' });
    assert.equal(coord.getPendingSnapshot().length, 2);
    assert.equal(workers.main1.sent.length, 2);

    // 大号中途掉线 -> 保留 alt1 与 alt2 等待与定时器，不立刻放行
    const unavail = coord.handleWorkerUnavailable('main1');
    assert.deepEqual(unavail.waitingAlts.sort(), ['alt1', 'alt2']);
    assert.deepEqual(unavail.releasedAlts, []);
    assert.equal(workers.alt1.sent.length, 0);
    assert.equal(workers.alt2.sent.length, 0);
    assert.equal(coord.getPendingSnapshot().length, 2);

    // 大号重连上线 -> 立刻为仍在等待的 alt1、alt2 补发偷取
    const reconnected = coord.handleWorkerReady('main1');
    assert.deepEqual(reconnected.notifiedAlts.sort(), ['alt1', 'alt2']);
    assert.equal(workers.main1.sent.length, 4);

    // 清理后测试一直未启动到期超时兜底放行
    coord.shutdown();
    timers.length = 0;
    workers.main1.status.connection.connected = false;
    coord.handleAltHarvestReady('alt1', { altGid: 20001, landIds: [3], batchKey: '3:303' });
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 10 * 60_000);
    timers[0].fn();
    assert.equal(workers.alt1.sent.at(-1).type, 'alt_harvest_release');
    assert.equal(workers.alt1.sent.at(-1).reason, 'timeout');
    assert.equal(coord.getPendingSnapshot().length, 0);
});

// ==================== 4. buildFriendVisitPlan priorityGids ====================

test('buildFriendVisitPlan：priorityGids 命中好友排最前，未传时保持原有排序', () => {
    const friends = [
        { gid: 1, name: 'f1', level: 10, plant: { steal_plant_num: 1, dry_num: 0, weed_num: 0, insect_num: 0 } },
        { gid: 2, name: 'f2', level: 10, plant: { steal_plant_num: 5, dry_num: 0, weed_num: 0, insect_num: 0 } },
        { gid: 3, name: 'f3', level: 10, plant: { steal_plant_num: 3, dry_num: 0, weed_num: 0, insect_num: 0 } },
    ];
    const base = {
        friends,
        myGid: 999,
        blacklist: new Set(),
        stealBlacklist: new Set(),
        stealEnabled: true,
        helpEnabled: true,
        badEnabled: false,
        helpAllowedForAll: true,
        protectDogBypassEnabled: false,
        getDogState: () => 'unknown',
        badBudget: 0,
        maxBadOnlyVisits: 0,
        matureDelaySec: 0,
        nowSec: 1000,
        resolveRipe: () => null,
    };

    // 未传 priorityGids：按可偷数量降序 [2, 3, 1]
    const defaultPlan = buildFriendVisitPlan(base);
    assert.deepEqual(defaultPlan.visits.map(v => v.gid), [2, 3, 1]);

    // 传入 priorityGids = Set([1])：命中好友 1 排最前 [1, 2, 3]
    const priorityPlan = buildFriendVisitPlan({ ...base, priorityGids: new Set([1]) });
    assert.deepEqual(priorityPlan.visits.map(v => v.gid), [1, 2, 3]);
});

// ==================== 5. 改动文件静态契约覆盖 ====================

test('Issue #233 所有前后端改动源码文件存在且包含核心接线符号', () => {
    const root = path.resolve(__dirname, '../..');
    const contracts = [
        ['core/src/types/config.ts', 'altBindMainAccountId'],
        ['core/src/config/account-config-rules.ts', 'normalizeAltWaitStealTimeoutMinutes'],
        ['core/src/models/store/shared-state.ts', 'normalizeAltBindMainAccountId'],
        ['core/src/models/store/account-config.ts', 'isAltWaitStealEnabled'],
        ['core/src/models/store/index.ts', 'getAltBindMainAccountId'],
        ['core/src/runtime/data-provider.ts', 'altWaitStealTimeoutMinutes'],
        ['core/src/controllers/admin/account-routes.ts', '不能形成循环绑定关系'],
        ['core/src/runtime/alt-steal-coordinator.ts', 'handleWorkerReady'],
        ['core/src/runtime/worker-manager.ts', 'handleWorkerReady'],
        ['core/src/runtime/runtime-engine.ts', 'createAltStealCoordinator'],
        ['core/src/services/farm/alt-harvest-wait.ts', 'evaluateAltHarvestDeferral'],
        ['core/src/services/farm/scheduler.ts', 'applyAltHarvestDeferral'],
        ['core/src/services/farm/index.ts', 'markAltHarvestReleased'],
        ['core/src/services/friend/visit-plan.ts', 'priorityGids'],
        ['core/src/services/friend/visit-strategy.ts', 'runStealWithFallback'],
        ['core/src/services/friend/scheduler.ts', 'enqueuePriorityAltSteal'],
        ['core/src/services/friend/index.ts', 'enqueuePriorityAltSteal'],
        ['core/src/core/worker.ts', 'priority_steal_alt'],
        ['web/src/stores/account.ts', 'altBindMainAccountId'],
        ['web/src/stores/setting.ts', 'altWaitStealTimeoutMinutes'],
        ['web/src/composables/settings/useAutomationSettings.ts', 'altWaitStealEnabled'],
        ['web/src/utils/bulk-account-settings.mjs', 'altBindMainAccountId'],
        ['web/src/components/settings/panels/FarmSettingsPanel.vue', '大小号绑定'],
        ['web/src/components/settings/AccountSettingsTab.vue', 'getBoundMainAccountName'],
        ['web/src/views/Settings.vue', 'fetchAccounts'],
    ];
    for (const [relPath, token] of contracts) {
        const absPath = path.join(root, relPath);
        assert.equal(fs.existsSync(absPath), true, `missing file ${relPath}`);
        const content = fs.readFileSync(absPath, 'utf8');
        assert.ok(content.includes(token), `expected ${relPath} to include ${token}`);
    }
});
