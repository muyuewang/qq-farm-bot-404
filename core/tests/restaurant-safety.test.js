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
    const logs = [];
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
        'restaurant/budget', 'restaurant/auto-budget', 'restaurant/auto-staff', 'restaurant/policy', 'restaurant/round', 'restaurant/model'];
    const mocks = {
        '../models/store': { getAutomation: () => auto }, '../utils/network': network, '../utils/proto': { types },
        '../config/runtime-paths': { getDataDir: () => dir, getDataFile: name => path.join(dir, name) },
        '../utils/utils': {
            getServerTimeSec: () => now,
            getSystemDateKey: timestamp => new Date(timestamp ?? now * 1000).toISOString().slice(0, 10),
            formatDateKeyInTimeZone: (timestamp, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Asia/Shanghai' }).format(new Date(timestamp ?? now * 1000)),
            log: (tag, msg, meta) => logs.push({ tag, msg, meta }), logWarn: noop,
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
        calls, logs, handlers, auto, shop, network, service, operate: require(base + 'restaurant').operateRestaurant,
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

    const friendCandidates = [{
        cfg_id: 0,
        target: { source: 2, gid: '1284555326', name: '乔' },
        working_job: 0,
        state: 1,
        hire_costs: [{ tier_id: 1, hire_sec: 21600, wage: 759 }],
    }];
    const friendRpc = async method => method === 'employOverview'
        ? { employer_state: { staffs: [], max_staffs: 4, quotas: [{ job: 3, count: 0, max: 1 }] } }
        : { candidates: friendCandidates };
    await verifyOffer({ source: 2, target_id: '1284555326', job: 3, tier_id: 1 }, { wage: 759, seconds: 21600, gid: '1' }, friendRpc);
    await assert.rejects(
        verifyOffer({ source: 2, target_id: '1284555326', job: 3, tier_id: 1 }, { wage: 800, seconds: 21600, gid: '1' }, friendRpc),
        err => err?.code === 'RESTAURANT_OFFER_CHANGED' && /报价或候选已变化/.test(err.message),
    );

    // 好友候选 target.source 缺省或为 0，但携带 shop 信息时应与 mapCandidate 判定一致通过校验
    const omittedSourceFriendCandidates = [{
        cfg_id: 0,
        target: { gid: '1284555327', name: '缺省来源好友' },
        shop: { name: '好友小馆', level: 10 },
        working_job: 0,
        state: 1,
        hire_costs: [{ tier_id: 1, hire_sec: 21600, wage: 900 }],
    }];
    const omittedSourceFriendRpc = async method => method === 'employOverview'
        ? { employer_state: { staffs: [], max_staffs: 4, quotas: [{ job: 3, count: 0, max: 1 }] } }
        : { candidates: omittedSourceFriendCandidates };
    await verifyOffer(
        { source: 2, target_id: '1284555327', job: 3, tier_id: 1 },
        { wage: 900, seconds: 21600, gid: '1' },
        omittedSourceFriendRpc,
    );
});

// 覆盖本次智能排班相关源码路径：
// core/src/services/restaurant/auto-staff.ts
// core/src/services/restaurant/actions.ts
// core/src/services/restaurant/model.ts
// core/src/services/restaurant/state.ts
// core/src/services/restaurant/policy.ts
// web/src/views/Restaurant.vue
test('智能排班优先特长品阶、岗位对口、跨空岗最优分配，并兼容 max=0 不限单岗配额', async t => {
    const staffId = require.resolve('../dist/services/restaurant/auto-staff');
    const oldStaff = require.cache[staffId];
    delete require.cache[staffId];
    t.after(() => { if (oldStaff) require.cache[staffId] = oldStaff; else delete require.cache[staffId]; });
    const { selectBestHirePlan } = require('../dist/services/restaurant/auto-staff');

    const opt6h = wage => [{ optionId: 1, durationSec: 21600, wage, wagePresent: true }];
    const baseAuto = {
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 100000,
        restaurant_friend_blacklist: ['999999'],
    };

    const state1 = {
        employ: {
            capacity: 7,
            slots: [
                { role: 1, count: 2, max: 2 },
                { role: 2, count: 4, max: 4 },
                { role: 3, count: 0, max: 1 },
            ],
            activeBuffs: [
                { type: 1, grade: 1, effectValue: 100, scopeKind: 1, scopeRole: 0 },
                { type: 3, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 1 },
                { type: 4, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 2 },
            ],
        },
        employees: [
            { role: 1, staffCfgId: 1 }, { role: 1, staffCfgId: 2 },
            { role: 2, staffCfgId: 3 }, { role: 2, staffCfgId: 4 }, { role: 2, staffCfgId: 5 }, { role: 2, staffCfgId: 6 },
        ],
        candidates: [
            { type: 1, state: 1, staffCfgId: 12, workingJob: 3, name: '唐糖', person: { source: 1, uid: '0' }, buffs: [], options: opt6h(5000) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '错配闪电', person: { source: 2, uid: '2001' }, buffs: [{ type: 4, grade: 3, effectValue: 300, name: '闪电跑堂', scopeKind: 2, scopeRole: 2 }], options: opt6h(7784) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '明察好友', person: { source: 2, uid: '2002' }, buffs: [{ type: 5, grade: 1, effectValue: 10000, name: '明察秋毫', scopeKind: 2, scopeRole: 3 }], options: opt6h(6586) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '火眼好友', person: { source: 2, uid: '2003' }, buffs: [{ type: 5, grade: 2, effectValue: 20000, name: '火眼金睛', scopeKind: 2, scopeRole: 3 }], options: opt6h(7185) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '黑名单大佬', person: { source: 2, uid: '999999' }, buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }], options: opt6h(7784) },
        ],
    };
    const pick1 = selectBestHirePlan(state1, baseAuto, { gid: '1000', availableCoins: 50000 });
    assert.equal(pick1?.targetId, '2003');
    assert.equal(pick1?.role, 3);
    assert.equal(pick1?.specialty, '火眼金睛');

    const state2 = {
        employ: {
            capacity: 4,
            slots: [
                { role: 1, count: 0, max: 0, field3: 0 },
                { role: 2, count: 1, max: 0, field3: 0 },
                { role: 3, count: 0, max: 1, field3: 1 },
            ],
            activeBuffs: [],
        },
        employees: [{ role: 2, staffCfgId: 2 }],
        candidates: [
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '厨师专才', person: { source: 2, uid: '3001' }, buffs: [{ type: 3, grade: 1, effectValue: 100, name: '手脚麻利', scopeKind: 2, scopeRole: 1 }], options: opt6h(6586) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '全局富豪', person: { source: 2, uid: '3002' }, buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }], options: opt6h(7784) },
        ],
    };
    const pick2a = selectBestHirePlan(state2, baseAuto, { gid: '1000', availableCoins: 50000 });
    assert.equal(pick2a?.targetId, '3002');
    assert.equal(pick2a?.role, 3, '全局特长优先放到缺少专岗候选的安保岗，为厨师专才保留厨师空位');

    const pick3 = selectBestHirePlan(state2, baseAuto, { gid: '1000', availableCoins: 7000 });
    assert.equal(pick3?.targetId, '3001');
    assert.equal(pick3?.role, 1);

    const state5 = {
        employ: {
            capacity: 8,
            slots: [
                { role: 1, count: 4, max: 0, field3: 0 },
                { role: 2, count: 2, max: 0, field3: 0 },
                { role: 3, count: 1, max: 1, field3: 1 },
            ],
            activeBuffs: [
                { type: 1, grade: 1, effectValue: 100, scopeKind: 1, scopeRole: 0 },
                { type: 3, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 1 },
                { type: 4, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 2 },
                { type: 5, grade: 1, effectValue: 10000, scopeKind: 2, scopeRole: 3 },
            ],
        },
        employees: [
            { role: 1, staffCfgId: 1 }, { role: 1, person: { uid: '11' } }, { role: 1, person: { uid: '12' } }, { role: 1, person: { uid: '13' } },
            { role: 2, staffCfgId: 2 }, { role: 2, person: { uid: '21' } },
            { role: 3, person: { uid: '31' } },
        ],
        candidates: [
            { type: 1, state: 1, staffCfgId: 13, workingJob: 1, name: '郝人', person: { source: 1, uid: '0' }, buffs: [], options: opt6h(5988) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '锋', person: { source: 2, uid: '1303566303' }, buffs: [{ type: 2, grade: 1, effectValue: 100, name: '言传身教', scopeKind: 1, scopeRole: 0 }], options: opt6h(6586) },
        ],
    };
    const pick5 = selectBestHirePlan(state5, baseAuto, { gid: '1284555326', availableCoins: 50000 });
    assert.equal(pick5?.targetId, '1303566303', 'max=0 的厨师/服务员岗位在总人数 7/8 未满时可正常雇佣');
    assert.equal(pick5?.role, 2, '同等增益下优先补进人数更少的服务员岗（2 < 4）');
});

