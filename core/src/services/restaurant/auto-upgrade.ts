export {};

const { stopOnGatewayYield } = require('./round');

const GOURMET_COIN_ID = 1034;
const DIAMOND_ID = 1004;
const DEFAULT_COOLDOWN_MS = 30 * 60_000;
const EXCLUDED_ITEM_TTL_MS = 60 * 60_000;

interface UpgradeGateState {
    lastCheckedAt: number;
    lastRestLevel: number;
    lastDecorLevel: number;
    lastCoinBalance: number;
    lastOutcome: 'maxed' | 'insufficient' | 'error' | 'upgraded';
    excludedItemIds: number[];
    excludedAt: number;
}

export interface AutoUpgradeDeps {
    operateRestaurant?: (action: string, payload?: any) => Promise<any>;
    now?: () => number;
    cooldownMs?: number;
    accountKey?: string;
}

const gatesByAccount = new Map<string, UpgradeGateState>();

function resolveAccountKey(deps?: AutoUpgradeDeps): string {
    if (deps?.accountKey) return String(deps.accountKey);
    try {
        const gid = String(require('../../utils/network').getUserState?.()?.gid || '').trim();
        if (gid) return gid;
    } catch { /* fallback to env */ }
    return String(process.env.FARM_ACCOUNT_ID || 'default');
}

