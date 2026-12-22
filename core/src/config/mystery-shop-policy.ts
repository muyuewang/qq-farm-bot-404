export {};

const MYSTERY_SHOP_BUY_TYPES = ['seed', 'fertilizer', 'golden_bug'] as const;
const MYSTERY_SHOP_SEED_TIERS = [2, 3, 4] as const;
const MYSTERY_SHOP_SEED_TIER_LABELS: Record<number, string> = {
    2: '稀有',
    3: '珍品',
    4: '天工',
};

const GOLD_ITEM_ID = 1001;
const COUPON_ITEM_ID = 1002;
const GOLD_BEAN_ITEM_ID = 1005;
const CURRENCY_ALLOW_KEYS: Record<number, string> = {
    [GOLD_ITEM_ID]: 'mystery_shop_allow_gold',
    [COUPON_ITEM_ID]: 'mystery_shop_allow_coupon',
    [GOLD_BEAN_ITEM_ID]: 'mystery_shop_allow_gold_bean',
};

const SEED_ITEM_TYPE = 5;
const FERTILIZER_ITEM_TYPE = 7;
const GOLDEN_BUG_ITEM_ID = 301101;

export type MysteryShopBuyType = typeof MYSTERY_SHOP_BUY_TYPES[number];
export type MysteryShopSeedTier = typeof MYSTERY_SHOP_SEED_TIERS[number];
type MysteryShopCategory = MysteryShopBuyType | 'unknown';
type MysteryShopSkipBuyReason = 'type_not_allowed' | 'seed_not_matched' | 'currency_not_allowed' | 'balance_unknown' | 'insufficient';

function normalizeMysteryShopBuyTypes(value: unknown): MysteryShopBuyType[] {
    if (!Array.isArray(value)) return [];
    const selected = new Set(value.map(entry => String(entry)));
    return MYSTERY_SHOP_BUY_TYPES.filter(type => selected.has(type));
}

function normalizeMysteryShopSeedTiers(value: unknown): MysteryShopSeedTier[] {
    if (!Array.isArray(value)) return [];
    const selected = new Set(value.map(entry => Number(entry)));
    return MYSTERY_SHOP_SEED_TIERS.filter(tier => selected.has(tier));
}

function normalizeMysteryShopSeedIds(value: unknown): number[] {
    if (!Array.isArray(value)) return [];
    const ids = value
        .map(entry => Number(entry))
        .filter(id => Number.isSafeInteger(id) && id > 0);
    return Array.from(new Set(ids)).sort((a, b) => a - b);
}

function isCurrencyAllowed(currencyId: number, automation: any = {}): boolean {
    const key = CURRENCY_ALLOW_KEYS[Number(currencyId) || 0];
    return !!key && automation[key] === true;
}

function canAffordOffer(price: any): { ok: boolean; reason?: 'balance_unknown' | 'insufficient' } {
    if (price?.balance === null || price?.balance === undefined) {
        return { ok: false, reason: 'balance_unknown' };
    }
    if (Number(price.balance) < Number(price.count)) {
        return { ok: false, reason: 'insufficient' };
    }
    return { ok: true };
}

function classifyMysteryReward(reward: any): {
    category: MysteryShopCategory;
    seedTier: MysteryShopSeedTier | null;
    seedTierLabel: string;
    rarity: number;
} {
    // 配置归一化也会加载本模块；游戏配置按需读取，避免初始化阶段形成循环依赖。
    const { getItemById } = require('./gameConfig');
    const id = Math.max(0, Number(reward?.id) || 0);
    const metadata = id > 0 ? getItemById(id) : null;
    const itemType = Math.max(0, Number(metadata?.type) || 0);
    const rarity = Math.max(0, Number(metadata?.rarity) || 0);

    let category: MysteryShopCategory = 'unknown';
    if (itemType === SEED_ITEM_TYPE) category = 'seed';
    else if (itemType === FERTILIZER_ITEM_TYPE) category = 'fertilizer';
    else if (id === GOLDEN_BUG_ITEM_ID) category = 'golden_bug';

    const seedTier = category === 'seed' && MYSTERY_SHOP_SEED_TIERS.includes(rarity as MysteryShopSeedTier)
        ? rarity as MysteryShopSeedTier
        : null;
    return {
        category,
        seedTier,
        seedTierLabel: seedTier ? MYSTERY_SHOP_SEED_TIER_LABELS[seedTier] : '',
        rarity,
    };
}

function evaluateMysteryOffer(offer: any, automation: any = {}): {
    eligible: boolean;
    skipBuyReason?: MysteryShopSkipBuyReason;
    category: MysteryShopCategory;
    seedTier: MysteryShopSeedTier | null;
} {
    const classification = classifyMysteryReward(offer?.reward);
    const selectedTypes = automation?.mystery_shop_buy_types === undefined
        ? [...MYSTERY_SHOP_BUY_TYPES]
        : normalizeMysteryShopBuyTypes(automation.mystery_shop_buy_types);
    if (!selectedTypes.includes(classification.category as MysteryShopBuyType)) {
        return { eligible: false, skipBuyReason: 'type_not_allowed', ...classification };
    }

    if (classification.category === 'seed') {
        const selectedTiers = automation?.mystery_shop_seed_tiers === undefined
            ? [...MYSTERY_SHOP_SEED_TIERS]
            : normalizeMysteryShopSeedTiers(automation.mystery_shop_seed_tiers);
        const selectedIds = normalizeMysteryShopSeedIds(automation?.mystery_shop_seed_ids);
        const tierMatched = classification.seedTier !== null && selectedTiers.includes(classification.seedTier);
        const idMatched = selectedIds.includes(Math.max(0, Number(offer?.reward?.id) || 0));
        if (!tierMatched && !idMatched) {
            return { eligible: false, skipBuyReason: 'seed_not_matched', ...classification };
        }
    }

    if (!isCurrencyAllowed(offer?.price?.id, automation)) {
        return { eligible: false, skipBuyReason: 'currency_not_allowed', ...classification };
    }
    const afford = canAffordOffer(offer?.price);
    if (!afford.ok) {
        return { eligible: false, skipBuyReason: afford.reason, ...classification };
    }
    return { eligible: true, ...classification };
}

module.exports = {
    MYSTERY_SHOP_BUY_TYPES,
    MYSTERY_SHOP_SEED_TIERS,
    MYSTERY_SHOP_SEED_TIER_LABELS,
    GOLD_ITEM_ID,
    COUPON_ITEM_ID,
    GOLD_BEAN_ITEM_ID,
    GOLDEN_BUG_ITEM_ID,
    CURRENCY_ALLOW_KEYS,
    normalizeMysteryShopBuyTypes,
    normalizeMysteryShopSeedTiers,
    normalizeMysteryShopSeedIds,
    isCurrencyAllowed,
    canAffordOffer,
    classifyMysteryReward,
    evaluateMysteryOffer,
};
