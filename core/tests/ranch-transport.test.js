const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const CELL_FIXTURE = { id: 101 };
const SCENE_TIMEOUT = '请求超时: PlayerSceneLogin (stage=pending, pending=2, queued=0, active=Heartbeat 6.98s(#284))';

// 网络与 proto 用固定桩件，场景串行锁和发送上下文走真实实现。
function loadTransport({ unlocked = true, globalSceneId = 1, restoreFails = false, restoreError = null, gatewayLoad = { heartbeatMisses: 0 }, swapSocket = false, contextChecks = [] } = {}) {
    const events = [];
    let socket = { id: 'first' };
    let scene = globalSceneId;
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    mock('utils/network', {
        getUserState: () => ({ unlockedSceneIds: unlocked ? [1, 2] : [1], globalSceneId: scene }),
        getWs: () => socket,
        getGatewayLoad: () => gatewayLoad,
        invalidateGameScene: reason => events.push({ kind: 'invalidate', reason }),
        sendMsgAsync: async (service, method, body, options = {}) => {
            events.push({ kind: 'attempt', service, method, options });
            // 与 network.sendMsg 一致：beforeSend 返回错误即拒绝，包发出后才回调 onSent。
            const blocked = options.beforeSend?.();
            if (blocked) throw blocked;
            options.onSent?.();
            return { body: Buffer.alloc(0) };
        },
        loginGameScene: async id => {
            events.push({ kind: 'login', id });
            if (restoreFails && id === globalSceneId) throw restoreError || new Error('游戏场景登录回包不完整');
            scene = id;
            return id === 2 ? { big_farm_scene_ext_data: Buffer.alloc(0) } : null;
        },
    });
    const request = { fromObject: input => ({ input }), encode: () => ({ finish: () => Buffer.alloc(0) }) };
    mock('utils/proto', {
        types: {
            RanchSceneData: { decode: () => ({ homestead_cells: CELL_FIXTURE }) },
            RanchHarvestRanchRequest: request,
            RanchHarvestRanchReply: { decode: () => ({ ret: 0 }) },
            RanchUseRequest: request,
            RanchUseReply: { decode: () => ({ ret: 0 }) },
        },
    });
    mock('utils/utils', { logWarn: (tag, message) => events.push({ kind: 'warn', message }) });
    for (const name of ['services/ranch/transport', 'services/automation-lock', 'services/ranch/context']) delete require.cache[require.resolve(`../dist/${name}`)];
    const { inScene, rpc, isUnlocked } = require('../dist/services/ranch/transport');
    const { runWithSendContext } = require('../dist/services/ranch/context');
    return {
        events, inScene, isUnlocked,
        runWrite: (route, input) => runWithSendContext({
            check: () => contextChecks.shift() || null,
            onSent: () => events.push({ kind: 'onSent' }),
        }, () => rpc(route, input, true)),
        runRpc: (route, input, rpcOptions) => rpc(route, input, true, undefined, rpcOptions),
        enterScene: async (hook) => {
            let cells;
            const result = await inScene(async value => {
                cells = value;
                if (swapSocket) socket = { id: 'reconnected' };
                return hook ? hook(value) : { status: 'ok' };
            });
            return { result, cells };
        },
    };
}

test('牧场未解锁时拒绝进入场景，也不发起任何登录', async () => {
    const h = loadTransport({ unlocked: false });
    await assert.rejects(h.enterScene(), error => error.code === 'RANCH_LOCKED');
    assert.deepEqual(h.events, []);
    assert.equal(h.isUnlocked(), false);
});

test('从别的场景进牧场操作后必须切回原场景', async () => {
    const h = loadTransport({ globalSceneId: 1 });
    const { result, cells } = await h.enterScene();
    assert.deepEqual(cells, CELL_FIXTURE, '牧场场景数据应透传给调用方');
    assert.equal(result.status, 'ok');
    assert.deepEqual(h.events.map(e => [e.kind, e.id]), [['login', 2], ['login', 1]]);
});

test('已经位于牧场场景时不重复登录，也不做恢复', async () => {
    const h = loadTransport({ globalSceneId: 2 });
    const { cells } = await h.enterScene();
    assert.equal(cells, null, '已在牧场则沿用现有场景，不再解包场景数据');
    assert.deepEqual(h.events, []);
});

test('场景恢复失败重试两次仍失败时只标记未确认，不再销毁会话', async () => {
    const h = loadTransport({ globalSceneId: 1, restoreFails: true });
    const { result } = await h.enterScene();
    assert.equal(result.sceneRestored, false);
    assert.equal(result.refreshRequired, true);
    assert.doesNotMatch(result.notice, /重新登录/);
    assert.match(result.notice, /刷新页面核对/);
    assert.ok(!h.events.some(e => e.kind === 'invalidate'), '场景恢复失败不能强制断线重登');
    const restores = h.events.filter(e => e.kind === 'login' && e.id === 1);
    assert.equal(restores.length, 3, '首次恢复失败后应再重试两次');
    assert.ok(h.events.some(e => e.kind === 'warn' && /重试仍失败/.test(e.message)));
});

