import { AsyncLocalStorage } from 'node:async_hooks';

export interface Round {
    auto: Record<string, any>;
    valid: () => boolean;
    deadline: number;
    writes: number;
    snapshot?: any;
    tasks?: any;
    prices: Map<string, number>;
    balances: Map<number, number>;
    reason?: string;
    limitReached?: boolean;
}
const storage = new AsyncLocalStorage<Round>();
export const currentRound = () => storage.getStore();
export const withRound = (context: Round, run: () => Promise<any>) => storage.run(context, run);

/** 网关明确表示请求尚未发出时，整轮让路，不把连接压力计为业务失败。 */
export function stopOnGatewayYield(cause: any): boolean {
    if (cause?.code === 'RESTAURANT_STOP' && currentRound()?.reason) return true;
    const { isGatewayYieldError } = require('../../utils/low-priority-gate');
    if (cause?.outcomeUnknown || String(cause?.message).includes('stage=pending') || !isGatewayYieldError(cause)) return false;
    const round = currentRound();
    if (round && !round.reason) round.reason = '网关繁忙，餐厅自动化已让路';
    return true;
}

export function guard(write = false): Error | null {
    const r = currentRound();
    if (!r) return null;
    if (!r.reason) {
        if (!r.valid()) r.reason = '配置、连接或任务优先级已变化';
        else if (Date.now() >= r.deadline || (write && r.writes >= r.auto.restaurant_max_actions)) {
            r.limitReached = true;
            r.reason = Date.now() >= r.deadline ? '已达到单轮时长上限' : '已达到单轮动作上限';
        }
    }
    return r.reason ? Object.assign(new Error(r.reason), { code: 'RESTAURANT_STOP' }) : null;
}
export function checkpoint(write = false) {
    const blocked = guard(write);
    if (blocked) throw blocked;
}
