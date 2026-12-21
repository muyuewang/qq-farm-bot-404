const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const protobuf = require('protobufjs');
const root = new protobuf.Root().loadSync(path.join(__dirname, '../src/proto/illustratedpb.proto'), { keepCase: true });
const types = Object.fromEntries(['GetIllustratedListV2Request', 'GetIllustratedListV2Reply', 'GetIllustratedLevelListV2Request', 'GetIllustratedLevelListV2Reply', 'ClaimAllRewardsV2Request', 'ClaimAllRewardsV2Reply'].map(n => [n, root.lookupType(`gamepb.illustratedpb.${n}`)]));
function harness(options = {}) {
    let writes = 0;
    let failRefresh = false;
    const requests = [];
    const mutantList = Array.isArray(options.mutantList) ? options.mutantList : [];
    const levels = [{ level: 28, point_condition: 5530, rewards: [{ id: 1002, count: 200 }], claimed: true }, { level: 29, point_condition: 6010, rewards: [{ id: 1002, count: 200 }], can_claim: true }, { level: 30, point_condition: 6520, rewards: [{ id: 1002, count: 200 }] }];
    const mock = (name, exports) => { const id = require.resolve(`../dist/${name}`); require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock('utils/proto', { types }); mock('utils/utils', { toNum: Number });
    mock('config/gameConfig', { getItemById: id => ({ name: `物品${id}` }), getItemImageById: () => '', getPlantBySeedId: () => null, getPlantByFruitId: () => null, getPlantNameBySeedId: () => '', getIllustratedTypeByParam: () => '', getIllustratedSortByParam: () => 1, getIllustratedBuffsByLevel: () => [], getIllustratedBuffs: () => [], getAllSeeds: () => [] });
    mock('services/farm', { getAvailableSeeds: async () => [] });
    mock('utils/network', { sendMsgAsync: async (_service, method, body) => {
        const req = types[`${method}Request`].decode(body); requests.push({ method, type: req.type, body });
        let reply;
        if (method === 'ClaimAllRewardsV2') { writes++; levels[1].claimed = true; levels[1].can_claim = false; reply = { total_rewards: [{ id: 1002, count: 200 }], claimed_level_ids: [29], current_level: 29 }; }
        else {
            if (failRefresh && writes) throw new Error('offline');
            reply = method === 'GetIllustratedLevelListV2' ? { current_level: 29, total_progress: 6100, level_list: levels } : { type: req.type, current_level: 29, total_progress: 6100, next_level_progress: 6520, list: method === 'GetIllustratedListV2' && req.type === 2 ? mutantList : [] };
        }
        return { body: types[`${method}Reply`].encode(types[`${method}Reply`].fromObject(reply)).finish() };
    } });
    const id = require.resolve('../dist/services/illustrated'); delete require.cache[id];
    return { service: require(id), levels, requests, failRefresh: () => { failRefresh = true; }, writes: () => writes };
}
test('illustrated rewards distinguish claimed, claimable and unmet levels', async () => {
    const h = harness();
    const state = (await h.service.getIllustratedSnapshot()).crop;
    assert.equal(state.progress, 6100);
    assert.equal(state.nextLevelProgress, 6520);
    assert.deepEqual(state.levels.map(v => [v.claimed, v.canClaim]), [[true, false], [false, true], [false, false]]);
    assert.equal(state.levels[1].rewards[0].count, 200);
    assert.equal(state.claimable, true);
    assert.equal(h.requests[0].body.toString('hex'), '08001001');
});
test('illustrated claims use the requested book type and reject duplicate/invalid claims', async () => {
    const h = harness();
    await assert.rejects(h.service.claimIllustratedRewards('1'), /类型无效/);
    const result = await h.service.claimIllustratedRewards(2);
    assert.deepEqual(result.claimedLevels, [29]);
    assert.equal(result.rewards[0].itemId, 1002);
    assert.equal(h.requests.find(v => v.method === 'ClaimAllRewardsV2').body.toString('hex'), '0802');
    await assert.rejects(h.service.claimIllustratedRewards(2), /暂无/);
    assert.equal(h.writes(), 1);
});
test('illustrated claim success survives a subsequent refresh failure', async () => {
    const h = harness(); h.failRefresh();
    const result = await h.service.claimIllustratedRewards(1);
    assert.equal(result.refreshRequired, true);
    assert.equal(result.rewards[0].count, 200);
    assert.equal(h.writes(), 1);
});

test('mutant illustrated statuses read type=2 list and map unlocked by fruit id', async () => {
    const h = harness({ mutantList: [{ fruit_id: 1041353, unlocked: true }, { fruit_id: 1040129, unlocked: false }, { fruit_id: 0, unlocked: false }] });
    const statuses = await h.service.getMutantIllustratedStatuses();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].method, 'GetIllustratedListV2');
    assert.equal(h.requests[0].type, 2);
    assert.deepEqual([...statuses.entries()], [[1041353, true], [1040129, false]]);
});
