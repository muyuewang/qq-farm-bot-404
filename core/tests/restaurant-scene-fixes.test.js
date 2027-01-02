const assert = require('node:assert/strict');
// 覆盖 core/src/services/restaurant/state.ts、friend-roster.ts 与 core/src/services/friend/gid-manager.ts 的餐厅场景好友读取。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

/** 用固定回包替换餐厅网络层，返回每次重新加载的 state 模块。 */
function mockRestaurantTransport(t, rpc) {
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const saved = [transportId, stateId].map(id => require.cache[id]);
    t.after(() => [transportId, stateId].forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: { inScene: async read => read(), rpc, error: (code, message) => Object.assign(new Error(message), { code }) },
    };
    return () => {
        delete require.cache[stateId];
        return require(stateId);
    };
}

test('core/src/services/restaurant/state.ts 快照里的餐厅任务按餐厅场景（global_scene_id=3）读取', async (t) => {
    const taskInputs = [];
    const loadState = mockRestaurantTransport(t, async (method, input) => {
        if (method === 'get') return { restaurant: { profile: { name: '泉畔食坊' } } };
        if (method === 'tasks') {
            taskInputs.push(input);
            return { task_info: { growth_tasks: [{
                id: 500001,
                progress: 1,
                total_progress: 3,
                desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
                params: ['29309', '1902017'],
            }] } };
        }
        return {};
    });
    const snapshot = await loadState().readSnapshot('overview');
    const recipeSnapshot = await loadState().readSnapshot('recipes');
    assert.deepEqual(taskInputs, [{ global_scene_id: 3 }, { global_scene_id: 3 }], '定向偷师召回后读取 recipes 快照时也要保留任务目标');
    assert.deepEqual(snapshot.tasks[0].params, ['29309', '1902017'], '定向任务参数必须保留，供自动偷师识别机器人和菜谱');
    assert.deepEqual(recipeSnapshot.tasks[0].params, ['29309', '1902017']);
});

test('core/src/services/restaurant/state.ts 偷师派驻记录里的 NPC 餐厅补进好友视图并透传 host_type', async (t) => {
    const rosterId = require.resolve('../dist/services/restaurant/friend-roster');
    const savedRoster = require.cache[rosterId];
    t.after(() => {
        if (savedRoster) require.cache[rosterId] = savedRoster;
        else delete require.cache[rosterId];
    });
    require.cache[rosterId] = {
        id: rosterId, filename: rosterId, loaded: true,
        exports: {
            getRestaurantFriendRoster: async () => [{
                gid: '1001', name: '普通好友', avatarUrl: '', level: 40, closeFriendLevel: 0, hostType: 0,
                restaurantLevel: 0, cuisineId: 0, restaurantName: '', trashCount: 0, canStudy: false, canCleanTrash: false,
            }],
            getCachedRestaurantFriends: () => [],
        },
    };
    const loadState = mockRestaurantTransport(t, async (method) => {
        if (method === 'get') return { restaurant: { profile: { name: '泉畔食坊' } } };
        if (method === 'studyDispatches') return { records: [
            { dispatch_id: 42, state: 1, host_gid: '24600', host_type: 1, dish_id: 1904017 },
            { dispatch_id: 41, state: 3, host_gid: '1209103442', dish_id: 1901003 },
            { dispatch_id: 40, state: 3, host_gid: '1001', dish_id: 1901003 },
        ] };
        return {};
    });
    const snapshot = await loadState().readSnapshot('overview');
    const npc = snapshot.friends.find(f => f.gid === '24600');
    assert.equal(npc.hostType, 1, '服务端标记 host_type=1 的 NPC 餐厅要以机器人身份进场');
    assert.equal(npc.virtual, true, '派驻记录补出的主机不写回好友缓存');
    assert.equal(npc.name, 'NPC 餐厅 24600');
    assert.equal(npc.canStudy, true, '兜底补录的虚拟 NPC 需补齐 canStudy=true，避免行内偷师按钮误置灰');
    assert.equal(npc.canCleanTrash, false, '虚拟 NPC 不支持打扫');
    assert.equal(snapshot.friends.find(f => f.gid === '1209103442'), undefined, 'host_type=0 的非好友历史派驻记录不再塞进好友列表');
    assert.equal(snapshot.friends.find(f => f.gid === '1001').name, '普通好友', '真实好友不被派驻记录覆盖');
    assert.equal(snapshot.studyDispatches[0].hostName, 'NPC 餐厅 24600', '偷师主机不再显示纯数字 GID');
    assert.equal(snapshot.studyDispatches[0].hostType, 1);
    assert.equal(snapshot.studyDispatches[1].hostName, '好友 1209103442', '不在好友列表里的历史派驻记录仍能正常映射 hostName');
    assert.equal(snapshot.studyDispatches[1].hostType, 0);
    assert.equal(snapshot.studyDispatches[2].hostName, '普通好友');
});

function mockRestaurantNetwork(t, gid = '1', level = 0) {
    const networkId = require.resolve('../dist/utils/network');
    const saved = require.cache[networkId];
    t.after(() => { if (saved) require.cache[networkId] = saved; else delete require.cache[networkId]; });
    const socket = { connected: true };
    require.cache[networkId] = {
        id: networkId, filename: networkId, loaded: true,
        exports: { getWs: () => socket, getUserState: () => ({ gid, level }), networkEvents: new (require('node:events').EventEmitter)() },
    };
}

function mockRestaurantService(t, snapshot, operateRestaurant = async () => ({ completed: 1 })) {
    mockRestaurantNetwork(t);
    const serviceId = require.resolve('../dist/services/restaurant');
    const automationId = require.resolve('../dist/services/restaurant-automation');
    const saved = [serviceId, automationId].map(id => require.cache[id]);
    t.after(() => [serviceId, automationId].forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    const operations = [];
    require.cache[serviceId] = {
        id: serviceId,
        filename: serviceId,
        loaded: true,
        exports: {
            isRestaurantUnlocked: () => true, inRestaurantScene: run => run(),
            getRestaurantState: async () => structuredClone(snapshot),
            operateRestaurant: async (action, input) => { operations.push([action, input]); return operateRestaurant(action, input); },
        },
    };
    delete require.cache[automationId];
    return { automation: require(automationId), operations };
}

const ONLY_CLEAN_TRASH = {
    restaurant_auto_enabled: true,
    restaurant_auto_clean_trash: true,
    restaurant_auto_mall_free: false,
    restaurant_auto_mall_daily_welfare: false,
    restaurant_auto_mall_opening_share: false,
};

test('core/src/services/restaurant-automation.ts 自家垃圾在服务端不允许清理时不发清理请求', async (t) => {
    const trashes = [{ trashId: 1 }, { trashId: 2 }];
    const blocked = mockRestaurantService(t, { exists: true, social: { trashes, canCleanTrash: false } });
    await blocked.automation.runRestaurantAutomation(ONLY_CLEAN_TRASH);
    assert.deepEqual(blocked.operations, [], '有垃圾但 can_clean_trash=false 时跳过，避免每轮请求失败');

    const allowed = mockRestaurantService(t, { exists: true, social: { trashes, canCleanTrash: true } });
    await allowed.automation.runRestaurantAutomation(ONLY_CLEAN_TRASH);
    assert.deepEqual(allowed.operations, [['cleanTrash', { gid: '' }]]);
});

test('core/src/services/restaurant-automation.ts 动作上限触发整轮让路，不计为失败', async (t) => {
    const round = require('../dist/services/restaurant/round');
    const limited = mockRestaurantService(t, { exists: true, social: { trashes: [{ trashId: 1 }], canCleanTrash: true } }, async () => {
        const error = Object.assign(new Error('已达到单轮动作上限'), { code: 'RESTAURANT_STOP' });
        round.currentRound().reason = error.message;
        throw error;
    });
    const result = await limited.automation.runRestaurantAutomation(ONLY_CLEAN_TRASH);
    assert.equal(result.interrupted, '已达到单轮动作上限');
    assert.equal(result.failed, 0);
});

test('core/src/services/restaurant/model.ts 未解锁的爆单计划奖励组不会被兜底判为可领', () => {
    const model = require('../dist/services/restaurant/model');
    const activity = model.mapBattlePassActivity({ activities: [{
        activity: { activity_id: 12 },
        growth_fund: {
            unlocked: false,
            groups: [{ group_id: 2, unlocked: false, tiers: [] }],
            tiers: Array.from({ length: 8 }, (_, index) => ({
                tier_id: index + 1, group_id: 2, state: 2, reached: true,
                free_claimed: false, paid_claimed: false, claimable: false,
            })),
        },
    }] });
    assert.equal(activity.claimableCount, 0);
    assert.ok(activity.tiers.every(tier => tier.reached && !tier.canClaim));

    const unlocked = model.mapBattlePassActivity({ activities: [{
        activity: { activity_id: 13 },
        growth_fund: { groups: [{ group_id: 1, unlocked: true, tiers: [
            { tier_id: 1, group_id: 1, state: 2, reached: true, claimable: false, reward: [{ id: 1036, count: 1 }] },
        ] }] },
    }] });
    assert.equal(unlocked.claimableCount, 1, '已解锁奖励组继续兼容 state=2 兜底');
});

test('core/src/services/restaurant/model.ts 爆单计划按 groups 双轨读取 reward，不被顶层 legacy tiers 覆盖', () => {
    const model = require('../dist/services/restaurant/model');
    const activity = model.mapBattlePassActivity({ activities: [{
        activity: { activity_id: 222, name: '爆单计划', begin_time: 1, end_time: 2 },
        growth_fund: {
            unlocked: false,
            level: 0,
            score: 30,
            // 顶层 legacy tiers 只带普通档奖励，且同样放在 reward 字段；旧实现会把它误当进阶奖励展示。
            tiers: [
                { tier_id: 1, group_id: 1, state: 2, reached: true, reward: [{ id: 1036, count: 50 }] },
                { tier_id: 2, group_id: 1, state: 2, reached: true, reward: [{ id: 80041, count: 1 }] },
                { tier_id: 3, group_id: 1, state: 2, reached: true, reward: [{ id: 6021, count: 1 }] },
            ],
            groups: [
                {
                    group_id: 1,
                    unlocked: true,
                    level: 3,
                    tiers: [
                        { tier_id: 1, group_id: 1, state: 2, reached: true, reward: [{ id: 1036, count: 50 }] },
                        { tier_id: 2, group_id: 1, state: 2, reached: true, reward: [{ id: 80041, count: 1 }] },
                        { tier_id: 3, group_id: 1, state: 2, reached: true, reward: [{ id: 6021, count: 1 }] },
                    ],
                },
                {
                    group_id: 2,
                    unlocked: false,
                    tiers: [
                        { tier_id: 1, group_id: 2, state: 1, reward: [{ id: 101673, count: 1 }] },
                        { tier_id: 2, group_id: 2, state: 1, reward: [{ id: 6022, count: 1 }] },
                        { tier_id: 3, group_id: 2, state: 1, reward: [{ id: 1036, count: 50 }] },
                    ],
                },
            ],
        },
    }] });
    assert.ok(activity);
    assert.equal(activity.level, 3, '计划等级取免费组 level，而不是顶层恒为 0 的 level');
    assert.equal(activity.unlocked, false);
    assert.equal(activity.tiers.length, 3, '同一等级的免费/进阶轨道合并为一行');
    assert.deepEqual(activity.tiers.map((tier) => tier.freeRewards.map((r) => [r.itemId, r.amount])), [
        [[1036, 50]],
        [[80041, 1]],
        [[6021, 1]],
    ]);
    assert.deepEqual(activity.tiers.map((tier) => tier.paidRewards.map((r) => [r.itemId, r.amount])), [
        [[101673, 1]],
        [[6022, 1]],
        [[1036, 50]],
    ]);
    assert.ok(activity.tiers.every((tier) => tier.freeCanClaim && !tier.paidCanClaim));
    assert.equal(activity.claimableCount, 3);

    const paidUnlocked = model.mapBattlePassActivity({ activities: [{
        activity: { activity_id: 223, name: '爆单计划' },
        growth_fund: {
            unlocked: true,
            groups: [
                { group_id: 1, unlocked: true, level: 1, tiers: [
                    { tier_id: 1, group_id: 1, state: 3, reached: true, free_claimed: true, reward: [{ id: 1036, count: 50 }] },
                ] },
                { group_id: 2, unlocked: true, tiers: [
                    { tier_id: 1, group_id: 2, state: 2, reached: true, reward: [{ id: 101673, count: 1 }] },
                ] },
            ],
        },
    }] });
    assert.equal(paidUnlocked.tiers[0].freeClaimed, true);
    assert.equal(paidUnlocked.tiers[0].paidClaimed, false);
    assert.equal(paidUnlocked.tiers[0].freeCanClaim, false);
    assert.equal(paidUnlocked.tiers[0].paidCanClaim, true);
    assert.equal(paidUnlocked.tiers[0].canClaim, true);
    assert.equal(paidUnlocked.claimableCount, 1);
});

test('core/src/services/restaurant/actions.ts 未解锁的爆单计划档位不发送领取请求', async (t) => {
    const ids = ['transport', 'state', 'actions'].map(name => require.resolve(`../dist/services/restaurant/${name}`));
    const saved = ids.map(id => require.cache[id]);
    const utils = require('../dist/utils/utils');
    const warnings = [];
    utils.setLogHook((tag, msg, isWarn, meta) => { if (isWarn) warnings.push({ msg, meta }); });
    t.after(() => {
        utils.setLogHook(null);
        ids.forEach((id, index) => {
            if (saved[index]) require.cache[id] = saved[index];
            else delete require.cache[id];
        });
    });
    const list = { activities: [{
        activity: { activity_id: 12, begin_time: 1, end_time: 2 },
        growth_fund: {
            unlocked: false,
            level: 8,
            groups: [{ group_id: 2, unlocked: false, tiers: [] }],
            tiers: [{ tier_id: 3, group_id: 2, state: 2, reached: true, free_claimed: true, paid_claimed: false, claimable: false }],
        },
    }] };
    const calls = [];
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method) => { calls.push(method); return method === 'activityList' ? list : {}; },
    });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    const { operate } = require(ids[2]);

    await assert.rejects(operate('claimBattlePassAll', {}), /暂无可领取的爆单计划奖励/);
    assert.deepEqual(calls, ['activityList']);
    const empty = warnings.filter(w => w.meta.event === 'restaurant_battle_pass_empty_claim');
    assert.equal(empty.length, 0);
});

test('core/src/services/restaurant/actions.ts 整组领取后服务端已清除可领状态时不逐档重试', async (t) => {
    const ids = ['transport', 'state', 'actions'].map(name => require.resolve(`../dist/services/restaurant/${name}`));
    const saved = ids.map(id => require.cache[id]);
    t.after(() => ids.forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    const calls = [];
    let reads = 0;
    const activityList = () => ({ activities: [{
        activity: { activity_id: 15 },
        growth_fund: {
            groups: [{ group_id: 1, unlocked: true, tiers: [] }],
            tiers: [{ tier_id: 1, group_id: 1, state: reads++ === 0 ? 2 : 1, reached: reads === 1, claimable: false }],
        },
    }] });
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method) => {
            calls.push(method);
            if (method === 'activityList') return activityList();
            return {};
        },
    });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    const { operate } = require(ids[2]);

    const result = await operate('claimBattlePassAll', {});
    assert.equal(result.completed, 0);
    assert.deepEqual(calls, ['activityList', 'activityOperate', 'activityList']);
});

test('core/src/services/restaurant/model.ts 未解锁付费爆单轨道不误判可领，且可领档空领时保留诊断标记', async (t) => {
    const ids = ['transport', 'state', 'actions'].map(name => require.resolve(`../dist/services/restaurant/${name}`));
    const saved = ids.map(id => require.cache[id]);
    const utils = require('../dist/utils/utils');
    const warnings = [];
    utils.setLogHook((tag, msg, isWarn, meta) => { if (isWarn) warnings.push({ msg, meta }); });
    t.after(() => {
        utils.setLogHook(null);
        ids.forEach((id, index) => {
            if (saved[index]) require.cache[id] = saved[index];
            else delete require.cache[id];
        });
    });
    let currentList = { activities: [{
        activity: { activity_id: 12, begin_time: 1, end_time: 2 },
        growth_fund: {
            unlocked: false,
            level: 8,
            groups: [{ group_id: 2, unlocked: false, tiers: [] }],
            tiers: [{ tier_id: 3, group_id: 2, state: 2, reached: true, free_claimed: false, paid_claimed: false, claimable: false }],
        },
    }] };
    const operateCalls = [];
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method) => {
            if (method === 'activityList') return currentList;
            operateCalls.push(method);
            return {};
        },
    });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    const { operate } = require(ids[2]);

    await assert.rejects(() => operate('claimBattlePassAll', {}), { code: 'RESTAURANT_NOTHING_TO_CLAIM' });
    assert.deepEqual(operateCalls, [], '未解锁付费轨道不应发出无效领取请求');

    // 当服务端明确标记 claimable=true 却返回空奖励时，仍记录诊断日志。
    currentList = { activities: [{
        activity: { activity_id: 12, begin_time: 1, end_time: 2 },
        growth_fund: {
            unlocked: false,
            level: 8,
            groups: [{ group_id: 1, unlocked: true, tiers: [] }],
            tiers: [{ tier_id: 3, group_id: 1, state: 2, reached: true, free_claimed: false, paid_claimed: false, claimable: true }],
        },
    }] };
    const result = await operate('claimBattlePassAll', {});
    assert.equal(result.completed, 0);
    const empty = warnings.filter(w => w.meta.event === 'restaurant_battle_pass_empty_claim');
    assert.equal(empty.length, 1);
    assert.equal(empty[0].meta.module, 'restaurant');
    assert.equal(empty[0].meta.fundUnlocked, false);
    assert.deepEqual(empty[0].meta.tiers, [{ tierId: 3, groupId: 1, state: 2, claimable: true, reached: true, freeClaimed: false, paidClaimed: false, groupUnlocked: true }]);
});

test('core/src/services/restaurant/state.ts getState 透传交互 deadline 给 inScene，后台无 deadline 时不误标为交互查询', async (t) => {
    const queries = [];
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const saved = [transportId, stateId].map(id => require.cache[id]);
    t.after(() => [transportId, stateId].forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async (read, query) => { queries.push(query); return read(); },
            rpc: async (method) => (method === 'get' ? { restaurant: { profile: { name: '泉畔食坊' } } } : {}),
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
    };
    delete require.cache[stateId];
    const state = require(stateId);
    await state.getState('overview', 123456);
    await state.getState('overview');
    assert.deepEqual(queries, [{ deadline: 123456 }, undefined]);
});

