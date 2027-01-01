// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/services/mall.ts
//
// 商城自动买有机肥的点券余额保护：余额来自登录背包与 ItemNotify 的 userState.coupon，
// 不是配置项；报价币种、单价、余额任一未确认都不下单。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function mock(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function harness(options = {}) {
    const {
        coupon = 100,
        price = { id: 1002, count: 42 },
        goodsId = 1002,
        purchaseError = null,
    } = options;
    const calls = [];
    const logs = [];
    const goods = { goods_id: goodsId, price, reward_items: [{ id: 80011 }] };
    mock('../dist/utils/utils', {
        toNum: value => Number(value) || 0,
        log: (tag, message, meta) => logs.push({ tag, message, meta }),
        sleep: async () => {},
        getSystemDateKey: () => '2027-01-01',
    });
    mock('../dist/utils/network', {
        getUserState: () => (coupon === null ? {} : { coupon }),
        sendMsgAsync: async (...args) => {
            calls.push(args);
            if (purchaseError && args[1] === 'Purchase') throw purchaseError;
            return { body: Buffer.from('') };
        },
    });
    const requestType = {
        create: value => value,
        encode: message => ({ finish: () => Buffer.from(JSON.stringify(message)) }),
    };
    mock('../dist/utils/proto', {
        types: {
            GetMallListBySlotTypeRequest: requestType,
            GetMallListBySlotTypeResponse: { decode: () => ({ goods_list: [goods] }) },
            PurchaseRequest: requestType,
            PurchaseResponse: { decode: () => ({ success: true }) },
            MallGoods: { decode: () => goods },
        },
    });
    mock('../dist/utils/ledger-attribution', { buildLedgerAttribution: value => value });
    mock('../dist/config/gameConfig', {
        getItemById: id => ({
            1002: { name: '点券' }, 1004: { name: '钻石' }, 80011: { name: '有机化肥(1小时)' },
        })[id],
    });
    const id = require.resolve('../dist/services/mall');
    delete require.cache[id];
    const service = require(id);
    return {
        service,
        calls,
        logs,
        purchases: () => calls.filter(call => call[1] === 'Purchase'),
        counts: () => calls.filter(call => call[1] === 'Purchase').map(call => JSON.parse(call[2].toString()).count),
        details: () => calls.filter(call => call[1] === 'Purchase').map(call => call[3]?.ledgerAttribution?.detail || ''),
    };
}

test('点券余额买得起几份就买几份，且不超过单轮上限', async () => {
    const h = harness({ coupon: 100 });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 2);
    assert.deepEqual(h.counts(), [2], '100 点券 / 42 单价 = 2 份，买完剩余 16 点券应停止');
    assert.match(h.details()[0], /点券 84/);
    assert.doesNotMatch(h.details()[0], /金币/);
});

test('配置份数与余额共同限制购买量', async () => {
    const h = harness({ coupon: 1000 });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 20), 20);
    assert.deepEqual(h.counts(), [10, 10]);
});

test('点券余额不足一份时不发购买请求', async () => {
    const h = harness({ coupon: 10 });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 0);
    assert.deepEqual(h.purchases(), []);
    assert.ok(h.logs.some(row => /点券余额不足或未确认/.test(row.message)));
    assert.equal(h.service.getFertilizerBuyDailyState().pausedNoGoldToday, true);
});

test('点券余额未确认（登录背包未初始化）时不下单', async () => {
    const h = harness({ coupon: null });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 0);
    assert.deepEqual(h.purchases(), []);
});

test('商品改由非点券币种计价时拒绝自动购买', async () => {
    const h = harness({ price: { id: 1004, count: 80 } });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 0);
    assert.deepEqual(h.purchases(), []);
    assert.ok(h.logs.some(row => /报价币种或单价未确认/.test(row.message)));
});

test('单价读不出来时拒绝自动购买', async () => {
    const h = harness({ price: { id: 1002, count: 0 } });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 0);
    assert.deepEqual(h.purchases(), []);
});

test('服务端报点券不足时降级为 1 份重试并记录当天暂停', async () => {
    const h = harness({ coupon: 100, purchaseError: new Error('点券不足') });
    assert.equal(await h.service.autoBuyFertilizer(true, 'organic', 0), 0);
    assert.deepEqual(h.counts(), [2, 1]);
    assert.equal(h.service.getFertilizerBuyDailyState().pausedNoGoldToday, true);
});

test('无机肥商品仍按点券报价走同一套余额保护', async () => {
    const h = harness({ coupon: 100, goodsId: 1003 });
    assert.equal(await h.service.autoBuyFertilizer(true, 'normal', 0), 2);
    assert.deepEqual(h.counts(), [2]);
});

test('旧有机肥购买入口同样受余额与币种保护', async () => {
    const h = harness({ coupon: 100 });
    assert.equal(await h.service.autoBuyOrganicFertilizer(true), 2);
    const poor = harness({ coupon: 10, price: { id: 1004, count: 80 } });
    assert.equal(await poor.service.autoBuyOrganicFertilizer(true), 0);
    assert.deepEqual(poor.purchases(), []);
});

test('静态契约：买肥余额读 coupon 且报价需确认币种', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/services/mall.ts'), 'utf8');
    assert.doesNotMatch(source, /getUserState\(\)[^)]*\.ticket/);
    assert.match(source, /function currentCouponBalance/);
    assert.match(source, /function fertilizerQuote/);
    assert.match(source, /FERTILIZER_COUPON_ITEM_ID/);
});
