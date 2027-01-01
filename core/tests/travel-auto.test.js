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
    pickCompanionInvite,
} = auto;
// 静态契约：core/src/services/travel-auto.ts
const TRAVEL_AUTO_SOURCE = path.resolve(__dirname, '../src/services/travel-auto.ts');
// 宠物犬出行优先顺序归一化：core/src/config/travel-dog-priority.ts
const TRAVEL_DOG_PRIORITY_SOURCE = 'core/src/config/travel-dog-priority.ts';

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

test('宠物犬出行优先顺序：排在前面的先选，未列入的保持加点降序', () => {
    const dogs = [
        dog(90001, { speedBonus: 1 }),
        dog(90031, { speedBonus: 5 }),
        dog(90021, { speedBonus: 5 }),
        dog(90011, { speedBonus: 2 }),
        dog(90003, { speedBonus: 2 }),
        dog(90002, { speedBonus: 1, unlocked: false }),
    ];
    // 未配置：保持默认加点降序（同分 id 降序）
    assert.deepEqual(rankTravelDogs(dogs).map(row => row.id), ['90031', '90021', '90011', '90003', '90001']);
    assert.deepEqual(rankTravelDogs(dogs, []).map(row => row.id), ['90031', '90021', '90011', '90003', '90001']);
    // 把斑点狗(90003)排到柯基(90011)前面：应排在比熊/护主之后，柯基之前
    assert.deepEqual(rankTravelDogs(dogs, ['90003', '90011']).map(row => row.id), ['90003', '90011', '90031', '90021', '90001']);
    // 只配置部分狗：未列入的按默认规则排在后面
    assert.deepEqual(rankTravelDogs(dogs, ['90011']).map(row => row.id), ['90011', '90031', '90021', '90003', '90001']);
    // 选中斑点狗：它空闲时直接出发；它休息时跳过继续找下一只
    assert.equal(pickTripDog(dogs, false, ['90003', '90011']).dog.id, '90003');
    const restingSpot = dogs.map(row => row.id === '90003' ? { ...row, resting: true, restRemainingSec: 600 } : row);
    assert.equal(pickTripDog(restingSpot, false, ['90003', '90011']).dog.id, '90011');
});

test('自动出行按配置的宠物犬优先顺序选狗：斑点狗排在柯基前面时出发选斑点狗', async () => {
    const state = baseState({
        guardDogId: '',
        dogs: [
            dog(90031, { speed: 500, speedBonus: 5, resting: true, restRemainingSec: 3600 }),
            dog(90011, { speed: 200, speedBonus: 2 }),
            dog(90003, { speed: 200, speedBonus: 2 }),
        ],
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        'place-item': cur => ({
            ...cur,
            dogs: cur.dogs.map(row => row.id === '90003' ? { ...row, busy: true, state: 2 } : row),
        }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation({
        ...DEFAULT_FLAGS,
        travel_auto_dog_priority: ['90003', '90011'],
    }, h.deps);
    assert.equal(result.trip, 1);
    assert.equal(h.calls.find(call => call.name === 'place-item').value.dogId, '90003', '优先顺序里斑点狗在柯基前面');
    assert.equal(h.calls.find(call => call.name === 'deploy-guard').value.dogId, '90011', '未列入的狗按默认加点顺序接替看护');
});

test('配置归一化：宠物犬优先顺序数组不被布尔兜底吃掉，保留合法 id 并去重', () => {
    const { normalizeTravelDogPriority } = require('../dist/config/travel-dog-priority');
    assert.ok(TRAVEL_DOG_PRIORITY_SOURCE.endsWith('travel-dog-priority.ts'));
    assert.deepEqual(normalizeTravelDogPriority(['90003', '90011', '90003', 'bad', 90021]), ['90003', '90011', '90021']);
    assert.deepEqual(normalizeTravelDogPriority(true), []);
    const { normalizeAccountConfig, DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
    assert.deepEqual(DEFAULT_ACCOUNT_CONFIG.automation.travel_auto_dog_priority, []);
    const cfg = normalizeAccountConfig({
        automation: { travel_auto_dog_priority: ['90003', '90011', '90003', 'bad', 90021] },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.deepEqual(cfg.automation.travel_auto_dog_priority, ['90003', '90011', '90021']);
    // 非数组输入回退为空数组，而不是 true
    const bad = normalizeAccountConfig({ automation: { travel_auto_dog_priority: true } }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.deepEqual(bad.automation.travel_auto_dog_priority, []);
    // 两个账号不共享同一引用
    const a = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    const b = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    a.automation.travel_auto_dog_priority.push('90003');
    assert.deepEqual(b.automation.travel_auto_dog_priority, []);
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

test('关闭总开关才不发写请求；自动出发开关默认开，显式关闭后不再自己出游', async () => {
    const h1 = harness(baseState());
    const off = await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_enabled: false }, h1.deps);
    assert.equal(off.skipped, true);
    assert.deepEqual(h1.names(), []);

    const h2 = harness(baseState(), { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_start_trip: false }, h2.deps);
    assert.ok(!h2.names().includes('place-item'), '关闭自动出发后不应自己出游');
    assert.ok(h2.logs.some(row => /已关闭自动出发，只接受白名单同游邀请/.test(row.message)), '要写明跳过原因');

    // 缺省（旧账号配置里没有这个字段）按默认开处理，仍会自动出发
    const legacy = { ...DEFAULT_FLAGS };
    delete legacy.travel_auto_start_trip;
    const h3 = harness(baseState(), { passState: () => ({ claimable: [] }) });
    const legacyResult = await runTravelAutomation(legacy, h3.deps);
    assert.equal(legacyResult.trip, 1, '没有该字段的旧配置保持原来的自动出发行为');
    assert.ok(h3.names().includes('place-item'));
});

test('自动出发关闭（仅接受白名单同游邀请）：没有邀请时不出游、不买食物、不收回守护狗，只做领取类动作', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 0 })],
        toys: [toy(70110004, 2, 2)],
        letters: [{ state: 1 }],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1999999999', nickname: '陌生人', inviteCode: 'x', state: 1, durationSec: 11952, durationMin: 240 }],
        },
    }), {
        'claim-letter': cur => ({ ...cur, letters: [] }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_start_trip: false,
        travel_auto_buy_food: true,
        travel_auto_guard_swap: true,
        travel_auto_claim_letter: true,
        travel_auto_invite: true,
        travel_auto_invite_uids: ['1014343107'],
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(result.trip, 0, '没有白名单邀请时不出游');
    assert.equal(result.accepted, 0);
    assert.equal(result.bought, 0, '不买食物');
    assert.ok(!h.names().includes('place-item'), '不自己出发');
    assert.ok(!h.names().includes('buy-food'), '不触发缺货买食物');
    assert.ok(!h.names().includes('withdraw-guard'), '不收回守护狗');
    assert.ok(!h.names().includes('deploy-guard'), '不补看护位');
    assert.ok(h.names().includes('claim-letter'), '领取类动作照常执行');
    assert.equal(result.letters, 1);
    assert.ok(!h.names().includes('send-invite'), '自己没出发，自然也没有邀请窗口可发邀请');
    assert.ok(h.logs.some(row => /已关闭自动出发，只接受白名单同游邀请/.test(row.message)));
});

test('自动出发关闭（仅接受白名单同游邀请）：收到白名单好友的邀请仍结伴出发，且不带行囊、不买食物', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 0 })],
        toys: [toy(70110004, 2, 2)],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 106, durationSec: 9936, durationMin: 240 }],
        },
    }), {
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    const placeBase = h.deps.placeTravelItem;
    h.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_start_trip: false,
        travel_auto_buy_food: true,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(result.trip, 1, '白名单同游邀请照常接受');
    assert.equal(result.accepted, 1);
    assert.equal(result.bought, 0);
    assert.ok(!h.names().includes('buy-food'));
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.companionUid, '1014343107');
    assert.equal(place.inviteCode, 'y');
    assert.equal(place.companionTripNumber, 106);
    assert.equal(place.foodId, '', '被邀请方不带食物');
    assert.equal(place.toyId, '', '被邀请方不带玩具');
    assert.ok(h.logs.some(row => /已接受「风筝有风」的同游邀请并结伴出发/.test(row.message)));
});

