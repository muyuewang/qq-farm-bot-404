import { animalMap, cubMap } from './ranch-animals';

/**
 * 罐头使用时机。四种取值分别表示：
 * - any：只要动物能喂就喂
 * - longest：只喂当前阶段时长最长的动物，桶内时长能换到最多进度
 * - to_production：只喂成长期（stage 2），把动物推进到生产期
 * - near_harvest：只喂成熟期且距收获不足 10 分钟的动物，避免罐头时长被收获重置浪费
 */
export const RANCH_FEED_STAGES = ['any', 'longest', 'to_production', 'near_harvest'] as const;
export type RanchFeedStage = typeof RANCH_FEED_STAGES[number];
export const RANCH_NEAR_HARVEST_MS = 10 * 60_000;

export const RANCH_STRATEGIES = ['level', 'preferred', 'bag_priority', 'giant_book'] as const;
export type RanchStrategy = typeof RANCH_STRATEGIES[number];
export const RANCH_FALLBACK_STRATEGIES = ['level', 'preferred'] as const;
export type RanchFallbackStrategy = typeof RANCH_FALLBACK_STRATEGIES[number];

/** 动物培育所自动化方案：补全极曜图鉴 / 固定培育一种动物。 */
export const RANCH_LAB_PLANS = ['illustrated', 'fixed'] as const;
export type RanchLabPlan = typeof RANCH_LAB_PLANS[number];
/** 图鉴极曜成色档位。 */
export const RANCH_LAB_MAX_TIER = 5;
/** 每周点券培育次数上限（服务端点券次数上限为 3）。 */
export const RANCH_LAB_COUPON_LIMIT_MAX = 3;

/**
 * 默认只开「不改账号状态」的领取类动作（任务/分享/每日福利）；
 * 自动购买、出售、好友互动等会真实改动账号或好友状态的动作一律默认关闭。
 * 上游把这里全部改成 true，但本项目坚持保守默认：详见
 * core/tests/ranch-automation.test.js 的「默认只开任务与分享」用例。
 */
