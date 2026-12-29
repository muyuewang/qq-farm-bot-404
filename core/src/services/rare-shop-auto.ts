export {};
/**
 * 稀有商店自动化：每个货架轮次看一次广告刷新，再把新刷出来的稀有种子买下来。
 *
 * 刷新一次按货架轮次判定（优先用服务端 nextRefreshTime 作为轮次键，缺失时退回自然日），
 * 状态写在 data/rare-shop-state.json。每期广告刷新次数用完后不再重试。
 * 执行顺序刻意是「先买当前货架 → 再看广告刷新 → 再买新货架」：
 * 官方提示未购买货架会被刷新替换，先买不会浪费当前这一架。
 */

const { getDataFile } = require('../config/runtime-paths');
const { getMutantIllustratedFruitIdsBySeedId } = require('../config/gameConfig');
const { readJsonFileStrict, writeJsonFileAtomic } = require('./json-db');
const { getSystemDateKey, getServerTimeSec, log, logWarn } = require('../utils/utils');

const RARE_SHOP_STATE_FILE = getDataFile('rare-shop-state.json');
const GOLD_ITEM_ID = 1001;
const RARE_SHOP_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** 未知临时错误连续失败上限；达到后本轮次不再自动重试，自动购买仍会执行。 */
const RARE_SHOP_MAX_REFRESH_FAILURES = 3;
/** 第 1、2 次失败后的退避时长；第三次直接停止本轮次自动刷新。 */
const RARE_SHOP_REFRESH_BACKOFF_MS = [60 * 60 * 1000, 4 * 60 * 60 * 1000];

const RARE_SHOP_AUTOMATION_KEYS = [
    'rare_shop_auto_refresh',
    'rare_shop_allow_gold',
    'rare_shop_only_locked_mutant_illustrated',
    'rare_shop_purchase_notify',
] as const;

interface RareShopState {
    date: string;
    cycleKey: string;
    refreshed: boolean;
    refreshedAt: number;
    bought: string[];
    /** 当前轮次广告刷新的连续未知失败次数，成功或换轮次时清零。 */
    refreshFailures: number;
    /** 退避截止时间（毫秒时间戳），未到点前不自动重试。 */
    nextRefreshAt: number;
}

interface RareShopDecision {
    skipped?: 'disabled';
    shouldRefresh: boolean;
    buyCandidates: any[];
    dateKey: string;
    cycleKey: string;
}

interface TickOptions {
    cycleKey?: string;
    mutantIllustratedStatuses?: ReadonlyMap<number, boolean>;
    nowMs?: number;
}

interface StateOptions {
    filePath?: string;
    accountId?: string;
}

interface RareShopPush {
    title: string;
    content: string;
}

function emptyState(): RareShopState {
    return { date: '', cycleKey: '', refreshed: false, refreshedAt: 0, bought: [], refreshFailures: 0, nextRefreshAt: 0 };
}

/** 货架轮次键：优先用服务端 nextRefreshTime（秒或毫秒均可，统一取秒），缺失时退回自然日。 */
function resolveCycleKey(shop: any, dateKey: string): string {
    const next = Number(shop?.nextRefreshTime) || 0;
    if (next > 0) return `next:${Math.floor(next > 1e12 ? next / 1000 : next)}`;
    return `day:${dateKey}`;
}

function slotKey(slot: any): string {
    return `${Math.max(0, Number(slot?.index) || 0)}:${Math.max(0, Number(slot?.reward?.id) || 0)}:${Math.max(0, Number(slot?.price?.count) || 0)}`;
}

function isRareShopAutomationEnabled(automation: any = {}): boolean {
    return automation.rare_shop_auto_refresh === true;
}

function rareShopConfigChanged(prevAuto: any = {}, nextAuto: any = {}): boolean {
    return RARE_SHOP_AUTOMATION_KEYS.some(key => !!prevAuto[key] !== !!nextAuto[key]);
}

function isCurrencyAllowed(currencyId: number, automation: any = {}): boolean {
    // 自动购买只允许金币；钻石不提供自动购买开关，旧配置残留字段也不再生效。
    return currencyId === GOLD_ITEM_ID && automation.rare_shop_allow_gold !== false;
}

