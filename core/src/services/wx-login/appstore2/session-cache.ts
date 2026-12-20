import { createHash } from 'node:crypto';

export {};

/**
 * 应用宝2原生协议会话缓存。
 *
 * 缓存握手结果，让短时间内的后续取码可以复用 PSK / ticket / 会话密钥，
 * 跳过完整 ManualAuth。缓存仅存在内存，不写入用户数据或账号文件。
 */

const DEFAULT_SESSION_TTL_MS = 20 * 60_000;
const MAX_ENTRIES = 64;

export interface CachedSession {
  sendKey: Buffer;
  recvKey: Buffer;
  f9: Buffer;
  uin: bigint;
  deviceId: Buffer;
  hostAppId: Buffer;
  psk: Buffer;
  ticket: Buffer;
}

interface CacheEntry {
  session: CachedSession;
  storedAt: number;
  hits: number;
}

const entries = new Map<string, CacheEntry>();

function digest(loginBuffer: string): string {
  return createHash('sha256').update(String(loginBuffer || '')).digest('hex');
}

/** 键中只保留 loginBuffer 摘要，不把凭据明文放进 Map 键。 */
function sessionCacheKey(loginBuffer: string, appId: string): string {
  return `${digest(loginBuffer)}|${String(appId || '')}`;
}

function getCachedSession(
  key: string,
  now: number = Date.now(),
  ttlMs: number = DEFAULT_SESSION_TTL_MS,
): CachedSession | null {
  const entry = entries.get(key);
  if (!entry) return null;
  if (now - entry.storedAt >= ttlMs) {
    entries.delete(key);
    return null;
  }
  entry.hits += 1;
  return entry.session;
}

function hasBytes(value: unknown): value is Buffer {
  return Buffer.isBuffer(value) && value.length > 0;
}

function setCachedSession(
  key: string,
  session: CachedSession,
  now: number = Date.now(),
): void {
  if (typeof key !== 'string' || !key) return;
  if (
    !session
    || !hasBytes(session.sendKey)
    || !hasBytes(session.recvKey)
    || !hasBytes(session.ticket)
    || !hasBytes(session.psk)
  ) return;

  if (entries.has(key)) {
    entries.delete(key);
  } else if (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
  entries.set(key, { session, storedAt: now, hits: 0 });
}

function invalidateCachedSession(key: string): void {
  entries.delete(key);
}

function clearSessionCache(): void {
  entries.clear();
}

function sessionCacheStats(): { size: number; keys: string[] } {
  return { size: entries.size, keys: [...entries.keys()] };
}

module.exports = {
  DEFAULT_SESSION_TTL_MS,
  MAX_ENTRIES,
  sessionCacheKey,
  getCachedSession,
  setCachedSession,
  invalidateCachedSession,
  clearSessionCache,
  sessionCacheStats,
};
