export {};
const { Buffer } = require('node:buffer');
const { performance } = require('node:perf_hooks');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { util: protobufUtil } = require('protobufjs');
const { CONFIG } = require('../config/config');
const { getClientVersion, getLoginDeviceInfo, isWechatPlatform } = require('./client-profile');
const { createScheduler } = require('../services/scheduler');
const { updateStatusFromLogin, updateStatusGold, updateStatusLevel } = require('../services/status');
const { recordOperation } = require('../services/stats');
const currencyLedger = require('../services/currency-ledger');
const { invalidateLandForecast } = require('../services/level-forecast');
const { types } = require('./proto');
const { toLong, toNum, syncServerTime, getServerTimeSec, formatDateKeyInTimeZone, log, logWarn, sleep } = require('./utils');
const cryptoWasm = require('./crypto-wasm');
const { GatewayTokenProvider } = require('./gateway-token');
const {
    resolveHeartbeatPolicy,
    resolveHeartbeatTimeoutAction,
    shouldTerminateForHeartbeat,
    evaluateHeartbeatTimeout,
} = require('./keepalive-policy');
const { HeartbeatMonitor } = require('./network-heartbeat');
const { ShareInfoCache } = require('./network-share-info');
const { countBlockingQueuedRequests, shouldLogRequestPressure } = require('./request-pressure');
const { TRAFFIC_STATS_LOG_INTERVAL_MS, createTrafficMeter } = require('./traffic-meter');
const { createStallProbe } = require('./stall-probe');
const { readSocketQueues } = require('./tcp-queue');
const {
    GATEWAY_STALL_PENDING_MS,
    LOW_PRIORITY_IDLE_POLL_MS,
    LOW_PRIORITY_IDLE_WAIT_MAX_MS,
    LOW_PRIORITY_QUEUE_WAIT_MS,
    isGatewayIdleForLowPriority,
} = require('./low-priority-gate');
const {
    describeRequestClassMarker,
    isClassQueueFull,
    maxQueuedForClass,
    resolveRequestClass,
    selectDispatchIndex,
} = require('./request-priority');
const { getAmbientRequestClass } = require('./request-context');
const { startAceRuntime, stopAceRuntime, getAceDiagnostics } = require('../services/ace');

// ============ 事件发射器 (用于推送通知) ============
const networkEvents = new EventEmitter();

// ============ 内部状态 ============
type ConnectionPhase = 'connecting' | 'login' | 'online';
type RequestPriority = 'low' | 'normal' | 'high';
/** 请求班次，见 utils/request-priority.ts。 */
type RequestClass = 'critical' | 'foreground' | 'farm' | 'friend' | 'background';
type CriticalLane = 'heartbeat' | 'ace';

interface RpcStamp {
    seq: number;
    method: string;
    at: number;
}

interface ConnectionContext {
    recentSends: RpcStamp[];
    lastReply?: RpcStamp;
    lastSuccess?: RpcStamp;
    awaitingGatewayReply: boolean;
    id: number;
    socket: WebSocket;
    phase: ConnectionPhase;
    writeTail?: Promise<void>;
    intentionalClose: boolean;
    finalized: boolean;
    loginInitialized: boolean;
    clientVersion: string;
    startedMono?: number;
    onlineMono?: number;
    heartbeat?: { attempts: number; replies: number; failures: number };
    heartbeatDegraded?: boolean;
}

/** 业务动作在发请求时声明的流水归因，见 currency-ledger.ts。 */
interface LedgerAttributionHint {
    key: string;
    label: string;
    summary?: string;
    method?: string;
    /** 该动作能产生的余额变化方向：`out` 只会扣款、`in` 只会入账；缺省表示两者可能。 */
    direction?: 'in' | 'out';
}

interface SendMsgOptions {
    beforeSend?: () => Error | null;
    onSent?: () => void;
    timeoutMs?: number;
    expectedErrorCodes?: readonly number[];
    /** 兼容旧调用：high→critical、low→background、normal 视为「未表态」交给环境班次。 */
    priority?: RequestPriority;
    /** 显式指定班次，优先于 priority 与环境班次。 */
    requestClass?: RequestClass;
    criticalLane?: CriticalLane;
    expectReply?: boolean;
    /** 显式归因：货币流水优先使用它，不再只靠方法名前缀猜测。 */
    ledgerAttribution?: LedgerAttributionHint;
}

interface PendingRequest {
    callback: (err: Error | null, body?: Buffer, meta?: any) => void;
    expectedErrorCodes: Set<number>;
    serviceName?: string;
    methodName?: string;
    startedMono?: number;
    sent?: RpcStamp;
    requestClass: RequestClass;
    criticalLane?: CriticalLane;
    ledgerAttribution?: LedgerAttributionHint;
}

interface QueuedRequest {
    beforeSend?: () => Error | null;
    onSent?: () => void;
    context: ConnectionContext;
    serviceName: string;
    methodName: string;
    bodyBytes: Buffer;
    expectedErrorCodes: Set<number>;
    resolve: (value: { body: Buffer; meta: any }) => void;
    reject: (reason: Error) => void;
    timeoutKey: string;
    queueWaitKey: string;
    seq: number | null;
    settled: boolean;
    requestClass: RequestClass;
    criticalLane?: CriticalLane;
    enqueuedAt: number;
    expectReply: boolean;
    ledgerAttribution?: LedgerAttributionHint;
}

class GatewayError extends Error {
    code: number;
    serviceName: string;
    methodName: string;
    errorMessage: string;
    clientSeq: number;

    constructor(meta: any) {
        const code = toNum(meta && meta.error_code);
        const serviceName = String((meta && meta.service_name) || '');
        const methodName = String((meta && meta.method_name) || '');
        const errorMessage = String((meta && meta.error_message) || '');
        super(`${serviceName}.${methodName} 错误: code=${code} ${errorMessage}`.trim());
        this.name = 'GatewayError';
        this.code = code;
        this.serviceName = serviceName;
        this.methodName = methodName;
        this.errorMessage = errorMessage;
        this.clientSeq = toNum(meta && meta.client_seq);
    }
}

/** background 班次请求让路时抛出的错误：不是业务失败，而是「现在不该占用连接」。 */
class GatewayBusyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GatewayBusyError';
    }
}

let ws: WebSocket | null = null;
let currentConnection: ConnectionContext | null = null;
let nextConnectionId = 1;
let clientSeq: number = 1;
let serverSeq: number = 0;
const pendingCallbacks = new Map<number, PendingRequest>();
const requestQueue: QueuedRequest[] = [];
// Gateway 是单连接复用，并发预算与班次优先级全部集中在 utils/request-priority.ts。
// 这里只保留日志里要展示多少条在途请求。
const MAX_DESCRIBED_PENDING_REQUESTS = 6;
// 每分钟的常规流量日志只打主指标一行；这两个阈值用来判断要不要附上归因与 TCP 取证。
// 峰值 8 次/秒以上、或一分钟内出站比入站多 5 个，都是服务端开始限流的前兆。
const TRAFFIC_ALERT_PEAK_RPS = 8;
const TRAFFIC_ALERT_BACKLOG = 5;
let nextRequestId = 1;
let wsErrorState = { code: 0, at: 0, message: '' };
let lastRequestPressureLogAt = 0;
let autoReloginCapable: boolean | undefined = undefined;
const networkScheduler = createScheduler('network');
const gatewayTokens = new GatewayTokenProvider();
const heartbeatMonitor = new HeartbeatMonitor({
    now: () => performance.now(),
    shouldTerminate: (misses: number, inboundSilenceMs: number) => shouldTerminateForHeartbeat(misses, inboundSilenceMs),
});
// 出站请求 / 入站帧的按秒记账，只用于日志取证，不参与任何调度判定。
const trafficMeter = createTrafficMeter();
// 定时器停顿探针：判定「墙钟/单调钟/事件循环/CPU 限流」谁出了问题，同样只用于取证。
const stallProbe = createStallProbe({ intervalMs: TRAFFIC_STATS_LOG_INTERVAL_MS });

function settleQueuedRequest(request: QueuedRequest, error?: Error, value?: { body: Buffer; meta: any }): void {
    if (request.settled) return;
    request.settled = true;
    networkScheduler.clear(request.timeoutKey);
    networkScheduler.clear(request.queueWaitKey);
    if (error) request.reject(error);
    else request.resolve(value!);
}

function pendingClassCount(requestClass: RequestClass): number {
    let count = 0;
    for (const pending of pendingCallbacks.values()) {
        if (pending.requestClass === requestClass) count += 1;
    }
    return count;
}

function pendingBusinessCount(): number {
    return pendingClassCount('foreground') + pendingClassCount('farm') + pendingClassCount('friend');
}

