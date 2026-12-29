export {};
/**
 * 种植引擎 - 种植策略、种子选择、自动种植、按配置施肥
 */

const protobuf = require('protobufjs');
const { performance } = require('node:perf_hooks');
const { getPlantingStrategyLabel, sortBagSeedsForPlanting, resolveSeedLandTypes } = require('./planting-strategy');
const { getPlantNameBySeedId, formatGrowTime, getPlantGrowTime, getAllSeeds, getPlantBySeedId } = require('../../config/gameConfig');
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');
const { getPreferredSeed, getAutomation, getPlantingStrategy, getPrioritize2x2Crops, getPrioritizeGrowthTasks, getBagSeedPriority, getBagSeedMultiLandReservationEnabled, getBagSeedLandTypes, getBagSeedFallbackStrategy, getPlantDelaySeconds } = require('../../models/store');
const { getUserState, getWsErrorState, sendMsgAsync } = require('../../utils/network');
const { toNum, getServerTimeSec, log, logWarn, sleep } = require('../../utils/utils');
const { types } = require('../../utils/proto');
const { getPlantRankings } = require('../analytics');
const { getActiveActivitySeedIds } = require('../../config/activity-seed-priority');
const { recordOperation } = require('../stats');
const { getBagSeeds } = require('../warehouse');
const farmLedger = require('../operation-ledger');
const { getCareerInfoOrNull } = require('../career');
const { getAllLands, buyGoods, removePlant, fertilizeOne } = require('./api');
// 临熟催熟逻辑抽到 ripening.ts，这里只负责按策略调度。
const { isRipeningOnlyMode, runRipeningFertilizer } = require('./ripening');
const {
    selectFutureLayoutReservation,
    getRegisteredLayout,
    registerLayout,
    clearRegisteredLayout,
} = require('./layout-reservation');
const {
    ALL_FERTILIZER_LAND_TYPES,
    buildLandDetail,
    buildFarmSocialEventDetails,
    analyzeLands,
    buildLandMap,
    summarizeLandDetails,
    getOrganicFertilizerTargetsFromLands,
    filterLandIdsForNormalFertilizer,
    normalizeFertilizerLandTypes,
    formatFertilizerLandTypes,
    filterLandIdsByTypes,
    getLandTypeByLevel,
    buildPlantingLayouts,
    selectNonOverlappingLayouts,
    resolveOccupiedLandIds,
} = require('./land-analysis');

/**
 * 可注入依赖：默认全部指向真实模块；单元测试可替换网络/存储/配置读取，验证纯调度逻辑而不触网。
 * （TS 编译为 commonjs 后用对象属性访问，解构改在调用时读取，避免被早期解构固定。）
 */
const plantingDeps: any = {
    getPreferredSeed, getAutomation, getPlantingStrategy, getPrioritize2x2Crops, getPrioritizeGrowthTasks,
    getBagSeedPriority, getBagSeedMultiLandReservationEnabled, getBagSeedLandTypes, getBagSeedFallbackStrategy, getPlantDelaySeconds,
    getUserState, getWsErrorState, sendMsgAsync, toNum, getServerTimeSec, log, logWarn, sleep, types,
    getPlantRankings, getActiveActivitySeedIds, recordOperation, getBagSeeds, farmLedger, getCareerInfoOrNull, getAllLands, buyGoods, removePlant, fertilizeOne,
    isRipeningOnlyMode, runRipeningFertilizer,
};

interface PlantingLayout {
    anchorLandId: number;
    landIds: number[];
}

/** 同一轮种植跨种子、背包和商店共用，避免切换种子跳过间隔。 */
interface PlantingPacing {
    lastPlantAt: number | null;
    delaySeconds?: number;
    defer?: boolean;
    deferred?: boolean;
    shopSeed?: { seedId: number; strategy: string; remaining: number };
}

function getRemainingPlantDelayMs(pacing: PlantingPacing): number {
    if (pacing.lastPlantAt === null) return 0;
    return Math.max(0, Math.max(50, (pacing.delaySeconds ?? plantingDeps.getPlantDelaySeconds()) * 1000)
        - (performance.now() - pacing.lastPlantAt));
}

function isSlicedPlanting(pacing: PlantingPacing): boolean {
    return !!pacing.defer && (pacing.delaySeconds ?? plantingDeps.getPlantDelaySeconds()) > 0;
}

interface PlantSeedsResult {
    planted: number;
    plantedLandIds: number[];
    occupiedLandIds: number[];
    reservedLandIds: number[];
    uncertain: boolean;
}

const NORMAL_FERTILIZER_ID: number = 1011;
const ORGANIC_FERTILIZER_ID: number = 1012;

function confirmsPlantedFootprint(
    expectedLandIds: Set<number>,
    masterLandId: number,
    occupiedLandIds: number[],
    lands: any[],
): boolean {
    if (![...expectedLandIds].every(id => occupiedLandIds.includes(id))) return false;
    const landsMap = buildLandMap(lands);
    const master = landsMap.get(masterLandId);
    return !!(master && master.plant);
}

// ============ 种植 ============

function getPlantSizeBySeedId(seedId: number | string): number {
    const plantCfg = getPlantBySeedId(plantingDeps.toNum(seedId));
    return Math.max(1, plantingDeps.toNum(plantCfg && plantCfg.size) || 1);
}

/**
 * 相邻种植请求按账号设置间隔；0 秒保留原有 50ms 最小请求间隔。
 * 多格作物必须传入预先选好的布局；回复占地不完整时会补拉全量土地确认。
 */
async function plantSeeds(seedId: number | string, landIds: number[], options: {
    maxPlantCount?: number;
    layouts?: PlantingLayout[];
    propagateErrors?: boolean;
    pacing?: PlantingPacing;
} = {}): Promise<PlantSeedsResult> {
    const pacing = options.pacing || { lastPlantAt: null };
    const normalizedLandIds = (Array.isArray(landIds) ? landIds : []).map((id: any) => plantingDeps.toNum(id)).filter(Boolean);
    const maxPlantCount: number = Math.max(0, plantingDeps.toNum(options.maxPlantCount) || 0) || Number.POSITIVE_INFINITY;
    const suppliedLayouts: PlantingLayout[] = Array.isArray(options.layouts) ? options.layouts : [];
    const layouts: PlantingLayout[] = suppliedLayouts.length > 0
        ? suppliedLayouts
            .map((layout: any) => ({
                anchorLandId: plantingDeps.toNum(layout && layout.anchorLandId),
                landIds: [...new Set<number>((Array.isArray(layout && layout.landIds) ? layout.landIds : [])
                    .map((id: any) => plantingDeps.toNum(id)).filter((id: number) => id > 0))],
            }))
            .filter((layout: PlantingLayout) => layout.anchorLandId > 0 && layout.landIds.length > 0)
        : normalizedLandIds.map((id: number) => ({ anchorLandId: id, landIds: [id] }));
    const requestedLayouts = layouts.slice(0, maxPlantCount);
    const selectedLayouts = isSlicedPlanting(pacing) ? requestedLayouts.slice(0, 1) : requestedLayouts;
    const plantedLandIds: number[] = [];
    const occupiedLandIds = new Set<number>();
    const reservedLandIds = new Set<number>();
    let uncertain = false;

    for (let index = 0; index < selectedLayouts.length; index++) {
        const layout = selectedLayouts[index];
        const landId = layout.anchorLandId;
        if (pacing.lastPlantAt !== null) {
            const remainingMs = getRemainingPlantDelayMs(pacing);
            if (remainingMs > 0 && isSlicedPlanting(pacing)) {
                pacing.deferred = true;
                break;
            }
            if (remainingMs > 0) await plantingDeps.sleep(remainingMs);
        }
        let rpcSucceeded = false;
        let resolvedMasterId = 0;
        let resolvedOccupiedIds: number[] = [];
        try {
            const body = encodePlantRequest(seedId, layout.landIds);
            const { body: replyBody } = await plantingDeps.sendMsgAsync('gamepb.plantpb.PlantService', 'Plant', body);
            pacing.lastPlantAt = performance.now();
            rpcSucceeded = true;
            const reply = plantingDeps.types.PlantReply.decode(replyBody);
            const changedLands = Array.isArray(reply && reply.land) ? reply.land : [];
            let resolved = resolveOccupiedLandIds(landId, changedLands);
            resolvedMasterId = plantingDeps.toNum(resolved.masterLandId) || landId;
            resolvedOccupiedIds = (Array.isArray(resolved.occupiedLandIds) ? resolved.occupiedLandIds : [])
                .map((id: any) => plantingDeps.toNum(id)).filter(Boolean);

            const expectedIds = new Set(layout.landIds);
            let confirmed = confirmsPlantedFootprint(expectedIds, resolvedMasterId, resolvedOccupiedIds, changedLands);
            if (!confirmed) {
                try {
                    const latest = await plantingDeps.getAllLands();
                    const latestLands = Array.isArray(latest && latest.lands) ? latest.lands : [];
                    resolved = resolveOccupiedLandIds(landId, latestLands);
                    resolvedMasterId = plantingDeps.toNum(resolved.masterLandId) || landId;
                    resolvedOccupiedIds = (Array.isArray(resolved.occupiedLandIds) ? resolved.occupiedLandIds : [])
                        .map((id: any) => plantingDeps.toNum(id)).filter(Boolean);
                    confirmed = confirmsPlantedFootprint(expectedIds, resolvedMasterId, resolvedOccupiedIds, latestLands);
                } catch (e: any) {
                    uncertain = true;
                    plantingDeps.logWarn('种植', `土地#${landId} 种植成功但补拉占地失败 ${e.message}`, {
                        module: 'farm', event: '种植种子', result: 'footprint_uncertain', seedId: plantingDeps.toNum(seedId), landId
                    });
                    if (options.propagateErrors) throw e;
                }
            }

            if (!confirmed) {
                uncertain = true;
                // RPC 已成功但服务端状态无法确认：保留预期占地，避免继续请求重叠土地，
                // 但不能将其计为成功种植或交给施肥。
                for (const expectedId of layout.landIds) reservedLandIds.add(expectedId);
                plantingDeps.logWarn('种植', `土地#${landId} 无法确认完整占地 (${resolvedOccupiedIds.join(',') || '无'})`, {
                    module: 'farm', event: '种植种子', result: 'footprint_uncertain', seedId: plantingDeps.toNum(seedId), landId,
                    expectedLandIds: layout.landIds,
                });
                break;
            }

            plantedLandIds.push(resolvedMasterId);
            for (const occupiedId of resolvedOccupiedIds) occupiedLandIds.add(occupiedId);
            for (const expectedId of layout.landIds) reservedLandIds.add(expectedId);
        } catch (e: any) {
            uncertain = true;
            const id = plantingDeps.toNum(seedId);
            plantingDeps.logWarn('种植', `土地#${landId} 播种${getPlantNameBySeedId(id)}(${id})失败，${e.message}`, {
                module: 'farm', event: '种植种子', result: 'rpc_uncertain', seedId: id, landId
            });
            if (options.propagateErrors) throw e;
            break;
        }
        if (!rpcSucceeded) break;
    }
    if (!uncertain && plantedLandIds.length > 0 && selectedLayouts.length < requestedLayouts.length) {
        pacing.deferred = true;
    }
    if (!uncertain && plantedLandIds.length > 0) {
        plantingDeps.farmLedger.recordPlant({
            seedId: plantingDeps.toNum(seedId),
            seedName: getPlantNameBySeedId(plantingDeps.toNum(seedId)),
            landCount: new Set(plantedLandIds).size,
            landIds: [...new Set(plantedLandIds)],
        });
    }
    return {
        planted: plantedLandIds.length,
        plantedLandIds: [...new Set(plantedLandIds)],
        occupiedLandIds: [...occupiedLandIds],
        reservedLandIds: [...reservedLandIds],
        uncertain,
    };
}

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

