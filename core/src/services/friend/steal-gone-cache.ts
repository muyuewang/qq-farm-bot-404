/**
 * 好友偷菜「已被摘走」短冷却 —— 记住刚刚被服务端判定 `1001040` 的 (好友, 地块)，
 * 冷却期内不再向网关发送注定失败的 Harvest。
 *
 * 为什么需要它：土地列表里 `plant.stealable` 由好友农场的快照算出，摘取时还要过服务端校验。
 * 当果实被好友本人收走、或被别人先摘到保底，快照仍是 `stealable = true`，于是每轮巡查都会
 * 重发一次 Harvest，12~15 秒一轮、一天能攒出几千次 `1001040`。这里只做进程内短冷却，
 * 属于「省请求」的优化，不是业务状态，所以不落盘、重启即清空。
 *
 * 失效条件有两条，任一满足即重新尝试：
 * 1. 冷却到期（默认 10 分钟）；
 * 2. 地块上的作物变了（`plantId` 不同）—— 说明这块地已经换季/重种，旧的失败结论不再适用。
 */

const DEFAULT_TTL_MS: number = 10 * 60 * 1000;
// 上限只防内存无界增长：好友多、地块多时条目数不会太大，触顶时先清过期再淘汰最早写入的。
const MAX_ENTRIES: number = 4000;

interface GoneEntry {
    /** 冷却截止时刻（epoch 毫秒）。 */
    untilMs: number;
    /** 判定失败时的作物 ID；换作物即视为结论失效。0 表示当时没拿到作物 ID，只按时间失效。 */
    plantId: number;
}

const entries: Map<string, GoneEntry> = new Map();

function normalizeId(value: any): number {
    const num: number = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

function keyOf(gid: number, landId: number): string {
    return `${gid}:${landId}`;
}

function prune(nowMs: number): void {
    for (const [key, entry] of entries) {
        if (entry.untilMs <= nowMs) entries.delete(key);
    }
    // 清完过期还超限：Map 保持插入顺序，从头删即淘汰最早写入的。
    if (entries.size > MAX_ENTRIES) {
        const overflow: number = entries.size - MAX_ENTRIES;
        let removed: number = 0;
        for (const key of entries.keys()) {
            if (removed >= overflow) break;
            entries.delete(key);
            removed++;
        }
    }
}

/**
 * 该 (好友, 地块) 是否处于「已被摘走」的冷却期。
 * `plantId` 与原记录不同（>0 且两边都有值）时不冷却：地块已换作物，值得再试一次。
 */
export function isStealLandCooling(gid: any, landId: any, plantId: any = 0, nowMs: number = Date.now()): boolean {
    const gidNum: number = normalizeId(gid);
    const landNum: number = normalizeId(landId);
    if (gidNum <= 0 || landNum <= 0) return false;
    const entry: GoneEntry | undefined = entries.get(keyOf(gidNum, landNum));
    if (!entry) return false;
    if (entry.untilMs <= nowMs) {
        entries.delete(keyOf(gidNum, landNum));
        return false;
    }
    const plantNum: number = normalizeId(plantId);
    if (entry.plantId > 0 && plantNum > 0 && entry.plantId !== plantNum) return false;
    return true;
}

/** 记录一次 `1001040`：冷却期内不再对这块地发 Harvest。 */
export function markStealLandGone(gid: any, landId: any, plantId: any = 0, ttlMs: number = DEFAULT_TTL_MS): void {
    const gidNum: number = normalizeId(gid);
    const landNum: number = normalizeId(landId);
    if (gidNum <= 0 || landNum <= 0) return;
    const ttl: number = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Math.trunc(Number(ttlMs)) : DEFAULT_TTL_MS;
    const nowMs: number = Date.now();
    entries.set(keyOf(gidNum, landNum), {
        untilMs: nowMs + ttl,
        plantId: normalizeId(plantId),
    });
    if (entries.size > MAX_ENTRIES) prune(nowMs);
}

/** 从候选地块里剔除冷却中的地块，保留原有顺序。 */
export function filterCoolingStealLands(gid: any, landIds: number[], plantIdByLand: Map<number, number> | null = null): number[] {
    const list: number[] = Array.isArray(landIds) ? landIds : [];
    if (list.length === 0) return [];
    const nowMs: number = Date.now();
    return list.filter((landId: number) => {
        const plantId: number = plantIdByLand ? Number(plantIdByLand.get(landId) || 0) : 0;
        return !isStealLandCooling(gid, landId, plantId, nowMs);
    });
}

/** 仅供停机与测试使用。 */
export function resetStealGoneCache(): void {
    entries.clear();
}

/** 仅供测试与观测使用。 */
export function getStealGoneCacheSize(): number {
    return entries.size;
}
