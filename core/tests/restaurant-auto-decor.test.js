const test = require('node:test');
const assert = require('node:assert/strict');

// 覆盖本次改动文件：
// core/src/services/restaurant/model.ts
// core/src/services/restaurant/auto-decor.ts
// core/src/services/restaurant/actions.ts

const model = require('../dist/services/restaurant/model');
const autoDecor = require('../dist/services/restaurant/auto-decor');

const {
    planOptimalDecorLayout,
    ZONE_RULES,
    effectiveFootprint,
    zoneBounds,
    canTypesOverlap,
} = autoDecor;

/** 校验整份方案的空间合法性（分区、边界、朝向占格、非白名单无重叠）。 */
function assertSpatialValidity(plan) {
    const { cols, rows } = plan.roomGrid;
    const occupied = new Map();
    for (const item of plan.draftPlacements) {
        const tc = Number(item.furnitureTypeCode || 0);
        // 地板与墙纸表面层不占阻挡格
        if (tc === 4 || tc === 5) continue;
        const pos = item.pos;
        const rule = ZONE_RULES[pos.zoneId];
        assert.ok(rule, `未知区域 zoneId=${pos.zoneId}`);
        assert.ok(rule.types.includes(tc), `家具类型 ${tc} 不允许摆放在区域 ${pos.zoneId}`);
        const fp = effectiveFootprint(item.gridWidth || 1, item.gridHeight || 1, pos.direction || 1);
        const zb = zoneBounds(pos.zoneId, cols, rows);
        assert.ok(
            pos.x >= zb.minX && pos.y >= zb.minY && pos.x + fp.w - 1 <= zb.maxX && pos.y + fp.h - 1 <= zb.maxY,
            `家具 ${item.furnitureCfgId} 越界: pos=${JSON.stringify(pos)}, fp=${JSON.stringify(fp)}, zb=${JSON.stringify(zb)}`,
        );
        for (let x = pos.x; x < pos.x + fp.w; x++) {
            for (let y = pos.y; y < pos.y + fp.h; y++) {
                const key = `${x},${y}`;
                const list = occupied.get(key) || [];
                for (const otherTc of list) {
                    assert.ok(
                        canTypesOverlap(tc, otherTc),
                        `非法重叠: cell=(${x},${y}) type=${tc} 与 type=${otherTc}`,
                    );
                }
                list.push(tc);
                occupied.set(key, list);
            }
        }
    }
}

/** 构造可复用的固定测试快照。 */
function makeBaseSnapshot(overrides = {}) {
    return {
        info: { level: 10 },
        decor: { level: 1, score: 100, nextLevelScore: 200, expansionScore: 0 },
        expansion: { x: 14, y: 14 },
        bag: {
            allItems: [
                { itemId: 1034, count: 50000 },
                { itemId: 1004, count: 500 },
            ],
        },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 200, buffs: [] },
            { level: 3, requiredScore: 350, buffs: [] },
            { level: 4, requiredScore: 550, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 1,
                limits: [
                    { type: 1, limit: 6 },
                    { type: 2, limit: 3 },
                    { type: 3, limit: 2 },
                    { type: 6, limit: 1 },
                    { type: 8, limit: 4 },
                    { type: 9, limit: 6 },
                    { type: 10, limit: 4 },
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
                    furnitureCategory: '墙饰',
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
                    furnitureCategory: '桌椅',
                    gridWidth: 1,
                    gridHeight: 2,
                    defaultDirection: 2,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    pos: { zoneId: 102, x: 8, y: 5, direction: 2 },
                },
            ],
        },
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [],
        },
        ...overrides,
    };
}

test('mapDecorRewards 按装修等级升序映射门槛评分与加成', () => {
    const mapped = model.mapDecorRewards({
        levels: [
            { level: 3, required_score: { toNumber: () => 400 }, buffs: [{ type: 1, effect_value: 20 }] },
            { level: 1, required_score: 0, buffs: [] },
            { level: 2, required_score: 180, buffs: [{ type: 2, effect_value: 10 }] },
        ],
    });
    assert.deepEqual(mapped.map(r => [r.level, r.requiredScore]), [
        [1, 0],
        [2, 180],
        [3, 400],
    ]);
    assert.equal(mapped[2].buffs.length, 1);
    assert.equal(mapped[2].buffs[0].effectValue, 20);
});

test('阶段 1：0 成本基线优先复用仓库已有家具实现 0 花费升级，且不对已拥有皮肤做无意义换装', () => {
    const snapshot = makeBaseSnapshot({
        build: {
            owned: [
                {
                    instanceId: 2001,
                    furnitureCfgId: 18090003,
                    baseId: 18090003,
                    skinId: 0,
                    furnitureName: '盆栽摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 110,
                },
            ],
            ownedSkinIds: [180100010002],
            items: [
                {
                    furnitureCfgId: 180100010002,
                    itemId: 180100010002,
                    baseId: 18010001,
                    isSkin: true,
                    name: '高级桌椅皮肤',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 40,
                    price: 5000,
                    owned: 1,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { onlyOwned: true });
    assert.equal(plan.estimatedCost, 0);
    assert.equal(plan.purchasedItems.length, 0);
    // 皮肤为图鉴获取即累加，已有皮肤已计入当前分，不产生虚拟加分也不浪费 updated 配额：
    // 100(当前基线) + 110(仓库盆栽) = 210 >= 200 -> 升至 Lv.2
    assert.equal(plan.plannedScore, 210);
    assert.equal(plan.plannedLevel, 2);
    assert.equal(plan.layoutChange.updated.length, 0, '已有皮肤不应产生无意义的 updated 换装变动');
    assert.equal(plan.ownedReusedCount, 3);
    assertSpatialValidity(plan);
});

test('阶段 2/3：卡线最小花费 DP 与反向冗余裁剪，刚好跨门槛且绝不多买', () => {
    // 当前 100 分，目标 Lv.2 = 200 分（还差 100 分），Lv.3 = 1000 分（预算不够）
    // 候选：
    //   A 摆件：+60 分 / 600 金币（2 个 = +120 分 / 1200 金币）
    //   B 摆件：+100 分 / 900 金币（1 个 = +100 分 / 900 金币，更省钱）
    //   C 摆件：+30 分 / 500 金币（多余项）
    const snapshot = makeBaseSnapshot({
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 200, buffs: [] },
            { level: 3, requiredScore: 1000, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '小摆件A',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 60,
                    price: 600,
                    currencyId: 1034,
                    limit: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '高性价比摆件B',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 900,
                    currencyId: 1034,
                    limit: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090016,
                    itemId: 18090016,
                    baseId: 18090016,
                    isSkin: false,
                    name: '低性价比摆件C',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 30,
                    price: 500,
                    currencyId: 1034,
                    limit: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 3000 });
    assert.equal(plan.plannedLevel, 2);
    assert.equal(plan.plannedScore, 200, '应刚好卡线 200 分，绝不多买');
    assert.equal(plan.estimatedCost, 900, '应选择单件 900 金币的 B 而非 1200 金币的 2×A');
    assert.equal(plan.purchasedItems.length, 1);
    assert.equal(plan.purchasedItems[0].itemId, 18090005);
    assert.equal(plan.purchasedItems[0].count, 1);
    assertSpatialValidity(plan);
});

test('严格遵守家具类型上限（furnitureLimits），不超过单类最大摆放数量', () => {
    const snapshot = makeBaseSnapshot({
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 200, buffs: [] },
            { level: 3, requiredScore: 300, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 1,
                limits: [
                    { type: 1, limit: 1 }, // 已摆 1 件桌椅，不允许再新增桌椅
                    { type: 6, limit: 1 },
                    { type: 9, limit: 2 }, // 摆件最多 2 件
                ],
            },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18010001,
                    itemId: 18010001,
                    baseId: 18010001,
                    isSkin: false,
                    name: '廉价桌椅',
                    furnitureType: '桌椅',
                    furnitureTypeCode: 1,
                    gridWidth: 1,
                    gridHeight: 2,
                    defaultDirection: 2,
                    directionMask: 15,
                    canDrag: true,
                    baseScore: 60,
                    price: 10,
                    currencyId: 1034,
                    limit: 5,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 55,
                    price: 100,
                    currencyId: 1034,
                    limit: 5,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 10000 });
    const chairCount = plan.draftPlacements.filter(p => p.furnitureTypeCode === 1).length;
    const ornamentCount = plan.draftPlacements.filter(p => p.furnitureTypeCode === 9).length;
    assert.equal(chairCount, 1, '桌椅上限为 1，不得新增第 2 件桌椅');
    assert.ok(ornamentCount <= 2, '摆件上限为 2');
    assert.equal(plan.plannedLevel, 2, '受摆件上限 2 件限制，最高可达 100+110=210 (Lv.2)');
    assertSpatialValidity(plan);
});

test('固定件（大门等 canDrag=false）严格保留原位，仅允许换肤', () => {
    const snapshot = makeBaseSnapshot({
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 180, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 180600010008,
                    itemId: 180600010008,
                    baseId: 18060001,
                    isSkin: true,
                    name: '迎宾大门皮肤',
                    furnitureType: '门',
                    category: '墙饰',
                    skinScore: 90,
                    price: 300,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 1000 });
    assert.equal(plan.plannedLevel, 2);
    const door = plan.draftPlacements.find(p => p.instanceId === 1001);
    assert.ok(door, '固定大门应保留在布局中');
    assert.deepEqual(door.pos, { zoneId: 105, x: 8, y: 2, direction: 1 }, '固定大门位置与朝向不可变动');
    assert.equal(door.skinId, 180600010008, '固定大门应应用新皮肤');
    assert.equal(plan.layoutChange.removedInstanceIds.includes(1001), false);
    assertSpatialValidity(plan);
});

test('空间排布允许地毯与桌椅/摆件合法叠放，且小房间下无非法重叠', () => {
    // 构造小房间：cols=10, rows=6 -> 大厅 x∈[7..10](宽4), y∈[3..6](高4) = 16 格
    // 放 1 张 4×4 大地毯（铺满大厅 16 格）+ 现有 1 套桌椅 + 新购 2 件摆件，验证全部合法叠放通过
    const snapshot = makeBaseSnapshot({
        expansion: { x: 10, y: 6 },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 260, buffs: [] },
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
                    pos: { zoneId: 105, x: 7, y: 2, direction: 1 },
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
                    pos: { zoneId: 102, x: 7, y: 3, direction: 2 },
                },
            ],
        },
        build: {
            owned: [
                {
                    instanceId: 2009,
                    furnitureCfgId: 18080024,
                    baseId: 18080024,
                    skinId: 0,
                    furnitureName: '4x4 大地毯',
                    furnitureType: '地毯',
                    furnitureTypeCode: 8,
                    gridWidth: 4,
                    gridHeight: 4,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                },
            ],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '小摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 60,
                    price: 200,
                    currencyId: 1034,
                    limit: 5,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 1000 });
    assert.equal(plan.plannedLevel, 2);
    assert.ok(plan.draftPlacements.some(p => p.furnitureTypeCode === 8), '4×4 大地毯应成功铺设');
    assert.ok(plan.draftPlacements.some(p => p.furnitureTypeCode === 9), '摆件应叠放在地毯之上');
    assertSpatialValidity(plan);
});

