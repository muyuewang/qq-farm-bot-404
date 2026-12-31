const test = require('node:test');
// 覆盖 core/src/services/friend/steal-summary-guard.ts 的好友偷菜摘要数据变化保护逻辑。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-steal-summary-guard-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function loadGuardModule(t, accountId) {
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
    };
    const resetKeys = [
        'friend/steal-summary-guard',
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
    return require(base + 'friend/steal-summary-guard');
}

function makeMatureLand(id, plantId, stealable = true) {
    return {
        id,
        unlocked: true,
        level: 1,
        plant: {
            id: plantId,
            name: `作物${plantId}`,
            stealable,
            dry_num: 0,
            weed_owners: [],
            insect_owners: [],
            phases: [{ phase: 6, begin_time: 1000 }],
        },
    };
}

function loadVisitStrategyHarness(t, accountId, options = {}) {
    const prevAccountId = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = accountId;
    t.after(() => {
        if (prevAccountId === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccountId;
    });

    let currentPlantBlacklist = Array.isArray(options.plantBlacklist) ? [...options.plantBlacklist] : [];
    const landsByGid = options.landsByGid || new Map();
    const stealHandler = options.stealHandler || (async (_gid, landIds) => ({ effect: 'confirmed', landIds }));

    const base = '../dist/services/';
    const realRuntimePaths = require('../dist/config/runtime-paths');
    const realStore = require('../dist/models/store');
    const realGameConfig = require('../dist/config/gameConfig');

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
        '../models/store': {
            ...realStore,
            getPlantBlacklist: () => [...currentPlantBlacklist],
            getFriendBlacklist: () => [],
            getStealBlacklist: () => [],
            isAutomationOn: (key) => key === 'friend_steal',
            getAutomation: () => ({}),
        },
        '../config/gameConfig': {
            ...realGameConfig,
            getPlantById: (plantId) => {
                if (Number(plantId) === 1020002) return { id: 1020002, name: '白萝卜', seed_id: 20002, seasons: 1, size: 1 };
                if (Number(plantId) === 1020099) return { id: 1020099, name: '可偷果', seed_id: 20099, seasons: 1, size: 1 };
                return realGameConfig.getPlantById(plantId);
            },
            getPlantName: (plantId) => {
                if (Number(plantId) === 1020002) return '白萝卜';
                if (Number(plantId) === 1020099) return '可偷果';
                return realGameConfig.getPlantName(plantId);
            },
        },
        'close-friend': {
            getCachedCloseFriendMap: () => new Map(),
            ensureCloseFriendViewMap: async () => {},
        },
        career: {
            getCareerInfoOrNull: async () => null,
        },
        warehouse: {
            sellAllFruits: async () => {},
        },
        stats: {
            recordOperation: () => {},
        },
        'friend/api': {
            getAllFriends: async () => ({ game_friends: [] }),
            delFriend: async () => {},
            enterFriendFarm: async (gid) => ({ lands: landsByGid.get(Number(gid)) || [] }),
            leaveFriendFarm: async () => {},
            helpFarming: async () => ({ effect: 'noop', operationCount: 0, landCount: 0, landIds: [], operationLimits: [], dogSkillGiftCount: 0 }),
            stealHarvest: stealHandler,
            checkCanHelp: async () => ({ canHelpPlant: false, canHelpHarvest: false }),
            helpHarvest: async () => {},
            helpPlant: async () => {},
            putInsects: async () => 0,
            putWeeds: async () => 0,
            putInsectsDetailed: async () => ({ ok: 0, failed: [] }),
            putWeedsDetailed: async () => ({ ok: 0, failed: [] }),
        },
    };

    const resetKeys = [
        'friend/visit-strategy',
        'friend/steal-summary-guard',
        'friend/steal-gone-cache',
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

    return {
        visitStrategy: require(base + 'friend/visit-strategy'),
        guard: require(base + 'friend/steal-summary-guard'),
        stealGone: require(base + 'friend/steal-gone-cache'),
        setPlantBlacklist(next) {
            currentPlantBlacklist = [...next];
        },
    };
}

test('steal-summary-guard 持久化压制陈旧 steal_plant_num，并按释放条件正确放行新成熟作物', (t) => {
    const accountId = 'acc-guard-unit-1';
    const gid = 880001;
    const blacklist = [20002, 20003];
    const t0 = 1_700_000_000_000;

    const g1 = loadGuardModule(t, accountId);
    // 首次 GetAll 报 7，尚未实测，直接返回 7
    assert.equal(g1.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0), 7);

    // 实测可偷为 0 后落盘记录基线
    g1.recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist: blacklist, nowMs: t0 + 1000 });
    assert.equal(g1.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 2000), 0);

    // 模拟重启 worker 重新加载模块：磁盘守卫仍然生效
    const g2 = loadGuardModule(t, accountId);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 60_000), 0);

    // 水位线收敛：服务端降为 5 时继续压制为 0，并把水位线下调为 5；随后回升到 7（>5）立即释放
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 5, 0, blacklist, t0 + 120_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 180_000), 7);

    // 再次压制后，验证释放条件：服务端归零 -> 下次非零立即放行
    g2.recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist: blacklist, nowMs: t0 + 181_000 });
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 182_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 0, 0, blacklist, t0 + 183_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 3, 0, blacklist, t0 + 184_000), 3);

    // 验证释放条件：ripe_fruit_id 变化
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 40001, blacklist, t0 + 200_000), 7);
    g2.recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist: blacklist, nowMs: t0 + 201_000 });
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 40001, blacklist, t0 + 202_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 40002, blacklist, t0 + 203_000), 7);

    // 验证释放条件：plantBlacklist 变更
    g2.recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist: blacklist, nowMs: t0 + 210_000 });
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 40002, blacklist, t0 + 211_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 40002, [20003], t0 + 212_000), 7);

    // 验证释放条件：TTL 到期
    g2.recordVerifiedFriendSteal(accountId, gid, 0, { plantBlacklist: blacklist, ttlMs: 30_000, nowMs: t0 + 300_000 });
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 310_000), 0);
    assert.equal(g2.reconcileServerStealNum(accountId, gid, 7, 0, blacklist, t0 + 331_000), 7);
});

