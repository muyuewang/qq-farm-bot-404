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
    'core/src/services/wx-login/appstore2/keepalive-policy.ts',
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

test('应用宝2旧协议与旧应用宝隔离：旧原生、旧服务分支和旧渠道实现不引用 appstore2', () => {
    const legacyFiles = [
        'core/src/services/wx-login/native-protocol.ts',
        'core/src/services/wx-login/service.ts',
        'core/src/services/wx-login/channels/appstore.ts',
    ];
    for (const file of legacyFiles) {
        assert.doesNotMatch(read(file), /appstore2/, `${file} 不应点名渠道分支或引用新实现`);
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

test('应用宝2阶段 3并存契约：渠道/服务/路由只做显式分派，默认与不可用状态保持', () => {
    const registration = read('core/src/services/wx-login/appstore2/qr-registration.ts');
    assert.match(registration, /wss:\/\/yybadaccessuse\.3g\.qq\.com\/pcyyb\/subscribe/);
    assert.match(registration, /socket!?\.ping\(JSON\.stringify\(\{ guid, type: 2 \}\)\)/);
    assert.match(registration, /socket\.once\('pong'/);
    assert.match(registration, /socket\.terminate\(\)/);
    assert.match(registration, /_socket\?\.unref/);

    const flow = read('core/src/services/wx-login/appstore2/qr-flow.ts');
    assert.match(flow, /if \(session\.oauthCallbackAttempted \|\| !\/\^\[a-f0-9\]\{32\}\$\/\.test\(session\.guid/);
    assert.match(flow, /session\.oauthCallbackAttempted = true/);
    assert.match(flow, /session\.oauthCode = undefined/);
    assert.match(flow, /finally \{\s*session\.registration\?\.release\(\);/);
    assert.match(flow, /redirect: 'manual'/);
    assert.match(flow, /provider: 'appstore2'/);
    assert.match(flow, /return getNativeWxLoginCode\(loginBuffer, appId/);

    const expiry = read('core/src/services/wx-login/appstore2/task-expiry.ts');
    assert.match(expiry, /scheduleUnrefTimer/);
    assert.match(expiry, /unref/);

    const channel = read('core/src/services/wx-login/channels/appstore2.ts');
    assert.match(channel, /id: 'appstore2'/);
    assert.match(channel, /label: '应用宝2'/);
    assert.match(channel, /login: createAppstore2LoginStrategy\(\)/);

    const registry = read('core/src/services/wx-login/channels/registry.ts');
    assert.match(registry, /const DEFAULT_CHANNEL: ChannelId = 'appstore';/);
    assert.match(registry, /'appstore', 'appstore2', 'gameassist', 'ldplayer', 'qbbrowser', 'pcmgr'/);
    assert.match(registry, /UNAVAILABLE: ChannelId\[\] = \['appstore2', 'qbbrowser', 'pcmgr'\]/);

    const store = read('core/src/services/wx-login/credential-store.ts');
    assert.match(store, /SUPPORTED_PROVIDERS = \['appstore', 'appstore2', 'gameassist', 'qbbrowser', 'ldplayer', 'pcmgr'\]/);

    const service = read('core/src/services/wx-login/service.ts');
    assert.match(service, /if \(channel\.login\) return channel\.login\.createQrSession\(\)/);
    assert.match(service, /if \(sessionChannel\.login\) return sessionChannel\.login\.poll\(session\)/);
    assert.match(service, /if \(channel\.id === provider && channel\.login\?\.issueCode\)/);
    assert.match(service, /session\.registration\?\.release\(\)/);

    const routes = read('core/src/controllers/admin/wx-login-routes.ts');
    assert.match(routes, /cleanupTimer\?: ReturnType<typeof setTimeout>/);
    assert.match(routes, /task\.cleanupTimer = scheduleUnrefTimer\(TASK_TTL_MS \+ 1_000/);
    assert.match(routes, /clearTimeout\(task\.cleanupTimer\)/);
});

test('应用宝2阶段 4刷新契约：只滚 token 与完整刷新独立，旧应用宝不进入新路径', () => {
    const flow = read('core/src/services/wx-login/appstore2/qr-flow.ts');
    assert.match(flow, /export async function refreshAppstore2OAuthToken/);
    assert.match(flow, /export async function refreshAppstore2TokensOnly/);
    assert.match(flow, /export async function refreshAppstore2Credential/);
    assert.match(flow, /APPSTORE2_REFRESH_TOKEN_URL/);
    assert.match(flow, /APPSTORE2_CHECK_LOGIN_URL/);
    assert.match(flow, /business: 'pc_yyb_auth'/);
    assert.match(flow, /business: 'pc_yyb'/);
    assert.match(flow, /accessKey: ''/);
    assert.match(flow, /numericCode\(data\.code\) !== -109/);
    assert.match(flow, /if \(typeof ctx\.onRotated === 'function'\) await ctx\.onRotated\(rotated\);/);
    assert.match(flow, /requestAppstore2LoginBufferForRefresh/);
    assert.match(flow, /\(wrapped as any\)\.rotated = \{/);
    assert.match(flow, /refreshTokenRotated/);

    const channel = read('core/src/services/wx-login/channels/appstore2.ts');
    assert.match(channel, /refresh\(credential: ChannelCredential, ctx: RefreshContext\)/);
    assert.match(channel, /refreshAppstore2Credential\(credential, ctx\)/);
    assert.match(channel, /refreshTokensOnly\(credential: ChannelCredential, ctx\?: TokenRefreshContext\)/);
    assert.match(channel, /refreshAppstore2TokensOnly\(credential, ctx\)/);

    const types = read('core/src/services/wx-login/channels/types.ts');
    assert.match(types, /shouldContinue\?: \(\) => boolean/);
    assert.match(types, /refreshTokensOnly\?: \(credential: ChannelCredential, ctx\?: TokenRefreshContext\)/);

    const service = read('core/src/services/wx-login/service.ts');
    assert.match(service, /async refreshOAuthToken\(/);
    assert.match(service, /const runner = channel\.refreshTokensOnly;/);
    assert.match(service, /if \(!runner\) \{/);
    assert.match(service, /await options\.onCredentialsRefreshed\(checkpoint\);/);
    assert.match(service, /new WxCredentialRefreshError\('微信凭证刷新已取消', checkpoint\)/);
    assert.match(service, /refreshed = await runner\.call\(channel, base, \{[\s\S]*?jar: new CookieJar\(\),[\s\S]*?onRotated,[\s\S]*?shouldContinue: options\.shouldContinue,/);
    assert.match(service, /refreshed = await runner\.call\(channel, base, \{[\s\S]*?now: options\.now,[\s\S]*?timeoutMs: options\.timeoutMs,/);

    const legacy = read('core/src/services/wx-login/channels/appstore.ts');
    assert.match(legacy, /requestTokenRefresh/);
    assert.doesNotMatch(legacy, /refreshTokensOnly|refreshAppstore2|refreshOAuthToken/);
});

test('应用宝2阶段 5预检/重连契约：只按 provider 分派，旧应用宝仍走旧保活和旧刷新', () => {
    const policy = read('core/src/services/wx-login/appstore2/keepalive-policy.ts');
    assert.match(policy, /const PREFLIGHT_TICK_MS = MINUTE_MS;/);
    assert.match(policy, /const PREFLIGHT_AHEAD_MS = 5 \* MINUTE_MS;/);
    assert.match(policy, /const MAX_DAILY_PREFLIGHT_FAILURES = 8;/);
    assert.match(policy, /const MAX_CONSECUTIVE_PREFLIGHT_FAILURES = 3;/);
    assert.match(policy, /computeRefreshBackoff\(remainingMs, info\)/);
    assert.match(policy, /EXPIRED_RETRY_BACKOFF_MS/);
    assert.match(policy, /function shouldRefreshAfterCodeFailure/);
    assert.match(policy, /function msUntilNextPreflightDay/);
    assert.match(policy, /manualauth rejected/i);
    assert.match(policy, /function nextPreflightDelayMs/);

    const recovery = read('core/src/runtime/wx-kickout-recovery.ts');
    assert.match(recovery, /require\('\.\.\/services\/wx-login\/appstore2\/keepalive-policy'\)/);
    assert.match(recovery, /require\('\.\.\/services\/wx-login\/appstore2\/recovery-policy'\)/);
    assert.match(recovery, /refreshOAuthToken\?:/);
    assert.match(recovery, /const preflightGovernor = createPreflightGovernor\(now\);/);
    assert.match(recovery, /function isAppstore2Record\(record: any\)/);
    assert.match(recovery, /function armAppstore2Preflight\(/);
    assert.match(recovery, /function runAppstore2Preflight\(/);
    assert.match(recovery, /if \(handle && typeof handle\.unref === 'function'\) handle\.unref\(\);/);
    assert.match(recovery, /preflightGovernor\.recordFailure\(key, error, now\(\), credentialRemainingMs\(latest, now\(\)\)\);/);
    assert.match(recovery, /preflightGovernor\.recordSuccess\(key, now\(\)\);/);
    assert.match(recovery, /if \(isAppstore2Record\(record\)\) return armAppstore2Preflight\(key, force\);/);
    assert.match(recovery, /async function runAppstore2CodeRefresh\(/);
    assert.match(recovery, /\{ provider: 'appstore2', accountId: key \}/);
    assert.match(recovery, /if \(!shouldRefreshAfterCodeFailure\(bufferError, !!String\(record\.refreshToken \|\| ''\)\.trim\(\)\)\)/);
    assert.match(recovery, /const latest = await refreshCredentialRecord\(key, expectedGeneration, stillCurrent\);/);
    assert.match(recovery, /if \(isAppstore2Record\(record\)\) \{[\s\S]{0,300}runAppstore2CodeRefresh\(/);
    assert.match(recovery, /if \(isAppstore2Record\(record\)\) \{[\s\S]{0,260}scheduler\.clear\(keepaliveTaskName\(key\)\);/);
    assert.match(recovery, /if \(!reloginEnabled && !isAppstore2Record\(record\)\) continue;/);
    assert.match(recovery, /shutdownRequested = true;[\s\S]{0,220}keepaliveTaskName\(id\)/);
    assert.match(recovery, /const delayMs = keepaliveDelayMs\(\{ \.\.\.record, accountId: key \}, mode\);/);
    assert.match(recovery, /const updated = await refreshForCode\(key, expectedGeneration, stillCurrent\);/);
    assert.match(recovery, /const nearExpiry = !record\.expiresAt/);

    const engine = read('core/src/runtime/runtime-engine.ts');
    assert.match(engine, /getNativeWxLoginCode: getAppstore2NativeWxLoginCode/);
    assert.match(engine, /issueOptions\.provider === 'appstore2'/);
    assert.match(engine, /\{ accountId: issueOptions\.accountId \}/);
    assert.match(engine, /refreshOAuthToken: \(credential: any, refreshOptions\?: any\) => wxLogin\.refreshOAuthToken/);
    assert.match(engine, /function shutdown\(\): void \{[\s\S]{0,120}wxRecovery\.shutdown\(\);/);
});
