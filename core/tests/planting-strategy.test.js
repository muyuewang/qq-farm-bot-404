const test = require('node:test');
const assert = require('node:assert/strict');
const { getPlantingStrategyLabel, sortBagSeedsForPlanting, resolveSeedLandTypes } = require('../dist/services/farm/planting-strategy');
const { getPlantingStrategyLabel: legacyLabel, sortBagSeedsForPlanting: legacySort, resolveSeedLandTypes: legacyLandTypes } = require('../dist/services/farm/planting');

test('种植策略对象集中显示名称并保留未知策略', () => {
  assert.equal(getPlantingStrategyLabel('max_exp'), '最大经验时');
  assert.equal(getPlantingStrategyLabel('custom'), 'custom');
  assert.equal(legacyLabel, getPlantingStrategyLabel);
});

test('背包种子顺序按用户优先级、等级和种子编号稳定排序', () => {
  const seeds = [{ seedId: 9, requiredLevel: 1 }, { seedId: 3, requiredLevel: 8 }, { seedId: 4, requiredLevel: 8 }, { seedId: 7, requiredLevel: 2 }];
  const sorted = sortBagSeedsForPlanting(seeds, [9, 3]);
  assert.deepEqual(sorted.map(seed => seed.seedId), [9, 3, 4, 7]);
  assert.deepEqual(seeds.map(seed => seed.seedId), [9, 3, 4, 7]);
  assert.equal(legacySort, sortBagSeedsForPlanting);
});

test('背包土地类型空值或全选等价于不限制', () => {
  assert.equal(resolveSeedLandTypes({}, 123), null);
  assert.equal(resolveSeedLandTypes({ 123: [] }, 123), null);
  assert.equal(resolveSeedLandTypes({ 123: ['normal', 'gold'] }, 123).length, 2);
  assert.equal(legacyLandTypes, resolveSeedLandTypes);
});
