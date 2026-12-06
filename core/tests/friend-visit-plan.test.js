const assert = require('node:assert/strict');
const test = require('node:test');

const { buildFriendVisitPlan } = require('../dist/services/friend/visit-plan');

function friend(gid, extra = {}) {
    const { level = 10, steal = 0, dry = 0, weed = 0, insect = 0, name = `f${gid}`, ripeTime = 0, ripeFruitId = 0 } = extra;
    return {
        gid,
        name,
        level,
        plant: { steal_plant_num: steal, dry_num: dry, weed_num: weed, insect_num: insect, ripe_time_sec: ripeTime, ripe_fruit_id: ripeFruitId },
    };
}

function baseInput(overrides = {}) {
    return {
        friends: [],
        myGid: 999,
        blacklist: new Set(),
        stealBlacklist: new Set(),
        stealEnabled: true,
        helpEnabled: true,
        badEnabled: true,
        helpAllowedForAll: true,
        protectDogBypassEnabled: false,
        getDogState: () => 'unknown',
        badBudget: 10,
        maxBadOnlyVisits: 20,
        matureDelaySec: 0,
        nowSec: 1000,
        resolveRipe: () => null,
        ...overrides,
    };
}

test('既能偷又要帮的好友只安排一次访问，三件事在同一次进农场里做完', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 3, dry: 2 })],
    }));

    assert.equal(plan.visits.length, 1);
    assert.deepEqual(
        { wantSteal: plan.visits[0].wantSteal, wantHelp: plan.visits[0].wantHelp, wantBad: plan.visits[0].wantBad },
        { wantSteal: true, wantHelp: true, wantBad: false },
    );
    assert.equal(plan.stealCount, 1);
    assert.equal(plan.helpCount, 1);
});

test('自己、黑名单、重复 gid 与无事可做的好友都不进农场', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [
            friend(999, { steal: 5 }),
            friend(2, { steal: 5 }),
            friend(2, { steal: 5 }),
            friend(3, { steal: 5 }),
        ],
        blacklist: new Set([3]),
        badEnabled: false,
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [2]);
});

test('捣乱额度用完就完全不安排捣乱访问', () => {
    const idle = [friend(1, { level: 30 }), friend(2, { level: 20 })];

    assert.equal(buildFriendVisitPlan(baseInput({ friends: idle, badBudget: 0 })).visits.length, 0);
    assert.equal(buildFriendVisitPlan(baseInput({ friends: idle, badEnabled: false })).visits.length, 0);

    const plan = buildFriendVisitPlan(baseInput({ friends: idle }));
    assert.equal(plan.badOnlyCount, 2);
    assert.ok(plan.visits.every(item => item.wantBad));
    // 等级高的先捣乱
    assert.deepEqual(plan.visits.map(item => item.gid), [1, 2]);
});

test('捣乱访问只针对没可偷也没可帮的好友，并有数量上限', () => {
    const friends = [
        friend(1, { steal: 2 }),
        friend(2, { dry: 1 }),
        friend(3, { level: 50 }),
        friend(4, { level: 40 }),
        friend(5, { level: 30 }),
    ];
    const plan = buildFriendVisitPlan(baseInput({ friends, maxBadOnlyVisits: 2 }));

    // 偷/帮的好友排在前面，纯捣乱的排队尾且只取等级最高的两位
    assert.deepEqual(plan.visits.map(item => item.gid), [1, 2, 3, 4]);
    assert.deepEqual(plan.visits.filter(item => item.wantBad).map(item => item.gid), [3, 4]);
});

test('经验满且不开护主犬绕过时，只需要帮忙的好友一个请求都不发', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { dry: 3 }), friend(2, { steal: 1, weed: 2 })],
        helpAllowedForAll: false,
        protectDogBypassEnabled: false,
        badEnabled: false,
    }));

    // 好友 1 只需要帮忙 → 不进农场；好友 2 还能偷 → 照样进，但这次不帮
    assert.deepEqual(plan.visits.map(item => item.gid), [2]);
    assert.equal(plan.visits[0].wantHelp, false);
    assert.equal(plan.visits[0].wantSteal, true);
    assert.equal(plan.skippedExpLimit, 2);
});

