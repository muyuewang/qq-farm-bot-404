const test = require('node:test');
const assert = require('node:assert/strict');

// 覆盖本次改动文件：
// core/src/services/restaurant/auto-decor.ts
// core/src/services/restaurant/auto-upgrade.ts
// core/src/services/restaurant/actions.ts
// core/src/services/restaurant-automation.ts
// core/src/config/account-config-rules.ts

const { planOptimalDecorLayout } = require('../dist/services/restaurant/auto-decor');
const { autoUpgradeFacilities, resetUpgradeGate } = require('../dist/services/restaurant/auto-upgrade');
const { normalizeAccountConfig, DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');

function makeSnapshot(overrides = {}) {
    return {
        exists: true,
        info: { level: 5 },
        decor: { level: 2, score: 160, totalScore: 160, nextLevelScore: 350, expansionScore: 0 },
        expansion: { x: 14, y: 14 },
        bag: {
            allItems: [
                { itemId: 1034, count: 30000 },
                { itemId: 1004, count: 500 },
            ],
        },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 150, buffs: [] },
            { level: 3, requiredScore: 350, buffs: [] },
            { level: 4, requiredScore: 600, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 2,
                limits: [
                    { type: 1, limit: 3 }, // 桌椅
                    { type: 2, limit: 2 }, // 灶台
                    { type: 3, limit: 2 }, // 出餐台
                    { type: 6, limit: 1 }, // 大门
                    { type: 7, limit: 1 }, // 学艺台
                    { type: 9, limit: 4 }, // 摆件
                ],
            },
        ],
        layout: {
            layoutId: 1,
            covers: [],
            placements: [
                {
                    instanceId: 1001,
                    furnitureCfgId: 18060001,
                    baseId: 18060001,
                    skinId: 0,
                    furnitureName: '大门',
                    furnitureType: '门',
                    furnitureTypeCode: 6,
                    gridWidth: 2,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 1,
                    canDrag: false,
                    baseScore: 40,
                    pos: { zoneId: 105, x: 8, y: 2, direction: 1 },
                },
                {
                    instanceId: 1002,
                    furnitureCfgId: 18010001,
                    baseId: 18010001,
                    skinId: 0,
                    furnitureName: '基础桌椅',
                    furnitureType: '桌椅',
                    furnitureTypeCode: 1,
                    gridWidth: 1,
                    gridHeight: 2,
                    defaultDirection: 2,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    pos: { zoneId: 102, x: 8, y: 5, direction: 2 },
                },
                {
                    instanceId: 1003,
                    furnitureCfgId: 18020001,
                    baseId: 18020001,
                    skinId: 0,
                    furnitureName: '基础灶台',
                    furnitureType: '灶台',
                    furnitureTypeCode: 2,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    pos: { zoneId: 101, x: 3, y: 5, direction: 1 },
                },
            ],
        },
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18020001,
                    itemId: 18020001,
                    baseId: 18020001,
                    isSkin: false,
                    name: '基础灶台',
                    furnitureType: '灶台',
                    furnitureTypeCode: 2,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    price: 1000,
                    currencyId: 1034,
                    limit: 2,
                    goodsLimitCount: 0,
                    boughtNum: 1,
                    unlocked: true,
                    unlockRestaurantLevel: 2,
                    unlockDecorLevel: 1,
                },
                {
                    furnitureCfgId: 18010001,
                    itemId: 18010001,
                    baseId: 18010001,
                    isSkin: false,
                    name: '基础桌椅',
                    furnitureType: '桌椅',
                    furnitureTypeCode: 1,
                    gridWidth: 1,
                    gridHeight: 2,
                    defaultDirection: 2,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    price: 800,
                    currencyId: 1034,
                    limit: 3,
                    goodsLimitCount: 0,
                    boughtNum: 1,
                    unlocked: true,
                    unlockRestaurantLevel: 2,
                    unlockDecorLevel: 1,
                },
                {
                    furnitureCfgId: 180200010002,
                    itemId: 180200010002,
                    baseId: 18020001,
                    isSkin: true,
                    name: '进阶灶台皮肤',
                    furnitureType: '灶台',
                    category: '灶台',
                    skinScore: 120,
                    price: 1500,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                    unlockRestaurantLevel: 3,
                    unlockDecorLevel: 2,
                },
                {
                    furnitureCfgId: 180100010002,
                    itemId: 180100010002,
                    baseId: 18010001,
                    isSkin: true,
                    name: '钻石豪华桌椅皮肤',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 999,
                    price: 50,
                    currencyId: 1004,
                    owned: 0,
                    unlocked: true,
                    unlockRestaurantLevel: 1,
                    unlockDecorLevel: 1,
                },
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '未解锁高等级摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 500,
                    price: 500,
                    currencyId: 1034,
                    limit: 2,
                    goodsLimitCount: 0,
                    boughtNum: 0,
                    unlocked: false,
                    unlockRestaurantLevel: 10,
                    unlockDecorLevel: 5,
                },
            ],
        },
        ...overrides,
    };
}

