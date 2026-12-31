import mutationRules from '../../gameConfig/ranch/MCMutantInfo.json';
import tiers from '../../gameConfig/ranch/MCRanchWeightTier.json';
import illustratedConfig from '../../gameConfig/Illustrated.json';

export {};

const { inScene, rpc } = require('./transport');
const { animalMap, mutationMap, itemMap, itemDto, quantity, sumItems, signature, error } = require('./model');
const { normalizeGiantBookState } = require('./giant-book-target');
const illustratedSort = new Map(illustratedConfig.map(row => [row.param, row.sort]));
// 普通产物 id → 巨大产物 id：图鉴里「巨大」页签按巨大产物单独展示条目与图标。
const giantProducts = new Map<number, number>();
for (const [animalId, mutation] of mutationMap) {
    const animal = animalMap.get(animalId);
    if (animal?.product_item?.id) giantProducts.set(animal.product_item.id, mutation.giant_product_item);
}
// 巨大图鉴动物与普通产物 ID 的对应关系；后续按 Illustrated.json.sort 排序，与官方页面一致。
const giantBookTargets = [];
for (const animalId of mutationMap.keys()) {
    const animal = animalMap.get(animalId);
    const fruitId = Number(animal?.product_item?.id) || 0;
    if (!fruitId) continue;
    giantBookTargets.push({ animalId: Number(animalId), fruitId, name: animal?.name || '', sort: Number(illustratedSort.get(fruitId) ?? fruitId) });
}

// 图鉴条目按产物 ID 排列，这里反查动物配置，供闪耀图鉴补闪耀幼崽图标层级与说明。
const animalByProduct = new Map<number, any>();
for (const animal of animalMap.values()) {
    const cfg: any = animal;
    if (cfg?.product_item?.id) animalByProduct.set(Number(cfg.product_item.id), cfg);
}

// 普通图鉴接口单独抽出来：自动补领只需要「有没有可领」和奖励列表，不必拉整份动物列表。
async function readNormalBook(): Promise<any> {
    const normal = await rpc('book', { type: 101 });
    if (normal.type !== 101) throw error('RANCH_RESPONSE_MISMATCH', '牧场图鉴类型不匹配');
    return normal;
}

const SHINE_COLORS: Record<number, string> = { 1: '黄金', 2: '紫晶', 3: '蓝晶', 4: '白晶', 5: '黑晶' };
const SHINE_TIERS: Record<number, string> = { 1: '微光', 2: '流光', 3: '耀光', 4: '璀璨', 5: '极曜' };
const BOOK_BUFF_NAMES: Record<number, string> = {
    2001: '金券加成', 2002: '牧场经验加成', 2003: '生长时间缩减',
    2004: '产物数量', 2005: '变异概率', 2006: '节省10%罐头', 2007: '偷取产物翻倍',
};

function bookBuffDto(raw: any): any {
    const attrId = Number(raw?.attr_id || 0);
    return { attrId, name: BOOK_BUFF_NAMES[attrId] || `属性${attrId}`, percent: Number(raw?.attr_value || 0) / 100 };
}

async function readShinyBook(): Promise<any> {
    const shiny = await rpc('book', { type: 102 });
    if (shiny.type !== 102) throw error('RANCH_RESPONSE_MISMATCH', '闪耀图鉴类型不匹配');
    return shiny;
}

