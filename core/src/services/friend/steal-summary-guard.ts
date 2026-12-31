/**
 * 好友「可偷数量」摘要校准守卫（按账号落盘持久化）。
 *
 * 为什么需要它：
 * QQ 服务端 `FriendService.GetAll` 返回的 `plant.steal_plant_num` 是原始摘要计数，
 * 既不包含本地蔬菜黑名单过滤（`plantBlacklist`），也会在果实被摘走（`1001040`）或
 * 服务端快照滞后时持续上报陈旧的非零值（例如某好友持续显示「偷取 7」）。
 * 仅靠内存 `friendsListCache` patch 或前端内存守卫，在点击刷新、45s 静默同步、
 * 刷新网页或重启 worker 后都会被下一次 `GetAll` 立即冲掉。
 *
 * 本模块在进好友农场实测（展开土地 / 手动偷菜 / 自动巡查）后，记录服务端原始摘要基线
 * `{ serverStealNum, ripeFruitId, verifiedStealNum, plantBlacklistKey, verifiedAt, expiresAt }`，
 * 并在每次 `cacheFriendsListFromReply` 时按以下释放条件决定继续压制还是放行新成熟作物：
 * 1. 服务端 `steal_plant_num <= 0`（旧批次已清空，下次再 > 0 立刻放行）；
 * 2. 服务端 `steal_plant_num > baseline.serverStealNum`（有更多地块新成熟，立刻放行）；
 * 3. 服务端 `ripe_fruit_id` 变化（双方均 > 0 且不同，说明换了新作物，立刻放行）；
 * 4. 本地 `plantBlacklist` 变更（用户取消过滤某蔬菜，立刻放行）；
 * 5. 超过 TTL（默认 6 小时，兜底放行，避免长期误压）。
 * 额外优化：若服务端计数在压制期间下降但仍 > 0（如 7 -> 5），同步下调水位线到 5，
 * 这样只要后续新成熟 2 块回到 7（7 > 5），也会立即释放守卫。
 */

const crypto = require('node:crypto');
const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('../json-db');

const STEAL_SUMMARY_GUARD_VERSION: number = 1;
const DEFAULT_GUARD_TTL_MS: number = 6 * 60 * 60 * 1000;
// 冷启动后若先触发详情/偷菜再首次拉取 GetAll，允许在短窗口内绑定首个服务端原始计数。
const COLD_START_BIND_WINDOW_MS: number = 2 * 60 * 1000;
const MAX_GUARD_ENTRIES: number = 2000;

export interface StealGuardEntry {
    serverStealNum: number;
    ripeFruitId: number;
    verifiedStealNum: number;
    plantBlacklistKey: string;
    verifiedAt: number;
    expiresAt: number;
}

interface RawServerObservation {
    serverStealNum: number;
    ripeFruitId: number;
    observedAt: number;
}

let loadedAccountId: string = '';
let loadedEntries: Map<number, StealGuardEntry> | null = null;
const lastServerObservations: Map<string, RawServerObservation> = new Map();

