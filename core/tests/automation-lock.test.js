// 对应源码：core/src/services/automation-lock.ts
const assert = require('node:assert/strict');
const test = require('node:test');

const {
    MIN_TASK_GAP_MS,
    runExclusiveAutomationTask,
    isAutomationTaskBusy,
} = require('../dist/services/automation-lock');

test('automation lock serializes top-level tasks', async () => {
    let active = 0;
    let maxActive = 0;

    const task = async (delay) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, delay));
        active -= 1;
    };

    await Promise.all([
        runExclusiveAutomationTask('task-a', () => task(15)),
        runExclusiveAutomationTask('task-b', () => task(5)),
        runExclusiveAutomationTask('task-c', () => task(10)),
    ]);

    assert.equal(maxActive, 1);
});

test('automation lock allows nested calls in the same task', async () => {
    let active = 0;
    let maxActive = 0;

    await runExclusiveAutomationTask('outer', async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await runExclusiveAutomationTask('inner', async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 5));
            active -= 1;
        });
        active -= 1;
    });

    assert.equal(maxActive, 2);
});

test('automation lock 在两个任务之间保留最小间隔', async () => {
    assert.equal(MIN_TASK_GAP_MS, 1500);
    const started = [];
    await runExclusiveAutomationTask('gap-a', () => { started.push(Date.now()); });
    await runExclusiveAutomationTask('gap-b', () => { started.push(Date.now()); });
    assert.ok(started[1] - started[0] >= MIN_TASK_GAP_MS - 5, `gap too short: ${started[1] - started[0]}ms`);
});

test('交互式只读任务跳过节流空隙，且排队/执行状态可被非阻塞检测', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const running = runExclusiveAutomationTask('long-automation', async () => {
        await gate;
    });
    assert.equal(isAutomationTaskBusy(), true);
    const queued = runExclusiveAutomationTask('interactive-read', () => 'ok', { skipGap: true });
    release();
    await running;
    const startedAt = Date.now();
    assert.equal(await queued, 'ok');
    assert.ok(Date.now() - startedAt < 500, '交互式任务不应再等待 1.5s 任务间隔');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(isAutomationTaskBusy(), false);
});