export const RANCH_AUTOMATION_DEFAULTS = {
    // 牧场模块总开关只负责暂停/恢复全部牧场自动动作，不修改任何分组或子项开关。
    ranch_enabled: true,
    // 自家牧场 / 每日奖励 / 好友牧场都是独立总开关：只负责门控组内动作，
    // 不随单个子动作的开关变化，也不会在关闭时清空子动作配置。
    // 自家牧场默认关闭；旧配置里已有自家动作开启时由迁移函数补齐为开启。
    ranch_own_enabled: false,
    ranch_harvest: false,
    ranch_produce: false,
    ranch_buy: false,
    // 21 级一级棚的激活是免费操作，但仍会改动账号状态，按保守默认关闭。
    ranch_activate_shed: false,
    // ranch_upgrade 是旧总开关，只用于兼容旧配置，运行时不再直接读它。
    ranch_upgrade: false,
    // 窝棚(6/7)与牧草机(8)分开升级：牧草机只涨牧草容量，代价和目标都与栏舍不同，默认全部关闭。
    ranch_upgrade_housing: false,
    ranch_upgrade_grass_machine: false,
    ranch_sell: false,
    // 仓鼠集市兑换有机化肥：便便优先 4 小时、其次 1 小时；松果优先 8 小时、4 小时、1 小时。
    // 两种货币拆成独立开关（上游 #162），会消耗背包物品，默认全部关闭。
    // ranch_market_organic 是旧总开关，只用于兼容旧配置，运行时不再直接读它。
    ranch_market_organic: false,
    ranch_market_organic_poop: false,
    ranch_market_organic_pinecone: false,
    // 只买「正在打折」的松果换化肥（折后价低于原价且在有效期内）；原价、便便、金券一律不买。
    // 与 ranch_market_organic_pinecone（原价也买）互不替代，想只买折扣就只开这一项；默认关闭。
    ranch_market_discount_pinecone: false,
    ranch_grass: false,
    ranch_grass_buy: false,
    ranch_grass_threshold_percent: 20,
    ranch_fill_cans: false,
    ranch_feed_normal: false,
    // 普通罐头默认只在最长生长阶段使用，桶内时长等价换取更多进度。
    ranch_feed_normal_stage: 'longest' as RanchFeedStage,
    ranch_feed_organic: false,
    // 有机罐头默认留到快收获时再用：成熟期离收获不足 10 分钟才投，长度不会被收获重置。
    ranch_feed_organic_stage: 'near_harvest' as RanchFeedStage,
    ranch_clean: false,
    // 培育会消耗松果/点券，自动放置会调整闪耀动物装扮位，均改动账号状态，保守默认关闭。
    ranch_lab_auto: false,
    // 默认只用松果培育次数；打开后才允许使用点券次数，并受每周点券次数上限约束。
    ranch_lab_allow_coupon: false,
    ranch_lab_coupon_limit: 3,
    ranch_lab_plan: 'illustrated' as RanchLabPlan,
    // 补图鉴模式参与培育的闪耀动物；空数组表示全部可培育动物。
    ranch_lab_animals: [] as number[],
    // 固定培育模式选择的闪耀动物；0 表示尚未选择。
    ranch_lab_animal: 0,
    // 自动放养背包里的闪耀幼崽到空栏位，不替换已有动物，默认关闭。
    ranch_shine_stock: false,
    ranch_decor_place: false,
    // 领取闪耀动物掉落礼包只收下已掉落的奖励，默认开启。
    ranch_decor_gift: true,
    // 每日自动打开背包里的闪耀礼包（300001）：当天开过就不再翻背包，跨日再开。
    ranch_open_shiny_gift: true,
    // 好友牧场是独立总开关：只负责门控下面五个好友动作，不随单个动作的开关变化。
    // 默认关闭；旧配置里已有好友动作开启时由迁移函数补齐为开启。
    ranch_friend_enabled: false,
    ranch_stroke: false,
    ranch_friend_steal: false,
    // 帮忙生产会改动好友动物的生产状态，按保守默认关闭，与其余好友互动一致。
    ranch_friend_produce: false,
    ranch_friend_clean: false,
    ranch_friend_mosquito: false,
    // 每日奖励默认开启领取类动作，总开关同步默认开启，保持升级前后行为一致。
    ranch_reward_enabled: true,
    ranch_task: true,
    // 成熟动物腾栏后顺带核对图鉴奖励；只领已达标奖励，不改账号其他状态，默认开启。
    ranch_illustrated: true,
    ranch_share: true,
    ranch_daily_benefit: true,
    ranch_check_minutes: 5,
    ranch_strategy: 'level' as RanchStrategy,
    ranch_bag_fallback: 'level' as RanchFallbackStrategy,
    // 自动点亮巨大图鉴没有当前可购买目标时使用的回退策略，不复用“背包缺货”回退字段。
    ranch_giant_book_fallback: 'level' as RanchFallbackStrategy,
    ranch_coop_animal: 0,
    ranch_shed_animal: 0,
    // 背包幼崽的放养优先顺序：空数组表示不干预，按等级从高到低放养。
    ranch_coop_cub_priority: [] as number[],
    ranch_shed_cub_priority: [] as number[],
};

export type RanchAutomationConfig = typeof RANCH_AUTOMATION_DEFAULTS;
export const RANCH_SWITCH_KEYS = Object.keys(RANCH_AUTOMATION_DEFAULTS).filter(key => typeof RANCH_AUTOMATION_DEFAULTS[key as keyof RanchAutomationConfig] === 'boolean');
export const RANCH_ANIMAL_OPTIONS = [...animalMap.values()].filter(animal => animal.enable_flag).map(animal => ({ value: animal.id, label: animal.name, kind: animal.husbandry_type, shine: Number(animal.shine_item_id) > 0 }));
/** 动物培育所只能培育配置中带 shine_item_id 的闪耀动物。 */
export const RANCH_LAB_ANIMAL_OPTIONS = RANCH_ANIMAL_OPTIONS.filter(animal => animal.shine).map(animal => ({ value: animal.value, label: animal.label }));

