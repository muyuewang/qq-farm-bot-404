const assert = require('node:assert/strict');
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
            return { task_info: { growth_tasks: [{ id: 500001, progress: 1, total_progress: 3 }] } };
        }
        return {};
    });
    await loadState().readSnapshot('overview');
    assert.deepEqual(taskInputs, [{ global_scene_id: 3 }]);
});


function mockRestaurantNetwork(t, gid = '1') {
    const networkId = require.resolve('../dist/utils/network');
    const saved = require.cache[networkId];
    t.after(() => { if (saved) require.cache[networkId] = saved; else delete require.cache[networkId]; });
    const socket = { connected: true };
    require.cache[networkId] = {
        id: networkId, filename: networkId, loaded: true,
        exports: { getWs: () => socket, getUserState: () => ({ gid }) },
    };
}

function mockRestaurantService(t, snapshot) {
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
            operateRestaurant: async (action, input) => { operations.push([action, input]); return { completed: 1 }; },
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

test('core/src/services/restaurant/actions.ts 爆单计划逐档都空领时记录服务端原始标记，便于核对可领判定', async (t) => {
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
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        inScene: async run => run(),
        error: (code, message) => Object.assign(new Error(message), { code }),
        rpc: async (method) => (method === 'activityList' ? list : {}),
    });
    mock(ids[1], { readSnapshot: async view => ({ view }) });
    delete require.cache[ids[2]];
    const { operate } = require(ids[2]);

    const result = await operate('claimBattlePassAll', {});
    assert.equal(result.completed, 0);
    const empty = warnings.filter(w => w.meta.event === 'restaurant_battle_pass_empty_claim');
    assert.equal(empty.length, 1);
    assert.equal(empty[0].meta.module, 'restaurant');
    assert.equal(empty[0].meta.fundUnlocked, false);
    assert.deepEqual(empty[0].meta.tiers, [{ tierId: 3, groupId: 2, state: 2, claimable: false, reached: true, freeClaimed: true, paidClaimed: false, groupUnlocked: false }]);
});

/** 同时替换餐厅服务与网络层，记录自动化发出的 rpc 与操作。 */
function mockRestaurantAutomation(t, snapshot, rpcImpl) {
    mockRestaurantNetwork(t);
    const ids = ['../dist/services/restaurant', '../dist/services/restaurant/transport', '../dist/services/restaurant/auto-social', '../dist/services/restaurant/auto-staff', '../dist/services/restaurant/auto-dishes', '../dist/services/restaurant/auto-recipes', '../dist/services/restaurant/auto-budget', '../dist/services/restaurant-automation']
        .map(name => require.resolve(name));
    const saved = ids.map(id => require.cache[id]);
    const utils = require('../dist/utils/utils');
    const errors = [];
    utils.setLogHook((tag, msg, isWarn, meta) => { if (meta?.result === 'error') errors.push(msg); });
    t.after(() => {
        utils.setLogHook(null);
        ids.forEach((id, index) => {
            if (saved[index]) require.cache[id] = saved[index];
            else delete require.cache[id];
        });
    });
    ids.forEach(id => delete require.cache[id]);
    const operations = [];
    const rpcCalls = [];
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], {
        isRestaurantUnlocked: () => true, inRestaurantScene: run => run(),
            getRestaurantState: async () => structuredClone(snapshot),
        operateRestaurant: async (action, input) => { operations.push([action, input]); return { completed: 1 }; },
    });
    mock(ids[1], {
        inScene: async run => run(),
        rpc: async (method, input) => { rpcCalls.push(method); return rpcImpl ? rpcImpl(method, input) : {}; },
        error: (code, message) => Object.assign(new Error(message), { code }),
    });
    delete require.cache[ids.at(-1)];
    return { automation: require(ids.at(-1)), operations, rpcCalls, errors };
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

test('core/src/services/restaurant-automation.ts 好友接待位已满或上次刚偷过时静默跳过，继续找下一位，且预先跳过上次的店主', async (t) => {
    const friends = ['1001', '1002', '1003', '1004', '1005'].map(gid => ({ gid, name: `好友${gid}` }));
    const asked = [];
    const run = mockRestaurantAutomation(t, {
        exists: true,
        friends,
        recipes: STUDY_RECIPES,
        // 上次（已结算）在 1001 偷过，提前跳过省一轮进出场景。
        studyDispatches: [{ dispatchId: 3, status: 3, hostGid: '1001', startMs: 100 }],
    }, studyRpc((method, input) => {
        if (method !== 'studyCandidates') return {};
        asked.push(input.host_gid);
        if (input.host_gid === '1002') throw new Error('GetStudyCandidates 错误: code=1054106 店主接待位已满');
        if (input.host_gid === '1003') throw new Error('GetStudyCandidates 错误: code=1054108 上次已在该好友处偷师');
        if (input.host_gid === '1004') return { candidates: [] };
        return {};
    }));
    await run.automation.runRestaurantAutomation(ONLY_STUDY);
    assert.deepEqual(asked, ['1002', '1003', '1004']);
    assert.deepEqual(run.errors, [], '对方条件不满足不算失败');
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
    assert.deepEqual(entered.filter(g => g === '10001').length, 2, '巡查与偷师均跳过 10001 而不中断');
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