/** 同时替换餐厅服务与网络层，记录自动化发出的 rpc 与操作。 */
function mockRestaurantAutomation(t, snapshot, rpcImpl, autoCfg, options = {}) {
    mockRestaurantNetwork(t, options.gid || '1', options.userLevel || 0);
    const savedRpcPace = process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
    const savedHostPace = process.env.RESTAURANT_VISIT_HOST_GAP_MS;
    process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = '0';
    process.env.RESTAURANT_VISIT_HOST_GAP_MS = '0';
    const ids = ['../dist/services/automation-lock', '../dist/services/restaurant', '../dist/services/restaurant/transport', '../dist/services/restaurant/auto-social', '../dist/services/restaurant/auto-staff', '../dist/services/restaurant/auto-dishes', '../dist/services/restaurant/auto-recipes', '../dist/services/restaurant/auto-budget', '../dist/services/restaurant-automation']
        .map(name => require.resolve(name));
    const storeId = require.resolve('../dist/models/store');
    const pathsId = require.resolve('../dist/config/runtime-paths');
    const savedStore = require.cache[storeId];
    const savedPaths = require.cache[pathsId];
    const saved = ids.map(id => require.cache[id]);
    const ownDataDir = !options.dataDir;
    const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-rest-test-'));
    const utils = require('../dist/utils/utils');
    const errors = [];
    const skips = [];
    utils.setLogHook((tag, msg, isWarn, meta) => {
        if (meta?.result === 'error') errors.push(msg);
        if (meta?.result === 'skipped') skips.push(msg);
    });
    t.after(() => {
        if (savedRpcPace === undefined) delete process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
        else process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = savedRpcPace;
        if (savedHostPace === undefined) delete process.env.RESTAURANT_VISIT_HOST_GAP_MS;
        else process.env.RESTAURANT_VISIT_HOST_GAP_MS = savedHostPace;
        utils.setLogHook(null);
        if (savedStore) require.cache[storeId] = savedStore;
        else delete require.cache[storeId];
        if (savedPaths) require.cache[pathsId] = savedPaths;
        else delete require.cache[pathsId];
        ids.forEach((id, index) => {
            if (saved[index]) require.cache[id] = saved[index];
            else delete require.cache[id];
        });
        if (ownDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    });
    ids.forEach(id => delete require.cache[id]);
    const operations = [];
    const rpcCalls = [];
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    const realPaths = require(pathsId);
    mock(pathsId, { ...realPaths, getDataFile: (filename) => path.join(dataDir, filename) });
    const realStore = require(storeId);
    const automationUpdates = [];
    mock(storeId, {
        ...realStore,
        ...(autoCfg ? { getAutomation: () => autoCfg } : {}),
        setAutomation: (key, value) => {
            automationUpdates.push([key, structuredClone(value)]);
            if (autoCfg) autoCfg[key] = structuredClone(value);
            return autoCfg || {};
        },
    });
    mock(ids[1], {
        isRestaurantUnlocked: () => true, inRestaurantScene: run => run(),
        getRestaurantState: async () => (typeof snapshot === 'function' ? snapshot() : structuredClone(snapshot)),
        operateRestaurant: async (action, input) => { operations.push([action, input]); return { completed: 1 }; },
    });
    mock(ids[2], {
        inScene: async run => run(),
        rpc: async (method, input) => { rpcCalls.push(method); return rpcImpl ? rpcImpl(method, input) : {}; },
        error: (code, message) => Object.assign(new Error(message), { code }),
    });
    delete require.cache[ids.at(-1)];
    return { automation: require(ids.at(-1)), operations, rpcCalls, errors, skips, dataDir, automationUpdates };
}

const ONLY_STUDY = {
    restaurant_auto_enabled: true,
    restaurant_auto_study: true,
    restaurant_friend_gids: ['1001', '1002', '1003', '1004', '1005'],
    restaurant_auto_mall_free: false,
    restaurant_auto_mall_daily_welfare: false,
    restaurant_auto_mall_opening_share: false,
};
const STUDY_FRIENDS = [{ gid: '1001', name: '甲' }, { gid: '1002', name: '乙' }];
const STUDY_RECIPES = [{ recipeId: 1900001, notMastered: true, mastered: false }];
function studyRpc(extra) {
    return async (method, input) => {
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'leaveFriend') return { ok: true };
        const result = await extra(method, input);
        return result === undefined ? {} : result;
    };
}

test('core/src/services/restaurant/study-targets.ts 保留任务 params 中的机器人和菜谱，并支持描述回退', () => {
    const { activeStudyTaskTargets } = require('../dist/services/restaurant/study-targets');
    assert.deepEqual(activeStudyTaskTargets([{
        desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
        params: ['1902017', '29309'],
        progress: 0,
        totalProgress: 1,
        isUnlocked: true,
    }]), [{ gid: '29309', recipeId: 1902017 }]);
    assert.deepEqual(activeStudyTaskTargets([{
        desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
        params: [],
        progress: 0,
        totalProgress: 1,
        isUnlocked: true,
    }]), [{ gid: '29309', recipeId: 1902017 }]);
});

test('core/src/services/restaurant/auto-social.ts 定向任务会进入机器人餐厅、携带 host_type=1 并只偷指定菜谱', async (t) => {
    const calls = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [{ gid: '1001', name: '普通好友' }, { gid: '29309', name: '机器人好友' }],
        recipes: [],
        studyDispatches: [],
        tasks: [{
            taskId: 600001,
            desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
            params: ['29309', '1902017'],
            progress: 0,
            totalProgress: 1,
            isClaimed: false,
            isUnlocked: true,
        }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        calls.push([method, input]);
        if (method === 'enterFriend' || method === 'leaveFriend') return method === 'enterFriend' ? { global_scene_id: 3 } : {};
        if (method === 'studyCandidates') {
            if (input.host_gid === '1001') {
                return {
                    candidates: [{
                        dish_id: 1900417,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                    }],
                };
            }
            return {
                candidates: [
                    {
                        dish_id: 1902018,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                    },
                    {
                        dish_id: 1902017,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                    },
                ],
            };
        }
        if (method === 'dispatchStudy') {
            return {
                dispatch_id: '2930901',
                preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1800 } },
            };
        }
        return {};
    });

    const result = await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    });

    assert.equal(result.completed, 1);
    const dispatches = calls.filter(([method]) => method === 'dispatchStudy');
    assert.deepEqual(dispatches, [
        ['dispatchStudy', { host_gid: '29309', dish_id: 1902017, host_type: 1 }],
    ], '机器人提供主菜时应压过普通好友更高等级的配菜，并只偷任务指定菜谱');
    assert.ok(calls.filter(([, input]) => input?.host_gid === '29309')
        .every(([method, input]) => method === 'dispatchStudy' || input.host_type === 1));
    assert.equal(calls.some(([method, input]) => method === 'dispatchStudy' && input.host_gid === '1001'), false);
    assert.deepEqual(run.errors, []);
});

test('core/src/services/restaurant/auto-social.ts 偷师派驻记录补出的 NPC 餐厅会被扫描、按 host_type=1 派遣且不写回白名单', async (t) => {
    const calls = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '1001', name: '普通好友' },
            { gid: '24600', name: 'NPC 餐厅 24600', hostType: 1, virtual: true },
        ],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        calls.push([method, input]);
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'leaveFriend') return {};
        if (method === 'studyCandidates') {
            if (input.host_gid !== '24600') return { candidates: [] };
            return { candidates: [{
                dish_id: 1902017,
                total_proficiency: 0,
                proficiency_cap: 5,
                preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
            }] };
        }
        if (method === 'dispatchStudy') {
            return { dispatch_id: '2460001', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1800 } } };
        }
        return {};
    });

    const result = await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    });

    assert.equal(result.completed, 1);
    assert.deepEqual(calls.filter(([method]) => method === 'dispatchStudy'), [
        ['dispatchStudy', { host_gid: '24600', dish_id: 1902017, host_type: 1 }],
    ], '只存在于偷师派驻记录里的 NPC 餐厅也要进入扫描并带 host_type=1');
    assert.ok(calls.filter(([, input]) => input?.host_gid === '24600')
        .every(([method, input]) => method === 'dispatchStudy' || input.host_type === 1), '进场、候选与离场都要带 host_type');
    assert.equal(run.automationUpdates.some(([key]) => key === 'restaurant_friend_gids'), false, '动态派驻主机不固化到用户白名单');
    assert.deepEqual(run.errors, []);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师主队列同样扫描派驻记录补出的虚拟 NPC（hostType=1）、带 host_type=1 派遣且不写回白名单', async (t) => {
    const calls = [];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    };
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '1001', name: '普通好友', restaurantLevel: 40, cuisineId: 2 },
            { gid: '24600', name: 'NPC 餐厅 24600', hostType: 1, virtual: true },
        ],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        calls.push([method, input]);
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'leaveFriend') return {};
        if (method === 'studyCandidates') {
            if (input.host_gid !== '24600') return { candidates: [] };
            return {
                candidates: [{
                    dish_id: 1902017,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            return { dispatch_id: '2460002', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1800 } } };
        }
        return {};
    }, autoCfg);

    const result = await run.automation.runRestaurantAutomation(autoCfg);

    assert.equal(result.completed, 1);
    assert.deepEqual(calls.filter(([method]) => method === 'dispatchStudy'), [
        ['dispatchStudy', { host_gid: '24600', dish_id: 1902017, host_type: 1 }],
    ], '极速偷师无满位阻塞时主队列也必须扫描虚拟 NPC 并带 host_type=1 派遣');
    assert.ok(calls.filter(([, input]) => input?.host_gid === '24600')
        .every(([, input]) => input.host_type === 1), '虚拟 NPC 进场、候选、派遣与离场均须携带 host_type=1');
    assert.deepEqual(autoCfg.restaurant_friend_gids, ['1001'], '不得改写用户巡查/偷师白名单');
    assert.equal(run.automationUpdates.some(([key]) => key === 'restaurant_friend_gids'), false, '动态虚拟 NPC 不写回配置');
    assert.deepEqual(run.errors, []);
});

test('core/src/services/restaurant/auto-social.ts hostType=0 的虚拟非好友在普通与极速偷师（含溢出兜底）下均不得绕过白名单', async (t) => {
    const normalEntered = [];
    const runNormal = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '1001', name: '普通好友' },
            { gid: '1209103442', name: '好友 1209103442', virtual: true },
        ],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            normalEntered.push(String(input.host_gid));
            return { candidates: [] };
        }
        return {};
    }));
    await runNormal.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: false,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    });
    assert.deepEqual(normalEntered, ['1001'], '普通偷师下 virtual 非好友不得绕过 restaurant_friend_gids 白名单');

    const fastEntered = [];
    const runFast = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '1001', name: '满位好友', restaurantLevel: 40, cuisineId: 2 },
            { gid: '1209103442', name: '好友 1209103442', hostType: 0, virtual: true },
        ],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            fastEntered.push(String(input.host_gid));
            if (String(input.host_gid) === '1001') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            return { candidates: [] };
        }
        return {};
    }));
    await runFast.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    });
    assert.deepEqual(fastEntered, ['1001'], '极速偷师及满位溢出兜底队列均不得混入 hostType=0 的虚拟非好友');
});

test('core/src/services/restaurant/auto-social.ts 机器人与普通好友同等级时优先普通好友', async (t) => {
    const dispatches = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [{ gid: '1001', name: '普通好友' }, { gid: '29309', name: '机器人好友' }],
        recipes: [],
        studyDispatches: [],
        tasks: [{
            taskId: 600003,
            desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
            params: ['29309', '1902017'],
            progress: 0,
            totalProgress: 1,
            isClaimed: false,
            isUnlocked: true,
        }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            return {
                candidates: [{
                    dish_id: 1902017,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatches.push(input);
            return {
                dispatch_id: '1001901',
                preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1800 } },
            };
        }
        return {};
    }));

    await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 5000,
    });

    assert.deepEqual(dispatches, [{ host_gid: '1001', dish_id: 1902017 }], '同等级必须先选普通好友，不带机器人 host_type');
    assert.deepEqual(run.errors, []);
});

test('core/src/services/restaurant/auto-social.ts 定向任务缺少菜谱 ID 参数时按任务描述识别菜名和机器人 GID', async (t) => {
    const dispatched = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [{ gid: '29309', name: '机器人好友' }],
        recipes: [],
        studyDispatches: [],
        tasks: [{
            taskId: 600002,
            desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
            params: ['29309'],
            progress: 0,
            totalProgress: 1,
            isClaimed: false,
            isUnlocked: true,
        }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            return {
                candidates: [{
                    dish_id: 1902017,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1800 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return {
                dispatch_id: '2930902',
                preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1800 } },
            };
        }
        return {};
    }));

    await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_friend_gids: [],
        restaurant_study_limit: 5000,
    });

    assert.deepEqual(dispatched, [{ host_gid: '29309', dish_id: 1902017, host_type: 1 }]);
    assert.deepEqual(run.errors, []);
});

test('core/src/services/restaurant-automation.ts 已有偷师进行中时不再去好友家偷师（服务端同一时间只允许一处）', async (t) => {
    for (const status of [1, 2]) {
        const busy = mockRestaurantAutomation(t, { exists: true, friends: STUDY_FRIENDS, studyDispatches: [{ dispatchId: 9, status }] });
        await busy.automation.runRestaurantAutomation(ONLY_STUDY);
        assert.deepEqual(busy.rpcCalls, [], `status=${status} 的派驻占着偷师位`);
    }
});

test('core/src/services/restaurant-automation.ts 快照滞后时撞上「正在其他好友家偷师」按占位跳过，不记失败也不再试下一位', async (t) => {
    const stale = mockRestaurantAutomation(t, { exists: true, friends: STUDY_FRIENDS, recipes: STUDY_RECIPES, studyDispatches: [] }, studyRpc((method) => {
        if (method === 'studyCandidates')
            throw new Error('gamepb.restaurantpb.RestaurantStudyService.GetStudyCandidates 错误: code=1054105 你当前正在其他好友家偷师');
        return {};
    }));
    await stale.automation.runRestaurantAutomation(ONLY_STUDY);
    assert.equal(stale.rpcCalls.filter(m => m === 'studyCandidates').length, 1);
    assert.deepEqual(stale.errors, []);
});

function mockRestaurantActions(t, rpcImpl) {
    const ids = ['transport', 'state', 'actions'].map(name => require.resolve(`../dist/services/restaurant/${name}`));
    const saved = ids.map(id => require.cache[id]);
    t.after(() => ids.forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], { inScene: async run => run(), rpc: rpcImpl, error: (code, message) => Object.assign(new Error(message), { code }) });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    return require(ids[2]);
}

test('core/src/services/restaurant/actions.ts 对好友餐厅放置垃圾时带上背包条目 uid，避免 1000020 请求参数错误', async (t) => {
    const uses = [];
    const { operate } = mockRestaurantActions(t, async (method, input) => {
        if (method === 'bag') return { physical_items: [{ id: 390001, uid: 7788, count: 3 }] };
        if (method === 'useItem') {
            uses.push(input);
            return { used_items: [{ id: 390001, count: 1 }] };
        }
        return {};
    });
    await operate('useItem', { itemId: 390001, hostGid: '1001', count: 1 });
    assert.deepEqual(uses, [{ item: { id: 390001, count: 1, uid: '7788' }, target: { host_gid: '1001' } }]);
});

test('core/src/services/restaurant/state.ts 个人页显示真实菜系：菜系未知时补读一次菜谱进度并记住，读取失败显示「—」', async (t) => {
    const calls = [];
    let failRecipes = false;
    const loadState = mockRestaurantTransport(t, async (method) => {
        calls.push(method);
        if (method === 'get') return { restaurant: { profile: { name: '泉畔食坊' } } };
        if (method === 'recipeAll') {
            if (failRecipes) throw new Error('code=1 读取失败');
            return { cuisine_id: 2, recipes: [] };
        }
        return {};
    });
    const state = loadState();
    const first = await state.readSnapshot('personal');
    assert.equal(first.cuisineName, '鲁菜');
    assert.equal(calls.filter(m => m === 'recipeAll').length, 1);
    const second = await state.readSnapshot('personal');
    assert.equal(second.cuisineName, '鲁菜');
    assert.equal(calls.filter(m => m === 'recipeAll').length, 1, '记住菜系后个人页不再重复读菜谱进度');

    failRecipes = true;
    const failed = await loadState().readSnapshot('personal');
    assert.equal(failed.cuisineName, '—', '读取失败不能误报「未选择菜系」');
});

