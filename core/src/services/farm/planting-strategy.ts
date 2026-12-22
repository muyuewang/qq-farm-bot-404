const { normalizeFertilizerLandTypes, ALL_FERTILIZER_LAND_TYPES } = require('./land-analysis');
const { toNum } = require('../../utils/utils');
export {};

function getPlantingStrategyLabel(strategy: string): string {
    return PLANTING_STRATEGY_LABELS[strategy] || strategy;
}

const PLANTING_STRATEGY_LABELS: Record<string, string> = {
    preferred: '优先种植种子',
    level: '最高等级作物',
    max_exp: '最大经验时',
    max_fert_exp: '最大普通肥经验/时',
    max_profit: '最大净利润/时',
    max_fert_profit: '最大普通肥净利润/时',
    bag_priority: '背包种子优先',
    bag_smart: '背包智能比较（活动>经验>金币）',
};

function sortBagSeedsForPlanting(bagSeeds: any[], priorityList: any[] | undefined | null): any[] {
    const indexMap = new Map<number, number>();
    const priority: any[] = Array.isArray(priorityList) ? priorityList : [];
    priority.forEach((seedId: any, index: number) => {
        const id = Number(seedId);
        if (id > 0) indexMap.set(id, index);
    });

    return [...(Array.isArray(bagSeeds) ? bagSeeds : [])].sort((a: any, b: any) => {
        const aIndex = indexMap.has(a.seedId) ? indexMap.get(a.seedId)! : Number.MAX_SAFE_INTEGER;
        const bIndex = indexMap.has(b.seedId) ? indexMap.get(b.seedId)! : Number.MAX_SAFE_INTEGER;
        if (aIndex !== bIndex) return aIndex - bIndex;

        const aLevel = Number(a.requiredLevel || 0);
        const bLevel = Number(b.requiredLevel || 0);
        if (aLevel !== bLevel) return bLevel - aLevel;

        return Number(a.seedId || 0) - Number(b.seedId || 0);
    });
}

function resolveSeedLandTypes(bagSeedLandTypes: any, seedId: any): string[] | null {
    const raw = bagSeedLandTypes && bagSeedLandTypes[String(toNum(seedId))];
    if (!Array.isArray(raw)) return null;
    const types: string[] = normalizeFertilizerLandTypes(raw);
    if (types.length === 0 || types.length === ALL_FERTILIZER_LAND_TYPES.length) return null;
    return types;
}

module.exports = { getPlantingStrategyLabel, sortBagSeedsForPlanting, resolveSeedLandTypes };