test('自动出发关闭（仅接受白名单同游邀请）：非白名单邀请不接；同时关掉自动接受时只领取不出游', async () => {
    const state = baseState({
        invites: {
            inviteOpen: false,
            received: [{ uid: '1999999999', nickname: '陌生人', inviteCode: 'x', state: 1, durationSec: 11952, durationMin: 240 }],
        },
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_start_trip: false,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(result.trip, 0, '陌生人（不在白名单）的邀请不能接受，也不能因此变成自己出发');
    assert.ok(!h.names().includes('place-item'));

    const h2 = harness(state, { passState: () => ({ claimable: [] }) });
    const result2 = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_start_trip: false,
        travel_auto_accept_invite: false,
    }, h2.deps);
    assert.equal(result2.trip, 0);
    assert.ok(!h2.names().includes('place-item'), '自动接受没开时，只领取、不出游');
});

test('自动出发开关默认值与持久化：默认配置为 true，保存 false/true 都能落盘，活动结束后归一化为 false', () => {
    const rules = require('../dist/config/account-config-rules');
    assert.equal(rules.DEFAULT_ACCOUNT_CONFIG.automation.travel_auto_start_trip, true, '默认自动出发保持开启');
    assert.ok(rules.ALLOWED_AUTOMATION_KEYS.has('travel_auto_start_trip'), '保存白名单里包含该键');
    const off = rules.normalizeAccountConfig({ automation: { travel_auto_start_trip: false } }, rules.DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(off.automation.travel_auto_start_trip, false, '保存 false 生效');
    assert.equal(off.automation.travel_auto_accept_invite, false, '不顺手改别的开关');
    const on = rules.normalizeAccountConfig({ automation: { travel_auto_start_trip: true } }, { ...off, automation: { ...off.automation, travel_auto_start_trip: false } }, 'patch');
    assert.equal(on.automation.travel_auto_start_trip, true, '保存 true 生效');
    const { normalizeTravelSwitches, TRAVEL_ACTIVITY_END_SEC } = require('../dist/config/travel-activity-window');
    const flags = { travel_auto_start_trip: false };
    normalizeTravelSwitches(flags, TRAVEL_ACTIVITY_END_SEC + 1);
    assert.equal(flags.travel_auto_start_trip, false);
    const active = { travel_auto_start_trip: false };
    normalizeTravelSwitches(active, TRAVEL_ACTIVITY_END_SEC);
    assert.equal(active.travel_auto_start_trip, false, '活动期内保持原值');
    const ended = { travel_auto_start_trip: true };
    normalizeTravelSwitches(ended, TRAVEL_ACTIVITY_END_SEC + 1);
    assert.equal(ended.travel_auto_start_trip, false, '活动结束后归一化关闭');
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

test('同游白名单剔除自己的 gid：自己不可能邀请/接受自己，剩下的空列表仍是谁都不处理', () => {
    // 实网账号 yu（gid 1296431166）的历史配置把自己也勾进了白名单
    assert.deepEqual(
        travelWhiteList(['1296431166', '1004903392', '1000136309', '1000744991', '1217192699'], '1296431166'),
        ['1004903392', '1000136309', '1000744991', '1217192699'],
        '自己的 gid 被剔除，其余条目原样保留',
    );
    assert.deepEqual(travelWhiteList(['1296431166'], '1296431166'), [], '只剩自己时等于空名单');
    assert.deepEqual(travelWhiteList(['1296431166'], 1296431166), [], '数字 gid 同样识别');
    assert.deepEqual(travelWhiteList(['1296431166', '1004903392'], ''), ['1296431166', '1004903392'], '读不到自己 gid 时不做剔除');
    assert.deepEqual(travelWhiteList(['1296431166', '1004903392'], 0), ['1296431166', '1004903392'], 'gid=0 是未登录占位，不误删');
    // 被邀请方选邀请时同样跳过自己
    const fromSelf = { uid: '1296431166', nickname: '谕', state: 1, inviteCode: 'self-code', durationSec: 11952, durationMin: 240 };
    const fromFriend = { uid: '1004903392', nickname: '7.', state: 106, inviteCode: 'friend-code', durationSec: 9936, durationMin: 240 };
    assert.equal(pickCompanionInvite([fromSelf], ['1296431166'], '1296431166'), null, '自己 uid 的邀请永远不选');
    assert.deepEqual(
        pickCompanionInvite([fromSelf, fromFriend], ['1296431166', '1004903392'], '1296431166'),
        { uid: '1004903392', nickname: '7.', inviteCode: 'friend-code', companionTripNumber: 106 },
        '跳过自己后仍能命中真正的白名单好友',
    );
});

test('自动化运行时剔除自己：白名单只剩自己时不接受也不邀请，带好友时只处理好友', async () => {
    const SELF = '1296431166';
    const FRIEND = '1004903392';
    // 接受：白名单只有自己 → 等于空名单，不接邀请，也不因此变成自己出发（自动出发关）
    const onlySelf = harness(baseState({
        invites: { inviteOpen: false, received: [{ uid: FRIEND, nickname: '7.', inviteCode: 'y', state: 1, durationSec: 11952, durationMin: 240 }] },
    }), { passState: () => ({ claimable: [] }) });
    onlySelf.deps.getSelfGid = () => SELF;
    const r1 = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS, travel_auto_start_trip: false, travel_auto_accept_invite: true, travel_auto_accept_uids: [SELF],
    }, onlySelf.deps);
    assert.equal(r1.trip, 0);
    assert.ok(!onlySelf.names().includes('place-item'));
    assert.ok(onlySelf.logs.some(row => /白名单为空/.test(row.message)));

    // 邀请：白名单 [自己, 好友]，名单里自己和好友都「可邀请」→ 只邀请好友
    const inviting = harness(travelingState({ invites: { inviteOpen: true } }), {
        invites: () => ({
            sent: [
                { uid: SELF, state: 1, pending: false, nickname: '自己' },
                { uid: FRIEND, state: 1, pending: false, nickname: '7.' },
            ],
            received: [], degraded: false,
        }),
    });
    inviting.deps.getSelfGid = () => SELF;
    const r2 = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS, travel_auto_invite: true, travel_auto_invite_uids: [SELF, FRIEND],
    }, inviting.deps);
    assert.deepEqual(inviting.calls.filter(call => call.name === 'send-invite').map(call => call.value.uid), [FRIEND], '不会给自己发邀请');
    assert.equal(r2.invited, 1);

    // 邀请：白名单只有自己 → 等于空名单，连名单都不读
    const selfOnlyInvite = harness(travelingState({ invites: { inviteOpen: true } }), {
        invites: () => ({ sent: [{ uid: SELF, state: 1, pending: false }], received: [], degraded: false }),
    });
    selfOnlyInvite.deps.getSelfGid = () => SELF;
    await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_invite: true, travel_auto_invite_uids: [SELF] }, selfOnlyInvite.deps);
    assert.ok(!selfOnlyInvite.names().includes('send-invite'));
    assert.ok(!selfOnlyInvite.names().includes('read-invites'));
});