test('默认禁止钻石：算法层过滤钻石商品，且 allowDiamond=true 时才启用', () => {
    const snapshot = makeBaseSnapshot({
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 220, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090024,
                    itemId: 18090024,
                    baseId: 18090024,
                    isSkin: false,
                    name: '钻石豪华摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 150,
                    price: 50,
                    currencyId: 1004,
                    limit: 2,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '金币摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 120,
                    price: 800,
                    currencyId: 1034,
                    limit: 2,
                    unlocked: true,
                },
            ],
        },
    });

    const noDiamondPlan = planOptimalDecorLayout(snapshot, { budget: 2000 });
    assert.equal(noDiamondPlan.plannedLevel, 2);
    assert.equal(noDiamondPlan.purchasedItems[0].itemId, 18090003, '默认应跳过钻石摆件，选择金币摆件');

    const withDiamondPlan = planOptimalDecorLayout(snapshot, { budget: 2000, allowDiamond: true });
    assert.equal(withDiamondPlan.plannedLevel, 2);
    assert.equal(withDiamondPlan.purchasedItems[0].itemId, 18090024, '显式允许钻石时可选钻石摆件');
});

test('actions.planAutoDecor：服务端 preview 返回涉钻消耗时自动剔除涉钻项并重算为 0 钻石方案', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    // 模拟目录未标注 currencyId=1004 的隐藏涉钻家具（18090024），以及正常金币家具（18090003）
    const fakeSnapshot = makeBaseSnapshot({
        exists: true,
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 200, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090024,
                    itemId: 18090024,
                    baseId: 18090024,
                    isSkin: false,
                    name: '隐藏钻石摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 100, // 表面便宜，但服务端 preview 会报 1004 钻石
                    limit: 2,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '纯金币摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 600,
                    limit: 2,
                    unlocked: true,
                },
            ],
        },
    });

    const previewCalls = [];
    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: {
            readSnapshot: async () => fakeSnapshot,
        },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method, payload) => {
                if (method === 'previewLayout') {
                    const added = payload?.change?.added || [];
                    previewCalls.push(added.map(a => Number(a.item_id || a.furniture_cfg_id || 0)));
                    const hasHiddenDiamond = added.some(a => Number(a.item_id || a.furniture_cfg_id) === 18090024);
                    return {
                        score_preview: { before_total: 100, after_total: 200, before_build_level: 1, after_build_level: 2 },
                        costs: hasHiddenDiamond
                            ? [{ id: 1004, count: 50 }]
                            : [{ id: 1034, count: 600 }],
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { budget: 2000, allowDiamond: false });
    assert.equal(res.status, 'confirmed');
    assert.equal(previewCalls.length, 2, '首次命中隐藏涉钻项后应自动剔除并重算第二次预览');
    assert.deepEqual(res.autoDecorPlan.excludedDiamondIds, [18090024]);
    const finalCosts = res.autoDecorPlan.serverPreview.costs || [];
    assert.equal(finalCosts.some(c => Number(c.itemId) === 1004), false, '最终方案不得包含钻石消耗');
    assert.equal(res.autoDecorPlan.purchasedItems[0].itemId, 18090003);
});

test('预算受限自动降级：无法升至 Lv.3 时降级卡线 Lv.2；连 Lv.2 都买不起时 0 花费不浪费金币', () => {
    const snapshot = makeBaseSnapshot({
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 200, buffs: [] },
            { level: 3, requiredScore: 300, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '标准摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 500,
                    currencyId: 1034,
                    limit: 5,
                    unlocked: true,
                },
            ],
        },
    });

    // 预算 700：买不起 2 件升 Lv.3（需 1000），应降级只买 1 件卡线 Lv.2（花费 500）
    const downgraded = planOptimalDecorLayout(snapshot, { budget: 700, targetLevelOverride: 3 });
    assert.equal(downgraded.plannedLevel, 2);
    assert.equal(downgraded.estimatedCost, 500);
    assertSpatialValidity(downgraded);

    // 预算 300：连 1 件升 Lv.2 都买不起，应 0 花费返回基线，绝不降分
    const zeroSpend = planOptimalDecorLayout(snapshot, { budget: 300 });
    assert.equal(zeroSpend.plannedLevel, 1);
    assert.equal(zeroSpend.plannedScore, 100);
    assert.equal(zeroSpend.estimatedCost, 0);
    assert.equal(zeroSpend.purchasedItems.length, 0);
});

test('无法升级到更高等级时：在预算内追求最高评分，且绝不低于当前评分', () => {
    // 复现现场场景：当前 Lv.6（22,547 分），下一级 Lv.7 需 40,000 分，预算 1000 无法升 Lv.7
    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '高分摆件A',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 300,
                    price: 400,
                    currencyId: 1034,
                    limit: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '高分摆件B',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 500,
                    price: 600,
                    currencyId: 1034,
                    limit: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090016,
                    itemId: 18090016,
                    baseId: 18090016,
                    isSkin: false,
                    name: '低分摆件C',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 150,
                    price: 450,
                    currencyId: 1034,
                    limit: 2,
                    unlocked: true,
                },
            ],
        },
    });

    // 预算 1000 无法到 Lv.7(40,000)，应在预算内买 A(400)+B(600)=1000，把分数提到 22547+800=23347
    const maxPlan = planOptimalDecorLayout(snapshot, { budget: 1000 });
    assert.equal(maxPlan.plannedLevel, 6);
    assert.equal(maxPlan.plannedScore, 23347, '无法升级时应在预算内追求最高评分');
    assert.ok(maxPlan.plannedScore >= maxPlan.currentScore, '评分绝不可低于当前评分');
    assert.equal(maxPlan.estimatedCost, 1000);
    assertSpatialValidity(maxPlan);

    // 纯已有物品（0花费）下无额外可摆物品，应保持原评分 22547，绝不降分
    const ownedPlan = planOptimalDecorLayout(snapshot, { onlyOwned: true });
    assert.equal(ownedPlan.plannedScore, 22547);
    assert.equal(ownedPlan.changedCount, 0);
});

test('已摆放大量高分家具（超过 80 件）时增量保留原位，不因重排或 80 件协议上限导致降分', () => {
    // 构造 90 件已在店 1×1 摆件（分散在大厅 12×12=144 格内），外加 5 件仓库高分摆件
    const placedItems = [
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
            baseScore: 100,
            pos: { zoneId: 105, x: 8, y: 2, direction: 1 },
        },
    ];
    let idx = 0;
    for (let y = 3; y <= 14 && idx < 90; y++) {
        for (let x = 7; x <= 14 && idx < 90; x++) {
            idx++;
            placedItems.push({
                instanceId: 3000 + idx,
                furnitureCfgId: 18090003,
                baseId: 18090003,
                skinId: 0,
                furnitureName: `高分摆件#${idx}`,
                furnitureType: '摆件',
                furnitureTypeCode: 9,
                gridWidth: 1,
                gridHeight: 1,
                defaultDirection: 1,
                directionMask: 9,
                canDrag: true,
                baseScore: 200,
                pos: { zoneId: 102, x, y, direction: 1 },
            });
        }
    }
    const baseScoreSum = 100 + 90 * 200; // 18100
    const warehouseItems = [1, 2, 3].map(n => ({
        instanceId: 9000 + n,
        furnitureCfgId: 18090005,
        baseId: 18090005,
        skinId: 0,
        furnitureName: `仓库新摆件#${n}`,
        furnitureType: '摆件',
        furnitureTypeCode: 9,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 9,
        canDrag: true,
        baseScore: 250,
    }));

    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: baseScoreSum, nextLevelScore: 40000, expansionScore: 0 },
        expansion: { x: 14, y: 14 },
        decorLevels: [
            { level: 6, requiredScore: 15000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 6,
                limits: [
                    { type: 6, limit: 1 },
                    { type: 9, limit: 95 },
                ],
            },
        ],
        layout: {
            layoutId: 1,
            covers: [],
            placements: placedItems,
        },
        build: {
            owned: warehouseItems,
            ownedSkinIds: [],
            items: [],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { onlyOwned: true });
    assert.ok(plan.plannedScore >= baseScoreSum, `评分不得降低: planned=${plan.plannedScore}, base=${baseScoreSum}`);
    assert.equal(plan.plannedScore, baseScoreSum + 3 * 250, '应在保留全部 90 件在店家具原位的基础上增量摆入 3 件仓库摆件');
    assert.equal(plan.layoutChange.updated.length, 0, '原有 90 件家具不应发生无意义位移');
    assert.equal(plan.layoutChange.removedInstanceIds.length, 0, '不应回收已有高分家具');
    assert.ok(plan.layoutChange.added.length <= 80, '单次 added 必须遵守 80 件上限');
    assertSpatialValidity(plan);
});

