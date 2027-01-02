import { getRanchFriendList } from './friend-roster';

export {};

const { rpc, inScene, isUnlocked } = require('./transport');
const { isAutomationTaskBusy } = require('../automation-lock');
const { animalMap, mutationMap, cubMap, canMap, facilityMap, itemMap, taskMap, itemDto, pendingOperationView, quantity, levelInfo, error } = require('./model');
const { getServerTimeSec } = require('../../utils/utils');
const { types } = require('../../utils/proto');
const { getUserState } = require('../../utils/network');
const { getCareerInfoOrNull } = require('../career');

function bagItems(bag: any): any[] {
    return [...bag.physical_items, ...bag.virtual_items];
}

/**
 * 可出售单价列表。产物可能同时标多种货币（例如金币 + 金券），
 * 任一价格条目的 id 或 count 非法就整批作废，避免按不完整报价成交。
 */
function salePrices(item: any): any[] {
    if (item.is_locked || !item.show || item.show.sell_cond.length || BigInt(quantity(item.count)) <= 0n) return [];
    const prices = item.show.sells;
    return prices.every((price: any) => BigInt(quantity(price.id)) > 0n && BigInt(quantity(price.count)) > 0n) ? prices : [];
}

function balance(bag: any, id: number): any {
    const entries = bagItems(bag).filter(item => Number(item.id) === id);
    const total = entries.reduce((sum, item) => sum + BigInt(quantity(item.count)), 0n);
    const locked = entries.filter(item => item.is_locked).reduce((sum, item) => sum + BigInt(quantity(item.count)), 0n);
    return { resourceKey: `item:${id}`, state: 'known', total: total.toString(), locked: locked.toString() };
}

async function resourceBalance(raw: any, id: number): Promise<any> {
    if (id !== 1004) return balance(raw.bag, id);
    if (!raw.diamondBalance) {
        const reply = await require('../pay').getRechargeInfo();
        const info = reply.recharge_infos[0];
        if (!info || info.balance === undefined || info.balance === null) throw error('RANCH_BALANCE_UNKNOWN', '钻石余额未能确认');
        raw.diamondBalance = { resourceKey: 'item:1004', state: 'known', total: quantity(info.balance), locked: '0' };
    }
    return raw.diamondBalance;
}

/** 服务端会给未变异动物下发空 mutation 子消息；只有 mutation_type > 0 才是真正的巨大变异。 */
function animalMutationDto(mutation: any): any | null {
    const type = Number(mutation?.mutation_type) || 0;
    if (type <= 0) return null;
    return {
        type,
        source: Number(mutation.source) || 0,
        weightX10: Number(mutation.weight_display_x10) || 0,
        finalWeightX10: Number(mutation.weight_final_x10) || 0,
        tier: Number(mutation.tier) || 0,
        canStroke: mutation.strokable === true,
    };
}

function animalDto(animal: any): any {
    const cfg = animalMap.get(Number(animal.animal_id));
    const stageNames = ['未知', '幼崽期', '成长期', '生产期', '成熟期', '可收获'];
    // 生产确认与货架上架是两个时点：服务端给出 delivering_until_ms，到期后才真正上架。
    const deliveringUntilMs = Number(animal.delivering_until_ms) || null;
    const nextTimes = [animal.infant_ready_at_ms, animal.grow_ready_at_ms, animal.produce_ready_at_ms, animal.mature_ready_at_ms].map(Number).filter(time => time > getServerTimeSec() * 1000);
    const mutation = animalMutationDto(animal.mutation);
    return {
        id: animal.animal_inst_id, ranchId: quantity(animal.ranch_inst_id), animalId: Number(animal.animal_id), slot: animal.slot_index,
        name: `${mutation ? '巨大' : ''}${cfg?.name || `动物${animal.animal_id}`}`, image: itemDto({ id: (mutation && mutationMap.get(Number(animal.animal_id))?.giant_product_item) || cfg?.product_item?.id || Number(animal.animal_id), count: 1 }).image,
        stage: animal.stage, stageName: animal.can_harvest ? '可收获' : animal.can_deliver ? '可生产' : animal.grass_blocked ? '缺少牧草' : stageNames[animal.stage],
        nextAtMs: nextTimes.length ? Math.min(...nextTimes) : null, deliveringUntilMs, grassBlocked: animal.grass_blocked,
        produceCount: animal.produce_count, maxProduceCount: cfg?.max_produce_count ?? null,
        canProduce: animal.can_deliver, canHarvest: animal.can_harvest, canFeed: animal.can_feed, canRelease: animal.can_donate,
        // limited_can_used 表示每只动物限用一次的普通罐头已消耗，不代表变异或天生只能用有机罐头。
        limitedCanUsed: animal.limited_can_used === true,
        mutation,
    };
}

