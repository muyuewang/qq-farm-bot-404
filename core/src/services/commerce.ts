export {};

const { getItemById, getItemImageById, getShopGoodsById } = require('../config/gameConfig');
const { getServerTimeSec, toNum } = require('../utils/utils');
const { getLedgerSource } = require('../utils/request-context');
const mallService = require('./mall');
const mysteryShopService = require('./mystery-shop');
const rareShopService = require('./rare-shop');
const { classifyMysteryReward, evaluateMysteryOffer } = require('../config/mystery-shop-policy');

let purchaseTail: Promise<void> = Promise.resolve();

function businessError(code: string, message: string): Error {
    const error: any = new Error(message);
    error.code = code;
    return error;
}

function positiveInteger(value: unknown, code: string, label: string): number {
    const text = String(value ?? '').trim();
    if (!/^[1-9]\d*$/.test(text)) throw businessError(code, `${label} must be a positive integer`);
    const result = Number(text);
    if (!Number.isSafeInteger(result)) throw businessError(code, `${label} is too large`);
    return result;
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
    const result = Number(value);
    return Number.isInteger(result) && result >= min && result <= max ? result : fallback;
}

function itemDto(item: any, fallbackName = ''): any {
    const id = Math.max(0, toNum(item?.id));
    const metadata = id > 0 ? getItemById(id) : null;
    return {
        id,
        count: Math.max(0, toNum(item?.count)),
        name: String(metadata?.name || fallbackName || (id > 0 ? `物品 #${id}` : '未知物品')),
        image: id > 0 ? getItemImageById(id) : '',
        rarity: Math.max(0, Number(metadata?.rarity) || 0),
    };
}

async function currencyBalances(ids: number[]): Promise<Record<string, number>> {
    const wanted = new Set(ids.filter(id => id > 0));
    const balances: Record<string, number> = {};
    if (!wanted.size) return balances;
    try {
        const warehouse = require('./warehouse');
        const reply = await warehouse.getBag();
        for (const item of warehouse.getBagItems(reply)) {
            const id = toNum(item?.id);
            if (wanted.has(id)) balances[String(id)] = (balances[String(id)] || 0) + Math.max(0, toNum(item?.count));
        }
        for (const id of wanted) balances[String(id)] ??= 0;
    } catch {
        // Catalog data remains useful while a balance refresh is unavailable.
    }
    if (wanted.has(1004)) {
        try {
            const pay = require('./pay');
            balances['1004'] = Math.max(0, toNum(await pay.getDiamondBalance()));
        } catch {
            delete balances['1004'];
        }
    }
    return balances;
}

function limitDto(limit: any): any {
    if (!limit || toNum(limit.limit_type) === 0) return null;
    const bought = Math.max(0, toNum(limit.bought_count));
    const max = Math.max(0, toNum(limit.limit_count));
    return {
        type: Math.max(0, toNum(limit.limit_type)),
        bought,
        max,
        remaining: Math.max(0, max - bought),
    };
}

function mallAvailability(goods: any, limit: any, slotType: number): { status: string; reason: string } {
    if (goods?.is_owned) return { status: 'owned', reason: '已拥有该商品' };
    if (limit?.remaining === 0) {
        return { status: 'sold_out', reason: goods?.is_free ? '奖励已领取' : '商品已售罄，已达到限购上限' };
    }
    if (goods?.ad_only) return { status: 'ad_required', reason: '请在游戏内观看广告领取' };
    if (goods?.share?.share_only && toNum(goods.share.share_status) !== 2) {
        return { status: 'share_required', reason: '请在游戏内完成分享条件' };
    }
    // Normal unrestricted products omit field 8 in live replies. The official
    // client uses restriction presence/type to distinguish unlimited purchases.
    // SVIP still requires its own availability flag and membership check.
    if (goods?.is_available !== true && !(slotType === 1 && !limit)) {
        return { status: 'unavailable', reason: '商品当前不可购买' };
    }
    return { status: 'available', reason: '' };
}

