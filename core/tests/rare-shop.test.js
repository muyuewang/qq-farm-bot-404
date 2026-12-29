const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const protobuf = require('protobufjs');

const network = require('../dist/utils/network');
const captured = [];
let forcedInfoReply = null;
let infoReplyQueue = [];
let adMock = null;
let bagItems = [];
const originalSend = network.sendMsgAsync;
network.sendMsgAsync = async (service, method, body, options) => {
    captured.push({ service, method, body: Buffer.from(body), options });
    if (method === 'RefreshShopInfo') {
        if (infoReplyQueue.length) return { body: Buffer.from(infoReplyQueue.shift(), 'hex') };
        if (forcedInfoReply) return { body: Buffer.from(forcedInfoReply, 'hex') };
        return { body: Buffer.alloc(0) };
    }
    if (method === 'RequestAd' && adMock?.requestAd) return adMock.requestAd(body);
    if (method === 'ReportAd' && adMock?.reportAd) return adMock.reportAd(body);
    if (method === 'RequestAd') {
        const { types } = require('../dist/utils/proto');
        return {
            body: Buffer.from(types.RequestAdReply.encode(types.RequestAdReply.create({
                token: 'test-ad-token',
                extra: '',
                ad_unit: 'adunit-test',
            })).finish()),
        };
    }
    if (method === 'ReportAd') {
        const { types } = require('../dist/utils/proto');
        return { body: Buffer.from(types.ReportAdReply.encode(types.ReportAdReply.create({ success: true })).finish()) };
    }
    if (method === 'Bag') {
        const { types } = require('../dist/utils/proto');
        return {
            body: Buffer.from(types.BagReply.encode(types.BagReply.create({
                item_bag: { items: bagItems },
            })).finish()),
            meta: { error_code: 0 },
        };
    }
    if (method === 'RefreshShopBuy') {
        const { types } = require('../dist/utils/proto');
        const req = types.RefreshShopBuyRequest.decode(body);
        const index = Number(req.index);
        const count = Number(req.count);
        // 与 REFRESH_INFO_REPLY_HEX_2234 对应的四种货架商品。
        const slots = {
            1: { itemId: 21353, priceId: 1001, price: 40000, remaining: 3, limit: 3 },
            2: { itemId: 20129, priceId: 1001, price: 20000, remaining: 7, limit: 7 },
            3: { itemId: 20264, priceId: 1001, price: 20000, remaining: 7, limit: 7 },
            4: { itemId: 20121, priceId: 1001, price: 12500, remaining: 7, limit: 7 },
        };
        const slot = slots[index] || slots[1];
        return {
            body: Buffer.from(types.RefreshShopBuyReply.encode(types.RefreshShopBuyReply.create({
                goods: {
                    index,
                    item_id: slot.itemId,
                    item_count: slot.remaining,
                    bought_count: slot.limit,
                    price_id: slot.priceId,
                    price: slot.price,
                },
                get_item: { id: slot.itemId, count },
                cost_item: { id: slot.priceId, count: slot.price * count },
                rotation: { next_refresh_time: 1796572800 },
            })).finish()),
            meta: { error_code: 0 },
        };
    }
    return { body: Buffer.alloc(0) };
};

const { loadProto, types } = require('../dist/utils/proto');
const rareShop = require('../dist/services/rare-shop');
const rareAuto = require('../dist/services/rare-shop-auto');
const gameConfig = require('../dist/config/gameConfig');

// 2026-12-04 抓包的 RefreshShopInfoReply 请求体（解密后），用于验证协议字段编号。
const REFRESH_INFO_REPLY_HEX = '08011211080110d09e01180420e90728c0b8023804'
    + '1210080210909d01180a20e90728d461380a'
    + '1213080310b0a001180920e90728904e3809420135'
    + '1214080410cbe201180120ec07280c38014203372e35'
    + '1a04080118011a0b08021801220508ec07101e'
    + '220620808dd6d806280130924e';

// 2026-12-04 22:34 抓包：紫薇 3 颗 40000/颗、勿忘我 7 颗 20000/颗、帝王血 7 颗 20000/颗、蔷薇 7 颗 12500/颗。
const REFRESH_INFO_REPLY_HEX_2234 = '08021211080110e9a601180320e90728c0b8023803'
    + '1211080210a19d01180720e90728a09c013807'
    + '1211080310a89e01180720e90728a09c013807'
    + '1210080410999d01180720e90728d4613807'
    + '1a060801100118011a0b08021801220508ec07101e'
    + '220620808dd6d80630924e';