async function plantFromBagSeeds(landsToPlant: any[], landTypeById?: Map<number, string>, options: {
    propagateErrors?: boolean;
    allUnlockedLandIds?: number[];
    pacing?: PlantingPacing;
    /** 覆盖背包种子排序（bag_smart 传入按活动/经验/金币算好的顺序）；不传则沿用账号 bagSeedPriority。 */
    priorityList?: number[];
    /** 只允许这些种子参与本轮背包种植（bag_smart 用来排除经验低于商店最佳的非活动种子）。 */
    allowedSeedIds?: number[];
    /** 日志里的策略标识，默认 bag_priority。 */
    strategyLabel?: string;
} = {}): Promise<{
    remainingLandIds: number[];
    fallbackAllowed: boolean;
    plantedLandIds: number[];
    totalPlanted: number;
    occupiedCount: number;
    deferredLandIds: number[];
}> {
    const pacing = options.pacing || { lastPlantAt: null };
    const targetLandIds: number[] = [...new Set((Array.isArray(landsToPlant) ? landsToPlant : [])
        .map((id: any) => plantingDeps.toNum(id)).filter(Boolean))];
    if (targetLandIds.length === 0) {
        return { remainingLandIds: [], fallbackAllowed: false, plantedLandIds: [], totalPlanted: 0, occupiedCount: 0, deferredLandIds: [] };
    }

    const bagSeeds = await plantingDeps.getBagSeeds();
    const state = plantingDeps.getUserState();
    const priorityList = Array.isArray(options.priorityList) ? options.priorityList : plantingDeps.getBagSeedPriority();
    const allowedSeedIds = new Set<number>((Array.isArray(options.allowedSeedIds) ? options.allowedSeedIds : [])
        .map((seedId: any) => plantingDeps.toNum(seedId))
        .filter((seedId: number) => seedId > 0));
    const strategyLabel = options.strategyLabel || 'bag_priority';
    const multiLandReservationEnabled = plantingDeps.getBagSeedMultiLandReservationEnabled();
    const explicitPrioritySeedIds = new Set<number>((Array.isArray(priorityList) ? priorityList : [])
        .map((seedId: any) => plantingDeps.toNum(seedId))
        .filter((seedId: number) => seedId > 0));
    const allUnlockedLandIds = [...new Set<number>((Array.isArray(options.allUnlockedLandIds) ? options.allUnlockedLandIds : [])
        .map((id: any) => plantingDeps.toNum(id))
        .filter((id: number) => id > 0))];
    const bagSeedLandTypes = plantingDeps.getBagSeedLandTypes() || {};
    const landTypeAvailable = !!(landTypeById && landTypeById.size > 0);
    const allBagSeeds = (Array.isArray(bagSeeds) ? bagSeeds : []);
    
    const normalizedSeeds = allBagSeeds.map((seed: any) => ({
        seedId: seed.seedId,
        name: seed.name,
        count: plantingDeps.toNum(seed && seed.count),
        requiredLevel: plantingDeps.toNum(seed && seed.requiredLevel),
        plantSize: Math.max(1, plantingDeps.toNum(seed && seed.plantSize) || getPlantSizeBySeedId(seed && seed.seedId)),
        // 拿不到土地类型时按不限制处理，避免整轮种不下去。
        landTypes: landTypeAvailable ? resolveSeedLandTypes(bagSeedLandTypes, seed && seed.seedId) : null,
    }));
    // log('种植', `背包种子原始: ${normalizedSeeds.map((s: any) => `${s.name}(${s.seedId})x${s.count},lv${s.requiredLevel},size${s.plantSize}`).join('; ')}`, {
    //     module: 'farm', event: '种植种子', result: 'bag_raw', priority: priorityList,
    // });

    // 背包已有种子按优先级选取，种植资格由服务端校验。
    const skippedSeeds: any[] = [];
    const usableSeeds = sortBagSeedsForPlanting(
        normalizedSeeds.filter((seed: any) => {
            // bag_smart 只让入选种子参与；未入选的（如经验低于商店最佳的金币果）静默留在背包。
            if (allowedSeedIds.size > 0 && !allowedSeedIds.has(plantingDeps.toNum(seed.seedId))) return false;
            if (seed.count <= 0) {
                skippedSeeds.push({ seedId: seed.seedId, name: seed.name, reason: 'count_zero', count: seed.count });
                return false;
            }
            if (seed.plantSize < 1) {
                skippedSeeds.push({ seedId: seed.seedId, name: seed.name, reason: 'invalid_size', plantSize: seed.plantSize });
                return false;
            }
            return true;
        }),
        priorityList,
    );

    if (skippedSeeds.length > 0) {
        plantingDeps.log('种植', `背包种子不可种植: ${skippedSeeds.map((s: any) => `${s.name}(${s.seedId}) ${s.reason}`).join('; ')}`, {
            module: 'farm', event: '种植种子', result: 'bag_seed_skip', strategy: strategyLabel, skipped: skippedSeeds,
        });
    }
    // 严格按优先级列表顺序种植；限制种子无可用地块时跳过，等待下一轮。
    const plantingOrder: any[] = usableSeeds;

    if (plantingOrder.length > 0) {
        const orderedSeeds = plantingOrder.map((seed: any, index: number) => {
            const scope = seed.landTypes ? `[仅${formatFertilizerLandTypes(seed.landTypes).join('/')}]` : '';
            return `${index + 1}.${seed.name}(${seed.seedId})x${plantingDeps.toNum(seed && seed.count)}${scope}`;
        }).join(' -> ');
        plantingDeps.log('种植', `背包种子执行顺序: ${orderedSeeds}`, {
            module: 'farm', event: '种植种子', result: 'bag_priority_order', strategy: strategyLabel,
            priority: priorityList, seedIds: plantingOrder.map((seed: any) => seed.seedId),
        });
    }

    if (usableSeeds.length === 0) {
        plantingDeps.log('种植', '背包种子已用完，准备按第二优先策略补种', {
            module: 'farm', event: '种植种子', result: 'fallback_ready', strategy: strategyLabel
        });
        return { remainingLandIds: targetLandIds, fallbackAllowed: true, plantedLandIds: [], totalPlanted: 0, occupiedCount: 0, deferredLandIds: [] };
    }

    let remainingLandIds: number[] = [...targetLandIds];
    let fallbackAllowed = true;
    let totalPlanted = 0;
    const occupiedIds = new Set<number>();
    const plantedLandIds: number[] = [];
    const usedSeedLogs: string[] = [];
    const deferredLandIds = new Set<number>();
    // 每个种子每轮最多预留一组布局；各种子预留的整组目标布局互不重叠。
    const reservedSeedIds = new Set<number>();
    const claimedLayoutLandIds = new Set<number>();

    for (const seed of plantingOrder) {
        if (remainingLandIds.length === 0 || !fallbackAllowed || pacing.deferred) break;

        const plantSize = Math.max(1, plantingDeps.toNum(seed && seed.plantSize) || getPlantSizeBySeedId(seed.seedId));
        // 受限种子只在命中类型的空地上装箱；未命中的空地留给后续种子或第二优先策略。
        const allowedLandIds: number[] = seed.landTypes
            ? filterLandIdsByTypes(remainingLandIds, landTypeById, seed.landTypes)
            : remainingLandIds;
        const allLayouts: PlantingLayout[] = buildPlantingLayouts(allowedLandIds, plantSize);
        const layouts: PlantingLayout[] = selectNonOverlappingLayouts(allLayouts, plantingDeps.toNum(seed.count));
        const scopeLog = seed.landTypes ? ` 限${formatFertilizerLandTypes(seed.landTypes).join('/')}=${allowedLandIds.length}` : '';
        plantingDeps.log('种植', `背包种子 ${seed.name}(${seed.seedId}) size=${plantSize} count=${seed.count} 剩余=${remainingLandIds.length}${scopeLog} allLayouts=${allLayouts.length} selected=${layouts.length}`, {
            module: 'farm', event: '种植种子', result: 'layout_check', strategy: strategyLabel,
            seedId: seed.seedId, plantSize, count: seed.count, emptyCount: remainingLandIds.length,
            landTypes: seed.landTypes || null, allowedCount: allowedLandIds.length,
            allLayouts: allLayouts.length, selectedLayouts: layouts.length, remainingLandIds,
        });
        if (layouts.length === 0) {
            const reason = seed.landTypes && allowedLandIds.length === 0
                ? `无${formatFertilizerLandTypes(seed.landTypes).join('/')}空地`
                : `无合法${plantSize}x${plantSize} 布局`;
            const allEligibleLandIds = seed.landTypes
                ? filterLandIdsByTypes(allUnlockedLandIds, landTypeById, seed.landTypes)
                : allUnlockedLandIds;
            const reservation = multiLandReservationEnabled
                && !reservedSeedIds.has(plantingDeps.toNum(seed.seedId))
                && plantSize > 1
                && explicitPrioritySeedIds.has(plantingDeps.toNum(seed.seedId))
                ? selectFutureLayoutReservation(allowedLandIds, allEligibleLandIds, plantSize, {
                    registered: getRegisteredLayout(seed.seedId),
                    excludeLandIds: claimedLayoutLandIds,
                })
                : null;
            if (!reservation) clearRegisteredLayout(seed.seedId);
            if (reservation) {
                registerLayout(seed.seedId, reservation.layout);
                reservation.layout.landIds.forEach((id: number) => claimedLayoutLandIds.add(plantingDeps.toNum(id)));
                reservedSeedIds.add(plantingDeps.toNum(seed.seedId));
                reservation.reservedLandIds.forEach((id: number) => deferredLandIds.add(id));
                const reserved = new Set(reservation.reservedLandIds);
                remainingLandIds = remainingLandIds.filter(id => !reserved.has(id));
                plantingDeps.log('种植', `背包种子 ${seed.name} ${reason}，已预留空地 ${reservation.reservedLandIds.join(',')}，等待布局 ${reservation.layout.landIds.join(',')}`, {
                    module: 'farm', event: '种植种子', result: 'reserve_future_layout', strategy: strategyLabel,
                    seedId: seed.seedId, plantSize, emptyCount: remainingLandIds.length + reservation.reservedLandIds.length,
                    landTypes: seed.landTypes || null, allowedCount: allowedLandIds.length,
                    reservedLandIds: reservation.reservedLandIds,
                    targetLandIds: reservation.layout.landIds,
                });
            } else {
                plantingDeps.log('种植', `背包种子 ${seed.name} ${reason}，已跳过`, {
                    module: 'farm', event: '种植种子', result: 'skip_no_layout', strategy: strategyLabel,
                    seedId: seed.seedId, plantSize, emptyCount: remainingLandIds.length,
                    landTypes: seed.landTypes || null, allowedCount: allowedLandIds.length,
                });
            }
            continue;
        }

        clearRegisteredLayout(seed.seedId);
        const result = await plantSeeds(seed.seedId, layouts.map(layout => layout.anchorLandId), {
            maxPlantCount: layouts.length,
            layouts,
            propagateErrors: options.propagateErrors,
            pacing,
        });
        const consumed = new Set<number>([
            ...(Array.isArray(result.reservedLandIds) ? result.reservedLandIds : []),
            ...(Array.isArray(result.occupiedLandIds) ? result.occupiedLandIds : []),
        ].map((id: any) => plantingDeps.toNum(id)).filter(Boolean));
        consumed.forEach(id => occupiedIds.add(id));
        remainingLandIds = remainingLandIds.filter(id => !consumed.has(id));

        if (result.planted > 0) {
            totalPlanted += result.planted;
            plantedLandIds.push(...result.plantedLandIds);
            usedSeedLogs.push(`${seed.name}x${result.planted}`);
            if (!result.uncertain && remainingLandIds.length > 0 && isSlicedPlanting(pacing)) pacing.deferred = true;
        }
        
        if (result.uncertain) {
            // 结果不确定（RPC 失败/占地无法确认）时一律停用第二优先策略，避免同一轮继续购买/补种造成误购或重复占地；
            // 与种子等级无关：高于当前等级的背包种子同样尝试种植，服务端拒绝时也按不确定处理。
            fallbackAllowed = false;
            plantingDeps.logWarn('种植', `背包种子 ${seed.name} 的种植或占地状态不确定，为避免误购商店种子，本轮不执行第二优先策略`, {
                module: 'farm', event: '种植种子', result: 'bag_plant_uncertain', seedId: seed.seedId,
                requested: layouts.length, planted: result.planted
            });
        }
    }

    if (usedSeedLogs.length > 0) {
        plantingDeps.log('种植', `已按${strategyLabel === 'bag_smart' ? '背包智能比较' : '背包优先'}策略种植: ${usedSeedLogs.join('，')}`, {
            module: 'farm', event: '种植种子', result: 'ok', strategy: strategyLabel, count: totalPlanted
        });
    }

    return {
        remainingLandIds,
        fallbackAllowed,
        plantedLandIds: [...new Set(plantedLandIds)],
        totalPlanted,
        occupiedCount: occupiedIds.size,
        deferredLandIds: [...deferredLandIds],
    };
}