function mallGoodsDto(goods: any, balances: Record<string, number>, slotType: number): any {
    const price = itemDto(goods?.price);
    const originalPrice = price.count;
    const discountPrice = Math.max(0, toNum(goods?.discount_price));
    const promotionStart = toNum(goods?.promotion_start_time);
    const promotionEnd = toNum(goods?.promotion_end_time);
    const now = getServerTimeSec();
    const promotionActive = discountPrice > 0 && promotionStart <= now && promotionEnd > now;
    if (promotionActive) price.count = discountPrice;
    const limit = limitDto(goods?.purchase_limit);
    const isFree = goods?.is_free === true && price.count === 0;
    const availability = mallAvailability(goods, limit, slotType);
    const balance = price.id > 0 && Object.hasOwn(balances, String(price.id))
        ? balances[String(price.id)]
        : null;
    return {
        id: Math.max(0, toNum(goods?.goods_id)),
        name: String(goods?.name || ''),
        type: Math.max(0, toNum(goods?.goods_type)),
        rewards: (Array.isArray(goods?.reward_items) ? goods.reward_items : []).map((item: any) => itemDto(item)),
        price: { ...price, balance },
        originalPrice: promotionActive ? originalPrice : null,
        isFree,
        limit,
        isLimited: !!limit,
        productType: toNum(goods?.product_type),
        purchaseStatus: availability.status,
        unavailableReason: availability.reason,
        discountText: discountPrice > 0 && !promotionActive ? '' : String(goods?.discount_text || ''),
        isDiscounted: discountPrice > 0 ? promotionActive : !!goods?.is_discounted,
        discountEndTime: Math.max(0, discountPrice > 0 ? promotionEnd : toNum(goods?.discount_end_time)) * 1000,
        available: availability.status === 'available',
        purchasable: availability.status === 'available',
    };
}

async function getMallCatalog(slotTypeInput: unknown = 1, subSlotTypeInput: unknown = 0): Promise<any> {
    const slotType = boundedInteger(slotTypeInput, 1, 1, 100);
    const subSlotType = boundedInteger(subSlotTypeInput, 0, 0, 100);
    let membership: any = null;
    if (slotType === 4) {
        const vip = require('./qqvip');
        const status = await vip.getQQVipRewardsStatus();
        membership = { isSvip: status.is_qq_vip === true, remainingDays: toNum(status.remaining_days) };
    }
    const reply = await mallService.getMallListBySlotType(slotType, subSlotType);
    const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
    const currencyIds = goods.map((entry: any) => Math.max(0, toNum(entry?.price?.id))).filter(Boolean);
    const balances = await currencyBalances(currencyIds);
    return {
        slotType,
        subSlotType,
        membership,
        serverTime: getServerTimeSec() * 1000,
        refreshCountdown: Math.max(0, toNum(reply?.refresh_countdown)),
        currencies: Array.from(new Set(currencyIds), id => ({ ...itemDto({ id, count: balances[String(id)] || 0 }), balanceKnown: Object.hasOwn(balances, String(id)) })),
        goods: goods.map((entry: any) => {
            const product = mallGoodsDto(entry, balances, slotType);
            return membership && !membership.isSvip
                ? { ...product, available: false, purchasable: false, purchaseStatus: 'svip_required', unavailableReason: '需要 SVIP 会员身份' }
                : product;
        }),
    };
}

function serializePurchase<T>(operation: () => Promise<T>): Promise<T> {
    const result = purchaseTail.then(operation, operation);
    purchaseTail = result.then(() => undefined, () => undefined);
    return result;
}

