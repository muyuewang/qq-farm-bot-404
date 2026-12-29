import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { currentRound, checkpoint } from './round';

const { readJsonFileStrict, writeJsonFileAtomic } = require('../json-db');
const { getDataDir } = require('../../config/runtime-paths');
const { getServerTimeSec, getSystemDateKey } = require('../../utils/utils');
const { dishInfo, num } = require('./model');

const names: Record<number, string> = { 1034: 'coin', 1036: 'voucher', 1004: 'diamond' };
type Ledger = {
    day: string;
    spent: Record<number, number>;
    units: Record<number, { value: number, at: number }>;
    pending?: { id: number, amount: number, action: string };
};
function book() {
    const account = process.env.FARM_ACCOUNT_ID;
    if (!account) throw new Error('缺少餐厅账号标识');
    const path = join(getDataDir(), 'restaurant-budget', createHash('sha256').update(account).digest('hex') + '.json');
    const day = getSystemDateKey(getServerTimeSec() * 1000);
    const data: Ledger = readJsonFileStrict(path, () => ({ day, spent: {}, units: {} }));
    if (!data || !data.units || !data.spent || !/^\d{4}-\d{2}-\d{2}$/.test(data.day)
        || Object.values(data.spent).some(n => !Number.isSafeInteger(n) || n < 0))
        throw new Error('餐厅消费记录损坏，暂停自动消费');
    // Never clear an unresolved debit across the daily rollover. The server may
    // have applied it even when the client lost the response, so unlock only
    // after an explicit reconciliation path is added.
    if (day > data.day) Object.assign(data, { day, spent: {} });
    if (day < data.day) throw new Error('餐厅消费记录日期异常');
    return { data, save: () => writeJsonFileAtomic(path, data) };
}

export function summary() {
    const { data } = book();
    return { day: data.day, spent: data.spent, pending: data.pending?.action || '' };
}

// 单槽补货单价必须同时得到菜谱、库存增量和实际扣费的支持。
export function observe(slot: any, count: number, costs: any[], confirmed: boolean) {
    if (!process.env.FARM_ACCOUNT_ID) return;
    const { data, save } = book();
    const dish = dishInfo(slot.dishId);
    const total = costs.reduce((n, item) => n + Math.abs(item.amount), 0);
    if (confirmed && dish.hasIcon && Number.isSafeInteger(dish.cost) && dish.cost >= 0
        && costs.every(c => c.itemId === 1034) && total === count * dish.cost)
        data.units[slot.dishId] = { value: dish.cost, at: getServerTimeSec() };
    else delete data.units[slot.dishId];
    save();
}

export function unitPrice(dishId: number): number | null {
    const unit = book().data.units[dishId];
    if (!unit || !Number.isSafeInteger(unit.value) || unit.value < 0 || unit.value !== dishInfo(dishId).cost
        || !Number.isFinite(unit.at) || Math.abs(getServerTimeSec() - unit.at) > 7 * 86400) return null;
    return unit.value;
}

async function available(id: number, data: Ledger) {
    const r = currentRound()!;
    const key = names[id];
    if (!key || data.pending) throw new Error(data.pending ? '上次扣费未确认，今日自动消费已暂停' : '不支持该自动消费币种');
    const remaining = r.auto['restaurant_' + key + '_daily'] - (data.spent[id] || 0);
    if (remaining <= 0) return 0;
    if (!r.balances.has(id)) {
        let balance: number;
        if (id === 1004) {
            const info = (await require('../pay').getRechargeInfo())?.recharge_infos?.[0];
            if (info?.balance == null) throw new Error('钻石余额未确认');
            balance = num(info.balance);
        } else {
            const item = r.snapshot?.bag?.allItems?.find((it: any) => it.itemId === id);
            if (!item || r.snapshot.bagError || r.snapshot.bag.bagType !== 3) throw new Error('餐厅余额未确认');
            balance = item.count;
        }
        if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('余额无效');
        r.balances.set(id, balance);
    }
    return Math.max(0, Math.min(remaining, r.balances.get(id)! - r.auto['restaurant_' + key + '_reserve'],
        id === 1034 ? r.auto.restaurant_coin_limit : Infinity));
}

export async function restockCount(slot: any, requested: number) {
    const unit = unitPrice(slot.dishId);
    if (unit === null) throw new Error(slot.dishName + ' 尚未核价，请先手动单槽补货');
    const count = unit ? Math.min(requested, Math.floor(await available(1034, book().data) / unit)) : requested;
    if (!(count > 0)) throw new Error('自动补货额度或余额不足');
    return { count, total: unit * count };
}

// 手动单项仍由用户即时确认。所有自动消费（含手动触发的一轮）先落盘预留，断线不重发。
export async function spend(action: string, id: number, amount: number, send: () => Promise<any>,
    confirmed: (reply: any) => boolean) {
    const r = currentRound();
    if (!r) return send();
    if (!names[id] || !Number.isSafeInteger(amount) || amount < 0) throw new Error('消费价格未确认');
    const { data, save } = book();
    if (data.pending) throw new Error('扣费待核对，今日暂停自动消费');
    if (amount && !(amount <= await available(id, data))) throw new Error(action + '超过预算或保留余额不足');
    checkpoint(true);
    const previous = data.spent[id] || 0;
    data.spent[id] = previous + amount;
    data.pending = { id, amount, action };
    save();
    let reply;
    try {
        reply = await send();
    } catch (cause: any) {
        if (cause.code === 'RESTAURANT_STOP') {
            data.spent[id] = previous;
            delete data.pending;
            save();
        }
        throw cause;
    }
    if (!confirmed(reply)) throw new Error(action + '结果与预计不符，今日暂停自动消费');
    if (amount) r.balances.set(id, r.balances.get(id)! - amount);
    delete data.pending;
    save();
    return reply;
}
