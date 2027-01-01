const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-staff-strategy-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const noop = () => {};
let index = 0;

function fixture(t, overrides = {}, extra = {}) {
    process.env.FARM_ACCOUNT_ID = 'staff-strategy-' + ++index;
    const gid = String(10000 + index);
    const auto = {
        restaurant_auto_enabled: true,
        restaurant_auto_mall_opening_share: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_max_actions: 15,
        ...overrides,
    };
    const calls = [];
    const logs = [];
    let now = extra.nowSec || 1800000000;
    const shop = {
        profile: { name: '策略测试餐厅' },
        dish_slots: { side_slot: [] },
        social: { can_clean_trash: false, trashes: [], social_items: [] },
    };
    const handlers = {
        get: () => ({ restaurant: shop }),
        bag: () => ({ global_scene_id: 3, virtual_items: [{ id: 1034, count: 100000 }, { id: 1036, count: 50 }] }),
        tasks: () => ({ task_info: { tasks: [] } }),
        mallList: () => ({ goods_list: [] }),
        employOverview: () => ({ employer_state: { max_staffs: 4, staffs: [], quotas: [] }, active_buffs: [] }),
        candidates: () => ({ candidates: [] }),
    };
    const network = {
        networkEvents: new EventEmitter(),
        getWs: () => 'test',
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
    const files = [
        'restaurant', 'restaurant-automation', 'restaurant/actions', 'restaurant/state', 'restaurant/transport',
        'restaurant/budget', 'restaurant/auto-budget', 'restaurant/auto-staff', 'restaurant/policy', 'restaurant/round', 'restaurant/model',
    ];
    const mocks = {
        '../models/store': { getAutomation: () => auto },
        '../utils/network': network,
        '../utils/proto': { types },
        '../config/runtime-paths': { getDataDir: () => dir, getDataFile: name => path.join(dir, name) },
        '../utils/utils': {
            getServerTimeSec: () => now,
            getSystemDateKey: timestamp => new Date(timestamp ?? now * 1000).toISOString().slice(0, 10),
            log: (tag, msg, meta) => logs.push({ tag, msg, meta }),
            logWarn: noop,
        },
        'automation-lock': { runExclusiveAutomationTask: (_name, fn) => fn() },
        friend: { getFriendsListCacheOnly: () => [] },
        career: {},
        pay: { getRechargeInfo: async () => ({ recharge_infos: [{ balance: 30 }] }) },
        ...(extra.roster ? { 'restaurant/friend-roster': { getRestaurantFriendRoster: async () => extra.roster, getCachedRestaurantFriends: () => extra.roster } } : {}),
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
        dir,
        gid,
        calls,
        logs,
        handlers,
        auto,
        shop,
        network,
        service,
        state: require(base + 'restaurant/state'),
        operate: require(base + 'restaurant').operateRestaurant,
        staff: require(base + 'restaurant/auto-staff'),
        run: config => service.runRestaurantAutomation(config),
        budget: () => JSON.parse(fs.readFileSync(path.join(dir, 'restaurant-auto-' + gid + '.json'), 'utf8')),
        sent: name => calls.filter(([key]) => name === key).map(([, input]) => input),
    };
}

function makeOptions(w6 = 1000, w12 = 1800, w24 = 3200) {
    return [
        { optionId: 1, durationSec: 21600, wage: w6, wagePresent: true },
        { optionId: 2, durationSec: 43200, wage: w12, wagePresent: true },
        { optionId: 3, durationSec: 86400, wage: w24, wagePresent: true },
    ];
}

test('新增配置默认值与归一化校验符合约定', () => {
    const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    const { normalizeOption } = require('../dist/config/restaurant-policy');
    const a = DEFAULT_ACCOUNT_CONFIG.automation;

    assert.equal(a.restaurant_hire_allow_no_buff, true);
    assert.equal(a.restaurant_hire_duration_by_grade, true);
    assert.equal(a.restaurant_hire_hours_grade0, 6);
    assert.equal(a.restaurant_hire_hours_grade1, 6);
    assert.equal(a.restaurant_hire_hours_grade2, 12);
    assert.equal(a.restaurant_hire_hours_grade3, 24);
    assert.equal(a.restaurant_auto_dismiss, false);
    assert.equal(a.restaurant_dismiss_min_grade, 2);

    assert.equal(normalizeOption('restaurant_hire_hours_grade0', 12, 6), 12);
    assert.equal(normalizeOption('restaurant_hire_hours_grade0', 99, 6), 6);
    assert.equal(normalizeOption('restaurant_hire_hours_grade2', 24, 12), 24);
    assert.equal(normalizeOption('restaurant_hire_hours_grade2', 5, 12), 12);
    assert.equal(normalizeOption('restaurant_hire_hours_grade3', 6, 24), 6);
    assert.equal(normalizeOption('restaurant_hire_hours_grade3', 0, 24), 24);
    assert.equal(normalizeOption('restaurant_dismiss_min_grade', 3, 2), 3);
    assert.equal(normalizeOption('restaurant_dismiss_min_grade', 1, 2), 2);
});

test('无特长兜底填满空位：优先带特长，剩余空位按开关决定是否雇佣无特长候选人', t => {
    const f = fixture(t);
    const { selectBestHirePlan } = f.staff;

    const state = {
        employ: {
            capacity: 4,
            slots: [
                { role: 1, count: 1, max: 0 },
                { role: 2, count: 1, max: 0 },
                { role: 3, count: 0, max: 1 },
            ],
            activeBuffs: [],
        },
        employees: [
            { role: 1, staffCfgId: 1, buffs: [] },
            { role: 2, staffCfgId: 2, buffs: [] },
        ],
        candidates: [
            { type: 1, state: 1, staffCfgId: 12, workingJob: 2, name: '普通系统工', person: { source: 1, uid: '0' }, buffs: [], options: makeOptions(900, 1600, 3000) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '普通好友', person: { source: 2, uid: '2001' }, buffs: [], options: makeOptions(800, 1500, 2800) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '黑名单无特长', person: { source: 2, uid: '9999' }, buffs: [], options: makeOptions(100, 200, 300) },
        ],
    };

    const baseAuto = {
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 5000,
        restaurant_coin_limit: 5000,
        restaurant_friend_blacklist: ['9999'],
        restaurant_hire_allow_no_buff: true,
    };

    const pickAllow = selectBestHirePlan(state, baseAuto, { gid: f.gid, availableCoins: 10000 });
    assert.ok(pickAllow, '允许无特长兜底时能选中候选人填满空位');
    assert.equal(pickAllow.targetId, '2001', '排除黑名单后选择性价比更高的无特长好友');

    const pickDisallow = selectBestHirePlan(state, { ...baseAuto, restaurant_hire_allow_no_buff: false }, { gid: f.gid, availableCoins: 10000 });
    assert.equal(pickDisallow, null, '关闭无特长兜底后跳过无特长候选人');
});

test('按特长品阶自动匹配雇佣时长，预算或档位受限时平滑向下回落（24h -> 12h -> 6h）', t => {
    const f = fixture(t);
    const { resolveTargetHireHours, selectHireTierForCandidate, selectBestHirePlan } = f.staff;

    const autoByGrade = {
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_limit: 5000,
        restaurant_coin_limit: 5000,
        restaurant_hire_allow_no_buff: true,
    };

    assert.equal(resolveTargetHireHours(autoByGrade, 0), 6);
    assert.equal(resolveTargetHireHours(autoByGrade, 1), 6);
    assert.equal(resolveTargetHireHours(autoByGrade, 2), 12);
    assert.equal(resolveTargetHireHours(autoByGrade, 3), 24);
    assert.equal(resolveTargetHireHours({ ...autoByGrade, restaurant_hire_duration_by_grade: false, restaurant_hire_hours: 12 }, 3), 12);

    const opts = makeOptions(1000, 1800, 3200);
    // 预算充足：3 级选 24h
    assert.equal(selectHireTierForCandidate(opts, 24, { cap: 5000, perAction: 5000, availableCoins: 10000 }, true)?.hours, 24);
    // 单次上限 2000：24h(3200) 超限，回落到 12h(1800)
    assert.equal(selectHireTierForCandidate(opts, 24, { cap: 2000, perAction: 5000, availableCoins: 10000 }, true)?.hours, 12);
    // 可用金币 1200：24h/12h 均超限，回落到 6h(1000)
    assert.equal(selectHireTierForCandidate(opts, 24, { cap: 5000, perAction: 5000, availableCoins: 1200 }, true)?.hours, 6);
    // 缺少 24h 档位时回落到 12h
    assert.equal(selectHireTierForCandidate(opts.slice(0, 2), 24, { cap: 5000, perAction: 5000, availableCoins: 10000 }, true)?.hours, 12);
    // 关闭降级时（统一班次模式）不跨档回落
    assert.equal(selectHireTierForCandidate(opts, 24, { cap: 2000, perAction: 5000, availableCoins: 10000 }, false), null);

    const state = {
        employ: { capacity: 4, slots: [{ role: 1, count: 0, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 0, max: 1 }], activeBuffs: [] },
        employees: [],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '金卡大佬',
                person: { source: 2, uid: '3001' },
                buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };

    const pick24 = selectBestHirePlan(state, autoByGrade, { gid: f.gid, availableCoins: 10000 });
    assert.equal(pick24?.durationSec, 86400);
    assert.equal(pick24?.optionId, 3);

    const pickFallback12 = selectBestHirePlan(state, { ...autoByGrade, restaurant_hire_limit: 2000 }, { gid: f.gid, availableCoins: 10000 });
    assert.equal(pickFallback12?.durationSec, 43200);
    assert.equal(pickFallback12?.optionId, 2);

    const pickUniform6 = selectBestHirePlan(state, { ...autoByGrade, restaurant_hire_duration_by_grade: false, restaurant_hire_hours: 6 }, { gid: f.gid, availableCoins: 10000 });
    assert.equal(pickUniform6?.durationSec, 21600);
    assert.equal(pickUniform6?.optionId, 1);
});

test('手动 previewDismissStaff 与 dismissStaff 参数校验、返还解析和回执校验', async t => {
    const f = fixture(t);
    f.handlers.previewDismissStaff = ({ employment_id }) => ({ employment_id, refund: 1234 });
    f.handlers.dismissStaff = ({ employment_id }) => ({ employment_id, refund: { id: 1034, count: 1234 } });

    await assert.rejects(f.operate('previewDismissStaff', { employmentId: '' }), /员工雇佣编号无效/);
    const preview = await f.operate('previewDismissStaff', { employmentId: '9001' });
    assert.deepEqual(preview.previewDismissStaff, { employmentId: '9001', refund: 1234 });
    assert.match(preview.notice, /1234/);

    const done = await f.operate('dismissStaff', { employmentId: '9001' });
    assert.equal(done.completed, 1);
    assert.match(done.notice, /已解雇员工.*1234/);

    assert.throws(
        () => f.staff.confirmDismissStaff('9001', { employment_id: '0' }, { employmentId: '9001' }),
        /未确认/,
    );
});

test('自动解雇替换优先级：无特长 > 重复低阶，永不解雇唯一核心高阶特长，且受最低品阶门槛保护', t => {
    const f = fixture(t);
    const { selectBestDismissReplacePlan } = f.staff;

    const baseAuto = {
        restaurant_auto_dismiss: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_limit: 10000,
        restaurant_coin_limit: 10000,
    };

    const fullSlots = [
        { role: 1, count: 1, max: 0 },
        { role: 2, count: 1, max: 0 },
        { role: 3, count: 1, max: 1 },
    ];

    // 场景 1：满员 3/3，包含 1 名唯一 3 级核心、1 名重复 1 级特长、1 名无特长 -> 优先解雇无特长员工
    const state1 = {
        employ: { capacity: 3, slots: fullSlots, activeBuffs: [] },
        employees: [
            { employmentId: '101', name: '核心金卡', role: 1, expired: false, expireAt: 1800050000, buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }] },
            { employmentId: '102', name: '重复低阶', role: 2, expired: false, expireAt: 1800040000, buffs: [{ type: 1, grade: 1, effectValue: 100, name: '招财进宝', scopeKind: 1, scopeRole: 0 }] },
            { employmentId: '103', name: '无特长员工', role: 3, expired: false, expireAt: 1800030000, buffs: [] },
        ],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '新2级特长好友',
                person: { source: 2, uid: '4001' },
                buffs: [{ type: 3, grade: 2, effectValue: 200, name: '炉火纯青', scopeKind: 2, scopeRole: 1 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };
    const plan1 = selectBestDismissReplacePlan(state1, baseAuto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(plan1?.dismissEmploymentId, '103', '优先解雇无特长员工');
    assert.equal(plan1?.hire.targetId, '4001');
    assert.equal(plan1?.hire.durationSec, 43200, '2 级替换候选匹配 12 小时');

    // 场景 2：提高门槛到 3 级 -> 2 级候选人不触发解雇替换
    const planMin3 = selectBestDismissReplacePlan(state1, { ...baseAuto, restaurant_dismiss_min_grade: 3 }, { gid: f.gid, availableCoins: 20000 });
    assert.equal(planMin3, null, '门槛为 3 级时拒绝 2 级候选人触发解雇');

    // 场景 3：没有无特长员工时，优先解雇重复低阶员工，绝不解雇唯一 3 级核心与在岗对口特长
    const state3 = {
        ...state1,
        employees: [
            state1.employees[0],
            state1.employees[1],
            { employmentId: '104', name: '唯一2级安保', role: 3, expired: false, expireAt: 1800010000, buffs: [{ type: 5, grade: 2, effectValue: 20000, name: '火眼金睛', scopeKind: 2, scopeRole: 3 }] },
        ],
    };
    const plan3 = selectBestDismissReplacePlan(state3, baseAuto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(plan3?.dismissEmploymentId, '102', '没有无特长员工时优先解雇重复低阶员工');

    // 场景 4：全员均为唯一高阶特长且候选人与在岗同级（无净增益） -> 不解雇，避免循环替换
    const state4 = {
        employ: { capacity: 2, slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 1, max: 0 }], activeBuffs: [] },
        employees: [
            { employmentId: '201', name: '唯一核心A', role: 1, expired: false, expireAt: 1800050000, buffs: [{ type: 3, grade: 3, effectValue: 300, name: '炉火纯青', scopeKind: 2, scopeRole: 1 }] },
            { employmentId: '202', name: '唯一核心B', role: 2, expired: false, expireAt: 1800050000, buffs: [{ type: 4, grade: 3, effectValue: 300, name: '闪电跑堂', scopeKind: 2, scopeRole: 2 }] },
        ],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '同级候选',
                person: { source: 2, uid: '4002' },
                buffs: [{ type: 3, grade: 3, effectValue: 300, name: '炉火纯青', scopeKind: 2, scopeRole: 1 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };
    assert.equal(selectBestDismissReplacePlan(state4, baseAuto, { gid: f.gid, availableCoins: 20000 }), null, '无净增益时不解雇，防止同级循环替换');
});

test('verifyDismissStaff 在替换候选人消失或涨价时中止解雇，保障先验后解雇', async t => {
    const f = fixture(t);
    const { verifyDismissStaff } = f.staff;

    const overview = {
        employer_state: {
            staffs: [{ employment_id: '501', end_at: 1800050000, job: 2 }],
        },
    };
    let candWage = 1800;
    let candState = 1;
    const rpc = async method => method === 'employOverview'
        ? overview
        : {
            candidates: [{
                cfg_id: 0,
                target: { source: 2, gid: '8888' },
                working_job: 0,
                state: candState,
                hire_costs: [{ tier_id: 2, hire_sec: 43200, wage: candWage }],
            }],
        };

    const policy = {
        gid: f.gid,
        employmentId: '501',
        replacement: { source: 2, targetId: '8888', role: 2, optionId: 2, wage: 1800, seconds: 43200 },
    };

    await verifyDismissStaff('501', policy, rpc);

    candWage = 2000;
    await assert.rejects(verifyDismissStaff('501', policy, rpc), /报价已变动/);

    candWage = 1600;
    await assert.rejects(verifyDismissStaff('501', policy, rpc), /报价已变动/);

    candWage = 1800;
    candState = 2;
    await assert.rejects(verifyDismissStaff('501', policy, rpc), /已变化/);
});

test('autoHire 端到端：满员自动解雇无特长员工 -> 立即雇佣 3 级好友（24h）并受单轮解雇上限限制', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
        restaurant_max_actions: 15,
    });

    const employerState = {
        max_staffs: 3,
        staffs: [
            { staff_id: 1, employment_id: '701', cfg_id: 0, job: 1, can_change_job: true, end_at: 1800020000, profile: { source: 2, gid: '7001', name: '无特长A' }, buffs: [] },
            { staff_id: 2, employment_id: '702', cfg_id: 0, job: 2, can_change_job: true, end_at: 1800025000, profile: { source: 2, gid: '7002', name: '无特长B' }, buffs: [] },
            { staff_id: 3, employment_id: '703', cfg_id: 0, job: 3, can_change_job: true, end_at: 1800030000, profile: { source: 2, gid: '7003', name: '无特长C' }, buffs: [] },
        ],
        quotas: [
            { job: 1, count: 1, max: 0 },
            { job: 2, count: 1, max: 0 },
            { job: 3, count: 1, max: 1 },
        ],
    };
    f.shop.staffs = employerState.staffs;
    const rawCandidates = [
        {
            cfg_id: 0, target: { gid: '8001', name: '金卡一号', source: 2 }, working_job: 0, state: 1,
            buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
            hire_costs: [
                { tier_id: 1, wage: 1000, hire_sec: 21600 },
                { tier_id: 2, wage: 1800, hire_sec: 43200 },
                { tier_id: 3, wage: 3200, hire_sec: 86400 },
            ],
        },
        {
            cfg_id: 0, target: { gid: '8002', name: '银卡二号', source: 2 }, working_job: 0, state: 1,
            buffs: [{ type: 2, grade: 2, effect_value: 200, name: '言传身教', scope_kind: 1, scope_role: 0 }],
            hire_costs: [
                { tier_id: 1, wage: 900, hire_sec: 21600 },
                { tier_id: 2, wage: 1600, hire_sec: 43200 },
                { tier_id: 3, wage: 2900, hire_sec: 86400 },
            ],
        },
        {
            cfg_id: 0, target: { gid: '8003', name: '金卡三号', source: 2 }, working_job: 0, state: 1,
            buffs: [{ type: 3, grade: 3, effect_value: 300, name: '厨神降临', scope_kind: 2, scope_role: 1 }],
            hire_costs: [
                { tier_id: 1, wage: 1000, hire_sec: 21600 },
                { tier_id: 2, wage: 1800, hire_sec: 43200 },
                { tier_id: 3, wage: 3200, hire_sec: 86400 },
            ],
        },
    ];
    let nextId = 900;
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: employerState.staffs.flatMap(s => s.buffs || []) });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.dismissStaff = ({ employment_id }) => {
        const idx = employerState.staffs.findIndex(s => String(s.employment_id) === String(employment_id));
        if (idx < 0) throw Error('员工不存在');
        const [removed] = employerState.staffs.splice(idx, 1);
        const q = employerState.quotas.find(x => x.job === removed.job);
        if (q) q.count = Math.max(0, q.count - 1);
        return { employment_id, refund: { id: 1034, count: 500 } };
    };
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const cand = rawCandidates.find(c => String(c.target.gid) === String(target.target_id));
        const cost = cand.hire_costs.find(x => x.tier_id === target.tier_id);
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: ++nextId,
            employment_id: String(nextId),
            job: target.job,
            can_change_job: true,
            end_at: 1800000000 + cost.hire_sec,
            profile: cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        const q = employerState.quotas.find(x => x.job === target.job);
        if (q) q.count += 1;
        return {
            results: [{ source: target.source, gid: target.target_id, code: 0, staff }],
            total_cost: { id: 1034, count: cost.wage },
        };
    };

    const res = await f.run();
    assert.equal(res.ok, true);
    assert.equal(res.failed, 0);

    const dismisses = f.sent('dismissStaff');
    const hires = f.sent('hire').map(x => x.targets[0]);
    assert.equal(dismisses.length, 2, '受 MAX_AUTO_DISMISS_PER_ROUND=2 限制，单轮最多自动解雇 2 名员工');
    assert.equal(hires.length, 2, '每次解雇后立即补雇高阶替换候选人');
    assert.deepEqual(
        hires.map(h => ({ gid: String(h.target_id), tier: h.tier_id })),
        [
            { gid: '8001', tier: 3 },
            { gid: '8003', tier: 3 },
        ],
        '优先替换两名 3 级金卡好友并按 3 级规则自动选用 24h（tier_id=3）',
    );
});

