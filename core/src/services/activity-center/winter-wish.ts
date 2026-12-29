import fs from 'node:fs';

export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');
const { getBag, getBagItems } = require('../warehouse');
const { getServerTimeSec } = require('../../utils/utils');
const { getResourcePath } = require('../../config/runtime-paths');
const { getItemById, getItemImageById } = require('../../config/gameConfig');

const GROUP_ID = 2026122200;
const WISH_ACTIVITY_ID = 2026122201;
const SHOP_ACTIVITY_ID = 2026122202;
const SHARE_ACTIVITY_ID = 2026122204;
const RANDOM_DROP_ACTIVITY_ID = 2026122205;
const WISH_DO_OPERATE = 106;
const EXCHANGE_SHOP_OPERATE = 1;
const TICKET_ITEM_ID = 1056;
const STARDUST_ITEM_ID = 1055;
const TICKET_COST_PER_WISH = 10;

let mutationTail: Promise<any> = Promise.resolve();

function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationTail.then(operation, operation);
    mutationTail = result.then(() => undefined, () => undefined);
    return result;
}

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function s(value: any): string {
    if (value == null) return '0';
    const text = String(value);
    return /^-?\d+$/.test(text) ? text : '0';
}

function first(value: any): any {
    return Array.isArray(value) ? (value[0] || null) : (value || null);
}

function text(value: any): string {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return Buffer.from(value).toString('utf8');
}

function readConfig(name: string, fallback: any): any {
    try {
        return JSON.parse(fs.readFileSync(getResourcePath('gameConfig', `${name}.json`), 'utf8'));
    } catch {
        return fallback;
    }
}

function itemDto(idInput: any, countInput: any = 1, overrideName = '') {
    const id = s(idInput);
    const info = getItemById(Number(id));
    return {
        id,
        item_id: id,
        count: Number(s(countInput)),
        name: overrideName || info?.name || `物品 #${id}`,
        image: getItemImageById(Number(id) || 0) || '',
        description: info?.desc || '',
    };
}

function parseRewardString(value: any) {
    const [id, count] = String(value || '').split(':');
    return itemDto(id, count || 1);
}

function findEntry(entry: any, activityId: string): any {
    if (!entry) return null;
    if (s(entry.activity?.activity_id) === activityId) return entry;
    for (const child of entry.children || []) {
        const found = findEntry(child, activityId);
        if (found) return found;
    }
    return null;
}

async function getGroup() {
    const request = types.GetGroupRequest.create({ group_id: GROUP_ID });
    const body = Buffer.from(types.GetGroupRequest.encode(request).finish());
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'GetGroup', body);
    return types.GetGroupReply.decode(response.body).group;
}

function bagBalances(items: any[], ids: string[]): Map<string, string> {
    const balances = new Map<string, bigint>();
    for (const item of items || []) {
        const id = s(item?.id ?? item?.item_id);
        const count = BigInt(s(item?.count));
        balances.set(id, (balances.get(id) || 0n) + count);
    }
    return new Map(ids.map(id => [id, (balances.get(id) || 0n).toString()]));
}

