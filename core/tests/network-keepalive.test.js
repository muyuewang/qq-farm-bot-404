const test = require('node:test');
const assert = require('node:assert/strict');

const {
    CONFIG,
    DEFAULT_CLIENT_VERSION,
    DEFAULT_CLIENT_VERSION_UPDATED_AT,
    resolveClientVersion,
    resolveClientVersionUpdatedAt,
} = require('../dist/config/config');
const { GatewayTokenProvider, createGatewayToken } = require('../dist/utils/gateway-token');
const {
    HEARTBEAT_STALE_AFTER_MS,
    MAX_HEARTBEAT_MISSES,
    resolveHeartbeatPolicy,
    resolveHeartbeatTimeoutAction,
    shouldTerminateForHeartbeat,
    evaluateHeartbeatTimeout,
} = require('../dist/utils/keepalive-policy');
const { HeartbeatMonitor } = require('../dist/utils/network-heartbeat');
const {
    REQUEST_PRESSURE_LOG_INTERVAL_MS,
    countBlockingQueuedRequests,
    shouldLogRequestPressure,
} = require('../dist/utils/request-pressure');
const {
    compareHandshakeUrls,
    redactHandshakeCode,
} = require('../../tools/analyze-keepalive-capture');
const { loadProto } = require('../dist/utils/proto');
const { buildHeartbeatBody, buildLoginBody } = require('../dist/utils/network');

// 官方抓包 ws_00001_SEND.bin（会话版本 1.14.0.4_20260911）解密后的 Login 请求体。
const OFFICIAL_LOGIN_BODY =
    '180022002a1c0a11312e31342e302e345f3230323630393131120757696e646f777330003a0731323334353637'
    + '42180a0012001a0022002a086f746865722d717130023a0042004a00';
// 官方抓包 ws_00114_SEND.bin 解密后的 Heartbeat 请求体（gid 由抓包解出）。
const OFFICIAL_HEARTBEAT_BODY = '08f9d6ffc5041211312e31342e302e345f32303236303931311800';
const OFFICIAL_HEARTBEAT_GID = 1220537209;
// 抓包会话的版本号：固定为抓包当时的值，避免默认版本升级后无法复现官方字节。
const OFFICIAL_SESSION_VERSION = '1.14.0.4_20260911';

function withSessionVersion(version, run) {
    const previousVersion = CONFIG.clientVersion;
    const previousDeviceVersion = CONFIG.deviceInfo.clientVersion;
    CONFIG.clientVersion = version;
    CONFIG.deviceInfo.clientVersion = version;
    try {
        return run();
    } finally {
        CONFIG.clientVersion = previousVersion;
        CONFIG.deviceInfo.clientVersion = previousDeviceVersion;
    }
}

test('login request body reproduces the official capture byte for byte', async () => {
    await loadProto();
    withSessionVersion(OFFICIAL_SESSION_VERSION, () => {
        assert.equal(buildLoginBody().toString('hex'), OFFICIAL_LOGIN_BODY);
    });
});

test('heartbeat request body reproduces the official capture byte for byte', async () => {
    await loadProto();
    withSessionVersion(OFFICIAL_SESSION_VERSION, () => {
        assert.equal(buildHeartbeatBody(OFFICIAL_HEARTBEAT_GID).toString('hex'), OFFICIAL_HEARTBEAT_BODY);
    });
});

test('default client version has a release timestamp', () => {
    assert.equal(DEFAULT_CLIENT_VERSION, '1.19.0.2_20261228');
    assert.equal(DEFAULT_CLIENT_VERSION_UPDATED_AT, 1798397400000);
});

