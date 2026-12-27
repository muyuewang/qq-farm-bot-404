const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateTheoreticalFarmRates, rememberLandForecast, getLandForecastRevision, getTheoreticalFarmRate } = require('../dist/services/level-forecast');
const now = 1800000000;
const plantId = 1020104;
const rankings = [{ id: plantId, seedId: 20104, name: '测试作物', expPerHour: 100, goldPerHour: 1000, income: 1000, seedPrice: 100, growTime: 3600, profitPerHour: 900 }];
function land(id, buff, options = {}) {
    return { id, unlocked: true, level: 2, buff, plant: { id: plantId, phases: [{ phase: 1, begin_time: now - 100 }, { phase: 6, begin_time: now + 3600 }] }, ...options };
}
const close = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, actual + ' != ' + expected);

test('红土地：产量 +100%，经验/时不变，毛金币×2，净收益扣种子成本', () => {
    const r = calculateTheoreticalFarmRates([land(1, { plant_yield_bonus: 10000, planting_time_reduction: 0, plant_exp_bonus: 0 })], rankings, now);
    assert.equal(r.available, true); assert.equal(r.source, 'planted_land_buff');
    assert.equal(r.growingCount, 1); assert.equal(r.readyCount, 0);
    close(r.expPerHour, 100); close(r.grossGoldPerHour, 2000); close(r.netProfitPerHour, 1900);
});

test('黑土地：产量 +200%、生长缩减 10%，经验/毛金币按 ÷0.9，净收益另扣种子成本', () => {
    const r = calculateTheoreticalFarmRates([land(1, { plant_yield_bonus: 20000, planting_time_reduction: 1000, plant_exp_bonus: 0 })], rankings, now);
    close(r.expPerHour, 100 / 0.9); close(r.grossGoldPerHour, 3000 / 0.9); close(r.netProfitPerHour, (3000 - 100) / 0.9);
});

test('金土地：产量 +300%、生长缩减 20%、经验 +20%', () => {
    const r = calculateTheoreticalFarmRates([land(1, { plant_yield_bonus: 30000, planting_time_reduction: 2000, plant_exp_bonus: 2000 })], rankings, now);
    close(r.expPerHour, 100 * 1.2 / 0.8); close(r.grossGoldPerHour, 1000 * 4 / 0.8); close(r.netProfitPerHour, (4000 - 100) / 0.8);
});

test('2×2 联合地块只计一次，重复/从属地块不重复累计', () => {
    const master = land(1, { plant_yield_bonus: 10000, planting_time_reduction: 0, plant_exp_bonus: 0 }, { slave_land_ids: [2, 3, 4] });
    const slave = land(2, { plant_yield_bonus: 10000, planting_time_reduction: 0, plant_exp_bonus: 0 }, { master_land_id: 1 });
    const r = calculateTheoreticalFarmRates([master, master, slave], rankings, now);
    assert.equal(r.plantedCount, 1); assert.equal(r.growingCount, 1); close(r.expPerHour, 100);
});

test('可收获作物不计入持续时均，单独累计即时经验', () => {
    const ready = land(1, { plant_yield_bonus: 0, planting_time_reduction: 0, plant_exp_bonus: 2000 }, { plant: { id: plantId, phases: [{ phase: 1, begin_time: now - 100 }, { phase: 6, begin_time: now - 10 }] } });
    const r = calculateTheoreticalFarmRates([ready], rankings, now);
    assert.equal(r.readyCount, 1); assert.equal(r.growingCount, 0); assert.equal(r.expPerHour, 0); close(r.readyExp, 120);
});

test('缺失加成或分析数据时跳过并计数，不伪装成 0 加成', () => {
    const missingBuff = land(1, null);
    const missingAnalytics = land(2, { plant_yield_bonus: 0, planting_time_reduction: 0, plant_exp_bonus: 0 }, { plant: { id: 999999, phases: [{ phase: 1, begin_time: now - 100 }, { phase: 6, begin_time: now + 3600 }] } });
    const r = calculateTheoreticalFarmRates([missingBuff, missingAnalytics], rankings, now);
    assert.equal(r.unknownBuffCount, 1); assert.equal(r.missingAnalyticsCount, 1); assert.equal(r.growingCount, 0); assert.equal(r.expPerHour, 0);
});


test('getTheoreticalFarmRate 使用有效土地快照，过期/换号/经验变化时返回 unavailable', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const raw = land(1, { plant_yield_bonus: 10000, planting_time_reduction: 0, plant_exp_bonus: 0 }, { plant: { id: plantId, phases: [{ phase: 1, begin_time: nowSec - 100 }, { phase: 6, begin_time: nowSec + 3600 }] } });
    rememberLandForecast([raw], { gid: 123, exp: 456 }, getLandForecastRevision());
    const ok = getTheoreticalFarmRate({ gid: 123, exp: 456 }, nowSec);
    assert.equal(ok.available, true); assert.equal(ok.source, 'planted_land_buff'); assert.equal(ok.growingCount, 1); assert.ok(ok.expPerHour > 0); assert.ok(ok.grossGoldPerHour > 0);
    assert.equal(getTheoreticalFarmRate({ gid: 123, exp: 457 }, nowSec).available, false);
    assert.equal(getTheoreticalFarmRate({ gid: 124, exp: 456 }, nowSec).available, false);
    assert.equal(getTheoreticalFarmRate({ gid: 123, exp: 456 }, nowSec + 181).available, false);
});
