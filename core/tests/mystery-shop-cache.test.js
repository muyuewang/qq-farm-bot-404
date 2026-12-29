const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// 静态契约：core/src/services/commerce.ts 的 getMysteryShop 必须是单飞 + 短 TTL。
// 线上事故：1 分钟内 GetActiveNPC 被调用 173 次（峰值 30/s），服务端停止回包，
// 心跳连漏 5 次触发 heartbeat_timeout 掉线。
const commerceSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'commerce.ts'),
    'utf8',
);

test('神秘商人读取带短 TTL 缓存，避免同一秒内重复打真实协议', () => {
    assert.match(commerceSource, /const MYSTERY_SHOP_CACHE_TTL_MS = 15000;/);
    assert.match(commerceSource, /now - mysteryShopCacheAt < MYSTERY_SHOP_CACHE_TTL_MS/);
});

test('并发读取共用同一次协议调用（单飞），失败不写缓存', () => {
    assert.match(commerceSource, /let mysteryShopInflight: Promise<any> \| null = null;/);
    assert.match(commerceSource, /if \(!force && mysteryShopInflight\) return mysteryShopInflight;/);
    assert.match(commerceSource, /失败不写缓存/);
});

test('购买流程绕过缓存读实时状态，不会用旧快照误判未确认', () => {
    assert.match(commerceSource, /const before = await getMysteryShop\(true\);/);
    assert.match(commerceSource, /const shop = await getMysteryShop\(true\);/);
});