test('经验满 + 护主犬绕过开启时，只帮当天缓存已确认是护主犬的好友', () => {
    const dogStates = { 1: 'protect', 2: 'none', 3: 'unknown' };
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { dry: 1 }), friend(2, { dry: 1 }), friend(3, { dry: 1 })],
        helpAllowedForAll: false,
        protectDogBypassEnabled: true,
        getDogState: gid => dogStates[gid],
        badEnabled: false,
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [1]);
    assert.equal(plan.visits[0].wantHelp, true);
    // 宠物还没同步的好友不再逐个进农场试探，交给每日宠物同步补齐
    assert.equal(plan.skippedExpLimit, 2);
    assert.equal(plan.skippedUnknownDog, 1);
});

test('单项开关关闭时对应的操作不会被安排', () => {
    const friends = [friend(1, { steal: 2, dry: 2 })];

    const noSteal = buildFriendVisitPlan(baseInput({ friends, stealEnabled: false }));
    assert.equal(noSteal.visits[0].wantSteal, false);
    assert.equal(noSteal.visits[0].wantHelp, true);

    const noHelp = buildFriendVisitPlan(baseInput({ friends, helpEnabled: false }));
    assert.equal(noHelp.visits[0].wantHelp, false);
    assert.equal(noHelp.visits[0].wantSteal, true);

    const nothing = buildFriendVisitPlan(baseInput({ friends, stealEnabled: false, helpEnabled: false }));
    assert.equal(nothing.visits.length, 0);
});

test('偷得多的好友优先，其次是帮助需求大的', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [
            friend(1, { steal: 1 }),
            friend(2, { steal: 4 }),
            friend(3, { dry: 5, weed: 5 }),
            friend(4, { dry: 1 }),
        ],
        badEnabled: false,
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [2, 1, 3, 4]);
});

test('J0：空名单且延迟为 0 时，计划结果与今天逐位一致', () => {
    const friends = [
        friend(1, { steal: 2, dry: 1 }),
        friend(2, { steal: 0, dry: 0 }),
        friend(3, { steal: 1 }),
        friend(4, { dry: 3 }),
    ];
    const plan = buildFriendVisitPlan(baseInput({ friends, maxBadOnlyVisits: 20 }));

    // 今天的规则：可偷就偷、有需帮就帮、无偷无帮才是纯捣乱候选；顺序按可偷数/需帮数/等级。
    assert.deepEqual(
        plan.visits.map(item => ({ gid: item.gid, wantSteal: item.wantSteal, wantHelp: item.wantHelp, wantBad: item.wantBad })),
        [
            { gid: 1, wantSteal: true, wantHelp: true, wantBad: false },
            { gid: 3, wantSteal: true, wantHelp: false, wantBad: false },
            { gid: 4, wantSteal: false, wantHelp: true, wantBad: false },
            { gid: 2, wantSteal: false, wantHelp: false, wantBad: true },
        ],
    );
    assert.equal(plan.stealCount, 2);
    assert.equal(plan.helpCount, 2);
    assert.equal(plan.badOnlyCount, 1);
    assert.equal(plan.stealDelayed, 0);
});

test('不偷名单命中的好友不偷，但仍按既有规则帮忙', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 3, dry: 2 })],
        stealBlacklist: new Set([1]),
        badEnabled: false,
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [1]);
    assert.equal(plan.visits[0].wantSteal, false);
    assert.equal(plan.visits[0].wantHelp, true);
    assert.equal(plan.stealCount, 0);
    assert.equal(plan.stealDelayed, 0);
});

