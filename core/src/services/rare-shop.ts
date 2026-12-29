export {};
/**
 * 稀有商店（游戏内「商店 → 稀有」，shop_id=8）。
 *
 * 协议来自抓包：
 * - ShopService.RefreshShopInfo({ shop_id: 8 }) 读当前 4 格货架；
 * - IaaService.RequestAd({ ad_unit_id: 10002, scene: 1 }) → ReportAd({ token, result: 0 })
 *   → 服务端刷新货架（status 增加、库存补满）并推送 RefreshShopRefreshedNotify；
 *   每期看广告刷新仅一次，次数用完时 RequestAd 返回 1004019；
 * - ShopService.RefreshShopBuy({ shop_id: 8, source: 货架 status, index, count }) 购买。
 *   status/source：1=普通货架，2=看广告刷新后的货架（2026-12-18 微信抓包，
 *   看广告推送 source=2 后 RefreshShopInfo.status=2，购买请求 source 必须同为 2，否则参数错误）。
 *
 * 所有写操作串行，避免并发请求撞上同一份货架状态。
 */

const { sendMsgAsync, networkEvents } = require('../utils/network');
const { types } = require('../utils/proto');
const { toLong, toNum, sleep, log } = require('../utils/utils');

const SHOP_SERVICE = 'gamepb.shoppb.ShopService';
const IAA_SERVICE = 'gamepb.iaapb.IaaService';
const RARE_SHOP_ID = 8;
const AD_UNIT_ID = 10002;
const AD_SCENE = 1;
const AD_PERIOD_USED_CODE = 1004019;
const AD_NOT_COMPLETED_CODE = 1044006;
const AD_REFRESH_POLL_INTERVAL_MS = 500;
const AD_REFRESH_TIMEOUT_MS = 12_000;
const BUY_SOURCE = 1;

let operationTail: Promise<void> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = operationTail.then(operation, operation);
    operationTail = result.then(() => undefined, () => undefined);
    return result;
}

function resolveBuySource(shop: any): number {
    const status = Math.max(0, Number(shop?.status) || 0);
    return status || BUY_SOURCE;
}