function normalizePositiveInt(value: any): number {
    const n: number = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function normalizeNonNegativeInt(value: any): number {
    const n: number = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function resolveAccountKey(accountId?: string): string {
    const explicit: string = String(accountId || '').trim();
    if (explicit) return explicit;
    return String(process.env.FARM_ACCOUNT_ID || '').trim();
}

function getGuardDiskFile(accountId: string): string {
    if (!accountId) return '';
    const token: string = crypto.createHash('sha256').update(accountId, 'utf8').digest('hex');
    return getDataFile(`friend-steal-guard-${token}.json`);
}

function observationKey(accountId: string, gid: number): string {
    return `${accountId || '_mem'}:${gid}`;
}

export function buildPlantBlacklistKey(plantBlacklist?: number[] | null): string {
    if (!Array.isArray(plantBlacklist) || plantBlacklist.length === 0) return '';
    const normalized: number[] = [...new Set(
        plantBlacklist.map(normalizePositiveInt).filter((id: number) => id > 0),
    )].sort((a: number, b: number) => a - b);
    return normalized.join(',');
}

function loadEntries(accountId: string, nowMs: number = Date.now()): Map<number, StealGuardEntry> {
    const key: string = resolveAccountKey(accountId);
    if (loadedEntries && loadedAccountId === key) {
        return loadedEntries;
    }
    const map: Map<number, StealGuardEntry> = new Map();
    const file: string = getGuardDiskFile(key);
    if (file) {
        try {
            const raw: any = readJsonFile(file, () => null);
            if (Number(raw?.version) === STEAL_SUMMARY_GUARD_VERSION && raw?.entries && typeof raw.entries === 'object') {
                for (const [gidStr, item] of Object.entries<any>(raw.entries)) {
                    const gid: number = normalizePositiveInt(gidStr);
                    if (gid <= 0 || !item || typeof item !== 'object') continue;
                    const expiresAt: number = Number(item.expiresAt) || 0;
                    if (expiresAt <= nowMs) continue;
                    map.set(gid, {
                        serverStealNum: normalizeNonNegativeInt(item.serverStealNum),
                        ripeFruitId: normalizePositiveInt(item.ripeFruitId),
                        verifiedStealNum: normalizeNonNegativeInt(item.verifiedStealNum),
                        plantBlacklistKey: String(item.plantBlacklistKey || ''),
                        verifiedAt: Number(item.verifiedAt) || 0,
                        expiresAt,
                    });
                }
            }
        } catch {
            // 读盘失败按空表处理，不影响主流程
        }
    }
    loadedAccountId = key;
    loadedEntries = map;
    return map;
}

function pruneEntries(map: Map<number, StealGuardEntry>, nowMs: number): void {
    for (const [gid, entry] of map) {
        if (entry.expiresAt <= nowMs) map.delete(gid);
    }
    if (map.size <= MAX_GUARD_ENTRIES) return;
    const sorted = [...map.entries()].sort((a, b) => a[1].verifiedAt - b[1].verifiedAt);
    const overflow: number = map.size - MAX_GUARD_ENTRIES;
    for (let i = 0; i < overflow; i++) {
        map.delete(sorted[i][0]);
    }
}

function saveEntries(accountId: string, map: Map<number, StealGuardEntry>, nowMs: number = Date.now()): void {
    const key: string = resolveAccountKey(accountId);
    pruneEntries(map, nowMs);
    loadedAccountId = key;
    loadedEntries = map;
    const file: string = getGuardDiskFile(key);
    if (!file) return;
    const serialized: Record<string, StealGuardEntry> = {};
    for (const [gid, entry] of map) {
        serialized[String(gid)] = entry;
    }
    try {
        writeJsonFileAtomic(file, {
            version: STEAL_SUMMARY_GUARD_VERSION,
            updatedAt: nowMs,
            entries: serialized,
        });
    } catch {
        // 写盘失败不影响主流程
    }
}

/**
 * 校准服务端 `GetAll` 返回的 `steal_plant_num`。
 * 若命中仍有效的实测压制记录，返回校准后的可偷数（通常为 0）；
 * 若满足任一释放条件，自动删除旧守卫并放行服务端最新数值。
 */
export function reconcileServerStealNum(
    accountId: string,
    friendGid: any,
    rawServerStealNum: any,
    rawRipeFruitId: any = 0,
    plantBlacklist?: number[] | null,
    nowMs: number = Date.now(),
): number {
    const gid: number = normalizePositiveInt(friendGid);
    const serverStealNum: number = normalizeNonNegativeInt(rawServerStealNum);
    const ripeFruitId: number = normalizePositiveInt(rawRipeFruitId);
    if (gid <= 0) return serverStealNum;

    const accKey: string = resolveAccountKey(accountId);
    lastServerObservations.set(observationKey(accKey, gid), {
        serverStealNum,
        ripeFruitId,
        observedAt: nowMs,
    });

    const map: Map<number, StealGuardEntry> = loadEntries(accKey, nowMs);
    const entry: StealGuardEntry | undefined = map.get(gid);
    if (!entry) return serverStealNum;

    const currentBlacklistKey: string = buildPlantBlacklistKey(plantBlacklist);

    // 释放条件 1：服务端已归零，说明旧批次已收割/清空
    if (serverStealNum <= 0) {
        map.delete(gid);
        saveEntries(accKey, map, nowMs);
        return 0;
    }

    // 释放条件 2：超过 TTL
    if (entry.expiresAt <= nowMs) {
        map.delete(gid);
        saveEntries(accKey, map, nowMs);
        return serverStealNum;
    }

    // 释放条件 3：蔬菜黑名单变更
    if (entry.plantBlacklistKey !== currentBlacklistKey) {
        map.delete(gid);
        saveEntries(accKey, map, nowMs);
        return serverStealNum;
    }

    // 释放条件 4：ripe_fruit_id 发生变化（双方均有效且不同，说明已换新作物）
    if (entry.ripeFruitId > 0 && ripeFruitId > 0 && entry.ripeFruitId !== ripeFruitId) {
        map.delete(gid);
        saveEntries(accKey, map, nowMs);
        return serverStealNum;
    }

    // 释放条件 5：冷启动尚未绑定基线但已超出短绑定窗口，直接释放
    if (entry.serverStealNum <= 0) {
        if ((nowMs - entry.verifiedAt) > COLD_START_BIND_WINDOW_MS) {
            map.delete(gid);
            saveEntries(accKey, map, nowMs);
            return serverStealNum;
        }
        entry.serverStealNum = serverStealNum;
        if (ripeFruitId > 0) entry.ripeFruitId = ripeFruitId;
        entry.verifiedStealNum = Math.min(entry.verifiedStealNum, serverStealNum);
        saveEntries(accKey, map, nowMs);
        return entry.verifiedStealNum;
    }

    // 释放条件 6：服务端上报数量比基线更多，说明有新地块成熟
    if (serverStealNum > entry.serverStealNum) {
        map.delete(gid);
        saveEntries(accKey, map, nowMs);
        return serverStealNum;
    }

    // 水位线收敛：服务端数量下降但仍 > 0（如 7 -> 5），同步下调基线到 5，
    // 这样后续若新成熟回升到 7（7 > 5）即可立即释放。
    let dirty: boolean = false;
    if (serverStealNum < entry.serverStealNum) {
        entry.serverStealNum = serverStealNum;
        if (entry.verifiedStealNum > serverStealNum) {
            entry.verifiedStealNum = serverStealNum;
        }
        dirty = true;
    }
    if (entry.ripeFruitId <= 0 && ripeFruitId > 0) {
        entry.ripeFruitId = ripeFruitId;
        dirty = true;
    }
    if (dirty) {
        saveEntries(accKey, map, nowMs);
    }

    return Math.min(serverStealNum, Math.max(0, entry.verifiedStealNum));
}

export interface RecordVerifiedStealOptions {
    plantBlacklist?: number[] | null;
    fallbackServerStealNum?: number;
    fallbackRipeFruitId?: number;
    ttlMs?: number;
    nowMs?: number;
}

/**
 * 在进好友农场实测后（查看详情 / 手动偷菜 / 自动巡查），写入真实可偷数校准基线。
 */
export function recordVerifiedFriendSteal(
    accountId: string,
    friendGid: any,
    rawVerifiedStealNum: any,
    options: RecordVerifiedStealOptions = {},
): void {
    const gid: number = normalizePositiveInt(friendGid);
    if (gid <= 0) return;

    const nowMs: number = Number(options.nowMs) || Date.now();
    const verifiedStealNum: number = normalizeNonNegativeInt(rawVerifiedStealNum);
    const accKey: string = resolveAccountKey(accountId);
    const map: Map<number, StealGuardEntry> = loadEntries(accKey, nowMs);
    const existing: StealGuardEntry | undefined = map.get(gid);
    const obs: RawServerObservation | undefined = lastServerObservations.get(observationKey(accKey, gid));

    const fallbackServerStealNum: number = normalizeNonNegativeInt(options.fallbackServerStealNum);
    const fallbackRipeFruitId: number = normalizePositiveInt(options.fallbackRipeFruitId);

    const serverStealNum: number = obs
        ? obs.serverStealNum
        : (fallbackServerStealNum > 0 ? fallbackServerStealNum : (existing?.serverStealNum || 0));
    const ripeFruitId: number = obs
        ? obs.ripeFruitId
        : (fallbackRipeFruitId > 0 ? fallbackRipeFruitId : (existing?.ripeFruitId || 0));

    // 实测仍有可偷且不少于服务端计数：无需压制，清除旧守卫
    if (verifiedStealNum > 0 && (serverStealNum <= 0 || verifiedStealNum >= serverStealNum)) {
        if (existing) {
            map.delete(gid);
            saveEntries(accKey, map, nowMs);
        }
        return;
    }

    // 服务端原本就报 0 且实测也为 0：无需写入守卫（避免无谓落盘）
    if (verifiedStealNum === 0 && obs && obs.serverStealNum <= 0 && !existing) {
        return;
    }

    const ttlMs: number = Number.isFinite(Number(options.ttlMs)) && Number(options.ttlMs) > 0
        ? Math.trunc(Number(options.ttlMs))
        : DEFAULT_GUARD_TTL_MS;

    map.set(gid, {
        serverStealNum,
        ripeFruitId,
        verifiedStealNum,
        plantBlacklistKey: buildPlantBlacklistKey(options.plantBlacklist),
        verifiedAt: nowMs,
        expiresAt: nowMs + ttlMs,
    });
    saveEntries(accKey, map, nowMs);
}

export function removeFriendStealGuard(accountId: string, friendGid: any): void {
    const gid: number = normalizePositiveInt(friendGid);
    if (gid <= 0) return;
    const accKey: string = resolveAccountKey(accountId);
    lastServerObservations.delete(observationKey(accKey, gid));
    const map: Map<number, StealGuardEntry> = loadEntries(accKey);
    if (map.delete(gid)) {
        saveEntries(accKey, map);
    }
}

export function getStealSummaryGuardEntry(accountId: string, friendGid: any, nowMs: number = Date.now()): StealGuardEntry | null {
    const gid: number = normalizePositiveInt(friendGid);
    if (gid <= 0) return null;
    const map: Map<number, StealGuardEntry> = loadEntries(resolveAccountKey(accountId), nowMs);
    const entry: StealGuardEntry | undefined = map.get(gid);
    if (!entry || entry.expiresAt <= nowMs) return null;
    return { ...entry };
}

/** 仅供测试与重置使用（不影响正常刷新好友列表缓存）。 */
export function resetStealSummaryGuard(): void {
    loadedAccountId = '';
    loadedEntries = null;
    lastServerObservations.clear();
}
