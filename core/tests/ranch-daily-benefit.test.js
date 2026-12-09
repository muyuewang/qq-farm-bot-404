// 牧场每日福利：官方把槽 6 的免费商品从 2001 换成 2013「每日福利」（奖励罐头×5），
// 自动领取必须按商品语义识别，不能写死编号或「每日限购 1 次」；
// 静默跳过也不能再被记成「今日已完成」。网络层全部替换为固定回包，不连接服务端。
// 覆盖 core/src/services/ranch/daily-benefit.ts 的商品识别与回包确认，
// 以及 core/src/services/ranch/daily.ts 的每日例程状态与观测。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const BENEFIT_PATH = path.join(__dirname, '../dist/services/ranch/daily-benefit.js');
const DAILY_PATH = path.join(__dirname, '../dist/services/ranch/daily.js');

function load(file, imports) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
        exports: module.exports, module, BigInt, console,
        require: name => { assert.ok(name in imports, `未注入依赖: ${name}`); return imports[name]; },
    });
    return module.exports;
}

const reward = (count = 5) => ({ id: 80021, count });

function makeGood(overrides = {}) {
    return {
        goods_id: '2013', name: '每日福利', is_free: true, price: { id: 0, count: 0 },
        is_available: true, is_owned: false, ad_only: false, share: { share_only: false },
        purchase_limit: { limit_type: 1, limit_count: '1', bought_count: '0' },
        reward_items: [reward()],
        ...overrides,
    };
}

