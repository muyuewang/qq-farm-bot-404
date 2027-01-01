export {};

const crypto = require('node:crypto');
const fs = require('node:fs');
const { getDataFile } = require('../config/runtime-paths');
const { writeJsonFileAtomic } = require('../services/json-db');

const DEFAULT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天
const DEFAULT_MAX_TOKENS = 32;
const STORE_VERSION = 1;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export interface AdminTokenSet {
    has(token: string): boolean;
    add(token: string): unknown;
    delete(token: string): boolean;
    clear(): void;
    readonly size: number;
}

export interface AdminTokenStoreOptions {
    filePath?: string;
    ttlMs?: number;
    maxTokens?: number;
    now?: () => number;
}

interface StoredTokenEntry {
    hash: string;
    createdAt: number;
    expiresAt: number;
}

function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function normalizePositiveInt(value: unknown, fallback: number): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

class PersistentAdminTokenStore implements AdminTokenSet {
    private readonly filePath: string;
    private readonly ttlMs: number;
    private readonly maxTokens: number;
    private readonly nowFn: () => number;
    private readonly entries = new Map<string, StoredTokenEntry>();

    constructor(options: AdminTokenStoreOptions = {}) {
        this.filePath = String(options.filePath || '').trim() || getDataFile('admin-tokens.json');
        this.ttlMs = normalizePositiveInt(options.ttlMs, DEFAULT_TOKEN_TTL_MS);
        this.maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_MAX_TOKENS);
        this.nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
        this.loadFromDisk();
    }

    private now(): number {
        const ts = Number(this.nowFn());
        return Number.isFinite(ts) ? ts : Date.now();
    }

    private loadFromDisk(): void {
        this.entries.clear();
        let raw = '';
        try {
            if (!fs.existsSync(this.filePath)) return;
            raw = fs.readFileSync(this.filePath, 'utf8');
        } catch {
            return;
        }
        if (!raw || !raw.trim()) return;

        let parsed: any;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return;
        }

        const list = Array.isArray(parsed?.tokens) ? parsed.tokens : null;
        if (!list) return;

        const now = this.now();
        let dirty = false;
        const valid: StoredTokenEntry[] = [];

        for (const item of list) {
            if (!item || typeof item !== 'object') {
                dirty = true;
                continue;
            }
            const hash = typeof item.hash === 'string' ? item.hash.trim().toLowerCase() : '';
            const createdAt = Number(item.createdAt);
            const expiresAt = Number(item.expiresAt);
            if (!SHA256_HEX_RE.test(hash) || !Number.isFinite(createdAt) || !Number.isFinite(expiresAt)) {
                dirty = true;
                continue;
            }
            if (expiresAt <= now) {
                dirty = true;
                continue;
            }
            valid.push({ hash, createdAt, expiresAt });
        }

        valid.sort((a, b) => a.createdAt - b.createdAt);
        const deduped = new Map<string, StoredTokenEntry>();
        for (const entry of valid) {
            if (deduped.has(entry.hash)) {
                deduped.delete(entry.hash);
                dirty = true;
            }
            deduped.set(entry.hash, entry);
        }

        const ordered = Array.from(deduped.values());
        if (ordered.length > this.maxTokens) {
            dirty = true;
        }
        const kept = ordered.slice(-this.maxTokens);
        for (const entry of kept) {
            this.entries.set(entry.hash, entry);
        }

        if (dirty) {
            this.saveToDisk();
        }
    }

    private pruneExpired(now = this.now()): boolean {
        let removed = false;
        for (const [hash, entry] of this.entries.entries()) {
            if (entry.expiresAt <= now) {
                this.entries.delete(hash);
                removed = true;
            }
        }
        return removed;
    }

    private enforceLimit(): boolean {
        let evicted = false;
        while (this.entries.size > this.maxTokens) {
            let oldestHash = '';
            let oldestCreatedAt = Number.POSITIVE_INFINITY;
            for (const [hash, entry] of this.entries.entries()) {
                if (entry.createdAt < oldestCreatedAt) {
                    oldestCreatedAt = entry.createdAt;
                    oldestHash = hash;
                }
            }
            if (!oldestHash) break;
            this.entries.delete(oldestHash);
            evicted = true;
        }
        return evicted;
    }

    private saveToDisk(): void {
        const payload = {
            version: STORE_VERSION,
            tokens: Array.from(this.entries.values()),
        };
        try {
            writeJsonFileAtomic(this.filePath, payload);
            try {
                fs.chmodSync(this.filePath, 0o600);
            } catch {
                // 跨平台或受限文件系统安全忽略权限设置异常
            }
        } catch {
            // 磁盘写入失败时不阻塞内存鉴权与主流程
        }
    }

    has(token: string): boolean {
        if (typeof token !== 'string' || !token) return false;
        const hash = hashToken(token);
        const entry = this.entries.get(hash);
        if (!entry) return false;
        if (entry.expiresAt <= this.now()) {
            this.entries.delete(hash);
            this.saveToDisk();
            return false;
        }
        return true;
    }

    add(token: string): this {
        if (typeof token !== 'string' || !token) return this;
        const now = this.now();
        this.pruneExpired(now);
        const hash = hashToken(token);
        if (this.entries.has(hash)) {
            this.entries.delete(hash);
        }
        this.entries.set(hash, {
            hash,
            createdAt: now,
            expiresAt: now + this.ttlMs,
        });
        this.enforceLimit();
        this.saveToDisk();
        return this;
    }

    delete(token: string): boolean {
        if (typeof token !== 'string' || !token) return false;
        const pruned = this.pruneExpired();
        const removed = this.entries.delete(hashToken(token));
        if (removed || pruned) {
            this.saveToDisk();
        }
        return removed;
    }

    clear(): void {
        this.entries.clear();
        this.saveToDisk();
    }

    get size(): number {
        if (this.pruneExpired()) {
            this.saveToDisk();
        }
        return this.entries.size;
    }
}

function createAdminTokenStore(options: AdminTokenStoreOptions = {}): PersistentAdminTokenStore {
    return new PersistentAdminTokenStore(options);
}

module.exports = {
    DEFAULT_TOKEN_TTL_MS,
    DEFAULT_MAX_TOKENS,
    hashToken,
    PersistentAdminTokenStore,
    createAdminTokenStore,
};
