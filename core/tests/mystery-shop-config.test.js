const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    DEFAULT_ACCOUNT_CONFIG,
    ALLOWED_AUTOMATION_KEYS,
    normalizeAccountConfig,
} = require('../dist/config/account-config-rules');

const ROOT = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('神秘商人购买范围默认全选三类、2/3/4 星和空指定列表，自动购买总开关仍默认关闭', () => {
    const auto = DEFAULT_ACCOUNT_CONFIG.automation;
    assert.deepEqual(auto.mystery_shop_buy_types, ['seed', 'fertilizer', 'golden_bug']);
    assert.deepEqual(auto.mystery_shop_seed_tiers, [2, 3, 4]);
    assert.deepEqual(auto.mystery_shop_seed_ids, []);
    assert.equal(auto.mystery_shop_auto_buy, false);
    for (const key of ['mystery_shop_buy_types', 'mystery_shop_seed_tiers', 'mystery_shop_seed_ids'])
        assert.ok(ALLOWED_AUTOMATION_KEYS.has(key), `${key} 必须进入保存白名单`);
    assert.equal(Object.hasOwn(auto, 'mystery_shop_allow_diamond'), false);
});

test('旧账号缺少新字段时保留旧的自动购买范围，显式清空数组不会被改回默认值', () => {
    const legacy = normalizeAccountConfig({
        automation: {
            mystery_shop_auto_buy: true,
            mystery_shop_allow_gold: true,
            mystery_shop_allow_diamond: true,
        },
    }, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.deepEqual(legacy.automation.mystery_shop_buy_types, ['seed', 'fertilizer', 'golden_bug']);
    assert.deepEqual(legacy.automation.mystery_shop_seed_tiers, [2, 3, 4]);
    assert.deepEqual(legacy.automation.mystery_shop_seed_ids, []);
    assert.equal(Object.hasOwn(legacy.automation, 'mystery_shop_allow_diamond'), false, '旧钻石标记不得保留为自动购买依据');

    const persisted = normalizeAccountConfig({
        automation: {
            mystery_shop_buy_types: [],
            mystery_shop_seed_tiers: [],
            mystery_shop_seed_ids: [],
        },
    }, legacy, 'stored');
    assert.deepEqual(persisted.automation.mystery_shop_buy_types, []);
    assert.deepEqual(persisted.automation.mystery_shop_seed_tiers, []);
    assert.deepEqual(persisted.automation.mystery_shop_seed_ids, []);
});

test('神秘商人筛选数组按白名单归一化、去重排序，非法形状按空集合保存', () => {
    const saved = normalizeAccountConfig({
        automation: {
            mystery_shop_buy_types: ['golden_bug', 'seed', 'seed', 'fertilizer', 'not-a-type'],
            mystery_shop_seed_tiers: ['4', 3, 2, 3, 9],
            mystery_shop_seed_ids: ['29004', 21135, 21135, 0, -1, 'bad', 1.2],
        },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.deepEqual(saved.automation.mystery_shop_buy_types, ['seed', 'fertilizer', 'golden_bug']);
    assert.deepEqual(saved.automation.mystery_shop_seed_tiers, [2, 3, 4]);
    assert.deepEqual(saved.automation.mystery_shop_seed_ids, [21135, 29004]);

    const invalid = normalizeAccountConfig({
        automation: {
            mystery_shop_buy_types: 'seed',
            mystery_shop_seed_tiers: { 4: true },
            mystery_shop_seed_ids: '21135',
        },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.deepEqual(invalid.automation.mystery_shop_buy_types, []);
    assert.deepEqual(invalid.automation.mystery_shop_seed_tiers, []);
    assert.deepEqual(invalid.automation.mystery_shop_seed_ids, []);

    const singlePatch = normalizeAccountConfig({
        automation: { mystery_shop_seed_ids: [29004] },
    }, saved, 'patch');
    assert.deepEqual(singlePatch.automation.mystery_shop_seed_ids, [29004]);
    assert.deepEqual(singlePatch.automation.mystery_shop_buy_types, ['seed', 'fertilizer', 'golden_bug'], '单键补丁不应覆盖其他范围');
});

test('默认数组按账号复制，修改一个账号的筛选不会污染默认配置或其他账号', () => {
    const first = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    first.automation.mystery_shop_buy_types.push('seed');
    first.automation.mystery_shop_seed_tiers.push(2);
    first.automation.mystery_shop_seed_ids.push(21135);
    assert.deepEqual(DEFAULT_ACCOUNT_CONFIG.automation.mystery_shop_buy_types, ['seed', 'fertilizer', 'golden_bug']);
    assert.deepEqual(DEFAULT_ACCOUNT_CONFIG.automation.mystery_shop_seed_tiers, [2, 3, 4]);
    assert.deepEqual(DEFAULT_ACCOUNT_CONFIG.automation.mystery_shop_seed_ids, []);
    const second = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.deepEqual(second.automation.mystery_shop_seed_ids, []);
});

test('自动购买入口把当前账号策略带给最终下单校验，并接入余额不足去重状态', () => {
    const autoSource = read('core/src/services/mystery-shop-auto.ts');
    assert.match(autoSource, /purchaseMysteryOffer\(npcId,\s*\{\s*autoPolicy:\s*automation\s*\}\)/);
    assert.match(autoSource, /lastInsufficientKey/);
    assert.match(autoSource, /evaluateMysteryOffer\(npc,\s*automation\)/);
    const policySource = read('core/src/config/mystery-shop-policy.ts');
    assert.match(policySource, /function evaluateMysteryOffer/);
    assert.match(policySource, /category === 'seed'[\s\S]*?tierMatched[\s\S]*?idMatched/);
    assert.doesNotMatch(policySource, /1004|mystery_shop_allow_diamond/);
});
