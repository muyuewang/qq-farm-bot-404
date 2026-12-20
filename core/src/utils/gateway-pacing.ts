export {};

/**
 * 单连接 Gateway 出站节流。
 *
 * 服务端在挂起会话前通常会先出现一段连续高频发送（好友巡查 / 牧场拜访 / 切场景等），
 * 单连接同一秒内冒出多次请求会挤占心跳与 ACE 的发送窗口，最终表现为心跳超时掉线。
 * 这里给每条 Gateway 连接加一个最小发送间隔：
 * - 常态 800ms，单账号峰值压到约 1~2 次/秒；
 * - 压力期（仍有在途业务、已有请求排队、心跳漏拍或请求老化）放宽到 1400ms；
 * - critical 班次（心跳 / ACE）不由调用方送入节流队列，始终有最快通道。
 */

interface GatewayLoadLike {
    pending?: number;
    queued?: number;
    blockingQueued?: number;
    criticalPending?: number;
    businessPending?: number;
    foregroundPending?: number;
    backgroundPending?: number;
    heartbeatMisses?: number;
    oldestPendingAgeMs?: number;
}

interface GatewayPacingClock {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
}

interface GatewayPacerOptions {
    clock?: GatewayPacingClock;
    normalIntervalMs?: number;
    pressureIntervalMs?: number;
}

const NORMAL_SEND_INTERVAL_MS = 800;
const PRESSURE_SEND_INTERVAL_MS = 1400;
// 在途业务达到 3（业务总预算上限）说明连接上已经有三条同时在等回包，进入压力期。
const PRESSURE_BUSINESS_PENDING = 3;
// 请求在途超过该时长视为服务端变慢，进入压力期。
const PRESSURE_PENDING_AGE_MS = 4000;

const defaultClock: GatewayPacingClock = {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
};

function isGatewayPacingPressure(load: GatewayLoadLike | null | undefined): boolean {
    if (!load) return false;
    if (Number(load.heartbeatMisses) > 0) return true;
    if (Number(load.queued) > 0) return true;
    if (Number(load.blockingQueued) > 0) return true;
    if (Number(load.businessPending) >= PRESSURE_BUSINESS_PENDING) return true;
    if (Number(load.criticalPending) >= 2) return true;
    if (Number(load.oldestPendingAgeMs) >= PRESSURE_PENDING_AGE_MS) return true;
    return false;
}

function selectGatewaySendIntervalMs(
    load: GatewayLoadLike | null | undefined,
    options: { normalIntervalMs?: number; pressureIntervalMs?: number } = {},
): number {
    const normal = Math.max(0, Number(options.normalIntervalMs ?? NORMAL_SEND_INTERVAL_MS) || 0);
    const pressure = Math.max(normal, Number(options.pressureIntervalMs ?? PRESSURE_SEND_INTERVAL_MS) || normal);
    return isGatewayPacingPressure(load) ? pressure : normal;
}

/**
 * 每条连接一个实例：按调用顺序占位，保证相邻两次真实 socket.send 至少间隔 intervalMs。
 * 只有非 critical 请求会调用 waitTurn；critical 心跳 / ACE 直接发送。
 */
class GatewayPacer {
    private readonly clock: GatewayPacingClock;
    private readonly normalIntervalMs: number;
    private readonly pressureIntervalMs: number;
    private nextSendAt = 0;

    constructor(options: GatewayPacerOptions = {}) {
        this.clock = options.clock || defaultClock;
        this.normalIntervalMs = Math.max(0, Number(options.normalIntervalMs ?? NORMAL_SEND_INTERVAL_MS) || 0);
        this.pressureIntervalMs = Math.max(
            this.normalIntervalMs,
            Number(options.pressureIntervalMs ?? PRESSURE_SEND_INTERVAL_MS) || this.normalIntervalMs,
        );
    }

    getNextSendAt(): number {
        return this.nextSendAt;
    }

    reset(): void {
        this.nextSendAt = 0;
    }

    async waitTurn(
        load: GatewayLoadLike | null | undefined,
        options: { critical?: boolean } = {},
    ): Promise<{ waitedMs: number; intervalMs: number; pressure: boolean; skipped: boolean }> {
        if (options.critical) {
            return { waitedMs: 0, intervalMs: 0, pressure: false, skipped: true };
        }
        const pressure = isGatewayPacingPressure(load);
        const intervalMs = pressure ? this.pressureIntervalMs : this.normalIntervalMs;
        const now = this.clock.now();
        const scheduledAt = Math.max(now, this.nextSendAt);
        this.nextSendAt = scheduledAt + intervalMs;
        const waitedMs = scheduledAt - now;
        if (waitedMs > 0) await this.clock.sleep(waitedMs);
        return { waitedMs, intervalMs, pressure, skipped: false };
    }
}

module.exports = {
    NORMAL_SEND_INTERVAL_MS,
    PRESSURE_SEND_INTERVAL_MS,
    PRESSURE_BUSINESS_PENDING,
    PRESSURE_PENDING_AGE_MS,
    isGatewayPacingPressure,
    selectGatewaySendIntervalMs,
    GatewayPacer,
};