const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const protobuf = require('protobufjs');

const network = require('../dist/utils/network');
const captured = [];
let forcedInfoReply = null;
const originalSend = network.sendMsgAsync;
network.sendMsgAsync = async (service, method, body) => {
    captured.push({ service, method, body: Buffer.from(body) });
    if (method === 'RefreshShopInfo' && forcedInfoReply) return { body: Buffer.from(forcedInfoReply, 'hex') };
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
    return { body: Buffer.alloc(0) };
};

const { loadProto, types } = require('../dist/utils/proto');
const rareShop = require('../dist/services/rare-shop');
const rareAuto = require('../dist/services/rare-shop-auto');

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

test('看广告刷新不可用：直接快速失败并给出友好提示，不发任何协议请求', async () => {
    await loadProto();
    captured.length = 0;
    const startedAt = Date.now();
    await assert.rejects(() => rareShop.refreshWithAd(), (error) => {
        assert.equal(error.code, 'RARE_SHOP_AD_UNAVAILABLE');
        const message = String(error?.message || '');
        assert.match(message, /暂不可用/);
        assert.match(message, /真实播放的广告回执/);
        assert.match(message, /游戏内看完广告/);
        assert.match(message, /自动购买不受影响/);
        return true;
    });
    assert.ok(Date.now() - startedAt < 2000, '应立即失败，不空等');
    assert.deepEqual(captured, [], '广告刷新不可用时不应发出 RequestAd / ReportAd / RefreshShopInfo 请求');
});

test('广告刷新确定性失败当日不再重试，自动购买照常执行', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { getSystemDateKey } = require('../dist/utils/utils');
    const filePath = path.join(os.tmpdir(), `rare-shop-ad-unavailable-${process.pid}-${Date.now()}.json`);
    fs.rmSync(filePath, { force: true });

    const shop = {
        goods: [
            { index: 1, remaining: 2, totalLimit: 2, reward: { id: 21353, name: '紫薇种子' }, price: { id: 1001, name: '金币', count: 100, balance: 1000 }, available: true, affordable: true },
        ],
    };
    const refreshError = Object.assign(new Error('看广告刷新暂不可用：服务端只认手机端真实播放的广告回执'), { code: 'RARE_SHOP_AD_UNAVAILABLE' });
    let refreshCalls = 0;
    const buyCalls = [];
    const common = {
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true, rare_shop_allow_diamond: false },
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
    assert.deepEqual(buyCalls, [[1, 2]], '刷新不可用不影响自动购买');

    const second = await rareAuto.checkRareShopTick(common);
    assert.equal(second.refreshed, false);
    assert.equal(refreshCalls, 1, '看广告刷新不可用时同日只尝试一次');
    assert.deepEqual(buyCalls, [[1, 2]], '已购买的货架不重复买');

    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(saved.test.refreshed, true, '不可用状态应落盘，防止轮询反复重试');
    fs.rmSync(filePath, { force: true });
});

test('每日一次：同日已刷新不再刷新，买过的货架不重复买', () => {
    const auto = {
        rare_shop_auto_refresh: true,
        rare_shop_allow_gold: true,
        rare_shop_allow_diamond: false,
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
        automation: { rare_shop_auto_refresh: true, rare_shop_allow_gold: true, rare_shop_allow_diamond: false },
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
        'core/src/services/commerce.ts',
        'core/src/controllers/admin/commerce-routes.ts',
        'core/src/runtime/data-provider.ts',
        'core/src/core/worker-api.ts',
        'core/src/core/worker.ts',
        'core/src/config/account-config-rules.ts',
        'core/src/types/config.ts',
    ];
    for (const relative of sources)
        assert.ok(fs.existsSync(path.join(ROOT, relative)), `缺少 ${relative}`);

    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.get\('\/api\/rare-shop'/);
    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.post\('\/api\/rare-shop\/refresh'/);
    assert.match(read('core/src/controllers/admin/commerce-routes.ts'), /app\.post\('\/api\/rare-shop\/purchase'/);
    assert.match(read('core/src/core/worker-api.ts'), /case 'refreshRareShop'[\s\S]*?commerce'\)\.refreshRareShop\(\)/);
    assert.match(read('core/src/core/worker.ts'), /startRareShopTimer\(\)/);
    assert.match(read('core/src/core/worker.ts'), /rareShopConfigChanged\(prevAuto, nextAuto\)/);
    assert.match(read('core/src/config/account-config-rules.ts'), /rare_shop_auto_refresh: false/);
    assert.match(read('core/src/types/config.ts'), /rare_shop_allow_diamond: boolean/);
});
