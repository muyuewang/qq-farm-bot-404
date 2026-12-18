export {};

const { rpc } = require('./transport');
const { animalMap, facilityMap, itemMap, itemDto, quantity } = require('./model');

function normalizeTimeMs(value: any): number {
    const time = Number(value || 0);
    if (!Number.isFinite(time) || time <= 0) return 0;
    return time < 100_000_000_000 ? time * 1000 : time;
}

function labAnimals(): any[] {
    return [...animalMap.values()]
        .filter((animal: any) => Number(animal?.shine_item_id) > 0)
        .map((animal: any) => {
            const shineId = Number(animal.shine_item_id);
            const shine = itemDto({ id: shineId, count: 1 });
            const layer = Number(itemMap.get(shineId)?.layer) || null;
            return {
                id: Number(animal.id),
                name: animal.name || `动物${animal.id}`,
                shineItemId: shineId,
                shineName: shine.name,
                layer,
                image: shine.image,
                description: `可培育出${shine.name}，${shine.name}必定发生闪耀变异。`,
            };
        });
}

async function getLabInfo(raw: any): Promise<any> {
    const facility = raw?.cells?.facilities?.find((entry: any) => entry.module_type === 10 && entry.facility_id === 8001001);
    const metadata = facilityMap.get(8001001);
    const active = !!facility && facility.state === 1;
    let remaining = 0;
    let resetTimeMs = 0;
    let levelCode = 0;
    if (active) {
        const reply = await rpc('lab', {});
        const info = Array.isArray(reply?.info) ? reply.info[0] : null;
        // 2026-12-18 抓包：field2=3、field4=3 时界面显示剩余培育次数 6/6。
        remaining = Math.max(0, Number(info?.field_2 || 0) + Number(info?.field_4 || 0));
        resetTimeMs = normalizeTimeMs(info?.reset_time_ms);
        levelCode = Number(info?.field_9 || 0);
    }
    return {
        available: !!facility,
        active,
        facilityId: facility ? quantity(facility.instance_id) : '',
        facilityName: metadata?.name || '动物培育所',
        description: metadata?.description || '',
        remaining,
        resetTimeMs,
        levelCode,
        animals: labAnimals(),
    };
}

module.exports = { getLabInfo };