test('actions.planAutoDecor：服务端 preview 返回降分（afterTotal < beforeTotal）时自动回退保留当前布局', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    const fakeSnapshot = makeBaseSnapshot({
        exists: true,
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        build: {
            owned: [
                {
                    instanceId: 2001,
                    furnitureCfgId: 18090003,
                    baseId: 18090003,
                    skinId: 0,
                    furnitureName: '仓库摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                },
            ],
            ownedSkinIds: [],
            items: [],
        },
    });

    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: { readSnapshot: async () => fakeSnapshot },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method) => {
                if (method === 'previewLayout') {
                    // 模拟极端情况下服务端权威预览返回低于当前分数的结果
                    return {
                        score_preview: { before_total: 22547, after_total: 21965, before_build_level: 6, after_build_level: 6 },
                        costs: [],
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { onlyOwned: true });
    assert.equal(res.status, 'confirmed');
    assert.equal(res.autoDecorPlan.changedCount, 0, '检测到服务端降分时必须回退为 0 变动');
    assert.equal(res.autoDecorPlan.plannedScore, 22547, '回退后评分不得低于当前分');
    assert.equal(res.autoDecorPlan.serverPreview.revertedToCurrent, true);
    assert.match(res.autoDecorPlan.notes.join(' '), /评分不降|保留当前布局/);
});

test('前端层叠上下文静态契约：弹窗挂载至 body 且 z-index 高于场景，画布容器启用 isolation: isolate', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const viewSrc = fs.readFileSync(path.resolve(__dirname, '../../web/src/views/Restaurant.vue'), 'utf8');
    const roomSrc = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/RestaurantDecorRoom.vue'), 'utf8');
    assert.match(viewSrc, /<Teleport\s+to="body">[\s\S]*?auto-decor-modal/, '一键装修弹窗必须通过 Teleport 渲染到 body');
    assert.match(viewSrc, /\.auto-decor-modal\s*\{[\s\S]*?z-index:\s*9999\s*;/, '一键装修弹窗 z-index 应为 9999');
    assert.match(roomSrc, /\.decor-stage\s*\{[\s\S]*?isolation:\s*isolate\s*;/, '装修画布容器必须隔离层叠上下文');
});

test('无法升级但预算 > 0：单品不限购(goodsLimitCount=0)且历史 boughtNum>=typeLimit、以及大额贴边预算下仍主动购入最优家具与皮肤', () => {
    // 场景 A：mapFurnitureItem 映射 goods.limit_count=0、typeLimit=4、bought_num=4 时不应误判 perGoodsCap=0
    const mappedGoods = model.mapFurnitureItem(
        { id: 101, item_id: 18090003, price: 800, limit_count: 0, bought_num: 4, unlocked: true },
        { limit_by_furniture_type: { '9': 4 }, owned_by_furniture_type: { '9': 0 }, skin_ids: [] },
        false,
    );
    assert.equal(mappedGoods.goodsLimitCount, 0);
    assert.equal(mappedGoods.typeLimit, 4);

    // 场景 B：当前 Lv.6（22,547 分），下一级 Lv.7 需 40,000 分，无法升级；
    // 输入预算 50,005（大额贴边测试），有一件 50,004 金币的高分摆件（历史 boughtNum=4 但 goodsLimitCount=0）
    // 以及一套 500 金币的桌椅皮肤，验证在预算内确实会买进最高分组合而不是 0 购买
    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        bag: {
            allItems: [{ itemId: 1034, count: 60000 }],
        },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 6,
                limits: [
                    { type: 1, limit: 4 },
                    { type: 6, limit: 1 },
                    { type: 9, limit: 4 },
                ],
            },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '高分大摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 600,
                    price: 50004,
                    currencyId: 1034,
                    limit: 4,
                    goodsLimitCount: 0,
                    boughtNum: 4,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 180100010002,
                    itemId: 180100010002,
                    baseId: 18010001,
                    isSkin: true,
                    name: '金币桌椅皮肤',
                    furnitureType: '桌椅',
                    category: '基础设施',
                    skinScore: 120,
                    price: 500,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 50505 });
    assert.equal(plan.plannedLevel, 6);
    assert.ok(plan.purchasedItems.length === 2, '预算 > 0 时应优先买皮肤，再用剩余贴边预算买进摆件');
    assert.equal(plan.estimatedCost, 50504, '应先买 500 金币皮肤再用剩余预算买进 50,004 金币的 +600 分摆件，不因大额预算离散化漏选');
    assert.equal(plan.plannedScore, 22547 + 120 + 600);
    assert.ok(plan.estimatedCost <= 50505);
    assertSpatialValidity(plan);

    // 预算 1000 时买不起摆件，但买得起 500 金币的桌椅皮肤，应主动买皮肤提分
    const skinPlan = planOptimalDecorLayout(snapshot, { budget: 1000 });
    assert.equal(skinPlan.purchasedItems.length, 1);
    assert.equal(skinPlan.purchasedItems[0].kind, 'skin');
    assert.equal(skinPlan.purchasedItems[0].itemId, 180100010002);
    assert.equal(skinPlan.estimatedCost, 500);
    assert.equal(skinPlan.plannedScore, 22547 + 120);
});

