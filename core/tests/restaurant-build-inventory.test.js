const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../dist/services/restaurant/model');

// protobufjs 把 map<int64, ...> 解码成 8 字节小端哈希字符串。
function int64MapKey(value) {
    const buffer = Buffer.alloc(8);
    buffer.writeBigInt64LE(BigInt(value));
    return buffer.toString('latin1');
}

const INFRASTRUCTURE_IDS = [18010001, 18020001, 18030001, 18040001, 18050001, 18060001, 18070001, 18110001];

function fixture() {
    return {
        furnitures: [
            { instance_id: 11, item_id: 18010001, skin: { skin_id: 180100010018 } },
            { instance_id: 12, item_id: 18010001 },
            { instance_id: 21, item_id: 18090003 },
        ],
        furniture_goods: [
            { id: 501, item_id: 18090003, price: 160, limit_count: 3, item_count: 1, bought_num: 1, unlocked: true },
            { id: 502, item_id: 18090015, price: 160, limit_count: 3, item_count: 1, bought_num: 0, unlocked: true },
        ],
        skin_goods: [],
        skin_ids: [180100010018],
        owned_by_furniture_type: { [int64MapKey(1)]: 2, [int64MapKey(9)]: 1 },
        limit_by_furniture_type: { [int64MapKey(1)]: 3, [int64MapKey(9)]: 4 },
    };
}

test('装修仓库按 int64 map 键读取拥有/上限，并按实际未摆放实例计算剩余数量', () => {
    const build = model.mapBuildInventory(fixture(), [{ instanceId: 11, furnitureTypeCode: 1 }]);
    const table = build.items.find(item => item.furnitureCfgId === 18010001);
    assert.ok(table, '桌椅应出现在建造列表');
    assert.equal(table.owned, 2, '拥有数量应读到 int64 map 的值');
    assert.equal(table.limit, 3, '类型上限应读到 int64 map 的值');
    assert.equal(table.ownedCount, 2);
    assert.equal(table.placedCount, 1);
    assert.equal(table.remaining, 1);
    assert.equal(table.name, '桌椅');
    assert.equal(table.score, 56);

    // 回收/撤销摆放后，剩余数量加一
    const recycled = model.mapBuildInventory(fixture(), []);
    assert.equal(recycled.items.find(item => item.furnitureCfgId === 18010001).remaining, 2);

    // 同类型（摆件）的其他商品不能借用落地灯的拥有数
    const lamp = build.items.find(item => item.furnitureCfgId === 18090003);
    const plant = build.items.find(item => item.furnitureCfgId === 18090015);
    assert.equal(lamp.remaining, 1);
    assert.equal(plant.remaining, 0);
    assert.equal(plant.owned, 1);
    assert.equal(plant.ownedCount, 0);
});

test('建造目录补齐未出现在家具商品表中的基础设施，并保留装修评分', () => {
    const reply = fixture();
    reply.furniture_goods = reply.furniture_goods.filter(item => item.item_id !== 18010001);
    const build = model.mapBuildInventory(reply, [{ instanceId: 11, furnitureTypeCode: 1 }]);
    const infrastructure = build.items.filter(item => !item.isSkin && item.category === '基础设施');
    assert.deepEqual(infrastructure.map(item => item.furnitureCfgId).sort((a, b) => a - b), INFRASTRUCTURE_IDS);
    assert.equal(infrastructure.find(item => item.furnitureCfgId === 18010001).name, '桌椅');
    assert.equal(infrastructure.find(item => item.furnitureCfgId === 18020001).name, '灶台');
    assert.ok(infrastructure.every(item => Number.isSafeInteger(item.score) && item.hasIcon), '基础设施应有装修评分与图标');
    assert.equal(build.categories.includes('基础设施'), true);
});

test('固定基础设施没有实例列表时按类型总数与布局占用来兜底', () => {
    const reply = {
        furnitures: [],
        furniture_goods: [],
        skin_goods: [],
        skin_ids: [],
        owned_by_furniture_type: { [int64MapKey(1)]: 1 },
        limit_by_furniture_type: { [int64MapKey(1)]: 2 },
    };
    const placed = model.mapBuildInventory(reply, [{ instanceId: 99, furnitureTypeCode: 1 }]);
    const tablePlaced = placed.items.find(item => item.furnitureCfgId === 18010001);
    assert.equal(tablePlaced.ownedCount, 1);
    assert.equal(tablePlaced.remaining, 0);
    assert.equal(tablePlaced.limit, 2);

    const unplaced = model.mapBuildInventory(reply, []);
    assert.equal(unplaced.items.find(item => item.furnitureCfgId === 18010001).remaining, 1);
});