test('autoHire 支持一轮内按智能排班连续雇佣多名好友并严格校验金币扣费', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    });
    const employerState = {
        max_staffs: 4,
        staffs: [{ staff_id: 10, cfg_id: 2, job: 2, profile: { source: 1, name: '小果' }, end_at: 0 }],
        quotas: [
            { job: 1, count: 0, max: 0 },
            { job: 2, count: 1, max: 0 },
            { job: 3, count: 0, max: 1 },
        ],
    };
    const rawCandidates = [
        {
            cfg_id: 0,
            target: { gid: '5001', name: '厨神好友', source: 2 },
            working_job: 0,
            state: 1,
            buffs: [{ type: 3, grade: 2, effect_value: 200, name: '炉火纯青', scope_kind: 2, scope_role: 1 }],
            hire_costs: [{ tier_id: 1, wage: 1200, hire_sec: 21600 }],
        },
        {
            cfg_id: 0,
            target: { gid: '5002', name: '招财好友', source: 2 },
            working_job: 0,
            state: 1,
            buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
            hire_costs: [{ tier_id: 1, wage: 1500, hire_sec: 21600 }],
        },
    ];
    const activeBuffs = [];
    let nextStaffId = 100;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 20000 }] });
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: activeBuffs });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const cand = rawCandidates.find(c => String(c.target.gid) === String(target.target_id));
        const cost = cand.hire_costs.find(x => x.tier_id === target.tier_id);
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: ++nextStaffId,
            employment_id: String(nextStaffId),
            job: target.job,
            end_at: 1800000000 + cost.hire_sec,
            profile: cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        employerState.quotas.find(q => q.job === target.job).count += 1;
        activeBuffs.push(...cand.buffs);
        return {
            results: [{ source: target.source, gid: target.target_id, code: 0, staff }],
            total_cost: { id: 1034, count: cost.wage },
        };
    };

    await f.run();
    const sentHires = f.sent('hire').map(x => x.targets[0]);
    assert.equal(sentHires.length, 2, '一轮内把两个空位都按最优特长填满');
    assert.deepEqual(
        sentHires.map(x => ({ source: x.source, target_id: String(x.target_id), job: x.job })),
        [
            { source: 2, target_id: '5002', job: 3 },
            { source: 2, target_id: '5001', job: 1 },
        ],
        '先将全局 3 级特长放入安保 3，再将厨师 2 级专才放入厨师 1',
    );
    assert.equal(f.budget().spent, 2700);
    assert.equal(f.budget().paused, false);
});

