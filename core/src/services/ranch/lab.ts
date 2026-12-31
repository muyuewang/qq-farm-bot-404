export {};

const { rpc } = require('./transport');
const { animalMap, facilityMap, itemMap, itemDto, quantity, error, levelInfo } = require('./model');
const { RANCH_LAB_MAX_TIER, RANCH_LAB_COUPON_LIMIT_MAX } = require('../../config/ranch-automation');
const LAB_REQUIRED_LEVEL = 26;
const LAB_REFRESH_WEEKDAYS = [1, 5];
const SHINE_COLOR_IDS = [1, 2, 3, 4, 5];
const SHINE_TIER_NAMES = ['未收集', '微光', '流光', '耀光', '璀璨', '极曜'];

function normalizeTimeMs(value: any): number {
    const time = Number(value || 0);
    if (!Number.isFinite(time) || time <= 0) return 0;
    return time < 100_000_000_000 ? time * 1000 : time;
}

function parseLabInfo(rawInfo: any): any {
    // 2026-12-18 抓包：field1=已用松果次数，field2=松果次数上限，
    // field3=已用点券次数，field4=点券次数上限，field5=点券单价（30）。
    const freeTotal = Math.max(0, Number(rawInfo?.field_2 || 0));
    const freeUsed = Math.max(0, Number(rawInfo?.field_1 || 0));
    const paidTotal = Math.max(0, Number(rawInfo?.field_4 || 0));
    const paidUsed = Math.max(0, Number(rawInfo?.field_3 || 0));
    const paidPrice = Math.max(0, Number(rawInfo?.field_5 || 0)) || 30;
    const freeRemaining = Math.max(0, freeTotal - freeUsed);
    const paidRemaining = Math.max(0, paidTotal - paidUsed);
    return {
        remaining: freeRemaining + paidRemaining,
        freeTotal,
        freeUsed,
        freeRemaining,
        paidTotal,
        paidUsed,
        paidRemaining,
        paidPrice,
        resetTimeMs: normalizeTimeMs(rawInfo?.reset_time_ms),
        levelCode: Number(rawInfo?.field_9 || 0),
    };
}

function labFacility(raw: any): any {
    return raw?.cells?.facilities?.find((entry: any) => entry.module_type === 10 && entry.facility_id === 8001001);
}

/** 单次培育的金券消耗：成体产物售价（1007）× 1/2（抓包：鸭 1080、鹅 2712、兔 4068、火鸡 5640）。 */
function voucherCost(animal: any): number {
    const productId = Number(animal?.product_item?.id || 0);
    const sells = String(itemMap.get(productId)?.sells || '');
    const part = sells.split(';').map((row: string) => row.split(':')).find(([id]: string[]) => Number(id) === 1007);
    const adultSale = Number(part?.[1] || 0);
    if (!Number.isFinite(adultSale) || adultSale <= 0) throw error('RANCH_CONFIG_UNKNOWN', '培育金券费用尚未确认');
    return Math.floor(adultSale / 2);
}

/** 本周仍可使用、且被配置允许的点券培育次数。 */
function paidUsableCount(info: any, allowCoupon = true, couponLimit = RANCH_LAB_COUPON_LIMIT_MAX): number {
    if (allowCoupon !== true) return 0;
    const limit = Math.max(0, Math.min(RANCH_LAB_COUPON_LIMIT_MAX, Math.floor(Number(couponLimit))));
    if (!Number.isFinite(limit) || limit <= 0) return 0;
    return Math.max(0, Math.min(Number(info?.paidRemaining || 0), limit - Number(info?.paidUsed || 0)));
}

/** 按当前开关与上限，本周还能执行多少次培育（松果优先）。 */
function usableLabCount(info: any, allowCoupon = true, couponLimit = RANCH_LAB_COUPON_LIMIT_MAX): number {
    return Math.max(0, Number(info?.freeRemaining || 0)) + paidUsableCount(info, allowCoupon, couponLimit);
}

