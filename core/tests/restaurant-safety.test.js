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
    const gid = String(index + 1);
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
        getUserState: () => ({ gid, globalSceneId: 1, unlockedSceneIds: [1, 3] }),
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
        '../config/runtime-paths': { getDataDir: () => dir, getDataFile: name => path.join(dir, name) },
        '../utils/utils': {
            getServerTimeSec: () => now,
            getSystemDateKey: timestamp => new Date(timestamp ?? now * 1000).toISOString().slice(0, 10),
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
        budget: () => JSON.parse(fs.readFileSync(path.join(dir, 'restaurant-auto-' + gid + '.json'), 'utf8')),
        sent: name => calls.filter(([key]) => name === key).map(([, input]) => input),
    };
}

test('同轮只切一次场景，按需读取，任务去重且排除非餐厅任务，写入上限不妨碍恢复现场', async t => {
    const f = fixture(t, { restaurant_auto_task: true, restaurant_auto_clean_trash: true, restaurant_auto_clean_social_items: true, restaurant_max_actions: 2 });
    const [r, dup] = await Promise.all([f.run(), f.run()]);
    assert.equal(dup.skipped, 'busy');
    assert.match(r.interrupted, /动作/);
    assert.deepEqual(f.sent('scene'), [3, 1], '同轮只进入一次餐厅并最后恢复农场');
    assert.equal(f.calls[0][0], 'scene');
    assert.equal(f.calls.at(-1)[0], 'scene');
    assert.equal(f.sent('claimTask').length, 1);
    assert.equal(f.sent('claimTask')[0].id, 600001);
    assert.equal(f.sent('cleanTrash').length, 1);
    assert.equal(f.sent('cleanSocialItems').length, 0, '写入上限后停止继续写入但不跳过恢复现场');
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

test('补货受单次上限、日预算、保留余额、跨日与异常扣费暂停保护', async t => {
    const f = fixture(t, { restaurant_auto_restock: true, restaurant_coin_daily: 15, restaurant_coin_limit: 10 });
    await f.run();
    await f.run();
    await f.run();
    assert.deepEqual(f.sent('restock').map(x => x.slot.count), [2, 1], '先按单次上限 10 金币补 2 份，再按当日剩余 5 金币补 1 份');
    assert.equal(f.budget().spent, 15);
    f.advance(86400);
    f.auto.restaurant_coin_limit = 500;
    await f.run();
    assert.equal(f.sent('restock').at(-1).slot.count, 3, '跨日后当日预算重新计算');
    f.advance(86400);
    f.handlers.restock = () => ({ slots: [{ ...rawSlot, remaining: 5 }], costs: [{ id: 1004, count: 5 }] });
    await f.run();
    const budget = f.budget();
    assert.equal(budget.paused, true, '报价金币却扣钻石后暂停当天付费操作');
    assert.ok(budget.pending.length > 0, '异常扣费保留待核对记录');
    const sentAfterAnomaly = f.sent('restock').length;
    await f.run();
    assert.equal(f.sent('restock').length, sentAfterAnomaly, '暂停期间不再发起补货');
    f.advance(86400);
    f.shop.dish_slots.side_slot = [{ ...rawSlot, remaining: 9 }];
    await f.run();
    assert.equal(f.sent('restock').length, sentAfterAnomaly, '待核对槽位跨日仍不重复补货');
});

test('免费福利变付费后不再当作免费领取，钻石日预算与保留余额独立保护', async t => {
    const f = fixture(t, { restaurant_auto_mall_daily_welfare: true });
    const free = { goods_id: 4001, name: '每日福利', is_free: true, is_available: true, reward_items: [{ id: 1034, count: 10 }] };
    const paid = { goods_id: 9001, name: '中份外卖', is_free: false, is_available: true, price: { id: 1004, count: 5 },
        reward_items: [{ id: 80042, count: 1 }], purchase_limit: { limit_type: 1, bought_count: 0, limit_count: 10 } };
    let freeCalls = 0;
    f.handlers.mallList = x => ({ goods_list: x.slot_type !== 8 ? [] : [freeCalls++ < 2 ? free : paid] });
    await f.run();
    assert.equal(f.sent('mallBuy').length, 1, '免费福利只买当时仍免费的商品');
    assert.equal(f.sent('mallBuy')[0].goods_id, 4001);

    Object.assign(f.auto, { restaurant_auto_mall_daily_welfare: false, restaurant_auto_buy_takeout_diamond: true });
    f.handlers.mallList = x => ({ goods_list: x.slot_type !== 8 ? [] : [paid] });
    await f.run();
    assert.equal(f.sent('mallBuy').length, 1, '钻石日额度为 0 时不授权支出');
    f.auto.restaurant_diamond_daily = 5;
    f.auto.restaurant_diamond_reserve = 29;
    await f.run();
    assert.equal(f.sent('mallBuy').length, 1, '保留 29 钻石时余额 30 无法支付 5 钻石');
    f.auto.restaurant_diamond_reserve = 0;
    await f.run();
    await f.run();
    assert.equal(f.sent('mallBuy').length, 2, '日额度 5 只够买一份，下一份被拦截');
    assert.equal(f.budget().diamondSpent, 5);
    assert.equal(f.budget().spent, 0, '钻石与金币预算相互独立');
});

test('员工兼职编号保留完整精度，员工报价或岗位变化时拒绝自动雇佣', async t => {
    const networkId = require.resolve('../dist/utils/network');
    const oldNetwork = require.cache[networkId];
    t.after(() => { if (oldNetwork) require.cache[networkId] = oldNetwork; else delete require.cache[networkId]; });
    require.cache[networkId] = { id: networkId, filename: networkId, loaded: true, exports: { getUserState: () => ({ gid: '1' }) } };
    const staffId = require.resolve('../dist/services/restaurant/auto-staff');
    const oldStaff = require.cache[staffId];
    delete require.cache[staffId];
    t.after(() => { if (oldStaff) require.cache[staffId] = oldStaff; else delete require.cache[staffId]; });
    const { employmentId, verifyOffer } = require('../dist/services/restaurant/auto-staff');
    assert.equal(employmentId('9007199254740993'), '9007199254740993');
    assert.equal(employmentId(9007199254740992), '', '超出安全整数的数字编号不能静默丢精度');
    const state = { staffs: [], max_staffs: 3, quotas: [{ job: 2, count: 0, max: 1 }] };
    const candidates = [{ cfg_id: 8, target: { source: 1, gid: '0' }, working_job: 2, state: 1,
        hire_costs: [{ tier_id: 1, hire_sec: 21600, wage: 12 }] }];
    const rpc = async method => method === 'employOverview' ? { employer_state: state } : { candidates };
    await verifyOffer({ cfg_id: 8, job: 2, tier_id: 1 }, { wage: 12, seconds: 21600, gid: '1' }, rpc);
    await assert.rejects(verifyOffer({ cfg_id: 8, job: 2, tier_id: 1 }, { wage: 13, seconds: 21600, gid: '1' }, rpc), /报价或候选已变化/);
    await assert.rejects(verifyOffer({ cfg_id: 8, job: 2, tier_id: 2 }, { wage: 12, seconds: 21600, gid: '1' }, rpc), /报价或候选已变化/);
});

test('通知领取只唤醒统一调度，合并重复通知，使用后台班次，不顺带巡查或购买', async t => {
    const f = fixture(t, { restaurant_auto_task: true, restaurant_auto_restock: true, restaurant_auto_clean_trash: true });
    const ctx = require('../dist/utils/request-context');
    let now = 100000;
    t.mock.method(Date, 'now', () => now);
    let wakes = 0;
    f.service.startRestaurantTimer(null, () => true, () => wakes++);
    const notify = scene => f.network.networkEvents.emit('taskInfoNotify', f.handlers.tasks(), { globalSceneId: scene });
    notify(1);
    assert.equal(f.service.nextRunAt(), 130000);
    notify(3);
    now += 500;
    notify(3);
    f.network.networkEvents.emit('activitiesChanged');
    assert.equal(f.service.nextRunAt(), 101000);
    assert.equal(wakes, 2);
    await f.service.runRestaurantTick();
    assert.equal(f.calls.length, 0);
    const classes = [];
    f.handlers.claimTask = () => {
        classes.push(ctx.getAmbientRequestClass());
        return { items: [{ id: 1034, count: 1 }] };
    };
    now = 101000;
    await Promise.all([f.service.runRestaurantTick(), f.service.runRestaurantTick()]);
    assert.deepEqual(classes, ['background']);
    assert.deepEqual(f.sent('scene'), [3, 1]);
    for (const key of ['get', 'cleanTrash', 'restock', 'mallBuy']) assert.equal(f.sent(key).length, 0);
    assert.equal(f.service.nextRunAt(), 130000, '保留原有巡查时间');
    now = 130000;
    await f.service.runRestaurantTick();
    notify(3);
    assert.equal(f.service.nextRunAt(), now + 60000);
    f.service.resetSchedule();
    notify(3);
    assert.equal(f.service.nextRunAt(), Infinity);
});

test('通知领取遵循写入上限和优先级变化，保持场景恢复', async t => {
    const f = fixture(t, { restaurant_auto_task: true, restaurant_max_actions: 1 });
    const tasks = [600001, 600002].map(id => ({ id, is_unlocked: true, progress: 1, total_progress: 1 }));
    f.handlers.tasks = () => ({ task_info: { tasks } });
    const limited = await f.service.runRestaurantClaimPass();
    assert.equal(limited.failed, 0);
    assert.match(limited.interrupted, /动作上限/);
    assert.equal(f.sent('claimTask').length, 1);
    let allowed = true;
    f.service.startRestaurantTimer(null, () => true, noop, () => allowed);
    f.handlers.tasks = () => { allowed = false; return { task_info: { tasks } }; };
    const yielded = await f.service.runRestaurantClaimPass();
    assert.match(yielded.interrupted, /优先级/);
    assert.equal(f.sent('claimTask').length, 1);
    assert.deepEqual(f.sent('scene'), [3, 1, 3, 1]);
});

test('初始快照、可选快照及进场遇到网关让路时停止整轮，真实快照错误仍上报', async t => {
    const f = fixture(t, { restaurant_auto_clean_trash: true });
    const busy = () => { throw Object.assign(new Error('网关繁忙'), { name: 'GatewayBusyError' }); };
    const original = f.handlers.get;
    f.handlers.get = busy;
    let result = await f.run();
    assert.equal(result.skipped, 'yield');
    assert.equal(result.failed, 0);
    f.handlers.get = original;
    f.handlers.recipeAll = busy;
    result = await f.run();
    assert.equal(result.skipped, 'yield');
    assert.equal(f.sent('tasks').length, 0);
    assert.equal(f.sent('cleanTrash').length, 0);
    f.handlers.get = () => { throw Error('请求超时: Get stage=pending'); };
    result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.failed, 1);
    f.network.loginGameScene = n => n === 3 ? busy() : undefined;
    assert.equal((await f.run()).skipped, 'yield');
});

test('未发送的消费释放预留，已发送但回包丢失时保持核对保护且不重发', async t => {
    const f = fixture(t, { restaurant_auto_restock: true, restaurant_coin_daily: 50, restaurant_coin_limit: 10 });
    const send = f.network.sendMsgAsync;
    f.network.sendMsgAsync = (s, m, ...args) => {
        if (m === 'RestockDish') throw Object.assign(Error('队列已满'), { name: 'GatewayBusyError' });
        return send(s, m, ...args);
    };
    const first = await f.run();
    assert.equal(first.failed, 0);
    assert.equal(f.budget().spent, 0);
    assert.equal(f.budget().pending.length, 0);
    f.network.sendMsgAsync = send;
    f.handlers.restock = () => { throw Error('请求已中断 stage=pending'); };
    const second = await f.run();
    assert.equal(second.failed, 1);
    assert.equal(f.budget().spent, 10);
    assert.equal(f.budget().pending.length, 1);
    const { automationReport } = require('../dist/services/restaurant/auto-budget');
    const report = await automationReport();
    assert.equal(report.pending[0].amount, 10);
    assert.equal(report.pending[0].currency, 1034);
    await f.run();
    assert.equal(f.sent('restock').length, 1);
    const current = f.network.getUserState;
    f.network.getUserState = () => ({ ...current(), gid: '99999' });
    assert.equal((await automationReport()).pending.length, 0);
    await assert.rejects(automationReport(report.pending[0].id), /不存在/);
    f.network.getUserState = current;
    assert.equal((await automationReport()).pending.length, 1);
    assert.equal((await automationReport(report.pending[0].id)).spent, 10);
});

test('旧共享账本独立继承保护，只在本账号人工确认，原文件保持不变', async t => {
    const f = fixture(t, { restaurant_auto_restock: true, restaurant_coin_daily: 50, restaurant_coin_limit: 10 });
    const file = path.join(dir, 'restaurant-auto');
    const legacy = JSON.stringify({ day: new Date(1800000000000).toISOString().slice(0, 10), spent: 5,
        diamonds: 0, vouchers: 0, runs: 0, pending: [{ id: 'p1', key: 'restock:2:1900001', label: '旧账号', amount: 5, currency: 1034 }] });
    fs.writeFileSync(file, legacy);
    t.after(() => fs.unlinkSync(file));
    await f.run();
    assert.equal(f.sent('restock').length, 0);
    const { automationReport } = require('../dist/services/restaurant/auto-budget');
    assert.equal((await automationReport('p1')).spent, 5);
    assert.equal((await automationReport()).pending.length, 0);
    f.network.getUserState = () => ({ gid: '88888' });
    const other = await automationReport();
    assert.equal(other.pending.length, 1);
    assert.doesNotMatch(other.pending[0].label, /旧账号/);
    assert.equal(fs.readFileSync(file, 'utf8'), legacy);
});

test('达到写入上限不提前重启完整巡查，网关拥堵后才短暂延后', async t => {
    const f = fixture(t, { restaurant_auto_task: true, restaurant_auto_clean_trash: true, restaurant_max_actions: 1 });
    let now = 100000;
    t.mock.method(Date, 'now', () => now);
    f.service.startRestaurantTimer(null, () => true);
    now = f.service.nextRunAt();
    await f.service.runRestaurantTick();
    assert.equal(f.sent('claimTask').length, 1);
    assert.equal(f.service.nextRunAt(), now + 1800000);
    f.handlers.get = () => { throw Error('请求超时: Get stage=queued'); };
    now = f.service.nextRunAt();
    await f.service.runRestaurantTick();
    assert.equal(f.service.nextRunAt(), now + 30000);
    now += 30000;
    await f.service.runRestaurantTick();
    assert.equal(f.service.nextRunAt(), now + 30000);
});

test('明确拒绝的消费不留待核对，不同接口的错误不能解除已发送的预留', async t => {
    const f = fixture(t, { restaurant_auto_restock: true, restaurant_coin_daily: 50, restaurant_coin_limit: 10 });
    const refuse = methodName => () => { throw Object.assign(Error('拒绝'), {
        name: 'GatewayError', serviceName: 'gamepb.restaurantpb.RestaurantRecipeService', methodName,
    }); };
    f.handlers.restock = refuse('RestockDish');
    await f.run();
    assert.equal(f.budget().spent, 0);
    assert.equal(f.budget().pending.length, 0);
    f.handlers.restock = refuse('Other');
    await f.run();
    assert.equal(f.budget().spent, 10);
    assert.equal(f.budget().pending.length, 1);
});
