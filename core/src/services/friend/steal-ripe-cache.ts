/**
 * 好友成熟观测缓存 —— 记录每位好友「首次观测到可偷」的时刻，供「成熟后延迟 N 分钟才偷」判定。
 *
 * 数据来源只有一个：好友列表回包（`friend.plant.steal_plant_num` / `friend.plant.ripe_fruit_id`），零额外 RPC。
 * 记录只有 `cropKey` 与 `firstRipeSeenSec` 两个字段（`gid` 是键）：前者是作物标识，后者是首次观测到可偷的 epoch 秒。
 *
 * 与 `pet-cache` 的差异是刻意的：
 * - 记录不带日键、跨日不失效 —— 延迟上限等于一天，按日清除会让长延迟永远到不了点；
 * - 不建防抖、不建自己的定时器、不挂停机钩子 —— 每轮至多一次原子落盘（有记录变化、或上一轮写失败需重试时）。
 * - 体积控制只有一处：进程内首次加载时按当时的延迟丢弃已到点条目（重启后无法确认同一季作物，宁可重新起算）。
 *
 * 幂等：`observeFriendStealRipe` 是唯一写入点，`resolveFriendStealRipe` 只读不改，两边不会各写一份结论。
 */

const crypto = require('node:crypto');
const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('../json-db');
const { toNum, getServerTimeSec, logWarn } = require('../../utils/utils');

const CACHE_VERSION: number = 1;

export interface FriendStealRipeEntry {
    /** 作物标识（取回包 `plant.ripe_fruit_id`）：与记录不同即整条作废、重新起算。 */
    cropKey: number;
    /** 首次观测到可偷的 epoch 秒；0 表示起算点已被清除（本轮不可偷）。 */
    firstRipeSeenSec: number;
}

let entries: Map<number, FriendStealRipeEntry> | null = null;
// 上一次落盘失败时置真：下一轮即使没有新变化也要重试，避免内存里的「已清除起算点」迟迟不落盘，
// 让重启后读到陈旧记录（设计档 §6「不让陈旧记录授权一次偷取」）。
let pendingFlush: boolean = false;

// gid 可能以 Long、number 或 JSON 对象键（字符串）进来，统一归一成正整数。
function normalizeId(value: any): number {
    const num: number = Number(toNum(value));
    return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

function getCacheFile(): string {
    const accountId: string = String(process.env.FARM_ACCOUNT_ID || 'default');
    const token: string = crypto.createHash('sha256').update(accountId, 'utf8').digest('hex');
    return getDataFile(`friend-steal-ripe-${token}.json`);
}

/**
 * 当前账号的成熟后延迟秒数。延迟读取 store 会引入配置模块，故在函数内延迟 require，避免与 store 的加载顺序耦合；
 * 读配置失败按 0 处理：此时加载裁剪会把已有记录都当作已到点丢弃，等同于重新观测、退回「成熟即偷」的保守侧。
 */
function getDelaySec(): number {
    try {
        const { getStealMatureDelayMinutes } = require('../../models/store');
        const minutes: number = Number(getStealMatureDelayMinutes(process.env.FARM_ACCOUNT_ID || ''));
        return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) * 60 : 0;
    } catch {
        return 0;
    }
}

function loadCache(): Map<number, FriendStealRipeEntry> {
    if (entries) return entries;
    const loaded: Map<number, FriendStealRipeEntry> = new Map();
    const delaySec: number = getDelaySec();
    const nowSec: number = getServerTimeSec();
    try {
        const state: any = readJsonFile(getCacheFile(), () => ({}));
        if (Number(state?.version) === CACHE_VERSION) {
            const raw: any = state?.entries;
            if (raw && typeof raw === 'object') {
                for (const [key, value] of Object.entries(raw)) {
                    const gid: number = normalizeId(key);
                    if (gid <= 0) continue;
                    const firstRipeSeenSec: number = toNum((value as any)?.firstRipeSeenSec);
                    const cropKey: number = toNum((value as any)?.cropKey);
                    // 加载时裁到点条目：重启后无法确认还是不是同一季作物，不让陈旧记录授权一次偷取。
                    if (firstRipeSeenSec > 0 && nowSec - firstRipeSeenSec >= delaySec) continue;
                    loaded.set(gid, { cropKey, firstRipeSeenSec: firstRipeSeenSec > 0 ? firstRipeSeenSec : 0 });
                }
            }
        }
    } catch (e: any) {
        logWarn('好友', `读取好友成熟观测缓存失败，按空状态处理: ${e.message}`);
    }
    entries = loaded;
    return entries;
}

