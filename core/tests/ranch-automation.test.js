const test = require('node:test');
const assert = require('node:assert/strict');

const { RANCH_AUTOMATION_DEFAULTS, RANCH_FEED_STAGES, RANCH_FRIEND_ACTION_KEYS, RANCH_NEAR_HARVEST_MS, RANCH_SWITCH_KEYS, RANCH_ANIMAL_OPTIONS, RANCH_STRATEGIES, RANCH_FALLBACK_STRATEGIES, normalizeRanchSetting } = require('../dist/config/ranch-automation');

// 桩件只覆盖 automation 模块在 require 期绑定的依赖，全部使用固定数据，不连服务端。
function loadAutomation({ automation = {}, unlocked = true, taskState = { doneToday: true, nextCheckAt: 0 }, shareState = { doneToday: true, nextCheckAt: 0 }, goods = {}, raw = { cells: { facilities: [] } }, prepareAction = async () => ({ skipped: true }), operate = async () => ({ status: 'skipped' }), stateDeps = {}, friendDeps = {}, cubs = null, giantBook = async () => [], logs = [] } = {}) {
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    // 测试夹具只声明关心的字段；补齐总开关默认值（原地写入，保证用例后续修改同一对象能生效），
    // 真正的门控用例再显式传 false。
    if (typeof automation.ranch_enabled !== 'boolean') automation.ranch_enabled = true;
    if (typeof automation.ranch_own_enabled !== 'boolean') automation.ranch_own_enabled = true;
    if (typeof automation.ranch_friend_enabled !== 'boolean') automation.ranch_friend_enabled = false;
    if (typeof automation.ranch_reward_enabled !== 'boolean') automation.ranch_reward_enabled = true;
    mock('config/gameConfig', { getShopGoodsById: id => goods[id] });
    // automation 在 require 期就解构了这两个函数，所以这里必须让它按需读取，测试才能注入名单。
    // 牧场黑名单已与农场好友黑名单拆分（上游 PR#163），桩件必须用 getRanchFriendBlacklist，
    // 否则黑名单过滤会静默失效、断言假通过。
    mock('models/store', {
        getAutomation: () => automation,
        getRanchFriendBlacklist: () => friendDeps.blacklist?.() ?? [],
        addRanchFriendToBlacklist: (_accountId, gid) => {
            friendDeps.onAutoBlacklist?.(Number(gid));
            return friendDeps.autoBlacklistResult?.() ?? true;
        },
    });
    // 与真实 transport 一致地把巡查体跑一遍，让路时序才可以被断言。
    mock('services/ranch/transport', { isUnlocked: () => unlocked, inScene: async (work) => work({}) });
    mock('services/ranch/state', {
        loadRaw: async () => raw,
        // 设施升级用例需要注入带 moduleType 的设施快照，其余用例保持空设施。
        snapshot: () => stateDeps.snapshot?.() ?? ({ facilities: [], serverTime: 1_800_000_000_000 }),
        inventory: () => stateDeps.inventory?.() ?? [],
        catalog: async () => ({ goods: stateDeps.catalog?.() ?? [] }),
        market: async () => stateDeps.market?.() ?? { opened: true, present: true, periodDay: 1, roundIndex: 1, goods: [] },
        // 集市轮次与 market 桩保持同一场次，否则兑换阶段会按「场次已变化」整段跳过。
        readMarketRotation: async () => stateDeps.rotation?.() ?? { shop_id: 7, period_day: '1', round_index: 1,
            shop_start_time: 1_799_000_000, shop_end_time: 1_801_000_000, present: true },
        balance: (bag, id) => stateDeps.balance?.(bag, id) ?? { total: '0', locked: '0' },
        // 21 级待激活棚：默认没有，需要解锁的用例自己提供。
        shedAwaitingActivation: raw => stateDeps.shed?.(raw) ?? null,
        // 设施通知过滤用：只有 state=3 的一级棚才算「待激活」。
        isPendingShed: facility => (stateDeps.isPendingShed ?? (f => f?.module_type === 7 && f?.facility_id === 6002001 && f?.state === 3))(facility),
    });
    mock('services/ranch/model', { cubMap: cubs ? new Map(cubs) : new Map(), quantity: v => Number(v) });
    mock('services/ranch/actions', { prepareAction, operate });
    // 自动点亮巨大图鉴只在明确进入该策略时读取；其它策略用例保持空实现。
    mock('services/ranch/book', { getGiantBookEntries: giantBook });
    mock('services/ranch/daily', { getTaskRoutineState: () => taskState, getShareRoutineState: () => shareState, getBenefitRoutineState: () => ({ doneToday: true, nextCheckAt: 0 }), claimTasks: async () => {}, claimShare: async () => {}, claimBenefit: async () => {}, markTasksChanged: () => {} });
    mock('services/ranch/operation-state', { forCurrentAccount: () => ({ reserved: () => 0 }) });
    mock('services/ranch/context', { getAmbientSendContext: () => null, runWithSendContext: (_ctx, run) => run() });
    // 黑名单不再由子进程直接写库：改为向主进程发消息（上游 #167）。
    mock('services/friend/gid-manager', {
        postToMaster: payload => {
            friendDeps.onPostToMaster?.(payload);
            return friendDeps.postToMasterResult?.() ?? true;
        },
    });
    // 牧场好友名单改为按 global_scene_id=2 独立同步（上游 #160），不再复用农场名单。
    mock('services/ranch/friend-roster', {
        getRanchFriendList: async (checkpoint) => {
            friendDeps.onRosterCall?.();
            const roster = friendDeps.roster?.() ?? [];
            // 名单同步会分批回调 checkpoint，让路时序用例需要它被真实触发一次。
            checkpoint?.(true);
            return roster;
        },
        // 批量刷新好友状态：默认把结果原样回填并返回被核对的 GID。
        refreshRanchFriendStatus: async (friends, start) => {
            friendDeps.onStatusRefresh?.(friends, start);
            return friendDeps.refreshStatus?.(friends) ?? [];
        },
    });
    mock('services/ranch/friends', {
        getInteractionTimes: async () => friendDeps.times?.() ?? { stroke: 1, steal: 1, cleanFriend: 1, putMosquito: 1 },
        // 0 表示当天次数未用完；让路/停排测试靠它区分「能不能排进巡查」。
        getInteractionQuotaResetAt: action => friendDeps.quotaReset?.(action) ?? 0,
        automateFriend: async (gid, _enabled, _shouldYield, _onOutcome, progress) => {
            friendDeps.onVisit?.(gid);
            // 让用例模拟「不是好友」被服务端拒绝：抛 EnterHomestead 网关错误。
            const reject = friendDeps.reject?.(gid);
            if (reject) {
                throw Object.assign(new Error(reject.message ?? '不是好友'), {
                    name: 'GatewayError', serviceName: 'gamepb.visitpb.VisitService',
                    methodName: 'EnterHomestead', code: reject.code,
                    errorMessage: reject.errorMessage ?? reject.message ?? '不是好友',
                });
            }
            return friendDeps.visit?.(progress, gid) ?? { times: {}, results: [], yielded: false };
        },
    });
    mock('utils/utils', {
        getServerTimeSec: () => friendDeps.nowSec?.() ?? 1_800_000_000,
        log: (tag, message) => logs.push({ tag, message }),
        // 状态刷新之间的随机间隔在测试里直接跳过，避免用例变慢。
        randomDelay: async () => {},
    });
    const id = require.resolve('../dist/services/ranch/automation');
    delete require.cache[id];
    return require(id);
}

test('牧场自动化默认只开领取类动作，会改状态的动作全部关闭', () => {
    const actions = ['ranch_buy', 'ranch_upgrade', 'ranch_grass_buy', 'ranch_sell', 'ranch_fill_cans', 'ranch_feed_normal', 'ranch_feed_organic', 'ranch_harvest', 'ranch_produce', 'ranch_clean', 'ranch_grass', 'ranch_market_organic', 'ranch_market_organic_poop', 'ranch_market_organic_pinecone', 'ranch_lab_auto', 'ranch_shine_stock', 'ranch_decor_place', 'ranch_friend_steal', 'ranch_friend_produce', 'ranch_friend_clean', 'ranch_friend_mosquito'];
    assert.deepEqual(actions.filter(key => RANCH_AUTOMATION_DEFAULTS[key] !== false), []);
    assert.deepEqual(actions.filter(key => !RANCH_SWITCH_KEYS.includes(key)), [], '每个自动动作都必须有对应开关');
    // 领取类动作只是把已达标奖励收下，不改账号其它状态，保持默认开启。
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_task, true);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_decor_gift, true);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_share, true);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_illustrated, true, '补领图鉴奖励属于领取类，默认开启');
    // 上游把动作默认值全改成 true，本项目坚持保守默认，不受其影响。
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_grass_threshold_percent, 20, '牧草补满阈值默认 20%');
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_giant_book_fallback, 'level');
});

