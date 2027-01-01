const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadProto, types } = require('../dist/utils/proto');
const transport = require('../dist/services/restaurant/transport');
const currencyLedger = require('../dist/services/currency-ledger');
const {
    autoUpgradeFacilities,
    resetUpgradeGate,
    buildFacilitySignature,
    parseUpgradeCondition,
    parseItemsNeed,
    getFurnitureMaxLevel,
    getFurnitureUpgradeNeed,
    findNextFurnitureUpgrade,
    DEFAULT_COOLDOWN_MS,
} = require('../dist/services/restaurant/auto-upgrade');
const { makeGuard } = require('../dist/services/restaurant/auto-budget');
const { withRound } = require('../dist/services/restaurant/round');
const network = require('../dist/utils/network');
const actions = require('../dist/services/restaurant/actions');
const { CONFIG } = require('../dist/config/config');
const levelConfig = require('../src/gameConfig/restaurant/RestaurantFurnitureLevel.json');
const needConfig = require('../src/gameConfig/restaurant/RestaurantFurnitureLevelNeed.json');

function makeSnapshot({
    restLevel = 20,
    coins = 2_000_000,
    placements = [],
    owned = [],
} = {}) {
    return {
        exists: true,
        info: { level: restLevel, name: '测试餐厅' },
        decor: { level: 5, score: 500, totalScore: 500 },
        bag: {
            bagType: 3,
            allItems: [{ itemId: 1034, name: '美食金币', count: coins, realCount: coins }],
            virtualItems: [{ itemId: 1034, name: '美食金币', count: coins, realCount: coins }],
        },
        layout: {
            layoutId: 1,
            placements,
        },
        build: {
            owned,
        },
    };
}

function makeTable(instanceId, level = 1) {
    return {
        instanceId,
        furnitureCfgId: 18010001,
        itemId: 18010001,
        furnitureType: '桌椅',
        furnitureTypeCode: 1,
        level,
    };
}

function makeStove(instanceId, level = 1) {
    return {
        instanceId,
        furnitureCfgId: 18020001,
        itemId: 18020001,
        furnitureType: '灶台',
        furnitureTypeCode: 2,
        level,
    };
}

function makeDecor(instanceId, typeCode, furnitureType, itemId) {
    return {
        instanceId,
        furnitureCfgId: itemId,
        itemId,
        furnitureType,
        furnitureTypeCode: typeCode,
        level: 1,
    };
}

function makeMockGuard(initialCoins, opts = {}) {
    let coins = initialCoins;
    const performs = [];
    return {
        performs,
        async availableCoins() {
            return coins;
        },
        async perform(spec, fn) {
            performs.push(spec);
            if (opts.blockPerform) return null;
            if (spec.amount > coins) return null;
            const res = await fn();
            coins = Math.max(0, coins - spec.amount);
            return res;
        },
        finish() {},
    };
}

