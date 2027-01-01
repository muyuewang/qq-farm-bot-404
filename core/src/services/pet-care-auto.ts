/**
 * 宠物看护自动化：看护剩余时长低于目标时自动补狗粮。
 *
 * 设计约束（与项目里其它自动任务一致）：
 *   - 一轮串行、步间隔 800ms，整轮挂进 automation-lock 的同一把全局锁。
 *   - 只在服务端明确给出的状态上发写请求：GetDogInfo.protect_time 是剩余时长，
 *     ItemService.Bag 是狗粮库存的唯一依据；没有上场犬只时不喂食。
 *   - 背包里已有狗粮优先用；库存不足时才买，且只买币种明确的金币(1001)商品。
 *     开启「允许点券购买」后额外放开点券(1002)，钻石与其它币种一律不碰。
 *     商城清单走 MallService（自带币种与奖励），宠物店/道具店动态商品作回退。
 *   - 点券开关打开时，商城狗粮是 1/3/5 天组合包（共 9 天）：触发后把背包里
 *     可用狗粮全部喂完（仍受 30 天上限约束），不再按缺口只挑一份；关闭开关
 *     时保持原来的「挑一份最贴近缺口」。
 *   - 每次写完重读一次宠物快照，绝不用旧库存判断下一笔。
 *   - 30 分钟一轮、一轮最多买 1 份；失败只记日志不重试同一笔，
 *     跳过原因按天去重，避免刷满日志。
 *
 * 「目标时长」是触发阈值而不是充值量：低于 N 天就补到 N 天，
 * 不会一路堆到 30 天上限，也不会超过服务端 max_protect_time。
 */
export {};

const PET_CARE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** 与旅行 170s / 节令 150s / 奶茶 90s 的首跑错开。 */
const PET_CARE_INITIAL_DELAY_MS = 230_000;
/** 30 分钟周期内错峰，避免和旅行低频区块同秒抢锁。 */
const PET_CARE_PHASE_MS = 11 * 60 * 1000;
const STEP_SPACER_MS = 800;
const DAY_SECONDS = 24 * 60 * 60;
const MAX_PROTECT_SECONDS = 30 * DAY_SECONDS;
/** 金币默认可花；点券(1002)要设置页显式开开关；钻石(1004)永不自动花。 */
const GOLD_CURRENCY_ID = 1001;
const COUPON_CURRENCY_ID = 1002;
const CURRENCY_LABELS: Record<number, string> = {
    [GOLD_CURRENCY_ID]: '金币',
    [COUPON_CURRENCY_ID]: '点券',
};

const PET_CARE_AUTOMATION_KEYS = [
    'pet_auto_feed',
    'pet_auto_feed_target_days',
    'pet_auto_feed_use_coupon',
] as const;

function number(value: any): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function isPetCareAutomationEnabled(automation: any = {}): boolean {
    return automation?.pet_auto_feed === true;
}

/** 点券购买默认关；只有显式打开才把 1002 放进白名单。 */
function isPetCareCouponEnabled(automation: any = {}): boolean {
    return automation?.pet_auto_feed_use_coupon === true;
}

function petCareAllowedCurrencies(automation: any = {}): Set<number> {
    return isPetCareCouponEnabled(automation)
        ? new Set([GOLD_CURRENCY_ID, COUPON_CURRENCY_ID])
        : new Set([GOLD_CURRENCY_ID]);
}

