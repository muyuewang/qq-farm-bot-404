export {};

const HEARTBEAT_STALE_AFTER_MS = 30000;
// 判死前多给两次心跳的余地：miss=1/2 时网关退避已经压住了业务出站，多等的 50s 不会攒超时请求。
// 参考仓库已取证过「服务端单会话停写」案例（本地不卡不堵、write 被对端 ACK），放宽阈值救不回它；
// 但换来的是一次「服务端慢 60~90s 又缓过来」的抖动不用人工干预（心跳恢复事件可统计续命次数）。
const MAX_HEARTBEAT_MISSES = 5;

function shouldTerminateForHeartbeat(missCount: number, inboundSilenceMs: number): boolean {
    return Number(missCount) >= MAX_HEARTBEAT_MISSES
        && Number(inboundSilenceMs) > HEARTBEAT_STALE_AFTER_MS;
}

module.exports = {
    HEARTBEAT_STALE_AFTER_MS,
    MAX_HEARTBEAT_MISSES,
    shouldTerminateForHeartbeat,
};