function researchCostItems(animal: any, info: any, allowCoupon = true, couponLimit = RANCH_LAB_COUPON_LIMIT_MAX): any[] {
    if (Number(info?.remaining || 0) <= 0) return [];
    const items = [];
    if (Number(info.freeRemaining || 0) > 0) items.push(itemDto({ id: 1008, count: 1000 }));
    else if (paidUsableCount(info, allowCoupon, couponLimit) > 0) items.push(itemDto({ id: 1002, count: info.paidPrice || 30 }));
    else return [];
    items.push(itemDto({ id: 1007, count: voucherCost(animal) }));
    return items;
}

function labAnimals(info?: any, level = 0): any[] {
    return [...animalMap.values()]
        .filter((animal: any) => Number(animal?.shine_item_id) > 0)
        .map((animal: any) => {
            const shineId = Number(animal.shine_item_id);
            const shine = itemDto({ id: shineId, count: 1 });
            const layer = Number(itemMap.get(shineId)?.layer) || null;
            const requiredLevel = Number(itemMap.get(shineId)?.level) || 1;
            return {
                id: Number(animal.id),
                animalId: Number(animal.id),
                name: animal.name || `动物${animal.id}`,
                shineItemId: shineId,
                shineName: shine.name,
                cub: shine,
                layer,
                image: shine.image,
                description: `可培育出${shine.name}，${shine.name}必定发生闪耀变异。`,
                requiredLevel,
                available: level >= requiredLevel,
                costItems: info ? researchCostItems(animal, info) : [],
            };
        });
}

/** 静态配置中所有可培育的闪耀动物 ID，供目标判据与配置签名共用。 */
function labCatalogIds(): number[] {
    return [...animalMap.values()]
        .filter((animal: any) => Number(animal?.shine_item_id) > 0)
        .map((animal: any) => Number(animal.id))
        .sort((a: number, b: number) => a - b);
}

function normalizeShineColors(entry: any): any[] {
    const rawColors = Array.isArray(entry?.colors) ? entry.colors : [];
    return SHINE_COLOR_IDS.map((colorId: number) => {
        const found = rawColors.find((row: any) => Number(row?.colorId ?? row?.color) === colorId);
        const count = Number(found?.count || 0);
        const collected = found?.collected === true || count > 0 || Number(found?.tier || 0) > 0;
        return {
            colorId,
            count,
            collected,
            tier: collected ? Math.max(0, Math.min(RANCH_LAB_MAX_TIER, Number(found?.tier || 0))) : 0,
            score: collected ? Math.max(0, Number(found?.score || 0)) : 0,
        };
    });
}

function bookColorsForAnimal(book: any, animalId: number): any[] {
    const entry = (Array.isArray(book?.animals) ? book.animals : [])
        .find((row: any) => Number(row?.animalId) === Number(animalId));
    return normalizeShineColors(entry);
}

/** 给日志/界面用的图鉴需求摘要：最低档位、离极曜的总档位差、已极曜格数。 */
function describeLabAnimalNeed(animalId: number, book: any): any {
    const colors = bookColorsForAnimal(book, animalId);
    const tiers = colors.map((color: any) => Math.max(0, Math.min(RANCH_LAB_MAX_TIER, Number(color.tier || 0))));
    const minTier = Math.min(...tiers);
    return {
        minTier,
        minTierName: minTier > 0 ? SHINE_TIER_NAMES[minTier] : '未收集',
        tierGap: tiers.reduce((sum: number, tier: number) => sum + (RANCH_LAB_MAX_TIER - tier), 0),
        maxedColors: tiers.filter((tier: number) => tier >= RANCH_LAB_MAX_TIER).length,
        collectedColors: colors.filter((color: any) => color.collected).length,
        colors: SHINE_COLOR_IDS.length,
    };
}