async function loadProtoRoot() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/shoppb.proto'),
        path.join(__dirname, '../src/proto/iaapb.proto'),
    ], { keepCase: true });
    return root;
}

test('稀有商店协议与抓包字节一致', async () => {
    const root = await loadProtoRoot();
    const infoReq = root.lookupType('gamepb.shoppb.RefreshShopInfoRequest');
    assert.equal(Buffer.from(infoReq.encode(infoReq.create({ shop_id: 8 })).finish()).toString('hex'), '0808');
    const buyReq = root.lookupType('gamepb.shoppb.RefreshShopBuyRequest');
    assert.equal(Buffer.from(buyReq.encode(buyReq.create({ shop_id: 8, source: 1, index: 1, count: 4 })).finish()).toString('hex'), '0808100118012004');

    const infoReply = root.lookupType('gamepb.shoppb.RefreshShopInfoReply');
    const decoded = infoReply.decode(Buffer.from(REFRESH_INFO_REPLY_HEX, 'hex'));
    assert.equal(decoded.goods_list.length, 4);
    assert.equal(Number(decoded.goods_list[0].item_id), 20304);
    assert.equal(Number(decoded.goods_list[0].price), 40000);
    assert.equal(Number(decoded.goods_list[3].price_id), 1004);
    assert.equal(decoded.goods_list[3].discount, '7.5');
    assert.equal(Number(decoded.ad_unit_id), 10002);
    assert.equal(Number(decoded.rotation.next_refresh_time), 1796572800);
    // item_count=剩余可买颗数，bought_count=限购总颗数；每次购买固定 1 颗。
    const shop = rareShop.decodeShop(decoded);
    assert.equal(shop.goods[0].remaining, 4);
    assert.equal(shop.goods[0].totalLimit, 4);
    assert.equal(shop.goods[3].remaining, 1);
});

test('22:34 抓包：剩余颗数、单价与整格总价对齐游戏内显示', async () => {
    const root = await loadProtoRoot();
    const infoReply = root.lookupType('gamepb.shoppb.RefreshShopInfoReply');
    const shop = rareShop.decodeShop(infoReply.decode(Buffer.from(REFRESH_INFO_REPLY_HEX_2234, 'hex')));
    assert.deepEqual(shop.goods.map((item) => [item.index, item.itemId, item.remaining, item.totalLimit, item.price]), [
        [1, 21353, 3, 3, 40000],
        [2, 20129, 7, 7, 20000],
        [3, 20264, 7, 7, 20000],
        [4, 20121, 7, 7, 12500],
    ]);
    // 游戏卡面：紫薇 12万 = 40000×3，勿忘我 14万 = 20000×7，蔷薇 8.7万 = 12500×7。
    assert.deepEqual(shop.goods.map((item) => item.price * item.remaining), [120000, 140000, 140000, 87500]);
    // 购买请求 count 就是颗数：3 颗 → 3×40000=120000（与抓包 cost_item 一致）。
    assert.equal(shop.goods[0].price * 3, 120000);
});

test('稀有商店购买带显式流水归因：自动化前缀、商品名、数量总价与动作+商品分组', async () => {
    await loadProto();
    const { runWithLedgerSource } = require('../dist/utils/request-context');
    const commerce = require('../dist/services/commerce');
    captured.length = 0;
    forcedInfoReply = REFRESH_INFO_REPLY_HEX_2234;
    bagItems = [{ id: 1001, count: 9999999 }, { id: 1004, count: 1000 }];
    try {
        await runWithLedgerSource('稀有商店自动', () => commerce.purchaseRareShop(1, 3));
        const autoBuy = captured.find(item => item.method === 'RefreshShopBuy');
        assert.deepEqual(autoBuy.options.ledgerAttribution, {
            key: 'rare_shop.auto.buy:21353',
            label: '稀有商店自动 已购买「紫薇种子」×3（金币 120000）',
            summary: '稀有商店自动 购买「紫薇种子」',
            method: 'ShopService.RefreshShopBuy',
            direction: 'out',
        });

        captured.length = 0;
        await commerce.purchaseRareShop(2, 1);
        const manualBuy = captured.find(item => item.method === 'RefreshShopBuy');
        assert.deepEqual(manualBuy.options.ledgerAttribution, {
            key: 'rare_shop.manual.buy:20129',
            label: '稀有商店 已购买「勿忘我种子」×1（金币 20000）',
            summary: '稀有商店 购买「勿忘我种子」',
            method: 'ShopService.RefreshShopBuy',
            direction: 'out',
        });
    } finally {
        forcedInfoReply = null;
        bagItems = [];
    }
});

