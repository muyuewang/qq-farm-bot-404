export {};

/**
 * Gateway 流量计数器（纯数据结构，不带定时器、不改变任何发送行为）。
 *
 * 为什么需要：现有的班次限制管的是「同时在途几个请求」，而服务端如果对我们的行为有意见，
 * 看的是「每秒收到几个请求」。这两件事在快速短请求下完全脱钩——in-flight 一直是 2~3，
 * 瞬时速率照样能到 20+/s。但日志里没有任何 per-request 记录，client_seq 只能从 5 秒节流
 * 的压力日志里采样，所以真实速率曲线一直是测不出来的。
 *
 * 这里按秒维护一个环形桶，记录出站请求（带班次和方法名）与入站帧（回包 / 主动推送），
 * 用来回答两个问题：掉线前那几十秒到底发了多少、服务端是完全不回还是只回推送。
 */

const TRAFFIC_BUCKET_MS = 1000;
const TRAFFIC_RETENTION_MS = 120000;
const TRAFFIC_TOP_METHODS = 6;

/** 班次代号换成中文：日志是给人看的，farm/friend 这种英文缩写每次都要在脑子里翻译一遍。 */
const REQUEST_CLASS_LABEL: Record<string, string> = {
    critical: '关键',
    foreground: '前台',
    farm: '农场',
    friend: '好友',
    background: '后台',
};

/** 单行里各段的连接符：段间用 · ，段内用空格，避免原来 kv 串套括号越读越晕。 */
const SEGMENT_SEP = ' · ';

/** 定时流量日志的间隔。没有流量的窗口不打日志，避免空连接刷屏。 */
const TRAFFIC_STATS_LOG_INTERVAL_MS = 60000;

interface TrafficBucket {
    sec: number;
    outbound: number;
    responseIn: number;
    pushIn: number;
    byClass: Map<string, number>;
    byMethod: Map<string, number>;
}

interface TrafficWindowStats {
    windowMs: number;
    outbound: number;
    responseIn: number;
    pushIn: number;
    avgRps: number;
    peakRps: number;
    peakSec: number;
    coveredSec: number;
    byClass: Array<[string, number]>;
    topMethods: Array<[string, number]>;
}

function emptyBucket(sec: number): TrafficBucket {
    return { sec, outbound: 0, responseIn: 0, pushIn: 0, byClass: new Map(), byMethod: new Map() };
}

function mergeCount(target: Map<string, number>, key: string, delta: number): void {
    target.set(key, (target.get(key) || 0) + delta);
}