test('自动清理旧版 6~24h seat:* 死锁且调岗腾出保安位后立即补招（含无特长好友兜底）', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    });
    const nowSec = 1800000000;
    const nowMs = nowSec * 1000;
    // 写入历史版本残留的 24h/12h seat:* 长锁（真实持久化格式为扁平 Record<string, expireAtMs>）
    const staffFile = path.join(f.dir, `restaurant-staff-${f.gid}.json`);
    fs.writeFileSync(staffFile, JSON.stringify({
        'seat:3:0': nowMs + 86400_000,
        'seat:1:3': nowMs + 43200_000,
    }));

    // 初始 3/4 厨师 + 1/1 保安（该保安自带厨师特长，rebalance 会先把它调去厨师位，腾出 0/1 保安位）
    const employerState = {
        max_staffs: 6,
        quotas: [
            { job: 1, count: 3, max: 4 },
            { job: 2, count: 1, max: 1 },
            { job: 3, count: 1, max: 1 },
        ],
        staffs: [
            { staff_id: 1, employment_id: '1', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 101, name: '厨1' }, buffs: [{ type: 1, grade: 2, effect_value: 200, name: '热炒', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 2, employment_id: '2', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 102, name: '厨2' }, buffs: [{ type: 2, grade: 2, effect_value: 200, name: '炖煮', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 3, employment_id: '3', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 103, name: '厨3' }, buffs: [{ type: 4, grade: 2, effect_value: 200, name: '蒸煮', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 4, employment_id: '4', job: 2, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 104, name: '服1' }, buffs: [{ type: 5, grade: 1, effect_value: 100, name: '迎宾', scope_kind: 2, scope_role: 2 }] },
            { staff_id: 5, employment_id: '5', job: 3, can_change_job: true, end_at: nowSec + 36000, profile: { gid: 105, name: '保安厨神' }, buffs: [{ type: 3, grade: 3, effect_value: 300, name: '厨神', scope_kind: 2, scope_role: 1 }] },
        ],
    };
    f.shop.staffs = employerState.staffs;
    f.shop.layout = { furnitures: [1, 2, 3, 4].map(id => ({ instance_id: id, item_id: 18020001 })) };
    // 仅有一名无特长好友可雇佣，应兜底补满刚腾出的 0/1 保安位
    const rawCandidates = [
        {
            cfg_id: 0,
            state: 1,
            working_job: 0,
            target: { gid: '9001', name: '无特长保安候选', source: 2 },
            buffs: [],
            hire_costs: [
                { tier_id: 1, wage: 800, hire_sec: 21600 },
                { tier_id: 2, wage: 1500, hire_sec: 43200 },
            ],
        },
    ];
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: employerState.staffs.flatMap(s => s.buffs || []) });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.changeStaffJob = ({ employment_id, job }) => {
        const st = employerState.staffs.find(s => String(s.employment_id) === String(employment_id));
        const oldQ = employerState.quotas.find(x => x.job === st.job);
        const newQ = employerState.quotas.find(x => x.job === job);
        if (oldQ) oldQ.count -= 1;
        st.job = job;
        if (newQ) newQ.count += 1;
        return { staff: st };
    };
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const cand = rawCandidates[0];
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: 99,
            employment_id: '99',
            job: target.job,
            can_change_job: true,
            end_at: nowSec + 21600,
            profile: cand.target,
            buffs: [],
        };
        employerState.staffs.push(staff);
        const q = employerState.quotas.find(x => x.job === target.job);
        if (q) q.count += 1;
        return { results: [{ source: target.source, gid: target.target_id, code: 0, staff }], total_cost: { id: 1034, count: 800 } };
    };

    const res = await f.run();
    assert.equal(res.ok, true);
    assert.equal(res.failed, 0);
    assert.equal(f.sent('changeStaffJob').length, 1, '保安厨神应先调岗到厨师位');
    const hires = f.sent('hire').map(x => x.targets[0]);
    assert.equal(hires.length, 1, '旧版长 seat:* 锁被清理后应立即补招保安');
    assert.equal(hires[0].job, 3, '应补招到刚腾出的保安岗位');
    assert.equal(String(hires[0].target_id), '9001');
    assert.equal(hires[0].tier_id, 1, '无特长兜底应按 0 级规则选用 6h（tier_id=1）');

    // 持久化文件中不再保留任何超长 seat:* 锁
    const saved = JSON.parse(fs.readFileSync(staffFile, 'utf8'));
    assert.equal(saved['seat:1:3'], undefined, '旧版长 seat:1:3 锁应被自动清除');
    assert.ok((saved['seat:3:0'] || 0) <= nowMs + 120_000, '新写入的 seat 防抖应为短时（<= 60s）');
});