function resolveCoinBalance(snapshot: any): number {
    const items = snapshot?.bag?.allItems || snapshot?.bag?.virtualItems || [];
    const found = items.find((item: any) => Number(item?.itemId ?? item?.id) === GOURMET_COIN_ID);
    const count = Number(found?.realCount ?? found?.count ?? 0);
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

function summarizePurchasedItems(plan: any): string {
    const items = Array.isArray(plan?.purchasedItems) ? plan.purchasedItems : [];
    if (items.length > 0) {
        const parts = items.slice(0, 6).map((item: any) => {
            const count = Math.max(1, Number(item?.count || 1));
            const name = String(item?.name || `设施 ${item?.itemId || ''}`).trim();
            return count > 1 ? `${name} ×${count}` : name;
        });
        const totalCount = items.reduce((sum: number, item: any) => sum + Math.max(1, Number(item?.count || 1)), 0);
        const suffix = items.length > 6 ? ` 等共 ${totalCount} 项` : '';
        return `${parts.join('、')}${suffix}`;
    }
    const added = Array.isArray(plan?.layoutChange?.added) ? plan.layoutChange.added.length : 0;
    const updated = Array.isArray(plan?.layoutChange?.updated) ? plan.layoutChange.updated.length : 0;
    const total = added + updated;
    return total > 0 ? `调整/摆放已有设施 ${total} 件` : '设施布局优化';
}

function classifyZeroUpgradeReason(plan: any, effectiveBudget: number): 'maxed' | 'insufficient' {
    const reason = String(plan?.diagnostics?.zeroPurchaseReason || '');
    if (effectiveBudget <= 0 || /预算|余额|低于最便宜/.test(reason)) return 'insufficient';
    return 'maxed';
}

function shouldSkipByGate(
    gate: UpgradeGateState | undefined,
    restLevel: number,
    decorLevel: number,
    coinBalance: number,
    now: number,
    cooldownMs: number,
): boolean {
    if (!gate) return false;
    if (restLevel > gate.lastRestLevel || decorLevel > gate.lastDecorLevel) return false;
    if (gate.lastOutcome === 'insufficient' && coinBalance > gate.lastCoinBalance) return false;
    if (gate.lastOutcome === 'upgraded') return false;
    return now - gate.lastCheckedAt < cooldownMs;
}

function activeExcludedItemIds(gate: UpgradeGateState | undefined, restLevel: number, decorLevel: number, now: number): number[] {
    if (!gate || !gate.excludedItemIds.length) return [];
    if (restLevel > gate.lastRestLevel || decorLevel > gate.lastDecorLevel) return [];
    if (now - gate.excludedAt >= EXCLUDED_ITEM_TTL_MS) return [];
    return [...gate.excludedItemIds];
}

function resetUpgradeGate(accountKey?: string): void {
    if (accountKey) gatesByAccount.delete(String(accountKey));
    else gatesByAccount.clear();
}

/**
 * 自动升级餐厅设施（桌椅、灶台、出餐台、学艺台及皮肤/装饰）：
 * - 严格只花美食金币（1034），绝不花钻石（1004）或其他货币；
 * - 受 auto-budget 的最低保留额、每日预算与单次上限保护；
 * - 复用 planAutoDecor(strategy='upgradeAll') + saveLayout 的服务端预览、涉钻排除与零降分底线；
 * - 具备状态变更与冷却防抖，无升级项时静默跳过。
 */
async function autoUpgradeFacilities(
    snapshot: any,
    auto: any,
    guard: any,
    deps: AutoUpgradeDeps = {},
): Promise<{ detail: string; changed: boolean }> {
    const operate = deps.operateRestaurant || require('./actions').operate;
    const now = (deps.now || Date.now)();
    const cooldownMs = Math.max(0, Number(deps.cooldownMs ?? DEFAULT_COOLDOWN_MS));
    const accountKey = resolveAccountKey(deps);

    const restLevel = Math.max(1, Number(snapshot?.info?.level || 1));
    const decorLevel = Math.max(1, Number(snapshot?.decor?.level || 1));
    const coinBalance = resolveCoinBalance(snapshot);
    const availableCoins = Math.max(0, Math.floor(Number(guard?.availableCoins?.() ?? 0)));
    const coinLimit = Math.max(0, Math.floor(Number(auto?.restaurant_coin_limit || 0)));
    const effectiveBudget = coinLimit > 0 ? Math.min(availableCoins, coinLimit) : availableCoins;

    const prevGate = gatesByAccount.get(accountKey);
    if (shouldSkipByGate(prevGate, restLevel, decorLevel, coinBalance, now, cooldownMs)) {
        const skipReason = prevGate?.lastOutcome === 'insufficient'
            ? '美食金币暂无增长，冷却期内跳过设施升级检查'
            : prevGate?.lastOutcome === 'error'
                ? '上次设施升级失败，等待冷却或等级提升后重试'
                : '当前等级下可升级设施已满，跳过重复检查';
        return { detail: skipReason, changed: false };
    }

    const excludedItemIds = activeExcludedItemIds(prevGate, restLevel, decorLevel, now);
    const saveGate = (outcome: UpgradeGateState['lastOutcome'], extraExcluded: number[] = []) => {
        const mergedExcluded = extraExcluded.length
            ? [...new Set([...excludedItemIds, ...extraExcluded])]
            : excludedItemIds;
        gatesByAccount.set(accountKey, {
            lastCheckedAt: now,
            lastRestLevel: restLevel,
            lastDecorLevel: decorLevel,
            lastCoinBalance: coinBalance,
            lastOutcome: outcome,
            excludedItemIds: mergedExcluded,
            excludedAt: extraExcluded.length ? now : (prevGate?.excludedAt || now),
        });
    };

    let planReply: any;
    try {
        planReply = await operate('planAutoDecor', {
            strategy: 'upgradeAll',
            budget: effectiveBudget,
            allowDiamond: false,
            onlyOwned: effectiveBudget <= 0,
            ...(excludedItemIds.length ? { excludeItemIds: excludedItemIds } : {}),
        });
    } catch (cause: any) {
        if (stopOnGatewayYield(cause) || cause?.outcomeUnknown) throw cause;
        saveGate('error');
        throw cause;
    }

    const plan = planReply?.autoDecorPlan;
    const preview = planReply?.layoutPreview || plan?.serverPreview;
    if (!plan || Number(plan.changedCount || 0) <= 0) {
        const outcome = classifyZeroUpgradeReason(plan, effectiveBudget);
        saveGate(outcome);
        const reason = String(plan?.diagnostics?.zeroPurchaseReason || '').trim();
        return {
            detail: reason || (outcome === 'insufficient' ? '可用美食金币不足，暂不升级设施' : '当前已解锁设施均已升满，无需升级'),
            changed: false,
        };
    }

    const previewCosts = Array.isArray(preview?.costs) ? preview.costs : [];
    const diamondCost = previewCosts.reduce((sum: number, item: any) => (
        Number(item?.itemId ?? item?.id) === DIAMOND_ID ? sum + Math.abs(Number(item?.amount ?? item?.count ?? 0)) : sum
    ), 0);
    if (diamondCost > 0) {
        const purchasedIds = (Array.isArray(plan.purchasedItems) ? plan.purchasedItems : [])
            .map((x: any) => Number(x?.itemId || 0))
            .filter((id: number) => id > 0);
        saveGate('error', purchasedIds);
        return { detail: `预览方案包含钻石消耗 ×${diamondCost}，已严格拦截并跳过`, changed: false };
    }

    const nonCoinCost = previewCosts.find((item: any) => {
        const id = Number(item?.itemId ?? item?.id);
        const amount = Math.abs(Number(item?.amount ?? item?.count ?? 0));
        return id > 0 && id !== GOURMET_COIN_ID && amount > 0;
    });
    if (nonCoinCost) {
        saveGate('error');
        return { detail: `预览方案包含非美食金币消耗（${nonCoinCost.name || nonCoinCost.itemId}），已跳过`, changed: false };
    }

    const coinCost = previewCosts.reduce((sum: number, item: any) => (
        Number(item?.itemId ?? item?.id) === GOURMET_COIN_ID ? sum + Math.abs(Number(item?.amount ?? item?.count ?? 0)) : sum
    ), 0);
    if (coinCost > effectiveBudget || coinCost > availableCoins) {
        saveGate('insufficient');
        return { detail: `预计消耗美食金币 ×${coinCost} 超出可用额度（${effectiveBudget}），暂不升级`, changed: false };
    }

    const savePayload = {
        ...plan.layoutChange,
        allowDiamond: false,
        expectedCosts: previewCosts,
    };

    try {
        let saveReply: any;
        if (coinCost > 0) {
            saveReply = await guard.perform({
                key: 'auto_upgrade_facilities',
                label: '自动升级餐厅设施',
                amount: coinCost,
                currency: GOURMET_COIN_ID,
            }, () => operate('saveLayout', savePayload));
            if (!saveReply) {
                saveGate('insufficient');
                return { detail: '受美食金币预算、单次上限或最低保留额保护，暂不升级设施', changed: false };
            }
        } else {
            saveReply = await operate('saveLayout', savePayload);
        }

        const actualCosts = Array.isArray(saveReply?.costs) ? saveReply.costs : previewCosts;
        const actualCoinSpent = actualCosts.reduce((sum: number, item: any) => (
            Number(item?.itemId ?? item?.id) === GOURMET_COIN_ID ? sum + Math.abs(Number(item?.amount ?? item?.count ?? 0)) : sum
        ), 0);

        const oldScore = Number(preview?.decorChange?.oldScore ?? plan.currentScore ?? 0);
        const newScore = Number(preview?.decorChange?.newScore ?? plan.plannedScore ?? oldScore);
        const oldLevel = Number(preview?.decorChange?.oldDecorLevel ?? plan.currentLevel ?? decorLevel);
        const newLevel = Number(preview?.decorChange?.newDecorLevel ?? plan.plannedLevel ?? oldLevel);

        gatesByAccount.set(accountKey, {
            lastCheckedAt: now,
            lastRestLevel: restLevel,
            lastDecorLevel: Math.max(decorLevel, newLevel),
            lastCoinBalance: Math.max(0, coinBalance - actualCoinSpent),
            lastOutcome: 'upgraded',
            excludedItemIds: [],
            excludedAt: 0,
        });

        const itemSummary = summarizePurchasedItems(plan);
        const costPart = actualCoinSpent > 0 ? `，消耗美食金币 ×${actualCoinSpent}` : '，0 花费';
        const scorePart = newScore !== oldScore || newLevel !== oldLevel
            ? `，装修评分 ${oldScore} → ${newScore}${newLevel !== oldLevel ? `（Lv.${oldLevel} → Lv.${newLevel}）` : `（Lv.${newLevel}）`}`
            : '';
        return {
            detail: `已自动升级设施：${itemSummary}${costPart}${scorePart}`,
            changed: true,
        };
    } catch (cause: any) {
        if (stopOnGatewayYield(cause) || cause?.outcomeUnknown) throw cause;
        const failedIds = (Array.isArray(plan.purchasedItems) ? plan.purchasedItems : [])
            .map((x: any) => Number(x?.itemId || 0))
            .filter((id: number) => id > 0);
        saveGate('error', failedIds);
        throw cause;
    }
}

module.exports = {
    autoUpgradeFacilities,
    resetUpgradeGate,
    DEFAULT_COOLDOWN_MS,
};