/** 高级图鉴完成判据：该动物五色系全部达到极曜（tier=5）。 */
function isAnimalBookComplete(colors: any[]): boolean {
    return SHINE_COLOR_IDS.every((colorId: number) => {
        const color = colors.find((row: any) => row.colorId === colorId);
        return Number(color?.tier || 0) >= RANCH_LAB_MAX_TIER;
    });
}

/**
 * 按图鉴需求给一组动物 ID 排序：未完成在前，最低成色低、离极曜总差大、品阶/等级低（费用低）优先。
 * 图鉴读取失败时传入 null，退化为只按品阶、等级、ID 排序，不阻断自动放养。
 */
function rankLabAnimalIdsByBook(animalIds: any[], book: any = null): number[] {
    const ids = [...new Set<number>((Array.isArray(animalIds) ? animalIds : []).map(Number).filter((id: number) => Number.isFinite(id)))];
    return ids.map((id: number) => {
        const colors = book ? bookColorsForAnimal(book, id) : normalizeShineColors([]);
        const tiers = colors.map((color: any) => Math.max(0, Math.min(RANCH_LAB_MAX_TIER, Number(color.tier || 0))));
        const cfg: any = animalMap.get(id);
        const shineId = Number(cfg?.shine_item_id || 0);
        return {
            id,
            complete: Boolean(book) && isAnimalBookComplete(colors),
            minTier: Math.min(...tiers),
            tierGap: tiers.reduce((sum: number, tier: number) => sum + (RANCH_LAB_MAX_TIER - tier), 0),
            layer: Number(itemMap.get(shineId)?.layer) || 0,
            requiredLevel: Number(itemMap.get(shineId)?.level) || 0,
        };
    }).sort((a: any, b: any) =>
        (Number(a.complete) - Number(b.complete))
        || (a.minTier - b.minTier)
        || (b.tierGap - a.tierGap)
        || (a.layer - b.layer)
        || (a.requiredLevel - b.requiredLevel)
        || (a.id - b.id)).map((row: any) => row.id);
}

/** 参与补图鉴的动物：配置了子集时只算勾选的，空数组表示全部可培育闪耀动物。 */
function labTargetAnimalIds(auto: any, catalogIds: number[] = labCatalogIds()): number[] {
    const known = new Set(catalogIds);
    const selected = Array.isArray(auto?.ranch_lab_animals)
        ? auto.ranch_lab_animals.map(Number).filter((id: number) => known.has(id))
        : [];
    return selected.length ? [...new Set<number>(selected)].sort((a: number, b: number) => a - b) : [...catalogIds];
}

/**
 * 补图鉴目标完成判据：只看参与培育的动物（默认全部 4 只），
 * 每只五色系都达到极曜才完成；未解锁动物同样计入，避免等级提升后重复进入休眠。
 */
function isLabBookTargetComplete(auto: any, book: any, catalogIds: number[] = labCatalogIds()): boolean {
    const ids = labTargetAnimalIds(auto, catalogIds);
    if (!ids.length) return false;
    return ids.every((animalId: number) => isAnimalBookComplete(bookColorsForAnimal(book, animalId)));
}

/**
 * 每次培育后调用：根据最新图鉴与培育所动物清单重新选下一只。
 * 方案 illustrated：跳过已完成动物，优先最低成色最低、离极曜总档位差最大的；同分时优先费用较低的低品阶动物。
 * 方案 fixed：只培育 ranch_lab_animal 指定的一只，不因图鉴达标停止。
 */
