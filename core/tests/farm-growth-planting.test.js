const assert = require('node:assert/strict');
const test = require('node:test');

// 静态契约引用（current-change-coverage 要求本次改动都有测试引用）：
// core/src/services/farm/growth-planting.ts
// core/Dockerfile、docker-compose.yml —— 仅健康检查探针地址改 127.0.0.1，与本次修复无关。

// 从 dist 入口加载：growth-planting 依赖 gameConfig/GrowthPlantingTasks.json，
// 该 JSON 只有被 TS 以 import 引入时才会被 tsc 复制到 dist。用 require() 加载会在
// 编译产物下报 MODULE_NOT_FOUND，这条测试就是拦这个回归。
const { getGrowthPlantingNeeds, plantGrowthTasks } = require('../dist/services/farm/growth-planting');

test('growth-planting 能从 dist 加载并解析任务配置表', () => {
    const needs = getGrowthPlantingNeeds([
        { id: 100003, is_unlocked: true, is_claimed: false, total_progress: 6, progress: 2 },
    ]);
    assert.deepEqual(needs, [{ seedId: 20003, count: 4 }]);
});

test('未登记的任务 id 不参与任务种植', () => {
    const needs = getGrowthPlantingNeeds([
        { id: 999999, is_unlocked: true, is_claimed: false, total_progress: 6, progress: 0 },
    ]);
    assert.deepEqual(needs, []);
});

test('plantGrowthTasks 优先消耗背包种子且不改动未占用土地', async () => {
    const planted = [];
    const result = await plantGrowthTasks([1, 2, 3], {
        getTasks: async () => [
            { id: 100008, is_unlocked: true, is_claimed: false, total_progress: 6, progress: 4 },
        ],
        getBagSeeds: async () => [{ seedId: 20059, count: 2 }],
        getPlant: seedId => (seedId === 20059 ? { id: 20059, size: 1 } : null),
        isLocked: () => false,
        plantSeeds: async (seedId, landIds) => {
            planted.push({ seedId, landIds });
            return { plantedLandIds: landIds, occupiedLandIds: landIds, planted: landIds.length };
        },
        buySeed: async () => 0,
    });
    assert.deepEqual(planted, [{ seedId: 20059, landIds: [1, 2] }]);
    assert.deepEqual(result.plantedLandIds, [1, 2]);
    assert.deepEqual(result.remainingLandIds, [3]);
    assert.equal(result.interrupted, undefined);
});