test('跨岗位自动解雇替换闭环：解雇服务员 -> 调岗腾出厨师位 -> 立即补雇 3 级厨神', async t => {
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    });
    const nowSec = 1800000000;
    // 满编：4/4 厨师（含 1 名可调岗的 1 级厨师）、1/1 服务员（无特长）、1/1 保安（2 级保安）
    const employerState = {
        max_staffs: 6,
        quotas: [
            { job: 1, count: 4, max: 4 },
            { job: 2, count: 1, max: 1 },
            { job: 3, count: 1, max: 1 },
        ],
        staffs: [
            { staff_id: 11, employment_id: '11', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 201, name: '高阶厨1' }, buffs: [{ type: 1, grade: 2, effect_value: 200, name: '热炒', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 12, employment_id: '12', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 202, name: '高阶厨2' }, buffs: [{ type: 2, grade: 2, effect_value: 200, name: '炖煮', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 13, employment_id: '13', job: 1, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 203, name: '高阶厨3' }, buffs: [{ type: 4, grade: 2, effect_value: 200, name: '蒸煮', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 14, employment_id: '14', job: 1, can_change_job: true, end_at: nowSec + 36000, profile: { gid: 204, name: '可调岗小厨' }, buffs: [{ type: 1, grade: 1, effect_value: 100, name: '热炒', scope_kind: 2, scope_role: 1 }] },
            { staff_id: 15, employment_id: '15', job: 2, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 205, name: '无特长服务员' }, buffs: [] },
            { staff_id: 16, employment_id: '16', job: 3, can_change_job: false, end_at: nowSec + 36000, profile: { gid: 206, name: '金牌保安' }, buffs: [{ type: 9, grade: 2, effect_value: 200, name: '防偷', scope_kind: 2, scope_role: 3 }] },
        ],
    };
    f.shop.staffs = employerState.staffs;
    // 仅有 1 名 3 级厨神好友（working_job=0 自由可雇）
    const rawCandidates = [
        {
            cfg_id: 0,
            state: 1,
            working_job: 0,
            target: { gid: '9100', name: '跨岗厨神好友', source: 2 },
            buffs: [{ type: 3, grade: 3, effect_value: 300, name: '厨神降临', scope_kind: 2, scope_role: 1 }],
            hire_costs: [
                { tier_id: 1, wage: 1000, hire_sec: 21600 },
                { tier_id: 2, wage: 1800, hire_sec: 43200 },
                { tier_id: 3, wage: 3200, hire_sec: 86400 },
            ],
        },
    ];
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: employerState.staffs.flatMap(s => s.buffs || []) });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.dismissStaff = ({ employment_id }) => {
        const idx = employerState.staffs.findIndex(s => String(s.employment_id) === String(employment_id));
        const [removed] = employerState.staffs.splice(idx, 1);
        const q = employerState.quotas.find(x => x.job === removed.job);
        if (q) q.count -= 1;
        return { employment_id, refund: { id: 1034, count: 400 } };
    };
    f.handlers.changeStaffJob = ({ employment_id, job }) => {
        const st = employerState.staffs.find(s => String(s.employment_id) === String(employment_id));
        const oldQ = employerState.quotas.find(x => x.job === st.job);
        const newQ = employerState.quotas.find(x => x.job === job);
        if (oldQ) oldQ.count -= 1;
        st.job = job;
        if (newQ) newQ.count += 1;
        return { staff: st };
    };
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const cand = rawCandidates[0];
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: 910,
            employment_id: '910',
            job: target.job,
            can_change_job: true,
            end_at: nowSec + 86400,
            profile: cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        const q = employerState.quotas.find(x => x.job === target.job);
        if (q) q.count += 1;
        return { results: [{ source: target.source, gid: target.target_id, code: 0, staff }], total_cost: { id: 1034, count: 3200 } };
    };

    const res = await f.run();
    assert.equal(res.ok, true);
    assert.equal(res.failed, 0);
    const dismisses = f.sent('dismissStaff');
    const moves = f.sent('changeStaffJob');
    const hires = f.sent('hire').map(x => x.targets[0]);
    assert.equal(dismisses.length, 1);
    assert.equal(String(dismisses[0].employment_id), '15', '应优先解雇无特长服务员而非有特长的厨师');
    assert.equal(moves.length, 1, '解雇服务员后应把可调岗小厨调去服务员位腾出厨师位');
    assert.equal(String(moves[0].employment_id), '14');
    assert.equal(moves[0].job, 2);
    assert.equal(hires.length, 1);
    assert.equal(String(hires[0].target_id), '9100');
    assert.equal(hires[0].job, 1);
    assert.equal(hires[0].tier_id, 3);
});