/**
 * bag_smart 纯选种计划（可单测，不触网）：
 * 1) 活动种子永远优先（不受经验/金币比较影响）；
 * 2) 非活动背包种子与“当前金币买得起的最佳商店种子”比较经验/时：低于商店 → 留在背包不种；
 * 3) 经验/时相同则比金币收益：背包种子按毛收入/时（种子已拥有），商店种子按扣种子成本后的净收益/时；仍相同则背包优先；
 * 4) 背包入选种子按 活动 > 经验/时 > 金币收益/时 排序；商店候选按 经验/时 > 净收益/时 排序。
 */
function selectBagSmartPlan(bagSeeds: any[], shopCandidates: any[], rankings: any[], activitySeedIds: any[], state: any): {
    bagSeedIds: number[];
    bagSeeds: any[];
    skipped: any[];
    bestShop: any | null;
    bestShopExpPerHour: number | null;
} {
    const metrics = new Map<number, { expPerHour: number; goldPerHour: number; profitPerHour: number }>();
    for (const row of (Array.isArray(rankings) ? rankings : [])) {
        const id = Number(row && row.seedId);
        if (!(id > 0) || metrics.has(id)) continue;
        metrics.set(id, {
            expPerHour: Number(row && row.expPerHour) || 0,
            goldPerHour: Number(row && row.goldPerHour) || 0,
            profitPerHour: Number(row && row.profitPerHour) || 0,
        });
    }
    const activity = new Set<number>((Array.isArray(activitySeedIds) ? activitySeedIds : []).map((x: any) => Number(x)).filter((x: number) => x > 0));
    const gold = Number(state && state.gold) || 0;
    const shopRanked = (Array.isArray(shopCandidates) ? shopCandidates : [])
        .filter((c: any) => c && Number(c.price) > 0 && gold >= Number(c.price))
        .map((c: any) => {
            const m = metrics.get(Number(c.seedId)) || { expPerHour: 0, goldPerHour: 0, profitPerHour: 0 };
            return { ...c, expPerHour: m.expPerHour, profitPerHour: m.profitPerHour };
        })
        .sort((a: any, b: any) => (b.expPerHour - a.expPerHour) || (b.profitPerHour - a.profitPerHour) || (Number(a.price) - Number(b.price)) || (Number(a.seedId) - Number(b.seedId)));
    const bestShop = shopRanked[0] || null;
    const bestShopExp = bestShop ? Number(bestShop.expPerHour) : null;
    const bagRanked: any[] = [];
    const skipped: any[] = [];
    for (const seed of (Array.isArray(bagSeeds) ? bagSeeds : [])) {
        if (!seed || Number(seed.count) <= 0) continue;
        const id = Number(seed.seedId);
        if (!(id > 0)) continue;
        const m = metrics.get(id) || { expPerHour: 0, goldPerHour: 0, profitPerHour: 0 };
        const isActivity = activity.has(id);
        const item = {
            seedId: id,
            name: String(seed.name || ''),
            count: Number(seed.count) || 0,
            requiredLevel: Number(seed.requiredLevel) || 0,
            plantSize: Math.max(1, Number(seed.plantSize) || 1),
            expPerHour: m.expPerHour,
            goldPerHour: m.goldPerHour,
            profitPerHour: m.profitPerHour,
            isActivity,
        };
        if (isActivity) { bagRanked.push(item); continue; }
        if (bestShop) {
            const expDiff = m.expPerHour - Number(bestShopExp);
            if (expDiff < -1e-9) {
                skipped.push({ ...item, reason: 'exp_below_shop_best', shopSeedId: Number(bestShop.seedId), shopExpPerHour: Number(bestShopExp) });
                continue;
            }
            if (Math.abs(expDiff) <= 1e-9 && m.goldPerHour < Number(bestShop.profitPerHour) - 1e-9) {
                skipped.push({ ...item, reason: 'gold_below_shop_best_on_equal_exp', shopSeedId: Number(bestShop.seedId), shopGoldPerHour: Number(bestShop.profitPerHour) });
                continue;
            }
        }
        bagRanked.push(item);
    }
    bagRanked.sort((a: any, b: any) => (Number(b.isActivity) - Number(a.isActivity)) || (b.expPerHour - a.expPerHour) || (b.goldPerHour - a.goldPerHour) || (a.seedId - b.seedId));
    return {
        bagSeedIds: bagRanked.map((x: any) => x.seedId),
        bagSeeds: bagRanked,
        skipped,
        bestShop: bestShop ? {
            seedId: Number(bestShop.seedId),
            goodsId: Number(bestShop.goodsId),
            price: Number(bestShop.price),
            expPerHour: Number(bestShop.expPerHour),
            profitPerHour: Number(bestShop.profitPerHour),
        } : null,
        bestShopExpPerHour: bestShopExp,
    };
}

