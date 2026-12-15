/**
 * 宠物旅行自动化单测：选狗 / 选食物 / 选玩具 / 领奖 / 出发顺序。
 * 状态与依赖全部注入，不发任何真实请求。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const auto = require('../dist/services/travel-auto');
const {
    runTravelAutomation,
    isTravelAutomationEnabled,
    rankTravelDogs,
    canTravel,
    canGuard,
    pickTripDog,
    guardDogIdOf,
    pickTravelFood,
    pickTravelToy,
    isTraveling,
    travelWhiteList,
} = auto;
// 静态契约：core/src/services/travel-auto.ts
const TRAVEL_AUTO_SOURCE = path.resolve(__dirname, '../src/services/travel-auto.ts');

function dog(id, extra = {}) {
    return {
        id: String(id),
        name: `狗${id}`,
        unlocked: true,
        speed: 100,
        speedBonus: 1,
        busy: false,
        resting: false,
        restRemainingSec: 0,
        fatigued: false,
        guarding: false,
        state: 0,
        ...extra,
    };
}
function food(id, extra = {}) {
    return {
        id: String(id),
        name: `食物${id}`,
        unlocked: true,
        level: 1,
        unlockLevel: 1,
        rarity: 1,
        owned: 0,
        price: 10000,
        currency: '金币',
        shop: { goodsId: `3000${id}`, currency_id: '1001', price: 10000 },
        ...extra,
    };
}
function toy(id, count, rarity = 1) {
    return { id: String(id), name: `玩具${id}`, count, rarity };
}

const DEFAULT_FLAGS = {
    travel_auto_enabled: true,
    travel_auto_claim_letter: true,
    travel_auto_claim_settle: true,
    travel_auto_claim_pass: true,
    travel_auto_start_trip: true,
    travel_auto_buy_food: true,
    travel_auto_buy_allow_gold: true,
    travel_auto_buy_allow_coupon: false,
    travel_auto_buy_allow_diamond: false,
    travel_auto_guard_swap: true,
};

function baseState(extra = {}) {
    return {
        serverTime: 1796980000,
        trip: { status: 0, endTime: 0, remainingSec: 0, settlePending: false },
        settlePending: false,
        guardDogId: '',
        dogs: [dog(90003, { speed: 200, speedBonus: 2 }), dog(90031, { speed: 500, speedBonus: 5 })],
        foods: [food(1), food(5, { level: 5, unlockLevel: 21, owned: 2 })],
        toys: [toy(70110003, 0), toy(70110004, 2, 2)],
        letters: [],
        ...extra,
    };
}

/** 注入依赖；action 的 hook 可以改 cur 模拟服务端状态变化。 */
function harness(initial, hooks = {}) {
    const calls = [];
    const logs = [];
    let cur = initial;
    const record = (name, value = {}) => {
        calls.push({ name, value });
        if (hooks[name]) cur = hooks[name](cur, value) || cur;
        return value;
    };
    const deps = {
        getTravelActivity: async () => cur,
        getTravelPass: async () => (hooks.passState ? hooks.passState() : { claimable: [1, 2] }),
        claimTravelLetter: async () => record('claim-letter', { rewards: [{ id: '1005', count: 20 }] }),
        claimTravelSettle: async () => record('claim-settle', hooks.settleResult || { ok: true }),
        claimTravelPass: async () => record('claim-pass', { claimed: [1, 2], rewards: [] }),
        buyTravelFood: async (goodsId, count) => record('buy-food', { goodsId, count }),
        placeTravelItem: async (input) => record('place-item', input),
        withdrawTravelDog: async () => record('withdraw-guard', { ok: true }),
        deployTravelDog: async (dogId) => record('deploy-guard', { dogId }),
        getTravelCardInbox: async () => record('read-card-inbox', { messages: cur.inbox || [] }),
        claimTravelCardGift: async (message) => record('claim-card-gift', { ok: true, message, name: '茶馆', fragments: false }),
        getBookProgress: async () => record('read-book-progress', hooks.bookProgress ? hooks.bookProgress() : { owned: 0, claimed: [], claimable: [] }),
        claimBookProgressReward: async (target) => record('claim-book-progress', { ok: true, target, items: [], alreadyClaimed: false }),
        getCollectionActivationCandidates: async () => record('read-collection-candidates', hooks.collectionCandidates ? hooks.collectionCandidates() : []),
        activateCollection: async (input) => record('activate-collection', { ok: true, ...input }),
        getTravelInvites: async () => record('read-invites', hooks.invites ? hooks.invites() : {
            sent: cur.sentInvites || [], received: cur.receivedInvites || [], degraded: false,
        }),
        sendTravelInvite: async (uid) => record('send-invite', { uid, status: 1 }),
        acceptTravelInvite: async (uid) => record('accept-invite', { uid, status: 1 }),
        getServerTimeSec: () => 1796980000,
        log: (_module, message, meta) => logs.push({ message, meta }),
        sleep: async () => {},
    };
    if (hooks.fail) {
        const DEP_KEY = {
            'claim-letter': 'claimTravelLetter',
            'claim-settle': 'claimTravelSettle',
            'claim-pass': 'claimTravelPass',
            'buy-food': 'buyTravelFood',
            'place-item': 'placeTravelItem',
            'withdraw-guard': 'withdrawTravelDog',
            'deploy-guard': 'deployTravelDog',
            'claim-card-gift': 'claimTravelCardGift',
            'read-card-inbox': 'getTravelCardInbox',
            'read-invites': 'getTravelInvites',
            'send-invite': 'sendTravelInvite',
            'accept-invite': 'acceptTravelInvite',
        };
        for (const name of hooks.fail) {
            const key = DEP_KEY[name] || name;
            deps[key] = async (...args) => {
                calls.push({ name, value: args });
                throw new Error(`${name} 被服务端拒绝`);
            };
        }
    }
    return { calls, logs, names: () => calls.map(call => call.name), deps };
}