test('readSnapshot(friends) 合并好友今日特长与打工状态，且 candidates 失败时平滑降级', async t => {
    const nowSec = 1800000000;
    const roster = [
        { gid: '3001', name: '可招好友', avatarUrl: '', level: 10, closeFriendLevel: 1, hostType: 0, restaurantLevel: 5, cuisineId: 1, restaurantName: '小馆A', trashCount: 0, canStudy: false, canCleanTrash: false },
        { gid: '3002', name: '本店员工好友', avatarUrl: '', level: 12, closeFriendLevel: 2, hostType: 0, restaurantLevel: 6, cuisineId: 2, restaurantName: '小馆B', trashCount: 0, canStudy: false, canCleanTrash: false },
        { gid: '3003', name: '别店打工好友', avatarUrl: '', level: 11, closeFriendLevel: 1, hostType: 0, restaurantLevel: 4, cuisineId: 1, restaurantName: '小馆C', trashCount: 0, canStudy: false, canCleanTrash: false },
        { gid: '3004', name: '休息中好友', avatarUrl: '', level: 9, closeFriendLevel: 0, hostType: 0, restaurantLevel: 3, cuisineId: 1, restaurantName: '小馆D', trashCount: 0, canStudy: false, canCleanTrash: false },
        { gid: '9999', name: '系统机器人', avatarUrl: '', level: 1, closeFriendLevel: 0, hostType: 1, restaurantLevel: 1, cuisineId: 1, restaurantName: '机器店', trashCount: 0, canStudy: true, canCleanTrash: false },
    ];
    const f = fixture(t, {}, { roster });
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 4,
            quotas: [{ job: 1, count: 1, max: 2 }],
            staffs: [
                { staff_id: 50, employment_id: '50', job: 1, end_at: nowSec + 7200, profile: { gid: 3002, name: '本店员工好友' }, buffs: [{ type: 1, grade: 2, effect_value: 200, name: '热炒', scope_kind: 2, scope_role: 1 }] },
            ],
        },
        active_buffs: [],
    });
    f.handlers.candidates = () => ({
        candidates: [
            {
                cfg_id: 0, state: 1, working_job: 0,
                target: { gid: '3001', name: '可招好友', source: 2 },
                buffs: [{ type: 3, grade: 3, effect_value: 300, name: '厨神', scope_kind: 2, scope_role: 1 }],
                hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }],
            },
            {
                cfg_id: 0, state: 2, working_job: 1, end_at: nowSec + 7200,
                target: { gid: '3002', name: '本店员工好友', source: 2 },
                buffs: [{ type: 1, grade: 2, effect_value: 200, name: '热炒', scope_kind: 2, scope_role: 1 }],
                hire_costs: [],
            },
            {
                cfg_id: 0, state: 2, working_job: 2, end_at: nowSec + 5400,
                employer_shop: { host: { gid: 7777, name: '隔壁老王' }, name: '老王酒楼' },
                target: { gid: '3003', name: '别店打工好友', source: 2 },
                buffs: [{ type: 5, grade: 1, effect_value: 100, name: '迎宾', scope_kind: 2, scope_role: 2 }],
                hire_costs: [],
            },
            {
                cfg_id: 0, state: 3, working_job: 0, end_at: nowSec + 1800,
                target: { gid: '3004', name: '休息中好友', source: 2 },
                buffs: [],
                hire_costs: [],
            },
        ],
    });

    const snap = await f.state.readSnapshot('friends');
    const byGid = new Map(snap.friends.map(x => [String(x.gid), x]));
    assert.equal(byGid.get('3001').staffInfo.canHire, true);
    assert.equal(byGid.get('3001').staffInfo.todayBuffs.length, 1);
    assert.equal(byGid.get('3001').staffInfo.options.length, 1);
    assert.equal(byGid.get('3002').staffInfo.inMyShop, true);
    assert.equal(byGid.get('3002').staffInfo.stateLabel, '本店打工中');
    assert.equal(byGid.get('3002').staffInfo.endAtMs, (nowSec + 7200) * 1000);
    assert.equal(byGid.get('3003').staffInfo.isWorking, true);
    assert.equal(byGid.get('3003').staffInfo.employerShopName, '老王酒楼');
    assert.equal(byGid.get('3003').staffInfo.endAtMs, (nowSec + 5400) * 1000);
    assert.equal(byGid.get('3004').staffInfo.isResting, true);
    assert.equal(byGid.get('3004').staffInfo.endAtMs, (nowSec + 1800) * 1000);
    assert.equal(byGid.get('9999').staffInfo ?? null, null, '系统机器人不应合并 staffInfo');
    assert.equal(roster[0].staffInfo, undefined, '不应污染原始好友缓存对象');

    // candidates RPC 失败时仍应平滑返回好友列表
    f.handlers.candidates = () => { throw new Error('mock candidates rpc failed'); };
    const degraded = await f.state.readSnapshot('friends');
    assert.equal(degraded.friends.length, 5);
    assert.equal(degraded.friends.find(x => String(x.gid) === '3001').staffInfo, null);
    assert.equal(degraded.friends.find(x => String(x.gid) === '3002').staffInfo.inMyShop, true, '即使 candidates 失败，本店员工状态仍可从 employOverview 补齐');
});

