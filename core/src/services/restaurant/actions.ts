export {};

const { rpc, inScene, error } = require('./transport');
const { currentRound, stopOnGatewayYield } = require('./round');
const { readSnapshot } = require('./state');
const model = require('./model');
const { activeStudyTaskTargets, isBotAvatarUrl } = require('./study-targets');
const { getCachedRestaurantFriends } = require('./friend-roster');
const { log, logWarn } = require('../../utils/utils');

/**
 * 餐厅摆放类道具 → 官方 config/ItemUseConfig 的 use_config_id。
 * 6021 大麦 / 6022 满堂红 / 6023 彩蝶迎宾，官方 scene 为「自己或好友餐厅」，
 * 效果为「放置互动道具」（摆花，可提升亲密度）。
 * 缺这个 id 服务端会返回 1020001「网络繁忙」，实际是参数不匹配。
 */
const RESTAURANT_DECOR_USE_CONFIG: Record<number, number> = {
    6021: 602106,
    6022: 602206,
    6023: 602306,
};

const LABELS: Record<string, string> = {
    create: '餐厅开张',
    rename: '修改餐厅名称',
    previewResign: '预览辞职损失',
    resign: '兼职辞职',
    trustCheckStart: '发起员工互动',
    trustCheckDecide: '回应员工互动',
    trustCheckMarkViewed: '标记互动已读',
    claimWage: '领取兼职工资',
    restock: '餐厅补货',
    replaceDish: '更换菜品',
    research: '菜品研发',
    trial: '菜品试做',
    revealRecipe: '查看试做配方',
    hire: '雇佣员工',
    changeStaffJob: '调整员工岗位',
    rebalanceStaffJobs: '按灶台配比调整员工岗位',
    previewDismissStaff: '预览解雇员工',
    dismissStaff: '解雇员工',
    cleanTrash: '清理餐厅垃圾',
    cleanSocialItems: '清理餐厅社交物品',
    processOrders: '处理餐厅订单',
    markRecipeViewed: '查看菜谱',
    claimTask: '领取任务奖励',
    dispatchStudy: '派遣偷师',
    recallStudy: '召回偷师',
    payStudyTuition: '结清偷师学费',
    visitFriend: '查看好友餐厅',
    previewLayout: '预览装修布局',
    planAutoDecor: '自动规划最优装修',
    saveLayout: '保存装修布局',
    upgradeFurniture: '升级餐厅设施',
    buyMallGoods: '购买餐厅商城商品',
    claimOpeningTask: '领取开业大吉任务奖励',
    claimOpeningTier: '领取开业大吉阶段奖励',
    claimOpeningAll: '一键领取开业大吉奖励',
    claimBattlePass: '领取爆单计划奖励',
    claimBattlePassAll: '一键领取爆单计划奖励',
    claimDailyReward: '领取每日活跃度礼包',
    useItem: '使用餐厅道具',
};

const RESTAURANT_LEDGER_ACTIONS = new Set([
    'restock', 'replaceDish', 'research', 'trial', 'revealRecipe', 'hire', 'changeStaffJob', 'rebalanceStaffJobs',
    'dismissStaff', 'resign', 'claimWage', 'cleanTrash', 'cleanSocialItems', 'processOrders', 'claimTask',
    'dispatchStudy', 'recallStudy', 'payStudyTuition', 'saveLayout', 'upgradeFurniture', 'buyMallGoods',
    'claimOpeningTask', 'claimOpeningTier', 'claimOpeningAll', 'claimBattlePass', 'claimBattlePassAll',
    'claimDailyReward', 'useItem',
]);

// 这些动作的回包/后续到账可能包含美食金币等奖励；仓库若出现未拆分的正向余量，
// 应优先归到对应动作（任务奖励、活动奖励等），不能一律断言为餐厅经营收入。
const RESTAURANT_REWARD_ACTIONS = new Set([
    'claimTask', 'claimDailyReward', 'claimWage', 'resign', 'dismissStaff',
    'cleanTrash', 'cleanSocialItems', 'processOrders', 'buyMallGoods',
    'claimOpeningTask', 'claimOpeningTier', 'claimOpeningAll', 'claimBattlePass', 'claimBattlePassAll', 'useItem',
]);

function ledgerItemRows(list: any[]): Array<{ id: number, name: string, count: number }> {
    const rows = new Map<number, { id: number, name: string, count: number }>();
    for (const item of Array.isArray(list) ? list : []) {
        const id = model.num(item?.itemId ?? item?.id);
        const amount = Math.abs(model.num(item?.amount ?? item?.count));
        if (!id || !amount) continue;
        const name = model.str(item?.name) || model.itemName(id);
        const prev = rows.get(id);
        if (prev) prev.count += amount;
        else rows.set(id, { id, name, count: amount });
    }
    return Array.from(rows.values());
}

function intValue(value: any, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw error('RESTAURANT_INVALID_INPUT', `${label}无效`);
    return n;
}

function gidValue(value: any): string {
    const gid = String(value ?? '').trim();
    if (!gid || !/^\d{1,20}$/.test(gid)) throw error('RESTAURANT_INVALID_INPUT', '好友 GID 无效');
    return gid;
}

function hostTypeValue(value: any): number {
    const n = Number(value ?? 0);
    return Number.isSafeInteger(n) && n >= 0 && n <= 10 ? n : 0;
}

function errorCode(cause: any): number {
    return Number(cause?.code) || Number(String(cause?.message || cause || '').match(/code=(\d+)/)?.[1] || 0);
}

function isBotFriendGid(gid: string): boolean {
    try {
        const cached = getCachedRestaurantFriends().find((f: any) => String(f?.gid || '') === gid);
        if (cached) return Number(cached.hostType || 0) > 0 || isBotAvatarUrl(cached.avatarUrl);
        const match = model.mapFriends().find((f: any) => String(f?.gid || '') === gid);
        return Boolean(match && isBotAvatarUrl(match.avatarUrl));
    } catch {
        return false;
    }
}

/** 手动查看机器人好友或任务机器人时，即使调用方未显式传 host_type（或传 0），也自动识别为 host_type=1。 */
async function resolveVisitHostType(payload: any, gid: string): Promise<number> {
    if (Object.hasOwn(payload, 'hostType') || Object.hasOwn(payload, 'host_type')) {
        const explicit = hostTypeValue(payload.hostType ?? payload.host_type);
        if (explicit > 0) return explicit;
    }
    if (isBotFriendGid(gid)) return 1;
    try {
        const reply = await rpc('tasks', { global_scene_id: 3 });
        if (activeStudyTaskTargets(model.mapTasks(reply)).some((target: any) => target.gid === gid)) return 1;
    } catch { /* 任务读取失败不阻断普通好友查看 */ }
    return 0;
}

function mergeRewards(list: any[]): any[] {
    const map = new Map<number, any>();
    for (const item of list) {
        if (!item || !item.itemId) continue;
        const prev = map.get(item.itemId);
        if (prev) {
            prev.amount += item.amount;
            prev.amountText = String(prev.amount);
        } else {
            map.set(item.itemId, { ...item });
        }
    }
    return Array.from(map.values());
}

function snapshotCosts(reply: any): any[] {
    return model.mapItemChanges(Array.isArray(reply?.costs) ? reply.costs : reply?.cost ? [reply.cost] : []);
}

/** RestockDish 回包未携带 costs 时，按菜品单份成本 × 实际增加的库存估算消耗。 */
function estimatedRestockCosts(dishId: number, added: number): any[] {
    const unitCost = model.num(model.dishInfo(dishId).cost);
    if (!Number.isFinite(unitCost) || unitCost <= 0 || !Number.isFinite(added) || added <= 0) return [];
    const amount = Math.floor(unitCost * added);
    if (amount <= 0) return [];
    return [{ itemId: 1034, name: model.itemName(1034), amount, amountText: String(amount), icon: model.itemIcon(1034) }];
}

function costText(costs: any[]): string {
    return costs.map(c => `${c.name} ×${Math.abs(c.amount)}`).join('、');
}

function logEvent(event: string, message: string): void {
    try {
        log('餐厅', message, { module: 'restaurant', event, result: 'ok' });
    } catch { /* 日志失败不影响操作结果 */ }
}

function packedUint32(ids: number[]): Buffer {
    const bytes: number[] = [];
    for (const id of ids) {
        let n = Number(id) >>> 0;
        while (n > 127) {
            bytes.push((n & 127) | 128);
            n >>>= 7;
        }
        bytes.push(n);
    }
    return Buffer.from(bytes);
}

function normalizeRemovedInstanceIds(raw: any): number[] {
    if (!Array.isArray(raw) || !raw.length) return [];
    if (raw.length > 80) throw error('RESTAURANT_INVALID_INPUT', '一次最多回收 80 件家具');
    return raw.map((value: any) => intValue(value, '家具实例', 1, 2147483647))
        .filter((v: number, i: number, arr: number[]) => arr.indexOf(v) === i);
}

function normalizePlacementUpdates(raw: any, requireInstance = false): any[] {
    if (!Array.isArray(raw) || !raw.length) throw error('RESTAURANT_INVALID_INPUT', '请先选择要摆放的家具');
    if (raw.length > 80) throw error('RESTAURANT_INVALID_INPUT', '一次最多保存 80 个家具位置');
    return raw.map((item: any) => {
        const posRaw = item?.placement || item?.pos || item?.position || {};
        const instanceId = item?.instanceId ?? item?.instance_id;
        const itemId = item?.itemId ?? item?.item_id ?? item?.furnitureCfgId ?? item?.furniture_cfg_id ?? item?.furnitureId ?? item?.furniture_id;
        const hasNewPlacement = posRaw.zone_id !== undefined || posRaw.zoneId !== undefined;
        const placement: any = {
            zone_id: intValue(hasNewPlacement ? (posRaw.zone_id ?? posRaw.zoneId) : (posRaw.category ?? 102), '区域', 1, 999),
            position_x: intValue(hasNewPlacement ? (posRaw.position_x ?? posRaw.positionX ?? posRaw.x ?? 8) : (posRaw.subcategory ?? posRaw.x ?? 8), 'X 坐标', 0, 99),
            position_y: intValue(hasNewPlacement ? (posRaw.position_y ?? posRaw.positionY ?? posRaw.y ?? 8) : (posRaw.x ?? posRaw.y ?? 8), 'Y 坐标', 0, 99),
            direction: intValue(hasNewPlacement ? (posRaw.direction ?? 1) : (posRaw.y ?? 1), '朝向', 0, 9),
        };
        const placed: any = { placement };
        if (instanceId !== undefined && instanceId !== null && instanceId !== '' && Number(instanceId) > 0) {
            placed.instance_id = intValue(instanceId, '家具实例', 1, 2147483647);
        } else if (requireInstance) {
            throw error('RESTAURANT_INVALID_INPUT', '移动家具缺少家具实例编号');
        } else {
            placed.item_id = intValue(itemId, '家具编号', 1);
        }
        const skinRaw = item?.skinId ?? item?.skin_id ?? item?.skin?.skin_id;
        if (skinRaw !== undefined && skinRaw !== null && skinRaw !== '' && Number(skinRaw) > 0) {
            placed.skin = { skin_id: intValue(skinRaw, '皮肤编号', 1) };
        }
        return placed;
    });
}