function shinyAnimalDto(entry: any): any {
    const item = itemDto({ id: entry.fruit_id, count: 1 });
    const animalCfg = animalByProduct.get(Number(entry.fruit_id));
    const shineCubId = Number(animalCfg?.shine_item_id || 0);
    const rawColors = Array.isArray(entry.shine?.colors) ? entry.shine.colors : [];
    const colors = [1, 2, 3, 4, 5].map((colorId: number) => {
        const found = rawColors.find((row: any) => Number(row.color) === colorId);
        const count = Number(found?.count || 0);
        const tier = Number(found?.tier || 0);
        return {
            colorId,
            colorName: SHINE_COLORS[colorId],
            collected: count > 0,
            count,
            score: Number(found?.score || 0),
            tier,
            tierName: tier ? (SHINE_TIERS[tier] || '') : '',
        };
    });
    return {
        ...item,
        id: Number(entry.fruit_id),
        animalId: Number(animalCfg?.id || 0),
        shineItemId: shineCubId,
        rarity: entry.rarity,
        layer: Number(entry.layer || itemMap.get(shineCubId)?.layer || 0),
        unlocked: Boolean(entry.unlocked),
        progress: Number(entry.progress || 0),
        isNew: Boolean(entry.shine?.is_new),
        description: String(itemMap.get(Number(entry.fruit_id))?.desc || ''),
        collectedColors: colors.filter((color: any) => color.collected).length,
        colors,
        hasShine: Boolean(entry.shine) && colors.some((color: any) => color.collected),
    };
}

function buildShinyBook(shiny: any): any {
    const list = Array.isArray(shiny.list) ? shiny.list : [];
    return {
        totalProgress: Number(shiny.total_progress || 0),
        nextProgress: Number(shiny.next_level_progress || 0),
        currentLevel: Number(shiny.current_level || 0),
        canClaim: Boolean(shiny.has_claimable_reward),
        hasClaimed: Boolean(shiny.has_claimed_reward),
        rewards: (shiny.total_rewards || []).map(itemDto),
        buffs: (shiny.buff_effects || []).map(bookBuffDto),
        nextBuff: shiny.next_buff_effect ? bookBuffDto(shiny.next_buff_effect) : null,
        animals: list.filter((entry: any) => entry.shine).map(shinyAnimalDto).sort((a: any, b: any) => (illustratedSort.get(a.id) ?? a.id) - (illustratedSort.get(b.id) ?? b.id)),
    };
}

/**
 * 闪耀图鉴当前快照（已归一化五色），供自动培育选种与自动放养排序共用。
 * 列表为空、协议格式异常或缺少任何可识别闪耀动物条目时抛错，由自动化跳过或回退，避免误判“五色全部未收集”或“图鉴目标已完成”。
 */
async function getShinyBook(): Promise<any> {
    const shiny = await readShinyBook();
    if (!Array.isArray(shiny.list)) throw error('RANCH_RESPONSE_MISMATCH', '闪耀图鉴列表格式无效，无法确认闪耀图鉴进度');
    if (!shiny.list.length) throw error('RANCH_RESPONSE_MISMATCH', '闪耀图鉴列表为空，无法确认闪耀图鉴进度');
    const built = buildShinyBook(shiny);
    if (!built.animals.length || !built.animals.some((entry: any) => Number(entry?.animalId) > 0)) {
        throw error('RANCH_RESPONSE_MISMATCH', '闪耀图鉴动物条目缺失，无法确认闪耀图鉴进度');
    }
    return built;
}

/**
 * 自动点亮巨大图鉴的轻量只读入口：只读取普通产物图鉴列表中的 giant 子结构。
 * 与官方 MCIllustratedEntryModel 保持一致，完成“巨无霸”只认 giant.unlocked && giant.tier === 4。
 * 列表为空、协议类型异常或缺少任何可识别巨大图鉴条目时抛错，由自动补栏跳过本轮而不是回退消费。
 */
async function readGiantBookEntries(): Promise<any[]> {
    const normal = await readNormalBook();
    if (!Array.isArray(normal.list)) throw error('RANCH_RESPONSE_MISMATCH', '牧场图鉴列表格式无效，无法确认巨大图鉴进度');
    if (!normal.list.length) throw error('RANCH_RESPONSE_MISMATCH', '牧场图鉴列表为空，无法确认巨大图鉴进度');
    const byFruit = new Map<number, any>();
    for (const entry of normal.list) {
        const fruitId = Number(entry?.fruit_id) || 0;
        if (fruitId) byFruit.set(fruitId, entry);
    }
    const entries = giantBookTargets.flatMap(target => {
        const row = byFruit.get(target.fruitId);
        if (!row) return [];
        const giant = normalizeGiantBookState(row.giant);
        return [{ ...target, giantUnlocked: giant.unlocked, giantTier: giant.tier, complete: giant.complete }];
    }).sort((a: any, b: any) => a.sort - b.sort || a.fruitId - b.fruitId || a.animalId - b.animalId);
    if (!entries.length) throw error('RANCH_RESPONSE_MISMATCH', '牧场巨大图鉴条目缺失，无法确认巨大图鉴进度');
    return entries;
}