function makeTempAccount(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qq-farm-upgrade-${name}-`));
    const prevDataDir = CONFIG.dataDir;
    const prevAccountId = process.env.FARM_ACCOUNT_ID;
    CONFIG.dataDir = dir;
    process.env.FARM_ACCOUNT_ID = `test-${name}`;
    return () => {
        CONFIG.dataDir = prevDataDir;
        if (prevAccountId === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccountId;
        fs.rmSync(dir, { recursive: true, force: true });
    };
}

test('1. protobuf 协议编解码往返、路由注册与流水归因核对', async () => {
    await loadProto();
    const Req = types.RestaurantUpgradeFurnitureRequest;
    const Rep = types.RestaurantUpgradeFurnitureReply;
    assert.ok(Req, '应自动注册 RestaurantUpgradeFurnitureRequest');
    assert.ok(Rep, '应自动注册 RestaurantUpgradeFurnitureReply');

    // 验证字段号与官方 restaurantpb.ts 完全一致
    assert.equal(Req.fields.instance_id.id, 1);
    assert.equal(Rep.fields.furniture.id, 1);
    assert.equal(Rep.fields.cost.id, 2);
    assert.equal(Rep.fields.score_change.id, 3);

    const reqBytes = Req.encode(Req.fromObject({ instance_id: 123456 })).finish();
    const reqDecoded = Req.decode(reqBytes);
    assert.equal(Number(reqDecoded.instance_id), 123456);

    const repBytes = Rep.encode(Rep.fromObject({
        furniture: {
            instance_id: 123456,
            item_id: 18010001,
            level: 2,
            buffs: [{ cfg_id: 30001, type: 1, effect_value: 800 }],
        },
        cost: { id: 1034, count: 100000 },
        score_change: {
            before: { total_score: 500, decor_level: 5 },
            after: { total_score: 520, decor_level: 5 },
        },
    })).finish();
    const repDecoded = Rep.decode(repBytes);
    assert.equal(Number(repDecoded.furniture.instance_id), 123456);
    assert.equal(Number(repDecoded.furniture.level), 2);
    assert.equal(Number(repDecoded.furniture.buffs[0].cfg_id), 30001);
    assert.equal(Number(repDecoded.cost.id), 1034);
    assert.equal(Number(repDecoded.cost.count), 100000);
    assert.equal(Number(repDecoded.score_change.before.total_score), 500);
    assert.equal(Number(repDecoded.score_change.after.total_score), 520);

    // 路由与流水归因
    assert.deepEqual(transport.ROUTES.upgradeFurniture, [
        'restaurantpb.RestaurantBuildService',
        'UpgradeFurniture',
        'RestaurantUpgradeFurnitureRequest',
        'RestaurantUpgradeFurnitureReply',
    ]);
    const attr = currencyLedger.describeMethod('gamepb.restaurantpb.RestaurantBuildService', 'UpgradeFurniture');
    assert.equal(attr.label, '升级餐厅设施');
});

test('2. 官方配置表校验：10 条等级 + 152 条消耗全为 1034 美食金币且解析准确', () => {
    assert.equal(levelConfig.length, 10);
    assert.equal(needConfig.length, 152);
    assert.equal(getFurnitureMaxLevel('桌椅'), 5);
    assert.equal(getFurnitureMaxLevel('灶台'), 5);
    assert.equal(getFurnitureMaxLevel('地毯'), 1);

    for (const row of needConfig) {
        const parsed = getFurnitureUpgradeNeed(row.furniture_type, row.level, row.count);
        assert.ok(parsed, `应能查到 ${row.furniture_type} Lv.${row.level} #${row.count}`);
        assert.equal(parsed.coinOnly, true, `配置 ${row.furniture_type} Lv.${row.level} #${row.count} 应仅含 1034 美食金币`);
        assert.ok(parsed.coinCost > 0);
        assert.ok(parsed.requiredRestaurantLevel > 0);
    }

    assert.deepEqual(parseUpgradeCondition('餐厅等级:12'), { requiredRestaurantLevel: 12 });
    assert.deepEqual(parseItemsNeed('1034:100000'), [{ itemId: 1034, amount: 100000 }]);

    // 核对官方关键节点
    assert.equal(getFurnitureUpgradeNeed('桌椅', 2, 1).requiredRestaurantLevel, 12);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 2, 1).coinCost, 100000);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 2, 3).requiredRestaurantLevel, 16);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 2, 3).coinCost, 201000);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 2, 4).requiredRestaurantLevel, 18);
    assert.equal(getFurnitureUpgradeNeed('灶台', 2, 1).requiredRestaurantLevel, 15);
    assert.equal(getFurnitureUpgradeNeed('灶台', 2, 1).coinCost, 241000);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 3, 1).requiredRestaurantLevel, 27);
    assert.equal(getFurnitureUpgradeNeed('桌椅', 3, 1).coinCost, 820000);
    assert.equal(getFurnitureUpgradeNeed('灶台', 3, 1).requiredRestaurantLevel, 30);
    assert.equal(getFurnitureUpgradeNeed('灶台', 3, 1).coinCost, 991000);
});