test('actions.planAutoDecor：商店含大量未标币种钻石商品且混排金币商品时，不耗尽重试也不误剔金币商品，最终在预算内买进纯金币方案', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    // 构造 7 件未标 currencyId 的隐藏钻石摆件（单价 20~80）+ 1 件纯金币摆件（单价 1200，+150 分）
    const hiddenDiamondIds = new Set([18090011, 18090012, 18090013, 18090014, 18090015, 18090016, 18090017]);
    const items = Array.from(hiddenDiamondIds).map((id, idx) => ({
        furnitureCfgId: id,
        itemId: id,
        baseId: id,
        isSkin: false,
        name: `隐藏钻石摆件#${idx + 1}`,
        furnitureType: '摆件',
        furnitureTypeCode: 9,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 9,
        canDrag: true,
        baseScore: 200 - idx * 5,
        price: 20 + idx * 10,
        limit: 1,
        goodsLimitCount: 1,
        boughtNum: 0,
        unlocked: true,
    }));
    items.push({
        furnitureCfgId: 18090003,
        itemId: 18090003,
        baseId: 18090003,
        isSkin: false,
        name: '纯金币高分摆件',
        furnitureType: '摆件',
        furnitureTypeCode: 9,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 9,
        canDrag: true,
        baseScore: 150,
        price: 1200,
        limit: 2,
        goodsLimitCount: 2,
        boughtNum: 0,
        unlocked: true,
    });

    const fakeSnapshot = makeBaseSnapshot({
        exists: true,
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        bag: { allItems: [{ itemId: 1034, count: 5000 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            { decorLevel: 6, limits: [{ type: 1, limit: 2 }, { type: 6, limit: 1 }, { type: 9, limit: 2 }] },
        ],
        build: { owned: [], ownedSkinIds: [], items },
    });

    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: { readSnapshot: async () => fakeSnapshot },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method, payload) => {
                if (method === 'previewLayout') {
                    const added = payload?.change?.added || [];
                    let diamondSum = 0;
                    let coinSum = 0;
                    let scoreAdd = 0;
                    for (const a of added) {
                        const id = Number(a.item_id || a.furniture_cfg_id || 0);
                        const meta = items.find(x => x.itemId === id);
                        if (!meta) continue;
                        scoreAdd += meta.baseScore;
                        if (hiddenDiamondIds.has(id)) diamondSum += meta.price;
                        else coinSum += meta.price;
                    }
                    const costs = [];
                    if (diamondSum > 0) costs.push({ id: 1004, count: diamondSum });
                    if (coinSum > 0) costs.push({ id: 1034, count: coinSum });
                    return {
                        score_preview: {
                            before_total: 22547,
                            after_total: 22547 + scoreAdd,
                            before_build_level: 6,
                            after_build_level: 6,
                        },
                        costs,
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { budget: 3000, allowDiamond: false });
    assert.equal(res.status, 'confirmed');
    assert.ok(res.autoDecorPlan.purchasedItems.length > 0, '剔除全部隐藏钻石项后仍应主动购入纯金币摆件');
    assert.equal(res.autoDecorPlan.purchasedItems[0].itemId, 18090003);
    assert.equal(res.autoDecorPlan.purchasedItems[0].count, 2);
    assert.equal(res.autoDecorPlan.estimatedCost, 2400);
    assert.equal(res.autoDecorPlan.serverPreview.costs.some(c => Number(c.itemId) === 1004), false);
});

test('预算超过当前拥有餐厅金币时：算法层与 actions.planAutoDecor 均自动钳位至当前余额', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    const snapshot = makeBaseSnapshot({
        exists: true,
        bag: {
            allItems: [{ itemId: 1034, count: 1200 }],
        },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 500, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '中价摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 1000,
                    currencyId: 1034,
                    limit: 5,
                    goodsLimitCount: 0,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    // 算法层直接传入 999,999 超额预算
    const algoPlan = planOptimalDecorLayout(snapshot, { budget: 999999 });
    assert.equal(algoPlan.budget, 1200, '算法层应自动钳位至当前拥有金币 1200');
    assert.equal(algoPlan.budgetClamped, true);
    assert.equal(algoPlan.requestedBudget, 999999);
    assert.equal(algoPlan.ownedGold, 1200);
    assert.equal(algoPlan.estimatedCost, 1000, '钳位后 1200 预算只能买 1 件 1000 金币摆件');
    assert.match(algoPlan.notes.join(' '), /已自动调整为当前全部余额（1200）/);

    // actions.planAutoDecor 接口层传入 999,999 超额预算
    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: { readSnapshot: async () => snapshot },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method) => {
                if (method === 'previewLayout') {
                    return {
                        score_preview: { before_total: 100, after_total: 200, before_build_level: 1, after_build_level: 1 },
                        costs: [{ id: 1034, count: 1000 }],
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { budget: 999999 });
    assert.equal(res.status, 'confirmed');
    assert.equal(res.autoDecorPlan.budget, 1200);
    assert.equal(res.autoDecorPlan.budgetClamped, true);
    assert.equal(res.autoDecorPlan.estimatedCost, 1000);
    assert.match(res.autoDecorPlan.notes.join(' '), /已自动调整为当前全部余额（1200）/);
});

test('前端预算输入静态契约：安全转为字符串再 trim，且限制最大值为当前拥有餐厅金币并自动钳位', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const viewSrc = fs.readFileSync(path.resolve(__dirname, '../../web/src/views/Restaurant.vue'), 'utf8');
    assert.doesNotMatch(viewSrc, /autoDecorForm\.budgetInput\.trim\(/, '不得直接对 number input 的 v-model 值调用 .trim()');
    assert.match(viewSrc, /:max="currentGoldBalance \?\? undefined"/, '预算输入框应绑定 max 为当前餐厅金币余额');
    assert.match(viewSrc, /@input="clampAutoDecorBudgetInput\(false\)"/, '输入超额预算时应实时自动钳位到当前余额');
    assert.match(viewSrc, /function clampAutoDecorBudgetInput\(/, '应定义预算钳位函数');
});

test('摆件/地毯/墙饰无类型上限时：furnitureLimits=0 与单件限购摆件(limit=1,typeLimit=0)不得污染整类上限', () => {
    // 复现真实线上场景：
    // 1. furnitureLimits 对摆件(9)/地毯(8)/墙饰(10) 返回 limit=0（或未配置）表示无等级上限；
    // 2. 商店中第一个摆件是限购 1 件的活动摆件（limit=1, goodsLimitCount=1, typeLimit=0）；
    // 3. 店内已摆放 5 件摆件。
    // 修复前 resolveTypeLimits 会误把 type=9 的整类上限设为 0 或 1，导致 emptySlots=0 完全不买摆件。
    const placedItems = [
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
        ...Array.from({ length: 5 }, (_, i) => ({
            instanceId: 2001 + i,
            furnitureCfgId: 18090003,
            baseId: 18090003,
            skinId: 0,
            furnitureName: `现有摆件#${i + 1}`,
            furnitureType: '摆件',
            furnitureTypeCode: 9,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 9,
            canDrag: true,
            baseScore: 100,
            pos: { zoneId: 102, x: 7 + i, y: 3, direction: 1 },
        })),
    ];

    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22007 },
        bag: { allItems: [{ itemId: 1034, count: 100000 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 6,
                limits: [
                    { type: 1, limit: 12 },
                    { type: 6, limit: 1 },
                    { type: 8, limit: 0 }, // 0 表示不限类型上限
                    { type: 9, limit: 0 }, // 0 表示不限类型上限
                    { type: 10, limit: 0 },
                ],
            },
        ],
        layout: { layoutId: 1, covers: [], placements: placedItems },
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090011,
                    itemId: 18090011,
                    baseId: 18090011,
                    isSkin: false,
                    name: '限购活动摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 120,
                    price: 5000,
                    currencyId: 1034,
                    limit: 1,
                    goodsLimitCount: 1,
                    typeLimit: 0,
                    boughtNum: 1, // 已买满限购，仅作上限污染陷阱
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '常驻高分摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 400,
                    price: 15000,
                    currencyId: 1034,
                    limit: 0,
                    goodsLimitCount: 0,
                    typeLimit: 0,
                    boughtNum: 3,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 60000 });
    assert.ok(plan.purchasedItems.length > 0, '摆件无类型上限时应继续买进新摆件');
    assert.equal(plan.purchasedItems[0].itemId, 18090005);
    assert.equal(plan.purchasedItems[0].count, 4, '60000 预算应买进 4 件 15000 金币摆件');
    assert.equal(plan.estimatedCost, 60000);
    assert.equal(plan.plannedScore, 22547 + 4 * 400);
    assertSpatialValidity(plan);
});

test('拥挤房间（80+ 已摆家具，仅剩 1×1 缝隙）下：2×2 高分摆件放不下时自动空间感知补买可摆下的 1×1 摆件与地毯', () => {
    // 14×14 房间大厅 x∈[7..14](8格), y∈[3..14](12格) = 96 格
    // 棋盘格交错摆满 84 件 1×1 摆件，确保大厅内无任何 2×2 连续空位，但留有 12 个 1×1 空位
    const placedItems = [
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
            baseScore: 100,
            pos: { zoneId: 105, x: 8, y: 2, direction: 1 },
        },
    ];
    let idSeq = 3000;
    for (let y = 3; y <= 14; y++) {
        for (let x = 7; x <= 14; x++) {
            // 每行留 1 个孤立 1×1 空位（x = 7 + (y % 8)），使整个大厅不存在任何 2×2 连续空位
            if (x === 7 + (y % 8)) continue;
            idSeq++;
            placedItems.push({
                instanceId: idSeq,
                furnitureCfgId: 18090003,
                baseId: 18090003,
                skinId: 0,
                furnitureName: `在店摆件#${idSeq}`,
                furnitureType: '摆件',
                furnitureTypeCode: 9,
                gridWidth: 1,
                gridHeight: 1,
                defaultDirection: 1,
                directionMask: 9,
                canDrag: true,
                baseScore: 200,
                pos: { zoneId: 102, x, y, direction: 1 },
            });
        }
    }
    // 同样把厨房 3×10 = 30 格填满，只留少量 1×1 孤立空位，杜绝 2×2 空位
    for (let y = 5; y <= 14; y++) {
        for (let x = 3; x <= 5; x++) {
            if (x === 3 + (y % 3) && y % 2 === 0) continue;
            idSeq++;
            placedItems.push({
                instanceId: idSeq,
                furnitureCfgId: 18090003,
                baseId: 18090003,
                skinId: 0,
                furnitureName: `厨房摆件#${idSeq}`,
                furnitureType: '摆件',
                furnitureTypeCode: 9,
                gridWidth: 1,
                gridHeight: 1,
                defaultDirection: 1,
                directionMask: 9,
                canDrag: true,
                baseScore: 200,
                pos: { zoneId: 101, x, y, direction: 1 },
            });
        }
    }
    const baseScoreSum = 100 + (placedItems.length - 1) * 200;

    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: baseScoreSum, nextLevelScore: 40000, expansionScore: 0 },
        expansion: { x: 14, y: 14 },
        bag: { allItems: [{ itemId: 1034, count: 100000 }] },
        decorLevels: [
            { level: 6, requiredScore: 15000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            { decorLevel: 6, limits: [{ type: 6, limit: 1 }] },
        ],
        layout: { layoutId: 1, covers: [], placements: placedItems },
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090020,
                    itemId: 18090020,
                    baseId: 18090020,
                    isSkin: false,
                    name: '超大 2×2 豪华摆件（放不下）',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 2,
                    gridHeight: 2,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 900,
                    price: 8000,
                    currencyId: 1034,
                    limit: 0,
                    goodsLimitCount: 0,
                    typeLimit: 0,
                    boughtNum: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '紧凑 1×1 金币摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 300,
                    price: 10000,
                    currencyId: 1034,
                    limit: 0,
                    goodsLimitCount: 0,
                    typeLimit: 0,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 50000 });
    assert.ok(placedItems.length > 80, '前置条件：在店家具超过 80 件');
    assert.ok(plan.purchasedItems.length > 0, '2×2 摆件放不下时应自动退化为买进可摆下的 1×1 摆件');
    assert.equal(plan.purchasedItems[0].itemId, 18090005);
    assert.equal(plan.purchasedItems[0].count, 5, '50000 预算应刚好买进 5 件 1×1 摆件');
    assert.equal(plan.estimatedCost, 50000);
    assert.equal(plan.plannedScore, baseScoreSum + 5 * 300);
    assertSpatialValidity(plan);
});

