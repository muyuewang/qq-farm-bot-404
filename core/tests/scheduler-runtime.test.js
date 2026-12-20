// 对应源码：core/src/services/scheduler.ts
const assert = require('node:assert/strict');
const test = require('node:test');

const { createScheduler, getSchedulerRegistrySnapshot } = require('../dist/services/scheduler');

/** 可注入的假时钟：只推进时间并触发到期回调，不依赖真实 setTimeout。 */
function createFakeRuntime() {
    let now = 1000;
    let seq = 0;
    const timers = new Map();
    const runtime = {
        now: () => now,
        setTimeout(fn, ms) {
            const id = ++seq;
            timers.set(id, { fn, due: now + ms, interval: null });
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
        setInterval(fn, ms) {
            const id = ++seq;
            timers.set(id, { fn, due: now + ms, interval: ms });
            return id;
        },
        clearInterval(id) { timers.delete(id); },
        runWithRequestClass(_requestClass, fn) { return fn(); },
        classForSchedulerNamespace() { return 'background'; },
        warn() {},
    };
    return {
        runtime,
        advance(ms) { now += ms; },
        fireDue() {
            for (const [id, timer] of [...timers.entries()]) {
                if (timer.due > now || !timers.has(id)) continue;
                if (timer.interval) timer.due = now + timer.interval;
                else timers.delete(id);
                void timer.fn();
            }
        },
        timers,
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('注入时钟驱动 timeout，只触发一次并更新快照', async () => {
    const clock = createFakeRuntime();
    const scheduler = createScheduler('__scheduler_runtime_timeout__', clock.runtime);
    let hits = 0;
    scheduler.setTimeoutTask('once', 100, () => { hits += 1; });
    clock.advance(50);
    clock.fireDue();
    await flush();
    assert.equal(hits, 0);
    clock.advance(60);
    clock.fireDue();
    await flush();
    assert.equal(hits, 1);
    const snapshot = scheduler.getSnapshot();
    assert.equal(snapshot.taskCount, 0, 'timeout 执行后应从注册表移除');
    assert.equal(snapshot.tasks.length, 0);
    scheduler.clearAll();
});

test('interval 在任务未结束时跳过重叠执行，结束后恢复', async () => {
    const clock = createFakeRuntime();
    const scheduler = createScheduler('__scheduler_runtime_interval__', clock.runtime);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let hits = 0;
    scheduler.setIntervalTask('loop', 100, async () => {
        hits += 1;
        await gate;
    });
    clock.advance(100);
    clock.fireDue();
    await flush();
    assert.equal(hits, 1);
    clock.advance(100);
    clock.fireDue();
    await flush();
    assert.equal(hits, 1, '上一次任务未结束时必须跳过重叠执行');
    release();
    await flush();
    clock.advance(100);
    clock.fireDue();
    await flush();
    assert.equal(hits, 2);
    const snapshot = getSchedulerRegistrySnapshot('__scheduler_runtime_interval__', clock.runtime);
    assert.equal(snapshot.schedulerCount, 1);
    assert.equal(snapshot.schedulers[0].tasks[0].runCount, 2);
    assert.equal(snapshot.schedulers[0].tasks[0].nextRunAt, 1400);
    scheduler.clearAll();
});

test('自定义时钟决定 createdAt 与快照 generatedAt', () => {
    const clock = createFakeRuntime();
    clock.advance(500);
    const scheduler = createScheduler('__scheduler_runtime_created__', clock.runtime);
    scheduler.setIntervalTask('tick', 1000, () => {});
    const snapshot = scheduler.getSnapshot();
    assert.equal(snapshot.createdAt, 1500);
    assert.equal(snapshot.tasks[0].createdAt, 1500);
    assert.equal(snapshot.tasks[0].nextRunAt, 2500);
    scheduler.clearAll();
});

test('phaseMs 先等相位偏移再启动 interval，周期不变', async () => {
    const clock = createFakeRuntime();
    const scheduler = createScheduler('__scheduler_runtime_phase__', clock.runtime);
    let hits = 0;
    scheduler.setIntervalTask('phased', 1000, () => { hits += 1; }, { phaseMs: 300 });
    assert.equal(scheduler.getSnapshot().tasks[0].nextRunAt, 1000 + 300 + 1000);

    clock.advance(200);
    clock.fireDue();
    await flush();
    assert.equal(hits, 0, '相位等待期间不应触发');

    clock.advance(100);
    clock.fireDue();
    await flush();
    assert.equal(hits, 0, '相位偏移只建立定时器，不立即执行任务');
    assert.equal(scheduler.getSnapshot().tasks[0].nextRunAt, 2300);

    clock.advance(1000);
    clock.fireDue();
    await flush();
    assert.equal(hits, 1);
    scheduler.clearAll();
});

test('phaseMs 等待期间 clear 能取消尚未建立的 interval', async () => {
    const clock = createFakeRuntime();
    const scheduler = createScheduler('__scheduler_runtime_phase_clear__', clock.runtime);
    let hits = 0;
    scheduler.setIntervalTask('phased-clear', 1000, () => { hits += 1; }, { phaseMs: 300 });
    assert.equal(scheduler.clear('phased-clear'), true);
    clock.advance(5000);
    clock.fireDue();
    await flush();
    assert.equal(hits, 0);
});