test('core/src/services/restaurant-automation.ts 好友接待位已满或上次刚偷过时静默跳过，继续找下一位，且优先跳过上次的店主并在全员不可偷时兜底尝试', async (t) => {
    const friends = ['1001', '1002', '1003', '1004', '1005'].map(gid => ({ gid, name: `好友${gid}` }));
    // 场景 1：1002 满位、1003 刚偷过、1004 有可偷菜品时，优先跳过上次店主 1001 直接在 1004 派遣
    const askedFound = [];
    const dispatchedFound = [];
    const runFound = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends,
        recipes: [],
        studyDispatches: [{ dispatchId: 3, status: 3, hostGid: '1001', startMs: 100 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            askedFound.push(input.host_gid);
            if (input.host_gid === '1002') throw new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满');
            if (input.host_gid === '1003') throw new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师');
            if (input.host_gid === '1004') {
                return { candidates: [{ dish_id: 1901003, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatchedFound.push(input);
            return { dispatch_id: '88', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await runFound.automation.runRestaurantAutomation({ ...ONLY_STUDY, restaurant_study_limit: 5000 });
    assert.deepEqual(askedFound, ['1002', '1003', '1004'], '有其他可偷好友时不打扰上次店主 1001');
    assert.deepEqual(dispatchedFound, [{ host_gid: '1004', dish_id: 1901003 }]);
    assert.deepEqual(runFound.errors, []);

    // 场景 2：其余所有好友（含第 5 位 1005）均无可偷菜时，扫完全部其他好友后兜底尝试上次店主 1001，防止死锁
    const askedFallback = [];
    const runFallback = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends,
        recipes: STUDY_RECIPES,
        studyDispatches: [{ dispatchId: 3, status: 3, hostGid: '1001', startMs: 100 }],
    }, studyRpc((method, input) => {
        if (method !== 'studyCandidates') return {};
        askedFallback.push(input.host_gid);
        if (input.host_gid === '1002') throw new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满');
        if (input.host_gid === '1003') throw new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师');
        if (input.host_gid === '1001') throw new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师');
        return { candidates: [] };
    }));
    await runFallback.automation.runRestaurantAutomation(ONLY_STUDY);
    assert.deepEqual(askedFallback, ['1002', '1003', '1004', '1005', '1001'], '其余好友都无果时继续扫完 1005 并兜底尝试 1001');
    assert.deepEqual(runFallback.errors, [], '对方条件不满足不算失败');
});

test('core/src/services/restaurant-automation.ts 放置互动道具遇到 1000020 后当天不再重复请求', async (t) => {
    const friends = [{ gid: '1001', name: '甲' }, { gid: '1002', name: '乙' }];
    let placeCalls = 0;
    const placeInputs = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        friends,
        bag: { bagType: 3, allItems: [{ itemId: 390001, uid: '7788', count: 5, realCount: 5, canUse: true }] },
    }, studyRpc((method, input) => {
        if (method === 'visitorView') return { restaurant: { social: {} } };
        if (method === 'useItem') {
            placeCalls += 1;
            placeInputs.push(input);
            throw new Error('gamepb.itempb.ItemService.Use 错误: code=1000020 请求参数错误');
        }
        return {};
    }));
    const auto = { restaurant_auto_enabled: true, restaurant_auto_place_items: true, restaurant_friend_gids: ['1001', '1002'], restaurant_auto_mall_free: false, restaurant_auto_mall_daily_welfare: false, restaurant_auto_mall_opening_share: false };
    await run.automation.runRestaurantAutomation(auto);
    await run.automation.runRestaurantAutomation(auto);
    assert.equal(placeCalls, 1, '参数错误不会因换好友或下一轮而好转');
    assert.equal(placeInputs[0].item.uid, '7788', '直接用快照里的背包 uid，不再让动作层重读背包');
});

test('core/src/services/restaurant/auto-social.ts 偷师遇到 1054101（等级不足）或 EnterScene 1000020（如 NPC 小果）时按跳过处理且不补发 LeaveScene', async (t) => {
    const friends = [
        { gid: '10001', name: '小果' },
        { gid: '1002', name: '乔' },
        { gid: '1003', name: '乙' },
    ];
    const entered = [];
    const left = [];
    const studied = [];
    const cleaned = [];
    const { runWithSendContext, getAmbientSendContext } = require('../dist/services/ranch/context');
    const run = mockRestaurantAutomation(t, {
        exists: true,
        friends,
        recipes: STUDY_RECIPES,
        studyDispatches: [],
    }, async (method, input) => {
        if (method === 'enterFriend') {
            entered.push(input.host_gid);
            // 模拟真实 transport.rpc 的 onSent 在发包前即把 leave 置为 true
            getAmbientSendContext()?.onSent('gamepb.visitpb.VisitService', 'EnterScene');
            if (input.host_gid === '10001') {
                throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1000020 请求参数错误'), { code: 1000020 });
            }
            return { global_scene_id: 3 };
        }
        if (method === 'leaveFriend') {
            left.push(input.host_gid);
            return { ok: true };
        }
        if (method === 'visitorView') {
            return { restaurant: { social: { can_clean_trash: true, trashes: [{ trash_id: 1 }] } } };
        }
        if (method === 'cleanTrash') {
            cleaned.push(input.host_gid);
            return { cleaned_count: 1 };
        }
        if (method === 'studyCandidates') {
            studied.push(input.host_gid);
            if (input.host_gid === '1002') {
                throw Object.assign(new Error('gamepb.restaurantpb.RestaurantStudyService.GetStudyCandidates 错误: code=1054101 偷师未开放（餐厅等级不足）'), { code: 1054101 });
            }
            return { candidates: [] };
        }
        return {};
    });
    const auto = {
        restaurant_auto_enabled: true,
        restaurant_auto_patrol: true,
        restaurant_auto_mooch: true,
        restaurant_auto_study: true,
        restaurant_friend_gids: ['10001', '1002', '1003'],
        restaurant_auto_mall_free: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_auto_mall_opening_share: false,
    };
    const res = await runWithSendContext({ check: () => null, onSent: () => {} }, () => run.automation.runRestaurantAutomation(auto));
    assert.equal(res.ok, true, '1054101 与 EnterScene 1000020 不应导致整轮失败或退避');
    assert.deepEqual(run.errors, [], '不应写入错误日志');
    assert.deepEqual(cleaned, ['1002', '1003'], '跳过 10001 后仍应继续巡查并清理其余好友');
    assert.deepEqual(studied, ['1002', '1003'], '10001 进场被拒跳过，1002 偷师未开放跳过，继续检查 1003');
    assert.equal(left.includes('10001'), false, 'EnterScene 明确返回 1000020 未入场，不能补发 LeaveScene');
    assert.deepEqual(entered.filter(g => g === '10001').length, 1, '巡查记录 1000020 锁定后，同轮偷师直接跳过不再重复进场');
});

test('core/src/services/restaurant/auto-social.ts EnterScene 明确返回未知服务端错误时不补发 LeaveScene，超时仍保守退场', async (t) => {
    const { runWithSendContext, getAmbientSendContext } = require('../dist/services/ranch/context');
    const friends = [{ gid: '1002', name: '乔' }];
    const baseAuto = {
        restaurant_auto_enabled: true,
        restaurant_auto_patrol: true,
        restaurant_friend_gids: ['1002'],
        restaurant_auto_mall_free: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_auto_mall_opening_share: false,
    };

    const serverErrLeft = [];
    const serverErrRun = mockRestaurantAutomation(t, { exists: true, friends }, async (method, input) => {
        if (method === 'enterFriend') {
            getAmbientSendContext()?.onSent('gamepb.visitpb.VisitService', 'EnterScene');
            throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1099999 服务异常'), { code: 1099999 });
        }
        if (method === 'leaveFriend') {
            serverErrLeft.push(input.host_gid);
            throw Object.assign(new Error('gamepb.visitpb.VisitService.LeaveScene 错误: code=1000020 请求参数错误'), { code: 1000020 });
        }
        return {};
    });
    const res1 = await runWithSendContext({ check: () => null, onSent: () => {} }, () => serverErrRun.automation.runRestaurantAutomation(baseAuto));
    assert.equal(res1.ok, false);
    assert.deepEqual(serverErrLeft, [], '明确业务错误码拒绝入场时不补发 LeaveScene');
    assert.ok(serverErrRun.errors.some(e => e.includes('1099999')), '应保留原始服务端错误而不是被离场未确认掩盖');

    const timeoutLeft = [];
    const timeoutRun = mockRestaurantAutomation(t, { exists: true, friends }, async (method, input) => {
        if (method === 'enterFriend') {
            getAmbientSendContext()?.onSent('gamepb.visitpb.VisitService', 'EnterScene');
            throw new Error('请求超时');
        }
        if (method === 'leaveFriend') {
            timeoutLeft.push(input.host_gid);
            return { ok: true };
        }
        return {};
    });
    const res2 = await runWithSendContext({ check: () => null, onSent: () => {} }, () => timeoutRun.automation.runRestaurantAutomation(baseAuto));
    assert.equal(res2.ok, false);
    assert.deepEqual(timeoutLeft, ['1002'], '无错误码超时场景入场状态不明，仍须保守补发 LeaveScene');
});

test('core/src/services/restaurant/actions.ts 手动派遣偷师先进入好友餐厅，结束后务必离场', async (t) => {
    const seq = [];
    const { operate } = mockRestaurantActions(t, async (method, input) => {
        seq.push([method, input]);
        if (method === 'dispatchStudy') {
            return {
                dispatch_id: '91',
                preview: { plan_study_sec: 1800, max_tuition: { id: 1034, count: 1500 } },
            };
        }
        return {};
    });
    await operate('dispatchStudy', { gid: '1035529339', recipeId: 1903014 });
    assert.deepEqual(seq, [
        ['enterFriend', { host_gid: '1035529339', global_scene_id: 3, reason: 2 }],
        ['dispatchStudy', { host_gid: '1035529339', dish_id: 1903014 }],
        ['leaveFriend', { host_gid: '1035529339', global_scene_id: 3 }],
    ]);
});

test('core/src/services/restaurant/actions.ts 手动查看任务机器人餐厅会自动识别 host_type=1 并在查询和离场时透传', async (t) => {
    const seq = [];
    const { operate } = mockRestaurantActions(t, async (method, input) => {
        seq.push([method, input]);
        if (method === 'tasks') {
            return {
                task_info: {
                    daily_tasks: [{
                        id: 600009,
                        desc: '在好友 29309 的餐厅偷师「糖醋里脊」',
                        params: ['29309', '1902017'],
                        progress: 0,
                        total_progress: 1,
                        is_unlocked: true,
                    }],
                },
            };
        }
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'visitorView') return { restaurant: { brief: { name: '机器人餐厅', level: 35 } } };
        if (method === 'studyCandidates') return { candidates: [] };
        if (method === 'leaveFriend') return {};
        return {};
    });

    const result = await operate('visitFriend', { gid: '29309' });

    assert.deepEqual(seq, [
        ['tasks', { global_scene_id: 3 }],
        ['enterFriend', { host_gid: '29309', global_scene_id: 3, host_type: 1, reason: 2 }],
        ['visitorView', { host_gid: '29309', host_type: 1 }],
        ['studyCandidates', { host_gid: '29309', host_type: 1 }],
        ['leaveFriend', { host_gid: '29309', global_scene_id: 3, host_type: 1 }],
    ]);
    assert.equal(result.visit.hostType, 1);
});

test('core/src/services/restaurant/actions.ts 手动向机器人餐厅派遣偷师时进场、派遣和离场都携带 host_type=1', async (t) => {
    const seq = [];
    const { operate } = mockRestaurantActions(t, async (method, input) => {
        seq.push([method, input]);
        if (method === 'dispatchStudy') {
            return {
                dispatch_id: '2930903',
                preview: { plan_study_sec: 1800, max_tuition: { id: 1034, count: 1800 } },
            };
        }
        return {};
    });

    const result = await operate('dispatchStudy', {
        gid: '29309',
        recipeId: 1902017,
        hostType: 1,
    });

    assert.deepEqual(seq, [
        ['enterFriend', { host_gid: '29309', global_scene_id: 3, host_type: 1, reason: 2 }],
        ['dispatchStudy', { host_gid: '29309', dish_id: 1902017, host_type: 1 }],
        ['leaveFriend', { host_gid: '29309', global_scene_id: 3, host_type: 1 }],
    ]);
    assert.equal(result.completed, 1);
});

test('core/src/services/restaurant/auto-social.ts 自身 recipes 全已掌握时仍可偷师其他菜系未收录菜谱', async (t) => {
    const dispatched = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '1001', name: '阿伟' }],
        // 自身 recipeAll 里只有已掌握菜谱，不包含外菜系未学过的 1903014
        recipes: [{ recipeId: 1905007, notMastered: false, mastered: true, levelLocked: false }],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            return {
                candidates: [
                    // 已掌握的不应被选中
                    { dish_id: 1905007, total_proficiency: 3, proficiency_cap: 4, preview: { plan_study_sec: 1200, expected_proficiency: 1, max_tuition: { id: 1034, count: 300 } } },
                    // 未收录的外菜系新菜应被选中
                    { dish_id: 1903014, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1800, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } },
                ],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '92', preview: { max_tuition: { id: 1034, count: 1500 } } };
        }
        return {};
    }));
    await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_friend_gids: ['1001'],
        restaurant_study_limit: 2000,
    });
    assert.deepEqual(dispatched, [{ host_gid: '1001', dish_id: 1903014 }]);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师优先主菜，普通模式按最高等级菜品', async (t) => {
    const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_auto_study_fast, false, '极速偷师默认关闭');

    for (const [fastStudy, expectedDishId] of [[true, 1901003], [false, 1900405]]) {
        const dispatched = [];
        const run = mockRestaurantAutomation(t, {
            exists: true,
            info: { level: 29 },
            friends: [{ gid: '1001', name: '主配菜都有' }],
            recipes: [],
            studyDispatches: [],
            bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
        }, studyRpc((method, input) => {
            if (method === 'studyCandidates') {
                return {
                    candidates: [
                        // 配餐等级更高；极速模式仍先选主菜，普通模式按等级选配餐。
                        { dish_id: 1900405, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                        { dish_id: 1901003, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1800, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                    ],
                };
            }
            if (method === 'dispatchStudy') {
                dispatched.push(input);
                return { dispatch_id: '97', preview: { plan_study_sec: 1800, max_tuition: { id: 1034, count: 600 } } };
            }
            return {};
        }));
        await run.automation.runRestaurantAutomation({
            ...ONLY_STUDY,
            restaurant_auto_study_fast: fastStudy,
            restaurant_friend_gids: ['1001'],
            restaurant_study_limit: 5000,
        });
        assert.deepEqual(dispatched, [{ host_gid: '1001', dish_id: expectedDishId }], `fastStudy=${fastStudy}`);
    }

    const fallbackVisited = [];
    const fallbackDispatched = [];
    const fallbackRun = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '1001', name: '低等级配餐' }, { gid: '1002', name: '高等级配餐' }],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            fallbackVisited.push(input.host_gid);
            return {
                candidates: [{
                    dish_id: input.host_gid === '1001' ? 1900405 : 1900410, // 绿茶 Lv.10 / 可乐 Lv.20
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            fallbackDispatched.push(input);
            return { dispatch_id: '98', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await fallbackRun.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['1001', '1002'],
        restaurant_study_limit: 5000,
    });
    assert.deepEqual(fallbackVisited, ['1001', '1002'], '跨好友比较时必须继续寻找更高等级的菜品');
    assert.deepEqual(fallbackDispatched, [{ host_gid: '1002', dish_id: 1900410 }]);
});

// 覆盖极速偷师开关配置与类型路径：
// core/src/types/config.ts
// core/src/config/account-config-rules.ts
test('core/src/services/restaurant/auto-social.ts 极速偷师默认关闭，关闭后保持固定好友顺序，开启后跨好友优先最高等级', async (t) => {
    const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_auto_study_fast, false, '极速偷师默认关闭');

    // 关闭极速偷师：遇到首位可偷好友（1001 的 Lv.5 菜）即直接派遣，不再扫描后面的 1002
    const normalVisited = [];
    const normalDispatched = [];
    const runNormal = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '1001', name: '低级菜好友' }, { gid: '1002', name: '高级菜好友' }],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            normalVisited.push(input.host_gid);
            const dishId = input.host_gid === '1001' ? 1901003 : 1903014; // Lv.5 vs Lv.27
            return { candidates: [{ dish_id: dishId, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
        }
        if (method === 'dispatchStudy') {
            normalDispatched.push(input);
            return { dispatch_id: '93', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await runNormal.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: false,
        restaurant_friend_gids: ['1001', '1002'],
        restaurant_study_limit: 5000,
    });
    assert.deepEqual(normalVisited, ['1001']);
    assert.deepEqual(normalDispatched, [{ host_gid: '1001', dish_id: 1901003 }]);

    // 开启极速偷师：跨好友扫描 1001(Lv.5)、1002(Lv.27)，跳过未达上限的继续对比，最终选 Lv.27；若先命中满级 Lv.29 则当场短路不再扫后面的好友
    const fastVisited = [];
    const fastDispatched = [];
    const runFast = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: [
            { gid: '2001', name: '低级菜' },
            { gid: '2002', name: '满级菜' },
            { gid: '2003', name: '不会扫到的好友' },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            fastVisited.push(input.host_gid);
            const dishId = input.host_gid === '2001' ? 1901003 : 1901015; // Lv.5 vs Lv.29(回锅肉)
            return { candidates: [{ dish_id: dishId, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1800, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } }] };
        }
        if (method === 'dispatchStudy') {
            fastDispatched.push(input);
            return { dispatch_id: '94', preview: { plan_study_sec: 1800, max_tuition: { id: 1034, count: 1500 } } };
        }
        return {};
    }));
    await runFast.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['2001', '2002', '2003'],
        restaurant_study_limit: 5000,
    });
    assert.deepEqual(fastVisited, ['2001', '2002'], '命中自身餐厅等级上限 Lv.29 后立即短路，不再浪费请求扫 2003');
    assert.deepEqual(fastDispatched, [{ host_gid: '2002', dish_id: 1901015 }]);
});

test('core/src/services/restaurant-automation.ts 开启极速偷师后到期准点唤醒、召回并无缝续偷且不跑无关巡查', async (t) => {
    let recalled = false;
    const dispatched = [];
    const patrolVisited = [];
    const state = () => ({
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '3001', name: '刚偷过' }, { gid: '3002', name: '下一位' }],
        recipes: [],
        studyDispatches: [{ dispatchId: '95', hostGid: '3001', recipeId: 1901003, status: recalled ? 3 : 2, startMs: 1_999_999_000_000, remainingSec: 0 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    });
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_auto_recall_study: true,
        restaurant_auto_patrol: true,
        restaurant_friend_gids: ['3001', '3002'],
        restaurant_study_limit: 5000,
        restaurant_interval_minutes: 30,
    };
    const run = mockRestaurantAutomation(t, state, studyRpc((method, input) => {
        if (method === 'recallStudy') {
            recalled = true;
            return { gain_result: { gained_proficiency: 5, total_proficiency: 5, proficiency_full: true } };
        }
        if (method === 'visitorView') {
            patrolVisited.push(input.host_gid);
            return { restaurant: { social: {} } };
        }
        if (method === 'studyCandidates') {
            return { candidates: [{ dish_id: 1903014, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1800, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '96', preview: { plan_study_sec: 1800, max_tuition: { id: 1034, count: 1500 } } };
        }
        return {};
    }), autoCfg);

    let now = 2_000_000_000_000;
    t.mock.method(Date, 'now', () => now);
    run.automation.startRestaurantTimer(null, () => true);
    // 模拟已有偷师 10 秒后结束：notifyStudyDispatched 应把 nextRunAt 提前到约 15 秒后（远早于 30 分钟主巡查）
    run.automation.notifyStudyDispatched(10);
    const wakeAt = run.automation.nextRunAt();
    assert.ok(wakeAt > now && wakeAt <= now + 20_000, '极速偷师到期应安排准点唤醒');
    now = wakeAt;
    await run.automation.runRestaurantTick();
    assert.equal(recalled, true, '准点唤醒后立刻召回已完成偷师');
    assert.deepEqual(dispatched, [{ host_gid: '3002', dish_id: 1903014 }], '召回后无缝派遣下一道');
    assert.deepEqual(patrolVisited, [], '偷师接力唤醒不顺带跑好友巡查');
});

// 覆盖餐厅自动送花与配额策略路径：
// core/src/config/restaurant-policy.ts
test('core/src/services/restaurant/actions.ts 与 autoGiftDecorToFriends 给指定好友餐厅送花时先入场、带 host_gid 并在结束后离场', async (t) => {
    const { normalizeOption } = require('../dist/config/restaurant-policy');
    assert.deepEqual(normalizeOption('restaurant_decor_gift_gids', ['1284555326', '1284555326'], []), ['1284555326']);
    assert.deepEqual(normalizeOption('restaurant_decor_gift_gids', ['invalid'], ['99']), ['99']);

    const seq = [];
    const { operate } = mockRestaurantActions(t, async (method, input) => {
        seq.push([method, input]);
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'useItem') return { used_items: [{ id: 6021, count: 1 }], restaurant: { social_items: [{ item_id: 6021 }] } };
        return {};
    });
    const r = await operate('useItem', { itemId: 6021, count: 1, uid: '555', hostGid: '1284555326' });
    assert.equal(r.completed, 1);
    assert.match(r.notice, /好友 1284555326 餐厅摆放/);
    assert.deepEqual(seq, [
        ['enterFriend', { host_gid: '1284555326', global_scene_id: 3, reason: 2 }],
        ['useItem', { item: { id: 6021, uid: '555', count: 1 }, target: { host_gid: '1284555326', use_config_id: 602106 } }],
        ['leaveFriend', { host_gid: '1284555326', global_scene_id: 3 }],
    ]);

    const snapshot = {
        exists: true,
        bag: {
            bagType: 3,
            allItems: [
                { itemId: 6021, name: '大麦', uid: '101', canUse: true, locked: false, count: 2, realCount: 2 },
                { itemId: 6022, name: '满堂红', uid: '102', canUse: true, locked: false, count: 1, realCount: 1 },
            ],
        },
    };
    const run = mockRestaurantAutomation(t, snapshot);
    let remaining = 20;
    const out = await run.automation.autoGiftDecorToFriends(snapshot, {
        restaurant_auto_gift_decor: true,
        restaurant_decor_gift_gids: ['1284555326', '1'], // 1 是自己，应被自动跳过
        restaurant_friend_blacklist: [],
    }, {
        fetchWeeklyIntimacy: async () => {
            const cur = remaining;
            remaining = Math.max(0, remaining - 20);
            return { remaining: cur, limit: 500 };
        },
    });
    assert.equal(out.changed, true);
    assert.equal(run.operations.length, 1, '第 1 朵送完后亲密度余量归零，立即停止不再浪费第 2 朵');
    assert.deepEqual(run.operations.map(([, p]) => [p.itemId, p.hostGid]), [[6021, '1284555326']]);

    // 亲密度已满（remaining=0）时一朵也不送
    const runFull = mockRestaurantAutomation(t, snapshot);
    const outFull = await runFull.automation.autoGiftDecorToFriends(snapshot, {
        restaurant_auto_gift_decor: true,
        restaurant_decor_gift_gids: ['1284555326'],
        restaurant_friend_blacklist: [],
    }, { fetchWeeklyIntimacy: async () => ({ remaining: 0, limit: 500 }) });
    assert.equal(outFull.changed, false);
    assert.equal(runFull.operations.length, 0);

    // 非密友导致无法查到亲密度余量时保守跳过，不浪费鲜花
    const runErr = mockRestaurantAutomation(t, snapshot);
    const outErr = await runErr.automation.autoGiftDecorToFriends(snapshot, {
        restaurant_auto_gift_decor: true,
        restaurant_decor_gift_gids: ['1284555326'],
        restaurant_friend_blacklist: [],
    }, { fetchWeeklyIntimacy: async () => { throw new Error('非法的密友目标'); } });
    assert.equal(outErr.changed, false);
    assert.equal(runErr.operations.length, 0);
});