function optionalLayoutId(payload: any): number {
    const raw = payload?.layoutId ?? payload?.layout_id;
    if (raw === undefined || raw === null || raw === '') return 0;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function normalizeLayoutChange(payload: any): { change: any, added: number, updated: number, removed: number } {
    const addedRaw = payload.added ?? payload.placements ?? [];
    const updatedRaw = payload.updated ?? [];
    const removed = normalizeRemovedInstanceIds(payload.removedInstanceIds ?? payload.removed_instance_ids ?? payload.removed ?? []);
    const added = Array.isArray(addedRaw) && addedRaw.length ? normalizePlacementUpdates(addedRaw) : [];
    const updated = Array.isArray(updatedRaw) && updatedRaw.length ? normalizePlacementUpdates(updatedRaw, true) : [];
    if (!added.length && !updated.length && !removed.length) {
        throw error('RESTAURANT_INVALID_INPUT', '请先调整要保存的家具布局');
    }
    return { change: { added, updated, removed_instance_ids: packedUint32(removed) }, added: added.length, updated: updated.length, removed: removed.length };
}

async function operate(action: string, input: any = {}): Promise<any> {
    const payload = input && typeof input === 'object' ? input : {};
    if (!LABELS[action]) {
        throw error('RESTAURANT_UNKNOWN_ACTION', `不支持的餐厅操作：${action}（${Object.keys(LABELS).join('/')}）`);
    }
    return inScene(async () => {
        let notice = '';
        let costs: any[] = [];
        let rewards: any[] = [];
        let completed = 0;
        let event = '';
        let layoutPreview: any = null;
        let visit: any = null;
        let recipeHint: any = null;
        let trialResult: any = null;
        let previewResign: any = null;
        let previewDismissStaff: any = null;
        let trustCheck: any = null;
        let restockResult: any = null;
        let furniture: any = null;
        let scoreChange: any = null;

        switch (action) {
        case 'create': {
            const name = String(payload.name || '').trim();
            if (!name) throw error('RESTAURANT_INVALID_INPUT', '请填写餐厅名称');
            if (name.length > 20) throw error('RESTAURANT_INVALID_INPUT', '餐厅名称不能超过 20 个字');
            const cuisineId = intValue(payload.cuisineId ?? payload.cuisine_id, '菜系', 1, 99);
            const characterId = intValue(payload.avatar ?? payload.characterId ?? payload.character_id ?? 1, '餐厅形象', 1, 99);
            await rpc('create', { name, cuisine_id: cuisineId, character_id: characterId }, true);
            notice = `餐厅「${name}」开张成功`;
            event = 'restaurant_create';
            completed = 1;
            break;
        }
        case 'rename': {
            const name = String(payload.name ?? '').trim();
            if (!name) throw error('RESTAURANT_INVALID_INPUT', '请填写餐厅名称');
            if (name.length > 20) throw error('RESTAURANT_INVALID_INPUT', '餐厅名称不能超过 20 个字');
            const old = await rpc('get');
            const before = model.str(old?.restaurant?.profile?.name);
            const reply = await rpc('rename', { name }, true);
            const after = model.str(reply?.profile?.name) || name;
            notice = before && before !== after ? `餐厅已改名为「${after}」` : `餐厅名称已设为「${after}」`;
            event = 'restaurant_rename';
            completed = 1;
            break;
        }
        case 'previewResign': {
            const employmentId = intValue(payload.employmentId ?? payload.employment_id, '兼职编号', 1);
            const reply = await rpc('previewResignEmployment', { employment_id: employmentId }, true);
            previewResign = { employmentId: String(employmentId), lostWage: model.num(reply?.lost_wage) };
            notice = `提前辞职将损失 ${previewResign.lostWage} 工资`;
            completed = 1;
            break;
        }
        case 'resign': {
            const employmentId = intValue(payload.employmentId ?? payload.employment_id, '兼职编号', 1);
            const reply = await rpc('resignEmployment', { employment_id: employmentId }, true);
            rewards = reply?.wage ? model.mapItemChanges([reply.wage]) : [];
            notice = `已辞去兼职${rewards.length ? `，结算 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_resign';
            completed = 1;
            break;
        }
        case 'trustCheckStart': {
            const employmentId = intValue(payload.employmentId ?? payload.employment_id, '雇佣编号', 1);
            const option = intValue(payload.option ?? 1, '互动选项', 1, 9);
            const reply = await rpc('trustCheckStart', { employment_id: employmentId, option }, true);
            trustCheck = model.mapTrustCheck(reply?.trust_check);
            const senderLabel = option === 1 ? '认真工作' : option === 2 ? '划水摸鱼' : '';
            notice = trustCheck ? (senderLabel ? `已发起互动：${senderLabel}` : '已发起互动') : '互动已发起';
            event = 'restaurant_trust_check';
            completed = 1;
            break;
        }
        case 'trustCheckDecide': {
            const employmentId = intValue(payload.employmentId ?? payload.employment_id, '雇佣编号', 1);
            const checkId = intValue(payload.checkId ?? payload.check_id, '互动编号', 1);
            const option = intValue(payload.option ?? 1, '互动选项', 1, 9);
            const reply = await rpc('trustCheckDecide', { employment_id: employmentId, check_id: checkId, option }, true);
            trustCheck = model.mapTrustCheck(reply?.trust_check);
            const receiverLabel = option === 1 ? '信任该员工' : option === 2 ? '检查该员工' : '';
            notice = receiverLabel ? `已回应互动：${receiverLabel}` : '已回应互动';
            event = 'restaurant_trust_check';
            completed = 1;
            break;
        }
        case 'trustCheckMarkViewed': {
            const employmentId = intValue(payload.employmentId ?? payload.employment_id, '雇佣编号', 1);
            const checkId = intValue(payload.checkId ?? payload.check_id, '互动编号', 1);
            await rpc('trustCheckMarkViewed', { employment_id: employmentId, check_id: checkId }, true);
            notice = '已标记互动结果已读';
            completed = 1;
            break;
        }
        case 'claimWage': {
            const { AUTO_STAFF, employmentId } = require('./auto-staff');
            const policy = payload[AUTO_STAFF];
            const ids = Array.isArray(payload.employmentIds ?? payload.employment_ids)
                ? (payload.employmentIds ?? payload.employment_ids)
                : [payload.employmentId ?? payload.employment_id];
            const employmentIds = policy ? ids.map(employmentId) : ids.map((v: any) => intValue(v, '兼职编号', 1));
            if (!employmentIds.length) throw error('RESTAURANT_INVALID_INPUT', '请提供兼职编号');
            if (policy && (employmentIds.length !== 1 || !employmentIds[0] ||
                employmentId(require('../../utils/network').getUserState().gid) !== policy.gid))
                throw error('RESTAURANT_INVALID_INPUT', '兼职编号或账号已变化');
            const reply = await rpc('claimWage', { employment_ids: employmentIds }, true);
            rewards = reply?.wage ? model.mapItemChanges([reply.wage]) : [];
            if (policy && (reply?.employment_ids?.length !== 1 || employmentId(reply.employment_ids[0]) !== employmentIds[0] ||
                rewards.length !== 1 || rewards[0].itemId !== policy.reward.itemId || rewards[0].amount !== policy.reward.amount))
                throw Object.assign(error('RESTAURANT_WAGE_UNCONFIRMED', '兼职工资回执与记录不符，请核对'), { outcomeUnknown: true });
            notice = `已领取工资${rewards.length ? ` ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_claim_wage';
            completed = employmentIds.length;
            break;
        }
        case 'restock': {
            const raw = await rpc('get');
            const restaurant = raw?.restaurant;
            const slots = model.mapSlots(restaurant?.dish_slots);
            if (!slots.length) throw error('RESTAURANT_NO_SLOTS', '未读取到菜品槽位');
            const findRestockedSlot = (reply: any, targetSlotId: number, targetDishId: number, beforeStock: number, fallbackMax: number) => {
                const matched = (reply?.slots || []).find((row: any) =>
                    Number(row.slot_id) === targetSlotId && Number(row.dish_id) === targetDishId);
                if (!matched) return null;
                const afterStock = model.num(matched.remaining);
                const afterMaxStock = model.num(matched.capacity) || fallbackMax;
                const added = afterStock - beforeStock;
                return { afterStock, afterMaxStock, added };
            };
            const all = payload.all === true;
            if (all) {
                const targets = slots.filter(s => s.active && s.dishId > 0 && s.maxStock > 0 && s.stock < s.maxStock);
                if (!targets.length) throw error('RESTAURANT_NOTHING_TO_RESTOCK', '所有菜品库存已满，无需补货');
                // 官方 RestockDish(all=true) 在当前服务端会返回 1000020，一键补货改为逐槽位调用官方 RestockDish。
                let done = 0;
                const failures: string[] = [];
                for (const target of targets) {
                    const count = Math.max(1, target.maxStock - target.stock);
                    try {
                        const reply = await rpc('restock', {
                            slot: { slot_id: target.slotId, dish_id: target.dishId, count },
                        }, true);
                        const confirmed = findRestockedSlot(reply, target.slotId, target.dishId, target.stock, target.maxStock);
                        if (!confirmed || confirmed.added <= 0) {
                            failures.push(`${target.dishName || `槽位 ${target.slotId}`}：补货后库存未确认`);
                            continue;
                        }
                        const replyCosts = snapshotCosts(reply);
                        costs = mergeRewards([...costs, ...(replyCosts.length ? replyCosts : estimatedRestockCosts(target.dishId, confirmed.added))]);
                        done += 1;
                    } catch (cause: any) {
                        failures.push(`${target.dishName || `槽位 ${target.slotId}`}：${cause?.message || cause}`);
                    }
                }
                if (!done) throw error('RESTAURANT_RESTOCK_FAILED', failures[0] || '补货失败');
                completed = done;
                const freeAll = !costs.length && targets.every(t => model.num(model.dishInfo(t.dishId).cost) === 0);
                notice = `已一键补货 ${done} 个菜品槽位${costs.length ? `，消耗 ${costText(costs)}` : freeAll ? '，所选菜品成本为 0，无需消耗美食金币' : ''}${failures.length ? `；${failures.length} 个失败：${failures.join('；')}` : ''}`;
                event = 'restaurant_restock';
                break;
            }
            const slotId = intValue(payload.slotId ?? payload.slot_id, '槽位', 1, 99);
            const slot = slots.find(s => s.slotId === slotId);
            if (!slot) throw error('RESTAURANT_SLOT_NOT_FOUND', '菜品槽位不存在');
            if (payload.expectedDishId !== undefined && (slot.dishId !== payload.expectedDishId || slot.stockKnown === false))
                throw error('RESTAURANT_SLOT_CHANGED', '菜品或库存已变化，跳过本次补货');
            if (!slot.active || slot.dishId <= 0) throw error('RESTAURANT_SLOT_EMPTY', '该槽位尚未上架菜品');
            const remaining = slot.maxStock > 0 ? Math.max(0, slot.maxStock - slot.stock) : 0;
            if (remaining <= 0) throw error('RESTAURANT_STOCK_FULL', `${slot.dishName} 库存已满`);
            const requested = payload.count === undefined || payload.count === null || payload.count === ''
                ? remaining : intValue(payload.count, '补货数量', 1, remaining);
            const count = Math.min(requested, remaining);
            const reply = await rpc('restock', { slot: { slot_id: slot.slotId, dish_id: slot.dishId, count } }, true);
            const confirmed = findRestockedSlot(reply, slotId, slot.dishId, slot.stock, slot.maxStock);
            if (!confirmed || confirmed.added <= 0)
                throw Object.assign(error('RESTAURANT_STOCK_UNKNOWN', '补货后库存未确认，请核对'), { outcomeUnknown: true });
            costs = snapshotCosts(reply);
            if (!costs.length) costs = estimatedRestockCosts(slot.dishId, confirmed.added);
            completed = confirmed.added;
            restockResult = {
                slotId,
                dishId: slot.dishId,
                requested: count,
                added: confirmed.added,
                beforeStock: slot.stock,
                afterStock: confirmed.afterStock,
                maxStock: confirmed.afterMaxStock,
                full: confirmed.afterMaxStock > 0 && confirmed.afterStock >= confirmed.afterMaxStock,
            };
            const stockNote = confirmed.afterMaxStock > 0 ? `（当前 ${confirmed.afterStock}/${confirmed.afterMaxStock}）` : '';
            const partialNote = confirmed.added < count ? `（请求 ${count} 份）` : '';
            const freeDish = !costs.length && confirmed.added > 0 && model.num(model.dishInfo(slot.dishId).cost) === 0;
            notice = `已为 ${slot.dishName} 补货 ${confirmed.added} 份${partialNote}${stockNote}${costs.length ? `，消耗 ${costText(costs)}` : freeDish ? '，该菜品成本为 0，无需消耗美食金币' : ''}`;
            event = 'restaurant_restock';
            break;
        }
        case 'replaceDish': {
            const slotId = intValue(payload.slotId ?? payload.slot_id, '槽位', 1, 99);
            const dishId = intValue(payload.dishId ?? payload.dish_id, '菜品', 1);
            let previousSlot: any = null;
            if (payload.expectedDishId !== undefined) {
                const { AUTO_STOCK_SWAP, lowestPriceSlot } = require('./auto-dishes');
                const expected = payload[AUTO_STOCK_SWAP];
                const slots = model.mapSlots((await rpc('get'))?.restaurant?.dish_slots);
                const slot = slots.find((s: any) => s.slotId === slotId);
                if (!slot?.active || !slot.stockKnown || slot.dishId !== payload.expectedDishId ||
                    slot.stock !== (expected?.stock ?? 0) || slot.stock > slot.maxStock ||
                    (expected && (slot.maxStock !== expected.maxStock || slot.kind !== expected.kind)) ||
                    slots.some((s: any) => s.active && s.dishId === dishId) ||
                    lowestPriceSlot(slots, slot.kind)?.slotId !== slotId)
                    throw error('RESTAURANT_SLOT_CHANGED', '菜品或库存已变化，跳过本次换菜');
                previousSlot = slot;
            } else {
                try {
                    const slots = model.mapSlots((await rpc('get'))?.restaurant?.dish_slots);
                    previousSlot = slots.find((s: any) => s.slotId === slotId) || null;
                } catch { /* 流水估算失败不影响正常换菜 */ }
            }
            const replaced = await rpc('replaceDish', { slot_id: slotId, dish_id: dishId }, true);
            if (payload.expectedDishId !== undefined && (Number(replaced?.slot?.slot_id) !== slotId || Number(replaced?.slot?.dish_id) !== dishId))
                throw Object.assign(error('RESTAURANT_UNCONFIRMED', '上架后的菜品未确认，请核对'), { outcomeUnknown: true });
            const dish = model.dishInfo(dishId);
            let refund = 0;
            if (previousSlot && previousSlot.stock > 0 && previousSlot.dishId > 0) {
                const oldDish = model.dishInfo(previousSlot.dishId);
                const unitCost = model.num(oldDish.cost);
                if (unitCost > 0) refund = Math.floor(previousSlot.stock * unitCost);
            }
            if (refund > 0) {
                rewards = mergeRewards([{ itemId: 1034, name: model.itemName(1034), amount: refund, amountText: String(refund), icon: model.itemIcon(1034) }]);
            }
            notice = `槽位 ${slotId} 已上架 ${dish.name}${dish.level ? `（Lv.${dish.level}）` : ''}${refund > 0 ? `，返还美食金币 ×${refund}` : ''}`;
            event = 'restaurant_replaceDish';
            completed = 1;
            break;
        }
        case 'research': {
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id, '菜谱', 1);
            const reply = await rpc('research', { dish_id: recipeId }, true);
            costs = snapshotCosts(reply);
            const progress = model.mapRecipeProgress(reply?.recipe);
            if (progress?.recipeId !== recipeId || ![2, 4].includes(progress.status))
                throw Object.assign(error('RESTAURANT_UNCONFIRMED', '研发结果未确认，请核对菜谱状态'), { outcomeUnknown: true });
            const seconds = progress?.researchDurationMs ? Math.max(1, Math.ceil(progress.researchDurationMs / 1000)) : 0;
            const dish = model.dishInfo(recipeId);
            notice = `${dish.name}${dish.level ? `（Lv.${dish.level}）` : ''} 已开始研发${seconds ? `（约 ${seconds} 秒）` : ''}${costs.length ? `，消耗 ${costText(costs)}` : ''}`;
            event = 'restaurant_research';
            completed = 1;
            break;
        }
        case 'trial': {
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id ?? payload.dishId ?? payload.dish_id, '菜谱', 1);
            const rawIds = Array.isArray(payload.ingredientIds ?? payload.ingredient_ids) ? (payload.ingredientIds ?? payload.ingredient_ids) : String(payload.ingredientIds ?? payload.ingredient_ids ?? '').split(/[\s,，]+/).filter(Boolean);
            const ingredientIds = rawIds.map((id: any) => intValue(id, '食材 ID', 1, 2147483647));
            if (!ingredientIds.length) throw error('RESTAURANT_INVALID_INPUT', '请填写食材 ID');
            const reply = await rpc('trial', { dish_id: recipeId, ingredient_ids: ingredientIds }, true);
            const matched = !!reply.matched;
            const researchCost = reply.research_cost
                ? { id: model.num(reply.research_cost.id), count: model.num(reply.research_cost.count) }
                : null;
            trialResult = { recipeId, matched, slots: reply.slots || [], researchCost };
            const slotsText = (reply.slots || []).map((s: any) => `${model.itemName(model.num(s.ingredient_id))}${s.match ? '✓' : '✗'}`).join('、');
            notice = `${model.dishName(recipeId)} 试做${matched ? '成功，配方匹配' : '未匹配'}${slotsText ? `（${slotsText}）` : ''}`;
            rewards = reply.trial_progress ? [{ failCount: model.num(reply.trial_progress.fail_count), canReveal: !!reply.trial_progress.can_reveal }] as any : [];
            event = 'restaurant_trial';
            completed = 1;
            break;
        }
        case 'revealRecipe': {
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id ?? payload.dishId ?? payload.dish_id, '菜谱', 1);
            const reply = await rpc('revealRecipe', { dish_id: recipeId }, true);
            costs = snapshotCosts(reply);
            const ids = (reply?.ingredient_ids || []).map(model.num);
            if (!ids.length || ids.length > 4 || new Set(ids).size !== ids.length ||
                ids.some((id: number) => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647))
                throw Object.assign(error('RESTAURANT_UNCONFIRMED', '配方提示未确认，请核对菜谱和余额'), { outcomeUnknown: true });
            recipeHint = { recipeId, ingredientIds: ids };
            notice = `${model.dishName(recipeId)} 正确食材：${ids.map(model.itemName).join('、') || '无'}${costs.length ? `，消耗 ${costText(costs)}` : ''}`;
            event = 'restaurant_revealRecipe';
            completed = 1;
            break;
        }
        case 'hire': {
            const staffAuto = require('./auto-staff');
            const policy = payload[staffAuto.AUTO_STAFF];
            const source = intValue(payload.source ?? 1, '候选来源', 1, 3);
            const optionId = intValue(payload.optionId ?? payload.option_id ?? payload.tierId ?? payload.tier_id ?? 1, '雇佣档位', 1, 99);
            const role = intValue(payload.role ?? payload.job ?? 2, '职位', 1, 3);
            const rawCfgId = payload.staffCfgId ?? payload.staff_cfg_id ?? payload.cfgId ?? payload.cfg_id;
            const targetId = staffAuto.employmentId(payload.targetId ?? payload.target_id ?? payload.gid);
            const target: any = { source, tier_id: optionId, job: role };
            let staffCfgId = 0;
            if (source === 1) {
                staffCfgId = intValue(rawCfgId, '员工编号', 1);
                target.cfg_id = staffCfgId;
            } else {
                if (!targetId) throw error('RESTAURANT_INVALID_INPUT', '好友 GID 无效');
                target.target_id = targetId;
                const parsedCfg = Number(rawCfgId ?? 0);
                if (Number.isSafeInteger(parsedCfg) && parsedCfg > 0) {
                    staffCfgId = parsedCfg;
                    target.cfg_id = staffCfgId;
                }
            }
            if (policy) await staffAuto.verifyOffer(target, policy, rpc);
            else await staffAuto.verifyManualHire(target, rpc);
            const reply = await rpc('hire', { targets: [target] }, true);
            if (policy) staffAuto.confirmHire(target, reply, policy);
            else if (source === 1) {
                try { staffAuto.recordManualHire(target, reply); }
                catch { /* Recording an optional price reference must not invalidate a manual hire. */ }
            }
            costs = reply?.total_cost ? model.mapItemChanges([reply.total_cost]) : [];
            const results = Array.isArray(reply?.results) ? reply.results : [];
            if (!results.length) {
                throw error('RESTAURANT_HIRE_FAILED', '雇佣未确认：服务端未返回雇佣结果');
            }
            const result = results[0];
            const resultCode = model.num(result?.code);
            if (resultCode !== 0) {
                throw error('RESTAURANT_HIRE_FAILED', `雇佣失败（错误码 ${resultCode}）`);
            }
            const staff = result?.staff;
            if (!staff || (!staffAuto.employmentId(staff.staff_id) && !staffAuto.employmentId(staff.employment_id))) {
                throw error('RESTAURANT_HIRE_FAILED', '雇佣未确认：服务端未返回有效员工信息');
            }
            const name = model.str(staff?.profile?.name) || (staffCfgId > 0 ? `员工 ${staffCfgId}` : `好友 ${targetId}`);
            notice = `已雇佣 ${name}（${model.roleName(role)}）${costs.length ? `，消耗 ${costText(costs)}` : ''}`;
            event = 'restaurant_hire';
            completed = 1;
            break;
        }
        case 'changeStaffJob': {
            const staffAuto = require('./auto-staff');
            const policy = payload[staffAuto.AUTO_STAFF];
            const staffId = staffAuto.employmentId(payload.employmentId ?? payload.employment_id);
            if (!staffId) throw error('RESTAURANT_INVALID_INPUT', '员工雇佣编号无效');
            const job = intValue(payload.job ?? payload.role, '岗位', 1, 3);
            const before = await staffAuto.verifyStaffJobChange(staffId, job, policy, rpc);
            const reply = await rpc('changeStaffJob', { employment_id: staffId, job }, true);
            const updated = staffAuto.confirmStaffJobChange(staffId, job, reply);
            if (!policy) {
                try { staffAuto.clearSeatLocksOnManualDismiss(0); } catch { /* ignore */ }
            }
            const name = model.str(updated?.profile?.name) || model.str(before.staff?.profile?.name) || `员工 ${staffId}`;
            notice = `已将 ${name} 从${model.roleName(before.from)}调整为${model.roleName(job)}`;
            event = 'restaurant_change_staff_job';
            completed = 1;
            break;
        }
        case 'previewDismissStaff': {
            const staffAuto = require('./auto-staff');
            const staffId = staffAuto.employmentId(payload.employmentId ?? payload.employment_id);
            if (!staffId) throw error('RESTAURANT_INVALID_INPUT', '员工雇佣编号无效');
            const reply = await rpc('previewDismissStaff', { employment_id: staffId }, true);
            const refund = model.num(reply?.refund);
            previewDismissStaff = { employmentId: staffId, refund };
            notice = refund > 0 ? `提前解雇预计返还美食金币 ×${refund}` : '提前解雇预计无美食金币返还';
            return { status: 'confirmed', previewDismissStaff, notice, refreshRequired: false, completed: 1 };
        }
        case 'dismissStaff': {
            const staffAuto = require('./auto-staff');
            const policy = payload[staffAuto.AUTO_STAFF];
            const staffId = staffAuto.employmentId(payload.employmentId ?? payload.employment_id);
            if (!staffId) throw error('RESTAURANT_INVALID_INPUT', '员工雇佣编号无效');
            let staffName = '';
            if (policy) {
                const before = await staffAuto.verifyDismissStaff(staffId, policy, rpc);
                staffName = model.str(before?.staff?.profile?.name);
            }
            const reply = await rpc('dismissStaff', { employment_id: staffId }, true);
            if (policy) staffAuto.confirmDismissStaff(staffId, reply, policy);
            else {
                try { staffAuto.clearSeatLocksOnManualDismiss(Number(payload.role || 0)); }
                catch { /* 清理本地席位冷却失败不影响手动解雇结果 */ }
            }
            rewards = reply?.refund && model.num(reply.refund.id) > 0 && model.num(reply.refund.count) > 0
                ? model.mapItemChanges([reply.refund])
                : [];
            const displayName = staffName || String(payload.name || '').trim() || `#${staffId}`;
            notice = `已解雇员工 ${displayName}${rewards.length ? `，返还 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_dismiss_staff';
            completed = 1;
            break;
        }
        case 'rebalanceStaffJobs': {
            const staffAuto = require('./auto-staff');
            const policy = payload[staffAuto.AUTO_STAFF];
            if (policy && policy.gid !== staffAuto.employmentId(require('../../utils/network').getUserState().gid))
                throw error('RESTAURANT_INVALID_INPUT', '餐厅账号已变化');
            const rawRoles = payload.roles ?? policy?.roles ?? [1, 2, 3];
            const roles = [...new Set((Array.isArray(rawRoles) ? rawRoles : []).map(Number).filter((r: number) => [1, 2, 3].includes(r)))];
            if (!roles.length) throw error('RESTAURANT_INVALID_INPUT', '请至少选择一个岗位');

            const getReply = await rpc('get');
            const overview = await rpc('employOverview');
            const mapped = model.mapRestaurant(getReply?.restaurant);
            if (!getReply?.restaurant || !mapped.info.name) throw error('RESTAURANT_NOT_CREATED', '餐厅尚未创建');
            const employer = overview?.employer_state;
            if (!employer || !model.num(employer.max_staffs))
                throw error('RESTAURANT_EMPLOYEE_UNKNOWN', '员工岗位数据不可用');
            const snapshot = {
                exists: true,
                layout: mapped.layout,
                employees: mapped.employees,
                employ: {
                    capacity: model.num(employer?.max_staffs),
                    slots: (employer?.quotas || []).map((q: any) => ({
                        role: model.num(q.job),
                        roleName: model.roleName(q.job),
                        count: model.num(q.count),
                        max: model.num(q.max),
                        field3: model.num(q.max),
                    })),
                },
            };
            if (staffAuto.countStoves(snapshot) === null) {
                notice = '未读取到灶台布局，无法计算岗位配比';
                break;
            }
            const plans = staffAuto.planRoleRebalance(snapshot, roles);
            if (!plans.length) {
                notice = '当前员工岗位已符合灶台配比';
                break;
            }
            const details: string[] = [];
            const failures: string[] = [];
            for (const plan of plans) {
                try {
                    const reply = await rpc('changeStaffJob', { employment_id: plan.employmentId, job: plan.to }, true);
                    const updated = staffAuto.confirmStaffJobChange(plan.employmentId, plan.to, reply);
                    const name = model.str(updated?.profile?.name) || plan.name;
                    details.push(`已将 ${name} 从${model.roleName(plan.from)}调整为${model.roleName(plan.to)}`);
                    completed += 1;
                } catch (cause: any) {
                    const message = String(cause?.message || cause || '');
                    if (cause?.outcomeUnknown || cause?.name === 'GatewayError' || cause?.code === 'RESTAURANT_STOP'
                        || message.includes('stage=pending') || stopOnGatewayYield(cause)) throw cause;
                    failures.push(`${plan.name}：${message || '调整失败'}`);
                }
            }
            if (!completed) throw error('RESTAURANT_STAFF_REBALANCE_FAILED', failures[0] || '员工岗位调整失败');
            if (!policy) {
                try { staffAuto.clearSeatLocksOnManualDismiss(0); } catch { /* ignore */ }
            }
            notice = details.length === 1 ? details[0] : `已调整 ${completed} 名员工岗位：${details.join('；')}`;
            if (failures.length) notice += `；${failures.length} 项失败：${failures.join('；')}`;
            event = 'restaurant_rebalance_staff';
            break;
        }
        case 'cleanTrash': {
            const gidText = String(payload.gid ?? payload.ownerGid ?? payload.owner_gid ?? '').trim();
            if (gidText && !/^\d{1,20}$/.test(gidText)) throw error('RESTAURANT_INVALID_INPUT', '好友 GID 无效');
            let reply: any;
            if (gidText) {
                await rpc('enterFriend', { host_gid: gidText, global_scene_id: 3, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030] });
                try {
                    reply = await rpc('cleanTrash', { host_gid: gidText, trash_ids: Buffer.alloc(0) }, true);
                } finally {
                    try { await rpc('leaveFriend', { host_gid: gidText, global_scene_id: 3 }, true); } catch { /* 场景恢复失败不影响已完成的清理结果 */ }
                }
            } else {
                reply = await rpc('cleanTrash', { trash_ids: Buffer.alloc(0) }, true);
            }
            rewards = model.mapItemChanges(reply.rewards || []);
            completed = model.num(reply.cleaned_count);
            if (completed <= 0) throw error('RESTAURANT_NOT_CLEANED', '本次没有清理到垃圾');
            notice = `已清理餐厅垃圾 ${completed} 处${rewards.length ? `，获得 ${rewards.map(r => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_clean';
            break;
        }
        case 'cleanSocialItems': {
            const gidText = String(payload.gid ?? payload.hostGid ?? payload.ownerGid ?? payload.owner_gid ?? '').trim();
            if (gidText && !/^\d{1,20}$/.test(gidText)) throw error('RESTAURANT_INVALID_INPUT', '好友 GID 无效');
            let reply: any;
            if (gidText) {
                await rpc('enterFriend', { host_gid: gidText, global_scene_id: 3, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030] });
                try {
                    reply = await rpc('cleanSocialItems', { host_gid: gidText }, true);
                } finally {
                    try { await rpc('leaveFriend', { host_gid: gidText, global_scene_id: 3 }, true); } catch { /* 场景恢复失败不影响已完成的清理结果 */ }
                }
            } else {
                reply = await rpc('cleanSocialItems', {}, true);
            }
            rewards = model.mapItemChanges(reply?.rewards || []);
            completed = model.num(reply?.cleaned_count);
            if (completed <= 0) throw error('RESTAURANT_NOT_CLEANED', '本次没有清理到社交物品');
            notice = `已清理餐厅社交物品 ${completed} 件${rewards.length ? `，获得 ${rewards.map(r => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_clean';
            break;
        }
        case 'processOrders': {
            const placeId = intValue(payload.placeId ?? payload.place_id ?? payload.tableId ?? payload.table_id, '餐桌', 1);
            const clientOrderId = intValue(payload.clientOrderId ?? payload.client_order_id ?? payload.orderId ?? payload.order_id ?? placeId, '订单号', 0);
            const reply = await rpc('orders', { orders: [{ place_id: placeId, client_order_id: clientOrderId }], timestamp: Date.now() }, true);
            const accepted = reply.accepted_orders || [];
            completed = accepted.filter((o: any) => model.num(o.place_id) === placeId && model.num(o.client_order_id) === clientOrderId).length;
            if (!completed) throw error('RESTAURANT_ORDER_REJECTED', reply.rejected_orders?.length ? '订单被拒绝' : '未确认接单');
            costs = snapshotCosts(reply);
            rewards = mergeRewards(model.mapItemChanges(reply?.rewards || []));
            notice = `已处理订单 ${completed} 单`;
            event = 'restaurant_processOrders';
            break;
        }
        case 'markRecipeViewed': {
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id, '菜谱', 1);
            await rpc('recipeViewed', { dish_ids: [recipeId] }, true);
            return { status: 'confirmed', notice: '', snapshot: null, refreshRequired: false };
        }
        case 'markResearchableRedDot': {
            await rpc('researchableRedDot', {}, true);
            return { status: 'confirmed', notice: '', snapshot: null, refreshRequired: false };
        }
        case 'markResearchPopupViewed': {
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id, '菜谱', 1);
            await rpc('researchPopupViewed', { dish_id: recipeId }, true);
            return { status: 'confirmed', notice: '', snapshot: null, refreshRequired: false };
        }
        case 'claimTask': {
            const taskId = intValue(payload.taskId ?? payload.task_id ?? payload.id, '任务', 1);
            const reply = await rpc('claimTask', { id: taskId, do_shared: false }, true);
            rewards = mergeRewards(model.mapItemChanges([...(reply.items || []), ...(reply.compensated_items || [])]));
            notice = `已领取任务奖励${rewards.length ? `：${rewards.map(r => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_task_claim';
            completed = 1;
            break;
        }
        case 'dispatchStudy': {
            const gid = gidValue(payload.gid ?? payload.hostGid ?? payload.host_gid);
            const recipeId = intValue(payload.recipeId ?? payload.recipe_id ?? payload.dishId ?? payload.dish_id, '菜谱', 1);
            const request: any = { host_gid: gid, dish_id: recipeId };
            const hostType = Number(payload.hostType ?? payload.host_type ?? 0);
            const sceneHost: any = { host_gid: gid, global_scene_id: 3 };
            if (Number.isSafeInteger(hostType) && hostType > 0) {
                request.host_type = hostType;
                sceneHost.host_type = hostType;
            }
            // 服务端要求必须身处对方餐厅场景内才能发起偷师，否则返回「不在对方餐厅内，需先进入好友餐厅」。
            await rpc('enterFriend', { ...sceneHost, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030] });
            let reply: any;
            try {
                reply = await rpc('dispatchStudy', request, true);
            } finally {
                try { await rpc('leaveFriend', sceneHost, true); } catch { /* 场景恢复失败不影响已确认的派遣结果 */ }
            }
            const cost = reply.preview?.max_tuition ? model.mapItemChanges([reply.preview.max_tuition])[0] : null;
            if (cost) costs = [cost];
            const sec = model.num(reply.preview?.plan_study_sec);
            try { require('../restaurant-automation').notifyStudyDispatched?.(sec); } catch { /* 调度通知不影响已完成的手动派遣 */ }
            notice = `已开始偷师 ${model.dishName(recipeId)}${sec ? `（约 ${Math.ceil(sec / 60)} 分钟）` : ''}${cost ? `，预计消耗 ${cost.name} ×${cost.amount}` : ''}`;
            event = 'restaurant_study_dispatch';
            completed = 1;
            break;
        }
        case 'payStudyTuition':
        case 'recallStudy': {
            const value = payload.dispatchId ?? payload.dispatch_id;
            const dispatchId = String(value ?? '');
            if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
                !/^[1-9]\d{0,18}$/.test(dispatchId) || BigInt(dispatchId) > 9223372036854775807n)
                throw error('RESTAURANT_INVALID_INPUT', '偷师任务编号无效');

            const isTuitionDue = (cause: any): boolean => {
                const code = Number(cause?.code) || Number(String(cause?.message || cause || '').match(/code=(\d+)/)?.[1] || 0);
                return code === 1054111 || String(cause?.message || cause || '').includes('有待缴学费');
            };
            const settleByTuition = async (autoFallback: boolean) => {
                try {
                    const listReply = await rpc('studyDispatches');
                    const match = (listReply?.records || []).find((r: any) => String(r?.dispatch_id ?? '') === dispatchId);
                    const tuitionItem = match?.tuition;
                    if (tuitionItem && model.num(tuitionItem.id) === 1004 && model.num(tuitionItem.count) > 0 && payload.allowDiamond !== true) {
                        throw error('RESTAURANT_DIAMOND_PROTECTED', `结清偷师学费需消耗钻石 ×${model.num(tuitionItem.count)}，请确认后再结清`);
                    }
                } catch (cause: any) {
                    if (cause?.code === 'RESTAURANT_DIAMOND_PROTECTED') throw cause;
                    // 仅用于前置钻石保护；读取列表失败时不阻断非钻石结清
                }
                const payReply = await rpc('payStudyTuition', { dispatch_id: dispatchId }, true);
                const cost = payReply?.cost && model.num(payReply.cost.id) > 0 && model.num(payReply.cost.count) > 0
                    ? model.mapItemChanges([payReply.cost])[0] : null;
                if (cost) costs = [cost];
                const gain = payReply?.gain_result || {};
                const gained = model.num(gain.gained_proficiency);
                const total = model.num(gain.total_proficiency);
                try { require('./auto-social').clearStudyTuitionBlock?.(dispatchId); } catch { /* 清理阻塞缓存不影响已确认结果 */ }
                try { require('../restaurant-automation').notifyStudyRecalled?.(); } catch { /* 调度通知不影响已完成的手动结算 */ }
                notice = `${autoFallback ? '已自动结清待缴学费并结算' : '已结清偷师学费'} #${dispatchId}${cost ? `（消耗 ${cost.name} ×${cost.amount}）` : ''}${gained ? `，获得熟练度 +${gained}（当前 ${total}）` : ''}${gain.proficiency_full ? '，熟练度已满' : ''}`;
                event = 'restaurant_study_pay_tuition';
                completed = 1;
            };

            if (action === 'payStudyTuition') {
                await settleByTuition(false);
                break;
            }
            try {
                const reply = await rpc('recallStudy', { dispatch_id: dispatchId }, true, { expectedErrorCodes: [1054111] });
                const gain = reply.gain_result || {};
                const gained = model.num(gain.gained_proficiency);
                const total = model.num(gain.total_proficiency);
                try { require('./auto-social').clearStudyTuitionBlock?.(dispatchId); } catch { /* 清理阻塞缓存不影响已确认结果 */ }
                try { require('../restaurant-automation').notifyStudyRecalled?.(); } catch { /* 调度通知不影响已完成的手动召回 */ }
                notice = `已召回偷师任务 #${dispatchId}${gained ? `，获得熟练度 +${gained}（当前 ${total}）` : ''}${gain.proficiency_full ? '，熟练度已满' : ''}`;
                event = 'restaurant_study_recall';
                completed = 1;
            } catch (cause: any) {
                if (!isTuitionDue(cause)) throw cause;
                await settleByTuition(true);
            }
            break;
        }
        case 'visitFriend': {
            const gid = gidValue(payload.gid);
            let hostType = await resolveVisitHostType(payload, gid);
            const makeHost = (type: number) => ({
                host_gid: gid,
                global_scene_id: 3,
                ...(type > 0 ? { host_type: type } : {}),
            });
            let host = makeHost(hostType);
            try {
                await rpc('enterFriend', { ...host, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030, 1000020] });
            } catch (cause: any) {
                const code = errorCode(cause);
                if (code !== 1000020 && code !== 1054003) throw cause;
                if (hostType === 0) {
                    hostType = 1;
                    host = makeHost(hostType);
                    try {
                        await rpc('enterFriend', { ...host, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030, 1000020] });
                    } catch (retryCause: any) {
                        // 首次 1054003（餐厅未创建）且按机器人重试仍失败时保留原始错误；1000020 则给出友好提示。
                        if (code === 1054003) throw cause;
                        if (errorCode(retryCause) === 1000020) {
                            throw error('RESTAURANT_FRIEND_UNREACHABLE', '该好友或系统 NPC 暂不支持进入餐厅（code=1000020）');
                        }
                        throw retryCause;
                    }
                } else if (code === 1000020) {
                    throw error('RESTAURANT_FRIEND_UNREACHABLE', '该好友或系统 NPC 暂不支持进入餐厅（code=1000020）');
                } else {
                    throw cause;
                }
            }
            let viewReply: any = null;
            let candidateReply: any = null;
            let leaveError = '';
            try {
                viewReply = await rpc('visitorView', {
                    host_gid: gid,
                    ...(hostType > 0 ? { host_type: hostType } : {}),
                });
                try {
                    candidateReply = await rpc('studyCandidates', {
                        host_gid: gid,
                        ...(hostType > 0 ? { host_type: hostType } : {}),
                    });
                } catch { /* 好友可能未开放偷师或没有可偷菜谱 */ }
            } finally {
                try {
                    await rpc('leaveFriend', host, true);
                } catch (cause: any) {
                    leaveError = String(cause?.message || cause || '离开好友餐厅失败');
                }
            }
            visit = {
                gid,
                hostType,
                ...model.mapVisitor(viewReply?.restaurant),
                studyCandidates: model.mapStudyCandidates(candidateReply),
            };
            notice = leaveError ? `已读取好友餐厅，但离开好友场景失败：${leaveError}` : '已读取好友餐厅';
            return { status: 'confirmed', visit, notice, refreshRequired: false, completed: 1 };
        }
        case 'previewLayout': {
            const normalized = normalizeLayoutChange(payload);
            const layoutId = optionalLayoutId(payload);
            const req: any = { change: normalized.change };
            if (layoutId > 0) req.layout_id = layoutId;
            const reply = await rpc('previewLayout', req, true);
            layoutPreview = model.mapLayoutPreview(reply);
            return { status: 'confirmed', layoutPreview, notice: '已计算装修评分与消耗', refreshRequired: false };
        }
        case 'planAutoDecor': {
            const { planOptimalDecorLayout } = require('./auto-decor');
            const strategy = 'minCostThreshold';
            const onlyOwned = Boolean(payload.onlyOwned);
            const allowDiamond = payload.allowDiamond === true;
            const rawBudgetInput = payload.budget ?? payload.goldBudget ?? payload.maxBudget;
            const requestedBudget = rawBudgetInput === undefined || rawBudgetInput === null || rawBudgetInput === ''
                ? null
                : intValue(rawBudgetInput, '装修预算', 0);
            const rawTargetLevel = payload.targetLevelOverride ?? payload.targetLevel;
            const targetLevelOverride = rawTargetLevel === undefined || rawTargetLevel === null || rawTargetLevel === ''
                ? null
                : intValue(rawTargetLevel, '目标装修等级', 1, 999);
            const snapshot = await readSnapshot('decor');
            if (!snapshot?.exists) throw error('RESTAURANT_NOT_CREATED', '餐厅尚未创建');

            // 预算上限强制钳位到当前拥有餐厅金币（1034），防止前端或外部调用传入超额预算
            const bagItems = snapshot?.bag?.allItems || snapshot?.bag?.virtualItems;
            let ownedGold: number | null = null;
            if (Array.isArray(bagItems) && bagItems.length > 0) {
                const coinItem = bagItems.find((x: any) => Number(x?.itemId ?? x?.id) === 1034);
                ownedGold = coinItem ? Math.max(0, Math.floor(Number(coinItem.count ?? coinItem.realCount ?? 0))) : 0;
            }
            const budget = requestedBudget !== null && ownedGold !== null
                ? Math.min(requestedBudget, ownedGold)
                : requestedBudget;

            const excludedIds = new Set<number>(
                Array.isArray(payload.excludeItemIds)
                    ? payload.excludeItemIds.map((v: any) => Number(v)).filter((n: number) => Number.isSafeInteger(n) && n > 0)
                    : [],
            );
            let plan: any = null;
            let preview: any = null;
            let diamondExcluded = false;
            let excludeAllNewSkins = false;
            let maxExcludedDiamondSkinPrice = 0;
            let skinDiamondHits = 0;
            const layoutId = optionalLayoutId(payload) || Number(snapshot?.layout?.layoutId || 0);
            const MAX_DIAMOND_RETRY_ATTEMPTS = 25;

            for (let attempt = 0; attempt < MAX_DIAMOND_RETRY_ATTEMPTS; attempt++) {
                const forceOnlyOwned = onlyOwned || attempt === MAX_DIAMOND_RETRY_ATTEMPTS - 1;
                plan = planOptimalDecorLayout(snapshot, {
                    strategy,
                    onlyOwned: forceOnlyOwned,
                    budget,
                    allowDiamond,
                    targetLevelOverride,
                    excludeItemIds: Array.from(excludedIds),
                    excludeAllNewSkins,
                    maxExcludedDiamondSkinPrice: maxExcludedDiamondSkinPrice > 0 ? maxExcludedDiamondSkinPrice : null,
                });
                if (!plan.changedCount) {
                    preview = {
                        placements: [],
                        costs: [],
                        cost: null,
                        decorChange: {
                            oldScore: plan.currentScore,
                            newScore: plan.plannedScore,
                            oldDecorLevel: plan.currentLevel,
                            newDecorLevel: plan.plannedLevel,
                            beforeBuffs: [],
                            afterBuffs: [],
                        },
                        verifiedByServer: false,
                    };
                    break;
                }
                const normalized = normalizeLayoutChange(plan.layoutChange);
                const req: any = { change: normalized.change };
                if (layoutId > 0) req.layout_id = layoutId;
                const previewReply = await rpc('previewLayout', req, true);
                preview = { ...model.mapLayoutPreview(previewReply), verifiedByServer: true };
                const previewCosts = Array.isArray(preview?.costs) ? preview.costs : [];
                const diamondCost = previewCosts.reduce((sum: number, item: any) => (
                    Number(item?.itemId) === 1004 ? sum + Math.abs(Number(item?.amount || 0)) : sum
                ), 0);
                const coinCost = previewCosts.reduce((sum: number, item: any) => (
                    Number(item?.itemId) === 1034 ? sum + Math.abs(Number(item?.amount || 0)) : sum
                ), 0);
                if (diamondCost > 0 && !allowDiamond) {
                    diamondExcluded = true;
                    const purchasedList = Array.isArray(plan.purchasedItems) ? plan.purchasedItems : [];
                    const purchasedSkins = purchasedList.filter((item: any) => item?.kind === 'skin');
                    const purchasedFurniture = purchasedList.filter((item: any) => item?.kind !== 'skin');
                    let newlyExcludedCount = 0;

                    // 餐厅皮肤商店含大量未标币种的低价钻石皮肤（数值通常 20~500），而金币皮肤通常数千至数万；
                    // 连续两次命中涉钻皮肤时，按已命中的涉钻皮肤最高单价批量跳过低价钻石皮肤，
                    // 避免误杀金币皮肤，同时快速收敛到金币皮肤 + 金币摆件/地毯/墙饰方案。
                    if (purchasedSkins.length > 0) {
                        skinDiamondHits += 1;
                        const suspectSkins = coinCost > 0
                            ? purchasedSkins.filter((item: any) => Number(item?.unitPrice || 0) <= diamondCost)
                            : purchasedSkins;
                        const skinsToExclude = suspectSkins.length > 0 ? suspectSkins : purchasedSkins;
                        for (const item of skinsToExclude) {
                            const id = Number(item?.itemId || 0);
                            if (id > 0 && !excludedIds.has(id)) {
                                excludedIds.add(id);
                                newlyExcludedCount += 1;
                            }
                        }
                        if (skinDiamondHits >= 2) {
                            const maxHitPrice = Math.max(0, ...skinsToExclude.map((item: any) => Number(item?.unitPrice || 0)));
                            if (maxHitPrice > maxExcludedDiamondSkinPrice) {
                                maxExcludedDiamondSkinPrice = maxHitPrice;
                                newlyExcludedCount += 1;
                            }
                        }
                    } else if (purchasedFurniture.length > 0) {
                        // 纯家具方案涉钻时，若同时存在金币消耗，单价大于钻石总消耗的家具必然是金币项，不得误剔
                        const suspectFurniture = coinCost > 0
                            ? purchasedFurniture.filter((item: any) => Number(item?.unitPrice || 0) <= diamondCost)
                            : purchasedFurniture;
                        const furnitureToExclude = suspectFurniture.length > 0 ? suspectFurniture : purchasedFurniture;
                        for (const item of furnitureToExclude) {
                            const id = Number(item?.itemId || 0);
                            if (id > 0 && !excludedIds.has(id)) {
                                excludedIds.add(id);
                                newlyExcludedCount += 1;
                            }
                        }
                    }

                    if (newlyExcludedCount > 0 && attempt < MAX_DIAMOND_RETRY_ATTEMPTS - 1) {
                        continue;
                    }
                    if (!excludeAllNewSkins && !onlyOwned && attempt < MAX_DIAMOND_RETRY_ATTEMPTS - 1) {
                        excludeAllNewSkins = true;
                        continue;
                    }
                    if (!forceOnlyOwned) {
                        continue;
                    }
                }
                break;
            }

            if (plan && requestedBudget !== null && ownedGold !== null && requestedBudget > ownedGold) {
                const clampTip = `输入预算（${requestedBudget}）超过当前拥有餐厅金币，已自动调整为当前全部余额（${ownedGold}）`;
                plan.budget = ownedGold;
                plan.requestedBudget = requestedBudget;
                plan.ownedGold = ownedGold;
                plan.budgetClamped = true;
                if (!(plan.notes || []).some((n: string) => n.includes('已自动调整为当前全部余额'))) {
                    plan.notes = [clampTip, ...(plan.notes || [])];
                }
            }
            if (diamondExcluded && plan) {
                plan.notes = [
                    ...(plan.notes || []),
                    excludeAllNewSkins
                        ? '已自动跳过涉钻皮肤并排除涉钻家具，优先使用金币购入摆件/家具以确保零钻石消耗'
                        : maxExcludedDiamondSkinPrice > 0
                            ? `已自动批量排除单价 ≤ ${maxExcludedDiamondSkinPrice} 的涉钻皮肤并保留金币皮肤与金币摆件，确保零钻石消耗`
                            : '已自动排除需消耗钻石的家具/皮肤，确保零钻石消耗',
                ];
            }

            // 权威预览硬底线校验：严禁输出比当前评分更低的方案（afterTotal < beforeTotal 时回退保留当前布局）
            const serverOldScore = Number(preview?.decorChange?.oldScore ?? plan?.currentScore ?? 0);
            const serverNewScore = Number(preview?.decorChange?.newScore ?? plan?.plannedScore ?? 0);
            const serverOldLevel = Number(preview?.decorChange?.oldDecorLevel ?? plan?.currentLevel ?? 1);
            if (preview?.verifiedByServer && serverNewScore < serverOldScore) {
                const currentPlacements = Array.isArray(snapshot?.layout?.placements) ? snapshot.layout.placements : [];
                plan = {
                    ...plan,
                    plannedLevel: serverOldLevel,
                    plannedScore: serverOldScore,
                    estimatedCost: 0,
                    newFurnitureCount: 0,
                    ownedReusedCount: currentPlacements.length,
                    changedCount: 0,
                    purchasedItems: [],
                    layoutChange: {
                        ...(layoutId > 0 ? { layoutId } : {}),
                        added: [],
                        updated: [],
                        removedInstanceIds: [],
                    },
                    draftPlacements: currentPlacements,
                    notes: [
                        `官方预览检测到候选方案评分低于当前评分（${serverNewScore} < ${serverOldScore}），已自动保留当前布局（0 变动、评分不降）`,
                    ],
                    diagnostics: {
                        ...(plan.diagnostics || {}),
                        zeroPurchaseReason: `官方预览检测到候选方案评分低于当前评分（${serverNewScore} < ${serverOldScore}），已自动保留当前布局`,
                    },
                };
                preview = {
                    placements: [],
                    costs: [],
                    cost: null,
                    decorChange: {
                        oldScore: serverOldScore,
                        newScore: serverOldScore,
                        oldDecorLevel: serverOldLevel,
                        newDecorLevel: serverOldLevel,
                        beforeBuffs: preview?.decorChange?.beforeBuffs || [],
                        afterBuffs: preview?.decorChange?.beforeBuffs || [],
                    },
                    verifiedByServer: true,
                    revertedToCurrent: true,
                };
            }

            const finalPreviewOldScore = Number(preview?.decorChange?.oldScore ?? plan?.currentScore ?? 0);
            const finalPreviewNewScore = Number(preview?.decorChange?.newScore ?? plan?.plannedScore ?? 0);
            const finalPreviewOldLevel = Number(preview?.decorChange?.oldDecorLevel ?? plan?.currentLevel ?? 1);
            const finalPreviewNewLevel = Number(preview?.decorChange?.newDecorLevel ?? plan?.plannedLevel ?? finalPreviewOldLevel);
            const autoDecorPlan = {
                ...plan,
                ...(preview?.verifiedByServer ? {
                    currentLevel: finalPreviewOldLevel,
                    currentScore: finalPreviewOldScore,
                    plannedLevel: finalPreviewNewLevel,
                    plannedScore: finalPreviewNewScore,
                } : {}),
                allowDiamond,
                excludedDiamondIds: Array.from(excludedIds),
                serverPreview: preview,
            };
            const serverLevel = preview?.decorChange?.newDecorLevel ?? autoDecorPlan?.plannedLevel;
            const serverScore = preview?.decorChange?.newScore ?? autoDecorPlan?.plannedScore;
            const serverCosts = Array.isArray(preview?.costs) ? preview.costs : [];
            const planNotice = plan.changedCount === 0
                ? `当前布局已是本策略下的最高评分（Lv.${serverLevel} · ${serverScore} 分），已保留现有布局`
                : `已生成最优装修方案：Lv.${autoDecorPlan.currentLevel} → Lv.${serverLevel}（${serverScore} 分）${serverCosts.length ? `，预计消耗 ${costText(serverCosts)}` : '，0 花费'}`;
            return {
                status: 'confirmed',
                autoDecorPlan,
                layoutPreview: preview,
                notice: planNotice,
                refreshRequired: false,
            };
        }
        case 'saveLayout': {
            const normalized = normalizeLayoutChange(payload);
            const layoutId = optionalLayoutId(payload);
            const req: any = { change: normalized.change };
            if (layoutId > 0) req.layout_id = layoutId;
            // 官方 SaveLayout 要求服务端先存在与当前布局版本及本次变更一致的预览记录，
            // 未预览直接保存或预览过期/版本变更会报「缺少有效预览或版本不匹配，需重新预览后保存」。
            // 在同一场景会话内先执行一次 PreviewSaveLayout，再提交 SaveLayout。
            const previewReply = await rpc('previewLayout', req, true);
            layoutPreview = model.mapLayoutPreview(previewReply);
            const previewCosts = Array.isArray(layoutPreview?.costs) ? layoutPreview.costs : [];
            const diamondCost = previewCosts.reduce((sum: number, item: any) => (
                Number(item?.itemId) === 1004 ? sum + Math.abs(Number(item?.amount || 0)) : sum
            ), 0);
            if (diamondCost > 0 && payload.allowDiamond !== true) {
                throw error('RESTAURANT_DIAMOND_PROTECTED', `本次装修需消耗钻石 ×${diamondCost}，请先预览确认后再保存`);
            }
            if (Array.isArray(payload.expectedCosts)) {
                const expectedMap = new Map<number, number>();
                for (const item of payload.expectedCosts) {
                    const id = Number(item?.itemId ?? item?.id ?? 0);
                    const amount = Math.abs(Number(item?.amount ?? item?.count ?? 0));
                    if (id > 0) expectedMap.set(id, (expectedMap.get(id) || 0) + amount);
                }
                for (const item of previewCosts) {
                    const id = Number(item?.itemId || 0);
                    const actual = Math.abs(Number(item?.amount || 0));
                    const expected = expectedMap.get(id) || 0;
                    if (id > 0 && actual > expected) {
                        throw error('RESTAURANT_PRICE_CHANGED', `装修消耗已变化（${item.name} ×${actual}），请重新预览后保存`);
                    }
                }
            }
            const saveReq: any = { change: normalized.change };
            if (layoutId > 0) saveReq.layout_id = layoutId;
            const layoutName = String(payload.name ?? '').trim();
            if (layoutName) saveReq.name = layoutName;
            const reply = await rpc('saveLayout', saveReq, true);
            costs = model.mapItemChanges(reply?.costs || []);
            const moved = normalized.updated + normalized.added;
            notice = `装修已保存：${moved} 件家具${normalized.removed ? `，回收 ${normalized.removed} 件` : ''}${costs.length ? `，消耗 ${costText(costs)}` : ''}`;
            event = 'restaurant_layout_save';
            completed = moved + normalized.removed;
            break;
        }
        case 'upgradeFurniture': {
            const instanceId = intValue(payload.instanceId ?? payload.instance_id, '家具实例', 1, 2147483647);
            const reply = await rpc('upgradeFurniture', { instance_id: instanceId }, true);
            const rawFurn = reply?.furniture;
            const itemId = model.num(rawFurn?.item_id);
            const level = model.num(rawFurn?.level);
            const info = itemId > 0 ? model.furnitureInfo(itemId) : null;
            const buffs = Array.isArray(rawFurn?.buffs)
                ? rawFurn.buffs.map((b: any) => ({
                    cfgId: model.num(b?.cfg_id),
                    type: model.num(b?.type),
                    effectValue: model.num(b?.effect_value),
                }))
                : [];
            furniture = rawFurn ? {
                instanceId: model.num(rawFurn.instance_id) || instanceId,
                itemId,
                furnitureCfgId: itemId,
                level,
                name: info?.name || `设施 #${instanceId}`,
                furnitureType: info?.type || '',
                furnitureTypeCode: model.num(info?.typeCode),
                buffs,
            } : null;
            costs = snapshotCosts(reply);
            const beforeScore = reply?.score_change?.before;
            const afterScore = reply?.score_change?.after;
            if (beforeScore || afterScore) {
                scoreChange = {
                    beforeTotal: model.num(beforeScore?.total_score),
                    afterTotal: model.num(afterScore?.total_score),
                    beforeDecorLevel: model.num(beforeScore?.decor_level),
                    afterDecorLevel: model.num(afterScore?.decor_level),
                };
            }
            const furnLabel = furniture?.furnitureType || furniture?.name || '餐厅设施';
            const levelPart = level > 1 ? `：Lv.${level - 1} → Lv.${level}` : level > 0 ? `（Lv.${level}）` : '';
            notice = `升级${furnLabel} #${instanceId}${levelPart}${costs.length ? `，消耗 ${costText(costs)}` : ''}`;
            event = 'restaurant_upgrade_furniture';
            completed = 1;
            break;
        }
        case 'buyMallGoods': {
            const goodsId = intValue(payload.goodsId ?? payload.goods_id ?? payload.productId ?? payload.product_id ?? payload.id, '商品', 1);
            let buyNum = intValue(payload.count ?? payload.buyNum ?? payload.buy_num ?? 1, '购买数量', 1, 999);
            const requestedSlot = Number(payload.slotType ?? payload.slot_type ?? 0);
            const slots = Number.isSafeInteger(requestedSlot) && requestedSlot > 0 ? [requestedSlot] : [8, 9];
            let product: any = null;
            let productSlot = 0;
            for (const slotType of slots) {
                let reply: any;
                try {
                    reply = await rpc('mallList', { slot_type: slotType, is_manual_open: true, global_scene_id: 3 });
                } catch (cause) {
                    if (currentRound() && stopOnGatewayYield(cause)) throw cause;
                    continue;
                }
                const list = model.mapMallList(reply, slotType);
                const found = list.products.find((p: any) => p.productId === goodsId);
                if (found) {
                    product = found;
                    productSlot = slotType;
                    break;
                }
            }
            if (!product) throw error('RESTAURANT_MALL_PRODUCT_NOT_FOUND', '餐厅商城商品不存在或已下架');
            if (!product.canBuy) throw error('RESTAURANT_MALL_UNAVAILABLE', product.unavailableReason || '商品当前不可购买');
            if (payload.freeOnly && (!product.isFree || product.price?.count !== 0 || product.price.unitPrice !== 0 ||
                product.discountPrice !== 0 || product.adOnly || (product.share?.shareOnly && !product.share?.canReceive)))
                throw error('RESTAURANT_PRICE_CHANGED', '商品不再免费');
            if (payload.expectedPrice && (product.isFree || product.price?.itemId !== payload.expectedPrice.id ||
                product.price?.count !== payload.expectedPrice.count || product.adOnly || product.share?.shareOnly ||
                // 默认沿用上游的严格判定（单一奖励且份数为 1）；只有调用方显式声明 matchAnyAmount 时才放宽为
                // 「奖励里命中目标道具即可」，供自动购买多份装（如「10 份小份外卖」）使用，手动购买等既有路径不受影响。
                (payload.expectedPrice.matchAnyAmount
                    ? !(product.rewards || []).some((r: any) => Number(r?.itemId) === Number(payload.expectedPrice.item))
                    : product.rewards?.length !== 1 || product.rewards[0].itemId !== payload.expectedPrice.item ||
                      product.rewards[0].amount !== 1)))
                throw error('RESTAURANT_PRICE_CHANGED', '外卖价格或购买条件已变化');
            if (product.isFree) buyNum = 1;
            if (product.remaining !== null && buyNum > product.remaining) {
                throw error('RESTAURANT_MALL_LIMIT', `该商品剩余可购 ${product.remaining} 份`);
            }
            const reply = await rpc('mallBuy', { goods_id: goodsId, count: buyNum }, true);
            if (reply.success !== true) throw error('RESTAURANT_MALL_BUY_FAILED', '商城未确认购买成功，请刷新核对');
            rewards = model.mapItemChanges(reply.reward_items || product.rewards || []);
            if (!product.isFree && product.price?.itemId > 0) {
                costs = [{
                    itemId: product.price.itemId,
                    name: product.price.name,
                    amount: Number(product.price.count || 0) * buyNum,
                    amountText: String(Number(product.price.count || 0) * buyNum),
                    icon: product.price.icon,
                }];
            }
            notice = product.isFree
                ? `已领取 ${product.name} ×${buyNum}${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`
                : `已购买 ${product.name} ×${buyNum}${costs.length ? `，消耗 ${costText(costs)}` : ''}${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_mall_buy';
            completed = buyNum;
            void productSlot;
            break;
        }
        case 'claimOpeningTask':
        case 'claimOpeningTier':
        case 'claimOpeningAll': {
            const list = await rpc('activityList', { game_scene_id: 3 });
            const opening = model.mapOpeningActivity(list);
            if (!opening) throw error('RESTAURANT_ACTIVITY_NOT_FOUND', '未找到开业大吉活动');
            const targets = action === 'claimOpeningAll'
                ? [
                    ...opening.tasks.filter((t: any) => t.canClaim).map((t: any) => ({ kind: 'task', id: t.taskId })),
                    ...opening.tiers.filter((t: any) => t.canClaim).map((t: any) => ({ kind: 'tier', id: t.tierId })),
                ]
                : action === 'claimOpeningTask'
                    ? [{ kind: 'task', id: intValue(payload.taskId ?? payload.task_id, '任务', 1) }]
                    : [{ kind: 'tier', id: intValue(payload.tierId ?? payload.tier_id, '阶段奖励', 1) }];
            if (!targets.length) throw error('RESTAURANT_NOTHING_TO_CLAIM', '暂无可领取的开业大吉奖励');
            let claimed = 0;
            let lastError: any = null;
            for (const target of targets) {
                try {
                    const reply = target.kind === 'task'
                        ? await rpc('activityOperate', {
                            activity_id: opening.activityId,
                            operate_type: 82,
                            task_claim: { task_id: target.id },
                        }, true)
                        : await rpc('activityOperate', {
                            activity_id: opening.activityId,
                            operate_type: 83,
                            task_tier_claim: { tier_id: target.id },
                        }, true);
                    const awardRaw = target.kind === 'task' ? reply?.task_claim?.awards : reply?.task_tier_claim?.awards;
                    rewards.push(...model.mapItemChanges(awardRaw || []));
                    claimed += 1;
                } catch (err: any) {
                    if (err?.outcomeUnknown || (currentRound() && stopOnGatewayYield(err))) throw err;
                    lastError = err;
                    if (targets.length === 1) throw err;
                }
            }
            if (!claimed && lastError) throw lastError;
            rewards = mergeRewards(rewards);
            notice = `已领取开业大吉奖励 ${claimed} 项${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_activity_claim';
            completed = claimed;
            break;
        }
        case 'claimBattlePass': {
            const list = await rpc('activityList', { game_scene_id: 3 });
            const battlePass = model.mapBattlePassActivity(list);
            if (!battlePass) throw error('RESTAURANT_ACTIVITY_NOT_FOUND', '未找到爆单计划活动');
            const tierId = intValue(payload.tierId ?? payload.tier_id, '奖励等级', 1);
            const reply = await rpc('activityOperate', {
                activity_id: battlePass.activityId,
                operate_type: 76,
                growth_fund_claim: { tier_id: tierId },
            }, true);
            rewards = mergeRewards(model.mapItemChanges(reply?.growth_fund_claim?.awards || []));
            notice = `已领取爆单计划奖励 ${tierId} 档${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_battle_pass_claim';
            completed = 1;
            break;
        }
        case 'claimBattlePassAll': {
            const list = await rpc('activityList', { game_scene_id: 3 });
            const battlePass = model.mapBattlePassActivity(list);
            if (!battlePass) throw error('RESTAURANT_ACTIVITY_NOT_FOUND', '未找到爆单计划活动');
            const before = (battlePass.tiers || []).filter((t: any) => t.canClaim);
            if (!before.length) throw error('RESTAURANT_NOTHING_TO_CLAIM', '暂无可领取的爆单计划奖励');
            // 官方 operate_type=76 不带 growth_fund_claim 时一次领掉免费/进阶全部可领档；
            // GrowthFundClaimReq 只有 tier_id 没有 group_id，按 tier_id 逐档调用每次只能领一条轨道。
            let claimed = 0;
            let lastError: any = null;
            const countClaimed = (reply: any) => {
                const confirmed = reply?.growth_fund_claim?.claimed_tiers?.length
                    || reply?.growth_fund_claim?.claimed_tier_ids?.length
                    || reply?.growth_fund_claim?.awards?.length
                    || 0;
                rewards.push(...model.mapItemChanges(reply?.growth_fund_claim?.awards || []));
                return confirmed;
            };
            try {
                const reply = await rpc('activityOperate', {
                    activity_id: battlePass.activityId,
                    operate_type: 76,
                }, true);
                claimed += countClaimed(reply);
            } catch (err: any) {
                if (err?.outcomeUnknown || (currentRound() && stopOnGatewayYield(err))) throw err;
                lastError = err;
            }
            let remainingClaimable: any[] = before;
            if (claimed <= 0) {
                // 整组领取回包没有可确认奖励时，先回读活动状态。若服务端已清掉可领标记，
                // 不再对旧快照中的档位逐个重试，避免过期/锁定档位空领并耗尽本轮动作额度。
                try {
                    const fresh = model.mapBattlePassActivity(await rpc('activityList', { game_scene_id: 3 }));
                    remainingClaimable = fresh && fresh.activityId === battlePass.activityId
                        ? (fresh.tiers || []).filter((tier: any) => tier.canClaim)
                        : [];
                } catch (err: any) {
                    if (err?.outcomeUnknown || (currentRound() && stopOnGatewayYield(err))) throw err;
                    lastError = err;
                    remainingClaimable = [];
                }
                if (remainingClaimable.length) {
                    const timesByTier = new Map<number, number>();
                    for (const tier of remainingClaimable) {
                        // 免费/进阶两条轨道在合并后的档位里各算一次；服务端按 tier_id 逐条领取时
                        // 两轨都可领需要各发一次请求，不能按合并后的档位数只发一次。
                        const tracks = (tier.freeCanClaim ? 1 : 0) + (tier.paidCanClaim ? 1 : 0);
                        timesByTier.set(tier.tierId, Math.max(1, tracks));
                    }
                    const calls: number[] = [];
                    for (const [tierId, times] of timesByTier) {
                        for (let i = 0; i < times; i += 1) calls.push(tierId);
                    }
                    for (const tierId of calls) {
                        try {
                            const reply = await rpc('activityOperate', {
                                activity_id: battlePass.activityId,
                                operate_type: 76,
                                growth_fund_claim: { tier_id: tierId },
                            }, true);
                            const confirmed = countClaimed(reply);
                            if (confirmed) claimed += Math.max(1, confirmed);
                        } catch (err: any) {
                            if (err?.outcomeUnknown || (currentRound() && stopOnGatewayYield(err))) throw err;
                            lastError = err;
                        }
                    }
                }
            }
            // 判为可领却一档都没领到时，下一轮同样的档位仍会被判可领、再空领一遍；记下服务端原始标记以便核对可领判定。
            if (!claimed && remainingClaimable.length) {
                const groupUnlocked = new Map((battlePass.groups || []).map((g: any) => [g.groupId, g.unlocked]));
                logWarn('餐厅', `爆单计划 ${remainingClaimable.length} 档判为可领但领取回包没有奖励`, {
                    module: 'restaurant',
                    event: 'restaurant_battle_pass_empty_claim',
                    result: 'warn',
                    fundUnlocked: battlePass.unlocked,
                    tiers: remainingClaimable.map((t: any) => ({
                        tierId: t.tierId,
                        groupId: t.groupId,
                        state: t.state,
                        claimable: t.serverClaimable,
                        reached: t.serverReached,
                        freeClaimed: t.freeClaimed,
                        paidClaimed: t.paidClaimed,
                        groupUnlocked: groupUnlocked.has(t.groupId) ? groupUnlocked.get(t.groupId) : null,
                    })),
                });
            }
            if (!claimed && lastError) throw lastError;
            rewards = mergeRewards(rewards);
            notice = claimed
                ? `已领取爆单计划奖励 ${claimed} 档${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`
                : '暂无可领取的爆单计划奖励';
            event = 'restaurant_battle_pass_claim';
            completed = claimed;
            break;
        }
        case 'claimDailyReward': {
            const type = intValue(payload.type, '活跃度类型', 1, 99);
            const pointIds = (Array.isArray(payload.pointIds) ? payload.pointIds : [])
                .map((v: any) => intValue(v, '奖励档位', 1))
                .filter((v: number, i: number, arr: number[]) => arr.indexOf(v) === i);
            if (!pointIds.length) throw error('RESTAURANT_INVALID_INPUT', '请选择要领取的活跃度档位');
            const reply = await rpc('claimDailyReward', { type, point_ids: pointIds }, true);
            rewards = mergeRewards(model.mapItemChanges([...(reply?.items || []), ...(reply?.compensated_items || [])]));
            completed = pointIds.length;
            notice = `活跃度礼包已领取${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            event = 'restaurant_daily_reward_claim';
            break;
        }
        case 'useItem': {
            const itemId = intValue(payload.itemId, '道具 ID', 1);
            const count = intValue(payload.count ?? 1, '使用数量', 1, 9999);
            const target: any = {};
            const hostGid = payload.hostGid;
            const useConfigId = payload.useConfigId;
            if (hostGid !== undefined && hostGid !== null && String(hostGid).trim()) {
                if (!/^\d{1,20}$/.test(String(hostGid).trim())) throw error('RESTAURANT_INVALID_INPUT', '好友 GID 无效');
                target.host_gid = String(hostGid).trim();
            }
            if (useConfigId !== undefined && useConfigId !== null && String(useConfigId).trim())
                target.use_config_id = intValue(useConfigId, '使用配置', 1);
            const useInput: any = { item: { id: itemId, count } };
            const explicitUid = payload.uid ?? payload.itemUid;
            if (explicitUid !== undefined && explicitUid !== null && /^\d{1,20}$/.test(String(explicitUid).trim())) {
                useInput.item.uid = String(explicitUid).trim();
            } else {
                // 官方 ItemService.Use 需要携带背包条目 uid，否则报 1000020 请求参数错误
                // （餐厅外卖道具与农场放置类道具的抓包都带 uid）；餐厅垃圾等放置道具同理。
                // 背包读不到时仍按原样尝试使用，由服务端回包决定成败，不因补 uid 失败而拦截。
                // 只有调用方没带 uid（页面手工使用）时才走到这里；自动化直接传快照里的 uid。
                const bagReply = await rpc('bag', { global_scene_id: 3 }).catch(() => null);
                const uid = bagReply ? model.mapBag(bagReply, 3).allItems.find((x: any) => x.itemId === itemId)?.uid : '';
                if (uid) useInput.item.uid = uid;
            }
            if (Object.keys(target).length) useInput.target = target;
            let reply: any = null;
            if (itemId === 80041 || itemId === 80042 || itemId === 80043) {
                // 官方外卖道具在餐厅仓库内使用，Use 需要带餐厅宿主与背包条目 uid；兼容服务端不同校验组合。
                const { getUserState } = require('../../utils/network');
                const selfGid = String(getUserState()?.gid || '');
                const baseItem: any = { id: itemId, count };
                if (useInput.item.uid) baseItem.uid = useInput.item.uid;
                // 官方 config/ItemUseConfig：80041/80042/80043 的 use_config_id 为 27/28/29（scene=自己餐厅）。
                const useConfigId = itemId === 80041 ? 27 : itemId === 80042 ? 28 : 29;
                const realUid = baseItem.uid;
                const candidates = [
                    realUid ? { item: { id: itemId, uid: realUid, count }, target: { host_gid: selfGid, use_config_id: useConfigId } } : null,
                    realUid ? { item: { id: itemId, uid: realUid, count }, target: { use_config_id: useConfigId } } : null,
                    { item: { id: itemId, uid: itemId, count }, target: { host_gid: selfGid, use_config_id: useConfigId } },
                    { item: { id: itemId, count }, target: { host_gid: selfGid, use_config_id: useConfigId } },
                ].filter(Boolean) as any[];
                let lastError: any = null;
                for (const candidate of candidates) {
                    try {
                        reply = await rpc('useItem', candidate, true);
                        break;
                    } catch (cause: any) {
                        lastError = cause;
                        const msg = String(cause?.message || cause || '');
                        if (!msg.includes('1000020') && !msg.includes('1000019')) throw cause;
                    }
                }
                if (!reply) throw lastError;
            } else if (RESTAURANT_DECOR_USE_CONFIG[itemId]) {
                // 餐厅摆放类道具（大麦 / 满堂红 / 彩蝶迎宾）：官方 config/ItemUseConfig 的
                // use_config_id 分别是 602106 / 602206 / 602306（scene=自己或好友餐厅）。
                // 少了这个 id 服务端会返回 1020001「网络繁忙」，但实际是参数不匹配。
                const decorConfigId = RESTAURANT_DECOR_USE_CONFIG[itemId];
                const { getUserState } = require('../../utils/network');
                const selfGid = String(getUserState()?.gid || '');
                const targetHostGid = target.host_gid || selfGid;
                const isFriendHost = Boolean(target.host_gid && target.host_gid !== selfGid);
                // 摆花需要背包条目的 uid，否则报 1000020 请求参数错误。
                if (!useInput.item.uid) {
                    const bagReply = await rpc('bag', { global_scene_id: 3 });
                    const stack = [...(bagReply?.physical_items || []), ...(bagReply?.virtual_items || [])]
                        .find((x: any) => model.num(x.id ?? x.item_id) === itemId);
                    if (stack?.uid !== undefined && stack?.uid !== null && String(stack.uid).trim())
                        useInput.item.uid = String(stack.uid).trim();
                }
                const decorUid = useInput.item.uid;
                // 送花给好友时绝不能退回省略 host_gid 的请求，避免误摆到自家餐厅；并且需先进入对方餐厅再离场。
                const decorCandidates = isFriendHost
                    ? [
                        decorUid ? { item: { id: itemId, uid: decorUid, count }, target: { host_gid: targetHostGid, use_config_id: decorConfigId } } : null,
                        { item: { id: itemId, count }, target: { host_gid: targetHostGid, use_config_id: decorConfigId } },
                    ].filter(Boolean) as any[]
                    : [
                        decorUid ? { item: { id: itemId, uid: decorUid, count }, target: { host_gid: selfGid, use_config_id: decorConfigId } } : null,
                        decorUid ? { item: { id: itemId, uid: decorUid, count }, target: { use_config_id: decorConfigId } } : null,
                        { item: { id: itemId, count }, target: { host_gid: selfGid, use_config_id: decorConfigId } },
                        { item: { id: itemId, count }, target: { use_config_id: decorConfigId } },
                    ].filter(Boolean) as any[];
                const sendDecorUse = async () => {
                    let decorError: any = null;
                    for (const candidate of decorCandidates) {
                        try {
                            reply = await rpc('useItem', candidate, true);
                            break;
                        } catch (cause: any) {
                            decorError = cause;
                            const msg = String(cause?.message || cause || '');
                            // 只有「参数错误」这类可纠正的错误才继续换组合，其它错误直接抛。
                            if (!msg.includes('1000020') && !msg.includes('1020001')) throw cause;
                        }
                    }
                    if (!reply) throw decorError;
                };
                if (isFriendHost) {
                    const sceneHost = { host_gid: targetHostGid, global_scene_id: 3 };
                    await rpc('enterFriend', { ...sceneHost, reason: 2 }, true, { expectedErrorCodes: [1054003, 1005030] });
                    try {
                        await sendDecorUse();
                    } finally {
                        try { await rpc('leaveFriend', sceneHost, true); } catch { /* 场景恢复失败不影响已完成的送花结果 */ }
                    }
                } else {
                    await sendDecorUse();
                }
            } else {
                reply = await rpc('useItem', useInput, true);
            }
            const used = (reply?.used_items || []).reduce((sum: number, it: any) => sum + model.num(it?.count), 0);
            // 官方 UseReply.restaurant.social_items：摆放类道具成功后会带上刚摆上的社交物品。
            const placedSocialItems = (reply?.restaurant?.social_items || []) as any[];
            if (used < count
                && !(reply?.items || []).length
                && !(reply?.random_pack?.packs || []).length
                && !placedSocialItems.length) {
                throw error('RESTAURANT_ITEM_USE_UNCONFIRMED', '道具使用回包未确认消耗');
            }
            costs = [{ itemId, name: model.itemName(itemId), amount: -Math.max(used, count) }];
            rewards = mergeRewards(model.mapItemChanges(reply?.items || []));
            completed = Math.max(used, count);
            if (placedSocialItems.length) {
                const hostPrefix = target.host_gid ? `好友 ${target.host_gid} ` : '';
                notice = `已在${hostPrefix}餐厅摆放${model.itemName(itemId)} ×${placedSocialItems.length}`;
            } else {
                notice = `已使用${model.itemName(itemId)} ×${completed}${rewards.length ? `，获得 ${rewards.map((r: any) => `${r.name} ×${r.amount}`).join('、')}` : ''}`;
            }
            event = 'restaurant_use_item';
            break;
        }
        default:
            throw error('RESTAURANT_UNKNOWN_ACTION', `不支持的餐厅操作：${action}`);
        }

        if (completed > 0 && RESTAURANT_LEDGER_ACTIONS.has(action)) {
            try {
                const { recordRestaurantOperation } = require('../operation-ledger');
                const { applyRestaurantCurrencyDeltas, setRestaurantLedgerHint } = require('../currency-ledger');
                const label = LABELS[action] || action;
                const ledgerCosts = ledgerItemRows(costs);
                const ledgerRewards = ledgerItemRows(rewards);
                recordRestaurantOperation({ action, label, notice, completed, costs: ledgerCosts, rewards: ledgerRewards });
                const accountId = String(process.env.FARM_ACCOUNT_ID || '');
                const attribution = {
                    key: `restaurant.${action}`, label, summary: label,
                };
                applyRestaurantCurrencyDeltas(accountId, ledgerCosts, ledgerRewards, attribution);
                if (RESTAURANT_REWARD_ACTIONS.has(action)) setRestaurantLedgerHint(accountId, attribution);
            } catch { /* 旁路流水写入失败不能影响餐厅动作结果 */ }
        }

        let snapshot: any = null;
        // 自动化只消费动作回执。单步成功后不再逐次加载整套界面快照。
        if (!currentRound()) {
            try {
                snapshot = await readSnapshot(String(payload.view || 'overview'));
            } catch { /* 手动动作已确认，页面可另行刷新。 */ }
        }
        const refreshRequired = !snapshot;
        // 一键领取无可领奖励时不写 info 日志，避免通知驱动的轻量轮次刷屏。
        if (event && !(action === 'claimBattlePassAll' && completed === 0)) logEvent(event, notice);
        return {
            status: 'confirmed',
            snapshot,
            refreshRequired,
            notice,
            costs,
            rewards,
            completed,
            layoutPreview,
            recipeHint,
            trialResult,
            previewResign,
            previewDismissStaff,
            trustCheck,
            restockResult,
            furniture,
            scoreChange,
            visit,
        };
    });
}

module.exports = { operate, LABELS, normalizePlacementUpdates };
