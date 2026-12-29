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
}
const storage = new AsyncLocalStorage<Round>();
export const currentRound = () => storage.getStore();
export const withRound = (context: Round, run: () => Promise<any>) => storage.run(context, run);

export function guard(write = false): Error | null {
    const r = currentRound();
    if (!r) return null;
    if (!r.reason) {
        if (!r.valid()) r.reason = '配置、连接或任务优先级已变化';
        else if (Date.now() >= r.deadline) r.reason = '已达到单轮时长上限';
        else if (write && r.writes >= r.auto.restaurant_max_actions) r.reason = '已达到单轮动作上限';
    }
    return r.reason ? Object.assign(new Error(r.reason), { code: 'RESTAURANT_STOP' }) : null;
}
export function checkpoint(write = false) {
    const blocked = guard(write);
    if (blocked) throw blocked;
}