test('3. count 递增校验：16 级餐厅 4 张 Lv.1 桌椅自动连升 3 张并在第 4 张（需 18 级）自动停止', async () => {
    resetUpgradeGate('count-test');
    const calls = [];
    const levels = new Map([[101, 1], [102, 1], [103, 1], [104, 1]]);
    const snapshot = makeSnapshot({
        restLevel: 16,
        coins: 1_000_000,
        placements: [makeTable(101, 1), makeTable(102, 1), makeTable(103, 1), makeTable(104, 1)],
    });
    const guard = makeMockGuard(1_000_000);

    const res = await autoUpgradeFacilities(snapshot, { restaurant_coin_limit: 0, restaurant_max_actions: 30 }, guard, {
        accountKey: 'count-test',
        now: () => 1_000_000,
        operateRestaurant: async (action, payload) => {
            calls.push({ action, payload });
            assert.equal(action, 'upgradeFurniture');
            const nextLv = (levels.get(payload.instanceId) || 1) + 1;
            levels.set(payload.instanceId, nextLv);
            const expectedCosts = [100000, 100000, 201000];
            const cost = expectedCosts[calls.length - 1];
            return {
                status: 'confirmed',
                furniture: { instanceId: payload.instanceId, itemId: 18010001, level: nextLv },
                costs: [{ itemId: 1034, name: '美食金币', amount: cost }],
            };
        },
    });

    assert.equal(res.changed, true);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map(c => c.payload.instanceId), [101, 102, 103]);
    assert.match(res.detail, /已升级桌椅 ×3（Lv\.1→2）/);
    assert.match(res.detail, /共消耗美食金币 ×401000/);

    // 若仓库中另有 1 张未摆放的 Lv.2 桌椅，应计入 alreadyAtOrAbove（count 从 2 起算）
    const nextScan = findNextFurnitureUpgrade([
        { instanceId: 201, itemId: 18010001, furnitureType: '桌椅', typeCode: 1, level: 1, placed: true },
        { instanceId: 299, itemId: 18010001, furnitureType: '桌椅', typeCode: 1, level: 2, placed: false },
    ], 14, 500_000, 0);
    assert.equal(nextScan.candidate.instanceId, 201);
    assert.equal(nextScan.candidate.countIndex, 2);
    assert.equal(nextScan.candidate.requiredRestaurantLevel, 14);
});

test('4. 跨级连升：30 级餐厅金币充足时，桌椅与灶台自动从 Lv.1→Lv.2 继续连升至 Lv.3', async () => {
    resetUpgradeGate('cross-level');
    const calls = [];
    const levels = new Map([[301, 1], [302, 1]]);
    const snapshot = makeSnapshot({
        restLevel: 30,
        coins: 5_000_000,
        placements: [makeTable(301, 1), makeStove(302, 1)],
    });
    const guard = makeMockGuard(5_000_000);

    const res = await autoUpgradeFacilities(snapshot, { restaurant_coin_limit: 0, restaurant_max_actions: 30 }, guard, {
        accountKey: 'cross-level',
        now: () => 2_000_000,
        operateRestaurant: async (action, payload) => {
            calls.push({ action, instanceId: payload.instanceId });
            assert.equal(action, 'upgradeFurniture');
            const prev = levels.get(payload.instanceId) || 1;
            const next = prev + 1;
            levels.set(payload.instanceId, next);
            const need = getFurnitureUpgradeNeed(payload.instanceId === 301 ? '桌椅' : '灶台', next, 1);
            return {
                status: 'confirmed',
                furniture: { instanceId: payload.instanceId, level: next },
                costs: [{ itemId: 1034, name: '美食金币', amount: need.coinCost }],
            };
        },
    });

    assert.equal(res.changed, true);
    // 顺序应先完成全部 Lv.1→2（桌椅 100k < 灶台 241k），再完成全部 Lv.2→3（桌椅 820k < 灶台 991k）
    assert.deepEqual(calls.map(c => c.instanceId), [301, 302, 301, 302]);
    assert.equal(levels.get(301), 3);
    assert.equal(levels.get(302), 3);
    assert.match(res.detail, /桌椅 ×1（Lv\.1→2）/);
    assert.match(res.detail, /灶台 ×1（Lv\.1→2）/);
    assert.match(res.detail, /桌椅 ×1（Lv\.2→3）/);
    assert.match(res.detail, /灶台 ×1（Lv\.2→3）/);
    assert.match(res.detail, /共消耗美食金币 ×2152000/);
});

