import shineAnimalConfig from '../../gameConfig/ranch/MCAnimalShine.json';
import shineSeriesConfig from '../../gameConfig/ranch/MCAnimalShineSeries.json';
export {};

const {
    animalMap: defaultAnimalMap,
    mutationMap: defaultMutationMap,
    facilityMap: defaultFacilityMap,
    itemDto: defaultItemDto,
    quantity,
} = require('./model');

export type RanchSceneFacilityKind = 'main' | 'coop' | 'shed' | 'grassMachine' | 'board' | 'lab' | 'other';

const GIANT_SCALE_CAP_BY_TIER: Record<number, number> = {
    1: 12000,
    2: 13000,
    3: 14000,
    4: 15000,
};

const SHINE_TIER_NAMES: Record<number, string> = {
    1: '微光',
    2: '流光',
    3: '耀光',
    4: '璀璨',
    5: '极曜',
};

const shineSeriesById = new Map<number, { series_id: number; series_name: string; spine_suffix: string }>(
    (Array.isArray(shineSeriesConfig) ? shineSeriesConfig : []).map((row: any) => [
        Number(row.series_id),
        {
            series_id: Number(row.series_id),
            series_name: String(row.series_name || ''),
            spine_suffix: String(row.spine_suffix || ''),
        },
    ]),
);

const shineCubIdSet = new Set<number>(
    (Array.isArray(shineAnimalConfig) ? shineAnimalConfig : [])
        .map((row: any) => Number(row.cub_item_id))
        .filter((id: number) => id > 0),
);

