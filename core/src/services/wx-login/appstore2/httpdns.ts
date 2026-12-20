export {};

/**
 * 应用宝2原生协议使用的 HTTPDNS 接入点发现。
 *
 * 只产出候选列表，不建立连接。结果优先使用 DNS 返回的可用协议和端口，
 * 再追加域名直连与固定接入点，保证 DNS 异常时调用方仍有候选。
 */

export interface DnsTarget {
  host: string;
  port: number;
  source: 'dns' | 'direct' | 'fallback';
}

export interface ResolveOptions {
  now?: number;
  fetchImpl?: any;
  bypassCache?: boolean;
  timeoutMs?: number;
}

type DnsKind = 'long' | 'short';

const DNS_ENDPOINT = 'http://aedns.weixin.qq.com/cgi-bin/default/getdns';
const DNS_CLIENT_VERSION = 524545;
const DNS_TIMEOUT_MS = 3000;
const DNS_CACHE_TTL_MS = 10 * 60_000;

const LONG_PORTS = [443, 8080, 80, 5000];
const SHORT_PORTS = [80, 8080];
const LONG_PROTOCOLS = ['mmtlsovertcp', 'mmtls'];
const SHORT_PROTOCOLS = ['mmtlsoverhttp', 'http'];

const LONG_DOMAIN = 'longcloud.weixin.com';
const SHORT_DOMAIN = 'shortcloud.weixin.com';
const LONG_DIRECT: DnsTarget = { host: LONG_DOMAIN, port: 443, source: 'direct' };
const SHORT_DIRECT: DnsTarget = { host: SHORT_DOMAIN, port: 80, source: 'direct' };
const LONG_FALLBACK_IPS = ['180.153.202.85'];
const SHORT_FALLBACK_IPS = ['116.128.171.253', '140.207.120.146', '182.50.15.223', '182.50.15.171'];

const cache = new Map<DnsKind, { at: number; targets: DnsTarget[] }>();

function buildQuery(): string {
  const params = new URLSearchParams({
    clientversion: String(DNS_CLIENT_VERSION),
    devicetype: 'Windows',
    uin: '0',
    format: 'json',
  });
  return `${DNS_ENDPOINT}?${params.toString()}`;
}

function portListOf(protocol: any): number[] {
  const raw = Array.isArray(protocol?.portlist) ? protocol.portlist : [];
  return raw
    .map((value: any) => Number(value))
    .filter((value: number) => Number.isFinite(value) && value > 0);
}

function pickPorts(declared: number[], preferred: number[]): number[] {
  const available = new Set(declared);
  const ordered = preferred.filter(port => available.has(port));
  return ordered.length ? ordered : preferred.slice(0, 1);
}

function dedupe(targets: DnsTarget[]): DnsTarget[] {
  const seen = new Set<string>();
  const result: DnsTarget[] = [];
  for (const target of targets) {
    const key = `${target.host}:${target.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(target);
  }
  return result;
}

function parseDnsTargets(payload: any, kind: DnsKind): DnsTarget[] {
  if (kind !== 'long' && kind !== 'short') return [];
  const domain = kind === 'long' ? LONG_DOMAIN : SHORT_DOMAIN;
  const protocols = kind === 'long' ? LONG_PROTOCOLS : SHORT_PROTOCOLS;
  const portOrder = kind === 'long' ? LONG_PORTS : SHORT_PORTS;
  const list = Array.isArray(payload?.dns?.domainlist) ? payload.dns.domainlist : [];
  const item = list.find((entry: any) => String(entry?.name || '') === domain);
  if (!item) return [];

  const ips = (Array.isArray(item.iplist) ? item.iplist : [])
    .map((entry: any) => String(entry?.ip || '').trim())
    .filter(Boolean);
  if (!ips.length) return [];

  const declared = Array.isArray(item.protocollist) ? item.protocollist : [];
  const ordered = protocols
    .map(name => declared.find((entry: any) => String(entry?.name || '') === name))
    .filter(Boolean);
  // 没有任何偏好协议时，退到任意声明了端口的协议。
  const usable = ordered.length ? ordered : declared.filter((entry: any) => portListOf(entry).length);

  const result: DnsTarget[] = [];
  for (const protocol of usable) {
    for (const port of pickPorts(portListOf(protocol), portOrder)) {
      for (const host of ips) result.push({ host, port, source: 'dns' });
    }
  }
  return dedupe(result);
}

function fallbackTargets(kind: DnsKind): DnsTarget[] {
  const ips = kind === 'long' ? LONG_FALLBACK_IPS : SHORT_FALLBACK_IPS;
  const port = kind === 'long' ? 8080 : 80;
  return ips.map(host => ({ host, port, source: 'fallback' as const }));
}

async function fetchDns(kind: DnsKind, options: ResolveOptions): Promise<DnsTarget[]> {
  const fetchImpl = options.fetchImpl || (globalThis as any).fetch;
  if (typeof fetchImpl !== 'function') return [];
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DNS_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(buildQuery(), {
      headers: { 'User-Agent': 'MicroMessenger Client' },
      signal: controller ? controller.signal : undefined,
    });
    if (!response || !response.ok) return [];
    const payload = await response.json();
    return parseDnsTargets(payload, kind);
  } catch {
    // DNS 仅用于提高候选质量，失败由直连和固定地址兜底。
    return [];
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function resolveTargets(kind: DnsKind, options: ResolveOptions = {}): Promise<DnsTarget[]> {
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const cached = cache.get(kind);
  if (!options.bypassCache && cached && now - cached.at < DNS_CACHE_TTL_MS) {
    return cached.targets.slice();
  }

  const direct = kind === 'long' ? LONG_DIRECT : SHORT_DIRECT;
  const fetched = await fetchDns(kind, options);
  const merged = dedupe([...fetched, direct, ...fallbackTargets(kind)]);
  cache.set(kind, { at: now, targets: merged });
  return merged.slice();
}

function clearDnsCache(): void {
  cache.clear();
}

module.exports = {
  DNS_ENDPOINT,
  DNS_CLIENT_VERSION,
  DNS_TIMEOUT_MS,
  DNS_CACHE_TTL_MS,
  LONG_PORTS,
  SHORT_PORTS,
  LONG_PROTOCOLS,
  SHORT_PROTOCOLS,
  LONG_DOMAIN,
  SHORT_DOMAIN,
  LONG_DIRECT,
  SHORT_DIRECT,
  LONG_FALLBACK_IPS,
  SHORT_FALLBACK_IPS,
  parseDnsTargets,
  resolveTargets,
  clearDnsCache,
};