test('稀有购买数量不得超过剩余颗数', async () => {
    await loadProto();
    captured.length = 0;
    forcedInfoReply = REFRESH_INFO_REPLY_HEX;
    try {
        await assert.rejects(() => rareShop.buySlot(1, 5), /仅剩 4 颗/);
        assert.ok(!captured.some(item => item.method === 'RefreshShopBuy'), '数量校验失败时不应下单');
    } finally {
        forcedInfoReply = null;
    }
});

test('已售罄的货架不再下单', async () => {
    await loadProto();
    captured.length = 0;
    forcedInfoReply = REFRESH_INFO_REPLY_HEX_2234.replace('10e9a601180320e90728c0b8023803', '10e9a601180020e90728c0b8023803');
    try {
        await assert.rejects(() => rareShop.buySlot(1, 1), /已售罄/);
        assert.ok(!captured.some(item => item.method === 'RefreshShopBuy'), '售罄时不应下单');
    } finally {
        forcedInfoReply = null;
    }
});

test('稀有商店看广告 refreshWithAd：scene=1 请求 → 上报 → 等换架推送后返回新货架', async () => {
    await loadProto();
    captured.length = 0;
    const infoReply = Buffer.from(REFRESH_INFO_REPLY_HEX, 'hex');
    const refreshed = Buffer.from('0802' + REFRESH_INFO_REPLY_HEX.slice(4), 'hex');
    infoReplyQueue = [infoReply, infoReply, refreshed];
    const root = await loadProtoRoot();
    const requestAdReply = root.lookupType('gamepb.iaapb.RequestAdReply');
    const reportAdReply = root.lookupType('gamepb.iaapb.ReportAdReply');
    adMock = {
        requestAd: async () => ({
            body: Buffer.from(requestAdReply.encode(requestAdReply.create({
                token: 'ad-token', extra: 'e', ad_unit: 'u',
            })).finish()),
        }),
        reportAd: async () => ({
            body: Buffer.from(reportAdReply.encode(reportAdReply.create({ success: true })).finish()),
        }),
    };
    try {
        const result = await rareShop.refreshWithAd({ timeoutMs: 300, pollIntervalMs: 10 });
        assert.equal(result.status, 2);
        const methods = captured.map(item => item.method);
        assert.deepEqual(methods.slice(0, 4), ['RefreshShopInfo', 'RequestAd', 'ReportAd', 'RefreshShopInfo']);
        const req = root.lookupType('gamepb.iaapb.RequestAdRequest').decode(captured.find(item => item.method === 'RequestAd').body);
        assert.equal(Number(req.ad_unit_id), 10002);
        assert.equal(Number(req.scene), 1, '广告刷新场景必须上报 scene=1');
        const rep = root.lookupType('gamepb.iaapb.ReportAdRequest').decode(captured.find(item => item.method === 'ReportAd').body);
        assert.equal(rep.token, 'ad-token');
        assert.equal(Number(rep.result || 0), 0);
    } finally {
        adMock = null;
        infoReplyQueue = [];
    }
});

test('稀有商店看广告 1004019 映射为本周期次数已用完', async () => {
    await loadProto();
    captured.length = 0;
    infoReplyQueue = [Buffer.from(REFRESH_INFO_REPLY_HEX, 'hex')];
    adMock = {
        requestAd: async () => {
            throw Object.assign(new Error('period used'), { code: 1004019 });
        },
    };
    try {
        await assert.rejects(() => rareShop.refreshWithAd({ timeoutMs: 100, pollIntervalMs: 10 }), error => {
            assert.equal(error.code, 'RARE_SHOP_AD_PERIOD_USED');
            assert.match(error.message, /本周期看广告刷新次数已用完/);
            return true;
        });
        assert.ok(captured.some(item => item.method === 'RequestAd'));
        assert.ok(!captured.some(item => item.method === 'ReportAd'));
    } finally {
        adMock = null;
        infoReplyQueue = [];
    }
});