/** 一级棚（6002001）state=3 表示服务端已下发、等玩家发激活请求。 */
function isPendingShed(facility: any): boolean {
    return facility.module_type === 7 && facility.facility_id === 6002001 && facility.state === 3;
}

/** 21 级才开放一级棚，等级不足时即使服务端下发也不给激活入口。 */
function canActivateShed(facility: any, level: number): boolean {
    return level >= 21 && isPendingShed(facility);
}

function isPendingLab(facility: any): boolean {
    return facility.module_type === 10 && facility.facility_id === 8001001 && facility.state === 3;
}

function canActivateFacility(facility: any, level: number): boolean {
    return canActivateShed(facility, level) || isPendingLab(facility);
}

function facilityDto(facility: any, level: number): any {
    const metadata = facilityMap.get(Number(facility.facility_id));
    const next = facilityMap.get(metadata?.next_facility_id);
    const requirement = next?.upgrade_conditions?.match(/^RANCH_LEVEL:(\d+)$/);
    const costs = next?.upgrade_cost ? next.upgrade_cost.split(';').map((part: string) => {
        const [id, count] = part.split(':');
        return itemDto({ id, count });
    }) : [];
    return {
        id: quantity(facility.instance_id), facilityId: facility.facility_id,
        name: metadata?.name || `设施${facility.facility_id}`, description: metadata?.description || '', moduleType: facility.module_type,
        state: facility.state, active: facility.state === 1, canActivate: canActivateFacility(facility, level),
        level: facility.level, capacity: facility.capacity, upgradeState: facility.upgrade_state,
        upgradeEndTime: Number(facility.upgrade_end_time),
        next: next ? { level: next.level, capacity: next.capacity, durationSec: next.upgrade_secs, requiredLevel: requirement ? Number(requirement[1]) : null, costs,
            available: facility.state === 1 && !!requirement && level >= Number(requirement[1]) && facility.upgrade_state === 0 } : null,
        feed: facility.feed_machine ? {
            count: facility.feed_machine.feed_count, consumeRate: facility.feed_machine.consume_rate,
            remainingSec: quantity(facility.feed_machine.remaining_secs), status: facility.feed_machine.status,
        } : null,
        ranch: facility.ranch ? {
            count: facility.ranch.animal_count, capacity: facility.ranch.capacity,
            shelves: facility.ranch.shelves.map((shelf: any) => ({ slot: shelf.slot_index, remaining: quantity(shelf.total_remain), canCollect: shelf.can_collect,
                products: shelf.lots.map((lot: any) => ({ ...itemDto({ id: lot.item_id, count: lot.remain_num }), stolen: quantity(lot.stolen_num) })) })),
            hazards: facility.ranch.hazards.map((hazard: any) => ({ id: quantity(hazard.hazard_id), type: hazard.hazard_type })),
            animals: facility.ranch.animals.map(animalDto),
        } : null,
    };
}

async function loadBag(): Promise<any> {
    const bag = await rpc('bag', { global_scene_id: 2 });
    if (bag.global_scene_id !== 2) throw error('RANCH_RESPONSE_MISMATCH', '牧场背包场景不匹配');
    return bag;
}