async function purchaseMallProduct(goodsIdInput: unknown, countInput: unknown, slotTypeInput: unknown = 1, expectedPrice?: any): Promise<any> {
    const goodsId = positiveInteger(goodsIdInput, 'INVALID_GOODS_ID', 'goodsId');
    const count = positiveInteger(countInput, 'INVALID_PURCHASE_COUNT', 'count');
    if (count > 9999) throw businessError('INVALID_PURCHASE_COUNT', 'count exceeds 9999');

    return serializePurchase(async () => {
        const slotType = Number(slotTypeInput);
        if (slotType !== 1 && slotType !== 4 && slotType !== 5) throw businessError('INVALID_MALL_SLOT', '不支持的商城分页');
        const before = await getMallCatalog(slotType, 0);
        const goods = before.goods.find((entry: any) => entry.id === goodsId);
        if (!goods) throw businessError('GOODS_NOT_FOUND', 'Mall goods not found');
        if (goods.purchaseStatus === 'sold_out') throw businessError('GOODS_SOLD_OUT', goods.unavailableReason);
        if (!goods.purchasable) throw businessError('GOODS_UNAVAILABLE', 'Mall goods is unavailable');
        if (expectedPrice && (Number(expectedPrice.id) !== goods.price.id || Number(expectedPrice.count) !== goods.price.count)) {
            throw businessError('MALL_PRICE_CHANGED', '商品价格已变化，请刷新商城后重新确认');
        }
        if (Array.isArray(expectedPrice?.rewards)) {
            const signature = (items: any[]) => items.map(item => `${item.id}:${item.count}`).sort().join('|');
            if (signature(expectedPrice.rewards) !== signature(goods.rewards)) throw businessError('MALL_CONTENT_CHANGED', '礼包内容已变化，请刷新后重新确认');
        }
        if (!goods.isFree && (goods.price.id <= 0 || goods.price.count <= 0 || goods.price.balance === null)) {
            throw businessError('MALL_BALANCE_UNAVAILABLE', '商品价格或余额未确认，请刷新后重试');
        }
        if (goods.limit?.remaining !== null && goods.limit?.remaining < count) {
            throw businessError('PURCHASE_LIMIT_EXCEEDED', 'Purchase count exceeds the remaining limit');
        }
        if (!goods.isFree && goods.price.balance !== null && goods.price.balance < goods.price.count * count) {
            throw businessError('INSUFFICIENT_BALANCE', 'Insufficient currency balance');
        }

        // 流水显式归因：来源前缀由自动化入口（如「神秘商人自动」一类）设置，手工为「商城」；带商品名与金额。
        const mallReward = Array.isArray(goods.rewards) && goods.rewards[0] ? goods.rewards[0] : { name: `商品 #${goodsId}` };
        const mallPrice = goods.price || { name: '货币', count: 0 };
        const reply = await mallService.purchaseMallGoods(goodsId, count, {
            domain: 'mall',
            defaultSource: '商城',
            action: 'purchase',
            goodsId,
            detail: `已购买「${mallReward.name}」×${count}（${mallPrice.name} ${toNum(mallPrice.count) * count}）`,
            summaryAction: `购买「${mallReward.name}」`,
            method: 'MallService.Purchase',
            direction: 'out',
        });
        let catalog = null;
        try { catalog = await getMallCatalog(slotType, 0); } catch {}
        return {
            purchase: {
                goodsId: Math.max(0, toNum(reply?.goods_id)),
                count,
                rewards: (Array.isArray(reply?.reward_items) ? reply.reward_items : []).map((item: any) => itemDto(item)),
                limit: limitDto(reply?.purchase_limit),
            },
            catalog,
            refreshRequired: !catalog,
        };
    });
}

// ShopService 4 is the official 道具 tab; MallService slot 4 is SVIP.
const PROPS_SHOP_ID = 4;

