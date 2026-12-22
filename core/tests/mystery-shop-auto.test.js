const assert = require('node:assert/strict');
const test = require('node:test');

const {
    GOLD_ITEM_ID,
    COUPON_ITEM_ID,
    GOLD_BEAN_ITEM_ID,
    isMysteryShopWatchEnabled,
    mysteryShopConfigChanged,
    isCurrencyAllowed,
    canAffordOffer,
    mysteryShopVisitKey,
    decideMysteryShopTick,
    resolveMysteryShopPushFlags,
    commitMysteryShopNotify,
    buildMysteryShopPush,
    checkMysteryShopTick,
    createMysteryShopAutoState,
} = require('../dist/services/mystery-shop-auto');
const {
    classifyMysteryReward,
    evaluateMysteryOffer,
    normalizeMysteryShopBuyTypes,
    normalizeMysteryShopSeedTiers,
    normalizeMysteryShopSeedIds,
} = require('../dist/config/mystery-shop-policy');

function automation(overrides = {}) {
    return {
        mystery_shop_auto_buy: false,
        mystery_shop_buy_types: ['seed', 'fertilizer', 'golden_bug'],
        mystery_shop_seed_tiers: [2, 3, 4],
        mystery_shop_seed_ids: [],
        mystery_shop_allow_gold: true,
        mystery_shop_allow_coupon: false,
        mystery_shop_allow_gold_bean: false,
        mystery_shop_arrival_notify: false,
        mystery_shop_purchase_notify: false,
        ...overrides,
    };
}

function shop(overrides = {}) {
    const npcOverrides = overrides.npc || {};
    const { price: priceOverrides, reward: rewardOverrides, ...npcRest } = npcOverrides;
    const { npc: _ignored, ...shopRest } = overrides;
    return {
        active: true,
        activeTime: 1_700_000_000_000,
        expireTime: Date.now() + (2 * 3600000) + (5 * 60000),
        npc: {
            id: 7,
            reward: { id: 21135, name: '艾草种子', count: 8, rarity: 2, ...(rewardOverrides || {}) },
            price: {
                id: GOLD_ITEM_ID,
                name: '金币',
                count: 48000,
                balance: 100000,
                ...(priceOverrides || {}),
            },
            ...npcRest,
        },
        ...shopRest,
    };
}

const PRICE_TEXT = (48000).toLocaleString();

test('watch is enabled by auto-buy or arrival notify', () => {
    assert.equal(isMysteryShopWatchEnabled(automation()), false);
    assert.equal(isMysteryShopWatchEnabled(automation({ mystery_shop_auto_buy: true })), true);
    assert.equal(isMysteryShopWatchEnabled(automation({ mystery_shop_arrival_notify: true })), true);
    assert.equal(isMysteryShopWatchEnabled(automation({ mystery_shop_purchase_notify: true })), false);
});

test('currency allow list defaults to gold only and never accepts diamonds', () => {
    const auto = automation();
    assert.equal(isCurrencyAllowed(GOLD_ITEM_ID, auto), true);
    assert.equal(isCurrencyAllowed(COUPON_ITEM_ID, auto), false);
    assert.equal(isCurrencyAllowed(GOLD_BEAN_ITEM_ID, auto), false);
    assert.equal(isCurrencyAllowed(1004, auto), false);
    assert.equal(isCurrencyAllowed(1004, automation({ mystery_shop_allow_diamond: true })), false);
});

test('unknown or insufficient balance cannot be spent', () => {
    assert.deepEqual(canAffordOffer({ count: 10, balance: null }), { ok: false, reason: 'balance_unknown' });
    assert.deepEqual(canAffordOffer({ count: 10, balance: undefined }), { ok: false, reason: 'balance_unknown' });
    assert.deepEqual(canAffordOffer({ count: 10, balance: 9 }), { ok: false, reason: 'insufficient' });
    assert.deepEqual(canAffordOffer({ count: 10, balance: 10 }), { ok: true });
});