test('按灶台数量分配厨师、1 名安保、其余服务员，避免全员厨师', async t => {
    const staffId = require.resolve('../dist/services/restaurant/auto-staff');
    const oldStaff = require.cache[staffId];
    delete require.cache[staffId];
    t.after(() => { if (oldStaff) require.cache[staffId] = oldStaff; else delete require.cache[staffId]; });
    const { countStoves, computeRoleTargets, selectBestHirePlan } = require('../dist/services/restaurant/auto-staff');

    const twoStoves = {
        placements: [
            { itemId: 18020001, baseId: '18020001', furnitureType: '灶台', furnitureTypeCode: 2 },
            { itemId: 18020001, baseId: '18020001', furnitureType: '灶台', furnitureTypeCode: 2 },
            { itemId: 18010001, baseId: '18010001', furnitureType: '桌椅', furnitureTypeCode: 1 },
        ],
    };
    assert.equal(countStoves({ layout: twoStoves }), 2);
    assert.equal(countStoves({}), null);

    // 2 灶台 + 8 人容量 -> 2 厨师 + 1 安保 + 5 服务员
    assert.deepEqual(
        computeRoleTargets({
            layout: twoStoves,
            employ: { capacity: 8, slots: [{ role: 1, count: 0, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 0, max: 1 }] },
            employees: [],
        }, [1, 2, 3]),
        { 1: 2, 2: 5, 3: 1, stoveCount: 2 },
    );

    // 已有 4 名厨师（超过 2 个灶台）+ 1 名安保 -> 厨师目标仍为 2（禁止继续招厨师），剩余 3 个名额全部分配给服务员
    assert.deepEqual(
        computeRoleTargets({
            layout: twoStoves,
            employ: { capacity: 8, slots: [{ role: 1, count: 4, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 1, max: 1 }] },
            employees: [{ role: 1 }, { role: 1 }, { role: 1 }, { role: 1 }, { role: 3 }],
        }, [1, 2, 3]),
        { 1: 2, 2: 3, 3: 1, stoveCount: 2 },
    );

    // 未勾选安保 -> 2 厨师 + 6 服务员
    assert.deepEqual(
        computeRoleTargets({
            layout: twoStoves,
            employ: { capacity: 8, slots: [{ role: 1, count: 0, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 0, max: 1 }] },
            employees: [],
        }, [1, 2]),
        { 1: 2, 2: 6, 3: 0, stoveCount: 2 },
    );

    // 容量仅 2 且 2 个灶台 -> 预留 1 安保 + 1 厨师，不溢出容量
    assert.deepEqual(
        computeRoleTargets({
            layout: twoStoves,
            employ: { capacity: 2, slots: [{ role: 1, count: 0, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 0, max: 1 }] },
            employees: [],
        }, [1, 2, 3]),
        { 1: 1, 2: 0, 3: 1, stoveCount: 2 },
    );

    const opt6h = wage => [{ optionId: 1, durationSec: 21600, wage, wagePresent: true }];
    const baseAuto = {
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 100000,
    };

    // 2 个灶台已满 2 名厨师，即使候选人拥有 3 级厨师专长也不会继续雇为厨师，而是安排去服务员空位
    const pickWaiter = selectBestHirePlan({
        layout: twoStoves,
        employ: {
            capacity: 8,
            slots: [{ role: 1, count: 2, max: 0 }, { role: 2, count: 1, max: 0 }, { role: 3, count: 1, max: 1 }],
            activeBuffs: [],
        },
        employees: [{ role: 1, staffCfgId: 1 }, { role: 1, staffCfgId: 2 }, { role: 2, staffCfgId: 3 }, { role: 3, staffCfgId: 4 }],
        candidates: [
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '顶级厨神', person: { source: 2, uid: '7001' }, buffs: [{ type: 3, grade: 3, effectValue: 300, name: '厨神降临', scopeKind: 2, scopeRole: 1 }], options: opt6h(3000) },
        ],
    }, baseAuto, { gid: '1000', availableCoins: 50000 });
    assert.equal(pickWaiter?.targetId, '7001');
    assert.equal(pickWaiter?.role, 2, '厨师人数达到灶台数后不再雇佣厨师，改安排到服务员岗');

    // 服务员已达 5 人上限（8 - 2 厨师 - 1 安保），即使还有空位也不会继续招服务员，而是补厨师或安保
    const pickReserved = selectBestHirePlan({
        layout: twoStoves,
        employ: {
            capacity: 8,
            slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 5, max: 0 }, { role: 3, count: 0, max: 1 }],
            activeBuffs: [],
        },
        employees: [
            { role: 1, staffCfgId: 1 },
            { role: 2, staffCfgId: 2 }, { role: 2, staffCfgId: 3 }, { role: 2, staffCfgId: 4 }, { role: 2, staffCfgId: 5 }, { role: 2, staffCfgId: 6 },
        ],
        candidates: [
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '服务员专才', person: { source: 2, uid: '7002' }, buffs: [{ type: 4, grade: 3, effectValue: 300, name: '闪电跑堂', scopeKind: 2, scopeRole: 2 }], options: opt6h(3000) },
        ],
    }, baseAuto, { gid: '1000', availableCoins: 50000 });
    assert.notEqual(pickReserved?.role, 2, '服务员达配比上限后不再招服务员，为厨师和安保留出空位');
});

