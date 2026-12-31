const { dishes } = require('./catalog');

type Strategy = 'level' | 'exp' | 'profit';
interface PlanItem {
    slotId: number;
    name: string;
    reason: string;
    count: number;
    cost: number;
}
interface Decision extends PlanItem {
    currentId: number;
    stock: number;
    maxStock: number;
    kind: number;
    replacement?: number;
}

export const AUTO_STOCK_SWAP = Symbol('restaurant.autoStockSwap');
const immediateReplace = (auto: any) => auto.restaurant_inventory_first === false && auto.restaurant_allow_stock_loss === true;
const metrics = { level: '等级', exp: '经验', profit: '利润' };
const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => valid(n) && n > 0;
const kindType = (kind: number) => kind === 1 ? 'main' : kind === 2 ? 'side' : '';

// ReplaceDish 每类只能换售价最低的槽，同价取经验最低，再按槽位编号。不能跳过未知菜品推断次低槽。
export function lowestPriceSlot(slots: any[], kind: number): any | undefined {
    const active = slots.filter(s => s.active && s.kind === kind);
    for (const s of active) {
        const dish = dishes[s.dishId];
        if (!positive(s.slotId) || (s.dishId !== 0 &&
            (dish?.type !== kindType(kind) || !positive(dish.price) || !valid(dish.exp)))) return;
    }
    return active.sort((a, b) => (dishes[a.dishId]?.price ?? 0) - (dishes[b.dishId]?.price ?? 0)
        || (dishes[a.dishId]?.exp ?? 0) - (dishes[b.dishId]?.exp ?? 0) || a.slotId - b.slotId)[0];
}

function replacement(snapshot: any, auto: any, slot: any, coins: number) {
    const current = dishes[slot.dishId];
    const occupied = new Set(snapshot.slots.filter((s: any) => s.active).map((s: any) => s.dishId));
    const candidates: number[] = (snapshot.recipes || []).filter((r: any) => {
        const dish = dishes[r.recipeId];
        return r.mastered === true && positive(r.recipeId) && !occupied.has(r.recipeId) &&
            dish?.type === kindType(slot.kind) && positive(dish.level) && dish.level <= snapshot.info?.level &&
            valid(dish.cost) && (!auto.restaurant_auto_restock || dish.cost <= coins);
    }).map((r: any) => r.recipeId);

    let metric = auto.restaurant_dish_strategy ?? 'level';
    if (metric === 'preferred') {
        const id = slot.kind === 1 ? auto.restaurant_main_dish : auto.restaurant_side_dish;
        if (!positive(id) || occupied.has(id)) return;
        if (candidates.includes(id)) return { id, reason: '指定菜品' };
        metric = auto.restaurant_fallback_strategy;
    }
    if (!Object.hasOwn(metrics, metric)) return;
    const score = (id: number) => dishes[id][metric as Strategy];
    const id = candidates.filter(id => valid(score(id))).sort((a, b) => score(b) - score(a) || a - b)[0];
    if (!id || (current && (!valid(current[metric]) || current[metric] >= score(id)))) return;
    return { id, reason: metrics[metric as Strategy] + '优先' };
}

