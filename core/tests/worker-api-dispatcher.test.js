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
