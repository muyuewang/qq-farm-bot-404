const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createQingMeiActivityService } = require('../dist/services/activity-center/qingmei');
const { createQingMeiAutomation } = require('../dist/services/qingmei-auto');

const ROOT = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

function createRequestType() {
    return {
        create: value => value,
        encode: message => ({ finish: () => Buffer.from(JSON.stringify(message)) }),
    };
}

const COUPON_OFFER_RAW = {
    id: 10007,
    name: '黑布林点券礼包',
    rewards: [{ id: 20017, count: 12, name: '黑布林种子', image: '', rarity: 2 }],
    price: { id: 1002, name: '点券', count: 60, balance: 4277 },
    limit: { type: 1, bought: 1, max: 1, remaining: 0 },
    purchasable: false,
    purchaseStatus: 'sold_out',
    unavailableReason: '商品已售罄，已达到限购上限',
    discountText: '特惠',
    isDiscounted: true,
    discountEndTime: 1798127999000,
};

const DIAMOND_OFFER_RAW = {
    id: 10008,
    name: '黑布林钻石礼包',
    rewards: [{ id: 20017, count: 12, name: '黑布林种子', image: '', rarity: 2 }],
    price: { id: 1004, name: '钻石', count: 60, balance: 600 },
    limit: { type: 4, bought: 0, max: 6, remaining: 6 },
    purchasable: true,
    purchaseStatus: 'available',
    unavailableReason: '',
    discountText: '特惠',
    isDiscounted: true,
    discountEndTime: 1798127999000,
};

function catalogOf(overrides = {}) {
    const coupon = { ...COUPON_OFFER_RAW, ...(overrides.coupon || {}) };
    const diamond = { ...DIAMOND_OFFER_RAW, ...(overrides.diamond || {}) };
    return {
        goods: [
            coupon,
            diamond,
            // 非黑布林商品：不应出现在 offer 列表里
            { id: 1047, name: '金豆豆藏品礼包', rewards: [{ id: 101619, count: 1 }], price: { id: 1005, name: '金豆豆', count: 300, balance: 87161 }, limit: { type: 2, bought: 50, max: 50, remaining: 0 }, purchasable: false },
        ],
    };
}

function createHarness({ catalog = catalogOf(), purchaseError = null, active = true, purchaseResult = null } = {}) {
    const mallCalls = [];
    const purchaseCalls = [];
    const types = {
        QueryActivityRequest: createRequestType(),
        ClaimQingMeiDailySeedRequest: createRequestType(),
        StartQingMeiBrewRequest: createRequestType(),
        ContinueQingMeiBrewRequest: createRequestType(),
        SettleQingMeiBrewRequest: createRequestType(),
        ActivityOperateReply: { decode: buffer => JSON.parse(buffer.toString('utf8')) },
    };
    const deps = {
        types,
        sendMsgAsync: async () => ({ body: Buffer.from(JSON.stringify({
            data: {
                activity: { activity_id: '2026121702' },
                qingmei_daily_seed: { claimed: true, grant: { grant_id: '5', item: { item_id: 20017, count: 24 } } },
            },
        })) }),
        GatewayError: class GatewayError extends Error {},
        getBag: async () => ({ items: [] }),
        getBagItems: reply => reply.items || [],
        getMutantEffectsByIds: () => [],
        getActivityWindows: async () => (active ? [{ id: '2026121700', beginTime: 1, endTime: 9 }] : []),
        getSystemDateKey: () => '2026-12-19',
        reportActivityShare: async () => {},
        int64String: value => (value === undefined || value === null ? '0' : String(value)),
        int64Number: value => Number(value || 0),
        bytesToText: value => (typeof value === 'string' ? value : Buffer.from(value || []).toString('utf8')),
        itemDto: item => ({ id: String(item?.item_id ?? item?.id ?? 0), count: String(item?.count ?? 0), name: String(item?.name || '') }),
        textContent: value => (typeof value === 'string' ? value : ''),
        businessError: (code, message) => Object.assign(new Error(message), { code }),
        positiveDecimal: value => String(value),
        activityWindowIsActive: () => true,
        serializeMutation: operation => operation(),
        getActivityCenterSnapshot: async () => ({ ok: true }),
        getMallCatalog: async (slotType, subSlotType) => {
            mallCalls.push({ slotType, subSlotType });
            if (catalog instanceof Error) throw catalog;
            return catalog;
        },
        purchaseMallProduct: async (goodsId, count, slotType, expectedPrice) => {
            purchaseCalls.push({ goodsId, count, slotType, expectedPrice });
            if (purchaseError) throw purchaseError;
            return purchaseResult || { purchase: { goodsId, count }, catalog: null, refreshRequired: true };
        },
    };
    const service = createQingMeiActivityService(deps);
    return { service, mallCalls, purchaseCalls };
}

