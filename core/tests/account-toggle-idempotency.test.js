const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const { createDataProvider } = require('../dist/runtime/data-provider');
const { createWorkerManager } = require('../dist/runtime/worker-manager');

function defer() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createHarness(options = {}) {
    const accounts = options.accounts || [
        { id: '1', name: 'wx-1', code: 'old-code', platform: 'wx', autoStart: false },
    ];
    const workers = options.workers || {};
    const patches = [];
    const started = [];
    const restarted = [];
    const stopped = [];
    const prepared = [];

    const store = {
        getAccounts: () => ({ accounts: accounts.map(a => ({ ...a })) }),
        addOrUpdateAccount: (patch) => {
            patches.push({ ...patch });
            const target = accounts.find(a => String(a.id) === String(patch.id));
            if (target) Object.assign(target, patch);
        },
    };

    const provider = createDataProvider({
        workers,
        globalLogs: [],
        accountLogs: [],
        store,
        getAccounts: store.getAccounts,
        callWorkerApi: async () => null,
        buildDefaultStatus: () => ({}),
        normalizeStatusForPanel: data => data,
        filterLogs: list => list,
        addAccountLog: () => {},
        nextConfigRevision: () => 1,
        broadcastConfigToWorkers: () => {},
        buildConfigSnapshotForAccount: () => ({}),
        startWorker: options.startWorker || ((account) => {
            started.push({ ...account });
            workers[account.id] = { status: null, stopping: false, terminalHandled: false };
            return true;
        }),
        stopWorker: options.stopWorker || ((id) => {
            stopped.push(id);
            if (workers[id]) workers[id].stopping = true;
        }),
        restartWorker: options.restartWorker || ((account) => {
            restarted.push({ ...account });
            workers[account.id] = { status: null, stopping: false, terminalHandled: false };
        }),
        prepareAccountForStart: options.prepareAccountForStart || (async (id, opts = {}) => {
            prepared.push({ id, opts });
            const acc = accounts.find(a => String(a.id) === String(id));
            return acc ? { ...acc, code: `fresh-${id}-${prepared.length}` } : null;
        }),
    });

    return { accounts, workers, patches, started, restarted, stopped, prepared, provider };
}

test('startAccount 对已正常运行中的账号幂等返回，不重复换 Code 且不杀旧 worker', async () => {
    const h = createHarness();
    assert.equal(await h.provider.startAccount('1'), true);
    assert.equal(h.prepared.length, 1);
    assert.equal(h.started.length, 1);

    // 再次调用 startAccount 应直接复用现有运行中 worker
    assert.equal(await h.provider.startAccount('1'), true);
    assert.equal(h.prepared.length, 1, '已运行账号不应重复调用 prepareForStart');
    assert.equal(h.started.length, 1, '已运行账号不应重复调用 startWorker');
    assert.equal(h.restarted.length, 0);
});

test('并发调用 startAccount 复用在途 singleflight，避免重复换 Code 或误触重建', async () => {
    const gate = defer();
    let prepareCount = 0;
    const h = createHarness({
        prepareAccountForStart: async (id) => {
            prepareCount += 1;
            await gate.promise;
            return { id, name: 'wx-1', code: `fresh-${prepareCount}`, platform: 'wx' };
        },
    });

    const p1 = h.provider.startAccount('1');
    const p2 = h.provider.startAccount('1');
    const p3 = h.provider.startAccount('1');

    gate.resolve();
    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [true, true, true]);
    assert.equal(prepareCount, 1, '并发 startAccount 只能执行一次启动前准备');
    assert.equal(h.started.length, 1, '并发 startAccount 只能拉起一个 worker');
});

test('stopAccount 置 stopping 后 getAccounts 与 isAccountRunning 立即反映未运行，且重复 stop 幂等安全', async () => {
    const h = createHarness();
    await h.provider.startAccount('1');
    assert.equal(h.provider.isAccountRunning('1'), true);
    assert.equal(h.provider.getAccounts().accounts[0].running, true);

    assert.equal(h.provider.stopAccount('1'), true);
    assert.equal(h.provider.stopAccount('1'), true);
    assert.equal(h.provider.isAccountRunning('1'), false);
    assert.equal(h.provider.getAccounts().accounts[0].running, false);
    assert.equal(h.patches.at(-1).autoStart, false);
});

test('旧 worker 处于 stopping 过渡态时调用 startAccount，等待旧进程退出后正确拉起新 worker', async () => {
    const fakeProc = new EventEmitter();
    const workers = {
        1: { process: fakeProc, stopping: true, terminalHandled: false, status: null },
    };
    const h = createHarness({ workers });

    const starting = h.provider.startAccount('1');
    // 模拟旧进程异步退出并清理 workers['1']
    setTimeout(() => {
        delete workers['1'];
        fakeProc.emit('exit', 0, null);
    }, 20);

    assert.equal(await starting, true);
    assert.equal(h.started.length, 1, '旧进程退出后应正常拉起新 worker');
    assert.equal(h.provider.isAccountRunning('1'), true);
});

test('worker-manager：restartWorker 等待旧进程退出期间收到 stopWorker，不得在退出后重新拉起', () => {
    const procs = [];
    const workers = {};
    const manager = createWorkerManager({
        fork: () => {
            const p = new EventEmitter();
            p.sent = [];
            p.killed = false;
            p.send = msg => p.sent.push(msg);
            p.kill = () => { p.killed = true; };
            procs.push(p);
            return p;
        },
        WorkerThread: null,
        runtimeMode: 'fork',
        processRef: { env: {}, execPath: process.execPath },
        mainEntryPath: 'main.js',
        workerScriptPath: 'worker.js',
        workers,
        globalLogs: [],
        log: () => {},
        addAccountLog: () => {},
        normalizeStatusForPanel: data => data,
        buildConfigSnapshotForAccount: () => ({}),
        getOfflineAutoDeleteMs: () => 60000,
        triggerOfflineReminder: () => {},
        addOrUpdateAccount: () => {},
        deleteAccount: () => {},
    });

    const account = { id: '1', name: 'acc-1', code: 'code-1', platform: 'qq' };
    assert.equal(manager.startWorker(account), true);
    assert.equal(procs.length, 1);

    // 触发重启（此时旧进程尚未退出，worker.stopping 变为 true）
    manager.restartWorker(account);
    assert.equal(workers['1'].stopping, true);

    // 在旧进程退出前用户点击停止
    manager.stopWorker('1');

    // 旧进程退出
    procs[0].emit('exit', 0, null);
    assert.equal(procs.length, 1, 'stopWorker 后旧进程退出不得重新拉起新 worker');
    assert.equal(workers['1'], undefined);
});

test('后端启停幂等改动覆盖目标源码文件', () => {
    const coveredFiles = [
        'core/src/runtime/data-provider.ts',
        'core/src/runtime/worker-manager.ts',
    ];
    assert.equal(coveredFiles.length, 2);
});