/** 受「自家牧场」总开关门控的动作。 */
export const RANCH_OWN_ACTION_KEYS = [
    'ranch_harvest',
    'ranch_produce',
    'ranch_buy',
    'ranch_activate_shed',
    'ranch_upgrade_housing',
    'ranch_upgrade_grass_machine',
    'ranch_sell',
    'ranch_market_organic_poop',
    'ranch_market_organic_pinecone',
    'ranch_market_discount_pinecone',
    'ranch_grass',
    'ranch_grass_buy',
    'ranch_fill_cans',
    'ranch_feed_normal',
    'ranch_feed_organic',
    'ranch_clean',
    'ranch_lab_auto',
    'ranch_shine_stock',
    'ranch_decor_place',
    'ranch_decor_gift',
    'ranch_open_shiny_gift',
] as const;

/** 受「每日奖励」总开关门控的动作。 */
export const RANCH_REWARD_ACTION_KEYS = [
    'ranch_task',
    'ranch_illustrated',
    'ranch_share',
    'ranch_daily_benefit',
] as const;

/** 受「好友牧场」总开关门控的五个动作，顺序与后端 FRIEND_CONTROLS 一致。 */
export const RANCH_FRIEND_ACTION_KEYS = [
    'ranch_stroke',
    'ranch_friend_steal',
    'ranch_friend_produce',
    'ranch_friend_clean',
    'ranch_friend_mosquito',
] as const;

export const RANCH_GROUP_MASTER_KEYS = {
    own: 'ranch_own_enabled',
    friend: 'ranch_friend_enabled',
    reward: 'ranch_reward_enabled',
} as const;

/** 设施升级按 module_type 拆成窝棚(6/7)与牧草机(8)两个开关。 */
export const RANCH_UPGRADE_SWITCH_BY_MODULE_TYPE = {
    6: 'ranch_upgrade_housing',
    7: 'ranch_upgrade_housing',
    8: 'ranch_upgrade_grass_machine',
} as const;
export const RANCH_UPGRADE_SWITCH_KEYS = [...new Set(Object.values(RANCH_UPGRADE_SWITCH_BY_MODULE_TYPE))];

/**
 * 旧配置只有 ranch_upgrade 总开关：只填充缺失的新字段，已明确设置的独立开关优先。
 * 与集市兑换拆分采用同一套规则，升级前后行为不中断。
 */
export function migrateRanchUpgradeAutomation(input: Record<string, any>): Record<string, any> {
    const result = { ...input };
    if (typeof result.ranch_upgrade === 'boolean') {
        for (const key of RANCH_UPGRADE_SWITCH_KEYS) {
            if (result[key] === undefined) result[key] = result.ranch_upgrade;
        }
    }
    return result;
}

/** 该设施的升级是否启用；未迁移的旧配置由 ranch_upgrade 兜底。 */
export function isRanchUpgradeFacilityEnabled(input: Record<string, any>, moduleType: number): boolean {
    const key = RANCH_UPGRADE_SWITCH_BY_MODULE_TYPE[moduleType as 6 | 7 | 8];
    return key ? isRanchActionActive(input, key) : false;
}

/** 是否有任一升级开关生效（含旧配置兜底），用于调度层判断是否排入巡查。 */
export function isRanchUpgradeEnabled(input: Record<string, any>): boolean {
    return RANCH_UPGRADE_SWITCH_KEYS.some(key => isRanchActionActive(input, key));
}

/** 子动作实际生效要求模块总开关、所属分组总开关和自身开关同时打开。 */
export function isRanchActionActive(input: Record<string, any>, key: string): boolean {
    // 两个新开关是后加字段：旧配置还没迁移时按 ranch_upgrade 取值，显式写入的独立开关优先。
    const value = (RANCH_UPGRADE_SWITCH_KEYS as readonly string[]).includes(key)
        ? (input[key] ?? input.ranch_upgrade) : input[key];
    if (input.ranch_enabled !== true || value !== true) return false;
    if ((RANCH_OWN_ACTION_KEYS as readonly string[]).includes(key)) return input.ranch_own_enabled === true;
    if ((RANCH_REWARD_ACTION_KEYS as readonly string[]).includes(key)) return input.ranch_reward_enabled === true;
    if ((RANCH_FRIEND_ACTION_KEYS as readonly string[]).includes(key)) return input.ranch_friend_enabled === true;
    return true;
}