/**
 * bag_smart 种植：先按 selectBagSmartPlan 选出“活动种子 + 经验不低于商店最佳的非活动背包种子”，
 * 交给 plantFromBagSeeds 按算好的顺序种；剩余空地（或背包无入选种子）回退 max_exp 从商店买最佳经验种子。
 */
async function plantFromBagSmart(landsToPlant: any[], landTypeById?: Map<number, string>, options: {
    propagateErrors?: boolean;
    allUnlockedLandIds?: number[];
    pacing?: PlantingPacing;
} = {}): Promise<{
    remainingLandIds: number[];
    fallbackAllowed: boolean;
    plantedLandIds: number[];
    totalPlanted: number;
    occupiedCount: number;
    deferredLandIds: number[];
}> {
    const bagSeeds = await plantingDeps.getBagSeeds();
    const state = plantingDeps.getUserState();
    let shopCandidates: any[] = [];
    try {
        shopCandidates = await findBestSeed('max_exp');
    } catch (e: any) {
        plantingDeps.logWarn('种植', `背包智能比较：读取商店候选失败，本轮先按背包种子处理: ${e.message}`, {
            module: 'farm', event: '种植种子', result: 'bag_smart_shop_error', strategy: 'bag_smart',
        });
        shopCandidates = [];
    }
    const rankings = plantingDeps.getPlantRankings('exp') || [];
    const activityIds = typeof plantingDeps.getActiveActivitySeedIds === 'function' ? plantingDeps.getActiveActivitySeedIds() : [];
    const plan = selectBagSmartPlan(bagSeeds, shopCandidates, rankings, activityIds, state);
    const activityText = plan.bagSeeds.filter((s: any) => s.isActivity).map((s: any) => `${s.name}(${s.seedId})`).join('、') || '无';
    const bestShopText = plan.bestShop
        ? `${getPlantNameBySeedId(plan.bestShop.seedId)}(${plan.bestShop.seedId}) exp=${plan.bestShop.expPerHour}/h 净收益=${plan.bestShop.profitPerHour}/h 价格=${plan.bestShop.price}`
        : '无可买商店种子';
    const bagText = plan.bagSeeds.map((s: any) => `${s.name}(${s.seedId}) exp=${s.expPerHour}/h 金币=${s.goldPerHour}/h${s.isActivity ? ' [活动]' : ''}`).join('、') || '无';
    const skipText = plan.skipped.map((s: any) => `${s.name}(${s.seedId}) exp=${s.expPerHour}/h${s.reason === 'gold_below_shop_best_on_equal_exp' ? ` 金币=${s.goldPerHour}/h` : ''} < 商店${s.shopSeedId} exp=${s.shopExpPerHour}/h`).join('、') || '无';
    plantingDeps.log('种植', `背包智能选种: 活动种子[${activityText}]；商店最佳[${bestShopText}]；背包入选[${bagText}]；留在背包[${skipText}]`, {
        module: 'farm', event: '种植种子', result: 'bag_smart_plan', strategy: 'bag_smart',
        activitySeedIds: activityIds, bestShop: plan.bestShop, bagSeedIds: plan.bagSeedIds,
        skipped: plan.skipped.map((s: any) => ({ seedId: s.seedId, reason: s.reason, expPerHour: s.expPerHour, goldPerHour: s.goldPerHour })),
    });
    if (plan.bagSeedIds.length === 0) {
        return { remainingLandIds: [...landsToPlant], fallbackAllowed: true, plantedLandIds: [], totalPlanted: 0, occupiedCount: 0, deferredLandIds: [] };
    }
    return await plantFromBagSeeds(landsToPlant, landTypeById, {
        ...options,
        priorityList: plan.bagSeedIds,
        allowedSeedIds: plan.bagSeedIds,
        strategyLabel: 'bag_smart',
    });
}

async function findBestSeed(overrideStrategy?: string): Promise<any[]> {
    const SEED_SHOP_ID: number = 2;
    const { getShopInfo } = require('./api');
    const shopReply = await getShopInfo(SEED_SHOP_ID);
    if (!shopReply.goods_list || shopReply.goods_list.length === 0) {
        plantingDeps.logWarn('商店', '种子商店无商品');
        return [];
    }

    const state = plantingDeps.getUserState();
    const available: any[] = [];
    for (const goods of shopReply.goods_list) {
        if (!goods.unlocked) continue;

        let meetsConditions: boolean = true;
        let requiredLevel: number = 0;
        const conds: any[] = goods.conds || [];
        for (const cond of conds) {
            if (plantingDeps.toNum(cond.type) === 1) {
                requiredLevel = plantingDeps.toNum(cond.param);
                if (state.level < requiredLevel) {
                    meetsConditions = false;
                    break;
                }
            }
        }
        if (!meetsConditions) continue;

        const limitCount = plantingDeps.toNum(goods.limit_count);
        const boughtNum = plantingDeps.toNum(goods.bought_num);
        if (limitCount > 0 && boughtNum >= limitCount) continue;

        const price = plantingDeps.toNum(goods.price);
        if (!price || price <= 0) continue;

        available.push({
            goods,
            goodsId: plantingDeps.toNum(goods.id),
            seedId: plantingDeps.toNum(goods.item_id),
            price: plantingDeps.toNum(goods.price),
            requiredLevel,
            unitItemCount: Math.max(1, plantingDeps.toNum(goods.item_count) || 1),
            maxPurchaseCount: limitCount > 0 ? Math.max(0, limitCount - boughtNum) : Number.POSITIVE_INFINITY,
        });
    }

    if (available.length === 0) {
        plantingDeps.logWarn('商店', '没有可购买的种子');
        return [];
    }

    // 返回完整候选序列，让调用方能按剩余土地布局逐个尝试。
    const strategy: string = overrideStrategy || plantingDeps.getPlantingStrategy();
    const byLevelAndId = (a: any, b: any): number =>
        (b.requiredLevel - a.requiredLevel) || (a.seedId - b.seedId);
    const analyticsSortByMap: Record<string, string> = {
        max_exp: 'exp',
        max_fert_exp: 'fert',
        max_profit: 'profit',
        max_fert_profit: 'fert_profit',
    };
    const analyticsSortBy = analyticsSortByMap[strategy];
    if (analyticsSortBy) {
        try {
            const rankings = plantingDeps.getPlantRankings(analyticsSortBy);
            const rankingBySeedId = new Map<number, number>();
            rankings.forEach((row: any, index: number) => {
                const seedId = plantingDeps.toNum(row && row.seedId);
                const level = Number(row && row.level);
                if (seedId > 0 && (!Number.isFinite(level) || level <= state.level) && !rankingBySeedId.has(seedId)) {
                    rankingBySeedId.set(seedId, index);
                }
            });
            return available.sort((a: any, b: any) => {
                const aRank = rankingBySeedId.get(a.seedId) ?? Number.MAX_SAFE_INTEGER;
                const bRank = rankingBySeedId.get(b.seedId) ?? Number.MAX_SAFE_INTEGER;
                return (aRank - bRank) || byLevelAndId(a, b);
            });
        } catch (e: any) {
            plantingDeps.logWarn('商店', `策略 ${strategy} 计算失败: ${e.message}，回退最高等级`);
        }
    }

    available.sort(byLevelAndId);
    if (strategy === 'preferred') {
        const preferred = plantingDeps.getPreferredSeed();
        if (preferred > 0) {
            const index = available.findIndex((candidate: any) => candidate.seedId === preferred);
            if (index >= 0) available.unshift(...available.splice(index, 1));
            else plantingDeps.logWarn('商店', `优先种子 ${preferred} 当前不可购买，回退自动选择`);
        }
    }
    return available;
}