test('5. 绝对零装修：场上有地毯/摆件/墙饰/招牌/出餐台/学艺台时，绝不调用 planAutoDecor 或 saveLayout', async () => {
    resetUpgradeGate('zero-decor');
    const calledActions = [];
    const snapshot = makeSnapshot({
        restLevel: 15,
        coins: 1_000_000,
        placements: [
            makeTable(401, 1),
            makeStove(402, 1),
            makeDecor(403, 3, '出餐台', 18030001),
            makeDecor(404, 7, '学艺台', 18070001),
            makeDecor(405, 8, '地毯', 18080001),
            makeDecor(406, 9, '摆件', 18090001),
            makeDecor(407, 10, '墙饰', 18100001),
            makeDecor(408, 11, '招牌', 18110001),
        ],
    });
    const guard = makeMockGuard(1_000_000);

    const res = await autoUpgradeFacilities(snapshot, { restaurant_coin_limit: 0, restaurant_max_actions: 30 }, guard, {
        accountKey: 'zero-decor',
        now: () => 3_000_000,
        operateRestaurant: async (action, payload) => {
            calledActions.push({ action, instanceId: payload?.instanceId });
            assert.notEqual(action, 'planAutoDecor');
            assert.notEqual(action, 'saveLayout');
            assert.equal(action, 'upgradeFurniture');
            return {
                status: 'confirmed',
                furniture: { instanceId: payload.instanceId, level: 2 },
                costs: [{ itemId: 1034, name: '美食金币', amount: payload.instanceId === 401 ? 100000 : 241000 }],
            };
        },
    });

    assert.equal(res.changed, true);
    assert.deepEqual(calledActions, [
        { action: 'upgradeFurniture', instanceId: 401 },
        { action: 'upgradeFurniture', instanceId: 402 },
    ]);
});

