const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const protoDir = path.join(__dirname, '../src/proto');

async function loadBagType() {
    const root = new protobuf.Root();
    await root.load([
        path.join(protoDir, 'corepb.proto'),
        path.join(protoDir, 'ranchpb.proto'),
    ], { keepCase: true });
    return root.lookupType('gamepb.ranchpb.GetBagReply');
}

test('牧场背包 ItemRanchProduct 解码闪耀变异色系/成色/档位', async () => {
    const BagReply = await loadBagType();
    const payload = {
        global_scene_id: 2,
        physical_items: [{
            id: 69002,
            count: 1,
            uid: 1234567,
            is_locked: true,
            tab_id: 8,
            item_detail: {
                ranch_product: {
                    src_item_id: 2060002,
                    src_animal_id: 60002,
                    mutations: [{ mutation_type: 2, shine: { series_id: 4, point: 8775, tier: 4 } }],
                },
            },
            show: { sells: [], sell_cond: [] },
        }],
    };
    const decoded = BagReply.decode(BagReply.encode(BagReply.fromObject(payload)).finish());
    const item = decoded.physical_items[0];
    assert.equal(item.is_locked, true);
    const mutation = item.item_detail.ranch_product.mutations[0];
    assert.equal(Number(mutation.mutation_type), 2);
    assert.equal(Number(mutation.shine.series_id), 4);
    assert.equal(Number(mutation.shine.point), 8775);
    assert.equal(Number(mutation.shine.tier), 4);
});

test('背包锁定的闪耀动物补全为白晶·璀璨 成色值 8775', () => {
    const state = require('../dist/services/ranch/state');
    const raw = {
        bag: {
            physical_items: [{
                id: 69002, count: 1, uid: '1234567', is_locked: true, tab_id: 8,
                item_detail: {
                    ranch_product: {
                        src_item_id: 2060002,
                        src_animal_id: 60002,
                        weight_x10: 0, tier: 0, price_rate: 0,
                        mutations: [{ mutation_type: 2, shine: { series_id: 4, point: 8775, tier: 4 } }],
                    },
                },
                show: { sells: [], sell_cond: [] },
            }],
        },
    };
    const [item] = state.inventory(raw);
    assert.equal(item.locked, true);
    assert.deepEqual(item.shine, {
        colorId: 4,
        colorName: '白晶',
        tier: 4,
        tierName: '璀璨',
        score: 8775,
    });
    assert.equal(item.shine.colorName + '·' + item.shine.tierName + ' 成色值 ' + item.shine.score, '白晶·璀璨 成色值 8775');
});

test('非闪耀或没有成色数据时不伪造闪耀信息', () => {
    const state = require('../dist/services/ranch/state');
    const [item] = state.inventory({
        bag: { physical_items: [{
            id: 2060002, count: 1, uid: '2', is_locked: false,
            item_detail: { ranch_product: { mutations: [{ mutation_type: 1 }] } },
            show: { sells: [], sell_cond: [] },
        }] },
    });
    assert.equal(item.shine, null);
});