function benefitHarness(options = {}) {
    const calls = [];
    const recorded = [];
    const good = options.good === undefined ? makeGood() : options.good;
    const goods = options.goods ?? (good ? [good] : []);
    const imports = {
        './transport': {
            inScene: fn => fn(),
            rpc: async (route, body, write) => {
                calls.push({ route, body, write });
                if (route === 'canShop') return { goods_list: goods };
                if (options.buyError) throw options.buyError;
                return options.buyReply ?? {
                    success: true, goods_id: good.goods_id, reward_items: good.reward_items,
                    purchase_limit: { limit_type: 1, bought_count: '1' },
                };
            },
        },
        './model': {
            quantity: value => String(value ?? '0'),
            itemDto: item => ({ id: Number(item.id), count: String(item.count), name: '罐头(1小时)' }),
            signature: items => items.map(item => `${item.id}:${item.count}`).sort().join('|'),
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
        './operation-state': { forCurrentAccount: () => ({ withLock: fn => fn(), spend: (_, fn) => fn() }) },
        './daily-share': { getState: () => ({ dateKey: '2026-12-09' }) },
        '../operation-ledger': { recordRanchOperation: entry => recorded.push(entry) },
    };
    return { ...load(BENEFIT_PATH, imports), calls, recorded };
}

function buyCalls(harness) {
    return harness.calls.filter(call => call.route === 'buyCan');
}

/** 请求体来自 vm 沙箱，原型不同，序列化后再比较。 */
function buyBodies(harness) {
    return JSON.parse(JSON.stringify(buyCalls(harness).map(call => call.body)));
}

test('免费福利商品换 ID 后仍能领取，并按回包限额确认', async () => {
    const h = benefitHarness();
    const state = await h.read();
    assert.equal(state.hasGift, true);
    assert.equal(state.available, true);
    assert.equal(state.claimed, false);

    const outcome = await h.claim();
    assert.equal(outcome.claimed, true);
    assert.equal(outcome.skipped, false);
    assert.deepEqual(buyBodies(h), [{ goods_id: '2013', count: 1 }]);
    assert.deepEqual(JSON.parse(JSON.stringify(h.recorded)), [{
        action: 'claimDailyBenefit', label: '领取每日福利', completed: 1, costs: [],
        rewards: [{ id: 80021, name: '罐头(1小时)', count: 5 }],
    }]);
    assert.equal(h.getCachedState().claimed, true);
});

test('旧商品 2001 仍可领取，兼容旧版商城', async () => {
    const h = benefitHarness({ good: makeGood({ goods_id: '2001', reward_items: [reward(1)] }) });
    const outcome = await h.claim();
    assert.equal(outcome.claimed, true);
    assert.deepEqual(buyBodies(h), [{ goods_id: '2001', count: 1 }]);
});

test('每日限购大于 1 时按实际 limit_count 判断，回包 bought_count 不必为 1', async () => {
    const good = makeGood({ purchase_limit: { limit_type: 1, limit_count: '3', bought_count: '2' } });
    const h = benefitHarness({
        good,
        buyReply: { success: true, goods_id: '2013', reward_items: good.reward_items, purchase_limit: { limit_type: 1, bought_count: '3' } },
    });
    const state = await h.read();
    assert.equal(state.available, true);
    const outcome = await h.claim();
    assert.equal(outcome.claimed, true);
    assert.equal(buyCalls(h).length, 1);
});

test('已领满时跳过且不发送 buyCan', async () => {
    const h = benefitHarness({ good: makeGood({ purchase_limit: { limit_type: 1, limit_count: '1', bought_count: '1' } }) });
    const state = await h.read();
    assert.equal(state.claimed, true);
    assert.equal(state.available, false);
    const outcome = await h.claim();
    assert.equal(outcome.skipped, true);
    assert.equal(outcome.claimed, true);
    assert.equal(buyCalls(h).length, 0);
    assert.equal(h.recorded.length, 0);
});

test('只有非每日限购、广告、分享、已拥有或无奖励的免费商品时不误领', async () => {
    const decoys = [
        makeGood({ goods_id: '3001', purchase_limit: { limit_type: 2, limit_count: '1', bought_count: '0' } }),
        makeGood({ goods_id: '3002', ad_only: true }),
        makeGood({ goods_id: '3003', share: { share_only: true } }),
        makeGood({ goods_id: '3004', is_owned: true }),
        makeGood({ goods_id: '3005', reward_items: [] }),
        makeGood({ goods_id: '3006', is_free: false }),
    ];
    const onlyDecoys = benefitHarness({ goods: decoys });
    const state = await onlyDecoys.read();
    assert.equal(state.hasGift, false, '没有合规的每日免费商品');
    assert.equal((await onlyDecoys.claim()).skipped, true);
    assert.equal(buyCalls(onlyDecoys).length, 0);

    const withGift = benefitHarness({ goods: [...decoys, makeGood()] });
    assert.equal((await withGift.claim()).claimed, true);
    assert.deepEqual(buyBodies(withGift), [{ goods_id: '2013', count: 1 }]);
});

test('回包限额没有增加时判为结果未知，不记流水', async () => {
    const good = makeGood({ purchase_limit: { limit_type: 1, limit_count: '3', bought_count: '1' } });
    const h = benefitHarness({
        good,
        buyReply: { success: true, goods_id: '2013', reward_items: good.reward_items, purchase_limit: { limit_type: 1, bought_count: '1' } },
    });
    await assert.rejects(h.claim(), /每日福利领取回包未能确认/);
    assert.equal(h.recorded.length, 0);
});

function dailyHarness(options = {}) {
    const logs = [];
    const imports = {
        './transport': { isUnlocked: () => true },
        './actions': { prepareAction: async () => ({ skipped: true }), operate: async () => ({ status: 'skipped' }) },
        './daily-share': { getState: () => ({ dateKey: '2026-12-09', claimed: false, shareCount: '0' }) },
        './daily-benefit': {
            claim: async () => {
                if (options.claimError) throw options.claimError;
                return options.outcome;
            },
            getCachedState: () => null,
        },
        '../../utils/utils': { log: (tag, message, meta) => logs.push({ tag, message, meta }) },
        '../../models/store': { getAutomation: () => ({ ranch_check_minutes: 5 }) },
    };
    return { ...load(DAILY_PATH, imports), logs };
}

function giftOf(api) {
    return api.getOverview(true, true, true).gifts.find(gift => gift.key === 'mall_free_gifts');
}

test('服务端无可用福利商品时不伪装成今日已完成，并留下可观测状态', async () => {
    const h = dailyHarness({ outcome: { skipped: true, claimed: false, reason: 'no_gift', rewards: [] } });
    const before = Date.now();
    await h.claimBenefit();

    const routine = h.getBenefitRoutineState();
    assert.equal(routine.doneToday, false, '当天仍应按退避间隔复查');
    assert.ok(routine.nextCheckAt > before, '应安排下次复查时间');

    const gift = giftOf(h);
    assert.equal(gift.doneToday, false, '没有领到就不能显示今日已完成');
    assert.equal(gift.result, 'unavailable');
    assert.match(gift.lastError, /未下发|暂不可领/);
    assert.ok(h.logs.some(entry => entry.meta?.event === 'ranch_daily_benefit' && entry.meta?.result === 'skipped'),
        '跳过原因必须写进运行日志');
});

test('今日已领取时标为完成且不再重试', async () => {
    const h = dailyHarness({ outcome: { skipped: true, claimed: true, reason: 'already_claimed', rewards: [] } });
    await h.claimBenefit();
    assert.equal(h.getBenefitRoutineState().doneToday, true);
    assert.equal(giftOf(h).doneToday, true);
});

test('领取成功记 ok 并写日志', async () => {
    const h = dailyHarness({ outcome: { skipped: false, claimed: true, rewards: [{ id: 80021, name: '罐头(1小时)', count: 5 }] } });
    await h.claimBenefit();
    assert.equal(h.getBenefitRoutineState().doneToday, true);
    assert.equal(giftOf(h).result, '');
    assert.ok(h.logs.some(entry => entry.meta?.event === 'ranch_daily_benefit' && entry.meta?.result === 'ok'));
});

test('领取失败仍按既有退避策略重试并保留错误', async () => {
    const h = dailyHarness({ claimError: new Error('network down') });
    const before = Date.now();
    await h.claimBenefit();
    assert.equal(h.getBenefitRoutineState().doneToday, false);
    assert.ok(h.getBenefitRoutineState().nextCheckAt > before);
    assert.equal(giftOf(h).result, 'error');
    assert.match(giftOf(h).lastError, /network down/);
});