test('readSnapshot 按视图精确标记 recipesLoaded 与 employLoaded，避免窄视图误充概览缓存', async t => {
    const f = fixture(t);
    f.handlers.recipes = () => ({
        recipes: [{ recipe_id: 1001, status: 2, proficiency: 100 }],
    });
    f.handlers.employOverview = () => ({
        employer_state: { max_staffs: 6, staffs: [], quotas: [{ job: 1, count: 0, max: 0 }] },
        active_buffs: [],
    });

    const overview = await f.state.readSnapshot('overview');
    assert.equal(overview.recipesLoaded, true);
    assert.equal(overview.employLoaded, true);
    assert.equal(overview.employ.capacity, 6);

    const friends = await f.state.readSnapshot('friends');
    assert.equal(friends.recipesLoaded, false, 'friends 视图未拉取菜谱时应标记 recipesLoaded=false');
    assert.equal(friends.employLoaded, true, 'friends 视图已拉取雇佣概览时应标记 employLoaded=true');

    // personal 在首次已知菜系后不再拉取 recipes，且始终不拉取 employOverview
    const personal = await f.state.readSnapshot('personal');
    assert.equal(personal.employLoaded, false, 'personal 视图未拉取雇佣上限时应标记 employLoaded=false');
    assert.equal(personal.employ.capacity, 0);
});

