// 对应源码：core/src/services/automation-lock.ts
const assert = require('node:assert/strict');
const test = require('node:test');
const { AsyncLocalStorage } = require('node:async_hooks');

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

test('同名周期检查只排一次，手动操作独立，前台不打断在途任务也不饿死后台', async () => {
    const context = new AsyncLocalStorage();
    const order = [];
    const run = (name, options) => context.run(name, () => runExclusiveAutomationTask(name, () => {
        assert.equal(context.getStore(), name);
        order.push(name);
        return name;
    }, { skipGap: true, ...options }));
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const active = runExclusiveAutomationTask('active', () => gate, { skipGap: true });
    await Promise.resolve();
    const checks = Array.from({ length: 118 }, () => run('rare_shop', { coalesce: true }));
    const manual = [run('buy'), run('buy')];
    const reads = [run('first', { interactive: true }), run('second', { interactive: true })];
    assert.deepEqual(order, []);
    release();
    await Promise.all([active, ...checks, ...reads, ...manual]);
    assert.deepEqual(order, ['first', 'rare_shop', 'second', 'buy', 'buy']);
    assert.equal(isAutomationTaskBusy(), false);
    assert.equal(await run('rare_shop', { coalesce: true }), 'rare_shop');
    assert.equal(order.length, 6);
});

test('过期查询立即出队，后台释放后不补执行，下一次查询可正常运行', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const active = runExclusiveAutomationTask('active', () => gate, { skipGap: true });
    await Promise.resolve();
    let calls = 0;
    for (const delay of [-1, 25]) {
        await assert.rejects(runExclusiveAutomationTask('restaurant.scene', () => ++calls, {
            interactive: true, deadline: Date.now() + delay,
        }), { code: 'AUTOMATION_QUEUE_TIMEOUT' });
    }
    release();
    await active;
    assert.equal(await runExclusiveAutomationTask('retry', () => ++calls, { skipGap: true }), 1);
    assert.equal(isAutomationTaskBusy(), false);
});