test('本周期次数已用完不再重试，自动购买照常执行；新轮次重新允许刷新', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { getSystemDateKey } = require('../dist/utils/utils');
    const filePath = path.join(os.tmpdir(), `rare-shop-ad-period-used-${process.pid}-${Date.now()}.json`);
    const dateKey = getSystemDateKey();
    fs.rmSync(filePath, { force: true });
    const nextRefreshTime = 1797604800;
    const shop = {
        nextRefreshTime,
        goods: [
            { index: 1, remaining: 2, totalLimit: 2, reward: { id: 21353, name: '紫薇种子' }, price: { id: 1001, name: '金币', count: 100, balance: 1000 }, available: true, affordable: true },
        ],
    };
    const refreshError = Object.assign(new Error('period used'), { code: 'RARE_SHOP_AD_PERIOD_USED' });
    let refreshCalls = 0;
    const buyCalls = [];
    const common = {
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        refresh: async () => {
            refreshCalls++;
            throw refreshError;
        },
        buy: async (index, count) => {
            buyCalls.push([index, count]);
            return { purchase: { reward: { name: '种子', count } } };
        },
    };

    const first = await rareAuto.checkRareShopTick(common);
    assert.equal(first.refreshed, false);
    assert.deepEqual(buyCalls, [[1, 2]], '次数用完不影响自动购买');

    const second = await rareAuto.checkRareShopTick(common);
    assert.equal(second.refreshed, false);
    assert.equal(refreshCalls, 1, '本周期只尝试一次');
    assert.deepEqual(buyCalls, [[1, 2]], '已购买的货架不重复买');

    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(saved.test.refreshed, true, '已用完状态应落盘，防止轮询反复重试');
    assert.equal(saved.test.cycleKey, `next:${nextRefreshTime}`);

    const nextCycleShop = { ...shop, nextRefreshTime: nextRefreshTime + 3 * 24 * 3600 };
    const third = await rareAuto.checkRareShopTick({
        ...common,
        getShop: async () => nextCycleShop,
        refresh: async () => ({ ...nextCycleShop, status: 2 }),
    });
    assert.equal(third.refreshed, true, '新轮次应重新允许刷新');
    fs.rmSync(filePath, { force: true });
});

test('每日一次：同日已刷新不再刷新，买过的货架不重复买', () => {
    const auto = {
        rare_shop_auto_refresh: true,
        rare_shop_allow_gold: true,
    };
    const shop = {
        goods: [
            { index: 1, reward: { id: 20304, count: 4 }, price: { id: 1001, count: 40000 }, available: true, affordable: true },
            { index: 2, reward: { id: 29003, count: 1 }, price: { id: 1004, count: 12 }, available: true, affordable: true },
        ],
    };
    const dateKey = '2026-12-04';
    const first = rareAuto.decideRareShopTick(shop, auto, rareAuto.emptyState(), dateKey);
    assert.equal(first.shouldRefresh, true);
    assert.deepEqual(first.buyCandidates.map(item => item.index), [1], '默认不花钻石');

    const state = rareAuto.normalizeState({
        date: dateKey,
        refreshed: true,
        bought: [rareAuto.slotKey(shop.goods[0])],
    }, dateKey);
    const second = rareAuto.decideRareShopTick(shop, auto, state, dateKey);
    assert.equal(second.shouldRefresh, false, '同日只允许刷新一次');
    assert.equal(second.buyCandidates.length, 0, '已购买的货架不再重复买');

    const disabled = rareAuto.decideRareShopTick(shop, { ...auto, rare_shop_auto_refresh: false }, rareAuto.emptyState(), dateKey);
    assert.equal(disabled.skipped, 'disabled');
    assert.equal(disabled.shouldRefresh, false);
});

test('自动购买只允许金币，旧配置残留的钻石开关不再生效', () => {
    const auto = {
        rare_shop_auto_refresh: true,
        rare_shop_allow_gold: true,
        rare_shop_allow_diamond: true,
    };
    const shop = {
        goods: [
            { index: 1, reward: { id: 20304, count: 4 }, price: { id: 1004, count: 12 }, available: true, affordable: true },
        ],
    };
    assert.equal(rareAuto.isCurrencyAllowed(rareAuto.GOLD_ITEM_ID, auto), true);
    assert.equal(rareAuto.isCurrencyAllowed(1004, auto), false);
    assert.equal(rareAuto.isCurrencyAllowed(1004, { rare_shop_allow_diamond: true }), false);
    const decision = rareAuto.decideRareShopTick(shop, auto, rareAuto.emptyState(), '2026-12-20');
    assert.deepEqual(decision.buyCandidates, []);
});

