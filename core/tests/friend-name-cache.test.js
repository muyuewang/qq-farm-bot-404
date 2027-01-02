const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-name-cache-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function loadVisitStrategy(t, accountId) {
    const prevAccountId = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = accountId;
    t.after(() => {
        if (prevAccountId === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccountId;
    });

    const base = '../dist/services/';
    const realRuntimePaths = require('../dist/config/runtime-paths');
    const mocks = {
        '../config/runtime-paths': {
            ...realRuntimePaths,
            getDataDir: () => dir,
            getDataFile: name => path.join(dir, name),
        },
        '../utils/network': {
            networkEvents: new EventEmitter(),
            getUserState: () => ({ gid: 100001, accountId }),
        },
        'close-friend': {
            getCachedCloseFriendMap: () => new Map(),
            ensureCloseFriendViewMap: async () => {},
        },
    };
    const resetKeys = [
        'friend/visit-strategy',
        'friend/pet-cache',
        ...Object.keys(mocks),
    ];
    for (const name of resetKeys) {
        const key = require.resolve(base + name);
        const old = require.cache[key];
        t.after(() => {
            if (old) require.cache[key] = old;
            else delete require.cache[key];
        });
        delete require.cache[key];
        if (mocks[name]) {
            require.cache[key] = { id: key, filename: key, loaded: true, exports: mocks[name] };
        }
    }
    return require(base + 'friend/visit-strategy');
}

test('好友列表缓存落盘后，冷启动未进入好友页时 getFriendsListCacheOnly 也能返回好友昵称', (t) => {
    const accountId = 'acc-cold-start-1';
    const first = loadVisitStrategy(t, accountId);
    assert.deepEqual(first.getFriendsListCacheOnly(), []);

    first.cacheFriendsListFromReply({
        game_friends: [
            { gid: 100001, name: '我自己', level: 50 },
            { gid: 200001, name: '小王', remark: '备注王', avatar_url: 'https://a/1.png', level: 32 },
            { gid: 200002, name: '阿绿', avatar_url: 'https://a/2.png', level: 18 },
        ],
    });
    assert.equal(first.getFriendsListCacheOnly().length, 2);

    // 模拟 worker 重启：清空内存并重新加载模块，不调用 getFriendsList RPC
    const second = loadVisitStrategy(t, accountId);
    const cached = second.getFriendsListCacheOnly();
    assert.equal(cached.length, 2);
    assert.deepEqual(
        cached.map(f => ({ gid: f.gid, name: f.name, level: f.level })),
        [
            { gid: 200002, name: '阿绿', level: 18 },
            { gid: 200001, name: '备注王', level: 32 },
        ],
    );

    // 删除好友时同步清理磁盘缓存
    second.removeFriendFromFriendsListCache(200001);
    const third = loadVisitStrategy(t, accountId);
    assert.deepEqual(
        third.getFriendsListCacheOnly().map(f => f.gid),
        [200002],
    );
});

test('餐厅 getState 通过餐厅专属好友名册解析偷师主机昵称，不再调用农场好友列表', async (t) => {
    let farmFetchCount = 0;
    let rosterFetchCount = 0;
    const calls = [];
    const base = '../dist/services/';
    const mocks = {
        'restaurant/transport': {
            rpc: async (route) => {
                calls.push(`rpc:${route}`);
                if (route === 'get') return { restaurant: { profile: { name: '小馆' } } };
                if (route === 'studyDispatches') {
                    return { records: [{ dispatch_id: 7, host_gid: '300001', dish_id: 1900001, state: 1, plan_study_sec: 3600 }] };
                }
                return {};
            },
            inScene: async (fn) => {
                calls.push('inScene');
                return fn(null);
            },
        },
        'restaurant/friend-roster': {
            getRestaurantFriendRoster: async () => {
                calls.push('getRestaurantFriendRoster');
                rosterFetchCount++;
                return [{ gid: 300001, name: '厨神阿明', avatarUrl: '', level: 40, restaurantLevel: 40, hostType: 0 }];
            },
            getRestaurantFriendRosterCacheOnly: () => [],
            clearRestaurantFriendRosterCache: () => {},
        },
        'restaurant/round': { currentRound: () => null, stopOnGatewayYield: () => false },
        career: { getRestaurantCareerInfo: async () => null },
        '../utils/network': { getUserState: () => ({ gid: 100001 }) },
        '../utils/utils': { logWarn: () => {}, getServerTimeSec: () => 1700000000 },
        friend: {
            getFriendsListCacheOnly: () => [],
            getFriendsList: async () => {
                farmFetchCount++;
                return [];
            },
        },
    };
    const targets = ['restaurant/state', 'restaurant/model', ...Object.keys(mocks)];
    for (const name of targets) {
        const key = require.resolve(base + name);
        const old = require.cache[key];
        t.after(() => {
            if (old) require.cache[key] = old;
            else delete require.cache[key];
        });
        delete require.cache[key];
        if (mocks[name]) {
            require.cache[key] = { id: key, filename: key, loaded: true, exports: mocks[name] };
        }
    }

    const { getState } = require(base + 'restaurant/state');
    const firstState = await getState('overview');
    assert.equal(farmFetchCount, 0, '餐厅不应再调用农场好友列表');
    assert.equal(rosterFetchCount, 1);
    assert.ok(calls.includes('getRestaurantFriendRoster'));
    assert.equal(firstState.friends[0].name, '厨神阿明');
    assert.equal(firstState.studyDispatches[0].hostName, '厨神阿明');
});