function weightLevelDto(level: any): any {
    return { id: level.id, score: quantity(level.score_condition), claimed: level.claimed,
        canClaim: level.can_claim && !level.claimed, rewards: level.rewards.map(itemDto) };
}

async function getBook(): Promise<any> {
    const normal = await readNormalBook();
    const claim = await prepareNormalClaim(normal);
    const weight = await rpc('weightBook');
    return {
        normal: { level: normal.current_level, progress: normal.total_progress, nextProgress: normal.next_level_progress,
            // 可领状态与预览奖励都以等级列表为准，拿不到时退回列表自带的汇总奖励。
            canClaim: claim.count > 0, rewards: claim.count ? claim.rewards : normal.total_rewards.map(itemDto) },
        giant: { score: quantity(weight.total_score), calculationMode: weight.calc_mode,
            levels: weight.levels.map(weightLevelDto) },
        shiny: buildShinyBook(await readShinyBook()),
        animals: [...normal.list].sort((a: any, b: any) => (illustratedSort.get(a.fruit_id) ?? a.fruit_id) - (illustratedSort.get(b.fruit_id) ?? b.fruit_id)).map((entry: any) => {
            const item = itemDto({ id: entry.fruit_id, count: 1 });
            const giantId = giantProducts.get(item.id);
            const giantItem = giantId ? itemDto({ id: giantId, count: 1 }) : null;
            // 巨大产物与普通产物共用同一张图时清空 image，前端按「缺图」降级而不是重复展示同一图标。
            if (giantItem && giantItem.image === item.image) giantItem.image = '';
            return {
                ...item, rarity: entry.rarity, layer: entry.layer, unlocked: entry.unlocked, progress: entry.progress,
                giantItem,
                giant: entry.giant ? { unlocked: entry.giant.unlocked, tier: entry.giant.tier,
                    tierName: tiers.find(row => row.tier === entry.giant.tier)?.tier_name || '',
                    // 实机确认：best_weight_x10=1124 在官方界面显示为 11.24 kg。
                    weightKg: entry.giant.best_weight_x10 / 100, minWeightKg: entry.giant.lo_x10 / 100, maxWeightKg: entry.giant.hi_x10 / 100,
                    harvestCount: quantity(entry.giant.harvest_count), isNew: entry.giant.is_new } : null,
            };
        }),
        mutations: mutationRules.map(row => ({ type: row.mutation_type, name: row.name, description: row.tips, baseProbabilityPercent: row.pro })),
    };
}

// 一键清除巨大图鉴未读标记：先按普通产物 ID 收集未读项，逐条上报后回读确认。
async function clearGiantBookNew(): Promise<{ cleared: number[]; notice: string }> {
    return inScene(async () => {
        const { list } = await readNormalBook();
        // 官方请求使用普通产物 ID，scope=2 只清巨大标记。
        const unread = new Set<number>(list.filter((entry: any) => giantProducts.has(entry.fruit_id) && entry.giant?.is_new)
            .map((entry: any) => entry.fruit_id));
        if (!unread.size) return { cleared: [], notice: '没有未读的巨大图鉴' };
        let writeError: Error | undefined;
        try {
            for (const id of unread) await rpc('clearBookNew', { fruit_ids: [id], scope: 2 }, true);
        } catch (cause) {
            // 中断后只回读：先前已生效的条目仍然可以确认。
            writeError = cause as Error;
        }
        const updated = await readNormalBook().catch((cause: Error) => {
            throw error('RANCH_RESULT_UNKNOWN', `巨大图鉴已读结果未确认，回读失败：${cause.message}，请刷新核对`);
        });
        const cleared = updated.list.filter((entry: any) => unread.has(entry.fruit_id) && entry.giant?.is_new === false)
            .map((entry: any) => entry.fruit_id);
        if (!cleared.length) throw writeError || error('RANCH_RESULT_UNKNOWN', '未能从服务端确认巨大图鉴已读，请刷新图鉴');
        const notice = `已读 ${cleared.length} 条巨大图鉴`;
        if (cleared.length === unread.size) return { cleared, notice };
        return { cleared, notice: `${notice}，其余 ${unread.size - cleared.length} 条未确认${writeError ? `（${writeError.message}）` : ''}，请刷新核对` };
    });
}