interface GatewayLoad {
    pending: number;
    queued: number;
    /** 队列里非 background 的请求数：只有这些代表「有人真的在等连接」。 */
    blockingQueued: number;
    criticalPending: number;
    businessPending: number;
    foregroundPending: number;
    backgroundPending: number;
    heartbeatMisses: number;
    awaitingGatewayReply: boolean;
    oldestPendingAgeMs: number;
}

function oldestPendingAgeMs(): number {
    const now = performance.now();
    let oldest = 0;
    for (const pending of pendingCallbacks.values()) {
        if (pending.startedMono === undefined) continue;
        const age = Math.max(0, now - pending.startedMono);
        if (age > oldest) oldest = age;
    }
    return oldest;
}

/** 后台任务用来判断「现在该不该占用连接」的负载快照。 */
function getGatewayLoad(): GatewayLoad {
    return {
        pending: pendingCallbacks.size,
        queued: requestQueue.length,
        blockingQueued: countBlockingQueuedRequests(requestQueue),
        criticalPending: pendingClassCount('critical'),
        businessPending: pendingBusinessCount(),
        foregroundPending: pendingClassCount('foreground'),
        backgroundPending: pendingClassCount('background'),
        heartbeatMisses: heartbeatMonitor.getMissCount(),
        awaitingGatewayReply: !!currentConnection?.awaitingGatewayReply,
        oldestPendingAgeMs: oldestPendingAgeMs(),
    };
}

function isGatewayIdleForBackground(): boolean {
    return isGatewayIdleForLowPriority(getGatewayLoad());
}

/**
 * 等网关空闲到可以插入后台请求；等不到就返回 false，由调用方整轮让路。
 * 只观察不排队，所以等待期间一点压力都不加给网关。
 */
async function waitForGatewayIdle(
    maxWaitMs: number = LOW_PRIORITY_IDLE_WAIT_MAX_MS,
    pollMs: number = LOW_PRIORITY_IDLE_POLL_MS,
): Promise<boolean> {
    const deadline = performance.now() + Math.max(0, Number(maxWaitMs) || 0);
    for (;;) {
        if (isGatewayIdleForBackground()) return true;
        if (performance.now() >= deadline) return false;
        await sleep(Math.max(20, Number(pollMs) || LOW_PRIORITY_IDLE_POLL_MS));
    }
}

/**
 * 挑出下一个可发送的请求。分层与容量规则全部在 utils/request-priority.ts 里，
 * 这里只负责清掉已结算的队列项、把选中项摘出来。
 */
function takeDispatchableRequest(): QueuedRequest | null {
    for (let index = requestQueue.length - 1; index >= 0; index--) {
        if (requestQueue[index].settled) requestQueue.splice(index, 1);
    }
    if (requestQueue.length === 0) return null;
    const index = selectDispatchIndex(requestQueue, Array.from(pendingCallbacks.values()), performance.now());
    if (index < 0) return null;
    return requestQueue.splice(index, 1)[0];
}

function drainRequestQueue(): void {
    while (requestQueue.length > 0) {
        const request = takeDispatchableRequest();
        if (!request) break;

        if (!isCurrentConnection(request.context) || request.context.phase !== 'online') {
            settleQueuedRequest(request, new Error(`连接未打开: ${request.methodName}`));
            continue;
        }

        const pending: PendingRequest | undefined = request.expectReply ? {
            serviceName: request.serviceName,
            methodName: request.methodName,
            startedMono: performance.now(),
            requestClass: request.requestClass,
            criticalLane: request.criticalLane,
            expectedErrorCodes: request.expectedErrorCodes,
            callback: (err, body, meta) => {
                if (err) settleQueuedRequest(request, err);
                else settleQueuedRequest(request, undefined, { body: body!, meta });
                drainRequestQueue();
            },
            ledgerAttribution: request.ledgerAttribution,
        } : undefined;
        sendMsg(request.context, request.serviceName, request.methodName, request.bodyBytes, pending, request).then((sent) => {
            if (sent) {
                trafficMeter.recordOutbound(request.requestClass, request.methodName);
                if (!request.expectReply) {
                    rememberNoReplyRequest(request);
                    settleQueuedRequest(request, undefined, { body: Buffer.alloc(0), meta: {} });
                    drainRequestQueue();
                }
                return;
            }
            if (request.seq !== null) pendingCallbacks.delete(request.seq);
            settleQueuedRequest(request, new Error(`发送失败: ${request.methodName}`));
            drainRequestQueue();
        }).catch((error: any) => {
            if (request.seq !== null) pendingCallbacks.delete(request.seq);
            settleQueuedRequest(request, error instanceof Error ? error : new Error(String(error)));
            drainRequestQueue();
        });
    }
}

function rejectAllQueuedRequests(reason: string): number {
    const entries = requestQueue.splice(0);
    for (const request of entries) settleQueuedRequest(request, new Error(reason));
    return entries.length;
}

function rejectAllPendingRequests(reason = '请求被中断'): number {
    const entries = Array.from(pendingCallbacks.entries());
    pendingCallbacks.clear();
    for (const [, pending] of entries) {
        try {
            pending.callback(new Error(reason));
        } catch {
            // ignore callback failure
        }
    }
    return entries.length;
}

/**
 * 时长换成一位小数的可读单位。
 *
 * 原来直接把 performance.now() 的浮点差拼进日志，于是出现
 * `GetCloseFriends#192:1.9649000000208616ms` 这种尾数，一条日志里三四个这样的数字，
 * 读的时候要在噪声里找主体。
 */
function formatLatency(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return '0ms';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 10000) return `${(ms / 1000).toFixed(2)}s`;
    return `${Math.round(ms / 1000)}s`;
}