test('端到端回归（actions.planAutoDecor）：80+在店家具 + 40套未标币种钻石皮肤 + 20件金币摆件/地毯/墙饰 + 15万预算，触发皮肤熔断后主动买入金币摆件大幅提分', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    // 85 件已摆家具（大门 + 10 套桌椅 + 74 件摆件），当前 Lv.6（22,547 分），升 Lv.7 需 40,000 分
    const placedItems = [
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
            baseScore: 100,
            pos: { zoneId: 105, x: 8, y: 2, direction: 1 },
        },
    ];
    let instSeq = 2000;
    for (let i = 0; i < 10; i++) {
        instSeq++;
        placedItems.push({
            instanceId: instSeq,
            furnitureCfgId: 18010001,
            baseId: 18010001,
            skinId: 0,
            furnitureName: `桌椅#${i + 1}`,
            furnitureType: '桌椅',
            furnitureTypeCode: 1,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 15,
            canDrag: true,
            baseScore: 120,
            pos: { zoneId: 102, x: 7 + (i % 8), y: 3 + Math.floor(i / 8), direction: 1 },
        });
    }
    let ornPlaced = 0;
    for (let y = 5; y <= 14 && ornPlaced < 74; y++) {
        for (let x = 7; x <= 14 && ornPlaced < 74; x++) {
            ornPlaced++;
            instSeq++;
            placedItems.push({
                instanceId: instSeq,
                furnitureCfgId: 18090003,
                baseId: 18090003,
                skinId: 0,
                furnitureName: `旧摆件#${ornPlaced}`,
                furnitureType: '摆件',
                furnitureTypeCode: 9,
                gridWidth: 1,
                gridHeight: 1,
                defaultDirection: 1,
                directionMask: 9,
                canDrag: true,
                baseScore: 150,
                pos: { zoneId: 102, x, y, direction: 1 },
            });
        }
    }

    // 40 套未标注 currencyId 的低价钻石皮肤（数值 20~98，对 10 套桌椅与 74 件摆件极具 DP 诱惑力）
    const hiddenDiamondSkinIds = new Set();
    const shopItems = [];
    for (let i = 0; i < 40; i++) {
        const isChairSkin = i < 20;
        const baseId = isChairSkin ? 18010001 : 18090003;
        const skinId = baseId * 10000 + 100 + i;
        hiddenDiamondSkinIds.add(skinId);
        shopItems.push({
            furnitureCfgId: skinId,
            itemId: skinId,
            baseId,
            isSkin: true,
            name: `未标币种钻石皮肤#${i + 1}`,
            furnitureType: isChairSkin ? '桌椅' : '摆件',
            category: isChairSkin ? '桌椅' : '摆件',
            skinScore: 80 + i * 2,
            price: 20 + i * 2, // 低数值，无 currencyId
            owned: 0,
            unlocked: true,
        });
    }

    // 20 件纯金币摆件/地毯/墙饰（含首件 limit=1 陷阱项，其余不限购）
    shopItems.push({
        furnitureCfgId: 18090099,
        itemId: 18090099,
        baseId: 18090099,
        isSkin: false,
        name: '限购1件纪念摆件',
        furnitureType: '摆件',
        furnitureTypeCode: 9,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 9,
        canDrag: true,
        baseScore: 100,
        price: 5000,
        limit: 1,
        goodsLimitCount: 1,
        typeLimit: 0,
        boughtNum: 1,
        unlocked: true,
    });
    for (let i = 0; i < 10; i++) {
        shopItems.push({
            furnitureCfgId: 18090100 + i,
            itemId: 18090100 + i,
            baseId: 18090100 + i,
            isSkin: false,
            name: `金币精致摆件#${i + 1}`,
            furnitureType: '摆件',
            furnitureTypeCode: 9,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 9,
            canDrag: true,
            baseScore: 300 + i * 25,
            price: 12000 + i * 1000,
            limit: 0,
            goodsLimitCount: 0,
            typeLimit: 0,
            boughtNum: 0,
            unlocked: true,
        });
    }
    for (let i = 0; i < 5; i++) {
        shopItems.push({
            furnitureCfgId: 18080100 + i,
            itemId: 18080100 + i,
            baseId: 18080100 + i,
            isSkin: false,
            name: `金币地毯#${i + 1}`,
            furnitureType: '地毯',
            furnitureTypeCode: 8,
            gridWidth: 2,
            gridHeight: 2,
            defaultDirection: 1,
            directionMask: 9,
            canDrag: true,
            baseScore: 450 + i * 20,
            price: 18000 + i * 1000,
            limit: 0,
            goodsLimitCount: 0,
            typeLimit: 0,
            boughtNum: 0,
            unlocked: true,
        });
    }
    for (let i = 0; i < 4; i++) {
        shopItems.push({
            furnitureCfgId: 18100100 + i,
            itemId: 18100100 + i,
            baseId: 18100100 + i,
            isSkin: false,
            name: `金币墙饰#${i + 1}`,
            furnitureType: '墙饰',
            furnitureTypeCode: 10,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 5,
            canDrag: true,
            baseScore: 280 + i * 20,
            price: 10000 + i * 1000,
            limit: 0,
            goodsLimitCount: 0,
            typeLimit: 0,
            boughtNum: 0,
            unlocked: true,
        });
    }

    const fakeSnapshot = makeBaseSnapshot({
        exists: true,
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 10147 },
        expansion: { x: 16, y: 16 },
        bag: { allItems: [{ itemId: 1034, count: 300000 }, { itemId: 1004, count: 500 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            {
                decorLevel: 6,
                limits: [
                    { type: 1, limit: 10 },
                    { type: 6, limit: 1 },
                    { type: 8, limit: 0 },
                    { type: 9, limit: 0 },
                    { type: 10, limit: 0 },
                ],
            },
        ],
        layout: { layoutId: 1, covers: [], placements: placedItems },
        build: { owned: [], ownedSkinIds: [], items: shopItems },
    });

    let previewCalls = 0;
    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: { readSnapshot: async () => fakeSnapshot },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method, payload) => {
                if (method === 'previewLayout') {
                    previewCalls++;
                    const added = payload?.change?.added || [];
                    const updated = payload?.change?.updated || [];
                    let diamondSum = 0;
                    let coinSum = 0;
                    let scoreAdd = 0;
                    const billedSkins = new Set();
                    for (const u of updated) {
                        const sid = Number(u.skin?.skin_id || u.skin_id || 0);
                        if (sid > 0 && hiddenDiamondSkinIds.has(sid) && !billedSkins.has(sid)) {
                            billedSkins.add(sid);
                            const meta = shopItems.find(x => x.itemId === sid);
                            diamondSum += meta ? meta.price : 50;
                            scoreAdd += meta ? meta.skinScore * 10 : 500;
                        }
                    }
                    for (const a of added) {
                        const id = Number(a.item_id || a.furniture_cfg_id || 0);
                        const meta = shopItems.find(x => x.itemId === id);
                        if (meta) {
                            coinSum += meta.price;
                            scoreAdd += meta.baseScore;
                        }
                    }
                    const costs = [];
                    if (diamondSum > 0) costs.push({ id: 1004, count: diamondSum });
                    if (coinSum > 0) costs.push({ id: 1034, count: coinSum });
                    return {
                        score_preview: {
                            before_total: 22547,
                            after_total: 22547 + scoreAdd,
                            before_build_level: 6,
                            after_build_level: 6,
                        },
                        costs,
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { budget: 150000, allowDiamond: false });
    assert.equal(res.status, 'confirmed');
    assert.ok(previewCalls <= 5, `皮肤熔断应在极少重试内跳过 40 套钻石皮肤，实际 previewCalls=${previewCalls}`);
    assert.ok(res.autoDecorPlan.purchasedItems.length > 0, '绝不能回退成 0 购买，必须主动买入金币摆件/地毯/墙饰');
    assert.ok(res.autoDecorPlan.estimatedCost > 100000 && res.autoDecorPlan.estimatedCost <= 150000, `应充分利用 15 万预算，实际花费=${res.autoDecorPlan.estimatedCost}`);
    assert.ok(res.autoDecorPlan.plannedScore >= 22547 + 3000, `应显著提升评分，实际 plannedScore=${res.autoDecorPlan.plannedScore}`);
    assert.equal(res.autoDecorPlan.serverPreview.costs.some(c => Number(c.itemId) === 1004), false, '最终方案必须 0 钻石');
    assert.match(res.autoDecorPlan.notes.join(' '), /新购|预算/);
});

test('0 购买可观测诊断：预算低于最便宜可提分项单价时 notes 给出明确具体原因', () => {
    const snapshot = makeBaseSnapshot({
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090005,
                    itemId: 18090005,
                    baseId: 18090005,
                    isSkin: false,
                    name: '高价摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 500,
                    price: 20000,
                    currencyId: 1034,
                    limit: 0,
                    goodsLimitCount: 0,
                    typeLimit: 0,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 5000 });
    assert.equal(plan.purchasedItems.length, 0);
    assert.match(plan.notes.join(' '), /低于最便宜可提分项单价（20000）/);
    assert.equal(plan.diagnostics.effectiveBudget, 5000);
    assert.equal(plan.diagnostics.purchasableFurnitureCount, 1);
    assert.match(plan.diagnostics.zeroPurchaseReason, /低于最便宜可提分项单价（20000）/);
});

test('proto3 缺省 goods.unlocked=false 时与前端 isBuildLocked 对齐：照常购入已达等级门槛的摆件与皮肤，拦截未达等级门槛商品', () => {
    // 复现线上 model.mapFurnitureItem 对 proto3 省略 unlocked 字段输出 unlocked=false 的真实情况
    const rawOrnament = model.mapFurnitureItem(
        { id: 301, item_id: 18090005, price: 3000, limit_count: 0, bought_num: 0 },
        { limit_by_furniture_type: {}, owned_by_furniture_type: {}, skin_ids: [] },
        false,
    );
    const rawSkin = model.mapFurnitureItem(
        { id: 302, item_id: 180100010002, price: 4000, limit_count: 1, bought_num: 0 },
        { limit_by_furniture_type: {}, owned_by_furniture_type: {}, skin_ids: [] },
        true,
    );
    assert.equal(rawOrnament.unlocked, false, '前置条件：proto3 省略 unlocked 时 mapFurnitureItem 输出 false');
    assert.equal(rawSkin.unlocked, false, '前置条件：proto3 省略 unlocked 时未拥有皮肤输出 false');

    const snapshot = makeBaseSnapshot({
        info: { level: 10 },
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    ...rawOrnament,
                    baseScore: 250,
                    unlockRestaurantLevel: 5,
                    unlockDecorLevel: 3,
                },
                {
                    ...rawSkin,
                    baseId: 18010001,
                    skinScore: 350,
                    unlockRestaurantLevel: 5,
                    unlockDecorLevel: 3,
                },
                {
                    furnitureCfgId: 18090098,
                    itemId: 18090098,
                    baseId: 18090098,
                    isSkin: false,
                    name: '高等级锁定摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 9999,
                    price: 100,
                    limit: 0,
                    goodsLimitCount: 0,
                    boughtNum: 0,
                    unlocked: false,
                    unlockRestaurantLevel: 5,
                    unlockDecorLevel: 99,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 10000 });
    assert.equal(plan.diagnostics.purchasableFurnitureCount, 1, '仅已达等级门槛的摆件应进入候选，未达等级门槛的被拦截');
    assert.equal(plan.diagnostics.purchasableSkinCount, 1, '已达等级门槛的未拥有皮肤应进入候选');
    const boughtKinds = new Set(plan.purchasedItems.map(i => i.kind));
    assert.ok(boughtKinds.has('furniture'), 'unlocked=false 但已达等级门槛的金币摆件应被购入');
    assert.ok(boughtKinds.has('skin'), 'unlocked=false 但已达等级门槛的金币皮肤应被购入');
    assert.equal(plan.purchasedItems.some(i => i.itemId === 18090098), false, '未达装修等级门槛的商品不得购入');
    assertSpatialValidity(plan);
});

