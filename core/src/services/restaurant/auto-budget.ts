import { randomUUID } from 'node:crypto';
import type { RecipeTrials } from './auto-recipes';

export interface StudyHostDishMark {
    recipeId: number;
    level: number;
    isMain: boolean;
}
export interface StudyHostMark {
    status: 'learnable' | 'exhausted' | 'locked' | 'busy';
    checkedAt: number;
    myLevel: number;
    cuisineId?: number;
    hostRestaurantLevel?: number;
    hostFarmLevel?: number;
    learnableDishes?: StudyHostDishMark[];
    nextUnlockLevel?: number;
    maxDishLevel?: number;
    hasLearnableSide?: boolean;
    lastCode?: number;
    busyUntil?: number;
}

const { readJsonFileStrict, writeJsonFileAtomic } = require('../json-db');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');

interface Quote {
    key: string;
    label: string;
    amount: number;
    currency: number;
    swap?: { slotId: number, currentId: number, stock: number };
    /** 外卖购买路的额度键；同一键共享当日额度。缺省按货币维度（voucher / diamond）。 */
    quota?: string;
    /** 覆盖配置份数的当日上限；用于「买满服务端限购」的场景（大麦每日限购 2 个）。 */
    cap?: number;
}
interface Reservation extends Quote {
    id: string;
    createdAt: number;
    message: string;
}
interface State {
    day: string;
    spent: number;
    vouchers: number;
    diamonds: number;
    voucherSpent?: number;
    diamondSpent?: number;
    /** 各外卖购买路（voucher / diamond / limited_voucher / limited_diamond）的当日已购份数。 */
    takeoutCounts?: Record<string, number>;
    runs: number;
    lastRunAt: number;
    lastMessage: string;
    paused: boolean;
    pending: Reservation[];
    waitForSellout?: Record<number, number>;
    trials?: Record<number, RecipeTrials>;
    studyHosts?: Record<string, StudyHostMark>;
}
const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0;

function currentAccount() {
    const gid = String(require('../../utils/network').getUserState().gid || '');
    if (!/^[1-9]\d*$/.test(gid)) throw Error('餐厅账号未连接');
    const { getDataFile } = require('../../config/runtime-paths');
    return { file: getDataFile(`restaurant-auto-${gid}.json`), legacy: getDataFile('restaurant-auto'),
        day: require('../../utils/utils').getSystemDateKey() };
}

