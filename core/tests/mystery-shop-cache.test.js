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
            },
        },
        {
            source: '',
            expected: {
                key: 'mystery_shop.manual.buy:21353',
                label: '神秘商人 已购买「紫薇种子」×2（金币 10000）',
                summary: '神秘商人 购买「紫薇种子」',
                method: 'MysteryShopService.Buy',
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