test('autoHire 按 2 灶台 + 5 人容量一轮合理配齐 2 厨师、1 安保、2 服务员', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
        restaurant_max_actions: 10,
    });
    f.shop.layout = {
        layout_id: 1,
        furnitures: [
            { instance_id: 1, item_id: 18020001 },
            { instance_id: 2, item_id: 18020001 },
            { instance_id: 3, item_id: 18010001 },
        ],
    };
    const employerState = {
        max_staffs: 5,
        staffs: [],
        quotas: [
            { job: 1, count: 0, max: 0 },
            { job: 2, count: 0, max: 0 },
            { job: 3, count: 0, max: 1 },
        ],
    };
    f.shop.staffs = employerState.staffs;
    const rawCandidates = [
        { cfg_id: 0, target: { gid: '6001', name: '厨师A', source: 2 }, working_job: 0, state: 1, buffs: [{ type: 3, grade: 3, effect_value: 300, name: '炉火纯青', scope_kind: 2, scope_role: 1 }], hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }] },
        { cfg_id: 0, target: { gid: '6002', name: '厨师B', source: 2 }, working_job: 0, state: 1, buffs: [{ type: 3, grade: 2, effect_value: 200, name: '手脚麻利', scope_kind: 2, scope_role: 1 }], hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }] },
        { cfg_id: 0, target: { gid: '6003', name: '厨师C', source: 2 }, working_job: 0, state: 1, buffs: [{ type: 3, grade: 2, effect_value: 200, name: '手脚麻利', scope_kind: 2, scope_role: 1 }], hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }] },
        { cfg_id: 0, target: { gid: '6004', name: '好友D', source: 2 }, working_job: 0, state: 1, buffs: [{ type: 1, grade: 1, effect_value: 100, name: '招财进宝', scope_kind: 1, scope_role: 0 }], hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }] },
        { cfg_id: 0, target: { gid: '6005', name: '好友E', source: 2 }, working_job: 0, state: 1, buffs: [{ type: 4, grade: 2, effect_value: 200, name: '健步如飞', scope_kind: 2, scope_role: 2 }], hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }] },
    ];
    const activeBuffs = [];
    let nextStaffId = 200;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 50000 }] });
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: activeBuffs });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const cand = rawCandidates.find(c => String(c.target.gid) === String(target.target_id));
        const cost = cand.hire_costs.find(x => x.tier_id === target.tier_id);
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: ++nextStaffId,
            employment_id: String(nextStaffId),
            job: target.job,
            end_at: 1800000000 + cost.hire_sec,
            profile: cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        employerState.quotas.find(q => q.job === target.job).count += 1;
        activeBuffs.push(...cand.buffs);
        return {
            results: [{ source: target.source, gid: target.target_id, code: 0, staff }],
            total_cost: { id: 1034, count: cost.wage },
        };
    };

    await f.run();
    const jobs = f.sent('hire').map(x => x.targets[0].job);
    assert.equal(jobs.length, 5);
    assert.equal(jobs.filter(j => j === 1).length, 2, '2 个灶台严格雇佣 2 名厨师');
    assert.equal(jobs.filter(j => j === 3).length, 1, '雇佣 1 名安保');
    assert.equal(jobs.filter(j => j === 2).length, 2, '其余 2 个名额全部分配给服务员');
});

test('当前在岗员工按灶台配比切换到合适岗位，优先保留岗位专长并跳过不可换岗员工', async t => {
    const staffId = require.resolve('../dist/services/restaurant/auto-staff');
    const oldStaff = require.cache[staffId];
    delete require.cache[staffId];
    t.after(() => { if (oldStaff) require.cache[staffId] = oldStaff; else delete require.cache[staffId]; });
    const { computeRebalanceTargets, planRoleRebalance } = require('../dist/services/restaurant/auto-staff');

    const layout = {
        placements: [
            { itemId: 18020001, baseId: '18020001', furnitureType: '灶台', furnitureTypeCode: 2 },
            { itemId: 18020001, baseId: '18020001', furnitureType: '灶台', furnitureTypeCode: 2 },
        ],
    };
    const slots = [
        { role: 1, count: 4, max: 0 },
        { role: 2, count: 0, max: 0 },
        { role: 3, count: 1, max: 1 },
    ];
    const state = {
        layout,
        employ: { capacity: 5, slots },
        employees: [
            { employmentId: '101', name: '厨师专才A', role: 1, canChangeJob: true, buffs: [{ type: 3, grade: 3, effectValue: 300, scopeKind: 2, scopeRole: 1 }] },
            { employmentId: '102', name: '厨师专才B', role: 1, canChangeJob: true, buffs: [{ type: 4, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 1 }] },
            { employmentId: '103', name: '普通厨师', role: 1, canChangeJob: true, buffs: [] },
            { employmentId: '104', name: '跑堂专才', role: 1, canChangeJob: true, buffs: [{ type: 5, grade: 2, effectValue: 200, scopeKind: 2, scopeRole: 2 }] },
            { employmentId: '105', name: '安保', role: 3, canChangeJob: true, buffs: [{ type: 6, grade: 1, effectValue: 100, scopeKind: 2, scopeRole: 3 }] },
        ],
    };
    assert.deepEqual(computeRebalanceTargets(state, [1, 2, 3]), { 1: 2, 2: 2, 3: 1, stoveCount: 2 });
    const plans = planRoleRebalance(state, [1, 2, 3]);
    assert.deepEqual(
        plans.map(p => ({ id: p.employmentId, from: p.from, to: p.to })),
        [
            { id: '103', from: 1, to: 2 },
            { id: '104', from: 1, to: 2 },
        ],
        '保留厨师专才，优先把跑堂专长与无专长的超额厨师转到服务员',
    );

    const swapState = {
        layout,
        employ: {
            capacity: 4,
            slots: [
                { role: 1, count: 2, max: 2 },
                { role: 2, count: 1, max: 0 },
                { role: 3, count: 1, max: 1 },
            ],
        },
        employees: [
            { employmentId: '201', name: '无专长厨师', role: 1, canChangeJob: true, buffs: [] },
            { employmentId: '202', name: '厨师专长', role: 1, canChangeJob: true, buffs: [{ type: 3, grade: 1, effectValue: 100, scopeKind: 2, scopeRole: 1 }] },
            { employmentId: '203', name: '安保', role: 3, canChangeJob: true, buffs: [{ type: 6, grade: 1, effectValue: 100, scopeKind: 2, scopeRole: 3 }] },
            { employmentId: '204', name: '服务员', role: 2, canChangeJob: true, buffs: [{ type: 4, grade: 3, effectValue: 300, scopeKind: 2, scopeRole: 1 }] },
        ],
    };
    const swapped = planRoleRebalance(swapState, [1, 2, 3]);
    assert.deepEqual(
        swapped.map(p => ({ id: p.employmentId, from: p.from, to: p.to })),
        [
            { id: '201', from: 1, to: 2 },
            { id: '204', from: 2, to: 1 },
        ],
        '在不突破目标人数的前提下交换岗位，让高品阶厨师专长生效',
    );
    swapState.employees[0].canChangeJob = false;
    assert.deepEqual(
        planRoleRebalance(swapState, [1, 2, 3]).map(p => ({ id: p.employmentId, from: p.from, to: p.to })),
        [
            { id: '202', from: 1, to: 2 },
            { id: '204', from: 2, to: 1 },
        ],
        '不可换岗员工不参与重排，仍可在其余可换岗员工间优化岗位特长',
    );

    const quotaSwap = {
        ...swapState,
        employees: swapState.employees.map(e => ({ ...e, canChangeJob: true })),
    };
    quotaSwap.employ = {
        capacity: 4,
        slots: [
            { role: 1, count: 2, max: 2 },
            { role: 2, count: 1, max: 1 },
            { role: 3, count: 1, max: 1 },
        ],
    };
    assert.deepEqual(planRoleRebalance(quotaSwap, [1, 2, 3]), [], '两个目标岗位都满额时不提交无法落地的互换');
});