test('罐头使用时机：两种罐头各一套开关，四种取值都写入配置', () => {
    assert.deepEqual([...RANCH_FEED_STAGES], ['any', 'longest', 'to_production', 'near_harvest']);
    // 快收获窗口固定 10 分钟，前端提示与唤醒计算都按这个常量走，不能各写一份。
    assert.equal(RANCH_NEAR_HARVEST_MS, 10 * 60_000);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_feed_normal_stage, 'longest');
    // 有机罐头更贵，默认留到快收获时用，避免时长被收获重置。
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_feed_organic_stage, 'near_harvest');
    for (const key of ['ranch_feed_normal_stage', 'ranch_feed_organic_stage']) {
        for (const stage of RANCH_FEED_STAGES) assert.equal(normalizeRanchSetting(key, stage), stage);
        // 旧的两态取值之外一律拒绝，否则后端会存进一个 matchesFeedStage 认不出的字符串。
        for (const bad of ['', 'near_harvest ', 'to_production_x', null, 1]) {
            assert.throws(() => normalizeRanchSetting(key, bad), /罐头使用时机/, `${key} 应拒绝 ${JSON.stringify(bad)}`);
        }
    }
    // 时机是字符串枚举，不能混进布尔开关清单里，否则会被当成可切换的动作。
    assert.ok(!RANCH_SWITCH_KEYS.includes('ranch_feed_organic_stage'));
});

test('牧场设置只接受已登记开关与范围内的取值', () => {
    assert.throws(() => normalizeRanchSetting('ranch_strategy', 'random'), /养殖策略/);
    for (const strategy of RANCH_STRATEGIES) assert.equal(normalizeRanchSetting('ranch_strategy', strategy), strategy);
    for (const fallback of RANCH_FALLBACK_STRATEGIES) {
        assert.equal(normalizeRanchSetting('ranch_bag_fallback', fallback), fallback);
        assert.equal(normalizeRanchSetting('ranch_giant_book_fallback', fallback), fallback);
    }
    assert.throws(() => normalizeRanchSetting('ranch_giant_book_fallback', 'bag_priority'), /养殖策略/);
    for (const value of [0, 1.5, 61, 'x']) assert.throws(() => normalizeRanchSetting('ranch_check_minutes', value), /巡查间隔/);
    assert.equal(normalizeRanchSetting('ranch_check_minutes', 7), 7);
    // 牧草补满阈值：1–100 的整数百分比，越界或非整数都要拒绝。
    for (const value of [0, 1.5, 101, 'x']) assert.throws(() => normalizeRanchSetting('ranch_grass_threshold_percent', value), /阈值/);
    assert.equal(normalizeRanchSetting('ranch_grass_threshold_percent', 20), 20);
    assert.equal(normalizeRanchSetting('ranch_grass_threshold_percent', 100), 100);
    assert.throws(() => normalizeRanchSetting('ranch_harvest', 'yes'), /布尔值/);
    // 窝/棚 由 husbandry_type 决定，指定错栏位的动物必须拒绝。
    const coop = RANCH_ANIMAL_OPTIONS.find(a => a.kind === '窝');
    const shed = RANCH_ANIMAL_OPTIONS.find(a => a.kind === '棚');
    assert.ok(coop && shed, '官方动物表需同时存在窝与棚');
    assert.throws(() => normalizeRanchSetting('ranch_shed_animal', coop.value), /窝或棚/);
    assert.equal(normalizeRanchSetting('ranch_shed_animal', shed.value), shed.value);
    assert.equal(normalizeRanchSetting('ranch_coop_animal', 0), 0, '不购买始终可用');
});

test('补栏选种按策略过滤：仅可用、金券计价、栏位匹配的幼崽才参与', () => {
    const goods = { 1: { conds: 'level:12' }, 2: { conds: 'level:30' }, 3: { conds: 'level:40' } };
    const base = { available: true, price: { id: 1007, count: '100' }, animal: { id: 1, enable_flag: true, husbandry_type: '窝' } };
    const candidates = [
        { ...base, id: 1, animal: { ...base.animal, id: 1 }, requiredLevel: 12 },
        { ...base, id: 2, animal: { ...base.animal, id: 2 }, requiredLevel: 30 },
        // 棚用幼崽、点券计价、不可买：三种情况都不该被选中
        { ...base, id: 3, animal: { ...base.animal, id: 3, husbandry_type: '棚' }, requiredLevel: 40 },
        { ...base, id: 4, price: { id: 1001, count: '100' }, requiredLevel: 50 },
        { ...base, id: 5, available: false, requiredLevel: 60 },
    ];
    const level = loadAutomation({ goods });
    assert.equal(level.selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS }, 1).id, 2, 'level 策略取等级最高的可用窝用幼崽');
    assert.equal(level.selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS, ranch_strategy: 'preferred', ranch_coop_animal: 1 }, 1).id, 1);
    assert.equal(level.selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS, ranch_strategy: 'preferred', ranch_coop_animal: 3 }, 1), undefined, '指定动物不匹配栏位时不退而求其次');
    assert.equal(level.selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS, ranch_strategy: 'giant_book', ranch_giant_book_fallback: 'preferred', ranch_coop_animal: 1 }, 1).id, 1, '巨大图鉴无目标时按自己的回退字段选择指定动物');
    assert.equal(level.selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS, ranch_strategy: 'preferred', ranch_coop_animal: 4 }, 1), undefined, '指定非金券商品时拒绝');
    const shed = loadAutomation({ goods }).selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS }, 2);
    assert.equal(shed?.animal.husbandry_type, '棚', 'kind=2 只看棚用幼崽');
    const fallback = loadAutomation({ goods }).selectAnimal(candidates, { ...RANCH_AUTOMATION_DEFAULTS, ranch_strategy: 'bag_priority', ranch_bag_fallback: 'level' }, 1);
    assert.equal(fallback.id, 2, '背包优先无货时按回退策略选种');
});

test('补栏按窝/棚背包优先顺序放养，放满即停，缺额才进商店', async () => {
    // cubMap 决定幼崽适用哪种设施：60001/60002 是窝用，70001 是棚用。
    const cubs = [
        [60001, { id: 60001, husbandry_type: '窝', name: '窝幼崽甲' }],
        [60002, { id: 60002, husbandry_type: '窝', name: '窝幼崽乙' }],
        [70001, { id: 70001, husbandry_type: '棚', name: '棚幼崽' }],
    ];
    const stock = () => [
        { id: 60001, animalId: 60001, count: '2', locked: false },
        { id: 60002, animalId: 60002, count: '5', locked: false },
        { id: 70001, animalId: 70001, count: '9', locked: false },
    ];
    const runCase = async (automation) => {
        const places = [];
        // 棚已住满（3/3）不参与补栏，只有窝（2/5）有空位。
        // animals/shelves 必须给空数组：updateDeadline 会直接遍历它们。
        const raw = { bag: {}, cells: { facilities: [
            { instance_id: '501', state: 1, ranch: { husbandry_type: 1, capacity: 5, animal_count: 2, animals: [], shelves: [] } },
            { instance_id: '502', state: 1, ranch: { husbandry_type: 2, capacity: 3, animal_count: 3, animals: [], shelves: [] } },
        ] } };
        const level = loadAutomation({
            automation: { ranch_buy: true, ranch_check_minutes: 30, ...automation },
            raw,
            cubs,
            stateDeps: {
                inventory: stock,
                // available() 走 balance 结算，幼崽库存也要从这里返回，否则可用量恒为 0。
                balance: (_bag, id) => ({ total: String(stock().find(item => item.id === id)?.count ?? '0'), locked: '0' }),
                catalog: () => [],
            },
            prepareAction: async action => ({ label: action, skipped: false, costItems: [], rewards: [], expected: {} }),
            operate: async (action, input) => {
                if (action !== 'place') return { status: 'ok' };
                places.push({ itemId: input.itemId, count: input.count });
                const pen = raw.cells.facilities.find(f => String(f.instance_id) === String(input.ranchId));
                pen.ranch.animal_count += input.count;
                return { status: 'ok' };
            },
        });
        await level.run({ farmDeadline: () => Infinity });
        return places;
    };

    // 乙优先但空位只有 3：按空位截断，库存 5 只不会超放。
    assert.deepEqual(await runCase({ ranch_strategy: 'bag_priority', ranch_coop_cub_priority: [60002, 60001] }),
        [{ itemId: 60002, count: 3 }], '按配置顺序放养，并按剩余空位截断');
    // 甲优先：库存 2 只先放完，剩 1 个空位继续放下一个优先级的幼崽。
    assert.deepEqual(await runCase({ ranch_strategy: 'bag_priority', ranch_coop_cub_priority: [60001, 60002] }),
        [{ itemId: 60001, count: 2 }, { itemId: 60002, count: 1 }], '库存放完自动轮到下一优先级');
    // 未配置顺序时按等级从高到低，不因缺配置而放弃放养。
    assert.deepEqual(await runCase({ ranch_strategy: 'bag_priority' }),
        [{ itemId: 60002, count: 3 }], '未配置顺序时退化为等级从高到低');
    // 非背包优先策略不消费背包，只按商店选中的动物补栏（商店无货则不放养）。
    assert.deepEqual(await runCase({ ranch_strategy: 'level' }), [], '指定动物策略不放养背包里的其它幼崽');
});

