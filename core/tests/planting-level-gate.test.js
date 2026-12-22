'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 静态契约：本次改动涉及的源码（供 current-change-coverage 定位）。种子等级=商店购买/解锁门槛，不限制种植。
// core/src/services/farm/planting.ts
// core/src/services/farm/growth-planting.ts
const plantingSrc = fs.readFileSync(path.resolve(__dirname, '../src/services/farm/planting.ts'), 'utf8');
const growthSrc = fs.readFileSync(path.resolve(__dirname, '../src/services/farm/growth-planting.ts'), 'utf8');
const { plantingDeps, autoPlantEmptyLands } = require('../dist/services/farm/planting');
const { plantGrowthTasks } = require('../dist/services/farm/growth-planting');

const ACTIVE = { farm: true, fertilizer: 'none' };

function makeState(level) {
    return { level, gold: 100000, exp: 0, gid: 0, wsError: 'none' };
}

/**
 * 用可注入的 plantingDeps 驱动真实调度逻辑（不触网、不写盘）：
 * - 记录服务端被尝试种植的 seedId；
 * - 可指定某个 seedId 被服务端拒绝（sendMsgAsync 抛错），验证不会购买/误购、结果不确定时停用商店回退。
 */
async function runAutoPlant({ level, strategy, bagSeeds, plantable, plantCost, settings = {} }) {
    const original = { ...plantingDeps };
    const attempts = [];
    const logs = [];
    const bought = [];
    const plantedBeforeStore = [];
    // 2x2 作物的合法布局需要网格里成对的四块地（如锚点 5: [1,2,5,6]）；给出完整 24 块可用空地。
    const emptyLands = Array.from({ length: 24 }, (_, i) => i + 1);
    const landedPlants = new Set();
    try {
        Object.assign(plantingDeps, {
            getPlantingStrategy: () => strategy,
            getPrioritize2x2Crops: () => settings.prioritize2x2Crops === true,
            getPrioritizeGrowthTasks: () => settings.prioritizeGrowthTasks === true,
            getBagSeedPriority: () => settings.bagSeedPriority || [],
            getBagSeedMultiLandReservationEnabled: () => false,
            getBagSeedLandTypes: () => ({}),
            getBagSeedFallbackStrategy: () => settings.bagSeedFallbackStrategy || 'level',
            getPlantDelaySeconds: () => 0,
            getPreferredSeed: () => 0,
            getAutomation: (key) => key === 'fertilizer' ? 'none' : (ACTIVE[key] !== undefined ? ACTIVE[key] : (key === 'farm' ? true : false)),
            getUserState: () => stateRef.state,
            getWsErrorState: () => null,
            getBagSeeds: async () => bagSeeds,
            getAllLands: async () => ({ lands: [] }),
            buyGoods: async (goodsId, count, price) => { bought.push({ goodsId, count, price }); return { get_items: [], cost_items: [] }; },
            removePlant: async () => ({}),
            fertilizeOne: async () => ({}),
            isRipeningOnlyMode: () => false,
            runRipeningFertilizer: async () => ({}),
            sleep: async () => {},
            log: (...args) => { logs.push(args); },
            logWarn: (...args) => { logs.push(['WARN', ...args]); },
            recordOperation: () => {},
            farmLedger: { recordPlant: (entry) => plantedBeforeStore.push(entry), recordBuySeed: () => {} },
            getPlantRankings: () => [],
            // encodePlantRequest() produces protobuf bytes; decode not needed in fake send.
            sendMsgAsync: async (service, method, body) => {
                // protobuf: field 2 (wire type 2 => tag 0x12) then length delimited PlantRequest { item: { id, landIds } }
                // 简化：从请求字节里解析 item.id（varint）与 land ids 太依赖编码；改由调用参数无法拿到 seedId，
                // 所以用 encodePlant 的已知布局：我们只做“是否被服务端接受”的判断需知 seedId → 由 plantable 回调从 body 解析。
                const info = parsePlantBody(body);
                attempts.push(info);
                if (plantable && !plantable(info.seedId, info.landIds)) {
                    throw new Error('服务端拒绝：等级不足(code=100xxx 模拟)');
                }
                // 回包需要 PlantReply.decode → 由真实 types 解；这里返回空回包会走“补拉土地确认”分支，
                // 为了让成功路径可控，测试里设为永远失败的场景或只关心是否尝试及是否停用回退。
                throw new Error('MOCK_REPLY_UNSUPPORTED');
            },
        });
        const stateRef = { state: makeState(level) };
        // stateRef must exist before closures above are invoked; assign now.
        // Note: closure captured stateRef via TDZ? It is referenced lazily inside async calls after this line — fine.
        const result = await autoPlantEmptyLands([], emptyLands, { pacing: { lastPlantAt: null } });
        return { result, attempts, bought, logs, plantedBeforeStore, stateRef };
    } finally {
        Object.assign(plantingDeps, original);
    }
}