test('超变图鉴种子映射覆盖单变异与组合变异', () => {
    assert.deepEqual(gameConfig.getMutantIllustratedFruitIdsBySeedId(21353), [1041353]);
    assert.deepEqual(gameConfig.getMutantIllustratedFruitIdsBySeedId(20304), [49001, 1040304, 1049001]);
    assert.deepEqual(gameConfig.getMutantIllustratedFruitIdsBySeedId(29003), [204006, 204007, 1049003]);
    assert.deepEqual(gameConfig.getMutantIllustratedFruitIdsBySeedId(999999), []);
});

test('只购买未解锁超变图鉴的作物：单变异、多条目与未知映射', () => {
    const shop = {
        goods: [
            { index: 1, reward: { id: 21353, name: '紫薇种子' }, price: { id: 1001, count: 40000, balance: 100000 }, remaining: 1, available: true, affordable: true },
            { index: 2, reward: { id: 20129, name: '勿忘我种子' }, price: { id: 1001, count: 20000, balance: 100000 }, remaining: 1, available: true, affordable: true },
            { index: 3, reward: { id: 20304, name: '黄金果种子' }, price: { id: 1001, count: 40000, balance: 100000 }, remaining: 1, available: true, affordable: true },
            { index: 4, reward: { id: 999999, name: '未知种子' }, price: { id: 1001, count: 1, balance: 100000 }, remaining: 1, available: true, affordable: true },
        ],
    };
    const auto = { rare_shop_auto_refresh: true, rare_shop_allow_gold: true, rare_shop_only_locked_mutant_illustrated: true };
    const statuses = new Map([
        [1041353, false],
        [1040129, true],
        [1040304, true],
        [49001, true],
        [1049001, false],
    ]);
    const decision = rareAuto.decideRareShopTick(shop, auto, rareAuto.emptyState(), '2026-12-21', { mutantIllustratedStatuses: statuses });
    assert.deepEqual(decision.buyCandidates.map((slot) => slot.index), [1, 3], '紫薇未解锁可买；黄金果还有组合条目未解锁可买；已全解锁或无法映射的跳过');

    const allUnlocked = new Map([...statuses.keys()].map((fruitId) => [fruitId, true]));
    const none = rareAuto.decideRareShopTick(shop, auto, rareAuto.emptyState(), '2026-12-21', { mutantIllustratedStatuses: allUnlocked });
    assert.deepEqual(none.buyCandidates, [], '全部超变图鉴已解锁时不买');
    assert.equal(rareAuto.hasLockedMutantIllustrated(21353, new Map()), false, '图鉴条目缺失时不能当作未解锁');
    assert.equal(rareAuto.hasLockedMutantIllustrated(999999, new Map([[1041353, false]])), false, '无映射种子不参与购买');
});

test('只购买未解锁超变图鉴：先筛当前货架，刷新后复用同次状态筛新货架', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const filePath = path.join(os.tmpdir(), `rare-shop-mutant-filter-${process.pid}-${Date.now()}.json`);
    const nextRefreshTime = 1797604800;
    const currentShop = {
        nextRefreshTime,
        goods: [
            { index: 1, remaining: 1, totalLimit: 1, reward: { id: 21353, name: '紫薇种子', count: 1 }, price: { id: 1001, name: '金币', count: 40000, balance: 100000 }, available: true, affordable: true },
            { index: 2, remaining: 1, totalLimit: 1, reward: { id: 20129, name: '勿忘我种子', count: 1 }, price: { id: 1001, name: '金币', count: 20000, balance: 100000 }, available: true, affordable: true },
        ],
    };
    const newShop = {
        nextRefreshTime: nextRefreshTime + 3600,
        goods: [
            { index: 1, remaining: 1, totalLimit: 1, reward: { id: 20129, name: '勿忘我种子', count: 1 }, price: { id: 1001, name: '金币', count: 20000, balance: 100000 }, available: true, affordable: true },
            { index: 2, remaining: 1, totalLimit: 1, reward: { id: 20304, name: '黄金果种子', count: 1 }, price: { id: 1001, name: '金币', count: 40000, balance: 100000 }, available: true, affordable: true },
        ],
    };
    const statuses = new Map([[1041353, false], [1040129, true], [1040304, true], [49001, true], [1049001, false]]);
    let statusCalls = 0;
    let refreshCalls = 0;
    const buyCalls = [];
    const result = await rareAuto.checkRareShopTick({
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true, rare_shop_only_locked_mutant_illustrated: true },
        accountId: 'test',
        filePath,
        getShop: async () => currentShop,
        getMutantIllustratedStatuses: async () => { statusCalls++; return statuses; },
        refresh: async () => { refreshCalls++; return newShop; },
        buy: async (index, count) => {
            buyCalls.push([index, count]);
            return { purchase: { reward: { name: '种子', count } } };
        },
    });
    fs.rmSync(filePath, { force: true });
    assert.equal(statusCalls, 1, '同一轮刷新前后复用一次图鉴状态读取');
    assert.equal(refreshCalls, 1);
    assert.deepEqual(buyCalls, [[1, 1], [2, 1]], '当前货架只买未解锁的紫薇，新货架只买仍有未解锁条目的黄金果');
    assert.equal(result.refreshed, true);
    assert.equal(result.bought.length, 2);
});

