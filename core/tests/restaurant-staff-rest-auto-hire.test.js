const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-staff-rest-auto-hire-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const noop = () => {};
let index = 0;

function fixture(t, overrides = {}, extra = {}) {
    process.env.FARM_ACCOUNT_ID = 'staff-rest-auto-' + ++index;
    const gid = String(20000 + index);
    const auto = {
        restaurant_auto_enabled: true,
        restaurant_auto_mall_opening_share: false,
        restaurant_auto_mall_daily_welfare: false,
        restaurant_max_actions: 15,
        ...overrides,
    };
    const calls = [];
    const logs = [];
    const pushed = [];
    let nowSec = extra.nowSec || 1800000000;
    const shop = {
        profile: { name: '倒计时测试餐厅' },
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
            getServerTimeSec: () => nowSec,
            getSystemDateKey: timestamp => new Date(timestamp ?? nowSec * 1000).toISOString().slice(0, 10),
            log: (tag, msg, meta) => logs.push({ tag, msg, meta }),
            logWarn: noop,
        },
        'automation-lock': { runExclusiveAutomationTask: (_name, fn) => fn() },
        friend: { getFriendsListCacheOnly: () => [] },
        career: {},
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
    service.setRestaurantPushNotifier(list => pushed.push(...list));
    return {
        dir,
        gid,
        calls,
        logs,
        pushed,
        handlers,
        auto,
        shop,
        service,
        model: require(base + 'restaurant/model'),
        state: require(base + 'restaurant/state'),
        staff: require(base + 'restaurant/auto-staff'),
        setNowSec: v => { nowSec = v; },
        getNowSec: () => nowSec,
        run: (config, opts) => service.runRestaurantAutomation(config, opts),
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

test('配置项与通知类型默认值：新增 3 项账号配置与 2 项餐厅通知类型', () => {
    const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    const { DEFAULT_NOTIFICATION_TYPES, NOTIFICATION_TYPE_GROUPS, normalizeNotificationTypes } = require('../dist/config/notification-types');

    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_auto_replace_placeholder, true);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_auto_hire_require_specialty, false);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_staff_wake_enabled, true);

    assert.equal(DEFAULT_NOTIFICATION_TYPES.restaurant_staff_hired, false);
    assert.equal(DEFAULT_NOTIFICATION_TYPES.restaurant_staff_blocked, false);
    assert.deepEqual(NOTIFICATION_TYPE_GROUPS.restaurant, ['restaurant_staff_hired', 'restaurant_staff_blocked']);
    assert.equal(normalizeNotificationTypes({ restaurant_staff_hired: true }).restaurant_staff_hired, true);
    assert.equal(normalizeNotificationTypes({}).restaurant_staff_blocked, false);
});

test('mapEmployee 使用服务器时间判断 expired 且候选人 state=2/3 统一映射为打工中/休息中', t => {
    // 模拟服务器时间落后本地 Date.now() 很大一段，验证不误判为 expired
    const serverSec = 1700000000;
    const f = fixture(t, {}, { nowSec: serverSec });
    assert.equal(f.model.mapCandidate({ state: 2, target: { gid: '5001', source: 2 } }).stateName, '打工中');
    assert.equal(f.model.mapCandidate({ state: 3, target: { gid: '5001', source: 2 } }).stateName, '休息中');

    const activeEmp = f.model.mapEmployee({
        staff_id: 1,
        employment_id: '101',
        job: 1,
        end_at: serverSec + 600,
        profile: { gid: '5001', name: '未到期员工', source: 2 },
    });
    assert.equal(activeEmp.expired, false, 'end_at > serverNowMs 时不应被本地 Date.now() 误判过期');

    const expiredEmp = f.model.mapEmployee({
        staff_id: 2,
        employment_id: '102',
        job: 1,
        end_at: serverSec - 10,
        profile: { gid: '5002', name: '已到期员工', source: 2 },
    });
    assert.equal(expiredEmp.expired, true, 'end_at <= serverNowMs 时应判定过期');
});