function makeGuard(availableCoins = 20000, performOverride = null) {
    const performed = [];
    return {
        performed,
        availableCoins: () => availableCoins,
        perform: async (spec, fn) => {
            performed.push(spec);
            if (performOverride) return await performOverride(spec, fn);
            return await fn();
        },
    };
}

test('upgradeAll 策略：等级与美食金币充足时优先扩建灶台与桌椅，再升设施皮肤，绝不买钻石项或未解锁项', () => {
    const snapshot = makeSnapshot();
    const plan = planOptimalDecorLayout(snapshot, {
        strategy: 'upgradeAll',
        budget: 10000,
        allowDiamond: false,
    });

    const boughtIds = plan.purchasedItems.map(i => i.itemId);
    assert.ok(boughtIds.includes(18020001), '应补齐空缺的灶台');
    assert.ok(boughtIds.includes(18010001), '应补齐空缺的桌椅');
    assert.ok(boughtIds.includes(180200010002), '应升级已解锁的美食金币灶台皮肤');
    assert.equal(boughtIds.includes(180100010002), false, '绝不可购买钻石皮肤');
    assert.equal(boughtIds.includes(18090005), false, '绝不可购买未达等级门槛的设施');

    // 灶台 1000×1 + 桌椅 800×2 + 灶台皮肤 1500×1 = 4100
    assert.equal(plan.estimatedCost, 4100);
    assert.equal(plan.plannedScore, 160 + 60 + 120 + 120);
    assert.equal(plan.draftPlacements.filter(p => p.furnitureTypeCode === 2).length, 2, '灶台应升至当前等级上限 2');
    assert.equal(plan.draftPlacements.filter(p => p.furnitureTypeCode === 1).length, 3, '桌椅应升至当前等级上限 3');
});

test('upgradeAll 策略：预算有限时严格按 灶台→桌椅→皮肤 顺序部分升级，绝不超支', () => {
    const snapshot = makeSnapshot();
    // 预算 1800：先买 1 个灶台(1000)，剩余 800 买 1 套桌椅(800)，皮肤(1500)买不起跳过
    const plan = planOptimalDecorLayout(snapshot, {
        strategy: 'upgradeAll',
        budget: 1800,
        allowDiamond: false,
    });
    assert.equal(plan.estimatedCost, 1800);
    const stove = plan.purchasedItems.find(i => i.itemId === 18020001);
    const table = plan.purchasedItems.find(i => i.itemId === 18010001);
    const skin = plan.purchasedItems.find(i => i.itemId === 180200010002);
    assert.equal(stove?.count, 1, '优先升级 1 个灶台');
    assert.equal(table?.count, 1, '剩余预算补 1 套桌椅');
    assert.equal(skin, undefined, '超出剩余预算的皮肤不买');
});