// 可领状态以图鉴列表为准；等级列表缺少可领标记时先显示列表奖励，实际领取以一键回包为准。
async function prepareNormalClaim(book?: any): Promise<any> {
    const normal = book || await readNormalBook();
    if (!normal.has_claimable_reward) return { kind: 'normal', ids: [], count: 0, rewards: [] };
    const { level_list } = await rpc('bookLevels', { type: 101 });
    const levels = level_list.filter((level: any) => level.can_claim && !level.claimed)
        .sort((a: any, b: any) => a.level - b.level);
    if (!levels.length) return { kind: 'normal', ids: [], count: 1, rewards: normal.total_rewards.map(itemDto) };
    return { kind: 'normal', ids: levels.map((level: any) => level.level), count: levels.length,
        rewards: sumItems(levels.flatMap((level: any) => level.rewards)) };
}

async function prepareShinyClaim(book?: any): Promise<any> {
    const shiny = book || await readShinyBook();
    if (!shiny.has_claimable_reward) return { kind: 'shiny', ids: [], count: 0, rewards: [] };
    let levels: any[] = [];
    try {
        const reply = await rpc('bookLevels', { type: 102 });
        levels = (reply.level_list || []).filter((level: any) => level.can_claim && !level.claimed)
            .sort((a: any, b: any) => a.level - b.level);
    } catch {}
    if (!levels.length) return { kind: 'shiny', ids: [], count: 1, rewards: (shiny.total_rewards || []).map(itemDto) };
    return { kind: 'shiny', ids: levels.map((level: any) => level.level), count: levels.length,
        rewards: sumItems(levels.flatMap((level: any) => level.rewards)) };
}

async function prepareBookClaim(kind: string): Promise<any> {
    // 只读本次要领的那一种图鉴：普通图鉴不需要 weightBook，巨大图鉴也不需要动物列表。
    if (kind === 'normal') return prepareNormalClaim();
    if (kind === 'shiny') return prepareShinyClaim();
    if (kind !== 'giant') throw error('INVALID_ARGUMENT', '请选择普通、巨大或闪耀图鉴');
    const weight = await rpc('weightBook');
    const levels = (weight.levels as any[]).map(weightLevelDto).filter(level => level.canClaim);
    return { kind, ids: levels.map(level => level.id), count: levels.length,
        rewards: sumItems(levels.flatMap(level => level.rewards)), levels };
}