async function planKitchen(snapshot: any, auto: any, guard: any) {
    const items: Decision[] = [];
    const slots = snapshot?.slots || [];
    const select = auto.restaurant_auto_select_dish === true;
    const restock = auto.restaurant_auto_restock === true;
    if (!select && !restock) return items;
    const funds = restock ? await guard.availableCoins() : 0;
    let coins = valid(funds) ? funds : 0;
    const perAction = auto.restaurant_coin_limit ?? 0;
    const threshold = auto.restaurant_restock_threshold ?? 100;
    const cap = auto.restaurant_restock_count ?? 0;
    const targets = select ? [lowestPriceSlot(slots, 1), lowestPriceSlot(slots, 2)] : [];
    for (const s of slots) {
        if (!s.active || !positive(s.slotId)) continue;
        const current = dishes[s.dishId];
        const slotBudget = positive(perAction) ? Math.min(coins, perAction) : coins;
        const row: Decision = {
            slotId: s.slotId, currentId: s.dishId, name: current?.name || s.dishName || '空槽',
            reason: '', count: 0, cost: 0, stock: s.stock, maxStock: s.maxStock, kind: s.kind,
        };
        items.push(row);
        if (guard.isSlotPending(s.slotId)) {
            row.reason = '槽位操作待核对，暂停换菜和补货';
            continue;
        }
        if (s.stockKnown === false || !positive(s.maxStock) || !valid(s.stock) || s.stock > s.maxStock ||
            !valid(s.dishId) || (!s.dishId && s.stock > 0)) {
            row.reason = '库存数据异常';
            continue;
        }
        if (targets.includes(s)) {
            const best = replacement(snapshot, auto, s, slotBudget);
            if (best) {
                const refused = s.stock > 0 && guard.mustSellOut(s.slotId, s.dishId);
                if (s.stock && (refused || !immediateReplace(auto))) {
                    row.reason = `${refused ? '换菜被拒绝' : best.reason}，暂停补货，售完后换为${dishes[best.id].name}`;
                } else {
                    row.reason = `${best.reason}，上架${dishes[best.id].name}${s.stock ? `，返还旧菜 ${s.stock} 份金币` : ''}`;
                    row.replacement = best.id;
                }
                continue;
            }
            if (restock && current && replacement(snapshot, auto, s, Infinity)) {
                row.reason = '新菜补货预算不足，暂停旧菜补货';
                continue;
            }
        }
        if (!restock) row.reason = '未启用补货';
        else if (!s.dishId) row.reason = '暂无可上架菜品';
        else if (s.stock === s.maxStock) row.reason = '库存已满';
        else if (!valid(threshold) || threshold > 100 || !valid(cap)) row.reason = '补货设置无效';
        else if (BigInt(s.stock) * 100n > BigInt(s.maxStock) * BigInt(threshold)) row.reason = '库存高于阈值';
        else if (!kindType(s.kind) || current?.type !== kindType(s.kind) || !valid(current.cost)) row.reason = '未确认菜品成本';
        else {
            const missing = s.maxStock - s.stock;
            const wanted = Math.min(missing, cap || missing);
            const coinsBeforeSlot = coins;
            row.count = current.cost ? Math.min(wanted, Number(BigInt(slotBudget) / BigInt(current.cost))) : wanted;
            row.cost = row.count * current.cost;
            coins -= row.cost;
            row.reason = !row.count
                ? (positive(perAction) && current.cost > perAction && coinsBeforeSlot >= current.cost ? '单次美食金币上限不足' : '美食金币不足')
                : row.count < wanted
                    ? (positive(perAction) && perAction < coinsBeforeSlot ? '按单次上限补货' : '按预算补货')
                    : wanted < missing ? '按上限补货' : '补满库存';
        }
    }
    return items;
}

export async function previewKitchen(snapshot: any, auto: any, guard: any) {
    const plan = await planKitchen(snapshot, auto, guard);
    const items: PlanItem[] = plan.map(({ slotId, name, reason, count, cost }) => ({ slotId, name, reason, count, cost }));
    return {
        items, estimatedCost: items.reduce((sum, item) => sum + item.cost, 0),
        notes: ['仅估算本轮补货费用。换菜后按下轮实际库存补货。',
            immediateReplace(auto) ? '已开启直接换菜，旧菜剩余库存会按美食金币全额返还，没有损失。' : '不覆盖未售完库存。'],
    };
}

export async function runKitchen(snapshot: any, auto: any, guard: any) {
    const { operateRestaurant } = require('./index');
    const detail: string[] = [];
    let changed = false;
    for (const row of await planKitchen(snapshot, auto, guard)) {
        const { slotId, currentId, replacement, count, cost, stock, maxStock, kind } = row;
        if (!replacement && !count) continue;
        const key = replacement ? `replaceDish:${slotId}:${currentId}:${replacement}` : `restock:${slotId}:${currentId}`;
        const label = `槽位${slotId} ${row.name}：${row.reason}`;
        const input = { slotId, expectedDishId: currentId, view: 'recipes' };
        const swap = replacement ? { slotId, currentId, stock } : undefined;
        const result = await guard.perform({ key, label, amount: cost, currency: 1034, swap }, async () => replacement
            ? operateRestaurant('replaceDish', { ...input, dishId: replacement,
                [AUTO_STOCK_SWAP]: stock && immediateReplace(auto) ? { stock, maxStock, kind } : undefined })
            : operateRestaurant('restock', { ...input, count }));
        if (!result) continue;
        changed = true;
        if (replacement) {
            detail.push(label);
            continue;
        }
        const restock = result?.restockResult;
        const added = Number.isSafeInteger(restock?.added) && restock.added > 0 ? restock.added : count;
        const afterStock = Number.isSafeInteger(restock?.afterStock) ? restock.afterStock : stock + added;
        const afterMaxStock = Number.isSafeInteger(restock?.maxStock) && restock.maxStock > 0 ? restock.maxStock : maxStock;
        const stockText = afterMaxStock > 0 ? `（${afterStock}/${afterMaxStock}）` : '';
        const partialReason = afterMaxStock > 0 && afterStock < afterMaxStock
            ? (added < count
                ? `，实补 ${added}/${count} 份`
                : row.reason && row.reason !== '补满库存'
                    ? `，未满：${row.reason}`
                    : '，未补满')
            : '';
        detail.push(`${row.name} 补货 ${added} 份${stockText}${partialReason}`);
    }
    return { changed, detail: detail.join('；') || '当前无可执行的换菜或补货' };
}