// 解析 protobuf PlantRequest: field1 land_ids? 实际 encodePlantRequest 写 field2(18) 的 item{ field1=seedId, field2=landIds }。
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
                else break;
            }
            break;
        } else if (field === 1 && (tag & 7) === 2) { const len = varint(); pos += len; } else { break; }
    }
    return out;
}

test('静态契约：等级只限制商店购买，不再出现在种植过滤里', () => {
    assert.match(plantingSrc, /种子等级（ItemInfo\.level \/ Plant\.land_level_need）只是商店解锁与购买门槛/);
    assert.doesNotMatch(plantingSrc, /state\.level >= Math\.max\(0, toNum\(\(getItemById\(seed\.seedId\) as any\)\?\.level\)\)/);
    assert.doesNotMatch(plantingSrc, /isLocked: \(seedId: number\) => \{/);
    assert.doesNotMatch(growthSrc, /requiredLevel/);
    assert.match(growthSrc, /isLocked\?:/);
    assert.doesNotMatch(growthSrc, /state\.level|requiredLevel|item\.level/);
    // 商店购买校验仍保留等级门槛（只影响购买）
    assert.match(plantingSrc, /if \(!goods\.unlocked \|\| state\.level < requiredLevel\) throw new Error\(requiredLevel \? '未达到种子解锁等级' : '种子尚未解锁'\);/);
    assert.match(plantingSrc, /if \(state\.level < requiredLevel\) \{/);
});

test('背包优先 bag_priority：高等级背包种子同样尝试种植，不被本地等级过滤', async () => {
    const highSeed = { seedId: 20017, name: '黑布林种子', count: 3, requiredLevel: 41, plantSize: 1 };
    const { attempts, bought } = await runAutoPlant({ level: 25, strategy: 'bag_priority', bagSeeds: [highSeed], plantable: () => false });
    assert.ok(attempts.some((a) => a.seedId === 20017), 'level 25 应把 requiredLevel 41 的背包种子交给服务端尝试');
    assert.equal(bought.length, 0, '服务端拒绝后不应回退购买商店种子');
});

test('2×2 优先（prioritize2x2Crops）：高等级 2x2 背包种子不再被本地过滤', async () => {
    const seed2x2 = { seedId: 29004, name: '泡泡棉花糖', count: 1, requiredLevel: 80, plantSize: 2 };
    const { attempts } = await runAutoPlant({ level: 25, strategy: 'max_exp', bagSeeds: [seed2x2], settings: { prioritize2x2Crops: true }, plantable: () => false });
    assert.ok(attempts.some((a) => a.seedId === 29004), '2x2 优先分支应对高等级 2x2 种子发起尝试');
});

test('plantGrowthTasks：任务种子高于当前等级时仍尝试种植（isLocked 不再按等级拦截）', async () => {
    const calls = [];
    const result = await plantGrowthTasks([11, 12], {
        getTasks: async () => [{ id: 100008, is_unlocked: true, is_claimed: false, total_progress: 6, progress: 4 }],
        getBagSeeds: async () => [{ seedId: 20059, count: 4, requiredLevel: 999 }],
        getPlant: (seedId) => (seedId === 20059 ? { id: seedId, size: 1, land_level_need: 999 } : null),
        // 不提供 isLocked（新接口为可选），默认不按等级拦截。
        plantSeeds: async (seedId, landIds) => { calls.push({ seedId, landIds }); return { planted: landIds.length, plantedLandIds: landIds, occupiedLandIds: landIds }; },
        buySeed: async () => 0,
    });
    assert.deepEqual(calls, [{ seedId: 20059, landIds: [11, 12] }]);
    assert.equal(result.interrupted, undefined);
});

test('plantGrowthTasks：显式 isLocked=true 的额外条件仍会跳过（不是等级）', async () => {
    const calls = [];
    await plantGrowthTasks([11, 12], {
        getTasks: async () => [{ id: 100008, is_unlocked: true, is_claimed: false, total_progress: 6, progress: 4 }],
        getBagSeeds: async () => [{ seedId: 20059, count: 4 }],
        getPlant: (seedId) => ({ id: seedId, size: 1 }),
        isLocked: () => true,
        plantSeeds: async (seedId, landIds) => { calls.push({ seedId, landIds }); return { planted: 0, plantedLandIds: [], occupiedLandIds: [] }; },
        buySeed: async () => 0,
    });
    assert.deepEqual(calls, []);
});

test('种植策略与自动流程的依赖仍是完整的可注入对象（默认指向真实实现）', () => {
    for (const key of ['getUserState', 'getAutomation', 'getBagSeeds', 'sendMsgAsync', 'getPlantingStrategy', 'farmLedger']) {
        assert.ok(plantingDeps[key] !== undefined, 'plantingDeps.' + key + ' 必须存在');
    }
});