test('未解锁或全部开关关闭时不排入牧场巡查', () => {
    assert.equal(loadAutomation({ unlocked: false, automation: { ranch_harvest: true } }).getRoutineState().doneToday, true, '牧场未解锁不得发起巡查');
    assert.equal(loadAutomation({ automation: {} }).getRoutineState().doneToday, true, '一个自动动作都没开就不该跑');
    assert.equal(loadAutomation({ automation: { ranch_grass_buy: true } }).getRoutineState().doneToday, true, '子开关（牧草购买）不足以启动巡查');
    assert.equal(loadAutomation({ automation: { ranch_harvest: true } }).getRoutineState().doneToday, false);
    assert.equal(loadAutomation({ automation: { ranch_task: true }, taskState: { doneToday: false, nextCheckAt: 0 } }).getRoutineState().doneToday, false, '到点的任务领取需要排入巡查');
    assert.equal(loadAutomation({ automation: { ranch_task: true }, taskState: { doneToday: true, nextCheckAt: 0 } }).getRoutineState().doneToday, true, '当日已领完则不再排入');
    assert.equal(loadAutomation({ automation: { ranch_share: true }, shareState: { doneToday: false, nextCheckAt: Date.now() + 60_000 } }).getRoutineState().doneToday, true, '分享未到点则不再排入');
});

test('农场到期时牧场巡查让路，按重进场间隔而不是巡查周期排队', async () => {
    const logs = [];
    const level = loadAutomation({
        automation: { ranch_harvest: true, ranch_clean: true, ranch_check_minutes: 30 },
        logs,
        // 每个动作都返回「本轮跳过」，让巡查推进到下一个动作，触发第二个动作前的让路检查。
        prepareAction: async () => ({ skipped: true }),
    });
    const before = Date.now();
    await level.run({ farmDeadline: () => Date.now() - 1 });
    const { doneToday, nextCheckAt } = level.getRoutineState();
    assert.equal(doneToday, false, '让路不是做完，不能标记当日已完成');
    assert.ok(nextCheckAt >= before + 19_000 && nextCheckAt <= before + 21_000,
        `让路后应在 20 秒重进场窗口内，实际 ${nextCheckAt - before}ms`);
    assert.deepEqual(logs.filter(row => row.tag === '牧场'), [], '让路不是失败，不该记成巡查失败日志');
});

test('牧草余量不超过阈值就补满：等于阈值也补，超过阈值才不动', async () => {
    const mkFacility = (instanceId, feedCount) => ({
        instance_id: instanceId, state: 1, capacity: 100,
        feed_machine: { feed_count: feedCount },
    });
    const runCase = async (feedCount, thresholdPercent, grassStock) => {
        const calls = [];
        const raw = { bag: {}, cells: { facilities: [mkFacility(5001, feedCount)] } };
        const level = loadAutomation({
            automation: { ranch_grass: true, ranch_grass_threshold_percent: thresholdPercent, ranch_check_minutes: 30 },
            raw,
            prepareAction: async action => ({ label: action, skipped: false, costItems: [], expected: {} }),
            operate: async (action, input) => { calls.push({ action, input }); return { status: 'ok' }; },
            stateDeps: {
                balance: (_bag, id) => ({ total: String(id === 7001 ? grassStock : 0), locked: '0' }),
                inventory: () => [],
            },
        });
        await level.run({ farmDeadline: () => Infinity });
        return calls.filter(call => call.action === 'addGrass');
    };

    // 存量 30% > 阈值 20%：不补。
    assert.deepEqual(await runCase(30, 20, 100), [], '存量超过阈值不应补牧草');
    // 存量正好 20% = 阈值：上游 PR#179 把判据从 >= 改成 >，等于阈值时按「不超过」补满。
    const boundary = await runCase(20, 20, 100);
    assert.equal(boundary.length, 1, '余量正好等于阈值时应当补草');
    assert.equal(boundary[0].input.count, 80, '补到容量上限而不是按百分比补');
    // 存量 10% < 阈值 20%：补满缺口 90，库存充裕。
    const added = await runCase(10, 20, 100);
    assert.equal(added.length, 1, '低于阈值应补一次');
    assert.equal(added[0].input.count, 90, '应一次补足到容量上限');
    // 库存只有 40 时补 40，不超发。
    const limited = await runCase(10, 20, 40);
    assert.equal(limited[0].input.count, 40, '库存不足时按实际库存补');
    // 阈值设为 5%：存量 10% 达到阈值，同样不补。
    assert.deepEqual(await runCase(10, 5, 100), [], '阈值越低越保守，达到阈值不补');
});

// 集市已拆成「便便 7002 / 松果 1008」两个独立开关并各自按到访通知排队，用例覆盖两种货币各自的目标奖励。
test('仓鼠集市按双货币兑换有机化肥：优先顺序、余额不足不超兑、非目标商品跳过', async () => {
    const good = (id, rewardId, priceId, priceCount, remaining) => ({
        id, available: true, remaining,
        reward: { id: rewardId, count: '1' },
        price: { id: priceId, count: priceCount },
    });
    const runCase = async ({ goods, balances, switches = { ranch_market_organic_poop: true, ranch_market_organic_pinecone: true } }) => {
        const calls = [];
        const level = loadAutomation({
            automation: { ...switches, ranch_check_minutes: 30 },
            raw: { bag: {}, cells: { facilities: [] } },
            stateDeps: {
                market: () => ({ opened: true, present: true, periodDay: 1, roundIndex: 1, goods }),
                balance: (_bag, id) => ({ total: String(balances[id] ?? 0), locked: '0' }),
            },
            // 只有目标商品的报价放行，其余按 prepareAction 的奖励校验在 act 内被跳过。
            prepareAction: async (action, input) => {
                const item = goods.find(g => g.id === input.goodsId);
                return { label: action, skipped: false, costItems: [{ id: item.price.id, count: String(Number(item.price.count) * input.count) }], rewards: [{ id: item.reward.id, count: String(input.count) }], expected: {} };
            },
            operate: async (action, input) => { calls.push(input); return { status: 'ok' }; },
        });
        await level.run({ farmDeadline: () => Infinity });
        return calls.map(call => ({ goodsId: call.goodsId, count: call.count }));
    };

    // 便便 7002：4 小时(80012) 优先于 1 小时(80011)。
    const poop = await runCase({
        goods: [good(11, 80011, 7002, '2', 10), good(12, 80012, 7002, '2', 10)],
        balances: { 7002: 40 },
    });
    assert.deepEqual(poop[0], { goodsId: 12, count: 10 }, '便便先兑 4 小时商品');
    assert.deepEqual(poop[1], { goodsId: 11, count: 10 }, '便便再兑 1 小时商品');

    // 松果 1008：4 小时(80013) 优先级最高。
    const pinecone = await runCase({
        goods: [good(21, 80012, 1008, '1', 5), good(22, 80013, 1008, '1', 5)],
        balances: { 1008: 20 },
    });
    assert.deepEqual(pinecone[0], { goodsId: 22, count: 5 }, '松果先兑 4 小时商品');
    assert.deepEqual(pinecone[1], { goodsId: 21, count: 5 }, '松果再兑次优先商品');

    // 余额只够 2 件：按余额向下取整，不按限购 10 超兑。
    const limited = await runCase({ goods: [good(12, 80012, 7002, '2', 10)], balances: { 7002: 5 } });
    assert.deepEqual(limited, [{ goodsId: 12, count: 2 }], '按余额向下取整，不得超兑');

    // 非便便/松果计价（金券 1001）的商品一律跳过。
    const wrongCurrency = await runCase({ goods: [good(12, 80012, 1001, '1', 10)], balances: { 7002: 100 } });
    assert.deepEqual(wrongCurrency, [], '非集市货币计价商品一律跳过');

    // 非目标奖励（普通化肥 7003）不得兑换。
    const wrongReward = await runCase({ goods: [good(12, 7003, 7002, '1', 10)], balances: { 7002: 100 } });
    assert.deepEqual(wrongReward, [], '非目标奖励一律跳过');

    // 只开便便兑换：松果商品即便有余额也不兑。
    const poopOnly = await runCase({
        goods: [good(12, 80012, 7002, '1', 5), good(22, 80013, 1008, '1', 5)],
        balances: { 7002: 20, 1008: 20 },
        switches: { ranch_market_organic_poop: true, ranch_market_organic_pinecone: false },
    });
    assert.deepEqual(poopOnly, [{ goodsId: 12, count: 5 }], '只开便便时不得兑松果商品');

    // 只开松果兑换：便便商品即便有余额也不兑。
    const pineconeOnly = await runCase({
        goods: [good(12, 80012, 7002, '1', 5), good(22, 80013, 1008, '1', 5)],
        balances: { 7002: 20, 1008: 20 },
        switches: { ranch_market_organic_poop: false, ranch_market_organic_pinecone: true },
    });
    assert.deepEqual(pineconeOnly, [{ goodsId: 22, count: 5 }], '只开松果时不得兑便便商品');

    // 两项都关：即使旧总开关开着也不兑（总开关只用于迁移旧配置）。
    const bothOff = await runCase({
        goods: [good(12, 80012, 7002, '1', 5), good(22, 80013, 1008, '1', 5)],
        balances: { 7002: 20, 1008: 20 },
        switches: { ranch_market_organic: true, ranch_market_organic_poop: false, ranch_market_organic_pinecone: false },
    });
    assert.deepEqual(bothOff, [], '两项独立开关都关时不得兑换');
});