test('inactive shop is skipped', () => {
    const decision = decideMysteryShopTick({ active: false, npc: null }, automation({ mystery_shop_auto_buy: true }));
    assert.equal(decision.skipReason, 'inactive');
    assert.equal(decision.shouldBuy, false);
    assert.equal(decision.notifyArrival, false);
});

test('official item metadata classifies seeds, fertilizers, golden bugs and unknown packs', () => {
    assert.deepEqual(classifyMysteryReward({ id: 21135 }), {
        category: 'seed', seedTier: 2, seedTierLabel: '稀有', rarity: 2,
    });
    assert.deepEqual(classifyMysteryReward({ id: 21353 }), {
        category: 'seed', seedTier: 3, seedTierLabel: '珍品', rarity: 3,
    });
    assert.deepEqual(classifyMysteryReward({ id: 29004 }), {
        category: 'seed', seedTier: 4, seedTierLabel: '天工', rarity: 4,
    });
    assert.equal(classifyMysteryReward({ id: 80001 }).category, 'fertilizer');
    assert.equal(classifyMysteryReward({ id: 301101 }).category, 'golden_bug');
    assert.equal(classifyMysteryReward({ id: 20001 }).category, 'seed');
    assert.equal(classifyMysteryReward({ id: 20001 }).seedTier, null, '1 星种子不命中星级');
    assert.equal(classifyMysteryReward({ id: 100003 }).category, 'unknown', '化肥礼包不算化肥');
    assert.equal(classifyMysteryReward({ id: 100008 }).category, 'unknown', '种子包不算种子');
    assert.equal(classifyMysteryReward({ id: 999999999 }).category, 'unknown');
});

test('config arrays are normalized, deduplicated and fail closed for invalid shapes', () => {
    assert.deepEqual(normalizeMysteryShopBuyTypes(['golden_bug', 'seed', 'seed', 'nope']), ['seed', 'golden_bug']);
    assert.deepEqual(normalizeMysteryShopBuyTypes('seed'), []);
    assert.deepEqual(normalizeMysteryShopSeedTiers(['3', 2, 2, 5, 0]), [2, 3]);
    assert.deepEqual(normalizeMysteryShopSeedTiers('3'), []);
    assert.deepEqual(normalizeMysteryShopSeedIds(['21135', 21135, 0, -1, 'x']), [21135]);
    assert.deepEqual(normalizeMysteryShopSeedIds(null), []);
});

test('auto-buy requires allowed type, matching seed rule, allowed currency and enough balance', () => {
    const auto = automation({ mystery_shop_auto_buy: true });
    assert.equal(decideMysteryShopTick(shop(), auto).shouldBuy, true);

    const onlyFertilizer = automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: ['fertilizer'] });
    assert.equal(decideMysteryShopTick(shop(), onlyFertilizer).skipBuyReason, 'type_not_allowed');
    assert.equal(decideMysteryShopTick(shop({ npc: { reward: { id: 80001, name: '化肥(1小时)', rarity: 2 } } }), onlyFertilizer).shouldBuy, true);

    const onlyGoldenBug = automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: ['golden_bug'] });
    assert.equal(decideMysteryShopTick(shop({ npc: { reward: { id: 301101, name: '黄金虫', rarity: 2 } } }), onlyGoldenBug).shouldBuy, true);

    const noTypes = automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: [] });
    assert.equal(decideMysteryShopTick(shop(), noTypes).skipBuyReason, 'type_not_allowed');

    const coupon = automation({ mystery_shop_auto_buy: true, mystery_shop_allow_coupon: true });
    assert.equal(decideMysteryShopTick(shop({ npc: { price: { id: COUPON_ITEM_ID, name: '点券', count: 25, balance: 100 } } }), coupon).shouldBuy, true);
    const couponDisallowed = automation({ mystery_shop_auto_buy: true, mystery_shop_allow_coupon: false });
    assert.equal(decideMysteryShopTick(shop({ npc: { price: { id: COUPON_ITEM_ID, name: '点券', count: 25, balance: 100 } } }), couponDisallowed).skipBuyReason, 'currency_not_allowed');

    const insufficient = decideMysteryShopTick(shop({ npc: { price: { count: 48000, balance: 47999 } } }), auto);
    assert.equal(insufficient.skipBuyReason, 'insufficient');
    assert.equal(decideMysteryShopTick(shop({ npc: { price: { count: 48000, balance: 48000 } } }), auto).shouldBuy, true);
});