test('scheduleStaffWake 在宿主机与服务器存在显著时钟偏差时仍按服务器相对延迟调度', t => {
    // 服务器时间比 Date.now() 慢 5 分钟
    const skewSec = Math.floor(Date.now() / 1000) - 300;
    const f = fixture(t, { restaurant_auto_hire: true }, { nowSec: skewSec });
    f.service.startRestaurantTimer(null, () => true, () => {}, () => true, false);

    // 候选人在服务器时间 10 秒后结束休息（小于初始 30s 巡检延迟，便于通过 nextRunAt 观测精确唤醒）
    const endAtMs = (skewSec + 10) * 1000;
    const beforeLocal = Date.now();
    f.service.scheduleStaffWake(endAtMs);
    const wakeAt = f.service.nextRunAt();
    const actualDelayMs = wakeAt - beforeLocal;
    // 期望延迟约为 10s + 5s buffer = 15s（允许 3s 误差），而不是 2s（若误用本地 Date.now() 会立即触发）
    assert.ok(actualDelayMs >= 12_000 && actualDelayMs <= 18_000, `期望延迟 ~15s，实际 ${actualDelayMs}ms`);
});

test('collectStaffCountdownWatches 同时监听在岗员工到期与高阶候选结束，并在占位员工在岗时保持监听', t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_auto_replace_placeholder: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
    }, { nowSec });

    const placeholders = {
        'emp:501': {
            employmentId: '501',
            uid: '6001',
            name: '占位好友',
            role: 1,
            source: 2,
            hiredAtMs: (nowSec - 600) * 1000,
            endAtMs: (nowSec + 18000) * 1000,
            reason: 'no_specialty_fallback',
        },
    };
    const state = {
        employ: { capacity: 2, slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 1, max: 0 }], activeBuffs: [] },
        employees: [
            { employmentId: '501', name: '占位好友', role: 1, expired: false, expireAtMs: (nowSec + 18000) * 1000, person: { source: 2, uid: '6001' }, buffs: [] },
            { employmentId: '502', name: '正式员工', role: 2, expired: false, expireAtMs: (nowSec + 120) * 1000, person: { source: 2, uid: '6002' }, buffs: [{ type: 4, grade: 2, effectValue: 200, name: '跑堂', scopeKind: 2, scopeRole: 2 }] },
        ],
        candidates: [
            {
                type: 2, state: 3, staffCfgId: 0, workingJob: 0, name: '休息中高阶好友',
                availableUntilMs: (nowSec + 300) * 1000,
                person: { source: 2, uid: '7001' },
                buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(),
            },
        ],
    };

    const watches = f.staff.collectStaffCountdownWatches(state, f.auto, {
        gid: f.gid,
        availableCoins: 50000,
        nowMs: nowSec * 1000,
        placeholders,
    });
    assert.equal(watches.length, 3, '应包含 2 名在岗员工到期 + 1 名休息中高阶候选');
    assert.equal(watches[0].kind, 'employee_expire');
    assert.equal(watches[0].employmentId, '502', '最早到期（120s）的正式员工排第一');
    assert.equal(watches[1].kind, 'candidate_ready');
    assert.equal(watches[1].targetId, '7001', '300s 后恢复的高阶候选排第二');
    assert.equal(watches[2].kind, 'employee_expire');
    assert.equal(watches[2].isPlaceholder, true, '占位员工到期监听标记 isPlaceholder=true');
});