function createTrafficMeter() {
    const bucketCount = Math.max(2, Math.ceil(TRAFFIC_RETENTION_MS / TRAFFIC_BUCKET_MS));
    const buckets: TrafficBucket[] = [];
    for (let i = 0; i < bucketCount; i++) buckets.push(emptyBucket(-1));

    function bucketFor(now: number): TrafficBucket {
        const sec = Math.floor(now / TRAFFIC_BUCKET_MS);
        const slot = buckets[sec % bucketCount];
        if (slot.sec !== sec) {
            slot.sec = sec;
            slot.outbound = 0;
            slot.responseIn = 0;
            slot.pushIn = 0;
            slot.byClass.clear();
            slot.byMethod.clear();
        }
        return slot;
    }

    function bump(map: Map<string, number>, key: string): void {
        map.set(key, (map.get(key) || 0) + 1);
    }

    function recordOutbound(requestClass: string | null | undefined, methodName: string | null | undefined, now: number = Date.now()): void {
        const bucket = bucketFor(now);
        bucket.outbound += 1;
        bump(bucket.byClass, String(requestClass || 'foreground'));
        bump(bucket.byMethod, String(methodName || 'unknown'));
    }

    function recordInbound(kind: 'response' | 'push', now: number = Date.now()): void {
        const bucket = bucketFor(now);
        if (kind === 'push') bucket.pushIn += 1;
        else bucket.responseIn += 1;
    }

    /** 清零。新连接建立时调用，避免把上一条连接的速率算进来。 */
    function reset(now: number = Date.now()): void {
        const sec = Math.floor(now / TRAFFIC_BUCKET_MS);
        for (const bucket of buckets) {
            bucket.sec = sec - bucketCount;
            bucket.outbound = 0;
            bucket.responseIn = 0;
            bucket.pushIn = 0;
            bucket.byClass.clear();
            bucket.byMethod.clear();
        }
    }

    function snapshot(windowMs: number, now: number = Date.now()): TrafficWindowStats {
        const winSec = Math.max(1, Math.min(bucketCount, Math.ceil(Math.max(0, Number(windowMs) || 0) / TRAFFIC_BUCKET_MS)));
        const endSec = Math.floor(now / TRAFFIC_BUCKET_MS);
        const startSec = endSec - winSec + 1;
        const byClass = new Map<string, number>();
        const byMethod = new Map<string, number>();
        let outbound = 0;
        let responseIn = 0;
        let pushIn = 0;
        let peakRps = 0;
        let peakSec = 0;
        let coveredSec = 0;
        for (let sec = startSec; sec <= endSec; sec++) {
            const bucket = buckets[((sec % bucketCount) + bucketCount) % bucketCount];
            if (bucket.sec !== sec) continue;
            coveredSec += 1;
            outbound += bucket.outbound;
            responseIn += bucket.responseIn;
            pushIn += bucket.pushIn;
            if (bucket.outbound > peakRps) {
                peakRps = bucket.outbound;
                peakSec = sec;
            }
            for (const [k, v] of bucket.byClass) mergeCount(byClass, k, v);
            for (const [k, v] of bucket.byMethod) mergeCount(byMethod, k, v);
        }
        const seconds = winSec;
        return {
            windowMs: seconds * TRAFFIC_BUCKET_MS,
            outbound,
            responseIn,
            pushIn,
            avgRps: Math.round((outbound / seconds) * 100) / 100,
            peakRps,
            peakSec,
            coveredSec,
            byClass: [...byClass.entries()].sort((a, b) => b[1] - a[1]),
            topMethods: [...byMethod.entries()].sort((a, b) => b[1] - a[1]).slice(0, TRAFFIC_TOP_METHODS),
        };
    }

    /** 主指标：一份窗口快照里最常看的三段，独立出来给「日常摘要」复用。 */
    function formatHeadline(s: TrafficWindowStats, now: number): string {
        // 峰值所在秒距今几秒：用来看出站突发和下行字节冻结是不是发生在同一秒。
        const peakAgeSec = s.peakRps > 0 ? Math.max(0, Math.floor(now / TRAFFIC_BUCKET_MS) - s.peakSec) : -1;
        return `速率 ${s.avgRps}/s`
            + `${SEGMENT_SEP}峰值 ${s.peakRps}/s${peakAgeSec >= 0 ? `(${peakAgeSec}s前)` : ''}`
            + `${SEGMENT_SEP}发 ${s.outbound} 收 ${s.responseIn + s.pushIn}（回包 ${s.responseIn} 推送 ${s.pushIn}）`;
    }

    /**
     * 只打主指标的摘要版，用于每分钟的常规流量日志。
     *
     * 常规情况下归因（班次、方法）和 TCP 明细没人看，一条日志却有两百多字，
     * 一屏放不下三条。异常时再走 formatWindow 拿全量。
     */
    function formatSummary(windowMs: number, now: number = Date.now()): string {
        return formatHeadline(snapshot(windowMs, now), now);
    }

    /**
     * 全量取证：主指标 + 归因 + 峰值时刻。
     *
     * 排版约定：段与段之间用 ` · ` 分隔，不再写成
     * `rps=0.32 peak=4/s out=19 in(回包=19,推送=0)` 这种需要先解析再读的 kv 串。
     * 单次调用的方法不写 `×1`，否则每个方法都多两个字符。
     */
    function formatWindow(windowMs: number, now: number = Date.now()): string {
        const s = snapshot(windowMs, now);
        const classes = s.byClass.map(([k, v]) => `${REQUEST_CLASS_LABEL[k] || k}${v}`).join(' ');
        const methods = s.topMethods.map(([k, v]) => (v > 1 ? `${k}×${v}` : k)).join(' ');
        const parts = [formatHeadline(s, now)];
        if (classes) parts.push(`班次 ${classes}`);
        if (methods) parts.push(`方法 ${methods}`);
        return parts.join(SEGMENT_SEP);
    }

    return { recordOutbound, recordInbound, reset, snapshot, formatSummary, formatWindow };
}

module.exports = {
    TRAFFIC_BUCKET_MS,
    TRAFFIC_RETENTION_MS,
    TRAFFIC_STATS_LOG_INTERVAL_MS,
    createTrafficMeter,
};