test('场景恢复只是请求超时时不得销毁会话，把判死交给心跳策略', async () => {
    const h = loadTransport({ globalSceneId: 1, restoreFails: true, restoreError: new Error(SCENE_TIMEOUT) });
    const { result } = await h.enterScene();
    assert.equal(result.sceneRestored, false);
    assert.equal(result.refreshRequired, true);
    assert.doesNotMatch(result.notice, /重新登录/);
    assert.ok(!h.events.some(e => e.kind === 'invalidate'), '网关无回包导致的普通超时不能提前 invalidateGameScene');
    assert.ok(h.events.some(e => e.kind === 'warn'));
});

test('心跳已漏拍时，场景回包不完整也先交给 keepalive 判死', async () => {
    const gatewayLoad = { heartbeatMisses: 2, oldestPendingAgeMs: 6980 };
    const h = loadTransport({ globalSceneId: 1, restoreFails: true, gatewayLoad });
    const { result } = await h.enterScene();
    assert.equal(result.refreshRequired, true);
    assert.ok(!h.events.some(e => e.kind === 'invalidate'), '连接已经静默，场景回包错误不能越过 5 次心跳判死窗口');
});

test('网关让路与队列满同样只是连接层不确定，不销毁会话', async () => {
    const busy = Object.assign(new Error('网关繁忙，后台请求已让路: PlayerSceneLogin'), { name: 'GatewayBusyError' });
    const queued = new Error('请求等待队列已满: PlayerSceneLogin (class=farm, limit=8)');
    for (const restoreError of [busy, queued]) {
        const h = loadTransport({ globalSceneId: 1, restoreFails: true, restoreError });
        const { result } = await h.enterScene();
        assert.equal(result.refreshRequired, true);
        assert.ok(!h.events.some(e => e.kind === 'invalidate'));
    }
});

test('瞬时网关错误判定不吞掉服务端明确错误', () => {
    const { isTransientGatewayError } = require('../dist/utils/low-priority-gate');
    assert.equal(isTransientGatewayError(new Error(SCENE_TIMEOUT)), true);
    assert.equal(isTransientGatewayError(new Error('请求超时: PlayerSceneLogin (stage=queued, pending=0)')), true);
    assert.equal(isTransientGatewayError(new Error('连接未打开: PlayerSceneLogin')), true);
    assert.equal(isTransientGatewayError(new Error('游戏场景登录回包不完整'), { heartbeatMisses: 2 }), true);
    assert.equal(isTransientGatewayError(new Error('游戏场景登录回包不完整'), { heartbeatMisses: 0 }), false);
    assert.equal(isTransientGatewayError(Object.assign(new Error('gamepb.globalscenepb.GlobalSceneService.PlayerSceneLogin 错误: code=1'), { name: 'GatewayError' })), false);
    const gate = fs.readFileSync(path.join(ROOT, 'core/src/utils/low-priority-gate.ts'), 'utf8');
    assert.match(gate, /function isTransientGatewayError/);
    assert.match(gate, /heartbeatMisses\) > 0\)/);
});

test('操作期间断线重连后不再补发场景恢复', async () => {
    const h = loadTransport({ globalSceneId: 1, swapSocket: true });
    await h.enterScene();
    assert.deepEqual(h.events.map(e => [e.kind, e.id]), [['login', 2]], '重连由登录流程统一恢复场景');
});

test('写入请求在发送前复核开关，关闭后不得发包', async () => {
    const blocked = new Error('牧场操作开关已关闭');
    const h = loadTransport({ contextChecks: [blocked] });
    await assert.rejects(h.runWrite('harvest', { all: true }), error => error === blocked);
    assert.deepEqual(h.events.map(e => e.kind), ['attempt'], '开关关闭时不得发包，onSent 不应触发');

    const allowed = loadTransport({ contextChecks: [] });
    await allowed.runWrite('harvest', { all: true });
    assert.deepEqual(allowed.events.map(e => e.kind), ['attempt', 'onSent']);
});

test('面板进入牧场场景不等待自动化任务最小间隔', async () => {
    const { runExclusiveAutomationTask } = require('../dist/services/automation-lock');
    const h = loadTransport({ globalSceneId: 1 });
    await runExclusiveAutomationTask('prior-automation', () => {});
    const startedAt = Date.now();
    await h.enterScene();
    assert.ok(Date.now() - startedAt < 800, 'inScene 应传 skipGap，避免面板读被 1.5s 间隔拖慢');
});

test('并发巡查串行执行，第二个任务等第一个恢复场景后才进入牧场', async () => {
    const h = loadTransport({ globalSceneId: 1 });
    let inside = 0;
    let peak = 0;
    const guard = async () => {
        inside++;
        peak = Math.max(peak, inside);
        await new Promise(resolve => setTimeout(resolve, 5));
        inside--;
        return { status: 'ok' };
    };
    await Promise.all([h.enterScene(guard), h.enterScene(guard)]);
    assert.equal(peak, 1, '两个巡查不得同时停留在牧场场景');
    assert.deepEqual(h.events.map(e => [e.kind, e.id]), [['login', 2], ['login', 1], ['login', 2], ['login', 1]]);
});

test('牧场 rpc 透传 expectedErrorCodes，useCan 的 1003002 不再触发系统告警', async () => {
    const h = loadTransport();
    await h.runRpc('useCan', { item: { id: 80021, uid: 11, count: 1 } }, { expectedErrorCodes: [1003002] });
    const attempt = h.events.find(event => event.kind === 'attempt' && event.method === 'Use');
    assert.ok(attempt, '应发起 Use 请求');
    assert.deepEqual(attempt.options.expectedErrorCodes, [1003002]);
});