test('selectBestHirePlan 三级阶梯选人：高阶好友 > 低阶有效 > 无特长好友 > 无特长系统，且支持 require_specialty 严格拦截', t => {
    const f = fixture(t);
    const { selectBestHirePlan } = f.staff;

    const baseState = {
        employ: { capacity: 4, slots: [{ role: 1, count: 0, max: 0 }, { role: 2, count: 0, max: 0 }, { role: 3, count: 0, max: 1 }], activeBuffs: [] },
        employees: [],
        candidates: [
            { type: 1, state: 1, staffCfgId: 10, workingJob: 0, name: '无特长机器人', person: { source: 1, uid: '0' }, buffs: [], options: makeOptions(500, 900, 1500) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '无特长好友B', person: { source: 2, uid: '2002' }, buffs: [], options: makeOptions(800, 1400, 2400) },
            { type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '无特长好友A', person: { source: 2, uid: '2001' }, buffs: [], options: makeOptions(800, 1400, 2400) },
        ],
    };
    const auto = {
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 5000,
        restaurant_coin_limit: 5000,
        restaurant_hire_allow_no_buff: true,
        restaurant_auto_hire_require_specialty: false,
        restaurant_dismiss_min_grade: 2,
    };

    const pickNoBuff = selectBestHirePlan(baseState, auto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(pickNoBuff?.tier, 3);
    assert.equal(pickNoBuff?.isPlaceholderFallback, true);
    assert.equal(pickNoBuff?.source, 2, '无特长兜底时优先好友而非机器人');
    assert.equal(pickNoBuff?.targetId, '2001', '同费同源按稳定 key 升序选择 2001');

    // 开启 require_specialty 后，1 级特长与无特长均被跳过，仅接受 >= minGrade(2) 的候选
    const lowGradeState = {
        ...baseState,
        candidates: [
            ...baseState.candidates,
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '1级好友',
                person: { source: 2, uid: '2010' },
                buffs: [{ type: 1, grade: 1, effectValue: 100, name: '招财', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(800, 1400, 2400),
            },
        ],
    };
    assert.equal(
        selectBestHirePlan(lowGradeState, { ...auto, restaurant_auto_hire_require_specialty: true }, { gid: f.gid, availableCoins: 20000 }),
        null,
        '开启 require_specialty 后空位也仅接受 >= minGrade 的高阶特长候选',
    );
    const allowTier2 = selectBestHirePlan(lowGradeState, auto, { gid: f.gid, availableCoins: 20000 });
    assert.equal(allowTier2?.tier, 2);
    assert.equal(allowTier2?.isPlaceholderFallback, false);
    assert.equal(allowTier2?.targetId, '2010');
});

test('selectBestDismissReplacePlan：占位员工不受 auto_dismiss=false 阻断；绝不因无特长候选辞退；关闭 auto_replace_placeholder 时不替换', t => {
    const f = fixture(t);
    const { selectBestDismissReplacePlan } = f.staff;

    const placeholders = {
        'emp:301': {
            employmentId: '301',
            uid: '6001',
            name: '占位好友',
            role: 1,
            source: 2,
            hiredAtMs: 1799990000000,
            endAtMs: 1800020000000,
            reason: 'no_specialty_fallback',
        },
    };
    const state = {
        employ: { capacity: 2, slots: [{ role: 1, count: 1, max: 0 }, { role: 2, count: 1, max: 0 }], activeBuffs: [] },
        employees: [
            { employmentId: '301', name: '占位好友', role: 1, expired: false, expireAtMs: 1800020000000, person: { source: 2, uid: '6001' }, buffs: [] },
            { employmentId: '302', name: '正式高阶', role: 2, expired: false, expireAtMs: 1800020000000, person: { source: 2, uid: '6002' }, buffs: [{ type: 4, grade: 3, effectValue: 300, name: '闪电跑堂', scopeKind: 2, scopeRole: 2 }] },
        ],
        candidates: [
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '无特长候选',
                person: { source: 2, uid: '7000' }, buffs: [], options: makeOptions(500, 900, 1500),
            },
            {
                type: 2, state: 1, staffCfgId: 0, workingJob: 0, name: '3级金卡候选',
                person: { source: 2, uid: '7001' },
                buffs: [{ type: 1, grade: 3, effectValue: 500, name: '日进斗金', scopeKind: 1, scopeRole: 0 }],
                options: makeOptions(1000, 1800, 3200),
            },
        ],
    };
    const autoDismissOff = {
        restaurant_auto_dismiss: false,
        restaurant_auto_replace_placeholder: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_limit: 10000,
        restaurant_coin_limit: 10000,
    };

    const plan = selectBestDismissReplacePlan(state, autoDismissOff, { gid: f.gid, availableCoins: 20000, placeholders });
    assert.ok(plan, '关闭 auto_dismiss 但开启 auto_replace_placeholder 时，应直接替换占位员工');
    assert.equal(plan.dismissEmploymentId, '301');
    assert.equal(plan.dismissPriority, 0);
    assert.equal(plan.dismissIsPlaceholder, true);
    assert.equal(plan.hire.targetId, '7001');

    // 关闭 restaurant_auto_replace_placeholder 后拒绝替换占位员工
    const planDisabled = selectBestDismissReplacePlan(
        state,
        { ...autoDismissOff, restaurant_auto_replace_placeholder: false },
        { gid: f.gid, availableCoins: 20000, placeholders },
    );
    assert.equal(planDisabled, null, '关闭 restaurant_auto_replace_placeholder 后不应替换占位员工');

    // 仅有无特长候选人时绝不触发任何解雇
    const noBuffOnlyState = { ...state, candidates: [state.candidates[0]] };
    assert.equal(
        selectBestDismissReplacePlan(noBuffOnlyState, { ...autoDismissOff, restaurant_auto_dismiss: true }, { gid: f.gid, availableCoins: 20000, placeholders }),
        null,
        '绝不因无特长候选人辞退任何员工',
    );
});

test('autoHire 端到端：空位无特长好友占位持久化 -> readSnapshot 标注 isPlaceholder -> 复核失败保持占位 -> 复核通过直接替换并派发通知', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_auto_replace_placeholder: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_duration_by_grade: true,
        restaurant_hire_hours_grade0: 6,
        restaurant_hire_hours_grade2: 12,
        restaurant_hire_hours_grade3: 24,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    }, { nowSec });

    const employerState = {
        max_staffs: 1,
        staffs: [],
        quotas: [
            { job: 1, count: 0, max: 0 },
            { job: 2, count: 0, max: 0 },
            { job: 3, count: 0, max: 1 },
        ],
    };
    const rawCandidates = [
        {
            cfg_id: 0,
            state: 1,
            working_job: 0,
            target: { gid: '9001', name: '无特长兜底好友', source: 2 },
            buffs: [],
            hire_costs: [{ tier_id: 1, wage: 600, hire_sec: 21600 }],
        },
    ];
    let nextId = 500;
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: employerState.staffs.flatMap(s => s.buffs || []) });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.dismissStaff = ({ employment_id }) => {
        const idx = employerState.staffs.findIndex(s => String(s.employment_id) === String(employment_id));
        const [removed] = employerState.staffs.splice(idx, 1);
        const q = employerState.quotas.find(x => x.job === removed.job);
        if (q) q.count = Math.max(0, q.count - 1);
        return { employment_id, refund: { id: 1034, count: 200 } };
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
            end_at: nowSec + cost.hire_sec,
            profile: cand.target,
            buffs: cand.buffs,
        };
        employerState.staffs.push(staff);
        const q = employerState.quotas.find(x => x.job === target.job);
        if (q) q.count += 1;
        return { results: [{ source: target.source, gid: target.target_id, code: 0, staff }], total_cost: { id: 1034, count: cost.wage } };
    };

    // 第 1 轮：无特长好友占位成功
    const r1 = await f.run();
    assert.equal(r1.ok, true);
    assert.equal(employerState.staffs.length, 1);
    const snap1 = await f.state.readSnapshot('work');
    assert.equal(snap1.serverNowMs, nowSec * 1000, 'readSnapshot 应透传 serverNowMs');
    assert.equal(snap1.employees[0].isPlaceholder, true, '无特长兜底好友应被标记 isPlaceholder=true');
    assert.equal(snap1.staffAutoStatus.status, 'placeholder_waiting');
    assert.equal(snap1.staffAutoStatus.reasonCode, 'placeholder_hired_waiting_replacement');
    assert.ok(f.pushed.some(n => n.type === 'restaurant_staff_hired' && /兜底占位/.test(n.title)), '应派发兜底占位通知');

    // 第 2 轮：出现高阶候选但在 verifyDismissStaff 复核瞬间变为 state=2 -> 保持占位员工不动
    let candFetchCount = 0;
    rawCandidates.push({
        cfg_id: 0,
        state: 1,
        working_job: 0,
        target: { gid: '9002', name: '高阶金卡好友', source: 2 },
        buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
        hire_costs: [{ tier_id: 3, wage: 3200, hire_sec: 86400 }],
    });
    f.handlers.candidates = () => {
        candFetchCount += 1;
        // 第 1 次 readSnapshot 返回 state=1，第 2 次 verifyDismissStaff 复核时返回 state=2
        if (candFetchCount === 2) {
            return { candidates: rawCandidates.map(c => c.target.gid === '9002' ? { ...c, state: 2 } : c) };
        }
        return { candidates: rawCandidates };
    };
    const r2 = await f.run();
    assert.equal(r2.ok, true, '占位替换复核失败不应作为严重异常抛错');
    assert.equal(f.sent('dismissStaff').length, 0, '复核失败时绝不能解雇占位员工');
    assert.equal(f.staff.getStaffAutoStatus(f.gid).reasonCode, 'replacement_candidate_unavailable');

    // 第 3 轮：复核通过 -> 即使 auto_dismiss=false 也直接替换占位员工并清理占位记录
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    const r3 = await f.run();
    assert.equal(r3.ok, true);
    assert.equal(f.sent('dismissStaff').length, 1);
    assert.equal(employerState.staffs.length, 1);
    assert.equal(String(employerState.staffs[0].profile.gid), '9002');
    const snap3 = await f.state.readSnapshot('work');
    assert.equal(snap3.employees[0].isPlaceholder, false, '替换完成后正式员工不再是占位');
    assert.equal(snap3.staffAutoStatus.status, 'replaced');
    assert.ok(f.pushed.some(n => n.type === 'restaurant_staff_hired' && /替换占位员工成功/.test(n.title)), '应派发替换占位员工成功通知');
});