function normalizePool() {
    const pool = readConfig('WishPoolItemConfig', []) as any[];
    const params = first(readConfig('ActivityWishParams', []) as any[]) || {};
    const normalGroups = String(params.group_ids || '1;2;3;4').split(';').map(Number);
    const special = first(readConfig('WishSpecialConfig', []) as any[]) || { id: 101, group_id: '5;6;7' };
    const specialGroups = String(special.group_id || '5;6;7').split(';').map(Number);
    const groups = new Set([...normalGroups, ...specialGroups]);
    const entries = pool.filter(row => groups.has(Number(row.group_id)));
    const byGroup = new Map<number, any[]>();
    for (const row of entries) {
        const list = byGroup.get(Number(row.group_id)) || [];
        list.push(row);
        byGroup.set(Number(row.group_id), list);
    }
    const toEntry = (row: any, groupId: number) => {
        const weight = Math.max(0, Number(row.weight) || 0);
        const total = (byGroup.get(groupId) || []).reduce((sum: number, item: any) => sum + Math.max(0, Number(item.weight) || 0), 0);
        return {
            goodsId: s(row.goods_id),
            groupId,
            rarity: Number(row.rarity) || 0,
            weight,
            probability: total > 0 ? weight / total : 0,
            reward: parseRewardString(row.rewards),
        };
    };
    const normal = entries.filter(row => normalGroups.includes(Number(row.group_id)))
        .map(row => toEntry(row, Number(row.group_id)));
    const specialPool = entries.filter(row => specialGroups.includes(Number(row.group_id)))
        .map(row => toEntry(row, Number(row.group_id)));
    return {
        normalGroups: normalGroups.length,
        normal,
        specialId: s(special.id || 101),
        special: specialPool,
        bigRewardIds: String(params.big_reward_list || '').split(';').filter(Boolean),
        dailyLimit: Number(params.daily_wish_limit) || 0,
    };
}

function normalizeWish(entry: any, balances: Map<string, string>, pool: any) {
    const body = entry?.wish || {};
    const ownedGoods = (body.owned_goods || []).map((id: any) => s(id));
    const ownedSet = new Set(ownedGoods);
    return {
        totalWishCount: Number(s(body.total_wish_count)),
        dailyWishCount: Number(s(body.daily_wish_count)),
        specialProgress: Number(s(body.special_progress)),
        ownedGoods,
        ownedRewardNames: ownedGoods.map((goodsId: string) => {
            const found = [...pool.normal, ...pool.special].find((item: any) => item.goodsId === goodsId);
            return { goodsId, name: found?.reward?.name || `祈愿物品 #${goodsId}` };
        }),
        ticketBalance: Number(balances.get(String(TICKET_ITEM_ID)) || '0'),
        stardustBalance: Number(balances.get(String(STARDUST_ITEM_ID)) || '0'),
        ticketImage: itemDto(TICKET_ITEM_ID).image,
        stardustImage: itemDto(STARDUST_ITEM_ID).image,
        dailyLimit: pool.dailyLimit,
        dailyRemaining: pool.dailyLimit > 0 ? Math.max(0, pool.dailyLimit - Number(s(body.daily_wish_count))) : null,
        pool,
    };
}

function normalizeShop(entry: any, balances: Map<string, string>) {
    const goods = Array.isArray(entry?.catalog?.goods) ? entry.catalog.goods : [];
    const list = goods.filter((row: any) => !row.is_hide).map((row: any) => {
        const items = (Array.isArray(row.item) ? row.item : (row.item ? [row.item] : [])).map((it: any) => itemDto(it.item_id ?? it.id, it.count));
        const costs = (Array.isArray(row.cost) ? row.cost : (row.cost ? [row.cost] : [])).map((it: any) => itemDto(it.item_id ?? it.id, it.count));
        const purchaseLimit = Number(s(row.status));
        const purchasedCount = Number(s(row.owned));
        const blockedByOwnership = Boolean(row.blocked_by_ownership);
        const costInstances = (Array.isArray(row.cost) ? row.cost : (row.cost ? [row.cost] : []));
        const affordability = costInstances.length > 0 && costInstances.every((it: any) => {
            const id = s(it.item_id ?? it.id);
            const need = BigInt(s(it.count));
            const have = BigInt(balances.get(id) || '0');
            return have >= need;
        });
        const limitReached = purchaseLimit > 0 && purchaseLimit < 9999 && purchasedCount >= purchaseLimit;
        const exchangeable = costs.length > 0 && !blockedByOwnership && !limitReached;
        const bonusRewards = (Array.isArray(row.bonus_reward) ? row.bonus_reward : (row.bonus_reward ? [row.bonus_reward] : []))
            .map((it: any) => itemDto(it.item_id ?? it.id, it.count));
        return {
            id: s(row.goods_id),
            activityId: SHOP_ACTIVITY_ID,
            name: text(row.name) || items.map((it: any) => it.name).join(' + ') || `商品 #${s(row.goods_id)}`,
            desc: text(row.desc),
            category: text(row.category),
            items,
            costs,
            item: items[0] || itemDto('0', 0),
            cost: costs[0] || itemDto('0', 0),
            purchaseLimit,
            purchasedCount,
            remaining: purchaseLimit > 0 && purchaseLimit < 9999 ? Math.max(0, purchaseLimit - purchasedCount) : null,
            limitReached,
            blockedByOwnership,
            owned: blockedByOwnership || limitReached,
            exchangeable,
            affordable: exchangeable && affordability,
            bonusNeed: Number(s(row.bonus_need)),
            bonusRewards,
            bonusProgress: Number(s(row.bonus_progress)),
            order: Number(s(row.sort_order)),
        };
    }).sort((a: any, b: any) => a.order - b.order || Number(a.id) - Number(b.id));
    return {
        activityId: SHOP_ACTIVITY_ID,
        name: text(entry?.activity?.name) || '雪乡兑换商店',
        goods: list,
        currencies: [
            itemDto(STARDUST_ITEM_ID, balances.get(String(STARDUST_ITEM_ID)) || '0'),
        ],
    };
}