test('缓存可被测试重置，避免用例之间互相污染', () => {
    assert.match(commerceSource, /function resetMysteryShopCacheForTest\(\): void \{/);
    assert.ok(commerceSource.includes('resetMysteryShopCacheForTest'));
});

// 行为测试：注入假的 GetActiveNPC，验证缓存与单飞确实减少了真实调用次数。
function loadCommerceWithMockCounter() {
    const servicePath = require.resolve('../dist/services/mystery-shop');
    const cached = require.cache[servicePath];
    const counter = { calls: 0 };
    require.cache[servicePath] = {
        id: servicePath,
        filename: servicePath,
        loaded: true,
        exports: {
            getActiveNPC: async () => {
                counter.calls += 1;
                // 商人不在场：getMysteryShop 不会再去查余额，测试不依赖账户快照。
                return { is_active: false };
            },
            buy: async () => {},
        },
    };
    delete require.cache[require.resolve('../dist/services/commerce')];
    const commerce = require('../dist/services/commerce');
    commerce.resetMysteryShopCacheForTest();
    return {
        commerce,
        counter,
        restore() {
            if (cached) require.cache[servicePath] = cached;
            else delete require.cache[servicePath];
            delete require.cache[require.resolve('../dist/services/commerce')];
        },
    };
}

test('重复读取命中缓存，真实协议调用次数不随请求数增长', async () => {
    const { commerce, counter, restore } = loadCommerceWithMockCounter();
    try {
        await commerce.getMysteryShop();
        assert.equal(counter.calls, 1);
        await commerce.getMysteryShop();
        await commerce.getMysteryShop();
        assert.equal(counter.calls, 1, '15 秒内的重复读取不应再打协议');
        await commerce.getMysteryShop(true);
        assert.equal(counter.calls, 2, 'force 读取必须绕过缓存');
    }
    finally {
        restore();
    }
});

test('并发读取只发一次协议请求', async () => {
    const { commerce, counter, restore } = loadCommerceWithMockCounter();
    try {
        await Promise.all([
            commerce.getMysteryShop(),
            commerce.getMysteryShop(),
            commerce.getMysteryShop(),
            commerce.getMysteryShop(),
        ]);
        assert.equal(counter.calls, 1, '并发读取应共用同一次协议调用');
    }
    finally {
        restore();
    }
});

function loadCommerceWithActiveMysteryOffer() {
    const servicePath = require.resolve('../dist/services/mystery-shop');
    const cached = require.cache[servicePath];
    const calls = { active: 0, buys: [] };
    const npc = {
        npc_id: 7001,
        reward_item_id: 21353,
        reward_count: 2,
        currency_item_id: 1001,
        price: 5000,
        original_price: 6000,
        discount_percent: 83,
    };
    require.cache[servicePath] = {
        id: servicePath,
        filename: servicePath,
        loaded: true,
        exports: {
            getActiveNPC: async () => {
                calls.active += 1;
                if (calls.active === 1) {
                    return { is_active: true, active_time: 1, expire_time: 2, npc };
                }
                return { is_active: false };
            },
            buy: async (...args) => {
                calls.buys.push(args);
            },
        },
    };
    delete require.cache[require.resolve('../dist/services/commerce')];
    const commerce = require('../dist/services/commerce');
    commerce.resetMysteryShopCacheForTest();
    return {
        commerce,
        calls,
        restore() {
            if (cached) require.cache[servicePath] = cached;
            else delete require.cache[servicePath];
            delete require.cache[require.resolve('../dist/services/commerce')];
        },
    };
}

test('神秘商人返回归一化的商品分类和种子星级', async () => {
    const h = loadCommerceWithActiveMysteryOffer();
    try {
        const shop = await h.commerce.getMysteryShop();
        assert.equal(shop.npc.reward.id, 21353);
        assert.equal(shop.npc.reward.category, 'seed');
        assert.equal(shop.npc.reward.seedTier, 3);
        assert.equal(shop.npc.reward.seedTierLabel, '珍品');
    } finally {
        h.restore();
    }
});

test('神秘商人购买带显式流水归因：自动与手工来源前缀区分', async () => {
    const { runWithLedgerSource } = require('../dist/utils/request-context');
    for (const scenario of [
        {
            source: '神秘商人自动',
            expected: {
                key: 'mystery_shop.auto.buy:21353',
                label: '神秘商人自动 已购买「紫薇种子」×2（金币 10000）',
                summary: '神秘商人自动 购买「紫薇种子」',
                method: 'MysteryShopService.Buy',
                direction: 'out',
            },
        },
        {
            source: '',
            expected: {
                key: 'mystery_shop.manual.buy:21353',
                label: '神秘商人 已购买「紫薇种子」×2（金币 10000）',
                summary: '神秘商人 购买「紫薇种子」',
                method: 'MysteryShopService.Buy',
                direction: 'out',
            },
        },
    ]) {
        const h = loadCommerceWithActiveMysteryOffer();
        try {
            const run = () => h.commerce.purchaseMysteryOffer(7001);
            await (scenario.source ? runWithLedgerSource(scenario.source, run) : run());
            assert.equal(h.calls.buys.length, 1);
            assert.equal(h.calls.buys[0][0], 7001);
            assert.deepEqual(h.calls.buys[0][1], scenario.expected);
        } finally {
            h.restore();
        }
    }
});

function loadCommerceWithLiveMysteryOffer(npc = {}) {
    const servicePath = require.resolve('../dist/services/mystery-shop');
    const cached = require.cache[servicePath];
    const warehousePath = require.resolve('../dist/services/warehouse');
    const cachedWarehouse = require.cache[warehousePath];
    const calls = { active: 0, buys: [] };
    let sold = false;
    const liveNpc = {
        npc_id: 7001,
        reward_item_id: 21353,
        reward_count: 2,
        currency_item_id: 1001,
        price: 5000,
        original_price: 6000,
        discount_percent: 83,
        ...npc,
    };
    require.cache[servicePath] = {
        id: servicePath,
        filename: servicePath,
        loaded: true,
        exports: {
            getActiveNPC: async () => {
                calls.active += 1;
                if (sold) return { is_active: false };
                return { is_active: true, active_time: 1, expire_time: Date.now() + 3600_000, npc: liveNpc };
            },
            buy: async (...args) => {
                calls.buys.push(args);
                sold = true;
            },
        },
    };
    require.cache[warehousePath] = {
        id: warehousePath,
        filename: warehousePath,
        loaded: true,
        exports: {
            getBag: async () => ({}),
            getBagItems: () => [
                { id: 1001, count: 1_000_000 },
                { id: 1002, count: 1_000_000 },
            ],
        },
    };
    delete require.cache[require.resolve('../dist/services/commerce')];
    const commerce = require('../dist/services/commerce');
    commerce.resetMysteryShopCacheForTest();
    return {
        commerce,
        calls,
        restore() {
            if (cached) require.cache[servicePath] = cached;
            else delete require.cache[servicePath];
            if (cachedWarehouse) require.cache[warehousePath] = cachedWarehouse;
            else delete require.cache[warehousePath];
            delete require.cache[require.resolve('../dist/services/commerce')];
        },
    };
}

test('自动购买在最终下单快照上重新校验类型、种子、货币与余额，不满足时不发送购买请求', async () => {
    for (const scenario of [
        {
            name: '类型不再符合',
            npc: { reward_item_id: 80001 },
            autoPolicy: { mystery_shop_buy_types: ['seed'], mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [], mystery_shop_allow_gold: true },
            reason: 'type_not_allowed',
        },
        {
            name: '种子不再符合',
            npc: { reward_item_id: 21135 },
            autoPolicy: { mystery_shop_buy_types: ['seed'], mystery_shop_seed_tiers: [4], mystery_shop_seed_ids: [], mystery_shop_allow_gold: true },
            reason: 'seed_not_matched',
        },
        {
            name: '货币不再允许',
            npc: { currency_item_id: 1002 },
            autoPolicy: { mystery_shop_buy_types: ['seed'], mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [], mystery_shop_allow_gold: true },
            reason: 'currency_not_allowed',
        },
        {
            name: '余额不再足够',
            npc: { price: 600000 },
            autoPolicy: { mystery_shop_buy_types: ['seed'], mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [], mystery_shop_allow_gold: true },
            reason: 'insufficient',
        },
    ]) {
        const h = loadCommerceWithLiveMysteryOffer(scenario.npc);
        try {
            await assert.rejects(
                () => h.commerce.purchaseMysteryOffer(7001, { autoPolicy: scenario.autoPolicy }),
                (error) => {
                    assert.equal(error.code, 'MYSTERY_AUTO_POLICY_CHANGED', scenario.name);
                    assert.equal(error.skipBuyReason, scenario.reason, scenario.name);
                    assert.equal(error.shop?.npc?.id, 7001, scenario.name);
                    return true;
                },
            );
            assert.equal(h.calls.buys.length, 0, `${scenario.name}时不得发送购买请求`);
        } finally {
            h.restore();
        }
    }
});

test('自动购买在最终快照满足全部规则时正常下单，手动购买不受自动筛选限制', async () => {
    for (const autoPolicy of [
        undefined,
        { mystery_shop_buy_types: ['seed'], mystery_shop_seed_tiers: [3], mystery_shop_seed_ids: [], mystery_shop_allow_gold: true },
    ]) {
        const h = loadCommerceWithLiveMysteryOffer();
        try {
            await h.commerce.purchaseMysteryOffer(7001, autoPolicy ? { autoPolicy } : undefined);
            assert.equal(h.calls.buys.length, 1);
        } finally {
            h.restore();
        }
    }
});
