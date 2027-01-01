// 流水 HTTP 路由级单测：直接调用 account-routes 注册在 express app 上的 handler，
// 用最小 fake req/res 验证参数校验、CSV 头、筛选透传与错误处理；不监听端口、不连真实服务端。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-routes-test-'));
process.env.FARM_DATA_DIR = tmpDir;
const ACCOUNT = 'route-test';
// 操作流水写入读 FARM_ACCOUNT_ID（worker 注入），货币流水用显式 accountId；测试里两者都指向临时账号
process.env.FARM_ACCOUNT_ID = ACCOUNT;

const { mountAccountRoutes } = require('../dist/controllers/admin/account-routes');
const { observeBalance, resetLedgerWritersForTest } = require('../dist/services/currency-ledger');
const { recordBuySeed, recordPlant, recordRanchOperation } = require('../dist/services/operation-ledger');
const { appendEntry } = require('../dist/services/ledger-store');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

/** 注册所有 GET 路由到一张表里，返回 (path) => handler（精确匹配路由模板，含 /export）。 */
function mountRoutes() {
    const routes = new Map();
    const app = {
        get(p, ...handlers) { routes.set(p, handlers[handlers.length - 1]); },
        post() {}, put() {}, delete() {}, patch() {}, use() {},
    };
    const ctx = {
        provider: {
            getAccounts: () => [{ id: ACCOUNT, name: '测试号' }],
            resolveAccountId: (input) => input,
        },
        tokens: new Set(['test-token']),
    };
    mountAccountRoutes(app, ctx);
    return routes;
}

function invoke(handler, { query = {}, headers = {}, params = {} } = {}) {
    const res = {
        statusCode: 200,
        headersSent: false,
        body: null,
        buffer: null,
        setHeader(name, value) { this.headers = { ...(this.headers || {}), [name.toLowerCase()]: value }; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; this.headersSent = true; return this; },
        send(body) { this.buffer = body; this.headersSent = true; return this; },
    };
    const req = { query, headers: { 'x-account-id': ACCOUNT, ...headers }, params, body: {} };
    handler(req, res);
    return res;
}

test('货币流水路由：透传 reason/keyword，返回带 timeZone/today 与经营汇总的 JSON，缺账号 400', () => {
    resetLedgerWritersForTest();
    fs.rmSync(path.join(tmpDir, 'currency-ledger', ACCOUNT), { recursive: true, force: true });
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    observeBalance(ACCOUNT, 'gold', 900, { key: 'ShopService.BuyGoods', label: '商店购买', method: 'ShopService.BuyGoods' }, now + 10);
    observeBalance(ACCOUNT, 'gold', 1900, { key: 'ItemService.Sell', label: '出售', method: 'ItemService.Sell' }, now + 20);
    const routes = mountRoutes();
    const handler = routes.get('/api/currency-ledger');
    assert.ok(handler, '路由已注册');
    const res = invoke(handler, { query: { days: '3', currency: 'gold', reason: 'ItemService.Sell', keyword: '出售', limit: '50' } });
    assert.equal(res.body.ok, true);
    assert.equal(res.body.data.currency, 'gold');
    assert.equal(res.body.data.matched, 1, 'reason+keyword 筛选透传生效');
    assert.equal(res.body.data.entries[0].delta, 1000, '1000→1900 的出售入账 +1000');
    assert.equal(res.body.data.entries.length, 1);
    assert.equal(Object.hasOwn(res.body.data, 'daily'), false, '趋势图已按用户要求移除，接口不再下发 daily');
    assert.equal(res.body.data.summary.gold.operating.income, 1000);
    assert.equal(res.body.data.summary.gold.operating.expense, 100, '买入 −100 为支出');
    assert.equal(typeof res.body.data.timeZone, 'string');
    assert.match(res.body.data.today, /^\d{4}-\d{2}-\d{2}$/);
    // 未带账号头 → 400
    const noAccount = { ...res, body: null };
    const empty = invoke(handler, { headers: { 'x-account-id': '' } });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.body.ok, false);
});