test('autoHire 雇佣前先把在岗超额厨师切换为服务员，再按新岗位配比继续雇佣', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
        restaurant_max_actions: 10,
    });
    f.shop.layout = {
        layout_id: 1,
        furnitures: [
            { instance_id: 1, item_id: 18020001 },
            { instance_id: 2, item_id: 18020001 },
            { instance_id: 3, item_id: 18010001 },
        ],
    };
    const employerState = {
        max_staffs: 5,
        staffs: [
            { staff_id: 1, employment_id: '301', cfg_id: 0, job: 1, can_change_job: true, end_at: 1800000000 + 21600, profile: { source: 2, name: '厨师专才A' }, buffs: [{ type: 3, grade: 3, effect_value: 300, name: '炉火纯青', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 2, employment_id: '302', cfg_id: 0, job: 1, can_change_job: true, end_at: 1800000000 + 21600, profile: { source: 2, name: '厨师专才B' }, buffs: [{ type: 3, grade: 2, effect_value: 200, name: '手脚麻利', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 3, employment_id: '303', cfg_id: 0, job: 1, end_at: 1800000000 + 21600, profile: { source: 2, name: '普通厨师' }, buffs: [] },
            { staff_id: 4, employment_id: '304', cfg_id: 0, job: 1, can_change_job: true, end_at: 1800000000 + 21600, profile: { source: 2, name: '跑堂专才' }, buffs: [{ type: 4, grade: 2, effect_value: 200, name: '健步如飞', scope_kind: 2, scope_role: 2 }] },
            { staff_id: 5, employment_id: '305', cfg_id: 0, job: 3, can_change_job: true, end_at: 1800000000 + 21600, profile: { source: 2, name: '安保' }, buffs: [{ type: 5, grade: 1, effect_value: 100, name: '明察秋毫', scope_kind: 2, scope_role: 3 }] },
        ],
        quotas: [
            { job: 1, count: 4, max: 0 },
            { job: 2, count: 0, max: 0 },
            { job: 3, count: 1, max: 1 },
        ],
    };
    f.shop.staffs = employerState.staffs;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 50000 }] });
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: [] });
    f.handlers.candidates = () => ({ candidates: [] });
    f.handlers.changeStaffJob = ({ employment_id, job }) => {
        const staff = employerState.staffs.find(s => String(s.employment_id) === String(employment_id));
        if (!staff) throw Error('员工不在岗');
        staff.job = Number(job);
        for (const quota of employerState.quotas)
            quota.count = employerState.staffs.filter(s => Number(s.job) === Number(quota.job)).length;
        return { staff };
    };

    await f.run();
    const changes = f.sent('changeStaffJob');
    assert.equal(f.sent('hire').length, 0, '容量已满时不再额外雇佣');
    assert.deepEqual(
        changes.map(c => ({ id: String(c.employment_id), job: Number(c.job) })),
        [
            { id: '303', job: 2 },
            { id: '304', job: 2 },
        ],
        '自动雇佣前把无厨师专长和跑堂专长的两名超额厨师调整为服务员',
    );
    assert.equal(f.budget().spent, 0, '免费换岗不占用金币预算');

    const manual = await f.operate('changeStaffJob', { employmentId: '303', job: 1 });
    assert.equal(manual.completed, 1);
    assert.match(manual.notice, /从服务员调整为厨师/);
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

test('领取兼职工资：顶层 pending_rewards 为空或刚到期未过缓冲期时不发起 ClaimWage', async t => {
    const f = fixture(t, { restaurant_auto_claim_reward: true });
    let pendingRewards = [];
    let endAt = 1800000000 - 30;
    f.handlers.records = () => ({
        records: [{
            employment_id: '5001',
            end_at: endAt,
            claimed_at: 0,
            claimable_rewards: [{ id: 1034, count: 6600 }],
        }],
        pending_rewards: pendingRewards,
    });
    f.handlers.claimWage = ({ employment_ids }) => ({
        employment_ids,
        wage: { id: 1034, count: 6600 },
    });

    const r1 = await f.run();
    assert.equal(r1.ok, true);
    assert.equal(r1.failed, 0);
    assert.equal(f.sent('claimWage').length, 0, 'pending_rewards 为空时跳过，不盲目调用 ClaimWage');

    pendingRewards = [{ id: 1034, count: 6600 }];
    const r2 = await f.run();
    assert.equal(r2.ok, true);
    assert.equal(f.sent('claimWage').length, 0, '刚到期不足 60 秒结算缓冲期时暂不调用 ClaimWage');

    f.advance(60);
    const r3 = await f.run();
    assert.equal(r3.ok, true);
    assert.equal(r3.completed, 1);
    assert.equal(f.sent('claimWage').length, 1, '超过结算缓冲期且存在待领奖励后正常领取');
    assert.deepEqual(f.sent('claimWage')[0], { employment_ids: ['5001'] });
});