test('actions.planAutoDecor：按单价阈值批量排除低价涉钻皮肤后，仍同时保留并购入金币皮肤与金币摆件', async t => {
    const actionsId = require.resolve('../dist/services/restaurant/actions');
    const stateId = require.resolve('../dist/services/restaurant/state');
    const transportId = require.resolve('../dist/services/restaurant/transport');
    const oldActions = require.cache[actionsId];
    const oldState = require.cache[stateId];
    const oldTransport = require.cache[transportId];
    t.after(() => {
        for (const [id, mod] of [[actionsId, oldActions], [stateId, oldState], [transportId, oldTransport]]) {
            if (mod) require.cache[id] = mod;
            else delete require.cache[id];
        }
    });

    // 40 套低价未标币种钻石皮肤（单价 20~98，unlocked=false）+ 1 套高性价比金币桌椅皮肤（单价 4000，unlocked=false）+ 1 件金币摆件（单价 10000，unlocked=false）
    const diamondSkinIds = new Set();
    const shopItems = [];
    for (let i = 0; i < 40; i++) {
        const skinId = 180100010100 + i;
        diamondSkinIds.add(skinId);
        shopItems.push({
            furnitureCfgId: skinId,
            itemId: skinId,
            baseId: 18010001,
            isSkin: true,
            name: `低价钻石桌椅皮肤#${i + 1}`,
            furnitureType: '桌椅',
            category: '桌椅',
            skinScore: 220 + i,
            price: 20 + i * 2,
            owned: 0,
            unlocked: false,
            unlockRestaurantLevel: 1,
            unlockDecorLevel: 1,
        });
    }
    const goldSkinId = 180100010999;
    shopItems.push({
        furnitureCfgId: goldSkinId,
        itemId: goldSkinId,
        baseId: 18010001,
        isSkin: true,
        name: '金币豪华桌椅皮肤',
        furnitureType: '桌椅',
        category: '桌椅',
        skinScore: 180,
        price: 4000,
        owned: 0,
        unlocked: false,
        unlockRestaurantLevel: 1,
        unlockDecorLevel: 1,
    });
    const goldOrnamentId = 18090005;
    shopItems.push({
        furnitureCfgId: goldOrnamentId,
        itemId: goldOrnamentId,
        baseId: goldOrnamentId,
        isSkin: false,
        name: '金币招财摆件',
        furnitureType: '摆件',
        furnitureTypeCode: 9,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 9,
        canDrag: true,
        baseScore: 260,
        price: 10000,
        limit: 0,
        goodsLimitCount: 0,
        typeLimit: 0,
        boughtNum: 0,
        unlocked: false,
        unlockRestaurantLevel: 1,
        unlockDecorLevel: 1,
    });

    const fakeSnapshot = makeBaseSnapshot({
        exists: true,
        decor: { level: 6, score: 22547, nextLevelScore: 40000, expansionScore: 22447 },
        bag: { allItems: [{ itemId: 1034, count: 100000 }, { itemId: 1004, count: 500 }] },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        furnitureLimits: [
            { decorLevel: 6, limits: [{ type: 1, limit: 4 }, { type: 6, limit: 1 }, { type: 9, limit: 0 }] },
        ],
        build: { owned: [], ownedSkinIds: [], items: shopItems },
    });

    let previewCalls = 0;
    require.cache[stateId] = {
        id: stateId,
        filename: stateId,
        loaded: true,
        exports: { readSnapshot: async () => fakeSnapshot },
    };
    require.cache[transportId] = {
        id: transportId,
        filename: transportId,
        loaded: true,
        exports: {
            inScene: async fn => await fn(),
            error: (code, msg) => Object.assign(new Error(msg), { code }),
            rpc: async (method, payload) => {
                if (method === 'previewLayout') {
                    previewCalls++;
                    const added = payload?.change?.added || [];
                    const updated = payload?.change?.updated || [];
                    let diamondSum = 0;
                    let coinSum = 0;
                    let scoreAdd = 0;
                    const billedSkins = new Set();
                    for (const u of updated) {
                        const sid = Number(u.skin?.skin_id || u.skin_id || 0);
                        if (sid > 0 && !billedSkins.has(sid)) {
                            billedSkins.add(sid);
                            const meta = shopItems.find(x => x.itemId === sid);
                            if (meta) {
                                scoreAdd += meta.skinScore;
                                if (diamondSkinIds.has(sid)) diamondSum += meta.price;
                                else coinSum += meta.price;
                            }
                        }
                    }
                    for (const a of added) {
                        const id = Number(a.item_id || a.furniture_cfg_id || 0);
                        const meta = shopItems.find(x => x.itemId === id);
                        if (meta) {
                            coinSum += meta.price;
                            scoreAdd += meta.baseScore;
                        }
                    }
                    const costs = [];
                    if (diamondSum > 0) costs.push({ id: 1004, count: diamondSum });
                    if (coinSum > 0) costs.push({ id: 1034, count: coinSum });
                    return {
                        score_preview: {
                            before_total: 22547,
                            after_total: 22547 + scoreAdd,
                            before_build_level: 6,
                            after_build_level: 6,
                        },
                        costs,
                    };
                }
                throw new Error(`unexpected rpc ${method}`);
            },
        },
    };
    delete require.cache[actionsId];

    const { operate } = require('../dist/services/restaurant/actions');
    const res = await operate('planAutoDecor', { budget: 35000, allowDiamond: false });
    assert.equal(res.status, 'confirmed');
    assert.ok(previewCalls <= 6, `按单价阈值批量排除低价涉钻皮肤应快速收敛，实际 previewCalls=${previewCalls}`);
    assert.equal(res.autoDecorPlan.serverPreview.costs.some(c => Number(c.itemId) === 1004), false, '最终方案必须 0 钻石');
    assert.ok(res.autoDecorPlan.purchasedItems.some(i => i.kind === 'skin' && i.itemId === goldSkinId), '应保留并购入金币皮肤');
    assert.ok(res.autoDecorPlan.purchasedItems.some(i => i.kind === 'furniture' && i.itemId === goldOrnamentId), '应同时购入金币摆件');
});

test('前端账号切换完整重置与零购买诊断信息静态契约', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const viewSrc = fs.readFileSync(path.resolve(__dirname, '../../web/src/views/Restaurant.vue'), 'utf8');
    assert.match(
        viewSrc,
        /watch\(currentAccountId,\s*\(\)\s*=>\s*\{[\s\S]*?autoDecorLoading\.value\s*=\s*false[\s\S]*?autoDecorForm\.budgetInput\s*=\s*''[\s\S]*?autoDecorForm\.targetLevel\s*=\s*''[\s\S]*?\}\)/,
        '切换账号时必须清空 autoDecorLoading、budgetInput 与 targetLevel',
    );
    assert.match(
        viewSrc,
        /async function runAutoDecorPlan\(\)\s*\{[\s\S]*?const version = accountGeneration[\s\S]*?if \(version !== accountGeneration\)\s*return[\s\S]*?if \(version === accountGeneration\)\s*autoDecorLoading\.value = false/,
        'runAutoDecorPlan 必须通过 accountGeneration 阻止旧账号请求回写',
    );
    assert.match(
        viewSrc,
        /autoDecorPlan\.diagnostics/,
        '自动装潢弹窗应在 0 购买时展示结构化诊断信息',
    );
});

test('小号计分公式回归：皮肤分按 baseId 品类唯一计 1 次且基准分严格以服务端 totalScore 为准，0 变动绝不虚高或误判等级', () => {
    const tableSkinOld = 180100010002;
    const stoveSkinOld = 180200010002;
    const tableSkinNew = 180100010009;

    const placedItems = [];
    let instId = 5000;
    // 20 张穿戴 840 分皮肤的桌椅（大厅 10x10 空间足够）
    for (let i = 0; i < 20; i++) {
        instId++;
        placedItems.push({
            instanceId: instId,
            furnitureCfgId: 18010001,
            baseId: 18010001,
            skinId: tableSkinOld,
            furnitureName: `桌椅#${i + 1}`,
            furnitureType: '桌椅',
            furnitureTypeCode: 1,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 15,
            canDrag: true,
            baseScore: 60,
            pos: { zoneId: 102, x: 7 + (i % 8), y: 3 + Math.floor(i / 8), direction: 1 },
        });
    }
    // 10 个穿戴 660 分皮肤的灶台（厨房 3x10 空间足够）
    for (let i = 0; i < 10; i++) {
        instId++;
        placedItems.push({
            instanceId: instId,
            furnitureCfgId: 18020001,
            baseId: 18020001,
            skinId: stoveSkinOld,
            furnitureName: `灶台#${i + 1}`,
            furnitureType: '灶台',
            furnitureTypeCode: 2,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 15,
            canDrag: true,
            baseScore: 50,
            pos: { zoneId: 101, x: 3 + (i % 3), y: 5 + Math.floor(i / 3), direction: 1 },
        });
    }

    const baseDecorLevels = [
        { level: 1, requiredScore: 0, buffs: [] },
        { level: 2, requiredScore: 6200, buffs: [] },
        { level: 3, requiredScore: 9500, buffs: [] },
        { level: 7, requiredScore: 25000, buffs: [] },
    ];

    const snapshot = makeBaseSnapshot({
        decor: { level: 1, totalScore: 4200, score: 4200, nextLevelScore: 6200, expansionScore: 1000 },
        decorLevels: baseDecorLevels,
        bag: { allItems: [{ itemId: 1034, count: 20000 }] },
        furnitureLimits: [
            { decorLevel: 1, limits: [{ type: 1, limit: 20 }, { type: 2, limit: 10 }] },
        ],
        layout: { layoutId: 1, covers: [], placements: placedItems },
        build: {
            owned: [],
            ownedSkinIds: [tableSkinOld, stoveSkinOld],
            items: [
                {
                    furnitureCfgId: tableSkinOld,
                    itemId: tableSkinOld,
                    baseId: 18010001,
                    isSkin: true,
                    name: '旧桌椅皮肤',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 840,
                    price: 2000,
                    owned: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: stoveSkinOld,
                    itemId: stoveSkinOld,
                    baseId: 18020001,
                    isSkin: true,
                    name: '旧灶台皮肤',
                    furnitureType: '灶台',
                    category: '灶台',
                    skinScore: 660,
                    price: 1800,
                    owned: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: tableSkinNew,
                    itemId: tableSkinNew,
                    baseId: 18010001,
                    isSkin: true,
                    name: '新桌椅皮肤',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 1040,
                    price: 1000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: false,
                    unlockRestaurantLevel: 1,
                    unlockDecorLevel: 1,
                },
            ],
        },
    });

    // 1. 0 变动时：预计评分严格等于服务端真实 4200（Lv.1），绝不虚高到 26,000+ 或误判为 Lv.7
    const zeroChangePlan = planOptimalDecorLayout(snapshot, { onlyOwned: true });
    assert.equal(zeroChangePlan.changedCount, 0);
    assert.equal(zeroChangePlan.currentScore, 4200);
    assert.equal(zeroChangePlan.plannedScore, 4200);
    assert.equal(zeroChangePlan.currentLevel, 1);
    assert.equal(zeroChangePlan.plannedLevel, 1);

    // 2. 皮肤属于图鉴「获取即累加」：购买 1040 分新皮肤全额计入 +1040 分（不减去已拥有的 840 分皮肤，也不乘以 20 张桌椅），
    // 且只需修改 1 张桌椅的 skinId（不浪费 20 条 updated 配额）
    const upgradeSkinPlan = planOptimalDecorLayout(snapshot, { budget: 2000 });
    assert.equal(upgradeSkinPlan.purchasedItems.length, 1);
    assert.equal(upgradeSkinPlan.purchasedItems[0].itemId, tableSkinNew);
    assert.equal(upgradeSkinPlan.purchasedItems[0].scoreGain, 1040, '新购皮肤应按图鉴获取即累加全额计 1 次 +1040');
    assert.equal(upgradeSkinPlan.plannedScore, 5240, '预计分应为 4200 + 1040 = 5240，而非乘以 20 张桌椅');
    assert.equal(upgradeSkinPlan.plannedLevel, 1, '5240 分仍低于 Lv.2(6200)，不得误判升级');
    assert.equal(upgradeSkinPlan.layoutChange.updated.length, 1, '买 1 套新皮肤只需修改 1 个桌椅实例，不得占用 20 条 updated 配额');
});