async function purchaseSeed(goodsIdInput: unknown, countInput: unknown): Promise<any> {
    const goodsId = Math.floor(Number(goodsIdInput));
    const count = Math.floor(Number(countInput));
    if (!Number.isSafeInteger(goodsId) || goodsId <= 0) throw new Error('种子商品无效，请刷新后重试');
    if (!Number.isSafeInteger(count) || count <= 0 || count > 9999) throw new Error('购买数量必须是 1 到 9999 的整数');

    const { getShopInfo, buyGoods } = require('./api');
    const shopReply = await getShopInfo(2);
    const goods = (Array.isArray(shopReply.goods_list) ? shopReply.goods_list : []).find((entry: any) => plantingDeps.toNum(entry.id) === goodsId);
    if (!goods) throw new Error('种子商品已下架，请刷新后重试');
    const state = plantingDeps.getUserState();
    let requiredLevel = 0;
    for (const condition of goods.conds || []) {
        if (plantingDeps.toNum(condition.type) === 1) requiredLevel = plantingDeps.toNum(condition.param);
        if (plantingDeps.toNum(condition.type) === 2) throw new Error('该种子需要解锁卡，暂不支持直接购买');
    }
    if (!goods.unlocked || state.level < requiredLevel) throw new Error(requiredLevel ? '未达到种子解锁等级' : '种子尚未解锁');
    const limit = plantingDeps.toNum(goods.limit_count);
    const remaining = limit > 0 ? limit - plantingDeps.toNum(goods.bought_num) : Number.POSITIVE_INFINITY;
    if (remaining <= 0) throw new Error('该种子已达到限购数量');
    if (count > remaining) throw new Error('购买数量超过剩余限购数量');
    const price = plantingDeps.toNum(goods.price);
    if (price <= 0 || plantingDeps.toNum(state.gold) < price * count) throw new Error('金币不足或商品价格无效');
    const seedName = getPlantNameBySeedId(plantingDeps.toNum(goods.item_id));
    const reply = await plantingDeps.buyGoods(goodsId, count, price, buildLedgerAttribution({
        domain: 'farm',
        defaultSource: '自家农场',
        action: 'buy_seed',
        goodsId: plantingDeps.toNum(goods.item_id),
        detail: `已购买「${seedName}」种子 ×${count}（金币 ${price * count}）`,
        summaryAction: `购买种子「${seedName}」`,
        method: 'ShopService.BuyGoods',
        direction: 'out',
    }));
    let paidGold = 0;
    for (const item of reply.cost_items || []) {
        if (plantingDeps.toNum(item.id) === 1001) {
            paidGold += plantingDeps.toNum(item.count);
            state.gold = Math.max(0, plantingDeps.toNum(state.gold) - plantingDeps.toNum(item.count));
        }
    }
    plantingDeps.farmLedger.recordBuySeed({
        seedId: plantingDeps.toNum(goods.item_id),
        seedName: getPlantNameBySeedId(plantingDeps.toNum(goods.item_id)),
        count,
        totalCost: paidGold,
        unitPrice: price,
    });
    return reply;
}

async function getAvailableSeeds(propagateErrors: boolean = false): Promise<any[]> {
    const SEED_SHOP_ID: number = 2;
    const { getShopInfo } = require('./api');
    const state = plantingDeps.getUserState();
    let list: any[] = [];

    try {
        const shopReply = await getShopInfo(SEED_SHOP_ID);
        if (shopReply.goods_list) {
            for (const goods of shopReply.goods_list) {
                // 不再过滤不可用的种子，而是返回给前端展示状态
                let requiredLevel: number = 0;
                let requiresUnlockCard = false;
                for (const cond of goods.conds || []) {
                    if (plantingDeps.toNum(cond.type) === 1) requiredLevel = plantingDeps.toNum(cond.param);
                    if (plantingDeps.toNum(cond.type) === 2) requiresUnlockCard = true;
                }

                const limitCount = plantingDeps.toNum(goods.limit_count);
                const boughtNum = plantingDeps.toNum(goods.bought_num);
                const isSoldOut: boolean = limitCount > 0 && boughtNum >= limitCount;

                list.push({
                    seedId: plantingDeps.toNum(goods.item_id),
                    goodsId: plantingDeps.toNum(goods.id),
                    name: getPlantNameBySeedId(plantingDeps.toNum(goods.item_id)),
                    price: plantingDeps.toNum(goods.price),
                    itemCount: Math.max(1, plantingDeps.toNum(goods.item_count) || 1),
                    remainingPurchaseCount: limitCount > 0 ? Math.max(0, limitCount - boughtNum) : null,
                    requiredLevel,
                    requiresUnlockCard,
                    locked: !goods.unlocked || state.level < requiredLevel,
                    soldOut: isSoldOut,
                });
            }
        }
    } catch (e: any) {
        const wsErr = plantingDeps.getWsErrorState();
        if (!wsErr || Number(wsErr.code) !== 400) {
            plantingDeps.logWarn('商店', `获取商店失败: ${e.message}，使用本地备选列表`);
        }
        if (propagateErrors) throw e;
    }

    // 如果商店请求失败或为空，使用本地配置
    if (list.length === 0) {
        const allSeeds = getAllSeeds();
        list = allSeeds.map((s: any) => ({
            ...s,
            goodsId: 0,
            price: null, // 未知价格
            requiredLevel: s.requiredLevel, // 使用本地配置等级
            requiresUnlockCard: false,
            unknownMeta: true,
            locked: false,
            soldOut: false,
        }));
    }
    return list.sort((a: any, b: any) => {
        const av = a.requiredLevel ?? 9999;
        const bv = b.requiredLevel ?? 9999;
        return av - bv;
    });
}

async function getLandsDetail(propagateErrors: boolean = false): Promise<{ lands: any[]; summary: any; socialEvents: any[]; career: any }> {
    let lands: any[] = [];
    let summary: any = {};
    let socialEvents: any[] = [];
    try {
        const landsReply = await plantingDeps.getAllLands();
        socialEvents = buildFarmSocialEventDetails(landsReply);
        if (landsReply.lands) {
            const nowSec: number = plantingDeps.getServerTimeSec();
            const landsMap = buildLandMap(landsReply.lands);
            lands = landsReply.lands.map((land: any) => buildLandDetail(land, {
                friendMode: false,
                landsMap,
                nowSec,
            }));
            summary = summarizeLandDetails(lands);
        }
    } catch (e) {
        if (propagateErrors) throw e;
        lands = [];
        summary = {};
        socialEvents = [];
    }

    return {
        lands,
        summary,
        socialEvents,
        career: await plantingDeps.getCareerInfoOrNull(plantingDeps.getUserState().gid, propagateErrors),
    };
}

/**
 * 解析 landId -> 土地类型。仅在配置了土地限制时才解析，未配置的账号不额外请求土地。
 * 解析不出来时返回 undefined，调用方按不限制处理。
 */
async function resolveLandTypeMapForBagSeeds(knownLands: any[]): Promise<Map<number, string> | undefined> {
    if (Object.keys(plantingDeps.getBagSeedLandTypes() || {}).length === 0) return undefined;

    let lands: any[] = Array.isArray(knownLands) ? knownLands : [];
    if (lands.length === 0) {
        try {
            const latest = await plantingDeps.getAllLands();
            lands = Array.isArray(latest && latest.lands) ? latest.lands : [];
        } catch (e: any) {
            plantingDeps.logWarn('种植', `获取土地类型失败，本轮忽略背包种子的土地限制: ${e.message}`, {
                module: 'farm', event: '种植种子', result: 'land_type_error', strategy: 'bag_priority',
            });
            return undefined;
        }
    }

    const landTypeById = new Map<number, string>();
    for (const land of lands) {
        const landId = plantingDeps.toNum(land && land.id);
        if (!landId) continue;
        landTypeById.set(landId, getLandTypeByLevel(land.level));
    }
    if (landTypeById.size === 0) {
        plantingDeps.logWarn('种植', '无法确认土地类型，本轮忽略背包种子的土地限制', {
            module: 'farm', event: '种植种子', result: 'land_type_empty', strategy: 'bag_priority',
        });
    }
    return landTypeById;
}