async function getPropsShop(): Promise<any> {
    const reply = await require('./farm/api').getShopInfo(PROPS_SHOP_ID);
    // ShopInfo only sends amounts; the official client resolves currency from Goods.price_id.
    const offers = (reply.goods_list || []).map((goods: any) => {
        const config = getShopGoodsById(toNum(goods.id));
        const currencyId = config?.shop_id === PROPS_SHOP_ID && config.item_id === toNum(goods.item_id)
            ? config.price_id : 0;
        return { goods, currencyId };
    });
    const currencyIds = Array.from(new Set<number>(offers.map((offer: any) => offer.currencyId))).filter(id => id > 0);
    const balances = await currencyBalances(currencyIds);
    const now = getServerTimeSec();
    return {
        shopId: PROPS_SHOP_ID,
        slotType: 0,
        subSlotType: 0,
        serverTime: now * 1000,
        refreshCountdown: 0,
        currencies: currencyIds.map(id => ({ ...itemDto({ id, count: balances[id] || 0 }), balanceKnown: Object.hasOwn(balances, id) })),
        goods: offers.map(({ goods, currencyId }: any) => {
            const start = toNum(goods.discount_start_time);
            const end = toNum(goods.discount_end_time);
            // Proto3 omits discount_price=0. Positive, active dates establish
            // a free promotion even when that price has no wire field.
            const promotionActive = start > 0 && end > start && start <= now && now < end;
            const price = promotionActive ? toNum(goods.discount_price) : toNum(goods.price);
            const reward = itemDto({ id: goods.item_id, count: goods.item_count });
            const max = toNum(goods.limit_count);
            const bought = toNum(goods.bought_num);
            const limit = max > 0 ? { type: 1, bought, max, remaining: Math.max(0, max - bought) } : null;
            const valid = currencyId > 0 && Number.isSafeInteger(price) && price >= 0 && reward.id > 0 && Number.isSafeInteger(reward.count) && reward.count > 0;
            const expired = toNum(goods.end_time) > 0 && now >= toNum(goods.end_time);
            const status = goods.owned ? 'owned' : limit?.remaining === 0 ? 'sold_out'
                : goods.unlocked !== true || expired || !valid ? 'unavailable' : 'available';
            const reason = status === 'owned' ? '已拥有该道具' : status === 'sold_out' ? '已达到限购上限'
                : expired ? '商品已下架' : goods.unlocked !== true ? '道具尚未解锁'
                    : currencyId <= 0 ? '商品币种未确认，请更新游戏资源' : !valid ? '商品价格或内容未确认' : '';
            return {
                id: toNum(goods.id), name: reward.name, type: PROPS_SHOP_ID,
                rewards: [reward],
                price: { ...itemDto({ id: currencyId, count: price }), balance: balances[currencyId] ?? null },
                originalPrice: promotionActive ? toNum(goods.price) : null,
                isFree: valid && price === 0,
                limit, isLimited: !!limit,
                discountText: '', isDiscounted: promotionActive, discountEndTime: promotionActive ? end * 1000 : 0,
                purchaseStatus: status, unavailableReason: reason,
                available: status === 'available', purchasable: status === 'available',
            };
        }),
    };
}

