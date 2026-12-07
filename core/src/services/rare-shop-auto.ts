export {};
/**
 * 稀有商店每日自动化：看一次广告刷新货架，再把新刷出来的稀有种子买下来。
 *
 * 一天一次是按系统时区自然日判定的，状态写在 data/rare-shop-state.json。
 * 执行顺序刻意是「先买当前货架 → 再看广告刷新 → 再买新货架」：
 * 官方提示未购买货架会被刷新替换，先买不会浪费当前这一架。
 */

const { getDataFile } = require('../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('./json-db');
const { getSystemDateKey, getServerTimeSec, log, logWarn } = require('../utils/utils');

const RARE_SHOP_STATE_FILE = getDataFile('rare-shop-state.json');
const GOLD_ITEM_ID = 1001;
const DIAMOND_ITEM_ID = 1004;
const RARE_SHOP_CHECK_INTERVAL_MS = 30 * 60 * 1000;

const RARE_SHOP_AUTOMATION_KEYS = [
    'rare_shop_auto_refresh',
    'rare_shop_allow_gold',
    'rare_shop_allow_diamond',
    'rare_shop_purchase_notify',
] as const;

interface RareShopState {
    date: string;
    refreshed: boolean;
    refreshedAt: number;
    bought: string[];
}

interface RareShopDecision {
    skipped?: 'disabled';
    shouldRefresh: boolean;
    buyCandidates: any[];
    dateKey: string;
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
    return { date: '', refreshed: false, refreshedAt: 0, bought: [] };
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
    if (currencyId === GOLD_ITEM_ID) return automation.rare_shop_allow_gold !== false;
    if (currencyId === DIAMOND_ITEM_ID) return automation.rare_shop_allow_diamond === true;
    return false;
}

function normalizeState(raw: any, dateKey: string): RareShopState {
    const base = emptyState();
    if (!raw || typeof raw !== 'object') return { ...base, date: dateKey };
    const sameDay = raw.date === dateKey;
    const bought: string[] = Array.isArray(raw.bought)
        ? (raw.bought as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];
    return {
        date: dateKey,
        refreshed: sameDay && raw.refreshed === true,
        refreshedAt: sameDay && Number(raw.refreshedAt) > 0 ? Number(raw.refreshedAt) : 0,
        bought: sameDay ? [...new Set(bought)] : [],
    };
}

/** 纯决策函数：便于单测覆盖「一天一次」「币种开关」「已买过不再重复买」。 */
function decideRareShopTick(shop: any, automation: any = {}, state: RareShopState = emptyState(), dateKey: string = getSystemDateKey()): RareShopDecision {
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', shouldRefresh: false, buyCandidates: [], dateKey };
    const normalized = normalizeState(state, dateKey);
    const bought = new Set(normalized.bought);
    const buyCandidates = (Array.isArray(shop?.goods) ? shop.goods : []).filter((slot: any) => {
        if (!slot?.available || slot.affordable !== true) return false;
        if (!isCurrencyAllowed(Number(slot?.price?.id) || 0, automation)) return false;
        return !bought.has(slotKey(slot));
    });
    return { shouldRefresh: !normalized.refreshed, buyCandidates, dateKey };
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

function loadAccountState(accountId: string, dateKey: string, options: StateOptions = {}): RareShopState {
    return normalizeState(readState(options)[accountId], dateKey);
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

async function checkRareShopTick(options: StateOptions & {
    automation?: any;
    accountId?: string;
    getShop?: () => Promise<any>;
    refresh?: () => Promise<any>;
    buy?: (index: number, count: number, expected: any) => Promise<any>;
} = {}): Promise<{ skipped?: string; refreshed?: boolean; bought: any[]; push: RareShopPush | null }> {
    const automation = options.automation || require('../models/store').getAutomation() || {};
    if (!isRareShopAutomationEnabled(automation)) return { skipped: 'disabled', bought: [], push: null };

    const accountId = String(options.accountId || process.env.FARM_ACCOUNT_ID || 'default');
    const dateKey = getSystemDateKey();
    const state = loadAccountState(accountId, dateKey, options);
    const commerce = require('./commerce');
    const getShop = options.getShop || commerce.getRareShop;
    const refresh = options.refresh || commerce.refreshRareShop;
    const buy = options.buy || ((index: number, count: number, expected: any) => commerce.purchaseRareShop(index, count, expected));

    let shop: any;
    try {
        shop = await getShop();
    } catch (error: any) {
        logWarn('商城', `稀有商店读取失败: ${error.message}`, {
            module: 'shop', event: '稀有商店自动化', result: 'error',
        });
        return { skipped: 'error', bought: [], push: null };
    }

    let decision = decideRareShopTick(shop, automation, state, dateKey);
    const bought = await buySlots(decision.buyCandidates, buy, state);

    let refreshed = false;
    if (decision.shouldRefresh) {
        try {
            shop = await refresh();
            refreshed = true;
            state.refreshed = true;
            state.refreshedAt = getServerTimeSec() * 1000;
            log('商城', '稀有商店已通过免费广告刷新一架', {
                module: 'shop', event: '稀有商店广告刷新', result: 'success',
            });
        } catch (error: any) {
            // Issue #61：纯协议客户端拿不到广告平台回执，看广告刷新是确定性失败。
            // 标记为当日已处理，避免每 30 分钟重试一次无效请求刷 warn 日志；自动购买不受影响。
            const unavailable = error?.code === 'RARE_SHOP_AD_UNAVAILABLE';
            logWarn('商城', unavailable
                ? '看广告刷新暂不可用（需在游戏内真实看完广告），今日不再重试；自动购买继续正常执行'
                : `稀有商店广告刷新失败: ${error.message}`, {
                module: 'shop', event: '稀有商店广告刷新', result: 'error',
            });
            if (unavailable) {
                state.refreshed = true;
                state.refreshedAt = getServerTimeSec() * 1000;
            }
        }
    }

    if (refreshed) {
        decision = decideRareShopTick(shop, automation, state, dateKey);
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
    RARE_SHOP_AUTOMATION_KEYS,
    GOLD_ITEM_ID,
    DIAMOND_ITEM_ID,
    emptyState,
    slotKey,
    normalizeState,
    isRareShopAutomationEnabled,
    rareShopConfigChanged,
    isCurrencyAllowed,
    decideRareShopTick,
    checkRareShopTick,
};