test('货币导出路由：返回 UTF-8 BOM CSV、附件文件名，按当前筛选（跨多页）导出全部明细', () => {
    resetLedgerWritersForTest();
    fs.rmSync(path.join(tmpDir, 'currency-ledger', ACCOUNT), { recursive: true, force: true });
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    const sell = { key: 'ItemService.Sell', label: '出售', method: 'ItemService.Sell' };
    for (let i = 1; i <= 620; i++) observeBalance(ACCOUNT, 'gold', 1000 + i, sell, now + i);
    const routes = mountRoutes();
    const handler = routes.get('/api/currency-ledger/export');
    assert.ok(handler, '导出路由已注册');
    const res = invoke(handler, { query: { days: '1', currency: 'gold' } });
    assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
    assert.match(res.headers['content-disposition'], /^attachment; filename="currency-ledger-route-test-\d+\.csv"$/);
    assert.ok(res.buffer.startsWith('\uFEFF'), '带 BOM');
    const lines = res.buffer.replace(/^\uFEFF/, '').trim().split('\r\n');
    // 分页读满：后端每页最多 500，620 条要两页以上
    assert.equal(lines.length, 620 + 1, '导出全部 620 条，不受单页 500 限制');
    assert.ok(lines[1].includes('出售') && lines[1].endsWith(',经营'));
    // 筛选后导出只剩匹配行
    const filtered = invoke(handler, { query: { days: '1', currency: 'gold', keyword: '不存在的词' } });
    assert.equal(filtered.buffer.replace(/^\uFEFF/, '').trim().split('\r\n').length, 1, '表头 + 0 行');
});

test('农/牧场导出路由：scene 校验、中文动作/明细列；非法 scene 400', () => {
    resetLedgerWritersForTest();
    fs.rmSync(path.join(tmpDir, 'farm-ledger', ACCOUNT), { recursive: true, force: true });
    fs.rmSync(path.join(tmpDir, 'ranch-ledger', ACCOUNT), { recursive: true, force: true });
    const now = Date.now();
    recordBuySeed({ seedId: 20100, seedName: '竹笋', count: 1, totalCost: 1560, unitPrice: 1560 }, now);
    recordPlant({ seedId: 20100, seedName: '竹笋', landCount: 1, landIds: [1] }, now + 1);
    recordRanchOperation({ action: 'sell', label: '出售牧场产物', completed: 2, costs: [{ id: 1060014, name: '龙猫崽', count: 21 }], rewards: [{ id: 1007, name: '金券', count: 55104 }, { id: 1008, name: '松果', count: 189 }] }, now + 2);
    const routes = mountRoutes();
    const handler = routes.get('/api/operation-ledger/export');
    assert.ok(handler, '农/牧场导出路由已注册');
    const farm = invoke(handler, { query: { scene: 'farm', days: '1' } });
    assert.equal(farm.headers['content-type'], 'text/csv; charset=utf-8');
    assert.match(farm.headers['content-disposition'], /^attachment; filename="farm-ledger-route-test-\d+\.csv"$/);
    const farmLines = farm.buffer.replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.equal(farmLines.length, 3);
    assert.ok(farmLines.some(l => l.includes('买种子') && l.includes('竹笋×1@1560')));
    assert.ok(farmLines.some(l => l.includes('种植') && l.includes('竹笋 种下 1 块')));

    const ranch = invoke(handler, { query: { scene: 'ranch', days: '1' } });
    assert.match(ranch.headers['content-disposition'], /^attachment; filename="ranch-ledger-route-test-\d+\.csv"$/);
    const ranchLines = ranch.buffer.replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.equal(ranchLines.length, 2);
    assert.ok(ranchLines[1].includes('出售') && ranchLines[1].includes('消耗 龙猫崽×21') && ranchLines[1].includes('金券×55104'));

    const bad = invoke(handler, { query: { scene: 'unknown', days: '1' } });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.ok, false);
});

