const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyFeedReceipt } = require('../dist/services/ranch/feed-receipt');

const bag = (count, id = 7003) => ({ virtual_items: [{ id, count }], physical_items: [] });
const balance = (data, id) => ({ total: String(data.virtual_items.find(it => it.id === id)?.count ?? 0) });
const target = { kind: 1, facility_inst_id: '123', target_id: 2 };
const plan = { bucketId: 7003, costItems: [{ count: '600' }], payload: { targets: [{ ranch_inst_id: 123, animal_inst_id: 2 }] } };
const verify = (patch, after) => verifyFeedReceipt(plan, { op_results: [target], deduct_secs: '300', ...patch }, bag('900'), after, balance);

test('core/src/services/ranch/feed-receipt.ts 罐头扣量和回包一致时允许回读失败，回包余量缺失时核对同桶差额与动物目标', () => {
    const expected = { ok: true, used: 300n, remaining: '600' };
    assert.deepEqual(verify({ bucket_remain_secs: '600' }), expected);
    assert.deepEqual(verify({}, bag('600')), expected);
    assert.deepEqual(verify({ bucket_remain_secs: 800 }, bag('600')), expected);
    assert.deepEqual(verify({ deduct_secs: 0, bucket_remain_secs: 900, op_results: [] }, bag('900')),
        { ok: true, used: 0n, remaining: '900' });
});

test('罐头超出预留、桶或目标不匹配、无证据和回读失败都保留待核对', () => {
    for (const [patch, after] of [
        [{}, undefined], [{}, bag('599')], [{}, bag('600', 7004)], [{}, bag(undefined)],
        [{ deduct_secs: 700, bucket_remain_secs: 200 }, bag(200)],
        [{ deduct_secs: 0 }, bag(900)], [{ op_results: [] }, bag(600)],
        [{ op_results: [target, target] }, bag(600)], [{ op_results: [{ ...target, target_id: 3 }] }, bag(600)],
    ]) assert.equal(verify(patch, after).ok, false);
});

test('core/src/services/ranch/actions.ts 喂养复用一次背包回读，无法核实时保留预留并阻止重发', async t => {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ranch-feed-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    process.env.FARM_DATA_DIR = dir;
    process.env.FARM_ACCOUNT_ID = 'feed-fixture';
    const mock = (name, exports) => {
        const id = require.resolve('../dist/' + name);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const animal = { animal_id: 1, ranch_inst_id: '123', animal_inst_id: 2, stage: 1, can_feed: true, infant_ready_at_ms: 2000 };
    const cells = { facilities: [{ instance_id: '123', ranch: { animals: [animal] } }] };
    let reads = 0, writes = 0, remaining = 600;
    mock('config/gameConfig', { getItemImageById: () => '' });
    mock('utils/utils', { getServerTimeSec: () => 1 });
    mock('services/stats', {});
    mock('services/operation-ledger', { recordRanchOperation: () => {} });
    mock('services/ranch/transport', {
        inScene: run => run(cells),
        rpc: async route => {
            assert.equal(route, 'feed');
            writes++;
            require('../dist/services/ranch/context').getAmbientSendContext().onSent('AnimalService', 'FeedAnimal');
            return { deduct_secs: '300', bucket_remain_secs: '0', op_results: [target], ranches: [] };
        },
    });
    mock('services/ranch/state', {
        loadRaw: async () => ({ cells, bag: bag(++reads % 2 ? 900 : remaining) }),
        snapshot: () => ({}), balance,
        resourceBalance: (raw, id) => ({ ...balance(raw.bag, id), resourceKey: 'item:' + id, locked: '0', state: 'known' }),
    });
    require('../dist/services/ranch/model').animalMap.set(1, { infant_sec: 600 });
    const { operate } = require('../dist/services/ranch/actions');
    const book = require('../dist/services/ranch/operation-state').forCurrentAccount();
    const run = () => operate('feed', { all: true, direct: true, bucketType: 2 });
    const result = await run();
    assert.equal(result.bucketRemainingSeconds, '600');
    assert.equal(result.costs[0].count, '300');
    assert.equal(reads, 2);
    assert.equal(book.pending().length, 0);
    remaining = 500;
    await assert.rejects(run(), { code: 'RANCH_RESULT_UNKNOWN', outcomeUnknown: true });
    assert.equal(book.pending().length, 1);
    await assert.rejects(run(), { code: 'PENDING_CONFIRMATION' });
    assert.equal(writes, 2);
});
