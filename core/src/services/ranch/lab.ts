export {};

const { rpc } = require('./transport');
const { animalMap, facilityMap, itemMap, itemDto, quantity, error, levelInfo } = require('./model');
const LAB_REQUIRED_LEVEL = 26;
const LAB_REFRESH_WEEKDAYS = [1, 5];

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

function researchCostItems(animal: any, info: any): any[] {
    if (info.remaining <= 0) return [];
    const items = [];
    if (info.freeRemaining > 0) items.push(itemDto({ id: 1008, count: 1000 }));
    else if (info.paidRemaining > 0) items.push(itemDto({ id: 1002, count: info.paidPrice || 30 }));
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

function buildLabAutoPlan(animals: any[]): any[] {
    const unlocked = (animals || []).filter((animal: any) => animal?.available);
    if (!unlocked.length) return [];
    const groups = new Map<number, any[]>();
    for (const animal of unlocked) {
        const layer = Number(animal.layer || 0);
        const bucket = groups.get(layer) || [];
        bucket.push(animal);
        groups.set(layer, bucket);
    }
    const layers = [...groups.keys()].sort((a, b) => b - a);
    const pick = (rows: any[]) => [...rows].sort((a, b) => (Number(b.requiredLevel || 0) - Number(a.requiredLevel || 0))
        || (Number(b.id) - Number(a.id)))[0];
    const highest = layers[0];
    const top = pick(groups.get(highest)!);
    const plan = [top, top, top];
    for (const layer of layers) plan.push(pick(groups.get(layer)!));
    return plan;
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

async function prepareResearch(raw: any, animalIdInput: any): Promise<any> {
    const animalId = Number(animalIdInput);
    const animal = [...animalMap.values()].find((row: any) => Number(row.id) === animalId && Number(row.shine_item_id) > 0);
    if (!animal) throw error('INVALID_ARGUMENT', '请选择可培育的闪耀动物');
    const facility = labFacility(raw);
    if (!facility || facility.state !== 1) throw error('RANCH_LAB_LOCKED', '动物培育所尚未解锁或未就绪');
    const reply = await rpc('lab', {});
    const info = parseLabInfo(Array.isArray(reply?.info) ? reply.info[0] : null);
    if (info.remaining <= 0) throw error('RANCH_LAB_EXHAUSTED', '本周培育次数已用完');
    const costItems = researchCostItems(animal, info);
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
        marker: { animalId, shineId, remaining: info.remaining },
    };
}

module.exports = { getLabInfo, prepareResearch, parseLabInfo, labFacility, labAnimals, researchCostItems, buildLabAutoPlan, LAB_REQUIRED_LEVEL, LAB_REFRESH_WEEKDAYS };
