const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// 覆盖 Issue #224 (state.ts 未解锁子功能静音与 TTL 锁缓存)、
// Issue #225 (restaurant-automation.ts 同轮送花后扣减库存与 1000019 软处理)、
// Issue #223 (auto-social.ts 好友访问串行节流与最小补醒间隔)。

function mockStateTransport(t, rpcImpl) {
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const rosterId = require.resolve('../dist/services/restaurant/friend-roster');
    const saved = new Map([transportId, stateId, rosterId].map(id => [id, require.cache[id]]));
    t.after(() => {
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });
    require.cache[rosterId] = {
        id: rosterId,
        filename: rosterId,
        loaded: true,
        exports: {
            getRestaurantFriendRoster: async () => [],
            getCachedRestaurantFriends: () => [],
        },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async run => run(),
            rpc: rpcImpl,
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
    };
    delete require.cache[stateId];
    return require(stateId);
}

test('Issue #224: 未解锁子功能 1054347/1054428 不刷 restaurant_read_failed 告警，TTL 内跳过重复 RPC，到期后可自动恢复', async (t) => {
    const utils = require('../dist/utils/utils');
    const warnings = [];
    utils.setLogHook((tag, msg, isWarn, meta) => {
        if (isWarn || meta?.event === 'restaurant_read_failed') warnings.push({ msg, meta });
    });
    t.after(() => utils.setLogHook(null));

    let unlocked = false;
    const rpcCalls = [];
    const expectedCodesSeen = new Map();
    const state = mockStateTransport(t, async (route, input, writing, options) => {
        rpcCalls.push(route);
        if (options?.expectedErrorCodes) expectedCodesSeen.set(route, [...options.expectedErrorCodes]);
        if (route === 'get') return { restaurant: { profile: { name: '小馆', level: 2 } } };
        if (['employOverview', 'candidates', 'records'].includes(route)) {
            if (!unlocked) {
                throw Object.assign(new Error(`${route} 错误: code=1054347 员工功能未解锁`), { code: 1054347 });
            }
            if (route === 'candidates') return { candidates: [{ candidate_id: 1, name: '店员甲', state: 1 }] };
            return {};
        }
        if (['buildInventory', 'furnitureLimits', 'decorRewards'].includes(route)) {
            if (!unlocked) {
                throw Object.assign(new Error(`${route} 错误: code=1054428 装修功能未解锁`), { code: 1054428 });
            }
            if (route === 'buildInventory') return { furnitures: [], furniture_goods: [], skin_ids: [], skin_goods: [] };
            return {};
        }
        return {};
    });

    state.resetRestaurantOptionalLocks();
    let now = 1_800_000_000_000;
    t.mock.method(Date, 'now', () => now);

    // 第 1 次读取：触发未解锁错误码，应零告警、返回 locked=true 且 error=''，且透传 expectedErrorCodes
    const work1 = await state.readSnapshot('work');
    const decor1 = await state.readSnapshot('decor');
    assert.equal(work1.candidateLocked, true);
    assert.equal(work1.candidateError, '');
    assert.equal(decor1.buildLocked, true);
    assert.equal(decor1.buildError, '');
    assert.equal(warnings.length, 0, '1054347/1054428 不应触发 restaurant_read_failed 告警');
    for (const route of ['employOverview', 'candidates', 'records', 'buildInventory', 'furnitureLimits', 'decorRewards']) {
        assert.deepEqual(expectedCodesSeen.get(route), [1054347, 1054428], `${route} 必须透传 expectedErrorCodes`);
    }

    // 第 2 次读取（TTL 内）：不应再对已锁定路由发起任何 RPC
    rpcCalls.length = 0;
    now += 5 * 60 * 1000;
    const work2 = await state.readSnapshot('work');
    const decor2 = await state.readSnapshot('decor');
    assert.equal(work2.candidateLocked, true);
    assert.equal(work2.candidateError, '');
    assert.equal(decor2.buildLocked, true);
    assert.equal(decor2.buildError, '');
    for (const route of ['employOverview', 'candidates', 'records', 'buildInventory', 'furnitureLimits', 'decorRewards']) {
        assert.equal(rpcCalls.includes(route), false, `TTL 内不应重复请求 ${route}`);
    }
    assert.equal(warnings.length, 0);

    // TTL 到期后且功能已解锁：应重新探测、成功返回并清除锁
    unlocked = true;
    rpcCalls.length = 0;
    now += state.RESTAURANT_OPTIONAL_LOCK_TTL_MS + 1000;
    const work3 = await state.readSnapshot('work');
    const decor3 = await state.readSnapshot('decor');
    assert.equal(work3.candidateLocked, false);
    assert.equal(work3.candidateError, '');
    assert.equal(decor3.buildLocked, false);
    assert.equal(decor3.buildError, '');
    assert.equal(rpcCalls.includes('candidates'), true, 'TTL 到期后应重新探测 candidates');
    assert.equal(rpcCalls.includes('buildInventory'), true, 'TTL 到期后应重新探测 buildInventory');
    assert.equal(warnings.length, 0);
});