test('core/src/services/restaurant/auto-social.ts 白名单仅有一位好友且正好是上次店主时不会死锁，可继续成功偷师', async (t) => {
    const dispatched = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 10 },
        friends: [{ gid: '1284555326', name: '乔（jooe）', level: 58 }],
        recipes: [],
        studyDispatches: [{ dispatchId: 12, status: 3, hostGid: '1284555326', startMs: 1_700_000_000_000 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            return {
                candidates: [{
                    dish_id: 1901003,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1000 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '101', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1000 } } };
        }
        return {};
    }), undefined, { userLevel: 9 });

    await run.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['1284555326'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatched, [{ host_gid: '1284555326', dish_id: 1901003 }], '单好友白名单不能因 lastHost 过滤而永久死锁');
});

test('core/src/services/restaurant/auto-social.ts 优先查看比自己等级高的好友，且做好可学/已学完/未开放标记后只去能学习的人家，升级后自动解锁重查', async (t) => {
    const visited = [];
    const dispatched = [];
    let myLevel = 10;
    let learned1901003 = false;
    const friends = [
        { gid: '4001', name: '低级小号', level: 999, restaurantLevel: 4 },
        { gid: '4002', name: '平级好友', level: 500, restaurantLevel: 6 },
        { gid: '4003', name: '高等级已学完但有高阶菜', level: 10, restaurantLevel: 30 },
        { gid: '4004', name: '高等级有可学菜', level: 5, restaurantLevel: 35 },
        { gid: '4005', name: '高等级未开放', level: 12, restaurantLevel: 25 },
    ];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['4001', '4002', '4003', '4004', '4005'],
        restaurant_study_limit: 50000,
    };
    const makeSnapshot = () => ({
        exists: true,
        info: { level: myLevel },
        friends,
        recipes: learned1901003 ? [{ recipeId: 1901003, notMastered: false, mastered: true, levelLocked: false }] : [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    });
    const run = mockRestaurantAutomation(t, makeSnapshot, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited.push(input.host_gid);
            if (input.host_gid === '4005') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054101 偷师未开放'), { code: 1054101 });
            }
            if (input.host_gid === '4004') {
                // 两道当前等级可学的菜（1901003 Lv.5 + 1901004 Lv.7）
                return {
                    candidates: [
                        { dish_id: 1901003, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                        { dish_id: 1901004, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                    ],
                };
            }
            if (input.host_gid === '4003') {
                // 只有 Lv.27 菜（1903014），当前 Lv.10 学不了，升到 Lv.27 后自动解锁
                return {
                    candidates: [
                        { dish_id: 1903014, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1800, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } },
                    ],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), autoCfg, { userLevel: 58 });

    // 第 1 轮：按等级优先扫比自己（Lv.58）高的 4004(190)、4003(180)、4005(170)；拿到 4004 候选后不盲扫低等级 4001/4002
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(visited, ['4004', '4003', '4005'], '优先看比自己等级高的好友，有可学候选时不盲扫低等级未探明好友');
    assert.deepEqual(dispatched, [{ host_gid: '4004', dish_id: 1901004 }]);

    // 第 2 轮（同等级，4004 仍有另一道可学菜）：只去已知能学的 4004，绝不再打扰已标记的 4003/4005，也不盲扫 4001/4002
    visited.length = 0;
    dispatched.length = 0;
    let now = Date.now() + 10 * 60_000;
    t.mock.method(Date, 'now', () => now);
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(visited, ['4004'], '已标记完毕后只去能学习的人家，不重复打扰已学完和未开放的好友');
    assert.deepEqual(dispatched, [{ host_gid: '4004', dish_id: 1901004 }]);

    // 第 3 轮：餐厅升到 Lv.27，原本在 4003 被标记 nextUnlockLevel=27 的菜自动解锁并优先偷到
    myLevel = 27;
    visited.length = 0;
    dispatched.length = 0;
    now += 10 * 60_000;
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(visited, ['4004', '4003'], '升级到 27 级后自动重查 4003，仍跳过未开放的 4005 与低等级好友');
    assert.deepEqual(dispatched, [{ host_gid: '4003', dish_id: 1903014 }], '解锁后优先偷到更高等级的 1903014（Lv.27）');
});

test('core/src/services/restaurant/auto-social.ts 超过 8 位白名单且前 10 位全无菜时继续扫完直到找到可偷师好友，且二次进场遇满位自动回退次优好友', async (t) => {
    // 场景 A：12 位白名单，前 10 位无菜，第 11 位有菜——不能在第 8 位停下空手而归
    const manyFriends = Array.from({ length: 12 }, (_, idx) => ({ gid: String(5001 + idx), name: `好友${idx + 1}`, level: 100 }));
    const scannedA = [];
    const dispatchedA = [];
    const runA = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: manyFriends,
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            scannedA.push(input.host_gid);
            if (input.host_gid === '5011') {
                return { candidates: [{ dish_id: 1901003, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatchedA.push(input);
            return { dispatch_id: '301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), undefined, { userLevel: 58 });
    await runA.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: manyFriends.map(f => f.gid),
        restaurant_study_limit: 50000,
    });
    assert.equal(scannedA.length, 11, '前 10 位全空时必须越过 8 人上限继续扫到第 11 位');
    assert.deepEqual(dispatchedA, [{ host_gid: '5011', dish_id: 1901003 }], '只要有人能偷就一定要偷出去');

    // 场景 B：最优目标二次进场派遣时突遇 1054106 满位，自动回退派遣次优好友
    const dispatchedB = [];
    const runB = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '6001', name: '最优但刚满位' }, { gid: '6002', name: '次优可用' }],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            const dishId = input.host_gid === '6001' ? 1903014 : 1901003; // Lv.27 vs Lv.5
            return { candidates: [{ dish_id: dishId, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } }] };
        }
        if (method === 'dispatchStudy') {
            if (input.host_gid === '6001') {
                throw Object.assign(new Error('DispatchStudy 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            dispatchedB.push(input);
            return { dispatch_id: '302', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 1500 } } };
        }
        return {};
    }));
    await runB.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['6001', '6002'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatchedB, [{ host_gid: '6002', dish_id: 1901003 }], '最优目标二次进场满位时应自动回退到次优好友成功偷师');
    assert.deepEqual(runB.errors, []);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师候选在派遣时满位或刚偷过，继续扫描此前跳过比较的白名单好友', async (t) => {
    for (const code of [1054106, 1054108]) {
        const visited = [];
        const dispatched = [];
        const run = mockRestaurantAutomation(t, {
            exists: true,
            info: { level: 29 },
            friends: [
                { gid: '6101', name: '首轮最优候选', level: 100 },
                { gid: '6102', name: '同级对照好友', level: 90 },
                { gid: '6103', name: '应继续尝试的下一位', level: 20 },
            ],
            recipes: [],
            studyDispatches: [],
            bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
        }, studyRpc((method, input) => {
            if (method === 'studyCandidates') {
                visited.push(input.host_gid);
                if (input.host_gid === '6101') {
                    return { candidates: [{ dish_id: 1903014, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 1500 } } }] };
                }
                if (input.host_gid === '6103') {
                    return { candidates: [{ dish_id: 1901003, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
                }
                return { candidates: [] };
            }
            if (method === 'dispatchStudy') {
                dispatched.push(input);
                if (input.host_gid === '6101') {
                    throw Object.assign(new Error(`DispatchStudy 错误: code=${code} 暂不可偷`), { code });
                }
                return { dispatch_id: code === 1054106 ? '6110' : '6111', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
            }
            return {};
        }), undefined, { userLevel: 58 });

        const result = await run.automation.runRestaurantAutomation({
            ...ONLY_STUDY,
            restaurant_auto_study_fast: true,
            restaurant_friend_gids: ['6101', '6102', '6103'],
            restaurant_study_limit: 50000,
        });

        assert.equal(result.completed, 1, `code=${code} 时不能因首轮候选失败而提前结束`);
        assert.deepEqual(visited, ['6101', '6102', '6103'], `code=${code} 后应继续扫描中断位置的下一位好友`);
        assert.deepEqual(dispatched, [
            { host_gid: '6101', dish_id: 1903014 },
            { host_gid: '6103', dish_id: 1901003 },
        ]);
        assert.deepEqual(run.errors, []);
    }
});

test('core/src/services/restaurant-automation.ts 极速偷师因接待位满未派出时安排 5 分钟补醒并记录清晰跳过原因，不沿用召回前旧快照误排 5 秒空跑', async (t) => {
    let studyStatus = 1;
    let remainingSec = 20;
    let recalled = false;
    const state = () => ({
        exists: true,
        info: { level: 29 },
        friends: [{ gid: '7001', name: '刚偷过' }, { gid: '7002', name: '暂时满位' }],
        recipes: [],
        studyDispatches: [{ dispatchId: '99', hostGid: '7001', recipeId: 1901003, status: recalled ? 3 : studyStatus, startMs: 1_999_999_000_000, remainingSec }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    });
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_auto_recall_study: true,
        restaurant_friend_gids: ['7001', '7002'],
        restaurant_study_limit: 50000,
        restaurant_interval_minutes: 30,
    };
    const run = mockRestaurantAutomation(t, state, studyRpc((method) => {
        if (method === 'recallStudy') {
            recalled = true;
            return { gain_result: { gained_proficiency: 5, total_proficiency: 5, proficiency_full: true } };
        }
        if (method === 'studyCandidates') {
            throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
        }
        return {};
    }), autoCfg);

    let now = 2_000_000_000_000;
    t.mock.method(Date, 'now', () => now);
    run.automation.startRestaurantTimer(null, () => true);
    // 先跑完首次完整巡查（此时偷师仍在进行中，nextFull 推进到 30 分钟后，同时安排 25 秒后准点唤醒）
    now = run.automation.nextRunAt();
    await run.automation.runRestaurantTick();
    // 偷师到期翻为 status=2，准点唤醒召回后尝试派遣全员满位
    studyStatus = 2;
    remainingSec = 0;
    now = run.automation.nextRunAt();
    await run.automation.runRestaurantTick();
    assert.equal(recalled, true);
    const retryAt = run.automation.nextRunAt();
    assert.ok(retryAt >= now + 4 * 60_000 && retryAt <= now + 6 * 60_000, '应按 5 分钟补醒重试，不再因旧快照 5 秒空跑也不干等 30 分钟');
    assert.ok(run.skips.some(m => m.includes('接待位已满')), '暂未派出时应输出明确跳过原因日志');
});

test('core/src/services/restaurant/auto-social.ts 关闭极速偷师时同样记录可学/已学完/未开放标记，优先看高等级好友且后续只去能学习的人家', async (t) => {
    const visited = [];
    const dispatched = [];
    const friends = [
        { gid: '8001', name: '低级小号', level: 999, restaurantLevel: 3 },
        { gid: '8002', name: '高等级已学完', level: 10, restaurantLevel: 35 },
        { gid: '8003', name: '高等级未开放', level: 8, restaurantLevel: 30 },
        { gid: '8004', name: '高等级有可学菜', level: 6, restaurantLevel: 25 },
    ];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: false,
        restaurant_friend_gids: ['8001', '8002', '8003', '8004'],
        restaurant_study_limit: 50000,
    };
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 15 },
        friends,
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited.push(input.host_gid);
            if (input.host_gid === '8002') return { candidates: [] };
            if (input.host_gid === '8003') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054101 偷师未开放'), { code: 1054101 });
            }
            if (input.host_gid === '8004') {
                return {
                    candidates: [{
                        dish_id: 1901003,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '401', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), autoCfg, { userLevel: 58 });

    // 第 1 轮（关闭极速）：按等级降序先扫高等级 8002(已学完) -> 8003(未开放) -> 8004(命中并直接派遣)，完全没碰低级 8001
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(visited, ['8002', '8003', '8004'], '关闭极速同样优先扫比自己等级高的好友，命中首位可偷好友立刻派遣');
    assert.deepEqual(dispatched, [{ host_gid: '8004', dish_id: 1901003 }]);

    // 第 2 轮（冷却结束后）：已知 8004 可学、8002 已学完、8003 未开放，直接直奔 8004，不再重复扫 8002/8003
    visited.length = 0;
    dispatched.length = 0;
    const now = Date.now() + 31 * 60_000;
    t.mock.method(Date, 'now', () => now);
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(visited, ['8004'], '关闭极速在做好标记后同样只去能学习的人家，不重复打扰已学完/未开放好友');
    assert.deepEqual(dispatched, [{ host_gid: '8004', dish_id: 1901003 }]);
});

test('core/src/services/restaurant/auto-social.ts 某菜系当前等级全部学完后不再看该菜系好友，自身升级解锁新菜谱后自动恢复偷师', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    // 准备：川菜（cuisineId=1）Lv.5 及以下全部主菜 + Lv.5 及以下全部配餐均已掌握；Lv.7 川菜主菜尚未掌握
    const masteredUpToLv5 = allDishes
        .filter(d => d.level <= 5 && (d.type === 'side' || d.cuisineId === 1))
        .map(d => ({ recipeId: d.id, notMastered: false, mastered: true, levelLocked: false }));
    const lv7Sichuan = allDishes.find(d => d.type === 'main' && d.cuisineId === 1 && d.level === 7);
    assert.ok(lv7Sichuan, '目录中应存在 Lv.7 川菜主菜');

    let myLevel = 5;
    const studyVisited = [];
    const dispatched = [];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_patrol: true,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9001'],
        restaurant_study_limit: 50000,
    };
    const run = mockRestaurantAutomation(t, () => ({
        exists: true,
        info: { level: myLevel },
        friends: [{ gid: '9001', name: '川菜大佬', level: 120 }],
        recipes: masteredUpToLv5,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }), studyRpc((method, input) => {
        if (method === 'visitorView') {
            return { restaurant: { brief: { level: 30, cuisine_id: 1 }, social: {} } };
        }
        if (method === 'studyCandidates') {
            studyVisited.push(input.host_gid);
            return {
                candidates: [{
                    dish_id: lv7Sichuan.id,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '501', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), autoCfg, { userLevel: 58 });

    // 第 1 轮（我餐厅 Lv.5）：巡查先获知 9001 是川菜 Lv.30；我 Lv.5 及以下川菜和配餐已全学完，0 次调用 studyCandidates
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, [], '该菜系在当前等级已全部学完，升级前绝不去看该菜系的人');
    assert.deepEqual(dispatched, []);

    // 第 2 轮（即使过了 8 小时，我仍停在 Lv.5）：依然 0 次调用 studyCandidates
    let now = Date.now() + 8 * 60 * 60_000;
    t.mock.method(Date, 'now', () => now);
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, [], '自身等级未升上去前，即使跨过普通刷新周期也不盲扫该菜系');

    // 第 3 轮：我餐厅升到 Lv.7，川菜解锁新菜谱 -> 自动查看 9001 并成功偷到 Lv.7 川菜
    myLevel = 7;
    now += 10 * 60_000;
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, ['9001'], '自身升级有新菜谱后自动重新查看该菜系好友');
    assert.deepEqual(dispatched, [{ host_gid: '9001', dish_id: lv7Sichuan.id }]);
});

