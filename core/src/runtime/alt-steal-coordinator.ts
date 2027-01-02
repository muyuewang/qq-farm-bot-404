export {};

export interface AltStealPendingEntry {
    altAccountId: string;
    altGid: number;
    altName: string;
    mainAccountId: string;
    landIds: number[];
    batchKey: string;
    requestedAt: number;
    deadlineAt: number;
    notifiedMainAt: number;
    timer: any;
}

export interface AltStealCoordinatorOptions {
    workers: Record<string, any>;
    getAccountConfig: (accountId: string) => any;
    log?: (tag: string, msg: string, extra?: any) => void;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => any;
    clearTimer?: (timer: any) => void;
    notifyThrottleMs?: number;
}

const DEFAULT_NOTIFY_THROTTLE_MS = 60_000;
const DEFAULT_TIMEOUT_MINUTES = 15;

function normalizeLandIds(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of raw) {
        const id = Number(item);
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

function clampTimeoutMinutes(raw: unknown, fallback = DEFAULT_TIMEOUT_MINUTES): number {
    const parsed = Number.parseInt(String(raw ?? ''), 10);
    const base = Number.isFinite(parsed) ? parsed : fallback;
    return Math.max(1, Math.min(240, Math.floor(base)));
}

function createAltStealCoordinator(options: AltStealCoordinatorOptions) {
    const {
        workers,
        getAccountConfig,
        log,
        now = () => Date.now(),
        setTimer = (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimer = (timer: any) => clearTimeout(timer),
        notifyThrottleMs = DEFAULT_NOTIFY_THROTTLE_MS,
    } = options;

    // 按 altAccountId 索引，支持 1 个大号同时被多个小号绑定并独立追踪。
    const pending = new Map<string, AltStealPendingEntry>();

    function safeSend(accountId: string, message: Record<string, any>): boolean {
        const worker = workers[accountId];
        if (!worker || worker.stopping || worker.terminalHandled || !worker.process || typeof worker.process.send !== 'function') {
            return false;
        }
        try {
            worker.process.send(message);
            return true;
        } catch {
            return false;
        }
    }

    function clearPendingEntry(altAccountId: string): AltStealPendingEntry | null {
        const key = String(altAccountId || '').trim();
        const entry = pending.get(key);
        if (!entry) return null;
        if (entry.timer !== null && entry.timer !== undefined) {
            try {
                clearTimer(entry.timer);
            } catch {}
        }
        pending.delete(key);
        return entry;
    }

    function releaseAlt(
        altAccountId: string,
        batchKey: string,
        landIds: number[],
        reason: string,
        stolenCount = 0,
    ): boolean {
        return safeSend(altAccountId, {
            type: 'alt_harvest_release',
            batchKey,
            landIds,
            reason,
            stolenCount: Math.max(0, Number(stolenCount) || 0),
        });
    }

    function isMainWorkerReady(mainAccountId: string, altGid: number): boolean {
        const mainWorker = workers[mainAccountId];
        if (!mainWorker || mainWorker.stopping || mainWorker.terminalHandled) return false;
        if (mainWorker.status?.connection?.connected !== true) return false;
        const mainGid = Number(mainWorker.status?.status?.gid) || 0;
        if (mainGid <= 0) return false;
        if (altGid > 0 && mainGid === altGid) return false;
        return true;
    }

    function handleAltHarvestReady(altAccountId: string, payload: any = {}) {
        const altId = String(altAccountId || '').trim();
        if (!altId) return { action: 'ignored' };

        const batchKey = String(payload?.batchKey || '').trim();
        const landIds = normalizeLandIds(payload?.landIds);
        const altGid = Number(payload?.altGid) || 0;

        const altConfig = typeof getAccountConfig === 'function' ? getAccountConfig(altId) : null;
        const enabled = !!(altConfig && altConfig.altWaitStealEnabled);
        const mainAccountId = String(altConfig?.altBindMainAccountId || '').trim();
        const timeoutMinutes = clampTimeoutMinutes(
            altConfig?.altWaitStealTimeoutMinutes ?? payload?.timeoutMinutes,
            DEFAULT_TIMEOUT_MINUTES,
        );

        if (!enabled || !mainAccountId || mainAccountId === altId) {
            clearPendingEntry(altId);
            releaseAlt(altId, batchKey, landIds, 'disabled', 0);
            return { action: 'released', reason: 'disabled' };
        }

        const mainReady = isMainWorkerReady(mainAccountId, altGid);
        const altWorker = workers[altId];
        const altName = String(payload?.altName || altWorker?.nick || altWorker?.name || altId).trim();
        const currentNow = now();
        const existing = pending.get(altId);
        const timeoutMs = timeoutMinutes * 60_000;

        const createPendingEntry = (notifiedMainAt: number): AltStealPendingEntry => {
            const entry: AltStealPendingEntry = {
                altAccountId: altId,
                altGid,
                altName,
                mainAccountId,
                landIds,
                batchKey,
                requestedAt: currentNow,
                deadlineAt: currentNow + timeoutMs,
                notifiedMainAt,
                timer: null,
            };

            entry.timer = setTimer(() => {
                const current = pending.get(altId);
                if (!current || current !== entry) return;
                pending.delete(altId);
                releaseAlt(altId, entry.batchKey, entry.landIds, 'timeout', 0);
                if (typeof log === 'function') {
                    log('农场', `小号 ${entry.altName} 等待大号启动并偷取超时（${timeoutMinutes}分钟），已自动放行收获`, {
                        accountId: altId,
                        mainAccountId: entry.mainAccountId,
                        batchKey: entry.batchKey,
                    });
                }
            }, timeoutMs);

            pending.set(altId, entry);
            return entry;
        };

        // 大号未启动/离线时保留等待，不立刻放行；大号上线时会由 handleWorkerReady 立即补发偷取，超时再放行。
        if (!mainReady) {
            if (existing && existing.batchKey === batchKey && existing.mainAccountId === mainAccountId) {
                existing.landIds = landIds;
                if (altGid > 0) existing.altGid = altGid;
                if (altName) existing.altName = altName;
                existing.notifiedMainAt = 0;
                return { action: 'waiting_main', batchKey, mainAccountId };
            }
            clearPendingEntry(altId);
            createPendingEntry(0);
            return { action: 'waiting_main', batchKey, mainAccountId };
        }

        const mainConfig = typeof getAccountConfig === 'function' ? getAccountConfig(mainAccountId) : null;
        if (!mainConfig?.automation?.friend || !mainConfig?.automation?.friend_steal) {
            clearPendingEntry(altId);
            releaseAlt(altId, batchKey, landIds, 'main_steal_disabled', 0);
            return { action: 'released', reason: 'main_steal_disabled' };
        }

        // 同一个小号的同一批成熟作物且绑定大号未变：按 (altAccountId, batchKey) 去重/节流。
        if (existing && existing.batchKey === batchKey && existing.mainAccountId === mainAccountId) {
            existing.landIds = landIds;
            if (altGid > 0) existing.altGid = altGid;
            if (altName) existing.altName = altName;
            if (existing.notifiedMainAt > 0 && currentNow - existing.notifiedMainAt < notifyThrottleMs) {
                return { action: 'throttled', batchKey, mainAccountId };
            }
            const wasWaiting = existing.notifiedMainAt === 0;
            const sent = safeSend(mainAccountId, {
                type: 'priority_steal_alt',
                altAccountId: altId,
                altGid: existing.altGid,
                altName: existing.altName,
                batchKey,
                landIds,
            });
            if (!sent) {
                existing.notifiedMainAt = 0;
                return { action: 'waiting_main', batchKey, mainAccountId };
            }
            existing.notifiedMainAt = currentNow;
            return { action: wasWaiting ? 'notified' : 'renotified', batchKey, mainAccountId };
        }

        clearPendingEntry(altId);
        const entry = createPendingEntry(currentNow);

        const sent = safeSend(mainAccountId, {
            type: 'priority_steal_alt',
            altAccountId: altId,
            altGid,
            altName,
            batchKey,
            landIds,
        });
        if (!sent) {
            entry.notifiedMainAt = 0;
            return { action: 'waiting_main', batchKey, mainAccountId };
        }

        return { action: 'notified', batchKey, mainAccountId };
    }

    function handleWorkerReady(accountId: string) {
        const accId = String(accountId || '').trim();
        if (!accId) return { notifiedAlts: [] as string[], releasedAlts: [] as string[] };

        const notifiedAlts: string[] = [];
        const releasedAlts: string[] = [];

        for (const [altId, entry] of [...pending.entries()]) {
            if (entry.mainAccountId !== accId) continue;
            if (!isMainWorkerReady(accId, entry.altGid)) continue;

            const mainConfig = typeof getAccountConfig === 'function' ? getAccountConfig(accId) : null;
            if (!mainConfig?.automation?.friend || !mainConfig?.automation?.friend_steal) {
                clearPendingEntry(altId);
                releaseAlt(altId, entry.batchKey, entry.landIds, 'main_steal_disabled', 0);
                releasedAlts.push(altId);
                continue;
            }

            if (entry.notifiedMainAt > 0) continue;

            const sent = safeSend(accId, {
                type: 'priority_steal_alt',
                altAccountId: altId,
                altGid: entry.altGid,
                altName: entry.altName,
                batchKey: entry.batchKey,
                landIds: entry.landIds,
            });
            if (sent) {
                entry.notifiedMainAt = now();
                notifiedAlts.push(altId);
            }
        }

        return { notifiedAlts, releasedAlts };
    }

    function handleAltStealDone(mainAccountId: string, payload: any = {}) {
        const altId = String(payload?.altAccountId || '').trim();
        if (!altId) return { action: 'ignored' };

        const payloadBatchKey = String(payload?.batchKey || '').trim();
        const existing = pending.get(altId);
        // 若已有更新的批次，忽略旧批次迟到的完成回报。
        if (existing && payloadBatchKey && existing.batchKey && existing.batchKey !== payloadBatchKey) {
            return { action: 'stale' };
        }

        const rawResult = String(payload?.result || '').trim();
        if (rawResult === 'main_not_ready' && existing && existing.mainAccountId === mainAccountId) {
            existing.notifiedMainAt = 0;
            return { action: 'waiting_main', altAccountId: altId, mainAccountId };
        }

        const cleared = clearPendingEntry(altId);
        const batchKey = cleared?.batchKey || payloadBatchKey;
        const landIds = cleared?.landIds || normalizeLandIds(payload?.landIds);
        const stolenCount = Math.max(0, Number(payload?.stolenCount) || 0);
        const reason = rawResult === 'stolen' ? 'main_stolen' : (rawResult || 'main_done');

        releaseAlt(altId, batchKey, landIds, reason, stolenCount);
        return { action: 'released', altAccountId: altId, mainAccountId, reason, stolenCount };
    }

    function handleWorkerUnavailable(accountId: string) {
        const accId = String(accountId || '').trim();
        if (!accId) return { clearedAlt: false, waitingAlts: [] as string[], releasedAlts: [] as string[] };

        const clearedAlt = !!clearPendingEntry(accId);
        const waitingAlts: string[] = [];

        for (const [altId, entry] of [...pending.entries()]) {
            if (entry.mainAccountId !== accId) continue;
            // 大号下线/重启时保留原有 deadlineAt 等待定时器，待重连后由 handleWorkerReady 补发偷取。
            entry.notifiedMainAt = 0;
            waitingAlts.push(altId);
        }

        return { clearedAlt, waitingAlts, releasedAlts: [] as string[] };
    }

    function shutdown(): void {
        for (const altId of [...pending.keys()]) {
            clearPendingEntry(altId);
        }
    }

    function getPendingSnapshot(): Array<Omit<AltStealPendingEntry, 'timer'>> {
        return [...pending.values()].map(({ timer: _timer, ...rest }) => ({
            ...rest,
            landIds: [...rest.landIds],
        }));
    }

    return {
        handleAltHarvestReady,
        handleWorkerReady,
        handleAltStealDone,
        handleWorkerUnavailable,
        shutdown,
        getPendingSnapshot,
    };
}

module.exports = {
    createAltStealCoordinator,
};
