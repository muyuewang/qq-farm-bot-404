const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

test('闪耀礼包可被识别为可使用道具', () => {
    const state = require('../dist/services/ranch/state');
    const items = state.inventory({
        bag: {
            physical_items: [
                { id: 300001, uid: 37312, count: 7, tab_id: 8, show: { sells: [], sell_cond: [] } },
                { id: 5001, uid: 37313, count: 1, tab_id: 8, show: { sells: [], sell_cond: [] } },
            ],
        },
    });
    assert.equal(items[0].name, '闪耀礼包');
    assert.equal(items[0].canUse, true);
    assert.equal(items[1].canUse, false);
});

test('UseRequest/UseReply 可携带闪耀礼包批次并解析使用奖励', async () => {
    const root = new protobuf.Root();
    await root.load(path.join(__dirname, '../src/proto/itempb.proto'), { keepCase: true });
    const requestType = root.lookupType('gamepb.itempb.UseRequest');
    const replyType = root.lookupType('gamepb.itempb.UseReply');

    const request = requestType.encode(requestType.create({
        item: { id: 300001, uid: 37312, count: 2 },
    })).finish();
    const decodedRequest = requestType.decode(request);
    assert.equal(Number(decodedRequest.item.id), 300001);
    assert.equal(Number(decodedRequest.item.uid), 37312);
    assert.equal(Number(decodedRequest.item.count), 2);

    const reply = replyType.decode(replyType.encode(replyType.create({
        used_items: [{ id: 300001, count: 2 }],
        items: [{ id: 7001, count: 100 }, { id: 1002, count: 10 }],
    })).finish());
    assert.equal(Number(reply.used_items[0].id), 300001);
    assert.equal(Number(reply.used_items[0].count), 2);
    assert.deepEqual(reply.items.map(item => [Number(item.id), Number(item.count)]), [[7001, 100], [1002, 10]]);

    const contract = require('../dist/services/ranch/contract');
    assert.ok(contract.ACTIONS.includes('useItem'));
});