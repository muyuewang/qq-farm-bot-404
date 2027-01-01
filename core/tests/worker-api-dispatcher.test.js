const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workerApiPath = path.resolve(__dirname, '../dist/core/worker-api.js');
const { WorkerApiDispatcher } = require(workerApiPath);

function createDispatcher(overrides = {}) {
    const sent = [];
    const state = { ready: true, applied: [], locks: [] };
    const dispatcher = new WorkerApiDispatcher({
        isReady: () => state.ready,
        isGatewayHealthy: () => true,
        applyRuntimeConfig: (snapshot, syncNow) => { state.applied.push([snapshot, syncNow]); return 17; },
        getAutomation: () => ({ fertilizer: 'none' }),
        runExclusiveAutomationTask: async (name, task) => { state.locks.push(name); await task(); },
        sendToMaster: payload => sent.push(payload),
        getDailyGiftOverview: async () => ({}),
        getSchedulerRegistrySnapshot: () => [],
        services: {},
        ...overrides,
    });
    return { dispatcher, sent, state };
}

test('WorkerApiDispatcher returns api_response with result and preserves request id', async () => {
    const { dispatcher, sent, state } = createDispatcher({
        services: { runFarmOperation: async (...args) => ({ args }) },
    });
    await dispatcher.handle({ id: 'api-1', method: 'doFarmOp', args: ['harvest', 4, true] });
    assert.deepEqual(sent, [{ type: 'api_response', id: 'api-1', result: { args: ['harvest', 4, true] }, error: null }]);
    assert.deepEqual(state.locks, ['api:doFarmOp']);
});

test('WorkerApiDispatcher rejects disconnected calls and serializes the error shape', async () => {
    const { dispatcher, sent, state } = createDispatcher();
    state.ready = false;
    await dispatcher.handle({ id: 9, method: 'getLands', args: [] });
    assert.equal(sent[0].type, 'api_response');
    assert.equal(sent[0].id, 9);
    assert.equal(sent[0].result, null);
    assert.equal(sent[0].error.message, '账号未连接');
    assert.equal(state.locks.length, 0);
});

test('WorkerApiDispatcher applies runtime snapshots outside the business lock', async () => {
    const { dispatcher, sent, state } = createDispatcher();
    await dispatcher.handle({ id: 'config', method: 'applyRuntimeConfigSnapshot', args: [{ automation: { fertilizer: 'smart' } }] });
    assert.deepEqual(state.applied, [[{ automation: { fertilizer: 'smart' } }, true]]);
    assert.deepEqual(state.locks, []);
    assert.deepEqual(sent[0], { type: 'api_response', id: 'config', result: { appliedRevision: 17 }, error: null });
});

test('WorkerApiDispatcher reports unknown methods without falling through', async () => {
    const { dispatcher, sent } = createDispatcher();
    await dispatcher.handle({ id: 'unknown', method: 'notARealMethod', args: [] });
    assert.equal(sent[0].error, 'Unknown method');
    assert.equal(sent[0].id, 'unknown');
});

test('面板只读接口跳过自动化互斥队列，写操作仍然排队', async () => {
    const { dispatcher, sent, state } = createDispatcher({
        getSchedulerRegistrySnapshot: () => [{ name: 'farm' }],
        services: { runFarmOperation: async () => ({ ok: true }) },
    });
    await dispatcher.handle({ id: 'read', method: 'getSchedulers', args: [] });
    assert.deepEqual(state.locks, [], '只读请求不该等后台自动化长任务');
    assert.deepEqual(sent[0].result, [{ name: 'farm' }]);
    await dispatcher.handle({ id: 'write', method: 'doFarmOp', args: ['harvest'] });
    assert.deepEqual(state.locks, ['api:doFarmOp']);
});

test('只读白名单里的每个方法都有分发分支', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../src/core/worker-api.ts'), 'utf8');
    const block = source.slice(source.indexOf('const READ_ONLY_PANEL_METHODS'), source.indexOf('export interface'));
    const names = [...block.matchAll(/'([A-Za-z][A-Za-z0-9_]+)'/g)].map(match => match[1]);
    assert.ok(names.length >= 50, '白名单应覆盖主要面板只读接口');
    for (const name of names)
        assert.ok(source.includes(`case '${name}'`), `${name} 没有分发分支`);
});

test('all dispatcher cases terminate before the next case', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../src/core/worker-api.ts'), 'utf8').split(/\r?\n/);
    const unterminated = [];
    let current = null;
    let body = [];
    const terminated = () => /\b(break|return|throw|continue)\b/.test(body.join('\n'));
    for (const line of source) {
        const match = line.match(/^\s*case '([^']+)':/);
        if (match) {
            if (current && !terminated()) unterminated.push(current);
            current = match[1];
            body = [];
            continue;
        }
        if (/^\s*default:/.test(line)) {
            if (current && !terminated()) unterminated.push(current);
            current = null;
            body = [];
            continue;
        }
        if (current) body.push(line);
    }
    if (current && !terminated()) unterminated.push(current);
    assert.deepEqual(unterminated, []);
});

test('概览读取跨标签合并，串行执行且重新检查退避，不阻塞状态和其他账号', async () => {
    let healthy = true;
    const { dispatcher, sent } = createDispatcher({ isGatewayHealthy: () => healthy });
    const bag = Promise.withResolvers();
    const calls = [];
    const first = dispatcher.readOverview('getBag', () => { calls.push('bag'); return bag.promise; });
    const second = dispatcher.readOverview('getBag', () => { throw new Error('duplicate'); });
    const next = dispatcher.readOverview('getDiamondBalance', async () => { calls.push('diamond'); });
    assert.equal(await createDispatcher().dispatcher.readOverview('getBag', async () => 2), 2);
    assert.deepEqual(calls, ['bag']);
    healthy = false;
    bag.resolve(1);
    assert.deepEqual(await Promise.all([first, second]), [1, 1]);
    await assert.rejects(next, { name: 'GatewayBusyError' });
    assert.deepEqual(calls, ['bag']);
    for (const method of ['getBag', 'getDiamondBalance', 'getIllustratedSnapshot']) {
        await dispatcher.handle({ id: method, method, args: [] });
        assert.equal(sent.at(-1).error.name, 'GatewayBusyError');
    }
    await dispatcher.handle({ id: 1, method: 'getSchedulers', args: [] });
    assert.equal(sent.at(-1).error, null);
    healthy = true;
    assert.equal(await dispatcher.readOverview('getDiamondBalance', async () => 3), 3);
});