function parseStageScale(stageScaleRaw: unknown, stage: number): number {
    if (typeof stageScaleRaw !== 'string' || !stageScaleRaw.trim()) return 1;
    const key = String(Math.max(1, Math.min(4, Math.floor(Number(stage) || 1))));
    for (const part of stageScaleRaw.split(';')) {
        const [k, v] = part.split(':');
        if (k && k.trim() === key) {
            const parsed = Number(v);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
    }
    return 1;
}

function parseAdultStageScale(stageScaleRaw: unknown): number {
    return parseStageScale(stageScaleRaw, 4);
}

function clampMutationScaleBp(bp: number, tier: number): number {
    const val = Number(bp) || 0;
    if (val <= 0) return val;
    const t = Math.floor(Number(tier) || 0);
    const max = t > 0 && GIANT_SCALE_CAP_BY_TIER[t] != null ? GIANT_SCALE_CAP_BY_TIER[t] : 15000;
    return Math.min(val, max);
}

function resolveAnimalAppearance(
    rawAnimal: any,
    animalMap: Map<number, any> = defaultAnimalMap,
    mutationMap: Map<number, any> = defaultMutationMap,
): any {
    const animalId = Number(rawAnimal?.animal_id) || 0;
    const cfg = animalMap.get(animalId);
    const mainMut = rawAnimal?.mutation || null;
    const mainType = Number(mainMut?.mutation_type) || 0;
    const extras: any[] = Array.isArray(mainMut?.extra_mutations) ? mainMut.extra_mutations : [];

    const giantExtra = extras.find((m: any) => Number(m?.mutation_type) === 1) || null;
    const isGiant = mainType === 1 || Boolean(giantExtra);

    const shineExtra = extras.find((m: any) => Number(m?.mutation_type) === 2 && m?.shine)
        || extras.find((m: any) => Number(m?.mutation_type) === 2)
        || null;
    const mainShineData = (mainType === 2 && mainMut?.shine) ? mainMut.shine : null;
    const shineData = mainShineData || shineExtra?.shine || (mainMut?.shine || null);

    const seriesIdRaw = Number(shineData?.series_id) || 0;
    const series = shineSeriesById.get(seriesIdRaw) || null;
    const colorId = series ? series.series_id : 0;

    const sourceCubId = Number(rawAnimal?.source_cub_id) || 0;
    const isShine = mainType === 2
        || Boolean(shineExtra)
        || colorId > 0
        || (sourceCubId > 0 && shineCubIdSet.has(sourceCubId));

    let tier = 0;
    if (isShine) {
        if (shineData && Number(shineData.tier) > 0) tier = Number(shineData.tier);
        else if (mainType === 2 && Number(mainMut?.tier) > 0) tier = Number(mainMut.tier);
    }
    const score = isShine ? (Number(shineData?.point) || 0) : 0;
    const variantSuffix = (isShine && series && series.spine_suffix) ? series.spine_suffix : null;
    const colorName = (isShine && series) ? series.series_name : '';
    const tierName = (isShine && tier > 0) ? (SHINE_TIER_NAMES[tier] || '') : '';

    let scaleBp = 10000;
    if (isGiant) {
        const giantTier = mainType === 1 ? (Number(mainMut?.tier) || 0) : 0;
        const explicitBp = (mainType === 1 ? Number(mainMut?.scale_bp) : 0) || Number(giantExtra?.scale_bp) || 0;
        const fallbackBp = Number(mutationMap.get(animalId)?.giant_scale) || 15000;
        scaleBp = clampMutationScaleBp(explicitBp > 0 ? explicitBp : fallbackBp, giantTier);
    }

    const stageScale = parseStageScale(cfg?.stage_scale, Number(rawAnimal?.stage));
    const adultStageScale = parseAdultStageScale(cfg?.stage_scale);

    return {
        isGiant,
        isShine,
        colorId,
        colorName,
        tier,
        tierName,
        score,
        variantSuffix,
        scaleBp,
        stageScale,
        adultStageScale,
    };
}

function resolveAnimalScaleBp(rawAnimal: any, mutationMap: Map<number, any> = defaultMutationMap): number {
    return resolveAnimalAppearance(rawAnimal, defaultAnimalMap, mutationMap).scaleBp;
}

function resolveFacilityKind(facility: any, metadata: any): RanchSceneFacilityKind {
    const moduleType = Number(facility?.module_type) || 0;
    if (moduleType === 6) return 'coop';
    if (moduleType === 7) return 'shed';
    if (moduleType === 8) return 'grassMachine';
    if (moduleType === 10) return 'lab';

    const cfgType = typeof metadata?.module_type === 'string' ? metadata.module_type : '';
    if (cfgType === 'MODULE_TYPE_RANCH_COOP') return 'coop';
    if (cfgType === 'MODULE_TYPE_RANCH_SHED') return 'shed';
    if (cfgType === 'MODULE_TYPE_FEED_MACHINE') return 'grassMachine';
    if (cfgType === 'MODULE_TYPE_RANCH_LAB') return 'lab';
    if (cfgType === 'MODULE_TYPE_MAIN_CITY') return 'main';
    if (cfgType === 'MODULE_TYPE_MESSAGE_BOARD') return 'board';

    const fid = Number(facility?.facility_id) || 0;
    const prefix = Math.floor(fid / 1000);
    if (prefix === 1001) return 'main';
    if (prefix === 6001) return 'coop';
    if (prefix === 6002) return 'shed';
    if (prefix === 7001) return 'grassMachine';
    if (prefix === 8001) return 'lab';
    if (prefix === 11001 || fid === 11001001) return 'board';

    return 'other';
}

function normalizeShineWalkers(
    shineWalkers: any,
    sourceType: 'panel' | 'snapshot' = 'panel',
    animalMap: Map<number, any> = defaultAnimalMap,
    itemDtoFn: (item: any) => any = defaultItemDto,
): any[] | null {
    if (shineWalkers === null || shineWalkers === undefined) return null;
    if (!Array.isArray(shineWalkers)) return null;
    return shineWalkers.map((entry: any) => {
        const isSnapshot = sourceType === 'snapshot' || Boolean(entry?.entityId);
        const slot = isSnapshot ? 0 : (Number(entry?.slot) || 0);
        const entityId = entry?.entityId ? String(entry.entityId) : undefined;
        const key = entry?.key ? String(entry.key) : (isSnapshot ? `entity:${entityId || '0'}` : `panel:${slot}`);
        const canClaimReward = !isSnapshot && entry?.canClaimReward !== false;
        const animalId = entry?.animalId && Number(entry.animalId) > 0 ? Number(entry.animalId) : null;
        const colorIdRaw = Number(entry?.colorId) || 0;
        const series = shineSeriesById.get(colorIdRaw) || null;
        const colorId = series ? series.series_id : 0;
        const tier = Number(entry?.tier) || 0;
        const score = Number(entry?.score) || 0;
        const cfg = animalId ? animalMap.get(animalId) : null;
        const stageScale = Number(entry?.stageScale) > 0
            ? Number(entry.stageScale)
            : parseAdultStageScale(cfg?.stage_scale);
        const productId = Number(cfg?.product_item?.id) || 0;
        const image = entry?.image
            ? String(entry.image)
            : (productId > 0 ? String(itemDtoFn({ id: productId, count: 1 })?.image || '') : '');
        const name = String(entry?.name || (cfg ? `闪耀${cfg.name}` : '闪耀动物'));
        return {
            key,
            slot,
            ...(entityId ? { entityId } : {}),
            itemId: Number(entry?.itemId) || 0,
            animalId,
            name,
            image,
            colorId,
            colorName: series ? series.series_name : '',
            variantSuffix: series ? series.spine_suffix : null,
            tier,
            tierName: tier > 0 ? (SHINE_TIER_NAMES[tier] || '') : '',
            score,
            stageScale,
            canClaimReward,
            pendingGifts: Math.max(0, Number(entry?.pendingGifts) || 0),
            nextDropAtMs: Math.max(0, Number(entry?.nextDropAtMs) || 0),
            dropIntervalMs: Math.max(0, Number(entry?.dropIntervalMs) || 0),
        };
    });
}

function parseRanchDecorSnapshotWalkers(
    snapshot: any,
    animalMap: Map<number, any> = defaultAnimalMap,
    itemDtoFn: (item: any) => any = defaultItemDto,
): any[] | null {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const decors: any[] = Array.isArray(snapshot.decors) ? snapshot.decors : [];
    const rawList = decors
        .filter((d: any) => d && d.is_placed === true && d.roaming_animal != null)
        .map((d: any) => {
            const item = d.roaming_animal?.item || {};
            const creatures: any[] = Array.isArray(item?.detail?.animals) ? item.detail.animals : [];
            const creature = creatures.find((c: any) => Number(c?.animal_id) > 0) || creatures[0] || null;
            const rp = item?.item_detail?.ranch_product || {};
            const animalId = Number(creature?.animal_id) > 0
                ? Number(creature.animal_id)
                : (Number(rp.src_animal_id) > 0 ? Number(rp.src_animal_id) : null);

            const decorColor = creature?.shine?.color || null;
            let colorId = Number(decorColor?.color) || 0;
            let tier = Number(decorColor?.tier) || 0;
            let score = Number(decorColor?.score) || 0;
            if (!colorId && !tier && !score) {
                const mutations: any[] = Array.isArray(rp.mutations) ? rp.mutations : [];
                const shineMut = mutations.find((m: any) => Number(m?.mutation_type) === 2 && m?.shine)
                    || mutations.find((m: any) => m?.shine)
                    || null;
                const shine = shineMut?.shine || null;
                colorId = Number(shine?.series_id) || 0;
                tier = Number(shine?.tier) || 0;
                score = Number(shine?.point) || 0;
            }

            const entityId = quantity(d.entity_id);
            const cfg = animalId ? animalMap.get(animalId) : null;
            const reward = d.reward || {};
            return {
                key: `entity:${entityId}`,
                entityId,
                slot: 0,
                itemId: Number(d.item_id) || Number(item.id) || 0,
                animalId,
                name: cfg ? `闪耀${cfg.name}` : '闪耀动物',
                colorId,
                tier,
                score,
                canClaimReward: false,
                pendingGifts: Math.max(0, Number(reward.pending_count) || 0),
                nextDropAtMs: Math.max(0, Number(reward.next_reward_at_ms) || 0),
                dropIntervalMs: Math.max(0, Number(reward.interval_ms) || 0),
            };
        });
    return normalizeShineWalkers(rawList, 'snapshot', animalMap, itemDtoFn);
}

function buildRanchSceneDto(homesteadCells: any, options: any = {}): any {
    const animalMap: Map<number, any> = options.animalMap || defaultAnimalMap;
    const mutationMap: Map<number, any> = options.mutationMap || defaultMutationMap;
    const facilityMap: Map<number, any> = options.facilityMap || defaultFacilityMap;
    const itemDtoFn: (item: any) => any = options.itemDto || defaultItemDto;
    const animalDtoFn: (animal: any) => any = options.animalDto || require('./state').animalDto;
    const level = Number(options.level) || 0;
    const canActivateFn: ((facility: any, level: number) => boolean) | null = typeof options.canActivateFacility === 'function'
        ? options.canActivateFacility
        : null;

    const gridWidthRaw = Number(homesteadCells?.grid_width);
    const gridHeightRaw = Number(homesteadCells?.grid_height);
    const gridWidth = Number.isFinite(gridWidthRaw) && gridWidthRaw > 0 ? Math.floor(gridWidthRaw) : 25;
    const gridHeight = Number.isFinite(gridHeightRaw) && gridHeightRaw > 0 ? Math.floor(gridHeightRaw) : 25;

    const rawCells = Array.isArray(homesteadCells?.cells) ? homesteadCells.cells : [];
    const cells = rawCells.map((cell: any) => ({
        id: quantity(cell?.cell_id),
        x: Number(cell?.grid_x) || 0,
        y: Number(cell?.grid_y) || 0,
        status: Number(cell?.status) || 0,
        occupiedBy: quantity(cell?.occupied_by),
        regionId: Number(cell?.region_id) || 0,
        unlockEndTime: Number(cell?.unlock_end_time) || 0,
    }));

    const overrideRanches = Array.isArray(options.ranches) ? options.ranches : null;
    const ranchById = new Map<string, any>();
    if (overrideRanches) {
        for (const ranch of overrideRanches) {
            const rid = quantity(ranch?.ranch_inst_id);
            if (rid && rid !== '0') ranchById.set(rid, ranch);
        }
    }

    const eligibleSteal: Array<{ ranchId: string; slot: number }> | null = Array.isArray(options.eligibleSteal)
        ? options.eligibleSteal
        : null;
    const animalExtras = options.animalExtras || null;
    const getExtra = (ranchId: string, animal: any): Record<string, any> | null => {
        if (!animalExtras) return null;
        if (typeof animalExtras === 'function') return animalExtras(ranchId, animal) || null;
        if (typeof animalExtras.get === 'function') {
            return animalExtras.get(`${ranchId}:${animal?.animal_inst_id}`) || null;
        }
        return null;
    };

    const rawFacilities = Array.isArray(homesteadCells?.facilities) ? homesteadCells.facilities : [];
    const facilities = rawFacilities.map((facility: any) => {
        const id = quantity(facility?.instance_id);
        const facilityId = Number(facility?.facility_id) || 0;
        const metadata = facilityMap.get(facilityId);
        const kind = resolveFacilityKind(facility, metadata);
        const embeddedRanch = facility?.ranch || null;
        const embeddedRanchId = embeddedRanch ? quantity(embeddedRanch.ranch_inst_id) : '0';
        const lookupRanchId = embeddedRanchId && embeddedRanchId !== '0' ? embeddedRanchId : id;
        const matchedOverride = overrideRanches ? ranchById.get(lookupRanchId) || null : null;
        const effectiveRanch = matchedOverride || embeddedRanch || null;
        const ranchInstId = effectiveRanch
            ? (quantity(effectiveRanch.ranch_inst_id) !== '0' ? quantity(effectiveRanch.ranch_inst_id) : (kind === 'coop' || kind === 'shed' ? id : null))
            : (kind === 'coop' || kind === 'shed' ? id : null);

        const rawAnimals = Array.isArray(effectiveRanch?.animals) ? effectiveRanch.animals : [];
        const animals = rawAnimals.map((animal: any) => {
            const base = animalDtoFn(animal);
            const animalId = Number(animal?.animal_id) || 0;
            const cfg = animalMap.get(animalId);
            const appearance = resolveAnimalAppearance(animal, animalMap, mutationMap);
            const baseName = cfg?.name || `动物${animalId}`;
            const displayName = `${appearance.isGiant ? '巨大' : ''}${appearance.isShine ? '闪耀' : ''}${baseName}`;
            const productItemId = appearance.isGiant
                ? (Number(mutationMap.get(animalId)?.giant_product_item) || Number(cfg?.product_item?.id) || 0)
                : (Number(cfg?.product_item?.id) || 0);
            const displayImage = productItemId > 0
                ? String(itemDtoFn({ id: productItemId, count: 1 })?.image || base.image || '')
                : String(base.image || '');
            const mutation = base.mutation ? { ...base.mutation, scaleBp: appearance.scaleBp } : null;
            const extra = ranchInstId ? getExtra(ranchInstId, animal) : null;
            return {
                ...base,
                name: displayName,
                displayName,
                image: displayImage,
                displayImage,
                appearance,
                stageScale: appearance.stageScale,
                scaleBp: appearance.scaleBp,
                mutation,
                ...(extra || {}),
            };
        });

        const rawHazards = Array.isArray(effectiveRanch?.hazards) ? effectiveRanch.hazards : [];
        const hazards = rawHazards.map((hazard: any) => ({
            id: quantity(hazard?.hazard_id),
            type: Number(hazard?.hazard_type) || 0,
        }));

        const rawShelves = Array.isArray(effectiveRanch?.shelves) ? effectiveRanch.shelves : [];
        const shelves = rawShelves.map((shelf: any) => {
            const slot = Number(shelf?.slot_index) || 0;
            const canSteal = eligibleSteal && ranchInstId
                ? eligibleSteal.some(target => target.ranchId === ranchInstId && target.slot === slot)
                : shelf?.can_steal === true;
            return {
                slot,
                remaining: quantity(shelf?.total_remain),
                canCollect: shelf?.can_collect === true,
                canSteal,
            };
        });

        const grassRaw = effectiveRanch?.grass || null;
        const grass = grassRaw ? {
            amount: quantity(grassRaw.amount),
            emptyAtMs: Number(grassRaw.empty_at_ms) || 0,
        } : null;

        const feedRaw = facility?.feed_machine || null;
        const feed = feedRaw ? {
            count: quantity(feedRaw.feed_count),
            capacity: Number(facility?.capacity) || 0,
            remainingSec: quantity(feedRaw.remaining_secs),
            status: Number(feedRaw.status) || 0,
        } : null;

        const occupiedCellIds = Array.isArray(facility?.occupied_cell_ids)
            ? facility.occupied_cell_ids.map((cid: any) => quantity(cid))
            : [];

        const stateNum = Number(facility?.state) || 0;
        const canActivate = canActivateFn ? canActivateFn(facility, level) : false;

        return {
            id,
            facilityId,
            name: metadata?.name || `设施${facilityId}`,
            moduleType: Number(facility?.module_type) || 0,
            kind,
            positionX: Number(facility?.position_x) || 0,
            positionY: Number(facility?.position_y) || 0,
            width: Number(facility?.width) || 0,
            height: Number(facility?.height) || 0,
            rotation: Number(facility?.rotation) || 0,
            occupiedCellIds,
            state: stateNum,
            active: stateNum === 1,
            canActivate,
            level: Number(facility?.level) || 0,
            upgradeState: Number(facility?.upgrade_state) || 0,
            upgradeEndTime: Number(facility?.upgrade_end_time) || 0,
            ranchInstId,
            feed,
            grass,
            hazards,
            shelves,
            animalCount: effectiveRanch ? (Number(effectiveRanch.animal_count) || animals.length) : animals.length,
            capacity: Number(effectiveRanch?.capacity ?? facility?.capacity) || 0,
            animals,
        };
    });

    let shineWalkers: any[] | null = null;
    if (options.shineWalkers !== undefined && options.shineWalkers !== null) {
        shineWalkers = normalizeShineWalkers(options.shineWalkers, options.shineWalkerSource || 'panel', animalMap, itemDtoFn);
    } else if (options.ranchDecorSnapshot !== undefined && options.ranchDecorSnapshot !== null) {
        shineWalkers = parseRanchDecorSnapshotWalkers(options.ranchDecorSnapshot, animalMap, itemDtoFn);
    }

    return {
        gridWidth,
        gridHeight,
        cells,
        facilities,
        shineWalkers,
    };
}

module.exports = {
    buildRanchSceneDto,
    parseStageScale,
    parseAdultStageScale,
    clampMutationScaleBp,
    resolveAnimalAppearance,
    resolveAnimalScaleBp,
    resolveFacilityKind,
    normalizeShineWalkers,
    parseRanchDecorSnapshotWalkers,
};
