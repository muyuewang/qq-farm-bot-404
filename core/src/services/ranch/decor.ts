export {};

const { rpc } = require('./transport');
const { itemDto, error, signature } = require('./model');

const DECOR_PANEL_TYPE = 3;
const DECOR_LIMIT = 3;
const SHINE_GIFT_ITEM_ID = 300001;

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

/** 闪耀动物作为牧场产物入仓时，色系/成色/档位在 ranch_product.mutations（mutation_type=2）中。 */
function mapRanchShineMutation(ranchProduct: any): any {
    const mutations = Array.isArray(ranchProduct?.mutations) ? ranchProduct.mutations : [];
    const payload = mutations.find((entry: any) => Number(entry?.mutation_type) === 2 && entry?.shine);
    const shine = payload?.shine;
    if (!shine) return null;
    const seriesId = Number(shine.series_id) || 0;
    const tier = Number(shine.tier) || 0;
    const score = Math.max(0, Number(shine.point) || 0);
    if (!seriesId && !tier && !score) return null;
    return {
        colorId: seriesId,
        colorName: SHINE_COLORS[seriesId]?.name || '未知',
        tier,
        tierName: SHINE_TIERS[tier] || '未知',
        score,
    };
}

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
    const drop = entry?.drop || {};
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
        pendingGifts: Math.max(0, Number(drop?.pending_count || 0)),
        dropAmount: Math.max(0, Number(drop?.cycle_count || 0)),
        nextDropAtMs: normalizeTimeMs(drop?.next_drop_at_ms),
        dropIntervalMs: Math.max(0, Number(drop?.interval_ms || 0)),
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
            basePercent: Math.max(0, Number(slot?.base_value || 0)) / 100,
            extraPercent: Math.max(0, Number(slot?.extra_value || 0)) / 100,
        };
    });
    const pendingGifts = placed.reduce((sum: number, entry: any) => sum + entry.pendingGifts, 0);
    const nextDropTimes = placed.map((entry: any) => entry.nextDropAtMs).filter((time: number) => time > 0);
    return {
        panelType: Number(panel?.panel_type || DECOR_PANEL_TYPE),
        limit: DECOR_LIMIT,
        placedCount: placed.length,
        placed,
        available,
        entries,
        buffs,
        hasBuff: buffs.some((buff: any) => buff.count > 0 || buff.percent > 0),
        pendingGifts,
        nextDropAtMs: nextDropTimes.length ? Math.min(...nextDropTimes) : 0,
        giftItem: itemDto({ id: SHINE_GIFT_ITEM_ID, count: Math.max(1, pendingGifts) }),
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

async function prepareClaimDecorReward(raw: any, slotInput: any): Promise<any> {
    const slot = Number(slotInput);
    if (!Number.isInteger(slot) || slot < 1) throw error('INVALID_ARGUMENT', '请选择要领取的装扮位');
    const panel = await getRanchDecorPanel(raw);
    const entry = panel.placed.find((row: any) => Number(row.slot) === slot);
    if (!entry) throw error('RANCH_DECOR_NOT_FOUND', '该装扮位没有放置闪耀动物');
    if (entry.pendingGifts <= 0) throw error('RANCH_DECOR_NO_GIFT', '该闪耀动物暂无可领取的闪耀礼包');
    const gift = itemDto({ id: SHINE_GIFT_ITEM_ID, count: entry.pendingGifts });
    return {
        slot,
        entry,
        payload: { slot_index: [slot] },
        label: `领取${entry.name}的${gift.name}`,
        costItems: [],
        expectedRewards: [gift],
        marker: { slot, pendingGifts: entry.pendingGifts, itemId: SHINE_GIFT_ITEM_ID },
    };
}

function verifyClaimDecorRewardReply(reply: any, marker: any): any {
    const rewards = Array.isArray(reply?.rewards) ? reply.rewards : [];
    const expected = [{ id: marker.itemId, count: marker.pendingGifts }];
    if (!rewards.length
        || rewards.some((item: any) => Number(item?.id) !== Number(marker.itemId) || BigInt(String(item?.count ?? 0)) <= 0n)
        || signature(rewards) !== signature(expected)) {
        throw error('RANCH_RESULT_UNKNOWN', '闪耀礼包奖励不匹配，请刷新核对');
    }
    if (reply?.updated_panel) {
        const parsed = parsePanel(reply.updated_panel);
        const entry = parsed.placed.find((row: any) => Number(row.slot) === Number(marker.slot));
        if (entry && entry.pendingGifts > 0) throw error('RANCH_RESULT_UNKNOWN', '闪耀礼包领取尚未生效，请刷新核对');
    }
    return { rewards: rewards.map(itemDto), count: marker.pendingGifts, slot: marker.slot };
}

function recallDecorMessage(entry: any, placed: any[]): string {
    const sameColor = placed.filter((row: any) => Number(row.colorId) === Number(entry.colorId)).length;
    const beforeCount = sameColor > 0 ? sameColor : 1;
    const afterCount = Math.max(0, beforeCount - 1);
    if (afterCount === 0) {
        return `收回后，${entry.colorName}光环将从 ${beforeCount} 只档降至 0 只档（光环失效），此后新入栏动物按新档位结算，是否继续？`;
    }
    return `收回后，${entry.colorName}光环将从 ${beforeCount} 只档降至 ${afterCount} 只档，此后新入栏动物按新档位结算，是否继续？`;
}

async function prepareRecallDecor(raw: any, slotInput: any): Promise<any> {
    const slot = Number(slotInput);
    if (!Number.isInteger(slot) || slot < 1) throw error('INVALID_ARGUMENT', '请选择要收回的闪耀动物');
    const panel = await getRanchDecorPanel(raw);
    const entry = panel.placed.find((row: any) => Number(row.slot) === slot);
    if (!entry) throw error('RANCH_DECOR_NOT_FOUND', '该装扮位没有放置闪耀动物，请刷新后重试');
    const sameColor = panel.placed.filter((row: any) => Number(row.colorId) === Number(entry.colorId)).length;
    const beforeCount = sameColor > 0 ? sameColor : 1;
    const afterCount = Math.max(0, beforeCount - 1);
    const message = recallDecorMessage(entry, panel.placed);
    return {
        slot,
        entry,
        label: `收回${entry.name}（${entry.colorName}·${entry.tierName} ${entry.score}）`,
        message,
        payload: { slot_index: slot },
        costItems: [],
        expectedRewards: [],
        marker: { slot, itemId: entry.itemId, beforePlaced: panel.placedCount, colorId: entry.colorId, beforeCount, afterCount },
    };
}

function verifyRecallDecorReply(reply: any, marker: any): any {
    const recalled = Array.isArray(reply?.recalled) ? reply.recalled : [];
    if (!recalled.some((item: any) => Number(item?.id) === Number(marker.itemId) && BigInt(String(item?.uid ?? 0)) > 0n)) {
        throw error('RANCH_RESULT_UNKNOWN', '收回回包未返回回到仓库的闪耀动物，请刷新核对');
    }
    const panelRaw = reply?.updated_panel;
    if (!panelRaw) throw error('RANCH_RESULT_UNKNOWN', '收回回包未返回更新后的装扮面板，请刷新核对');
    const panel = parsePanel(panelRaw);
    if (panel.placed.some((entry: any) => Number(entry.slot) === Number(marker.slot))) {
        throw error('RANCH_DECOR_FAILED', '游戏返回的收回结果未生效，请刷新后确认');
    }
    if (panel.placedCount !== Math.max(0, Number(marker.beforePlaced) - 1)) {
        throw error('RANCH_RESULT_UNKNOWN', '收回后的装扮数量不一致，请刷新核对');
    }
    return { placedCount: panel.placedCount, slot: marker.slot, buffs: panel.buffs };
}

function sortPlaceCandidates(available: any[]): any[] {
    return [...available].sort((a: any, b: any) => (Number(b.tier) - Number(a.tier))
        || (Number(b.score) - Number(a.score))
        || (Number(a.uid) - Number(b.uid)));
}

module.exports = {
    getRanchDecorPanel, preparePlaceDecor, verifyPlaceDecorReply, parsePanel,
    prepareClaimDecorReward, verifyClaimDecorRewardReply,
    prepareRecallDecor, verifyRecallDecorReply, recallDecorMessage, sortPlaceCandidates,
    SHINE_COLORS, SHINE_TIERS, mapRanchShineMutation, DECOR_LIMIT, SHINE_GIFT_ITEM_ID,
};