test('无特长机器人兜底补满 + 倒计时高阶候选追踪 + 准点唤醒自动替换无特长机器人', async t => {
    const nowSec = Math.floor(Date.now() / 1000);
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade1: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
        restaurant_auto_task: true,
    }, { nowSec });

    const employerState = {
        max_staffs: 2,
        staffs: [
            {
                staff_id: 1, employment_id: '1001', cfg_id: 0, job: 1, can_change_job: true,
                end_at: nowSec + 36000,
                profile: { source: 2, gid: '5001', name: '在岗金卡厨师' },
                buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
            },
        ],
        quotas: [
            { job: 1, count: 1, max: 0 },
            { job: 2, count: 0, max: 0 },
            { job: 3, count: 0, max: 1 },
        ],
    };
    f.shop.staffs = employerState.staffs;
    const countdownEndSec = nowSec + 90;
    const rawCandidates = [
        // 省略 target.source（默认 0）的无特长系统机器人，应能被正确识别并用于补满空位
        {
            cfg_id: 501,
            target: { gid: '0', name: '无特长机器人一号' },
            working_job: 0,
            state: 1,
            buffs: [],
            hire_costs: [
                { tier_id: 1, wage: 600, hire_sec: 21600 },
                { tier_id: 2, wage: 1100, hire_sec: 43200 },
            ],
        },
        // 处于倒计时中的 3 级高阶特长好友（state=2 打工中，90 秒后可雇佣）
        {
            cfg_id: 0,
            target: { gid: '8801', name: '倒计时金卡好友', source: 2 },
            working_job: 0,
            state: 2,
            end_at: countdownEndSec,
            buffs: [{ type: 3, grade: 3, effect_value: 300, name: '炉火纯青', scope_kind: 2, scope_role: 1 }],
            hire_costs: [
                { tier_id: 1, wage: 1000, hire_sec: 21600 },
                { tier_id: 2, wage: 1800, hire_sec: 43200 },
                { tier_id: 3, wage: 3200, hire_sec: 86400 },
            ],
        },
    ];
    let nextId = 2000;
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: employerState.staffs.flatMap(s => s.buffs || []) });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.dismissStaff = ({ employment_id }) => {
        const idx = employerState.staffs.findIndex(s => String(s.employment_id) === String(employment_id));
        if (idx < 0) throw Error('员工不存在');
        const [removed] = employerState.staffs.splice(idx, 1);
        const q = employerState.quotas.find(x => x.job === removed.job);
        if (q) q.count = Math.max(0, q.count - 1);
        return { employment_id, refund: { id: 1034, count: 200 } };
    };
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const isRobot = Number(target.source) === 1;
        const cand = isRobot
            ? rawCandidates.find(c => Number(c.cfg_id) === Number(target.cfg_id))
            : rawCandidates.find(c => String(c.target.gid) === String(target.target_id));
        const cost = cand.hire_costs.find(x => x.tier_id === target.tier_id);
        cand.state = 2;
        cand.working_job = target.job;
        const staff = {
            staff_id: ++nextId,
            employment_id: String(nextId),
            cfg_id: isRobot ? target.cfg_id : 0,
            job: target.job,
            can_change_job: true,
            end_at: nowSec + cost.hire_sec,
            profile: isRobot ? { source: 1, gid: '0', name: cand.target.name } : cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        const q = employerState.quotas.find(x => x.job === target.job);
        if (q) q.count += 1;
        return {
            results: [{ source: target.source, gid: isRobot ? '0' : target.target_id, code: 0, staff }],
            total_cost: { id: 1034, count: cost.wage },
        };
    };

    // 启动调度器以允许 scheduleStaffWake 生效
    f.service.startRestaurantTimer(null, () => true, () => {}, () => true, true);
    const res1 = await f.service.runRestaurantAutomation();
    assert.equal(res1.ok, true);
    assert.equal(res1.failed, 0);

    // 1. 应先雇佣无特长机器人补满 2/2 上限
    const hires1 = f.sent('hire').map(x => x.targets[0]);
    assert.equal(hires1.length, 1, '空位应先雇佣无特长机器人补满');
    assert.equal(hires1[0].source, 1);
    assert.equal(hires1[0].cfg_id, 501);
    assert.equal(employerState.staffs.length, 2);

    // 2. 应记录倒计时高阶候选并安排准点唤醒
    const watches1 = f.staff.getStaffCountdownWatches(f.gid);
    assert.equal(watches1.length, 1);
    assert.equal(watches1[0].targetId, '8801');
    assert.equal(watches1[0].availableUntilMs, countdownEndSec * 1000);
    const scheduledWake = f.service.nextRunAt();
    assert.ok(Number.isFinite(scheduledWake) && scheduledWake <= (countdownEndSec + 10) * 1000, '应按倒计时结束时间安排准点唤醒');

    // 3. 模拟倒计时结束，候选人变为可雇佣（state=1），执行 staffWakeOnly 唤醒轮次
    rawCandidates[1].state = 1;
    rawCandidates[1].end_at = 0;
    f.handlers.tasks = () => ({ task_info: { daily_tasks: [{ id: 1, is_unlocked: true, is_claimed: false, progress: 1, total_progress: 1 }] } });
    const res2 = await f.service.runRestaurantAutomation(undefined, { staffWakeOnly: true });
    assert.equal(res2.ok, true);
    assert.equal(f.sent('claimTask').length, 0, 'staffWakeOnly 唤醒轮次不应执行无关的任务领取步骤');

    // 应自动解雇无特长机器人并雇佣 3 级金卡好友（24h）
    const dismisses2 = f.sent('dismissStaff');
    const hires2 = f.sent('hire').map(x => x.targets[0]);
    assert.equal(dismisses2.length, 1, '应解雇占位的无特长机器人');
    assert.equal(String(dismisses2[0].employment_id), '2001');
    assert.equal(hires2.length, 2);
    assert.equal(String(hires2[1].target_id), '8801');
    assert.equal(hires2[1].tier_id, 3, '3 级金卡好友应按品阶匹配 24h 档位');
    assert.equal(f.staff.getStaffCountdownWatches(f.gid).length, 0, '倒计时候选已雇佣后应清理观察记录');

    // 4. 停止/重置调度时应彻底清理唤醒时间与倒计时缓存
    f.service.resetSchedule();
    assert.equal(f.service.nextRunAt(), Infinity, 'resetSchedule 应清理 nextStaffWake');
    assert.equal(f.staff.getStaffCountdownWatches().length, 0);
});