test('集市开关默认关闭时不排入巡查，到访通知可立刻重新排队', async () => {
    // 旧总开关不再单独生效：任意一种货币的独立开关打开即排入巡查。
    const level = loadAutomation({
        automation: { ranch_market_organic_poop: true },
        stateDeps: { market: () => ({ opened: true, present: true, goods: [] }) },
    });
    assert.equal(level.getRoutineState().doneToday, false, '便便兑换开关打开且有待查标记时排入巡查');
    // 只开松果兑换同样能排入巡查。
    assert.equal(loadAutomation({ automation: { ranch_market_organic_pinecone: true } }).getRoutineState().doneToday, false, '松果兑换开关打开时同样排入巡查');
    // 仅旧总开关为 true、两项独立开关显式关闭时不得排入巡查。
    assert.equal(loadAutomation({ automation: { ranch_market_organic: true, ranch_market_organic_poop: false, ranch_market_organic_pinecone: false } }).getRoutineState().doneToday, true,
        '两项独立开关都关时不排入巡查');
    // 同一场次重复推送不重复唤醒；换一轮次才唤醒。
    const rotation = { shop_id: 7, period_day: 1, round_index: 1, shop_start_time: 1_799_000_000, shop_end_time: 1_801_000_000, present: true };
    assert.equal(level.noteMarketVisit(rotation), true, '首次到访通知应唤醒例程');
    assert.equal(level.noteMarketVisit(rotation), false, '同一场次重复通知不重复唤醒');
    assert.equal(level.noteMarketVisit({ ...rotation, round_index: 2 }), true, '换轮次应重新唤醒');
    level.resetSchedule();
    assert.equal(level.getRoutineState().nextCheckAt, 0, '重置后立刻复查');
    assert.equal(loadAutomation({ automation: {} }).getRoutineState().doneToday, true, '未开集市且无其它动作时不巡查');
});

test('旧配置只有总开关时迁移成便便与松果两个独立开关', () => {
    const { migrateRanchMarketAutomation } = require('../dist/config/ranch-automation');
    // 旧配置：只有总开关，两个新字段缺失 → 都继承总开关的值。
    assert.deepEqual(migrateRanchMarketAutomation({ ranch_market_organic: true }),
        { ranch_market_organic: true, ranch_market_organic_poop: true, ranch_market_organic_pinecone: true }, '旧总开关为 true 时两个新开关都被填充');
    assert.deepEqual(migrateRanchMarketAutomation({ ranch_market_organic: false, ranch_market_organic_poop: true }),
        { ranch_market_organic: false, ranch_market_organic_poop: true, ranch_market_organic_pinecone: false }, '已明确设置的新开关优先，不被旧总开关覆盖');
    // 没有总开关时不做任何填充，避免给新账号凭空开启兑换。
    assert.deepEqual(migrateRanchMarketAutomation({ ranch_grass: true }), { ranch_grass: true }, '缺少旧总开关时不填充');
});

// 设施升级拆成「窝棚(6/7) / 牧草机(8)」两个开关：迁移规则、动作执行与升级结束唤醒都按设施类型判定。
const UPGRADE_SERVER_TIME_MS = 1_800_000_000_000;
const upgradeFacility = (id, moduleType, overrides = {}) => ({
    id, moduleType, active: true, state: 1, upgradeState: 0, upgradeEndTime: 0,
    next: { available: true }, ...overrides,
});
const UPGRADE_FACILITIES = [upgradeFacility('101', 6), upgradeFacility('102', 7), upgradeFacility('103', 8)];

function loadUpgradeAutomation(switches, facilities = UPGRADE_FACILITIES) {
    const calls = [];
    const level = loadAutomation({
        automation: { ranch_check_minutes: 30, ...switches },
        raw: { bag: {}, cells: { facilities: [] } },
        stateDeps: { snapshot: () => ({ facilities, serverTime: UPGRADE_SERVER_TIME_MS }) },
        // 升级只认牧场金币(1007)报价，回包核对与余额无关，桩件给出固定报价即可。
        prepareAction: async action => ({ label: action, skipped: false, costItems: [{ id: 1007, count: '100' }], rewards: [], expected: {} }),
        operate: async (action, input) => { calls.push({ action, facilityId: String(input.facilityId) }); return { status: 'ok' }; },
    });
    return { level, calls };
}

test('旧配置只有自动升级设施总开关时迁移成窝棚与牧草机两个独立开关', () => {
    const { migrateRanchUpgradeAutomation, isRanchUpgradeFacilityEnabled, isRanchUpgradeEnabled, RANCH_UPGRADE_SWITCH_KEYS } = require('../dist/config/ranch-automation');
    assert.deepEqual([...RANCH_UPGRADE_SWITCH_KEYS], ['ranch_upgrade_housing', 'ranch_upgrade_grass_machine']);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_upgrade_housing, false, '会消耗材料的升级默认关闭');
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_upgrade_grass_machine, false);
    for (const key of RANCH_UPGRADE_SWITCH_KEYS) assert.ok(RANCH_SWITCH_KEYS.includes(key), `${key} 必须是可持久化的开关`);
    // 旧开关只补齐缺失的新字段，已明确设置的新开关优先。
    assert.deepEqual(migrateRanchUpgradeAutomation({ ranch_upgrade: true }),
        { ranch_upgrade: true, ranch_upgrade_housing: true, ranch_upgrade_grass_machine: true });
    assert.deepEqual(migrateRanchUpgradeAutomation({ ranch_upgrade: true, ranch_upgrade_housing: false }),
        { ranch_upgrade: true, ranch_upgrade_housing: false, ranch_upgrade_grass_machine: true });
    assert.deepEqual(migrateRanchUpgradeAutomation({ ranch_upgrade: false }),
        { ranch_upgrade: false, ranch_upgrade_housing: false, ranch_upgrade_grass_machine: false });
    assert.deepEqual(migrateRanchUpgradeAutomation({ ranch_grass: true }), { ranch_grass: true }, '缺少旧开关时不填充');
    // 未迁移的配置由旧开关兜底；显式关闭的新开关优先，且仍受两个总开关门控。
    const gate = { ranch_enabled: true, ranch_own_enabled: true, ranch_upgrade: true };
    assert.equal(isRanchUpgradeEnabled(gate), true, '旧配置仍要排入巡查');
    assert.equal(isRanchUpgradeEnabled({ ...gate, ranch_upgrade_housing: false, ranch_upgrade_grass_machine: false }), false);
    assert.equal(isRanchUpgradeEnabled({ ...gate, ranch_own_enabled: false }), false, '自家牧场总开关关闭时不生效');
    assert.equal(isRanchUpgradeFacilityEnabled(gate, 6), true);
    assert.equal(isRanchUpgradeFacilityEnabled(gate, 7), true);
    assert.equal(isRanchUpgradeFacilityEnabled(gate, 8), true);
    assert.equal(isRanchUpgradeFacilityEnabled(gate, 10), false, '培育所不属于可升级设施');
    assert.equal(isRanchUpgradeFacilityEnabled({ ...gate, ranch_upgrade_housing: false }, 7), false);
});

test('自动升级按设施类型分开开关：窝棚只管 6/7，牧草机只管 8', async () => {
    const runCase = async switches => {
        const { level, calls } = loadUpgradeAutomation(switches);
        await level.run({ farmDeadline: () => Infinity });
        return calls.map(call => `${call.action}:${call.facilityId}`);
    };
    const expected = { 6: 'upgrade:101', 7: 'upgrade:102', 8: 'upgrade:103' };
    assert.deepEqual(await runCase({ ranch_upgrade_housing: true }), [expected[6], expected[7]]);
    assert.deepEqual(await runCase({ ranch_upgrade_grass_machine: true }), [expected[8]]);
    assert.deepEqual(await runCase({ ranch_upgrade_housing: true, ranch_upgrade_grass_machine: true }), [expected[6], expected[7], expected[8]]);
    assert.deepEqual(await runCase({ ranch_upgrade: true }), [expected[6], expected[7], expected[8]], '未迁移的旧配置两个开关都按旧值生效');
    assert.deepEqual(await runCase({ ranch_upgrade: true, ranch_upgrade_housing: false, ranch_upgrade_grass_machine: true }), [expected[8]], '显式关闭的窝棚优先于旧总开关');
    assert.deepEqual(await runCase({ ranch_upgrade_housing: true, ranch_upgrade_grass_machine: false }), [expected[6], expected[7]]);
    assert.deepEqual(await runCase({ ranch_upgrade: true, ranch_upgrade_housing: false, ranch_upgrade_grass_machine: false }), [], '两项显式关闭时旧总开关不再生效');
    // 升级中(state=2)的完成动作同样按设施类型选开关。
    const completing = UPGRADE_FACILITIES.map((facility, index) => ({ ...facility, upgradeState: 2, next: null, upgradeEndTime: UPGRADE_SERVER_TIME_MS / 1000 + 60 }));
    const housing = loadUpgradeAutomation({ ranch_upgrade_housing: true }, completing);
    await housing.level.run({ farmDeadline: () => Infinity });
    assert.deepEqual(housing.calls.map(call => `${call.action}:${call.facilityId}`), ['completeUpgrade:101', 'completeUpgrade:102']);
    const grass = loadUpgradeAutomation({ ranch_upgrade_grass_machine: true }, completing);
    await grass.level.run({ farmDeadline: () => Infinity });
    assert.deepEqual(grass.calls.map(call => `${call.action}:${call.facilityId}`), ['completeUpgrade:103']);
});