test('蔬菜黑名单过滤 7 块地时：详情、手动刷新、45s 同步与重启后均不再回弹「偷取 7」', async (t) => {
    const accountId = 'acc-blacklist-e2e-1';
    const gid = 880001;
    const lands = Array.from({ length: 7 }, (_, i) => makeMatureLand(i + 1, 1020002, true));
    const landsByGid = new Map([[gid, lands]]);
    const getAllReply = {
        game_friends: [
            {
                gid,
                name: '测试好友',
                level: 6,
                plant: { steal_plant_num: 7, ripe_fruit_id: 0, dry_num: 0, weed_num: 0, insect_num: 0 },
            },
        ],
    };

    const h1 = loadVisitStrategyHarness(t, accountId, {
        plantBlacklist: [20002],
        landsByGid,
    });

    // 1. 首次拉列表时服务端报 7
    const initial = h1.visitStrategy.cacheFriendsListFromReply(getAllReply);
    assert.equal(initial[0].plant.stealNum, 7);

    // 2. 展开好友土地详情：summary.stealable 为空，lands 中也不再出现 status='stealable'
    const detail = await h1.visitStrategy.getFriendLandsDetail(gid);
    assert.deepEqual(detail.summary.stealable, []);
    assert.equal(detail.lands.filter(l => l.status === 'stealable').length, 0);
    assert.equal(detail.lands.filter(l => l.stealable).length, 0);
    assert.equal(h1.visitStrategy.getFriendsListCacheOnly()[0].plant.stealNum, 0);

    // 3. 清缓存 + forceSync 重拉 GetAll（仍返回 7）：依然保持 0
    h1.visitStrategy.clearFriendsListCache();
    const refreshed = h1.visitStrategy.cacheFriendsListFromReply(getAllReply);
    assert.equal(refreshed[0].plant.stealNum, 0);

    // 4. 模拟重启 worker / 刷新网页重拉 GetAll（仍返回 7）：依然保持 0
    const h2 = loadVisitStrategyHarness(t, accountId, {
        plantBlacklist: [20002],
        landsByGid,
    });
    const afterRestart = h2.visitStrategy.cacheFriendsListFromReply(getAllReply);
    assert.equal(afterRestart[0].plant.stealNum, 0);

    // 5. 若有第 8 块新成熟作物（steal_plant_num=8），立即放行显示 8
    const moreRipe = h2.visitStrategy.cacheFriendsListFromReply({
        game_friends: [
            {
                gid,
                name: '测试好友',
                level: 6,
                plant: { steal_plant_num: 8, ripe_fruit_id: 0, dry_num: 0, weed_num: 0, insect_num: 0 },
            },
        ],
    });
    assert.equal(moreRipe[0].plant.stealNum, 8);
});