async function purchaseProps(goodsIdInput: unknown, countInput: unknown, expectedOffer: any): Promise<any> {
    const goodsId = positiveInteger(goodsIdInput, 'INVALID_GOODS_ID', 'goodsId');
    const count = positiveInteger(countInput, 'INVALID_PURCHASE_COUNT', 'count');
    if (count > 9999) throw businessError('INVALID_PURCHASE_COUNT', '购买数量超过上限');
    return serializePurchase(async () => {
        const before = await getPropsShop();
        const goods = before.goods.find((entry: any) => entry.id === goodsId);
        if (!goods?.purchasable) throw businessError('GOODS_UNAVAILABLE', goods?.unavailableReason || '道具已不在当前商店中');
        const signature = (items: any[]) => items.map(item => `${item.id}:${item.count}`).sort().join('|');
        if (!expectedOffer || Number(expectedOffer.price?.id) !== goods.price.id || Number(expectedOffer.price?.count) !== goods.price.count
            || !Array.isArray(expectedOffer.rewards) || signature(expectedOffer.rewards) !== signature(goods.rewards)) {
            throw businessError('SHOP_OFFER_CHANGED', '道具价格或内容已变化，请刷新后重新确认');
        }
        if (goods.limit && goods.limit.remaining < count) throw businessError('PURCHASE_LIMIT_EXCEEDED', '购买数量超过剩余限购数量');
        const amount = goods.price.count * count;
        const rewardAmount = goods.rewards[0].count * count;
        if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(rewardAmount)) throw businessError('INVALID_PURCHASE_COUNT', '购买数量无效');
        if (amount > 0) {
            let available: number;
            if (goods.price.id === 1004) {
                available = toNum(await require('./pay').getDiamondBalance());
            } else {
                const warehouse = require('./warehouse');
                const bag = await warehouse.getBag();
                const currency = warehouse.getBagItems(bag).filter((item: any) => toNum(item.id) === goods.price.id);
                available = currency.filter((item: any) => !warehouse.isItemLocked(item)).reduce((sum: number, item: any) => sum + toNum(item.count), 0);
            }
            if (goods.price.balance === null || available < amount) throw businessError('INSUFFICIENT_BALANCE', `${goods.price.name}可用余额不足`);
        }
        // 流水显式归因：带道具名、数量与实付金额；道具商店有折扣，金额按本次报价 goods.price.count。
        const propName = goods.rewards[0]?.name || `道具 #${goodsId}`;
        const reply = await require('./farm/api').buyGoods(goodsId, count, goods.price.count, {
            key: `farm.props.buy:${goodsId}`,
            label: `道具商店 已购买「${propName}」×${rewardAmount}（${goods.price.name || '货币'} ${amount}）`,
            summary: `道具商店 购买「${propName}」`,
            method: 'ShopService.BuyGoods',
            direction: 'out',
        });
        const rewards = (reply.get_items || []).map((item: any) => itemDto(item));
        const costs = (reply.cost_items || []).map((item: any) => itemDto(item)).filter((item: any) => item.count > 0);
        if (rewards.length !== 1 || rewards[0].id !== goods.rewards[0].id || rewards[0].count !== rewardAmount
            || costs.some((item: any) => item.id !== goods.price.id)
            || costs.reduce((sum: number, item: any) => sum + item.count, 0) !== amount) {
            throw businessError('SHOP_RESULT_UNCONFIRMED', '购买回包与商品不一致，请刷新确认，勿重复购买');
        }
        let catalog = null;
        try { catalog = await getPropsShop(); } catch {}
        return { purchase: { goodsId, count, rewards }, catalog, refreshRequired: !catalog };
    });
}

// 商店 shop_id=8 是游戏内「稀有」页签：4 格轮换种子，看广告可免费刷新一架。
async function getRareShop(): Promise<any> {
    const info = await rareShopService.getShopInfo();
    const currencyIds: number[] = Array.from(new Set<number>(info.goods
        .map((goods: any) => Math.max(0, toNum(goods.priceId)))
        .filter((id: number) => id > 0)));
    const balances = await currencyBalances(currencyIds);
    return {
        shopId: rareShopService.RARE_SHOP_ID,
        serverTime: getServerTimeSec() * 1000,
        nextRefreshTime: Math.max(0, info.nextRefreshTime) * 1000,
        adUnitId: info.adUnitId,
        adRemaining: Math.max(0, info.adRemaining),
        currencies: currencyIds.map(id => ({ ...itemDto({ id, count: balances[String(id)] || 0 }), balanceKnown: Object.hasOwn(balances, String(id)) })),
        refreshOptions: info.refreshOptions,
        goods: info.goods.map((goods: any) => {
            // 每次购买固定获得 1 颗种子；item_count 是剩余可买颗数，bought_count 是限购总颗数。
            const reward = itemDto({ id: goods.itemId, count: 1 });
            const price = {
                ...itemDto({ id: goods.priceId, count: goods.price }),
                balance: Object.hasOwn(balances, String(goods.priceId)) ? balances[String(goods.priceId)] : null,
            };
            const remaining = Math.max(0, toNum(goods.remaining));
            const totalLimit = Math.max(0, toNum(goods.totalLimit)) || remaining;
            const boughtCount = Math.max(0, totalLimit - remaining);
            const valid = reward.id > 0 && goods.priceId > 0 && Number.isSafeInteger(goods.price) && goods.price >= 0;
            const status = !valid ? 'unavailable'
                : remaining <= 0 ? 'soldout'
                    : price.balance !== null && price.balance < goods.price ? 'insufficient' : 'available';
            const discount = String(goods.discount || '').trim();
            const discountNumber = Number(discount);
            return {
                index: goods.index,
                reward,
                price,
                remaining,
                totalLimit,
                boughtCount,
                discountText: Number.isFinite(discountNumber) && discountNumber > 0 && discountNumber < 10 ? `${discountNumber}折` : '',
                isDiscounted: Number.isFinite(discountNumber) && discountNumber > 0 && discountNumber < 10,
                status,
                available: status === 'available',
                affordable: price.balance === null ? null : price.balance >= goods.price,
            };
        }),
    };
}