test('newer timestamp wins when resolving the client version', () => {
    const older = DEFAULT_CLIENT_VERSION_UPDATED_AT - 1;
    const newer = DEFAULT_CLIENT_VERSION_UPDATED_AT + 1;
    assert.deepEqual(resolveClientVersion('stored-without-time', undefined), {
        clientVersion: DEFAULT_CLIENT_VERSION,
        clientVersionUpdatedAt: DEFAULT_CLIENT_VERSION_UPDATED_AT,
    });
    assert.deepEqual(resolveClientVersion('stored-older', older), {
        clientVersion: DEFAULT_CLIENT_VERSION,
        clientVersionUpdatedAt: DEFAULT_CLIENT_VERSION_UPDATED_AT,
    });
    assert.deepEqual(resolveClientVersion('stored-equal', DEFAULT_CLIENT_VERSION_UPDATED_AT), {
        clientVersion: DEFAULT_CLIENT_VERSION,
        clientVersionUpdatedAt: DEFAULT_CLIENT_VERSION_UPDATED_AT,
    });
    assert.deepEqual(resolveClientVersion('stored-newer', newer), {
        clientVersion: 'stored-newer',
        clientVersionUpdatedAt: newer,
    });
});

test('client version timestamp changes only when the version changes', () => {
    const currentUpdatedAt = DEFAULT_CLIENT_VERSION_UPDATED_AT + 10;
    const now = currentUpdatedAt + 20;
    assert.equal(
        resolveClientVersionUpdatedAt('same', 'same', currentUpdatedAt, undefined, now),
        currentUpdatedAt,
    );
    assert.equal(
        resolveClientVersionUpdatedAt('changed', 'same', currentUpdatedAt, undefined, now),
        now,
    );
    assert.equal(
        resolveClientVersionUpdatedAt('default', 'custom', currentUpdatedAt, DEFAULT_CLIENT_VERSION_UPDATED_AT, now),
        DEFAULT_CLIENT_VERSION_UPDATED_AT,
    );
});

test('ordinary gateway tokens retain the official random format', () => {
    for (let index = 0; index < 256; index += 1) {
        assert.match(createGatewayToken(), /^[A-Z0-9]{64,127}=$/i);
    }
});

test('the TSDK initialization credential is consumed exactly once', () => {
    const provider = new GatewayTokenProvider();
    const initToken = `${'A'.repeat(150)}==`;

    assert.equal(provider.stageInitToken(initToken), 152);
    assert.equal(provider.next(), initToken);
    assert.match(provider.next(), /^[A-Z0-9]{64,127}=$/i);

    provider.stageInitToken(initToken);
    provider.clear();
    assert.notEqual(provider.next(), initToken);
});

test('invalid TSDK initialization credentials are rejected', () => {
    const provider = new GatewayTokenProvider();
    assert.throws(() => provider.stageInitToken('token with spaces'), /格式无效/);
});

test('heartbeat policy tolerates transient stalls but terminates a stale connection', () => {
    // 判死阈值 3→5：miss=1 起业务出站已被退避压住，多等 50s 不会攒超时请求，
    // 换来「服务端慢 60~90s 又缓过来」的抖动可以自愈（issue #60 这类神秘商人报错）。
    assert.equal(MAX_HEARTBEAT_MISSES, 5);
    assert.equal(HEARTBEAT_STALE_AFTER_MS, 30000);
    assert.equal(shouldTerminateForHeartbeat(4, 120000), false);
    assert.equal(shouldTerminateForHeartbeat(5, 30000), false);
    assert.equal(shouldTerminateForHeartbeat(5, 30001), true);
    assert.equal(shouldTerminateForHeartbeat(8, 1000), false);

    assert.deepEqual(resolveHeartbeatPolicy({}), { maxMisses: 5, staleAfterMs: 30000 });
    assert.deepEqual(resolveHeartbeatPolicy({
        FARM_HEARTBEAT_MAX_MISSES: '8',
        FARM_HEARTBEAT_STALE_AFTER_MS: '90000',
    }), { maxMisses: 8, staleAfterMs: 90000 });
    // 超出安全边界时钳制，既防止过小误杀，也防止无限挂起。
    assert.deepEqual(resolveHeartbeatPolicy({
        FARM_HEARTBEAT_MAX_MISSES: '1',
        FARM_HEARTBEAT_STALE_AFTER_MS: '1000',
    }), { maxMisses: 3, staleAfterMs: 15000 });
    assert.deepEqual(resolveHeartbeatPolicy({
        FARM_HEARTBEAT_MAX_MISSES: '999',
        FARM_HEARTBEAT_STALE_AFTER_MS: '9999999',
    }), { maxMisses: 20, staleAfterMs: 600000 });
    assert.equal(shouldTerminateForHeartbeat(5, 60000, { maxMisses: 7, staleAfterMs: 60000 }), false);
    assert.equal(shouldTerminateForHeartbeat(7, 60001, { maxMisses: 7, staleAfterMs: 60000 }), true);
});