// 最近一次进入牧场场景读到的原始快照。自动化例程与面板读取都会刷新它；
// 后台任务占用自动化锁时，只读面板直接复用这份快照，避免排队等待导致接口超时。
let latestRawSnapshot: { raw: any; at: number } | null = null;
// 牧场生涯统计来自独立的 CareerInfoGet，单独缓存，自动化忙时「我的牧场」也能直接返回最近一次快照。
let latestCareerSnapshot: { career: any; at: number } | null = null;
// 闪耀动物放置列表来自 GetRanchDecorPanel，单独缓存供写回包与自动化忙时复用。
let latestDecorPlaced: { placed: any[] | null; at: number } | null = null;

async function loadRaw(cells?: any): Promise<any> {
    const raw = { cells: cells || await rpc('cells'), bag: await loadBag() };
    latestRawSnapshot = { raw, at: Date.now() };
    return raw;
}

function shedAwaitingActivation(raw: any): any {
    // 达到开放条件后，服务端下发一级棚（facility_id 6002001）且 state=3 表示待激活，
    // 需要单独发 ActivateFacility 才会变成正式可用设施，光靠 upgrade 不会自动解锁。
    // 等级不足时服务端也可能下发这条占位记录，必须先按 21 级门槛过滤，否则会白发一次激活请求。
    const { level } = levelInfo(Number(balance(raw.bag, 1102).total));
    return raw.cells.facilities.find((facility: any) => canActivateShed(facility, level));
}

function facilityAwaitingActivation(raw: any, instanceId: string): any {
    const { level } = levelInfo(Number(balance(raw.bag, 1102).total));
    return raw.cells.facilities.find((facility: any) => (
        quantity(facility.instance_id) === instanceId && canActivateFacility(facility, level)
    ));
}

function snapshot(raw: any): any {
    const info = levelInfo(Number(balance(raw.bag, 1102).total));
    const scene = raw?.cells ? require('./scene').buildRanchSceneDto(raw.cells, {
        animalMap, mutationMap, facilityMap, animalDto, level: info.level, canActivateFacility,
        shineWalkers: latestDecorPlaced ? latestDecorPlaced.placed : null,
        shineWalkerSource: 'panel',
    }) : undefined;
    return {
        unlocked: true, sceneId: 2, serverTime: getServerTimeSec() * 1000, ...info,
        currencies: [1007, 1002, 1005, 1008, 7002].map(id => ({ ...itemDto({ id, count: balance(raw.bag, id).total }), locked: balance(raw.bag, id).locked })),
        buckets: [7003, 7004].map(id => ({ id, seconds: balance(raw.bag, id).total })),
        grass: balance(raw.bag, 7001).total,
        // 沙漏（1006）用于加速建筑升级，顶部资源条要显示剩余秒数。
        hourglassSeconds: balance(raw.bag, 1006).total,
        facilities: raw.cells.facilities.filter((facility: any) => [6, 7, 8, 10].includes(facility.module_type)).map((facility: any) => facilityDto(facility, info.level)),
        ...(scene !== undefined ? { scene } : {}),
    };
}

/**
 * 可锁定判定：已锁定的物品要能解锁，未锁定的只允许 106/107 这类保护类型上锁。
 * uid 为 0 表示服务端没给批次号，这种记录发上去只会被拒，直接排除。
 */
function canLockRanchItem(item: any): boolean {
    const type = itemMap.get(Number(item.id))?.type;
    return BigInt(quantity(item.uid)) > 0n && (item.is_locked || type === 106 || type === 107);
}