function ruleLines(entry: any): string[] {
    const raw = text(entry?.activity?.extra);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const desc = typeof parsed?.desc === 'string' ? JSON.parse(parsed.desc) : parsed?.desc;
        return (Array.isArray(desc?.tips) ? desc.tips : [])
            .map((line: any) => String(line || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim())
            .filter(Boolean);
    } catch {
        return [];
    }
}

function normalizeShare(entry: any) {
    const summary = entry?.share_reward?.summary || {};
    const now = getServerTimeSec();
    const beginTime = Number(s(entry?.activity?.begin_time));
    const endTime = Number(s(entry?.activity?.end_time));
    const active = (!beginTime || now >= beginTime) && (!endTime || now <= endTime);
    const claimedCount = Number(s(summary.daily?.claimed_count));
    const claimLimit = Number(s(summary.daily?.claim_limit));
    const milestones = (summary.milestones || []).map((row: any) => ({
        id: s(row.tier_id),
        threshold: Number(s(row.threshold)),
        state: Number(s(row.state)),
        rewards: (row.rewards || []).map((reward: any) => itemDto(reward.id, reward.count)),
    }));
    const scoreItem = itemDto(summary.score_item_id, 0);
    const itemLinks = (entry?.share_reward?.item_links || []).map((row: any) => ({
        itemId: s(row.item_id),
        itemUid: s(row.item_uid),
        claimedCount: Number(s(row.claimed_count)),
        claimLimit: Number(s(row.claim_limit)),
    }));
    const availableLinkCount = itemLinks.filter((row: any) =>
        (!row.claimLimit || row.claimedCount < row.claimLimit) && row.itemUid && row.itemUid !== '0').length;
    return {
        activityId: SHARE_ACTIVITY_ID,
        title: text(entry?.activity?.name) || '雪乡围炉-有福同享',
        score: Number(s(summary.current_score)),
        scoreItem,
        dailyReward: Number(s(summary.daily_reward)),
        firstShareReward: Number(s(summary.first_share_reward)),
        claimedCount,
        claimLimit,
        poolClaimedCount: Number(s(summary.my_pool?.claimed_count)),
        poolClaimLimit: Number(s(summary.my_pool?.claim_limit)),
        firstShareAwarded: Boolean(summary.daily?.first_share_awarded),
        dailyRewardClaimed: Boolean(summary.daily?.daily_reward_claimed),
        canShare: active && availableLinkCount > 0,
        canResolve: active && claimedCount < claimLimit,
        canClaimMilestones: milestones.some((row: any) => row.state === 2),
        milestones,
        itemLinks,
        availableLinkCount,
        logs: [],
    };
}

