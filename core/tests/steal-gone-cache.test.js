// Issue #72：偷菜遇到 code=1001040（果实被人摘走）属正常并发竞态。
// 这里覆盖三件事：
//   1. Harvest 请求把 1001040 标成预期错误，底层不再打 `[系统] ... 果实被人摘走` 原始协议告警；
//   2. 命中的 (好友, 地块) 进短冷却，冷却期内不再重发注定失败的 Harvest（原实现每轮都重试）；
//   3. 冷却按「到期」与「换作物」两个条件失效，不会永久封住一块地。
//
// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/services/friend/api.ts
//   core/src/services/friend/visit-strategy.ts
//   core/src/services/friend/steal-gone-cache.ts
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    isStealLandCooling,
    markStealLandGone,
    filterCoolingStealLands,
    resetStealGoneCache,
    getStealGoneCacheSize,
} = require('../dist/services/friend/steal-gone-cache');

const TTL_MS = 10 * 60 * 1000;

function readSource(relativePath) {
    return fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
}

test.beforeEach(() => resetStealGoneCache());

test('标记过的地块在冷却期内判定为冷却中', () => {
    markStealLandGone(1001, 7, 30001);
    assert.equal(isStealLandCooling(1001, 7, 30001), true);
    // 好友与地块都相同才算同一条；换个地块不受影响。
    assert.equal(isStealLandCooling(1001, 8, 30001), false);
    assert.equal(isStealLandCooling(1002, 7, 30001), false);
});

test('冷却到期后自动恢复，条目同时被清掉', () => {
    const now = Date.now();
    markStealLandGone(1001, 7, 30001, 60 * 1000);
    assert.equal(isStealLandCooling(1001, 7, 30001, now + 59 * 1000), true);
    assert.equal(isStealLandCooling(1001, 7, 30001, now + 61 * 1000), false);
    assert.equal(getStealGoneCacheSize(), 0);
});

test('默认冷却时长是 10 分钟', () => {
    const now = Date.now();
    markStealLandGone(1001, 7, 30001);
    assert.equal(isStealLandCooling(1001, 7, 30001, now + TTL_MS - 1000), true);
    assert.equal(isStealLandCooling(1001, 7, 30001, now + TTL_MS + 1000), false);
});

test('地块换作物后旧结论失效，值得再试一次', () => {
    markStealLandGone(1001, 7, 30001);
    assert.equal(isStealLandCooling(1001, 7, 30001), true);
    assert.equal(isStealLandCooling(1001, 7, 30002), false);
    // 任一侧没拿到作物 ID 时退回只按时间失效，避免漏判。
    markStealLandGone(1001, 9, 0);
    assert.equal(isStealLandCooling(1001, 9, 30002), true);
});

test('非法 ID 不写缓存也不命中', () => {
    markStealLandGone(0, 7, 30001);
    markStealLandGone(1001, 0, 30001);
    markStealLandGone(null, undefined, 30001);
    assert.equal(getStealGoneCacheSize(), 0);
    assert.equal(isStealLandCooling(0, 7, 30001), false);
    assert.equal(isStealLandCooling(1001, 0, 30001), false);
});

test('过滤冷却地块时保持原顺序，且不误伤别的地块', () => {
    markStealLandGone(1001, 2, 30001);
    markStealLandGone(1001, 5, 30001);
    const plantIdByLand = new Map([[1, 30001], [2, 30001], [5, 30001], [9, 30001]]);
    assert.deepEqual(filterCoolingStealLands(1001, [5, 1, 2, 9], plantIdByLand), [1, 9]);
    // 全部冷却时返回空数组，调用方据此一个请求都不发。
    assert.deepEqual(filterCoolingStealLands(1001, [2, 5], plantIdByLand), []);
});

test('条目数有上限，避免长时间运行后无限增长', () => {
    for (let index = 0; index < 4200; index++) {
        markStealLandGone(2000 + index, 1, 30001);
    }
    assert.ok(getStealGoneCacheSize() <= 4000, `实际条目数 ${getStealGoneCacheSize()}`);
});

// ---- 静态契约（源码断言，不联网） ----

const apiSource = readSource(path.join('src', 'services', 'friend', 'api.ts'));
const visitSource = readSource(path.join('src', 'services', 'friend', 'visit-strategy.ts'));

test('Harvest 请求把 1001040 标为预期错误，不再吐原始协议告警', () => {
    assert.match(apiSource, /const STEAL_GONE_CODE: number = 1001040;/);
    assert.match(
        apiSource,
        /PlantService', 'Harvest', body, \{\s*\n\s*expectedErrorCodes: \[STEAL_GONE_CODE\],/,
        'Harvest 未把 1001040 纳入 expectedErrorCodes',
    );
});

test('stealHarvest 把 1001040 收敛为 gone 结果，不再上抛异常', () => {
    assert.match(apiSource, /export interface StealHarvestOutcome/);
    assert.match(apiSource, /if \(e instanceof GatewayError && e\.code === STEAL_GONE_CODE\) \{\s*\n\s*return \{ effect: 'gone', landIds: \[\], code: e\.code \};/);
});

test('自动巡查跳过冷却地块，并在整批被摘走时给出「去晚了」提示', () => {
    assert.match(visitSource, /filterCoolingStealLands\(gid, status\.stealable, plantIdByLand\)/);
    assert.match(visitSource, /reason: 'steal_gone'/);
    // 偷菜不再走通用批量降级（会每轮翻倍重发），改用识别 1001040 的实现。
    assert.doesNotMatch(
        visitSource,
        /runBatchWithFallback\(target, \(ids: number\[\]\) => stealHarvest/,
        '手动偷菜仍走旧的批量降级路径',
    );
});

test('手动偷菜不受冷却限制，命中冷却地块仍会真的发一次请求', () => {
    assert.match(
        visitSource,
        /手动点击不受短冷却限制[\s\S]{0,200}runStealWithFallback\(gid, target, plantIdByLand, propagateErrors\)/,
    );
});
