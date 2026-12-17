export {};

// 官方客户端只按 giant.unlocked + giant.tier 显示巨大图鉴档位；tier_reached_mask 目前仅由协议层透传。
export const GIANT_SUPER_TIER = 4;

function normalizeGiantBookState(giant: any): { unlocked: boolean; tier: number; complete: boolean } {
    const unlocked = giant?.unlocked === true;
    const tier = unlocked ? Math.max(0, Number(giant?.tier) || 0) : 0;
    return { unlocked, tier, complete: unlocked && tier === GIANT_SUPER_TIER };
}

function isGiantSuperComplete(giant: any): boolean {
    return normalizeGiantBookState(giant).complete;
}

/** 牧场自动补栏实际只剩 level / preferred 两种可执行回退，背包优先和巨大图鉴都比较自己的回退字段。 */
function resolveRanchAnimalStrategy(settings: any): 'level' | 'preferred' {
    if (settings?.ranch_strategy === 'bag_priority') {
        return settings.ranch_bag_fallback === 'preferred' ? 'preferred' : 'level';
    }
    if (settings?.ranch_strategy === 'giant_book') {
        return settings.ranch_giant_book_fallback === 'preferred' ? 'preferred' : 'level';
    }
    return settings?.ranch_strategy === 'preferred' ? 'preferred' : 'level';
}

function eligibleAnimalGood(good: any, kind: number): boolean {
    if (!good?.available || !good.animal?.enable_flag || good.animal.husbandry_type !== (kind === 1 ? '窝' : '棚')) return false;
    if (Number(good.price?.id) !== 1007) return false;
    try {
        return BigInt(good.price?.count ?? 0) > 0n;
    } catch {
        return false;
    }
}

/**
 * 为指定栏舍类型挑选下一只待点亮的巨大图鉴动物。
 * 官方巨大图鉴页签把动物按 Illustrated.json.sort 展示，策略也沿用该顺序；
 * 已经达成巨无霸的条目不参与候选，仅返回当前商店确实可购买的金券幼崽。
 */
function selectGiantBookTarget(entries: any[], goods: any[], kind: number): { good: any; entry: any } | null {
    const pending = (Array.isArray(entries) ? entries : [])
        .filter((entry: any) => entry && entry.complete !== true)
        .slice()
        .sort((a: any, b: any) => Number(a.sort ?? a.fruitId ?? 0) - Number(b.sort ?? b.fruitId ?? 0)
            || Number(a.fruitId ?? 0) - Number(b.fruitId ?? 0) || Number(a.animalId ?? 0) - Number(b.animalId ?? 0));
    if (!pending.length) return null;
    const available = (Array.isArray(goods) ? goods : []).filter((good: any) => eligibleAnimalGood(good, kind));
    for (const entry of pending) {
        const good = available.find((row: any) => Number(row.animal?.id) === Number(entry.animalId));
        if (good) return { good, entry };
    }
    return null;
}

module.exports = { GIANT_SUPER_TIER, normalizeGiantBookState, isGiantSuperComplete, resolveRanchAnimalStrategy, eligibleAnimalGood, selectGiantBookTarget };