test('core/src/services/restaurant/auto-social.ts 某菜系低等级菜谱已全学完时不再看低于未学门槛的好友，直到对方等级升上来后自动恢复偷师', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    // 我餐厅 Lv.10：川菜 Lv.1/3/5 主菜 + Lv.10 及以下全部配餐均已掌握，未学最低川菜主菜门槛为 Lv.7
    const mastered = allDishes
        .filter(d => (d.type === 'side' && d.level <= 10) || (d.type === 'main' && d.cuisineId === 1 && d.level <= 5))
        .map(d => ({ recipeId: d.id, notMastered: false, mastered: true, levelLocked: false }));
    const lv7Sichuan = allDishes.find(d => d.type === 'main' && d.cuisineId === 1 && d.level === 7);
    assert.ok(lv7Sichuan);

    let hostRestLevel = 5;
    let hostFarmLevel = 20;
    const studyVisited = [];
    const dispatched = [];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_patrol: true,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9101'],
        restaurant_study_limit: 50000,
    };
    const run = mockRestaurantAutomation(t, () => ({
        exists: true,
        info: { level: 10 },
        friends: [{ gid: '9101', name: '川菜萌新', level: hostFarmLevel }],
        recipes: mastered,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }), studyRpc((method, input) => {
        if (method === 'visitorView') {
            return { restaurant: { brief: { level: hostRestLevel, cuisine_id: 1 }, social: {} } };
        }
        if (method === 'studyCandidates') {
            studyVisited.push(input.host_gid);
            if (hostRestLevel < 7) return { candidates: [] };
            return {
                candidates: [{
                    dish_id: lv7Sichuan.id,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '502', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), autoCfg, { userLevel: 58 });

    // 第 1 轮：巡查获知 9101 是川菜 Lv.5（低于未学门槛 Lv.7），直接跳过不查 studyCandidates
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, [], '好友餐厅 Lv.5 低于川菜未学门槛 Lv.7，直接跳过不看');
    assert.deepEqual(dispatched, []);

    // 第 2 轮：对方等级没涨，依然跳过
    let now = Date.now() + 8 * 60 * 60_000;
    t.mock.method(Date, 'now', () => now);
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, [], '对方等级未升上来前不重复打扰');

    // 第 3 轮：对方餐厅升到了 Lv.7 -> 自动解除跳过并成功偷到 Lv.7 川菜
    hostRestLevel = 7;
    hostFarmLevel = 21;
    now += 10 * 60_000;
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.deepEqual(studyVisited, ['9101'], '对方等级升上来后自动恢复查看');
    assert.deepEqual(dispatched, [{ host_gid: '9101', dish_id: lv7Sichuan.id }]);
});

test('core/src/services/restaurant/actions.ts saveLayout 保存前自动执行 previewLayout 并校验钻石与费用变化', async (t) => {
    const ids = ['transport', 'state', 'actions'].map(name => require.resolve(`../dist/services/restaurant/${name}`));
    const saved = ids.map(id => require.cache[id]);
    t.after(() => ids.forEach((id, index) => {
        if (saved[index]) require.cache[id] = saved[index];
        else delete require.cache[id];
    }));
    const calls = [];
    let previewCosts = [{ id: 1034, count: 36000 }];
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method, input) => {
            calls.push([method, input]);
            if (method === 'previewLayout') return { change: input.change, costs: previewCosts };
            if (method === 'saveLayout') return { costs: previewCosts };
            return {};
        },
    });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    const { operate } = require(ids[2]);

    const payload = {
        layoutId: 1,
        updated: [{ instanceId: 12, pos: { zoneId: 102, x: 5, y: 6, direction: 1 }, skinId: 180100010018 }],
    };
    const res = await operate('saveLayout', payload);
    assert.equal(res.status, 'confirmed');
    assert.deepEqual(calls.map(c => c[0]), ['previewLayout', 'saveLayout'], '保存前必须先在同一会话内刷新服务端预览');
    assert.equal(calls[0][1].layout_id, 1);
    assert.equal(calls[1][1].layout_id, 1);

    // 预期费用上涨时应阻断保存
    calls.length = 0;
    await assert.rejects(
        operate('saveLayout', { ...payload, expectedCosts: [{ itemId: 1034, amount: 10000 }] }),
        { code: 'RESTAURANT_PRICE_CHANGED' },
    );
    assert.deepEqual(calls.map(c => c[0]), ['previewLayout']);

    // 涉及钻石消耗且未显式确认时拒绝直接保存
    calls.length = 0;
    previewCosts = [{ id: 1004, count: 50 }];
    await assert.rejects(
        operate('saveLayout', payload),
        { code: 'RESTAURANT_DIAMOND_PROTECTED' },
    );
    assert.deepEqual(calls.map(c => c[0]), ['previewLayout']);

    // 显式确认钻石后允许保存
    calls.length = 0;
    const confirmed = await operate('saveLayout', { ...payload, allowDiamond: true });
    assert.equal(confirmed.status, 'confirmed');
    assert.deepEqual(calls.map(c => c[0]), ['previewLayout', 'saveLayout']);
});

test('core/src/services/restaurant/model.ts 补全已拥有皮肤目录、缺失皮肤图标回退、官方皮肤与仓库道具图标及餐厅等级经验进度', () => {
    const model = require('../dist/services/restaurant/model');

    // 1. skin_ids 中未出现在 skin_goods 的已拥有皮肤（如面包/基础皮肤）仍进入换肤列表，且已补齐官方 PNG 时直出官方图
    const build = model.mapBuildInventory({
        furnitures: [{ instance_id: 1, item_id: 18010001, skin: { skin_id: 180100010018 } }],
        furniture_goods: [],
        skin_ids: [180100010001, 180100010018, 180800010001],
        skin_goods: [],
    });
    const breadSkin = build.items.find(x => x.furnitureCfgId === 180100010018);
    assert.ok(breadSkin, 'skin_ids 中的面包桌椅应出现在换肤列表');
    assert.equal(breadSkin.isSkin, true);
    assert.equal(breadSkin.owned, 1);
    assert.equal(breadSkin.unlocked, true);
    assert.equal(breadSkin.furnitureIcon, '/restaurant-assets/furniture/180100010018.png');
    assert.equal(breadSkin.iconFallback, false);

    // 146 张官方皮肤 PNG 已全部补齐：地毯默认皮肤也直出官方高清图标，不再触发回退
    const carpetSkin = build.items.find(x => x.furnitureCfgId === 180800010001);
    assert.ok(carpetSkin, '地毯默认皮肤应出现在换肤列表');
    assert.equal(carpetSkin.furnitureIcon, '/restaurant-assets/furniture/180800010001.png');
    assert.equal(carpetSkin.iconFallback, false);

    // 1.1 未换肤（skinId=0）的设施按 default_skins + level 自动解析 displaySkinId，且保持原始 skinId=0 不篡改
    assert.equal(model.resolveDefaultSkinId(18010001, 1), 180100010001);
    assert.equal(model.resolveDefaultSkinId(18010001, 3), 180100010003);
    assert.equal(model.resolveDefaultSkinId(18010001, 5), 180100010005);
    assert.equal(model.resolveDefaultSkinId(18020001, 2), 180200010002);
    assert.equal(model.resolveDefaultSkinId(18020001, 5), 180200010005);
    assert.equal(model.resolveDefaultSkinId(18030001, 4), 180300010001);
    const defaultOwned = model.mapBuildInventory({
        furnitures: [{ instance_id: 2, item_id: 18010001, level: 4, skin: { skin_id: 0 } }],
        furniture_goods: [],
        skin_ids: [],
        skin_goods: [],
    }).owned[0];
    assert.equal(defaultOwned.skinId, 0, '原始 skinId=0 不可篡改');
    assert.equal(defaultOwned.displaySkinId, 180100010004, 'Lv.4 桌椅默认展示皮肤应解析为 180100010004');
    assert.equal(defaultOwned.icon, '/restaurant-assets/furniture/180100010004.png');

    // 2. 仓库常见餐厅道具均有图标
    for (const id of [1001, 1004, 1034, 1035, 1036, 1060, 1061, 1104, 6020, 6021, 6022, 6023, 80041, 80042, 80043, 390001, 390002, 390003, 390004, 390005, 390006]) {
        assert.ok(model.itemIcon(id), `仓库道具 ${id} 应解析出图标路径`);
    }

    // 3. 官方 100 级 RestaurantLevel.json 精确计算 Lv.31 升级进度（11,520,600 -> 12,637,300）
    const mapped = model.mapRestaurant({ profile: { name: '食坊', level: 31, exp: 12544182 } });
    assert.equal(mapped.info.level, 31);
    assert.equal(mapped.info.exp, 12544182);
    assert.equal(mapped.info.levelProgress.available, true);
    assert.equal(mapped.info.levelProgress.current, 1023582);
    assert.equal(mapped.info.levelProgress.needed, 1116700);
    assert.equal(mapped.info.levelProgress.percent, 92);
    assert.equal(mapped.info.levelProgress.maxLevel, false);

    // 满级 100 级时标记 maxLevel=true
    const maxed = model.mapRestaurant({ profile: { name: '满级食坊', level: 100, exp: 2930429600 } });
    assert.equal(maxed.info.levelProgress.available, true);
    assert.equal(maxed.info.levelProgress.maxLevel, true);
    assert.equal(maxed.info.levelProgress.percent, 100);

    // 4. mapLayout 透传官方家具占格/朝向/可拖拽元数据、displaySkinId 与 covers.cellIds
    const layout = model.mapLayout({
        layout_id: 1,
        furnitures: [
            { instance_id: 10, item_id: 18010001, level: 3, placement: { zone_id: 102, position_x: 8, position_y: 7, direction: 2 }, skin: { skin_id: 180100010018 } },
            { instance_id: 11, item_id: 18060001, level: 1, placement: { zone_id: 105, position_x: 8, position_y: 2, direction: 1 }, skin: { skin_id: 180600010011 } },
            { instance_id: 12, item_id: 18080010, level: 1, placement: { zone_id: 102, position_x: 10, position_y: 10, direction: 4 } },
            { instance_id: 13, item_id: 18110001, level: 1, placement: { zone_id: 105, position_x: 4, position_y: 2, direction: 3 } },
            { instance_id: 14, item_id: 18020001, level: 5, placement: { zone_id: 101, position_x: 4, position_y: 6, direction: 1 }, skin: { skin_id: 0 } },
        ],
        covers: [
            { item_id: 180400010011, cell_ids: [30003, 140014] },
        ],
    });
    const chair = layout.placements.find(p => p.instanceId === 10);
    const door = layout.placements.find(p => p.instanceId === 11);
    const carpet = layout.placements.find(p => p.instanceId === 12);
    const sign = layout.placements.find(p => p.instanceId === 13);
    const lv5Stove = layout.placements.find(p => p.instanceId === 14);
    assert.equal(chair.gridWidth, 1);
    assert.equal(chair.gridHeight, 2);
    assert.equal(chair.defaultDirection, 2);
    assert.equal(chair.directionMask, 15);
    assert.equal(chair.canDrag, true);
    assert.equal(chair.displaySkinId, 180100010018);
    assert.equal(door.gridWidth, 2);
    assert.equal(door.gridHeight, 1);
    assert.equal(door.directionMask, 1);
    assert.equal(door.canDrag, false);
    assert.equal(carpet.gridWidth, 2);
    assert.equal(carpet.gridHeight, 1);
    assert.equal(carpet.defaultDirection, 4);
    assert.equal(carpet.skinId, 0);
    assert.equal(carpet.displaySkinId, 180800100001);
    assert.equal(sign.gridWidth, 2);
    assert.equal(sign.directionMask, 6);
    assert.equal(lv5Stove.skinId, 0, '未换肤灶台保持 skinId=0');
    assert.equal(lv5Stove.displaySkinId, 180200010005, 'Lv.5 灶台自动解析默认皮肤 180200010005');
    assert.equal(lv5Stove.furnitureIcon, '/restaurant-assets/furniture/180200010005.png');
    assert.deepEqual(layout.covers[0].cellIds, [30003, 140014]);
});

test('偷师待缴学费（1054111）协议编解码、预算保护自动结清、阻塞终态防空转及手动动作钻石保护', async (t) => {
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const reqBuf = types.RestaurantPayStudyTuitionRequest.encode(
        types.RestaurantPayStudyTuitionRequest.fromObject({ dispatch_id: 98765 }),
    ).finish();
    const decodedReq = types.RestaurantPayStudyTuitionRequest.decode(reqBuf);
    assert.equal(Number(decodedReq.dispatch_id), 98765);

    const repBuf = types.RestaurantPayStudyTuitionReply.encode(
        types.RestaurantPayStudyTuitionReply.fromObject({
            cost: { id: 1034, count: 300 },
            gain_result: { gained_proficiency: 4, total_proficiency: 10, proficiency_full: false },
            abandoned_proficiency: 1,
        }),
    ).finish();
    const decodedRep = types.RestaurantPayStudyTuitionReply.decode(repBuf);
    assert.equal(Number(decodedRep.cost.id), 1034);
    assert.equal(Number(decodedRep.cost.count), 300);
    assert.equal(Number(decodedRep.gain_result.gained_proficiency), 4);
    assert.equal(Number(decodedRep.abandoned_proficiency), 1);

    const transportId = require.resolve('../dist/services/restaurant/transport');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const socialId = require.resolve('../dist/services/restaurant/auto-social');
    const saved = new Map([transportId, stateId, actionsId, socialId].map(id => [id, require.cache[id]]));
    t.after(() => {
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });

    const calls = [];
    let rpcHandler = async () => ({});
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(transportId, {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method, input) => {
            calls.push([method, input]);
            return rpcHandler(method, input);
        },
    });
    mock(stateId, { readSnapshot: async view => ({ view }) });
    delete require.cache[socialId];
    delete require.cache[actionsId];
    const social = require(socialId);
    const { operate } = require(actionsId);

    const makeMockGuard = (allow = true) => {
        const performed = [];
        return {
            performed,
            perform: async (quote, run) => {
                if (!allow) return null;
                performed.push(quote);
                return run();
            },
        };
    };

    // 1. 快照已带待缴美食金币学费：runRecall 直接走预算保护调用 payStudyTuition，不调用 recallStudy
    social.clearStudyTuitionBlock();
    calls.length = 0;
    rpcHandler = async (method) => {
        if (method === 'payStudyTuition') {
            return { cost: { id: 1034, count: 300 }, gain_result: { gained_proficiency: 5, total_proficiency: 10, proficiency_full: true } };
        }
        return {};
    };
    const g1 = makeMockGuard(true);
    const r1 = await social.runRecall({
        studyDispatches: [{
            dispatchId: '701', status: 2, dish: { name: '麻婆豆腐' },
            tuition: { itemId: 1034, name: '美食金币', amount: 300 },
        }],
    }, { restaurant_auto_recall_study: true }, g1);
    assert.equal(r1.changed, true);
    assert.match(r1.detail, /结清学费/);
    assert.deepEqual(calls.map(c => c[0]), ['payStudyTuition']);
    assert.equal(g1.performed.length, 1);
    assert.equal(g1.performed[0].amount, 300);

    // 2. 快照未带学费，RecallStudy 报 1054111 -> 自动重查 studyDispatches 并走预算保护调用 payStudyTuition 恢复
    social.clearStudyTuitionBlock();
    calls.length = 0;
    rpcHandler = async (method) => {
        if (method === 'recallStudy') {
            throw Object.assign(new Error('gamepb.restaurantpb.RestaurantStudyService.RecallStudy 错误: code=1054111 有待缴学费，需先结清'), { code: 1054111 });
        }
        if (method === 'studyDispatches') {
            return { records: [{ dispatch_id: '702', state: 2, tuition: { id: 1034, count: 250 } }] };
        }
        if (method === 'payStudyTuition') {
            return { cost: { id: 1034, count: 250 }, gain_result: { gained_proficiency: 3, total_proficiency: 8, proficiency_full: false } };
        }
        return {};
    };
    const g2 = makeMockGuard(true);
    const r2 = await social.runRecall({
        studyDispatches: [{ dispatchId: '702', status: 2, dish: { name: '水煮鱼' } }],
    }, { restaurant_auto_recall_study: true }, g2);
    assert.equal(r2.changed, true);
    assert.deepEqual(calls.map(c => c[0]), ['recallStudy', 'studyDispatches', 'payStudyTuition']);
    assert.equal(g2.performed[0].amount, 250);

    // 3. 预算/金币不足时（guard.perform 返回 null）不发 payStudyTuition，返回 blocked 清晰提示
    social.clearStudyTuitionBlock();
    calls.length = 0;
    const g3 = makeMockGuard(false);
    const r3 = await social.runRecall({
        studyDispatches: [{
            dispatchId: '703', status: 2, dish: { name: '回锅肉' },
            tuition: { itemId: 1034, name: '美食金币', amount: 90000 },
        }],
    }, { restaurant_auto_recall_study: true }, g3);
    assert.equal(r3.changed, false);
    assert.equal(r3.blocked, true);
    assert.match(r3.detail, /超出当前可用美食金币或预算限制/);
    assert.deepEqual(calls, []);

    // 4. 非金币学费进入阻塞终态：下一轮不再发任何 RPC，且 extractActiveStudyEndMs 不再高频唤醒
    social.clearStudyTuitionBlock();
    calls.length = 0;
    const diamondDispatch = {
        dispatchId: '704', status: 2, dish: { name: '佛跳墙' },
        tuition: { itemId: 1004, name: '钻石', amount: 20 },
    };
    const r4a = await social.runRecall({ studyDispatches: [diamondDispatch] }, { restaurant_auto_recall_study: true }, g1);
    assert.equal(r4a.changed, false);
    assert.equal(r4a.blocked, true);
    assert.match(r4a.detail, /非美食金币/);
    assert.equal(social.extractActiveStudyEndMs([diamondDispatch]), 0, '学费阻塞终态不应触发快速唤醒循环');
    const r4b = await social.runRecall({ studyDispatches: [diamondDispatch] }, { restaurant_auto_recall_study: true }, g1);
    assert.equal(r4b.blocked, true);
    assert.deepEqual(calls, []);

    // 5. 手动 actions：recallStudy 遇 1054111 自动转 payStudyTuition；涉及钻石且未确认则拒绝
    calls.length = 0;
    rpcHandler = async (method) => {
        if (method === 'recallStudy') {
            throw Object.assign(new Error('code=1054111 有待缴学费，需先结清'), { code: 1054111 });
        }
        if (method === 'studyDispatches') {
            return { records: [{ dispatch_id: '705', state: 2, tuition: { id: 1034, count: 150 } }] };
        }
        if (method === 'payStudyTuition') {
            return { cost: { id: 1034, count: 150 }, gain_result: { gained_proficiency: 2, total_proficiency: 6 } };
        }
        return {};
    };
    const manualCoin = await operate('recallStudy', { dispatchId: '705' });
    assert.equal(manualCoin.status, 'confirmed');
    assert.deepEqual(calls.map(c => c[0]), ['recallStudy', 'studyDispatches', 'payStudyTuition']);
    assert.equal(manualCoin.costs[0].amount, 150);

    calls.length = 0;
    rpcHandler = async (method) => {
        if (method === 'studyDispatches') {
            return { records: [{ dispatch_id: '706', state: 2, tuition: { id: 1004, count: 10 } }] };
        }
        return {};
    };
    await assert.rejects(
        operate('payStudyTuition', { dispatchId: '706' }),
        { code: 'RESTAURANT_DIAMOND_PROTECTED' },
    );
    assert.deepEqual(calls.map(c => c[0]), ['studyDispatches']);
    social.clearStudyTuitionBlock();
});

test('core/src/services/restaurant/transport.ts rpc 将 expectedErrorCodes 透传给 network.sendMsgAsync，避免预期拒绝码刷系统告警', async (t) => {
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const networkId = require.resolve('../dist/utils/network');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const saved = new Map([networkId, transportId].map(id => [id, require.cache[id]]));
    t.after(() => {
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });

    const sent = [];
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: {
            sendMsgAsync: async (service, method, body, options) => {
                sent.push({ service, method, options });
                return { body: types.RestaurantEnterSceneReply.encode({ global_scene_id: 3 }).finish() };
            },
            getUserState: () => ({ unlockedSceneIds: [1, 3], globalSceneId: 3 }),
            getWs: () => ({}),
            loginGameScene: async () => ({}),
        },
    };
    delete require.cache[transportId];
    const { rpc } = require(transportId);
    await rpc('enterFriend', { host_gid: '10001', global_scene_id: 3, reason: 2 }, true, {
        expectedErrorCodes: [1054003, 1005030, 1000020],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].service, 'gamepb.visitpb.VisitService');
    assert.equal(sent[0].method, 'EnterScene');
    assert.deepEqual(sent[0].options.expectedErrorCodes, [1054003, 1005030, 1000020]);
});