test('6. 端到端集成：真实 makeGuard + 真实 actions.operate(upgradeFurniture)（默认不限额、保留额、单次/每日上限、冷却与重检、服务端拒绝）', async () => {
    await loadProto();
    const cleanup = makeTempAccount('e2e');
    const prevSend = network.sendMsgAsync;
    const prevGetUserState = network.getUserState;
    const prevGetWs = network.getWs;
    const prevLoginScene = network.loginGameScene;

    const sentRpcs = [];
    const serverLevels = new Map([[501, 1], [502, 1], [503, 1]]);
    let rejectNext = false;

    try {
        network.getUserState = () => ({ gid: '900001', globalSceneId: 3, unlockedSceneIds: [1, 3] });
        network.getWs = () => ({ readyState: 1 });
        network.loginGameScene = async () => null;
        network.sendMsgAsync = async (service, method, body) => {
            sentRpcs.push({ service, method });
            assert.equal(service, 'gamepb.restaurantpb.RestaurantBuildService');
            assert.equal(method, 'UpgradeFurniture');
            if (rejectNext) {
                rejectNext = false;
                const err = new Error('条件不满足 (code=1054201)');
                err.name = 'GatewayError';
                err.code = 1054201;
                err.serviceName = service;
                err.methodName = method;
                throw err;
            }
            const req = types.RestaurantUpgradeFurnitureRequest.decode(body);
            const id = Number(req.instance_id);
            const nextLv = (serverLevels.get(id) || 1) + 1;
            serverLevels.set(id, nextLv);
            const cost = id === 503 ? 241000 : 100000;
            const replyBody = types.RestaurantUpgradeFurnitureReply.encode(
                types.RestaurantUpgradeFurnitureReply.fromObject({
                    furniture: {
                        instance_id: id,
                        item_id: id === 503 ? 18020001 : 18010001,
                        level: nextLv,
                        buffs: [{ cfg_id: id === 503 ? 40001 : 30001, type: 1, effect_value: 800 }],
                    },
                    cost: { id: 1034, count: cost },
                    score_change: {
                        before: { total_score: 500, decor_level: 5 },
                        after: { total_score: 510, decor_level: 5 },
                    },
                }),
            ).finish();
            return { body: replyBody };
        };

        // 6a. 默认不限额 + 最低保留额保护（余额 250,000，保留 100,000 → 可用 150,000，只能升 1 张 100k 桌椅）
        resetUpgradeGate('e2e-a');
        const autoReserve = {
            restaurant_coin_reserve: 100_000,
            restaurant_coin_limit: 0,
            restaurant_coin_daily: 0,
            restaurant_max_actions: 30,
        };
        const snapReserve = makeSnapshot({
            restLevel: 15,
            coins: 250_000,
            placements: [makeTable(501, 1), makeTable(502, 1), makeStove(503, 1)],
        });
        const resA = await withRound({
            auto: autoReserve,
            deadline: Date.now() + 60_000,
            valid: () => true,
            writes: 0,
            prices: new Map(),
            balances: new Map(),
            reason: '',
        }, async () => {
            const guard = makeGuard(autoReserve, snapReserve);
            return autoUpgradeFacilities(snapReserve, autoReserve, guard, {
                accountKey: 'e2e-a',
                now: () => 10_000,
                operateRestaurant: actions.operate,
            });
        });
        assert.equal(resA.changed, true);
        assert.equal(sentRpcs.length, 1);
        assert.equal(serverLevels.get(501), 2);
        assert.equal(serverLevels.get(502), 1);

        // 6b. 冷却期内余额未增长应跳过，余额增长后立刻重检并升第 2 张桌椅
        const snapSameCoin = makeSnapshot({
            restLevel: 15,
            coins: 150_000,
            placements: [makeTable(501, 2), makeTable(502, 1), makeStove(503, 1)],
        });
        const resSkip = await autoUpgradeFacilities(snapSameCoin, autoReserve, makeMockGuard(50_000), {
            accountKey: 'e2e-a',
            now: () => 20_000,
            operateRestaurant: actions.operate,
        });
        assert.equal(resSkip.changed, false);
        assert.match(resSkip.detail, /冷却期内跳过/);

        const snapMoreCoin = makeSnapshot({
            restLevel: 15,
            coins: 300_000,
            placements: [makeTable(501, 2), makeTable(502, 1), makeStove(503, 1)],
        });
        const resB = await withRound({
            auto: autoReserve,
            deadline: Date.now() + 60_000,
            valid: () => true,
            writes: 0,
            prices: new Map(),
            balances: new Map(),
            reason: '',
        }, async () => {
            const guard = makeGuard(autoReserve, snapMoreCoin);
            return autoUpgradeFacilities(snapMoreCoin, autoReserve, guard, {
                accountKey: 'e2e-a',
                now: () => 25_000,
                operateRestaurant: actions.operate,
            });
        });
        assert.equal(resB.changed, true);
        assert.equal(serverLevels.get(502), 2);

        // 6c. 单次上限 restaurant_coin_limit=150,000 拦截 241,000 的灶台
        resetUpgradeGate('e2e-c');
        const autoLimit = {
            restaurant_coin_reserve: 0,
            restaurant_coin_limit: 150_000,
            restaurant_coin_daily: 0,
            restaurant_max_actions: 30,
        };
        const snapStoveOnly = makeSnapshot({
            restLevel: 15,
            coins: 500_000,
            placements: [makeTable(501, 2), makeTable(502, 2), makeStove(503, 1)],
        });
        const resLimit = await withRound({
            auto: autoLimit,
            deadline: Date.now() + 60_000,
            valid: () => true,
            writes: 0,
            prices: new Map(),
            balances: new Map(),
            reason: '',
        }, async () => {
            const guard = makeGuard(autoLimit, snapStoveOnly);
            return autoUpgradeFacilities(snapStoveOnly, autoLimit, guard, {
                accountKey: 'e2e-c',
                now: () => 30_000,
                operateRestaurant: actions.operate,
            });
        });
        assert.equal(resLimit.changed, false);
        assert.equal(serverLevels.get(503), 1);

        // 6d. 服务端拒绝安全跳过并进入冷却，不抛错、不死循环；餐厅升级后打破冷却重检
        resetUpgradeGate('e2e-d');
        rejectNext = true;
        const autoOpen = {
            restaurant_coin_reserve: 0,
            restaurant_coin_limit: 0,
            restaurant_coin_daily: 0,
            restaurant_max_actions: 30,
        };
        const resErr = await withRound({
            auto: autoOpen,
            deadline: Date.now() + 60_000,
            valid: () => true,
            writes: 0,
            prices: new Map(),
            balances: new Map(),
            reason: '',
        }, async () => {
            const guard = makeGuard(autoOpen, snapStoveOnly);
            return autoUpgradeFacilities(snapStoveOnly, autoOpen, guard, {
                accountKey: 'e2e-d',
                now: () => 40_000,
                operateRestaurant: actions.operate,
            });
        });
        assert.equal(resErr.changed, false);
        assert.match(resErr.detail, /被服务端拒绝/);

        // 餐厅升级（15 → 16）打破错误冷却并成功升级灶台
        const snapLevelUp = makeSnapshot({
            restLevel: 16,
            coins: 500_000,
            placements: [makeTable(501, 2), makeTable(502, 2), makeStove(503, 1)],
        });
        const resAfterLevelUp = await withRound({
            auto: autoOpen,
            deadline: Date.now() + 60_000,
            valid: () => true,
            writes: 0,
            prices: new Map(),
            balances: new Map(),
            reason: '',
        }, async () => {
            const guard = makeGuard(autoOpen, snapLevelUp);
            return autoUpgradeFacilities(snapLevelUp, autoOpen, guard, {
                accountKey: 'e2e-d',
                now: () => 41_000,
                operateRestaurant: actions.operate,
            });
        });
        assert.equal(resAfterLevelUp.changed, true);
        assert.equal(serverLevels.get(503), 2);
    } finally {
        network.sendMsgAsync = prevSend;
        network.getUserState = prevGetUserState;
        network.getWs = prevGetWs;
        network.loginGameScene = prevLoginScene;
        cleanup();
    }
});