test('操作流水读取路由：返回牧场 otherItems，op 筛选透传，不再下发 daily', () => {
    resetLedgerWritersForTest();
    fs.rmSync(path.join(tmpDir, 'ranch-ledger', ACCOUNT), { recursive: true, force: true });
    const now = Date.now();
    recordRanchOperation({ action: 'harvest', label: '牧场收获', completed: 1, costs: [], rewards: [{ id: 7101, name: '鸡蛋', count: 4 }, { id: 1102, name: '牧场经验', count: 40 }] }, now);
    recordRanchOperation({ action: 'sell', label: '出售牧场产物', completed: 1, costs: [{ id: 7101, name: '鸡蛋', count: 4 }], rewards: [{ id: 1007, name: '金券', count: 900 }] }, now + 1);
    const routes = mountRoutes();
    const handler = routes.get('/api/operation-ledger');
    assert.ok(handler, '读取路由已注册');
    const res = invoke(handler, { query: { scene: 'ranch', days: '7', op: '' } });
    assert.equal(res.body.ok, true);
    assert.equal(Object.hasOwn(res.body.data, 'daily'), false, '趋势图已移除，接口不再下发 daily');
    assert.equal(res.body.data.summary.total.exp, 40);
    assert.equal(res.body.data.summary.total.income, 900);
    assert.equal(res.body.data.summary.total.times, 2);
    assert.deepEqual(res.body.data.summary.otherItems.consumed, [{ id: 7101, name: '鸡蛋', count: 4 }]);
    assert.deepEqual(res.body.data.summary.otherItems.gained, [{ id: 7101, name: '鸡蛋', count: 4 }]);
    const filtered = invoke(handler, { query: { scene: 'ranch', days: '7', op: 'sell' } });
    assert.equal(filtered.body.data.entries.length, 1);
    assert.equal(filtered.body.data.dayCounts[Object.keys(filtered.body.data.dayCounts)[0]], 1, '逐日条数跟随 op 筛选');
});

test('餐厅流水路由：货币 scope=restaurant 与经营 scene=restaurant 均可读取并支持导出', () => {
    resetLedgerWritersForTest();
    fs.rmSync(path.join(tmpDir, 'currency-ledger', ACCOUNT), { recursive: true, force: true });
    fs.rmSync(path.join(tmpDir, 'restaurant-ledger', ACCOUNT), { recursive: true, force: true });
    const { observeRestaurantBag, applyRestaurantCurrencyDeltas } = require('../dist/services/currency-ledger');
    const { recordRestaurantOperation } = require('../dist/services/operation-ledger');
    const now = Date.now();
    observeRestaurantBag(ACCOUNT, [{ itemId: 1034, count: 1000 }, { itemId: 1036, count: 10 }]);
    applyRestaurantCurrencyDeltas(ACCOUNT, [{ itemId: 1034, amount: 100 }], [], { key: 'restaurant.restock', label: '餐厅补货', summary: '餐厅补货' }, now);
    recordRestaurantOperation({ action: 'restock', label: '餐厅补货', notice: '槽位1 补货 2 份', completed: 2, costs: [{ id: 1034, name: '美食金币', count: 100 }], rewards: [] }, now);
    const routes = mountRoutes();

    const currency = invoke(routes.get('/api/currency-ledger'), { query: { scope: 'restaurant', days: '1' } });
    assert.equal(currency.body.ok, true);
    assert.equal(currency.body.data.entries.length, 1);
    assert.equal(currency.body.data.entries[0].currency, 'restaurantCoin');
    assert.equal(currency.body.data.summary.restaurantCoin.operating.expense, 100);

    const operation = invoke(routes.get('/api/operation-ledger'), { query: { scene: 'restaurant', days: '1' } });
    assert.equal(operation.body.ok, true);
    assert.equal(operation.body.data.entries.length, 1);
    assert.equal(operation.body.data.entries[0].actionLabel, '补货');
    assert.equal(operation.body.data.summary.currency.name, '美食金币');

    const exported = invoke(routes.get('/api/operation-ledger/export'), { query: { scene: 'restaurant', days: '1' } });
    assert.match(exported.headers['content-disposition'], /^attachment; filename="restaurant-ledger-route-test-\d+\.csv"$/);
    assert.match(exported.buffer, /槽位1 补货 2 份/);
});
