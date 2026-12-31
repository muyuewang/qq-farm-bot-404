export {};
/**
 * 跨重启的通知去重表：带 dedupeKey 的候选提醒只发送一次。
 * 主进程同步读写，避免多个 Worker 同时上报时重复推送。
 */
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

interface DedupeCache {
    file: string;
    entries: Record<string, number>;
}

let cache: DedupeCache | null = null;

function stateFile(): string {
    return getDataFile('notification-dedupe.json');
}

function prune(entries: Record<string, number>, now: number): Record<string, number> {
    const next: Record<string, number> = {};
    for (const [key, ts] of Object.entries(entries || {})) {
        const at = Number(ts);
        if (Number.isFinite(at) && now - at <= RETENTION_MS) next[key] = at;
    }
    return next;
}

function load(now: number): DedupeCache {
    const file = stateFile();
    if (cache && cache.file === file) {
        cache.entries = prune(cache.entries, now);
        return cache;
    }
    const raw: any = readJsonFile(file, () => ({}));
    const source = (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') ? raw.entries : {};
    cache = { file, entries: prune(source, now) };
    return cache;
}

/** 首次认领返回 true 并落盘；已存在返回 false。写盘失败时仍允许发送，避免磁盘问题阻断通知。 */
function claimNotificationDedupeKey(key: string, now: number = Date.now()): boolean {
    const normalizedKey = String(key || '').trim();
    if (!normalizedKey) return true;
    const state = load(now);
    if (Object.hasOwn(state.entries, normalizedKey)) return false;
    state.entries[normalizedKey] = now;
    try {
        writeJsonFileAtomic(state.file, { entries: state.entries });
    } catch {
        // 去重落盘失败不应阻断本次提醒。
    }
    return true;
}

function resetNotificationDedupeCacheForTests(): void {
    cache = null;
}

module.exports = {
    claimNotificationDedupeKey,
    resetNotificationDedupeCacheForTests,
};