// ===== 纯函数 =====

test('按旅行加点降序排狗；休息倒计时、守护、旅行中、疲劳都不能出游', () => {
    const dogs = [
        dog(90001, { speedBonus: 1 }),
        dog(90031, { speedBonus: 5, guarding: true }),
        dog(90021, { speedBonus: 5, resting: true, restRemainingSec: 3600 }),
        dog(90003, { speedBonus: 2 }),
        dog(90011, { speedBonus: 2, state: 2, busy: true }),
        dog(90002, { speedBonus: 1, unlocked: false }),
    ];
    assert.deepEqual(rankTravelDogs(dogs).map(row => row.id), ['90031', '90021', '90011', '90003', '90001']);
    assert.equal(canTravel(dogs[0]), true);
    assert.equal(canTravel(dogs[1]), false, '守护中');
    assert.equal(canTravel(dogs[2]), false, '休息中');
    assert.equal(canTravel(dogs[4]), false, '旅行中');
    assert.equal(canTravel(dogs[5]), false, '未解锁');
    // state 已归 0 但休息倒计时还没走完，同样不能出游（真实抓包见 90003）
    assert.equal(canTravel(dog(90099, { restRemainingSec: 300 })), false);
    assert.equal(canGuard(dogs[0], '90031'), true);
    assert.equal(canGuard(dogs[0], '90001'), false, '不能让出游狗自己看护');
    assert.equal(canGuard(dogs[2], '90031'), true, '休息中的狗实网也能点看护，不能当报废');

    assert.equal(isTraveling({ dogs: [dog(90031, { busy: true })], trip: {} }), true);
    assert.equal(isTraveling({ dogs: [dog(90031)], trip: { remainingSec: 1200 } }), true);
    assert.equal(isTraveling({ dogs: [dog(90031)], trip: { status: 2, remainingSec: 0 } }), false,
        'status 只是行程序号，不能当旅行中判据');
});

test('食物按已解锁的高等级优先，库存 0 只挑货币开关允许购买的那份', () => {
    const foods = [
        food(1, { owned: 3 }),
        food(5, { level: 5, unlockLevel: 21, currency: '钻石', shop: { goodsId: '30020', currency_id: '1004' } }),
        food(4, { level: 4, unlockLevel: 16, currency: '金币', shop: { goodsId: '30013', currency_id: '1001' } }),
        food(3, { level: 3, unlocked: false }),
    ];
    const state = { foods };
    // 默认只开金币：钻石的最高档不能买，落到 4 级金币食物
    assert.equal(pickTravelFood(state, DEFAULT_FLAGS).id, '4');
    // 开钻石后选最高档
    assert.equal(pickTravelFood(state, { ...DEFAULT_FLAGS, travel_auto_buy_allow_diamond: true }).id, '5');
    // 点券档位：只有打开点券才允许
    const coupon = food(6, { level: 6, currency: '点券', shop: { goodsId: '30030', currency_id: '1002' } });
    assert.equal(pickTravelFood({ foods: [...foods, coupon] }, DEFAULT_FLAGS).id, '4');
    assert.equal(pickTravelFood({ foods: [...foods, coupon] }, { ...DEFAULT_FLAGS, travel_auto_buy_allow_coupon: true }).id, '6');
    // 关掉购买：只从有库存的里挑
    assert.equal(pickTravelFood(state, { ...DEFAULT_FLAGS, travel_auto_buy_food: false }).id, '1');
    assert.equal(pickTravelFood({ foods: [food(5, { unlocked: false })] }, DEFAULT_FLAGS), null);
});

test('玩具只挑有库存且稀有度高的，全没库存返回 null', () => {
    const state = { toys: [toy(1, 0, 4), toy(2, 2, 1), toy(3, 1, 2)] };
    assert.equal(pickTravelToy(state).id, '3');
    assert.equal(pickTravelToy({ toys: [toy(1, 0), toy(2, 0)] }), null);
});

test('总开关与功能开关', () => {
    assert.equal(isTravelAutomationEnabled(DEFAULT_FLAGS), true);
    assert.equal(isTravelAutomationEnabled({ ...DEFAULT_FLAGS, travel_auto_enabled: false }), false);
    assert.equal(isTravelAutomationEnabled({ travel_auto_enabled: true }), true);
    // 旧的自动出游开关只是兼容字段，不再参与判断
    assert.equal(isTravelAutomationEnabled({ travel_auto_enabled: true, travel_auto_start_trip: false }), true);
    // 活动开始前、结束后、边界时刻都不排程，即便历史配置里开关仍开着。
    assert.equal(isTravelAutomationEnabled(DEFAULT_FLAGS, auto.TRAVEL_ACTIVITY_BEGIN_SEC - 1), false);
    assert.equal(isTravelAutomationEnabled(DEFAULT_FLAGS, auto.TRAVEL_ACTIVITY_BEGIN_SEC), true);
    assert.equal(isTravelAutomationEnabled(DEFAULT_FLAGS, auto.TRAVEL_ACTIVITY_END_SEC), true);
    assert.equal(isTravelAutomationEnabled(DEFAULT_FLAGS, auto.TRAVEL_ACTIVITY_END_SEC + 1), false);
});