test('core/src/services/restaurant/auto-social.ts 好友巡查建档跳过 1054003/1000020、不影响 1054101，且白名单中的任务机器人不以 host_type=0 进入', async (t) => {
    const friends = [
        { gid: '20001', name: '未建餐厅甲', level: 10 },
        { gid: '20002', name: '小果NPC', level: 1 },
        { gid: '20003', name: '正常好友丙', level: 25 },
        { gid: '20004', name: '低级餐厅丁', level: 15 },
        { gid: '29309', name: '任务机器人', level: 20, hostType: 1 },
    ];
    const enterCalls = [];
    const { runWithSendContext, getAmbientSendContext } = require('../dist/services/ranch/context');
    const run = mockRestaurantAutomation(t, {
        exists: true,
        friends,
        recipes: STUDY_RECIPES,
        tasks: [{ id: 1, desc: '在好友 29309 的餐厅偷师『糖醋里脊』', params: ['29309', '1903014'], progress: 0, totalProgress: 1, isUnlocked: true, isClaimed: false }],
        studyDispatches: [],
    }, async (method, input) => {
        if (method === 'enterFriend') {
            enterCalls.push({ gid: String(input.host_gid), hostType: Number(input.host_type || 0) });
            getAmbientSendContext()?.onSent('gamepb.visitpb.VisitService', 'EnterScene');
            if (String(input.host_gid) === '20001') {
                throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1054003 餐厅未创建'), { code: 1054003 });
            }
            if (String(input.host_gid) === '20002' || (String(input.host_gid) === '29309' && Number(input.host_type || 0) !== 1)) {
                throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1000020 请求参数错误'), { code: 1000020 });
            }
            return { global_scene_id: 3 };
        }
        if (method === 'leaveFriend') return { ok: true };
        if (method === 'visitorView') {
            return { restaurant: { brief: { level: 12, cuisine_id: 1 }, social: { can_clean_trash: false, trashes: [] } } };
        }
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '20004') {
                throw Object.assign(new Error('gamepb.restaurantpb.RestaurantStudyService.GetStudyCandidates 错误: code=1054101 偷师未开放'), { code: 1054101 });
            }
            return { candidates: [] };
        }
        return {};
    });

    const auto = {
        restaurant_auto_enabled: true,
        restaurant_auto_patrol: true,
        restaurant_auto_study: true,
        restaurant_friend_gids: ['20001', '20002', '20003', '20004', '29309'],
        restaurant_auto_mall_free: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_auto_mall_opening_share: false,
    };

    // 第 1 轮：巡查探测到 20001(1054003) 和 20002(1000020) 并记入档案；29309 仅在偷师中以 host_type=1 访问
    const res1 = await runWithSendContext({ check: () => null, onSent: () => {} }, () => run.automation.runRestaurantAutomation(auto));
    assert.equal(res1.ok, true);
    assert.equal(enterCalls.filter(c => c.gid === '20001').length, 1, '20001 巡查遇 1054003 后，同轮偷师不再重复进场');
    assert.equal(enterCalls.filter(c => c.gid === '20002').length, 1, '20002 巡查遇 1000020 后，同轮偷师不再重复进场');
    assert.equal(enterCalls.some(c => c.gid === '29309' && c.hostType === 0), false, '任务机器人绝不能以 host_type=0 进入餐厅');
    assert.equal(enterCalls.some(c => c.gid === '29309' && c.hostType === 1), true, '任务机器人仍应以 host_type=1 参与偷师');

    // 第 2 轮：20001(1054003) 和 20002(1000020) 均跳过，20004(1054101 仅偷师未开放) 仍可正常巡查
    enterCalls.length = 0;
    const res2 = await runWithSendContext({ check: () => null, onSent: () => {} }, () => run.automation.runRestaurantAutomation(auto));
    assert.equal(res2.ok, true);
    assert.equal(enterCalls.some(c => c.gid === '20001'), false, '冷却期内未升级的 1054003 好友不再重复 EnterScene');
    assert.equal(enterCalls.some(c => c.gid === '20002'), false, '1000020 不可进入目标永久跳过');
    assert.equal(enterCalls.some(c => c.gid === '20004'), true, '仅偷师未开放（1054101）的好友餐厅已创建，仍正常巡查');

    // 20001 农场升级后允许巡查复查，20002 即使升级也依然永久跳过
    friends[0].level = 11;
    friends[1].level = 2;
    enterCalls.length = 0;
    const res3 = await runWithSendContext({ check: () => null, onSent: () => {} }, () => run.automation.runRestaurantAutomation(auto));
    assert.equal(res3.ok, true);
    assert.equal(enterCalls.some(c => c.gid === '20001'), true, '1054003 好友农场升级后允许复查');
    assert.equal(enterCalls.some(c => c.gid === '20002'), false, '1000020 不可进入目标即使升级也不再复查');
});