test('autoHire 服务端结算滞后时按 +10s/+25s/+60s 短重试，3 次后落盘 candidate_refresh_delayed', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    }, { nowSec });

    f.handlers.employOverview = () => ({
        employer_state: { max_staffs: 2, staffs: [], quotas: [{ job: 1, count: 0, max: 0 }, { job: 2, count: 0, max: 0 }, { job: 3, count: 0, max: 1 }] },
        active_buffs: [],
    });
    // 候选人倒计时已归零（end_at <= nowSec）但服务端仍返回 state=3
    f.handlers.candidates = () => ({
        candidates: [{
            cfg_id: 0,
            state: 3,
            end_at: nowSec - 2,
            working_job: 0,
            target: { gid: '9501', name: '滞后刷新好友', source: 2 },
            buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
            hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }],
        }],
    });

    await f.run();
    assert.equal(f.staff.getStaffAutoStatus(f.gid).nextWakeAtMs, nowSec * 1000 + 10_000, '第 1 次滞后应安排 +10s 短重试');
    await f.run();
    assert.equal(f.staff.getStaffAutoStatus(f.gid).nextWakeAtMs, nowSec * 1000 + 25_000, '第 2 次滞后应安排 +25s 短重试');
    await f.run();
    assert.equal(f.staff.getStaffAutoStatus(f.gid).nextWakeAtMs, nowSec * 1000 + 60_000, '第 3 次滞后应安排 +60s 短重试');
    await f.run();
    assert.equal(f.staff.getStaffAutoStatus(f.gid).reasonCode, 'candidate_refresh_delayed', '3 次短重试后应停止短重试并标记 candidate_refresh_delayed');
});