test('按加点降序选出游狗：守护中的标记召回，休息中的跳过继续往下找', () => {
    const dogs = [
        dog(90003, { speed: 200, speedBonus: 2, resting: true, restRemainingSec: 3600 }),
        dog(90031, { speed: 500, speedBonus: 5, guarding: true }),
        dog(90021, { speed: 300, speedBonus: 3 }),
        dog(90011, { speed: 100, speedBonus: 1, busy: true, state: 2 }),
    ];
    // 关闭换岗：跳过守护与休息，选下一只空闲狗
    assert.equal(pickTripDog(dogs).dog.id, '90021');
    assert.equal(pickTripDog(dogs).needWithdraw, false);
    // 开启换岗：降序遍历中先遇到守护中的高加点狗，召回后由它出游
    const picked = pickTripDog(dogs, true);
    assert.equal(picked.dog.id, '90031');
    assert.equal(picked.needWithdraw, true, '循环到守护中的狗先召回');
    // 高加点狗休息、其余狗都不可用时仍要能找到守护中的那条
    assert.equal(pickTripDog([dogs[0], dogs[1]], true).dog.id, '90031');
    assert.equal(pickTripDog([dogs[0], dogs[3]], true), null);
    assert.equal(guardDogIdOf({ guardDogId: '90031', dogs }), '90031');
    assert.equal(guardDogIdOf({ guardDogId: '', dogs }), '90031', 'guardDogId 缺失时按 guarding 兜底');
    assert.equal(guardDogIdOf({ guardDogId: '', dogs: [dog(90021)] }), '');
    // 守护中的狗 state 也是 0，不能被当成空闲狗再点一次看护
    assert.equal(canGuard(dogs[1], '90021'), false, '守护中的狗不能再点看护');
    assert.equal(canGuard(dogs[2], '90031'), true);
});

test('源码按降序选狗并在出发后补看护位（静态契约）', () => {
    const source = fs.readFileSync(TRAVEL_AUTO_SOURCE, 'utf8');
    assert.match(source, /export function pickTripDog/);
    assert.match(source, /if \(guardPresent\(after\)\)/);
    assert.doesNotMatch(source, /didWithdraw/);
});

// ===== 一轮自动化 =====

test('默认全开：领结算 → 领信 → 领战令 → 收回守护高加点狗 → 买食物 → 出发 → 换另一只狗看护', async () => {
    const state = baseState({
        settlePending: true,
        trip: { status: 1, endTime: 0, remainingSec: 0, settlePending: true },
        guardDogId: '90031',
        dogs: [dog(90003, { speed: 200, speedBonus: 2 }), dog(90031, { speed: 500, speedBonus: 5, guarding: true })],
        foods: [food(1, { owned: 1 }), food(5, { level: 5, unlockLevel: 21, owned: 0 })],
        toys: [toy(70110003, 0)],
        letters: [{ state: 1, letterId: '5', createdAt: 1, rewards: [{ id: '1005', count: 20 }] }],
    });
    const h = harness(state, {
        'claim-settle': cur => ({ ...cur, settlePending: false, trip: { ...cur.trip, status: 0, settlePending: false } }),
        'claim-letter': cur => ({ ...cur, letters: [] }),
        'withdraw-guard': cur => ({
            ...cur,
            guardDogId: '',
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, guarding: false } : row),
        }),
        'buy-food': cur => ({
            ...cur,
            foods: cur.foods.map(row => row.id === '5' ? { ...row, owned: 1 } : row),
        }),
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row),
        }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.deepEqual(h.names(), [
        'claim-letter', 'claim-settle', 'claim-pass', 'withdraw-guard', 'buy-food', 'place-item', 'deploy-guard',
    ]);
    assert.equal(result.letters, 1);
    assert.equal(result.settle, 1);
    assert.equal(result.pass, 1);
    assert.equal(result.bought, 1);
    assert.equal(result.trip, 1);
    assert.equal(result.guard, 1);

    const buy = h.calls.find(call => call.name === 'buy-food').value;
    assert.equal(buy.goodsId, '30005');
    assert.equal(buy.count, 1);
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.dogId, '90031', '优先加点最高的比熊犬');
    assert.equal(place.foodId, '5', '优先已解锁的高等级食物');
    assert.equal(place.toyId, '', '玩具没库存就不带');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90003');
});

test('已有旅行中的狗：跳过整个出发流程，领取照常执行', async () => {
    const state = baseState({
        trip: { status: 2, endTime: 1796987200, remainingSec: 7200 },
        dogs: [dog(90031, { busy: true, state: 2 }), dog(90003)],
        letters: [{ state: 1, letterId: '7', createdAt: 2 }],
    });
    const h = harness(state, { 'claim-letter': cur => ({ ...cur, letters: [] }) });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.deepEqual(h.names(), ['claim-letter', 'claim-pass']);
    assert.equal(result.trip, 0);
    assert.equal(result.settle, 0, '旅行途中不能误领结算');
    assert.ok(h.logs.some(row => /已有宠物犬在旅行中/.test(row.message)));
});