test('手动偷取全部命中 1001040（已被摘走）后：详情与列表同步归零，刷新不回弹', async (t) => {
    const accountId = 'acc-gone-e2e-1';
    const gid = 880001;
    const lands = Array.from({ length: 7 }, (_, i) => makeMatureLand(i + 1, 1020099, true));
    const landsByGid = new Map([[gid, lands]]);
    const getAllReply = {
        game_friends: [
            {
                gid,
                name: '测试好友',
                level: 6,
                plant: { steal_plant_num: 7, ripe_fruit_id: 0, dry_num: 0, weed_num: 0, insect_num: 0 },
            },
        ],
    };

    const h = loadVisitStrategyHarness(t, accountId, {
        plantBlacklist: [],
        landsByGid,
        stealHandler: async () => ({ effect: 'gone', landIds: [] }),
    });

    assert.equal(h.visitStrategy.cacheFriendsListFromReply(getAllReply)[0].plant.stealNum, 7);

    // 点击「偷取 7」：7 块地全部返回 1001040 gone
    const opRes = await h.visitStrategy.doFriendOperation(gid, 'steal');
    assert.equal(opRes.ok, true);
    assert.equal(opRes.count, 0);
    assert.equal(opRes.remainingPlant.stealNum, 0);
    assert.equal(h.visitStrategy.getFriendsListCacheOnly()[0].plant.stealNum, 0);

    // 紧接着展开土地详情：1001040 冷却地块不再标为 stealable
    const detail = await h.visitStrategy.getFriendLandsDetail(gid);
    assert.deepEqual(detail.summary.stealable, []);
    assert.equal(detail.lands.filter(l => l.status === 'stealable').length, 0);

    // 随后刷新 GetAll（服务端仍报 7）：保持 0
    assert.equal(h.visitStrategy.cacheFriendsListFromReply(getAllReply)[0].plant.stealNum, 0);
});

test('自动巡查 visitFriend 进场确认无可偷后，同步修正好友列表缓存并落盘压制', async (t) => {
    const accountId = 'acc-visit-e2e-1';
    const gid = 880001;
    const lands = Array.from({ length: 7 }, (_, i) => makeMatureLand(i + 1, 1020002, true));
    const landsByGid = new Map([[gid, lands]]);
    const getAllReply = {
        game_friends: [
            {
                gid,
                name: '测试好友',
                level: 6,
                plant: { steal_plant_num: 7, ripe_fruit_id: 0, dry_num: 0, weed_num: 0, insect_num: 0 },
            },
        ],
    };

    const h = loadVisitStrategyHarness(t, accountId, {
        plantBlacklist: [20002],
        landsByGid,
    });

    assert.equal(h.visitStrategy.cacheFriendsListFromReply(getAllReply)[0].plant.stealNum, 7);

    const totalActions = { steal: 0, farming: 0, putBug: 0, putWeed: 0, closeHarvest: 0, closePlant: 0 };
    await h.visitStrategy.visitFriend(
        { gid, name: '测试好友', stealNum: 7 },
        totalActions,
        100001,
        accountId,
        { allowSteal: true, allowHelp: false, allowBad: false },
    );

    assert.equal(h.visitStrategy.getFriendsListCacheOnly()[0].plant.stealNum, 0);
    assert.equal(h.visitStrategy.cacheFriendsListFromReply(getAllReply)[0].plant.stealNum, 0);
});