function businessError(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

function decodeShop(reply: any): any {
    const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
    return {
        status: toNum(reply?.status),
        goods: goods.map((item: any) => ({
            index: toNum(item?.index),
            itemId: toNum(item?.item_id),
            // 抓包（2026-12-04 22:34）：item_count 是这一格**剩余可买颗数**（买完变 0），
            // bought_count 是该格**限购总颗数**（买前买后都不变），price 是**单颗单价**。
            // 例：紫薇 item_count=3 / bought_count=3 / price=40000，整格买完扣 120000。
            remaining: toNum(item?.item_count),
            totalLimit: toNum(item?.bought_count),
            priceId: toNum(item?.price_id),
            price: toNum(item?.price),
            discount: String(item?.discount || ''),
        })),
        refreshOptions: (Array.isArray(reply?.refresh_options) ? reply.refresh_options : []).map((option: any) => ({
            id: toNum(option?.id),
            count: toNum(option?.count),
            costId: toNum(option?.cost?.id),
            costCount: toNum(option?.cost?.count),
        })),
        nextRefreshTime: toNum(reply?.rotation?.next_refresh_time),
        adRemaining: toNum(reply?.ad_remaining),
        adUnitId: toNum(reply?.ad_unit_id) || AD_UNIT_ID,
    };
}

const SHOP_NOT_OPEN_CODE = 1004015;

async function getShopInfo(): Promise<any> {
    const body = types.RefreshShopInfoRequest.encode(types.RefreshShopInfoRequest.create({
        shop_id: toLong(RARE_SHOP_ID),
    })).finish();
    const { body: replyBody } = await sendMsgAsync(SHOP_SERVICE, 'RefreshShopInfo', body, {
        expectedErrorCodes: [SHOP_NOT_OPEN_CODE],
    });
    return decodeShop(types.RefreshShopInfoReply.decode(replyBody));
}

function mapAdError(error: any): never {
    const code = Number(error?.code);
    if (code === AD_PERIOD_USED_CODE) {
        throw businessError('RARE_SHOP_AD_PERIOD_USED', '本周期看广告刷新次数已用完，下一轮货架刷新后再试');
    }
    if (code === AD_NOT_COMPLETED_CODE) {
        throw businessError('RARE_SHOP_AD_NOT_COMPLETED', '广告未观看完成，无法自动刷新稀有商店；请手动观看广告或关闭自动刷新');
    }
    throw error;
}

async function requestAd(): Promise<{ token: string; extra: string; adUnit: string }> {
    const body = types.RequestAdRequest.encode(types.RequestAdRequest.create({
        ad_unit_id: toLong(AD_UNIT_ID),
        scene: toLong(AD_SCENE),
    })).finish();
    let replyBody: Buffer;
    try {
        ({ body: replyBody } = await sendMsgAsync(IAA_SERVICE, 'RequestAd', body));
    } catch (error: any) {
        mapAdError(error);
    }
    const reply = types.RequestAdReply.decode(replyBody!);
    const token = String(reply?.token || '');
    if (!token) throw businessError('RARE_SHOP_AD_TOKEN_MISSING', '广告凭据为空，无法刷新稀有商店');
    return {
        token,
        extra: String(reply?.extra || ''),
        adUnit: String(reply?.ad_unit || ''),
    };
}

async function reportAd(token: string, result = 0): Promise<{ success: boolean }> {
    const body = types.ReportAdRequest.encode(types.ReportAdRequest.create({
        token,
        result: toLong(result),
    })).finish();
    let replyBody: Buffer;
    try {
        ({ body: replyBody } = await sendMsgAsync(IAA_SERVICE, 'ReportAd', body));
    } catch (error: any) {
        mapAdError(error);
    }
    const reply = types.ReportAdReply.decode(replyBody!);
    return { success: reply?.success === true };
}

function goodsSignature(shop: any): string {
    return (Array.isArray(shop?.goods) ? shop.goods : [])
        .map((item: any) => `${item.index}:${item.itemId}:${item.remaining}:${item.priceId}:${item.price}`)
        .join('|');
}

function shopRefreshed(before: any, after: any): boolean {
    if (!after) return false;
    if (Number(after.status) !== Number(before?.status)) return true;
    if (Number(after.nextRefreshTime) !== Number(before?.nextRefreshTime)) return true;
    return goodsSignature(after) !== goodsSignature(before);
}

/**
 * 看广告刷新稀有货架：RequestAd(scene=1) 领凭据 → ReportAd(token, result=0) →
 * 等待服务端换架（RefreshShopRefreshedNotify 推送或重新查询看到 status 变化 / 货架补满）。
 * 每期次数用完后 RequestAd 返回 1004019，映射为 RARE_SHOP_AD_PERIOD_USED。
 */
async function refreshWithAd(options: { timeoutMs?: number; pollIntervalMs?: number } = {}): Promise<any> {
    const timeoutMs = Math.max(0, Number(options.timeoutMs) || AD_REFRESH_TIMEOUT_MS);
    const pollIntervalMs = Math.max(10, Number(options.pollIntervalMs) || AD_REFRESH_POLL_INTERVAL_MS);
    return serialize(async () => {
        const before = await getShopInfo();
        let pushed = 0;
        const onRefreshed = () => { pushed++; };
        if (networkEvents && typeof networkEvents.on === 'function') {
            networkEvents.on('rareShopRefreshed', onRefreshed);
        }
        try {
            const ad = await requestAd();
            log('稀有商店', `已领广告凭据 scene=${AD_SCENE} token=${ad.token.slice(0, 8)}…${ad.extra || ad.adUnit ? '（含票据）' : ''}`, {
                module: 'shop', event: '稀有商店广告刷新', result: 'request',
            });
            const report = await reportAd(ad.token, 0);
            if (!report.success) {
                throw businessError('RARE_SHOP_AD_REPORT_FAILED', '广告观看未确认，稀有商店尚未刷新');
            }
            const deadline = Date.now() + timeoutMs;
            let after = await getShopInfo();
            while (!shopRefreshed(before, after) && pushed <= 0 && Date.now() < deadline) {
                await sleep(pollIntervalMs);
                after = await getShopInfo();
            }
            if (!shopRefreshed(before, after)) {
                throw businessError('RARE_SHOP_AD_NOT_CONFIRMED',
                    '广告上报已返回成功，但服务端暂未换架；请稍后点击「重新读取」确认（本周期刷新次数可能已被使用）');
            }
            log('稀有商店', `看广告刷新成功：status ${before.status} → ${after.status}，货架已补满`, {
                module: 'shop', event: '稀有商店广告刷新', result: 'success',
            });
            return after;
        } finally {
            if (networkEvents && typeof networkEvents.removeListener === 'function') {
                networkEvents.removeListener('rareShopRefreshed', onRefreshed);
            }
        }
    });
}

/**
 * 购买指定货架位。expected 用于购买前复核，抓包中的货架很便宜，
 * 一旦价格/物品/数量与页面展示不一致就拒绝下单。
 */
async function buySlot(indexInput: unknown, countInput: unknown, expected?: any, ledgerAttribution?: any): Promise<any> {
    const index = Number(indexInput);
    const count = Number(countInput);
    if (!Number.isSafeInteger(index) || index <= 0) throw businessError('INVALID_RARE_SHOP_SLOT', '货架位无效');
    if (!Number.isSafeInteger(count) || count <= 0 || count > 999) throw businessError('INVALID_RARE_SHOP_COUNT', '购买数量无效');

    return serialize(async () => {
        const before = await getShopInfo();
        const slot = before.goods.find((item: any) => item.index === index);
        if (!slot) throw businessError('RARE_SHOP_SLOT_STALE', '稀有种子已下架，请刷新后重试');
        if (expected) {
            const wantedItemId = Number(expected.itemId ?? expected.item_id);
            const wantedPriceId = Number(expected.priceId ?? expected.price_id);
            const wantedPrice = Number(expected.price);
            if (wantedItemId > 0 && wantedItemId !== slot.itemId) throw businessError('RARE_SHOP_SLOT_STALE', '稀有种子已变化，请刷新后重试');
            if (wantedPriceId > 0 && wantedPriceId !== slot.priceId) throw businessError('RARE_SHOP_PRICE_CHANGED', '币种已变化，请刷新后重试');
            if (Number.isFinite(wantedPrice) && wantedPrice >= 0 && wantedPrice !== slot.price) throw businessError('RARE_SHOP_PRICE_CHANGED', '价格已变化，请刷新后重试');
        }
        if (slot.remaining <= 0 || slot.priceId <= 0 || slot.price < 0 || slot.itemId <= 0) {
            throw businessError(slot.remaining <= 0 && slot.itemId > 0 ? 'RARE_SHOP_SOLD_OUT' : 'RARE_SHOP_SLOT_INVALID',
                slot.remaining <= 0 && slot.itemId > 0 ? '该稀有种子已售罄' : '货架数据不完整，请刷新后重试');
        }
        // 每次购买 1 颗种子，可买数量以「剩余库存」为准；限购总数只作上限兜底。
        if (count > slot.remaining) {
            throw businessError('RARE_SHOP_LIMIT_EXCEEDED', `该稀有种子仅剩 ${slot.remaining} 颗`);
        }
        if (slot.totalLimit > 0 && count > slot.totalLimit) {
            throw businessError('RARE_SHOP_LIMIT_EXCEEDED', `该稀有种子限购 ${slot.totalLimit} 颗`);
        }

        const body = types.RefreshShopBuyRequest.encode(types.RefreshShopBuyRequest.create({
            shop_id: toLong(RARE_SHOP_ID),
            source: toLong(resolveBuySource(before)),
            index: toLong(index),
            count: toLong(count),
        })).finish();
        const { body: replyBody } = await sendMsgAsync(SHOP_SERVICE, 'RefreshShopBuy', body,
            ledgerAttribution ? { ledgerAttribution } : undefined);
        const reply = types.RefreshShopBuyReply.decode(replyBody);
        const got = reply?.get_item || {};
        if (Number(got.id) !== slot.itemId) {
            throw businessError('RARE_SHOP_BUY_MISMATCH', '购买结果与货架不符，请打开背包确认');
        }
        return {
            goods: {
                index: toNum(reply?.goods?.index),
                itemId: toNum(reply?.goods?.item_id),
                remaining: toNum(reply?.goods?.item_count),
                totalLimit: toNum(reply?.goods?.bought_count),
                priceId: toNum(reply?.goods?.price_id),
                price: toNum(reply?.goods?.price),
            },
            itemId: toNum(got.id),
            itemCount: toNum(got.count),
            costId: toNum(reply?.cost_item?.id),
            costCount: toNum(reply?.cost_item?.count),
            nextRefreshTime: toNum(reply?.rotation?.next_refresh_time),
        };
    });
}

module.exports = {
    RARE_SHOP_ID,
    AD_UNIT_ID,
    AD_SCENE,
    AD_PERIOD_USED_CODE,
    AD_NOT_COMPLETED_CODE,
    GOLD_ITEM_ID: 1001,
    DIAMOND_ITEM_ID: 1004,
    BUY_SOURCE,
    resolveBuySource,
    shopRefreshed,
    decodeShop,
    getShopInfo,
    requestAd,
    reportAd,
    refreshWithAd,
    buySlot,
};
