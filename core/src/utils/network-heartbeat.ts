export {};

/**
 * 心跳健康度监控。
 *
 * 原来 lastHeartbeatMono / lastInboundMono / heartbeatMissCount 三个变量散落在
 * network.ts 模块作用域，连接建立、入站消息、心跳成功/失败四处分别修改，
 * 「何时判定连接死亡」的规则又藏在 keepalive-policy。这里把状态与判定收拢为对象，
 * 并允许注入时钟与终止策略，便于验证连续失败与静默时长边界。
 */
export interface HeartbeatMonitorDependencies {
    now: () => number;
    shouldTerminate: (misses: number, inboundSilenceMs: number) => boolean;
}

export interface HeartbeatFailure {
    misses: number;
    inboundSilenceMs: number;
    heartbeatSilenceMs: number;
    shouldTerminate: boolean;
}

export class HeartbeatMonitor {
    private lastHeartbeatMono = 0;
    private lastInboundMono = 0;
    private misses = 0;

    constructor(private readonly dependencies: HeartbeatMonitorDependencies) {
        this.reset();
    }

    reset(now: number = this.dependencies.now()): void {
        this.lastHeartbeatMono = now;
        this.lastInboundMono = now;
        this.misses = 0;
    }

    noteInbound(now: number = this.dependencies.now()): void {
        this.lastInboundMono = now;
    }

    noteSuccess(now: number = this.dependencies.now()): void {
        this.lastHeartbeatMono = now;
        this.misses = 0;
    }

    noteFailure(now: number = this.dependencies.now()): HeartbeatFailure {
        this.misses += 1;
        const inboundSilenceMs = Math.max(0, now - this.lastInboundMono);
        const heartbeatSilenceMs = Math.max(0, now - this.lastHeartbeatMono);
        return {
            misses: this.misses,
            inboundSilenceMs,
            heartbeatSilenceMs,
            shouldTerminate: this.dependencies.shouldTerminate(this.misses, inboundSilenceMs),
        };
    }

    getMissCount(): number {
        return this.misses;
    }

    getSilence(now: number = this.dependencies.now()): { inboundMs: number; heartbeatMs: number } {
        return {
            inboundMs: Math.max(0, now - this.lastInboundMono),
            heartbeatMs: Math.max(0, now - this.lastHeartbeatMono),
        };
    }
}
