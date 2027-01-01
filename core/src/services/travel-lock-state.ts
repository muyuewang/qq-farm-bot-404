export {};

const fs = require('node:fs');
const crypto = require('node:crypto');
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');

const TRAVEL_FEATURE_LOCK_STATE_VERSION = 1;
const TRAVEL_FEATURE_LOCK_FILE_PREFIX = 'travel-feature-lock';
/** 宠物旅行功能未开启（code=1000026）后的冷却时间：同等级同日内不再重复探测。 */
const TRAVEL_FEATURE_LOCK_COOLDOWN_MS = 6 * 60 * 60 * 1000;

interface TravelFeatureLockState {
    loggedDay: string;
    lockedUntilMs: number;
    lockedLevel: number;
}

interface TravelFeatureLockIdentity {
    accountId?: string | number | null;
    gid?: string | number | null;
}

interface TravelFeatureLockOptions {
    filePath?: string;
}

interface TravelFeatureLockStore {
    load: () => TravelFeatureLockState;
    save: (state: Partial<TravelFeatureLockState>) => TravelFeatureLockState;
    clear: () => TravelFeatureLockState;
    getFilePath: () => string;
}

function travelLockDayKey(nowMs: number = Date.now()): string {
    const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
    return new Date(safeMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function emptyTravelFeatureLockState(): TravelFeatureLockState {
    return { loggedDay: '', lockedUntilMs: 0, lockedLevel: 0 };
}

function normalizeTravelFeatureLockState(value: unknown): TravelFeatureLockState {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return emptyTravelFeatureLockState();
    }
    const source = value as Record<string, unknown>;
    const rawUntil = Number(source.lockedUntilMs);
    const lockedUntilMs = Number.isFinite(rawUntil) && rawUntil > 0 ? Math.floor(rawUntil) : 0;
    if (lockedUntilMs <= 0) {
        return emptyTravelFeatureLockState();
    }
    const rawDay = String(source.loggedDay ?? '').trim();
    const loggedDay = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : '';
    const rawLevel = Number(source.lockedLevel);
    const lockedLevel = Number.isFinite(rawLevel) && rawLevel > 0 ? Math.floor(rawLevel) : 0;
    return { loggedDay, lockedUntilMs, lockedLevel };
}

function hasTravelFeatureLock(state: Partial<TravelFeatureLockState> | null | undefined): boolean {
    if (!state) return false;
    const until = Number(state.lockedUntilMs);
    return Number.isFinite(until) && until > 0;
}

function resolveTravelLockAccountKey(identity?: string | TravelFeatureLockIdentity): string {
    if (typeof identity === 'string') {
        const direct = identity.trim();
        if (direct) return direct;
    } else if (identity && typeof identity === 'object') {
        const explicitAccountId = String(identity.accountId ?? '').trim();
        if (explicitAccountId) return explicitAccountId;
    }
    const envAccountId = String(process.env.FARM_ACCOUNT_ID ?? '').trim();
    if (envAccountId) return envAccountId;
    if (identity && typeof identity === 'object') {
        const gid = String(identity.gid ?? '').trim();
        if (/^[1-9]\d*$/.test(gid)) return `gid:${gid}`;
    }
    return 'default';
}

function safeTravelLockFileToken(identity?: string | TravelFeatureLockIdentity): string {
    return crypto.createHash('sha256').update(resolveTravelLockAccountKey(identity), 'utf8').digest('hex');
}

function getTravelFeatureLockFile(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): string {
    if (options.filePath) return options.filePath;
    return getDataFile(`${TRAVEL_FEATURE_LOCK_FILE_PREFIX}-${safeTravelLockFileToken(identity)}.json`);
}

function loadTravelFeatureLockState(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const filePath = getTravelFeatureLockFile(identity, options);
    const raw = readJsonFile(filePath, () => null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return emptyTravelFeatureLockState();
    }
    if (Number((raw as Record<string, unknown>).version) !== TRAVEL_FEATURE_LOCK_STATE_VERSION) {
        return emptyTravelFeatureLockState();
    }
    return normalizeTravelFeatureLockState(raw);
}

function clearTravelFeatureLockState(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const filePath = getTravelFeatureLockFile(identity, options);
    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    } catch {
        try {
            writeJsonFileAtomic(filePath, {
                version: TRAVEL_FEATURE_LOCK_STATE_VERSION,
                ...emptyTravelFeatureLockState(),
            });
        } catch {
            // 清理失败不影响主流程
        }
    }
    return emptyTravelFeatureLockState();
}

function saveTravelFeatureLockState(
    state: Partial<TravelFeatureLockState>,
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const normalized = normalizeTravelFeatureLockState(state);
    if (!hasTravelFeatureLock(normalized)) {
        return clearTravelFeatureLockState(identity, options);
    }
    const filePath = getTravelFeatureLockFile(identity, options);
    writeJsonFileAtomic(filePath, {
        version: TRAVEL_FEATURE_LOCK_STATE_VERSION,
        ...normalized,
    });
    return normalized;
}

