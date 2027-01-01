export {};

const HEARTBEAT_STALE_AFTER_MS = 30000;
// 判死前多给两次心跳的余地：miss=1/2 时网关退避已经压住了业务出站，多等的 50s 不会攒超时请求。
// 参考仓库已取证过「服务端单会话停写」案例（本地不卡不堵、write 被对端 ACK），放宽阈值救不回它；
// 但换来的是一次「服务端慢 60~90s 又缓过来」的抖动不用人工干预（心跳恢复事件可统计续命次数）。
const MAX_HEARTBEAT_MISSES = 5;
const MIN_HEARTBEAT_MISSES = 3;
const MAX_CONFIGURABLE_HEARTBEAT_MISSES = 20;
const MAX_NON_RECOVERABLE_HEARTBEAT_MISSES = 200;
const MIN_HEARTBEAT_STALE_AFTER_MS = 15000;
const MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS = 600000;

type HeartbeatTimeoutAction = 'terminate' | 'keepalive';

interface HeartbeatPolicyThresholds {
    maxMisses: number;
    staleAfterMs: number;
}

interface HeartbeatTimeoutPolicyOptions {
    autoReloginCapable?: boolean;
}

interface HeartbeatTimeoutDecision {
    action: HeartbeatTimeoutAction;
    maxMisses: number;
    staleAfterMs: number;
    shouldTerminate: boolean;
    shouldProbeKeepalive: boolean;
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

/**
 * 解析连续心跳超时后的处置模式：
 * - terminate：按阈值主动断线停机（具备微信长凭据自动连回时可换新 Code 连回）；
 * - keepalive：保持当前连接并暂停业务请求，持续发送心跳/WS Ping 等待服务端恢复，
 *   避免 QQ 或无长凭据账号因一次性 Code 无法复用而被不可逆停机（issue #199）。
 *
 * 环境变量优先级：
 * 1. FARM_HEARTBEAT_TIMEOUT_ACTION=keepalive|probe|never|off|disabled|false|0 → keepalive
 * 2. FARM_HEARTBEAT_TIMEOUT_ACTION=terminate|stop|strict|true|1 → terminate
 * 3. FARM_HEARTBEAT_MAX_MISSES=0 → keepalive（显式关闭 heartbeat_timeout 停机）
 * 4. 默认 auto：autoReloginCapable === false 时走 keepalive，否则走 terminate。
 */
function resolveHeartbeatTimeoutAction(
    options: HeartbeatTimeoutPolicyOptions = {},
    env: NodeJS.ProcessEnv = process.env,
): HeartbeatTimeoutAction {
    const rawAction = String(env?.FARM_HEARTBEAT_TIMEOUT_ACTION || '').trim().toLowerCase();
    if (['keepalive', 'probe', 'never', 'off', 'disabled', 'false', '0'].includes(rawAction)) {
        return 'keepalive';
    }
    if (['terminate', 'stop', 'strict', 'true', '1'].includes(rawAction)) {
        return 'terminate';
    }
    const rawMaxMisses = String(env?.FARM_HEARTBEAT_MAX_MISSES ?? '').trim();
    if (rawMaxMisses === '0') {
        return 'keepalive';
    }
    if (options?.autoReloginCapable === false) {
        return 'keepalive';
    }
    return 'terminate';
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

/**
 * 综合评估心跳失拍后的处置动作：
 * - 未达阈值：继续常规等待；
 * - 达到阈值且为 terminate：主动终止连接触发停机/自动连回；
 * - 达到阈值且为 keepalive：默认保持静默保活探测；若用户显式设置了
 *   FARM_HEARTBEAT_NON_RECOVERABLE_MAX_MISSES（正整数），则达到该更高上限时才停机。
 */
function evaluateHeartbeatTimeout(
    silentMissCount: number,
    inboundSilenceMs: number,
    options: HeartbeatTimeoutPolicyOptions = {},
    env: NodeJS.ProcessEnv = process.env,
): HeartbeatTimeoutDecision {
    const policy = resolveHeartbeatPolicy(env);
    const action = resolveHeartbeatTimeoutAction(options, env);
    const reached = shouldTerminateForHeartbeat(silentMissCount, inboundSilenceMs, policy);
    if (!reached) {
        return {
            action,
            maxMisses: policy.maxMisses,
            staleAfterMs: policy.staleAfterMs,
            shouldTerminate: false,
            shouldProbeKeepalive: false,
        };
    }
    if (action === 'terminate') {
        return {
            action,
            maxMisses: policy.maxMisses,
            staleAfterMs: policy.staleAfterMs,
            shouldTerminate: true,
            shouldProbeKeepalive: false,
        };
    }
    const rawCeiling = Number(env?.FARM_HEARTBEAT_NON_RECOVERABLE_MAX_MISSES);
    if (Number.isFinite(rawCeiling) && rawCeiling > 0) {
        const ceiling = Math.max(policy.maxMisses, Math.min(MAX_NON_RECOVERABLE_HEARTBEAT_MISSES, Math.floor(rawCeiling)));
        if (Number(silentMissCount) >= ceiling && Number(inboundSilenceMs) > policy.staleAfterMs) {
            return {
                action,
                maxMisses: ceiling,
                staleAfterMs: policy.staleAfterMs,
                shouldTerminate: true,
                shouldProbeKeepalive: false,
            };
        }
        return {
            action,
            maxMisses: ceiling,
            staleAfterMs: policy.staleAfterMs,
            shouldTerminate: false,
            shouldProbeKeepalive: true,
        };
    }
    return {
        action,
        maxMisses: policy.maxMisses,
        staleAfterMs: policy.staleAfterMs,
        shouldTerminate: false,
        shouldProbeKeepalive: true,
    };
}

module.exports = {
    HEARTBEAT_STALE_AFTER_MS,
    MAX_HEARTBEAT_MISSES,
    MIN_HEARTBEAT_MISSES,
    MAX_CONFIGURABLE_HEARTBEAT_MISSES,
    MAX_NON_RECOVERABLE_HEARTBEAT_MISSES,
    MIN_HEARTBEAT_STALE_AFTER_MS,
    MAX_CONFIGURABLE_HEARTBEAT_STALE_AFTER_MS,
    resolveHeartbeatPolicy,
    resolveHeartbeatTimeoutAction,
    shouldTerminateForHeartbeat,
    evaluateHeartbeatTimeout,
};