test('seed tiers and specific seed IDs are a union and non-seed types ignore seed filters', () => {
    const tier3Only = automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [3] });
    assert.equal(decideMysteryShopTick(shop(), tier3Only).skipBuyReason, 'seed_not_matched');
    const tier3OrSpecific = automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [21135] });
    assert.equal(decideMysteryShopTick(shop(), tier3OrSpecific).shouldBuy, true, '指定 2 星种子不要求再勾 2 星');
    const specificOnly = automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [], mystery_shop_seed_ids: [21135] });
    assert.equal(decideMysteryShopTick(shop(), specificOnly).shouldBuy, true);
    const noRequirements = automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [], mystery_shop_seed_ids: [] });
    assert.equal(decideMysteryShopTick(shop(), noRequirements).skipBuyReason, 'seed_not_matched');
    const otherSpecific = automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [29004] });
    assert.equal(decideMysteryShopTick(shop(), otherSpecific).skipBuyReason, 'seed_not_matched');
    const unknownTierSeed = shop({ npc: { reward: { id: 20001, name: '草莓种子', rarity: 1 } } });
    assert.equal(decideMysteryShopTick(unknownTierSeed, automation({ mystery_shop_auto_buy: true })).skipBuyReason, 'seed_not_matched');

    const fertilizerAuto = automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: ['fertilizer'], mystery_shop_seed_tiers: [], mystery_shop_seed_ids: [] });
    const fertilizerOffer = shop({ npc: { reward: { id: 80001, name: '化肥(1小时)', rarity: 2 } } });
    assert.equal(decideMysteryShopTick(fertilizerOffer, fertilizerAuto).shouldBuy, true);
    assert.equal(evaluateMysteryOffer(fertilizerOffer.npc, fertilizerAuto).eligible, true);
});

test('non-matching offers never send an insufficient-balance push', () => {
    const poorOffer = shop({ npc: { price: { count: 48000, balance: 10 } } });
    for (const auto of [
        automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: ['fertilizer'] }),
        automation({ mystery_shop_auto_buy: true, mystery_shop_seed_tiers: [3] }),
    ]) {
        const decision = decideMysteryShopTick(poorOffer, auto);
        assert.equal(decision.shouldBuy, false);
        assert.notEqual(decision.skipBuyReason, 'insufficient');
        const flags = resolveMysteryShopPushFlags(decision, false, auto, createMysteryShopAutoState());
        assert.equal(flags.insufficient, false);
    }
    const couponOffer = shop({ npc: { price: { id: COUPON_ITEM_ID, name: '点券', count: 48000, balance: 10 } } });
    const couponAuto = automation({ mystery_shop_auto_buy: true, mystery_shop_allow_coupon: false });
    const couponDecision = decideMysteryShopTick(couponOffer, couponAuto);
    assert.equal(couponDecision.skipBuyReason, 'currency_not_allowed');
    assert.equal(resolveMysteryShopPushFlags(couponDecision, false, couponAuto, createMysteryShopAutoState()).insufficient, false);
    const unknown = decideMysteryShopTick(shop({ npc: { price: { balance: null } } }), automation({ mystery_shop_auto_buy: true }));
    assert.equal(unknown.skipBuyReason, 'balance_unknown');
    assert.equal(resolveMysteryShopPushFlags(unknown, false, automation({ mystery_shop_auto_buy: true }), createMysteryShopAutoState()).insufficient, false);
});