test('特惠商城目录只挑出奖励含 20017 的点券/钻石礼包，并带上限购类型与余额', async () => {
    const h = createHarness();
    const snapshot = await h.service.getCurrentQingMeiActivity();
    assert.deepEqual(h.mallCalls, [{ slotType: 5, subSlotType: 0 }], '应读取特惠商城 slot 5');
    assert.equal(snapshot.mallError, '');
    assert.equal(snapshot.mallOffers.length, 2);
    const coupon = snapshot.mallOffers.find(offer => offer.kind === 'coupon');
    const diamond = snapshot.mallOffers.find(offer => offer.kind === 'diamond');
    assert.equal(coupon.goodsId, '10007');
    assert.equal(coupon.price.id, '1002');
    assert.equal(coupon.price.count, '60');
    assert.equal(coupon.price.balance, '4277');
    assert.deepEqual(coupon.limit, { type: 1, typeName: '每日限购', bought: 1, max: 1, remaining: 0 });
    assert.equal(coupon.purchasable, false);
    assert.equal(diamond.goodsId, '10008');
    assert.equal(diamond.price.id, '1004');
    assert.equal(diamond.price.balance, '600');
    assert.deepEqual(diamond.limit, { type: 4, typeName: '永久限购', bought: 0, max: 6, remaining: 6 });
    assert.equal(diamond.purchasable, true);
    assert.equal(diamond.rewards[0].id, '20017');
    assert.equal(diamond.rewards[0].count, '12');
});

test('特惠商城目录读取失败时不拖垮活动快照：mallOffers 为空并带 mallError', async () => {
    const h = createHarness({ catalog: new Error('网络繁忙') });
    const snapshot = await h.service.getCurrentQingMeiActivity();
    assert.deepEqual(snapshot.mallOffers, []);
    assert.equal(snapshot.mallError, '网络繁忙');
    assert.equal(snapshot.dailySeed.claimed, true);
});

test('购买钻石礼包复用 commerce.purchaseMallProduct 的实时报价与限购校验', async () => {
    const h = createHarness();
    const result = await h.service.purchaseQingMeiMallOffer('diamond');
    assert.equal(h.purchaseCalls.length, 1);
    const call = h.purchaseCalls[0];
    assert.equal(call.goodsId, '10008');
    assert.equal(call.count, 1);
    assert.equal(call.slotType, 5);
    assert.equal(call.expectedPrice.id, 1004);
    assert.equal(call.expectedPrice.count, 60);
    assert.deepEqual(call.expectedPrice.rewards, [{ id: 20017, count: 12 }]);
    assert.match(result.message, /已购买黑布林钻石礼包/);
});

test('点券礼包每日限购已满时不发购买请求并提示限购', async () => {
    const h = createHarness({ catalog: catalogOf({ coupon: { price: { id: 1002, name: '点券', count: 60, balance: 4277 } } }) });
    await assert.rejects(h.service.purchaseQingMeiMallOffer('coupon'), error => error.code === 'QINGMEI_MALL_SOLD_OUT' && /今日礼包已达限购上限/.test(error.message));
    assert.equal(h.purchaseCalls.length, 0);
});

test('余额不足的礼包在本地直接拒绝，不调用购买', async () => {
    const h = createHarness({ catalog: catalogOf({ diamond: { price: { ...DIAMOND_OFFER_RAW.price, balance: 0 } } }) });
    await assert.rejects(h.service.purchaseQingMeiMallOffer('diamond'), error => error.code === 'QINGMEI_MALL_INSUFFICIENT_BALANCE' && /钻石余额不足/.test(error.message));
    assert.equal(h.purchaseCalls.length, 0);
});

test('购买时后端余额不足的错误映射为可读中文', async () => {
    const h = createHarness({ purchaseError: Object.assign(new Error('Insufficient currency balance'), { code: 'INSUFFICIENT_BALANCE' }) });
    await assert.rejects(h.service.purchaseQingMeiMallOffer('diamond'), error => error.code === 'QINGMEI_MALL_INSUFFICIENT_BALANCE' && /钻石余额不足/.test(error.message));
});

test('购买时价格变化的错误映射为需要刷新重试', async () => {
    const h = createHarness({ purchaseError: Object.assign(new Error('商品价格已变化'), { code: 'MALL_PRICE_CHANGED' }) });
    await assert.rejects(h.service.purchaseQingMeiMallOffer('diamond'), error => error.code === 'QINGMEI_MALL_UPDATED');
});