test('领取兼职工资：遇 code=1054321 不计失败不退避、续领后续记录并分级冷却至长屏蔽', async t => {
    const f = fixture(t, { restaurant_auto_claim_reward: true });
    const make1054321 = () => Object.assign(
        new Error('gamepb.restaurantpb.RestaurantStaffService.ClaimWage 错误: code=1054321 无待领工资（未结算/已领取/辞职）'),
        {
            name: 'GatewayError',
            code: 1054321,
            serviceName: 'gamepb.restaurantpb.RestaurantStaffService',
            methodName: 'ClaimWage',
        },
    );
    let secondClaimed = false;
    f.handlers.records = () => ({
        records: [
            {
                employment_id: '6001',
                end_at: 1800000000 - 120,
                claimed_at: 0,
                reason: 2,
                claimable_rewards: [{ id: 1034, count: 5000 }],
            },
            ...(secondClaimed ? [] : [{
                employment_id: '6002',
                end_at: 1800000000 - 120,
                claimed_at: 0,
                reason: 1,
                claimable_rewards: [{ id: 1034, count: 3200 }],
            }]),
        ],
        pending_rewards: [{ id: 1034, count: secondClaimed ? 5000 : 8200 }],
    });
    f.handlers.claimWage = ({ employment_ids }) => {
        if (String(employment_ids[0]) === '6001') throw make1054321();
        secondClaimed = true;
        return { employment_ids, wage: { id: 1034, count: 3200 } };
    };

    // 第 1 轮：6001 报 1054321 进入 30 分钟冷却，不计失败，并继续成功领取 6002
    const r1 = await f.run();
    assert.equal(r1.ok, true);
    assert.equal(r1.failed, 0);
    assert.equal(r1.completed, 1);
    assert.deepEqual(f.sent('claimWage').map(x => String(x.employment_ids[0])), ['6001', '6002']);
    assert.equal(f.budget().pending.length, 0, '明确业务拒绝不残留 pending 预留');

    // 第 2 轮（10 分钟后）：6001 仍在 30 分钟冷却中，不再发请求
    f.advance(600);
    const r2 = await f.run();
    assert.equal(r2.ok, true);
    assert.equal(r2.failed, 0);
    assert.equal(f.sent('claimWage').length, 2, '冷却期内不重复请求 6001');

    // 第 3 轮（再过 25 分钟，满 35 分钟）：复查一次仍报 1054321，升级为 7 天屏蔽且不计失败
    f.advance(25 * 60);
    const r3 = await f.run();
    assert.equal(r3.ok, true);
    assert.equal(r3.failed, 0);
    assert.equal(f.sent('claimWage').length, 3, '冷却到期后复查 1 次 6001');

    // 第 4 轮（再过 3 小时）：已被长屏蔽，不再发请求
    f.advance(3 * 3600);
    const r4 = await f.run();
    assert.equal(r4.ok, true);
    assert.equal(r4.failed, 0);
    assert.equal(f.sent('claimWage').length, 3, '二次 1054321 后长屏蔽不再重撞');
});

test('领取兼职工资：首次遇 1054321 冷却复查时若已结算可正常领出', async t => {
    const f = fixture(t, { restaurant_auto_claim_reward: true });
    let settled = false;
    f.handlers.records = () => ({
        records: [{
            employment_id: '7001',
            end_at: 1800000000 - 120,
            claimed_at: 0,
            claimable_rewards: [{ id: 1034, count: 4000 }],
        }],
        pending_rewards: [{ id: 1034, count: 4000 }],
    });
    f.handlers.claimWage = ({ employment_ids }) => {
        if (!settled) {
            throw Object.assign(
                new Error('gamepb.restaurantpb.RestaurantStaffService.ClaimWage 错误: code=1054321 无待领工资（未结算/已领取/辞职）'),
                {
                    name: 'GatewayError',
                    code: 1054321,
                    serviceName: 'gamepb.restaurantpb.RestaurantStaffService',
                    methodName: 'ClaimWage',
                },
            );
        }
        return { employment_ids, wage: { id: 1034, count: 4000 } };
    };

    const r1 = await f.run();
    assert.equal(r1.ok, true);
    assert.equal(r1.failed, 0);
    assert.equal(r1.completed, 0);
    assert.equal(f.sent('claimWage').length, 1);

    settled = true;
    f.advance(31 * 60);
    const r2 = await f.run();
    assert.equal(r2.ok, true);
    assert.equal(r2.failed, 0);
    assert.equal(r2.completed, 1);
    assert.equal(f.sent('claimWage').length, 2);
});

test('餐厅自动化汇总日志在存在失败步骤时直接标明失败步骤与错误码', async t => {
    const f = fixture(t, { restaurant_auto_claim_reward: true });
    f.handlers.records = () => ({
        records: [{
            employment_id: '8001',
            end_at: 1800000000 - 120,
            claimed_at: 0,
            claimable_rewards: [{ id: 1034, count: 4000 }],
        }],
        pending_rewards: [{ id: 1034, count: 4000 }],
    });
    f.handlers.claimWage = () => {
        throw Object.assign(
            new Error('gamepb.restaurantpb.RestaurantStaffService.ClaimWage 错误: code=1054999 服务异常'),
            {
                name: 'GatewayError',
                code: 1054999,
                serviceName: 'gamepb.restaurantpb.RestaurantStaffService',
                methodName: 'ClaimWage',
            },
        );
    };

    const r = await f.run();
    assert.equal(r.ok, false);
    assert.equal(r.failed, 1);
    const summaryLog = f.logs.find(entry => entry.meta?.event === 'restaurant_auto' && entry.msg.startsWith('餐厅自动化本轮结束'));
    assert.ok(summaryLog, '输出本轮汇总日志');
    assert.match(summaryLog.msg, /失败 1 项（领取兼职工资 code=1054999）/);
    assert.deepEqual(summaryLog.meta.failedStepsDetail, ['领取兼职工资 code=1054999']);
});

