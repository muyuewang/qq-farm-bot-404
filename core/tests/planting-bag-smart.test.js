'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { plantingDeps, autoPlantEmptyLands, selectBagSmartPlan } = require('../dist/services/farm/planting');
const { getActiveActivitySeedIds } = require('../dist/config/activity-seed-priority');
const { getPlantingStrategyLabel } = require('../dist/services/farm/planting-strategy');
const { ALLOWED_PLANTING_STRATEGIES, ALLOWED_BAG_SEED_FALLBACK_STRATEGIES } = require('../dist/config/account-config-rules');
const api = require('../dist/services/farm/api');

// 与本地 analytics getPlantRankings('exp') 实测一致的夹具（2026-12-22）。
const RANKINGS = [
    { seedId: 20161, name: '秋菊（黄色）', expPerHour: 81, goldPerHour: 950, profitPerHour: 851 },
    { seedId: 20017, name: '黑布林', expPerHour: 120, goldPerHour: 0.83, profitPerHour: -82.5 },
    { seedId: 20522, name: '金币果', expPerHour: 28, goldPerHour: 2016, profitPerHour: 1849.33 },
    { seedId: 20523, name: '经验蘑菇', expPerHour: 252, goldPerHour: 224, profitPerHour: 57.33 },
    { seedId: 26086, name: '鹤望兰', expPerHour: 140, goldPerHour: 1120, profitPerHour: 953.33 },
    { seedId: 20533, name: '金魔方', expPerHour: 140, goldPerHour: 5, profitPerHour: -161.67 },
    { seedId: 20264, name: '帝王血', expPerHour: 120, goldPerHour: 960, profitPerHour: 876.67 },
    { seedId: 20025, name: '银杏树苗', expPerHour: 120, goldPerHour: 960, profitPerHour: 876.67 },
    { seedId: 26127, name: '凌霄花', expPerHour: 140, goldPerHour: 1120, profitPerHour: 953.33 },
    { seedId: 20375, name: '木槿', expPerHour: 140, goldPerHour: 1120, profitPerHour: 953.33 },
    { seedId: 21037, name: '银星海棠', expPerHour: 140, goldPerHour: 1120, profitPerHour: 953.33 },
];
const BAG = [
    { seedId: 20017, name: '黑布林', count: 46, requiredLevel: 41, plantSize: 1 },
    { seedId: 26086, name: '鹤望兰', count: 30, requiredLevel: 41, plantSize: 1 },
    { seedId: 20533, name: '金魔方', count: 24, requiredLevel: 41, plantSize: 1 },
    { seedId: 20264, name: '帝王血', count: 12, requiredLevel: 21, plantSize: 1 },
    { seedId: 20522, name: '金币果', count: 12, requiredLevel: 41, plantSize: 1 },
    { seedId: 20523, name: '经验蘑菇', count: 12, requiredLevel: 41, plantSize: 1 },
    { seedId: 20025, name: '银杏树苗', count: 8, requiredLevel: 200, plantSize: 1 },
    { seedId: 26127, name: '凌霄花', count: 6, requiredLevel: 41, plantSize: 1 },
    { seedId: 20375, name: '木槿', count: 5, requiredLevel: 41, plantSize: 1 },
    { seedId: 21037, name: '银星海棠', count: 4, requiredLevel: 41, plantSize: 1 },
];
const SHOP_QIUJU = [{ goodsId: 20161, seedId: 20161, price: 792, requiredLevel: 25 }];
const STATE = { level: 26, gold: 100000, exp: 0, gid: 0, wsError: 'none' };

test('bag_smart 策略已加入枚举/标签，且不能作为第二优先回退项', () => {
    assert.ok(ALLOWED_PLANTING_STRATEGIES.includes('bag_smart'));
    assert.ok(!ALLOWED_BAG_SEED_FALLBACK_STRATEGIES.includes('bag_smart'));
    assert.match(getPlantingStrategyLabel('bag_smart'), /背包智能比较/);
});

test('活动种子映射：琼酿换万金窗口内 20017 黑布林为活动种子，窗口外自动降级', () => {
    const begin = 1797573600;
    const end = 1798214399;
    assert.deepEqual(getActiveActivitySeedIds(begin - 1), []);
    assert.deepEqual(getActiveActivitySeedIds(begin), [20017]);
    assert.deepEqual(getActiveActivitySeedIds(end), [20017]);
    assert.deepEqual(getActiveActivitySeedIds(end + 1), []);
});