function selectLabAutoAnimal(auto: any, animals: any[], book: any = null): any {
    const list = Array.isArray(animals) ? animals : [];
    const catalogIds = labCatalogIds();
    const plan = String(auto?.ranch_lab_plan || 'illustrated');
    const available = list.filter((animal: any) => animal?.available === true);
    if (plan === 'fixed') {
        const animalId = Number(auto?.ranch_lab_animal || 0);
        if (!animalId) return { goalComplete: false, target: null, reason: '未选择固定培育的闪耀动物' };
        if (!catalogIds.includes(animalId)) return { goalComplete: false, target: null, reason: '所选动物不在可培育的闪耀动物清单中' };
        const target = available.find((animal: any) => Number(animal.id) === animalId);
        return target ? { goalComplete: false, target, reason: '' } : { goalComplete: false, target: null, reason: '所选固定培育动物尚未解锁，请提升牧场等级' };
    }
    if (plan !== 'illustrated') return { goalComplete: false, target: null, reason: '自动培育方案无效' };
    if (!book) return { goalComplete: false, target: null, reason: '闪耀图鉴尚未读取' };
    if (isLabBookTargetComplete(auto, book, catalogIds)) return { goalComplete: true, target: null, reason: 'goal_complete' };
    const targetIds = new Set(labTargetAnimalIds(auto, catalogIds));
    const candidates = available.filter((animal: any) => targetIds.has(Number(animal.id))
        && !isAnimalBookComplete(bookColorsForAnimal(book, Number(animal.id))));
    if (!candidates.length) {
        const lockedPending = list.some((animal: any) => targetIds.has(Number(animal.id)) && animal.available !== true
            && !isAnimalBookComplete(bookColorsForAnimal(book, Number(animal.id))));
        return {
            goalComplete: false,
            target: null,
            reason: lockedPending ? '已选闪耀动物尚未解锁，请提升牧场等级后继续' : '当前没有已解锁且仍需培育的已选闪耀动物',
        };
    }
    const decorated = candidates.map((animal: any) => {
        const colors = bookColorsForAnimal(book, Number(animal.id));
        const tiers = colors.map((color: any) => Math.max(0, Math.min(RANCH_LAB_MAX_TIER, Number(color.tier || 0))));
        return {
            ...animal,
            missingColors: colors.filter((color: any) => !color.collected).length,
            minTier: Math.min(...tiers),
            tierGap: tiers.reduce((sum: number, tier: number) => sum + (RANCH_LAB_MAX_TIER - tier), 0),
        };
    });
    decorated.sort((a: any, b: any) =>
        (a.minTier - b.minTier)
        || (b.tierGap - a.tierGap)
        || ((Number(a.layer || 0)) - Number(b.layer || 0))
        || ((Number(a.requiredLevel || 0)) - Number(b.requiredLevel || 0))
        || ((Number(a.id || 0)) - Number(b.id || 0)));
    return { goalComplete: false, target: decorated[0], reason: '' };
}

function bagItemTotal(raw: any, id: number): number {
    const items = [...(raw?.bag?.physical_items || []), ...(raw?.bag?.virtual_items || [])];
    return items.filter((item: any) => Number(item.id) === id)
        .reduce((sum: number, item: any) => sum + Number(quantity(item.count)), 0);
}

async function getLabInfo(raw: any): Promise<any> {
    const facility = labFacility(raw);
    const metadata = facilityMap.get(8001001);
    const active = !!facility && facility.state === 1;
    const level = levelInfo(bagItemTotal(raw, 1102)).level;
    let info: any = parseLabInfo(null);
    if (active) {
        const reply = await rpc('lab', {});
        info = parseLabInfo(Array.isArray(reply?.info) ? reply.info[0] : null);
    }
    const quota = {
        refreshWeekdays: LAB_REFRESH_WEEKDAYS,
        freeLeft: info.freeRemaining,
        paidLeft: info.paidRemaining,
        freeLimit: info.freeTotal,
        paidLimit: info.paidTotal,
        paid: info.freeRemaining <= 0 && info.paidRemaining > 0,
        resetAtMs: info.resetTimeMs,
        nextPrice: info.paidPrice,
    };
    return {
        available: !!facility,
        active,
        facilityId: facility ? quantity(facility.instance_id) : '',
        facilityName: metadata?.name || '动物培育所',
        description: metadata?.description || '',
        canActivate: !!facility && !active && facility.state === 3 && level >= LAB_REQUIRED_LEVEL,
        requiredLevel: LAB_REQUIRED_LEVEL,
        level,
        remaining: info.remaining,
        freeTotal: info.freeTotal,
        freeUsed: info.freeUsed,
        freeRemaining: info.freeRemaining,
        paidTotal: info.paidTotal,
        paidUsed: info.paidUsed,
        paidRemaining: info.paidRemaining,
        paidPrice: info.paidPrice,
        resetTimeMs: info.resetTimeMs,
        levelCode: info.levelCode,
        quota,
        animals: labAnimals(info, level),
    };
}

