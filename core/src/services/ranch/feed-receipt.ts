type FeedReceipt = { ok: true; used: bigint; remaining: string } | { ok: false; reason: string };

// 只核对此次写入的回执和同场景的即时回读。不能用后续巡查时的余额推断历史记录。
export function verifyFeedReceipt(plan: any, reply: any, before: any, after: any,
    balance: (bag: any, id: number) => { total: string }): FeedReceipt {
    const id = plan.bucketId;
    const total = BigInt(balance(before, id).total);
    const cap = BigInt(plan.costItems[0].count);
    const used = BigInt(reply.deduct_secs ?? 0);
    const expected = total - used;
    const reported = BigInt(reply.bucket_remain_secs ?? 0);
    const label = id === 7004 ? '有机罐头' : '普通罐头';
    const reject = (why: string): FeedReceipt => ({ ok: false,
        reason: `${label}${why}（原有 ${total} 秒，回报扣除 ${used} 秒，回报剩余 ${reported} 秒）` });
    if (used < 0n || used > cap || expected < 0n) return reject('扣量超出预留范围');
    if (used > 0n && reported === expected) return { ok: true, used, remaining: String(expected) };

    // 空背包或缺失桶不能当作余额为零。降级确认须同时匹配扣量、桶类型和目标。
    const items = [...(after?.physical_items ?? []), ...(after?.virtual_items ?? [])].filter(row => Number(row.id) === id);
    if (!items.length || items.some(row => row.count == null || !/^\d+$/.test(String(row.count))))
        return reject('缺少可核对的桶余量');
    const live = BigInt(balance(after, id).total);
    if (live !== expected) return reject(`回读余量 ${live} 秒与扣量不符`);
    const results = reply.op_results;
    if (!Array.isArray(results)) return reject('缺少动物回执');
    if (!used) {
        if (results.length || reported !== total) return reject('扣量未确认');
    } else {
        const targets = new Set(plan.payload.targets.map((row: any) => `${row.ranch_inst_id}:${row.animal_inst_id}`));
        if (!results.length || results.some(row => row.kind !== 1 || !targets.delete(`${row.facility_inst_id}:${row.target_id}`)))
            return reject('喂养目标未确认');
    }
    return { ok: true, used, remaining: String(live) };
}
