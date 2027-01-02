export {};

/**
 * 小号延后收获状态机（纯逻辑，易于单元测试）：
 * - 当小号开启「等待大号偷取后再收获」且绑定有效大号时，自动巡田检测到成熟作物后先延后自动收获，
 *   通知 master 触发大号优先偷取；
 * - 收到 master 的 `alt_harvest_release` 或达到本地超时上限后放行收获；
 * - 同一批成熟作物使用稳定 batchKey（landId:plantId[:matureAt]），避免巡田重复刷屏通知和重复记日志；
 * - 新一批成熟作物生成新 batchKey，重新进入等待流程。
 */

export interface AltHarvestDeferralInput {
    landIds: number[];
    batchKey: string;
    enabled: boolean;
    mainAccountId: string;
    timeoutMinutes: number;
    now?: number;
}

export interface AltHarvestDeferralResult {
    action: 'harvest' | 'wait';
    batchKey: string;
    shouldNotifyMaster: boolean;
    shouldLog: boolean;
    remainingMs: number;
    releaseReason?: string;
    stolenCount?: number;
}

interface ActiveBatchState {
    batchKey: string;
    landIds: number[];
    firstWaitAt: number;
    lastNotifyAt: number;
    logged: boolean;
    released: boolean;
    releaseReason: string;
    stolenCount: number;
}

const NOTIFY_RENOTIFY_INTERVAL_MS = 60_000;
const DEFAULT_TIMEOUT_MINUTES = 15;

let currentBatch: ActiveBatchState | null = null;
const releasedBatches = new Map<string, { reason: string; stolenCount: number; at: number }>();

function clampTimeoutMinutes(raw: unknown): number {
    const parsed = Number.parseInt(String(raw ?? ''), 10);
    const base = Number.isFinite(parsed) ? parsed : DEFAULT_TIMEOUT_MINUTES;
    return Math.max(1, Math.min(240, Math.floor(base)));
}

function normalizeLandIds(landIds: unknown): number[] {
    if (!Array.isArray(landIds)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const raw of landIds) {
        const id = Number(raw);
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        out.push(Math.trunc(id));
    }
    return out.sort((a, b) => a - b);
}

/**
 * 根据排序后的 `landId:plantId`（若有成熟时间戳则附加）生成稳定批次签名。
 */
function buildAltHarvestBatchKey(harvestableInfo: any[] = [], landIds: number[] = []): string {
    const normalizedIds = normalizeLandIds(landIds);
    const infoByLand = new Map<number, any>();
    if (Array.isArray(harvestableInfo)) {
        for (const item of harvestableInfo) {
            const id = Number(item?.landId ?? item?.id ?? 0);
            if (Number.isFinite(id) && id > 0) {
                infoByLand.set(Math.trunc(id), item);
            }
        }
    }
    const ids = normalizedIds.length > 0
        ? normalizedIds
        : [...infoByLand.keys()].sort((a, b) => a - b);
    if (ids.length === 0) return '';

    return ids.map((landId) => {
        const info = infoByLand.get(landId);
        const plantId = Number(info?.plantId ?? 0) || 0;
        const matureAt = Number(info?.matureAt ?? info?.matureTime ?? info?.ripeTime ?? 0) || 0;
        return matureAt > 0 ? `${landId}:${plantId}:${matureAt}` : `${landId}:${plantId}`;
    }).join(',');
}

function pruneReleasedHistory(nowMs: number): void {
    // 保留最近 6 小时内的已放行批次记录，避免内存无限增长。
    const cutoff = nowMs - 6 * 60 * 60 * 1000;
    for (const [key, rec] of releasedBatches.entries()) {
        if (rec.at < cutoff) releasedBatches.delete(key);
    }
}