test('HeartbeatMonitor resets silentMisses on inbound frame without clearing backoff misses', () => {
    let now = 0;
    const monitor = new HeartbeatMonitor({
        now: () => now,
        shouldTerminate: (misses, inboundSilenceMs) => shouldTerminateForHeartbeat(misses, inboundSilenceMs),
    });
    // 复现 issue #196：miss 1 后在 62s 仍有服务端入站帧，连接此时未静默死亡。
    now = 45000;
    assert.equal(monitor.noteFailure(now).shouldTerminate, false);
    now = 62000;
    monitor.noteInbound(now);
    assert.equal(monitor.getMissCount(), 1, '总失拍保留，继续维持网关健康退避');
    assert.equal(monitor.getSilentMissCount(), 0, '入站帧重置静默后连续失拍计数');

    // 后续 4 次心跳超时（总 misses 达到 5，但静默后仅 4 次）不提前判死。
    for (const ts of [70000, 95000, 120000, 145000]) {
        now = ts;
        const failure = monitor.noteFailure(now);
        assert.equal(failure.shouldTerminate, false);
    }
    assert.equal(monitor.getMissCount(), 5);
    assert.equal(monitor.getSilentMissCount(), 4);

    // 第 5 次静默后连续心跳超时才触发判死，避免僵尸连接无限挂起。
    now = 170000;
    const finalFailure = monitor.noteFailure(now);
    assert.equal(finalFailure.misses, 6);
    assert.equal(finalFailure.silentMisses, 5);
    assert.equal(finalFailure.inboundSilenceMs, 108000);
    assert.equal(finalFailure.shouldTerminate, true);
});

test('handshake comparison removes only Code and compares every other URL byte', () => {
    const first = 'wss://example.test/prod/ws?platform=qq&code=first&ver=1.13.2.10&extra=A%2FB';
    const second = 'wss://example.test/prod/ws?platform=qq&code=second&ver=1.13.2.10&extra=A%2FB';
    const changed = 'wss://example.test/prod/ws?platform=qq&code=third&ver=1.13.2.10&extra=A%2Fb';

    assert.equal(
        redactHandshakeCode(first),
        'wss://example.test/prod/ws?platform=qq&code=[REDACTED]&ver=1.13.2.10&extra=A%2FB',
    );
    assert.deepEqual(compareHandshakeUrls([first, second]), {
        count: 2,
        distinctUrlsIgnoringCode: 1,
        identicalExceptCode: true,
        distinctCodes: 2,
        allCodesPresentAndDistinct: true,
    });
    assert.equal(compareHandshakeUrls([first, changed]).identicalExceptCode, false);
});

test('a background only backlog is not reported as gateway pressure', () => {
    const backgroundOnly = [{ requestClass: 'background' }, { requestClass: 'background' }, { requestClass: 'background' }];

    assert.equal(countBlockingQueuedRequests(backgroundOnly), 0);
    assert.equal(shouldLogRequestPressure(backgroundOnly, 60000, 0), false);
    assert.equal(shouldLogRequestPressure([], 60000, 0), false);
});