function inventory(raw: any): any[] {
    const { mapRanchShineMutation } = require('./decor');
    return raw.bag.physical_items.map((item: any) => {
        const metadata = itemMap.get(Number(item.id));
        const animal = cubMap.get(Number(item.id));
        const ranchProduct = item.item_detail?.ranch_product || null;
        return {
            ...itemDto(item), uid: quantity(item.uid), locked: item.is_locked, lockable: canLockRanchItem(item), tabId: Number(item.tab_id) || Number(metadata?.show_tab_ids) || 0,
            type: metadata?.type || 0, sellPrices: item.show?.sells?.map(itemDto) || [],
            // 是否可卖统一走 salePrices：锁定、有出售条件、数量为 0 或多货币报价不完整都会返回空。
            canSell: salePrices(item).length > 0,
            // 可与牧场背包「使用」动作对应的消耗类道具（如闪耀礼包）。
            canUse: metadata?.can_use === 1 && Number(metadata?.type) === 11,
            can: canMap.get(Number(item.id)) || null, animalId: animal?.id || null, giantCub: !!animal?.giantCubItemId,
            shineCub: !!animal?.shineCubItemId,
            husbandryType: animal?.husbandry_type ?? null,
            product: ranchProduct ? {
                weightX10: ranchProduct.weight_x10, tier: ranchProduct.tier,
                priceRate: quantity(ranchProduct.price_rate),
            } : null,
            // 牧场产物上的闪耀变异记录色系/成色/档位，锁定物品也要展示。
            shine: mapRanchShineMutation(ranchProduct),
        };
    });
}

function taskList(reply: any): any[] {
    const source = reply.task_info;
    const result = new Map<string, any>();
    for (const task of [...source.growth_tasks, ...source.daily_tasks, ...source.tasks]) {
        if (![4, 5].includes(task.task_type)) continue;
        const id = quantity(task.id);
        result.set(id, {
            id, category: task.task_type === 5 ? 'daily' : 'growth', desc: task.desc || taskMap.get(Number(task.id))?.desc || `任务${id}`,
            progress: quantity(task.progress), total: quantity(task.total_progress), claimed: task.is_claimed, unlocked: task.is_unlocked,
            canClaim: task.is_unlocked && !task.is_claimed && BigInt(quantity(task.total_progress)) > 0n && BigInt(quantity(task.progress)) >= BigInt(quantity(task.total_progress)),
            shareMultiple: Number(task.share_multiple), conditionType: Number(task.cond_type), rewards: task.rewards.map(itemDto),
            entry: id === '300008' ? 'friends' : null,
        });
    }
    return [...result.values()];
}

async function catalog(raw: any, shopId: number): Promise<any> {
    if (![5, 6].includes(shopId)) throw error('INVALID_ARGUMENT', '不支持的牧场商店');
    const { getShopGoodsById } = require('../../config/gameConfig');
    const reply = await rpc('shop', { shop_id: shopId });
    const now = getServerTimeSec();
    return { shopId, goods: reply.goods_list.map((good: any) => {
        const cfg = getShopGoodsById(Number(good.id));
        const valid = cfg?.shop_id === shopId && cfg.item_id === Number(good.item_id);
        const discounted = Number(good.discount_start_time) > 0 && Number(good.discount_start_time) <= now && now < Number(good.discount_end_time);
        const currencyId = valid ? cfg.price_id : 0;
        return {
            id: quantity(good.id), reward: itemDto({ id: good.item_id, count: good.item_count }),
            price: { ...itemDto({ id: currencyId, count: discounted ? good.discount_price : good.price }), balance: currencyId ? balance(raw.bag, currencyId).total : null },
            available: valid && good.unlocked && !good.owned && (Number(good.limit_count) === 0 || Number(good.bought_num) < Number(good.limit_count)),
            maxCount: cfg?.one_buy_count || 1, remaining: Number(good.limit_count) > 0 ? Number(good.limit_count) - Number(good.bought_num) : null,
            requiredLevel: good.conds.find((condition: any) => condition.type === 3)?.param?.toString() || null,
            animal: [...animalMap.values()].find(row => row.cub_item_id === Number(good.item_id)) || null,
        };
    }) };
}

/**
 * 读取仓鼠集市当前轮次状态。
 *
 * RotationShopNotify 只推「集市开张/刷新」，不带完整场次信息，所以收到通知后再用
 * ShopProfiles 拉一次 rotation_state；shop_id 7 是仓鼠集市。
 */
async function readMarketRotation(): Promise<any> {
    const reply = await rpc('shopProfiles', { global_scene_id: 2 });
    const profile = reply.shop_profiles.find((shop: any) => Number(shop.shop_id) === 7);
    return profile?.rotation_state.length ? types.RanchRotationShopState.decode(profile.rotation_state) : null;
}

