import restaurantFurnitureLevelRows from '../../gameConfig/restaurant/RestaurantFurnitureLevel.json';
import restaurantFurnitureLevelNeedRows from '../../gameConfig/restaurant/RestaurantFurnitureLevelNeed.json';

const { stopOnGatewayYield } = require('./round');
const model = require('./model');
const FURNITURE_LEVEL_ROWS = restaurantFurnitureLevelRows as FurnitureLevelRow[];
const FURNITURE_LEVEL_NEED_ROWS = restaurantFurnitureLevelNeedRows as FurnitureLevelNeedRow[];

const GOURMET_COIN_ID = 1034;
const DEFAULT_COOLDOWN_MS = 30 * 60_000;
const DEFAULT_MAX_UPGRADES_PER_ROUND = 30;
const UPGRADABLE_TYPE_BY_CODE: Record<number, string> = {
    1: '桌椅',
    2: '灶台',
};
const UPGRADABLE_TYPE_SET = new Set<string>(Object.values(UPGRADABLE_TYPE_BY_CODE));

interface FurnitureLevelRow {
    furniture_type: string;
    level: number;
    score_gain?: number;
    buff_ids?: string;
}

interface FurnitureLevelNeedRow {
    furniture_type: string;
    level: number;
    count: number;
    cond: string;
    items_need: string;
}

export interface ParsedUpgradeNeed {
    furnitureType: string;
    targetLevel: number;
    count: number;
    requiredRestaurantLevel: number;
    costs: Array<{ itemId: number; amount: number }>;
    coinCost: number;
    coinOnly: boolean;
}

export interface TrackedFacilityInstance {
    instanceId: number;
    itemId: number;
    furnitureType: string;
    typeCode: number;
    level: number;
    placed: boolean;
}

export interface UpgradeCandidate {
    instanceId: number;
    itemId: number;
    furnitureType: string;
    typeCode: number;
    currentLevel: number;
    nextLevel: number;
    countIndex: number;
    requiredRestaurantLevel: number;
    coinCost: number;
}

interface UpgradeGateState {
    lastCheckedAt: number;
    lastRestLevel: number;
    lastCoinBalance: number;
    lastOutcome: 'maxed' | 'insufficient' | 'error' | 'upgraded';
    nextRequiredRestLevel: number;
    facilitySignature: string;
}

export interface AutoUpgradeDeps {
    operateRestaurant?: (action: string, payload?: any) => Promise<any>;
    now?: () => number;
    cooldownMs?: number;
    accountKey?: string;
}

function toSafeNonNegativeInt(value: unknown): number {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(n));
}

function safeCostAmount(item: any): number {
    const n = Math.abs(Number(item?.amount ?? item?.count ?? 0));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(n));
}

function parseUpgradeCondition(cond: unknown): { requiredRestaurantLevel: number } {
    const text = String(cond ?? '').trim();
    if (!text) return { requiredRestaurantLevel: 0 };
    const match = /^餐厅等级\s*[:：]\s*(\d+)$/.exec(text);
    if (!match) return { requiredRestaurantLevel: Number.MAX_SAFE_INTEGER };
    return { requiredRestaurantLevel: toSafeNonNegativeInt(match[1]) };
}

function parseItemsNeed(itemsNeed: unknown): Array<{ itemId: number; amount: number }> {
    const text = String(itemsNeed ?? '').trim();
    if (!text) return [];
    const result: Array<{ itemId: number; amount: number }> = [];
    for (const part of text.split(/[,;，；\s]+/)) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const match = /^(\d+)\s*[:：]\s*(\d+)$/.exec(trimmed);
        if (!match) return [];
        const itemId = toSafeNonNegativeInt(match[1]);
        const amount = toSafeNonNegativeInt(match[2]);
        if (itemId <= 0 || amount <= 0) return [];
        result.push({ itemId, amount });
    }
    return result;
}