// 覆盖本次自动补货修复相关源码路径（Issue #181）：
// core/src/services/restaurant/auto-dishes.ts
// core/src/services/restaurant-automation.ts
// core/src/config/restaurant-automation.ts
// web/src/components/settings/RestaurantStrategyPanel.vue
// web/src/views/Restaurant.vue
test('多槽位按单次金币上限独立限额补货，4 个约 82% 槽位在 95% 阈值与补满模式下全部补货', async t => {
    const f = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: 95,
        restaurant_restock_count: 0,
        restaurant_coin_limit: 100,
        restaurant_coin_daily: 5000,
        restaurant_coin_reserve: 1000,
        restaurant_max_actions: 10,
    });
    const slots = [1, 2, 3, 4].map(slot_id => ({
        slot_id,
        dish_id: 1900001,
        remaining: 82,
        capacity: 100,
        unlocked: true,
    }));
    f.shop.dish_slots = { side_slot: slots };
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 100000 }] });
    f.handlers.restock = ({ slot }) => {
        const target = slots.find(s => s.slot_id === slot.slot_id);
        target.remaining += slot.count;
        return { slots: [{ ...target }], costs: [{ id: 1034, count: slot.count * 5 }] };
    };

    const r = await f.run();
    assert.equal(r.ok, true);
    assert.equal(r.failed, 0);
    const sent = f.sent('restock');
    assert.equal(sent.length, 4, '单次上限 100 金币按单槽位生效，4 个槽位各 90 金币均应触发补货');
    assert.deepEqual(
        sent.map(x => ({ slotId: x.slot.slot_id, count: x.slot.count })),
        [
            { slotId: 1, count: 18 },
            { slotId: 2, count: 18 },
            { slotId: 3, count: 18 },
            { slotId: 4, count: 18 },
        ],
    );
    assert.equal(f.budget().spent, 360);
});

test('补货阈值边界（0/95/100）、固定份数与未归一化配置不误判为配置变更', async t => {
    // 1) 未归一化字符串阈值 '95' 不应触发 current() 误判跳过，且 94% <= 95% 触发补货
    const f1 = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: '95',
        restaurant_restock_count: 5,
        restaurant_coin_limit: 5000,
        restaurant_coin_daily: 5000,
        restaurant_coin_reserve: 0,
    });
    const slot1 = { slot_id: 2, dish_id: 1900001, remaining: 94, capacity: 100, unlocked: true };
    f1.shop.dish_slots = { side_slot: [slot1] };
    f1.handlers.restock = ({ slot }) => {
        slot1.remaining += slot.count;
        return { slots: [{ ...slot1 }], costs: [{ id: 1034, count: slot.count * 5 }] };
    };
    const r1 = await f1.run();
    assert.equal(r1.ok, true);
    assert.equal(f1.sent('restock').length, 1, '字符串阈值 95 归一化后不应误判配置变化而跳过');
    assert.equal(f1.sent('restock')[0].slot.count, 5, '固定补货份数 5 生效');

    // 2) 阈值 100 允许生效（剩余 99% <= 100% 时补满 1 份）
    const f2 = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: 100,
        restaurant_restock_count: 0,
        restaurant_coin_limit: 5000,
        restaurant_coin_daily: 5000,
        restaurant_coin_reserve: 0,
    });
    const slot2 = { slot_id: 2, dish_id: 1900001, remaining: 99, capacity: 100, unlocked: true };
    f2.shop.dish_slots = { side_slot: [slot2] };
    f2.handlers.restock = ({ slot }) => {
        slot2.remaining += slot.count;
        return { slots: [{ ...slot2 }], costs: [{ id: 1034, count: slot.count * 5 }] };
    };
    const r2 = await f2.run();
    assert.equal(r2.ok, true);
    assert.equal(f2.sent('restock').length, 1, '阈值 100 时剩余 99% 应触发补货');
    assert.equal(f2.sent('restock')[0].slot.count, 1);

    // 3) 阈值 0 时仅售罄（0%）才补货，剩余 1 份不触发
    const f3 = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: 0,
        restaurant_restock_count: 0,
        restaurant_coin_limit: 5000,
        restaurant_coin_daily: 5000,
    });
    f3.shop.dish_slots = { side_slot: [{ slot_id: 2, dish_id: 1900001, remaining: 1, capacity: 100, unlocked: true }] };
    await f3.run();
    assert.equal(f3.sent('restock').length, 0, '阈值 0 时未售罄槽位不补货');
});

test('补货回执校验实际增量、支持实补截断，一键补货未确认库存计入失败', async t => {
    const f = fixture(t);
    f.handlers.restock = () => ({
        slots: [{ ...rawSlot, remaining: 5, capacity: 10 }],
        costs: [{ id: 1034, count: 15 }],
    });
    const partial = await f.operate('restock', { slotId: 2, count: 5 });
    assert.equal(partial.completed, 3, 'completed 返回服务端确认的实际补货增量');
    assert.deepEqual(partial.restockResult, {
        slotId: 2,
        dishId: 1900001,
        requested: 5,
        added: 3,
        beforeStock: 2,
        afterStock: 5,
        maxStock: 10,
        full: false,
    });
    assert.match(partial.notice, /补货 3 份（请求 5 份）（当前 5\/10）/);

    const slotA = { slot_id: 1, dish_id: 1900001, remaining: 2, capacity: 10, unlocked: true };
    const slotB = { slot_id: 2, dish_id: 1900001, remaining: 4, capacity: 10, unlocked: true };
    f.shop.dish_slots = { side_slot: [slotA, slotB] };
    f.handlers.restock = ({ slot }) => (
        slot.slot_id === 1
            ? { slots: [{ ...slotA, remaining: 10 }], costs: [{ id: 1034, count: 40 }] }
            : { slots: [{ ...slotB, remaining: 4 }], costs: [] }
    );
    const allRes = await f.operate('restock', { all: true });
    assert.equal(allRes.completed, 1, '一键补货只统计库存确认增加的槽位');
    assert.match(allRes.notice, /1 个失败：.*补货后库存未确认/);
});