test('eligible insufficient balance pushes once per visit and merges with arrival notify', () => {
    const auto = automation({
        mystery_shop_auto_buy: true,
        mystery_shop_arrival_notify: true,
        mystery_shop_purchase_notify: true,
    });
    const state = createMysteryShopAutoState();
    const poorOffer = shop({ npc: { price: { count: 48000, balance: 1200 } } });
    const decision = decideMysteryShopTick(poorOffer, auto, state);
    assert.equal(decision.shouldBuy, false);
    assert.equal(decision.skipBuyReason, 'insufficient');
    const flags = resolveMysteryShopPushFlags(decision, false, auto, state);
    assert.deepEqual(flags, { arrival: true, purchase: false, insufficient: true });
    const push = buildMysteryShopPush(poorOffer, flags);
    assert.equal(push.title, '神秘商人余额不足');
    assert.match(push.content, /到货 艾草种子 x8/);
    assert.match(push.content, new RegExp(`需要 ${PRICE_TEXT} 金币`));
    assert.match(push.content, /当前 1,200 金币，未自动购买/);
    commitMysteryShopNotify(state, decision.visitKey, flags);

    const repeated = decideMysteryShopTick(poorOffer, auto, state);
    assert.deepEqual(resolveMysteryShopPushFlags(repeated, false, auto, state), { arrival: false, purchase: false, insufficient: false });

    const nextVisit = shop({ npc: { id: 8, price: { count: 48000, balance: 1200 } }, activeTime: 1_700_000_100_000 });
    const nextDecision = decideMysteryShopTick(nextVisit, automation({ mystery_shop_auto_buy: true }), state);
    assert.deepEqual(resolveMysteryShopPushFlags(nextDecision, false, automation({ mystery_shop_auto_buy: true }), state), { arrival: false, purchase: false, insufficient: true });
    const single = buildMysteryShopPush(nextVisit, { arrival: false, purchase: false, insufficient: true });
    assert.match(single.content, /商品 艾草种子 x8/);
    assert.match(single.content, /未自动购买/);
});

test('auto-buy skips disallowed currency and unknown balance', () => {
    const auto = automation({ mystery_shop_auto_buy: true, mystery_shop_arrival_notify: true });
    const coupon = decideMysteryShopTick(shop({ npc: { price: { id: COUPON_ITEM_ID, name: '点券', count: 25, balance: 100 } } }), auto);
    assert.equal(coupon.shouldBuy, false);
    assert.equal(coupon.skipBuyReason, 'currency_not_allowed');
    assert.equal(coupon.notifyArrival, true);

    const unknown = decideMysteryShopTick(shop({ npc: { price: { balance: null } } }), auto);
    assert.equal(unknown.shouldBuy, false);
    assert.equal(unknown.skipBuyReason, 'balance_unknown');
});

test('auto-buy proceeds when currency is allowed, offer matches and balance is enough', () => {
    const decision = decideMysteryShopTick(
        shop(),
        automation({ mystery_shop_auto_buy: true }),
    );
    assert.equal(decision.shouldBuy, true);
    assert.equal(decision.visitKey, mysteryShopVisitKey(shop()));
});

test('arrival notify is once per visit and purchase can merge on the same tick', () => {
    const auto = automation({
        mystery_shop_auto_buy: true,
        mystery_shop_arrival_notify: true,
        mystery_shop_purchase_notify: true,
    });
    const state = createMysteryShopAutoState();
    const offer = shop();
    const first = decideMysteryShopTick(offer, auto, state);
    const flags = resolveMysteryShopPushFlags(first, true, auto, state);
    assert.deepEqual(flags, { arrival: true, purchase: true, insufficient: false });
    const merged = buildMysteryShopPush(offer, flags);
    assert.equal(merged.title, '神秘商人已自动购买');
    assert.match(merged.content, /到货 艾草种子 x8/);
    assert.match(merged.content, new RegExp(`花费 ${PRICE_TEXT} 金币`));

    commitMysteryShopNotify(state, first.visitKey, flags);
    const second = decideMysteryShopTick(offer, auto, state);
    assert.equal(second.notifyArrival, false);
    const later = resolveMysteryShopPushFlags(second, true, auto, state);
    assert.deepEqual(later, { arrival: false, purchase: false, insufficient: false });
});