const MAX_LEVEL_BY_TYPE = new Map<string, number>();
for (const row of Array.isArray(FURNITURE_LEVEL_ROWS) ? FURNITURE_LEVEL_ROWS : []) {
    const type = String(row?.furniture_type || '').trim();
    const lv = toSafeNonNegativeInt(row?.level);
    if (type && lv > (MAX_LEVEL_BY_TYPE.get(type) || 0)) {
        MAX_LEVEL_BY_TYPE.set(type, lv);
    }
}

const NEED_INDEX = new Map<string, ParsedUpgradeNeed>();
for (const row of Array.isArray(FURNITURE_LEVEL_NEED_ROWS) ? FURNITURE_LEVEL_NEED_ROWS : []) {
    const furnitureType = String(row?.furniture_type || '').trim();
    const targetLevel = toSafeNonNegativeInt(row?.level);
    const count = toSafeNonNegativeInt(row?.count);
    if (!furnitureType || targetLevel <= 1 || count <= 0) continue;
    const { requiredRestaurantLevel } = parseUpgradeCondition(row?.cond);
    const costs = parseItemsNeed(row?.items_need);
    const coinOnly = costs.length > 0 && costs.every(c => c.itemId === GOURMET_COIN_ID && c.amount > 0);
    const coinCost = coinOnly ? costs.reduce((sum, c) => sum + c.amount, 0) : 0;
    NEED_INDEX.set(`${furnitureType}:${targetLevel}:${count}`, {
        furnitureType,
        targetLevel,
        count,
        requiredRestaurantLevel,
        costs,
        coinCost,
        coinOnly,
    });
}

function getFurnitureMaxLevel(furnitureType: string): number {
    return MAX_LEVEL_BY_TYPE.get(furnitureType) || 1;
}

function getFurnitureUpgradeNeed(
    furnitureType: string,
    targetLevel: number,
    countIndex: number,
): ParsedUpgradeNeed | null {
    return NEED_INDEX.get(`${furnitureType}:${targetLevel}:${countIndex}`) || null;
}

function resolveUpgradableType(raw: any): { furnitureType: string; typeCode: number } | null {
    const explicitType = String(raw?.furnitureType ?? raw?.furniture_type ?? '').trim();
    if (UPGRADABLE_TYPE_SET.has(explicitType)) {
        return {
            furnitureType: explicitType,
            typeCode: explicitType === '桌椅' ? 1 : 2,
        };
    }
    const explicitCode = toSafeNonNegativeInt(raw?.furnitureTypeCode ?? raw?.typeCode ?? raw?.type_code);
    if (UPGRADABLE_TYPE_BY_CODE[explicitCode]) {
        return {
            furnitureType: UPGRADABLE_TYPE_BY_CODE[explicitCode],
            typeCode: explicitCode,
        };
    }
    const itemId = toSafeNonNegativeInt(raw?.furnitureCfgId ?? raw?.itemId ?? raw?.item_id);
    if (itemId > 0) {
        const info = model.furnitureInfo?.(itemId);
        const infoType = String(info?.type || '').trim();
        if (UPGRADABLE_TYPE_SET.has(infoType)) {
            return {
                furnitureType: infoType,
                typeCode: infoType === '桌椅' ? 1 : 2,
            };
        }
        const infoCode = toSafeNonNegativeInt(info?.typeCode);
        if (UPGRADABLE_TYPE_BY_CODE[infoCode]) {
            return {
                furnitureType: UPGRADABLE_TYPE_BY_CODE[infoCode],
                typeCode: infoCode,
            };
        }
    }
    return null;
}