test('图鉴获取即累加皮肤规则：已拥有高分皮肤(840/1020)时仍识别并购买低分金币皮肤(350/425)，全额累加评分且单套仅改 1 件实例', () => {
    const ownedTableSkin = 180100010002; // 840 分（已拥有）
    const ownedFloorSkin = 180400010002; // 1020 分（已拥有）
    const shopTableSkin = 180100010009;  // 350 分（未拥有金币皮肤）
    const shopFloorSkin = 180400010003;  // 425 分（未拥有金币皮肤）

    const placedItems = [];
    let instId = 6000;
    // 20 张桌椅（未穿戴皮肤，验证阶段 1 不会批量换穿已有 840 分皮肤）
    for (let i = 0; i < 20; i++) {
        instId++;
        placedItems.push({
            instanceId: instId,
            furnitureCfgId: 18010001,
            baseId: 18010001,
            skinId: 0,
            furnitureName: `桌椅#${i + 1}`,
            furnitureType: '桌椅',
            furnitureTypeCode: 1,
            gridWidth: 1,
            gridHeight: 1,
            defaultDirection: 1,
            directionMask: 15,
            canDrag: true,
            baseScore: 60,
            pos: { zoneId: 102, x: 7 + (i % 8), y: 3 + Math.floor(i / 8), direction: 1 },
        });
    }
    // 1 个地板（穿戴已拥有的 1020 分皮肤）
    placedItems.push({
        instanceId: 7001,
        furnitureCfgId: 18040001,
        baseId: 18040001,
        skinId: ownedFloorSkin,
        furnitureName: '基础地板',
        furnitureType: '地板',
        furnitureTypeCode: 4,
        gridWidth: 1,
        gridHeight: 1,
        defaultDirection: 1,
        directionMask: 1,
        canDrag: false,
        baseScore: 0,
        pos: { zoneId: 102, x: 7, y: 3, direction: 1 },
    });

    const snapshot = makeBaseSnapshot({
        decor: { level: 6, totalScore: 22547, score: 22547, nextLevelScore: 40000, expansionScore: 10000 },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        furnitureLimits: [
            { decorLevel: 6, limits: [{ type: 1, limit: 20 }, { type: 4, limit: 1 }] },
        ],
        layout: { layoutId: 1, covers: [], placements: placedItems },
        build: {
            owned: [],
            ownedSkinIds: [ownedTableSkin, ownedFloorSkin],
            items: [
                {
                    furnitureCfgId: ownedTableSkin,
                    itemId: ownedTableSkin,
                    baseId: 18010001,
                    isSkin: true,
                    name: '已有高分桌椅皮肤(840)',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 840,
                    price: 8000,
                    currencyId: 1034,
                    owned: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: ownedFloorSkin,
                    itemId: ownedFloorSkin,
                    baseId: 18040001,
                    isSkin: true,
                    name: '已有高分地板皮肤(1020)',
                    furnitureType: '地板',
                    category: '地板',
                    skinScore: 1020,
                    price: 10000,
                    currencyId: 1034,
                    owned: 1,
                    unlocked: true,
                },
                {
                    furnitureCfgId: shopTableSkin,
                    itemId: shopTableSkin,
                    baseId: 18010001,
                    isSkin: true,
                    name: '金币桌椅皮肤(350)',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 350,
                    price: 3000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: false,
                    unlockRestaurantLevel: 1,
                    unlockDecorLevel: 1,
                },
                {
                    furnitureCfgId: shopFloorSkin,
                    itemId: shopFloorSkin,
                    baseId: 18040001,
                    isSkin: true,
                    name: '金币地板皮肤(425)',
                    furnitureType: '地板',
                    category: '地板',
                    skinScore: 425,
                    price: 4000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: false,
                    unlockRestaurantLevel: 1,
                    unlockDecorLevel: 1,
                },
            ],
        },
    });

    // 1. 仅用已有物品：已有 840 分桌椅皮肤不产生虚拟加分，也不把 20 张桌椅换装浪费 updated 配额
    const ownedOnlyPlan = planOptimalDecorLayout(snapshot, { onlyOwned: true });
    assert.equal(ownedOnlyPlan.plannedScore, 22547, '切换已有皮肤不应产生虚拟加分');
    assert.equal(ownedOnlyPlan.layoutChange.updated.length, 0, '不应批量换穿已有皮肤浪费 updated 配额');

    // 2. 预算 10000：已拥有 840/1020 分皮肤绝不过滤 350/425 分未拥有金币皮肤，两套均被识别并购入
    const buyBothPlan = planOptimalDecorLayout(snapshot, { budget: 10000 });
    assert.equal(buyBothPlan.diagnostics.purchasableSkinCount, 2, '两套未拥有低分金币皮肤必须全部进入可购皮肤候选');
    assert.equal(buyBothPlan.purchasedItems.length, 2);
    const tableSkinBuy = buyBothPlan.purchasedItems.find(i => i.itemId === shopTableSkin);
    const floorSkinBuy = buyBothPlan.purchasedItems.find(i => i.itemId === shopFloorSkin);
    assert.ok(tableSkinBuy && floorSkinBuy, '350 分桌椅皮肤和 425 分地板皮肤应全部购入');
    assert.equal(tableSkinBuy.scoreGain, 350, '桌椅新皮肤应全额计入 +350');
    assert.equal(floorSkinBuy.scoreGain, 425, '地板新皮肤应全额计入 +425');
    assert.equal(buyBothPlan.estimatedCost, 7000);
    assert.equal(buyBothPlan.plannedScore, 22547 + 350 + 425);
    assert.equal(buyBothPlan.layoutChange.updated.length, 2, '20 张桌椅 + 1 个地板买 2 套皮肤只应改 2 个实例，不浪费 updated 配额');

    // 3. 预算 3500 只够买 350 分桌椅皮肤：20 张桌椅在场时只改 1 张桌椅的 skinId
    const buyOnePlan = planOptimalDecorLayout(snapshot, { budget: 3500 });
    assert.equal(buyOnePlan.purchasedItems.length, 1);
    assert.equal(buyOnePlan.purchasedItems[0].itemId, shopTableSkin);
    assert.equal(buyOnePlan.purchasedItems[0].scoreGain, 350);
    assert.equal(buyOnePlan.plannedScore, 22547 + 350);
    assert.equal(buyOnePlan.layoutChange.updated.length, 1, '买 1 套桌椅皮肤时仅应修改 1 张桌椅实例');
});

