const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const STATE_PATH = path.join(__dirname, '../dist/services/ranch/state.js');

/** 用固定依赖加载编译后的 state 模块，不进入真实牧场场景、不连接服务端。 */
function loadState() {
    const module = { exports: {} };
    const animalMap = new Map([
        [60002, { id: 60002, name: '鼹鼠', product_item: { id: 2060002 }, max_produce_count: 2 }],
    ]);
    const imports = {
        './friend-roster': { getRanchFriendList: async () => [] },
        './transport': { rpc: async () => ({}), inScene: work => work({}), isUnlocked: () => true },
        './model': {
            animalMap,
            mutationMap: new Map([[60002, { giant_product_item: 2065002 }]]),
            cubMap: new Map(),
            canMap: new Map(),
            facilityMap: new Map(),
            itemMap: new Map(),
            taskMap: new Map(),
            itemDto: item => ({ id: Number(item.id), count: String(item.count), name: `物品${item.id}`, image: `image:${item.id}` }),
            pendingOperationView: view => view,
            quantity: value => String(value ?? '0'),
            levelInfo: () => ({}),
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
        '../../utils/utils': { getServerTimeSec: () => 1_800_000_000 },
        '../../utils/proto': { types: {} },
        '../../utils/network': { getUserState: () => ({ gid: 1 }) },
        '../career': { getCareerInfoOrNull: async () => null },
        '../automation-lock': { isAutomationTaskBusy: () => false },
    };
    vm.runInNewContext(fs.readFileSync(STATE_PATH, 'utf8'), {
        exports: module.exports,
        module,
        BigInt,
        console,
        require: name => {
            assert.ok(name in imports, `未注入依赖: ${name}`);
            return imports[name];
        },
    });
    return module.exports;
}

function rawAnimal(overrides = {}) {
    return {
        ranch_inst_id: '101',
        animal_inst_id: 7,
        animal_id: 60002,
        slot_index: 0,
        stage: 4,
        produce_count: 2,
        can_harvest: false,
        can_deliver: false,
        can_feed: true,
        can_donate: true,
        limited_can_used: false,
        mutation: {},
        ...overrides,
    };
}

test('空的 mutation 子消息归一化为 null，普通动物不会显示巨大变异', () => {
    const { animalDto } = loadState();
    const dto = animalDto(rawAnimal({
        mutation: { mutation_type: 0, source: 0, weight_display_x10: 0, weight_final_x10: 0, tier: 0, strokable: false },
    }));
    assert.equal(dto.mutation, null);
    assert.equal(dto.name, '鼹鼠');
    assert.equal(dto.image, 'image:2060002');
});

test('mutation_type > 0 时才保留巨大变异详情并使用巨大产物图', () => {
    const { animalDto } = loadState();
    const dto = animalDto(rawAnimal({
        mutation: {
            mutation_type: 1,
            source: 2,
            weight_display_x10: 1234,
            weight_final_x10: 5678,
            tier: 3,
            strokable: true,
        },
    }));
    assert.equal(dto.name, '巨大鼹鼠');
    assert.equal(dto.image, 'image:2065002');
    assert.deepEqual(JSON.parse(JSON.stringify(dto.mutation)), {
        type: 1,
        source: 2,
        weightX10: 1234,
        finalWeightX10: 5678,
        tier: 3,
        canStroke: true,
    });
});

test('limited_can_used 透传为普通罐头已用布尔位，而不是对象或 undefined', () => {
    const { animalDto } = loadState();
    assert.equal(animalDto(rawAnimal({ limited_can_used: true })).limitedCanUsed, true);
    assert.equal(animalDto(rawAnimal({ limited_can_used: false })).limitedCanUsed, false);
    assert.equal(animalDto(rawAnimal({ limited_can_used: undefined })).limitedCanUsed, false);
});
// ===== 仓鼠集市（RotationShopInfo）折扣：只认「折后价低于原价且在有效期内」=====
// 2026-12-21 用户截图：兑换集市里只有松果换化肥打折（松果 750 / 2850 / 5400 是原价），
// 便便特惠、金券好物都不打折。state.market() 负责按折后价结算并同时下发原价与折扣标记。

function loadStateWithRpc(rpcImpl, importsExtra = {}) {
    const module = { exports: {} };
    const imports = {
        './friend-roster': { getRanchFriendList: async () => [] },
        './transport': { rpc: rpcImpl, inScene: work => work({}), isUnlocked: () => true },
        './model': {
            animalMap: new Map(),
            mutationMap: new Map(),
            cubMap: new Map(),
            canMap: new Map(),
            facilityMap: new Map(),
            itemMap: new Map(),
            taskMap: new Map(),
            itemDto: item => ({ id: Number(item.id), count: String(item.count), name: `物品${item.id}`, image: `image:${item.id}` }),
            pendingOperationView: view => view,
            quantity: value => String(value ?? '0'),
            levelInfo: () => ({ level: 80 }),
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
        '../../utils/utils': { getServerTimeSec: () => 1_800_000_000 },
        '../../utils/proto': { types: {} },
        '../../utils/network': { getUserState: () => ({ gid: 1 }) },
        '../career': { getCareerInfoOrNull: async () => null },
        '../automation-lock': { isAutomationTaskBusy: () => false },
        ...importsExtra,
    };
    vm.runInNewContext(fs.readFileSync(STATE_PATH, 'utf8'), {
        exports: module.exports,
        module,
        BigInt,
        console,
        require: name => {
            assert.ok(name in imports, `未注入依赖: ${name}`);
            return imports[name];
        },
    });
    return module.exports;
}

// 原始 RotationGoodsCard（proto3 省略 0 字段的形态）：cost_count 原价，discount_price 折后价
function card(extra = {}) {
    return {
        shelf_id: 3, slot: 0, item_id: 80012, item_count: 1, cost_item_id: 1008, cost_count: 2850,
        goods_id: 9003, limit_count: 2, limit_used: 0,
        buy_conds: [{ type: '最低等级', params: '5' }],
        ...extra,
    };
}

function marketReply(goods) {
    return {
        opened: true, present: true, period_day: 1, round_index: 1,
        shelves: [{ shelf_id: 1, shelf_name: '便便特惠', sort: 1 }, { shelf_id: 3, shelf_name: '农场精选', sort: 3 }],
        goods,
    };
}

async function marketOf(goods, rawBag = { bag: { physical_items: [], virtual_items: [] } }) {
    const { market } = loadStateWithRpc(async () => marketReply(goods));
    return market(rawBag);
}

test('集市折扣：折后价低于原价且未到期时按折后价结算，同时下发原价与折扣标记', async () => {
    const nowSec = 1_800_000_000;
    const result = await marketOf([
        // 松果 2850 → 750，折扣有效期内（开始已过、结束未到）
        card({ discount_price: 750, discount_start_time: nowSec - 3600, discount_end_time: nowSec + 3600 }),
    ]);
    const good = result.goods[0];
    assert.equal(good.price.count, '750', '应付单价取折后价');
    assert.equal(good.price.id, 1008);
    assert.equal(good.originalPrice.count, '2850', '原价同时下发供划线与算折扣');
    assert.equal(good.discounted, true);
    assert.equal(good.discountStartTime, nowSec - 3600);
    assert.equal(good.discountEndTime, nowSec + 3600);
});

test('集市折扣：服务端省略折扣时间（proto3 0 值）时视为全程有效', async () => {
    const good = (await marketOf([card({ discount_price: 750 })])).goods[0];
    assert.equal(good.price.count, '750');
    assert.equal(good.discounted, true, '看不到起止时间不该把折扣丢掉');
    assert.equal(good.discountEndTime, 0);
});

test('集市折扣：未打折、折后价更高或为 0、尚未开始、已过期都按原价且不标折扣', async () => {
    const nowSec = 1_800_000_000;
    const cases = [
        ['没有 discount_price', card(), '2850'],
        ['折后价等于原价', card({ discount_price: 2850 }), '2850'],
        ['折后价高于原价', card({ discount_price: 3000 }), '2850'],
        ['折扣尚未开始', card({ discount_price: 750, discount_start_time: nowSec + 60, discount_end_time: nowSec + 3600 }), '2850'],
        ['折扣已结束', card({ discount_price: 750, discount_start_time: nowSec - 7200, discount_end_time: nowSec - 60 }), '2850'],
    ];
    for (const [name, raw, expected] of cases) {
        const good = (await marketOf([raw])).goods[0];
        assert.equal(good.discounted, false, `${name}：不应标折扣`);
        assert.equal(good.price.count, expected, `${name}：按原价`);
        assert.equal(good.originalPrice.count, '2850', `${name}：原价仍下发`);
    }
    // 便不便特惠 / 金券货架本来就不打折：cost_count 就是应付价
    const pudding = (await marketOf([card({ shelf_id: 1, cost_item_id: 7002, cost_count: 12, goods_id: 9001 })])).goods[0];
    assert.equal(pudding.price.count, '12');
    assert.equal(pudding.discounted, false);
});