test('只购买未解锁超变图鉴：状态读取失败或为空时本轮不买也不刷新', async () => {
    const os = require('node:os');
    const filePath = path.join(os.tmpdir(), `rare-shop-mutant-filter-error-${process.pid}-${Date.now()}.json`);
    const shop = {
        nextRefreshTime: 1797604800,
        goods: [
            { index: 1, remaining: 1, totalLimit: 1, reward: { id: 21353, name: '紫薇种子', count: 1 }, price: { id: 1001, name: '金币', count: 40000, balance: 100000 }, available: true, affordable: true },
        ],
    };
    let buys = 0;
    let refreshes = 0;
    const common = {
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true, rare_shop_only_locked_mutant_illustrated: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        refresh: async () => { refreshes++; return shop; },
        buy: async () => { buys++; return { purchase: { reward: { name: '种子', count: 1 } } }; },
    };
    const failed = await rareAuto.checkRareShopTick({
        ...common,
        getMutantIllustratedStatuses: async () => { throw new Error('offline'); },
    });
    assert.equal(failed.skipped, 'error');
    assert.equal(buys, 0);
    assert.equal(refreshes, 0);

    const empty = await rareAuto.checkRareShopTick({
        ...common,
        getMutantIllustratedStatuses: async () => new Map(),
    });
    assert.equal(empty.skipped, 'error');
    assert.equal(buys, 0);
    assert.equal(refreshes, 0);
});

test('关闭超变图鉴筛选时不读取图鉴状态', async () => {
    const os = require('node:os');
    const filePath = path.join(os.tmpdir(), `rare-shop-mutant-filter-off-${process.pid}-${Date.now()}.json`);
    let statusCalls = 0;
    const shop = { goods: [{ index: 1, remaining: 1, reward: { id: 20129, name: '勿忘我种子' }, price: { id: 1001, count: 20000, balance: 100000 }, available: true, affordable: true }] };
    const result = await rareAuto.checkRareShopTick({
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        getMutantIllustratedStatuses: async () => { statusCalls++; return new Map([[1040129, true]]); },
        refresh: async () => shop,
        buy: async (index, count) => ({ purchase: { reward: { name: '种子', count } } }),
    });
    require('node:fs').rmSync(filePath, { force: true });
    assert.equal(statusCalls, 0);
    assert.equal(result.bought.length, 2, '关闭筛选时保持原有先买、刷新后再买的流程');
});