test('非活动期购买被拒绝；非法 kind 被拒绝', async () => {
    const inactive = createHarness({ active: false });
    await assert.rejects(inactive.service.purchaseQingMeiMallOffer('diamond'), error => error.code === 'QINGMEI_INACTIVE');
    const h = createHarness();
    await assert.rejects(h.service.purchaseQingMeiMallOffer('gold'), error => error.code === 'INVALID_QINGMEI_MALL_KIND');
    await assert.rejects(h.service.purchaseQingMeiMallOffer(''), error => error.code === 'INVALID_QINGMEI_MALL_KIND');
    assert.equal(h.purchaseCalls.length, 0);
});

test('自动化：未开启购买开关时不碰商城礼包；开启后只买可购的，跳过售罄和余额不足', async () => {
    const logs = [];
    const bought = [];
    let state = {
        dailySeed: { claimed: true },
        ingredients: [],
        mallOffers: [
            { kind: 'coupon', goodsId: '10007', name: '黑布林点券礼包', rewards: [{ id: '20017', count: '12', name: '黑布林种子' }], price: { id: '1002', name: '点券', count: '60', balance: '4277' }, limit: { type: 1, typeName: '每日限购', remaining: 0 }, purchasable: false, unavailableReason: '已售罄' },
            { kind: 'diamond', goodsId: '10008', name: '黑布林钻石礼包', rewards: [{ id: '20017', count: '12', name: '黑布林种子' }], price: { id: '1004', name: '钻石', count: '60', balance: '600' }, limit: { type: 4, typeName: '永久限购', remaining: 6 }, purchasable: true },
        ],
    };
    const automation = createQingMeiAutomation({
        getActivity: async () => state,
        claimSeed: async () => { throw new Error('不应领取'); },
        startBrew: async () => { throw new Error('不应酿造'); },
        continueBrew: async () => { throw new Error('不应继续'); },
        settleBrew: async () => { throw new Error('不应出售'); },
        purchaseMallOffer: async (kind) => { bought.push(kind); return { message: `已买 ${kind}` }; },
        getServerTimeSec: () => 1797660000,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });

    // 两个购买开关都关闭：不调用 purchaseMallOffer
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyCoupon: false, buyDiamond: false });
    assert.deepEqual(bought, []);

    // 打开购买：点券限购已满跳过，钻石可购买一次
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyCoupon: true, buyDiamond: true });
    assert.deepEqual(bought, ['diamond']);
    const success = logs.find(l => l.meta?.action === 'buy_diamond' && l.meta?.result === 'success');
    assert.ok(success && success.message.includes('黑布林钻石礼包'));
    const skipCoupon = logs.find(l => l.meta?.action === 'buy_coupon' && l.meta?.result === 'skip');
    assert.ok(skipCoupon && skipCoupon.message.includes('限购'));

    // 余额不足跳过
    state = {
        ...state,
        mallOffers: [
            { kind: 'coupon', goodsId: '10007', name: '黑布林点券礼包', rewards: [], price: { id: '1002', name: '点券', count: '60', balance: '10' }, limit: { type: 1, typeName: '每日限购', remaining: 1 }, purchasable: true },
            state.mallOffers[1],
        ],
    };
    // 次日（服务端时间跨天）：每日限购重新可买，但点券余额不足应跳过
    let nextDay = 1797660000 + 24 * 3600;
    const nextDayAutomation = createQingMeiAutomation({
        getActivity: async () => state,
        claimSeed: async () => { throw new Error('不应领取'); },
        startBrew: async () => { throw new Error('不应酿造'); },
        continueBrew: async () => { throw new Error('不应继续'); },
        settleBrew: async () => { throw new Error('不应出售'); },
        purchaseMallOffer: async (kind) => { bought.push(kind); return { message: `已买 ${kind}` }; },
        getServerTimeSec: () => nextDay,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    await nextDayAutomation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyCoupon: true, buyDiamond: false });
    assert.deepEqual(bought, ['diamond'], '余额不足时不应下单');
    assert.ok(logs.some(l => l.meta?.action === 'buy_coupon' && l.meta?.result === 'skip' && /余额不足/.test(l.message)));
});

test('自动化：购买失败记错误日志且当日不重复下单', async () => {
    const logs = [];
    let attempts = 0;
    let now = 1797660000;
    const automation = createQingMeiAutomation({
        getActivity: async () => ({
            dailySeed: { claimed: true },
            ingredients: [],
            mallOffers: [
                { kind: 'diamond', goodsId: '10008', name: '黑布林钻石礼包', rewards: [{ id: '20017', count: '12', name: '黑布林种子' }], price: { id: '1004', name: '钻石', count: '60', balance: '600' }, limit: { type: 4, typeName: '永久限购', remaining: 6 }, purchasable: true },
            ],
        }),
        claimSeed: async () => { throw new Error('不应领取'); },
        startBrew: async () => { throw new Error('不应酿造'); },
        continueBrew: async () => { throw new Error('不应继续'); },
        settleBrew: async () => { throw new Error('不应出售'); },
        purchaseMallOffer: async () => { attempts += 1; throw new Error('服务器繁忙'); },
        getServerTimeSec: () => now,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyDiamond: true });
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyDiamond: true });
    assert.equal(attempts, 1, '失败后同一天不应重复下单');
    assert.equal(logs.filter(l => l.meta?.action === 'buy_diamond' && l.meta?.result === 'error').length, 1);
    now += 24 * 3600;
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyDiamond: true });
    assert.equal(attempts, 2, '跨天后允许再试');
});

