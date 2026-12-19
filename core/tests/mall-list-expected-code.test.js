// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/services/mall.ts
//
// 宠物看护自动每 30 分钟扫描 DOG_FOOD_MALL_SLOTS 的 6 个商城分页，
// 不开放的分页回 code=1031002 商品不可购买，属于设计内的只读探测结果：
// core/src/services/commerce.ts 的 getDogFoodOffers() 已经 catch 并 continue，
// 但底层网关仍会为未登记的错误码打一条 [系统] 协议告警。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function mock(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function harness(rejectWith = null) {
    const calls = [];
    mock('../dist/utils/utils', {
        toNum: value => Number(value) || 0,
        log: () => {},
        sleep: async () => {},
        getSystemDateKey: () => '',
    });
    mock('../dist/utils/network', {
        sendMsgAsync: async (...args) => {
            calls.push(args);
            if (rejectWith) throw rejectWith;
            return { body: Buffer.from('') };
        },
        getUserState: () => ({}),
    });
    const requestType = {
        create: value => value,
        encode: message => ({ finish: () => Buffer.from(JSON.stringify(message)) }),
    };
    mock('../dist/utils/proto', {
        types: {
            GetMallListBySlotTypeRequest: requestType,
            GetMallListBySlotTypeResponse: { decode: () => ({ goods_list: [] }) },
        },
    });
    const id = require.resolve('../dist/services/mall');
    delete require.cache[id];
    return { service: require(id), calls };
}

test('只读商城列表把 1031002 登记为预期错误码', async () => {
    const h = harness();
    await h.service.getMallListBySlotType(6, 0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0][0], 'gamepb.mallpb.MallService');
    assert.equal(h.calls[0][1], 'GetMallListBySlotType');
    assert.deepEqual(h.calls[0][3], { expectedErrorCodes: [1031002] });
});

test('登记预期错误码不改变请求体与错误传播', async () => {
    const h = harness();
    await h.service.getMallListBySlotType(1, 1);
    assert.deepEqual(JSON.parse(h.calls[0][2].toString('utf8')), {
        slot_type: 1,
        is_manual_open: true,
        global_scene_id: 1,
    });

    const error = Object.assign(new Error('商品不可购买'), { code: 1031002 });
    const rejected = harness(error);
    await assert.rejects(rejected.service.getMallListBySlotType(2, 0), e => e === error);
});

test('静态契约：mall.ts 用常量登记 1031002', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/services/mall.ts'), 'utf8');
    assert.ok(/const MALL_GOODS_NOT_PURCHASABLE_CODE[^\n]*1031002/.test(source), '未定义 1031002 常量');
    assert.ok(/expectedErrorCodes:\s*\[MALL_GOODS_NOT_PURCHASABLE_CODE\]/.test(source), '未登记预期错误码');
});