test('autoUpgradeFacilities：等级与金币充足时执行 planAutoDecor(upgradeAll) + guard.perform(saveLayout) 并输出中文摘要', async () => {
    resetUpgradeGate('acc_ok');
    const snapshot = makeSnapshot();
    const calls = [];
    const guard = makeGuard(20000);
    const operateRestaurant = async (action, payload) => {
        calls.push({ action, payload });
        if (action === 'planAutoDecor') {
            assert.equal(payload.strategy, 'upgradeAll');
            assert.equal(payload.allowDiamond, false);
            assert.equal(payload.budget, 5000, '应受 restaurant_coin_limit=5000 钳位');
            return {
                autoDecorPlan: {
                    changedCount: 3,
                    currentScore: 160,
                    plannedScore: 460,
                    currentLevel: 2,
                    plannedLevel: 3,
                    purchasedItems: [
                        { itemId: 18020001, name: '基础灶台', count: 1, kind: 'furniture' },
                        { itemId: 18010001, name: '基础桌椅', count: 2, kind: 'furniture' },
                        { itemId: 180200010002, name: '进阶灶台皮肤', count: 1, kind: 'skin' },
                    ],
                    layoutChange: { added: [{ itemId: 18020001 }], updated: [], removedInstanceIds: [] },
                },
                layoutPreview: {
                    costs: [{ itemId: 1034, name: '美食金币', amount: 4100 }],
                    decorChange: { oldScore: 160, newScore: 460, oldDecorLevel: 2, newDecorLevel: 3 },
                },
            };
        }
        if (action === 'saveLayout') {
            assert.equal(payload.allowDiamond, false);
            return { costs: [{ itemId: 1034, amount: 4100 }] };
        }
        throw new Error(`unexpected action ${action}`);
    };

    const res = await autoUpgradeFacilities(
        snapshot,
        { restaurant_coin_limit: 5000 },
        guard,
        { operateRestaurant, accountKey: 'acc_ok', now: () => 1_000_000 },
    );

    assert.equal(res.changed, true);
    assert.match(res.detail, /已自动升级设施：基础灶台、基础桌椅 ×2、进阶灶台皮肤/);
    assert.match(res.detail, /消耗美食金币 ×4100/);
    assert.match(res.detail, /装修评分 160 → 460（Lv\.2 → Lv\.3）/);
    assert.equal(guard.performed.length, 1);
    assert.equal(guard.performed[0].currency, 1034);
    assert.equal(guard.performed[0].amount, 4100);
    assert.equal(calls.map(c => c.action).join(','), 'planAutoDecor,saveLayout');
});

test('autoUpgradeFacilities：预览含钻石(1004)或非美食金币消耗时硬拦截，绝不调用 saveLayout', async () => {
    resetUpgradeGate('acc_diamond');
    const snapshot = makeSnapshot();
    const guard = makeGuard(20000);
    let saveCalled = false;
    const operateRestaurant = async (action) => {
        if (action === 'planAutoDecor') {
            return {
                autoDecorPlan: {
                    changedCount: 1,
                    purchasedItems: [{ itemId: 180100010002, name: '隐藏钻石皮肤', count: 1, kind: 'skin' }],
                    layoutChange: { added: [], updated: [{ instanceId: 1002 }], removedInstanceIds: [] },
                },
                layoutPreview: {
                    costs: [{ itemId: 1004, name: '钻石', amount: 30 }],
                },
            };
        }
        if (action === 'saveLayout') {
            saveCalled = true;
            return {};
        }
        throw new Error(`unexpected action ${action}`);
    };

    const res = await autoUpgradeFacilities(
        snapshot,
        { restaurant_coin_limit: 5000 },
        guard,
        { operateRestaurant, accountKey: 'acc_diamond', now: () => 1_000_000 },
    );

    assert.equal(res.changed, false);
    assert.equal(saveCalled, false, '涉钻预览绝不可执行 saveLayout');
    assert.equal(guard.performed.length, 0);
    assert.match(res.detail, /钻石消耗 ×30.*拦截/);
});

