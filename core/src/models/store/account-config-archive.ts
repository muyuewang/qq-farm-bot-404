import type { AccountConfig } from '../../types/config';
import type { AccountIdentityLike } from '../../services/account-save-intent';
import {
    isSameAccountIdentity,
    normalizePlatform,
    resolveAccountIdentity,
} from '../../services/account-save-intent';
import { normalizeAccountConfig } from '../../config/account-config-rules';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getDataFile } = require('../../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic } = require('../../services/json-db');

export const ACCOUNT_CONFIG_ARCHIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface ArchivedAccountConfigRecord {
    version: 1;
    archivedAt: number;
    expiresAt: number;
    accountId: string;
    name: string;
    platform: string;
    gid: string;
    openid: string;
    uin: string;
    config: AccountConfig;
}

export interface ArchiveAccountMeta extends AccountIdentityLike {
    accountId?: unknown;
    wxid?: unknown;
}

export interface RestoredArchivedAccountConfig {
    config: AccountConfig;
    matchedBy: 'identity' | 'name';
    archivedAt: number;
}

interface ArchiveEntry {
    filePath: string;
    record: ArchivedAccountConfigRecord;
}

function getArchiveDir(): string {
    return getDataFile('account-configs-archive');
}

function safeUnlink(filePath: string): void {
    try {
        fs.unlinkSync(filePath);
    } catch {
        // best-effort cleanup
    }
}

function normalizeIdentityMeta(meta: ArchiveAccountMeta | null | undefined) {
    const source = meta && typeof meta === 'object' ? meta : {};
    const platform = normalizePlatform(source.platform);
    const identity = resolveAccountIdentity({
        platform,
        gid: source.gid,
        openid: source.openid ?? source.wxid,
        uin: source.uin,
        qq: source.qq,
    });
    return {
        platform,
        identity,
        gid: identity?.gid || '',
        openid: identity?.openid || '',
        uin: identity?.uin || '',
        name: String(source.name ?? '').trim(),
        accountId: String(source.id ?? source.accountId ?? '').trim(),
    };
}

function isValidArchiveRecord(raw: any): raw is ArchivedAccountConfigRecord {
    return !!raw
        && typeof raw === 'object'
        && raw.version === 1
        && Number.isFinite(Number(raw.archivedAt))
        && Number.isFinite(Number(raw.expiresAt))
        && !!raw.config
        && typeof raw.config === 'object';
}

function readValidEntriesAndPrune(now: number): { entries: ArchiveEntry[]; prunedCount: number } {
    const dir = getArchiveDir();
    if (!fs.existsSync(dir)) return { entries: [], prunedCount: 0 };

    let files: string[];
    try {
        files = fs.readdirSync(dir);
    } catch {
        return { entries: [], prunedCount: 0 };
    }

    const entries: ArchiveEntry[] = [];
    let prunedCount = 0;

    for (const fileName of files) {
        if (!fileName.endsWith('.json')) continue;
        const filePath = path.join(dir, fileName);
        let raw: any = null;
        try {
            raw = readJsonFileStrict(filePath);
        } catch {
            safeUnlink(filePath);
            prunedCount++;
            continue;
        }
        if (!isValidArchiveRecord(raw) || Number(raw.expiresAt) <= now) {
            safeUnlink(filePath);
            prunedCount++;
            continue;
        }
        entries.push({ filePath, record: raw });
    }

    return { entries, prunedCount };
}

function hasIdentityConflict(
    entryRecord: ArchivedAccountConfigRecord,
    targetFields: { gid: string; openid: string; uin: string },
): boolean {
    const entryIdentity = resolveAccountIdentity(entryRecord);
    const entryFields = {
        gid: entryIdentity?.gid || '',
        openid: entryIdentity?.openid || '',
        uin: entryIdentity?.uin || '',
    };
    return (['gid', 'openid', 'uin'] as const).some(
        field => !!entryFields[field] && !!targetFields[field] && entryFields[field] !== targetFields[field],
    );
}

export function pruneExpiredAccountConfigArchives(now = Date.now()): number {
    return readValidEntriesAndPrune(now).prunedCount;
}

export function listArchivedAccountConfigs(now = Date.now()): ArchivedAccountConfigRecord[] {
    return readValidEntriesAndPrune(now).entries
        .map(item => item.record)
        .sort((a, b) => b.archivedAt - a.archivedAt);
}

export function archiveAccountConfig(
    accountMeta: ArchiveAccountMeta | null | undefined,
    config: Partial<AccountConfig> | unknown,
    now = Date.now(),
): ArchivedAccountConfigRecord | null {
    if (!accountMeta || typeof accountMeta !== 'object') return null;

    const meta = normalizeIdentityMeta(accountMeta);
    if (!meta.identity && !meta.name) return null;

    const { entries } = readValidEntriesAndPrune(now);

    for (const entry of entries) {
        if (meta.identity) {
            if (isSameAccountIdentity(entry.record, meta.identity)) {
                safeUnlink(entry.filePath);
            }
        } else {
            const entryIdentity = resolveAccountIdentity(entry.record);
            if (
                !entryIdentity
                && normalizePlatform(entry.record.platform) === meta.platform
                && String(entry.record.name || '').trim() === meta.name
            ) {
                safeUnlink(entry.filePath);
            }
        }
    }

    const record: ArchivedAccountConfigRecord = {
        version: 1,
        archivedAt: now,
        expiresAt: now + ACCOUNT_CONFIG_ARCHIVE_TTL_MS,
        accountId: meta.accountId,
        name: meta.name,
        platform: meta.platform,
        gid: meta.gid,
        openid: meta.openid,
        uin: meta.uin,
        config: normalizeAccountConfig(config),
    };

    const filePath = path.join(getArchiveDir(), `entry-${crypto.randomUUID()}.json`);
    writeJsonFileAtomic(filePath, record);
    return record;
}

export function restoreArchivedAccountConfig(
    target: ArchiveAccountMeta | null | undefined,
    now = Date.now(),
): RestoredArchivedAccountConfig | null {
    if (!target || typeof target !== 'object') return null;

    const meta = normalizeIdentityMeta(target);
    const { entries } = readValidEntriesAndPrune(now);
    if (entries.length === 0) return null;

    let matched: ArchiveEntry | null = null;
    let matchedBy: 'identity' | 'name' = 'identity';

    if (meta.identity) {
        const identityMatches = entries
            .filter(entry => isSameAccountIdentity(entry.record, meta.identity))
            .sort((a, b) => b.record.archivedAt - a.record.archivedAt);
        if (identityMatches.length > 0) {
            matched = identityMatches[0];
            matchedBy = 'identity';
        }
    }

    if (!matched && meta.name) {
        const nameMatches = entries
            .filter(entry => (
                normalizePlatform(entry.record.platform) === meta.platform
                && String(entry.record.name || '').trim() === meta.name
                && !hasIdentityConflict(entry.record, meta)
            ))
            .sort((a, b) => b.record.archivedAt - a.record.archivedAt);
        if (nameMatches.length > 0) {
            matched = nameMatches[0];
            matchedBy = 'name';
        }
    }

    if (!matched) return null;

    safeUnlink(matched.filePath);
    return {
        config: normalizeAccountConfig(matched.record.config),
        matchedBy,
        archivedAt: matched.record.archivedAt,
    };
}