function normalizeRandomDrop(entry: any) {
    // 客户端 117 号槽位现为 ActivityBodyRandomDrop；旧 proto 名称 weather_tasks 字段号一致。
    const rows = entry?.weather_tasks?.tasks || [];
    return rows.map((row: any) => ({
        id: s(row.task_id ?? row.id),
        displayItemId: s(row.trigger_item_id ?? row.display_item_id),
        gainItem: itemDto(row.reward?.item_id ?? row.gain_item?.item_id ?? row.reward?.id, row.reward?.count ?? row.gain_item?.count ?? 1),
        desc: String(row.title ?? row.desc ?? ''),
        dailyLimit: Number(s(row.daily_limit)),
        dropCount: Number(s(row.current ?? row.drop_count)),
    }));
}

function findShopGoods(groupEntry: any, goodsId: string) {
    const shop = findEntry(groupEntry, String(SHOP_ACTIVITY_ID));
    const goods = Array.isArray(shop?.catalog?.goods) ? shop.catalog.goods : [];
    return { shopEntry: shop, rawGoods: goods.find((row: any) => s(row.goods_id) === String(goodsId)) || null };
}

function mapWishResults(rows: any[]) {
    return (rows || []).map((row: any) => ({
        items: (row.items || []).map((item: any) => itemDto(item.id ?? item.item_id, item.count)),
        isNew: Boolean(row.is_new),
        source: Number(s(row.source)),
        goodsId: s(row.goods_id),
    }));
}

async function getWinterWishActivity() {
    const group = await getGroup();
    const wishEntry = findEntry(group, String(WISH_ACTIVITY_ID));
    const shopEntry = findEntry(group, String(SHOP_ACTIVITY_ID));
    const shareEntry = findEntry(group, String(SHARE_ACTIVITY_ID));
    const dropEntry = findEntry(group, String(RANDOM_DROP_ACTIVITY_ID));
    if (!wishEntry) fail('WINTER_WISH_UNAVAILABLE', '当前没有开放的雪乡围炉活动');

    const pool = normalizePool();
    const balanceIds = new Set<string>([TICKET_ITEM_ID, STARDUST_ITEM_ID].map(String));
    for (const row of shopEntry?.catalog?.goods || []) {
        for (const cost of Array.isArray(row.cost) ? row.cost : (row.cost ? [row.cost] : [])) {
            balanceIds.add(s(cost.item_id ?? cost.id));
        }
    }
    const bagItems = await getBagItems(await getBag());
    const balances = bagBalances(bagItems, [...balanceIds]);
    const now = getServerTimeSec();
    const head = wishEntry.activity || {};
    const startTime = Number(s(head.begin_time));
    const endTime = Number(s(head.end_time));
    const active = (!startTime || now >= startTime) && (!endTime || now <= endTime);
    const wish: any = normalizeWish(wishEntry, balances, pool);
    wish.actions = {
        canDraw: active && wish.ticketBalance >= TICKET_COST_PER_WISH && (wish.dailyLimit <= 0 || wish.dailyWishCount < wish.dailyLimit),
        canDrawTen: active && wish.ticketBalance >= TICKET_COST_PER_WISH * 10 && (wish.dailyLimit <= 0 || wish.dailyRemaining == null || wish.dailyRemaining >= 10),
        drawReason: !active ? '活动未开放或已结束' : (wish.dailyLimit > 0 && wish.dailyWishCount >= wish.dailyLimit ? '今日祈愿次数已达上限' : (wish.ticketBalance < TICKET_COST_PER_WISH ? `祈愿券不足（单抽需 ${TICKET_COST_PER_WISH} 张）` : '')),
    };
    const shop = normalizeShop(shopEntry, balances);
    const share = normalizeShare(shareEntry);
    return {
        serverTime: now,
        active,
        startTime,
        endTime,
        title: text(wishEntry.activity?.name) || '雪乡围炉',
        activities: {
            wish: WISH_ACTIVITY_ID,
            shop: SHOP_ACTIVITY_ID,
            share: SHARE_ACTIVITY_ID,
            randomDrop: RANDOM_DROP_ACTIVITY_ID,
        },
        wish,
        shop,
        share,
        randomDrop: normalizeRandomDrop(dropEntry),
        rules: ruleLines(wishEntry),
    };
}