test('自动化：余额不足属于当轮跳过，不在当日写错误日志也不下单', async () => {
    const logs = [];
    let attempts = 0;
    const automation = createQingMeiAutomation({
        getActivity: async () => ({
            dailySeed: { claimed: true },
            ingredients: [],
            mallOffers: [
                { kind: 'coupon', goodsId: '10007', name: '黑布林点券礼包', rewards: [], price: { id: '1002', name: '点券', count: '60', balance: '10' }, limit: { type: 1, typeName: '每日限购', remaining: 1 }, purchasable: true },
            ],
        }),
        claimSeed: async () => { throw new Error('不应领取'); },
        startBrew: async () => { throw new Error('不应酿造'); },
        continueBrew: async () => { throw new Error('不应继续'); },
        settleBrew: async () => { throw new Error('不应出售'); },
        purchaseMallOffer: async () => { attempts += 1; return {}; },
        getServerTimeSec: () => 1797660000,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false, buyCoupon: true });
    assert.equal(attempts, 0);
    assert.equal(logs.filter(l => l.meta?.result === 'error').length, 0);
    assert.ok(logs.some(l => l.meta?.action === 'buy_coupon' && l.meta?.result === 'skip' && /点券余额不足/.test(l.message)));
});

test('活动结束后两个购买开关按活动窗口归一化为关闭', () => {
    const { normalizeQingMeiSwitches } = require('../dist/config/qingmei-activity-window');
    const closed = { qingmei_auto_claim_seed: true, qingmei_auto_brew_sell: true, qingmei_auto_buy_coupon: true, qingmei_auto_buy_diamond: true };
    normalizeQingMeiSwitches(closed, 1798214400);
    assert.deepEqual(closed, { qingmei_auto_claim_seed: false, qingmei_auto_brew_sell: false, qingmei_auto_buy_coupon: false, qingmei_auto_buy_diamond: false });
    const active = { qingmei_auto_buy_coupon: true, qingmei_auto_buy_diamond: true };
    normalizeQingMeiSwitches(active, 1797660000);
    assert.deepEqual(active, { qingmei_auto_buy_coupon: true, qingmei_auto_buy_diamond: true });
});

test('活动面板与设置页接线：路由、store、面板开关与购买入口都在', () => {
    const routes = read('core/src/controllers/admin/activity-center/qingmei-routes.ts');
    assert.match(routes, /\/api\/activity-center\/qingmei\/mall\/purchase/);
    const provider = read('core/src/runtime/data-provider.ts');
    assert.match(provider, /purchaseQingMeiMallOffer:/);
    const workerApi = read('core/src/core/worker-api.ts');
    assert.match(workerApi, /case 'purchaseQingMeiMallOffer':/);
    const worker = read('core/src/core/worker.ts');
    assert.match(worker, /buyCoupon:\s*automation\.qingmei_auto_buy_coupon === true/);
    assert.match(worker, /buyDiamond:\s*automation\.qingmei_auto_buy_diamond === true/);
    const store = read('web/src/stores/qingmei.ts');
    assert.match(store, /mallOffers/);
    assert.match(store, /purchaseMallOffer\(kind: 'coupon' \| 'diamond'/);
    const panel = read('web/src/components/activity/QingmeiActivityPanel.vue');
    assert.match(panel, /特惠商城礼包/);
    assert.match(panel, /estimatedGold/);
    assert.match(panel, /confirmBuyMallOffer/);
    const settings = read('web/src/components/settings/panels/ActivitySettingsPanel.vue');
    assert.match(settings, /qingmei_auto_buy_coupon/);
    assert.match(settings, /qingmei_auto_buy_diamond/);
    const settingStore = read('web/src/stores/setting.ts');
    assert.match(settingStore, /qingmei_auto_buy_coupon\?: boolean/);
    assert.match(settingStore, /qingmei_auto_buy_diamond\?: boolean/);
    const types = read('core/src/types/config.ts');
    assert.match(types, /qingmei_auto_buy_coupon: boolean/);
    assert.match(types, /qingmei_auto_buy_diamond: boolean/);
});