/**
 * 牧场总开关和各分组总开关都是后加的字段。旧配置缺少时按已有子动作/分组状态迁移为开启，
 * 保证升级前的自动化不中断；配置里已明确写入 false 时保持 false，子动作选择原样保留。
 */
export function migrateRanchMasterAutomation(input: Record<string, any>): Record<string, any> {
    const result = { ...input };
    const groups: Array<[string, readonly string[]]> = [
        ['ranch_own_enabled', RANCH_OWN_ACTION_KEYS],
        ['ranch_friend_enabled', RANCH_FRIEND_ACTION_KEYS],
        ['ranch_reward_enabled', RANCH_REWARD_ACTION_KEYS],
    ];
    for (const [masterKey, actionKeys] of groups) {
        if (typeof result[masterKey] !== 'boolean') {
            result[masterKey] = actionKeys.some(key => result[key] === true);
        }
    }
    if (typeof result.ranch_enabled !== 'boolean') {
        result.ranch_enabled = groups.some(([masterKey, actionKeys]) =>
            result[masterKey] === true || actionKeys.some(key => result[key] === true));
    }
    return result;
}

/** 兼容旧调用名，内部按三组总开关一起迁移。 */
export function migrateRanchFriendMasterAutomation(input: Record<string, any>): Record<string, any> {
    return migrateRanchMasterAutomation(input);
}

export function normalizeRanchSetting(key: string, value: unknown): boolean | number | string | number[] {
    if (key === 'ranch_feed_normal_stage' || key === 'ranch_feed_organic_stage') {
        if (typeof value !== 'string' || !RANCH_FEED_STAGES.includes(value as RanchFeedStage)) {
            throw Object.assign(new Error('请选择有效的罐头使用时机'), { code: 'INVALID_CONFIG' });
        }
        return value;
    }
    if (key === 'ranch_strategy') {
        if (!RANCH_STRATEGIES.includes(String(value) as RanchStrategy)) throw Object.assign(new Error('请选择有效的养殖策略'), { code: 'INVALID_CONFIG' });
        return String(value) as RanchStrategy;
    }
    if (key === 'ranch_lab_plan') {
        if (!RANCH_LAB_PLANS.includes(value as RanchLabPlan)) throw Object.assign(new Error('请选择有效的自动培育方案'), { code: 'INVALID_CONFIG' });
        return value as RanchLabPlan;
    }
    if (key === 'ranch_lab_animals') {
        if (!Array.isArray(value) || value.some(id => !RANCH_LAB_ANIMAL_OPTIONS.some(animal => animal.value === Number(id)))) {
            throw Object.assign(new Error('参与自动培育的动物只能包含可培育的闪耀动物'), { code: 'INVALID_CONFIG' });
        }
        return [...new Set<number>(value.map(Number))].sort((a, b) => a - b);
    }
    if (key === 'ranch_lab_animal') {
        const id = Number(value);
        if (!Number.isInteger(id) || (id !== 0 && !RANCH_LAB_ANIMAL_OPTIONS.some(animal => animal.value === id))) {
            throw Object.assign(new Error('请选择可培育的闪耀动物'), { code: 'INVALID_CONFIG' });
        }
        return id;
    }
    if (key === 'ranch_lab_coupon_limit') {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 0 || number > RANCH_LAB_COUPON_LIMIT_MAX) {
            throw Object.assign(new Error(`每周点券培育次数上限必须是 0–${RANCH_LAB_COUPON_LIMIT_MAX} 的整数`), { code: 'INVALID_CONFIG' });
        }
        return number;
    }
    if (key === 'ranch_bag_fallback' || key === 'ranch_giant_book_fallback') {
        if (!RANCH_FALLBACK_STRATEGIES.includes(String(value) as RanchFallbackStrategy)) throw Object.assign(new Error('请选择有效的养殖策略'), { code: 'INVALID_CONFIG' });
        return String(value) as RanchFallbackStrategy;
    }
    if (key === 'ranch_coop_animal' || key === 'ranch_shed_animal') {
        const id = Number(value);
        if (id !== 0 && !RANCH_ANIMAL_OPTIONS.some(animal => animal.value === id && animal.kind === (key === 'ranch_coop_animal' ? '窝' : '棚'))) {
            throw Object.assign(new Error('所选动物不适用于当前窝或棚'), { code: 'INVALID_CONFIG' });
        }
        return id;
    }
    if (key === 'ranch_coop_cub_priority' || key === 'ranch_shed_cub_priority') {
        const housing = key === 'ranch_coop_cub_priority' ? '窝' : '棚';
        if (!Array.isArray(value) || value.some(id => cubMap.get(id)?.husbandry_type !== housing)) {
            throw Object.assign(new Error(`${housing}的背包顺序只能包含适用于${housing}的幼崽`), { code: 'INVALID_CONFIG' });
        }
        return [...new Set<number>(value)];
    }
    if (key === 'ranch_check_minutes') {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 60) {
            throw Object.assign(new Error('牧场巡查间隔必须是 1–60 的整数分钟'), { code: 'INVALID_CONFIG' });
        }
        return number;
    }
    if (key === 'ranch_grass_threshold_percent') {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 100) {
            throw Object.assign(new Error('牧草补充阈值必须是 1–100 的整数百分比'), { code: 'INVALID_CONFIG' });
        }
        return number;
    }
    if (typeof value !== 'boolean') throw Object.assign(new Error('牧场开关必须为布尔值'), { code: 'INVALID_CONFIG' });
    return value;
}

