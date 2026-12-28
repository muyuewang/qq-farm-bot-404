export {};
/**
 * 低级农场 API - protobuf 请求、商店、铲除
 */

const protobuf = require('protobufjs');
const { sendMsgAsync, getUserState } = require('../../utils/network');
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');
const { types } = require('../../utils/proto');
const { toLong, toNum, sleep, randomDelay, log, logWarn } = require('../../utils/utils');

// 操作限制更新回调 (由 friend.js 设置)
let onOperationLimitsUpdate: ((limits: any) => void) | null = null;
function setOperationLimitsCallback(callback: (limits: any) => void): void {
    onOperationLimitsUpdate = callback;
}

/**
 * 通用植物操作请求
 */
async function sendPlantRequest(
    RequestType: any,
    ReplyType: any,
    method: string,
    landIds: number[],
    hostGid: number | string,
): Promise<any> {
    const body = RequestType.encode(RequestType.create({
        land_ids: landIds,
        host_gid: toLong(hostGid),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', method, body);
    return ReplyType.decode(replyBody);
}

async function getAllLands(): Promise<any> {
    const forecast = require('../level-forecast');
    const revision = forecast.getLandForecastRevision();
    const body = types.AllLandsRequest.encode(types.AllLandsRequest.create({})).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'AllLands', body);
    const reply = types.AllLandsReply.decode(replyBody);
    forecast.rememberLandForecast(reply.lands, getUserState(), revision);
    // 更新操作限制
    if (reply.operation_limits && onOperationLimitsUpdate) {
        onOperationLimitsUpdate(reply.operation_limits);
    }
    return reply;
}

/**
 * 自家收获。不产生金币变动，但同样显式归因：自有 harvest 与偷取/帮收共用 PlantService.Harvest，
 * 显式标注后账本才能区分三者（若服务端产生意外收支也能正确归到收获而不是好友农场）。
 */
async function harvest(landIds: number[]): Promise<any> {
    const state = getUserState();
    const body = types.HarvestRequest.encode(types.HarvestRequest.create({
        land_ids: landIds,
        host_gid: toLong(state.gid),
        is_all: true,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'Harvest', body, {
        ledgerAttribution: buildLedgerAttribution({
            domain: 'farm',
            defaultSource: '自家农场',
            action: 'harvest',
            detail: `收获 ${landIds.length} 块地`,
            summaryAction: '收获作物',
            method: 'PlantService.Harvest',
            // Harvest 本身只收作物入包，不直接动四币；紧随其后的出售入账不能被归到收获上
            direction: 'none',
        }),
    });
    return types.HarvestReply.decode(replyBody);
}

async function waterLand(landIds: number[]): Promise<any> {
    const state = getUserState();
    return sendPlantRequest(types.WaterLandRequest, types.WaterLandReply, 'WaterLand', landIds, state.gid);
}

async function farming(landIds: number[], socialEventItemIds: Array<number | string> = []): Promise<any> {
    const state = getUserState();
    const body = encodeOwnFarmingRequest(landIds, state.gid, socialEventItemIds);
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'Farming', body);
    return types.FarmingReply.decode(replyBody);
}

/**
 * 自家单点/一键务农。官方抓包会显式编码两个值为 0 的场景字段；不能依赖 proto3 默认省略。
 * 青蛙使坏瓶属于农场级社交事件，存在时还会以 packed int64 写入 field 5。
 * 好友帮助务农使用 field_4=2，由 friend/api.ts 单独编码。
 */
function encodeOwnFarmingRequest(
    landIds: number[],
    hostGid: number | string,
    socialEventItemIds: Array<number | string> = [],
): Uint8Array {
    const normalizedSocialEventItemIds = [...new Set(
        (Array.isArray(socialEventItemIds) ? socialEventItemIds : [])
            .map((value: number | string) => toNum(value))
            .filter((value: number) => value > 0),
    )];
    return types.FarmingRequest.encode(types.FarmingRequest.create({
        land_ids: landIds,
        host_gid: toLong(hostGid),
        field_3: 0,
        field_4: 0,
        social_event_item_ids: normalizedSocialEventItemIds.map((value: number) => toLong(value)),
    })).finish();
}

// 普通肥料 ID
const NORMAL_FERTILIZER_ID: number = 1011;
// 有机肥料 ID
const ORGANIC_FERTILIZER_ID: number = 1012;
const MAX_ORGANIC_FERTILIZE_OPERATIONS: number = 240;
const MAX_ORGANIC_FERTILIZE_ROUNDS: number = 20;

async function fertilizeOne(landId: number, fertilizerId: number = NORMAL_FERTILIZER_ID): Promise<any> {
    return fertilizeBatch([landId], fertilizerId);
}

// 农作物流水：自动施肥、临熟催熟、手动施肥都经过这里，只记服务端确认成功的施肥；旁路记录出错不影响施肥。
function recordFertilizeLedger(fertilizerId: number, appliedLandIds: number[]): void {
    if (appliedLandIds.length === 0) return;
    try {
        require('../operation-ledger').recordFertilize({ fertilizerId, landIds: appliedLandIds });
    } catch {
        // ignore
    }
}

// 官方一键施肥：一条请求提交多个地块，每个地块只施一次。
async function fertilizeBatch(landIds: number[], fertilizerId: number): Promise<any> {
    const body = types.FertilizeRequest.encode(types.FertilizeRequest.create({
        land_ids: landIds.map((landId: number) => toLong(landId)),
        fertilizer_id: toLong(fertilizerId),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'Fertilize', body);
    const reply = types.FertilizeReply.decode(replyBody);
    if (reply.operation_limits && onOperationLimitsUpdate) {
        onOperationLimitsUpdate(reply.operation_limits);
    }
    // 回包 land 里出现的目标地块才算施肥成功，与一键施肥、临熟催熟的计数口径一致。
    const requested = new Set<number>(landIds.map((landId: number) => toNum(landId)));
    const applied = new Set<number>((Array.isArray(reply.land) ? reply.land : [])
        .map((land: any) => toNum(land?.id))
        .filter((landId: number) => requested.has(landId)));
    recordFertilizeLedger(fertilizerId, [...applied]);
    return reply;
}

function getGatewayErrorCode(error: any): number {
    const fromField = toNum(error?.code ?? error?.errorCode ?? error?.error_code);
    if (fromField > 0) return fromField;
    const match = String(error?.message || '').match(/\bcode=(\d+)\b/i);
    return match ? toNum(match[1]) : 0;
}

function isSkippableFertilizeLandError(error: any): boolean {
    const code = getGatewayErrorCode(error);
    return code === 1001024 || code === 1001025;
}

/**
 * 自动施肥保留逐块执行方式；手动一键施肥使用 fertilizeBatch。
 * 游戏中拖动施肥间隔很短，这里用 50ms
 */
async function fertilize(landIds: number[], fertilizerId: number = NORMAL_FERTILIZER_ID, propagateErrors: boolean = false): Promise<number> {
    let successCount: number = 0;
    const applied: number[] = [];
    try {
        for (const landId of landIds) {
            try {
                const body = types.FertilizeRequest.encode(types.FertilizeRequest.create({
                    land_ids: [toLong(landId)],
                    fertilizer_id: toLong(fertilizerId),
                })).finish();
                await sendMsgAsync('gamepb.plantpb.PlantService', 'Fertilize', body);
                successCount++;
                applied.push(toNum(landId));
            } catch (error) {
                if (isSkippableFertilizeLandError(error)) {
                    log('施肥', `第 ${landId} 块地当前不能施肥，已跳过`, {
                        module: 'farm',
                        event: '施肥',
                        result: 'skip',
                        landId,
                        code: getGatewayErrorCode(error),
                    });
                } else if (propagateErrors) {
                    throw error;
                } else {
                    break;
                }
            }
            if (landIds.length > 1) await sleep(50);  // 50ms 间隔
        }
    } finally {
        // propagateErrors 中途抛错时，之前已经成功的施肥也要入账
        recordFertilizeLedger(fertilizerId, applied);
    }
    return successCount;
}

/**
 * 自动施肥批量模式：一次请求提交全部地块，返回实际生效地块数。
 * 与逐块 fertilize() 对齐错误传播与可跳过地块语义。
 */
async function fertilizeBatchAuto(
    landIds: number[],
    fertilizerId: number = NORMAL_FERTILIZER_ID,
    propagateErrors: boolean = false,
): Promise<number> {
    if (!Array.isArray(landIds) || landIds.length === 0) return 0;
    try {
        const reply = await fertilizeBatch(landIds, fertilizerId);
        const updated = new Set<number>((Array.isArray(reply?.land) ? reply.land : []).map(land => toNum(land?.id)));
        return landIds.filter(landId => updated.has(landId)).length;
    } catch (error) {
        if (isSkippableFertilizeLandError(error)) {
            log('施肥', `批量施肥：地块当前不能施肥，已跳过`, {
                module: 'farm', event: '施肥', result: 'skip', code: getGatewayErrorCode(error),
            });
        } else if (propagateErrors) {
            throw error;
        }
        return 0;
    }
}

/**
 * 有机肥循环施肥:
 * 按地块顺序循环施肥，失败或达到单次操作上限时停止。
 */
async function fertilizeOrganicLoop(landIds: number[] | any[], propagateErrors: boolean = false): Promise<number> {
    const ids: number[] = (Array.isArray(landIds) ? landIds : []).filter(Boolean);
    if (ids.length === 0) return 0;

    let successCount: number = 0;
    let idx: number = 0;
    const applied: number[] = [];
    const operationLimit = Math.min(
        MAX_ORGANIC_FERTILIZE_OPERATIONS,
        ids.length * MAX_ORGANIC_FERTILIZE_ROUNDS,
    );

    try {
        while (successCount < operationLimit) {
            const landId = ids[idx];
            try {
                const body = types.FertilizeRequest.encode(types.FertilizeRequest.create({
                    land_ids: [toLong(landId)],
                    fertilizer_id: toLong(ORGANIC_FERTILIZER_ID),
                })).finish();
                await sendMsgAsync('gamepb.plantpb.PlantService', 'Fertilize', body);
                successCount++;
                applied.push(toNum(landId));
            } catch (error) {
                // 常见是有机肥耗尽，按需求直接停止
                if (propagateErrors) throw error;
                break;
            }

            idx = (idx + 1) % ids.length;
            await randomDelay(1000, 1500);
        }
    } finally {
        // 整轮循环合并成一条流水；中途抛错时已成功的部分同样入账
        recordFertilizeLedger(ORGANIC_FERTILIZER_ID, applied);
    }

    if (successCount >= operationLimit) {
        logWarn('施肥', `有机肥循环达到单次上限 ${operationLimit}，已停止继续请求`);
    }

    return successCount;
}

async function removePlant(landIds: number[]): Promise<any> {
    const body = types.RemovePlantRequest.encode(types.RemovePlantRequest.create({
        land_ids: landIds.map(id => toLong(id)),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'RemovePlant', body);
    return types.RemovePlantReply.decode(replyBody);
}

/** 升级土地（金币大户，明细带哪块地与目标等级；回包前即可知道由 Lv → Lv+1）。 */
async function upgradeLand(landId: number, ledger?: { fromLevel?: number }): Promise<any> {
    const body = types.UpgradeLandRequest.encode(types.UpgradeLandRequest.create({
        land_id: toLong(landId),
    })).finish();
    const detail = ledger?.fromLevel
        ? `土地#${landId} 升级（Lv${ledger.fromLevel} → Lv${ledger.fromLevel + 1}）`
        : `土地#${landId} 升级`;
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'UpgradeLand', body, {
        ledgerAttribution: buildLedgerAttribution({
            domain: 'farm',
            defaultSource: '自家农场',
            action: 'upgrade_land',
            detail,
            summaryAction: `土地#${landId} 升级`,
            goodsId: landId,
            method: 'PlantService.UpgradeLand',
            direction: 'out',
        }),
    });
    return types.UpgradeLandReply.decode(replyBody);
}

async function unlockLand(landId: number, doShared: boolean = false): Promise<any> {
    const body = types.UnlockLandRequest.encode(types.UnlockLandRequest.create({
        land_id: toLong(landId),
        do_shared: !!doShared,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.plantpb.PlantService', 'UnlockLand', body, {
        ledgerAttribution: buildLedgerAttribution({
            domain: 'farm',
            defaultSource: '自家农场',
            action: 'unlock_land',
            detail: `解锁土地#${landId}`,
            summaryAction: `土地#${landId} 解锁`,
            goodsId: landId,
            method: 'PlantService.UnlockLand',
            direction: 'out',
        }),
    });
    return types.UnlockLandReply.decode(replyBody);
}

// ============ 商店 API ============

async function getShopInfo(shopId: number): Promise<any> {
    const body = types.ShopInfoRequest.encode(types.ShopInfoRequest.create({
        shop_id: toLong(shopId),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.shoppb.ShopService', 'ShopInfo', body);
    return types.ShopInfoReply.decode(replyBody);
}

/**
 * 商店购买。`ledgerAttribution` 可选：买种子/道具等调用方知道自己买的是什么，
 * 发请求时把「商品名 × 数量（币种 金额）」声明清楚，账本就不必靠 2 秒窗口去猜
 * （否则紧邻的 PlantService.Plant 等写请求会把扣款抢走归因）。
 */
async function buyGoods(goodsId: number, num: number, price: number, ledgerAttribution?: any): Promise<any> {
    const body = types.BuyGoodsRequest.encode(types.BuyGoodsRequest.create({
        goods_id: toLong(goodsId),
        num: toLong(num),
        price: toLong(price),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.shoppb.ShopService', 'BuyGoods', body, ledgerAttribution ? { ledgerAttribution } : undefined);
    return types.BuyGoodsReply.decode(replyBody);
}

// ============ 变异图鉴 ============

async function readMutantBook(): Promise<void> {
    const body: Uint8Array = types.ReadMutantBookRequest.encode(types.ReadMutantBookRequest.create({})).finish();
    await sendMsgAsync('gamepb.mutantpb.MutantService', 'ReadMutantBook', body);
}

// ============ 种植编码 ============

function encodePlantRequest(seedId: number | string, landIds: number[]): Uint8Array {
    const writer = protobuf.Writer.create();
    const itemWriter = writer.uint32(18).fork();
    itemWriter.uint32(8).int64(seedId);
    const idsWriter = itemWriter.uint32(18).fork();
    for (const id of landIds) {
        idsWriter.int64(id);
    }
    idsWriter.ldelim();
    itemWriter.ldelim();
    return writer.finish();
}

module.exports = {
    setOperationLimitsCallback,
    sendPlantRequest,
    getAllLands,
    harvest,
    waterLand,
    farming,
    encodeOwnFarmingRequest,
    fertilizeOne,
    fertilizeBatch,
    fertilize,
    fertilizeBatchAuto,
    isSkippableFertilizeLandError,
    fertilizeOrganicLoop,
    removePlant,
    upgradeLand,
    unlockLand,
    getShopInfo,
    buyGoods,
    encodePlantRequest,
    readMutantBook,
};