function evaluateAltHarvestDeferral(input: AltHarvestDeferralInput): AltHarvestDeferralResult {
    const nowMs = Number.isFinite(Number(input?.now)) ? Number(input.now) : Date.now();
    const landIds = normalizeLandIds(input?.landIds);
    const batchKey = String(input?.batchKey || '').trim() || buildAltHarvestBatchKey([], landIds);
    const mainAccountId = String(input?.mainAccountId || '').trim();
    const enabled = !!input?.enabled;

    if (!enabled || !mainAccountId || landIds.length === 0 || !batchKey) {
        return {
            action: 'harvest',
            batchKey,
            shouldNotifyMaster: false,
            shouldLog: false,
            remainingMs: 0,
            releaseReason: !enabled || !mainAccountId ? 'disabled' : 'empty',
        };
    }

    pruneReleasedHistory(nowMs);

    const alreadyReleased = releasedBatches.get(batchKey);
    if (alreadyReleased) {
        return {
            action: 'harvest',
            batchKey,
            shouldNotifyMaster: false,
            shouldLog: false,
            remainingMs: 0,
            releaseReason: alreadyReleased.reason,
            stolenCount: alreadyReleased.stolenCount,
        };
    }

    const timeoutMs = clampTimeoutMinutes(input?.timeoutMinutes) * 60_000;

    if (!currentBatch || currentBatch.batchKey !== batchKey) {
        currentBatch = {
            batchKey,
            landIds,
            firstWaitAt: nowMs,
            lastNotifyAt: nowMs,
            logged: true,
            released: false,
            releaseReason: '',
            stolenCount: 0,
        };
        return {
            action: 'wait',
            batchKey,
            shouldNotifyMaster: true,
            shouldLog: true,
            remainingMs: timeoutMs,
        };
    }

    if (currentBatch.released) {
        return {
            action: 'harvest',
            batchKey,
            shouldNotifyMaster: false,
            shouldLog: false,
            remainingMs: 0,
            releaseReason: currentBatch.releaseReason,
            stolenCount: currentBatch.stolenCount,
        };
    }

    const elapsedMs = Math.max(0, nowMs - currentBatch.firstWaitAt);
    if (elapsedMs >= timeoutMs) {
        currentBatch.released = true;
        currentBatch.releaseReason = 'local_timeout';
        releasedBatches.set(batchKey, { reason: 'local_timeout', stolenCount: 0, at: nowMs });
        return {
            action: 'harvest',
            batchKey,
            shouldNotifyMaster: false,
            shouldLog: false,
            remainingMs: 0,
            releaseReason: 'local_timeout',
        };
    }

    currentBatch.landIds = landIds;
    const remainingMs = Math.max(0, timeoutMs - elapsedMs);
    const shouldNotifyMaster = (nowMs - currentBatch.lastNotifyAt) >= NOTIFY_RENOTIFY_INTERVAL_MS;
    if (shouldNotifyMaster) {
        currentBatch.lastNotifyAt = nowMs;
    }
    const shouldLog = !currentBatch.logged;
    if (shouldLog) {
        currentBatch.logged = true;
    }

    return {
        action: 'wait',
        batchKey,
        shouldNotifyMaster,
        shouldLog,
        remainingMs,
    };
}

function markAltHarvestReleased(batchKey: string, reason = 'main_done', stolenCount = 0, nowMs: number = Date.now()): boolean {
    const key = String(batchKey || '').trim();
    const count = Math.max(0, Number(stolenCount) || 0);
    const normalizedReason = String(reason || 'main_done').trim() || 'main_done';

    if (key) {
        releasedBatches.set(key, { reason: normalizedReason, stolenCount: count, at: nowMs });
    }
    if (currentBatch && (!key || currentBatch.batchKey === key)) {
        currentBatch.released = true;
        currentBatch.releaseReason = normalizedReason;
        currentBatch.stolenCount = count;
        if (currentBatch.batchKey) {
            releasedBatches.set(currentBatch.batchKey, {
                reason: normalizedReason,
                stolenCount: count,
                at: nowMs,
            });
        }
        return true;
    }
    return !!key;
}

function clearAltHarvestWait(landIds?: number[]): void {
    if (!landIds || !Array.isArray(landIds) || landIds.length === 0) {
        currentBatch = null;
        return;
    }
    if (!currentBatch) return;
    const removed = new Set(normalizeLandIds(landIds));
    const remaining = currentBatch.landIds.filter((id) => !removed.has(id));
    if (remaining.length === 0) {
        currentBatch = null;
    } else {
        currentBatch.landIds = remaining;
    }
}

function resetAltHarvestWaitState(): void {
    currentBatch = null;
    releasedBatches.clear();
}

module.exports = {
    buildAltHarvestBatchKey,
    evaluateAltHarvestDeferral,
    markAltHarvestReleased,
    clearAltHarvestWait,
    resetAltHarvestWaitState,
};