test('挑选可接受的同游邀请：白名单 + 有效行程序号(state>0) + 有邀请码 + 有有效时长，缺一不可', () => {
    const valid = { uid: '1014343107', nickname: '风筝有风', state: 1, inviteCode: 'code-1', durationSec: 11952, durationMin: 240 };
    assert.deepEqual(pickCompanionInvite([valid], ['1014343107']), { uid: '1014343107', nickname: '风筝有风', inviteCode: 'code-1', companionTripNumber: 1 });
    // 实网 state=106 是邀请方行程序号（不是「1=待处理」枚举），必须原样作为 companionTripNumber 透传给 field 5
    assert.deepEqual(
        pickCompanionInvite([{ ...valid, state: 106 }], ['1014343107']),
        { uid: '1014343107', nickname: '风筝有风', inviteCode: 'code-1', companionTripNumber: 106 },
        'state=106 的邀请必须被选中，并带出行程序号 106（固定发 1 会被服务端回 1049018）',
    );
    // 只有 durationMin 或只有 durationSec 任一为正都算有效时长
    assert.ok(pickCompanionInvite([{ ...valid, durationSec: 0 }], ['1014343107']));
    assert.ok(pickCompanionInvite([{ ...valid, durationMin: 0 }], ['1014343107']));
    // 行程序号非法（0 / 负数 / 非整数 / 缺席）、缺邀请码、时长为 0 或缺席、非法 uid、不在白名单 → 一律跳过
    for (const bad of [
        { ...valid, state: 0 },
        { ...valid, state: -1 },
        { ...valid, state: 1.5 },
        { ...valid, state: 'abc' },
        { ...valid, state: undefined },
        { ...valid, inviteCode: '   ' },
        { ...valid, inviteCode: undefined },
        { ...valid, durationSec: 0, durationMin: 0 },
        { ...valid, durationSec: undefined, durationMin: undefined },
        { ...valid, uid: 'abc' },
        { ...valid, uid: '1999999999' },
    ]) {
        assert.equal(pickCompanionInvite([bad], ['1014343107']), null, `应跳过 ${JSON.stringify(bad)}`);
    }
    // 空白名单 / 非数组名单 / 非数组邀请列表：谁都不接
    assert.equal(pickCompanionInvite([valid], []), null);
    assert.equal(pickCompanionInvite([valid], '1014343107'), null);
    assert.equal(pickCompanionInvite(undefined, ['1014343107']), null);
    // 多个邀请里跳过无效的，选中后面有效的白名单好友
    assert.deepEqual(
        pickCompanionInvite([
            { uid: '1014343107', nickname: '无行程号', state: 0, inviteCode: 'old', durationSec: 100 },
            { uid: '1129379473', nickname: '缺码的', state: 1, durationSec: 100 },
            { uid: '1220537209', nickname: '有效的', state: 106, inviteCode: 'good', durationMin: 240 },
        ], ['1014343107', '1129379473', '1220537209']),
        { uid: '1220537209', nickname: '有效的', inviteCode: 'good', companionTripNumber: 106 },
    );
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

test('自动接受同游邀请：只接白名单好友，接受 = 带着邀请人 uid 与邀请码走 PlaceItem 出发', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
        invites: {
            inviteOpen: false,
            received: [
                { uid: '1999999999', nickname: '陌生人', inviteCode: 'x', state: 1, durationSec: 11952, durationMin: 240 },
                { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 1, durationSec: 11952, durationMin: 240 },
            ],
        },
    }), {
        // 结伴出发后进入对方行程：狗变成旅行中。
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    // PlaceItem 回包的 companions 里出现邀请人 uid 才算服务端确认同行
    const placeBase = h.deps.placeTravelItem;
    h.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);

    // 只发 PlaceItem（带同游参数），不再向不存在的 TravelService.AcceptInvite 发请求。
    assert.deepEqual(h.names().filter(name => name === 'place-item' || name === 'accept-invite'), ['place-item']);
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.companionUid, '1014343107', '只接白名单里的邀请人，陌生人的 x 不能带');
    assert.equal(place.inviteCode, 'y', '必须带上白名单好友那份邀请的邀请码');
    assert.equal(place.companionTripNumber, 1, 'state=1 的邀请带行程序号 1');
    // 被邀请方同游不用选食物和玩具：行囊由邀请方提供，调用参数里也不带行囊
    assert.equal(place.foodId, '', '被邀请方不带食物');
    assert.equal(place.toyId, '', '被邀请方不带玩具');
    assert.equal(place.foodCount, 0);
    assert.equal(place.toyCount, 0);
    assert.equal(result.accepted, 1);
    assert.equal(result.trip, 1, '带同游参数的 PlaceItem 被受理即视为已接受并出发');
    assert.ok(h.logs.some(row => /已接受「风筝有风」的同游邀请并结伴出发/.test(row.message)));
});