test('a single queued request is normal serialization, not gateway pressure', () => {
    const oneBackground = [{ requestClass: 'background' }, { requestClass: 'farm' }];

    assert.equal(countBlockingQueuedRequests(oneBackground), 1);
    assert.equal(shouldLogRequestPressure(oneBackground, 60000, 0), false, 'pending=1/queued=1 属常态，不刷告警');
});

test('undispatchable requests are reported once per throttle window', () => {
    const queue = [{ requestClass: 'background' }, { requestClass: 'farm' }, { requestClass: 'critical' }];

    assert.equal(REQUEST_PRESSURE_LOG_INTERVAL_MS, 5000);
    assert.equal(countBlockingQueuedRequests(queue), 2);
    assert.equal(shouldLogRequestPressure(queue, 20000, 0), true);
    assert.equal(shouldLogRequestPressure(queue, 20000, 20000 - REQUEST_PRESSURE_LOG_INTERVAL_MS), true);
    assert.equal(shouldLogRequestPressure(queue, 20000, 20001 - REQUEST_PRESSURE_LOG_INTERVAL_MS), false);
});

// ===== 网关自愈取证接线（issue #60：服务端单会话停写导致整连接请求超时）=====
// 三个取证模块只读不参与判定；心跳恢复事件用来统计「服务端慢 60~90s 又缓过来」的自愈次数。
test('网关取证接线：流量计 / 停顿探针 / TCP 快照 / 心跳恢复 全部到位', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '../..');
    const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

    const network = read('core/src/utils/network.ts');
    assert.match(network, /require\('\.\/traffic-meter'\)/);
    assert.match(network, /require\('\.\/stall-probe'\)/);
    assert.match(network, /require\('\.\/tcp-queue'\)/);
    // 入站分账：回包与推送分开记
    assert.match(network, /trafficMeter\.recordInbound\('push'\)/);
    assert.match(network, /trafficMeter\.recordInbound\('response'\)/);
    // 出站按班次记账
    assert.match(network, /trafficMeter\.recordOutbound\(request\.requestClass, request\.methodName\)/);
    // 每分钟流量快照 + 停顿探测
    assert.match(network, /'traffic_stats'/);
    assert.match(network, /stallProbe\.tick\(\)/);
    // 心跳恢复事件与取证增强
    assert.match(network, /heartbeat_recovered/);
    assert.match(network, /掉线前 60s 流量 /);
    assert.match(network, /stallProbe\.summary\(\)/);
    assert.match(network, /function formatTcpSnapshot/);
    // 内核层 keepalive
    assert.match(network, /setKeepAlive\?\.\(true, 15000\)/);

    for (const file of ['core/src/utils/stall-probe.ts', 'core/src/utils/traffic-meter.ts', 'core/src/utils/tcp-queue.ts']) {
        assert.ok(fs.existsSync(path.join(ROOT, file)), `缺少 ${file}`);
    }

    // 判死阈值放宽到 5 次：服务端单会话停写（issue #60）无法靠更快判死救回，
    // 但「服务端慢 60~90s 又缓过来」的抖动可以自愈，不再需要人工重启。
    const policy = read('core/src/utils/keepalive-policy.ts');
    assert.match(policy, /const MAX_HEARTBEAT_MISSES = 5;/);
});