test('自动补货日志标明补后库存，并区分单次上限、预算不足与实补截断', async t => {
    const f = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: 100,
        restaurant_restock_count: 0,
        restaurant_coin_limit: 20,
        restaurant_coin_daily: 30,
        restaurant_coin_reserve: 0,
        restaurant_max_actions: 10,
    });
    // 1900001 成本 5 金币/份：
    // 槽位 1 缺 8 份（需 40 金币），受单次上限 20 金币限制补 4 份（2 -> 6/10，按单次上限补货）；
    // 槽位 2 缺 8 份，此时剩余日预算 10 金币（< 单次上限 20），按预算补 2 份（2 -> 4/10，按预算补货）。
    const slot1 = { slot_id: 1, dish_id: 1900001, remaining: 2, capacity: 10, unlocked: true };
    const slot2 = { slot_id: 2, dish_id: 1900001, remaining: 2, capacity: 10, unlocked: true };
    f.shop.dish_slots = { side_slot: [slot1, slot2] };
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 1000 }] });
    f.handlers.restock = ({ slot }) => {
        const target = slot.slot_id === 1 ? slot1 : slot2;
        target.remaining += slot.count;
        return { slots: [{ ...target }], costs: [{ id: 1034, count: slot.count * 5 }] };
    };

    const r = await f.run();
    assert.equal(r.ok, true);
    const kitchenLog = f.logs.find(entry => entry.meta?.event === 'restaurant_auto_restock' && entry.msg.includes('选菜与补货'));
    assert.ok(kitchenLog, '输出选菜与补货完成日志');
    assert.match(kitchenLog.msg, /补货 4 份（6\/10），未满：按单次上限补货/);
    assert.match(kitchenLog.msg, /补货 2 份（4\/10），未满：按预算补货/);

    // 实补截断场景：请求补 2 份但服务端回执库存仅增加 1 份，日志如实记录实补 1/2 份
    const f2 = fixture(t, {
        restaurant_auto_restock: true,
        restaurant_restock_threshold: 100,
        restaurant_restock_count: 2,
        restaurant_coin_limit: 50,
        restaurant_coin_daily: 50,
        restaurant_coin_reserve: 0,
    });
    const slot3 = { slot_id: 2, dish_id: 1900001, remaining: 2, capacity: 10, unlocked: true };
    f2.shop.dish_slots = { side_slot: [slot3] };
    f2.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 1000 }] });
    f2.handlers.restock = ({ slot }) => {
        slot3.remaining += 1;
        return { slots: [{ ...slot3 }], costs: [{ id: 1034, count: slot.count * 5 }] };
    };
    const r2 = await f2.run();
    assert.equal(r2.ok, true);
    const kitchenLog2 = f2.logs.find(entry => entry.meta?.event === 'restaurant_auto_restock' && entry.msg.includes('选菜与补货'));
    assert.ok(kitchenLog2, '输出实补截断日志');
    assert.match(kitchenLog2.msg, /补货 1 份（3\/10），实补 1\/2 份/);
});




test('补货回包缺少 costs 时按菜品成本×实补数量记账，货币流水不再落为余额刷新', async t => {
    const f = fixture(t, {});
    let coins = 10015;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: coins }] });
    f.handlers.restock = ({ slot }) => {
        coins -= slot.count * 5;
        return { slots: [{ ...rawSlot, remaining: rawSlot.remaining + slot.count }] };
    };
    const restaurant = require('../dist/services/restaurant');
    await restaurant.getRestaurantState('overview');
    const result = await f.operate('restock', { all: true });
    assert.match(result.notice, /消耗 美食金币 ×40/);
    const base = path.join(dir, 'currency-ledger', String(process.env.FARM_ACCOUNT_ID));
    const rows = fs.readdirSync(base, { recursive: true })
        .filter(file => String(file).endsWith('.ndjson'))
        .flatMap(file => fs.readFileSync(path.join(base, String(file)), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)));
    const entries = rows.filter(row => row.currency === 'restaurantCoin');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].delta, -40);
    assert.equal(entries[0].reasonKey, 'restaurant.restock');
    assert.equal(rows.some(row => row.reasonKey === 'balance_refresh'), false, '补货消耗应归因到操作而不是余额刷新');
});


test('餐厅离线结算收入归因到餐厅收入，不再落成余额刷新', async t => {
    const f = fixture(t, {});
    let coin = 1000;
    let settlement = null;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: coin }] });
    f.handlers.get = () => ({ restaurant: { ...f.shop, ...(settlement ? { offline_settlement: settlement } : {}) } });
    const restaurant = require('../dist/services/restaurant');
    await restaurant.getRestaurantState('overview');
    settlement = { offline_seconds: 600, started_at_ms: 1, main_sold_count: 2, side_sold_count: 1, coin: 418, exp: 10 };
    coin = 1418;
    await restaurant.getRestaurantState('overview');
    const base = path.join(dir, 'currency-ledger', String(process.env.FARM_ACCOUNT_ID));
    const rows = fs.readdirSync(base, { recursive: true })
        .filter(file => String(file).endsWith('.ndjson'))
        .flatMap(file => fs.readFileSync(path.join(base, String(file)), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)));
    const entry = rows.find(row => row.currency === 'restaurantCoin');
    assert.ok(entry, '离线结算产生的金币变化应记入餐厅货币流水');
    assert.equal(entry.delta, 418);
    assert.equal(entry.reasonKey, 'restaurant.offline_income');
    assert.equal(entry.reason, '餐厅离线收入');
    assert.equal(rows.some(row => row.reasonKey === 'balance_refresh'), false, '离线结算不应再落为余额刷新');
});


test('餐厅任务奖励的补偿道具计入流水并归因到任务奖励', async t => {
    const f = fixture(t, {});
    let coins = 1000;
    f.handlers.bag = () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: coins }] });
    f.handlers.claimTask = () => {
        coins += 50;
        return { items: [], compensated_items: [{ id: 1034, count: 50 }] };
    };
    const restaurant = require('../dist/services/restaurant');
    await restaurant.getRestaurantState('overview');
    const result = await f.operate('claimTask', { taskId: 1 });
    assert.match(result.notice, /美食金币 ×50/);
    const base = path.join(dir, 'currency-ledger', String(process.env.FARM_ACCOUNT_ID));
    const rows = fs.readdirSync(base, { recursive: true })
        .filter(file => String(file).endsWith('.ndjson'))
        .flatMap(file => fs.readFileSync(path.join(base, String(file)), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)));
    const entry = rows.find(row => row.currency === 'restaurantCoin');
    assert.ok(entry);
    assert.equal(entry.delta, 50);
    assert.equal(entry.reasonKey, 'restaurant.claimTask');
    assert.equal(entry.reason, '领取任务奖励');
    assert.equal(rows.some(row => row.reasonKey === 'restaurant.income'), false, '已知任务奖励不能冒充餐厅收入');
});