test('升级结束唤醒时间只统计对应开关开启的设施', async () => {
    // 窝棚 40 秒后升级结束，牧草机 1 小时后结束；巡查间隔设为 60 分钟。
    const facilities = [
        upgradeFacility('101', 6, { upgradeState: 1, upgradeEndTime: UPGRADE_SERVER_TIME_MS / 1000 + 40, next: { available: false } }),
        upgradeFacility('103', 8, { upgradeState: 1, upgradeEndTime: UPGRADE_SERVER_TIME_MS / 1000 + 3600, next: { available: false } }),
    ];
    const checkAt = async switches => {
        const { level } = loadUpgradeAutomation({ ranch_check_minutes: 60, ...switches }, facilities);
        // 两类设施都处于升级中，不会发起写入动作，唤醒时间只由 updateDeadline 决定。
        await level.run({ farmDeadline: () => Infinity });
        return level.getRoutineState().nextCheckAt;
    };
    const housingOnly = await checkAt({ ranch_upgrade_housing: true });
    assert.ok(housingOnly - Date.now() < 60_000, '开启窝棚升级时应按 40 秒后的升级结束时间唤醒');
    const grassOnly = await checkAt({ ranch_upgrade_grass_machine: true });
    assert.ok(grassOnly - Date.now() > 60 * 60_000 - 60_000, '只开牧草机时不应被窝棚的升级结束时间提前唤醒');
});

test('好友牧场是独立总开关，五个好友动作各自保留开关', () => {
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_friend_enabled, false, '总开关保守默认关闭');
    assert.deepEqual([...RANCH_FRIEND_ACTION_KEYS], [
        'ranch_stroke', 'ranch_friend_steal', 'ranch_friend_produce', 'ranch_friend_clean', 'ranch_friend_mosquito',
    ]);
    assert.ok(RANCH_SWITCH_KEYS.includes('ranch_friend_enabled'), '总开关必须可持久化，不能只由前端推导');
    for (const key of RANCH_FRIEND_ACTION_KEYS) assert.notEqual(key, 'ranch_friend_enabled');
});

test('牧场模块、自家牧场与每日奖励都是独立总开关，迁移时由已有子动作推导', () => {
    const { RANCH_OWN_ACTION_KEYS, RANCH_REWARD_ACTION_KEYS, migrateRanchMasterAutomation, isRanchActionActive } = require('../dist/config/ranch-automation');
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_enabled, true);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_own_enabled, false);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_reward_enabled, true);
    for (const key of ['ranch_enabled', 'ranch_own_enabled', 'ranch_friend_enabled', 'ranch_reward_enabled'])
        assert.ok(RANCH_SWITCH_KEYS.includes(key), `${key} 必须可持久化`);

    const legacyOwn = migrateRanchMasterAutomation({ ranch_harvest: true });
    assert.equal(legacyOwn.ranch_own_enabled, true, '旧配置已有自家动作时迁移为开启');
    assert.equal(legacyOwn.ranch_enabled, true, '旧配置有生效动作时牧场总开关迁移为开启');
    assert.equal(legacyOwn.ranch_reward_enabled, false, '旧配置没有每日奖励动作时不得凭空开启');

    const legacyReward = migrateRanchMasterAutomation({ ranch_task: true });
    assert.equal(legacyReward.ranch_reward_enabled, true);
    assert.equal(legacyReward.ranch_own_enabled, false, '缺省分组不得被默认值覆盖成开启');
    assert.equal(legacyReward.ranch_enabled, true);

    const explicitOff = migrateRanchMasterAutomation({ ranch_enabled: false, ranch_own_enabled: false, ranch_reward_enabled: false, ranch_harvest: true, ranch_task: true });
    assert.equal(explicitOff.ranch_enabled, false, '明确关闭的牧场总开关保持关闭');
    assert.equal(explicitOff.ranch_own_enabled, false, '明确关闭的自家总开关保持关闭');
    assert.equal(explicitOff.ranch_reward_enabled, false, '明确关闭的奖励总开关保持关闭');
    assert.equal(explicitOff.ranch_harvest, true, '关闭总开关不得清空子动作');
    assert.equal(explicitOff.ranch_task, true, '关闭总开关不得清空子动作');

    const state = { ranch_enabled: true, ranch_own_enabled: false, ranch_harvest: true, ranch_task: true, ranch_reward_enabled: true };
    assert.equal(isRanchActionActive(state, 'ranch_harvest'), false, '分组总开关关闭时自家动作不生效');
    assert.equal(isRanchActionActive(state, 'ranch_task'), true, '每日奖励总开关开启时奖励动作生效');
    state.ranch_enabled = false;
    assert.equal(isRanchActionActive(state, 'ranch_task'), false, '牧场模块总开关关闭时全部动作不生效');
    assert.ok(RANCH_OWN_ACTION_KEYS.includes('ranch_harvest'));
    assert.ok(RANCH_REWARD_ACTION_KEYS.includes('ranch_task'));
});