test('autoUpgradeFacilities：余额/预算/保留额不足时静默跳过，余额增加或等级提升后立即解除冷却重试', async () => {
    resetUpgradeGate('acc_budget');
    let planCalls = 0;
    const operateRestaurant = async (action) => {
        if (action === 'planAutoDecor') {
            planCalls += 1;
            return {
                autoDecorPlan: {
                    changedCount: 0,
                    diagnostics: { zeroPurchaseReason: '预算不足，低于最便宜可提分项单价（1000）' },
                },
            };
        }
        throw new Error(`unexpected action ${action}`);
    };

    // 第 1 次：金币 500，预算不足 -> 记入 insufficient 冷却
    const snapLow = makeSnapshot({ bag: { allItems: [{ itemId: 1034, count: 500 }] } });
    const r1 = await autoUpgradeFacilities(
        snapLow,
        { restaurant_coin_limit: 5000 },
        makeGuard(500),
        { operateRestaurant, accountKey: 'acc_budget', now: () => 10_000, cooldownMs: 60_000 },
    );
    assert.equal(r1.changed, false);
    assert.equal(planCalls, 1);

    // 第 2 次：冷却期内且余额未增加 -> 跳过，不调 planAutoDecor
    const r2 = await autoUpgradeFacilities(
        snapLow,
        { restaurant_coin_limit: 5000 },
        makeGuard(500),
        { operateRestaurant, accountKey: 'acc_budget', now: () => 20_000, cooldownMs: 60_000 },
    );
    assert.equal(r2.changed, false);
    assert.equal(planCalls, 1, '余额未增长时应在冷却期内跳过');

    // 第 3 次：虽然还在冷却期，但美食金币余额增加 -> 立即重新检查
    const snapHigher = makeSnapshot({ bag: { allItems: [{ itemId: 1034, count: 3000 }] } });
    await autoUpgradeFacilities(
        snapHigher,
        { restaurant_coin_limit: 5000 },
        makeGuard(3000),
        { operateRestaurant, accountKey: 'acc_budget', now: () => 25_000, cooldownMs: 60_000 },
    );
    assert.equal(planCalls, 2, '美食金币增长后应立即解除冷却重新检查');
});

test('autoUpgradeFacilities：已满级/无可升级项时冷却防抖，餐厅等级提升后立即解除冷却重新检查', async () => {
    resetUpgradeGate('acc_maxed');
    let planCalls = 0;
    const operateRestaurant = async (action) => {
        if (action === 'planAutoDecor') {
            planCalls += 1;
            return { autoDecorPlan: { changedCount: 0, diagnostics: { zeroPurchaseReason: '' } } };
        }
        throw new Error(`unexpected action ${action}`);
    };

    const snapLv5 = makeSnapshot({ info: { level: 5 } });
    const r1 = await autoUpgradeFacilities(
        snapLv5,
        { restaurant_coin_limit: 5000 },
        makeGuard(20000),
        { operateRestaurant, accountKey: 'acc_maxed', now: () => 10_000, cooldownMs: 60_000 },
    );
    assert.equal(r1.changed, false);
    assert.equal(planCalls, 1);

    // 同等级、冷却期内 -> 静默跳过
    const r2 = await autoUpgradeFacilities(
        snapLv5,
        { restaurant_coin_limit: 5000 },
        makeGuard(20000),
        { operateRestaurant, accountKey: 'acc_maxed', now: () => 30_000, cooldownMs: 60_000 },
    );
    assert.equal(r2.changed, false);
    assert.equal(planCalls, 1);

    // 餐厅升级到 Lv.6 -> 立即解除冷却
    const snapLv6 = makeSnapshot({ info: { level: 6 } });
    await autoUpgradeFacilities(
        snapLv6,
        { restaurant_coin_limit: 5000 },
        makeGuard(20000),
        { operateRestaurant, accountKey: 'acc_maxed', now: () => 35_000, cooldownMs: 60_000 },
    );
    assert.equal(planCalls, 2, '餐厅等级提升后应立即解除冷却重新检查');
});

test('autoUpgradeFacilities：guard.perform 因预算/保留额拦截返回 null 时安全跳过不报错', async () => {
    resetUpgradeGate('acc_guard_block');
    const guard = makeGuard(5000, async () => null);
    const operateRestaurant = async (action) => {
        if (action === 'planAutoDecor') {
            return {
                autoDecorPlan: {
                    changedCount: 1,
                    purchasedItems: [{ itemId: 18020001, name: '基础灶台', count: 1 }],
                    layoutChange: { added: [{ itemId: 18020001 }], updated: [], removedInstanceIds: [] },
                },
                layoutPreview: { costs: [{ itemId: 1034, amount: 1000 }] },
            };
        }
        throw new Error(`unexpected action ${action}`);
    };

    const res = await autoUpgradeFacilities(
        makeSnapshot(),
        { restaurant_coin_limit: 5000 },
        guard,
        { operateRestaurant, accountKey: 'acc_guard_block', now: () => 10_000 },
    );
    assert.equal(res.changed, false);
    assert.match(res.detail, /预算|保留额/);
});