test('不偷名单命中、有可偷但无需帮的好友不进农场', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 3 })],
        stealBlacklist: new Set([1]),
        badEnabled: false,
    }));

    assert.equal(plan.visits.length, 0);
    assert.equal(plan.stealCount, 0);
    assert.equal(plan.stealDelayed, 0);
});

test('不偷名单不影响纯捣乱候选的准入', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { level: 30 }), friend(2, { level: 20 })],
        stealBlacklist: new Set([1, 2]),
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [1, 2]);
    assert.ok(plan.visits.every(item => item.wantBad));
    assert.equal(plan.badOnlyCount, 2);
});

test('名单命中优先于延迟判据，包括零延迟那一支', () => {
    // 开关开、延迟 0、又在名单里：J1 零延迟公式会给真，正确结果是假。
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        stealBlacklist: new Set([1]),
        badEnabled: false,
    }));

    assert.equal(plan.visits.length, 0);
    assert.equal(plan.stealCount, 0);
});

test('J1/J3：延迟为正且未到点时不偷，并计入 stealDelayed', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 900 }),
        badEnabled: false,
    }));

    assert.equal(plan.visits.length, 0);
    assert.equal(plan.stealCount, 0);
    assert.equal(plan.stealDelayed, 1);
});

test('J4：nowSec 恰好等于 firstRipeSeenSec + delay 时算到点、照常偷', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        matureDelaySec: 600,
        nowSec: 1500, // 900 + 600
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 900 }),
        badEnabled: false,
    }));

    assert.equal(plan.visits[0].wantSteal, true);
    assert.equal(plan.stealCount, 1);
    assert.equal(plan.stealDelayed, 0);
});

test('J1：延迟为正但没有起算点时本轮不偷，且不计入延迟', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => null,
        badEnabled: false,
    }));

    assert.equal(plan.visits.length, 0);
    assert.equal(plan.stealDelayed, 0);
});

test('J3：延迟中的好友需要帮忙时照常进农场，只是不偷', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2, weed: 1 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 900 }),
        badEnabled: false,
    }));

    assert.deepEqual(plan.visits.map(item => item.gid), [1]);
    assert.equal(plan.visits[0].wantSteal, false);
    assert.equal(plan.visits[0].wantHelp, true);
    assert.equal(plan.stealCount, 0);
    assert.equal(plan.helpCount, 1);
    assert.equal(plan.stealDelayed, 1);
});

test('J3：名单命中或偷菜开关关闭造成的不偷不计入 stealDelayed', () => {
    const blocked = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 900 }),
        stealBlacklist: new Set([1]),
        badEnabled: false,
    }));
    assert.equal(blocked.stealDelayed, 0);

    const off = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 900 }),
        stealEnabled: false,
        badEnabled: false,
    }));
    assert.equal(off.stealDelayed, 0);
});

test('J2：不可偷的好友在延迟为正时也不偷、不计入延迟', () => {
    const plan = buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 0 })],
        matureDelaySec: 600,
        nowSec: 1000,
        resolveRipe: () => ({ cropKey: 5, firstRipeSeenSec: 100 }),
        badEnabled: false,
    }));

    assert.equal(plan.visits.length, 0);
    assert.equal(plan.stealDelayed, 0);
});

test('J6：ripe_time_sec 取 0、缺失或正数都不改变偷菜判定与 visits', () => {
    const withRipe = ripeTime => buildFriendVisitPlan(baseInput({
        friends: [friend(1, { steal: 2, dry: 1, ripeTime })],
        badEnabled: false,
    }));
    const missingRipe = buildFriendVisitPlan(baseInput({
        friends: [{ gid: 1, name: 'f1', level: 10, plant: { steal_plant_num: 2, dry_num: 1 } }],
        badEnabled: false,
    }));

    assert.deepEqual(withRipe(0).visits, withRipe(3600).visits);
    assert.deepEqual(withRipe(0).visits, missingRipe.visits);
});