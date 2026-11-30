const assert = require('node:assert/strict');
const test = require('node:test');

const { WorkerSession } = require('../dist/core/worker-session');

test('WorkerSession 启动会递增代次并清除停止标记', () => {
    const session = new WorkerSession();
    session.shutdownStarted = true;
    session.runtimeGeneration = 7;
    session.beginStart();
    assert.equal(session.isRunning, true);
    assert.equal(session.shutdownStarted, false);
    assert.equal(session.runtimeGeneration, 8);
});

test('WorkerSession 静默退出会使在途任务代次失效并断开登录', () => {
    const session = new WorkerSession();
    session.beginStart();
    session.markLoginReady();
    const generation = session.runtimeGeneration;
    assert.equal(session.isApiReady(), true);
    session.quiesce();
    assert.equal(session.isRunning, false);
    assert.equal(session.loginReady, false);
    assert.equal(session.shutdownStarted, true);
    assert.equal(session.runtimeGeneration, generation + 1);
    assert.equal(session.isApiReady(), false);
});

test('WorkerSession 只有运行、已登录且未停止时允许 API', () => {
    const session = new WorkerSession();
    assert.equal(session.isApiReady(), false);
    session.beginStart();
    assert.equal(session.isApiReady(), false, '未登录时不可调用业务 API');
    session.markLoginReady();
    assert.equal(session.isApiReady(), true);
    session.shutdownStarted = true;
    assert.equal(session.isApiReady(), false);
});