test('每日自动化：按剩余颗数买整格，余额不足时按余额压数量', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { getSystemDateKey } = require('../dist/utils/utils');
    const filePath = path.join(os.tmpdir(), `rare-shop-auto-${process.pid}-${Date.now()}.json`);
    const dateKey = getSystemDateKey();
    fs.writeFileSync(filePath, JSON.stringify({
        test: { date: dateKey, refreshed: true, refreshedAt: Date.now(), bought: [] },
    }));

    const shop = {
        goods: [
            { index: 1, remaining: 3, totalLimit: 3, reward: { id: 21353, name: '紫薇种子', count: 1 }, price: { id: 1001, name: '金币', count: 40000, balance: 1000000 }, available: true, affordable: true },
            { index: 2, remaining: 7, totalLimit: 7, reward: { id: 20129, name: '勿忘我种子', count: 1 }, price: { id: 1001, name: '金币', count: 20000, balance: 60000 }, available: true, affordable: true },
        ],
    };
    const calls = [];
    const result = await rareAuto.checkRareShopTick({
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        buy: async (index, count) => {
            calls.push([index, count]);
            return { purchase: { reward: { name: '种子', count } } };
        },
    });
    fs.rmSync(filePath, { force: true });

    assert.deepEqual(calls, [[1, 3], [2, 3]], '每格买剩余颗数，余额只够 3 颗时买 3 颗');
    assert.equal(result.bought.length, 2);
});

test('稀有商店看广告 1044006 映射为广告未完成', async () => {
    await loadProto();
    captured.length = 0;
    infoReplyQueue = [Buffer.from(REFRESH_INFO_REPLY_HEX, 'hex')];
    adMock = {
        reportAd: async () => {
            throw Object.assign(new Error('ad not completed'), { code: 1044006 });
        },
    };
    try {
        await assert.rejects(() => rareShop.refreshWithAd({ timeoutMs: 100, pollIntervalMs: 10 }), error => {
            assert.equal(error.code, 'RARE_SHOP_AD_NOT_COMPLETED');
            assert.match(error.message, /广告未观看完成/);
            return true;
        });
        assert.ok(captured.some(item => item.method === 'RequestAd'));
        assert.ok(captured.some(item => item.method === 'ReportAd'));
    } finally {
        adMock = null;
        infoReplyQueue = [];
    }
});

test('广告未完成与次数用完同样终止本轮次重试，自动购买不受影响', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { getSystemDateKey } = require('../dist/utils/utils');
    const filePath = path.join(os.tmpdir(), `rare-shop-ad-not-completed-${process.pid}-${Date.now()}.json`);
    const dateKey = getSystemDateKey();
    fs.rmSync(filePath, { force: true });
    const nextRefreshTime = 1797604800;
    const shop = {
        nextRefreshTime,
        goods: [
            { index: 1, remaining: 1, totalLimit: 1, reward: { id: 21353, name: '紫薇种子' }, price: { id: 1001, name: '金币', count: 100, balance: 1000 }, available: true, affordable: true },
        ],
    };
    let refreshCalls = 0;
    const buyCalls = [];
    const common = {
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        refresh: async () => {
            refreshCalls++;
            throw Object.assign(new Error('ad not completed'), { code: 'RARE_SHOP_AD_NOT_COMPLETED' });
        },
        buy: async (index, count) => {
            buyCalls.push([index, count]);
            return { purchase: { reward: { name: '种子', count } } };
        },
    };

    const first = await rareAuto.checkRareShopTick(common);
    assert.equal(first.refreshed, false);
    assert.deepEqual(buyCalls, [[1, 1]], '广告未完成不影响当前货架自动购买');

    const second = await rareAuto.checkRareShopTick(common);
    assert.equal(second.refreshed, false);
    assert.equal(refreshCalls, 1, '本轮次广告未完成后不再重试');
    assert.equal(rareAuto.decideRareShopTick(shop, common.automation, rareAuto.normalizeState(JSON.parse(fs.readFileSync(filePath, 'utf8')).test, dateKey, `next:${nextRefreshTime}`), dateKey).shouldRefresh, false);
    fs.rmSync(filePath, { force: true });
});