test('自动接受同游邀请：被邀请方不用选食物和玩具，无库存/未解锁食物也不拦出发，不购买', async () => {
    // 没有任何食物库存（食物全为 0），被邀请方也应能接受邀请出发：行囊由邀请方提供
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 0 })],
        toys: [toy(70110003, 0)],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 106, durationSec: 9936, durationMin: 240 }],
        },
    }), {
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    const placeBase = h.deps.placeTravelItem;
    h.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_buy_food: true,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(result.trip, 1, '没有食物库存也能接受邀请出发（行囊由邀请方提供）');
    assert.equal(result.accepted, 1);
    assert.equal(result.bought, 0, '被邀请方不需要买食物');
    assert.ok(!h.names().includes('buy-food'));
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.foodId, '');
    assert.equal(place.toyId, '');
    assert.equal(place.companionUid, '1014343107');
    assert.equal(place.companionTripNumber, 106);
    assert.ok(h.logs.some(row => /不带行囊/.test(row.message)), '日志要说清被邀请方不带行囊');
});

test('自动接受同游邀请：state=106 的邀请把 106 作为 companionTripNumber 透传（不是固定 1）', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 106, durationSec: 9936, durationMin: 240 }],
        },
    }), {
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    const placeBase = h.deps.placeTravelItem;
    h.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.companionUid, '1014343107');
    assert.equal(place.inviteCode, 'y');
    assert.equal(place.companionTripNumber, 106, 'field 5 必须是邀请里的 state（邀请方行程序号）');
    assert.equal(result.accepted, 1);
});

test('自动接受同游邀请：邀请缺少邀请码时不带同游参数，回退成独自出发', async () => {
    // 旧数据 / 半截回包可能缺 inviteCode：没有邀请码无法结伴（PlaceItem 会拒绝），
    // 此时不应带上一个空码硬发，而是按普通出发处理并明确跳过「接受」。
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', state: 1, durationSec: 11952, durationMin: 240 }],
        },
    }), {
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.companionUid, undefined, '缺邀请码不得带不完整的同游参数');
    assert.equal(place.inviteCode, undefined);
    assert.equal(result.accepted, 0);
    assert.equal(result.trip, 1, '普通出发照常进行');
    assert.ok(h.logs.some(row => /缺少邀请码/.test(row.message)));
});

test('自动接受同游邀请：白名单好友的邀请先于陌生人命中；出发失败（如游历结算未领）时不算接受成功、也不再自己出发', async () => {
    const received = [
        { uid: '1999999999', nickname: '陌生人', inviteCode: 'x', state: 1, durationSec: 11952, durationMin: 240 },
        { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 1, durationSec: 11952, durationMin: 240 },
        { uid: '1129379473', nickname: '阿三', inviteCode: 'z', state: 1, durationSec: 11952, durationMin: 240 },
    ];
    // 白名单里有阿三（不在第一位）但不在第一个；只有白名单里的人会被选中。
    const ok = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [], invites: { inviteOpen: false, received } }), {
        passState: () => ({ claimable: [] }),
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
    });
    const placeBase = ok.deps.placeTravelItem;
    ok.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });
    const okResult = await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_accept_invite: true, travel_auto_accept_uids: ['1129379473'] }, ok.deps);
    assert.equal(okResult.accepted, 1);
    assert.equal(ok.calls.find(call => call.name === 'place-item').value.companionUid, '1129379473');

    // PlaceItem 被服务端拒绝（fail 注入）：本轮不算接受成功，也不再用同一份旧快照发第二次出发。
    const failed = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [], invites: { inviteOpen: false, received } }), {
        passState: () => ({ claimable: [] }),
        fail: ['place-item'],
    });
    const failedResult = await runTravelAutomation({ ...ONLY_TRAVEL_FLAGS, travel_auto_accept_invite: true, travel_auto_accept_uids: ['1014343107'] }, failed.deps);
    assert.equal(failedResult.accepted, 0, 'PlaceItem 没被受理就不能算接受成功');
    assert.equal(failedResult.trip, 0);
    assert.equal(failedResult.errors, 1);
    assert.equal(failed.names().filter(name => name === 'place-item').length, 1, '失败后不得重试第二次出发');
    assert.ok(!failed.names().includes('accept-invite'), '不再调用不存在的 AcceptInvite');
});

test('自动接受同游邀请：回包未确认同行（companions 无邀请人）时只算出发、不计接受成功', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 1, durationSec: 11952, durationMin: 240 }],
        },
    }), {
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
        passState: () => ({ claimable: [] }),
    });
    // 服务端回包没有 companionConfirmed（或为 false）：宠物已出发但未确认同行
    const placeBase = h.deps.placeTravelItem;
    h.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: false });

    const result = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(result.trip, 1, '出发本身已被受理');
    assert.equal(result.accepted, 0, '未确认同行不能计为接受成功');
    assert.ok(h.logs.some(row => /未确认.*同行/.test(row.message)), '要明确记录未确认');
    assert.ok(!h.logs.some(row => /已接受「风筝有风」的同游邀请并结伴出发/.test(row.message)), '不能报结伴成功');
});