test('status=1 但仍在旅行中时不发 ClaimSettle（status 只是行程序号）', async () => {
    const state = baseState({
        trip: { status: 1, endTime: 1796987200, remainingSec: 7200 },
        dogs: [dog(90031, { busy: true, state: 2 })],
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.ok(!h.names().includes('claim-settle'));
    assert.ok(!h.names().includes('place-item'));
});

test('服务端说结算已领过（1049013）时，本轮仍继续出发，不再被待领状态卡死', async () => {
    const state = baseState({
        settlePending: true,
        trip: { status: 1, settlePending: true },
        foods: [food(5, { level: 5, owned: 1 })],
    });
    // 状态接口故意一直返回 settlePending=true，模拟服务端标记丢失
    const h = harness(state, {
        settleResult: { ok: true, alreadyClaimed: true },
        passState: () => ({ claimable: [] }),
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.ok(h.names().includes('claim-settle'));
    assert.ok(h.names().includes('place-item'), '结算已领过就该继续出发');
    assert.equal(result.settle, 0, '不能把已领过的结算算成本轮领奖');
    assert.equal(result.trip, 1);
    assert.ok(h.logs.some(row => /服务端已领取/.test(row.message)));
});

test('领完结算但状态仍判待领时，本轮继续出发（不靠下一轮解锁）', async () => {
    const state = baseState({
        settlePending: true,
        trip: { status: 1, settlePending: true },
        foods: [food(5, { level: 5, owned: 1 })],
    });
    const h = harness(state, {
        passState: () => ({ claimable: [] }),
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.ok(h.names().includes('place-item'));
    assert.equal(result.settle, 1);
    assert.equal(result.trip, 1);
});

test('结算待领但领取开关关闭：不出发，避免服务端拒绝', async () => {
    const state = baseState({ settlePending: true, trip: { status: 1, settlePending: true } });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_claim_settle: false }, h.deps);
    assert.ok(!h.names().includes('claim-settle'));
    assert.ok(!h.names().includes('place-item'));
    assert.ok(h.logs.some(row => /游历结算待领取/.test(row.message)));
});

test('只开金币购买：钻石高档食物跳过，买下一档金币食物', async () => {
    const state = baseState({
        foods: [
            food(5, { level: 5, currency: '钻石', shop: { goodsId: '30020', currency_id: '1004' } }),
            food(4, { level: 4, currency: '金币', shop: { goodsId: '30013', currency_id: '1001' } }),
        ],
        toys: [],
    });
    const h = harness(state, {
        'buy-food': cur => ({ ...cur, foods: cur.foods.map(row => row.id === '4' ? { ...row, owned: 1 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    const buy = h.calls.find(call => call.name === 'buy-food');
    assert.equal(buy.value.goodsId, '30013');
    assert.equal(h.calls.find(call => call.name === 'place-item').value.foodId, '4');
});

test('关掉购买开关时，库存为 0 的高等级食物不会触发 BuyGoods', async () => {
    const state = baseState({
        foods: [food(5, { level: 5 }), food(1, { owned: 2 })],
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_buy_food: false }, h.deps);
    assert.ok(!h.names().includes('buy-food'));
    assert.equal(h.calls.find(call => call.name === 'place-item').value.foodId, '1');
});

test('休息倒计时未结束的狗不出发，跳过说明带剩余分钟', async () => {
    const state = baseState({
        dogs: [dog(90031, { speedBonus: 5, resting: true, restRemainingSec: 3540 })],
        toys: [],
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.ok(!h.names().includes('place-item'));
    assert.ok(h.logs.some(row => /休息剩余 59 分钟/.test(row.message)));
});

test('购买后库存仍为 0 或出发失败时不继续发写请求', async () => {
    const noStock = baseState({ foods: [food(5, { level: 5 })] });
    const h1 = harness(noStock, { passState: () => ({ claimable: [] }) });
    const one = await runTravelAutomation(DEFAULT_FLAGS, h1.deps);
    assert.deepEqual(h1.names(), ['buy-food']);
    assert.ok(one.errors > 0);

    const h2 = harness(noStock, { fail: ['place-item'], passState: () => ({ claimable: [] }), 'buy-food': cur => ({
        ...cur, foods: cur.foods.map(row => ({ ...row, owned: 1 })),
    }) });
    const two = await runTravelAutomation(DEFAULT_FLAGS, h2.deps);
    assert.ok(!h2.names().includes('deploy-guard'));
    assert.ok(two.errors > 0);
});

test('关闭总开关才不发写请求；旧自动出游开关不再生效', async () => {
    const h1 = harness(baseState());
    const off = await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_enabled: false }, h1.deps);
    assert.equal(off.skipped, true);
    assert.deepEqual(h1.names(), []);

    const h2 = harness(baseState(), { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_start_trip: false }, h2.deps);
    assert.ok(h2.names().includes('place-item'), '总开关开启时仍应自动出游');
});

test('活动结束后把旅行开关归一化为关闭，边界时刻保持原值', () => {
    const { normalizeTravelSwitches, isTravelActivityActive, TRAVEL_ACTIVITY_BEGIN_SEC, TRAVEL_ACTIVITY_END_SEC } =
        require('../dist/config/travel-activity-window');
    const flags = {
        travel_auto_enabled: true,
        travel_auto_claim_letter: true,
        travel_auto_start_trip: true,
        travel_auto_buy_allow_gold: true,
        travel_auto_buy_allow_diamond: false,
        star_solar_claim: true,
    };
    normalizeTravelSwitches(flags, TRAVEL_ACTIVITY_END_SEC);
    assert.equal(flags.travel_auto_enabled, true, '结束时刻仍有效');
    normalizeTravelSwitches(flags, TRAVEL_ACTIVITY_END_SEC + 1);
    for (const key of ['travel_auto_enabled', 'travel_auto_claim_letter', 'travel_auto_start_trip', 'travel_auto_buy_allow_gold'])
        assert.equal(flags[key], false, `${key} 应被归一化关闭`);
    assert.equal(flags.star_solar_claim, true, '其它活动开关不受影响');
    assert.equal(isTravelActivityActive(TRAVEL_ACTIVITY_BEGIN_SEC - 1), false);
    assert.equal(isTravelActivityActive(TRAVEL_ACTIVITY_BEGIN_SEC), true);
    assert.equal(isTravelActivityActive(TRAVEL_ACTIVITY_END_SEC), true);
    assert.equal(isTravelActivityActive(TRAVEL_ACTIVITY_END_SEC + 1), false);
});

// ===== 出游选狗与看护换岗 =====

/** 两条狗：高加点的刚回来在休息，低加点的正在守护 —— 用户现场的场景。 */
function restAndGuardState() {
    return baseState({
        guardDogId: '90003',
        dogs: [
            dog(90031, { speed: 500, speedBonus: 5, resting: true, restRemainingSec: 3540 }),
            dog(90003, { speed: 200, speedBonus: 2, guarding: true }),
        ],
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
}

test('高加点狗休息、次高加点狗守护时仍会召回并出游，不让本轮空转', async () => {
    const h = harness(restAndGuardState(), {
        'withdraw-guard': cur => ({
            ...cur,
            guardDogId: '',
            dogs: cur.dogs.map(row => row.id === '90003' ? { ...row, guarding: false } : row),
        }),
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90003' ? { ...row, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.deepEqual(h.names(), ['withdraw-guard', 'place-item', 'deploy-guard']);
    assert.equal(h.calls.find(call => call.name === 'place-item').value.dogId, '90003');
    assert.equal(result.trip, 1);
    assert.equal(result.guard, 1, '休息中的另一只实网也能点看护，不白丢守护位');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90031');
});

test('降序先遇到守护中的狗就召回出游，出发后让剩下的空闲狗看护', async () => {
    const state = baseState({
        guardDogId: '90031',
        dogs: [
            dog(90031, { speed: 500, speedBonus: 5, guarding: true }),
            dog(90003, { speed: 200, speedBonus: 2 }),
            dog(90011, { speed: 100, speedBonus: 1 }),
        ],
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        'withdraw-guard': cur => ({
            ...cur,
            guardDogId: '',
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, guarding: false } : row),
        }),
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(h.calls.find(call => call.name === 'place-item').value.dogId, '90031', '召回的高加点狗出游');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90003', '剩余狗里按加点降序选看护');
    assert.equal(result.guard, 1);
});

test('本轮没有召回过守护狗，但守护位空着时出发后也要补看护', async () => {
    const state = baseState({
        guardDogId: '',
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.deepEqual(h.names(), ['place-item', 'deploy-guard']);
    assert.equal(h.calls.find(call => call.name === 'place-item').value.dogId, '90031');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90003');
    assert.equal(result.guard, 1);
});

test('出发后已有守护狗时不重复发 DeployDog', async () => {
    const state = baseState({
        guardDogId: '90003',
        dogs: [dog(90003, { speed: 200, speedBonus: 2, guarding: true }), dog(90031, { speed: 500, speedBonus: 5 })],
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(result.trip, 1);
    assert.equal(result.guard, 0);
    assert.ok(!h.names().includes('withdraw-guard'), '空闲高加点狗可直接出游，不用召回守护狗');
    assert.ok(!h.names().includes('deploy-guard'));
    assert.ok(h.logs.some(row => /已有宠物犬在看护/.test(row.message)));
});

test('关闭看护换岗：守护中的狗不召回，跳过说明给出开启提示', async () => {
    const h = harness(restAndGuardState(), { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_guard_swap: false }, h.deps);
    assert.deepEqual(h.names(), []);
    assert.ok(h.logs.some(row => /看护换岗/.test(row.message)));
});

test('收回后仍不能出游且没有别的狗能出门时，把守护位还给原狗', async () => {
    const state = baseState({
        guardDogId: '90003',
        dogs: [
            dog(90031, { speed: 500, speedBonus: 5, resting: true, restRemainingSec: 3540 }),
            dog(90003, { speed: 200, speedBonus: 2, guarding: true }),
        ],
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        // 实网：WithdrawDog 只解除守护占用，收回后这只狗补上了休息倒计时
        'withdraw-guard': cur => ({
            ...cur,
            guardDogId: '',
            dogs: cur.dogs.map(row => row.id === '90003'
                ? { ...row, guarding: false, resting: true, restRemainingSec: 1800 }
                : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.deepEqual(h.names(), ['withdraw-guard', 'deploy-guard']);
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90003', '守护位还给原狗');
    assert.equal(result.trip, 0);
    assert.ok(h.logs.some(row => /恢复看护/.test(row.message)));
    assert.ok(h.logs.some(row => /休息剩余 30 分钟/.test(row.message)), '跳过原因要写清真实原因');
});

test('出发回包带 autoSettled 时补一条自动领结算日志', async () => {
    const h = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.placeTravelItem = async (input) => {
        h.calls.push({ name: 'place-item', value: input });
        return { autoSettled: true };
    };
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(result.trip, 1);
    assert.ok(h.logs.some(row => /已自动领取并重新出发/.test(row.message)));
});

test('收回回包已确认但守护位快照滞后时，仍按回包出游', async () => {
    const state = restAndGuardState();
    const h = harness(state, {
        // 故意不更新 cur：模拟 GetDogInfo 仍带回刚收回的那只狗
        'place-item': cur => ({
            ...cur,
            guardDogId: '',
            dogs: cur.dogs.map(row => row.id === '90003' ? { ...row, guarding: false, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    h.deps.withdrawTravelDog = async () => {
        h.calls.push({ name: 'withdraw-guard', value: {} });
        return { ok: true, dogId: '90003', guardDogId: '' };
    };
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(result.trip, 1);
    assert.equal(h.calls.find(call => call.name === 'place-item').value.dogId, '90003');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90031', '休息中的另一只仍可看护');
});

// ===== 初始道具（见面礼）=====

/** 旅行中的状态：避免出发逻辑干扰初始道具的调用序列断言。 */
function travelingState(extra = {}) {
    return baseState({ dogs: [dog(90003, { busy: true, state: 2 })], ...extra });
}
function withInitialClaim(deps, claimState, impl) {
    deps.claimTravelInitialItem = impl || (async () => {
        deps.__calls.push({ name: 'claim-initial', value: {} });
        return { ok: true };
    });
    deps.initialClaimState = claimState;
    return deps;
}

test('自动领取初始道具：开关开时调 ClaimInitialItem 一次，进程内成功后不再重复', async () => {
    const h = harness(travelingState());
    h.deps.__calls = h.calls;
    const claimState = { done: false };
    withInitialClaim(h.deps, claimState);

    const flags = { ...DEFAULT_FLAGS, travel_auto_claim_initial: true };
    const first = await runTravelAutomation(flags, h.deps);
    assert.equal(first.initial, 1);
    assert.equal(claimState.done, true);
    assert.equal(h.names().filter(n => n === 'claim-initial').length, 1);

    // 同一进程第二轮：已完成标记生效，不再请求
    const second = await runTravelAutomation(flags, h.deps);
    assert.equal(second.initial, 0);
    assert.equal(h.names().filter(n => n === 'claim-initial').length, 1);
});

test('初始道具领取失败不置位，下一轮重试；开关关闭时不请求', async () => {
    const h = harness(travelingState());
    h.deps.__calls = h.calls;
    const claimState = { done: false };
    let attempt = 0;
    withInitialClaim(h.deps, claimState, async () => {
        h.calls.push({ name: 'claim-initial', value: {} });
        attempt++;
        if (attempt === 1) throw new Error('ClaimInitialItem 网络繁忙');
        return { ok: true };
    });

    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_claim_initial: true }, h.deps);
    assert.equal(claimState.done, false, '失败不得置位');
    const result = await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_claim_initial: true }, h.deps);
    assert.equal(result.initial, 1);
    assert.equal(claimState.done, true);

    // 开关关闭：即使没领过也不发请求
    const h2 = harness(travelingState());
    h2.deps.__calls = h2.calls;
    withInitialClaim(h2.deps, { done: false });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_claim_initial: false }, h2.deps);
    assert.ok(!h2.names().includes('claim-initial'));
});

// ===== 赠卡 / 同游邀请 =====

/** 只开某一项的干净开关：其余步骤全关，调用序列好断言。 */
const ONLY_TRAVEL_FLAGS = {
    ...DEFAULT_FLAGS,
    travel_auto_claim_letter: false,
    travel_auto_claim_settle: false,
    travel_auto_claim_pass: false,
    travel_auto_buy_food: false,
    travel_auto_guard_swap: false,
};

test('同游白名单只认合法 uid；空列表 / 非数组一律当「谁都不处理」', () => {
    assert.deepEqual(
        travelWhiteList(['1014343107', '1014343107', ' 1129379473 ', '', 'abc', '0', '12']),
        ['1014343107', '1129379473'],
        '去重 + 剔除非 uid',
    );
    assert.deepEqual(travelWhiteList([]), []);
    assert.deepEqual(travelWhiteList(undefined), []);
    assert.deepEqual(travelWhiteList('1014343107'), [], '非数组不能被当成「全部好友」');
});

test('自动收取赠卡：只收 kind=1，一件一收，收完再读确认空，kind=2 求卡不碰', async () => {
    const h = harness(travelingState({
        inbox: [
            { message: 'm-1', kind: 1, uid: '1014343107', cardId: '1700001', nickname: '风筝有风' },
            { message: 'm-2', kind: 1, uid: '1129379473', cardId: '1700002', nickname: '阿三' },
            { message: 'm-3', kind: 2, uid: '1220537209', cardId: '1700006', nickname: '求卡的' },
        ],
    }), {
        // 收掉一件就从服务端视角移除
        'claim-card-gift': (cur, value) => ({
            ...cur,
            inbox: (cur.inbox || []).filter(row => row.message !== value.message),
        }),
    });

    const result = await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_claim_card: true }, h.deps);
    assert.equal(result.cards, 2);
    assert.deepEqual(
        h.calls.filter(call => call.name === 'claim-card-gift').map(call => call.value.message),
        ['m-1', 'm-2'],
    );
    assert.ok(!h.calls.some(call => call.name === 'claim-card-gift' && call.value.message === 'm-3'),
        '求卡要玩家自己决定送不送，不能自动处理');
    assert.equal(h.names().filter(name => name === 'read-card-inbox').length, 3,
        '收两件 + 收完后多读一次确认收件箱已空');
});

test('自动收取赠卡：开关关闭时不读收件箱；无一键收取时一个请求都不发', async () => {
    const h = harness(travelingState({ inbox: [{ message: 'm-1', kind: 1, uid: '1014343107', cardId: '1700001' }] }));
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_claim_card: false }, h.deps);
    assert.ok(!h.names().includes('read-card-inbox'));
    assert.ok(!h.names().includes('claim-card-gift'));

    const empty = harness(travelingState({ inbox: [] }));
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_claim_card: true }, empty.deps);
    assert.equal(empty.names().filter(name => name === 'read-card-inbox').length, 1);
    assert.ok(!empty.names().includes('claim-card-gift'));
});

test('自动接受同游邀请：只接受白名单好友，接受后本轮不再自己出发', async () => {
    const h = harness(baseState({
        invites: {
            inviteOpen: false,
            received: [
                { uid: '1999999999', nickname: '陌生人', inviteCode: 'x' },
                { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y' },
            ],
        },
    }), {
        // 接受后进入对方行程：狗变成旅行中，出发步骤必须跳过
        'accept-invite': cur => ({ ...cur, dogs: [dog(90031, { busy: true, state: 2 })] }),
    });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);

    assert.equal(result.accepted, 1);
    assert.deepEqual(h.calls.filter(call => call.name === 'accept-invite').map(call => call.value.uid), ['1014343107'],
        '不认识的邀请一律不接');
    assert.equal(result.trip, 0);
    assert.ok(!h.names().includes('place-item'), '接受邀请后本轮不得再自己出发');
});

test('自动接受同游邀请：白名单为空或自己已在旅行时一个都不接', async () => {
    const blank = harness(baseState({
        invites: { inviteOpen: false, received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y' }] },
    }));
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_accept_invite: true, travel_auto_accept_uids: [] }, blank.deps);
    assert.ok(!blank.names().includes('accept-invite'), '空白名单=谁都不接受，不能当「全部」');

    const traveling = harness(travelingState({
        invites: { inviteOpen: false, received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y' }] },
    }));
    await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS, travel_auto_accept_invite: true, travel_auto_accept_uids: ['1014343107'],
    }, traveling.deps);
    assert.ok(!traveling.names().includes('accept-invite'), '自己已在旅行中不接受邀请');
});

test('自动邀请同游：只请白名单里「可邀请且没在等响应」的人，一轮最多 3 个', async () => {
    const sent = [
        { uid: '1014343107', state: 1, pending: false, nickname: 'A' }, // 命中
        { uid: '1129379473', state: 1, pending: true, nickname: 'B' },  // 已发过等响应
        { uid: '1220537209', state: 6, pending: false, nickname: 'C' }, // 已同行
        { uid: '1238250224', state: 1, pending: false, nickname: 'D' }, // 命中
        { uid: '1345678901', state: 1, pending: false, nickname: 'E' }, // 命中
        { uid: '1456789012', state: 1, pending: false, nickname: 'F' }, // 命中但被一轮上限挡掉
        { uid: '1999999999', state: 1, pending: false, nickname: 'G' }, // 不在白名单
    ];
    const h = harness(travelingState({ invites: { inviteOpen: true, sent: [], received: [] } }), {
        invites: () => ({ sent, received: [], degraded: false }),
    });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_invite: true,
        travel_auto_invite_uids: ['1014343107', '1129379473', '1220537209', '1238250224', '1345678901', '1456789012'],
    }, h.deps);

    assert.equal(result.invited, 3, '一轮最多 3 个，避免撞网关限流');
    assert.deepEqual(
        h.calls.filter(call => call.name === 'send-invite').map(call => call.value.uid),
        ['1014343107', '1238250224', '1345678901'],
    );
});

test('自动邀请同游：窗口未开 / 名单降级 / 白名单为空都不发邀请', async () => {
    // 窗口未开：已出发超过 60 分钟
    const closed = harness(travelingState({ invites: { inviteOpen: false } }), {
        invites: () => ({ sent: [{ uid: '1014343107', state: 1, pending: false }], received: [], degraded: false }),
    });
    await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS, travel_auto_invite: true, travel_auto_invite_uids: ['1014343107'],
    }, closed.deps);
    assert.ok(!closed.names().includes('send-invite'));
    assert.ok(!closed.names().includes('read-invites'), '窗口没开就不该去读名单');

    // 名单降级：看不到 pending 就不发，避免重复邀请
    const degraded = harness(travelingState({ invites: { inviteOpen: true } }), {
        invites: () => ({ sent: [{ uid: '1014343107', state: 1, pending: false }], received: [], degraded: true }),
    });
    await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS, travel_auto_invite: true, travel_auto_invite_uids: ['1014343107'],
    }, degraded.deps);
    assert.ok(!degraded.names().includes('send-invite'));

    // 空白名单
    const blank = harness(travelingState({ invites: { inviteOpen: true } }), {
        invites: () => ({ sent: [{ uid: '1014343107', state: 1, pending: false }], received: [], degraded: false }),
    });
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_invite: true, travel_auto_invite_uids: [] }, blank.deps);
    assert.ok(!blank.names().includes('send-invite'));
});

// ===== 图鉴进度自动领取 / 文创藏品自动激活 =====

test('图鉴进度自动领取：只领达标未领档位，已领的不重复领', async () => {
    const h = harness(baseState(), {
        bookProgress: () => ({ owned: 12, claimed: [5], claimable: [10] }),
    });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_claim_book_progress: true,
    }, h.deps);
    assert.deepEqual(
        h.calls.filter(call => call.name === 'claim-book-progress').map(call => call.value.target),
        [10],
        'claimed=[5] 已领过就只领 claimable 里的 10',
    );
    assert.equal(result.bookProgress, 1);
});

test('图鉴进度：开关关闭或无达标档位都不发领取请求', async () => {
    // 开关关闭
    const off = harness(baseState(), {
        bookProgress: () => ({ owned: 40, claimed: [], claimable: [5, 10, 20] }),
    });
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS }, off.deps);
    assert.ok(!off.names().includes('read-book-progress'), '开关关闭连快照都不读');

    // 开关开但都领过了
    const none = harness(baseState(), {
        bookProgress: () => ({ owned: 40, claimed: [5, 10, 20, 30, 40], claimable: [] }),
    });
    const result = await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_claim_book_progress: true }, none.deps);
    assert.ok(!none.names().includes('claim-book-progress'));
    assert.equal(result.bookProgress, 0);
});

test('文创藏品自动激活：只激活收集到且未激活的（0→1 星，只激活不升星）', async () => {
    const h = harness(baseState(), {
        collectionCandidates: () => [
            { id: 730011, name: '蜀锦', starLevel: 0, ownCount: 2, expectedCosts: [{ itemId: 730011, count: 1 }] },
            { id: 730012, name: '川剧脸谱', starLevel: 0, ownCount: 1, expectedCosts: [{ itemId: 730012, count: 1 }] },
        ],
    });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_activate_collection: true,
    }, h.deps);
    const activations = h.calls.filter(call => call.name === 'activate-collection');
    assert.equal(activations.length, 2);
    assert.deepEqual(activations.map(call => call.value.collectionId), [730011, 730012]);
    assert.ok(activations.every(call => call.value.expectedStarLevel === 0), '激活只做 0→1 星，不做升星');
    assert.equal(result.collections, 2);
});

