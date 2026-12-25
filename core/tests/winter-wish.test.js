const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadProto, types } = require('../dist/utils/proto');

const ROOT = path.resolve(__dirname, '..');

test('雪乡围炉祈愿协议与配置齐备', async () => {
    await loadProto();
    assert.ok(types.ActivityOperateReply.fields.wish_do, 'ActivityOperateReply 缺少 wish_do 字段');
    assert.equal(types.ActivityOperateReply.fields.wish_do.id, 1852);
    const encoded = types.ActivityOperateReply.encode({
        activity_id: 2026122201,
        operate_type: 106,
        wish_do: {
            normal_rewards: [{ goods_id: 101, items: [{ id: 1056, count: 1 }] }],
            costs: [{ id: 1056, count: 10 }],
            total_wish_count: 3,
            special_progress: 3,
        },
    }).finish();
    const decoded = types.ActivityOperateReply.toObject(types.ActivityOperateReply.decode(encoded), { longs: String });
    assert.equal(decoded.wish_do.total_wish_count, '3');
    assert.equal(decoded.wish_do.special_progress, '3');
    assert.equal(decoded.wish_do.normal_rewards[0].goods_id, '101');
    assert.equal(decoded.wish_do.costs[0].id, '1056');

    const pool = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/gameConfig/WishPoolItemConfig.json'), 'utf8'));
    const params = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/gameConfig/ActivityWishParams.json'), 'utf8'));
    assert.ok(Array.isArray(pool) && pool.length > 0);
    assert.equal(params[0].activity_id, 2026122201);
});