async function claimBook(plan: any): Promise<{ rewards: any[]; completed: number }> {
    if (plan.kind === 'normal') {
        const reply = await rpc('claimBook', { type: 101 }, true);
        const ids: number[] = reply.claimed_level_ids;
        const completed = ids.length;
        const rewards = reply.total_rewards;
        const knownLevels = plan.ids.length > 0;
        // 未知可领等级时预览只显示单级奖励，ClaimAllRewardsV2 仍可能一次发放多级。
        if (!completed || new Set(ids).size !== completed || ids.some(id => id <= 0)
            || !rewards.length || rewards.some((item: any) => BigInt(quantity(item.id)) <= 0n || BigInt(quantity(item.count)) <= 0n)
            || (knownLevels && completed !== plan.count)
            || ((knownLevels || completed === 1) && signature(rewards) !== signature(plan.rewards))) {
            throw error('RANCH_RESULT_UNKNOWN', '图鉴领奖数量或奖励不匹配，请刷新核对');
        }
        // 回包中的奖励 ID 与显示等级并不一致（1 级实包返回 ID 2）。
        // 所以先按图鉴列表的可领标记确认，列表仍显示可领时再按等级列表核对。
        const unconfirmed = (cause: Error) => {
            throw error('RANCH_RESULT_UNKNOWN', `图鉴奖励已提交，未能读取领取后的状态：${cause.message}`);
        };
        const after = await readNormalBook().catch(unconfirmed);
        if (after.has_claimable_reward) {
            if (!knownLevels) throw error('RANCH_RESULT_UNKNOWN', '图鉴仍有可领奖励，请刷新核对');
            const { level_list } = await rpc('bookLevels', { type: 101 }).catch(unconfirmed);
            const claimed = new Set(level_list.filter((level: any) => level.claimed).map((level: any) => level.level));
            if (!plan.ids.every((id: number) => claimed.has(id))) throw error('RANCH_RESULT_UNKNOWN', '图鉴等级尚未确认已领取，请刷新核对');
        }
        return { rewards, completed };
    }
    if (plan.kind === 'shiny') {
        const reply = await rpc('claimBook', { type: 102 }, true);
        const ids: number[] = reply.claimed_level_ids || [];
        const completed = ids.length;
        const rewards = reply.total_rewards || [];
        const knownLevels = plan.ids.length > 0;
        if (!completed || new Set(ids).size !== completed || ids.some((id: number) => id <= 0)
            || !rewards.length || rewards.some((item: any) => BigInt(quantity(item.id)) <= 0n || BigInt(quantity(item.count)) <= 0n)
            || (knownLevels && completed !== plan.count)
            || ((knownLevels || completed === 1) && signature(rewards) !== signature(plan.rewards))) {
            throw error('RANCH_RESULT_UNKNOWN', '闪耀图鉴领奖数量或奖励不匹配，请刷新核对');
        }
        const after = await readShinyBook().catch((cause: Error) => {
            throw error('RANCH_RESULT_UNKNOWN', `闪耀图鉴奖励已提交，未能读取领取后的状态：${cause.message}`);
        });
        if (after.has_claimable_reward) {
            if (!knownLevels) throw error('RANCH_RESULT_UNKNOWN', '闪耀图鉴仍有可领奖励，请刷新核对');
            const replyLevels = await rpc('bookLevels', { type: 102 }).catch((cause: Error) => {
                throw error('RANCH_RESULT_UNKNOWN', `闪耀图鉴奖励已提交，未能读取等级状态：${cause.message}`);
            });
            const claimed = new Set((replyLevels.level_list || []).filter((level: any) => level.claimed).map((level: any) => level.level));
            if (!plan.ids.every((id: number) => claimed.has(id))) throw error('RANCH_RESULT_UNKNOWN', '闪耀图鉴等级尚未确认已领取，请刷新核对');
        }
        return { rewards, completed };
    }
    const rewards: any[] = [];
    for (const level of plan.levels) {
        const reply = await rpc('claimWeight', { id: level.id }, true);
        if (!reply.claimed_ids.includes(level.id) || signature(reply.rewards) !== signature(level.rewards)) throw error('RANCH_RESULT_UNKNOWN', '巨大图鉴奖励回包未能确认，请刷新核对');
        rewards.push(...reply.rewards);
    }
    // 回包只证明这一级已领，重新读一次列表确认所有档位都落库，避免下一轮重复领。
    const after = await rpc('weightBook').catch((cause: Error) => {
        throw error('RANCH_RESULT_UNKNOWN', `巨大图鉴奖励已提交，未能回读状态：${cause.message}`);
    });
    const claimed = new Set(after.levels.filter((level: any) => level.claimed).map((level: any) => level.id));
    if (!plan.ids.every((id: number) => claimed.has(id))) {
        throw error('RANCH_RESULT_UNKNOWN', '巨大图鉴等级尚未确认已领取，请刷新核对');
    }
    return { rewards, completed: plan.count };
}

module.exports = { getBook, getShinyBook, getGiantBookEntries: readGiantBookEntries, prepareBookClaim, claimBook, clearGiantBookNew };