test('文创藏品：开关关闭或无候选都不发激活请求', async () => {
    const off = harness(baseState(), {
        collectionCandidates: () => [{ id: 730011, name: '蜀锦', starLevel: 0, ownCount: 2, expectedCosts: [] }],
    });
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS }, off.deps);
    assert.ok(!off.names().includes('read-collection-candidates'));

    const none = harness(baseState(), { collectionCandidates: () => [] });
    const result = await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_activate_collection: true }, none.deps);
    assert.ok(!none.names().includes('activate-collection'));
    assert.equal(result.collections, 0);
});

test('图鉴/藏品低频检查：collectCheckState 未到间隔时整块跳过', async () => {
    // lastAt 设为「现在」，30 分钟节流生效，两个快照都不读
    const h = harness(baseState(), {
        bookProgress: () => ({ owned: 40, claimed: [], claimable: [5] }),
        collectionCandidates: () => [{ id: 730011, name: '蜀锦', starLevel: 0, ownCount: 2, expectedCosts: [] }],
    });
    h.deps.collectCheckState = { lastAt: Date.now() };
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_claim_book_progress: true,
        travel_auto_activate_collection: true,
    }, h.deps);
    assert.ok(!h.names().includes('read-book-progress'), '节流期内不读卡册');
    assert.ok(!h.names().includes('read-collection-candidates'), '节流期内不读藏品');
    assert.equal(result.bookProgress, 0);
    assert.equal(result.collections, 0);
});

test('窗口期内提前读同游名单，排在领信等步骤之前，后面直接复用快照', async () => {
    const h = harness(travelingState({
        invites: { inviteOpen: true, sent: [], received: [] },
        letters: [{ state: 1, letterId: '8', createdAt: 3, rewards: [{ id: '1005', count: 10 }] }],
    }), {
        invites: () => ({
            sent: [{ uid: '1014343107', state: 1, pending: false, nickname: 'A' }],
            received: [],
            degraded: false,
        }),
        'claim-letter': cur => ({ ...cur, letters: [] }),
    });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_claim_letter: true,
        travel_auto_invite: true,
        travel_auto_invite_uids: ['1014343107'],
    }, h.deps);

    assert.equal(h.names().filter(name => name === 'read-invites').length, 1, '只读一次名单，不重复打接口');
    assert.ok(
        h.names().indexOf('read-invites') < h.names().indexOf('claim-letter'),
        '窗口期内名单读取必须排在领信等后续 RPC 之前',
    );
    assert.deepEqual(
        h.calls.filter(call => call.name === 'send-invite').map(call => call.value.uid),
        ['1014343107'],
        '提前读到的名单要被后面的邀请步骤复用',
    );
    assert.equal(result.invited, 1);
});