async function refreshRareShop(): Promise<any> {
    await rareShopService.refreshWithAd();
    return getRareShop();
}

async function purchaseRareShop(indexInput: unknown, countInput: unknown, expected?: any): Promise<any> {
    const index = positiveInteger(indexInput, 'INVALID_RARE_SHOP_SLOT', 'index');
    const count = positiveInteger(countInput, 'INVALID_RARE_SHOP_COUNT', 'count');
    if (count > 999) throw businessError('INVALID_RARE_SHOP_COUNT', '购买数量超过上限');

    return serializePurchase(async () => {
        const before = await getRareShop();
        const slot = before.goods.find((entry: any) => entry.index === index);
        if (!slot) throw businessError('RARE_SHOP_SLOT_STALE', '货架已变化，请刷新后重试');
        if (!slot.available) throw businessError('RARE_SHOP_SLOT_UNAVAILABLE', slot.reward.name ? '该稀有种子信息不完整' : '稀有种子信息不完整');
        if (slot.remaining <= 0) throw businessError('RARE_SHOP_SOLD_OUT', '该稀有种子已售罄');
        if (count > slot.remaining) throw businessError('RARE_SHOP_LIMIT_EXCEEDED', `该稀有种子仅剩 ${slot.remaining} 颗`);
        if (slot.price.balance === null) throw businessError('RARE_SHOP_BALANCE_UNAVAILABLE', '货币余额未确认，请刷新后重试');
        const amount = slot.price.count * count;
        if (!Number.isSafeInteger(amount)) throw businessError('INVALID_RARE_SHOP_COUNT', '购买数量无效');
        if (slot.price.balance < amount) throw businessError('INSUFFICIENT_BALANCE', `${slot.price.name}余额不足`);

        // 流水显式归因：来源前缀由自动化入口设置，手工入口用「稀有商店」；汇总按动作 + 商品分行。
        const source = getLedgerSource();
        const prefix = source || '稀有商店';
        const mode = source ? 'auto' : 'manual';
        const rewardName = slot.reward.name || `物品 #${slot.reward.id}`;
        const priceName = slot.price.name || `物品 #${slot.price.id}`;
        const ledgerAttribution = {
            key: `rare_shop.${mode}.buy:${slot.reward.id}`,
            label: `${prefix} 已购买「${rewardName}」×${count}（${priceName} ${amount}）`,
            summary: `${prefix} 购买「${rewardName}」`,
            method: 'ShopService.RefreshShopBuy',
            direction: 'out',
        };
        const reply = await rareShopService.buySlot(index, count, expected || {
            itemId: slot.reward.id,
            priceId: slot.price.id,
            price: slot.price.count,
        }, ledgerAttribution);
        let catalog = null;
        try { catalog = await getRareShop(); } catch {}
        return {
            purchase: {
                index,
                count,
                reward: itemDto({ id: reply.itemId, count: reply.itemCount }),
                cost: itemDto({ id: reply.costId, count: reply.costCount }),
            },
            catalog,
            refreshRequired: !catalog,
        };
    });
}

/**
 * 神秘商人读取不加缓存会被打成掉线：日志里出现过 1 分钟 173 次 GetActiveNPC（峰值 30/s），
 * 服务端随后停止回包，心跳连漏 5 次触发 heartbeat_timeout。
 * 这里做单飞 + 短 TTL：并发请求共用同一次真实协议调用，短期内重复读取直接返回同一份快照。
 * 购买流程必须用 force=true 读回包后的状态，否则会拿到下单前的旧快照。
 */
