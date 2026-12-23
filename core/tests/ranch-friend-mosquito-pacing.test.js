const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const HOST_GID = '88001';
const SELF_GID = '99001';

function loadFriends() {
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const ranches = [1, 2].map(id => ({
        ranch_inst_id: String(id),
        husbandry_type: 1,
        hazards: [],
        animals: [],
        shelves: [],
    }));
    const times = { stroke: 0, putMosquito: 20, release: 0 };
    const delays = [];
    let hazardId = 0;
    const sent = [];
    const makeError = (code, message) => Object.assign(new Error(message), { code });
    const quantity = value => (value === undefined || value === null || value === '' ? '0' : String(value));

    mock('services/ranch/transport', {
        inScene: async work => work({}),
        rpc: async (route, payload) => {
            sent.push({ route, payload });
            if (route === 'enterFriend') return { basic: { gid: payload.host_gid, name: '好友甲' }, homestead_cells: { facilities: [] } };
            if (route === 'leaveFriend') return {};
            if (route === 'animals') return { ranches };
            if (route === 'opTimes') return {
                ops: [
                    { op_id: '11009', remaining_times: times.stroke },
                    { op_id: '11003', remaining_times: times.putMosquito },
                    { op_id: '11008', remaining_times: times.release },
                ],
            };
            if (route === 'putMosquito') {
                const ranch = ranches.find(row => Number(row.ranch_inst_id) === Number(payload.ranch_inst_id));
                ranch.hazards.push({ hazard_id: String(++hazardId), hazard_type: 1, owner: SELF_GID });
                times.putMosquito--;
                return { remaining_times: times.putMosquito, actual_count: '1', hazards: ranch.hazards, rewards: [] };
            }
            throw new Error(`unexpected route ${route}`);
        },
    });
    const realNetwork = require('../dist/utils/network');
    mock('utils/network', {
        ...realNetwork,
        getWs: () => ({}),
        getUserState: () => ({ gid: SELF_GID }),
        networkEvents: { emit: () => {} },
        invalidateGameScene: () => {},
    });
    mock('services/ranch/model', {
        error: makeError,
        positiveId: value => String(value),
        positiveCount: value => Math.floor(Number(value)),
        quantity,
        itemDto: raw => ({ id: Number(raw.id), count: String(raw.count), name: '产物', image: '' }),
        sumItems: items => items,
        signature: items => JSON.stringify(items),
    });
    mock('services/ranch/state', {
        animalDto: raw => ({ id: Number(raw.animal_id), name: '动物' }),
        ranchCareer: async () => null,
    });
    mock('services/ranch/operation-state', {
        forCurrentAccount: () => ({ spend: async (_options, work) => work() }),
    });
    mock('services/stats', { recordOperation: () => {} });
    mock('services/ranch/context', { getAmbientSendContext: () => null, runWithSendContext: async (_ctx, work) => work() });
    mock('utils/utils', {
        getServerTimeSec: () => 1000,
        logWarn: () => {},
        randomDelay: async (min, max) => { delays.push([min, max]); },
    });

    const id = require.resolve('../dist/services/ranch/friends');
    delete require.cache[id];
    return { friends: require(id), ranches, times, delays, sent };
}

test('好友牧场放蚊子默认加入随机节流，按 5 秒切片上限让路并从断点续跑', async () => {
    const { friends, times, delays, sent } = loadFriends();
    assert.equal(friends.RANCH_MOSQUITO_MAX_PER_SLICE, 4);
    assert.equal(friends.RANCH_MOSQUITO_DELAY_MIN_MS, 350);
    assert.equal(friends.RANCH_MOSQUITO_DELAY_MAX_MS, 650);
    assert.equal(friends.RANCH_STROKE_DELAY_MIN_MS, 150);
    assert.equal(friends.RANCH_STROKE_DELAY_MAX_MS, 300);

    const progress = { stealChecked: true, produceChecked: true, cleanChecked: true };
    const enabled = action => action === 'putMosquito';

    const first = await friends.automateFriend(HOST_GID, enabled, () => false, null, progress);
    assert.equal(first.yielded, true, '达到单个切片投放上限后应让路');
    assert.equal(sent.filter(row => row.route === 'putMosquito').length, 4);
    assert.equal(delays.length, 4, '每次成功投放后都应等待随机间隔');
    for (const [min, max] of delays) {
        assert.deepEqual([min, max], [350, 650]);
    }
    assert.equal(progress.pending.length, 1);
    assert.equal(progress.pending[0].ranchId, '2');
    assert.equal(progress.pending[0].remaining, 2);

    const second = await friends.automateFriend(HOST_GID, enabled, () => false, null, progress);
    assert.equal(second.yielded, undefined);
    assert.equal(sent.filter(row => row.route === 'putMosquito').length, 6);
    assert.equal(delays.length, 6);
    assert.equal(times.putMosquito, 14);
    assert.deepEqual(progress.pending, []);
});

test('好友牧场互动节流在朋友服务中保留随机延迟与分片上限', () => {
    const source = fs.readFileSync(path.join(ROOT, 'core/src/services/ranch/friends.ts'), 'utf8');
    assert.match(source, /randomDelay\(RANCH_MOSQUITO_DELAY_MIN_MS, RANCH_MOSQUITO_DELAY_MAX_MS\)/);
    assert.match(source, /randomDelay\(RANCH_STROKE_DELAY_MIN_MS, RANCH_STROKE_DELAY_MAX_MS\)/);
    assert.match(source, /mosquitoPlaced >= maxMosquitoPerSlice/);
});