test('autoHire 解雇占位成功但雇佣新候选失败时尝试补招或告警，且绝不重复解雇', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_auto_replace_placeholder: true,
        restaurant_dismiss_min_grade: 2,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    }, { nowSec });

    const employerState = {
        max_staffs: 1,
        staffs: [{
            staff_id: 1, employment_id: '801', cfg_id: 501, job: 1, can_change_job: true,
            end_at: nowSec + 18000,
            profile: { source: 1, gid: '0', name: '无特长机器人' },
            buffs: [],
        }],
        quotas: [{ job: 1, count: 1, max: 0 }, { job: 2, count: 0, max: 0 }, { job: 3, count: 0, max: 1 }],
    };
    const rawCandidates = [{
        cfg_id: 0, state: 1, working_job: 0,
        target: { gid: '9601', name: '目标金卡', source: 2 },
        buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
        hire_costs: [{ tier_id: 1, wage: 1000, hire_sec: 21600 }],
    }];
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: [] });
    f.handlers.candidates = () => ({ candidates: rawCandidates });
    f.handlers.dismissStaff = ({ employment_id }) => {
        employerState.staffs.length = 0;
        employerState.quotas[0].count = 0;
        // 模拟解雇刚完成，目标候选人瞬间被抢走（state=2），导致雇佣前复核失败
        rawCandidates[0].state = 2;
        return { employment_id, refund: { id: 1034, count: 100 } };
    };

    const res = await f.run();
    assert.equal(res.ok, true, '解雇后雇佣失败被安全捕获为 replace_hire_failed_after_dismiss');
    assert.equal(f.sent('dismissStaff').length, 1, '绝不重复解雇');
    assert.equal(f.staff.getStaffAutoStatus(f.gid).reasonCode, 'replace_hire_failed_after_dismiss');
    assert.ok(f.pushed.some(n => n.type === 'restaurant_staff_blocked' && /补招失败/.test(n.title)), '应派发补招失败告警通知');
    assert.equal(f.staff.getActiveTargetCooldowns(f.gid, nowSec * 1000).has('f:9601'), true, '失败目标应进入 3 分钟冷却');
});