const MYSTERY_SHOP_CACHE_TTL_MS = 15000;
let mysteryShopCacheAt = 0;
let mysteryShopCacheValue: any = null;
let mysteryShopInflight: Promise<any> | null = null;

function resetMysteryShopCacheForTest(): void {
    mysteryShopCacheAt = 0;
    mysteryShopCacheValue = null;
    mysteryShopInflight = null;
}

async function readMysteryShop(): Promise<any> {
    const reply = await mysteryShopService.getActiveNPC();
    const npc = reply?.npc;
    if (!npc || !reply?.is_active) {
        return { active: false, serverTime: getServerTimeSec() * 1000, npc: null };
    }
    const currencyId = Math.max(0, toNum(npc.currency_item_id));
    const rewardCount = Math.max(0, toNum(npc.reward_count));
    const unitPrice = Math.max(0, toNum(npc.price));
    const unitOriginalPrice = Math.max(0, toNum(npc.original_price));
    const balances = await currencyBalances([currencyId]);
    const reward = itemDto({ id: npc.reward_item_id, count: rewardCount }, '神秘商品');
    const classification = classifyMysteryReward(reward);
    return {
        active: true,
        serverTime: getServerTimeSec() * 1000,
        activeTime: Math.max(0, toNum(reply.active_time)) * 1000,
        expireTime: Math.max(0, toNum(reply.expire_time)) * 1000,
        npc: {
            id: Math.max(0, toNum(npc.npc_id)),
            reward: {
                ...reward,
                category: classification.category,
                seedTier: classification.seedTier,
                seedTierLabel: classification.seedTierLabel,
            },
            price: { ...itemDto({ id: currencyId, count: unitPrice * rewardCount }), balance: balances[String(currencyId)] ?? null },
            originalPrice: unitOriginalPrice * rewardCount,
            unitPrice,
            unitOriginalPrice,
            discountPercent: Math.max(0, toNum(npc.discount_percent)),
        },
    };
}

async function getMysteryShop(force = false): Promise<any> {
    const now = Date.now();
    if (!force && mysteryShopCacheValue && now - mysteryShopCacheAt < MYSTERY_SHOP_CACHE_TTL_MS) {
        return mysteryShopCacheValue;
    }
    if (!force && mysteryShopInflight) return mysteryShopInflight;

    const task = readMysteryShop()
        .then((value) => {
            mysteryShopCacheAt = Date.now();
            mysteryShopCacheValue = value;
            return value;
        })
        .finally(() => {
            if (mysteryShopInflight === task) mysteryShopInflight = null;
        });
    mysteryShopInflight = task;
    try {
        return await task;
    } catch (err) {
        // 失败不写缓存，避免一次超时把后续 15 秒的读取都钉死在错误上。
        if (mysteryShopInflight === task) mysteryShopInflight = null;
        throw err;
    }
}