async function market(raw: any): Promise<any> {
    const reply = await rpc('market', { shop_id: 7 });
    const now = getServerTimeSec();
    const level = levelInfo(Number(balance(raw.bag, 1102).total)).level;
    return { opened: reply.opened, present: reply.present, periodDay: quantity(reply.period_day), roundIndex: reply.round_index,
        shelves: reply.shelves.map((shelf: any) => ({ id: shelf.shelf_id, name: shelf.shelf_name, sort: shelf.sort })),
        goods: reply.goods.map((card: any) => {
            // 限时折扣（农场精选的松果换化肥等）：cost_count 是原价，discount_price 是折后价。
            // 游戏里只有松果货架的化肥打折，其余货架（便便特惠、金券）服务端不下发更低的 discount_price，
            // 自然走原价。折后价必须严格小于原价才算折扣，避免把 discount_price=0 或旧值当成免费/折扣。
            // 起止时间：proto3 省略 0，缺省视为全程有效；只需排除「尚未开始」与「已结束」。
            // 时间按秒（与 getServerTimeSec 同口径）；若服务端给了毫秒级时间戳（>1e11）则先换算成秒。
            const toSec = (value: any) => {
                const n = Number(value) || 0;
                return n > 1e11 ? Math.floor(n / 1000) : n;
            };
            const discountPrice = Number(card.discount_price) || 0;
            const costCount = Number(card.cost_count) || 0;
            const discountStart = toSec(card.discount_start_time);
            const discountEnd = toSec(card.discount_end_time);
            const discountOffered = discountPrice > 0 && costCount > 0 && discountPrice < costCount;
            const withinWindow = (discountStart <= 0 || discountStart <= now) && (discountEnd <= 0 || now < discountEnd);
            const discounted = discountOffered && withinWindow;
            const requirementsMet = card.buy_conds.every((condition: any) => condition.type === '最低等级' && /^\d+$/.test(condition.params) && level >= Number(condition.params));
            return { id: quantity(card.goods_id), shelfId: card.shelf_id, slot: card.slot,
                reward: itemDto({ id: card.item_id, count: card.item_count }),
                price: { ...itemDto({ id: card.cost_item_id, count: discounted ? discountPrice : card.cost_count }), balance: balance(raw.bag, Number(card.cost_item_id)).total },
                // 原价始终下发（折扣时给界面划线对比用），折后价只在 discounted 时替换 price。
                originalPrice: itemDto({ id: card.cost_item_id, count: card.cost_count }),
                discounted,
                discountStartTime: discountStart,
                discountEndTime: discountEnd,
                remaining: Number(card.limit_count) > 0 ? Math.max(0, Number(card.limit_count) - Number(card.limit_used)) : null,
                requiredLevel: card.buy_conds.find((condition: any) => condition.type === '最低等级')?.params || null,
                available: reply.opened && reply.present && requirementsMet && (Number(card.limit_count) === 0 || Number(card.limit_used) < Number(card.limit_count)),
            };
        }),
    };
}

/**
 * 牧场商城目录。罐头商城（cans）与礼包商城（mall）走同一个协议分页：
 * cansOnly 为真时只保留 all 罐头都能识别的商品；礼包商城额外放行沙漏（1006），
 * 它不在罐头配置表里，但确实是商城正在卖的加速道具。
 */