function collectUpgradableInstances(snapshot: any): TrackedFacilityInstance[] {
    const byId = new Map<number, TrackedFacilityInstance>();
    const addEntry = (raw: any, placed: boolean) => {
        const instanceId = toSafeNonNegativeInt(raw?.instanceId ?? raw?.instance_id);
        if (instanceId <= 0) return;
        const resolved = resolveUpgradableType(raw);
        if (!resolved) return;
        const itemId = toSafeNonNegativeInt(raw?.furnitureCfgId ?? raw?.itemId ?? raw?.item_id);
        const level = Math.max(1, toSafeNonNegativeInt(raw?.level) || 1);
        const existing = byId.get(instanceId);
        if (existing) {
            existing.placed = existing.placed || placed;
            existing.level = Math.max(existing.level, level);
            return;
        }
        byId.set(instanceId, {
            instanceId,
            itemId,
            furnitureType: resolved.furnitureType,
            typeCode: resolved.typeCode,
            level,
            placed,
        });
    };

    const placements = Array.isArray(snapshot?.layout?.placements) ? snapshot.layout.placements : [];
    for (const p of placements) addEntry(p, true);

    // 若快照附带 build.owned（仓库中未摆放的同类已升级设施），计入数量以防 count 索引偏小，但不直接升级未摆放件。
    const owned = Array.isArray(snapshot?.build?.owned) ? snapshot.build.owned : [];
    for (const o of owned) addEntry(o, false);

    return Array.from(byId.values());
}

function buildFacilitySignature(instances: TrackedFacilityInstance[]): string {
    return instances
        .filter(inst => inst.placed)
        .map(inst => `${inst.instanceId}:${inst.typeCode}:${inst.level}`)
        .sort()
        .join(',');
}

function findNextFurnitureUpgrade(
    instances: TrackedFacilityInstance[],
    restLevel: number,
    availableCoins: number,
    coinLimit: number,
    blockedTypeLevels: Set<string> = new Set(),
): {
    candidate: UpgradeCandidate | null;
    hasLevelEligibleUnfunded: boolean;
    hasAnyUnderMax: boolean;
    minUnfundedCost: number;
    nextRequiredRestaurantLevel: number;
    hasPlacedUpgradable: boolean;
} {
    const maxSpend = coinLimit > 0 ? Math.min(availableCoins, coinLimit) : availableCoins;
    const eligible: UpgradeCandidate[] = [];
    let hasLevelEligibleUnfunded = false;
    let hasAnyUnderMax = false;
    let minUnfundedCost = Infinity;
    let minNextRequiredLevel = Infinity;
    const hasPlacedUpgradable = instances.some(inst => inst.placed);

    for (const inst of instances) {
        if (!inst.placed) continue;
        const maxLevel = getFurnitureMaxLevel(inst.furnitureType);
        if (inst.level >= maxLevel) continue;
        hasAnyUnderMax = true;

        const nextLevel = inst.level + 1;
        if (blockedTypeLevels.has(`${inst.furnitureType}:${nextLevel}`)) continue;

        let alreadyAtOrAbove = 0;
        for (const other of instances) {
            if (other.furnitureType === inst.furnitureType && other.level >= nextLevel) {
                alreadyAtOrAbove += 1;
            }
        }
        const countIndex = alreadyAtOrAbove + 1;
        const need = getFurnitureUpgradeNeed(inst.furnitureType, nextLevel, countIndex);
        if (!need || !need.coinOnly || need.coinCost <= 0) continue;
        if (restLevel < need.requiredRestaurantLevel) {
            if (need.requiredRestaurantLevel < Number.MAX_SAFE_INTEGER && need.requiredRestaurantLevel < minNextRequiredLevel) {
                minNextRequiredLevel = need.requiredRestaurantLevel;
            }
            continue;
        }

        if (need.coinCost > maxSpend) {
            hasLevelEligibleUnfunded = true;
            if (need.coinCost < minUnfundedCost) minUnfundedCost = need.coinCost;
            continue;
        }

        eligible.push({
            instanceId: inst.instanceId,
            itemId: inst.itemId,
            furnitureType: inst.furnitureType,
            typeCode: inst.typeCode,
            currentLevel: inst.level,
            nextLevel,
            countIndex,
            requiredRestaurantLevel: need.requiredRestaurantLevel,
            coinCost: need.coinCost,
        });
    }

    eligible.sort((a, b) => (
        a.nextLevel - b.nextLevel
        || a.coinCost - b.coinCost
        || a.instanceId - b.instanceId
    ));

    return {
        candidate: eligible[0] || null,
        hasLevelEligibleUnfunded,
        hasAnyUnderMax,
        minUnfundedCost: Number.isFinite(minUnfundedCost) ? minUnfundedCost : 0,
        nextRequiredRestaurantLevel: Number.isFinite(minNextRequiredLevel) ? minNextRequiredLevel : 0,
        hasPlacedUpgradable,
    };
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
    return toSafeNonNegativeInt(found?.realCount ?? found?.count ?? 0);
}

