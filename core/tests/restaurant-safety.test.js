const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// 真实业务层、调度和场景包装；只替换网关、时钟与存储目录。
// core/src/services/restaurant/budget.ts
// core/src/services/restaurant/policy.ts
// core/src/services/restaurant/round.ts
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr144-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const noop = () => {};
const rawSlot = { slot_id: 2, dish_id: 1900001, remaining: 2, capacity: 10, unlocked: true };
const product = { goods_id: 4001, name: '每日福利', is_free: true, is_available: true };
let index = 0;
function fixture(t, overrides = {}) {
    process.env.FARM_ACCOUNT_ID = 'offline-' + ++index;
    const auto = {
        restaurant_auto_enabled: true, restaurant_auto_mall_opening_share: false,
        restaurant_auto_mall_daily_welfare: false, ...overrides,
    };
    const calls = [];
    let now = 1800000000;
    const shop = {
        profile: { name: '模拟' }, dish_slots: { side_slot: [rawSlot] },
        social: { can_clean_trash: true, trashes: [{ trash_id: 1 }], social_items: [{ item_id: 2 }] },
    };
    const handlers = {
        get: () => ({ restaurant: shop }),
        bag: () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 10015 }, { id: 1036, count: 50 }] }),
        restock: ({ slot }) => ({ slots: [{ ...rawSlot, remaining: slot.count + 2 }], costs: [{ id: 1034, count: slot.count * 5 }] }),
        cleanTrash: () => ({ cleaned_count: 1 }),
        cleanSocialItems: () => ({ cleaned_count: 1 }),
        tasks: () => ({ task_info: { tasks: [
            { id: 600001, is_unlocked: true, progress: 1, total_progress: 1 },
            { id: 400001, is_unlocked: true, progress: 1, total_progress: 1 },
        ] } }),
        claimTask: () => ({ items: [{ id: 1034, count: 100 }] }),
        mallList: x => ({ goods_list: x.slot_type === 8 ? [product] : [] }),
        mallBuy: x => ({ success: true, goods_id: x.goods_id }),
    };
    const network = {
        networkEvents: new EventEmitter(), getWs: () => 'test',
        getUserState: () => ({ globalSceneId: 1, unlockedSceneIds: [1, 3] }),
        loginGameScene: async n => calls.push(['scene', n]),
        async sendMsgAsync(service, method, body, hooks) {
            const route = Object.keys(transport.ROUTES).find(k => transport.ROUTES[k][1] === method && 'gamepb.' + transport.ROUTES[k][0] === service);
            const blocked = hooks.beforeSend();
            if (blocked) throw blocked;
            hooks.onSent();
            calls.push([route, body]);
            const reply = handlers[route] ? await handlers[route](body) : {};
            return { body: reply };
        },
    };
    const types = new Proxy({}, { get: () => ({ encode: obj => ({ finish: () => obj }), fromObject: obj => obj, decode: x => x }) });
    const base = '../dist/services/';
    const files = ['restaurant', 'restaurant-automation', 'restaurant/actions', 'restaurant/state', 'restaurant/transport',
        'restaurant/budget', 'restaurant/policy', 'restaurant/round', 'restaurant/model'];
    const mocks = {
        '../models/store': { getAutomation: () => auto }, '../utils/network': network, '../utils/proto': { types },
        '../config/runtime-paths': { getDataDir: () => dir },
        '../utils/utils': {
            getServerTimeSec: () => now,
            getSystemDateKey: timestamp => new Date(timestamp).toISOString().slice(0, 10),
            log: noop, logWarn: noop,
        },
        'automation-lock': { runExclusiveAutomationTask: (_name, fn) => fn() },
        friend: { getFriendsListCacheOnly: () => [] }, career: {},
        pay: { getRechargeInfo: async () => ({ recharge_infos: [{ balance: 30 }] }) },
    };
    for (const name of [...files, ...Object.keys(mocks)]) {
        const key = require.resolve(base + name);
        const old = require.cache[key];
        t.after(() => { if (old) require.cache[key] = old; else delete require.cache[key]; });
        delete require.cache[key];
        if (mocks[name]) require.cache[key] = { id: key, filename: key, loaded: true, exports: mocks[name] };
    }
    const transport = require(base + 'restaurant/transport');
    const service = require(base + 'restaurant-automation');
    return {
        calls, handlers, auto, shop, network, service, operate: require(base + 'restaurant').operateRestaurant,
        run: config => service.runRestaurantAutomation(config), summary: require(base + 'restaurant/budget').summary,
        advance: seconds => { now += seconds; },
        sent: name => calls.filter(([key]) => name === key).map(([, input]) => input),
    };
}

test('同轮只切一次场景，按需读取，任务去重且排除非餐厅任务，写入上限不妨碍恢复现场', async t => {
    const f = fixture(t, { restaurant_auto_task: true, restaurant_auto_clean_trash: true, restaurant_auto_clean_social_items: true, restaurant_max_actions: 2 });
    const [r, dup] = await Promise.all([f.run(), f.run()]);
    assert.equal(dup.skipped, 'busy');
    assert.match(r.interrupted, /动作/);
    assert.deepEqual(f.sent('scene'), [3, 1]);
    assert.deepEqual(f.calls.map(c => c[0]), ['scene', 'get', 'tasks', 'claimTask', 'cleanTrash', 'scene']);
    assert.equal(f.sent('claimTask')[0].id, 600001);
});

