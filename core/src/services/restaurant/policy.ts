import { currentRound } from './round';
const model = require('./model');

export function validatePurchase(product: any, expected: any) {
    if (!product?.canBuy || product.adOnly || product.adId || product.isOwned || product.remaining === 0)
        throw new Error(product?.unavailableReason || '商品不可购买');
    if (!expected || typeof expected.free !== 'boolean' || expected.free !== product.isFree
        || expected.currency !== product.price.itemId || expected.unit !== product.price.count
        || expected.name !== product.name || ![8, 9].includes(product.slotType))
        throw new Error('商品或价格已变化，请刷新确认');
    if (product.isFree) {
        if (product.price.unitPrice !== 0 || product.discountPrice !== 0 || product.price.count !== 0
            || (product.share?.shareOnly && !product.share.canReceive)) throw new Error('未确认商品免费');
        return;
    }
    if (![1034, 1036, 1004].includes(expected.currency) || !Number.isSafeInteger(expected.unit) || expected.unit <= 0)
        throw new Error('商品币种或单价无法确认');
    const r = currentRound();
    if (r && !(expected.currency === 1036 && r.auto.restaurant_auto_buy_takeout_voucher && /小份外卖/.test(product.name))
        && !(expected.currency === 1004 && r.auto.restaurant_auto_buy_takeout_diamond && /[中大]份外卖/.test(product.name)))
        throw new Error('未授权此商品的自动购买');
}

export function matchesCost(items: any[], amount: number) {
    const costs = model.mapItemChanges(items || []);
    return costs.every((c: any) => c.itemId === 1034 && Number.isSafeInteger(c.amount))
        && costs.reduce((n: number, c: any) => n + Math.abs(c.amount), 0) === amount;
}

export function stockDelta(reply: any, slot: any) {
    const row = (reply?.slots || []).find((s: any) => model.num(s.slot_id) === slot.slotId && model.num(s.dish_id) === slot.dishId);
    const delta = model.num(row?.remaining) - slot.stock;
    return delta > 0 && delta <= slot.maxStock - slot.stock ? delta : 0;
}

export function hirePlan(snapshot: any) {
    const job = snapshot.employ;
    if (!job || !job.capacity || snapshot.employees.length >= job.capacity) return null;
    const plans = [];
    for (const c of snapshot.candidates) {
        if (!c.hireable || ![1, 2, 3].includes(c.type)) continue;
        const targetId = c.person?.uid && c.person.uid !== '0' ? Number(c.person.uid) : 0;
        if (c.type !== 1 && !(Number.isSafeInteger(targetId) && targetId > 0)) continue;
        for (const quota of job.slots) {
            if (!quota.role || (quota.max > 0 && quota.max <= quota.count) || c.workingJob && c.workingJob !== quota.role) continue;
            for (const opt of c.options) {
                if (opt.optionId <= 0 || opt.durationSec <= 0 || !Number.isSafeInteger(opt.wage) || opt.wage <= 0) continue;
                plans.push({ staffCfgId: c.staffCfgId, source: c.type, targetId, role: quota.role, optionId: opt.optionId,
                    wage: opt.wage, rate: opt.wage / opt.durationSec });
            }
        }
    }
    return plans.sort((a, b) => a.rate - b.rate || a.wage - b.wage || a.staffCfgId - b.staffCfgId)[0] || null;
}

export function wageIds(records: any[]): string[] {
    return records.filter(row => !row.claimedAt && /^[1-9]\d{0,18}$/.test(row.employmentId)
        && row.claimableRewards?.some((r: any) => r.amount > 0)).map(row => row.employmentId);
}