/** 目标看护时长（天），界面允许 1~30，与服务端 30 天上限一致。 */
function petCareTargetDays(automation: any = {}): number {
    const n = Math.floor(number(automation?.pet_auto_feed_target_days));
    return Number.isFinite(n) ? Math.max(1, Math.min(30, n)) || 3 : 3;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

interface FeedPlan {
    itemId: number;
    name: string;
    duration: number;
    count: number;
    gain: number;
}

/**
 * 从背包库存里挑一份最贴近缺口的狗粮：优先「一次补齐且溢出最小」，
 * 补不齐时选能加最多时长的那份，且份数受库存与 30 天上限双重约束。
 */
function planFeed(info: any, deficit: number, allowance: number): FeedPlan | null {
    const options: FeedPlan[] = [];
    for (const food of (info?.foods || [])) {
        const duration = number(food?.duration);
        const stock = Math.floor(number(food?.count));
        if (duration <= 0 || stock <= 0) continue;
        const count = Math.min(
            Math.ceil(deficit / duration),
            stock,
            Math.floor(allowance / duration),
        );
        if (count < 1) continue;
        options.push({
            itemId: number(food?.id),
            name: String(food?.name || `狗粮#${number(food?.id)}`),
            duration,
            count,
            gain: count * duration,
        });
    }
    if (!options.length) return null;
    options.sort((a, b) => {
        const aFull = a.gain >= deficit ? 0 : 1;
        const bFull = b.gain >= deficit ? 0 : 1;
        return aFull - bFull
            || (aFull === 0 ? a.gain - b.gain : b.gain - a.gain)
            || a.duration - b.duration;
    });
    return options[0];
}

/**
 * 点券开关专用：一次把背包里可用的狗粮全部用完（不按缺口截断）。
 * 商城点券狗粮是 1/3/5 天组合包（共 9 天），拆开只喂一份不划算也留零头；
 * 顺序按时长升序，仍受服务端 30 天上限约束，装不下的档次自动跳过。
 */
function planFeedAll(info: any, allowance: number): FeedPlan[] {
    const plans: FeedPlan[] = [];
    let remaining = Math.max(0, allowance);
    const foods = [...(info?.foods || [])].sort((a: any, b: any) => number(a?.duration) - number(b?.duration));
    for (const food of foods) {
        if (remaining <= 0) break;
        const duration = number(food?.duration);
        const stock = Math.floor(number(food?.count));
        if (duration <= 0 || stock <= 0) continue;
        const count = Math.min(stock, Math.floor(remaining / duration));
        if (count < 1) continue;
        const gain = count * duration;
        plans.push({
            itemId: number(food?.id),
            name: String(food?.name || `狗粮#${number(food?.id)}`),
            duration,
            count,
            gain,
        });
        remaining -= gain;
    }
    return plans;
}

/** 优先「刚好够或溢出最小」的狗粮，买不到的时长档次靠后；开启点券后同档次先花点券。 */
function rankDogFoodOffers(offers: any[], info: any, deficit: number, preferCoupon = false): any[] {
    const durationById = new Map<number, number>(
        (info?.foods || []).map((food: any) => [number(food?.id), number(food?.duration)]),
    );
    const currencyRank = (offer: any) =>
        preferCoupon && number(offer?.currencyId) === COUPON_CURRENCY_ID ? 0 : 1;
    return offers
        .map(offer => ({ ...offer, duration: durationById.get(number(offer?.itemId)) || 0 }))
        .filter(offer => offer.duration > 0)
        .sort((a, b) => {
            const aOver = a.duration >= deficit ? 0 : 1;
            const bOver = b.duration >= deficit ? 0 : 1;
            return aOver - bOver
                || (aOver === 0 ? a.duration - b.duration : b.duration - a.duration)
                || currencyRank(a) - currencyRank(b)
                || number(a.price) - number(b.price);
        });
}

/** 单轮自动化；依赖全部注入，便于单测且不直接绑定 worker。 */
async function runPetCareAutomation(automation: any, deps: any): Promise<any> {
    const {
        getPetInfo,
        getDogFoodOffers,
        buyDogFood,
        useDogFood,
        log,
        sleep: pause = sleep,
    } = deps;

    const dayKey = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const skipLogged = new Map<string, string>();
    const tlog = (message: string, result: string, meta: any = {}) => {
        log('宠物', message, { module: 'dog', event: '宠物看护自动', result, ...meta });
    };
    const skip = (key: string, message: string, meta: any = {}) => {
        const day = dayKey();
        if (skipLogged.get(key) === day) return;
        skipLogged.set(key, day);
        tlog(message, 'skip', { action: key, ...meta });
    };
    const summary: any = { bought: 0, fed: 0, errors: 0 };
    const run = async (title: string, action: string, fn: () => Promise<any>) => {
        try {
            return await fn();
        } catch (error: any) {
            summary.errors++;
            tlog(`${title}失败: ${error?.message || error}`, 'error', { action });
            return null;
        }
    };

    if (!isPetCareAutomationEnabled(automation)) {
        return { ...summary, skipped: true, reason: 'disabled' };
    }

    const targetDays = petCareTargetDays(automation);
    const targetSec = targetDays * DAY_SECONDS;
    let info = await run('读取宠物看护状态', 'read-pet-info', () => getPetInfo());
    if (!info) return summary;
    const activeDogId = number(info.activeDogId);
    let protectDuration = number(info.protectDuration);
    if (!activeDogId) {
        skip('pet-care-no-dog', '当前没有上场犬只，跳过自动补狗粮');
        return { ...summary, skipped: true, reason: 'no-dog' };
    }
    if (protectDuration >= targetSec) {
        skip('pet-care-enough', `看护剩余 ${Math.floor(protectDuration / DAY_SECONDS)} 天，已达到目标 ${targetDays} 天`);
        return { ...summary, skipped: true, reason: 'enough' };
    }

    let deficit = targetSec - protectDuration;
    let allowance = Math.max(0, (number(info.maxProtectDuration) || MAX_PROTECT_SECONDS) - protectDuration);
    let plan = planFeed(info, deficit, allowance);
    let boughtName = '';

    if (!plan) {
        // 背包没有可用狗粮：只买币种明确在白名单里的在售商品，买一份后重读库存。
        const useCoupon = isPetCareCouponEnabled(automation);
        const allowed = petCareAllowedCurrencies(automation);
        const offers = await run('读取狗粮在售清单', 'read-dog-food-offers', () => getDogFoodOffers());
        const affordableOffers = (offers || []).filter((offer: any) => (
            allowed.has(number(offer?.currencyId))
            && offer?.unlocked === true
            && number(offer?.price) > 0
            && (offer?.source !== 'mall' || offer?.canPurchase !== false)
            && (offer?.balance == null || number(offer.balance) >= number(offer.price))
            && (number(offer?.limitCount) <= 0 || number(offer?.bought) + 1 <= number(offer?.limitCount))
        ));
        const candidates = rankDogFoodOffers(affordableOffers, info, deficit, useCoupon);
        if (!candidates.length) {
            // 把实网扫到的商品带进日志，方便确认狗粮究竟在哪个商店、用什么币种。
            const seen = (offers || []).map((offer: any) =>
                `${String(offer?.source || '?')}:${number(offer?.shopId)}/${number(offer?.goodsId)}→${number(offer?.itemId)}@${number(offer?.currencyId)}:${number(offer?.price)}`).join(' ');
            const allowedText = useCoupon ? '金币 / 点券' : '金币';
            skip(useCoupon ? 'pet-care-no-allowed-offer' : 'pet-care-no-gold-offer',
                `没有可用${allowedText}狗粮（只买${allowedText}商品，钻石与币种未确认的一律跳过${useCoupon ? '' : '；要用点券请打开「允许用点券购买狗粮」'}${seen ? `；实网商品：${seen}` : '；商城与商店均未返回狗粮在售商品'}`);
            return { ...summary, skipped: true, reason: 'no-allowed-offer' };
        }
        const offer = candidates[0];
        const result = await run('购买狗粮', 'buy-dog-food', () => buyDogFood(offer));
        if (!result) return summary;
        summary.bought++;
        boughtName = (result.getItems || []).map((item: any) => item.name || item.id).join('、');
        const currencyLabel = CURRENCY_LABELS[number(offer.currencyId)] || '金币';
        tlog(`已用${currencyLabel}购买${boughtName ? `「${boughtName}」` : '狗粮'}（${number(offer.price)} ${currencyLabel}，${String(offer.source || 'shop')}）`, 'success', {
            action: 'buy-dog-food', goodsId: number(offer.goodsId), price: number(offer.price),
            currencyId: number(offer.currencyId),
        });
        await pause(STEP_SPACER_MS);

        info = await run('购买后重读宠物看护状态', 'read-pet-info-after-buy', () => getPetInfo());
        if (!info) return summary;
        protectDuration = number(info.protectDuration);
        deficit = Math.max(0, targetSec - protectDuration);
        allowance = Math.max(0, (number(info.maxProtectDuration) || MAX_PROTECT_SECONDS) - protectDuration);
        plan = planFeed(info, deficit, allowance);
        if (!plan) {
            skip('pet-care-no-stock-after-buy', '购买后背包里仍没有可用狗粮，本轮不喂食');
            return { ...summary, skipped: true, reason: 'no-stock-after-buy' };
        }
    }

    const fullFeed = isPetCareCouponEnabled(automation);
    const plans: FeedPlan[] = fullFeed ? planFeedAll(info, allowance) : (plan ? [plan] : []);
    if (!plans.length) {
        skip('pet-care-no-feedable', '背包里没有可喂的狗粮（可能已到 30 天上限），本轮不喂食');
        return { ...summary, skipped: true, reason: 'no-feedable' };
    }

    const before = protectDuration;
    const fed: FeedPlan[] = [];
    for (const food of plans) {
        if (fed.length) await pause(STEP_SPACER_MS);
        const used = await run('喂食狗粮', 'feed-dog-food', () => useDogFood(food.itemId, food.count));
        if (!used) break;
        summary.fed++;
        fed.push(food);
    }
    if (!fed.length) return summary;
    const totalGain = fed.reduce((sum, food) => sum + food.gain, 0);
    const fedText = fed.map(food => `「${food.name}」x${food.count}`).join('、');
    const modeText = fullFeed ? '，点券开关全部用完' : '';
    tlog(`已喂食${fedText}（+${Math.floor(totalGain / DAY_SECONDS)} 天${modeText}），看护剩余 ${Math.floor(before / DAY_SECONDS)} 天 → 目标 ${targetDays} 天`, 'success', {
        action: 'feed-dog-food',
        items: fed.map(food => ({ itemId: food.itemId, count: food.count, duration: food.duration })),
        source: boughtName ? 'buy' : 'bag',
    });
    return summary;
}

let petCareIntervalMs = 0;

/** 单轮定时器回调：注入 worker 进程内的宠物/商店服务（连接上下文由 sendMsgAsync 持有）。 */
async function runPetCareTick(scheduler: any, isReady: () => boolean): Promise<void> {
    const { log } = require('../utils/utils');
    const { getGatewayLoad } = require('../utils/network');
    const { isGatewayHealthyForBusiness } = require('../utils/low-priority-gate');
    const { runWithRequestClass } = require('../utils/request-context');
    if (!isReady()) return;
    if (!isGatewayHealthyForBusiness(getGatewayLoad())) return;
    const { getAutomation } = require('../models/store');
    const { runExclusiveAutomationTask } = require('./automation-lock');
    if (!isPetCareAutomationEnabled(getAutomation() || {})) {
        if (scheduler) {
            scheduler.clear('pet_care_initial');
            scheduler.clear('pet_care_interval');
            petCareIntervalMs = 0;
        }
        return;
    }
    await runExclusiveAutomationTask('pet_care', async () => {
        if (!isReady() || !isGatewayHealthyForBusiness(getGatewayLoad())) return;
        try {
            const pets = require('./pets');
            const commerce = require('./commerce');
            const shop = require('./skin-shop');
            /** 商城商品走 MallService.Purchase，商店商品走 ShopService.BuyGoods，统一返回 getItems。 */
            const buyDogFood = async (offer: any): Promise<any> => {
                if (offer?.source === 'mall') {
                    const result = await commerce.purchaseMallProduct(
                        number(offer.goodsId), 1, number(offer.shopId),
                        { id: number(offer.currencyId), count: number(offer.price) },
                    );
                    return { getItems: result?.purchase?.rewards || [] };
                }
                const result = await shop.buyShopGoods(
                    number(offer.shopId), number(offer.goodsId), number(offer.price), 1,
                );
                return { getItems: result?.getItems || [] };
            };
            await runWithRequestClass('farm', () => runPetCareAutomation(getAutomation() || {}, {
                getPetInfo: () => pets.getPetInfo(),
                getDogFoodOffers: () => commerce.getDogFoodOffers(),
                buyDogFood,
                useDogFood: (itemId: number, count: number) => pets.useDogFood(itemId, count),
                log,
            }));
        } catch (error: any) {
            log('宠物', `宠物看护自动化本轮异常: ${error?.message || error}`, {
                module: 'dog', event: '宠物看护自动', result: 'error',
            });
        }
    });
}

function startPetCareTimer(scheduler: any, isReady: () => boolean): void {
    if (!isReady() || !scheduler) return;
    const { getAutomation } = require('../models/store');
    if (!isPetCareAutomationEnabled(getAutomation() || {})) {
        scheduler.clear('pet_care_initial');
        scheduler.clear('pet_care_interval');
        petCareIntervalMs = 0;
        return;
    }
    if (typeof scheduler.has === 'function' && scheduler.has('pet_care_interval') && petCareIntervalMs === PET_CARE_CHECK_INTERVAL_MS) return;
    scheduler.clear('pet_care_initial');
    scheduler.clear('pet_care_interval');
    petCareIntervalMs = PET_CARE_CHECK_INTERVAL_MS;
    scheduler.setTimeoutTask('pet_care_initial', PET_CARE_INITIAL_DELAY_MS, () => {
        runPetCareTick(scheduler, isReady).catch(() => null);
    });
    scheduler.setIntervalTask('pet_care_interval', PET_CARE_CHECK_INTERVAL_MS, () => {
        runPetCareTick(scheduler, isReady).catch(() => null);
    }, { phaseMs: PET_CARE_PHASE_MS });
}

module.exports = {
    runPetCareAutomation,
    startPetCareTimer,
    isPetCareAutomationEnabled,
    isPetCareCouponEnabled,
    petCareAllowedCurrencies,
    petCareTargetDays,
    planFeed,
    planFeedAll,
    rankDogFoodOffers,
    PET_CARE_AUTOMATION_KEYS,
    PET_CARE_CHECK_INTERVAL_MS,
    PET_CARE_INITIAL_DELAY_MS,
    PET_CARE_PHASE_MS,
    GOLD_CURRENCY_ID,
    COUPON_CURRENCY_ID,
};