test('自动接受同游邀请：1049018 过期邀请不计成功、不重试；状态异常 / 时长为 0 的邀请不会被选中', async () => {
    const h = harness(baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风筝有风', inviteCode: 'expired-code', state: 1, durationSec: 11952, durationMin: 240 }],
        },
    }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.placeTravelItem = async (input) => {
        h.calls.push({ name: 'place-item', value: input });
        throw new Error('PlaceItem 被服务端拒绝（code=1049018 当前同游邀请已失效，请等待好友重新邀请（code=1049018））');
    };
    const expired = await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
    }, h.deps);
    assert.equal(expired.accepted, 0);
    assert.equal(expired.trip, 0);
    assert.equal(expired.errors, 1);
    assert.equal(h.names().filter(name => name === 'place-item').length, 1, '失效邀请只尝试一次，不重试');

    // 邀请无有效行程序号 / 时长为 0：直接跳过，不带同游参数，也不报错
    for (const bad of [
        { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 0, durationSec: 11952, durationMin: 240 },
        { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', durationSec: 11952, durationMin: 240 },
        { uid: '1014343107', nickname: '风筝有风', inviteCode: 'y', state: 1, durationSec: 0, durationMin: 0 },
    ]) {
        const skipped = harness(baseState({
            foods: [food(5, { level: 5, owned: 1 })],
            toys: [],
            invites: { inviteOpen: false, received: [bad] },
        }), {
            'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
            passState: () => ({ claimable: [] }),
        });
        const r = await runTravelAutomation({
            ...ONLY_TRAVEL_FLAGS,
            travel_auto_accept_invite: true,
            travel_auto_accept_uids: ['1014343107'],
        }, skipped.deps);
        const place = skipped.calls.find(call => call.name === 'place-item').value;
        assert.equal(place.companionUid, undefined, '无效邀请不得带同游参数');
        assert.equal(r.accepted, 0);
        assert.equal(r.trip, 1, '普通出发照常进行');
    }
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

// ===== 自定义携带食物 / 玩具份数 =====

test('携带份数配置：默认各 1 份并进入保存白名单，数值归一化不吃布尔兜底', () => {
    const rules = require('../dist/config/account-config-rules');
    const defaults = rules.DEFAULT_ACCOUNT_CONFIG.automation;
    assert.equal(defaults.travel_auto_food_count, 1, '默认每次 1 份食物');
    assert.equal(defaults.travel_auto_toy_count, 1, '默认每次 1 份玩具');
    assert.ok(rules.ALLOWED_AUTOMATION_KEYS.has('travel_auto_food_count'));
    assert.ok(rules.ALLOWED_AUTOMATION_KEYS.has('travel_auto_toy_count'));

    // patch 保存自定义份数生效，且不影响其它字段
    const saved = rules.normalizeAccountConfig({
        automation: { travel_auto_food_count: 3, travel_auto_toy_count: 2 },
    }, rules.DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(saved.automation.travel_auto_food_count, 3);
    assert.equal(saved.automation.travel_auto_toy_count, 2);
    assert.equal(saved.automation.travel_auto_start_trip, true);

    // 字符串数字也接受；越界按合法区间钳制
    const parsed = rules.normalizeAccountConfig({
        automation: { travel_auto_food_count: '4', travel_auto_toy_count: '0' },
    }, rules.DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(parsed.automation.travel_auto_food_count, 4);
    assert.equal(parsed.automation.travel_auto_toy_count, 0, '玩具 0 份合法，表示不带玩具');

    for (const [input, expected] of [[0, 1], [-5, 1], [99, 9], [2.7, 2], [true, 1], ['abc', 1], [null, 1], [undefined, 1]]) {
        const foodCfg = rules.normalizeAccountConfig({ automation: { travel_auto_food_count: input } }, rules.DEFAULT_ACCOUNT_CONFIG, 'patch');
        assert.equal(foodCfg.automation.travel_auto_food_count, expected, `食物份数 ${JSON.stringify(input)} 应归一化为 ${expected}`);
    }
    for (const [input, expected] of [[-1, 0], [0, 0], [99, 9], [2.9, 2], [true, 1], ['abc', 1], [null, 1], [undefined, 1]]) {
        const toyCfg = rules.normalizeAccountConfig({ automation: { travel_auto_toy_count: input } }, rules.DEFAULT_ACCOUNT_CONFIG, 'patch');
        assert.equal(toyCfg.automation.travel_auto_toy_count, expected, `玩具份数 ${JSON.stringify(input)} 应归一化为 ${expected}`);
    }
    // 活动结束后携带份数不被布尔关闭逻辑误伤
    const { normalizeTravelSwitches, TRAVEL_ACTIVITY_END_SEC } = require('../dist/config/travel-activity-window');
    const after = { travel_auto_food_count: 3, travel_auto_toy_count: 2 };
    normalizeTravelSwitches(after, TRAVEL_ACTIVITY_END_SEC + 1);
    assert.equal(after.travel_auto_food_count, 3);
    assert.equal(after.travel_auto_toy_count, 2);
});

test('食物份数按配置取目标份数，受食物 placeMax 截断；库存不足时只选可补买的', () => {
    const state = {
        foods: [
            food(5, { level: 5, owned: 1, placeMax: 9 }),
            food(4, { level: 4, owned: 2, placeMax: 3 }),
            food(1, { level: 1, owned: 5, placeMax: 9 }),
        ],
    };
    // 配置 3 份：5 号库存 1 但允许金币购买可补足 → 仍选 5 号并带 3 份
    const picked = pickTravelFood(state, { ...DEFAULT_FLAGS, travel_auto_food_count: 3 });
    assert.equal(picked.id, '5');
    assert.equal(picked.tripFoodCount, 3);
    // 配置 4 份但 4 号食物 placeMax=3 → 截断为 3 份
    const capped = pickTravelFood({ foods: [food(4, { owned: 10, placeMax: 3 })] }, { ...DEFAULT_FLAGS, travel_auto_food_count: 4 });
    assert.equal(capped.tripFoodCount, 3);
    // 不允许购买：5 号库存 1 < 目标 3，4 号库存 2 < 3，1 号库存 5 >= 3 → 落到 1 号
    const noBuy = pickTravelFood(state, { ...DEFAULT_FLAGS, travel_auto_buy_food: false, travel_auto_food_count: 3 });
    assert.equal(noBuy.id, '1');
    assert.equal(noBuy.tripFoodCount, 3);
    // 不允许购买且所有食物库存都不足目标份数 → 返回 null（不拿不足份数硬发）
    const none = pickTravelFood({ foods: [food(5, { owned: 1 }), food(1, { owned: 2 })] }, { ...DEFAULT_FLAGS, travel_auto_buy_food: false, travel_auto_food_count: 3 });
    assert.equal(none, null);
    // 未配置份数时保持旧行为：1 份，库存 > 0 即可
    const legacy = pickTravelFood({ foods: [food(5, { owned: 1 })] }, { ...DEFAULT_FLAGS, travel_auto_buy_food: false });
    assert.equal(legacy.id, '5');
    assert.equal(legacy.tripFoodCount, 1);
});

test('玩具份数按配置取，不超过食物份数与库存；配置 0 份表示不带玩具', () => {
    const state = { toys: [toy(70110004, 5, 3), toy(70110003, 2, 1)] };
    // 未配置：默认 1 份，选稀有度最高
    assert.equal(pickTravelToy(state).id, '70110004');
    assert.equal(pickTravelToy(state).tripToyCount, 1);
    // 配置 3 份、食物 3 份：稀有度最高的 70110004 库存 5 足够 → 带 3 份
    const three = pickTravelToy(state, { travel_auto_toy_count: 3 }, 3);
    assert.equal(three.id, '70110004');
    assert.equal(three.tripToyCount, 3);
    // 配置 4 份但食物只有 2 份：不能超过食物份数 → 截断为 2 份
    const limitedByFood = pickTravelToy(state, { travel_auto_toy_count: 4 }, 2);
    assert.equal(limitedByFood.tripToyCount, 2);
    // 稀有度最高的库存只有 1 份，配置 3 份：优先选库存足够的次选（70110003 库存 2 份不足 3 → 按库存 2）
    const scarce = pickTravelToy({ toys: [toy(70110004, 1, 3), toy(70110003, 2, 1)] }, { travel_auto_toy_count: 3 }, 3);
    assert.equal(scarce.id, '70110003');
    assert.equal(scarce.tripToyCount, 2);
    // 配置 0 份：明确不带玩具
    assert.equal(pickTravelToy(state, { travel_auto_toy_count: 0 }, 3), null);
    // 没有库存：无论配置多少份都不带
    assert.equal(pickTravelToy({ toys: [toy(1, 0)] }, { travel_auto_toy_count: 3 }, 3), null);
});

test('自动出发按自定义份数写进 PlaceItem：食物 3 份 + 玩具 2 份', async () => {
    const state = baseState({
        foods: [food(5, { level: 5, owned: 3 })],
        toys: [toy(70110004, 2, 2)],
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    const result = await runTravelAutomation({
        ...DEFAULT_FLAGS,
        travel_auto_food_count: 3,
        travel_auto_toy_count: 2,
    }, h.deps);
    assert.equal(result.trip, 1);
    assert.ok(!h.names().includes('buy-food'), '库存足够配置份数时不应触发购买');
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.foodId, '5');
    assert.equal(place.foodCount, 3);
    assert.equal(place.toyId, '70110004');
    assert.equal(place.toyCount, 2);
    assert.ok(h.logs.some(row => /带「食物5」×3 \+ 「玩具70110004」×2/.test(row.message)), '出发日志应显示实际携带份数');
});

test('自动出发：目标 3 份但库存只有 1 份且允许购买时，按差额补买 2 份并核对到账', async () => {
    const state = baseState({
        foods: [food(5, { level: 5, owned: 1 })],
        toys: [],
    });
    const h = harness(state, {
        passState: () => ({ claimable: [] }),
        'buy-food': (cur, value) => ({
            ...cur,
            foods: cur.foods.map(row => row.id === '5' ? { ...row, owned: row.owned + Number(value.count) } : row),
        }),
    });
    const result = await runTravelAutomation({
        ...DEFAULT_FLAGS,
        travel_auto_food_count: 3,
    }, h.deps);
    const buy = h.calls.find(call => call.name === 'buy-food');
    assert.equal(buy.value.goodsId, '30005');
    assert.equal(buy.value.count, 2, '只补买差额 2 份，不重复买满');
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.foodId, '5');
    assert.equal(place.foodCount, 3);
    assert.equal(result.trip, 1);
    assert.equal(result.bought, 1);

    // 买完到账仍不足目标份数：不出发
    const short = harness(state, {
        passState: () => ({ claimable: [] }),
        'buy-food': (cur, value) => ({
            ...cur,
            foods: cur.foods.map(row => row.id === '5' ? { ...row, owned: row.owned + Number(value.count) - 1 } : row),
        }),
    });
    const shortResult = await runTravelAutomation({ ...DEFAULT_FLAGS, travel_auto_food_count: 3 }, short.deps);
    assert.equal(shortResult.trip, 0);
    assert.ok(!short.names().includes('place-item'));
    assert.ok(short.logs.some(row => /库存未达到 3 份/.test(row.message)));
});

test('自动出发：玩具配置 0 份时不带玩具；被邀请同游仍不带任何行囊', async () => {
    const state = baseState({
        foods: [food(5, { level: 5, owned: 2 })],
        toys: [toy(70110004, 5, 2)],
    });
    const h = harness(state, { passState: () => ({ claimable: [] }) });
    await runTravelAutomation({
        ...DEFAULT_FLAGS,
        travel_auto_food_count: 2,
        travel_auto_toy_count: 0,
    }, h.deps);
    const place = h.calls.find(call => call.name === 'place-item').value;
    assert.equal(place.foodCount, 2);
    assert.equal(place.toyId, '', '配置 0 份不带玩具');
    assert.equal(place.toyCount, 0);
    assert.ok(h.logs.some(row => /不带玩具/.test(row.message)));

    // 被邀请同游：即便配置了多份食物与玩具，也不带行囊
    const invited = harness(baseState({
        foods: [food(5, { level: 5, owned: 5 })],
        toys: [toy(70110004, 5, 2)],
        invites: {
            inviteOpen: false,
            received: [{ uid: '1014343107', nickname: '风笛有风', inviteCode: 'z', state: 3, durationSec: 11952, durationMin: 240 }],
        },
    }), {
        passState: () => ({ claimable: [] }),
        'place-item': cur => ({ ...cur, dogs: cur.dogs.map(row => row.id === '90031' ? { ...row, busy: true, state: 2 } : row) }),
    });
    const placeBase = invited.deps.placeTravelItem;
    invited.deps.placeTravelItem = async (input) => ({ ...(await placeBase(input)), companionConfirmed: true });
    await runTravelAutomation({
        ...ONLY_TRAVEL_FLAGS,
        travel_auto_start_trip: false,
        travel_auto_accept_invite: true,
        travel_auto_accept_uids: ['1014343107'],
        travel_auto_food_count: 5,
        travel_auto_toy_count: 5,
    }, invited.deps);
    const guestPlace = invited.calls.find(call => call.name === 'place-item').value;
    assert.equal(guestPlace.foodId, '');
    assert.equal(guestPlace.toyId, '');
    assert.equal(guestPlace.foodCount, 0);
    assert.equal(guestPlace.toyCount, 0);
});

// ===== 功能未开启（code=1000026）静默跳过、按天去重与冷却恢复 =====

test('功能未开启（code=1000026 / TRAVEL_FEATURE_LOCKED）：按天去重记一次 skip，不计入 errors，冷却期内不重复打 RPC', async () => {
    let nowSec = 1796980000;
    let level = 11;
    let readCalls = 0;
    let locked = true;
    const featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    const h = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.featureLockedState = featureLockedState;
    h.deps.getServerTimeSec = () => nowSec;
    h.deps.getUserLevel = () => level;
    h.deps.getTravelActivity = async () => {
        readCalls++;
        if (locked) {
            const err = new Error('宠物旅行功能未开启（code=1000026），请先在游戏内满足等级或前置解锁条件后再试');
            err.code = 'TRAVEL_FEATURE_LOCKED';
            throw err;
        }
        return baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] });
    };

    // 第 1 轮：命中 1000026 → 跳过、errors=0、记 1 条 skip 日志（非 error）
    const first = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(first.skipped, true);
    assert.equal(first.reason, 'feature-locked');
    assert.equal(first.errors, 0);
    assert.equal(readCalls, 1);
    assert.equal(h.logs.length, 1);
    assert.equal(h.logs[0].meta.result, 'skip');
    assert.equal(h.logs[0].meta.action, 'feature-locked');

    // 第 2 轮（10 分钟后，同日同等级仍在冷却期内）：直接跳过，零 RPC、零新增日志
    nowSec += 10 * 60;
    const second = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'feature-locked');
    assert.equal(second.errors, 0);
    assert.equal(readCalls, 1, '冷却期内不应重复请求 GetTravelInfo');
    assert.equal(h.logs.length, 1, '冷却期内不应重复刷日志');

    // 第 3 轮（6 小时后，冷却到期仍在同一天）：重新探测一次，仍未开启时不重复记日志
    nowSec += 6 * 3600;
    const third = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(third.skipped, true);
    assert.equal(third.reason, 'feature-locked');
    assert.equal(readCalls, 2, '冷却到期后应重新探测一次');
    assert.equal(h.logs.length, 1, '同一天内仍不应重复打印跳过日志');

    // 第 4 轮（账号升级 11 → 12 且服务端已解锁）：立即重新探测、清除锁定并正常执行出游
    level = 12;
    locked = false;
    const fourth = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(fourth.skipped, false);
    assert.equal(fourth.trip, 1);
    assert.equal(readCalls, 4, '账号升级后应立刻重检（+ 出发后刷新看护位）');
    assert.equal(featureLockedState.lockedUntilMs, 0, '解锁成功后应清空冷却状态');
});