function shouldSkipByGate(
    gate: UpgradeGateState | undefined,
    restLevel: number,
    coinBalance: number,
    now: number,
    cooldownMs: number,
    facilitySignature = '',
): boolean {
    if (!gate) return false;
    if (facilitySignature && facilitySignature !== gate.facilitySignature) {
        return false;
    }
    if (gate.lastOutcome === 'maxed') {
        if (gate.nextRequiredRestLevel > 0) {
            return restLevel < gate.nextRequiredRestLevel;
        }
        return restLevel <= gate.lastRestLevel;
    }
    if (restLevel > gate.lastRestLevel) return false;
    if (gate.lastOutcome === 'insufficient' && coinBalance > gate.lastCoinBalance) return false;
    if (gate.lastOutcome === 'upgraded') return false;
    return now - gate.lastCheckedAt < cooldownMs;
}

function resetUpgradeGate(accountKey?: string): void {
    if (accountKey) gatesByAccount.delete(String(accountKey));
    else gatesByAccount.clear();
}

function formatUpgradeSummary(
    records: Array<{ furnitureType: string; fromLevel: number; toLevel: number; coinSpent: number }>,
): string {
    const grouped = new Map<string, { furnitureType: string; fromLevel: number; toLevel: number; count: number }>();
    let totalSpent = 0;
    for (const rec of records) {
        totalSpent += rec.coinSpent;
        const key = `${rec.furnitureType}:${rec.fromLevel}->${rec.toLevel}`;
        const prev = grouped.get(key);
        if (prev) prev.count += 1;
        else grouped.set(key, { furnitureType: rec.furnitureType, fromLevel: rec.fromLevel, toLevel: rec.toLevel, count: 1 });
    }
    const parts = Array.from(grouped.values()).map(g => (
        `${g.furnitureType} ×${g.count}（Lv.${g.fromLevel}→${g.toLevel}）`
    ));
    return `已升级${parts.join('、')}，共消耗美食金币 ×${totalSpent}`;
}

/**
 * 自动升级餐厅基础设施（仅限桌椅与灶台，Lv.1 → Lv.5）：
 * - 使用官方 RestaurantBuildService.UpgradeFurniture 协议；
 * - 严格按官方 RestaurantFurnitureLevel / RestaurantFurnitureLevelNeed 配置表校验餐厅等级与美食金币（1034）；
 * - 绝不调用 planAutoDecor 或 saveLayout，绝不购买或摆放任何装饰、皮肤、地毯、摆件、墙饰、招牌；
 * - 受 auto-budget 最低保留额、单次上限、每日预算与单轮动作上限保护；
 * - 单轮内循环升完所有满足等级且买得起的桌椅与灶台，具备防抖冷却门控。
 */