test('autoHire 空岗雇佣时首位候选复核报价变化，跳过失效候选并顺位雇佣下一位', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    }, { nowSec });

    const employerState = {
        max_staffs: 1,
        staffs: [],
        quotas: [{ job: 1, count: 0, max: 0 }, { job: 2, count: 0, max: 0 }, { job: 3, count: 0, max: 1 }],
    };
    let candidateCalls = 0;
    f.handlers.employOverview = () => ({ employer_state: employerState, active_buffs: [] });
    f.handlers.candidates = () => {
        candidateCalls += 1;
        // 首次快照返回高阶候选 9701（报价 1000），复核时 9701 报价跳变为 1200，应顺位雇佣 9702
        const firstWage = candidateCalls === 1 ? 1000 : 1200;
        return {
            candidates: [
                {
                    cfg_id: 0,
                    state: 1,
                    working_job: 0,
                    target: { gid: '9701', name: '报价波动好友', source: 2 },
                    buffs: [{ type: 1, grade: 3, effect_value: 500, name: '日进斗金', scope_kind: 1, scope_role: 0 }],
                    hire_costs: [{ tier_id: 1, wage: firstWage, hire_sec: 21600 }],
                },
                {
                    cfg_id: 0,
                    state: 1,
                    working_job: 0,
                    target: { gid: '9702', name: '顺位候选好友', source: 2 },
                    buffs: [{ type: 2, grade: 2, effect_value: 300, name: '招财进宝', scope_kind: 1, scope_role: 0 }],
                    hire_costs: [{ tier_id: 1, wage: 900, hire_sec: 21600 }],
                },
            ],
        };
    };
    f.handlers.hire = ({ targets }) => {
        const target = targets[0];
        const hiredGid = String(target.target_id);
        const hiredName = hiredGid === '9702' ? '顺位候选好友' : '报价波动好友';
        employerState.staffs.push({
            staff_id: 2,
            employment_id: '902',
            cfg_id: 0,
            job: target.job,
            can_change_job: true,
            end_at: nowSec + 21600,
            profile: { source: 2, gid: hiredGid, name: hiredName },
            buffs: [],
        });
        employerState.quotas.find(q => q.job === target.job).count = 1;
        return {
            total_cost: { id: 1034, count: 900 },
            results: [{
                code: 0,
                source: 2,
                gid: hiredGid,
                staff: {
                    staff_id: 2,
                    employment_id: '902',
                    cfg_id: 0,
                    job: target.job,
                    end_at: nowSec + 21600,
                    profile: { source: 2, gid: hiredGid, name: hiredName },
                },
            }],
        };
    };

    const res = await f.run();
    assert.equal(res.ok, true, '复核报价变化不应抛错触发退避');
    assert.equal(f.sent('hire').length, 1, '仅应发送 1 次真实 hire RPC');
    assert.equal(String(f.sent('hire')[0].targets[0].target_id), '9702', '应跳过 9701 并雇佣 9702');
    assert.equal(f.staff.getStaffAutoStatus(f.gid).status, 'hired', '顺位雇佣成功后状态应为 hired');
    assert.ok(f.logs.some(entry => entry.meta?.event === 'restaurant_auto_hire' && entry.meta?.result === 'ok'), '日志应记录自动雇佣完成');
});

