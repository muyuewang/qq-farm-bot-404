export function normalizeOption(key: string, value: unknown, current: any): any {
    const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    const integer = (min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max ? n : current;
    switch (key) {
    case 'restaurant_interval_minutes': return integer(1, 60);
    case 'restaurant_restock_threshold': return integer(0, 100);
    case 'restaurant_restock_count': return integer(0, 9999);
    case 'restaurant_auto_buy_takeout_count':
    case 'restaurant_auto_buy_takeout_voucher_count':
    case 'restaurant_auto_buy_takeout_diamond_count':
    case 'restaurant_auto_buy_takeout_limited_diamond_count':
        return integer(1, 20);
    case 'restaurant_daily_coin_limit':
    case 'restaurant_hire_limit':
    case 'restaurant_study_limit':
    case 'restaurant_coin_reserve':
    case 'restaurant_decor_budget':
        return integer(0, 1_000_000_000);
    case 'restaurant_hire_hours':
        return [6, 12, 24].includes(n) ? n : current;
    case 'restaurant_hire_roles':
        return Array.isArray(value) ? [...new Set(value.filter(role => [1, 2, 3].includes(role)))] : current;
    case 'restaurant_friend_gids':
    case 'restaurant_friend_blacklist':
    case 'restaurant_decor_gift_gids':
        return Array.isArray(value) && value.length <= 100 && value.every(id =>
            typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n)
            ? [...new Set(value)] : current;
    case 'restaurant_quiet_start':
    case 'restaurant_quiet_end':
        return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : current;
    case 'restaurant_dish_strategy':
        return ['level', 'exp', 'profit', 'preferred'].includes(value as string) ? value : current;
    case 'restaurant_fallback_strategy':
        return ['level', 'exp', 'profit', 'none'].includes(value as string) ? value : current;
    case 'restaurant_main_dish':
    case 'restaurant_side_dish': {
        if (n === 0) return 0;
        const kind = key === 'restaurant_main_dish' ? 'main' : 'side';
        return require('../services/restaurant/catalog').dishes[n]?.type === kind ? n : current;
    }
    default: return typeof value === 'boolean' ? value : current;
    }
}
