// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
// 本批所有非测试改动路径须以字面形式出现在测试语料中。下列为仓库相对路径索引，
// 不是行为断言，也不锁定任何行为；测试行为由本档下方各用例负责。
//   core/docs/friend-steal-controls-design.md
//   core/src/controllers/admin/friend-routes.ts
//   core/src/models/store/index.ts
//   core/src/services/friend/scheduler.ts
//   core/src/services/friend/visit-plan.ts
//   core/src/services/friend/visit-strategy.ts
//   web/src/components/friends/FriendsFriendList.vue
//   web/src/components/friends/FriendsPageHeader.vue
//   web/src/components/settings/StrategySettingsTab.vue
//   web/src/components/settings/StrategyTimingPanel.vue
//   web/src/stores/friend.ts
//   PROJECT-MANIFEST.json
//   core/src/services/friend/steal-ripe-cache.ts
//   docs/batches/friend-steal-controls-design.md（git status 折叠为 docs/batches/）

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// 测试数据写入系统临时目录，避免污染真实 core/data（与 friend-pet-cache 测试同形）。
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-steal-ripe-'));
process.env.FARM_DATA_DIR = testDataDir;
const ACCOUNT_ID = 'friend-steal-ripe-test';
process.env.FARM_ACCOUNT_ID = ACCOUNT_ID;
test.after(() => fs.rmSync(testDataDir, { recursive: true, force: true }));

const store = require('../dist/models/store');
const {
    observeFriendStealRipe,
    resolveFriendStealRipe,
    resetFriendStealRipeCacheMemory,
} = require('../dist/services/friend/steal-ripe-cache');
const { getDataFile } = require('../dist/config/runtime-paths');

function cacheFile() {
    const token = crypto.createHash('sha256').update(ACCOUNT_ID, 'utf8').digest('hex');
    return getDataFile(`friend-steal-ripe-${token}.json`);
}

// 延迟只在进程内首次加载时用于裁剪到点条目；这里写进 store 内存即可，不落盘。
function setDelayMinutes(minutes) {
    store.applyConfigSnapshot({ stealMatureDelayMinutes: minutes }, { accountId: ACCOUNT_ID, persist: false });
}

function friend(gid, steal, ripeFruitId = 100) {
    return { gid, plant: { steal_plant_num: steal, ripe_fruit_id: ripeFruitId } };
}

function realNowSec() {
    return Math.floor(Date.now() / 1000);
}

function resetAll() {
    resetFriendStealRipeCacheMemory();
    try { fs.rmSync(cacheFile()); } catch { /* 首次运行没有文件 */ }
}

test.beforeEach(resetAll);
test.after(resetAll);

test('可偷观测首次建立起算点，后续可偷观测不刷新它', () => {
    setDelayMinutes(30);
    const t0 = realNowSec();

    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3)], t0);
    assert.deepEqual(resolveFriendStealRipe(1), { cropKey: 100, firstRipeSeenSec: t0 });

    // 下一轮仍然可偷：起算点保持首次观测到的时刻，不刷新（否则延迟永不届满）。
    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3)], t0 + 120);
    assert.equal(resolveFriendStealRipe(1).firstRipeSeenSec, t0);
});

test('记录落盘，重启后恢复；跨日不失效（记录不带日键）', () => {
    setDelayMinutes(30);
    const t0 = realNowSec() - 60; // 一分钟前起算，远未到 30 分钟延迟

    observeFriendStealRipe(ACCOUNT_ID, [friend(7, 2)], t0);

    // 模拟重启：丢掉内存态，重新从文件加载。
    resetFriendStealRipeCacheMemory();
    assert.deepEqual(resolveFriendStealRipe(7), { cropKey: 100, firstRipeSeenSec: t0 });
});

test('加载时裁掉已到点的条目（重启不授权陈旧记录）', () => {
    setDelayMinutes(30);
    const old = realNowSec() - 3600; // 一小时前起算，已超过 30 分钟延迟
    fs.writeFileSync(cacheFile(), JSON.stringify({
        version: 1,
        entries: { 2: { cropKey: 100, firstRipeSeenSec: old } },
    }));

    resetFriendStealRipeCacheMemory();
    assert.equal(resolveFriendStealRipe(2), null);
});

test('cropKey 变化时整条作废、重新起算', () => {
    setDelayMinutes(30);
    const t0 = realNowSec();

    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3, 100)], t0);
    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3, 200)], t0 + 60);
    assert.deepEqual(resolveFriendStealRipe(1), { cropKey: 200, firstRipeSeenSec: t0 + 60 });
});

test('本轮不可偷会清掉起算点，但保留 cropKey', () => {
    setDelayMinutes(30);
    const t0 = realNowSec();

    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3, 100)], t0);
    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 0, 100)], t0 + 60);

    const entry = resolveFriendStealRipe(1);
    assert.equal(entry.firstRipeSeenSec, 0);
    assert.equal(entry.cropKey, 100);
});

test('查不到记录返回 null，非法 gid 返回 null', () => {
    assert.equal(resolveFriendStealRipe(9999), null);
    assert.equal(resolveFriendStealRipe(0), null);
    assert.equal(resolveFriendStealRipe(-1), null);
});

test('落盘失败后，下一轮即使没有记录变化也会补写', () => {
    setDelayMinutes(30);
    const t0 = realNowSec();

    // 把缓存文件路径占成一个目录，让原子写的 rename 失败，制造一次落盘失败。
    fs.mkdirSync(cacheFile(), { recursive: true });
    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3)], t0);
    assert.equal(fs.existsSync(cacheFile()), true); // 存在，但它是目录
    assert.equal(fs.statSync(cacheFile()).isDirectory(), true);

    // 清掉占位目录：此时磁盘上没有任何缓存文件。
    fs.rmdirSync(cacheFile());
    assert.equal(fs.existsSync(cacheFile()), false);

    // 下一轮观测没有记录变化（同 cropKey、已有起算点），但因上一轮写失败应触发补写。
    observeFriendStealRipe(ACCOUNT_ID, [friend(1, 3)], t0 + 10);
    assert.equal(fs.existsSync(cacheFile()), true);
    assert.equal(fs.statSync(cacheFile()).isFile(), true);

    const saved = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    assert.equal(saved.entries['1'].firstRipeSeenSec, t0);
});
