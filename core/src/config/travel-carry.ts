export {};

/**
 * 宠物旅行自动出发时携带的食物 / 玩具份数。
 *
 * 默认各 1 份，保持原有行为；食物份数 1~9（实际还受所选食物的 placeMax 限制），
 * 玩具份数 0~9（0 表示不带玩具），实际不能超过食物份数与背包库存。
 */
export const TRAVEL_CARRY_FOOD_DEFAULT = 1;
export const TRAVEL_CARRY_TOY_DEFAULT = 1;
export const TRAVEL_CARRY_FOOD_MIN = 1;
export const TRAVEL_CARRY_FOOD_MAX = 9;
export const TRAVEL_CARRY_TOY_MIN = 0;
export const TRAVEL_CARRY_TOY_MAX = 9;

function parseCarryCount(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? Math.floor(value) : null;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? Math.floor(parsed) : null;
    }
    return null;
}

export function normalizeTravelFoodCount(value: unknown, fallback: number = TRAVEL_CARRY_FOOD_DEFAULT): number {
    const parsed = parseCarryCount(value);
    const base = parsed === null ? fallback : parsed;
    return Math.max(TRAVEL_CARRY_FOOD_MIN, Math.min(TRAVEL_CARRY_FOOD_MAX, base));
}

export function normalizeTravelToyCount(value: unknown, fallback: number = TRAVEL_CARRY_TOY_DEFAULT): number {
    const parsed = parseCarryCount(value);
    const base = parsed === null ? fallback : parsed;
    return Math.max(TRAVEL_CARRY_TOY_MIN, Math.min(TRAVEL_CARRY_TOY_MAX, base));
}