function createTravelFeatureLockStore(
    identityProvider?: string | TravelFeatureLockIdentity | (() => string | TravelFeatureLockIdentity | undefined),
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockStore {
    const resolveIdentity = () => (typeof identityProvider === 'function' ? identityProvider() : identityProvider);
    return {
        load: () => loadTravelFeatureLockState(resolveIdentity(), options),
        save: (state: Partial<TravelFeatureLockState>) => saveTravelFeatureLockState(state, resolveIdentity(), options),
        clear: () => clearTravelFeatureLockState(resolveIdentity(), options),
        getFilePath: () => getTravelFeatureLockFile(resolveIdentity(), options),
    };
}

// 进程内运行时共享缓存：让手工面板刷新（travel.ts）与后台自动化（travel-auto.ts）共享同一份锁定态。
const runtimeLockState: TravelFeatureLockState = emptyTravelFeatureLockState();
let runtimeHydratedKey = '';

function assignRuntimeLockState(next: TravelFeatureLockState): TravelFeatureLockState {
    runtimeLockState.loggedDay = next.loggedDay;
    runtimeLockState.lockedUntilMs = next.lockedUntilMs;
    runtimeLockState.lockedLevel = next.lockedLevel;
    return { ...runtimeLockState };
}

function hydrateRuntimeTravelFeatureLock(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const key = options.filePath || resolveTravelLockAccountKey(identity);
    const loaded = loadTravelFeatureLockState(identity, options);
    runtimeHydratedKey = key;
    return assignRuntimeLockState(loaded);
}

function getRuntimeTravelFeatureLock(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const key = options.filePath || resolveTravelLockAccountKey(identity);
    if (runtimeHydratedKey !== key) {
        return hydrateRuntimeTravelFeatureLock(identity, options);
    }
    return { ...runtimeLockState };
}

function saveRuntimeTravelFeatureLock(
    state: Partial<TravelFeatureLockState>,
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const key = options.filePath || resolveTravelLockAccountKey(identity);
    const normalized = normalizeTravelFeatureLockState(state);
    runtimeHydratedKey = key;
    assignRuntimeLockState(normalized);
    try {
        saveTravelFeatureLockState(normalized, identity, options);
    } catch {
        // 落盘异常不阻断主流程
    }
    return { ...runtimeLockState };
}

function recordRuntimeTravelFeatureLocked(
    params: { nowMs?: number; level?: number; cooldownMs?: number; loggedDay?: string } = {},
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const nowMs = Number.isFinite(Number(params.nowMs)) && Number(params.nowMs) > 0
        ? Math.floor(Number(params.nowMs))
        : Date.now();
    const cooldownMs = Number.isFinite(Number(params.cooldownMs)) && Number(params.cooldownMs) > 0
        ? Math.floor(Number(params.cooldownMs))
        : TRAVEL_FEATURE_LOCK_COOLDOWN_MS;
    const rawLevel = Number(params.level);
    const lockedLevel = Number.isFinite(rawLevel) && rawLevel > 0 ? Math.floor(rawLevel) : 0;
    const loggedDay = params.loggedDay && /^\d{4}-\d{2}-\d{2}$/.test(params.loggedDay)
        ? params.loggedDay
        : travelLockDayKey(nowMs);
    return saveRuntimeTravelFeatureLock(
        {
            loggedDay,
            lockedUntilMs: nowMs + cooldownMs,
            lockedLevel,
        },
        identity,
        options,
    );
}

function clearRuntimeTravelFeatureLock(
    identity?: string | TravelFeatureLockIdentity,
    options: TravelFeatureLockOptions = {},
): TravelFeatureLockState {
    const key = options.filePath || resolveTravelLockAccountKey(identity);
    runtimeHydratedKey = key;
    assignRuntimeLockState(emptyTravelFeatureLockState());
    try {
        clearTravelFeatureLockState(identity, options);
    } catch {
        // 清理失败不影响主流程
    }
    return { ...runtimeLockState };
}

function resetRuntimeTravelFeatureLockCache(): void {
    runtimeHydratedKey = '';
    assignRuntimeLockState(emptyTravelFeatureLockState());
}

module.exports = {
    TRAVEL_FEATURE_LOCK_STATE_VERSION,
    TRAVEL_FEATURE_LOCK_FILE_PREFIX,
    TRAVEL_FEATURE_LOCK_COOLDOWN_MS,
    travelLockDayKey,
    emptyTravelFeatureLockState,
    normalizeTravelFeatureLockState,
    hasTravelFeatureLock,
    resolveTravelLockAccountKey,
    safeTravelLockFileToken,
    getTravelFeatureLockFile,
    loadTravelFeatureLockState,
    saveTravelFeatureLockState,
    clearTravelFeatureLockState,
    createTravelFeatureLockStore,
    hydrateRuntimeTravelFeatureLock,
    getRuntimeTravelFeatureLock,
    saveRuntimeTravelFeatureLock,
    recordRuntimeTravelFeatureLocked,
    clearRuntimeTravelFeatureLock,
    resetRuntimeTravelFeatureLockCache,
};