test('7. 当前等级已达可升上限：首轮 notify=true 提示解锁等级，24h 跨冷却仍暂停（notify=false/0 RPC），升至解锁等级立刻唤醒', async () => {
    resetUpgradeGate('cap-pause');
    let rpcCount = 0;
    const placements = [makeTable(701, 2), makeTable(702, 2), makeTable(703, 2), makeTable(704, 1)];
    const auto = { restaurant_coin_limit: 0, restaurant_max_actions: 30 };
    const t0 = 1_700_000_000_000;

    // 1) restLevel=16：第 4 张桌椅升 Lv.2 需 Lv.18 → changed=false, notify=true, 0 RPC
    const res1 = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 16, coins: 2_000_000, placements }),
        auto,
        makeMockGuard(2_000_000),
        {
            accountKey: 'cap-pause',
            now: () => t0,
            operateRestaurant: async () => {
                rpcCount += 1;
                return { status: 'confirmed' };
            },
        },
    );
    assert.equal(res1.changed, false);
    assert.equal(res1.notify, true);
    assert.equal(rpcCount, 0);
    assert.match(res1.detail, /Lv\.16/);
    assert.match(res1.detail, /Lv\.18/);

    // 2) restLevel=16 与 restLevel=17 即使推进 24 小时（远超 DEFAULT_COOLDOWN_MS），仍跳过且 notify=false, 0 RPC
    const t24h = t0 + 24 * 60 * 60_000;
    assert.ok(t24h - t0 > DEFAULT_COOLDOWN_MS);
    for (const lv of [16, 17]) {
        const resSkip = await autoUpgradeFacilities(
            makeSnapshot({ restLevel: lv, coins: 2_000_000, placements }),
            auto,
            makeMockGuard(2_000_000),
            {
                accountKey: 'cap-pause',
                now: () => t24h + lv * 1000,
                operateRestaurant: async () => {
                    rpcCount += 1;
                    return { status: 'confirmed' };
                },
            },
        );
        assert.equal(resSkip.changed, false);
        assert.equal(resSkip.notify, false);
        assert.equal(rpcCount, 0);
        assert.match(resSkip.detail, /Lv\.18/);
    }

    // 3) 餐厅升至 Lv.18 后立刻唤醒，成功升级第 4 张桌椅，并在门控中记录下一次解锁等级
    const upgradedIds = [];
    const resWake = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 18, coins: 2_000_000, placements }),
        auto,
        makeMockGuard(2_000_000),
        {
            accountKey: 'cap-pause',
            now: () => t24h + 60_000,
            operateRestaurant: async (action, payload) => {
                rpcCount += 1;
                assert.equal(action, 'upgradeFurniture');
                upgradedIds.push(payload.instanceId);
                return {
                    status: 'confirmed',
                    furniture: { instanceId: payload.instanceId, itemId: 18010001, level: 2 },
                    costs: [{ itemId: 1034, name: '美食金币', amount: 241000 }],
                };
            },
        },
    );
    assert.equal(resWake.changed, true);
    assert.deepEqual(upgradedIds, [704]);
    assert.equal(rpcCount, 1);
    assert.match(resWake.detail, /Lv\.27/);

    // 升级后快照中 4 张均为 Lv.2，继续停在 Lv.18 应立即跳过（0 RPC）
    const placementsAfter = [makeTable(701, 2), makeTable(702, 2), makeTable(703, 2), makeTable(704, 2)];
    const resAfter = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 18, coins: 2_000_000, placements: placementsAfter }),
        auto,
        makeMockGuard(2_000_000),
        {
            accountKey: 'cap-pause',
            now: () => t24h + 120_000,
            operateRestaurant: async () => {
                rpcCount += 1;
                return { status: 'confirmed' };
            },
        },
    );
    assert.equal(resAfter.changed, false);
    assert.equal(resAfter.notify, false);
    assert.equal(rpcCount, 1);
    assert.match(resAfter.detail, /Lv\.27/);
});