test('活动种子永远优先：即使经验/金币低于商店最佳也先种', () => {
    const rankings = RANKINGS.map(r => r.seedId === 20017 ? { ...r, expPerHour: 10, goldPerHour: 0, profitPerHour: -500 } : r);
    const plan = selectBagSmartPlan(BAG, SHOP_QIUJU, rankings, [20017], STATE);
    assert.equal(plan.bagSeedIds[0], 20017);
    assert.ok(plan.bagSeedIds.includes(20017));
    assert.ok(!plan.bagSeedIds.includes(20522), '金币果经验 28 < 秋菊 81，应留在背包');
    assert.equal(plan.skipped.find(s => s.seedId === 20522).reason, 'exp_below_shop_best');
});

test('金币果经验低于秋菊：留在背包不种，商店最佳为秋菊', () => {
    const plan = selectBagSmartPlan([BAG.find(s => s.seedId === 20522)], SHOP_QIUJU, RANKINGS, [], STATE);
    assert.deepEqual(plan.bagSeedIds, []);
    assert.equal(plan.skipped.length, 1);
    assert.equal(plan.skipped[0].seedId, 20522);
    assert.equal(plan.skipped[0].reason, 'exp_below_shop_best');
    assert.equal(plan.bestShop.seedId, 20161);
    assert.equal(plan.bestShopExpPerHour, 81);
});

test('当前背包在 Lv26 的入选顺序：活动黑布林 → 经验蘑菇 → 140 组按金币 → 120 组；金币果排除', () => {
    const plan = selectBagSmartPlan(BAG, SHOP_QIUJU, RANKINGS, [20017], STATE);
    assert.deepEqual(plan.bagSeedIds, [20017, 20523, 20375, 21037, 26086, 26127, 20533, 20025, 20264]);
    assert.deepEqual(plan.skipped.map(s => s.seedId), [20522]);
});

test('经验/时相同则比金币收益：背包种子用毛收益，商店种子用净收益', () => {
    // 同为 140/h：鹤望兰金币 1120 > 金魔方 5
    const plan = selectBagSmartPlan([BAG.find(s => s.seedId === 20533), BAG.find(s => s.seedId === 26086)], SHOP_QIUJU, RANKINGS, [], STATE);
    assert.deepEqual(plan.bagSeedIds, [26086, 20533]);
    // 同为 81/h：自定义背包种子金币 100 < 秋菊净收益 851 → 留在背包；金币 900 > 851 → 背包优先
    const customRankings = [...RANKINGS, { seedId: 99991, expPerHour: 81, goldPerHour: 100, profitPerHour: 100 }, { seedId: 99992, expPerHour: 81, goldPerHour: 900, profitPerHour: 900 }];
    const low = selectBagSmartPlan([{ seedId: 99991, name: '低金币', count: 1, plantSize: 1 }], SHOP_QIUJU, customRankings, [], STATE);
    assert.deepEqual(low.bagSeedIds, []);
    assert.equal(low.skipped[0].reason, 'gold_below_shop_best_on_equal_exp');
    const high = selectBagSmartPlan([{ seedId: 99992, name: '高金币', count: 1, plantSize: 1 }], SHOP_QIUJU, customRankings, [], STATE);
    assert.deepEqual(high.bagSeedIds, [99992]);
});

test('商店没有买得起的种子时，背包种子全部可用（含金币果）', () => {
    const plan = selectBagSmartPlan([BAG.find(s => s.seedId === 20522)], SHOP_QIUJU, RANKINGS, [], { ...STATE, gold: 100 });
    assert.equal(plan.bestShop, null);
    assert.deepEqual(plan.bagSeedIds, [20522]);
});

