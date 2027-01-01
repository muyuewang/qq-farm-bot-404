// 餐厅流水：货币（美食金币/厨神券/时钟）与经营操作（补货/换菜/研发/雇佣/领币等）
// core/src/services/currency-ledger.ts
// core/src/services/operation-ledger.ts
// core/src/services/ledger-export.ts
// core/src/services/restaurant/actions.ts
// core/src/services/restaurant/state.ts
// core/src/controllers/admin/account-routes.ts
// web/src/views/RestaurantLedger.vue
// web/src/views/CurrencyLedger.vue
// web/src/stores/currency-ledger.ts
// web/src/stores/operation-ledger.ts
// web/src/components/ledger/CurrencyLedgerPanel.vue
// web/src/components/ledger/OperationLedgerPanel.vue
// web/src/utils/operation-ledger-view.ts
// web/src/router/menu.ts
// web/tests/restaurant-ledger.test.mjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restaurant-ledger-test-'));
process.env.FARM_DATA_DIR = tmpDir;
process.env.FARM_ACCOUNT_ID = 'restaurant-ledger-test';

const {
    observeRestaurantBag,
    applyRestaurantCurrencyDeltas,
    readLedger,
    resetLedgerWritersForTest,
    ATTRIBUTION_BALANCE_REFRESH,
} = require('../dist/services/currency-ledger');
const {
    recordRestaurantOperation,
    readRestaurantLedger,
    readFarmLedger,
} = require('../dist/services/operation-ledger');
const { operationLedgerCsv } = require('../dist/services/ledger-export');

const ACCOUNT = 'restaurant-ledger-test';

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function reset() {
    resetLedgerWritersForTest();
    for (const ns of ['currency-ledger', 'restaurant-ledger', 'farm-ledger', 'ranch-ledger']) {
        fs.rmSync(path.join(tmpDir, ns, ACCOUNT), { recursive: true, force: true });
    }
}

test('餐厅货币按仓库余额建立基线，并按操作消耗/奖励记账与校准', () => {
    reset();
    const now = Date.now();
    observeRestaurantBag(ACCOUNT, [
        { itemId: 1034, count: 1000 },
        { itemId: 1036, count: 50 },
        { itemId: 1035, count: 10 },
    ]);
    assert.equal(readLedger(ACCOUNT, { scope: 'restaurant', now }).entries.length, 0, '首次观测只建基线');

    applyRestaurantCurrencyDeltas(ACCOUNT, [
        { itemId: 1034, amount: 200 },
    ], [
        { itemId: 1036, amount: 5 },
    ], { key: 'restaurant.restock', label: '餐厅补货', summary: '餐厅补货' }, now + 1);
    const ledger = readLedger(ACCOUNT, { scope: 'restaurant', now: now + 2 });
    assert.equal(ledger.entries.length, 2);
    const coin = ledger.entries.find(entry => entry.currency === 'restaurantCoin');
    assert.equal(coin.delta, -200);
    assert.equal(coin.balanceBefore, 1000);
    assert.equal(coin.balanceAfter, 800);
    assert.equal(coin.reason, '餐厅补货');
    const coupon = ledger.entries.find(entry => entry.currency === 'restaurantCoupon');
    assert.equal(coupon.delta, 5);
    assert.equal(coupon.balanceAfter, 55);
    assert.equal(ledger.summary.restaurantCoin.operating.expense, 200);
    assert.equal(ledger.summary.restaurantCoupon.operating.income, 5);
    assert.equal(readLedger(ACCOUNT, { scope: 'farm', now: now + 2 }).entries.some(entry => entry.currency.startsWith('restaurant')), false, '显式农场范围不混入餐厅货币');
    assert.equal(readLedger(ACCOUNT, { now: now + 2 }).entries.some(entry => entry.currency === 'restaurantCoin'), true, '统一货币流水默认包含餐厅货币');

    // 仓库快照与操作后余额一致时不重复记账；若存在未归因差额则记入未归因校准。
    observeRestaurantBag(ACCOUNT, [
        { itemId: 1034, count: 800 },
        { itemId: 1036, count: 55 },
        { itemId: 1035, count: 10 },
    ], ATTRIBUTION_BALANCE_REFRESH);
    assert.equal(readLedger(ACCOUNT, { scope: 'restaurant', now: now + 3 }).entries.length, 2);
    observeRestaurantBag(ACCOUNT, [
        { itemId: 1034, count: 700 },
        { itemId: 1036, count: 55 },
        { itemId: 1035, count: 10 },
    ], ATTRIBUTION_BALANCE_REFRESH);
    const calibrated = readLedger(ACCOUNT, { scope: 'restaurant', now: now + 4 });
    const adjustment = calibrated.entries.find(entry => entry.balanceAfter === 700);
    assert.equal(adjustment.delta, -100);
    assert.equal(adjustment.reasonKey, 'balance_refresh');
});