test('功能未开启（原始 GatewayError 1000026）：跨天后重新探测并按新的一天记一次日志', async () => {
    let nowSec = 1796980000;
    let readCalls = 0;
    const featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    const h = harness(baseState());
    h.deps.featureLockedState = featureLockedState;
    h.deps.getServerTimeSec = () => nowSec;
    h.deps.getTravelActivity = async () => {
        readCalls++;
        const err = new Error('gamepb.travelpb.TravelService.GetTravelInfo 错误: code=1000026 功能未开启');
        err.code = 1000026;
        throw err;
    };

    const day1 = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(day1.reason, 'feature-locked');
    assert.equal(day1.errors, 0);
    assert.equal(readCalls, 1);
    assert.equal(h.logs.length, 1);

    // 跨天（+24 小时）：重新探测并记录新的一天一次日志
    nowSec += 24 * 3600;
    const day2 = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(day2.reason, 'feature-locked');
    assert.equal(day2.errors, 0);
    assert.equal(readCalls, 2);
    assert.equal(h.logs.length, 2);
});

// ===== 功能未开启锁定态：按账号本地持久化、重启恢复、升级/手工联动与容错 =====

test('锁定态本地持久化：落盘后模拟进程重启并登录恢复，冷却期内零 RPC、零重复日志', async (t) => {
    const os = require('node:os');
    const lockState = require('../dist/services/travel-lock-state');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-travel-lock-restart-'));
    const filePath = path.join(tmpDir, 'acc-lock.json');
    t.after(() => {
        lockState.resetRuntimeTravelFeatureLockCache();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const identity = { accountId: 'acc-restart-1', gid: '20001' };
    let nowSec = 1796980000;
    let level = 11;
    let readCalls = 0;

    // 进程 1：首次探测命中 1000026，写入磁盘
    lockState.resetRuntimeTravelFeatureLockCache();
    const store1 = lockState.createTravelFeatureLockStore(identity, { filePath });
    const h1 = harness(baseState());
    h1.deps.featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    h1.deps.featureLockStore = store1;
    h1.deps.getServerTimeSec = () => nowSec;
    h1.deps.getUserLevel = () => level;
    h1.deps.getTravelActivity = async () => {
        readCalls++;
        const err = new Error('宠物旅行功能未开启（code=1000026）');
        err.code = 'TRAVEL_FEATURE_LOCKED';
        throw err;
    };

    const r1 = await runTravelAutomation(DEFAULT_FLAGS, h1.deps);
    assert.equal(r1.skipped, true);
    assert.equal(r1.reason, 'feature-locked');
    assert.equal(r1.errors, 0);
    assert.equal(readCalls, 1);
    assert.equal(h1.logs.length, 1);
    assert.equal(fs.existsSync(filePath), true, '命中 1000026 后应写入磁盘');

    // 模拟 worker 重启 / 重新登录：清空进程内缓存，用新的内存状态 + 登录后 hydrate 恢复
    lockState.resetRuntimeTravelFeatureLockCache();
    const hydrated = auto.hydrateTravelFeatureLockState(identity, { filePath });
    assert.equal(hydrated.lockedLevel, 11);
    assert.ok(hydrated.lockedUntilMs > nowSec * 1000);

    nowSec += 15 * 60; // 重启 15 分钟后首轮 tick，仍在冷却期、同日同等级
    const store2 = lockState.createTravelFeatureLockStore(identity, { filePath });
    const h2 = harness(baseState());
    h2.deps.featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    h2.deps.featureLockStore = store2;
    h2.deps.getServerTimeSec = () => nowSec;
    h2.deps.getUserLevel = () => level;
    h2.deps.getTravelActivity = async () => {
        readCalls++;
        throw new Error('不应在冷却期内发出 GetTravelInfo');
    };

    const r2 = await runTravelAutomation(DEFAULT_FLAGS, h2.deps);
    assert.equal(r2.skipped, true);
    assert.equal(r2.reason, 'feature-locked');
    assert.equal(r2.errors, 0);
    assert.equal(readCalls, 1, '重启恢复后仍在冷却期内，首轮必须零 GetTravelInfo RPC');
    assert.equal(h2.logs.length, 0, '重启恢复后同日不应重复打印跳过日志');
});

test('锁定态本地持久化：重启后账号升级立刻重探，解锁成功后同步清空内存与磁盘文件', async (t) => {
    const os = require('node:os');
    const lockState = require('../dist/services/travel-lock-state');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-travel-lock-levelup-'));
    const filePath = path.join(tmpDir, 'acc-levelup.json');
    t.after(() => {
        lockState.resetRuntimeTravelFeatureLockCache();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const identity = { accountId: 'acc-levelup', gid: '20002' };
    const nowSec = 1796980000;
    lockState.saveTravelFeatureLockState({
        loggedDay: lockState.travelLockDayKey(nowSec * 1000),
        lockedUntilMs: (nowSec + 6 * 3600) * 1000,
        lockedLevel: 11,
    }, identity, { filePath });
    assert.equal(fs.existsSync(filePath), true);

    // 模拟重启后登录后账号已升到 12 级且功能已开启
    lockState.resetRuntimeTravelFeatureLockCache();
    auto.hydrateTravelFeatureLockState(identity, { filePath });

    let readCalls = 0;
    const h = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    h.deps.featureLockStore = lockState.createTravelFeatureLockStore(identity, { filePath });
    h.deps.getServerTimeSec = () => nowSec + 600;
    h.deps.getUserLevel = () => 12;
    const origGet = h.deps.getTravelActivity;
    h.deps.getTravelActivity = async () => {
        readCalls++;
        return origGet();
    };

    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(result.skipped, false);
    assert.equal(result.trip, 1);
    assert.ok(readCalls >= 1, '升级后应立刻突破冷却重新探测');
    assert.equal(h.deps.featureLockedState.lockedUntilMs, 0, '解锁成功后应清空内存锁定态');
    assert.equal(fs.existsSync(filePath), false, '解锁成功后应清除磁盘锁定文件');
});

test('手工与自动化状态联动：手工命中 1000026 让自动化跳过，手工重新检测成功后自动化立即恢复探测', async (t) => {
    const os = require('node:os');
    const lockState = require('../dist/services/travel-lock-state');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-travel-lock-sync-'));
    const filePath = path.join(tmpDir, 'sync.json');
    t.after(() => {
        lockState.resetRuntimeTravelFeatureLockCache();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const identity = { accountId: 'acc-sync', gid: '20003' };
    const nowSec = 1796980000;
    lockState.resetRuntimeTravelFeatureLockCache();

    // 1. 模拟用户在活动面板手动点开宠物旅行并撞到 1000026
    lockState.recordRuntimeTravelFeatureLocked({ nowMs: nowSec * 1000, level: 11 }, identity, { filePath });

    let readCalls = 0;
    const runtimeStore = {
        load: () => lockState.getRuntimeTravelFeatureLock(identity, { filePath }),
        save: (state) => lockState.saveRuntimeTravelFeatureLock(state, identity, { filePath }),
        clear: () => lockState.clearRuntimeTravelFeatureLock(identity, { filePath }),
    };
    const h = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    h.deps.featureLockStore = runtimeStore;
    h.deps.getServerTimeSec = () => nowSec + 300;
    h.deps.getUserLevel = () => 11;
    const origGet = h.deps.getTravelActivity;
    h.deps.getTravelActivity = async () => {
        readCalls++;
        return origGet();
    };

    // 自动化下一轮应直接复用手工写入的锁定态，零 RPC
    const skipped = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, 'feature-locked');
    assert.equal(readCalls, 0, '手工写入锁定态后，自动化不应再发 GetTravelInfo');

    // 2. 模拟用户在前端点击「重新检测」并成功拿到数据 → 清空运行时与磁盘锁定态
    lockState.clearRuntimeTravelFeatureLock(identity, { filePath });
    assert.equal(fs.existsSync(filePath), false);

    // 自动化下一轮立即恢复探测并正常执行
    const resumed = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(resumed.skipped, false);
    assert.equal(resumed.trip, 1);
    assert.ok(readCalls >= 1, '手工重新检测成功后，自动化应立即恢复探测');
});

test('锁定态多账号隔离：不同 accountId 与不同 gid 各自落盘，互不污染', (t) => {
    const os = require('node:os');
    const lockState = require('../dist/services/travel-lock-state');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-travel-lock-multi-'));
    const prevDataDir = process.env.FARM_DATA_DIR;
    const prevAccountId = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_DATA_DIR = tmpDir;
    delete process.env.FARM_ACCOUNT_ID;
    t.after(() => {
        if (prevDataDir === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = prevDataDir;
        if (prevAccountId === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccountId;
        lockState.resetRuntimeTravelFeatureLockCache();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const accA = { accountId: 'acc-alpha', gid: '30001' };
    const accB = { accountId: 'acc-beta', gid: '30002' };
    const fileA = lockState.getTravelFeatureLockFile(accA);
    const fileB = lockState.getTravelFeatureLockFile(accB);
    assert.ok(fileA.startsWith(tmpDir), '应写入临时 FARM_DATA_DIR，不污染真实 core/data');
    assert.notEqual(fileA, fileB, '不同 accountId 应映射到不同文件');

    lockState.saveTravelFeatureLockState({
        loggedDay: '2027-01-01',
        lockedUntilMs: 1797000000000,
        lockedLevel: 10,
    }, accA);
    assert.equal(lockState.loadTravelFeatureLockState(accA).lockedLevel, 10);
    assert.equal(lockState.loadTravelFeatureLockState(accB).lockedUntilMs, 0, '账号 A 锁定不得影响账号 B');

    // 未配置 FARM_ACCOUNT_ID 时按 gid 隔离
    const gidA = { gid: '40001' };
    const gidB = { gid: '40002' };
    assert.notEqual(lockState.getTravelFeatureLockFile(gidA), lockState.getTravelFeatureLockFile(gidB));
    lockState.saveTravelFeatureLockState({
        loggedDay: '2027-01-01',
        lockedUntilMs: 1797000000000,
        lockedLevel: 9,
    }, gidA);
    assert.equal(lockState.loadTravelFeatureLockState(gidA).lockedLevel, 9);
    assert.equal(lockState.loadTravelFeatureLockState(gidB).lockedUntilMs, 0);
});

test('锁定态持久化容错：缺失、空文件、损坏 JSON、版本不匹配或非法字段均安全降级不抛错', async (t) => {
    const os = require('node:os');
    const lockState = require('../dist/services/travel-lock-state');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-travel-lock-corrupt-'));
    t.after(() => {
        lockState.resetRuntimeTravelFeatureLockCache();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const missingPath = path.join(tmpDir, 'does-not-exist.json');
    assert.deepEqual(
        lockState.loadTravelFeatureLockState('acc-x', { filePath: missingPath }),
        { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 },
    );

    const cases = [
        ['empty.json', ''],
        ['whitespace.json', '   \n\t  '],
        ['broken.json', '{not-valid-json'],
        ['wrong-version.json', JSON.stringify({ version: 99, loggedDay: '2027-01-01', lockedUntilMs: 1797000000000, lockedLevel: 11 })],
        ['bad-types.json', JSON.stringify({ version: 1, loggedDay: 123, lockedUntilMs: 'nan', lockedLevel: -5 })],
        ['array.json', '[]'],
    ];

    for (const [name, content] of cases) {
        const filePath = path.join(tmpDir, name);
        fs.writeFileSync(filePath, content, 'utf8');
        const loaded = lockState.loadTravelFeatureLockState('acc-x', { filePath });
        assert.deepEqual(loaded, { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 }, `${name} 应安全降级为空状态`);
    }

    // 即使磁盘文件已损坏，runTravelAutomation 仍可正常执行不抛错
    const brokenPath = path.join(tmpDir, 'broken.json');
    const h = harness(baseState({ foods: [food(5, { level: 5, owned: 1 })], toys: [] }), {
        passState: () => ({ claimable: [] }),
    });
    h.deps.featureLockedState = { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
    h.deps.featureLockStore = lockState.createTravelFeatureLockStore('acc-x', { filePath: brokenPath });
    const result = await runTravelAutomation(DEFAULT_FLAGS, h.deps);
    assert.equal(result.skipped, false);
    assert.equal(result.trip, 1);
    assert.equal(result.errors, 0);
});
