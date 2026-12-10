export {};

/**
 * 好友巡查里的「放黄金虫」策略。
 *
 * 黄金虫（301101）和普通虫（PutInsects）不是一套协议：普通虫由地块状态判定后直接下发
 * `PutInsectsRequest`，黄金虫是背包里的地块级互动道具，要走 `UseRequest` + 目标地块。
 * 因此它不能混进 `putInsects` 的批量里，只能在已经进入好友农场之后单独提交。
 *
 * 三个约束：
 * - `friend_bad` 主开关关掉时不放，本模块不引入新的放虫入口；
 * - 背包保留 `goldenBugKeepCount` 个不动，避免把道具一次放光；
 * - 单轮最多 `goldenBugRoundLimit` 块地，避免一轮巡查把好友整片农场铺满。
 */

const { getBag, getBagItems } = require('../warehouse');
const { toNum } = require('../../utils/utils');
const interactionItems = require('../friend-interaction-items');

/** 黄金虫道具 ID。抓包与 ItemInfo 一致：301101。 */
const GOLDEN_BUG_ITEM_ID = 301101;

/**
 * 背包库存缓存时长。
 *
 * 好友巡查 12~15 秒一轮，如果每个好友都读一次背包，一轮就是几十次 `GetBag`——
 * 这正是之前 `GetActiveNPC` 打爆网关的同类问题。库存只用来决定「还放不放得动」，
 * 五分钟的误差最多少放几个，不会放错地块。
 */
const INVENTORY_TTL_MS = 5 * 60 * 1000;

let cachedCount: number = -1;
let cachedAt: number = 0;

/** 测试用：清掉库存缓存，让下一次读取重新走背包。 */
function resetGoldenBugCacheForTest(): void {
    cachedCount = -1;
    cachedAt = 0;
}

/** 背包里还剩多少个黄金虫。读失败返回 -1 表示「未知」，调用方按不放处理。 */
async function readGoldenBugInventory(now: number = Date.now()): Promise<number> {
    if (cachedCount >= 0 && now - cachedAt < INVENTORY_TTL_MS) return cachedCount;
    try {
        const bagReply = await getBag();
        const count = getBagItems(bagReply)
            .filter((item: any) => toNum(item?.id) === GOLDEN_BUG_ITEM_ID)
            .reduce((sum: number, item: any) => sum + Math.max(0, toNum(item?.count)), 0);
        cachedCount = count;
        cachedAt = now;
        return count;
    }
    catch {
        return -1;
    }
}

export interface GoldenBugPlanInput {
    /** 本轮可放虫的地块（已按好友当天剩余捣乱次数裁剪）。 */
    canPutBug: number[];
    /** 背包现有黄金虫数量；-1 表示未知。 */
    inventoryCount: number;
    /** 背包保留数量，小于等于 0 表示全部可用。 */
    keepCount: number;
    /** 单轮上限，小于 1 时按 1 处理。 */
    roundLimit: number;
}

/**
 * 本轮该放哪几块地。
 *
 * 先算「可用数 = 背包 - 保留」，再和单轮上限、可放地块数取最小。
 * 背包未知（-1）或可用数不足时不放，不做任何猜测。
 */
function planGoldenBugTargets(input: GoldenBugPlanInput): number[] {
    const canPutBug: number[] = Array.isArray(input?.canPutBug) ? input.canPutBug : [];
    const inventory = Number(input?.inventoryCount);
    if (!Number.isFinite(inventory) || inventory <= 0 || canPutBug.length === 0) return [];
    const keep = Math.max(0, Math.trunc(Number(input?.keepCount) || 0));
    const spare = Math.max(0, Math.trunc(inventory) - keep);
    if (spare <= 0) return [];
    const roundLimit = Math.max(1, Math.trunc(Number(input?.roundLimit) || 1));
    return canPutBug.slice(0, Math.min(spare, roundLimit));
}

/** 按当前开关与背包库存算出本轮要放的地块；库存读不到时返回空。 */
async function resolveGoldenBugTargets(
    canPutBug: number[],
    keepCount: number,
    roundLimit: number,
): Promise<number[]> {
    if (!Array.isArray(canPutBug) || canPutBug.length === 0) return [];
    const inventoryCount = await readGoldenBugInventory();
    return planGoldenBugTargets({ canPutBug, inventoryCount, keepCount, roundLimit });
}

/**
 * 在已进入的好友农场里放置黄金虫，返回实际成功的地块。
 *
 * 用 `useFriendInteractionItemInEnteredFarm` 而不是 `useFriendInteractionItemBatch`：
 * 后者会自己 Enter/Leave，一轮巡查对同一好友会多出两次场景切换，还会作废外面的 lands 快照。
 */
async function placeGoldenBugs(
    friendGid: number,
    lands: any[],
    landIds: number[],
): Promise<{ applied: number[]; failed: number }> {
    const targets: number[] = Array.isArray(landIds) ? landIds.filter(id => Number(id) > 0) : [];
    if (targets.length === 0) return { applied: [], failed: 0 };
    const result: any = await interactionItems.useFriendInteractionItemInEnteredFarm(
        friendGid,
        GOLDEN_BUG_ITEM_ID,
        targets,
        Array.isArray(lands) ? lands : [],
    );
    const applied: number[] = (Array.isArray(result?.attempts) ? result.attempts : [])
        .filter((attempt: any) => attempt?.ok)
        .map((attempt: any) => Number(attempt.landId))
        .filter((landId: number) => Number.isInteger(landId) && landId > 0);
    // 放出去的道具立刻从本地缓存扣掉，同一轮巡查对后面的好友不会重复按旧库存判断。
    if (applied.length > 0 && cachedCount > 0) {
        cachedCount = Math.max(0, cachedCount - applied.length);
        cachedAt = Date.now();
    }
    return { applied, failed: targets.length - applied.length };
}

module.exports = {
    GOLDEN_BUG_ITEM_ID,
    INVENTORY_TTL_MS,
    planGoldenBugTargets,
    resolveGoldenBugTargets,
    placeGoldenBugs,
    readGoldenBugInventory,
    resetGoldenBugCacheForTest,
};