test('餐厅经营流水记录动作、消耗与奖励，并按餐厅场景汇总与导出', () => {
    reset();
    const now = Date.now();
    recordRestaurantOperation({
        action: 'restock',
        label: '餐厅补货',
        notice: '槽位1 补货 2 份',
        completed: 2,
        costs: [{ id: 1034, name: '美食金币', count: 200 }],
        rewards: [],
    }, now);
    recordRestaurantOperation({
        action: 'claimWage',
        label: '领取兼职工资',
        notice: '已领取工资 美食金币 ×300',
        completed: 1,
        costs: [],
        rewards: [{ id: 1034, name: '美食金币', count: 300 }],
    }, now + 1);

    const result = readRestaurantLedger(ACCOUNT, { days: 1, now: now + 2 });
    assert.equal(result.entries.length, 2);
    assert.equal(result.summary.currency.name, '美食金币');
    assert.equal(result.summary.total.times, 2);
    assert.equal(result.summary.total.expense, 200);
    assert.equal(result.summary.total.income, 300);
    assert.deepEqual(result.summary.actions.map(action => action.key).sort(), ['claimWage', 'restock']);
    const restock = result.entries.find(entry => entry.action === 'restock');
    assert.equal(restock.actionLabel, '补货');
    assert.equal(restock.notice, '槽位1 补货 2 份');
    assert.equal(readFarmLedger(ACCOUNT, { days: 1, now }).entries.length, 0, '餐厅流水不混入农场流水');

    const csv = operationLedgerCsv({ entries: result.entries }, { type: 'restaurant' });
    assert.match(csv, /美食金币收入/);
    assert.match(csv, /槽位1 补货 2 份/);
    assert.match(csv, /已领取工资 美食金币 ×300/);
});


test('基线建立后的餐厅余额正向增量归因为餐厅收入，不再只是余额刷新', () => {
    reset();
    const now = Date.now();
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1000 }]);
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1926 }]);
    const ledger = readLedger(ACCOUNT, { days: 1, now: now + 1 });
    const entry = ledger.entries[0];
    assert.equal(entry.currency, 'restaurantCoin');
    assert.equal(entry.delta, 926);
    assert.equal(entry.reasonKey, 'restaurant.income');
    assert.equal(entry.reason, '餐厅收入');
    assert.equal(ledger.summary.restaurantCoin.operating.income, 926);
});


test('领奖类动作后的正向余量优先归到领奖动作，不被当作餐厅收入', () => {
    reset();
    const { setRestaurantLedgerHint } = require('../dist/services/currency-ledger');
    const now = Date.now();
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1000 }]);
    setRestaurantLedgerHint(ACCOUNT, { key: 'restaurant.claimTask', label: '领取任务奖励', summary: '领取任务奖励' }, now);
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1500 }]);
    let ledger = readLedger(ACCOUNT, { days: 1, now: now + 1 });
    assert.equal(ledger.entries[0].reasonKey, 'restaurant.claimTask');
    assert.equal(ledger.entries[0].reason, '领取任务奖励');
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1600 }]);
    ledger = readLedger(ACCOUNT, { days: 1, now: now + 2 });
    assert.equal(ledger.entries[0].reasonKey, 'restaurant.income');
    assert.equal(ledger.entries[0].delta, 100);
});