function hasLockedMutantIllustrated(seedId: number, statuses: ReadonlyMap<number, boolean>): boolean {
    const fruitIds = getMutantIllustratedFruitIdsBySeedId(seedId);
    return fruitIds.some((fruitId: number) => statuses.get(fruitId) === false);
}

function normalizeState(raw: any, dateKey: string, cycleKey?: string): RareShopState {
    const key = String(cycleKey || `day:${dateKey}`);
    const base = emptyState();
    if (!raw || typeof raw !== 'object') return { ...base, date: dateKey, cycleKey: key };
    // 旧状态只有 date，没有 cycleKey：按自然日兼容，避免升级后误以为本轮次已经刷新。
    const sameCycle = raw.cycleKey
        ? raw.cycleKey === key
        : (!key.startsWith('next:') && raw.date === dateKey);
    const bought: string[] = Array.isArray(raw.bought)
        ? (raw.bought as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];
    const refreshFailures = sameCycle ? Math.min(RARE_SHOP_MAX_REFRESH_FAILURES, Math.max(0, Number(raw.refreshFailures) || 0)) : 0;
    return {
        date: dateKey,
        cycleKey: key,
        refreshed: sameCycle && raw.refreshed === true,
        refreshedAt: sameCycle && Number(raw.refreshedAt) > 0 ? Number(raw.refreshedAt) : 0,
        bought: sameCycle ? [...new Set(bought)] : [],
        refreshFailures,
        nextRefreshAt: sameCycle && Number(raw.nextRefreshAt) > 0 ? Number(raw.nextRefreshAt) : 0,
    };
}

/** 纯决策函数：便于单测覆盖「每轮次一次」「币种开关」「已买过不再重复买」。 */
function decideRareShopTick(shop: any, automation: any = {}, state: RareShopState = emptyState(), dateKey: string = getSystemDateKey(), options: TickOptions = {}): RareShopDecision {
    const cycleKey = String(options.cycleKey || resolveCycleKey(shop, dateKey));
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', shouldRefresh: false, buyCandidates: [], dateKey, cycleKey };
    const normalized = normalizeState(state, dateKey, cycleKey);
    const bought = new Set(normalized.bought);
    const buyCandidates = (Array.isArray(shop?.goods) ? shop.goods : []).filter((slot: any) => {
        if (!slot?.available || slot.affordable !== true) return false;
        if (!isCurrencyAllowed(Number(slot?.price?.id) || 0, automation)) return false;
        if (automation.rare_shop_only_locked_mutant_illustrated === true) {
            const statuses = options.mutantIllustratedStatuses;
            if (!statuses || !hasLockedMutantIllustrated(Number(slot?.reward?.id) || 0, statuses)) return false;
        }
        return !bought.has(slotKey(slot));
    });
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const maxedOut = normalized.refreshFailures >= RARE_SHOP_MAX_REFRESH_FAILURES;
    const coolingDown = normalized.nextRefreshAt > nowMs;
    return { shouldRefresh: !normalized.refreshed && !maxedOut && !coolingDown, buyCandidates, dateKey, cycleKey };
}

