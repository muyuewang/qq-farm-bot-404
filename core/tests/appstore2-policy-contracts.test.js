const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');

const PURE_SOURCES = [
    'core/src/services/wx-login/appstore2/recovery-policy.ts',
    'core/src/services/wx-login/appstore2/login-budget.ts',
    'core/src/services/wx-login/appstore2/session-cache.ts',
    'core/src/services/wx-login/appstore2/httpdns.ts',
];

function read(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

test('应用宝2策略静态契约：第 1 步模块独立存在，关键保护常量集中声明', () => {
    for (const file of PURE_SOURCES) {
        const source = read(file);
        assert.ok(source.length > 0, file);
        assert.doesNotMatch(source, /require\(['"](?:\.\.\/)*(?:models|runtime|controllers)\//, `${file} 不能依赖账号存储或运行时`);
        assert.doesNotMatch(source, /from ['"](?:\.\.\/)*(?:models|runtime|controllers)\//, `${file} 不能 import 账号存储或运行时`);
    }

    const policy = read('core/src/services/wx-login/appstore2/recovery-policy.ts');
    assert.match(policy, /const APPLICATION_REJECTED = -14;/);
    assert.match(policy, /const TICKET_REJECTED = -10;/);
    assert.match(policy, /const ACCESS_REJECTED_CODES = \[-101, 40014, 42001\];/);
    assert.match(policy, /const REFRESH_REJECTED_CODES = \[-109, 42007, 40030, 42002\];/);
    assert.match(policy, /const SCOPE_REJECTED_CODE = 40188;/);
    assert.match(policy, /const FRESH_SESSION_WINDOW_MS = 2 \* 60_000;/);
    assert.match(policy, /const EXPIRED_RETRY_BACKOFF_MS = 15 \* 60_000;/);
    assert.match(policy, /const MIN_BACKOFF_MS = 30_000;/);

    const budget = read('core/src/services/wx-login/appstore2/login-budget.ts');
    assert.match(budget, /const DEFAULT_LOGIN_BUDGET = 3;/);
    assert.match(budget, /const DEFAULT_LOGIN_WINDOW_MS = 10 \* 60_000;/);
    assert.match(budget, /const MAX_TRACKED_ACCOUNTS = 4096;/);

    const cache = read('core/src/services/wx-login/appstore2/session-cache.ts');
    assert.match(cache, /const DEFAULT_SESSION_TTL_MS = 20 \* 60_000;/);
    assert.match(cache, /const MAX_ENTRIES = 64;/);
    assert.match(cache, /createHash\('sha256'\)/);

    const dns = read('core/src/services/wx-login/appstore2/httpdns.ts');
    assert.match(dns, /const DNS_CLIENT_VERSION = 524545;/);
    assert.match(dns, /const DNS_CACHE_TTL_MS = 10 \* 60_000;/);
    assert.match(dns, /const LONG_PORTS = \[443, 8080, 80, 5000\];/);
    assert.match(dns, /const SHORT_PORTS = \[80, 8080\];/);
    assert.match(dns, /'116\.128\.171\.253', '140\.207\.120\.146', '182\.50\.15\.223', '182\.50\.15\.171'/);
    assert.doesNotMatch(dns, /120\.241\.131\.173/, '已下线旧短链兜底 IP 不应回归');
});

test('应用宝2第 1 步隔离：旧应用宝与共享运行链路尚未引用 appstore2', () => {
    const legacyFiles = [
        'core/src/services/wx-login/native-protocol.ts',
        'core/src/services/wx-login/service.ts',
        'core/src/services/wx-login/credential-store.ts',
        'core/src/services/wx-login/channels/appstore.ts',
        'core/src/services/wx-login/channels/registry.ts',
        'core/src/runtime/runtime-engine.ts',
        'core/src/runtime/wx-kickout-recovery.ts',
    ];
    for (const file of legacyFiles) {
        assert.doesNotMatch(read(file), /appstore2/, `${file} 在第 1 步不应接入新渠道`);
    }
});

test('应用宝2原生取码静态契约：独立新模块存在，旧原生协议保持原实现', () => {
    const appstore2Native = read('core/src/services/wx-login/appstore2/native-protocol.ts');
    assert.match(appstore2Native, /export function createNativeWxLoginGetter/);
    assert.match(appstore2Native, /export const getNativeWxLoginCode/);
    assert.match(appstore2Native, /getCachedSession/);
    assert.match(appstore2Native, /invalidateCachedSession/);
    assert.match(appstore2Native, /require\('\.\/login-budget'\)/);
    assert.match(appstore2Native, /budget\.take\(accountId/);
    assert.match(appstore2Native, /isBusinessRejection/);
    assert.match(appstore2Native, /parseLoginCodeResponse/);
    assert.doesNotMatch(appstore2Native, /from ['"]\.\.\/native-protocol['"]/);
    assert.doesNotMatch(appstore2Native, /(?:require\(|from\s+)['"][^'"]*wx-login\/native-protocol/);
    assert.doesNotMatch(appstore2Native, /from ['"](?:\.\.\/)*(?:models|runtime|controllers)\//);

    const legacyNative = read('core/src/services/wx-login/native-protocol.ts');
    assert.match(legacyNative, /export async function getNativeWxLoginCode\(loginBuffer: string, appId: string\)/);
    assert.doesNotMatch(legacyNative, /appstore2|createNativeWxLoginGetter|sessionCacheKey/);
});