test('autoHire 连续遇到报价或候选变化且无其他可雇候选时优雅返回 changed=false 不抛错', async t => {
    const nowSec = 1800000000;
    const f = fixture(t, {
        restaurant_auto_hire: true,
        restaurant_auto_dismiss: false,
        restaurant_hire_allow_no_buff: true,
        restaurant_hire_roles: [1, 2, 3],
        restaurant_hire_hours: 6,
        restaurant_hire_limit: 50000,
        restaurant_coin_limit: 50000,
        restaurant_coin_daily: 100000,
        restaurant_coin_reserve: 1000,
    }, { nowSec });

    let candidateCalls = 0;
    f.handlers.employOverview = () => ({
        employer_state: {
            max_staffs: 1,
            staffs: [],
            quotas: [{ job: 1, count: 0, max: 0 }, { job: 2, count: 0, max: 0 }, { job: 3, count: 0, max: 1 }],
        },
        active_buffs: [],
    });
    f.handlers.candidates = () => {
        candidateCalls += 1;
        // 每次选人后复核都看到候选已不可雇佣（state=2），形成报价/候选持续漂移
        return {
            candidates: [{
                cfg_id: 0,
                state: candidateCalls % 2 === 1 ? 1 : 2,
                working_job: 0,
                target: { gid: '9801', name: '持续波动好友', source: 2 },
                buffs: [{ type: 1, grade: 2, effect_value: 200, name: '招财进宝', scope_kind: 1, scope_role: 0 }],
                hire_costs: [{ tier_id: 1, wage: 800, hire_sec: 21600 }],
            }],
        };
    };

    const res = await f.run();
    assert.equal(res.ok, true, '候选持续漂移不应抛错触发巡查退避');
    assert.equal(f.sent('hire').length, 0, '复核未通过时不得发送 hire RPC');
    assert.ok(f.logs.some(entry => entry.meta?.event === 'restaurant_auto_hire' && entry.meta?.result === 'skipped' && /员工报价或候选已变化/.test(entry.msg)), '日志应记录跳过且包含明确原因');
    assert.equal(f.logs.some(entry => entry.meta?.result === 'error'), false, '不应记为失败或触发巡查退避');
});