async function autoPlantEmptyLands(deadLandIds: number[], emptyLandIds: number[], options: {
    propagateErrors?: boolean;
    knownLands?: any[];
    pacing?: PlantingPacing;
} = {}): Promise<any> {
    const pacing: PlantingPacing = options.pacing || { lastPlantAt: null };
    pacing.deferred = false;
    if ((deadLandIds.length > 0 || emptyLandIds.length > 0) && isSlicedPlanting(pacing) && getRemainingPlantDelayMs(pacing) > 0) {
        pacing.deferred = true;
        return { plantedLands: [] };
    }
    let landsToPlant: number[] = [...new Set<number>((Array.isArray(emptyLandIds) ? emptyLandIds : [])
        .map((id: any) => plantingDeps.toNum(id)).filter((id: number) => id > 0))];
    let latestLands: any[] = Array.isArray(options.knownLands) ? options.knownLands : [];
    const state = plantingDeps.getUserState();

    // 1. 铲除枯死/收获残留植物（一键操作），随后以服务端最新状态确认可用土地。
    if (Array.isArray(deadLandIds) && deadLandIds.length > 0) {
        try {
            await plantingDeps.removePlant(deadLandIds);
            plantingDeps.log('铲除', `已铲除${deadLandIds.length} 块(${deadLandIds.join(',')})`, {
                module: 'farm', event: '铲除植物', result: 'ok', count: deadLandIds.length
            });
            try {
                const latest = await plantingDeps.getAllLands();
                latestLands = Array.isArray(latest && latest.lands) ? latest.lands : [];
                landsToPlant = analyzeLands(latestLands).empty;
            } catch (e: any) {
                plantingDeps.logWarn('铲除', `铲除后确认土地失败，保留原有空地且不使用枯死地块: ${e.message}`, {
                    module: 'farm', event: '铲除植物', result: 'confirm_error'
                });
                if (options.propagateErrors) throw e;
            }
        } catch (e: any) {
            plantingDeps.logWarn('铲除', `批量铲除失败: ${e.message}`, {
                module: 'farm', event: '铲除植物', result: 'error'
            });
            if (options.propagateErrors) throw e;
        }
    }

    if (landsToPlant.length === 0) return { plantedLands: [] };

    const accountStrategy = String(plantingDeps.getPlantingStrategy() || '').trim();

    // 2×2 作物优先（prioritize2x2Crops 独立开关）：
    // 背包里的多格种子优先入土占满完整布局，剩余空地再走后续策略。
    // 与旧版一致只处理完整可种的布局；等待清空的区域本轮留给普通策略。
    if (landsToPlant.length > 0 && plantingDeps.getPrioritize2x2Crops()) {
        try {
            const { compareBagSeedGameOrder } = require('../../utils/bag-seed-order');
            const bagSeeds = await plantingDeps.getBagSeeds();
            // 只按背包存量与 2×2 占地筛选；种子等级仅表示商店解锁/购买门槛，不限制种植，
            // 能否种下由服务端 Plant 裁决（背包里高于当前等级的种子同样优先尝试）。
            const size2Seeds = (bagSeeds || [])
                .filter((seed: any) => seed && plantingDeps.toNum(seed.seedId) > 0 && plantingDeps.toNum(seed.count) > 0
                    && Math.max(1, plantingDeps.toNum(seed.plantSize) || getPlantSizeBySeedId(seed.seedId)) === 2)
                .sort(compareBagSeedGameOrder);
            const twoByTwoPlanted: number[] = [];
            for (const seed of size2Seeds) {
                if (landsToPlant.length === 0 || pacing.deferred) break;
                const layouts = selectNonOverlappingLayouts(buildPlantingLayouts(landsToPlant, 2), plantingDeps.toNum(seed.count));
                if (layouts.length === 0) continue;
                const result = await plantSeeds(seed.seedId, layouts.map((layout: PlantingLayout) => layout.anchorLandId), {
                    layouts, pacing, propagateErrors: options.propagateErrors,
                });
                const occupied = [...new Set([...(result.occupiedLandIds || []), ...(result.plantedLandIds || [])])];
                if (occupied.length > 0) {
                    plantingDeps.log('种植', `已优先种植 2×2 作物 ${seed.name}(${seed.seedId})，占地 ${occupied.join(',')}`, {
                        module: 'farm', event: '种植2x2作物', result: 'ok',
                        seedId: seed.seedId, landIds: occupied,
                    });
                    twoByTwoPlanted.push(...occupied);
                    landsToPlant = landsToPlant.filter((id: number) => !occupied.includes(id));
                }
                // 种植结果不完整/不确定时中断本轮 2×2 优先，避免布局交错。
                if (plantingDeps.toNum(result.planted) < layouts.length) break;
            }
            if (twoByTwoPlanted.length > 0) {
                await runFertilizerByConfig(twoByTwoPlanted, options);
            }
        } catch (e: any) {
            plantingDeps.logWarn('种植', `2×2 优先种植中断，继续普通种植: ${e.message}`, {
                module: 'farm', event: '种植2x2作物', result: 'error',
            });
            if (options.propagateErrors) throw e;
        }
    }

    // 任务作物优先（task_priority 策略或 prioritizeGrowthTasks 独立开关）：
    // 成长任务需要种植的种子优先入土，剩余空地再走后续策略。
    // task_priority 本身不决定补种，商店补种时回退到第二优先策略。
    const growthTaskPriorityEnabled = accountStrategy === 'task_priority' || plantingDeps.getPrioritizeGrowthTasks();
    const taskPlantedLands: number[] = [];
    if (landsToPlant.length > 0 && growthTaskPriorityEnabled) {
        try {
            const { getTaskInfo, normalizeTaskInfo } = require('../task');
            const { plantGrowthTasks } = require('./growth-planting');
            const taskResult = await plantGrowthTasks(landsToPlant, {
                getTasks: async () => {
                    const reply: any = await getTaskInfo();
                    if (!reply || !reply.task_info) throw new Error('任务响应缺少任务信息');
                    return normalizeTaskInfo(reply.task_info).growthTasks;
                },
                getBagSeeds,
                getPlant: (seedId: number) => getPlantBySeedId(seedId) || null,
                // 种子等级（ItemInfo.level / Plant.land_level_need）只是商店解锁与购买门槛，
                // 不限制种植；背包里已有的任务种子（包括高于当前等级的）一律交给服务端 Plant 裁决。
                isLocked: () => false,
                plantSeeds: (seedId: number, taskLandIds: number[], taskOptions: any) =>
                    plantSeeds(seedId, taskLandIds, { ...(taskOptions || {}), pacing, propagateErrors: options.propagateErrors }),
                buySeed: async (seedId: number, count: number, previousOwned: number) => {
                    const { getShopInfo } = require('./api');
                    const shopReply: any = await getShopInfo(2);
                    const goods = (shopReply.goods_list || []).find((item: any) => plantingDeps.toNum(item.item_id) === seedId && item.unlocked);
                    if (!goods || (goods.conds || []).some((cond: any) => plantingDeps.toNum(cond.type) !== 1 || plantingDeps.toNum(cond.param) > state.level)) return 0;
                    if (plantingDeps.toNum(goods.item_count) !== 1) return 0;
                    const price = plantingDeps.toNum(goods.price);
                    if (price <= 0) return 0;
                    const limit = plantingDeps.toNum(goods.limit_count);
                    const shopAvailable = limit > 0 ? Math.max(0, limit - plantingDeps.toNum(goods.bought_num)) : count;
                    const buyCount = Math.min(count, shopAvailable, Math.max(0, Math.floor(plantingDeps.toNum(state.gold) / price)));
                    if (!buyCount) return 0;
                    const taskSeedName = getPlantNameBySeedId(seedId);
                    await plantingDeps.buyGoods(plantingDeps.toNum(goods.id), buyCount, price, buildLedgerAttribution({
                        domain: 'farm',
                        defaultSource: '自家农场',
                        action: 'buy_seed',
                        goodsId: seedId,
                        detail: `已购买「${taskSeedName}」种子 ×${buyCount}（金币 ${price * buyCount}）`,
                        summaryAction: `购买种子「${taskSeedName}」`,
                        method: 'ShopService.BuyGoods',
                        direction: 'out',
                    }));
                    state.gold = Math.max(0, plantingDeps.toNum(state.gold) - buyCount * price);
                    // 以背包实际入库数量为准，不假设购买必然全部到账。
                    const bag = await plantingDeps.getBagSeeds();
                    const owned = plantingDeps.toNum((bag || []).find((seed: any) => plantingDeps.toNum(seed && seed.seedId) === seedId)?.count);
                    return Math.min(buyCount, Math.max(0, owned - previousOwned));
                },
                warn: (message: string) => plantingDeps.logWarn('成长种植', message),
            });
            taskPlantedLands.push(...(taskResult.plantedLandIds || []));
            landsToPlant = taskResult.remainingLandIds;
            if (taskPlantedLands.length > 0) {
                plantingDeps.log('种植', `已优先种植 ${taskPlantedLands.length} 块任务作物`, {
                    module: 'farm', event: '种植种子', result: 'growth_task_ok', count: taskPlantedLands.length,
                });
                await runFertilizerByConfig(taskPlantedLands, options);
            }
            if (taskResult.interrupted || landsToPlant.length === 0) {
                // 部分成功/结果不确定时本轮到此为止，剩余空地下轮重试，避免误购。
                return { plantedLands: [...new Set(taskPlantedLands)] };
            }
        } catch (e: any) {
            plantingDeps.logWarn('成长种植', `任务种植中断，下轮重试: ${e.message}`, {
                module: 'farm', event: '种植种子', result: 'growth_task_error',
            });
            if (options.propagateErrors) throw e;
            if (taskPlantedLands.length > 0) {
                await runFertilizerByConfig(taskPlantedLands, options);
                return { plantedLands: [...new Set(taskPlantedLands)] };
            }
        }
    }

    // 背包智能比较策略（bag_smart）：
    // 活动种子 > 经验收益 > 金币收益；非活动背包种子只有经验/时不低于“当前买得起的最佳商店种子”才先种，
    // 否则留在背包，直接买商店最佳经验种子（例如背包金币果 28/h < 商店秋菊 81/h → 买秋菊）。
    // 背包入选种子种完后，剩余空地回退 max_exp 继续从商店补种。
    if (accountStrategy === 'bag_smart') {
        let bagResult: any;
        try {
            const landTypeById = await resolveLandTypeMapForBagSeeds(latestLands);
            const allUnlockedLandIds = latestLands
                .filter((land: any) => !!(land && land.unlocked))
                .map((land: any) => plantingDeps.toNum(land.id))
                .filter((id: number) => id > 0);
            bagResult = await plantFromBagSmart(landsToPlant, landTypeById, {
                propagateErrors: options.propagateErrors,
                allUnlockedLandIds,
                pacing,
            });
        } catch (e: any) {
            plantingDeps.logWarn('种植', `背包智能比较失败，本轮跳过第二优先策略以避免误购: ${e.message}`, {
                module: 'farm', event: '种植种子', result: 'bag_smart_error', strategy: 'bag_smart',
            });
            if (options.propagateErrors) throw e;
            return { plantedLands: [] };
        }

        const plantedLands: string[] = bagResult.plantedLandIds || [];
        if (bagResult.fallbackAllowed && bagResult.remainingLandIds.length > 0 && !pacing.deferred) {
            const shopResult = await plantFromShop(bagResult.remainingLandIds, state, 'max_exp', { ...options, pacing });
            plantedLands.push(...(shopResult.plantedLands || []));
        }
        if (plantedLands.length > 0) {
            await runFertilizerByConfig(plantedLands, options);
        }
        return {
            plantedLands: [...new Set([...taskPlantedLands, ...plantedLands])],
            deferredLandIds: bagResult.deferredLandIds || [],
        };
    }

    // 背包种子优先策略
    if (accountStrategy === 'bag_priority') {
        let bagResult: any;
        try {
            const landTypeById = await resolveLandTypeMapForBagSeeds(latestLands);
            const allUnlockedLandIds = latestLands
                .filter((land: any) => !!(land && land.unlocked))
                .map((land: any) => plantingDeps.toNum(land.id))
                .filter((id: number) => id > 0);
            bagResult = await plantFromBagSeeds(landsToPlant, landTypeById, {
                propagateErrors: options.propagateErrors,
                allUnlockedLandIds,
                pacing,
            });
        } catch (e: any) {
            plantingDeps.logWarn('种植', `读取背包种子失败，本轮跳过第二优先策略以避免误购: ${e.message}`, {
                module: 'farm',
                event: '种植种子',
                result: 'bag_load_error',
            });
            if (options.propagateErrors) throw e;
            return { plantedLands: [] };
        }

        const plantedLands: number[] = bagResult.plantedLandIds || [];

        // 如果允许回退且有剩余空地，使用第二优先策略补种
        if (bagResult.fallbackAllowed && bagResult.remainingLandIds.length > 0 && !pacing.deferred) {
            const fallbackStrategy = plantingDeps.getBagSeedFallbackStrategy() || 'level';
            plantingDeps.log('种植', `开始按第二优先策略"${getPlantingStrategyLabel(fallbackStrategy)}"补种剩余空地`, {
                module: 'farm',
                event: '种植种子',
                result: 'fallback_start',
                strategy: fallbackStrategy,
                remainingCount: bagResult.remainingLandIds.length,
            });
            const shopResult = await plantFromShop(bagResult.remainingLandIds, state, fallbackStrategy, { ...options, pacing });
            plantedLands.push(...(shopResult.plantedLands || []));
        }

        // 施肥
        if (plantedLands.length > 0) {
            await runFertilizerByConfig(plantedLands, options);
        }
        return {
            plantedLands: [...new Set([...taskPlantedLands, ...plantedLands])],
            deferredLandIds: bagResult.deferredLandIds || [],
        };
    }

    // 其他策略：从商店购买种植；task_priority 的补种按第二优先策略排序
    const shopFallbackStrategy = accountStrategy === 'task_priority' ? (plantingDeps.getBagSeedFallbackStrategy() || 'level') : undefined;
    const shopResult = await plantFromShop(landsToPlant, state, shopFallbackStrategy, { ...options, pacing });
    if (shopResult.plantedLands && shopResult.plantedLands.length > 0) {
        await runFertilizerByConfig(shopResult.plantedLands, options);
    }
    if (taskPlantedLands.length > 0) {
        return {
            ...shopResult,
            plantedLands: [...new Set([...taskPlantedLands, ...(shopResult.plantedLands || [])])],
        };
    }
    return shopResult;
}

