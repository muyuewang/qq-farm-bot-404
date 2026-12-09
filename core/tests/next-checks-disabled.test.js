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