test('Issue #224: 非未解锁的普通读取失败仍按原逻辑记录 restaurant_read_failed 告警并填充 error', async (t) => {
    const utils = require('../dist/utils/utils');
    const warnings = [];
    utils.setLogHook((tag, msg, isWarn, meta) => {
        if (meta?.event === 'restaurant_read_failed') warnings.push({ msg, meta });
    });
    t.after(() => utils.setLogHook(null));

    const state = mockStateTransport(t, async (route) => {
        if (route === 'get') return { restaurant: { profile: { name: '小馆', level: 10 } } };
        if (route === 'candidates') throw Object.assign(new Error('candidates 错误: code=1099999 系统繁忙'), { code: 1099999 });
        if (route === 'buildInventory') throw new Error('网络抖动');
        return {};
    });
    state.resetRestaurantOptionalLocks();

    const work = await state.readSnapshot('work');
    const decor = await state.readSnapshot('decor');
    assert.equal(work.candidateLocked, false);
    assert.match(work.candidateError, /1099999/);
    assert.equal(decor.buildLocked, false);
    assert.match(decor.buildError, /网络抖动/);
    assert.equal(warnings.length, 2);
});

function mockDecorAutomation(t, snapshot, operateImpl, fetchWeeklyIntimacyImpl) {
    const networkId = require.resolve('../dist/utils/network');
    const serviceId = require.resolve('../dist/services/restaurant');
    const closeFriendId = require.resolve('../dist/services/close-friend');
    const automationId = require.resolve('../dist/services/restaurant-automation');
    const ids = [networkId, serviceId, closeFriendId, automationId];
    const saved = new Map(ids.map(id => [id, require.cache[id]]));
    const utils = require('../dist/utils/utils');
    const errors = [];
    const skips = [];
    utils.setLogHook((tag, msg, isWarn, meta) => {
        if (meta?.result === 'error') errors.push({ msg, meta });
        if (meta?.result === 'skipped') skips.push({ msg, meta });
    });
    t.after(() => {
        utils.setLogHook(null);
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });

    const socket = { connected: true };
    const operations = [];
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: {
            getWs: () => socket,
            getUserState: () => ({ gid: '1', level: 30 }),
            networkEvents: new (require('node:events').EventEmitter)(),
        },
    };
    require.cache[closeFriendId] = {
        id: closeFriendId,
        filename: closeFriendId,
        loaded: true,
        exports: {
            fetchWeeklyIntimacy: fetchWeeklyIntimacyImpl || (async () => ({ remaining: 100, limit: 500 })),
        },
    };
    require.cache[serviceId] = {
        id: serviceId,
        filename: serviceId,
        loaded: true,
        exports: {
            isRestaurantUnlocked: () => true,
            inRestaurantScene: async run => run(),
            getRestaurantState: async () => structuredClone(snapshot),
            operateRestaurant: async (action, input) => {
                operations.push([action, input]);
                return operateImpl ? operateImpl(action, input) : { completed: 1 };
            },
        },
    };
    delete require.cache[automationId];
    return { automation: require(automationId), operations, errors, skips };
}