async function purchaseMysteryOffer(npcIdInput: unknown, options: { autoPolicy?: any } = {}): Promise<any> {
    const npcId = positiveInteger(npcIdInput, 'INVALID_MYSTERY_NPC_ID', 'npcId');
    return serializePurchase(async () => {
        // 购买前的校验要读实时商品，不能用 15 秒缓存，否则可能对着已下架的商品下单。
        const before = await getMysteryShop(true);
        const offer = before.npc;
        if (!before.active || !offer || offer.id !== npcId) {
            throw businessError('MYSTERY_OFFER_STALE', 'Mystery shop offer is no longer available');
        }
        if (options.autoPolicy) {
            const evaluation = evaluateMysteryOffer(offer, options.autoPolicy);
            if (!evaluation.eligible) {
                const error: any = businessError('MYSTERY_AUTO_POLICY_CHANGED', 'Mystery shop offer no longer matches auto-buy rules');
                error.skipBuyReason = evaluation.skipBuyReason;
                error.shop = before;
                throw error;
            }
        }
        if (offer.price.balance !== null && offer.price.balance < offer.price.count) {
            throw businessError('INSUFFICIENT_BALANCE', 'Insufficient currency balance');
        }

        // 无回包请求：显式归因会随「已发送」时间戳进入最近请求列表，推送到达时仍能归因。
        const source = getLedgerSource();
        const prefix = source || '神秘商人';
        const mode = source ? 'auto' : 'manual';
        const rewardName = offer.reward.name || `物品 #${offer.reward.id}`;
        const priceName = offer.price.name || `物品 #${offer.price.id}`;
        await mysteryShopService.buy(npcId, {
            key: `mystery_shop.${mode}.buy:${offer.reward.id}`,
            label: `${prefix} 已购买「${rewardName}」×${offer.reward.count}（${priceName} ${offer.price.count}）`,
            summary: `${prefix} 购买「${rewardName}」`,
            method: 'MysteryShopService.Buy',
            direction: 'out',
        });
        // 下单后必须绕过缓存读真实状态，否则会拿到下单前的快照误判「未确认」。
        const shop = await getMysteryShop(true);
        if (shop.active && shop.npc?.id === npcId && shop.npc.reward.count >= offer.reward.count) {
            throw businessError('MYSTERY_PURCHASE_NOT_CONFIRMED', 'Mystery shop purchase was not confirmed');
        }
        return {
            purchase: {
                npcId,
                reward: offer.reward,
                price: offer.price,
                originalPrice: offer.originalPrice,
                discountPercent: offer.discountPercent,
            },
            shop,
        };
    });
}

/**
 * 狗粮在售清单（看护自动化用，只读）。
 *
 * 官方小程序的狗粮在「商城」里卖，MallGoods 自带奖励物品与币种（price.id），
 * 可以严格筛出「金币(1001) + 奖励含 1/3/5 天狗粮」的商品，不需要猜币种。
 * ShopService 各商店的狗粮动态商品作为回退一并合入（币种由 Goods.price_id 决定）。
 */
const DOG_FOOD_ITEM_IDS = new Set([90004, 90005, 90006]);
/** 只读扫描这些商城分页找狗粮；purchaseMallProduct 只允许买 1/4/5。 */
const DOG_FOOD_MALL_SLOTS = [1, 2, 3, 4, 5, 6];
const DOG_FOOD_PURCHASABLE_SLOTS = new Set([1, 4, 5]);

async function getDogFoodOffers(): Promise<any[]> {
    const offers: any[] = [];
    for (const slotType of DOG_FOOD_MALL_SLOTS) {
        let catalog: any;
        try { catalog = await getMallCatalog(slotType, 0); } catch { continue; }
        for (const goods of (catalog?.goods || [])) {
            const reward = (goods?.rewards || []).find((item: any) => DOG_FOOD_ITEM_IDS.has(Math.max(0, toNum(item?.id))));
            if (!reward) continue;
            offers.push({
                source: 'mall',
                shopId: slotType,
                goodsId: Math.max(0, toNum(goods?.id)),
                itemId: Math.max(0, toNum(reward?.id)),
                itemCount: Math.max(1, toNum(reward?.count)),
                currencyId: Math.max(0, toNum(goods?.price?.id)),
                price: Math.max(0, toNum(goods?.price?.count)),
                balance: goods?.price?.balance ?? null,
                unlocked: goods?.purchasable === true,
                canPurchase: DOG_FOOD_PURCHASABLE_SLOTS.has(slotType),
                limitCount: Math.max(0, toNum(goods?.limit?.max)),
                bought: Math.max(0, toNum(goods?.limit?.bought)),
            });
        }
    }
    try {
        const shopOffers = await require('./skin-shop').getDogFoodShop();
        for (const offer of (shopOffers || [])) offers.push({ ...offer, source: 'shop' });
    } catch { /* 商店读取失败不影响商城清单 */ }
    return offers;
}

module.exports = {
    getPropsShop,
    purchaseProps,
    getMallCatalog,
    purchaseMallProduct,
    getDogFoodOffers,
    getMysteryShop,
    resetMysteryShopCacheForTest,
    purchaseMysteryOffer,
    getRareShop,
    refreshRareShop,
    purchaseRareShop,
};