async function prepareResearch(raw: any, animalIdInput: any, options: any = {}): Promise<any> {
    const animalId = Number(animalIdInput);
    const animal = [...animalMap.values()].find((row: any) => Number(row.id) === animalId && Number(row.shine_item_id) > 0);
    if (!animal) throw error('INVALID_ARGUMENT', '请选择可培育的闪耀动物');
    const facility = labFacility(raw);
    if (!facility || facility.state !== 1) throw error('RANCH_LAB_LOCKED', '动物培育所尚未解锁或未就绪');
    // 手动培育不传 options，按页面显示的报价照常使用点券；自动培育传入开关与上限，报价层硬性拒绝。
    const allowCoupon = options && options.allowCoupon !== undefined ? options.allowCoupon === true : true;
    const couponLimitInput = options && options.couponLimit !== undefined ? Number(options.couponLimit) : RANCH_LAB_COUPON_LIMIT_MAX;
    const couponLimit = Number.isFinite(couponLimitInput)
        ? Math.max(0, Math.min(RANCH_LAB_COUPON_LIMIT_MAX, Math.floor(couponLimitInput)))
        : RANCH_LAB_COUPON_LIMIT_MAX;
    const reply = await rpc('lab', {});
    const info = parseLabInfo(Array.isArray(reply?.info) ? reply.info[0] : null);
    if (info.remaining <= 0) throw error('RANCH_LAB_EXHAUSTED', '本周培育次数已用完');
    if (info.freeRemaining <= 0 && paidUsableCount(info, allowCoupon, couponLimit) <= 0) {
        if (info.paidRemaining <= 0) throw error('RANCH_LAB_EXHAUSTED', '本周培育次数已用完');
        if (!allowCoupon) throw error('RANCH_STATE_CHANGED', '松果培育次数已用完，未开启自动使用点券培育');
        throw error('RANCH_STATE_CHANGED', `本周点券培育次数已达上限（${couponLimit} 次）`);
    }
    const costItems = researchCostItems(animal, info, allowCoupon, couponLimit);
    if (!costItems.length) throw error('RANCH_LAB_EXHAUSTED', '本周培育次数已用完');
    const shineId = Number(animal.shine_item_id);
    const shine = itemDto({ id: shineId, count: 1 });
    return {
        animalId,
        animalName: String(animal.name || ''),
        shineId,
        shineName: shine.name,
        label: `培育${animal.name}（获得${shine.name}×1）`,
        payload: { animal_id: animalId },
        costItems,
        expectedRewards: [itemDto({ id: shineId, count: 1 })],
        marker: {
            animalId,
            shineId,
            remaining: info.remaining,
            freeUsed: info.freeUsed,
            paidUsed: info.paidUsed,
            usesCoupon: costItems.some((item: any) => Number(item.id) === 1002),
            resetTimeMs: info.resetTimeMs,
        },
    };
}

module.exports = {
    getLabInfo, prepareResearch, parseLabInfo, labFacility, labAnimals, researchCostItems,
    paidUsableCount, usableLabCount, labCatalogIds, normalizeShineColors, bookColorsForAnimal,
    isAnimalBookComplete, labTargetAnimalIds, isLabBookTargetComplete, selectLabAutoAnimal,
    rankLabAnimalIdsByBook, describeLabAnimalNeed,
    LAB_REQUIRED_LEVEL, LAB_REFRESH_WEEKDAYS, SHINE_COLOR_IDS,
};