test('手动一轮只按显式传入的表单执行，关闭、未解锁和中途改配置都不再写入', async t => {
    const f = fixture(t, { restaurant_auto_clean_trash: true });
    const run = config => f.service.runRestaurantAutomation(config, { manual: true });
    await assert.rejects(run(undefined), /缺少/);
    assert.equal((await run({ restaurant_auto_enabled: false })).skipped, 'disabled');
    await run({ restaurant_auto_enabled: true, restaurant_auto_clean_trash: false });
    assert.equal(f.sent('cleanTrash').length, 0);
    f.handlers.get = () => { f.service.resetSchedule(); return { restaurant: f.shop }; };
    await f.run();
    assert.equal(f.sent('cleanTrash').length, 0);
    f.network.getUserState = () => ({ unlockedSceneIds: [1] });
    assert.equal((await f.run()).skipped, 'locked');
});

test('清理零件、拒单、补货无变化均不报成功', async t => {
    const f = fixture(t);
    for (const action of ['cleanTrash', 'cleanSocialItems']) {
        f.handlers[action] = () => ({ cleaned_count: 0 });
        await assert.rejects(f.operate(action), { code: 'RESTAURANT_NOT_CLEANED' });
    }
    f.handlers.orders = () => ({ rejected_orders: [{}] });
    await assert.rejects(f.operate('processOrders', { placeId: 1, clientOrderId: 8 }), { code: 'RESTAURANT_ORDER_REJECTED' });
    f.handlers.restock = () => ({ slots: [rawSlot] });
    await assert.rejects(f.operate('restock', { slotId: 2, count: 1 }), { code: 'RESTAURANT_STOCK_UNKNOWN' });
});

test('补货先核价，阈值、保留余额、单次上限、跨日、重启和异常扣费均受保护', async t => {
    const f = fixture(t, { restaurant_auto_restock: true, restaurant_coin_daily: 15, restaurant_coin_limit: 10 });
    await f.run();
    assert.equal(f.sent('restock').length, 0);
    await f.operate('restock', { slotId: 2, count: 1 });
    await f.run();
    await f.run();
    await f.run();
    assert.deepEqual(f.sent('restock').map(x => x.slot.count), [1, 2, 1]);
    assert.equal(f.summary().spent[1034], 15);
    f.advance(86400);
    f.auto.restaurant_coin_limit = 500;
    await f.run();
    assert.equal(f.sent('restock').at(-1).slot.count, 3);
    f.advance(86400);
    f.handlers.restock = () => ({ slots: [{ ...rawSlot, remaining: 5 }], costs: [{ id: 1004, count: 5 }] });
    await f.run();
    await f.run();
    assert.ok(f.summary().pending);
    assert.equal(f.sent('restock').length, 5);
    f.advance(86400);
    f.shop.dish_slots.side_slot = [{ ...rawSlot, remaining: 9 }];
    await f.run();
    assert.equal(f.sent('restock').length, 5);
});

test('免费福利变钻石、付费币种或价格变化均拒绝，钻石余额与预算独立生效', async t => {
    const f = fixture(t, { restaurant_auto_mall_daily_welfare: true });
    const paid = { ...product, name: '中份外卖', is_free: false, price: { id: 1004, count: 5 } };
    f.handlers.mallList = x => ({ goods_list: x.slot_type !== 8 ? [] : [f.sent('mallList').length === 1 ? product : paid] });
    await f.run();
    assert.equal(f.sent('mallBuy').length, 0);
    Object.assign(f.auto, { restaurant_auto_mall_daily_welfare: false, restaurant_auto_buy_takeout_diamond: true });
    await f.run();
    assert.equal(f.sent('mallBuy').length, 0);
    f.auto.restaurant_diamond_daily = 5;
    f.auto.restaurant_diamond_reserve = 29;
    await f.run();
    assert.equal(f.sent('mallBuy').length, 0);
    f.auto.restaurant_diamond_reserve = 0;
    for (const price of [{ id: 1036, count: 5 }, { id: 1004, count: 6 }]) {
        let n = 0;
        f.handlers.mallList = () => ({ goods_list: [++n === 1 ? paid : { ...paid, price }] });
        await f.run();
    }
    assert.equal(f.sent('mallBuy').length, 0);
    f.handlers.mallList = () => ({ goods_list: [paid] });
    await f.run();
    await f.run();
    assert.equal(f.sent('mallBuy').length, 1);
    assert.equal(f.summary().spent[1004], 5);
});

test('员工读取真实空岗、候选档位和未领取工资，保留完整兼职编号', async t => {
    const f = fixture(t, { restaurant_auto_hire: true, restaurant_auto_claim_reward: true });
    const id = '9007199254740993';
    f.handlers.employOverview = () => ({ employer_state: { max_staffs: 3, quotas: [{ job: 2, count: 0, max: 1 }] } });
    f.handlers.candidates = () => ({ candidates: [{ state: 1, cfg_id: 8, target: { source: 1 },
        hire_costs: [{ tier_id: 1, hire_sec: 3600, wage: 12 }, { tier_id: 2, hire_sec: 7200, wage: 14 }] }] });
    f.handlers.records = () => ({ records: [{ employment_id: id, claimable_rewards: [{ id: 1034, count: 5 }] }] });
    f.handlers.claimWage = () => ({ employment_ids: [id], wage: { id: 1034, count: 5 } });
    f.handlers.hire = () => ({ results: [{ staff: { cfg_id: 8 } }], total_cost: { id: 1034, count: 14 } });
    const r = await f.run();
    assert.deepEqual(f.sent('claimWage')[0].employment_ids, [id]);
    assert.deepEqual(f.sent('hire')[0].targets[0], { cfg_id: 8, source: 1, tier_id: 2, job: 2 });
    assert.equal(r.completed, 2);
    assert.equal(f.summary().spent[1034], 14);
});