async function autoUpgradeFacilities(
    snapshot: any,
    auto: any,
    guard: any,
    deps: AutoUpgradeDeps = {},
): Promise<{ detail: string; changed: boolean; notify?: boolean }> {
    const operate = deps.operateRestaurant || require('./actions').operate;
    const now = (deps.now || Date.now)();
    const cooldownMs = Math.max(0, Number(deps.cooldownMs ?? DEFAULT_COOLDOWN_MS));
    const accountKey = resolveAccountKey(deps);

    const restLevel = Math.max(1, toSafeNonNegativeInt(snapshot?.info?.level) || 1);
    const coinBalance = resolveCoinBalance(snapshot);
    const coinLimit = toSafeNonNegativeInt(auto?.restaurant_coin_limit);
    const maxActions = Math.max(
        1,
        Math.min(DEFAULT_MAX_UPGRADES_PER_ROUND, toSafeNonNegativeInt(auto?.restaurant_max_actions) || DEFAULT_MAX_UPGRADES_PER_ROUND),
    );

    const instances = collectUpgradableInstances(snapshot);
    const initialSignature = buildFacilitySignature(instances);
    const prevGate = gatesByAccount.get(accountKey);
    if (shouldSkipByGate(prevGate, restLevel, coinBalance, now, cooldownMs, initialSignature)) {
        const skipReason = prevGate?.lastOutcome === 'insufficient'
            ? '美食金币暂无增长，冷却期内跳过桌椅与灶台升级检查'
            : prevGate?.lastOutcome === 'error'
                ? '上次设施升级失败，等待冷却或等级提升后重试'
                : prevGate?.lastOutcome === 'maxed' && prevGate.nextRequiredRestLevel > 0
                    ? `当前等级下可升级的桌椅与灶台均已达上限，待餐厅升至 Lv.${prevGate.nextRequiredRestLevel} 后再检查`
                    : '当前等级下可升级的桌椅与灶台均已达上限，跳过重复检查';
        return { detail: skipReason, changed: false, notify: false };
    }

    const saveGate = (
        outcome: UpgradeGateState['lastOutcome'],
        balanceAfter = coinBalance,
        nextRequiredRestLevel = 0,
        sig = buildFacilitySignature(instances),
    ) => {
        gatesByAccount.set(accountKey, {
            lastCheckedAt: now,
            lastRestLevel: restLevel,
            lastCoinBalance: Math.max(0, balanceAfter),
            lastOutcome: outcome,
            nextRequiredRestLevel: toSafeNonNegativeInt(nextRequiredRestLevel),
            facilitySignature: sig,
        });
    };

    const blockedTypeLevels = new Set<string>();
    const upgrades: Array<{ furnitureType: string; fromLevel: number; toLevel: number; coinSpent: number }> = [];
    let totalSpent = 0;
    let blockedByBudget = false;
    let hadServerError = false;
    let lastScan = {
        candidate: null as UpgradeCandidate | null,
        hasLevelEligibleUnfunded: false,
        hasAnyUnderMax: false,
        minUnfundedCost: 0,
        nextRequiredRestaurantLevel: 0,
        hasPlacedUpgradable: instances.some(inst => inst.placed),
    };

    for (let step = 0; step < maxActions; step++) {
        const rawAvailableCoins = typeof guard?.availableCoins === 'function'
            ? await guard.availableCoins()
            : Math.max(0, coinBalance - totalSpent);
        const availableCoins = toSafeNonNegativeInt(rawAvailableCoins);
        lastScan = findNextFurnitureUpgrade(instances, restLevel, availableCoins, coinLimit, blockedTypeLevels);
        const cand = lastScan.candidate;
        if (!cand) break;

        let reply: any;
        try {
            reply = await guard.perform({
                key: `upgrade_furniture:${cand.instanceId}:${cand.nextLevel}`,
                label: `升级${cand.furnitureType} #${cand.instanceId}（Lv.${cand.currentLevel}→${cand.nextLevel}）`,
                amount: cand.coinCost,
                currency: GOURMET_COIN_ID,
            }, () => operate('upgradeFurniture', { instanceId: cand.instanceId }));
        } catch (cause: any) {
            if (stopOnGatewayYield(cause) || cause?.outcomeUnknown) throw cause;
            hadServerError = true;
            blockedTypeLevels.add(`${cand.furnitureType}:${cand.nextLevel}`);
            continue;
        }

        if (!reply) {
            blockedByBudget = true;
            break;
        }

        const actualCosts = Array.isArray(reply?.costs) ? reply.costs : [];
        const actualCoinSpent = actualCosts.reduce((sum: number, item: any) => (
            Number(item?.itemId ?? item?.id) === GOURMET_COIN_ID ? sum + safeCostAmount(item) : sum
        ), 0) || cand.coinCost;
        const confirmedLevel = Math.max(
            cand.nextLevel,
            toSafeNonNegativeInt(reply?.furniture?.level) || cand.nextLevel,
        );

        const targetInst = instances.find(item => item.instanceId === cand.instanceId);
        if (targetInst) targetInst.level = confirmedLevel;

        totalSpent += actualCoinSpent;
        upgrades.push({
            furnitureType: cand.furnitureType,
            fromLevel: cand.currentLevel,
            toLevel: confirmedLevel,
            coinSpent: actualCoinSpent,
        });
    }

    if (upgrades.length > 0) {
        const remainingBalance = Math.max(0, coinBalance - totalSpent);
        const afterSignature = buildFacilitySignature(instances);
        const reachedStepCap = upgrades.length >= maxActions;
        let summarySuffix = '';
        if (reachedStepCap) {
            saveGate('upgraded', remainingBalance, 0, afterSignature);
        } else if (blockedByBudget || lastScan.hasLevelEligibleUnfunded) {
            saveGate('insufficient', remainingBalance, lastScan.nextRequiredRestaurantLevel, afterSignature);
        } else if (hadServerError) {
            saveGate('error', remainingBalance, lastScan.nextRequiredRestaurantLevel, afterSignature);
        } else {
            saveGate('maxed', remainingBalance, lastScan.nextRequiredRestaurantLevel, afterSignature);
            if (lastScan.nextRequiredRestaurantLevel > restLevel) {
                summarySuffix = `；当前 Lv.${restLevel} 可升设施已全部完成，暂不执行，待餐厅升至 Lv.${lastScan.nextRequiredRestaurantLevel} 后自动继续`;
            } else if (!lastScan.hasAnyUnderMax) {
                summarySuffix = '；在店桌椅与灶台均已满级（Lv.5），后续将暂停执行';
            }
        }
        return {
            detail: `${formatUpgradeSummary(upgrades)}${summarySuffix}`,
            changed: true,
        };
    }

    if (hadServerError) {
        saveGate('error', coinBalance, lastScan.nextRequiredRestaurantLevel, initialSignature);
        return { detail: '设施升级被服务端拒绝，等待冷却或等级提升后重试', changed: false };
    }
    if (blockedByBudget || lastScan.hasLevelEligibleUnfunded) {
        saveGate('insufficient', coinBalance, lastScan.nextRequiredRestaurantLevel, initialSignature);
        const needHint = lastScan.minUnfundedCost > 0 ? `（下一项需美食金币 ×${lastScan.minUnfundedCost}）` : '';
        return { detail: `可用美食金币不足或受预算保护${needHint}，暂不升级桌椅与灶台`, changed: false };
    }
    saveGate('maxed', coinBalance, lastScan.nextRequiredRestaurantLevel, initialSignature);
    const detail = lastScan.nextRequiredRestaurantLevel > restLevel
        ? `当前餐厅等级（Lv.${restLevel}）下桌椅与灶台均已升至可升最高级，已暂停自动升级，待餐厅升至 Lv.${lastScan.nextRequiredRestaurantLevel} 后自动重新检查并升级`
        : !lastScan.hasPlacedUpgradable
            ? '当前餐厅尚未摆放可升级的桌椅或灶台，暂不执行，待新增摆放后自动检查'
            : '当前在店桌椅与灶台均已升至满级（Lv.5），已停止自动升级，待新增设施后自动检查';
    return {
        detail,
        changed: false,
        notify: true,
    };
}

module.exports = {
    autoUpgradeFacilities,
    resetUpgradeGate,
    buildFacilitySignature,
    parseUpgradeCondition,
    parseItemsNeed,
    getFurnitureMaxLevel,
    getFurnitureUpgradeNeed,
    collectUpgradableInstances,
    findNextFurnitureUpgrade,
    DEFAULT_COOLDOWN_MS,
    GOURMET_COIN_ID,
};
