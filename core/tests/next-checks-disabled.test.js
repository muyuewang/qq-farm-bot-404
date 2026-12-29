const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// Issue #70：设置里关掉偷菜和帮助后，首页「下次检查倒计时」仍然一秒一秒往前走，
// 也没有任何动作日志。根因是好友班次（放虫放草、密友互动）还在跑，
// syncStatus 把 friendRemainSec 同时当 help/steal 的剩余时间下发，前端无从区分开关状态。
const workerSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'core', 'worker.ts'),
    'utf8',
);

test('syncStatus 按开关决定帮助/偷菜的倒计时状态', () => {
    assert.match(workerSource, /const friendOff = auto\.friend === false;/);
    assert.match(workerSource, /const helpOff = friendOff \|\| auto\.friend_help === false;/);
    assert.match(workerSource, /const stealOff = friendOff \|\| auto\.friend_steal === false;/);
});

test('关闭态下发 -1 和显式布尔，前端不用猜', () => {
    assert.match(workerSource, /helpRemainSec: helpOff \? -1 : friendRemainSec,/);
    assert.match(workerSource, /stealRemainSec: stealOff \? -1 : friendRemainSec,/);
    assert.match(workerSource, /helpDisabled: helpOff,/);
    assert.match(workerSource, /stealDisabled: stealOff,/);
});

test('关闭的功能不再标记安静时段，避免「已关闭」还带安静提示', () => {
    assert.match(workerSource, /helpQuiet: helpOff \? false : friendQuiet,/);
    assert.match(workerSource, /stealQuiet: stealOff \? false : friendQuiet,/);
});

test('自动化配置只取一次，nextChecks 与 automation 用同一份快照', () => {
    assert.match(workerSource, /const auto = getAutomation\(\);/);
    assert.match(workerSource, /fullStats\.automation = auto;/);
    assert.doesNotMatch(workerSource, /fullStats\.automation = getAutomation\(\);/);
});

test('syncStatus 下发周期总时长与到期时间戳，且重排不覆盖运行中的任务', () => {
    assert.match(workerSource, /farmTotalSec,/);
    assert.match(workerSource, /farmTotalMs,/);
    assert.match(workerSource, /farmNextRunAt: farmTaskRunning \? 0 : Number\(nextFarmRunAt \|\| 0\),/);
    assert.match(workerSource, /friendTotalSec,/);
    assert.match(workerSource, /friendTotalMs,/);
    assert.match(workerSource, /friendNextRunAt: friendTaskRunning \? 0 : Number\(nextFriendRunAt \|\| 0\),/);
    assert.match(workerSource, /if \(resetFarm && !farmTaskRunning\)/);
    assert.match(workerSource, /if \(resetFriend && !friendTaskRunning\)/);
    assert.match(workerSource, /if \(unifiedSchedulerRunning\)/);
    assert.match(workerSource, /resetUnifiedSchedule\(\{ farm: shouldResetFarm, friend: shouldResetFriend \}\)/);
});

test('core/src/runtime/runtime-state.ts 与 core/src/runtime/data-provider.ts 按当前时刻刷新缓存状态剩余时间', () => {
    const { refreshStatusNextChecks } = require('../dist/runtime/runtime-state');
    const dataProviderSource = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'runtime', 'data-provider.ts'),
        'utf8',
    );
    assert.match(dataProviderSource, /refreshStatusNextChecks\(/);
    const baseStatus = {
        connection: { connected: true },
        nextChecks: {
            farmRemainSec: 60,
            farmRemainMs: 60_000,
            farmTotalSec: 120,
            farmTotalMs: 120_000,
            farmNextRunAt: 1_060_000,
            friendRemainSec: 300,
            friendRemainMs: 300_000,
            friendTotalSec: 300,
            friendTotalMs: 300_000,
            friendNextRunAt: 1_300_000,
            helpRemainSec: -1,
            helpRemainMs: -1,
            helpDisabled: true,
            stealRemainSec: 300,
            stealRemainMs: 300_000,
            stealDisabled: false,
        },
    };

    const refreshed = refreshStatusNextChecks(baseStatus, 1_002_600);
    assert.equal(refreshed.nextChecks.farmRemainMs, 57_400);
    assert.equal(refreshed.nextChecks.farmRemainSec, 58);
    assert.equal(refreshed.nextChecks.farmTotalSec, 120);
    assert.equal(refreshed.nextChecks.friendRemainMs, 297_400);
    assert.equal(refreshed.nextChecks.friendRemainSec, 298);
    assert.equal(refreshed.nextChecks.helpRemainSec, -1);
    assert.equal(refreshed.nextChecks.helpRemainMs, -1);
    assert.equal(refreshed.nextChecks.stealRemainSec, 298);
    assert.equal(refreshed.nextChecks.stealRemainMs, 297_400);
    // 原始缓存对象不得被原地修改
    assert.equal(baseStatus.nextChecks.farmRemainSec, 60);

    // 离线状态不篡改 nextChecks
    const offline = { ...baseStatus, connection: { connected: false } };
    assert.strictEqual(refreshStatusNextChecks(offline, 1_050_000), offline);
});

test('core/src/controllers/admin/index.ts 禁止强缓存 index.html，避免重新构建后浏览器沿用旧前端脚本', () => {
    const adminIndexSource = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'controllers', 'admin', 'index.ts'),
        'utf8',
    );
    assert.match(adminIndexSource, /no-cache, no-store, must-revalidate/);
});