test('替换优先级：无特长机器人优先于无特长好友；全面裁员模式下允许低阶(1级)让位高阶(3级)且不解雇核心高阶', t => {
    const f = fixture(t);
    const { selectBestDismissReplacePlan } = f.staff;

    const baseAuto = {
        restaurant_auto_dismiss: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_limit: 10000,
        restaurant_coin_limit: 10000,
    };

    // 同时存在无特长好友与无特长机器人时，优先替换无特长机器人
    const stateRobotVsFriend = {
        employ: {
            capacity: 2,
            slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 1, max: 0 }],
            activeBuffs: [],
        },
        employees: [
            { employmentId: '301', name: '无特长好友', role: 1, expired: false, expireAt: 1800010000, person: { source: 2, uid: '6001' }, buffs: [] },
            { employmentId: '302', name: '无特长机器人', role: 2, staffCfgId: 502, expired: false, expireAt: 1800050000, person: { source: 1, uid: '0' }, buffs: [] },
        ],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '新3级特长好友',
                person: { source: 2, uid: '7001' },
                buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };
    const planRobotFirst = selectBestDismissReplacePlan(stateRobotVsFriend, baseAuto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(planRobotFirst?.dismissEmploymentId, '302', '同样无特长时应优先替换无特长机器人');

    // 没有无特长/重复员工时，允许用 3 级高阶候选替换唯一 1 级低阶员工（低于 minGrade=2），绝不替换 2 级核心员工
    const stateLowGrade = {
        employ: {
            capacity: 2,
            slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 1, max: 0 }],
            activeBuffs: [],
        },
        employees: [
            { employmentId: '401', name: '唯一2级核心', role: 1, expired: false, expireAt: 1800010000, person: { source: 2, uid: '6011' }, buffs: [{ type: 3, grade: 2, effectValue: 200, name: '炉火纯青', scopeKind: 2, scopeRole: 1 }] },
            { employmentId: '402', name: '唯一1级低阶', role: 2, expired: false, expireAt: 1800050000, person: { source: 2, uid: '6012' }, buffs: [{ type: 4, grade: 1, effectValue: 100, name: '初级跑堂', scopeKind: 2, scopeRole: 2 }] },
        ],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '新3级高阶',
                person: { source: 2, uid: '7002' },
                buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };
    const planLowGrade = selectBestDismissReplacePlan(stateLowGrade, baseAuto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(planLowGrade?.dismissEmploymentId, '402', '应替换 1 级低阶员工而非 2 级核心员工');
    assert.equal(planLowGrade?.dismissPriority, 3);
});

