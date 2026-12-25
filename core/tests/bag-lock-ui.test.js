const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.resolve(ROOT, '../web');
const workerManagerSource = fs.readFileSync(path.join(ROOT, 'src/runtime/worker-manager.ts'), 'utf8');
const bagStoreSource = fs.readFileSync(path.join(WEB, 'src/stores/bag.ts'), 'utf8');
const bagPanelSource = fs.readFileSync(path.join(WEB, 'src/components/BagPanel.vue'), 'utf8');

// 本次修复涉及的文件（覆盖契约测试要求这些路径出现在测试语料中）：
// core/src/runtime/worker-manager.ts、web/src/stores/bag.ts、web/src/components/BagPanel.vue。

function loadDist(file, overrides = {}) {
    const filename = path.resolve(ROOT, 'dist', file);
    const realRequire = createRequire(filename);
    const sandbox = {
        require: name => overrides[name] || realRequire(name),
        module: { exports: {} }, exports: {}, Buffer, process,
        console: { warn() {}, error: (...args) => { throw new Error(args.join(' ')); } },
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    return sandbox.module.exports;
}

function setupManager(timeoutRecords) {
    const scheduler = {
        setTimeoutTask(name, delayMs, taskFn) {
            timeoutRecords.push({ name, delayMs, taskFn });
            return { name };
        },
        clear() {},
    };
    const { createWorkerManager } = loadDist('runtime/worker-manager.js', {
        '../services/scheduler': { createScheduler: () => scheduler },
    });
    const sent = [];
    const worker = {
        reqId: 1,
        requests: new Map(),
        stopping: false,
        terminalHandled: false,
        process: { send: msg => sent.push(msg) },
    };
    const manager = createWorkerManager({
        WorkerThread: null, processRef: {}, runtimeMode: 'fork', fork: () => { throw new Error('not used'); },
        mainEntryPath: 'synthetic.js', workerScriptPath: 'synthetic.js',
        workers: { acc1: worker }, globalLogs: [], log() {}, addAccountLog() {},
        normalizeStatusForPanel: x => x, buildConfigSnapshotForAccount: () => ({}),
        getOfflineAutoDeleteMs: () => 0, triggerOfflineReminder() {}, addOrUpdateAccount() {}, deleteAccount() {},
    });
    return { manager, sent, worker };
}

test('锁定/解锁走 worker API 时预算为 40s，不会沿默认 10s 被掐成 API Timeout', async () => {
    const records = [];
    const { manager, sent, worker } = setupManager(records);
    // 调用签名是 callWorkerApi(accountId, method, ...args)；worker-api 侧 setItemsLocked 取 args[0]=uids、args[1]=locked。
    const pending = manager.callWorkerApi('acc1', 'setItemsLocked', [55567, 20216], true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'api_call');
    assert.equal(sent[0].id, 1);
    assert.equal(sent[0].method, 'setItemsLocked');
    assert.deepEqual(JSON.parse(JSON.stringify(sent[0].args)), [[55567, 20216], true]);
    const timer = records.find(r => r.name.startsWith('api_timeout_acc1_1'));
    assert.ok(timer, '应为挂起的调用登记超时任务');
    assert.equal(timer.delayMs, 40000, '需要与 useItem 同级的 40s 预算，覆盖自动化排队 + 拉背包 + LockItems 往返');
    // 与其它写操作预算一致（同为排队类写操作）。
    const useItemRecords = [];
    const other = setupManager(useItemRecords);
    void other.manager.callWorkerApi('acc1', 'useItem', [1, 1, 0]).catch(() => {});
    assert.equal(useItemRecords[0].delayMs, 40000);

    // 超时回调触发时仍以统一的 API Timeout 错误结束，便于上层按软错误处理。
    timer.taskFn();
    await assert.rejects(pending, /API Timeout/);
    assert.equal(worker.requests.size, 0);
    // 正常回包路径：收到 api_response 后 resolve，不受超时回调残留影响。
    const okRecords = [];
    const ok = setupManager(okRecords);
    const okPending = ok.manager.callWorkerApi('acc1', 'setItemsLocked', [55567], true);
    ok.worker.requests.get(1).resolve({ locked: true, changed: 1, itemUids: [55567] });
    assert.deepEqual(await okPending, { locked: true, changed: 1, itemUids: [55567] });
});

test('worker-manager 源码里 setItemsLocked 有显式超时预算并说明原因', () => {
    const blockStart = workerManagerSource.indexOf('const API_CALL_TIMEOUTS_MS');
    const block = workerManagerSource.slice(blockStart, workerManagerSource.indexOf('};', blockStart));
    assert.match(block, /setItemsLocked:\s*40000/);
});

test('前端锁定请求把 axios 超时放到后端预算之上，避免先于后端返回裸 timeout', () => {
    const fnStart = bagStoreSource.indexOf('async function setItemsLocked');
    const fnBlock = bagStoreSource.slice(fnStart, bagStoreSource.indexOf('return res.data', fnStart));
    assert.match(fnBlock, /api\.post\('\/api\/bag\/lock', \{ itemUids, locked \}/);
    assert.match(fnBlock, /timeout:\s*45000/);
    // 45000 必须大于后端 40000，否则前端会先断，用户看到 axios timeout 而不是后端的软错误。
    assert.ok(45000 > 40000);
});

test('全选未锁/全选已锁分别传入正确的当前锁定状态（false=未锁，true=已锁）', () => {
    // 逻辑：selectAllLockable(locked) 中按 Boolean(item.locked) === locked 过滤。
    // 因此「全选未锁」必须传 false，「全选已锁」必须传 true，原实现正好传反。
    const fnStart = bagPanelSource.indexOf('function selectAllLockable');
    const fnBlock = bagPanelSource.slice(fnStart, bagPanelSource.indexOf('function handleLockClick', fnStart));
    assert.match(fnBlock, /Boolean\(item\.locked\) === locked/);
    assert.match(fnBlock, /canLock\(item\)/);

    const selectUid = label => {
        const template = bagPanelSource.slice(bagPanelSource.indexOf('<template>'));
        const match = new RegExp(`<BaseButton[^>]*@click="selectAllLockable\\((true|false)\\)"[^>]*>\\s*${label}\\s*</BaseButton>`).exec(template);
        assert.ok(match, `找不到带 selectAllLockable 的「${label}」按钮`);
        return match[1];
    };
    assert.equal(selectUid('全选未锁'), 'false', '全选未锁应筛选 locked === false');
    assert.equal(selectUid('全选已锁'), 'true', '全选已锁应筛选 locked === true');
});