function flushCache(): void {
    const store: Map<number, FriendStealRipeEntry> = loadCache();
    const payload: Record<string, FriendStealRipeEntry> = {};
    for (const [gid, entry] of store) payload[String(gid)] = entry;
    try {
        writeJsonFileAtomic(getCacheFile(), {
            version: CACHE_VERSION,
            entries: payload,
        });
        pendingFlush = false;
    } catch (e: any) {
        pendingFlush = true;
        logWarn('好友', `保存好友成熟观测缓存失败: ${e.message}`);
    }
}

/**
 * 观测本轮好友回包，维护每位好友的 `cropKey` 与 `firstRipeSeenSec`（§3.6 四格）：
 * - 可偷：无起算点时建立 `firstRipeSeenSec = nowSec`，有则保留（不刷新）；`cropKey` 变化则整条作废、重新起算；
 * - 不可偷：清掉 `firstRipeSeenSec`、更新 `cropKey`（无历史记录时不新增）。
 *
 * 本轮有任何记录变化时结束前落盘一次；没有变化但上一轮写失败时也重试一次（每轮至多一次）。观测与延迟取值无关，延迟为 0 时只是判定不读它。
 */
export function observeFriendStealRipe(_accountId: string, friends: any[], nowSec: number): void {
    const store: Map<number, FriendStealRipeEntry> = loadCache();
    const now: number = toNum(nowSec);
    const list: any[] = Array.isArray(friends) ? friends : [];
    let changed: boolean = false;

    for (const friend of list) {
        const gid: number = normalizeId(friend && friend.gid);
        if (gid <= 0) continue;
        const plant: any = friend && friend.plant;
        const stealNum: number = plant ? toNum(plant.steal_plant_num) : 0;
        const cropKey: number = plant ? toNum(plant.ripe_fruit_id) : 0;
        const prev: FriendStealRipeEntry | undefined = store.get(gid);

        if (stealNum > 0) {
            if (!prev) {
                store.set(gid, { cropKey, firstRipeSeenSec: now });
                changed = true;
            } else if (prev.cropKey !== cropKey) {
                // 换种 / 换季：整条作废、重新起算。
                store.set(gid, { cropKey, firstRipeSeenSec: now });
                changed = true;
            } else if (prev.firstRipeSeenSec <= 0) {
                // 之前因不可偷清掉了起算点，这次重新建立。
                store.set(gid, { cropKey, firstRipeSeenSec: now });
                changed = true;
            }
            // 已有起算点、cropKey 未变：保留，不刷新（每轮刷新会让延迟永不届满）。
        } else {
            // 不可偷：清掉起算点、更新 cropKey；没有历史记录就不新增，避免无意义增长。
            if (prev && (prev.firstRipeSeenSec !== 0 || prev.cropKey !== cropKey)) {
                store.set(gid, { cropKey, firstRipeSeenSec: 0 });
                changed = true;
            }
        }
    }

    if (changed) {
        flushCache();
    } else if (pendingFlush) {
        // 上一次写失败：没有新变化也要重试，直到落盘成功。
        flushCache();
    }
}

/**
 * 读取该好友的成熟观测记录；查不到返回 `null`，不改状态。
 * 返回 `firstRipeSeenSec === 0` 表示起算点已清除，计划层按「没有起算点」处理。
 */
export function resolveFriendStealRipe(gid: any): FriendStealRipeEntry | null {
    const id: number = normalizeId(gid);
    if (id <= 0) return null;
    const entry: FriendStealRipeEntry | undefined = loadCache().get(id);
    if (!entry) return null;
    return { cropKey: entry.cropKey, firstRipeSeenSec: entry.firstRipeSeenSec };
}

/** 仅供停机与测试使用：丢掉内存态，下次访问重新从文件加载。 */
export function resetFriendStealRipeCacheMemory(): void {
    entries = null;
    pendingFlush = false;
}
