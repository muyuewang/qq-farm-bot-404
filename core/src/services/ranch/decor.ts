export {};

const { rpc } = require('./transport');
const { itemDto, error } = require('./model');

const DECOR_PANEL_TYPE = 3;
const DECOR_LIMIT = 3;

const SHINE_COLORS: Record<number, { name: string; buffName: string; desc: string }> = {
    1: { name: '黄金', buffName: '金券加成', desc: '提高牧场金券收益' },
    2: { name: '紫晶', buffName: '牧场经验加成', desc: '提高牧场经验获取' },
    3: { name: '蓝晶', buffName: '生长时间缩减', desc: '缩短牧场动物生长时间' },
    4: { name: '白晶', buffName: '产物数量', desc: '增加牧场产物数量' },
    5: { name: '黑晶', buffName: '变异概率', desc: '提高变异触发概率' },
};
const SHINE_TIERS: Record<number, string> = {
    1: '微光',
    2: '流光',
    3: '耀光',
    4: '璀璨',
    5: '极曜',
};

function normalizeTimeMs(value: any): number {
    const time = Number(value || 0);
    if (!Number.isFinite(time) || time <= 0) return 0;
    return time < 100_000_000_000 ? time * 1000 : time;
}

function pickPanel(reply: any): any {
    const panels = Array.isArray(reply?.panels) ? reply.panels : [];
    return panels.find((panel: any) => Number(panel?.panel_type) === DECOR_PANEL_TYPE) || panels[0] || null;
}

function parseEntry(entry: any, placed: boolean): any {
    const dataItem = entry?.data?.items?.[0] || {};
    const animal = dataItem?.detail?.animals?.[0] || {};
    const color = animal?.shine?.color || null;
    const itemId = Number(entry?.item_id || dataItem?.id || 0);
    const item = itemDto({ id: itemId, count: 1 });
    const colorId = Number(color?.color || 0);
    const tier = Number(color?.tier || 0);
    const colorMeta = SHINE_COLORS[colorId];
    return {
        uid: Number(entry?.item_uid || 0) || null,
        itemId,
        animalId: Number(animal?.animal_id || 0) || null,
        name: item.name,
        image: item.image,
        placed,
        slot: placed ? Number(entry?.slot_index || 0) : 0,
        placedAtMs: normalizeTimeMs(entry?.placed_at_ms),
        colorId,
        colorName: colorMeta?.name || '未知',
        colorValue: color?.color || 0,
        score: Number(color?.score || 0),
        tier,
        tierName: SHINE_TIERS[tier] || '未知',
    };
}

function parsePanel(panel: any): any {
    const rawEntries = Array.isArray(panel?.entries) ? panel.entries : [];
    const entries = rawEntries.map((entry: any) => parseEntry(entry, Number(entry?.slot_index || 0) > 0));
    const placed = entries.filter((entry: any) => entry.placed).sort((a: any, b: any) => a.slot - b.slot);
    const available = entries.filter((entry: any) => !entry.placed && entry.uid).sort((a: any, b: any) => (a.itemId - b.itemId) || (a.score - b.score));
    const rawSlots = Array.isArray(panel?.slots) ? panel.slots : [];
    const slotMap = new Map(rawSlots.map((slot: any) => [Number(slot?.color_index || 0), slot]));
    const buffs = Object.keys(SHINE_COLORS).map(Number).map((colorId: number) => {
        const slot: any = slotMap.get(colorId);
        const meta = SHINE_COLORS[colorId];
        return {
            colorId,
            colorName: meta.name,
            buffName: meta.buffName,
            desc: meta.desc,
            configId: Number(slot?.slot_id || (2000 + colorId)),
            count: Math.max(0, Number(slot?.count || 0)),
            percent: Math.max(0, Number(slot?.total_value || 0)) / 100,
        };
    });
    return {
        panelType: Number(panel?.panel_type || DECOR_PANEL_TYPE),
        limit: DECOR_LIMIT,
        placedCount: placed.length,
        placed,
        available,
        entries,
        buffs,
        hasBuff: buffs.some((buff: any) => buff.count > 0 || buff.percent > 0),
        updatedAtMs: normalizeTimeMs(panel?.updated_at),
    };
}

async function getRanchDecorPanel(raw: any): Promise<any> {
    const reply = await rpc('decor', { panel_type: 1 });
    const panel = pickPanel(reply);
    const parsed = parsePanel(panel);
    if (!parsed.buffs.length) {
        parsed.buffs = Object.keys(SHINE_COLORS).map(Number).map((colorId: number) => ({
            colorId,
            colorName: SHINE_COLORS[colorId].name,
            buffName: SHINE_COLORS[colorId].buffName,
            desc: SHINE_COLORS[colorId].desc,
            configId: 2000 + colorId,
            count: 0,
            percent: 0,
        }));
        parsed.hasBuff = false;
    }
    return parsed;
}

async function preparePlaceDecor(raw: any, uidInput: any): Promise<any> {
    const uid = Number(uidInput);
    if (!Number.isFinite(uid) || uid <= 0) throw error('INVALID_ARGUMENT', '请选择要放置的闪耀动物');
    const panel = await getRanchDecorPanel(raw);
    if (panel.placedCount >= panel.limit) throw error('RANCH_DECOR_FULL', `装扮位已满（${panel.limit}只），请先收回一只`);
    const entry = panel.available.find((row: any) => Number(row.uid) === uid);
    if (!entry) throw error('RANCH_DECOR_NOT_FOUND', '这只动物已不在可放置列表中，请刷新后重试');
    return {
        uid,
        itemId: entry.itemId,
        name: entry.name,
        label: `放置${entry.name}（${entry.colorName}·${entry.tierName} ${entry.score}）`,
        payload: { item_uid: uid, panel_type: 1 },
        costItems: [],
        expectedRewards: [],
        marker: { uid, itemId: entry.itemId, beforePlaced: panel.placedCount },
    };
}

function verifyPlaceDecorReply(reply: any, marker: any): any {
    const newPanelRaw = pickPanel(reply);
    let placedAfter = 0;
    if (newPanelRaw) placedAfter = (Array.isArray(newPanelRaw.entries) ? newPanelRaw.entries : []).filter((entry: any) => Number(entry?.slot_index || 0) > 0).length;
    else if (Array.isArray(reply?.entries)) placedAfter = reply.entries.some((entry: any) => Number(entry?.slot_index || 0) > 0) ? Number(marker?.beforePlaced || 0) + 1 : Number(marker?.beforePlaced || 0);
    if (placedAfter <= Number(marker?.beforePlaced || 0)) throw error('RANCH_DECOR_FAILED', '游戏返回的放置结果未生效，请刷新后确认');
    const placedEntry = (Array.isArray(reply?.entries) ? reply.entries : []).find((entry: any) => Number(entry?.item_uid || 0) === Number(marker?.uid) || Number(entry?.slot_index || 0) > 0);
    return {
        placedCount: placedAfter,
        slot: Number(placedEntry?.slot_index || 0) || null,
    };
}

module.exports = { getRanchDecorPanel, preparePlaceDecor, verifyPlaceDecorReply, parsePanel, SHINE_COLORS, SHINE_TIERS, DECOR_LIMIT };
