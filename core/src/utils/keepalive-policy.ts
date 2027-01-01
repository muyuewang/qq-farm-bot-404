export {};

const HEARTBEAT_STALE_AFTER_MS = 30000;
// 判死前多给两次心跳的余地：miss=1/2 时网关退避已经压住了业务出站，多等的 50s 不会攒超时请求。
// 参考仓库已取证过「服务端单会话停写」案例（本地不卡不堵、write 被对端 ACK），放宽阈值救不回它；
// 但换来的是一次「服务端慢 60~90s 又缓过来」的抖动不用人工干预（心跳恢复事件可统计续命次数）。
const MAX_HEARTBEAT_MISSES = 5;
const MIN_HEARTBEAT_MISSES = 3;
const MAX_CONFIGURABLE_HEARTBEAT_MISSES = 20;
const MIN_HEARTBEAT_STALE_AFTER_MS = 15000;
const MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS = 600000;

interface HeartbeatPolicyThresholds {
    maxMisses: number;
    staleAfterMs: number;
}

function clampPolicyInt(raw: unknown, min: number, max: number, fallback: number): number {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/**
 * 解析当前生效的心跳判死阈值。
 * 默认保持 5 次 / 30s 入站静默，并允许高延迟或多账号环境通过环境变量在安全上下界内微调，
 * 避免过小导致误杀或过大导致僵尸连接无限挂起。
 */
function resolveHeartbeatPolicy(env: NodeJS.ProcessEnv = process.env): HeartbeatPolicyThresholds {
    return {
        maxMisses: clampPolicyInt(
            env?.FARM_HEARTBEAT_MAX_MISSES,
            MIN_HEARTBEAT_MISSES,
            MAX_CONFIGURABLE_HEARTBEAT_MISSES,
            MAX_HEARTBEAT_MISSES,
        ),
        staleAfterMs: clampPolicyInt(
            env?.FARM_HEARTBEAT_STALE_AFTER_MS,
            MIN_HEARTBEAT_STALE_AFTER_MS,
            MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS,
            HEARTBEAT_STALE_AFTER_MS,
        ),
    };
}

function shouldTerminateForHeartbeat(
    missCount: number,
    inboundSilenceMs: number,
    thresholds: Partial<HeartbeatPolicyThresholds> = resolveHeartbeatPolicy(),
): boolean {
    const maxMisses = clampPolicyInt(
        thresholds?.maxMisses,
        MIN_HEARTBEAT_MISSES,
        MAX_CONFIGURABLE_HEARTBEAT_MISSES,
        MAX_HEARTBEAT_MISSES,
    );
    const staleAfterMs = clampPolicyInt(
        thresholds?.staleAfterMs,
        MIN_HEARTBEAT_STALE_AFTER_MS,
        MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS,
        HEARTBEAT_STALE_AFTER_MS,
    );
    return Number(missCount) >= maxMisses
        && Number(inboundSilenceMs) > staleAfterMs;
}

module.exports = {
    HEARTBEAT_STALE_AFTER_MS,
    MAX_HEARTBEAT_MISSES,
    MIN_HEARTBEAT_MISSES,
    MAX_CONFIGURABLE_HEARTBEAT_MISSES,
    MIN_HEARTBEAT_STALE_AFTER_MS,
    MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS,
    resolveHeartbeatPolicy,
    shouldTerminateForHeartbeat,
};