/** 字节数换成 KB/MB：`read=176884` 这种六位数没人能一眼换算成 173KB。 */
function formatBytes(bytes: number): string {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
    return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

// 只记发送顺序、方法、序号和单调时间，绝不保存请求体、返回内容或登录参数。
function describeRpcHistory(context: ConnectionContext, limit = 8): string {
    const now = performance.now();
    const describe = (rpc?: RpcStamp) => rpc
        ? `${rpc.method}#${rpc.seq}(${formatLatency(now - rpc.at)}前)` : '无';
    return `最后成功回包 ${describe(context.lastSuccess)} · 近期发送 ${(context.recentSends ?? []).slice(-limit).map(describe).join(' → ') || '无'}`;
}

function describePendingRequests(): string {
    if (pendingCallbacks.size === 0) return '无';
    const now = performance.now();
    return Array.from(pendingCallbacks.entries())
        .slice(0, MAX_DESCRIBED_PENDING_REQUESTS)
        .map(([seq, pending]) => {
            const method = pending.methodName || 'unknown';
            const ageMs = pending.startedMono !== undefined ? Math.max(0, now - pending.startedMono) : 0;
            return `${method} ${formatLatency(ageMs)}(#${seq})`;
        })
        .join(' · ');
}

function describeQueuedRequests(): string {
    if (requestQueue.length === 0) return '无';
    return requestQueue
        .slice(0, 8)
        .map(request => `${describeRequestClassMarker(request)}${request.methodName || 'unknown'}`)
        .join(' · ');
}

function logRequestPressure(): void {
    const now = performance.now();
    if (!shouldLogRequestPressure(requestQueue, now, lastRequestPressureLogAt)) return;
    lastRequestPressureLogAt = now;
    // 明细为空时整段省略，别在告警里留「在途明细 无」这种占位。
    const parts: string[] = [`在途 ${pendingCallbacks.size}`, `排队 ${requestQueue.length}`];
    const active = describePendingRequests();
    if (active !== '无') parts.push(`在途明细 ${active}`);
    const queued = describeQueuedRequests();
    if (queued !== '无') parts.push(`排队明细 ${queued}`);
    logWarn('系统', `Gateway 请求压力 · ${parts.join(' · ')}`);
}

// ============ 用户状态 (登录后设置) ============
const userState = {
    gid: 0,
    name: '',
    level: 0,
    gold: 0,
    exp: 0,
    coupon: 0,
    goldBean: 0,
    openId: '',
    avatarUrl: '',
    globalSceneId: 1,
    unlockedSceneIds: [] as number[],
};

function getUserState() { return userState; }

const shareInfoCache = new ShareInfoCache({
    dateKey: () => formatDateKeyInTimeZone(getServerTimeSec() * 1000, 'Asia/Shanghai'),
    normalizeId: (key: string) => /^\d+$/.test(key) ? key : protobufUtil.longFromHash(key, false).toString(),
});
function applyShareInfos(infos: Record<string, any>): void {
    shareInfoCache.apply(infos);
}
function getDailyShareInfo(id: number): any {
    return shareInfoCache.get(id);
}

async function loginGameScene(globalSceneId: number, options?: { expectedErrorCodes?: readonly number[] }): Promise<any> {
    const body = types.PlayerSceneLoginRequest.encode({ global_scene_id: globalSceneId }).finish();
    const response = await sendMsgAsync('gamepb.globalscenepb.GlobalSceneService', 'PlayerSceneLogin', body, options);
    const scene = types.PlayerSceneLoginReply.decode(response.body);
    const data = globalSceneId === 2 ? scene.big_farm_scene_ext_data
        : globalSceneId === 3 ? scene.restaurant_scene_ext_data : scene.farm_scene_ext_data;
    if (scene.global_scene_id !== globalSceneId || !data?.length) throw new Error('游戏场景登录回包不完整');
    userState.globalSceneId = globalSceneId;
    // 场景登录成功本身就是解锁证据：部分 QQ 扫码会话的 PlayerLogin 回包会漏掉
    // unlocked_scene_ids，这里补回缓存，避免牧场在会话期内被一直判成未解锁。
    if (!userState.unlockedSceneIds.includes(globalSceneId)) {
        userState.unlockedSceneIds = [...userState.unlockedSceneIds, globalSceneId].sort((a, b) => a - b);
    }
    if (toNum(scene.server_time) > 0) syncServerTime(toNum(scene.server_time));
    return scene;
}
function getWsErrorState() { return { ...wsErrorState }; }
function setWsErrorState(code: number, message: string): void {
    wsErrorState = { code: Number(code) || 0, at: Date.now(), message: message || '' };
}
function clearWsErrorState(): void {
    wsErrorState = { code: 0, at: 0, message: '' };
}

function hasOwn(obj: any, key: string): boolean {
    return !!obj && Object.hasOwn(obj, key);
}

// 登录后获取用户设置
async function fetchUserSettings(): Promise<void> {
    try {
        const body = types.GetUserSettingsRequest.encode(types.GetUserSettingsRequest.create({})).finish();
        const { body: replyBody } = await sendMsgAsync('gamepb.userpb.UserService', 'GetUserSettings', body);
        const reply = types.GetUserSettingsReply.decode(replyBody);
        if (reply.settings) {
            log('系统', `用户设置已同步`);
        }
    } catch {
        // 忽略获取失败
    }
}

// ============ 消息编解码 ============
function isCurrentConnection(context: ConnectionContext): boolean {
    return currentConnection === context && ws === context.socket && !context.finalized;
}

async function sendMsg(context: ConnectionContext, serviceName: string, methodName: string, bodyBytes: Buffer, pending?: PendingRequest, hooks?: Pick<SendMsgOptions, 'beforeSend' | 'onSent'> & { settled?: boolean; seq?: number | null }): Promise<boolean> {
    if (!isCurrentConnection(context) || context.socket.readyState !== WebSocket.OPEN) {
        log('系统', '[WS] 连接未打开');
        return false;
    }
    // 所有出站帧共用一条写入链：加密、分配 client_seq、socket.send 必须按同一顺序完成。
    // 否则并发请求（或空包请求）会抢在慢加密请求前发出，产生乱序/跳号，导致网关静默丢弃整条连接。
    const write = async (): Promise<boolean> => {
        if (hooks?.settled) return false;
        if (!isCurrentConnection(context) || context.socket.readyState !== WebSocket.OPEN) {
            log('系统', '[WS] 连接未打开');
            if (pending) pending.callback(new Error(`连接未打开: ${methodName}`));
            return false;
        }
        const blocked = hooks?.beforeSend?.();
        if (blocked) throw blocked;
        let finalBody = bodyBytes || Buffer.alloc(0);
        if (finalBody.length > 0) finalBody = await cryptoWasm.encryptBuffer(finalBody);
        // 加密期间若请求已超时/被取消，直接放弃，不占用也不跳过 client_seq。
        if (hooks?.settled) return false;
        if (!isCurrentConnection(context) || context.socket.readyState !== WebSocket.OPEN) {
            if (pending) pending.callback(new Error(`连接未打开: ${methodName}`));
            return false;
        }
        const seq = clientSeq;
        const msg = types.GateMessage.create({
            meta: {
                service_name: serviceName,
                method_name: methodName,
                message_type: 1,
                client_seq: toLong(seq),
                server_seq: toLong(serverSeq),
            },
            body: finalBody,
            token: gatewayTokens.next(),
        });
        const encoded = types.GateMessage.encode(msg).finish();
        if (pending) pendingCallbacks.set(seq, pending);
        if (hooks) hooks.seq = seq;
        try {
            context.socket.send(encoded);
            // 只有真正写入 socket 才推进序号，取消/被守卫拦截/失败的请求不会留下跳号。
            clientSeq = seq + 1;
            const at = performance.now();
            // 调试入口允许自定义方法名，限制格式与长度，避免任意文本进入诊断记录。
            const method = /^[a-z_]\w{0,79}$/i.test(methodName) ? methodName : 'unknown';
            const sent = { seq, method, at };
            if (pending) pending.sent = sent;
            context.recentSends.push(sent);
            if (context.recentSends.length > 32) context.recentSends.shift();
            hooks?.onSent?.();
        } catch (err: any) {
            if (pending) {
                pendingCallbacks.delete(seq);
                pending.callback(err);
            }
            return false;
        }
        return true;
    };
    const result = (context.writeTail || Promise.resolve()).then(write, write);
    context.writeTail = result.then(() => {}, () => {});
    return result;
}

/** Promise 版发送 */
function sendMsgAsync(serviceName: string, methodName: string, bodyBytes: Buffer, timeoutOrOptions: number | SendMsgOptions = 20000): Promise<{ body: Buffer; meta: any }> {
    const options: SendMsgOptions = typeof timeoutOrOptions === 'number'
        ? { timeoutMs: timeoutOrOptions }
        : (timeoutOrOptions || {});
    const timeoutMs = Math.max(1, Number(options.timeoutMs) || 20000);
    const expectedErrorCodes = new Set((options.expectedErrorCodes || []).map(Number).filter(Number.isFinite));
    const criticalLane: CriticalLane | undefined = options.criticalLane === 'heartbeat' || options.criticalLane === 'ace'
        ? options.criticalLane
        : undefined;
    const expectReply = options.expectReply !== false;
    // 班次由「显式 requestClass > priority 兼容映射 > 调度器注入的环境班次 > 前台」决定。
    const requestClass: RequestClass = resolveRequestClass(
        { priority: options.priority, requestClass: options.requestClass, criticalLane },
        getAmbientRequestClass(),
    );
    return new Promise((resolve, reject) => {
        const context = currentConnection;
        if (!context || !isCurrentConnection(context) || context.socket.readyState !== WebSocket.OPEN) {
            reject(new Error(`连接未打开: ${methodName}`));
            return;
        }
        if (context.phase !== 'online') {
            reject(new Error(`账号尚未登录: ${methodName}`));
            return;
        }

        // 每个班次有独立的排队配额：后台任务把自己的配额排满，也不会占掉前台/心跳的名额。
        if (isClassQueueFull(requestQueue, requestClass)) {
            reject(new Error(
                `请求等待队列已满: ${methodName} (class=${requestClass}, limit=${maxQueuedForClass(requestClass)}, `
                + `queued=${requestQueue.length}, pending=${pendingCallbacks.size})`,
            ));
            return;
        }

        const requestId = nextRequestId++;
        const request: QueuedRequest = {
            context,
            serviceName,
            methodName,
            bodyBytes,
            expectedErrorCodes,
            resolve,
            reject,
            timeoutKey: `request_timeout_${requestId}`,
            queueWaitKey: `request_queue_wait_${requestId}`,
            seq: null,
            settled: false,
            requestClass,
            criticalLane,
            enqueuedAt: performance.now(),
            expectReply,
            beforeSend: options.beforeSend,
            onSent: options.onSent,
            ledgerAttribution: options.ledgerAttribution,
        };
        requestQueue.push(request);
        networkScheduler.setTimeoutTask(request.timeoutKey, timeoutMs, () => {
            if (request.seq !== null) {
                const sentAt = pendingCallbacks.get(request.seq)?.sent?.at;
                pendingCallbacks.delete(request.seq);
                // 超时出队后最老在途年龄会归零。没有新回包时保持退避，避免在首次心跳超时前又发一轮。
                if (sentAt !== undefined && performance.now() - sentAt >= GATEWAY_STALL_PENDING_MS
                    && (!context.lastReply || context.lastReply.at < sentAt)) {
                    context.awaitingGatewayReply = true;
                }
            }
            const index = requestQueue.indexOf(request);
            if (index >= 0) requestQueue.splice(index, 1);
            const stage = request.seq === null ? 'queued' : 'pending';
            settleQueuedRequest(request, new Error(`请求超时: ${methodName} (stage=${stage}, pending=${pendingCallbacks.size}, queued=${requestQueue.length}, active=${describePendingRequests()})`));
            drainRequestQueue();
        });
        if (requestClass === 'background') {
            // background 是「后台补数据」：拿不到空闲槽位就早点让路，而不是一路熬到请求超时——
            // 熬着既拖长队列，也会给调用方刷一堆看着像故障的超时日志。
            const queueWaitMs = Math.min(timeoutMs, LOW_PRIORITY_QUEUE_WAIT_MS);
            networkScheduler.setTimeoutTask(request.queueWaitKey, queueWaitMs, () => {
                if (request.settled || request.seq !== null) return;
                const index = requestQueue.indexOf(request);
                if (index >= 0) requestQueue.splice(index, 1);
                settleQueuedRequest(request, new GatewayBusyError(
                    `网关繁忙，后台请求已让路: ${methodName} (waited=${queueWaitMs}ms, `
                    + `pending=${pendingCallbacks.size}, queued=${requestQueue.length}, active=${describePendingRequests()})`,
                ));
            });
        }
        drainRequestQueue();
        logRequestPressure();
    });
}

async function sendMsgNoReply(
    serviceName: string,
    methodName: string,
    bodyBytes: Buffer,
    options: { ledgerAttribution?: LedgerAttributionHint } = {},
): Promise<void> {
    // 即使调用方不需要回包，也必须经过同一调度器，不能绕过心跳/ACE保护和并发上限。
    // 不写死班次，交给环境班次判定：后台任务发的通知不该被当成前台流量。
    await sendMsgAsync(serviceName, methodName, bodyBytes, {
        expectReply: false,
        ledgerAttribution: options.ledgerAttribution,
    });
}

// ============ 货币流水 ============
// 推送不带变动原因，按推送到达时网关上的请求推断：仍在等回包的请求优先，其次是刚完成的请求。
// 显式归因跟着请求走；无回包请求（expectReply=false）没有 PendingRequest，发送成功时也要留下时间戳。
interface RecentRequestTrace {
    serviceName: string;
    methodName: string;
    at: number;
    ledgerAttribution?: LedgerAttributionHint;
}
const recentCompletedRequests: RecentRequestTrace[] = [];
const MAX_RECENT_COMPLETED_REQUESTS = 16;

function rememberRecentRequest(trace: RecentRequestTrace): void {
    if (!trace.methodName) return;
    recentCompletedRequests.push(trace);
    if (recentCompletedRequests.length > MAX_RECENT_COMPLETED_REQUESTS) recentCompletedRequests.shift();
}

function rememberCompletedRequest(pending: PendingRequest): void {
    if (!pending.methodName) return;
    rememberRecentRequest({
        serviceName: pending.serviceName || '',
        methodName: pending.methodName,
        at: performance.now(),
        ledgerAttribution: pending.ledgerAttribution,
    });
}

function rememberNoReplyRequest(request: QueuedRequest): void {
    if (!request.methodName) return;
    rememberRecentRequest({
        serviceName: request.serviceName || '',
        methodName: request.methodName,
        at: performance.now(),
        ledgerAttribution: request.ledgerAttribution,
    });
}

function currentLedgerAttribution(direction?: 'in' | 'out'): any {
    const pending = Array.from(pendingCallbacks.values()).map(item => ({
        serviceName: item.serviceName || '',
        methodName: item.methodName || '',
        at: item.startedMono ?? 0,
        ledgerAttribution: item.ledgerAttribution,
    }));
    if (direction === 'in' || direction === 'out') {
        return currencyLedger.pickAttribution(pending, recentCompletedRequests, performance.now(), direction);
    }
    return currencyLedger.pickAttribution(pending, recentCompletedRequests, performance.now());
}

/** 推送里拿到的是权威余额（BasicNotify 金币、RechargeInfoNotify 钻石）。 */
function recordLedgerBalance(currency: string, balance: number, direction?: 'in' | 'out'): void {
    const accountId = process.env.FARM_ACCOUNT_ID || '';
    if (!accountId) return;
    currencyLedger.observeBalance(accountId, currency, balance, currentLedgerAttribution(direction));
}

/**
 * ItemNotify：count > 0 时是变化后的总量，否则只有增量，交给账本按已知余额换算。
 * `previousBalance` 是更新 userState 之前的旧显示值，仅用来判断 count 型推送的变化方向（入账/扣款），
 * 让归因能排除「只会扣款」的显式归因去解释一笔入账（反之亦然）。
 */
function recordLedgerItemChange(currency: string, count: number, delta: number, previousBalance?: number): void {
    const accountId = process.env.FARM_ACCOUNT_ID || '';
    if (!accountId) return;
    let direction: 'in' | 'out' | undefined = delta > 0 ? 'in' : delta < 0 ? 'out' : undefined;
    if (!direction && count > 0 && typeof previousBalance === 'number' && Number.isFinite(previousBalance)) {
        if (count > previousBalance) direction = 'in';
        else if (count < previousBalance) direction = 'out';
    }
    if (count > 0) currencyLedger.observeBalance(accountId, currency, count, currentLedgerAttribution(direction));
    else if (delta !== 0) currencyLedger.observeDelta(accountId, currency, delta, currentLedgerAttribution(direction));
}

// ============ 消息处理 ============
function handleMessage(data: Buffer): void {
    try {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const msg = types.GateMessage.decode(buf);
        heartbeatMonitor.noteInbound();
        const meta = msg.meta;
        if (!meta) return;

        if (meta.server_seq) {
            const seq = toNum(meta.server_seq);
            if (seq > serverSeq) serverSeq = seq;
        }

        const msgType = meta.message_type;

        // 入站计数：分清「服务端在回包」和「服务端只在推东西」，用于判断链路是慢还是死。
        if (msgType === 3) trafficMeter.recordInbound('push');
        else if (msgType === 2) trafficMeter.recordInbound('response');

        // Notify
        if (msgType === 3) {
            handleNotify(msg);
            return;
        }

        // Response
        if (msgType === 2) {
            const errorCode = toNum(meta.error_code);
            const clientSeqVal = toNum(meta.client_seq);

            const pending = pendingCallbacks.get(clientSeqVal);
            const expectedError = !!pending && pending.expectedErrorCodes.has(errorCode);
            if (errorCode !== 0 && !expectedError) {
                logWarn('错误', `${meta.service_name}.${meta.method_name} code=${errorCode} ${meta.error_message || ''}`);
            }

            if (pending) {
                pendingCallbacks.delete(clientSeqVal);
                // 只有匹配在途请求的响应能证明网关仍处理 RPC，不能被推送、Pong 或迟到的旧包解除退避。
                if (currentConnection) {
                    const reply = { seq: clientSeqVal, method: pending.sent?.method || 'unknown', at: performance.now() };
                    currentConnection.lastReply = reply;
                    if (errorCode === 0) currentConnection.lastSuccess = reply;
                    currentConnection.awaitingGatewayReply = false;
                }
                if (errorCode === 0) rememberCompletedRequest(pending);
                if (errorCode !== 0) {
                    pending.callback(new GatewayError(meta));
                } else {
                    if ((meta.service_name === 'gamepb.plantpb.PlantService' && meta.method_name !== 'AllLands')
                        || (meta.service_name === 'gamepb.itempb.ItemService' && meta.method_name === 'Use')) {
                        invalidateLandForecast();
                    }
                    pending.callback(null, msg.body, meta);
                }
                
            }
        }
    } catch (err: any) {
        logWarn('解码', err.message);
    }
}

function handleNotify(msg: any): void {
    if (!msg.body || msg.body.length === 0) return;
    try {
        const event = types.EventMessage.decode(msg.body);
        const type = event.message_type || '';
        const eventBody = event.body;

        // 被踢下线
        if (type.includes('Kickout')) {
            log('推送', `被踢下线! ${type}`);
            try {
                const notify = types.KickoutNotify.decode(eventBody);
                const reasonCode = toNum(notify.reason);
                const diagnostics = getConnectionDiagnostics(currentConnection);
                log('推送', `原因: ${notify.reason_message || '未知'} (${reasonCode})`, { reasonCode, diagnostics });
                networkEvents.emit('kickout', {
                    type,
                    reason: notify.reason_message || '未知',
                    reasonCode,
                    diagnostics,
                });
            } catch {}
            return;
        }

        // 土地状态变化
        if (type.includes('LandsNotify')) {
            try {
                const notify = types.LandsNotify.decode(eventBody);
                const hostGid = toNum(notify.host_gid);
                const lands = notify.lands || [];
                if (lands.length > 0) {
                    if (hostGid === userState.gid || hostGid === 0) {
                        invalidateLandForecast();
                        networkEvents.emit('landsChanged', lands);
                    }
                }
            } catch {}
            return;
        }

        // 青蛙等农场级社交事件变化。与乌云不同，它不附着在 LandInfo 上。
        if (type.includes('FarmSocialEventsNotify')) {
            try {
                const notify = types.FarmSocialEventsNotify.decode(eventBody);
                const hostGid = toNum(notify.host_gid);
                if (hostGid === userState.gid || hostGid === 0) {
                    networkEvents.emit('farmSocialEventsChanged', notify.social_events || []);
                }
            } catch {}
            return;
        }

        // 特殊天气变化。通知携带天气所属农场 GID；空 weather 表示天气结束。
        if (type.includes('WeatherChangeNotify')) {
            try {
                const notify = types.WeatherChangeNotify.decode(eventBody);
                networkEvents.emit('weatherChanged', {
                    hostGid: toNum(notify.host_gid),
                    weather: notify.weather || null,
                });
            } catch {}
            return;
        }

        // 护主犬“同气连枝”主人侧待拾取礼包数量。
        if (type.includes('PendingGiftCountNotify')) {
            try {
                const notify = types.PendingGiftCountNotify.decode(eventBody);
                networkEvents.emit('dogSkillGiftPending', Math.max(0, toNum(notify.count)));
            } catch {}
            return;
        }

        // 守护日志新增通知的真实事件体为空，仅作为失效信号使用。
        if (type.includes('NewProtectLogNotify')) {
            networkEvents.emit('dogProtectLogChanged');
            return;
        }

        // 集市开张/刷新通知：只带轮次状态，具体报价要再拉一次 ShopProfiles。
        if (type === 'gamepb.shoppb.RotationShopNotify') {
            const rotation = types.RanchRotationShopNotify.decode(eventBody).shops.find((shop: any) => toNum(shop.shop_id) === 7);
            if (rotation) networkEvents.emit('ranchMarketVisitChanged', rotation);
            return;
        }

        // 稀有商店换架推送：服务端确认广告完成后下发。
        if (type === 'gamepb.shoppb.RefreshShopRefreshedNotify') {
            try {
                const notify = types.RefreshShopRefreshedNotify.decode(eventBody);
                const goods = (notify.goods_list || [])
                    .map((g: any) => `${toNum(g.index)}#物品${toNum(g.item_id)}x${toNum(g.item_count)}`)
                    .join(', ');
                log('稀有商店', `服务端推送换架: source=${toNum(notify.source)} 新货架=[${goods || '空'}]`, { module: 'shop', event: 'rare_shop_refreshed' });
                networkEvents.emit('rareShopRefreshed', notify);
            } catch {}
            return;
        }

        // 牧场设施变更通知：只处理自己牧场的推送，好友牧场由巡查自行拉取。
        if (type === 'gamepb.homesteadpb.FacilitiesNotify') {
            const notify = types.RanchFacilitiesNotify.decode(eventBody);
            const hostGid = toNum(notify.host_gid);
            if (hostGid > 0 && hostGid === userState.gid) networkEvents.emit('ranchFacilitiesChanged', notify.facilities);
            return;
        }

        // 物品变化通知
        if (type.includes('ItemNotify')) {
            try {
                const notify = types.ItemNotify.decode(eventBody);
                const items = notify.items || [];
                for (const itemChg of items) {
                    const item = itemChg.item;
                    if (!item) continue;
                    const id = toNum(item.id);
                    const count = toNum(item.count);
                    const delta = toNum(itemChg.delta);

                    if (id === 1101) {
                        if (count > 0) userState.exp = count;
                        else if (delta !== 0) userState.exp = Math.max(0, Number(userState.exp || 0) + delta);
                        updateStatusLevel(userState.level, userState.exp);
                    } else if (id === 1 || id === 1001) {
                        const previousGold = Number(userState.gold || 0);
                        if (count > 0) {
                            userState.gold = count;
                        } else if (delta !== 0) {
                            userState.gold = Math.max(0, Number(userState.gold || 0) + delta);
                        }
                        updateStatusGold(userState.gold);
                        recordLedgerItemChange('gold', count, delta, previousGold);
                    } else if (id === 1002) {
                        const previousCoupon = Number(userState.coupon || 0);
                        if (count > 0) {
                            userState.coupon = count;
                        } else if (delta !== 0) {
                            userState.coupon = Math.max(0, Number(userState.coupon || 0) + delta);
                        }
                        recordLedgerItemChange('coupon', count, delta, previousCoupon);
                    } else if ((id === 7002 || id === 1008) && delta > 0) {
                        // 集市货币（便便 7002 / 松果 1008）到账即唤醒牧场例程，按最新余额和报价兑换。
                        networkEvents.emit('ranchMarketStockReady', { id, count, delta });
                    } else if (id === 1005) {
                        const previousGoldBean = Number(userState.goldBean || 0);
                        if (count > 0) {
                            userState.goldBean = count;
                        } else if (delta !== 0) {
                            userState.goldBean = Math.max(0, Number(userState.goldBean || 0) + delta);
                        }
                        recordLedgerItemChange('goldBean', count, delta, previousGoldBean);
                    }
                }
            } catch {}
            return;
        }

        // 基本信息变化
        if (type.includes('BasicNotify')) {
            try {
                const notify = types.BasicNotify.decode(eventBody);
                if (notify.basic) {
                    if (hasOwn(notify.basic, 'share_infos')) applyShareInfos(notify.basic.share_infos);
                    const oldLevel = userState.level;
                    if (hasOwn(notify.basic, 'level')) {
                        const nextLevel = toNum(notify.basic.level);
                        if (Number.isFinite(nextLevel) && nextLevel > 0) userState.level = nextLevel;
                    }
                    let shouldUpdateGoldView = false;
                    if (hasOwn(notify.basic, 'gold')) {
                        const nextGold = toNum(notify.basic.gold);
                        if (Number.isFinite(nextGold) && nextGold >= 0) {
                            const previousGold = Number(userState.gold || 0);
                            userState.gold = nextGold;
                            shouldUpdateGoldView = true;
                            // BasicNotify 只给变动后总量：相对于更新前的金币判断方向，供归因按方向匹配
                            recordLedgerBalance('gold', nextGold, nextGold > previousGold ? 'in' : nextGold < previousGold ? 'out' : undefined);
                        }
                    }
                    if (hasOwn(notify.basic, 'exp')) {
                        const exp = toNum(notify.basic.exp);
                        if (Number.isFinite(exp) && exp >= 0) {
                            userState.exp = exp;
                            updateStatusLevel(userState.level, exp);
                        }
                    }
                    if (shouldUpdateGoldView) {
                        updateStatusGold(userState.gold);
                    }
                    if (userState.level !== oldLevel) {
                        recordOperation('levelUp', 1);
                    }
                }
            } catch {}
            return;
        }

        // 好友申请通知
        if (type.includes('FriendApplicationReceivedNotify')) {
            try {
                const notify = types.FriendApplicationReceivedNotify.decode(eventBody);
                const applications = notify.applications || [];
                if (applications.length > 0) {
                    networkEvents.emit('friendApplicationReceived', applications);
                }
            } catch {}
            return;
        }

        // 好友添加成功通知
        if (type.includes('FriendAddedNotify')) {
            try {
                const notify = types.FriendAddedNotify.decode(eventBody);
                const friends = notify.friends || [];
                if (friends.length > 0) {
                    const names = friends.map((f: any) => f.name || f.remark || `GID:${toNum(f.gid)}`).join(', ');
                    log('好友', `新好友: ${names}`);
                }
            } catch {}
            return;
        }

        if (type.includes('GlobalSceneUnlockNotify')) {
            const notify = types.GlobalSceneUnlockNotify.decode(eventBody);
            userState.unlockedSceneIds = [...new Set([...userState.unlockedSceneIds, ...notify.unlocked_scenes])];
            return;
        }

        // 商品解锁通知
        if (type.includes('GoodsUnlockNotify')) {
            try {
                const notify = types.GoodsUnlockNotify.decode(eventBody);
                const goods = notify.goods_list || [];
                if (goods.length > 0) {
                    networkEvents.emit('goodsUnlockNotify', goods);
                }
            } catch {}
            return;
        }

        // 任务状态变化通知
        if (type.includes('TaskInfoNotify')) {
            try {
                const notify = types.TaskInfoNotify.decode(eventBody);
                if (notify.task_info) {
                    networkEvents.emit('taskInfoNotify', notify.task_info, { globalSceneId: userState.globalSceneId });
                }
            } catch {}
            return;
        }

        // VIP信息更新通知
        if (type.includes('VipInfoUpdatedNTF')) {
            try {
                const notify = types.VipInfoUpdatedNTF.decode(eventBody);
                networkEvents.emit('vipInfoUpdated', notify);
            } catch {}
            return;
        }

        // 商城需求通知
        if (type.includes('NeedNotify')) {
            try {
                const notify = types.NeedNotify.decode(eventBody);
                networkEvents.emit('mallNeedNotify', notify);
            } catch {}
            return;
        }

        // 商品变更通知
        if (type.includes('ProductsHasChangedNotify')) {
            try {
                const notify = types.ProductsHasChangedNotify.decode(eventBody);
                networkEvents.emit('productsChanged', notify);
            } catch {}
            return;
        }

        // 活动变更通知
        if (type.includes('ActiviesChangeNotify')) {
            try {
                const notify = types.ActiviesChangeNotify.decode(eventBody);
                networkEvents.emit('activitiesChanged', notify);
            } catch {}
            return;
        }

        // 头像框红点通知
        if (type.includes('AvatarFrameRedDotNotify')) {
            try {
                networkEvents.emit('avatarFrameRedDot');
            } catch {}
            return;
        }

        // 图鉴奖励红点通知：普通图鉴的可领状态单独透传，供牧场例程决定是否补领。
        if (type.includes('IllustratedRewardRedDotNotifyV2')) {
            try {
                const notify = types.IllustratedRewardRedDotNotifyV2.decode(eventBody);
                networkEvents.emit('illustratedRewardRedDot', notify);
                networkEvents.emit('ranchBookReward', 'normal', notify.ranch_reward_available);
            } catch {}
            return;
        }

        // 充值信息变更通知
        if (type.includes('RechargeInfoNotify')) {
            try {
                const notify = types.RechargeInfoNotify.decode(eventBody);
                networkEvents.emit('rechargeInfoChanged', notify);
                // 钻石只下发绝对余额，由账本与上次余额做差
                if (notify.info && hasOwn(notify.info, 'balance')) recordLedgerBalance('diamond', toNum(notify.info.balance));
            } catch {}
            return;
        }

        // 公告板变更通知
        if (type.includes('BulletinListChangedNTF')) {
            try {
                const notify = types.BulletinListChangedNTF.decode(eventBody);
                networkEvents.emit('bulletinListChanged', notify);
            } catch {}
            return;
        }

        // 皮肤变更通知
        if (type.includes('SkinChangeNotify')) {
            try {
                const notify = types.SkinChangeNotify.decode(eventBody);
                networkEvents.emit('skinChanged', notify);
            } catch {}
            
        }
    } catch (e: any) {
        logWarn('推送', `解码失败: ${e.message}`);
    }
}

// ============ 登录 ============
// QQ and WeChat 1.15 both authenticate the player before entering a farm scene.
// Historical versions retain their single-stage Login wire layout.
function usesPlayerSceneLogin(clientVersion = getClientVersion()): boolean {
    const version = /^(\d+)\.(\d+)/.exec(clientVersion);
    return !!version && (Number(version[1]) > 1 || (Number(version[1]) === 1 && Number(version[2]) >= 15));
}

function buildLoginBody(clientVersion = getClientVersion()): Buffer {
    const modern = usesPlayerSceneLogin(clientVersion);
    const requestType = modern ? types.PlayerLoginRequest : types.LoginRequest;
    return Buffer.from(requestType.encode(requestType.create({
        sharer_id: toLong(0),
        sharer_open_id: '',
        device_info: getLoginDeviceInfo(clientVersion),
        share_cfg_id: toLong(0),
        // A standalone WeChat Code does not supply its entry-dependent launch scene.
        scene_id: isWechatPlatform() ? undefined : '1234567',
        report_data: {
            ...(modern ? {} : { callback: '', cd_extend_info: '', click_id: '', clue_token: '', req_id: '', trackid: '' }),
            minigame_channel: isWechatPlatform() ? 'other' : 'other-qq',
            minigame_platid: 2,
        },
        ...(modern ? { share_key: '', game_scene_id: 1 } : { extra: Buffer.alloc(0) }),
    })).finish());
}

async function sendLogin(context: ConnectionContext, onLoginSuccess?: () => void): Promise<void> {
    const modern = usesPlayerSceneLogin(context.clientVersion);
    const body = buildLoginBody(context.clientVersion);
    await sendMsg(context, 'gamepb.userpb.UserService', modern ? 'PlayerLogin' : 'Login', body, {
        expectedErrorCodes: new Set(),
        // 登录不走排队器（此时还没 online），按保命流量记账。
        requestClass: 'critical',
        callback: async (err, bodyBytes, _meta) => {
        if (!isCurrentConnection(context)) return;
        if (err) {
            log('登录', `失败: ${err.message}`);
            if (err.message.includes('code=')) {
                log('系统', '账号验证失败，即将停止运行...');
                networkScheduler.setTimeoutTask('login_error_exit', 1000, () => process.exit(0));
            }
            return;
        }

        let reply: any;
        try {
            reply = (modern ? types.PlayerLoginReply : types.LoginReply).decode(bodyBytes!);
        } catch (e: any) {
            log('登录', `解码失败: ${e.message}`);
            return;
        }
        if (!reply.basic) {
            log('登录', '失败: 登录响应缺少账号信息');
            return;
        }

        clearWsErrorState();
        userState.gid = toNum(reply.basic.gid);
        userState.name = reply.basic.name || '未知';
        userState.level = toNum(reply.basic.level);
        userState.gold = toNum(reply.basic.gold);
        userState.exp = toNum(reply.basic.exp);
        userState.openId = String(reply.basic.open_id || '').trim();
        userState.avatarUrl = String(reply.basic.avatar_url || '').trim();
        userState.unlockedSceneIds = modern ? (reply.unlocked_scene_ids || []).map(toNum) : [1];
        shareInfoCache.clear();
        applyShareInfos(reply.basic.share_infos);

        updateStatusFromLogin({
            name: userState.name,
            level: userState.level,
            gold: userState.gold,
            exp: userState.exp,
            avatarUrl: userState.avatarUrl,
        });

        log('系统', `登录成功: ${userState.name} (Lv${userState.level})`);

        if (context.loginInitialized) return;
        context.loginInitialized = true;

        console.warn('');
        console.warn('========== 登录成功 ==========');
        console.warn(`  GID:    ${userState.gid}`);
        console.warn(`  昵称:   ${userState.name}`);
        console.warn(`  等级:   ${userState.level}`);
        console.warn(`  金币:   ${userState.gold}`);
        if (reply.time_now_millis) {
            syncServerTime(toNum(reply.time_now_millis));
            console.warn(`  时间:   ${new Date(toNum(reply.time_now_millis)).toLocaleString()}`);
        }
        console.warn('===============================');
        console.warn('');

        try {
            if (userState.openId) {
                await cryptoWasm.bindUser(userState.openId);
                const initTokenLength = gatewayTokens.stageInitToken(cryptoWasm.getEncryptedInitInfo());
                if (initTokenLength > 0) {
                    log('ACE', `TSDK 初始化凭据已就绪: ${initTokenLength} 字符，将随下一条请求发送`);
                }
            }
            if (!isCurrentConnection(context)) return;
            networkScheduler.clear('login_timeout');
            context.phase = 'online';
            context.onlineMono = performance.now();
            startAceRuntime((service: string, method: string, body: Buffer, timeoutMs?: number) => (
                sendMsgAsync(service, method, body, { timeoutMs, priority: 'high', criticalLane: 'ace' })
            ));
            startHeartbeat(context);
            // 登录引导阶段串行完成普通请求，避免和后续活动、背包初始化同时挤入 Gateway。
            await fetchUserSettings();
            if (!isCurrentConnection(context)) return;
            if (modern) {
                await loginGameScene(1);
                if (!isCurrentConnection(context)) return;
                // 登录回包里的 unlocked_scene_ids 可能滞后或缺失（QQ 扫码会话已复现）。
                // 牧场不在列表时主动做一次场景登录探测；成功即补回解锁缓存并切回农场场景。
                if (!userState.unlockedSceneIds.includes(2)) {
                    try {
                        await loginGameScene(2, { expectedErrorCodes: [1045002] });
                        log('登录', '牧场场景未随登录下发，已通过场景登录确认解锁');
                    } catch (e: any) {
                        if (Number(e?.code) === 1045002 || /\bcode=1045002\b/.test(String(e?.message || ''))) {
                            log('登录', '牧场场景尚未解锁');
                        } else {
                            logWarn('登录', `牧场场景解锁探测未通过: ${e.message}`);
                        }
                    }
                    if (!isCurrentConnection(context)) return;
                    if (userState.globalSceneId === 2) {
                        // 恢复失败应让外层终止本次登录并重连，不能把农场留在牧场场景。
                        await loginGameScene(1);
                        if (!isCurrentConnection(context)) return;
                    }
                }
            }
            if (onLoginSuccess) await onLoginSuccess();
        } catch (e: any) {
            logWarn('登录', `登录初始化失败: ${e.message}`);
            finalizeConnection(context, {
                source: 'login_init_failed',
                reason: e.message,
            });
            try { (context.socket as any).terminate(); } catch {}
        }
        },
    });
}

// ============ 心跳 ============
const HEARTBEAT_REQUEST_TIMEOUT = 20000;

function buildHeartbeatBody(gid: number, clientVersion = getClientVersion()): Buffer {
    return Buffer.from(types.HeartbeatRequest.encode(types.HeartbeatRequest.create({
        gid: toLong(gid),
        client_version: clientVersion,
        field_3: toLong(0),
    })).finish());
}

function startHeartbeat(context: ConnectionContext): void {
    networkScheduler.clear('heartbeat_interval');
    const heartbeat = { attempts: 0, replies: 0, failures: 0 };
    context.heartbeat = heartbeat;
    heartbeatMonitor.reset();
    trafficMeter.reset();
    stallProbe.reset();

    // 一分钟一条流量快照：只在真的有过请求时打，空闲连接不产生日志。
    // 带 gid 是因为多个账号进程的日志写进同一个 combined.log，否则没法按账号统计。
    networkScheduler.setIntervalTask('traffic_stats', TRAFFIC_STATS_LOG_INTERVAL_MS, () => {
        // 停顿探测放在最前面：连接掉到非 online、或者这一分钟没流量而提前返回时，
        // 恰恰是最需要知道进程有没有被卡住的时刻。
        const stall = stallProbe.tick();
        if (stall) {
            logWarn('系统', `Gateway 停顿 · ${stallProbe.format(stall)} · 在途 ${pendingCallbacks.size} · 排队 ${requestQueue.length}`, {
                gid: userState.gid,
            });
        }
        if (!isCurrentConnection(context) || context.phase !== 'online') return;
        const stats = trafficMeter.snapshot(TRAFFIC_STATS_LOG_INTERVAL_MS);
        if (stats.outbound + stats.responseIn + stats.pushIn === 0) return;
        // 日常只打主指标；峰值偏高或收包明显落后（限流前兆）时才附上归因和 TCP。
        // 原来每分钟都带全量，一条两百多字、占三四行，一屏看不到三条。
        const backlog = stats.outbound - stats.responseIn - stats.pushIn;
        const suspicious = stats.peakRps >= TRAFFIC_ALERT_PEAK_RPS || backlog >= TRAFFIC_ALERT_BACKLOG;
        const head = suspicious
            ? trafficMeter.formatWindow(TRAFFIC_STATS_LOG_INTERVAL_MS)
            : trafficMeter.formatSummary(TRAFFIC_STATS_LOG_INTERVAL_MS);
        log('系统', `Gateway 流量 · ${head}`
            + ` · 在途 ${pendingCallbacks.size} · 排队 ${requestQueue.length}`
            + `${suspicious ? ` · ${formatTcpSnapshot(context.socket)}` : ''}`, { gid: userState.gid });
    }, { preventOverlap: true });

    networkScheduler.setIntervalTask('heartbeat_interval', CONFIG.heartbeatInterval, async () => {
        if (!isCurrentConnection(context) || context.phase !== 'online' || !userState.gid) return;

        const body = buildHeartbeatBody(userState.gid, context.clientVersion);
        heartbeat.attempts += 1;
        try {
            const { body: replyBody } = await sendMsgAsync(
                'gamepb.userpb.UserService',
                'Heartbeat',
                body,
                { timeoutMs: HEARTBEAT_REQUEST_TIMEOUT, priority: 'high', criticalLane: 'heartbeat' },
            );
            if (!isCurrentConnection(context)) return;
            heartbeat.replies += 1;
            // 自愈观测：miss=1 起业务出站已被退避压住，服务端「慢 60~90s 又缓过来」的抖动
            // 不判死也不需要人工，这里数一下续命次数方便统计这类抖动有多频繁。
            const recoveredMisses = heartbeatMonitor.getMissCount();
            const heartbeatOutageMs = heartbeatMonitor.getSilence().heartbeatMs;
            const wasDegraded = !!context.heartbeatDegraded;
            context.heartbeatDegraded = false;
            heartbeatMonitor.noteSuccess();
            const { maxMisses } = resolveHeartbeatPolicy();
            if (recoveredMisses > 0) {
                logWarn('心跳', `心跳恢复 · 连续 ${recoveredMisses}/${maxMisses} 次未响应后重新收到回包`
                    + `${wasDegraded ? '（已从静默保活探测恢复）' : ''}`
                    + ` · 静默 ${Math.round(heartbeatOutageMs / 1000)}s · 近60s ${trafficMeter.formatWindow(60000)}`,
                    { gid: userState.gid, event: 'heartbeat_recovered', misses: recoveredMisses, wasDegraded });
            }
            try {
                const reply = types.HeartbeatReply.decode(replyBody);
                if (reply.server_time) syncServerTime(toNum(reply.server_time));
            } catch {}
        } catch {
            if (!isCurrentConnection(context)) return;
            heartbeat.failures += 1;
            const failure = heartbeatMonitor.noteFailure(performance.now());
            const { inboundSilenceMs, heartbeatSilenceMs } = failure;
            const decision = evaluateHeartbeatTimeout(
                failure.silentMisses,
                inboundSilenceMs,
                { autoReloginCapable },
            );
            const { maxMisses } = decision;
            const silentMissText = failure.silentMisses !== failure.misses
                ? ` · 静默失拍 ${failure.silentMisses}/${maxMisses}`
                : '';
            logWarn(
                '心跳',
                `心跳未响应 · miss ${failure.misses}/${maxMisses}${silentMissText}`
                + ` · 心跳静默 ${Math.round(heartbeatSilenceMs / 1000)}s · 入站静默 ${Math.round(inboundSilenceMs / 1000)}s`
                + ` · 在途 ${pendingCallbacks.size} · 排队 ${requestQueue.length}`
                + ` · 在途明细 ${describePendingRequests()}${failure.misses === 1 ? ` · ${describeRpcHistory(context)}` : ''}`
                + ` · 近60s ${trafficMeter.formatWindow(60000)} · ${formatTcpSnapshot(context.socket)}`,
                { gid: userState.gid },
            );
            if (decision.shouldProbeKeepalive) {
                const firstDegraded = !context.heartbeatDegraded;
                context.heartbeatDegraded = true;
                if (firstDegraded || failure.silentMisses % maxMisses === 0) {
                    logWarn(
                        '心跳',
                        `连续 ${failure.silentMisses} 次心跳静默未响应，但当前账号不支持自动换码连回或已配置禁用超时停机；`
                        + `保持连接并暂停业务请求，继续静默探测等待服务端恢复`,
                        {
                            gid: userState.gid,
                            event: 'heartbeat_degraded_keepalive',
                            misses: failure.misses,
                            silentMisses: failure.silentMisses,
                            inboundSilenceMs,
                        },
                    );
                }
                // 发送轻量 WS Ping 帧探测传输层存活；若底层 TCP 已断会由 ws 触发 close 事件。
                try {
                    if (context.socket.readyState === WebSocket.OPEN && typeof (context.socket as any).ping === 'function') {
                        (context.socket as any).ping();
                    }
                } catch {}
                return;
            }
            if (!decision.shouldTerminate) return;

            log('心跳', '连续心跳超时且连接无入站数据，账号将停止运行...');
            finalizeConnection(context, {
                source: 'heartbeat_timeout',
                reason: `${Math.round(inboundSilenceMs / 1000)}s 无入站数据 · 连续 ${failure.silentMisses} 次心跳失败`
                    + ` · ${describeRpcHistory(context)}`
                    + ` · 掉线前 60s 流量 ${trafficMeter.formatWindow(60000)}`
                    + ` · 停顿 ${stallProbe.summary()} · ${formatTcpSnapshot(context.socket)}`,
            });
            try { (context.socket as any).terminate(); } catch {}
        }
    }, { preventOverlap: true });
}

interface DisconnectDetails {
    source: string;
    code?: number;
    reason?: string;
}

function clearNetworkRuntime(reason: string): void {
    rejectAllQueuedRequests(`请求已中断: ${reason}`);
    rejectAllPendingRequests(`请求已中断: ${reason}`);
    networkScheduler.clearAll();
    stopAceRuntime(true);
    gatewayTokens.clear();
    invalidateLandForecast();
    userState.gid = 0;
    userState.openId = '';
}

function getConnectionDiagnostics(context: ConnectionContext | null) {
    const silence = heartbeatMonitor.getSilence();
    return {
        platform: CONFIG.platform,
        clientVersion: context?.clientVersion || getClientVersion(),
        connectionAgeMs: context?.startedMono !== undefined ? Math.max(0, performance.now() - context.startedMono) : 0,
        onlineAgeMs: context?.onlineMono !== undefined ? Math.max(0, performance.now() - context.onlineMono) : 0,
        heartbeat: context?.heartbeat ? { ...context.heartbeat } : null,
        ...getGatewayLoad(),
        rpcHistory: context ? describeRpcHistory(context, 32) : '',
        lastReplyAgeMs: context?.lastReply ? Math.round(performance.now() - context.lastReply.at) : null,
        lastInboundAgeMs: silence.inboundMs,
        lastHeartbeatAgeMs: silence.heartbeatMs,
        heartbeatMissCount: heartbeatMonitor.getMissCount(),
        heartbeatDegraded: !!context?.heartbeatDegraded,
        heartbeatTimeoutAction: resolveHeartbeatTimeoutAction({ autoReloginCapable }),
        pendingRequests: describePendingRequests(),
        queuedRequests: describeQueuedRequests(),
        traffic: trafficMeter.formatWindow(60000),
        stall: stallProbe.summary(),
        ace: context?.phase === 'online' ? getAceDiagnostics() : null,
        tsdk: cryptoWasm.getDiagnostics(),
    };
}

/**
 * TCP 层快照：从 ws 内部的 net.Socket 取内核记的收发字节数与发送缓冲水位。
 * 用途只有一个 —— 分清「包没离开我们」和「包出去了没回来」。取不到就返回 null（测试桩、浏览器端）。
 */
function getTcpSnapshot(socket: any): Record<string, any> | null {
    try {
        const raw = socket?._socket;
        if (!raw) return null;
        const queues = readSocketQueues(Number(raw.localPort) || 0, Number(raw.remotePort) || 0, String(raw.remoteAddress || ''));
        return {
            bytesRead: Number(raw.bytesRead) || 0,
            bytesWritten: Number(raw.bytesWritten) || 0,
            writableLength: Number(raw.writableLength) || 0,
            remote: `${raw.remoteAddress || ''}:${raw.remotePort || ''}`,
            ...(queues || {}),
        };
    } catch {
        return null;
    }
}

function formatTcpSnapshot(socket: any): string {
    const tcp = getTcpSnapshot(socket);
    if (!tcp) return 'TCP 不可用';
    const queues = tcp.txQueue === undefined ? '' : ` · 队列 tx=${tcp.txQueue} rx=${tcp.rxQueue}`;
    return `TCP 收 ${formatBytes(tcp.bytesRead)} 发 ${formatBytes(tcp.bytesWritten)}`
        + ` · 缓冲 ${formatBytes(tcp.writableLength)} · 对端 ${tcp.remote}${queues}`;
}

function finalizeConnection(context: ConnectionContext, details: DisconnectDetails): void {
    if (context.finalized) return;
    context.finalized = true;
    const wasCurrent = currentConnection === context;
    const wasLoginReady = context.phase === 'online';
    // Snapshot before cleanup destroys TSDK state and clears request queues.
    const diagnostics = getConnectionDiagnostics(context);
    if (wasCurrent) {
        log('连接', '会话结束', {
            event: 'connection_summary',
            connectionId: context.id,
            source: details.source,
            disconnectCode: Number(details.code) || 0,
            phase: context.phase,
            intentionalClose: context.intentionalClose,
            diagnostics,
        });
        currentConnection = null;
        ws = null;
        clearNetworkRuntime(details.reason || details.source);
    }
    if (!wasCurrent || context.intentionalClose) return;
    networkEvents.emit('disconnected', {
        connectionId: context.id,
        source: details.source,
        code: Number(details.code) || 0,
        reason: details.reason || '',
        phase: context.phase,
        wasLoginReady,
        diagnostics,
        at: Date.now(),
    });
}

// ============ WebSocket 连接 ============
function connect(code: string | null, onLoginSuccess?: () => void): void {
    const authCode = String(code || '').trim();
    if (!authCode) throw new Error('连接缺少一次性 Code');
    if (currentConnection && !currentConnection.finalized) throw new Error('WebSocket 连接已存在');

    clientSeq = 1;
    serverSeq = 0;
    heartbeatMonitor.reset();
    const clientVersion = getClientVersion();
    const url = new URL(CONFIG.serverUrl);
    url.search = new URLSearchParams({
        platform: isWechatPlatform() ? 'wx' : CONFIG.platform,
        os: CONFIG.os,
        ver: clientVersion,
        code: authCode,
    }).toString();
    const di = CONFIG.deviceInfo || {};
    const socket = new WebSocket(url.toString(), {
        handshakeTimeout: 20000,
        headers: {
            'User-Agent': di.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13)',
            'Origin': 'https://gate-obt.nqf.qq.com',
        },
    });
    const context: ConnectionContext = {
        id: nextConnectionId++,
        recentSends: [],
        awaitingGatewayReply: false,
        socket,
        phase: 'connecting',
        intentionalClose: false,
        finalized: false,
        loginInitialized: false,
        clientVersion,
        startedMono: performance.now(),
    };
    currentConnection = context;
    ws = socket;
    socket.binaryType = 'arraybuffer';

    (socket as any).on('open', () => {
        if (!isCurrentConnection(context)) return;
        // 内核层探测：只用于事后定性这条流通不通，不参与断线判定（探测失败约 11 分钟后才报错）。
        try { (socket as any)._socket?.setKeepAlive?.(true, 15000); } catch {}
        context.phase = 'login';
        networkScheduler.setTimeoutTask('login_timeout', 20000, () => {
            if (!isCurrentConnection(context) || context.phase !== 'login') return;
            logWarn('登录', '登录响应超时，账号将停止运行...');
            finalizeConnection(context, { source: 'login_timeout', reason: '登录响应超时' });
            try { (socket as any).terminate(); } catch {}
        });
        sendLogin(context, onLoginSuccess).catch((e: any) => {
            if (!isCurrentConnection(context)) return;
            finalizeConnection(context, { source: 'login_send_failed', reason: e.message });
            try { (socket as any).terminate(); } catch {}
        });
    });

    (socket as any).on('message', (data: any, _isBinary: any) => {
        if (!isCurrentConnection(context)) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as any);
        handleMessage(buf);
    });

    (socket as any).on('pong', () => {
        if (!isCurrentConnection(context)) return;
        // 收到 WS 控制帧 Pong 证明传输层仍通畅，清零静默失拍但保留 misses 维持业务退避直到心跳回包恢复。
        heartbeatMonitor.noteInbound();
    });

    (socket as any).on('close', (closeCode: any, closeReason: any) => {
        const reason = Buffer.isBuffer(closeReason) ? closeReason.toString('utf8') : String(closeReason || '');
        console.warn(`[WS] 连接关闭 (code=${closeCode})`);
        finalizeConnection(context, { source: 'ws_close', code: Number(closeCode) || 0, reason });
    });

    (socket as any).on('error', (err: any) => {
        if (!isCurrentConnection(context)) return;
        const message = err && err.message ? String(err.message) : '';
        logWarn('系统', `[WS] 错误: ${message}`);
        const match = message.match(/Unexpected server response:\s*(\d+)/i);
        if (match) {
            const errorCode = Number.parseInt(match[1], 10) || 0;
            if (errorCode) {
                setWsErrorState(errorCode, message);
                networkEvents.emit('ws_error', { code: errorCode, message });
            }
        }
    });
}

function cleanup(reason = '网络清理'): void {
    const context = currentConnection;
    if (!context) {
        clearNetworkRuntime(reason);
        return;
    }
    context.intentionalClose = true;
    finalizeConnection(context, { source: 'intentional_close', reason });
    try { context.socket.close(); } catch {}
}

function getWs(): WebSocket | null { return ws; }

function setAutoReloginCapable(capable: boolean | undefined): void {
    autoReloginCapable = typeof capable === 'boolean' ? capable : undefined;
}

function invalidateGameScene(reason = '游戏场景状态未知，需要重新登录'): void {
    const context = currentConnection;
    if (!context) return;
    finalizeConnection(context, { source: 'game_scene_unknown', reason });
    (context.socket as any).terminate();
}

module.exports = {
    connect, cleanup, getWs, setAutoReloginCapable,
    buildLoginBody, buildHeartbeatBody,
    sendMsgAsync, sendMsgNoReply,
    getGatewayLoad, isGatewayIdleForBackground, waitForGatewayIdle,
    GatewayError, GatewayBusyError,
    getUserState, loginGameScene, invalidateGameScene, applyShareInfos, getDailyShareInfo,
    getWsErrorState,
    networkEvents,
};