export function makeGuard(auto: any, snapshot: any, scope = currentAccount()) {
    const { day, file } = scope;
    const state: State = readJsonFileStrict(file, () => {
        // 旧 getDataFile 只接收一个参数，历史账本没有归属信息。各账号保守继承
        // 限额和保护，核对只写本账号文件，不覆盖旧文件或泄露其他账号的操作详情。
        const previous = scope.legacy && readJsonFileStrict(scope.legacy, () => undefined);
        if (previous === undefined) return {
            day, spent: 0, vouchers: 0, diamonds: 0, voucherSpent: 0, diamondSpent: 0, runs: 0, lastRunAt: 0, lastMessage: '', paused: false, pending: [],
        };
        if (!Array.isArray(previous?.pending)) throw Error('餐厅历史账本异常，请核对');
        return { ...previous, lastMessage: '', lastRunAt: 0, runs: 0,
            pending: previous.pending.map((row: Reservation) => ({
                ...row, label: '旧版账本待核对操作', message: '历史记录无法区分账号，请核对游戏内库存与余额',
            })) };
    });
    if (!state || !Array.isArray(state.pending) || ![state.spent, state.vouchers, state.diamonds, state.runs].every(nonnegative)
        || state.pending.some(r => !r?.id || !r.key)) throw Error('餐厅自动化账本异常，请核对');
    // 旧账本没有按购买路分列的份数，按货币维度补齐，避免升级后当天额度被重复计算。
    if (!state.takeoutCounts || typeof state.takeoutCounts !== 'object') state.takeoutCounts = {};
    if (!Number.isSafeInteger(state.takeoutCounts.voucher) && state.vouchers > 0) state.takeoutCounts.voucher = state.vouchers;
    if (!Number.isSafeInteger(state.takeoutCounts.diamond) && state.diamonds > 0) state.takeoutCounts.diamond = state.diamonds;
    for (const [k, v] of Object.entries(state.takeoutCounts)) {
        if (!nonnegative(v)) delete state.takeoutCounts[k];
    }
    if (state.day !== day) Object.assign(state, {
        day, spent: 0, vouchers: 0, diamonds: 0, voucherSpent: 0, diamondSpent: 0, takeoutCounts: {}, runs: 0, lastRunAt: 0, lastMessage: '', paused: false,
    });
    const save = () => writeJsonFileAtomic(file, state);
    function report() {
        const { trials: _trials, waitForSellout: _wait, studyHosts: _studyHosts, ...visible } = state;
        return { ...visible, pending: state.pending.map(({ id, label, createdAt, message, currency, amount }) => ({ id, label, createdAt, message, currency, amount })) };
    }
    function saveTrials(recipeId: number, trials: RecipeTrials) {
        state.trials ??= {};
        state.trials[recipeId] = trials;
        save();
    }
    const getTrials = (recipeId: number) => state.trials?.[recipeId];
    const getStudyHosts = (): Record<string, StudyHostMark> => (state.studyHosts && typeof state.studyHosts === 'object' ? state.studyHosts : {});
    function saveStudyHost(hostGid: string, mark: StudyHostMark) {
        if (!hostGid) return;
        state.studyHosts ??= {};
        state.studyHosts[hostGid] = mark;
        save();
    }
    const isPending = (key: string) => state.pending.some(r => r.key === key);
    const isSlotPending = (slotId: number) => state.pending.some(r =>
        r.key.startsWith(`restock:${slotId}:`) || r.key.startsWith(`replaceDish:${slotId}:`));
    const mustSellOut = (slotId: number, dishId: number) => state.waitForSellout?.[slotId] === dishId;
    const amounts = new Map<number, number>();
    const bag = snapshot?.bag;
    if (!snapshot?.bagError && bag?.bagType === 3) {
        for (const item of bag.allItems || []) {
            const n = Number(item.count);
            const id = Number(item.itemId);
            amounts.set(id, nonnegative(n) && !item.locked && !item.is_locked && !amounts.has(id) ? n : 0);
        }
    }
    async function availableCoins() {
        const reserve = auto.restaurant_coin_reserve ?? 0;
        const legacyDaily = auto.restaurant_daily_coin_limit ?? 0;
        const safetyDaily = auto.restaurant_coin_daily ?? 0;
        const limits = [legacyDaily, safetyDaily].filter(n => nonnegative(n) && n > 0);
        const limit = limits.length ? Math.min(...limits) : 0;
        if (!nonnegative(reserve) || !nonnegative(legacyDaily) || !nonnegative(safetyDaily) || state.paused) return 0;
        return Math.max(0, Math.min((amounts.get(1034) || 0) - reserve, limit ? limit - state.spent : Infinity));
    }

    /** 外卖购买路的额度键；缺省按货币维度（厨神券 voucher / 钻石 diamond）。 */
    function takeoutQuota(currency: number, quota?: string): string {
        return quota || (currency === 1036 ? 'voucher' : 'diamond');
    }

    /**
     * 某条购买路今天还能买多少份。
     * quota 省略时按货币维度统计；礼包商店与限时商店用各自的键，当日额度互不占用。
     * cap 用于「买满服务端限购」的场景（如大麦每日限购 2 个），覆盖配置里的份数。
     */
    function takeoutLeft(currency: number, quota?: string, cap?: number) {
        const type = takeoutQuota(currency, quota);
        const enabled = auto['restaurant_auto_buy_takeout_' + type] === true;
        const capped = nonnegative(cap);
        const limit = capped ? Math.min(cap, 99) : (auto['restaurant_auto_buy_takeout_' + type + '_count'] ?? 1);
        if (!enabled || state.paused || !nonnegative(limit) || (!capped && limit > 20)) return 0;
        return Math.max(0, limit - (state.takeoutCounts?.[type] ?? 0));
    }

    // Call inside the existing account automation lock. Persist before sending, including across restarts.
    async function perform(q: Quote, run: () => Promise<any>) {
        const { key, currency, amount } = q;
        if (!key || !nonnegative(amount) || isPending(key)) return null;
        const hint = key.startsWith('hint:') && currency === 1034;
        if (hint && (state.paused || auto.restaurant_auto_reveal_hint !== true ||
            auto.restaurant_daily_coin_limit || auto.restaurant_coin_reserve)) return null;
        const unit = currency === 1034 ? 'spent' : currency === 1036 ? 'vouchers' : 'diamonds';
        const quotaName = unit === 'spent' ? '' : takeoutQuota(currency, q.quota);
        if (currency === 1034) {
            const perAction = auto.restaurant_coin_limit ?? 0;
            if (!nonnegative(perAction) || (perAction > 0 && amount > perAction) || amount > await availableCoins()) return null;
        } else if (![1004, 1036].includes(currency) || !key.startsWith('takeout:') || !amount
            || !takeoutLeft(currency, q.quota, q.cap)) return null;
        else {
            const reserve = currency === 1004 ? (auto.restaurant_diamond_reserve ?? 0) : (auto.restaurant_voucher_reserve ?? 0);
            const daily = currency === 1004 ? (auto.restaurant_diamond_daily ?? 0) : (auto.restaurant_voucher_daily ?? 0);
            const used = currency === 1004 ? (state.diamondSpent ?? 0) : (state.voucherSpent ?? 0);
            let balance = amounts.get(currency) || 0;
            if (currency === 1004) {
                try {
                    const info = await require('../pay').getRechargeInfo();
                    const liveBalance = Number(info?.recharge_infos?.[0]?.balance);
                    if (Number.isSafeInteger(liveBalance) && liveBalance >= 0) balance = liveBalance;
                } catch (cause) {
                    if (require('./round').stopOnGatewayYield(cause)) throw cause;
                    // 余额未确认时沿用仓库快照，不足则拒绝购买。
                }
            }
            if (!nonnegative(reserve) || !nonnegative(daily) || balance - reserve < amount) return null;
            if (daily <= 0 || used + amount > daily) return null;
        }
        const debit = unit === 'spent' ? amount : 1;
        const currencyUnit = currency === 1004 ? 'diamondSpent' : currency === 1036 ? 'voucherSpent' : '';
        if (currencyUnit) (state as any)[currencyUnit] = ((state as any)[currencyUnit] ?? 0) + amount;
        const entry: Reservation = { ...q, id: randomUUID(), createdAt: Date.now(), message: '操作结果未确认，请核对游戏内库存与余额' };
        state[unit] += debit;
        // 按购买路分列当日份数，礼包商店与限时商店各算各的额度。
        const counts = state.takeoutCounts ?? (state.takeoutCounts = {});
        if (quotaName) counts[quotaName] = (counts[quotaName] ?? 0) + 1;
        state.pending.push(entry);
        save();
        const parent = getAmbientSendContext();
        const sent: string[] = [];
        let returned = false;
        try {
            const reply = await runWithSendContext({
                check: (s: string, m: string) => parent?.check(s, m) || null,
                onSent(s: string, m: string) { sent.push(s + ':' + m); parent?.onSent(s, m); },
            }, run);
            returned = true;
            if (!reply || !(Number(reply.completed) > 0)) throw Error('操作未确认');
            const costs = reply.costs ?? [];
            const actual = Array.isArray(costs) && costs.every((x: any) => Number(x.itemId) === currency && nonnegative(Math.abs(x.amount)))
                ? costs.reduce((sum: number, x: any) => sum + Math.abs(x.amount), 0) : NaN;
            if (hint && nonnegative(actual)) {
                state.spent += actual;
                const { recipeId, ingredientIds } = reply.recipeHint || {};
                if (!Array.isArray(ingredientIds) || !ingredientIds.length || key !== `hint:${recipeId}`)
                    throw new Error('配方提示未确认，请核对菜谱和余额');
                // 与费用和待核对记录同一次原子写入，避免中断后重复购买。
                state.trials ??= {};
                state.trials[recipeId] = { failed: [], matches: [], ...state.trials[recipeId], known: ingredientIds };
            } else if (actual !== amount) {
                if (unit === 'spent' && nonnegative(actual)) state.spent += Math.max(0, actual - amount);
                state.paused = true;
                throw Error('费用与报价不一致，已暂停当天付费操作');
            }
            amounts.set(currency, Math.max(0, (amounts.get(currency) || 0) - actual));
            if (q.swap && state.waitForSellout) delete state.waitForSellout[q.swap.slotId];
            state.pending = state.pending.filter(r => r.id !== entry.id);
            save();
            return reply;
        } catch (cause: any) {
            const refused = sent.length === 1 && cause?.name === 'GatewayError' && sent[0] === cause.serviceName + ':' + cause.methodName;
            if (!returned && !cause?.outcomeUnknown && (!sent.length || refused)) {
                // 若服务器明确拒绝带库存换菜，保留到该槽成功换菜，不随每日预算重置。
                if (refused && q.swap && q.swap.stock > 0) {
                    state.waitForSellout ??= {};
                    state.waitForSellout[q.swap.slotId] = q.swap.currentId;
                }
                state[unit] -= debit;
                if (currencyUnit) (state as any)[currencyUnit] = Math.max(0, ((state as any)[currencyUnit] ?? 0) - amount);
                if (quotaName) counts[quotaName] = Math.max(0, (counts[quotaName] ?? 0) - 1);
                state.pending = state.pending.filter(r => r.id !== entry.id);
            } else {
                if (hint || cause?.outcomeUnknown) state.paused = true;
                if (cause instanceof Error) Object.assign(cause, { outcomeUnknown: true });
                const reason = String(cause?.message || '结果未知').slice(0, 160);
                entry.message = returned ? reason : '已发送，结果未确认：' + reason;
                if (amount) amounts.set(currency, Math.max(0, (amounts.get(currency) || 0) - amount));
            }
            save();
            throw cause;
        }
    }

    function acknowledge(id: string) {
        const index = state.pending.findIndex(row => row.id === id);
        if (index < 0) throw Error('核对记录不存在或已处理');
        state.pending.splice(index, 1);
        if (state.pending.length === 0) state.paused = false;
        save();
        return report();
    }
    function finish(message: string) {
        state.runs++;
        state.lastMessage = message.slice(0, 500);
        state.lastRunAt = Date.now();
        save();
    }
    return { perform, availableCoins, takeoutLeft, report, acknowledge, finish, isPending, isSlotPending, mustSellOut,
        getTrials, saveTrials, getStudyHosts, saveStudyHost };
}

export function automationReport(id?: string) {
    const scope = currentAccount();
    return require('../automation-lock').runExclusiveAutomationTask('restaurant_report', async () => {
        if (currentAccount().file !== scope.file) throw Error('账号已切换');
        const guard = makeGuard({}, null);
        return id === undefined ? guard.report() : guard.acknowledge(id);
    });
}

export function automationPreview() {
    return require('../automation-lock').runExclusiveAutomationTask('restaurant_preview', async () => {
        const auto = require('../../models/store').getAutomation();
        const snapshot = await require('./index').getRestaurantState('overview');
        if (!snapshot?.exists) throw Error('请先开设餐厅');
        const guard = makeGuard(auto, snapshot);
        const result = await require('./auto-dishes').previewKitchen(snapshot, auto, guard);
        if (!auto.restaurant_auto_enabled) result.notes.unshift('自动化未开启，以下仅为模拟预览。');
        if (guard.report().pending.length) result.notes.unshift('存在待核对项目，实际执行时会跳过受保护操作。');
        return { ...result, available: await guard.availableCoins() };
    });
}