test('8. 单轮升满当前等级上限后记录升级后 facilitySignature，下一轮同等级快照立刻跳过（0 RPC）', async () => {
    resetUpgradeGate('after-sig');
    let rpcCount = 0;
    const auto = { restaurant_coin_limit: 0, restaurant_max_actions: 30 };
    const t0 = 1_700_100_000_000;

    const snapBefore = makeSnapshot({
        restLevel: 16,
        coins: 2_000_000,
        placements: [makeTable(801, 1), makeTable(802, 1), makeTable(803, 1), makeTable(804, 1)],
    });
    const res1 = await autoUpgradeFacilities(snapBefore, auto, makeMockGuard(2_000_000), {
        accountKey: 'after-sig',
        now: () => t0,
        operateRestaurant: async (_action, payload) => {
            rpcCount += 1;
            const costs = [100000, 100000, 201000];
            return {
                status: 'confirmed',
                furniture: { instanceId: payload.instanceId, itemId: 18010001, level: 2 },
                costs: [{ itemId: 1034, name: '美食金币', amount: costs[rpcCount - 1] || 100000 }],
            };
        },
    });
    assert.equal(res1.changed, true);
    assert.equal(rpcCount, 3);
    assert.match(res1.detail, /待餐厅升至 Lv\.18 后自动继续/);

    // 下一轮传入升级后的快照（801~803 为 Lv.2，804 仍为 Lv.1）且仍为 Lv.16，应直接命中门控跳过
    const snapAfter = makeSnapshot({
        restLevel: 16,
        coins: 1_599_000,
        placements: [makeTable(801, 2), makeTable(802, 2), makeTable(803, 2), makeTable(804, 1)],
    });
    assert.equal(
        buildFacilitySignature([
            { instanceId: 801, itemId: 18010001, furnitureType: '桌椅', typeCode: 1, level: 2, placed: true },
            { instanceId: 804, itemId: 18010001, furnitureType: '桌椅', typeCode: 1, level: 1, placed: true },
            { instanceId: 899, itemId: 18010001, furnitureType: '桌椅', typeCode: 1, level: 1, placed: false },
        ]),
        '801:1:2,804:1:1',
    );
    const res2 = await autoUpgradeFacilities(snapAfter, auto, makeMockGuard(1_599_000), {
        accountKey: 'after-sig',
        now: () => t0 + 48 * 60 * 60_000,
        operateRestaurant: async () => {
            rpcCount += 1;
            return { status: 'confirmed' };
        },
    });
    assert.equal(res2.changed, false);
    assert.equal(res2.notify, false);
    assert.equal(rpcCount, 3);
});