test('Issue #225: 同轮先自动摆放再送好友装饰时扣减已摆放数量，数量为 1 仅自家摆放不再送花，数量为 2 时先摆 1 个再送剩余 1 个', async (t) => {
    const baseAuto = {
        restaurant_auto_enabled: true,
        restaurant_auto_gift_decor: true,
        restaurant_auto_use_decor: true,
        restaurant_decor_gift_gids: ['1284555326'],
        restaurant_auto_mall_free: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_auto_mall_opening_share: false,
    };

    // 场景 A：库存仅 1 个大麦，同轮先自家摆放后剩余 0，不再发起送好友 useItem，零报错
    const snap1 = {
        exists: true,
        bag: {
            bagType: 3,
            allItems: [{ itemId: 6021, name: '大麦', uid: 'u1', canUse: true, locked: false, count: 1, realCount: 1 }],
        },
    };
    const run1 = mockDecorAutomation(t, snap1);
    const res1 = await run1.automation.runRestaurantAutomation(baseAuto);
    assert.equal(res1.ok, true);
    assert.equal(run1.operations.length, 1, '库存为 1 且已自家摆放时，本轮不应再发起送好友');
    assert.equal(run1.operations[0][0], 'useItem');
    assert.equal(run1.operations[0][1].hostGid, undefined);
    assert.deepEqual(run1.errors, []);

    // 场景 B：库存 2 个大麦，先自家摆放 1 个 -> 剩余 1 个由送好友步骤消耗
    const snap2 = {
        exists: true,
        bag: {
            bagType: 3,
            allItems: [{ itemId: 6021, name: '大麦', uid: 'u2', canUse: true, locked: false, count: 2, realCount: 2 }],
        },
    };
    const run2 = mockDecorAutomation(t, snap2);
    const res2 = await run2.automation.runRestaurantAutomation(baseAuto);
    assert.equal(res2.ok, true);
    assert.equal(run2.operations.length, 2, '先摆 1 个后应把剩余 1 个送给好友');
    assert.equal(run2.operations[0][1].hostGid, undefined);
    assert.equal(run2.operations[1][1].hostGid, '1284555326');
    assert.deepEqual(run2.errors, []);
});

test('Issue #225: autoUseDecorItems 与 autoGiftDecorToFriends 支持多堆叠扣减、向后兼容及 1000019 道具不足静默跳过', async (t) => {
    const multiStackSnap = {
        exists: true,
        bag: {
            bagType: 3,
            allItems: [
                { itemId: 6021, name: '大麦', uid: 's1', canUse: true, locked: false, count: 1, realCount: 1 },
                { itemId: 6021, name: '大麦', uid: 's2', canUse: true, locked: false, count: 1, realCount: 1 },
            ],
        },
    };
    const runMulti = mockDecorAutomation(t, multiStackSnap);
    const outMulti = await runMulti.automation.autoUseDecorItems(multiStackSnap, { 6021: 1 });
    assert.equal(outMulti.changed, true);
    assert.deepEqual(outMulti.consumedByItemId, { 6021: 1 });
    assert.deepEqual(runMulti.operations, [['useItem', { itemId: 6021, count: 1, uid: 's2' }]], '扣减 1 个只消耗第一堆，第二堆仍正常使用');

    // autoGiftDecorToFriends 多堆叠扣减（第 4 参数与 3 参数兼容）
    const giftAuto = { restaurant_decor_gift_gids: ['1284555326'] };
    const runGiftMulti = mockDecorAutomation(t, multiStackSnap);
    const outGiftMulti = await runGiftMulti.automation.autoGiftDecorToFriends(multiStackSnap, giftAuto, {}, { 6021: 1 });
    assert.equal(outGiftMulti.changed, true);
    assert.deepEqual(outGiftMulti.consumedByItemId, { 6021: 1 });
    assert.deepEqual(runGiftMulti.operations, [['useItem', { itemId: 6021, count: 1, uid: 's2', hostGid: '1284555326' }]]);

    const runGiftCompat = mockDecorAutomation(t, multiStackSnap);
    const outGiftCompat = await runGiftCompat.automation.autoGiftDecorToFriends(multiStackSnap, giftAuto, {});
    assert.equal(outGiftCompat.changed, true);
    assert.equal(runGiftCompat.operations.length, 2);

    // 单参数向后兼容
    const runCompat = mockDecorAutomation(t, multiStackSnap);
    const outCompat = await runCompat.automation.autoUseDecorItems(multiStackSnap);
    assert.equal(outCompat.changed, true);
    assert.deepEqual(outCompat.consumedByItemId, { 6021: 2 });
    assert.equal(runCompat.operations.length, 2);

    // 1000019 道具不足兜底：记为 skipped，不记 error
    const run1000019 = mockDecorAutomation(t, multiStackSnap, async () => {
        throw Object.assign(new Error('gamepb.itempb.ItemService.Use 错误: code=1000019 道具数量不足'), { code: 1000019 });
    });
    const out1000019 = await run1000019.automation.autoUseDecorItems(multiStackSnap);
    assert.equal(out1000019.changed, false);
    assert.deepEqual(out1000019.consumedByItemId, {});
    assert.deepEqual(run1000019.errors, [], '1000019 不应触发错误日志');
    assert.ok(run1000019.skips.some(s => s.meta?.event === 'restaurant_auto_use_decor' && s.msg.includes('1000019')));
});