test('未知广告刷新错误按退避重试，连续 3 次后停止本轮次尝试', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const filePath = path.join(os.tmpdir(), `rare-shop-ad-backoff-${process.pid}-${Date.now()}.json`);
    fs.rmSync(filePath, { force: true });
    const nextRefreshTime = 1797604800;
    const shop = { nextRefreshTime, goods: [] };
    const baseNow = 1800000000000;
    let refreshCalls = 0;
    const common = {
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        accountId: 'test',
        filePath,
        getShop: async () => shop,
        refresh: async () => {
            refreshCalls++;
            throw new Error('network timeout');
        },
        buy: async () => ({ purchase: {} }),
    };
    const saved = () => JSON.parse(fs.readFileSync(filePath, 'utf8')).test;

    await rareAuto.checkRareShopTick({ ...common, nowMs: baseNow });
    assert.equal(refreshCalls, 1);
    assert.equal(saved().refreshFailures, 1);
    assert.equal(saved().nextRefreshAt, baseNow + 60 * 60 * 1000);

    // 退避期内即使定时器触发也不发起请求
    await rareAuto.checkRareShopTick({ ...common, nowMs: baseNow + 30 * 60 * 1000 });
    assert.equal(refreshCalls, 1);

    const secondNow = baseNow + 60 * 60 * 1000;
    await rareAuto.checkRareShopTick({ ...common, nowMs: secondNow });
    assert.equal(refreshCalls, 2);
    assert.equal(saved().refreshFailures, 2);
    assert.equal(saved().nextRefreshAt, secondNow + 4 * 60 * 60 * 1000);

    const thirdNow = secondNow + 4 * 60 * 60 * 1000;
    await rareAuto.checkRareShopTick({ ...common, nowMs: thirdNow });
    assert.equal(refreshCalls, 3);
    assert.equal(saved().refreshFailures, 3);
    assert.equal(saved().nextRefreshAt, 0);

    // 连续 3 次失败后本轮次停止尝试
    await rareAuto.checkRareShopTick({ ...common, nowMs: thirdNow + 24 * 60 * 60 * 1000 });
    assert.equal(refreshCalls, 3);
    fs.rmSync(filePath, { force: true });
});
test('稀有商店从协议到路由、worker 与前端设置完整接线', () => {
    const fs = require('node:fs');
    const ROOT = path.resolve(__dirname, '..', '..');
    const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const sources = [
        'core/src/proto/shoppb.proto',
        'core/src/proto/iaapb.proto',
        'core/src/utils/proto.ts',
        'core/src/services/rare-shop.ts',
        'core/src/services/rare-shop-auto.ts',
        'core/src/services/illustrated.ts',
        'core/src/services/commerce.ts',
        'core/src/controllers/admin/commerce-routes.ts',
        'core/src/runtime/data-provider.ts',
        'core/src/core/worker-api.ts',
        'core/src/core/worker.ts',
        'core/src/config/account-config-rules.ts',
        'core/src/types/config.ts',
        'docs/rare-shop-auto-purchase.md',
    ];
    for (const relative of sources)
        assert.ok(fs.existsSync(path.join(ROOT, relative)), `缺少 ${relative}`);

    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.get\('\/api\/rare-shop'/);
    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.post\('\/api\/rare-shop\/refresh'/);
    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.post\('\/api\/rare-shop\/purchase'/);
    assert.match(read('core/src/core/worker-api.ts'), /case 'refreshRareShop'[\s\S]*?commerce'\)\.refreshRareShop\(\)/);
    assert.match(read('core/src/core/worker.ts'), /startRareShopTimer\(\)/);
    assert.match(read('core/src/core/worker.ts'), /rareShopConfigChanged\(prevAuto, nextAuto\)/);
    assert.match(read('core/src/services/illustrated.ts'), /getMutantIllustratedStatuses/);
    assert.match(read('docs/rare-shop-auto-purchase.md'), /rare_shop_only_locked_mutant_illustrated/);
    assert.match(read('core/src/config/account-config-rules.ts'), /rare_shop_auto_refresh: false/);
    assert.match(read('core/src/config/account-config-rules.ts'), /rare_shop_only_locked_mutant_illustrated: false/);
    assert.match(read('core/src/types/config.ts'), /rare_shop_allow_gold: boolean/);
    assert.match(read('core/src/types/config.ts'), /rare_shop_only_locked_mutant_illustrated: boolean/);
    assert.doesNotMatch(read('core/src/types/config.ts'), /rare_shop_allow_diamond/);
});

test('稀有商店返回 1004015 刷新商店未开放时按 not_open 静默跳过', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const rareAuto = require('../dist/services/rare-shop-auto');
    const filePath = path.join(os.tmpdir(), `rare-shop-not-open-${Date.now()}.json`);
    const err = Object.assign(new Error('gamepb.shoppb.ShopService.RefreshShopInfo 错误: code=1004015 刷新商店未开放'), { code: 1004015 });
    const result = await rareAuto.checkRareShopTick({
        filePath,
        accountId: 'acc-not-open',
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true },
        getShop: async () => { throw err; },
    });
    assert.equal(result.skipped, 'not_open');
    assert.deepEqual(result.bought, []);
    fs.rmSync(filePath, { force: true });
});