test('autoUpgradeFacilities：服务端保存报错时记录失败项排除清单并上抛异常，冷却到期重试时自动排除该项', async () => {
    resetUpgradeGate('acc_err');
    const seenExcludes = [];
    let attempt = 0;
    const operateRestaurant = async (action, payload) => {
        if (action === 'planAutoDecor') {
            attempt += 1;
            seenExcludes.push(payload.excludeItemIds || []);
            if (attempt === 1) {
                return {
                    autoDecorPlan: {
                        changedCount: 1,
                        purchasedItems: [{ itemId: 18020001, name: '异常灶台', count: 1 }],
                        layoutChange: { added: [{ itemId: 18020001 }], updated: [], removedInstanceIds: [] },
                    },
                    layoutPreview: { costs: [{ itemId: 1034, amount: 1000 }] },
                };
            }
            return { autoDecorPlan: { changedCount: 0 } };
        }
        if (action === 'saveLayout') {
            throw new Error('SaveLayout 失败 code=1050099');
        }
        throw new Error(`unexpected action ${action}`);
    };

    await assert.rejects(
        () => autoUpgradeFacilities(
            makeSnapshot(),
            { restaurant_coin_limit: 5000 },
            makeGuard(10000),
            { operateRestaurant, accountKey: 'acc_err', now: () => 10_000, cooldownMs: 60_000 },
        ),
        /code=1050099/,
    );

    // 冷却到期后重试，应携带失败商品 ID 18020001 到 excludeItemIds
    const retry = await autoUpgradeFacilities(
        makeSnapshot(),
        { restaurant_coin_limit: 5000 },
        makeGuard(10000),
        { operateRestaurant, accountKey: 'acc_err', now: () => 80_000, cooldownMs: 60_000 },
    );
    assert.equal(retry.changed, false);
    assert.deepEqual(seenExcludes, [[], [18020001]]);
});

test('配置归一化与自动化接线：restaurant_auto_upgrade_facilities 默认关闭、支持显式开启、且在 restaurant-automation 中先于自动雇佣执行', () => {
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_auto_upgrade_facilities, false);

    const defaultNormalized = normalizeAccountConfig({ automation: {} });
    assert.equal(defaultNormalized.automation.restaurant_auto_upgrade_facilities, false);

    const enabledNormalized = normalizeAccountConfig({ automation: { restaurant_auto_upgrade_facilities: true } });
    assert.equal(enabledNormalized.automation.restaurant_auto_upgrade_facilities, true);

    const disabledNormalized = normalizeAccountConfig({ automation: { restaurant_auto_upgrade_facilities: false } });
    assert.equal(disabledNormalized.automation.restaurant_auto_upgrade_facilities, false);

    const fs = require('node:fs');
    const path = require('node:path');
    const autoSrc = fs.readFileSync(path.resolve(__dirname, '../src/services/restaurant-automation.ts'), 'utf8');
    const upgradeIdx = autoSrc.indexOf("runStep('自动升级餐厅设施', 'restaurant_auto_upgrade_facilities'");
    const hireIdx = autoSrc.indexOf("runStep('按空岗雇佣员工', 'restaurant_auto_hire'");
    assert.ok(upgradeIdx > 0, 'restaurant-automation.ts 必须接入自动升级餐厅设施步骤');
    assert.ok(hireIdx > 0, 'restaurant-automation.ts 必须存在自动雇佣员工步骤');
    assert.ok(upgradeIdx < hireIdx, '自动升级餐厅设施必须排在自动雇佣员工之前，以便新增灶台后立即按配比招人');
    assert.match(autoSrc, /resetUpgradeGate/, 'resetSchedule 应清理设施升级冷却门控');
});