async function runBagSmart({ bagSeeds, activityIds = [], shopReply, gold = 100000 }) {
    const original = { ...plantingDeps };
    const originalGetShopInfo = api.getShopInfo;
    const attempts = [];
    const bought = [];
    const logs = [];
    const state = { level: 26, gold, exp: 0, gid: 0, wsError: 'none' };
    const emptyLands = Array.from({ length: 24 }, (_, i) => i + 1);
    try {
        api.getShopInfo = async () => shopReply;
        Object.assign(plantingDeps, {
            getPlantingStrategy: () => 'bag_smart',
            getPrioritize2x2Crops: () => false,
            getPrioritizeGrowthTasks: () => false,
            getBagSeedPriority: () => [],
            getBagSeedMultiLandReservationEnabled: () => false,
            getBagSeedLandTypes: () => ({}),
            getBagSeedFallbackStrategy: () => 'level',
            getPlantDelaySeconds: () => 0,
            getPreferredSeed: () => 0,
            getAutomation: (key) => key === 'fertilizer' ? 'none' : (key === 'farm' ? true : false),
            getUserState: () => state,
            getWsErrorState: () => null,
            getBagSeeds: async () => bagSeeds,
            getAllLands: async () => ({ lands: [] }),
            getPlantRankings: () => RANKINGS,
            getActiveActivitySeedIds: () => activityIds,
            buyGoods: async (goodsId, count, price) => { bought.push({ goodsId, count, price }); return { get_items: [{ id: goodsId, count }], cost_items: [{ count: price * count }] }; },
            removePlant: async () => ({}),
            fertilizeOne: async () => ({}),
            isRipeningOnlyMode: () => false,
            runRipeningFertilizer: async () => ({}),
            sleep: async () => {},
            log: (...args) => { logs.push(args); },
            logWarn: (...args) => { logs.push(['WARN', ...args]); },
            recordOperation: () => {},
            farmLedger: { recordPlant: () => {}, recordBuySeed: () => {} },
            sendMsgAsync: async (service, method, body) => {
                const info = parsePlantBody(body);
                attempts.push(info);
                throw new Error('MOCK_REPLY_UNSUPPORTED');
            },
        });
        const result = await autoPlantEmptyLands([], emptyLands, { pacing: { lastPlantAt: null } });
        return { result, attempts, bought, logs };
    } finally {
        Object.assign(plantingDeps, original);
        api.getShopInfo = originalGetShopInfo;
    }
}

function parsePlantBody(buf) {
    const b = Buffer.from(buf);
    let pos = 0; const out = { seedId: 0, landIds: [] };
    const varint = () => { let shift = 0, val = 0; while (true) { const byte = b[pos++]; val |= (byte & 0x7f) << shift; if (byte < 0x80) break; shift += 7; } return val; };
    while (pos < b.length) {
        const tag = b[pos++]; const field = tag >> 3;
        if (field === 2) {
            const len = varint(); const end = pos + len;
            while (pos < end) {
                const t2 = varint(); const f2 = t2 >> 3;
                if (f2 === 1) out.seedId = varint();
                else if (f2 === 2) { const l2 = varint(); const e2 = pos + l2; while (pos < e2) out.landIds.push(varint()); }
                else { pos = end; break; }
            }
        } else { break; }
    }
    return out;
}

const SHOP_REPLY = { goods_list: [{ id: 20161, item_id: 20161, item_count: 1, price: 792, unlocked: true, conds: [{ type: 1, param: 25 }], limit_count: 0, bought_num: 0 }] };

test('集成：背包只有金币果时，bag_smart 跳过背包，直接购买并尝试种秋菊', async () => {
    const out = await runBagSmart({ bagSeeds: [BAG.find(s => s.seedId === 20522)], shopReply: SHOP_REPLY });
    assert.equal(out.attempts[0].seedId, 20161, '应尝试种商店秋菊');
    assert.ok(out.bought.some(b => b.goodsId === 20161), '应购买秋菊种子');
    assert.ok(!out.attempts.some(a => a.seedId === 20522), '不应尝试种金币果');
});

test('集成：背包有活动黑布林时，bag_smart 先尝试种黑布林，结果不确定时不回退购买', async () => {
    const out = await runBagSmart({ bagSeeds: [BAG.find(s => s.seedId === 20017), BAG.find(s => s.seedId === 20522)], activityIds: [20017], shopReply: SHOP_REPLY });
    assert.equal(out.attempts[0].seedId, 20017, '活动种子应最先尝试');
    assert.equal(out.bought.length, 0, '种植结果不确定时不应购买商店种子');
});

test('集成：背包经验蘑菇 252/h > 秋菊 81/h 时，先尝试种经验蘑菇且不买商店', async () => {
    const out = await runBagSmart({ bagSeeds: [BAG.find(s => s.seedId === 20523)], shopReply: SHOP_REPLY });
    assert.equal(out.attempts[0].seedId, 20523);
    assert.equal(out.bought.length, 0);
});
