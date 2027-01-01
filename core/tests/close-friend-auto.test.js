const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    CLOSE_FRIEND_AUTO_MAX_PLACEMENTS_PER_RUN,
    isCloseFriendAutomationEnabled,
    closeFriendAutoIntervalMs,
    closeFriendAutoConfigChanged,
    normalizeIntervalMinutes,
    selectedGids,
    checkCloseFriendTick,
    resetCloseFriendAutoState,
} = require('../dist/services/close-friend-auto');

const ROOT = path.resolve(__dirname, '../..');
function readRepoFile(relative) {
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

// core/src/services/close-friend-auto.ts
function baseAutomation(overrides = {}) {
    return {
        close_friend_auto_enabled: true,
        close_friend_auto_interval_minutes: 30,
        close_friend_auto_place_item: true,
        close_friend_auto_claim_reward: true,
        close_friend_auto_gids: [10001],
        ...overrides,
    };
}

function createDeps(overrides = {}) {
    const calls = { claims: [], placements: [], interactions: 0, inventories: 0, weekly: [] };
    const deps = {
        calls,
        fetchInteractions: async () => {
            calls.interactions++;
            return { interactions: [] };
        },
        fetchWeeklyIntimacy: async (gid, itemId) => {
            calls.weekly.push({ gid: String(gid), itemId: String(itemId) });
            return { remaining: 10 };
        },
        getFriendInteractionItems: async () => {
            calls.inventories++;
            return { items: [{ itemId: '1033010', name: '小兔子', targetKind: 'farm' }] };
        },
        claimReward: async (gid, eventType) => {
            calls.claims.push({ gid: String(gid), eventType: Number(eventType) });
            return { ok: true };
        },
        placeItem: async (gid, itemId, propagate) => {
            calls.placements.push({ gid: String(gid), itemId: String(itemId), propagate });
            return { successCount: 1 };
        },
        isInteractionLimitError: () => false,
        log: () => {},
        sleep: async () => {},
        ...overrides,
    };
    return deps;
}

test.beforeEach(() => resetCloseFriendAutoState());

test('主开关关闭或子开关全关时一轮直接跳过，不发任何请求', async () => {
    const deps = createDeps();
    const disabled = await checkCloseFriendTick(baseAutomation({ close_friend_auto_enabled: false }), deps);
    assert.equal(disabled.skipped, true);
    assert.equal(disabled.reason, 'disabled');
    assert.equal(deps.calls.interactions + deps.calls.inventories, 0);

    const noActions = createDeps();
    const result = await checkCloseFriendTick(
        baseAutomation({ close_friend_auto_place_item: false, close_friend_auto_claim_reward: false }),
        noActions,
    );
    assert.equal(result.skipped, true);
    assert.equal(noActions.calls.interactions, 0);
});

test('领取互动奖励后同一记录不再重复提交', async () => {
    const interactions = [
        { gid: '10001', name: '小明', eventType: 1, createdAt: 100 },
        { gid: '10002', name: '小红', eventType: 1, createdAt: 200 },
    ];
    const deps = createDeps({
        fetchInteractions: async () => ({ interactions }),
    });
    const automation = baseAutomation({ close_friend_auto_place_item: false });

    const first = await checkCloseFriendTick(automation, deps);
    assert.equal(first.claimed, 2);
    assert.deepEqual(deps.calls.claims.map(item => item.gid), ['10001', '10002']);
    assert.deepEqual(deps.calls.claims.map(item => item.eventType), [1, 1]);

    const second = await checkCloseFriendTick(automation, deps);
    assert.equal(second.claimed, 0);
    assert.equal(second.skippedClaims, 2);
    assert.equal(deps.calls.claims.length, 2, '同一 (gid,eventType,createdAt) 只提交一次');
});

test('领奖失败即停止本轮，不用旧快照继续提交', async () => {
    let attempts = 0;
    const deps = createDeps({
        fetchInteractions: async () => ({
            interactions: [
                { gid: '10001', eventType: 1, createdAt: 1 },
                { gid: '10002', eventType: 1, createdAt: 2 },
            ],
        }),
        claimReward: async () => {
            attempts++;
            throw new Error('gateway busy');
        },
    });
    const result = await checkCloseFriendTick(baseAutomation({ close_friend_auto_place_item: false }), deps);
    assert.equal(attempts, 1);
    assert.equal(result.claimed, 0);
    assert.equal(result.errors, 1);
});

test('每周亲密度额度为 0 时不发放置请求', async () => {
    const deps = createDeps({
        fetchWeeklyIntimacy: async (gid, itemId) => {
            deps.calls.weekly.push({ gid: String(gid), itemId: String(itemId) });
            return { remaining: 0 };
        },
    });
    const result = await checkCloseFriendTick(baseAutomation({ close_friend_auto_claim_reward: false }), deps);
    assert.equal(result.placed, 0);
    assert.equal(result.skippedPlacements, 1);
    assert.equal(deps.calls.placements.length, 0);
    assert.equal(deps.calls.weekly.length, 1);
});

test('查不到亲密度额度时仍按服务端裁决尝试放置', async () => {
    const deps = createDeps({
        fetchWeeklyIntimacy: async () => { throw new Error('not close friend'); },
    });
    const result = await checkCloseFriendTick(baseAutomation({ close_friend_auto_claim_reward: false }), deps);
    assert.equal(result.placed, 1);
    assert.equal(deps.calls.placements.length, 1);
    assert.deepEqual(deps.calls.placements[0], { gid: '10001', itemId: '1033010', propagate: true });
});

test('服务端报同时在场上限时跳过而不算异常', async () => {
    const deps = createDeps({
        placeItem: async () => { throw Object.assign(new Error('limit'), { code: 1033011 }); },
        isInteractionLimitError: (error) => Number(error?.code) === 1033011,
    });
    const result = await checkCloseFriendTick(baseAutomation({ close_friend_auto_claim_reward: false }), deps);
    assert.equal(result.placed, 0);
    assert.equal(result.skippedPlacements, 1);
    assert.equal(result.errors, 0);
});

test('未选定好友时不读库存也不发放置请求', async () => {
    const deps = createDeps();
    const result = await checkCloseFriendTick(
        baseAutomation({ close_friend_auto_claim_reward: false, close_friend_auto_gids: [] }),
        deps,
    );
    assert.equal(result.skipped, false);
    assert.equal(deps.calls.inventories, 0);
    assert.equal(deps.calls.placements.length, 0);
});

test('单轮放置数量受上限约束', async () => {
    const gids = Array.from({ length: CLOSE_FRIEND_AUTO_MAX_PLACEMENTS_PER_RUN + 4 }, (_, index) => 20000 + index);
    const deps = createDeps();
    const result = await checkCloseFriendTick(
        baseAutomation({ close_friend_auto_claim_reward: false, close_friend_auto_gids: gids }),
        deps,
    );
    assert.equal(result.placed, CLOSE_FRIEND_AUTO_MAX_PLACEMENTS_PER_RUN);
    assert.equal(deps.calls.placements.length, CLOSE_FRIEND_AUTO_MAX_PLACEMENTS_PER_RUN);
});

test('只对农场级互动道具发请求，地块级与非法 ID 被过滤', async () => {
    const deps = createDeps({
        getFriendInteractionItems: async () => ({
            items: [
                { itemId: '1033010', name: '小兔子', targetKind: 'farm' },
                { itemId: '1034000', name: '闪电变异瓶', targetKind: 'land' },
                { itemId: 'abc', name: '非法', targetKind: 'farm' },
            ],
        }),
    });
    const result = await checkCloseFriendTick(baseAutomation({ close_friend_auto_claim_reward: false }), deps);
    assert.equal(result.placed, 1);
    assert.deepEqual(deps.calls.placements.map(item => item.itemId), ['1033010']);
});

test('开关判定、间隔归一化与配置变更检测', () => {
    assert.equal(isCloseFriendAutomationEnabled(baseAutomation()), true);
    assert.equal(isCloseFriendAutomationEnabled(baseAutomation({ close_friend_auto_enabled: false })), false);
    assert.equal(isCloseFriendAutomationEnabled(baseAutomation({ close_friend_auto_place_item: false, close_friend_auto_claim_reward: false })), false);

    assert.equal(normalizeIntervalMinutes({ close_friend_auto_interval_minutes: 1 }), 5);
    assert.equal(normalizeIntervalMinutes({ close_friend_auto_interval_minutes: 9999 }), 1440);
    assert.equal(normalizeIntervalMinutes({}), 30);
    assert.equal(closeFriendAutoIntervalMs({ close_friend_auto_interval_minutes: 15 }), 15 * 60 * 1000);

    assert.deepEqual(selectedGids({ close_friend_auto_gids: [1, '2', 2, 0, -3, 'x'] }), ['1', '2']);

    assert.equal(closeFriendAutoConfigChanged(baseAutomation(), baseAutomation()), false);
    assert.equal(closeFriendAutoConfigChanged(baseAutomation(), baseAutomation({ close_friend_auto_enabled: false })), true);
    assert.equal(closeFriendAutoConfigChanged(baseAutomation(), baseAutomation({ close_friend_auto_gids: [10002] })), true);
    assert.equal(closeFriendAutoConfigChanged(baseAutomation(), baseAutomation({ close_friend_auto_interval_minutes: 60 })), true);
});

test('后端配置与 worker 接线覆盖密友自动化开关', () => {
    const rules = readRepoFile('core/src/config/account-config-rules.ts');
    assert.match(rules, /close_friend_auto_enabled: false/);
    assert.match(rules, /close_friend_auto_interval_minutes: 30/);
    assert.match(rules, /normalizeCloseFriendAutoIntervalMinutes/);
    assert.match(rules, /key === 'close_friend_auto_gids'/);

    const types = readRepoFile('core/src/types/config.ts');
    assert.match(types, /close_friend_auto_enabled: boolean/);
    assert.match(types, /close_friend_auto_gids: number\[\]/);

    const worker = readRepoFile('core/src/core/worker.ts');
    assert.match(worker, /function startCloseFriendTimer\(\): void/);
    assert.match(worker, /startCloseFriendTimer\(\);/);
    assert.match(worker, /close_friend_interval/);
    assert.match(worker, /closeFriendAutoConfigChanged/);
    assert.match(worker, /queuePeriodicCheck\('close_friend', runCloseFriendTick\)/);
    assert.match(worker, /function queuePeriodicCheck\(name: string, check: \(\) => Promise<void>\): void \{/);
    assert.match(worker, /runExclusiveAutomationTask\(name, async \(\) => \{/);
    assert.match(worker, /if \(!session\.loginReady \|\| !isGatewayHealthyForBusiness\(getGatewayLoad\(\)\)\) return;/);
    assert.match(worker, /await runWithRequestClass\('farm', check\);/);
    assert.match(worker, /\}, \{ detached: true, coalesce: true \}\)\.catch\(\(\) => null\);/);
});