test('Issue #223: runStudy 与 runFriendPatrol 的好友访问受串行节流保护，保持 enter->query->leave 顺序与调度结果', async (t) => {
    const savedRpcPace = process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
    const savedHostPace = process.env.RESTAURANT_VISIT_HOST_GAP_MS;
    process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = '60';
    process.env.RESTAURANT_VISIT_HOST_GAP_MS = '80';

    const networkId = require.resolve('../dist/utils/network');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const socialId = require.resolve('../dist/services/restaurant/auto-social');
    const saved = new Map([networkId, transportId, socialId].map(id => [id, require.cache[id]]));
    t.after(() => {
        if (savedRpcPace === undefined) delete process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
        else process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = savedRpcPace;
        if (savedHostPace === undefined) delete process.env.RESTAURANT_VISIT_HOST_GAP_MS;
        else process.env.RESTAURANT_VISIT_HOST_GAP_MS = savedHostPace;
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });

    const socket = { connected: true };
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: {
            getWs: () => socket,
            getUserState: () => ({ gid: '1', level: 40 }),
        },
    };

    const events = [];
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async run => run(),
            rpc: async (method, input) => {
                events.push({ method, gid: String(input?.host_gid || ''), ts: Date.now() });
                if (method === 'enterFriend') return { global_scene_id: 3 };
                if (method === 'leaveFriend') return { ok: true };
                if (method === 'visitorView') return { restaurant: { brief: { level: 30, cuisine_id: 1 }, social: {} } };
                if (method === 'studyCandidates') {
                    if (String(input.host_gid) === '3003') {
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
                    return { dispatch_id: '300301', preview: { plan_study_sec: 1200, max_tuition: { id: 1034, count: 600 } } };
                }
                return {};
            },
        },
    };

    delete require.cache[socialId];
    const social = require(socialId);
    social.resetVisitPacer();

    const studyHosts = {};
    const guard = {
        availableCoins: async () => 50000,
        getStudyHosts: () => studyHosts,
        saveStudyHost: (gid, mark) => { studyHosts[gid] = mark; },
        perform: async (_quote, fn) => fn(),
    };
    const snapshot = {
        exists: true,
        info: { level: 40 },
        friends: [
            { gid: '3001', name: '甲' },
            { gid: '3002', name: '乙' },
            { gid: '3003', name: '丙' },
        ],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    };
    const studyRes = await social.runStudy(snapshot, {
        restaurant_auto_study: true,
        restaurant_auto_study_fast: false,
        restaurant_friend_gids: ['3001', '3002', '3003'],
        restaurant_study_limit: 5000,
    }, guard);

    assert.equal(studyRes.changed, true);
    assert.deepEqual(events.map(e => `${e.method}:${e.gid}`), [
        'enterFriend:3001', 'studyCandidates:3001', 'leaveFriend:3001',
        'enterFriend:3002', 'studyCandidates:3002', 'leaveFriend:3002',
        'enterFriend:3003', 'studyCandidates:3003', 'dispatchStudy:3003', 'leaveFriend:3003',
    ], '必须严格保持 enter -> query -> (dispatch) -> leave 顺序');

    for (let i = 1; i < events.length; i++) {
        const delta = events[i].ts - events[i - 1].ts;
        assert.ok(delta >= 45, `相邻 RPC 间隔应 >= 45ms（配置 60ms），实际 ${delta}ms (${events[i - 1].method} -> ${events[i].method})`);
        if (events[i - 1].method === 'leaveFriend' && events[i].method === 'enterFriend') {
            assert.ok(delta >= 65, `跨好友访问间隔应 >= 65ms（配置 80ms），实际 ${delta}ms`);
        }
    }

    // 验证 runFriendPatrol 同样受串行节流保护
    events.length = 0;
    social.resetVisitPacer();
    const patrolRes = await social.runFriendPatrol(snapshot, {
        restaurant_auto_patrol: true,
        restaurant_friend_gids: ['3001', '3002'],
    }, guard);
    assert.equal(patrolRes.changed, true);
    assert.deepEqual(events.map(e => `${e.method}:${e.gid}`), [
        'enterFriend:3001', 'visitorView:3001', 'leaveFriend:3001',
        'enterFriend:3002', 'visitorView:3002', 'leaveFriend:3002',
    ]);
    for (let i = 1; i < events.length; i++) {
        const delta = events[i].ts - events[i - 1].ts;
        assert.ok(delta >= 45, `巡查相邻 RPC 间隔应 >= 45ms，实际 ${delta}ms`);
    }
});