async function ranchMallCatalog(raw: any, slotType = 6, cansOnly = false): Promise<any> {
    if (![6, 7].includes(slotType)) throw error('INVALID_ARGUMENT', '未知牧场商城');
    const reply = await rpc('canShop', { slot_type: slotType, is_manual_open: true, global_scene_id: 2 });
    const now = getServerTimeSec();
    const goods: any[] = [];
    for (const good of reply.goods_list) {
        if (!good.reward_items.length || good.reward_items.some((item: any) =>
            !canMap.has(Number(item.id)) && (cansOnly || Number(item.id) !== 1006))) continue;
        const promotion = Number(good.discount_price) > 0 && Number(good.promotion_start_time) <= now && now < Number(good.promotion_end_time);
        const price = itemDto({ id: good.price.id, count: promotion ? good.discount_price : good.price.count });
        const free = good.is_free && BigInt(price.count) === 0n;
        const remaining = good.purchase_limit?.limit_type ? Math.max(0, Number(good.purchase_limit.limit_count) - Number(good.purchase_limit.bought_count)) : null;
        const rewards = good.reward_items.map(itemDto);
        goods.push({ id: quantity(good.goods_id), name: good.name, reward: rewards[0], rewards, free,
            price: { ...price, balance: free ? null : (await resourceBalance(raw, price.id)).total },
            remaining, maxCount: 999,
            available: !good.is_owned && !good.ad_only && !(good.share?.share_only && good.share.share_status !== 2)
                && (remaining === null || remaining > 0) && (good.is_available || !good.purchase_limit)
                && (free || price.id > 0 && BigInt(price.count) > 0n) });
    }
    return { slotType, goods };
}

/** 罐头商城是礼包商城去掉沙漏后的子集，判据只有 cansOnly 一个开关。 */
function canCatalog(raw: any, slotType = 6): Promise<any> {
    return ranchMallCatalog(raw, slotType, true);
}

/**
 * 牧场生涯统计。生涯接口本身也带农场数据，这里只取 ranch 段；
 * products 过滤掉 0 数量，避免页面渲染一堆空产物行。
 */
async function ranchCareer(gid: number): Promise<any> {
    const career = (await getCareerInfoOrNull(gid))?.ranch;
    if (!career) return null;
    return {
        ...career,
        products: career.products.filter((item: any) => item.count > 0).map((item: any) => ({
            ...itemDto(item), type: itemMap.get(item.id)?.type,
        })),
    };
}

function baseState(raw: any): any {
    const state = snapshot(raw);
    state.pendingOperations = require('./operation-state').forCurrentAccount().pending().map(pendingOperationView);
    return state;
}