test('heartbeat timeout policy differentiates non-recoverable accounts and supports env overrides (#199)', () => {
    // 无自动连回能力（如 QQ 或无长凭据微信）：默认进入 keepalive 静默探测，不主动停机销毁唯一会话。
    assert.equal(resolveHeartbeatTimeoutAction({ autoReloginCapable: false }, {}), 'keepalive');
    assert.equal(resolveHeartbeatTimeoutAction({ autoReloginCapable: true }, {}), 'terminate');
    assert.equal(resolveHeartbeatTimeoutAction({}, {}), 'terminate');

    const qqDecision = evaluateHeartbeatTimeout(5, 60000, { autoReloginCapable: false }, {});
    assert.equal(qqDecision.action, 'keepalive');
    assert.equal(qqDecision.shouldTerminate, false);
    assert.equal(qqDecision.shouldProbeKeepalive, true);

    const wxDecision = evaluateHeartbeatTimeout(5, 60000, { autoReloginCapable: true }, {});
    assert.equal(wxDecision.action, 'terminate');
    assert.equal(wxDecision.shouldTerminate, true);
    assert.equal(wxDecision.shouldProbeKeepalive, false);

    // 环境变量显式关闭停机（FARM_HEARTBEAT_TIMEOUT_ACTION=keepalive 或 FARM_HEARTBEAT_MAX_MISSES=0）
    assert.equal(resolveHeartbeatTimeoutAction({ autoReloginCapable: true }, { FARM_HEARTBEAT_TIMEOUT_ACTION: 'keepalive' }), 'keepalive');
    assert.equal(resolveHeartbeatTimeoutAction({ autoReloginCapable: true }, { FARM_HEARTBEAT_MAX_MISSES: '0' }), 'keepalive');
    const disabledDecision = evaluateHeartbeatTimeout(10, 120000, { autoReloginCapable: true }, { FARM_HEARTBEAT_MAX_MISSES: '0' });
    assert.equal(disabledDecision.shouldTerminate, false);
    assert.equal(disabledDecision.shouldProbeKeepalive, true);

    // 环境变量显式强制停机（即使无自动连回能力）
    assert.equal(resolveHeartbeatTimeoutAction({ autoReloginCapable: false }, { FARM_HEARTBEAT_TIMEOUT_ACTION: 'terminate' }), 'terminate');
    assert.equal(evaluateHeartbeatTimeout(5, 60000, { autoReloginCapable: false }, { FARM_HEARTBEAT_TIMEOUT_ACTION: 'terminate' }).shouldTerminate, true);

    // 可选上限：FARM_HEARTBEAT_NON_RECOVERABLE_MAX_MISSES 允许非自动连回账号在更高阈值才停机。
    const envWithCeiling = { FARM_HEARTBEAT_NON_RECOVERABLE_MAX_MISSES: '8' };
    assert.deepEqual(
        evaluateHeartbeatTimeout(7, 120000, { autoReloginCapable: false }, envWithCeiling),
        { action: 'keepalive', maxMisses: 8, staleAfterMs: 30000, shouldTerminate: false, shouldProbeKeepalive: true },
    );
    assert.deepEqual(
        evaluateHeartbeatTimeout(8, 120000, { autoReloginCapable: false }, envWithCeiling),
        { action: 'keepalive', maxMisses: 8, staleAfterMs: 30000, shouldTerminate: true, shouldProbeKeepalive: false },
    );
});

test('周期性自动化任务与自动连回能力同步接线到位', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '../..');
    const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

    const worker = read('core/src/core/worker.ts');
    assert.match(worker, /function queuePeriodicCheck[\s\S]*?isGatewayHealthyForBusiness\(getGatewayLoad\(\)\)/);
    assert.match(worker, /isGatewayHealthyForBusiness\(getGatewayLoad\(\)\)\) return;\s*lastDailyRunDate = today;/);
    assert.match(worker, /setAutoReloginCapable\(/);

    const travel = read('core/src/services/travel-auto.ts');
    assert.match(travel, /async function runTravelTick[\s\S]*?isGatewayHealthyForBusiness\(getGatewayLoad\(\)\)/);

    const petCare = read('core/src/services/pet-care-auto.ts');
    assert.match(petCare, /async function runPetCareTick[\s\S]*?isGatewayHealthyForBusiness\(getGatewayLoad\(\)\)/);

    const workerManager = read('core/src/runtime/worker-manager.ts');
    assert.match(workerManager, /autoReloginCapable/);
    const runtimeEngine = read('core/src/runtime/runtime-engine.ts');
    assert.match(runtimeEngine, /canAutoReloginAccount:/);
});