test('core/src/services/restaurant/actions.ts 手动查看机器人好友会自动识别 img_botHead、遇 1000020 自动以 host_type=1 重试并在仍失败时给出清晰提示', async (t) => {
    const friendId = require.resolve('../dist/services/friend');
    const savedFriend = require.cache[friendId];
    t.after(() => {
        if (savedFriend) require.cache[friendId] = savedFriend;
        else delete require.cache[friendId];
    });
    require.cache[friendId] = {
        id: friendId,
        filename: friendId,
        loaded: true,
        exports: {
            getFriendsListCacheOnly: () => [
                { gid: '10001', name: '小果', avatarUrl: 'gui/texture/common/img_botHead5/spriteFrame', level: 66 },
                { gid: '30001', name: '未标记机器人', avatarUrl: '', level: 50 },
            ],
        },
    };

    // 1. 头像为 img_botHead 的好友直接以 host_type=1 进入，不额外查 tasks
    const botSeq = [];
    const botActions = mockRestaurantActions(t, async (method, input) => {
        botSeq.push([method, input]);
        if (method === 'enterFriend') return { global_scene_id: 3 };
        if (method === 'visitorView') return { restaurant: { brief: { name: '小果餐厅', level: 10 } } };
        if (method === 'studyCandidates') return { candidates: [] };
        if (method === 'leaveFriend') return {};
        return {};
    });
    const botRes = await botActions.operate('visitFriend', { gid: '10001' });
    assert.equal(botRes.visit.hostType, 1);
    assert.deepEqual(botSeq, [
        ['enterFriend', { host_gid: '10001', global_scene_id: 3, host_type: 1, reason: 2 }],
        ['visitorView', { host_gid: '10001', host_type: 1 }],
        ['studyCandidates', { host_gid: '10001', host_type: 1 }],
        ['leaveFriend', { host_gid: '10001', global_scene_id: 3, host_type: 1 }],
    ]);

    // 2. 未识别为机器人但 host_type=0 返回 1000020 时，自动以 host_type=1 重试一次并透传 hostType=1
    const retrySeq = [];
    const retryActions = mockRestaurantActions(t, async (method, input) => {
        retrySeq.push([method, input]);
        if (method === 'tasks') return { task_info: {} };
        if (method === 'enterFriend') {
            if (!input.host_type) {
                throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1000020 请求参数错误'), { code: 1000020 });
            }
            return { global_scene_id: 3 };
        }
        if (method === 'visitorView') return { restaurant: { brief: { name: '兜底机器人餐厅', level: 12 } } };
        if (method === 'studyCandidates') return { candidates: [] };
        if (method === 'leaveFriend') return {};
        return {};
    });
    const retryRes = await retryActions.operate('visitFriend', { gid: '30001' });
    assert.equal(retryRes.visit.hostType, 1);
    assert.deepEqual(retrySeq, [
        ['tasks', { global_scene_id: 3 }],
        ['enterFriend', { host_gid: '30001', global_scene_id: 3, reason: 2 }],
        ['enterFriend', { host_gid: '30001', global_scene_id: 3, host_type: 1, reason: 2 }],
        ['visitorView', { host_gid: '30001', host_type: 1 }],
        ['studyCandidates', { host_gid: '30001', host_type: 1 }],
        ['leaveFriend', { host_gid: '30001', global_scene_id: 3, host_type: 1 }],
    ]);

    // 3. host_type=1 依然返回 1000020 时抛出友好错误且不调用 leaveFriend
    const failSeq = [];
    const failActions = mockRestaurantActions(t, async (method, input) => {
        failSeq.push([method, input]);
        if (method === 'enterFriend') {
            throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1000020 请求参数错误'), { code: 1000020 });
        }
        return {};
    });
    await assert.rejects(
        failActions.operate('visitFriend', { gid: '10001' }),
        { code: 'RESTAURANT_FRIEND_UNREACHABLE', message: /暂不支持进入餐厅（code=1000020）/ },
    );
    assert.deepEqual(failSeq, [
        ['enterFriend', { host_gid: '10001', global_scene_id: 3, host_type: 1, reason: 2 }],
    ]);

    // 4. 未识别机器人遇 1054003 也自动以 host_type=1 重试，成功则打开机器人餐厅；重试失败则保留原始 1054003
    const retry1054Seq = [];
    const retry1054Actions = mockRestaurantActions(t, async (method, input) => {
        retry1054Seq.push([method, input]);
        if (method === 'tasks') return { task_info: {} };
        if (method === 'enterFriend') {
            if (!input.host_type) {
                throw Object.assign(new Error('gamepb.visitpb.VisitService.EnterScene 错误: code=1054003 餐厅未创建'), { code: 1054003 });
            }
            return { global_scene_id: 3 };
        }
        if (method === 'visitorView') return { restaurant: { brief: { name: '1054003兜底机器人', level: 15 } } };
        if (method === 'studyCandidates') return { candidates: [] };
        if (method === 'leaveFriend') return {};
        return {};
    });
    const retry1054Res = await retry1054Actions.operate('visitFriend', { gid: '30001', hostType: 0 });
    assert.equal(retry1054Res.visit.hostType, 1);
    assert.equal(retry1054Res.visit.info.name, '1054003兜底机器人');
    assert.deepEqual(retry1054Seq.slice(0, 3), [
        ['tasks', { global_scene_id: 3 }],
        ['enterFriend', { host_gid: '30001', global_scene_id: 3, reason: 2 }],
        ['enterFriend', { host_gid: '30001', global_scene_id: 3, host_type: 1, reason: 2 }],
    ]);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师使用独立实时内部名单，不读写巡查白名单，且机器人偷师带 host_type=1', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    const lv7Dish = allDishes.find(d => d.type === 'main' && d.level === 7 && d.cuisineId === 2);
    assert.ok(lv7Dish, '目录中应存在鲁菜(2) Lv.7 主菜');
    // 我餐厅 Lv.10：川菜(1)当前等级全部学会；其余菜系 Lv.5 及以下已掌握，鲁菜(2)未学最低门槛为 Lv.7
    const recipes = allDishes
        .filter(d => (d.cuisineId === 1 && d.level <= 10) || d.level <= 5)
        .map(d => ({ recipeId: d.id, notMastered: false, mastered: true, levelLocked: false }));

    const enterCalls = [];
    const studyVisited = [];
    const dispatched = [];
    const autoCfg = {
        ...ONLY_STUDY,
        restaurant_auto_patrol: true,
        restaurant_auto_study_fast: true,
        // 巡查与清洁白名单故意放两位当前不符合极速规则的好友，验证极速名单完全独立。
        restaurant_friend_gids: ['9301', '9306'],
        restaurant_friend_blacklist: ['9305'],
        restaurant_study_limit: 50000,
    };
    const friends = [
        { gid: '9301', name: '高农场低餐厅鲁菜', level: 300, restaurantLevel: 5, cuisineId: 2 },
        { gid: '9302', name: '鲁菜同门槛餐厅', level: 1, restaurantLevel: 7, cuisineId: 2 },
        { gid: '9303', name: '鲁菜高餐厅', level: 2, restaurantLevel: 10, cuisineId: 2 },
        { gid: '9306', name: '已学完川菜高餐厅', level: 200, restaurantLevel: 10, cuisineId: 1 },
        { gid: '9307', name: '未知菜系高餐厅', level: 200, restaurantLevel: 10 },
        { gid: '9304', name: '头像机器人', level: 1, avatarUrl: 'gui/texture/common/img_botHead5/spriteFrame' },
        { gid: '9305', name: '黑名单高餐厅鲁菜', level: 200, restaurantLevel: 40, cuisineId: 2 },
    ];
    let botAvailable = true;
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 10 },
        friends,
        recipes,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        if (method === 'enterFriend') {
            enterCalls.push({ gid: String(input.host_gid), hostType: Number(input.host_type || 0) });
            return { global_scene_id: 3 };
        }
        if (method === 'leaveFriend') return { ok: true };
        if (method === 'visitorView') {
            const friend = friends.find(item => item.gid === String(input.host_gid));
            return {
                restaurant: {
                    brief: {
                        level: Number(friend?.restaurantLevel || 0),
                        cuisine_id: Number(friend?.cuisineId || 0),
                    },
                    social: {},
                },
            };
        }
        if (method === 'studyCandidates') {
            studyVisited.push(String(input.host_gid));
            if (botAvailable && String(input.host_gid) === '9304') {
                return {
                    candidates: [{
                        dish_id: lv7Dish.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched.push(input);
            return { dispatch_id: '930401', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }, autoCfg, { userLevel: 58 });

    await run.automation.runRestaurantAutomation(autoCfg);

    // 内部实时名单只选取 9302（鲁菜 Lv.7 == 门槛）、9303（鲁菜 Lv.10）和 9304（机器人）；
    // 9301（鲁菜 Lv.5 < 7）、9306（川菜已全学完）、9307（未知菜系）、9305（黑名单）均不进入。
    assert.deepEqual(autoCfg.restaurant_friend_gids, ['9301', '9306'], '极速偷师不得改用或污染巡查与清洁白名单');
    assert.deepEqual(run.automationUpdates, [], '内部实时名单不得落盘到账号可见配置');
    // 机器人 9304 只能以 host_type=1 参与偷师，绝不能以 host_type=0 进入巡查
    assert.equal(enterCalls.some(c => c.gid === '9304' && c.hostType === 0), false);
    assert.equal(enterCalls.some(c => c.gid === '9304' && c.hostType === 1), true);
    assert.deepEqual(dispatched, [{ host_gid: '9304', dish_id: lv7Dish.id, host_type: 1 }]);
    assert.deepEqual(run.errors, []);

    // 下一轮 9301 餐厅升到 Lv.7 后无需保存配置，内部名单应实时纳入并实查；降回 Lv.5 后立即移出。
    botAvailable = false;
    enterCalls.length = 0;
    studyVisited.length = 0;
    friends[0].restaurantLevel = 7;
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.equal(studyVisited.includes('9301'), true, '好友达标后应在下一轮实时进入极速内部名单');
    assert.deepEqual(autoCfg.restaurant_friend_gids, ['9301', '9306'], '实时纳入或移出都不得改巡查白名单');

    enterCalls.length = 0;
    studyVisited.length = 0;
    friends[0].restaurantLevel = 5;
    await run.automation.runRestaurantAutomation(autoCfg);
    assert.equal(studyVisited.includes('9301'), false, '好友低于实时门槛后应立即从极速内部名单移除');
    assert.deepEqual(run.automationUpdates, [], '规则变化只更新内存计算，不写配置');

    // 关闭极速偷师时仍可使用用户配置的普通偷师/巡查白名单，不会自动修改。
    const normalAuto = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: false,
        restaurant_friend_gids: ['9302'],
        restaurant_study_limit: 50000,
    };
    const runNormal = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 10 },
        friends,
        recipes,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc(() => ({ candidates: [] })), normalAuto);
    await runNormal.automation.runRestaurantAutomation(normalAuto);
    assert.deepEqual(normalAuto.restaurant_friend_gids, ['9302']);
    assert.deepEqual(runNormal.automationUpdates, []);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师严格遵循 主菜 > 好友 > 机器人（各档按等级高到低），并跳过刚偷过/冷却中目标直到可偷再进', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    const mainLv15 = allDishes.find(d => d.type === 'main' && d.level === 15);
    const mainLv25 = allDishes.find(d => d.type === 'main' && d.level === 25);
    const mainHigher = allDishes.find(d => d.type === 'main' && d.level > 25 && d.level <= 35);
    const sideLv34 = allDishes.find(d => d.type === 'side' && d.level === 34);
    assert.ok(mainLv15 && mainLv25 && mainHigher && sideLv34);

    // 1. 好友主菜（即使等级低于机器人主菜）必须压过机器人主菜和好友高等级配菜；同为好友主菜按等级高到低
    const entered1 = [];
    const dispatched1 = [];
    const run1 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9401', name: '好友配菜34', level: 50, restaurantLevel: 36, cuisineId: 1 },
            { gid: '9402', name: '好友主菜15', level: 50, restaurantLevel: 15, cuisineId: 2 },
            { gid: '9403', name: '好友主菜25', level: 50, restaurantLevel: 25, cuisineId: 3 },
            { gid: '9404', name: '机器人主菜高', level: 50, restaurantLevel: mainHigher.level, avatarUrl: 'gui/texture/common/img_botHead3/spriteFrame' },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        if (method === 'enterFriend') {
            entered1.push({ gid: String(input.host_gid), hostType: Number(input.host_type || 0) });
            return { global_scene_id: 3 };
        }
        if (method === 'leaveFriend') return {};
        if (method === 'studyCandidates') {
            const byGid = { '9401': sideLv34.id, '9402': mainLv15.id, '9403': mainLv25.id, '9404': mainHigher.id };
            return {
                candidates: [{
                    dish_id: byGid[String(input.host_gid)],
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched1.push(input);
            return { dispatch_id: '940301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    });
    await run1.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9401', '9402', '9403', '9404'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatched1, [{ host_gid: '9403', dish_id: mainLv25.id }], '应优先选好友最高等级主菜 9403(Lv.25)，而不是机器人或配菜');
    assert.equal(entered1.some(e => e.gid === '9404'), false, '已拿到好友主菜后不必再进场扫描机器人');

    // 2. 接待位已满（1054106）进入短冷却期后，下一轮先跳过看其他人，冷却到期后自动恢复偷师
    const entered2 = [];
    const dispatched2 = [];
    let host9501Busy = true;
    const auto2 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9501', '9502'],
        restaurant_study_limit: 50000,
    };
    const run2 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9501', name: '满位好友', level: 50, restaurantLevel: mainHigher.level, cuisineId: 2 },
            { gid: '9502', name: '可偷好友', level: 50, restaurantLevel: 25, cuisineId: 3 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, async (method, input) => {
        if (method === 'enterFriend') {
            entered2.push(String(input.host_gid));
            return { global_scene_id: 3 };
        }
        if (method === 'leaveFriend') return {};
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '9501' && host9501Busy) {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            const dishId = String(input.host_gid) === '9501' ? mainHigher.id : mainLv25.id;
            return {
                candidates: [{
                    dish_id: dishId,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched2.push(input);
            return { dispatch_id: '950201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }, auto2);
    // 第 1 轮：9501 返回 1054106 进入 2 分钟冷却，顺延偷 9502 成功
    await run2.automation.runRestaurantAutomation(auto2);
    assert.deepEqual(dispatched2, [{ host_gid: '9502', dish_id: mainLv25.id }]);

    // 第 2 轮（冷却期内）：9501 直接跳过不再进场撞墙，直接去偷 9502
    entered2.length = 0;
    dispatched2.length = 0;
    await run2.automation.runRestaurantAutomation(auto2);
    assert.equal(entered2.includes('9501'), false, '满位冷却期内应直接跳过 9501 不再进场');
    assert.deepEqual(dispatched2, [{ host_gid: '9502', dish_id: mainLv25.id }]);

    // 第 3 轮（冷却期过后）：9501 恢复可偷，按高等级优先重新进去偷 9501
    host9501Busy = false;
    const realDateNow = Date.now;
    t.after(() => { Date.now = realDateNow; });
    Date.now = () => realDateNow() + 3 * 60_000;
    entered2.length = 0;
    dispatched2.length = 0;
    await run2.automation.runRestaurantAutomation(auto2);
    assert.equal(entered2.includes('9501'), true, '冷却到期后应自动恢复进入 9501');
    assert.deepEqual(dispatched2, [{ host_gid: '9501', dish_id: mainHigher.id }]);
});

test('core/src/services/restaurant/auto-social.ts 1054108 优先切换其他好友且不报暂未派出；无其他可偷目标时不排短重试；换人成功后原好友自动恢复', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    const mainLv25 = allDishes.find(d => d.type === 'main' && d.level === 25);
    const mainHigher = allDishes.find(d => d.type === 'main' && d.level > 25 && d.level <= 35);
    assert.ok(mainLv25 && mainHigher);

    // 场景 1：A 返回 1054108（上次刚偷过），白名单内另一位好友 B 有可学菜 -> 立即切换 B 并派遣成功，且不记录「暂未派出」日志
    const dispatched1 = [];
    const run1 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9601', name: '刚偷过好友A', level: 50, restaurantLevel: mainHigher.level, cuisineId: 2 },
            { gid: '9602', name: '可偷好友B', level: 50, restaurantLevel: 25, cuisineId: 3 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '9601') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师'), { code: 1054108 });
            }
            return {
                candidates: [{
                    dish_id: mainLv25.id,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }],
            };
        }
        if (method === 'dispatchStudy') {
            dispatched1.push(input);
            return { dispatch_id: '960201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await run1.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9601', '9602'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatched1, [{ host_gid: '9602', dish_id: mainLv25.id }]);
    assert.equal(run1.skips.some(m => m.includes('暂未派出')), false, '成功切换到 B 时不得输出「暂未派出」日志');
    assert.deepEqual(run1.errors, []);

    // 场景 2：lastHost=A，白名单仅 A 有菜且返回 1054108（其余好友 B 无可学菜）->
    //   1) 明确区分 1054108 文案（不与接待位已满合并），提示当前没有其他可偷好友；
    //   2) 不安排 2 分钟/5 分钟短重试（nextRunAt 保持 30 分钟正常周期）；
    //   3) 下一轮 lastHost 仍为 A 时不再反复进场撞 1054108。
    const entered2 = [];
    let lastHost2 = '9701';
    const auto2 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9701', '9702'],
        restaurant_study_limit: 50000,
        restaurant_interval_minutes: 30,
    };
    const run2 = mockRestaurantAutomation(t, () => ({
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9701', name: '上次偷师A', level: 50, restaurantLevel: mainHigher.level, cuisineId: 2 },
            { gid: '9702', name: '无可学好友B', level: 50, restaurantLevel: 25, cuisineId: 3 },
        ],
        recipes: [],
        studyDispatches: [{ dispatchId: '9700', status: 3, hostGid: lastHost2, startMs: 1_999_999_000_000 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }), studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            entered2.push(String(input.host_gid));
            if (String(input.host_gid) === '9701') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师'), { code: 1054108 });
            }
            return { candidates: [] };
        }
        return {};
    }), auto2);

    let now = 2_000_000_000_000;
    t.mock.method(Date, 'now', () => now);
    run2.automation.startRestaurantTimer(null, () => true);
    now = run2.automation.nextRunAt();
    await run2.automation.runRestaurantTick();

    assert.deepEqual(entered2, ['9702', '9701'], '应先检查其他白名单好友 9702，再兜底核查 9701');
    const nextAfter1054108 = run2.automation.nextRunAt();
    assert.ok(nextAfter1054108 >= now + 29 * 60_000, '仅因 1054108 暂未派出时不得安排 2 分钟/5 分钟短重试，应保持 30 分钟正常周期');
    assert.ok(run2.skips.some(m => m.includes('上次刚偷过') && m.includes('没有其他可偷好友') && !m.includes('接待位已满')), '日志应明确说明上次刚偷过且没有其他可偷好友，不与接待位已满合并');

    // 推进 30 分钟进入下一轮，但 lastHost 仍为 9701 -> 不再进场重打 9701
    entered2.length = 0;
    now = nextAfter1054108;
    await run2.automation.runRestaurantTick();
    assert.equal(entered2.includes('9701'), false, 'lastHost 仍为 9701 时，后续轮次不得反复进场撞 1054108');
    assert.ok(run2.automation.nextRunAt() >= now + 29 * 60_000, '依然不得安排短重试');

    // 场景 3：中途在另一好友 C（9703）处成功偷师（lastHost 变为 9703）后，原好友 A（9701）自动恢复可偷资格（不永久拉黑）
    const entered3 = [];
    const dispatched3 = [];
    let currentLastHost = '9701';
    let allow9703 = false;
    const auto3 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9701', '9703'],
        restaurant_study_limit: 50000,
    };
    const run3 = mockRestaurantAutomation(t, () => ({
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9701', name: '原好友A', level: 50, restaurantLevel: mainHigher.level, cuisineId: 2 },
            { gid: '9703', name: '过渡好友C', level: 50, restaurantLevel: 25, cuisineId: 3 },
        ],
        recipes: [],
        studyDispatches: [{ dispatchId: '9710', status: 3, hostGid: currentLastHost, startMs: now - 60_000 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }), studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            entered3.push(String(input.host_gid));
            if (String(input.host_gid) === '9701') {
                if (currentLastHost === '9701') {
                    throw Object.assign(new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师'), { code: 1054108 });
                }
                return {
                    candidates: [{
                        dish_id: mainHigher.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            if (String(input.host_gid) === '9703' && allow9703) {
                return {
                    candidates: [{
                        dish_id: mainLv25.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched3.push(input);
            currentLastHost = String(input.host_gid);
            return { dispatch_id: '970301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto3);

    // 第 1 轮：9703 无菜，9701 返回 1054108 被标记为上次刚偷过
    await run3.automation.runRestaurantAutomation(auto3);
    assert.deepEqual(dispatched3, []);

    // 第 2 轮（过了 6 小时复查窗口，9703 有菜）：派遣 9703 成功，lastHost 切到 9703，同时清除 9701 的 1054108 限制
    allow9703 = true;
    now += 7 * 60 * 60_000;
    entered3.length = 0;
    dispatched3.length = 0;
    await run3.automation.runRestaurantAutomation(auto3);
    assert.deepEqual(dispatched3, [{ host_gid: '9703', dish_id: mainLv25.id }]);
    assert.equal(currentLastHost, '9703');

    // 第 3 轮（冷却结束）：原好友 9701 自动恢复正常候选资格并被成功派遣
    now += 10 * 60_000;
    entered3.length = 0;
    dispatched3.length = 0;
    await run3.automation.runRestaurantAutomation(auto3);
    assert.equal(entered3.includes('9701'), true, '切换其他好友成功后，原好友 9701 必须自动恢复候选资格');
    assert.deepEqual(dispatched3, [{ host_gid: '9701', dish_id: mainHigher.id }]);

    // 场景 4：同时遇到 1054106（接待位已满）与 1054108（上次刚偷过）且无其他可偷好友时，日志分开计数，且仅因 1054106 安排短重试
    const auto4 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9801', '9802'],
        restaurant_study_limit: 50000,
        restaurant_interval_minutes: 30,
    };
    const run4 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9801', name: '满位好友', level: 50, restaurantLevel: 30 },
            { gid: '9802', name: '上次偷师好友', level: 50, restaurantLevel: 30 },
        ],
        recipes: [],
        studyDispatches: [{ dispatchId: '9800', status: 3, hostGid: '9802', startMs: now - 60_000 }],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '9801') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            throw Object.assign(new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师'), { code: 1054108 });
        }
        return {};
    }), auto4);

    run4.automation.startRestaurantTimer(null, () => true);
    now = run4.automation.nextRunAt();
    await run4.automation.runRestaurantTick();
    const retry4 = run4.automation.nextRunAt();
    assert.ok(retry4 >= now + 4 * 60_000 && retry4 <= now + 6 * 60_000, '存在 1054106 临时满位好友时仍应安排 5 分钟补醒重试');
    assert.ok(run4.skips.some(m => m.includes('接待位已满（1 位）') && m.includes('上次刚偷过（1 位）')), '1054106 与 1054108 应分开计数，不再合并为「接待位已满或刚偷过」');
});

test('core/src/services/restaurant/auto-social.ts 极速偷师主菜优先：越过 8 人扫描上限找主菜、同店多菜/跨店已知主菜、好友>机器人>配菜、预算边界、超时续扫与普通模式不回归', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    const mainLv5 = allDishes.find(d => d.type === 'main' && d.level === 5);
    const mainLv25 = allDishes.find(d => d.type === 'main' && d.level === 25);
    const mainLv30 = allDishes.find(d => d.type === 'main' && d.level >= 29 && d.level <= 35);
    const sideHigh = allDishes.find(d => d.type === 'side' && d.level >= 30 && d.level <= 38);
    assert.ok(mainLv5 && mainLv25 && mainLv30 && sideHigh, '目录中应存在测试所需的各等级主菜与高等级配菜');

    // 1. 超过 8 人扫描上限：10 位未扫描好友，第 1 位和第 8 位只有高等级配菜，第 10 位有低等级主菜 -> 极速模式必须越过 8 人上限扫到第 10 位并派发主菜
    const tenFriends = Array.from({ length: 10 }, (_, idx) => ({
        gid: String(9901 + idx),
        name: `极速测试好友${idx + 1}`,
        level: 50,
    }));
    const scanned1 = [];
    const dispatched1 = [];
    const run1 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: tenFriends,
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            scanned1.push(String(input.host_gid));
            if (String(input.host_gid) === '9901' || String(input.host_gid) === '9908') {
                return {
                    candidates: [{
                        dish_id: sideHigh.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            if (String(input.host_gid) === '9910') {
                return {
                    candidates: [{
                        dish_id: mainLv5.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched1.push(input);
            return { dispatch_id: '991001', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await run1.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: tenFriends.map(f => f.gid),
        restaurant_study_limit: 50000,
    });
    assert.equal(scanned1.length, 10, '仅拿到配菜且仍有未扫描好友时不得在第 8 位提前截断');
    assert.deepEqual(dispatched1, [{ host_gid: '9910', dish_id: mainLv5.id }], '必须越过 8 人上限找到并派发第 10 位好友的低等级主菜');

    // 2. 同店多候选（高等级配菜 + 低等级主菜）：极速模式选主菜，普通模式按等级选高等级配菜（普通模式不回归）
    for (const [fast, expectedDishId] of [[true, mainLv5.id], [false, sideHigh.id]]) {
        const dispatched2 = [];
        const run2 = mockRestaurantAutomation(t, {
            exists: true,
            info: { level: 40 },
            friends: [{ gid: '9921', name: '同店主配菜' }],
            recipes: [],
            studyDispatches: [],
            bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
        }, studyRpc((method, input) => {
            if (method === 'studyCandidates') {
                return {
                    candidates: [
                        { dish_id: sideHigh.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                        { dish_id: mainLv5.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                    ],
                };
            }
            if (method === 'dispatchStudy') {
                dispatched2.push(input);
                return { dispatch_id: '992101', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
            }
            return {};
        }));
        await run2.automation.runRestaurantAutomation({
            ...ONLY_STUDY,
            restaurant_auto_study_fast: fast,
            restaurant_friend_gids: ['9921'],
            restaurant_study_limit: 50000,
        });
        assert.deepEqual(dispatched2, [{ host_gid: '9921', dish_id: expectedDishId }], `同店多候选 fast=${fast}`);
    }

    // 3. 跨好友已知可学：预建档 9931（已知高等级配菜）、9932（已知低等级主菜 + 高等级配菜）、9933（已知中等级主菜）
    //    极速模式应把已知主菜按主菜等级降序排在最前（9933 > 9932 > 9931），且不被 9932 的高等级配菜污染 bestLevel
    const visited3 = [];
    const dispatched3 = [];
    const auto3 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9931', '9932', '9933'],
        restaurant_study_limit: 50000,
    };
    const run3 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9931', name: '已知配菜高', level: 50 },
            { gid: '9932', name: '已知低主加高配', level: 50 },
            { gid: '9933', name: '已知中主', level: 50 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited3.push(String(input.host_gid));
            if (String(input.host_gid) === '9931') {
                return { candidates: [{ dish_id: sideHigh.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
            }
            if (String(input.host_gid) === '9932') {
                return {
                    candidates: [
                        { dish_id: sideHigh.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                        { dish_id: mainLv5.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } },
                    ],
                };
            }
            return { candidates: [{ dish_id: mainLv25.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched3.push(input);
            return { dispatch_id: '993301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto3);
    // 第 1 轮完成档案建档并选出 9933(Lv.25 主菜)
    await run3.automation.runRestaurantAutomation(auto3);
    assert.deepEqual(dispatched3, [{ host_gid: '9933', dish_id: mainLv25.id }]);
    // 第 2 轮（均已建档）：应直接优先进入 9933（主菜 Lv.25），绝不被 9932 的高等级配菜排到前面，也不再进场扫 9931/9932
    let now = Date.now() + 10 * 60_000;
    t.mock.method(Date, 'now', () => now);
    visited3.length = 0;
    dispatched3.length = 0;
    await run3.automation.runRestaurantAutomation(auto3);
    assert.deepEqual(visited3, ['9933'], '已知可学主菜好友按主菜等级降序直奔 9933，不被 9932 的高等级配菜污染排序');
    assert.deepEqual(dispatched3, [{ host_gid: '9933', dish_id: mainLv25.id }]);

    // 4. 好友主菜 > 机器人主菜 > 好友配菜：
    //    4a) 好友配菜 + 机器人主菜 -> 选机器人主菜
    const dispatched4a = [];
    const run4a = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9941', name: '普通好友配菜', level: 50 },
            { gid: '9942', name: '机器人主菜', level: 50, avatarUrl: 'gui/texture/common/img_botHead2/spriteFrame' },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            const dishId = String(input.host_gid) === '9941' ? sideHigh.id : mainLv5.id;
            return { candidates: [{ dish_id: dishId, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched4a.push(input);
            return { dispatch_id: '994201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await run4a.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9941', '9942'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatched4a, [{ host_gid: '9942', dish_id: mainLv5.id, host_type: 1 }], '机器人低等级主菜应压过普通好友高等级配菜');

    //    4b) 普通好友低等级主菜 + 机器人高等级主菜 -> 选普通好友主菜
    const dispatched4b = [];
    const run4b = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9943', name: '普通好友低主', level: 50 },
            { gid: '9944', name: '机器人高主', level: 50, avatarUrl: 'gui/texture/common/img_botHead4/spriteFrame' },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            const dishId = String(input.host_gid) === '9943' ? mainLv5.id : mainLv30.id;
            return { candidates: [{ dish_id: dishId, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched4b.push(input);
            return { dispatch_id: '994301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }));
    await run4b.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9943', '9944'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(dispatched4b, [{ host_gid: '9943', dish_id: mainLv5.id }], '普通好友主菜应压过机器人高等级主菜');

    // 5. 预算边界：主菜超出学费上限，配菜在预算内 -> 绝不绕过预算，合法兜底派发配菜
    const dispatched5 = [];
    const run5 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9951', name: '主菜超预算', level: 50 },
            { gid: '9952', name: '配菜在预算内', level: 50 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '9951') {
                return { candidates: [{ dish_id: mainLv25.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 3000 } } }] };
            }
            return { candidates: [{ dish_id: sideHigh.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 800 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched5.push(input);
            return { dispatch_id: '995201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 800 } } };
        }
        return {};
    }));
    await run5.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9951', '9952'],
        restaurant_study_limit: 1000,
    });
    assert.deepEqual(dispatched5, [{ host_gid: '9952', dish_id: sideHigh.id }], '主菜超预算时应严格遵守预算并兜底派发预算内配菜');

    // 6. 单轮超时保护：仍在寻找主菜时（仅拿到配菜且后续还有未扫描好友）单轮剩余时间将尽 -> 不得派发配菜，返回 incomplete 并安排 30 秒续扫
    const dispatched6 = [];
    const scanned6 = [];
    const auto6 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9961', '9962', '9963'],
        restaurant_study_limit: 50000,
        restaurant_max_seconds: 10,
        restaurant_interval_minutes: 30,
    };
    const run6 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9961', name: '先扫到配菜', level: 50 },
            { gid: '9962', name: '尚未扫到的主菜好友', level: 50 },
            { gid: '9963', name: '后续好友', level: 50 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            scanned6.push(String(input.host_gid));
            if (String(input.host_gid) === '9961') {
                // 模拟扫完第 1 位后本轮时间只剩 1 秒（低于 STUDY_SCAN_RESERVE_MS）
                now += 9_000;
                return { candidates: [{ dish_id: sideHigh.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
            }
            return { candidates: [{ dish_id: mainLv5.id, total_proficiency: 0, proficiency_cap: 5, preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } } }] };
        }
        if (method === 'dispatchStudy') {
            dispatched6.push(input);
            return { dispatch_id: '996201', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto6);
    now = 2_100_000_000_000;
    run6.automation.startRestaurantTimer(null, () => true);
    now = run6.automation.nextRunAt();
    await run6.automation.runRestaurantTick();
    assert.deepEqual(scanned6, ['9961']);
    assert.deepEqual(dispatched6, [], '仍在找主菜但本轮时长将尽时，不得把已扫到的配菜当成无主菜提前派发');
    const retry6 = run6.automation.nextRunAt();
    assert.ok(retry6 >= now + 25_000 && retry6 <= now + 35_000, '应安排约 30 秒续扫（STUDY_INCOMPLETE_RETRY_MS），而非干等 30 分钟');
});

test('core/src/services/restaurant/auto-social.ts 遇1054106后继续实查被缓存跳过的好友，找到目标即换人，全部无果才提示稍后重试', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const mainLv5 = Object.entries(catalog.dishes || {})
        .map(([id, dish]) => ({ id: Number(id), ...dish }))
        .find(dish => dish.type === 'main' && dish.level === 5);
    assert.ok(mainLv5);
    const { getSystemDateKey } = require('../dist/utils/utils');
    const seedHostMarks = (dataDir, marks) => {
        fs.writeFileSync(path.join(dataDir, 'restaurant-auto-1.json'), JSON.stringify({
            day: getSystemDateKey(),
            spent: 0,
            vouchers: 0,
            diamonds: 0,
            voucherSpent: 0,
            diamondSpent: 0,
            runs: 0,
            lastRunAt: 0,
            lastMessage: '',
            paused: false,
            pending: [],
            studyHosts: marks,
        }));
    };
    const recentExhausted = (gid, level) => ([gid, {
        status: 'exhausted',
        checkedAt: Date.now(),
        myLevel: 40,
        cuisineId: 1,
        hostRestaurantLevel: level,
        hasLearnableSide: false,
    }]);

    // 场景 1：正常队列只留下 9971，且它返回 1054106；9972/9973 虽被本地 exhausted 缓存跳过，
    // 满位后仍应实查；9973 有主菜时必须立即换人派遣，不能只报“满 1 位，稍后再试”。
    const auto1 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9971', '9972', '9973', '9974'],
        restaurant_study_limit: 50000,
    };
    const visited1 = [];
    const dispatched1 = [];
    const run1 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9971', name: '满位好友', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '9972', name: '缓存无可学', level: 50, restaurantLevel: 35, cuisineId: 3 },
            { gid: '9973', name: '缓存后被补查到的主菜', level: 50, restaurantLevel: 35, cuisineId: 4 },
            { gid: '9974', name: '已锁定好友', level: 50, restaurantLevel: 35, cuisineId: 5 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited1.push(String(input.host_gid));
            if (String(input.host_gid) === '9971') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            if (String(input.host_gid) === '9973') {
                return { candidates: [{
                    dish_id: mainLv5.id,
                    total_proficiency: 0,
                    proficiency_cap: 5,
                    preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                }] };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched1.push(input);
            return { dispatch_id: '997301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto1);
    seedHostMarks(run1.dataDir, Object.fromEntries([
        recentExhausted('9972', 35),
        recentExhausted('9973', 35),
        ['9974', { status: 'locked', checkedAt: Date.now(), myLevel: 40, lastCode: 1054101 }],
    ]));
    await run1.automation.runRestaurantAutomation(auto1);
    assert.deepEqual(visited1, ['9971', '9972', '9973'], '1054106 后必须实查缓存跳过的可恢复好友，并跳过已知未开放好友');
    assert.deepEqual(dispatched1, [{ host_gid: '9973', dish_id: mainLv5.id }], '补查到可偷目标后必须立即换人派遣');
    assert.equal(run1.skips.some(msg => msg.includes('暂未派出')), false, '已经换人成功时不得记录暂未派出');

    // 场景 2：补查完所有可恢复好友仍无目标时，日志明确显示补查数量，不再让人误以为只看了满位那一位。
    const auto2 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9981', '9982', '9983', '9984'],
        restaurant_study_limit: 50000,
    };
    const visited2 = [];
    const run2 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9981', name: '满位好友', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '9982', name: '补查好友一', level: 50, restaurantLevel: 35, cuisineId: 3 },
            { gid: '9983', name: '补查好友二', level: 50, restaurantLevel: 35, cuisineId: 4 },
            { gid: '9984', name: '锁定好友', level: 50, restaurantLevel: 35, cuisineId: 5 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited2.push(String(input.host_gid));
            if (String(input.host_gid) === '9981') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            return { candidates: [] };
        }
        return {};
    }), auto2);
    seedHostMarks(run2.dataDir, Object.fromEntries([
        recentExhausted('9982', 35),
        recentExhausted('9983', 35),
        ['9984', { status: 'locked', checkedAt: Date.now(), myLevel: 40, lastCode: 1054101 }],
    ]));
    await run2.automation.runRestaurantAutomation(auto2);
    assert.deepEqual(visited2, ['9981', '9982', '9983'], '满位后应补查完所有可恢复好友，但不重进未开放好友');
    assert.ok(run2.skips.some(msg => msg.includes('接待位已满（1 位）') && msg.includes('已补查剩余 2 位')), '日志必须明确已经继续补查其余好友');

    // 场景 3：没有临时满位/刚偷过时，不启动恢复补查，保留原缓存短路行为。
    const visited3 = [];
    const run3 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '9991', name: '正常无菜', level: 50, restaurantLevel: 35, cuisineId: 2 },
            { gid: '9992', name: '缓存跳过', level: 50, restaurantLevel: 35, cuisineId: 3 },
        ],
        recipes: [],
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') visited3.push(String(input.host_gid));
        return { candidates: [] };
    }));
    seedHostMarks(run3.dataDir, Object.fromEntries([recentExhausted('9992', 35)]));
    await run3.automation.runRestaurantAutomation({
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['9991', '9992'],
        restaurant_study_limit: 50000,
    });
    assert.deepEqual(visited3, ['9991'], '没有临时阻塞时不应每轮重扫全部缓存状态');
});

test('core/src/services/restaurant/friend-roster.ts 按 global_scene_id=3 同步餐厅好友与机器人（小汤/小饭）并过滤未开餐厅条目', async (t) => {
    const rosterId = require.resolve('../dist/services/restaurant/friend-roster');
    const gidManagerId = require.resolve('../dist/services/friend/gid-manager');
    const networkId = require.resolve('../dist/utils/network');
    const configId = require.resolve('../dist/config/config');
    const storeId = require.resolve('../dist/models/store');
    const saved = new Map([rosterId, gidManagerId, networkId, configId, storeId].map(id => [id, require.cache[id]]));
    t.after(() => {
        for (const [id, entry] of saved.entries()) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });
    const fakeSocket = { id: 'scene3-ws' };
    const requestedScenes = [];
    require.cache[configId] = { id: configId, filename: configId, loaded: true, exports: { CONFIG: { platform: 'wx' } } };
    require.cache[storeId] = { id: storeId, filename: storeId, loaded: true, exports: { getKnownFriendGids: () => [], getFriendsListCacheTtlSec: () => 300 } };
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: {
            getWs: () => fakeSocket,
            getUserState: () => ({ gid: '100001', globalSceneId: 3 }),
        },
    };
    require.cache[gidManagerId] = {
        id: gidManagerId,
        filename: gidManagerId,
        loaded: true,
        exports: {
            QQ_FRIEND_LIST_BATCH_SIZE: 35,
            extractReplyFriends: reply => reply?.game_friends || [],
            fetchFriendsByGids: async () => [],
            fetchAllFriendsForScene: async (sceneId) => {
                requestedScenes.push(sceneId);
                return {
                    game_friends: [
                        // 自己：无 restaurant 字段且 gid 等于 selfGid，应过滤
                        { gid: 100001, name: '自己', level: 59 },
                        // 真实好友：带实时餐厅等级与菜系及可打扫状态
                        {
                            gid: 1035529339,
                            name: '阿伟',
                            avatar_url: 'https://example.invalid/awei',
                            restaurant: {
                                brief: { name: '新和联社', level: 41, cuisine_id: 3 },
                                status: { trash_count: 3, can_study: false },
                                interact: { can_clean_trash: true },
                            },
                        },
                        // 餐厅机器人小汤：host_type=1，带可偷师状态，不可打扫
                        {
                            gid: 29309,
                            name: '小汤',
                            avatar_url: 'gui/texture/common/img_botHead2/spriteFrame',
                            level: 38,
                            host_type: 1,
                            restaurant: {
                                brief: { name: '小汤', level: 38, cuisine_id: 2 },
                                status: { trash_count: 1, can_study: true },
                            },
                        },
                        // 无餐厅记录的普通好友，应过滤
                        { gid: 1065253214, name: '未开餐厅好友', level: 40 },
                    ],
                };
            },
        },
    };
    delete require.cache[rosterId];
    const roster = require(rosterId);
    roster.clearRestaurantFriendRosterCache();

    const list = await roster.getRestaurantFriendRoster();
    assert.deepEqual(requestedScenes, [3], '餐厅好友列表必须按 global_scene_id=3 拉取');
    assert.equal(list.length, 2, '应过滤自己与未开餐厅好友，仅保留餐厅好友与餐厅机器人');
    assert.deepEqual(list.map(f => f.gid), ['1035529339', '29309'], '应保持服务端返回的默认顺序，不按瞬态事件重排');
    const awei = list.find(f => f.gid === '1035529339');
    const xiaotang = list.find(f => f.gid === '29309');
    assert.deepEqual(
        { level: awei.level, restaurantLevel: awei.restaurantLevel, cuisineId: awei.cuisineId, hostType: awei.hostType, trashCount: awei.trashCount, canStudy: awei.canStudy, canCleanTrash: awei.canCleanTrash },
        { level: 41, restaurantLevel: 41, cuisineId: 3, hostType: 0, trashCount: 3, canStudy: false, canCleanTrash: true },
    );
    assert.deepEqual(
        { name: xiaotang.name, restaurantLevel: xiaotang.restaurantLevel, cuisineId: xiaotang.cuisineId, hostType: xiaotang.hostType, trashCount: xiaotang.trashCount, canStudy: xiaotang.canStudy, canCleanTrash: xiaotang.canCleanTrash },
        { name: '小汤', restaurantLevel: 38, cuisineId: 2, hostType: 1, trashCount: 1, canStudy: true, canCleanTrash: false },
    );
    assert.equal(roster.getCachedRestaurantFriends().some(f => f.gid === '29309' && f.hostType === 1), true);
});

test('core/src/services/restaurant/friend-roster.ts QQ 场景不再调用 GetAll(global_scene_id=3) 避免 1000020', async (t) => {
    const rosterId = require.resolve('../dist/services/restaurant/friend-roster');
    const gidManagerId = require.resolve('../dist/services/friend/gid-manager');
    const networkId = require.resolve('../dist/utils/network');
    const configId = require.resolve('../dist/config/config');
    const storeId = require.resolve('../dist/models/store');
    const saved = new Map([rosterId, gidManagerId, networkId, configId, storeId].map(id => [id, require.cache[id]]));
    t.after(() => {
        for (const [id, entry] of saved.entries()) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });
    const fakeSocket = { id: 'scene3-ws-qq' };
    const batchCalls = [];
    let getAllCalls = 0;
    require.cache[configId] = { id: configId, filename: configId, loaded: true, exports: { CONFIG: { platform: 'qq' } } };
    require.cache[storeId] = {
        id: storeId,
        filename: storeId,
        loaded: true,
        exports: {
            getKnownFriendGids: () => [1035529339, 29309],
            getFriendsListCacheTtlSec: () => 300,
        },
    };
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: {
            getWs: () => fakeSocket,
            getUserState: () => ({ gid: '100001', globalSceneId: 3 }),
        },
    };
    require.cache[gidManagerId] = {
        id: gidManagerId,
        filename: gidManagerId,
        loaded: true,
        exports: {
            QQ_FRIEND_LIST_BATCH_SIZE: 35,
            extractReplyFriends: reply => reply?.game_friends || [],
            fetchFriendsByGids: async (gids, sceneId) => {
                batchCalls.push({ gids: [...gids], sceneId });
                return gids.map(gid => gid === 29309
                    ? {
                        gid: 29309,
                        name: '小汤',
                        avatar_url: 'gui/texture/common/img_botHead2/spriteFrame',
                        level: 38,
                        host_type: 1,
                        restaurant: { brief: { name: '小汤', level: 38, cuisine_id: 2 }, status: { trash_count: 1, can_study: true } },
                    }
                    : {
                        gid,
                        name: '阿伟',
                        level: 41,
                        restaurant: { brief: { name: '新和联社', level: 41, cuisine_id: 3 } },
                    });
            },
            fetchAllFriendsForScene: async () => {
                getAllCalls += 1;
                throw new Error('QQ 餐厅场景不应调用 GetAll');
            },
        },
    };
    delete require.cache[rosterId];
    const roster = require(rosterId);
    roster.clearRestaurantFriendRosterCache();

    const list = await roster.getRestaurantFriendRoster();
    assert.equal(getAllCalls, 0, 'QQ 餐厅好友列表不能发出会返回 1000020 的 GetAll(scene=3)');
    assert.deepEqual(batchCalls, [{ gids: [1035529339, 29309], sceneId: 3 }]);
    assert.deepEqual(list.map(f => f.gid), ['1035529339', '29309']);
    assert.equal(list.find(f => f.gid === '29309').hostType, 1);
});

test('core/src/services/restaurant/auto-social.ts 极速偷师遇满位后突破预筛继续向后扫描所有剩余好友（含配菜/旧缓存低等级）并支持跨轮不重复续扫', async (t) => {
    const catalog = require('../dist/services/restaurant/catalog');
    const allDishes = Object.entries(catalog.dishes || {}).map(([id, d]) => ({ id: Number(id), ...d }));
    const sideLv20 = allDishes.find(d => d.type === 'side' && d.level === 20);
    const mainLv7 = allDishes.find(d => d.type === 'main' && d.level === 7 && d.cuisineId === 2);
    assert.ok(sideLv20 && mainLv7);

    // 场景 1：1001（鲁菜 Lv.38）满位，1002（鲁菜 Lv.38）exhausted 无菜；
    // 1003（川菜，我已学完川菜全部主菜，被 buildFastStudyWhitelist 筛掉）身上有可偷配菜 ->
    // 遇满位后必须继续向后扫到预筛外好友 1003 并立刻派遣，而不是补查完 1002 就提示稍后再试。
    const masteredChuanMain = allDishes
        .filter(d => d.type === 'main' && d.cuisineId === 1 && d.level <= 36)
        .map(d => ({ recipeId: d.id, notMastered: false, mastered: true, levelLocked: false }));
    const visited1 = [];
    const dispatched1 = [];
    const auto1 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: [],
        restaurant_study_limit: 50000,
    };
    const run1 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 36 },
        friends: [
            { gid: '9101', name: '鲁菜满位', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '9102', name: '鲁菜无可学', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '9103', name: '川菜预筛外有配菜', level: 50, restaurantLevel: 34, cuisineId: 1 },
            { gid: '9104', name: '永久锁定NPC', level: 50, restaurantLevel: 34, cuisineId: 1 },
        ],
        recipes: masteredChuanMain,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited1.push(String(input.host_gid));
            if (String(input.host_gid) === '9101') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            if (String(input.host_gid) === '9103') {
                return {
                    candidates: [{
                        dish_id: sideLv20.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched1.push(input);
            return { dispatch_id: '910301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto1);
    const fs = require('node:fs');
    const path = require('node:path');
    fs.writeFileSync(path.join(run1.dataDir, 'restaurant-auto-1.json'), JSON.stringify({
        day: require('../dist/utils/utils').getSystemDateKey(),
        spent: 0, vouchers: 0, diamonds: 0, runs: 0, lastRunAt: 0, lastMessage: '', paused: false, pending: [],
        studyHosts: {
            '9102': { status: 'exhausted', checkedAt: Date.now() - 10 * 60_000, myLevel: 36, cuisineId: 2, hostRestaurantLevel: 38, hasLearnableSide: false },
            '9104': { status: 'locked', checkedAt: Date.now(), myLevel: 36, lastCode: 1000020 },
        },
    }));
    await run1.automation.runRestaurantAutomation(auto1);
    assert.deepEqual(visited1, ['9101', '9102', '9103'], '满位后应越过预筛名单继续往后扫 9103，同时跳过永久锁定 9104');
    assert.deepEqual(dispatched1, [{ host_gid: '9103', dish_id: sideLv20.id }], '补查到预筛外好友可偷菜品后应立即派遣');

    // 场景 2：跨轮续扫不重复打前面刚查过的高等级好友（9202 刚在 30 秒前查过且等级 40 > 9203 等级 20 -> 应先查未查过的 9203 并立刻派遣）
    const visited2 = [];
    const dispatched2 = [];
    const auto2 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: [],
        restaurant_study_limit: 50000,
    };
    const run2 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 36 },
        friends: [
            { gid: '9201', name: '满位冷却中', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '9202', name: '刚查过的高等级好友', level: 50, restaurantLevel: 40, cuisineId: 1 },
            { gid: '9203', name: '较久未查的低等级好友', level: 50, restaurantLevel: 20, cuisineId: 1 },
        ],
        recipes: masteredChuanMain,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            visited2.push(String(input.host_gid));
            if (String(input.host_gid) === '9203') {
                return {
                    candidates: [{
                        dish_id: sideLv20.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched2.push(input);
            return { dispatch_id: '920301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto2);
    const now = Date.now();
    fs.writeFileSync(path.join(run2.dataDir, 'restaurant-auto-1.json'), JSON.stringify({
        day: require('../dist/utils/utils').getSystemDateKey(),
        spent: 0, vouchers: 0, diamonds: 0, runs: 0, lastRunAt: 0, lastMessage: '', paused: false, pending: [],
        studyHosts: {
            '9201': { status: 'busy', checkedAt: now - 30_000, myLevel: 36, cuisineId: 2, hostRestaurantLevel: 38, lastCode: 1054106, busyUntil: now + 90_000 },
            '9202': { status: 'exhausted', checkedAt: now - 30_000, myLevel: 36, cuisineId: 1, hostRestaurantLevel: 40, hasLearnableSide: true },
            '9203': { status: 'exhausted', checkedAt: now - 30 * 60_000, myLevel: 36, cuisineId: 1, hostRestaurantLevel: 20, hasLearnableSide: true },
        },
    }));
    await run2.automation.runRestaurantAutomation(auto2);
    assert.deepEqual(visited2, ['9203'], '跨轮续扫应把刚查过的 9202 后置，优先检查尚未复查的 9203');
    assert.deepEqual(dispatched2, [{ host_gid: '9203', dish_id: sideLv20.id }]);

    // 场景 3：场景 3 同步进来的餐厅机器人「小汤」（hostType=1, cuisineId=2）在普通好友满位后直接被极速偷师派遣并带 host_type=1
    const dispatched3 = [];
    const auto3 = {
        ...ONLY_STUDY,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: [],
        restaurant_study_limit: 50000,
    };
    const run3 = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 36 },
        friends: [
            { gid: '9301', name: '鲁菜普通好友满位', level: 50, restaurantLevel: 38, cuisineId: 2 },
            { gid: '29309', name: '小汤', level: 38, restaurantLevel: 38, cuisineId: 2, hostType: 1, avatarUrl: 'gui/texture/common/img_botHead2/spriteFrame' },
        ],
        recipes: masteredChuanMain,
        studyDispatches: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, studyRpc((method, input) => {
        if (method === 'studyCandidates') {
            if (String(input.host_gid) === '9301') {
                throw Object.assign(new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满'), { code: 1054106 });
            }
            if (String(input.host_gid) === '29309' && Number(input.host_type) === 1) {
                return {
                    candidates: [{
                        dish_id: mainLv7.id,
                        total_proficiency: 0,
                        proficiency_cap: 5,
                        preview: { plan_study_sec: 1200, expected_proficiency: 5, max_tuition: { id: 1034, count: 600 } },
                    }],
                };
            }
            return { candidates: [] };
        }
        if (method === 'dispatchStudy') {
            dispatched3.push(input);
            return { dispatch_id: '2930901', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
        }
        return {};
    }), auto3);
    await run3.automation.runRestaurantAutomation(auto3);
    assert.deepEqual(dispatched3, [{ host_gid: '29309', dish_id: mainLv7.id, host_type: 1 }], '普通好友满位后应立刻切换并带 host_type=1 派遣小汤');
});

test('core/src/services/restaurant-automation.ts 按空岗雇佣员工暂未雇佣时统一发出 result=skipped', async (t) => {
    const run = mockRestaurantAutomation(t, {
        exists: true,
        info: { level: 30 },
        staff: {
            capacity: 7,
            employed: [
                { staffId: 1, role: 1 },
                { staffId: 2, role: 2 },
                { staffId: 3, role: 3 },
                { staffId: 4, role: 4 },
            ],
            candidates: [
                { staffId: 99, name: '高薪候选', role: 1, wage: 99999, durationSec: 3600 },
            ],
        },
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    });
    await run.automation.runRestaurantAutomation({
        restaurant_auto_enabled: true,
        restaurant_auto_hire: true,
        restaurant_hire_limit: 100,
        restaurant_auto_mall_free: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_auto_mall_opening_share: false,
    });
    assert.ok(run.skips.some(m => m.includes('按空岗雇佣员工') && m.includes('暂未雇佣')), '暂未雇佣应以 result=skipped 写入日志');
});
