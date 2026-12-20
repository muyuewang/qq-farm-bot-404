const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeCollections } = require('../dist/services/collections');

// 蜀不胜数（series 3002）的藏品 ID 来自川蜀旅行目录（730011-730016），
// 必须同时出现在 CollectionSeries / CollectionItem / CollectionStarLevelNeed 中，
// 对应配置路径：
// core/src/gameConfig/collections/CollectionSeries.json
// core/src/gameConfig/collections/CollectionItem.json
// core/src/gameConfig/collections/CollectionStarLevelNeed.json
// core/src/gameConfig/collections/CollectionScoreReward.json
// core/src/gameConfig/collections/CollectionPedestal.json
// 否则页面的藏品实时状态映射找不到对应条目，已激活的藏品会回退显示成未激活且无法展示/升星。
test('藏品配置包含蜀不胜数系列，已激活藏品可显示展示与升星信息', () => {
    const reply = {
        details: [{
            category: 1,
            current_score: 300,
            claimed_reward_score: 0,
            pedestals: [{ pedestal_id: '610100', is_new: false }],
            wished: [],
            collections: [
                { collection_id: '730011', star_level: 1, own_count: '0', is_new: true },
            ],
        }],
        display_slots: [{
            slot_type: 1,
            display: { category: 1, item_id: '730011', pedestal_id: '610100' },
        }],
    };

    const snapshot = normalizeCollections(reply);
    const series = snapshot.series.find(row => row.id === 3002);
    assert.ok(series, '应包含蜀不胜数系列');
    assert.equal(series.name, '蜀不胜数');
    assert.equal(series.items.length, 6);
    assert.equal(series.totalCount, 6);

    const activated = series.items.find(item => item.id === 730011);
    assert.ok(activated, '应包含 730011 麻到成功');
    assert.equal(activated.name, '麻到成功');
    assert.equal(activated.starLevel, 1);
    assert.equal(activated.activated, true);
    assert.equal(activated.unlocked, true);
    assert.equal(activated.displayed, true);
    assert.deepEqual(snapshot.display, { itemId: '730011', pedestalId: '610100' });
    // 已激活 1 星、无剩余本体：可以展示，但还不能继续升星。
    assert.equal(activated.canUpgrade, false);
    assert.equal(activated.nextStarCosts.length, 2);
    assert.equal(String(activated.nextStarCosts.find(cost => cost.itemId === 730011).count), '2');
    assert.equal(String(activated.nextStarCosts.find(cost => cost.itemId === 1001).count), '5000000');

    const missing = series.items.find(item => item.id === 730012);
    assert.equal(missing.name, '京彩亮相');
    assert.equal(missing.activated, false);
    assert.equal(missing.unlocked, false);
    assert.equal(missing.canUpgrade, false);
    assert.deepEqual(missing.requirements, ['尚未获得该藏品']);
});