test('手动招聘前置校验：满员、单岗配额满与重复招聘均在发包前拦截，绝不突破上限', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {}, { nowSec });

    const makeStaff = (id, job, gid) => ({
        staff_id: id,
        employment_id: String(id),
        cfg_id: 0,
        job,
        end_at: nowSec + 7200,
        profile: { source: 2, gid: String(gid), name: `员工${id}` },
        buffs: [],
    });

    // 1. 总人数已满（9/9）：拒绝招聘且不发 hire RPC
    const full9 = [
        makeStaff(1, 1, 5001), makeStaff(2, 1, 5002), makeStaff(3, 1, 5003), makeStaff(4, 1, 5004),
        makeStaff(5, 2, 5005), makeStaff(6, 2, 5006), makeStaff(7, 2, 5007), makeStaff(8, 2, 5008),
        makeStaff(9, 3, 5009),
    ];
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 9,
            staffs: full9,
            quotas: [
                { job: 1, count: 4, max: 0 },
                { job: 2, count: 4, max: 0 },
                { job: 3, count: 1, max: 1 },
            ],
        },
        active_buffs: [],
    });
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '5099', role: 2, optionId: 1 }),
        err => err?.code === 'RESTAURANT_STAFF_FULL' && /9\/9/.test(err.message),
        '总人数达到 9/9 时手动招聘必须被拦截',
    );
    assert.equal(f.sent('hire').length, 0, '满员拦截后不得向服务端发送 hire 请求');

    // 2. 总人数未满（8/9）但安保单岗配额已满（1/1）：拒绝招聘安保
    const eightWithGuard = full9.filter(s => s.staff_id !== 8);
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 9,
            staffs: eightWithGuard,
            quotas: [
                { job: 1, count: 4, max: 0 },
                { job: 2, count: 3, max: 0 },
                { job: 3, count: 1, max: 1 },
            ],
        },
        active_buffs: [],
    });
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '5099', role: 3, optionId: 1 }),
        err => err?.code === 'RESTAURANT_ROLE_FULL' && /安保/.test(err.message),
        '安保单岗 1/1 已满时必须拦截',
    );
    assert.equal(f.sent('hire').length, 0);

    // 3. 候选好友已在本店在岗：拦截重复招聘
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '5001', role: 2, optionId: 1 }),
        err => err?.code === 'RESTAURANT_ALREADY_HIRED',
        '已在岗好友必须拦截重复招聘',
    );
    assert.equal(f.sent('hire').length, 0);
});

test('手动招聘回执严格校验：空 results、非零错误码或缺少 staff 均视为失败，不再误报招聘成功', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {}, { nowSec });
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 9,
            staffs: [],
            quotas: [{ job: 1, count: 0, max: 0 }, { job: 2, count: 0, max: 0 }, { job: 3, count: 0, max: 1 }],
        },
        active_buffs: [],
    });

    // 空 results
    f.handlers.hire = () => ({ results: [] });
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '6001', role: 2, optionId: 1 }),
        err => err?.code === 'RESTAURANT_HIRE_FAILED' && /未返回雇佣结果/.test(err.message),
    );

    // 非零错误码（包括负码）
    f.handlers.hire = () => ({ results: [{ code: -1, staff: { staff_id: 1, employment_id: '1' } }] });
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '6001', role: 2, optionId: 1 }),
        err => err?.code === 'RESTAURANT_HIRE_FAILED' && /-1/.test(err.message),
    );

    // 缺少有效 staff 信息
    f.handlers.hire = () => ({ results: [{ code: 0, staff: null }] });
    await assert.rejects(
        f.operate('hire', { source: 2, targetId: '6001', role: 2, optionId: 1 }),
        err => err?.code === 'RESTAURANT_HIRE_FAILED' && /未返回有效员工信息/.test(err.message),
    );

    // 正常回执确认成功
    f.handlers.hire = () => ({
        results: [{
            code: 0,
            source: 2,
            gid: '6001',
            staff: { staff_id: 77, employment_id: '7701', job: 2, end_at: nowSec + 21600, profile: { source: 2, gid: '6001', name: '小美' } },
        }],
        total_cost: { id: 1034, count: 1000 },
    });
    const ok = await f.operate('hire', { source: 2, targetId: '6001', role: 2, optionId: 1 });
    assert.equal(ok.status, 'confirmed');
    assert.equal(ok.completed, 1);
    assert.match(ok.notice, /已雇佣 小美/);
});

test('readSnapshot 对齐 employOverview.staffs 并去重，避免 get.staffs 残留/重复导致 10/9 虚高', async t => {
    const nowSec = Math.floor(Date.now() / 1000);
    const f = fixture(t, {}, { nowSec });
    const activeStaffs = Array.from({ length: 9 }, (_, i) => ({
        staff_id: i + 1,
        employment_id: String(100 + i),
        cfg_id: 0,
        job: i < 4 ? 1 : (i < 8 ? 2 : 3),
        end_at: nowSec + 7200,
        profile: { source: 2, gid: String(8000 + i), name: `在岗${i + 1}` },
        buffs: [],
    }));
    // get 返回了 10 条（含 1 条已过期的残留记录），employOverview 返回权威 9 条在岗员工
    f.shop.staffs = [
        ...activeStaffs,
        {
            staff_id: 99,
            employment_id: '199',
            cfg_id: 0,
            job: 2,
            end_at: nowSec - 3600,
            profile: { source: 2, gid: '8099', name: '已过期残留' },
            buffs: [],
        },
    ];
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 9,
            staffs: [...activeStaffs, activeStaffs[0]], // 即使重复也应去重
            quotas: [
                { job: 1, count: 4, max: 0 },
                { job: 2, count: 4, max: 0 },
                { job: 3, count: 1, max: 1 },
            ],
        },
        active_buffs: [],
    });

    const snap = await f.state.readSnapshot('work');
    assert.equal(snap.employ.capacity, 9);
    assert.equal(snap.employees.length, 9, '应以 employOverview.staffs 为准并去重，不出现 10/9');
    assert.equal(snap.employees.some(e => e.employmentId === '199'), false, '不应混入 get 中已过期的残留员工');
});