test('9. 在店桌椅与灶台均已 Lv.5 满级时单次提示并跨冷却保持暂停，新增摆放 Lv.1 设施后立刻唤醒', async () => {
    resetUpgradeGate('full-lv5');
    let rpcCount = 0;
    const auto = { restaurant_coin_limit: 0, restaurant_max_actions: 30 };
    const t0 = 1_700_200_000_000;
    const maxedPlacements = [makeTable(901, 5), makeStove(902, 5)];

    const res1 = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 50, coins: 5_000_000, placements: maxedPlacements }),
        auto,
        makeMockGuard(5_000_000),
        {
            accountKey: 'full-lv5',
            now: () => t0,
            operateRestaurant: async () => {
                rpcCount += 1;
                return { status: 'confirmed' };
            },
        },
    );
    assert.equal(res1.changed, false);
    assert.equal(res1.notify, true);
    assert.equal(rpcCount, 0);
    assert.match(res1.detail, /Lv\.5/);

    // 超过冷却期（+24h）仍保持暂停
    const resPaused = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 50, coins: 5_000_000, placements: maxedPlacements }),
        auto,
        makeMockGuard(5_000_000),
        {
            accountKey: 'full-lv5',
            now: () => t0 + 24 * 60 * 60_000,
            operateRestaurant: async () => {
                rpcCount += 1;
                return { status: 'confirmed' };
            },
        },
    );
    assert.equal(resPaused.changed, false);
    assert.equal(resPaused.notify, false);
    assert.equal(rpcCount, 0);

    // 新增摆放 1 张 Lv.1 桌椅后立刻唤醒并执行升级
    const withNewTable = [...maxedPlacements, makeTable(903, 1)];
    const levels = new Map([[903, 1]]);
    const resWake = await autoUpgradeFacilities(
        makeSnapshot({ restLevel: 50, coins: 5_000_000, placements: withNewTable }),
        auto,
        makeMockGuard(5_000_000),
        {
            accountKey: 'full-lv5',
            now: () => t0 + 24 * 60 * 60_000 + 5_000,
            operateRestaurant: async (action, payload) => {
                rpcCount += 1;
                assert.equal(action, 'upgradeFurniture');
                assert.equal(payload.instanceId, 903);
                const nextLv = (levels.get(903) || 1) + 1;
                levels.set(903, nextLv);
                return {
                    status: 'confirmed',
                    furniture: { instanceId: 903, itemId: 18010001, level: nextLv },
                    costs: [{ itemId: 1034, name: '美食金币', amount: 100000 }],
                };
            },
        },
    );
    assert.equal(resWake.changed, true);
    assert.ok(rpcCount >= 1);
    assert.ok((levels.get(903) || 1) > 1);
});