async function plantFromShop(landsToPlant: number[], state: any, overrideStrategy?: string, options: { propagateErrors?: boolean; pacing?: PlantingPacing } = {}): Promise<any> {
    const pacing = options.pacing || { lastPlantAt: null };
    if (pacing.deferred || (isSlicedPlanting(pacing) && getRemainingPlantDelayMs(pacing) > 0)) {
        pacing.deferred = true;
        return { plantedLands: [], remainingLandIds: [...landsToPlant], uncertain: false };
    }
    let remainingLandIds: number[] = [...new Set<number>((Array.isArray(landsToPlant) ? landsToPlant : [])
        .map((id: any) => plantingDeps.toNum(id)).filter((id: number) => id > 0))];
    const plantedLands: number[] = [];
    let uncertain = false;
    const strategyKey = `${plantingDeps.getPlantingStrategy()}:${overrideStrategy || ''}:${plantingDeps.getPreferredSeed()}`;
    if (pacing.shopSeed?.strategy !== strategyKey) delete pacing.shopSeed;
    // 分次种植可能留下已购的一包种子。即使商品已售罄，也先核对背包后使用余量。
    if (pacing.shopSeed) {
        const seedId = pacing.shopSeed.seedId;
        const bag = await plantingDeps.getBagSeeds();
        const count = Math.min(pacing.shopSeed.remaining, plantingDeps.toNum(bag.find((seed: any) => plantingDeps.toNum(seed.seedId) === seedId)?.count));
        const layouts = selectNonOverlappingLayouts(buildPlantingLayouts(remainingLandIds, getPlantSizeBySeedId(seedId)), count);
        if (layouts.length > 0) {
            const result = await plantSeeds(seedId, layouts.map((layout: PlantingLayout) => layout.anchorLandId), {
                layouts, pacing, propagateErrors: options.propagateErrors,
            });
            plantedLands.push(...result.plantedLandIds);
            const consumed = new Set([...result.reservedLandIds, ...result.occupiedLandIds]);
            remainingLandIds = remainingLandIds.filter(id => !consumed.has(id));
            pacing.shopSeed.remaining = count - result.planted;
            if (result.uncertain || pacing.shopSeed.remaining <= 0) delete pacing.shopSeed;
            if (result.uncertain || remainingLandIds.length === 0) return { plantedLands, remainingLandIds, uncertain: result.uncertain };
            if (isSlicedPlanting(pacing) || pacing.deferred) {
                pacing.deferred = true;
                return { plantedLands, remainingLandIds, uncertain: false };
            }
        }
        delete pacing.shopSeed;
    }
    let candidates: any[] = [];
    try {
        candidates = await findBestSeed(overrideStrategy);
    } catch (e: any) {
        plantingDeps.logWarn('商店', `查询失败: ${e.message}`);
        if (options.propagateErrors) throw e;
        return { plantedLands, remainingLandIds, uncertain: true };
    }
    if (candidates.length === 0) return { plantedLands, remainingLandIds, uncertain: false };

    for (const candidate of candidates) {
        if (remainingLandIds.length === 0 || uncertain || pacing.deferred) break;
        const seedName = getPlantNameBySeedId(candidate.seedId);
        const plantCfg = getPlantBySeedId(candidate.seedId);
        const plantSize = getPlantSizeBySeedId(candidate.seedId);
        const growTime = plantCfg ? getPlantGrowTime(plantCfg.id) : 0;
        const growTimeStr = growTime > 0 ? ` 生长${formatGrowTime(growTime)}` : '';
        const allLayouts: PlantingLayout[] = buildPlantingLayouts(remainingLandIds, plantSize);
        let layouts: PlantingLayout[] = selectNonOverlappingLayouts(allLayouts, allLayouts.length);
        if (layouts.length === 0) {
            plantingDeps.log('种植', `${seedName} 无合法${plantSize}x${plantSize} 布局，继续下一候选`, {
                module: 'farm', event: '种植种子', result: 'skip_no_layout', seedId: candidate.seedId,
                plantSize, emptyCount: remainingLandIds.length
            });
            continue;
        }

        if (isSlicedPlanting(pacing)) layouts = layouts.slice(0, 1);

        const unitItemCount = Math.max(1, plantingDeps.toNum(candidate.unitItemCount) || 1);
        const requiredSeedCount = layouts.length;
        const requiredPurchaseUnits = Math.ceil(requiredSeedCount / unitItemCount);
        const maxPurchaseUnits = Number(candidate.maxPurchaseCount);
        const affordablePurchaseUnits = Math.floor(Math.max(0, plantingDeps.toNum(state && state.gold)) / candidate.price);
        const purchaseUnits = Math.min(
            requiredPurchaseUnits,
            Number.isFinite(maxPurchaseUnits) ? maxPurchaseUnits : requiredPurchaseUnits,
            affordablePurchaseUnits,
        );
        if (purchaseUnits <= 0) {
            plantingDeps.logWarn('商店', `金币或限购额度不足，无法购买 ${seedName} 种子，继续下一候选`, {
                module: 'farm', event: '购买种子跳过', result: 'insufficient_gold_or_limit',
                seedId: candidate.seedId, price: candidate.price, current: plantingDeps.toNum(state && state.gold)
            });
            continue;
        }
        let needCount = Math.min(requiredSeedCount, purchaseUnits * unitItemCount);
        layouts = layouts.slice(0, needCount);
        if (needCount < requiredSeedCount) {
            plantingDeps.log('商店', plantSize > 1
                ? `金币或限购额度有限，只尝试种植${needCount} 组${plantSize}x${plantSize} 作物`
                : `金币或限购额度有限，只种 ${needCount} 块地`);
        }

        plantingDeps.log('商店', `选择种子: ${seedName} (${candidate.seedId}) 价格=${candidate.price}金币${growTimeStr}`, {
            module: 'warehouse', event: '选择种子', seedId: candidate.seedId, price: candidate.price,
            count: needCount, purchaseUnits, unitItemCount
        });

        let actualSeedId = candidate.seedId;
        let receivedSeedCount = purchaseUnits * unitItemCount;
        try {
            const buyReply = await plantingDeps.buyGoods(candidate.goodsId, purchaseUnits, candidate.price, buildLedgerAttribution({
                domain: 'farm',
                defaultSource: '自家农场',
                action: 'buy_seed',
                goodsId: candidate.seedId,
                detail: `已购买「${seedName}」种子 ×${receivedSeedCount}（金币 ${candidate.price * purchaseUnits}）`,
                summaryAction: `购买种子「${seedName}」`,
                method: 'ShopService.BuyGoods',
                direction: 'out',
            }));
            if (buyReply.get_items && buyReply.get_items.length > 0) {
                const gotItem = buyReply.get_items[0];
                const gotId = plantingDeps.toNum(gotItem && gotItem.id);
                const gotCount = plantingDeps.toNum(gotItem && gotItem.count);
                if (gotId > 0) actualSeedId = gotId;
                if (gotCount > 0) receivedSeedCount = gotCount;
                if (gotCount > 0 && gotCount < needCount) {
                    needCount = gotCount;
                    layouts = layouts.slice(0, needCount);
                }
            }
            if (buyReply.cost_items) {
                for (const item of buyReply.cost_items) state.gold -= plantingDeps.toNum(item.count);
            }
            plantingDeps.farmLedger.recordBuySeed({
                seedId: actualSeedId,
                seedName: getPlantNameBySeedId(actualSeedId),
                count: receivedSeedCount,
                totalCost: candidate.price * purchaseUnits,
                unitPrice: candidate.price,
            });
            plantingDeps.log('购买', `已购买${getPlantNameBySeedId(actualSeedId)}种子 x${purchaseUnits * unitItemCount}, 花费 ${candidate.price * purchaseUnits} 金币`, {
                module: 'warehouse', event: '购买种子', result: 'ok', seedId: actualSeedId,
                count: purchaseUnits * unitItemCount, purchaseUnits, cost: candidate.price * purchaseUnits
            });
        } catch (e: any) {
            plantingDeps.logWarn('购买', `${seedName} 购买结果不确定，停止后续购买: ${e.message}`, {
                module: 'warehouse', event: '购买种子', result: 'purchase_uncertain', seedId: candidate.seedId
            });
            if (options.propagateErrors) throw e;
            uncertain = true;
            break;
        }

        const result = await plantSeeds(actualSeedId, layouts.map(layout => layout.anchorLandId), {
            maxPlantCount: needCount,
            layouts,
            propagateErrors: options.propagateErrors,
            pacing,
        });
        plantedLands.push(...result.plantedLandIds);
        const consumed = new Set<number>([
            ...result.reservedLandIds,
            ...result.occupiedLandIds,
        ].map((id: any) => plantingDeps.toNum(id)).filter((id: number) => id > 0));
        remainingLandIds = remainingLandIds.filter(id => !consumed.has(id));
        plantingDeps.log('种植', plantSize > 1
            ? `已种植${result.planted} 组${plantSize}x${plantSize} 作物，占用${result.occupiedLandIds.length} 块地 (${result.occupiedLandIds.join(',')})`
            : `已在 ${result.planted} 块地种植 (${result.plantedLandIds.join(',')})`, {
            module: 'farm', event: '种植种子', result: result.uncertain ? 'uncertain' : 'ok',
            seedId: actualSeedId, count: result.planted, occupiedCount: result.occupiedLandIds.length
        });
        if (result.uncertain) {
            uncertain = true;
            plantingDeps.logWarn('种植', `${seedName} 种植或占地状态不确定，停止后续购买`, {
                module: 'farm', event: '种植种子', result: 'plant_uncertain', seedId: actualSeedId
            });
        } else if (pacing.defer) {
            if (receivedSeedCount > result.planted) pacing.shopSeed = { seedId: actualSeedId, strategy: strategyKey, remaining: receivedSeedCount - result.planted };
            if (isSlicedPlanting(pacing) && result.planted > 0 && remainingLandIds.length > 0) pacing.deferred = true;
        }
    }

    return { plantedLands: [...new Set(plantedLands)], remainingLandIds, uncertain };
}