test('好友牧场总开关迁移与保存：旧配置有子动作则开启，明确关闭后子动作原样保留', () => {
    const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/config/account-config-rules');

    const legacyOn = normalizeAccountConfig({
        automation: { ranch_friend_steal: true, ranch_stroke: true, ranch_friend_mosquito: true },
    }, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.equal(legacyOn.automation.ranch_friend_enabled, true, '旧配置已有好友动作时必须继续执行');
    assert.equal(legacyOn.automation.ranch_friend_steal, true);
    assert.equal(legacyOn.automation.ranch_stroke, true);

    const legacyOff = normalizeAccountConfig({
        automation: { ranch_friend_steal: false, ranch_friend_mosquito: false },
    }, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.equal(legacyOff.automation.ranch_friend_enabled, false, '旧配置没有好友动作时不得凭空开启');

    const explicitOff = normalizeAccountConfig({
        automation: { ranch_friend_enabled: false, ranch_friend_steal: true, ranch_stroke: true },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(explicitOff.automation.ranch_friend_enabled, false);
    assert.equal(explicitOff.automation.ranch_friend_steal, true, '关闭总开关不得清空子动作勾选');
    assert.equal(explicitOff.automation.ranch_stroke, true, '关闭总开关不得清空子动作勾选');

    const explicitOn = normalizeAccountConfig({
        automation: { ranch_friend_enabled: true },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(explicitOn.automation.ranch_friend_enabled, true);
    assert.equal(explicitOn.automation.ranch_friend_steal, false, '打开总开关不得顺手打开偷取');
});

test('好友牧场总开关在逐键补丁保存时不会被其它动作覆盖', () => {
    const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/config/account-config-rules');

    // 复现 /api/automation：整个 automation 对象按 Object.entries 逐键提交。
    // 总开关后面的任意单键补丁都不得因缺省字段而把它重新推导成 false。
    let persisted = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    const fullAutomation = { ...RANCH_AUTOMATION_DEFAULTS, ranch_friend_enabled: true };
    let masterSaved = false;
    for (const [key, value] of Object.entries(fullAutomation)) {
        persisted = normalizeAccountConfig({ automation: { [key]: value } }, persisted, 'patch');
        if (key === 'ranch_friend_enabled') masterSaved = true;
        if (masterSaved) assert.equal(persisted.automation.ranch_friend_enabled, true, `逐键保存处理 ${key} 后总开关被意外关闭`);
    }
    assert.equal(persisted.automation.ranch_friend_steal, false, '总开关开启不应顺带打开任何好友子动作');

    // 明确关闭总开关后，再单独更新好友子动作，也必须保持关闭并保留子动作配置。
    persisted = normalizeAccountConfig({ automation: { ranch_friend_enabled: false } }, persisted, 'patch');
    persisted = normalizeAccountConfig({ automation: { ranch_friend_steal: true } }, persisted, 'patch');
    assert.equal(persisted.automation.ranch_friend_enabled, false, '单键更新子动作不得把明确关闭的总开关重新打开');
    assert.equal(persisted.automation.ranch_friend_steal, true, '关闭总开关时仍应保留子动作配置');

    // 自家牧场与每日奖励同样按逐键补丁保存：总开关不能被后续子键覆盖，也不能被子键自动改写。
    persisted = normalizeAccountConfig({ automation: { ranch_own_enabled: false, ranch_harvest: true, ranch_reward_enabled: false, ranch_task: true } }, persisted, 'patch');
    persisted = normalizeAccountConfig({ automation: { ranch_harvest: false } }, persisted, 'patch');
    persisted = normalizeAccountConfig({ automation: { ranch_task: false } }, persisted, 'patch');
    assert.equal(persisted.automation.ranch_own_enabled, false, '关闭任一自家子项不得自动关闭总开关');
    assert.equal(persisted.automation.ranch_reward_enabled, false, '关闭任一奖励子项不得自动关闭总开关');
    persisted = normalizeAccountConfig({ automation: { ranch_own_enabled: true, ranch_reward_enabled: true } }, persisted, 'patch');
    assert.equal(persisted.automation.ranch_harvest, false, '重新打开自家总开关保留子项状态');
    assert.equal(persisted.automation.ranch_task, false, '重新打开奖励总开关保留子项状态');
});

test('牧场任务通知同时检查牧场总开关与每日奖励总开关', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.resolve(__dirname, '../src/services/task.ts'), 'utf8');
    assert.match(source, /isRanchActionActive\(getAutomation\(\), 'ranch_task'\)/, 'core/src/services/task.ts 的牧场任务通知必须走统一门控');
});

test('自家牧场与每日奖励总开关关闭时不排巡查，重新开启保留配置', async () => {
    const calls = [];
    const automate = {
        ranch_enabled: true,
        ranch_own_enabled: false,
        ranch_harvest: true,
        ranch_reward_enabled: false,
        ranch_task: true,
    };
    const level = loadAutomation({
        automation: automate,
        taskState: { doneToday: false, nextCheckAt: 0 },
        operate: async (action) => { calls.push(action); return { status: 'ok' }; },
    });
    assert.equal(level.getRoutineState().doneToday, true, '分组总开关关闭时子动作仍为 true 也不能排入巡查');
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(calls, [], '分组总开关关闭时不执行任何牧场动作');

    automate.ranch_own_enabled = true;
    automate.ranch_reward_enabled = true;
    assert.equal(level.getRoutineState().doneToday, false, '重新打开分组总开关后保留的子动作恢复排程');

    automate.ranch_enabled = false;
    assert.equal(level.getRoutineState().doneToday, true, '牧场总开关关闭时全部分组暂停');
});

test('好友牧场总开关关闭时不排巡查、不拜访，重新开启后保留的子动作恢复', async () => {
    const visits = [];
    const automation = {
        ranch_friend_enabled: false,
        ranch_friend_steal: true,
        ranch_stroke: true,
        ranch_friend_mosquito: true,
    };
    const level = loadAutomation({
        automation,
        friendDeps: {
            roster: () => [{ gid: 1, name: 'A' }],
            onVisit: gid => visits.push(gid),
        },
    });

    assert.equal(level.getRoutineState().doneToday, true, '总开关关闭时子动作仍为 true 也不能排入巡查');
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [], '总开关关闭时不得进入好友牧场');

    automation.ranch_friend_enabled = true;
    assert.equal(level.getRoutineState().doneToday, false, '重新打开总开关后保留的子动作应恢复排程');
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [1], '重新打开总开关后应按保留的子动作拜访好友');
});

test('好友牧场总开关打开但没有任何子动作时不拜访好友', async () => {
    const visits = [];
    const level = loadAutomation({
        automation: { ranch_friend_enabled: true },
        friendDeps: {
            roster: () => [{ gid: 1, name: 'A' }],
            onVisit: gid => visits.push(gid),
        },
    });
    assert.equal(level.getRoutineState().doneToday, true);
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, []);
});

test('连接不可继续时牧场不切场景、不执行动作，按重进场窗口退避', async () => {
    const calls = [];
    const level = loadAutomation({
        automation: { ranch_harvest: true, ranch_check_minutes: 30 },
        prepareAction: async () => ({ skipped: true }),
        operate: async (action, _input) => { calls.push(action); return { status: 'ok' }; },
    });
    const before = Date.now();
    await level.run({ farmDeadline: () => Infinity, canContinue: () => false });
    assert.deepEqual(calls, [], '网关不可继续时不得执行任何牧场动作');
    const { doneToday, nextCheckAt } = level.getRoutineState();
    assert.equal(doneToday, false, '让路不等于当日做完');
    assert.ok(nextCheckAt >= before + 19_000 && nextCheckAt <= before + 21_000,
        `让路后应在 20 秒重进场窗口内，实际 ${nextCheckAt - before}ms`);
});

test('牧场好友阶段按场景独立同步名单，并过滤黑名单', async () => {
    const runWith = async (roster, blacklist = []) => {
        const rosterCalls = [];
        const visits = [];
        const level = loadAutomation({
            automation: { ranch_friend_enabled: true, ranch_friend_steal: true },
            friendDeps: {
                roster: () => roster,
                blacklist: () => blacklist,
                onRosterCall: () => rosterCalls.push(1),
                onVisit: gid => visits.push(gid),
            },
        });
        await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
        return { rosterCalls, visits };
    };

    const roster = [{ gid: 1, name: 'A' }, { gid: 2, name: 'B' }];
    const hit = await runWith(roster);
    assert.equal(hit.rosterCalls.length, 1, '牧场名单按场景同步一次');
    assert.deepEqual(hit.visits, [1, 2], '按牧场名单顺序拜访，每轮最多三位');

    // 黑名单里的好友不得拜访。
    const filtered = await runWith(roster, [1]);
    assert.deepEqual(filtered.visits, [2], '黑名单好友应被跳过');
});

test('拜访被判定不是好友时请求主进程拉黑，其他网关错误只跳过', async () => {
    const runWith = async (code, errorMessage = '不是好友') => {
        const blacklistRequests = [];
        const logs = [];
        const level = loadAutomation({
            automation: { ranch_friend_enabled: true, ranch_friend_steal: true },
            logs,
            friendDeps: {
                roster: () => [{ gid: 7, name: 'C' }],
                reject: () => ({ code, message: errorMessage, errorMessage }),
                // 子进程不再直接写库，改为向主进程发消息（上游 #167）。
                onPostToMaster: payload => blacklistRequests.push(payload),
            },
        });
        await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
        return { blacklistRequests, logs };
    };

    // 1002002 且文案明确是「不是好友」时，才请求主进程持久化黑名单。
    const notFriend = await runWith(1002002);
    assert.deepEqual(notFriend.blacklistRequests, [{ type: 'ranch_friend_blacklist_add', gid: 7, friendName: 'C' }],
        '不是好友应请求主进程拉黑');
    // 拉黑成功的日志由主进程统一记录，子进程不再重复记「暂不能拜访」。
    assert.ok(!notFriend.logs.some(entry => entry.message.includes('暂不能拜访')), '请求拉黑成功后子进程不重复记跳过日志');

    // 其他网关错误（如临时不可达）不能误拉黑，只记一条跳过日志。
    const other = await runWith(500100);
    assert.deepEqual(other.blacklistRequests, [], '非「不是好友」错误不得拉黑');
    assert.ok(other.logs.some(entry => entry.message.includes('暂不能拜访')), '其他错误按跳过记录');

    // 错误码相同但文案不是「非好友」时也不拉黑：避免把临时拒绝永久拉黑。
    const ambiguous = await runWith(1002002, '进不去牧场');
    assert.deepEqual(ambiguous.blacklistRequests, [], '同码但文案不明确时不得拉黑');
});

test('名单为空时不拜访任何好友', async () => {
    const visits = [];
    const level = loadAutomation({
        automation: { ranch_friend_enabled: true, ranch_friend_steal: true },
        friendDeps: { roster: () => [], onVisit: gid => visits.push(gid) },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [], '牧场名单为空时不发起拜访');
});

test('每日抚摸按好友牧场等级从高到低安排，同等级或未下发等级时保持名单顺序', async () => {
    const visits = [];
    // 名单本身按昵称排序（后端 friend-roster 的顺序），这里故意打乱等级：
    // 拜访顺序应只看牧场等级；等级相同或缺失（旧数据/回包没带 field 25）时保持原名单顺序。
    const level = loadAutomation({
        automation: { ranch_friend_enabled: true, ranch_stroke: true },
        friendDeps: {
            roster: () => [
                { gid: 1, name: 'A', bigFarmLevel: 40 },
                { gid: 2, name: 'B', bigFarmLevel: 70 },
                { gid: 3, name: 'C', bigFarmLevel: 70 },
                { gid: 4, name: 'D' },
                { gid: 5, name: 'E', bigFarmLevel: 55 },
            ],
            onVisit: gid => visits.push(gid),
        },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [2, 3, 5], '第一轮先摸牧场等级最高的两位（同等级按名单顺序），再顺延到 55 级');

    visits.length = 0;
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [1, 4, 2], '同一天内次数没用完就继续顺延：轮到 40 级、未下发等级的 D，再回到队首');
});

test('等级最高的好友没有可摸动物时顺着往下，次数被用完就停止', async () => {
    const visits = [];
    const level = loadAutomation({
        automation: { ranch_friend_enabled: true, ranch_stroke: true },
        friendDeps: {
            roster: () => [
                { gid: 1, name: 'A', bigFarmLevel: 80 },
                { gid: 2, name: 'B', bigFarmLevel: 60 },
                { gid: 3, name: 'C', bigFarmLevel: 50 },
            ],
            onVisit: gid => visits.push(gid),
            // 第一位没有可抚摸的动物（什么也没摸到，次数不变）；第二位把当天剩余的抚摸次数用完。
            visit: (_progress, gid) => (gid === 2 ? { times: { stroke: 0 }, results: [], yielded: false } : { times: {}, results: [], yielded: false }),
        },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(visits, [1, 2], '最高等级好友没有可摸的就进入下一位，次数用完立刻停下，不再进入第三位');
});

test('抚摸顺序按北京时间每日重置，新一天重新从牧场等级最高的好友开始', async () => {
    const visits = [];
    const rosterCalls = [];
    // 固定时间戳：只看北京时间日界，不依赖运行机器的时区。
    const daySeconds = 86_400;
    let nowSec = daySeconds * 20_000; // 北京时间当日 08:00
    const level = loadAutomation({
        automation: { ranch_friend_enabled: true, ranch_friend_steal: true },
        friendDeps: {
            nowSec: () => nowSec,
            roster: () => [
                { gid: 1, name: 'A', bigFarmLevel: 90 },
                { gid: 2, name: 'B', bigFarmLevel: 80 },
                { gid: 3, name: 'C', bigFarmLevel: 70 },
                { gid: 4, name: 'D', bigFarmLevel: 60 },
            ],
            onRosterCall: () => rosterCalls.push(1),
            onVisit: gid => visits.push(gid),
        },
    });
    const run = () => level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    await run();
    assert.deepEqual(visits, [1, 2, 3], '当天第一轮从最高的 90 级开始，每轮最多拜访三位');

    visits.length = 0;
    nowSec += 3600; // 当天稍后：保持轮询进度，不回到队首
    await run();
    assert.deepEqual(visits, [4, 1, 2], '同一游戏日继续轮询，不重新从队首开始');

    visits.length = 0;
    nowSec = daySeconds * 20_001; // UTC 次日 00:00 = 北京时间 08:00，已跨过游戏日
    await run();
    assert.deepEqual(visits, [1, 2, 3], '跨过北京时间零点后重新从牧场等级最高的好友开始');
    assert.ok(rosterCalls.length >= 2, '新一天重新同步牧场名单，不复用昨天的缓存');
});

test('核对完待核对账本会重置让路退避，立刻允许重新进牧场', async () => {
    const level = loadAutomation({
        automation: { ranch_harvest: true, ranch_clean: true, ranch_check_minutes: 30 },
        prepareAction: async () => ({ skipped: true }),
    });
    await level.run({ farmDeadline: () => Date.now() - 1 });
    assert.ok(level.getRoutineState().nextCheckAt > Date.now(), '让路后应短暂退避');
    level.resetSchedule();
    assert.equal(level.getRoutineState().nextCheckAt, 0, '核对结果后必须立刻恢复巡查');
});

test('自动点亮巨大图鉴：窝按官方目标先放同种背包幼崽再购买，棚按各自可买目标/回退执行', async () => {
    const raw = {
        bag: {},
        cells: {
            facilities: [
                { instance_id: '501', state: 1, ranch: { husbandry_type: 1, capacity: 5, animal_count: 2, animals: [], shelves: [] } },
                { instance_id: '502', state: 1, ranch: { husbandry_type: 2, capacity: 3, animal_count: 2, animals: [], shelves: [] } },
            ],
        },
    };
    const stock = () => [
        { id: 60002, animalId: 60002, count: '1', locked: false },
        { id: 65002, animalId: 60002, count: '1', locked: false, giantCub: true },
        // 鹅不是当前目标，巨大图鉴策略不得顺手消耗它的背包库存。
        { id: 60003, animalId: 60003, count: '5', locked: false },
    ];
    const shopGoods = [
        { id: '10003', available: true, maxCount: 99, remaining: null, price: { id: 1007, count: '1080' }, reward: { id: 60002, name: '鸭幼崽', count: '1' }, animal: { id: 60002, name: '鸭', enable_flag: true, husbandry_type: '窝' } },
        { id: '10008', available: true, maxCount: 99, remaining: null, price: { id: 1007, count: '5640' }, reward: { id: 70001, name: '羊幼崽', count: '1' }, animal: { id: 70001, name: '羊', enable_flag: true, husbandry_type: '棚' } },
    ];
    const calls = [];
    let bookReads = 0;
    const logs = [];
    const level = loadAutomation({
        automation: { ranch_buy: true, ranch_strategy: 'giant_book', ranch_giant_book_fallback: 'level', ranch_check_minutes: 30 },
        raw,
        logs,
        giantBook: async () => { bookReads++; return [
            { animalId: 60002, fruitId: 2060002, sort: 1000002, name: '鸭', complete: false, giantTier: 0 },
            { animalId: 60003, fruitId: 2060003, sort: 1000003, name: '鹅', complete: true, giantTier: 4 },
        ]; },
        cubs: [
            [60002, { id: 60002, husbandry_type: '窝' }],
            [65002, { id: 65002, husbandry_type: '窝', giantCubItemId: 65002 }],
            [60003, { id: 60003, husbandry_type: '窝' }],
            [70001, { id: 70001, husbandry_type: '棚' }],
        ],
        stateDeps: {
            inventory: stock,
            catalog: () => shopGoods,
            balance: (_bag, id) => ({ total: String(id === 1007 ? 1_000_000 : stock().find(item => item.id === id)?.count ?? '0'), locked: '0' }),
        },
        prepareAction: async action => ({ label: action, skipped: false, costItems: [], rewards: [], expected: {} }),
        operate: async (action, input) => {
            calls.push({ action, input });
            if (action === 'place') {
                const pen = raw.cells.facilities.find(facility => String(facility.instance_id) === String(input.ranchId));
                if (pen) pen.ranch.animal_count += input.count;
            }
            return { status: 'ok', costs: [], rewards: [], completed: 1 };
        },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.equal(bookReads, 1, '窝和棚共用本轮同一次巨大图鉴读取');
    const coopPlacements = calls.filter(call => call.action === 'place' && String(call.input.ranchId) === '501');
    assert.deepEqual(coopPlacements.map(call => [call.input.itemId, call.input.count]), [[60002, 1], [65002, 1]], '只放养目标鸭的普通与巨大幼崽');
    assert.ok(!calls.some(call => call.action === 'place' && call.input.itemId === 60003), '不能顺手放养非目标鹅幼崽');
    assert.ok(calls.some(call => call.action === 'buy' && call.input.goodsId === '10003' && call.input.count === 1 && call.input.autoPlace === true), '放完背包鸭幼崽后购买剩余 1 个空位');
    assert.ok(calls.some(call => call.action === 'buy' && call.input.goodsId === '10008'), '棚没有对应图鉴目标时按 level 回退购买羊幼崽');
    assert.ok(logs.some(entry => entry.message.includes('窝补栏目标为鸭')));
    assert.ok(logs.some(entry => entry.message.includes('棚没有当前可购买的未点亮目标，回退为按等级优先')));
});

test('自动点亮巨大图鉴：图鉴读取失败时不触发回退购买', async () => {
    const raw = {
        bag: {},
        cells: { facilities: [{ instance_id: '501', state: 1, ranch: { husbandry_type: 1, capacity: 3, animal_count: 0, animals: [], shelves: [] } }] },
    };
    const calls = [];
    const logs = [];
    const level = loadAutomation({
        automation: { ranch_buy: true, ranch_strategy: 'giant_book', ranch_giant_book_fallback: 'level', ranch_check_minutes: 30 },
        raw,
        logs,
        giantBook: async () => { throw Object.assign(new Error('图鉴结构异常'), { code: 'RANCH_RESPONSE_MISMATCH' }); },
        stateDeps: {
            catalog: () => [{ id: '10003', available: true, maxCount: 99, remaining: null, price: { id: 1007, count: '1080' }, animal: { id: 60002, name: '鸭', enable_flag: true, husbandry_type: '窝' } }],
            balance: () => ({ total: '1000000', locked: '0' }),
        },
        prepareAction: async action => ({ label: action, skipped: false, costItems: [], rewards: [], expected: {} }),
        operate: async (action, input) => { calls.push({ action, input }); return { status: 'ok', costs: [], rewards: [], completed: 1 }; },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(calls, [], '读取图鉴失败后的本轮不得购买或放养任何动物');
    assert.ok(logs.some(entry => entry.message.includes('自动点亮巨大图鉴读取失败')));
});

test('自动点亮巨大图鉴：没有空位时不请求图鉴接口', async () => {
    let reads = 0;
    const raw = {
        bag: {},
        cells: { facilities: [{ instance_id: '501', state: 1, ranch: { husbandry_type: 1, capacity: 2, animal_count: 2, animals: [], shelves: [] } }] },
    };
    const level = loadAutomation({
        automation: { ranch_buy: true, ranch_strategy: 'giant_book', ranch_giant_book_fallback: 'level', ranch_check_minutes: 30 },
        raw,
        giantBook: async () => { reads++; return []; },
        stateDeps: { catalog: () => [], balance: () => ({ total: '0', locked: '0' }) },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.equal(reads, 0, '栏舍已满时不在补栏阶段读取巨大图鉴');
});

test('自动点亮巨大图鉴：读取期间策略变化后放弃旧目标，不继续下单', async () => {
    const raw = {
        bag: {},
        cells: { facilities: [{ instance_id: '501', state: 1, ranch: { husbandry_type: 1, capacity: 3, animal_count: 1, animals: [], shelves: [] } }] },
    };
    const automation = { ranch_buy: true, ranch_strategy: 'giant_book', ranch_giant_book_fallback: 'level', ranch_check_minutes: 30 };
    const calls = [];
    const logs = [];
    const level = loadAutomation({
        automation,
        raw,
        logs,
        giantBook: async () => {
            automation.ranch_strategy = 'level';
            return [{ animalId: 60002, fruitId: 2060002, sort: 1000002, name: '鸭', complete: false }];
        },
        stateDeps: {
            catalog: () => [{ id: '10003', available: true, maxCount: 99, remaining: null, price: { id: 1007, count: '1080' }, animal: { id: 60002, name: '鸭', enable_flag: true, husbandry_type: '窝' } }],
            balance: () => ({ total: '1000000', locked: '0' }),
        },
        prepareAction: async action => ({ label: action, skipped: false, costItems: [], rewards: [], expected: {} }),
        operate: async (action, input) => { calls.push({ action, input }); return { status: 'ok', costs: [], rewards: [], completed: 1 }; },
    });
    await level.run({ farmDeadline: () => Infinity, canContinue: () => true });
    assert.deepEqual(calls, [], '目标选择期间设置变化时不能拿旧目标继续放养或购买');
    assert.ok(logs.some(entry => entry.message.includes('设置已变化，放弃本轮补栏目标')));
});

// ===== 只买折扣的松果换化肥（ranch_market_discount_pinecone）=====
// 2026-12-21 实测集市：农场精选货架里只有松果换化肥会打折（原价 750 / 2850 / 5400 松果换 1/4/8 小时），
// 便便特惠、金券好物不打折。Discount 开关只兑「松果计价 + 有机化肥 + discounted===true」的商品。

function loadMarketAutomation({ goods, balances = {}, automation = {}, checkedCalls = [] } = {}) {
    const raw = { bag: {}, cells: { facilities: [] } };
    const buy = (item, count) => ({ label: '集市兑换', skipped: false, costItems: [{ id: item.price.id, count: String(Number(item.price.count) * count) }], rewards: [{ id: item.reward.id, count: String(count) }], expected: {} });
    const level = loadAutomation({
        automation: { ...automation, ranch_check_minutes: 30 },
        raw,
        stateDeps: {
            market: () => ({ opened: true, present: true, periodDay: 1, roundIndex: 1, goods: goods.map(g => ({ ...g })) }),
            balance: (_bag, id) => ({ total: String(balances[id] ?? 0), locked: '0' }),
        },
        prepareAction: async (action, input) => {
            const item = goods.find(g => g.id === input.goodsId);
            checkedCalls.push({ action, input, price: item.price });
            return buy(item, input.count);
        },
        operate: async (action, input) => { checkedCalls.push({ operate: input }); return { status: 'ok' }; },
    });
    return level;
}

test('只买折扣松果：只兑 discounted=true 的松果化肥，原价、便便、金券都不买', async () => {
    // 带折扣标记的典型商品集合：松果 8h 打折（9001），松果 4h 未打折（9002），松果 1h 打折（9003）；
    // 便便 4h 打折标记（不该兑，货币不对）；金券好物打折标记（不该兑）。
    const goods = [
        { id: 9001, available: true, remaining: 2, reward: { id: 80013, count: '1' }, price: { id: 1008, count: '2700' }, discounted: true },
        { id: 9002, available: true, remaining: 2, reward: { id: 80012, count: '1' }, price: { id: 1008, count: '2850' }, discounted: false },
        { id: 9003, available: true, remaining: 1, reward: { id: 80011, count: '1' }, price: { id: 1008, count: '375' }, discounted: true },
        { id: 9011, available: true, remaining: 5, reward: { id: 80012, count: '1' }, price: { id: 7002, count: '12' }, discounted: true },
        { id: 9012, available: true, remaining: 5, reward: { id: 80012, count: '1' }, price: { id: 1007, count: '999' }, discounted: true },
    ];
    const calls = [];
    // 只开折扣松果开关：普通松果、便便开关都关着
    const level = loadMarketAutomation({ goods, balances: { 1008: 5000, 7002: 100, 1007: 999999 }, automation: { ranch_market_discount_pinecone: true }, checkedCalls: calls });
    await level.run({ farmDeadline: () => Infinity });
    const bought = calls.filter(c => c.operate).map(c => ({ goodsId: c.operate.goodsId, count: c.operate.count }));
    assert.deepEqual(bought.map(b => b.goodsId).sort(), [9001, 9003].sort(), '只买带折扣标记的松果商品');
    assert.ok(bought.every(b => b.goodsId !== 9002), '不打折的松果化肥不买');
    assert.ok(!bought.some(b => b.goodsId === 9011 || b.goodsId === 9012), '便便/金券商品即使在打折也不买');
    // 余额 5000 松果：先 8h 折后 2700×1（限购 2 → 最多付 5400，余额只够 1 件）→ 再 1h 折后 375×1
    const h8 = bought.find(b => b.goodsId === 9001);
    const h1 = bought.find(b => b.goodsId === 9003);
    assert.equal(h8.count, 1, '8 小时按余额与限购取小，折后价 2700');
    assert.equal(h1.count, 1, '1 小时折后价 375');
    const paid = calls.filter(c => c.operate).map(c => c.input ? null : null);
    // 验证报价用的是折后价，不是原价
    const priceUsed = calls.filter(c => c.action === 'exchange').map(c => ({ goodsId: c.input.goodsId, price: c.price.count }));
    assert.ok(priceUsed.every(p => p.goodsId === 9001 && p.price === '2700' || p.goodsId === 9003 && p.price === '375'));
});

test('只买折扣松果：全不打折时一件也不买，普通松果开关仍按原价买（两者互不替代）', async () => {
    const goods = [
        { id: 9002, available: true, remaining: 2, reward: { id: 80012, count: '1' }, price: { id: 1008, count: '2850' }, discounted: false },
    ];
    // 只开折扣开关：没有折扣 → 不兑
    const none = [];
    await loadMarketAutomation({ goods, balances: { 1008: 10000 }, automation: { ranch_market_discount_pinecone: true }, checkedCalls: none }).run({ farmDeadline: () => Infinity });
    assert.deepEqual(none.filter(c => c.operate), [], '没有折扣时一件不买');
    // 只开普通松果开关：不打折也按原价买
    const normal = [];
    await loadMarketAutomation({ goods, balances: { 1008: 10000 }, automation: { ranch_market_organic_pinecone: true }, checkedCalls: normal }).run({ farmDeadline: () => Infinity });
    const bought = normal.filter(c => c.operate).map(c => c.operate.goodsId);
    assert.ok(bought.includes(9002), '普通松果开关照旧，不受折扣开关影响');
    // 两个都开：同一商品被两边选中时也只兑一次（completedSteps 去重）
    const both = [];
    await loadMarketAutomation({ goods: [{ ...goods[0], discounted: true }], balances: { 1008: 10000 }, automation: { ranch_market_discount_pinecone: true, ranch_market_organic_pinecone: true }, checkedCalls: both }).run({ farmDeadline: () => Infinity });
    const bothBought = both.filter(c => c.operate).map(c => c.operate.goodsId);
    assert.equal(bothBought.filter(id => id === 9002).length, 1, '两个开关同时命中同一商品时不得买两次');
});

test('只买折扣松果：旧的 market 桩没有 discounted 字段时不当成折扣', async () => {
    const goods = [
        { id: 9002, available: true, remaining: 2, reward: { id: 80012, count: '1' }, price: { id: 1008, count: '2850' } },
    ];
    const calls = [];
    await loadMarketAutomation({ goods, balances: { 1008: 10000 }, automation: { ranch_market_discount_pinecone: true }, checkedCalls: calls }).run({ farmDeadline: () => Infinity });
    assert.deepEqual(calls.filter(c => c.operate), [], '缺少折扣标记（旧后端/未打折）不买');
});

test('只买折扣松果：开关开时排入巡查，关时不排；到账/到访唤醒也认它', () => {
    const state = loadAutomation({ automation: { ranch_market_discount_pinecone: true } }).getRoutineState();
    assert.equal(state.doneToday, false, '折扣松果开关打开即有待查标记，排入巡查');
    assert.equal(loadAutomation({ automation: { ranch_market_discount_pinecone: false } }).getRoutineState().doneToday, true, '默认关闭不排入巡查');
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_market_discount_pinecone, false, '消耗资源的兑换类动作默认关闭');
    assert.ok(RANCH_SWITCH_KEYS.includes('ranch_market_discount_pinecone'), '必须是可持久化的开关');
    const { RANCH_OWN_ACTION_KEYS, isRanchActionActive, isRanchMarketEnabled, isRanchMarketCurrencyEnabled, migrateRanchMarketAutomation } = require('../dist/config/ranch-automation');
    assert.ok(RANCH_OWN_ACTION_KEYS.includes('ranch_market_discount_pinecone'), '受自家牧场总开关门控');
    assert.equal(isRanchActionActive({ ranch_enabled: true, ranch_own_enabled: false, ranch_market_discount_pinecone: true }, 'ranch_market_discount_pinecone'), false, '自家牧场总开关关时不生效');
    assert.equal(isRanchActionActive({ ranch_enabled: true, ranch_own_enabled: true, ranch_market_discount_pinecone: true }, 'ranch_market_discount_pinecone'), true);
    assert.equal(isRanchMarketEnabled({ ranch_enabled: true, ranch_own_enabled: true, ranch_market_discount_pinecone: true }), true, '只开折扣松果也算集市兑换启用');
    assert.equal(isRanchMarketCurrencyEnabled({ ranch_market_discount_pinecone: true }, 1008), true, '松果到账唤醒要认折扣开关');
    assert.equal(isRanchMarketCurrencyEnabled({ ranch_market_discount_pinecone: true }, 7002), false, '折扣开关与便便无关');
    assert.equal(isRanchMarketCurrencyEnabled({ ranch_market_discount_pinecone: false }, 1008), false, '折扣开关关着不算松果启用（旧总开关也没开）');
    assert.equal(isRanchMarketCurrencyEnabled({ ranch_market_organic_pinecone: true }, 1008), true, '普通松果开关照旧启用');
    assert.deepEqual(migrateRanchMarketAutomation({ ranch_market_organic: true }), { ranch_market_organic: true, ranch_market_organic_poop: true, ranch_market_organic_pinecone: true }, '旧配置迁移不凭空打开折扣开关');
});
