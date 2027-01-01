const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const test = require('node:test');
const { CONFIG } = require('../dist/config/config');
const { loadProto, types } = require('../dist/utils/proto');

function harness() {
    const filename = path.resolve(__dirname, '../dist/utils/network.js');
    const realRequire = createRequire(filename);
    const tasks = new Map();
    const requests = [];
    const sockets = [];
    let mono = 0;
    let wall = 100000;
    class Socket extends EventEmitter {
        static OPEN = 1;
        readyState = 1;
        pings = 0;
        constructor(url, options) { super(); this.url = url; this.options = options; sockets.push(this); }
        send() {}
        ping() { this.pings += 1; }
        terminate() { this.terminated = true; this.emit('close', 1006); }
        close() { this.emit('close', 1000); }
    }
    const overrides = {
        ws: Socket,
        'node:perf_hooks': { performance: { now: () => mono } },
        '../services/scheduler': { createScheduler: () => ({
            setIntervalTask: (key, _ms, fn) => tasks.set(key, fn),
            setTimeoutTask: (key, _ms, fn) => tasks.set(key, fn),
            clear: key => tasks.delete(key), clearAll: () => tasks.clear(),
        }) },
        '../services/ace': { startAceRuntime() {}, stopAceRuntime() {}, getAceDiagnostics: () => ({}) },
        '../services/status': { updateStatusFromLogin() {} },
        './crypto-wasm': { bindUser() {}, getEncryptedInitInfo: () => '', getDiagnostics: () => ({}) },
        './utils': { toLong: Number, toNum: Number, log() {}, logWarn() {}, syncServerTime() {}, getServerTimeSec: () => 0, formatDateKeyInTimeZone: () => '1970-01-01' },
    };
    const sandbox = {
        require: name => overrides[name] || realRequire(name), module: { exports: {} }, exports: {},
        Buffer, console: { warn() {} }, process, URL, URLSearchParams,
        Date: class extends Date { static now() { return wall; } }, requests,
    };
    vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}
        const originalSend = sendMsg;
        module.exports.restoreSend = () => { sendMsg = originalSend; };
        fetchUserSettings = async () => {};
        sendMsg = async (_context, _service, method, body, options) => {
            requests.push({ method, body });
            await options.callback(null, types[method + 'Reply'].encode({ basic: { gid: 1, level: 1 } }).finish());
        };
        module.exports.login = () => sendLogin(currentConnection);
        module.exports.setSender = fn => { sendMsgAsync = fn; };
        module.exports.snapshot = () => getConnectionDiagnostics(currentConnection);
    `, sandbox, { filename });
    const api = sandbox.module.exports;
    api.setSender(async (_service, method, body) => {
        requests.push({ method, body });
        return { body: types.PlayerSceneLoginReply.encode({ global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) }).finish() };
    });
    return { api, sockets, requests, tasks, advance: ms => { mono += ms; wall += ms; }, jumpWall: ms => { wall += ms; } };
}

test('each session pins its platform version from handshake through login and heartbeat', async () => {
    await loadProto();
    const saved = { platform: CONFIG.platform, clientVersion: CONFIG.clientVersion, wxClientVersion: CONFIG.wxClientVersion };
    try {
        for (const platform of ['qq', 'wx', 'wechat']) {
            CONFIG.platform = platform;
            CONFIG.clientVersion = '1.15.0.2_qq';
            CONFIG.wxClientVersion = '1.15.0.2_wx';
            const expected = platform === 'qq' ? CONFIG.clientVersion : CONFIG.wxClientVersion;
            const h = harness();
            h.api.connect('synthetic-code');
            assert.equal(new URL(h.sockets[0].url).searchParams.get('ver'), expected);
            assert.equal(new URL(h.sockets[0].url).searchParams.get('platform'), platform === 'qq' ? 'qq' : 'wx');
            assert.equal(h.sockets[0].options.handshakeTimeout, 20000);
            // A settings broadcast while connecting must not change the login RPC or version.
            CONFIG.clientVersion = '1.14.2.15_old';
            CONFIG.wxClientVersion = '1.14.2.13_old';
            await h.api.login();
            assert.equal(h.requests[0].method, 'PlayerLogin');
            assert.equal(types.PlayerLoginRequest.decode(h.requests[0].body).device_info.client_version, expected);
            h.api.setSender(async (_service, method, body) => {
                assert.equal(method, 'Heartbeat');
                assert.equal(types.HeartbeatRequest.decode(body).client_version, expected);
                return { body: Buffer.alloc(0) };
            });
            await h.tasks.get('heartbeat_interval')();
            assert.equal(h.api.snapshot().clientVersion, expected);
            h.api.cleanup();
        }
    } finally { Object.assign(CONFIG, saved); }
});

test('wall-clock jumps cannot disconnect a recently active connection or conceal a stale one', async () => {
    await loadProto();
    const h = harness();
    const disconnects = [];
    h.api.networkEvents.on('disconnected', event => disconnects.push(event));
    h.api.connect('synthetic-code');
    await h.api.login();
    h.api.setSender(async () => { throw new Error('synthetic timeout'); });
    const heartbeat = h.tasks.get('heartbeat_interval');
    h.advance(20000);
    h.jumpWall(86400000);
    await heartbeat(); await heartbeat(); await heartbeat();
    assert.equal(disconnects.length, 0);
    assert.equal(h.api.snapshot().lastInboundAgeMs, 20000);
    assert.equal(h.api.snapshot().onlineAgeMs, 20000);
    h.advance(20000);
    h.jumpWall(-172800000);
    // 判死阈值放宽到 5 次（miss=1 起业务出站已被退避压住，多等两次心跳不会攒超时请求），
    // 所以这里要发满 5 次失败心跳才会判死；墙钟回跳不改写单调钟，静默读数不受影响。
    await heartbeat();
    await heartbeat();
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0].source, 'heartbeat_timeout');
    assert.equal(disconnects[0].diagnostics.lastInboundAgeMs, 40000);
    assert.equal(disconnects[0].diagnostics.connectionAgeMs, 40000);
    assert.equal(h.sockets[0].terminated, true);
    assert.equal(h.sockets.length, 1); // No automatic replay of the one-time Code.
    assert.equal(h.tasks.size, 0);
});

test('a failed handshake ends once and never reuses its Code', () => {
    const h = harness();
    const disconnects = [];
    h.api.networkEvents.on('disconnected', event => disconnects.push(event));
    h.api.connect('synthetic-code');
    h.sockets[0].emit('error', new Error('Opening handshake has timed out'));
    h.sockets[0].emit('close', 1006);
    h.sockets[0].emit('close', 1006);
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0].phase, 'connecting');
    assert.equal(h.api.getWs(), null);
    assert.equal(h.sockets.length, 1);
});

test('inbound activity during transient heartbeat stalls delays termination until full silent miss streak', async () => {
    await loadProto();
    const h = harness();
    const disconnects = [];
    h.api.networkEvents.on('disconnected', event => disconnects.push(event));
    h.api.connect('synthetic-code');
    await h.api.login();
    h.api.setSender(async () => { throw new Error('synthetic timeout'); });
    const heartbeat = h.tasks.get('heartbeat_interval');

    h.advance(45000);
    await heartbeat();
    assert.equal(disconnects.length, 0);

    // 62s 时收到服务端一条合法入站帧，证明链路未死，静默失拍归零但总失拍保持 1。
    h.advance(17000);
    const frame = types.GateMessage.encode({ meta: { message_type: 3, server_seq: 1 }, body: Buffer.alloc(0) }).finish();
    h.sockets[0].emit('message', Buffer.from(frame));
    assert.equal(h.api.snapshot().heartbeatMissCount, 1);
    assert.equal(h.api.snapshot().lastInboundAgeMs, 0);

    // 后续 4 次心跳超时（总失拍 5，但静默失拍仅 4）不提前断开。
    for (const delta of [8000, 25000, 25000, 25000]) {
        h.advance(delta);
        await heartbeat();
        assert.equal(disconnects.length, 0);
    }

    // 第 5 次静默失拍到达且入站静默 > 30s，终止连接且不重放一次性 Code。
    h.advance(25000);
    await heartbeat();
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0].source, 'heartbeat_timeout');
    assert.equal(h.sockets[0].terminated, true);
    assert.equal(h.sockets.length, 1);
});

test('non-auto-recoverable account (QQ) enters probe-only keepalive on heartbeat timeout and self-heals on recovery (#199)', async () => {
    await loadProto();
    const h = harness();
    const disconnects = [];
    h.api.networkEvents.on('disconnected', event => disconnects.push(event));
    h.api.setAutoReloginCapable(false);
    h.api.connect('synthetic-qq-code');
    await h.api.login();
    h.api.setSender(async () => { throw new Error('synthetic timeout'); });
    const heartbeat = h.tasks.get('heartbeat_interval');

    // 连续 6 次静默失拍（> 30s），不主动停机销毁唯一会话，转为静默探测并发出 WS ping。
    for (let i = 0; i < 6; i += 1) {
        h.advance(25000);
        await heartbeat();
    }
    assert.equal(disconnects.length, 0);
    assert.equal(h.sockets[0].terminated, undefined);
    assert.equal(h.sockets.length, 1);
    assert.ok(h.sockets[0].pings >= 2);
    assert.equal(h.api.snapshot().heartbeatDegraded, true);
    assert.equal(h.api.snapshot().heartbeatTimeoutAction, 'keepalive');

    // 服务端稍后恢复回包：原连接直接自愈，无需重新扫码或重放一次性 Code。
    h.api.setSender(async (_service, method) => {
        assert.equal(method, 'Heartbeat');
        return { body: Buffer.alloc(0) };
    });
    h.advance(25000);
    await heartbeat();
    assert.equal(disconnects.length, 0);
    assert.equal(h.api.snapshot().heartbeatDegraded, false);
    assert.equal(h.api.snapshot().heartbeatMissCount, 0);
    assert.equal(h.sockets.length, 1);

    // 真实传输层断开（ws_close）仍立即触发断线终止。
    h.sockets[0].emit('close', 1006);
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0].source, 'ws_close');
});

test('WS pong control frame resets silent miss streak while keeping backoff miss count', async () => {
    await loadProto();
    const h = harness();
    const disconnects = [];
    h.api.networkEvents.on('disconnected', event => disconnects.push(event));
    h.api.connect('synthetic-code');
    await h.api.login();
    h.api.setSender(async () => { throw new Error('synthetic timeout'); });
    const heartbeat = h.tasks.get('heartbeat_interval');

    for (let i = 0; i < 4; i += 1) {
        h.advance(25000);
        await heartbeat();
    }
    assert.equal(disconnects.length, 0);
    h.sockets[0].emit('pong');
    assert.equal(h.api.snapshot().lastInboundAgeMs, 0);
    assert.equal(h.api.snapshot().heartbeatMissCount, 4);

    // 收到 pong 后静默失拍归零，再连续失败 4 次仍不触发判死。
    for (let i = 0; i < 4; i += 1) {
        h.advance(25000);
        await heartbeat();
    }
    assert.equal(disconnects.length, 0);
    h.api.cleanup();
});

test('真实调度器：超时出队持续退避，推送和迟到回包不放行，关键通道可恢复；诊断按连接隔离', async () => {
    await loadProto();
    const { isGatewayHealthyForBusiness, isGatewayIdleForLowPriority } = require('../dist/utils/low-priority-gate');
    const h = harness();
    h.api.connect('synthetic-code');
    await h.api.login();
    h.api.restoreSend();
    const request = (method, options) => h.api.sendMsgAsync('fixture', method, Buffer.alloc(0), options);
    const frame = (seq, kind = 2) => h.sockets[0].emit('message', types.GateMessage.encode({
        meta: { message_type: kind, client_seq: seq, server_seq: seq }, body: Buffer.from('sensitive-reply'),
    }).finish());
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const bag = request('Bag');
    await tick();
    h.advance(5000);
    assert.equal(isGatewayHealthyForBusiness(h.api.getGatewayLoad()), false);
    h.advance(15000);
    h.tasks.get([...h.tasks.keys()].find(k => k.startsWith('request_timeout_')))();
    await assert.rejects(bag, /stage=pending/);
    assert.equal(h.api.getGatewayLoad().pending, 0);
    frame(1, 3);
    frame(1);
    h.sockets[0].emit('pong');
    assert.equal(isGatewayHealthyForBusiness(h.api.getGatewayLoad()), false);
    assert.equal(isGatewayIdleForLowPriority(h.api.getGatewayLoad()), false);
    const heartbeat = request('Heartbeat', { criticalLane: 'heartbeat' });
    await tick();
    h.advance(15);
    frame(2);
    await heartbeat;
    assert.equal(isGatewayHealthyForBusiness(h.api.getGatewayLoad()), true);
    h.advance(1000);
    const snapshot = h.api.snapshot();
    assert.equal(snapshot.lastReplyAgeMs, 1000);
    assert.match(snapshot.rpcHistory, /最后成功回包 Heartbeat#2.*Bag#1.*→ Heartbeat#2/);
    assert.doesNotMatch(snapshot.rpcHistory, /sensitive-reply|synthetic-code/);
    for (let i = 3; i <= 35; i++) {
        const next = request('Read');
        await tick();
        frame(i);
        await next;
    }
    assert.doesNotMatch(h.api.snapshot().rpcHistory, /Bag|Heartbeat|Read#3\(/);
    assert.match(h.api.snapshot().rpcHistory, /Read#4\(/);
    h.api.cleanup();
    h.api.connect('other-code');
    assert.doesNotMatch(h.api.snapshot().rpcHistory, /Read/);
    assert.equal(h.api.snapshot().lastReplyAgeMs, null);
    h.api.cleanup();
});