async function drawWinterWish(countInput: any) {
    const count = Number(countInput);
    if (!Number.isInteger(count) || count < 1 || count > 10) {
        fail('INVALID_WISH_COUNT', '祈愿次数必须是 1 到 10 之间的整数');
    }
    return serializeMutation(async () => {
        const before = await getWinterWishActivity();
        if (!before.active) fail('WINTER_WISH_ENDED', '雪乡围炉活动未开放或已结束');
        if (before.wish.dailyLimit > 0 && before.wish.dailyWishCount + count > before.wish.dailyLimit) {
            fail('WISH_DAILY_LIMIT', '今日祈愿次数不足');
        }
        const ticketCost = count * TICKET_COST_PER_WISH;
        if (before.wish.ticketBalance < ticketCost) {
            fail('WISH_TICKET_NOT_ENOUGH', `祈愿券不足：${count} 次祈愿需要 ${ticketCost} 张祈愿券`);
        }
        const request = types.AutumnOperateRequest.create({
            activity_id: WISH_ACTIVITY_ID,
            operate_type: WISH_DO_OPERATE,
            wish_do: { count },
        });
        const body = Buffer.from(types.AutumnOperateRequest.encode(request).finish());
        // 显式归因：祈愿消耗祈愿券（1056），若奖励/成本里恰好含金币等四币，账本也要能识别是「雪乡围炉 祈愿」。
        const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body, {
            ledgerAttribution: buildLedgerAttribution({
                domain: 'winter_wish',
                defaultSource: '雪乡围炉',
                action: 'draw',
                detail: `祈愿 ${count} 次（消耗祈愿券 ${ticketCost}）`,
                summaryAction: '祈愿',
                method: 'ActivityService.Operate',
                // 祈愿主要消耗祈愿券（非四币）；若奖励里含四币则可能入账，不限定方向
            }),
        });
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (s(reply.activity_id) !== String(WISH_ACTIVITY_ID) || Number(s(reply.operate_type)) !== WISH_DO_OPERATE) {
            fail('WISH_RESPONSE_INVALID', '祈愿返回了不匹配的活动或操作类型');
        }
        const rsp = reply.wish_do;
        if (!rsp) fail('WISH_RESPONSE_INVALID', '祈愿回包缺少结果数据，请刷新确认，勿重复提交');
        const normalRewards = mapWishResults(rsp.normal_rewards);
        const specialRewards = mapWishResults(rsp.special_rewards);
        const dropRewards = (rsp.drop_rewards || []).map((item: any) => itemDto(item.id ?? item.item_id, item.count));
        const costs = (rsp.costs || []).map((item: any) => itemDto(item.id ?? item.item_id, item.count));
        const newlyOwnedGoods = (rsp.newly_owned_goods || []).map((id: any) => s(id));
        let activity: any = null;
        try { activity = await getWinterWishActivity(); } catch {}
        return {
            count,
            normalRewards,
            specialRewards,
            dropRewards,
            costs,
            discountTicketUsed: Number(s(rsp.discount_ticket_used)),
            totalWishCount: Number(s(rsp.total_wish_count)),
            specialProgress: Number(s(rsp.special_progress)),
            dailyWishCount: Number(s(rsp.daily_wish_count)),
            newlyOwnedGoods,
            rewards: [...normalRewards, ...specialRewards].flatMap((row: any) => row.items),
            activity,
            refreshRequired: !activity,
        };
    });
}