function readState(options: StateOptions = {}): Record<string, any> {
    const file = options.filePath || RARE_SHOP_STATE_FILE;
    try {
        const raw = readJsonFileStrict(file, () => ({}));
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch {
        return {};
    }
}

function loadAccountState(accountId: string, dateKey: string, options: StateOptions = {}, cycleKey?: string): RareShopState {
    return normalizeState(readState(options)[accountId], dateKey, cycleKey);
}

function saveAccountState(accountId: string, state: RareShopState, options: StateOptions = {}): void {
    const file = options.filePath || RARE_SHOP_STATE_FILE;
    try {
        const all = readState(options);
        all[accountId] = state;
        writeJsonFileAtomic(file, all);
    } catch (error: any) {
        logWarn('商城', `稀有商店自动化状态保存失败: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
    }
}

async function buySlots(slots: any[], buy: (index: number, count: number, expected: any) => Promise<any>, state: RareShopState): Promise<any[]> {
    const bought: any[] = [];
    for (const slot of slots) {
        const index = Math.max(0, Number(slot.index) || 0);
        if (!index) continue;
        // 每次购买 1 颗；自动买整格剩余，余额不够时按余额能买的最大数量买。
        const remaining = Math.max(0, Number(slot.remaining) || 0);
        const unitPrice = Math.max(0, Number(slot.price?.count) || 0);
        const balance = Number(slot.price?.balance);
        const affordable = Number.isFinite(balance) && unitPrice > 0 ? Math.floor(balance / unitPrice) : remaining;
        const count = Math.max(0, Math.min(remaining, affordable, 999));
        if (count <= 0) continue;
        try {
            const result = await buy(index, count, {
                itemId: slot.reward?.id,
                priceId: slot.price?.id,
                price: slot.price?.count,
            });
            state.bought.push(slotKey(slot));
            bought.push({ slot, result });
            log('商城', `稀有商店自动购买：${slot.reward?.name || '稀有种子'} x${count}，花费 ${unitPrice * count} ${slot.price?.name || ''}`, {
                module: 'shop', event: '稀有商店自动购买', result: 'success',
                itemId: Number(slot.reward?.id) || 0, currencyId: Number(slot.price?.id) || 0,
            });
        } catch (error: any) {
            logWarn('商城', `稀有商店自动购买失败: ${error.message}`, {
                module: 'shop', event: '稀有商店自动购买', result: 'error', itemId: Number(slot.reward?.id) || 0,
            });
        }
    }
    return bought;
}

const RARE_SHOP_NOT_OPEN_CODE = 1004015;
const notOpenLoggedDay = new Map<string, string>();

function isRareShopNotOpenError(error: any): boolean {
    return Number(error?.code) === RARE_SHOP_NOT_OPEN_CODE
        || /\bcode=1004015\b/.test(String(error?.message || error || ''));
}

async function checkRareShopTick(options: StateOptions & {
    automation?: any;
    accountId?: string;
    getShop?: () => Promise<any>;
    refresh?: () => Promise<any>;
    buy?: (index: number, count: number, expected: any) => Promise<any>;
    getMutantIllustratedStatuses?: () => Promise<ReadonlyMap<number, boolean>>;
    /** 测试用时间注入；生产缺省取 Date.now()。 */
    nowMs?: number;
} = {}): Promise<{ skipped?: string; refreshed?: boolean; bought: any[]; push: RareShopPush | null }> {
    const automation = options.automation || require('../models/store').getAutomation() || {};
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', bought: [], push: null };

    const accountId = String(options.accountId || process.env.FARM_ACCOUNT_ID || 'default');
    const dateKey = getSystemDateKey();
    const commerce = require('./commerce');
    const getShop = options.getShop || commerce.getRareShop;
    const refresh = options.refresh || commerce.refreshRareShop;
    const buy = options.buy || ((index: number, count: number, expected: any) => commerce.purchaseRareShop(index, count, expected));

    let shop: any;
    try {
        shop = await getShop();
    } catch (error: any) {
        if (isRareShopNotOpenError(error)) {
            if (notOpenLoggedDay.get(accountId) !== dateKey) {
                notOpenLoggedDay.set(accountId, dateKey);
                log('商城', '稀有商店暂未开放，跳过自动巡查', {
                    module: 'shop', event: '稀有商店自动化', result: 'not_open',
                });
            }
            return { skipped: 'not_open', bought: [], push: null };
        }
        logWarn('商城', `稀有商店读取失败: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
        return { skipped: 'error', bought: [], push: null };
    }

    const cycleKey = resolveCycleKey(shop, dateKey);
    const state = loadAccountState(accountId, dateKey, options, cycleKey);
    let mutantIllustratedStatuses: ReadonlyMap<number, boolean> | undefined;
    if (automation.rare_shop_only_locked_mutant_illustrated === true) {
        const getStatuses = options.getMutantIllustratedStatuses
            || require('./illustrated').getMutantIllustratedStatuses;
        try {
            mutantIllustratedStatuses = await getStatuses();
            if (!mutantIllustratedStatuses || mutantIllustratedStatuses.size === 0)
                throw new Error('超变图鉴列表为空');
        } catch (error: any) {
            logWarn('商城', `稀有商店超变图鉴状态读取失败: ${error.message}`, {
                module: 'shop', event: '稀有商店超变图鉴筛选', result: 'error',
            });
            return { skipped: 'error', bought: [], push: null };
        }
    }
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const tickOptions: TickOptions = { cycleKey, mutantIllustratedStatuses, nowMs };

    let decision = decideRareShopTick(shop, automation, state, dateKey, tickOptions);
    const bought = await buySlots(decision.buyCandidates, buy, state);

    let refreshed = false;
    if (decision.shouldRefresh) {
        try {
            shop = await refresh();
            refreshed = true;
            state.refreshed = true;
            state.refreshedAt = getServerTimeSec() * 1000;
            state.cycleKey = resolveCycleKey(shop, dateKey);
            state.refreshFailures = 0;
            state.nextRefreshAt = 0;
            tickOptions.cycleKey = state.cycleKey;
            // 新货架库存补满，旧货架的已购记录不适用于新货架。
            state.bought = [];
            log('商城', '稀有商店已通过看广告刷新一架', {
                module: 'shop', event: '稀有商店广告刷新', result: 'success',
            });
        } catch (error: any) {
            // 本期次数已用完 / 旧版不可用 / 广告无法在自动化环境完成：标记本轮次已处理，避免反复重试；自动购买不受影响。
            const periodUsed = error?.code === 'RARE_SHOP_AD_PERIOD_USED';
            const unavailable = error?.code === 'RARE_SHOP_AD_UNAVAILABLE';
            const notCompleted = error?.code === 'RARE_SHOP_AD_NOT_COMPLETED';
            if (periodUsed || unavailable || notCompleted) {
                log('商城', periodUsed
                    ? '本周期看广告刷新次数已用完，本轮次不再重试；自动购买继续正常执行'
                    : unavailable
                        ? '看广告刷新暂不可用，今日不再重试；自动购买继续正常执行'
                        : '广告未观看完成，本轮次不再自动刷新；请手动观看广告或关闭自动刷新，自动购买继续正常执行', {
                    module: 'shop', event: '稀有商店广告刷新', result: 'skipped',
                });
                state.refreshed = true;
                state.refreshedAt = getServerTimeSec() * 1000;
                state.cycleKey = cycleKey;
                state.nextRefreshAt = 0;
            } else {
                state.refreshFailures = Math.min(RARE_SHOP_MAX_REFRESH_FAILURES, state.refreshFailures + 1);
                const exhausted = state.refreshFailures >= RARE_SHOP_MAX_REFRESH_FAILURES;
                const delayMs = RARE_SHOP_REFRESH_BACKOFF_MS[state.refreshFailures - 1] || 0;
                state.nextRefreshAt = exhausted ? 0 : nowMs + delayMs;
                logWarn('商城', exhausted
                    ? `稀有商店广告刷新连续失败 ${state.refreshFailures} 次，本轮次不再重试；自动购买继续正常执行`
                    : `稀有商店广告刷新失败（第 ${state.refreshFailures}/${RARE_SHOP_MAX_REFRESH_FAILURES} 次）: ${error.message}，${Math.round(delayMs / 60000)} 分钟后重试`, {
                    module: 'shop', event: '稀有商店广告刷新', result: 'error',
                });
            }
        }
    }

    if (refreshed) {
        decision = decideRareShopTick(shop, automation, state, dateKey, tickOptions);
        bought.push(...await buySlots(decision.buyCandidates, buy, state));
    }
    saveAccountState(accountId, state, options);

    const push: RareShopPush | null = bought.length && automation.rare_shop_purchase_notify === true
        ? {
            title: '稀有商店已自动购买',
            content: bought.map(({ slot, result }) => {
                const reward = result?.purchase?.reward || slot.reward;
                return `${reward?.name || '稀有种子'} x${reward?.count || 1}`;
            }).join('、'),
        }
        : null;
    return { refreshed, bought, push };
}

module.exports = {
    RARE_SHOP_CHECK_INTERVAL_MS,
    RARE_SHOP_MAX_REFRESH_FAILURES,
    RARE_SHOP_REFRESH_BACKOFF_MS,
    RARE_SHOP_AUTOMATION_KEYS,
    GOLD_ITEM_ID,
    emptyState,
    resolveCycleKey,
    slotKey,
    normalizeState,
    isRareShopAutomationEnabled,
    rareShopConfigChanged,
    isCurrencyAllowed,
    hasLockedMutantIllustrated,
    decideRareShopTick,
    checkRareShopTick,
};