const fertilizerService = new (require('./fertilizer').FertilizerService)({
    getAutomation,
    getAllLands,
    fertilize: (...args: any[]) => require('./api').fertilize(...args),
    fertilizeBatchAuto: (...args: any[]) => require('./api').fertilizeBatchAuto(...args),
    fertilizeOrganicLoop: (...args: any[]) => require('./api').fertilizeOrganicLoop(...args),
    fertilizeOne: (...args: any[]) => require('./api').fertilizeOne(...args),
    isRipeningOnlyMode,
    runRipeningFertilizer,
    landAnalysis: require('./land-analysis'),
    toNum,
    getServerTimeSec,
    log,
    logWarn,
    recordOperation,
});

async function runFertilizerByConfig(plantedLands: any[] = [], options: { skipNormal?: boolean; reason?: string; propagateErrors?: boolean } = {}): Promise<{ normal: number; organic: number }> {
    return fertilizerService.runByConfig(plantedLands, options);
}

async function fertilizeOwnLand(landIdInput: unknown, fertilizerTypeInput: unknown): Promise<any> {
    return fertilizerService.fertilizeOwnLand(landIdInput, fertilizerTypeInput);
}

module.exports = {
    ...require('./planting-strategy'),
    plantingDeps,
    getRemainingPlantDelayMs,
    getPlantSizeBySeedId,
    plantSeeds,
    plantFromBagSeeds,
    plantFromBagSmart,
    selectBagSmartPlan,
    findBestSeed,
    getAvailableSeeds,
    purchaseSeed,
    getLandsDetail,
    autoPlantEmptyLands,
    plantFromShop,
    runFertilizerByConfig,
    fertilizeOwnLand,
};