async function exchangeWinterWishGoods(goodsIdInput: any, countInput: any = 1) {
    const goodsId = s(goodsIdInput);
    const count = Number(countInput);
    if (!/^[1-9]\d*$/.test(goodsId)) fail('INVALID_SHOP_GOODS_ID', '商品编号无效');
    if (!Number.isInteger(count) || count < 1) fail('INVALID_EXCHANGE_COUNT', '兑换数量必须是正整数');
    return serializeMutation(async () => {
        const group = await getGroup();
        const before = findEntry(group, String(SHOP_ACTIVITY_ID));
        if (!before) fail('SHOP_UNAVAILABLE', '雪乡兑换商店暂未开放');
        const { rawGoods } = findShopGoods(group, goodsId);
        if (!rawGoods) fail('SHOP_GOODS_NOT_FOUND', '兑换商店中未找到该商品，请刷新后重试');
        const balanceIds = Array.from(new Set<string>((Array.isArray(rawGoods.cost) ? rawGoods.cost : [rawGoods.cost]).filter(Boolean).map((it: any) => s(it.item_id ?? it.id))));
        const balances = bagBalances(await getBagItems(await getBag()), balanceIds);
        const shop = normalizeShop(before, balances);
        const normalizedGoods = shop.goods.find((row: any) => row.id === goodsId);
        if (!normalizedGoods) fail('SHOP_GOODS_NOT_FOUND', '兑换商店中未找到该商品');
        if (!normalizedGoods.exchangeable) fail('SHOP_GOODS_UNAVAILABLE', normalizedGoods.blockedByOwnership ? '该奖励已拥有或不可重复兑换' : '该商品已兑换或达到限购上限');
        const costEntries = Array.isArray(rawGoods.cost) ? rawGoods.cost : (rawGoods.cost ? [rawGoods.cost] : []);
        for (const cost of costEntries) {
            const id = s(cost.item_id ?? cost.id);
            const need = BigInt(s(cost.count)) * BigInt(count);
            const have = BigInt(balances.get(id) || '0');
            if (have < need) fail('INSUFFICIENT_SHOP_CURRENCY', '兑换所需货币不足');
        }
        const request = types.ExchangeShopRequest.create({
            activity_id: SHOP_ACTIVITY_ID,
            operate_type: EXCHANGE_SHOP_OPERATE,
            exchange_shop_operate: { goods_id: goodsId, count },
        });
        const body = Buffer.from(types.ExchangeShopRequest.encode(request).finish());
        // 显式归因：兑换会扣活动货币；带商品名与数量，汇总按商品分行。
        const costText = costEntries.map((cost: any) => {
            const costId = s(cost.item_id ?? cost.id);
            const unit = Number(cost.count) || 0;
            return `${getItemById(Number(costId))?.name || `物品#${costId}`} ${unit * count}`;
        }).join(' + ');
        const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body, {
            ledgerAttribution: buildLedgerAttribution({
                domain: 'winter_wish',
                defaultSource: '雪乡围炉',
                action: 'exchange',
                goodsId,
                detail: `兑换「${normalizedGoods.name}」×${count}${costText ? `（${costText}）` : ''}`,
                summaryAction: `兑换「${normalizedGoods.name}」`,
                method: 'ActivityService.Operate',
                // 兑换消耗的是活动货币（非四币），奖励可能含四币 → 不限定方向
            }),
        });
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (s(reply.activity_id) !== String(SHOP_ACTIVITY_ID) || Number(s(reply.operate_type)) !== EXCHANGE_SHOP_OPERATE) {
            fail('SHOP_RESPONSE_INVALID', '兑换返回了不匹配的活动或操作类型');
        }
        let activity: any = null;
        try { activity = await getWinterWishActivity(); } catch {}
        const result = reply.weather_exchange_result;
        const reward = result?.item ? itemDto(result.item.id ?? result.item.item_id, result.item.count) : normalizedGoods.items[0];
        return {
            goodsId,
            count,
            rewards: [reward],
            receivedItems: [reward],
            message: `兑换成功：${normalizedGoods.name}`,
            activity,
            refreshRequired: !activity,
        };
    });
}

function createWinterWishActivityService() {
    return {
        getWinterWishActivity,
        drawWinterWish,
        exchangeWinterWishGoods,
    };
}

module.exports = { createWinterWishActivityService };