export const RANCH_MARKET_SWITCH_BY_CURRENCY = {
    7002: 'ranch_market_organic_poop',
    1008: 'ranch_market_organic_pinecone',
} as const;
export const RANCH_MARKET_SWITCH_KEYS = Object.values(RANCH_MARKET_SWITCH_BY_CURRENCY);
/** 折扣松果开关的键名：只兑松果计价、且当前折扣生效（折后价严格低于原价）的有机化肥。 */
export const RANCH_MARKET_DISCOUNT_PINECONE_KEY = 'ranch_market_discount_pinecone';
/** 全部集市兑换开关（含折扣松果）：用于「只开集市开关时要排入巡查」排除普通自家动作、以及到账/到访唤醒判断。 */
export const RANCH_MARKET_ALL_KEYS = [...RANCH_MARKET_SWITCH_KEYS, RANCH_MARKET_DISCOUNT_PINECONE_KEY] as const;

/**
 * 旧配置只有总开关 ranch_market_organic，新配置拆成便便/松果两个独立开关。
 * 迁移规则：总开关只填充缺失的新字段，已明确设置的独立开关优先，不覆盖用户选择。
 */
export function migrateRanchMarketAutomation(input: Record<string, any>): Record<string, any> {
    const result = { ...input };
    if (typeof result.ranch_market_organic === 'boolean') {
        for (const key of RANCH_MARKET_SWITCH_KEYS) {
            if (result[key] === undefined) result[key] = result.ranch_market_organic;
        }
    }
    return result;
}

/**
 * 该货币的集市兑换是否启用：普通开关（或旧总开关）开了即启用；
 * 松果（1008）额外认「只买折扣」开关，到账/到访唤醒时不能把它漏掉。
 */
export function isRanchMarketCurrencyEnabled(input: Record<string, any>, currencyId: number): boolean {
    const key = RANCH_MARKET_SWITCH_BY_CURRENCY[currencyId as 7002 | 1008];
    if (!key) return false;
    if ((input[key] ?? input.ranch_market_organic) === true) return true;
    return currencyId === 1008 && input[RANCH_MARKET_DISCOUNT_PINECONE_KEY] === true;
}

/** 任一货币兑换开关与自家牧场/牧场总开关同时开启才视为集市兑换启用。 */
export function isRanchMarketEnabled(input: Partial<RanchAutomationConfig> & Record<string, any>): boolean {
    if (input.ranch_enabled !== true || input.ranch_own_enabled !== true) return false;
    // 两个货币开关兼容旧总开关（旧配置只有 ranch_market_organic 时按它的值）；
    // 折扣松果开关是新增项，不吃旧总开关回退，没明确打开就是关的。
    if (RANCH_MARKET_SWITCH_KEYS.some(key => (input[key] ?? input.ranch_market_organic) === true)) return true;
    return input[RANCH_MARKET_DISCOUNT_PINECONE_KEY] === true;
}