async function getState(view = 'animals', shopId?: number, hostGid?: string): Promise<any> {
    if (!['animals', 'facilities', 'bag', 'shop', 'market', 'tasks', 'friends', 'illustrated', 'activities', 'cans', 'overview', 'mall', 'lab', 'decor'].includes(view)) throw error('INVALID_ARGUMENT', '未知牧场页面');
    if (!isUnlocked()) return { unlocked: false, sceneId: 2, reason: '牧场尚未解锁，请先在游戏中完成开启条件' };
    if (['animals', 'facilities', 'bag', 'overview'].includes(view) && latestRawSnapshot && isAutomationTaskBusy()) {
        const state = baseState(latestRawSnapshot.raw);
        if (view === 'bag') state.bag = inventory(latestRawSnapshot.raw);
        if (view === 'animals') state.career = latestCareerSnapshot?.career ?? null;
        return { ...state, fromCache: true, cachedAt: latestRawSnapshot.at };
    }
    return inScene(async (cells: any) => {
        const raw = await loadRaw(cells);
        const state = baseState(raw);
        if (view === 'bag') state.bag = inventory(raw);
        // 生涯统计只随「我的牧场」（animals）返回：它在协议上是独立的路由，其它视图不需要多打一次。
        if (view === 'animals') {
            state.career = await ranchCareer(getUserState().gid);
            if (state.career) latestCareerSnapshot = { career: state.career, at: Date.now() };
            try {
                const panel = await require('./decor').getRanchDecorPanel(raw);
                const placed = Array.isArray(panel?.placed) ? panel.placed : [];
                latestDecorPlaced = { placed, at: Date.now() };
                if (state.scene) state.scene.shineWalkers = require('./scene').normalizeShineWalkers(placed, 'panel');
            } catch {
                // 装饰读取失败不阻塞主快照，沿用最近缓存或 null
            }
        }
        if (view === 'shop') state.shop = await catalog(raw, Number(shopId ?? 5));
        if (view === 'market') state.market = await market(raw);
        if (view === 'cans') state.canShop = await canCatalog(raw, Number(shopId ?? 6));
        if (view === 'mall') state.mall = await ranchMallCatalog(raw, Number(shopId ?? 6));
        if (view === 'tasks') {
            state.tasks = taskList(await rpc('tasks', { global_scene_id: 2 }));
            // 每日首次分享状态随任务和活动页面返回。
            state.dailyShare = require('./daily-share').getState();
            state.dailyBenefit = await require('./daily-benefit').read();
        }
        if (view === 'illustrated') state.book = await require('./book').getBook();
        if (view === 'lab') {
            const lab = require('./lab');
            state.lab = await lab.getLabInfo(raw);
            const { getAutomation } = require('../../models/store');
            state.lab.auto = require('./lab-auto-state').describeLabAutoState(getAutomation(), {
                nowMs: Date.now(), catalogIds: lab.labCatalogIds(),
            });
        }
        if (view === 'decor') {
            state.decor = await require('./decor').getRanchDecorPanel(raw);
            const placed = Array.isArray(state.decor?.placed) ? state.decor.placed : [];
            latestDecorPlaced = { placed, at: Date.now() };
            if (state.scene) state.scene.shineWalkers = require('./scene').normalizeShineWalkers(placed, 'panel');
        }
        if (view === 'activities') {
            state.dailyShare = require('./daily-share').getState();
            const reply = await rpc('activities', { game_scene_id: 2 });
            state.activities = reply.activities.map((group: any) => ({ id: quantity(group.activity.activity_id), name: group.activity.name,
                startTime: Number(group.activity.begin_time) * 1000, endTime: Number(group.activity.end_time) * 1000 }));
        }
        if (view === 'friends') {
            if (hostGid !== undefined) {
                // 赠送牧草要看当前账号背包余量，随好友详情一起下发，前端不必再猜库存。
                const grass = balance(raw.bag, 7001);
                state.friendRanch = await require('./friends').getFriend(hostGid);
                state.friendRanch.grassAvailable = (BigInt(grass.total) - BigInt(grass.locked)).toString();
            }
            // 牧场好友名单单独按 global_scene_id=2 同步，不再复用农场名单。
            // 拉黑的好友仍留在列表里，但带 blacklisted 标记，前端据此置灰并跳过拜访。
            else {
                const blacklist = new Set(require('../../models/store').getRanchFriendBlacklist());
                // 偷取/帮生产/清理的剩余次数要显示给用户，整条透传；布尔判据与 statusAtMs
                // 是巡查依据，界面不自行推断。好友状态强制 fresh，避免拿缓存名单下发给界面。
                state.friends = (await getRanchFriendList(undefined, true)).map(friend => ({ ...friend, gid: String(friend.gid), blacklisted: blacklist.has(friend.gid) }));
            }
        }
        return state;
    });
}

function isRanchResource(id: number): boolean {
    return [1007, 1008, 7001, 7002, 7003, 7004].includes(id) || [102, 105, 106, 107, 108, 109, 110, 111].includes(itemMap.get(id)?.type);
}

async function resourceBalances(keys: string[]): Promise<any[]> {
    if (!isUnlocked()) return keys.map(key => ({ resourceKey: key, name: itemDto({ id: key.slice(5), count: 0 }).name, source: 'ranch-bag', state: 'unavailable', total: null, locked: null, asOfMs: null, reason: '牧场尚未解锁' }));
    return inScene(async () => {
        const raw = await loadRaw();
        return keys.map(key => ({ ...balance(raw.bag, Number(key.slice(5))), name: itemDto({ id: key.slice(5), count: 0 }).name, source: 'ranch-bag', asOfMs: Date.now() }));
    });
}

module.exports = { getState, loadBag, loadRaw, isPendingShed, isPendingLab, shedAwaitingActivation, facilityAwaitingActivation, snapshot, balance, bagItems, inventory, salePrices, taskList, catalog, market, readMarketRotation, canCatalog, ranchMallCatalog, canLockRanchItem, ranchCareer, resourceBalance, isRanchResource, resourceBalances, animalDto };