test('Issue #223: 仅扫描未派出返回 retryAfterMs 时至少满足最小补醒间隔 (>=25s)', async (t) => {
    const savedRpcPace = process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
    const savedHostPace = process.env.RESTAURANT_VISIT_HOST_GAP_MS;
    process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = '0';
    process.env.RESTAURANT_VISIT_HOST_GAP_MS = '0';

    const networkId = require.resolve('../dist/utils/network');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const socialId = require.resolve('../dist/services/restaurant/auto-social');
    const saved = new Map([networkId, transportId, socialId].map(id => [id, require.cache[id]]));
    t.after(() => {
        if (savedRpcPace === undefined) delete process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS;
        else process.env.RESTAURANT_VISIT_RPC_INTERVAL_MS = savedRpcPace;
        if (savedHostPace === undefined) delete process.env.RESTAURANT_VISIT_HOST_GAP_MS;
        else process.env.RESTAURANT_VISIT_HOST_GAP_MS = savedHostPace;
        for (const [id, entry] of saved) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });

    const socket = { connected: true };
    require.cache[networkId] = {
        id: networkId,
        filename: networkId,
        loaded: true,
        exports: { getWs: () => socket, getUserState: () => ({ gid: '1', level: 40 }) },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: { inScene: async run => run(), rpc: async () => ({}) },
    };
    delete require.cache[socialId];
    const social = require(socialId);

    const now = Date.now();
    const studyHosts = {
        '4001': { status: 'busy', checkedAt: now - 115_000, myLevel: 40, lastCode: 1054106, busyUntil: now + 5_000 },
    };
    const res = await social.runStudy({
        exists: true,
        info: { level: 40 },
        friends: [{ gid: '4001', name: '即将解除满位' }],
        recipes: [],
        studyDispatches: [],
        tasks: [],
        bag: { bagType: 3, allItems: [{ itemId: 1034, count: 50000, realCount: 50000 }] },
    }, {
        restaurant_auto_study: true,
        restaurant_auto_study_fast: true,
        restaurant_friend_gids: ['4001'],
        restaurant_study_limit: 5000,
    }, {
        availableCoins: async () => 50000,
        getStudyHosts: () => studyHosts,
        saveStudyHost: (gid, mark) => { studyHosts[gid] = mark; },
    });
    assert.equal(res.changed, false);
    assert.ok(res.retryAfterMs >= 25_000, `retryAfterMs 应 >= 25000ms，实际 ${res.retryAfterMs}`);
});