test('purchase-only and arrival-only messages stay separate', () => {
    const offer = shop();
    const purchase = buildMysteryShopPush(offer, { arrival: false, purchase: true, insufficient: false });
    assert.equal(purchase.title, '神秘商人已自动购买');
    assert.match(purchase.content, /购买 艾草种子 x8/);

    const arrival = buildMysteryShopPush(offer, { arrival: true, purchase: false, insufficient: false });
    assert.equal(arrival.title, '神秘商人到货');
    assert.match(arrival.content, /艾草种子 x8/);
    assert.match(arrival.content, new RegExp(`价格 ${PRICE_TEXT} 金币`));
});

test('config change detection compares array contents, not just truthiness', () => {
    assert.equal(mysteryShopConfigChanged(automation(), automation({ mystery_shop_auto_buy: true })), true);
    assert.equal(mysteryShopConfigChanged(automation(), automation()), false);
    assert.equal(mysteryShopConfigChanged(automation(), automation({ mystery_shop_seed_ids: [21135] })), true);
    assert.equal(mysteryShopConfigChanged(automation({ mystery_shop_seed_ids: [21135] }), automation({ mystery_shop_seed_ids: [21135] })), false);
    assert.equal(mysteryShopConfigChanged(automation({ mystery_shop_seed_tiers: [3] }), automation({ mystery_shop_seed_tiers: [2, 3, 4] })), true);
    assert.equal(mysteryShopConfigChanged(automation({ mystery_shop_seed_tiers: [2, 3, 4] }), automation({ mystery_shop_seed_tiers: [4, 3, 2] })), false);
});

test('checkMysteryShopTick buys once and returns a merged push', async () => {
    const state = createMysteryShopAutoState();
    const offer = shop();
    const auto = automation({
        mystery_shop_auto_buy: true,
        mystery_shop_arrival_notify: true,
        mystery_shop_purchase_notify: true,
    });
    let bought = 0;
    const first = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
            return { ok: true };
        },
        state,
    });
    assert.equal(bought, 1);
    assert.equal(first.bought, true);
    assert.equal(first.push.title, '神秘商人已自动购买');

    const second = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
            return { ok: true };
        },
        state,
    });
    assert.equal(bought, 2);
    assert.equal(second.bought, true);
    assert.equal(second.push, undefined);
});

test('checkMysteryShopTick does not buy an eligible but unaffordable offer and pushes once', async () => {
    const state = createMysteryShopAutoState();
    const offer = shop({ npc: { price: { count: 48000, balance: 100 } } });
    const auto = automation({ mystery_shop_auto_buy: true });
    let bought = 0;
    const first = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
        },
        state,
    });
    assert.equal(bought, 0);
    assert.equal(first.bought, false);
    assert.equal(first.push.title, '神秘商人余额不足');
    const second = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
        },
        state,
    });
    assert.equal(bought, 0);
    assert.equal(second.push, undefined);
});

test('checkMysteryShopTick silently skips an offer outside the selected type', async () => {
    const offer = shop();
    const auto = automation({ mystery_shop_auto_buy: true, mystery_shop_buy_types: ['fertilizer'] });
    let bought = 0;
    const result = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
        },
        state: createMysteryShopAutoState(),
    });
    assert.equal(bought, 0);
    assert.equal(result.bought, false);
    assert.equal(result.push, undefined);
});

test('checkMysteryShopTick turns a purchase-time balance change into the insufficient push', async () => {
    const offer = shop();
    const freshOffer = shop({ npc: { price: { count: 48000, balance: 100 } } });
    const auto = automation({ mystery_shop_auto_buy: true });
    let bought = 0;
    const result = await checkMysteryShopTick({
        getAutomation: () => auto,
        getShop: async () => offer,
        buy: async () => {
            bought += 1;
            const error = new Error('Mystery shop offer no longer matches auto-buy rules');
            error.code = 'MYSTERY_AUTO_POLICY_CHANGED';
            error.skipBuyReason = 'insufficient';
            error.shop = freshOffer;
            throw error;
        },
        state: createMysteryShopAutoState(),
    });
    assert.equal(bought, 1, '只有 mock 的购买尝试，没有成功确认');
    assert.equal(result.bought, false);
    assert.equal(result.push.title, '神秘商人余额不足');
    assert.match(result.push.content, /当前 100 金币，未自动购买/);
});
