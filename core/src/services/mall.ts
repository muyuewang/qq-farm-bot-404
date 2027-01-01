export {};
const { Buffer } = require('node:buffer');
/**
 * 商城自动购买
 */

const { sendMsgAsync, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { toNum, log, sleep, getSystemDateKey } = require('../utils/utils');
const { buildLedgerAttribution } = require('../utils/ledger-attribution');
const { getItemById } = require('../config/gameConfig');

const ORGANIC_FERTILIZER_MALL_GOODS_ID: number = 1002;
const INORGANIC_FERTILIZER_MALL_GOODS_ID: number = 1003;
/** 自动买肥只接受点券(1002)计价的商品；商城报价里的 Item.id 才是币种。 */
const FERTILIZER_COUPON_ITEM_ID: number = 1002;
const BUY_COOLDOWN_MS: number = 10 * 60 * 1000;
const MAX_ROUNDS: number = 100;
const BUY_PER_ROUND: number = 10;
const FREE_GIFTS_DAILY_KEY: string = 'mall_free_gifts';
// 只读商城分页探测时，不开放的分页会回 1031002「商品不可购买」；
// 调用方（如宠物看护扫描 DOG_FOOD_MALL_SLOTS）本就按「跳过该分页」处理，
// 登记为预期错误码避免每轮在日志里打一条原始协议告警。
const MALL_GOODS_NOT_PURCHASABLE_CODE: number = 1031002;

let lastBuyAt: number = 0;
let buyDoneDateKey: string = '';
let buyLastSuccessAt: number = 0;
let buyPausedNoGoldDateKey: string = '';
let freeGiftDoneDateKey: string = '';
let freeGiftLastAt: number = 0;
let freeGiftLastCheckAt: number = 0;

async function getMallListBySlotType(slotType: number = 1, subSlotType: number = 0): Promise<any> {
    const body: Uint8Array = types.GetMallListBySlotTypeRequest.encode(types.GetMallListBySlotTypeRequest.create({
        slot_type: Number(slotType) || 1,
        is_manual_open: Number(subSlotType) === 1,
        global_scene_id: 1,
    })).finish();
    const { body: replyBody } = await sendMsgAsync(
        'gamepb.mallpb.MallService',
        'GetMallListBySlotType',
        body,
        { expectedErrorCodes: [MALL_GOODS_NOT_PURCHASABLE_CODE] },
    );
    return types.GetMallListBySlotTypeResponse.decode(replyBody);
}

async function purchaseMallGoods(goodsId: number, count: number = 1, attribution?: any): Promise<any> {
    const body: Uint8Array = types.PurchaseRequest.encode(types.PurchaseRequest.create({
        goods_id: Number(goodsId) || 0,
        count: Number(count) || 1,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.mallpb.MallService', 'Purchase', body, attribution ? { ledgerAttribution: attribution } : undefined);
    const reply = types.PurchaseResponse.decode(replyBody);
    if (reply.success !== true) throw new Error('商城未确认购买成功，请刷新核对');
    return reply;
}

/** 商城自动买化肥时的流水归因：商品名取配置里的 reward（拿不到时回退为「化肥」）。 */
function mallGoodsAttribution(goods: any, goodsId: number, count: number, singlePrice: number): any {
    const reward = Array.isArray(goods?.reward_items) && goods.reward_items[0] ? goods.reward_items[0] : null;
    const rewardId = toNum(reward?.id ?? reward?.item_id);
    const goodsName = String(getItemById(rewardId)?.name || '').trim() || '化肥';
    const currencyName = String(getItemById(mallPriceCurrencyId(goods))?.name || '').trim() || '货币';
    const price = singlePrice > 0 ? singlePrice * count : 0;
    return buildLedgerAttribution({
        domain: 'mall',
        defaultSource: '商城',
        action: 'auto_buy_fertilizer',
        goodsId: rewardId || goodsId,
        detail: price > 0 ? `已购买「${goodsName}」×${count}（${currencyName} ${price}）` : `已购买「${goodsName}」×${count}`,
        summaryAction: `购买「${goodsName}」`,
        method: 'MallService.Purchase',
        direction: 'out',
    });
}

async function getMallGoodsList(slotType: number = 1): Promise<any[]> {
    const mall: any = await getMallListBySlotType(slotType);
    const raw: any[] = Array.isArray(mall && mall.goods_list) ? mall.goods_list : [];
    return raw.flatMap((entry: any) => {
        if (!Buffer.isBuffer(entry) && !(entry instanceof Uint8Array)) return entry ? [entry] : [];
        try {
            return [types.MallGoods.decode(entry)];
        } catch {
            return [];
        }
    });
}

function parseMallPriceValue(priceField: any): number {
    if (priceField == null) return 0;
    if (typeof priceField === 'number') return Math.max(0, Math.floor(priceField));
    if (typeof priceField === 'object' && !Buffer.isBuffer(priceField) && !(priceField instanceof Uint8Array)) {
        return Math.max(0, Math.floor(toNum(priceField.count)));
    }
    const bytes: Buffer = Buffer.isBuffer(priceField) ? priceField : Buffer.from(priceField || []);
    if (!bytes.length) return 0;
    // 从 bytes 中读取 field=2 的 varint 作为价格
    let idx: number = 0;
    let parsed: number = 0;
    while (idx < bytes.length) {
        const key: number = bytes[idx++];
        const field: number = key >> 3;
        const wire: number = key & 0x07;
        if (wire !== 0) break;
        let val: number = 0;
        let shift: number = 0;
        while (idx < bytes.length) {
            const b: number = bytes[idx++];
            val |= (b & 0x7F) << shift;
            if ((b & 0x80) === 0) break;
            shift += 7;
        }
        if (field === 2) parsed = val;
    }
    return Math.max(0, Math.floor(parsed || 0));
}

/** 只认已解码的商城报价对象；未解码的二进制报价无法确认币种，自动购买一律不下单。 */
function mallPriceCurrencyId(goods: any): number {
    const price = goods?.price;
    if (!price || typeof price !== 'object' || Buffer.isBuffer(price) || price instanceof Uint8Array) return 0;
    return Math.max(0, Math.floor(toNum(price.id ?? price.item_id)));
}

/** 点券余额来自登录背包与 ItemNotify 推送的运行时状态，不是配置项。 */
function currentCouponBalance(): number {
    return Math.max(0, toNum((getUserState() || {}).coupon));
}

/** 币种或单价未确认时返回 null，避免对着改过计价方式或读不出报价的商品下单。 */
function fertilizerQuote(goods: any): number | null {
    const currencyId = mallPriceCurrencyId(goods);
    const price = parseMallPriceValue(goods?.price);
    return currencyId === FERTILIZER_COUPON_ITEM_ID && price > 0 ? price : null;
}

function findOrganicFertilizerMallGoods(goodsList: any[]): any {
    const list: any[] = Array.isArray(goodsList) ? goodsList : [];
    return list.find((g: any) => toNum(g && g.goods_id) === ORGANIC_FERTILIZER_MALL_GOODS_ID) || null;
}

function findInorganicFertilizerMallGoods(goodsList: any[]): any {
    const list: any[] = Array.isArray(goodsList) ? goodsList : [];
    return list.find((g: any) => toNum(g && g.goods_id) === INORGANIC_FERTILIZER_MALL_GOODS_ID) || null;
}

function findFertilizerMallGoods(goodsList: any[], type: string = 'organic'): any {
    if (type === 'normal') {
        return findInorganicFertilizerMallGoods(goodsList);
    }
    return findOrganicFertilizerMallGoods(goodsList);
}

async function autoBuyOrganicFertilizerViaMall(): Promise<number> {
    const goodsList: any[] = await getMallGoodsList(1);
    const goods: any = findOrganicFertilizerMallGoods(goodsList);
    if (!goods) return 0;

    const goodsId: number = toNum(goods.goods_id);
    if (goodsId <= 0) return 0;
    const singlePrice: number | null = fertilizerQuote(goods);
    if (singlePrice === null) {
        log('商城', '有机肥报价币种或单价未确认，跳过自动购买', {
            module: 'warehouse', event: '购买化肥', result: 'skip', goodsId,
        });
        return 0;
    }
    let coupon: number = currentCouponBalance();
    if (coupon < singlePrice) {
        buyPausedNoGoldDateKey = getSystemDateKey();
        log('商城', '点券余额不足或未确认，跳过自动购买化肥', {
            module: 'warehouse', event: '购买化肥', result: 'skip', coupon, singlePrice,
        });
        return 0;
    }
    let totalBought: number = 0;
    let perRound: number = Math.max(1, Math.min(BUY_PER_ROUND, Math.floor(coupon / singlePrice)));

    for (let i = 0; i < MAX_ROUNDS; i++) {
        if (coupon < singlePrice) {
            buyPausedNoGoldDateKey = getSystemDateKey();
            break;
        }
        try {
            await purchaseMallGoods(goodsId, perRound, mallGoodsAttribution(goods, goodsId, perRound, singlePrice));
            totalBought += perRound;
            coupon = Math.max(0, coupon - (singlePrice * perRound));
            if (coupon < singlePrice) break;
            await sleep(120);
        } catch (e: any) {
            const msg: string = String((e && e.message) || '');
            log('商城', `购买化肥失败: ${msg}`, {
                module: 'warehouse',
                event: '购买化肥',
                result: 'error',
                error: msg,
            });
            if (msg.includes('余额不足') || msg.includes('点券不足') || msg.includes('code=1000019')) {
                if (perRound > 1) {
                    perRound = 1;
                    continue;
                }
                buyPausedNoGoldDateKey = getSystemDateKey();
            }
            break;
        }
    }

    if (totalBought > 0) {
        log('商城', `购买化肥成功，共购买 ${totalBought} 个`, {
            module: 'warehouse',
            event: '购买化肥',
            result: 'ok',
            count: totalBought,
            type: 'organic',
        });
    }

    return totalBought;
}

async function autoBuyFertilizerViaMall(type: string = 'organic', targetCount: number = 0, propagateErrors: boolean = false): Promise<number> {
    log('商城', `开始购买化肥, 类型: ${type === 'normal' ? '无机化肥' : '有机化肥'}, 数量: ${targetCount || '不限'}`, {
        module: 'warehouse',
        event: '购买化肥',
        type,
        targetCount,
    });

    const goodsList: any[] = await getMallGoodsList(1);
    const goods: any = findFertilizerMallGoods(goodsList, type);
    if (!goods) {
        log('商城', `未找到化肥商品`, {
            module: 'warehouse',
            event: '购买化肥',
            result: 'error',
            type,
            error: '商品不存在',
        });
        return 0;
    }

    const goodsId: number = toNum(goods.goods_id);
    if (goodsId <= 0) return 0;
    const singlePrice: number | null = fertilizerQuote(goods);
    if (singlePrice === null) {
        log('商城', '化肥报价币种或单价未确认，跳过自动购买', {
            module: 'warehouse', event: '购买化肥', result: 'skip', goodsId, type,
        });
        return 0;
    }
    let coupon: number = currentCouponBalance();
    if (coupon < singlePrice) {
        buyPausedNoGoldDateKey = getSystemDateKey();
        log('商城', '点券余额不足或未确认，跳过自动购买化肥', {
            module: 'warehouse', event: '购买化肥', result: 'skip', coupon, singlePrice, type,
        });
        return 0;
    }
    let totalBought: number = 0;
    let perRound: number = Math.max(1, Math.min(BUY_PER_ROUND, Math.floor(coupon / singlePrice)));

    log('商城', `准备购买化肥: goodsId=${goodsId}, 单价=${singlePrice}`, {
        module: 'warehouse',
        event: '购买化肥',
        goodsId,
        singlePrice,
        coupon,
        perRound,
    });

    const remainingToBuy: number = targetCount > 0 ? targetCount : Infinity;

    for (let i = 0; i < MAX_ROUNDS; i++) {
        if (targetCount > 0 && totalBought >= remainingToBuy) break;
        if (coupon < singlePrice) {
            buyPausedNoGoldDateKey = getSystemDateKey();
            break;
        }
        const buyCount: number = targetCount > 0 ? Math.min(perRound, remainingToBuy - totalBought) : perRound;
        try {
            await purchaseMallGoods(goodsId, buyCount, mallGoodsAttribution(goods, goodsId, buyCount, singlePrice));
            totalBought += buyCount;
            coupon = Math.max(0, coupon - (singlePrice * buyCount));
            if (coupon < singlePrice) break;
            await sleep(120);
        } catch (e: any) {
            const msg: string = String((e && e.message) || '');
            log('商城', `购买化肥失败: ${msg}`, {
                module: 'warehouse',
                event: '购买化肥',
                result: 'error',
                error: msg,
                type,
            });
            if (msg.includes('余额不足') || msg.includes('点券不足') || msg.includes('code=1000019')) {
                if (perRound > 1) {
                    perRound = 1;
                    continue;
                }
                buyPausedNoGoldDateKey = getSystemDateKey();
            }
            if (propagateErrors) throw e;
            break;
        }
    }

    if (totalBought > 0) {
        log('商城', `购买化肥成功，共购买 ${totalBought} 个`, {
            module: 'warehouse',
            event: '购买化肥',
            result: 'ok',
            count: totalBought,
            type,
        });
    }

    return totalBought;
}

async function autoBuyOrganicFertilizer(force: boolean = false): Promise<number> {
    const now: number = Date.now();
    if (!force && now - lastBuyAt < BUY_COOLDOWN_MS) return 0;
    lastBuyAt = now;

    try {
        const totalBought: number = await autoBuyOrganicFertilizerViaMall();
        if (totalBought > 0) {
            buyDoneDateKey = getSystemDateKey();
            buyLastSuccessAt = Date.now();
            log('商城', `自动购买有机化肥 x${totalBought}`, {
                module: 'warehouse',
                event: '购买化肥',
                result: 'ok',
                count: totalBought,
            });
        }
        return totalBought;
    } catch {
        return 0;
    }
}

async function autoBuyFertilizer(force: boolean = false, type: string = 'organic', targetCount: number = 0, propagateErrors: boolean = false): Promise<number> {
    const now: number = Date.now();
    if (!force && now - lastBuyAt < BUY_COOLDOWN_MS) return 0;
    lastBuyAt = now;

    try {
        const totalBought: number = await autoBuyFertilizerViaMall(type, targetCount, propagateErrors);
        if (totalBought > 0) {
            buyDoneDateKey = getSystemDateKey();
            buyLastSuccessAt = Date.now();
            const typeName: string = type === 'normal' ? '无机化肥' : '有机化肥';
            log('商城', `自动购买${typeName} x${totalBought}`, {
                module: 'warehouse',
                event: '购买化肥',
                result: 'ok',
                count: totalBought,
                type,
            });
        }
        return totalBought;
    } catch (error) {
        if (propagateErrors) throw error;
        return 0;
    }
}

function isDoneTodayByKey(key: string): boolean {
    return String(key || '') === getSystemDateKey();
}

async function buyFreeGifts(force: boolean = false): Promise<number> {
    const now: number = Date.now();
    if (!force && isDoneTodayByKey(freeGiftDoneDateKey)) return 0;
    if (!force && now - freeGiftLastCheckAt < BUY_COOLDOWN_MS) return 0;
    freeGiftLastCheckAt = now;

    try {
        const goods: any[] = await getMallGoodsList(1);
        const free: any[] = goods.filter((g: any) => !!g && g.is_free === true && g.is_available === true && !g.ad_only && !g.share?.share_only && toNum(g.price?.count) === 0 && Number(g.goods_id || 0) > 0);
        if (!free.length) {
            freeGiftDoneDateKey = getSystemDateKey();
            log('商城', '今日暂无可领取免费礼包', {
                module: 'task',
                event: FREE_GIFTS_DAILY_KEY,
                result: 'none',
            });
            return 0;
        }

        let bought: number = 0;
        for (const g of free) {
            try {
                // 免费礼包金额为 0，不产生货币变动；仍显式标注，避免被别的在途写请求抢走归因。
                await purchaseMallGoods(Number(g.goods_id || 0), 1, buildLedgerAttribution({
                    domain: 'mall',
                    defaultSource: '商城',
                    action: 'free_gift',
                    goodsId: Number(g.goods_id || 0),
                    detail: '领取商城免费礼包',
                    summaryAction: '领取商城免费礼包',
                    method: 'MallService.Purchase',
                    // 免费礼包不动四币，不能拿去解释其它请求的余额变化
                    direction: 'none',
                }));
                bought += 1;
            } catch {
                // 单个失败跳过
            }
        }
        freeGiftDoneDateKey = getSystemDateKey();
        if (bought > 0) {
            freeGiftLastAt = Date.now();
            log('商城', `自动购买免费礼包 x${bought}`, {
                module: 'task',
                event: FREE_GIFTS_DAILY_KEY,
                result: 'ok',
                count: bought,
            });
        } else {
            log('商城', '本次未成功领取免费礼包', {
                module: 'task',
                event: FREE_GIFTS_DAILY_KEY,
                result: 'none',
            });
        }
        return bought;
    } catch (e: any) {
        log('商城', `领取免费礼包失败: ${e.message}`, {
            module: 'task',
            event: FREE_GIFTS_DAILY_KEY,
            result: 'error',
        });
        return 0;
    }
}

async function checkAndBuyFertilizerByThreshold(type: string, count: number, thresholdHours: number, propagateErrors: boolean = false): Promise<any> {
    const { getBag, getBagItems, getContainerHoursFromBagItems } = require('./warehouse');

    if (count <= 0 || thresholdHours <= 0) {
        return { bought: 0, message: '参数无效' };
    }

    try {
        const bagReply: any = await getBag();
        const bagItems: any[] = getBagItems(bagReply);
        const containerHours: { normal: number; organic: number } = getContainerHoursFromBagItems(bagItems);

        const currentHours: number = type === 'normal' ? containerHours.normal : containerHours.organic;
        const typeName: string = type === 'normal' ? '无机化肥' : '有机化肥';

        log('商城', `检测${typeName}容器: 剩余 ${currentHours.toFixed(1)} 小时，阈值 ${thresholdHours} 小时`, {
            module: 'mall',
            event: 'check_fertilizer',
            type,
            currentHours,
            thresholdHours,
        });

        if (currentHours < thresholdHours) {
            const bought: number = await autoBuyFertilizer(true, type, count, propagateErrors);
            return { bought, currentHours, thresholdHours, needed: true };
        }

        return { bought: 0, currentHours, thresholdHours, needed: false };
    } catch (e: any) {
        log('商城', `检测化肥容器失败: ${e.message}`, {
            module: 'mall',
            event: 'check_fertilizer',
            result: 'error',
            error: e.message,
        });
        if (propagateErrors) throw e;
        return { bought: 0, error: e.message };
    }
}

async function checkAndBuyFertilizerBoth(options: any, propagateErrors: boolean = false): Promise<any> {
    const { getBag, getBagItems, getContainerHoursFromBagItems } = require('./warehouse');
    const { sleep } = require('../utils/utils');

    const {
        buyOrganic = false,
        buyNormal = false,
        organicCount = 0,
        organicThresholdHours = 0,
        normalCount = 0,
        normalThresholdHours = 0,
    } = options || {};

    const result: any = {
        organicBought: 0,
        normalBought: 0,
        organicCurrentHours: 0,
        normalCurrentHours: 0,
    };

    if (!buyOrganic && !buyNormal) {
        return result;
    }

    try {
        const bagReply: any = await getBag();
        const bagItems: any[] = getBagItems(bagReply);
        const containerHours: { normal: number; organic: number } = getContainerHoursFromBagItems(bagItems);

        result.organicCurrentHours = containerHours.organic;
        result.normalCurrentHours = containerHours.normal;

        // 优先购买有机化肥
        if (buyOrganic && organicCount > 0 && organicThresholdHours > 0) {
            log('商城', `检测有机化肥容器: 剩余 ${containerHours.organic.toFixed(1)} 小时，阈值 ${organicThresholdHours} 小时`, {
                module: 'mall',
                event: 'check_fertilizer_organic',
                currentHours: containerHours.organic,
                thresholdHours: organicThresholdHours,
            });

            if (containerHours.organic < organicThresholdHours) {
                result.organicBought = await autoBuyFertilizer(true, 'organic', organicCount, propagateErrors);
            }
        }

        // 如果同时购买两种化肥，添加随机延迟
        if (buyOrganic && buyNormal && result.organicBought > 0) {
            const delay: number = 1000 + Math.random() * 1000; // 1000-2000ms
            await sleep(delay);
        }

        // 购买无机化肥
        if (buyNormal && normalCount > 0 && normalThresholdHours > 0) {
            log('商城', `检测无机化肥容器: 剩余 ${containerHours.normal.toFixed(1)} 小时，阈值 ${normalThresholdHours} 小时`, {
                module: 'mall',
                event: 'check_fertilizer_normal',
                currentHours: containerHours.normal,
                thresholdHours: normalThresholdHours,
            });

            if (containerHours.normal < normalThresholdHours) {
                result.normalBought = await autoBuyFertilizer(true, 'normal', normalCount, propagateErrors);
            }
        }

        return result;
    } catch (e: any) {
        log('商城', `检测化肥容器失败: ${e.message}`, {
            module: 'mall',
            event: 'check_fertilizer',
            result: 'error',
            error: e.message,
        });
        if (propagateErrors) throw e;
        return { ...result, error: e.message };
    }
}

module.exports = {
    getMallListBySlotType,
    getMallGoodsList,
    purchaseMallGoods,
    parseMallPriceValue,
    autoBuyOrganicFertilizer,
    autoBuyFertilizer,
    checkAndBuyFertilizerByThreshold,
    checkAndBuyFertilizerBoth,
    buyFreeGifts,
    getFertilizerBuyDailyState: () => ({
        key: 'fertilizer_buy',
        doneToday: buyDoneDateKey === getSystemDateKey(),
        pausedNoGoldToday: buyPausedNoGoldDateKey === getSystemDateKey(),
        lastSuccessAt: buyLastSuccessAt,
    }),
    getFreeGiftDailyState: () => ({
        key: FREE_GIFTS_DAILY_KEY,
        doneToday: freeGiftDoneDateKey === getSystemDateKey(),
        lastCheckAt: freeGiftLastCheckAt,
        lastClaimAt: freeGiftLastAt,
    }),
};