test('优化 1：皮肤严格优先于摆件（卡线升级与无法升级预算最大化均先买皮肤，剩余预算/缺口再买摆件）', () => {
    const skinA = 180100010009; // 桌椅皮肤：+350 分 / 3000 金币
    const skinB = 180600010008; // 大门皮肤：+425 分 / 4000 金币
    const ornamentHigh = 18090005; // 高分摆件：+600 分 / 2500 金币（单分和性价比都故意高于皮肤，测试绝不抢占皮肤预算）
    const ornamentSmall = 18090003; // 小摆件：+180 分 / 1200 金币

    // 场景 A：无法升级（Lv.6 -> Lv.7 差 17,453 分），预算有限时必须严格先买齐可购皮肤，剩余预算再买摆件
    const maxScoreSnapshot = makeBaseSnapshot({
        decor: { level: 6, totalScore: 22547, score: 22547, nextLevelScore: 40000, expansionScore: 10000 },
        decorLevels: [
            { level: 6, requiredScore: 20000, buffs: [] },
            { level: 7, requiredScore: 40000, buffs: [] },
        ],
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        furnitureLimits: [
            { decorLevel: 6, limits: [{ type: 1, limit: 6 }, { type: 6, limit: 1 }, { type: 9, limit: 10 }] },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: skinA,
                    itemId: skinA,
                    baseId: 18010001,
                    isSkin: true,
                    name: '桌椅皮肤A',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 350,
                    price: 3000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: skinB,
                    itemId: skinB,
                    baseId: 18060001,
                    isSkin: true,
                    name: '大门皮肤B',
                    furnitureType: '门',
                    category: '墙饰',
                    skinScore: 425,
                    price: 4000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: ornamentHigh,
                    itemId: ornamentHigh,
                    baseId: ornamentHigh,
                    isSkin: false,
                    name: '超高分摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 600,
                    price: 2500,
                    currencyId: 1034,
                    limit: 5,
                    goodsLimitCount: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    // 预算 7000：刚好买齐 2 套皮肤（3000 + 4000 = 7000），不能被高分摆件抢占预算
    const tightPlan = planOptimalDecorLayout(maxScoreSnapshot, { budget: 7000 });
    assert.equal(tightPlan.purchasedItems.every(i => i.kind === 'skin'), true, '预算刚好够买齐皮肤时应全部优先买皮肤');
    assert.equal(tightPlan.purchasedItems.length, 2);
    assert.equal(tightPlan.estimatedCost, 7000);
    assert.equal(tightPlan.plannedScore, 22547 + 350 + 425);

    // 预算 9500：先买齐 2 套皮肤（7000），剩余 2500 再买 1 件摆件（2500）
    const twoPhasePlan = planOptimalDecorLayout(maxScoreSnapshot, { budget: 9500 });
    const boughtSkins = twoPhasePlan.purchasedItems.filter(i => i.kind === 'skin');
    const boughtFurns = twoPhasePlan.purchasedItems.filter(i => i.kind === 'furniture');
    assert.equal(boughtSkins.length, 2, '应先买齐全部 2 套可购皮肤');
    assert.equal(boughtFurns.length, 1, '剩余 2500 预算再买 1 件摆件');
    assert.equal(boughtFurns[0].count, 1);
    assert.equal(twoPhasePlan.estimatedCost, 9500);
    assert.equal(twoPhasePlan.plannedScore, 22547 + 350 + 425 + 600);
    assertSpatialValidity(twoPhasePlan);

    // 场景 B：卡线升级（当前 100 分）
    // B1：目标 Lv.2 = 450 分（差 350 分），皮肤A(+350/3000) 可单独卡线跨过，尽管摆件(+600/2500)更便宜但必须优先仅用皮肤升级
    const levelUpSnapshot = makeBaseSnapshot({
        decor: { level: 1, totalScore: 100, score: 100, nextLevelScore: 450, expansionScore: 0 },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 450, buffs: [] },
            { level: 3, requiredScore: 9999, buffs: [] },
        ],
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: skinA,
                    itemId: skinA,
                    baseId: 18010001,
                    isSkin: true,
                    name: '桌椅皮肤A',
                    furnitureType: '桌椅',
                    category: '桌椅',
                    skinScore: 350,
                    price: 3000,
                    currencyId: 1034,
                    owned: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: ornamentHigh,
                    itemId: ornamentHigh,
                    baseId: ornamentHigh,
                    isSkin: false,
                    name: '廉价高分摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 600,
                    price: 2500,
                    currencyId: 1034,
                    limit: 5,
                    goodsLimitCount: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: ornamentSmall,
                    itemId: ornamentSmall,
                    baseId: ornamentSmall,
                    isSkin: false,
                    name: '补缺小摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 180,
                    price: 1200,
                    currencyId: 1034,
                    limit: 5,
                    goodsLimitCount: 5,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });
    const skinOnlyLevelUp = planOptimalDecorLayout(levelUpSnapshot, { budget: 10000 });
    assert.equal(skinOnlyLevelUp.plannedLevel, 2);
    assert.equal(skinOnlyLevelUp.purchasedItems.length, 1);
    assert.equal(skinOnlyLevelUp.purchasedItems[0].kind, 'skin', '单靠皮肤即可跨过 Lv.2 门槛时应仅买皮肤不买摆件');
    assert.equal(skinOnlyLevelUp.purchasedItems[0].itemId, skinA);
    assert.equal(skinOnlyLevelUp.plannedScore, 450);

    // B2：目标 Lv.2 = 600 分（差 500 分），皮肤A(+350) 单独不够，应先选皮肤A(+350)，再用小摆件(+180/1200)精准补齐剩余 150 分缺口
    const mixedLevelUpSnapshot = {
        ...levelUpSnapshot,
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 600, buffs: [] },
            { level: 3, requiredScore: 9999, buffs: [] },
        ],
    };
    const mixedLevelUp = planOptimalDecorLayout(mixedLevelUpSnapshot, { budget: 10000 });
    assert.equal(mixedLevelUp.plannedLevel, 2);
    assert.ok(mixedLevelUp.purchasedItems.some(i => i.kind === 'skin' && i.itemId === skinA), '皮肤覆盖部分缺口时必须优先保留皮肤');
    assert.ok(mixedLevelUp.purchasedItems.some(i => i.kind === 'furniture' && i.itemId === ornamentSmall), '剩余 150 分缺口应由 1200 金币小摆件精准补齐');
    assert.equal(mixedLevelUp.estimatedCost, 3000 + 1200);
    assert.equal(mixedLevelUp.plannedScore, 100 + 350 + 180);
    assertSpatialValidity(mixedLevelUp);
});

test('优化 2：审美选位回归（摆件贴墙边/角落、墙饰留间距不死挤一角、灶台沿左墙 x=3 纵向排齐，100% 合法不重叠）', () => {
    const snapshot = makeBaseSnapshot({
        decor: { level: 1, totalScore: 100, score: 100, nextLevelScore: 9999, expansionScore: 0 },
        decorLevels: [
            { level: 1, requiredScore: 0, buffs: [] },
            { level: 2, requiredScore: 9999, buffs: [] },
        ],
        expansion: { x: 14, y: 14 },
        bag: { allItems: [{ itemId: 1034, count: 50000 }] },
        furnitureLimits: [
            {
                decorLevel: 1,
                limits: [
                    { type: 1, limit: 6 },
                    { type: 2, limit: 4 },
                    { type: 6, limit: 1 },
                    { type: 8, limit: 4 },
                    { type: 9, limit: 6 },
                    { type: 10, limit: 6 },
                ],
            },
        ],
        build: {
            owned: [],
            ownedSkinIds: [],
            items: [
                {
                    furnitureCfgId: 18090003,
                    itemId: 18090003,
                    baseId: 18090003,
                    isSkin: false,
                    name: '绿植摆件',
                    furnitureType: '摆件',
                    furnitureTypeCode: 9,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 9,
                    canDrag: true,
                    baseScore: 100,
                    price: 500,
                    currencyId: 1034,
                    limit: 3,
                    goodsLimitCount: 3,
                    boughtNum: 0,
                    unlocked: true,
                },
                {
                    furnitureCfgId: 18100003,
                    itemId: 18100003,
                    baseId: 18100003,
                    isSkin: false,
                    name: '装饰挂画',
                    furnitureType: '墙饰',
                    furnitureTypeCode: 10,
                    gridWidth: 1,
                    gridHeight: 1,
                    defaultDirection: 1,
                    directionMask: 5,
                    canDrag: true,
                    baseScore: 100,
                    price: 500,
                    currencyId: 1034,
                    limit: 3,
                    goodsLimitCount: 3,
                    boughtNum: 0,
                    unlocked: true,
                },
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
                    baseScore: 100,
                    price: 500,
                    currencyId: 1034,
                    limit: 3,
                    goodsLimitCount: 3,
                    boughtNum: 0,
                    unlocked: true,
                },
            ],
        },
    });

    const plan = planOptimalDecorLayout(snapshot, { budget: 4500 });
    assertSpatialValidity(plan);

    const { cols, rows } = plan.roomGrid;
    const hallBounds = zoneBounds(102, cols, rows);

    // 1. 摆件：全部贴墙边/外缘，且至少有 1 件占据角落，绝不孤零零放在大厅正中央
    const ornaments = plan.draftPlacements.filter(p => p.furnitureTypeCode === 9);
    assert.equal(ornaments.length, 3, '应摆入全部 3 件摆件');
    for (const o of ornaments) {
        assert.equal(o.pos.zoneId, 102, '空旷大厅时摆件应优先放在大厅');
        const touchesEdge = o.pos.x === hallBounds.minX
            || o.pos.x === hallBounds.maxX
            || o.pos.y === hallBounds.minY
            || o.pos.y === hallBounds.maxY;
        assert.ok(touchesEdge, `摆件应贴墙边或角落，不能孤立在大厅中央: ${JSON.stringify(o.pos)}`);
    }
    const hasCornerOrnament = ornaments.some(o =>
        (o.pos.x === hallBounds.minX || o.pos.x === hallBounds.maxX)
        && (o.pos.y === hallBounds.minY || o.pos.y === hallBounds.maxY),
    );
    assert.ok(hasCornerOrnament, '应优先利用大厅角落放置摆件');

    // 2. 墙饰：在东北墙保持间隔（相邻墙饰间距 >= 2 格坐标差，即至少留 1 格空隙），且不全挤在最左端 x=3,4,5
    const wallDecors = plan.draftPlacements.filter(p => p.furnitureTypeCode === 10);
    assert.equal(wallDecors.length, 3, '应摆入全部 3 件墙饰');
    const neWallDecors = wallDecors.filter(p => p.pos.zoneId === 105).sort((a, b) => a.pos.x - b.pos.x);
    assert.ok(neWallDecors.length >= 2, '东北墙宽裕时墙饰应优先挂在东北墙');
    for (let i = 1; i < neWallDecors.length; i++) {
        assert.ok(
            neWallDecors[i].pos.x - neWallDecors[i - 1].pos.x >= 2,
            `东北墙饰应留出至少 1 格间隔而非紧挨死挤: ${JSON.stringify(neWallDecors.map(w => w.pos))}`,
        );
    }
    assert.notDeepEqual(
        neWallDecors.map(w => w.pos.x),
        [3, 4, 5],
        '墙饰不应死挤在最左端角落',
    );

    // 3. 灶台：在厨房沿左墙 x=3 纵向整齐排成一列
    const stoves = plan.draftPlacements.filter(p => p.furnitureTypeCode === 2);
    assert.equal(stoves.length, 3, '应摆入全部 3 个灶台');
    for (const s of stoves) {
        assert.equal(s.pos.zoneId, 101, '灶台应放在厨房');
        assert.equal(s.pos.x, 3, `灶台应沿厨房左墙 x=3 整齐排成一列: ${JSON.stringify(s.pos)}`);
    }
});





