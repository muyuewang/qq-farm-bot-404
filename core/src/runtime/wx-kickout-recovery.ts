export {};

const { createScheduler } = require('../services/scheduler');
const { TARGET_APP_ID, isWxPlatform } = require('../services/wx-login/constants');
const { getChannel } = require('../services/wx-login/channels/registry');
const {
    isDefinitiveWxCredentialError,
    isLoginBufferStageError,
    shouldRefreshForCodeError,
    sanitizeWxCredentialError,
} = require('../services/wx-login/credential-errors');
const {
    DEFAULT_WX_KICKOUT_RELOGIN,
    normalizeWxKickoutRelogin,
    resolveKickoutDelayMs,
    isCustomDelayActive,
    isReloginBudgetExhausted,
} = require('../services/wx-login/reconnect-config');
const {
    credentialRemainingMs,
    isPreflightDue,
    createPreflightGovernor,
    nextPreflightDelayMs,
    shouldRefreshAfterCodeFailure,
} = require('../services/wx-login/appstore2/keepalive-policy');
const { classifyProtocolError } = require('../services/wx-login/appstore2/recovery-policy');

const KEEPALIVE_AHEAD_MIN_MS = 35 * 60_000;
const KEEPALIVE_AHEAD_MAX_MS = 45 * 60_000;
const KEEPALIVE_MIGRATION_MIN_MS = 2_000;
const KEEPALIVE_MIGRATION_MAX_MS = 8_000;
const KEEPALIVE_RETRY_BASE_MS = 5 * 60_000;
const KEEPALIVE_RETRY_MAX_MS = 20 * 60_000;
const CREDENTIAL_NEAR_EXPIRY_MS = KEEPALIVE_AHEAD_MAX_MS;
/** login_buffer 阶段 access token 连续被拒达到该次数，视为授权失效并要求重新扫码。 */
const LOGIN_BUFFER_RESCAN_FAILURES = 3;

interface RecoveryDeps {
    store: any;
    credentialStore: any;
    startWorker: (account: any) => boolean;
    isAccountRunning?: (accountId: string) => boolean;
    issueCode: (
        loginBuffer: string,
        appId: string,
        options?: { provider?: string; accountId?: string },
    ) => Promise<string>;
    refreshLoginBuffer: (credential: any, options?: any) => Promise<any>;
    refreshOAuthToken?: (credential: any, options?: any) => Promise<any>;
    scheduler?: any;
    log?: (tag: string, msg: string, extra?: any) => void;
    addAccountLog?: (action: string, msg: string, accountId?: string, accountName?: string, extra?: any) => void;
    now?: () => number;
    random?: () => number;
}

interface CodeRefreshResult {
    ok: boolean;
    account: any | null;
    started: boolean;
}

type CodeRefreshMode = 'relogin' | 'startup';

function createWxKickoutRecoveryService(deps: RecoveryDeps) {
    const {
        store,
        credentialStore,
        startWorker,
        isAccountRunning,
        issueCode,
        refreshLoginBuffer,
        refreshOAuthToken,
    } = deps;
    const scheduler = deps.scheduler || createScheduler('wx_kickout_recovery');
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const random = typeof deps.random === 'function' ? deps.random : () => Math.random();
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const addAccountLog = typeof deps.addAccountLog === 'function' ? deps.addAccountLog : () => {};

    const recoveryState = new Map<string, { date: string; attempts: number; failures: number }>();
    const generations = new Map<string, number>();
    const pending = new Map<string, { reason: string; details: any }>();
    // 自动连回与启动前换 Code 共用同一条 singleflight，避免并发签发两个 Code。
    const codeRefreshInFlight = new Map<string, Promise<CodeRefreshResult>>();
    const credentialLocks = new Map<string, Promise<any>>();
    const keepaliveFailures = new Map<string, number>();
    const loginBufferRejections = new Map<string, number>();
    const preflightGovernor = createPreflightGovernor(now);
    let shutdownRequested = false;
    let shutdownEpoch = 0;
    // 关闭开关时递增，用于取消已经发出网络请求的自动连回；不复用 generation，
    // 以免影响不受开关限制的「启动前换 Code」。
    let reloginEpoch = 0;

    function safeLog(tag: string, msg: string, extra: any = {}): void {
        try { log(tag, msg, extra); } catch {}
    }

    function safeAccountLog(action: string, msg: string, accountId: string, accountName: string, extra: any = {}): void {
        try { addAccountLog(action, msg, accountId, accountName, extra); } catch {}
    }

    function keyOf(accountId: unknown): string {
        return String(accountId || '').trim();
    }

    function getConfig(): any {
        let raw: any = {};
        try {
            raw = typeof store.getLoginSettings === 'function' ? store.getLoginSettings() : {};
        } catch {}
        return normalizeWxKickoutRelogin(raw?.wxKickoutRelogin || DEFAULT_WX_KICKOUT_RELOGIN);
    }

    function findAccount(accountId: string): any {
        try {
            const data = store.getAccounts();
            const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
            return accounts.find((item: any) => String(item?.id || '') === accountId) || null;
        } catch {
            return null;
        }
    }

    function getRecovery(accountId: string): { date: string; attempts: number; failures: number } {
        const key = keyOf(accountId);
        const date = new Date(now()).toISOString().slice(0, 10);
        const current = recoveryState.get(key);
        if (!current || current.date !== date) {
            const fresh = { date, attempts: 0, failures: 0 };
            recoveryState.set(key, fresh);
            return fresh;
        }
        return current;
    }

    /** 只读查看当日预算，避免状态轮询不断往 recoveryState 写条目。 */
    function peekRecovery(accountId: string): { date: string; attempts: number; failures: number } {
        const key = keyOf(accountId);
        const date = new Date(now()).toISOString().slice(0, 10);
        const current = recoveryState.get(key);
        return current && current.date === date ? current : { date, attempts: 0, failures: 0 };
    }

    function isReloginCurrent(epoch: number): boolean {
        return reloginEpoch === epoch && getConfig().enabled;
    }

    function generation(accountId: string): number {
        return generations.get(keyOf(accountId)) || 0;
    }

    function bumpGeneration(accountId: string): number {
        const key = keyOf(accountId);
        const next = generation(key) + 1;
        generations.set(key, next);
        return next;
    }

    function isCurrent(accountId: string, value: number): boolean {
        return generation(accountId) === value;
    }

    function reloginTaskName(accountId: string): string {
        return `relogin_${keyOf(accountId)}`;
    }

    function keepaliveTaskName(accountId: string): string {
        return `wx_keepalive_${keyOf(accountId)}`;
    }

    function isBlocked(accountId: string): boolean {
        try {
            return credentialStore.isBlocked(accountId) === true;
        } catch {
            return false;
        }
    }

    function clearRelogin(accountId: string): void {
        scheduler.clear(reloginTaskName(accountId));
        pending.delete(keyOf(accountId));
        loginBufferRejections.delete(keyOf(accountId));
    }

    /** 记录一次 login_buffer 阶段 access token 拒绝；连回成功或手动操作时清零。 */
    function noteLoginBufferRejection(accountId: string, error: unknown): boolean {
        const key = keyOf(accountId);
        // 同一次尝试里后续换 Code 的网络波动不能抹掉前面已记录的 -101。
        if (classifyProtocolError(error).kind !== 'access_rejected' || !isLoginBufferStageError(error)) return false;
        const count = (loginBufferRejections.get(key) || 0) + 1;
        if (count < LOGIN_BUFFER_RESCAN_FAILURES) {
            loginBufferRejections.set(key, count);
            return false;
        }
        loginBufferRejections.delete(key);
        return true;
    }

    /** 回退分支已判定升级时直接沿用结果，避免同一次失败被计两次数。 */
    function loginBufferRescanRequired(error: unknown): boolean {
        return (error as any)?.wxRescanRequired === true;
    }

    function logLoginBufferRescan(accountId: string, accountName: string, reason: string, provider: string): void {
        safeLog('错误', `账号 ${accountName} 连续 ${LOGIN_BUFFER_RESCAN_FAILURES} 次换取登录票据被拒（-101），已停止自动连回，请在面板重新扫码`, {
            accountId, accountName, reason, provider,
        });
    }

    function blockCredential(accountId: string, accountName = ''): void {
        const key = keyOf(accountId);
        try { credentialStore.markBlocked(key); } catch {}
        scheduler.clear(reloginTaskName(key));
        scheduler.clear(keepaliveTaskName(key));
        pending.delete(key);
        loginBufferRejections.delete(key);
        bumpGeneration(key);
        safeAccountLog('wx_credential_blocked', '微信授权已明确失效，请重新扫码后再启用自动连回', key, accountName);
    }

    function randomBetween(minMs: number, maxMs: number): number {
        const low = Math.max(0, Math.floor(minMs));
        const high = Math.max(low, Math.floor(maxMs));
        const ratio = Math.max(0, Math.min(1, Number(random()) || 0));
        return low + Math.floor(ratio * (high - low + 1));
    }

    function keepaliveDelayMs(record: any, mode: 'normal' | 'retry'): number {
        if (mode === 'retry') {
            const failures = Math.max(1, keepaliveFailures.get(keyOf(record?.accountId)) || 1);
            const base = Math.min(KEEPALIVE_RETRY_MAX_MS, KEEPALIVE_RETRY_BASE_MS * (2 ** Math.min(2, failures - 1)));
            return base + randomBetween(0, 60_000);
        }
        const expiresAt = Number(record?.expiresAt) || 0;
        if (expiresAt <= 0) return randomBetween(KEEPALIVE_MIGRATION_MIN_MS, KEEPALIVE_MIGRATION_MAX_MS);
        const delay = expiresAt - now() - randomBetween(KEEPALIVE_AHEAD_MIN_MS, KEEPALIVE_AHEAD_MAX_MS);
        return delay > 0 ? Math.floor(delay) : randomBetween(KEEPALIVE_MIGRATION_MIN_MS, KEEPALIVE_MIGRATION_MAX_MS);
    }

    function withCredentialLock<T>(accountId: string, operation: () => Promise<T>): Promise<T> {
        const key = keyOf(accountId);
        const previous = credentialLocks.get(key) || Promise.resolve();
        const current = previous.catch(() => undefined).then(operation);
        credentialLocks.set(key, current);
        return current.finally(() => {
            if (credentialLocks.get(key) === current) credentialLocks.delete(key);
        });
    }

    /** 只刷新长凭据，不申请游戏 Code、不启动 Worker。 */
    async function refreshCredentialRecord(accountId: string, expectedGeneration: number, stillCurrent: () => boolean): Promise<any> {
        return withCredentialLock(accountId, async () => {
            const key = keyOf(accountId);
            const original = credentialStore.get(key);
            if (!original || !original.loginBuffer || !original.refreshToken) {
                throw new Error('缺少微信刷新凭证（refreshtoken），请重新扫码登录');
            }
            const strictPersistence = String(original.provider || '') === 'appstore2';
            let lastFingerprint = String(original.fingerprint || '');
            const persistCheckpoint = (checkpoint: any): void => {
                const current = credentialStore.get(key);
                if (!current || String(current.fingerprint || '') !== lastFingerprint) {
                    if (strictPersistence) throw new Error('微信续期凭据在刷新期间已变化，已放弃写入');
                    return;
                }
                const patch: any = {
                    openid: checkpoint.openid,
                    refreshToken: checkpoint.refreshToken,
                    accessToken: checkpoint.accessToken,
                    loginType: checkpoint.loginType,
                    expiresAt: checkpoint.expiresAt,
                    expiresIn: checkpoint.expiresIn,
                    observedAt: checkpoint.observedAt,
                };
                if (checkpoint.loginBuffer && checkpoint.loginBuffer !== current.loginBuffer) {
                    patch.loginBuffer = checkpoint.loginBuffer;
                }
                const updated = credentialStore.update(key, patch);
                if (updated) {
                    lastFingerprint = String(updated.fingerprint || '');
                } else if (strictPersistence) {
                    throw new Error('微信续期凭据保存失败');
                }
            };
            let result: any;
            try {
                result = await refreshLoginBuffer(original, {
                    now: () => now(),
                    shouldContinue: stillCurrent,
                    onCredentialsRefreshed: async (checkpoint: any) => { persistCheckpoint(checkpoint); },
                });
            } catch (error: any) {
                if (error?.rotatedCredential) persistCheckpoint(error.rotatedCredential);
                throw error;
            }
            if (!stillCurrent()) return null;
            persistCheckpoint(result);
            const latest = credentialStore.get(key);
            if (
                strictPersistence
                && (!latest
                    || latest.refreshToken !== result.refreshToken
                    || latest.accessToken !== result.accessToken
                    || latest.loginBuffer !== result.loginBuffer)
            ) {
                throw new Error('微信续期凭据缓存未更新');
            }
            return latest;
        });
    }

    /**
     * 换 Code 前刷新长凭据。refresh_token 已成功轮换（新 token 已由 checkpoint 落盘）、
     * 仅 login_buffer 阶段失败时，沿用已保存的 loginBuffer 继续换 Code，
     * 不因这一步的临时失败放弃整次自动连回。
     */
    async function refreshForCode(accountId: string, expectedGeneration: number, stillCurrent: () => boolean): Promise<any> {
        try {
            return await refreshCredentialRecord(accountId, expectedGeneration, stillCurrent);
        } catch (error: any) {
            if (error?.rotatedCredential && isLoginBufferStageError(error) && !isDefinitiveWxCredentialError(error)) {
                if (noteLoginBufferRejection(accountId, error)) {
                    error.wxRescanRequired = true;
                    throw error;
                }
                return credentialStore.get(keyOf(accountId));
            }
            throw error;
        }
    }

    function isAppstore2Record(record: any): boolean {
        return String(record?.provider || '') === 'appstore2';
    }

    function isAccountRunningForRecovery(accountId: string): boolean {
        if (typeof isAccountRunning !== 'function') return false;
        try {
            return !!isAccountRunning(accountId);
        } catch {
            return false;
        }
    }

    /**
     * 新渠道只对正在运行、或有自动启动意图的账号保留预检定时器；
     * 手动停止与删除后清理，手动启动会显式 force 重新进入。
     */
    function isAppstore2AccountActive(accountId: string): boolean {
        if (isAccountRunningForRecovery(accountId)) return true;
        return findAccount(accountId)?.autoStart === true;
    }

    /** 应用宝2预检任务：只滚 OAuth token，绝不换 loginBuffer、申请 Code 或重启 Worker。 */
    async function runAppstore2Preflight(
        accountId: string,
        expectedGeneration: number,
        epoch: number,
    ): Promise<'success' | 'failed' | 'blocked' | 'skipped'> {
        const key = keyOf(accountId);
        return withCredentialLock(key, async () => {
            const stillCurrent = () => !shutdownRequested && shutdownEpoch === epoch && isCurrent(key, expectedGeneration);
            if (!stillCurrent()) return 'skipped';
            let record: any;
            try {
                record = credentialStore.get(key);
            } catch (error: any) {
                preflightGovernor.recordFailure(key, error, now(), undefined);
                const account = findAccount(key);
                safeAccountLog('auto_code_preflight_failed', `应用宝2自动续期失败：${sanitizeWxCredentialError(error)}`, key, account?.name || '', {
                    reason: 'preflight', provider: 'appstore2',
                });
                return 'failed';
            }
            if (
                !record
                || !isAppstore2Record(record)
                || !record.loginBuffer
                || !record.refreshToken
                || isBlocked(key)
            ) return 'skipped';
            const attemptedAt = now();
            if (!isPreflightDue(record, attemptedAt)) return 'skipped';
            if (!preflightGovernor.canAttempt(key, attemptedAt)) return 'skipped';
            preflightGovernor.recordAttempt(key, attemptedAt);
            let lastFingerprint = String(record.fingerprint || '');
            const persistCheckpoint = (checkpoint: any): void => {
                const current = credentialStore.get(key);
                if (!current || String(current.fingerprint || '') !== lastFingerprint) {
                    throw new Error('微信续期凭据在刷新期间已变化，已放弃写入');
                }
                if (isBlocked(key)) throw new Error('微信授权已阻断，停止写入续期结果');
                const patch: any = {
                    openid: checkpoint.openid,
                    refreshToken: checkpoint.refreshToken,
                    accessToken: checkpoint.accessToken,
                    loginType: checkpoint.loginType,
                    expiresAt: checkpoint.expiresAt,
                    expiresIn: checkpoint.expiresIn,
                    observedAt: checkpoint.observedAt,
                };
                const updated = credentialStore.update(key, patch);
                if (!updated) throw new Error('微信续期凭据保存失败');
                lastFingerprint = String(updated.fingerprint || '');
            };
            try {
                if (typeof refreshOAuthToken !== 'function') {
                    throw new TypeError('应用宝2渠道缺少只滚动令牌能力');
                }
                const result = await refreshOAuthToken(record, {
                    now: () => now(),
                    shouldContinue: stillCurrent,
                    onCredentialsRefreshed: (checkpoint: any) => { persistCheckpoint(checkpoint); },
                });
                if (!stillCurrent()) return 'skipped';
                if (!result) throw new Error('微信凭证刷新未返回结果');
                const matches = (latest: any): boolean => !!latest
                    && latest.refreshToken === result.refreshToken
                    && latest.accessToken === result.accessToken
                    && Number(latest.expiresAt) === Number(result.expiresAt)
                    && Number(latest.observedAt) === Number(result.observedAt);
                let current = credentialStore.get(key);
                if (!matches(current)) {
                    persistCheckpoint(result);
                    current = credentialStore.get(key);
                }
                if (!matches(current)) throw new Error('微信续期凭据缓存未更新');
                const saved = credentialStore.update(key, { lastSuccessAt: now() });
                if (!saved) throw new Error('微信续期成功状态保存失败');
                const verified = credentialStore.get(key);
                if (!matches(verified)) throw new Error('微信续期凭据缓存未更新');
                preflightGovernor.recordSuccess(key, now());
                const account = findAccount(key);
                const accountName = account?.name || '';
                const message = `账号 ${accountName} 应用宝2授权已续期（仅滚动令牌，连接保持不变）`;
                safeAccountLog('auto_code_preflight', message, key, accountName, {
                    reason: 'preflight', provider: 'appstore2', expiresAt: verified.expiresAt,
                });
                safeLog('系统', message, { accountId: key, accountName, reason: 'preflight', provider: 'appstore2' });
                return 'success';
            } catch (error: any) {
                if (!stillCurrent()) return 'skipped';
                try {
                    if (error?.rotatedCredential) persistCheckpoint(error.rotatedCredential);
                } catch {}
                const info = classifyProtocolError(error);
                let latest = record;
                try { latest = credentialStore.get(key) || record; } catch {}
                preflightGovernor.recordFailure(key, error, now(), credentialRemainingMs(latest, now()));
                const snapshot = preflightGovernor.snapshot(key, now());
                const account = findAccount(key);
                const accountName = account?.name || '';
                const message = sanitizeWxCredentialError(error);
                if (info.definitive) {
                    blockCredential(key, accountName);
                    safeAccountLog('auto_code_preflight_failed', `应用宝2自动续期失败：${message}`, key, accountName, {
                        reason: 'preflight', provider: 'appstore2', kind: info.kind, needsRescan: true,
                        failures: snapshot.failures, failuresToday: snapshot.failuresToday,
                    });
                    safeLog('错误', `账号 ${accountName} 应用宝2授权已明确失效，已停止自动续期，请重新扫码`, {
                        accountId: key, accountName, reason: 'preflight', provider: 'appstore2', kind: info.kind,
                    });
                    return 'blocked';
                }
                safeAccountLog('auto_code_preflight_failed', `应用宝2自动续期失败：${message}`, key, accountName, {
                    reason: 'preflight', provider: 'appstore2', kind: info.kind,
                    failures: snapshot.failures, failuresToday: snapshot.failuresToday,
                });
                safeLog('错误', `账号 ${accountName} 应用宝2授权续期失败：${message}`, {
                    accountId: key, accountName, reason: 'preflight', provider: 'appstore2', kind: info.kind,
                });
                return 'failed';
            }
        });
    }

    /** 应用宝2的每分钟预检排程；同一账号只保留 wx_keepalive_<id> 一个句柄。 */
    function armAppstore2Preflight(accountId: string, force = false): boolean {
        const key = keyOf(accountId);
        const taskName = keepaliveTaskName(key);
        scheduler.clear(taskName);
        if (shutdownRequested || isBlocked(key)) return false;
        let record: any;
        try { record = credentialStore.get(key); } catch { return false; }
        if (!record || !isAppstore2Record(record) || !record.loginBuffer || !record.refreshToken) return false;
        if (!force && !isAppstore2AccountActive(key)) return false;
        const expectedGeneration = generation(key);
        const epoch = shutdownEpoch;
        const delayMs = nextPreflightDelayMs(preflightGovernor.snapshot(key, now()), now());
        const handle = scheduler.setTimeoutTask(taskName, delayMs, async () => {
            if (shutdownRequested || shutdownEpoch !== epoch || !isCurrent(key, expectedGeneration)) return;
            if (isBlocked(key)) {
                scheduler.clear(taskName);
                return;
            }
            let current: any;
            try {
                current = credentialStore.get(key);
            } catch (error: any) {
                preflightGovernor.recordFailure(key, error, now(), undefined);
                const account = findAccount(key);
                safeAccountLog('auto_code_preflight_failed', `应用宝2自动续期失败：${sanitizeWxCredentialError(error)}`, key, account?.name || '', {
                    reason: 'preflight', provider: 'appstore2',
                });
                return;
            }
            if (!current || !isAppstore2Record(current) || !current.loginBuffer || !current.refreshToken) return;
            if (!isAppstore2AccountActive(key)) return;
            if (!isAccountRunningForRecovery(key)) {
                armAppstore2Preflight(key);
                return;
            }
            const checkNow = now();
            if (!isPreflightDue(current, checkNow) || codeRefreshInFlight.has(key) || !preflightGovernor.canAttempt(key, checkNow)) {
                armAppstore2Preflight(key);
                return;
            }
            let outcome: 'success' | 'failed' | 'blocked' | 'skipped';
            try {
                outcome = await runAppstore2Preflight(key, expectedGeneration, epoch);
            } catch (error: any) {
                if (shutdownRequested || shutdownEpoch !== epoch || !isCurrent(key, expectedGeneration)) return;
                preflightGovernor.recordFailure(key, error, now(), credentialRemainingMs(current, now()));
                const account = findAccount(key);
                const accountName = account?.name || '';
                const message = sanitizeWxCredentialError(error);
                safeAccountLog('auto_code_preflight_failed', `应用宝2自动续期失败：${message}`, key, accountName, {
                    reason: 'preflight', provider: 'appstore2',
                });
                safeLog('错误', `账号 ${accountName} 应用宝2授权续期失败：${message}`, {
                    accountId: key, accountName, reason: 'preflight', provider: 'appstore2',
                });
                outcome = 'failed';
            }
            if (shutdownRequested || shutdownEpoch !== epoch || !isCurrent(key, expectedGeneration)) return;
            if (outcome === 'blocked' || isBlocked(key)) return;
            armAppstore2Preflight(key);
        });
        if (handle && typeof handle.unref === 'function') handle.unref();
        return true;
    }

    /**
     * 长凭据保活独立于自动连回开关：启动前换 Code 仍依赖有效 refresh token。
     * 外层按 provider 分派：应用宝2走新预检，旧应用宝保持原有定时/重试/刷新路径。
     */
    function armKeepalive(accountId: string, mode: 'normal' | 'retry' = 'normal', force = false): boolean {
        const key = keyOf(accountId);
        const taskName = keepaliveTaskName(key);
        scheduler.clear(taskName);
        if (shutdownRequested || isBlocked(key)) return false;
        let record: any;
        try { record = credentialStore.get(key); } catch { return false; }
        if (!record || !record.loginBuffer || !record.refreshToken) return false;
        if (isAppstore2Record(record)) return armAppstore2Preflight(key, force);
        const expectedGeneration = generation(key);
        const stillCurrent = () => isCurrent(key, expectedGeneration);
        const delayMs = keepaliveDelayMs({ ...record, accountId: key }, mode);
        scheduler.setTimeoutTask(taskName, delayMs, async () => {
            if (!stillCurrent()) return;
            try {
                const updated = await refreshCredentialRecord(key, expectedGeneration, stillCurrent);
                if (!updated || !stillCurrent()) return;
                credentialStore.update(key, { lastSuccessAt: now() });
                keepaliveFailures.delete(key);
                armKeepalive(key, 'normal');
            } catch (error: any) {
                if (!stillCurrent()) return;
                const message = sanitizeWxCredentialError(error);
                if (isDefinitiveWxCredentialError(error)) {
                    const account = findAccount(key);
                    blockCredential(key, account?.name || '');
                    return;
                }
                const failures = (keepaliveFailures.get(key) || 0) + 1;
                keepaliveFailures.set(key, failures);
                const account = findAccount(key);
                safeAccountLog('wx_credential_refresh_failed', `微信凭据续期失败: ${message}`, key, account?.name || '', { failures });
                armKeepalive(key, 'retry');
            }
        });
        return true;
    }

    function formatDelay(ms: number): string {
        const minutes = Math.max(1, Math.round(ms / 60_000));
        return minutes >= 60 ? `${Math.round((minutes / 60) * 10) / 10} 小时` : `${minutes} 分钟`;
    }

    /**
     * 应用宝2掉线/启动前换 Code：
     * 1. 先直接用保存的 loginBuffer 走新原生协议，账号名下发 accountId（零 OAuth 调用）；
     * 2. 仅 ManualAuth/ticket 被拒或未返回 Code 时，才完整滚动 token 并取新 buffer；
     * 3. 成功后沿用本项目 wxKickoutRelogin 的预算并启动 Worker；旧路径不进入这里。
     */
    async function runAppstore2CodeRefresh(
        account: any,
        initialRecord: any,
        reason: string,
        mode: CodeRefreshMode,
        epoch: number,
        expectedGeneration: number,
        recovery: { date: string; attempts: number; failures: number } | null,
        outerStillCurrent: () => boolean,
    ): Promise<CodeRefreshResult> {
        const key = keyOf(account.id);
        const failed: CodeRefreshResult = { ok: false, account: null, started: false };
        const stillCurrent = () => !shutdownRequested && outerStillCurrent();
        const issue = (loginBuffer: string): Promise<string> => issueCode(
            loginBuffer,
            TARGET_APP_ID,
            { provider: 'appstore2', accountId: key },
        );
        try {
            if (!stillCurrent()) return failed;
            let record: any;
            try { record = credentialStore.get(key) || initialRecord; } catch { record = initialRecord; }
            if (!isAppstore2Record(record) || !record.loginBuffer) return failed;
            let code = '';
            try {
                code = String(await issue(record.loginBuffer) || '').trim();
                if (!code) throw new Error('服务端未返回 Code');
                if (!stillCurrent()) return failed;
            } catch (bufferError: any) {
                if (!stillCurrent()) return failed;
                if (!shouldRefreshAfterCodeFailure(bufferError, !!String(record.refreshToken || '').trim())) {
                    throw bufferError;
                }
                // 完整刷新内部先等待 token 检查点落盘，再请求新 buffer；成功后重新读取最新凭据。
                const latest = await refreshCredentialRecord(key, expectedGeneration, stillCurrent);
                if (!stillCurrent()) return failed;
                if (latest) record = latest;
                else {
                    try { record = credentialStore.get(key); } catch { record = null; }
                }
                if (!isAppstore2Record(record) || !record.loginBuffer) {
                    throw new Error('应用宝2刷新后缺少 loginBuffer');
                }
                code = String(await issue(record.loginBuffer) || '').trim();
                if (!stillCurrent()) return failed;
                if (!code) throw new Error('服务端未返回 Code');
            }
            if (!stillCurrent()) return failed;
            // 一次性 Code 绝不重放；拿到与旧值相同的 Code 不能启动 Worker。
            if (code === String(account.code || '')) throw new Error('微信返回的 Code 与一次性旧 Code 相同');
            store.addOrUpdateAccount({ id: key, code, autoStart: true });
            const persisted = findAccount(key);
            if (!persisted || String(persisted.code || '') !== code) throw new Error('账号 Code 保存失败');
            const metadata = credentialStore.update(key, { lastSuccessAt: now() });
            if (!metadata) throw new Error('微信凭据成功状态保存失败');
            armKeepalive(key, 'normal');
            if (mode === 'relogin') {
                if (typeof isAccountRunning === 'function' && isAccountRunning(key)) return failed;
                if (!stillCurrent()) return failed;
                const started = startWorker(persisted);
                if (started === false) throw new Error('账号启动被拒绝');
                if (recovery) recovery.failures = 0;
                keepaliveFailures.delete(key);
                clearRelogin(key);
                safeAccountLog('auto_relogin', `自动换取新 Code 并重新连接成功: ${account.name}`, key, account.name, { reason, provider: 'appstore2' });
                safeLog('系统', `账号 ${account.name} 已自动连回`, { accountId: key, accountName: account.name, reason, provider: 'appstore2' });
                return { ok: true, account: persisted, started: true };
            }
            safeAccountLog('startup_code_refresh', `启动前已自动换取新 Code: ${account.name}`, key, account.name, { provider: 'appstore2' });
            return { ok: true, account: persisted, started: false };
        } catch (error: any) {
            const info = classifyProtocolError(error);
            const message = sanitizeWxCredentialError(error);
            const escalated = loginBufferRescanRequired(error) || noteLoginBufferRejection(key, error);
            if (mode === 'relogin') {
                if (!isReloginCurrent(epoch)) return failed;
                if (info.definitive || escalated) {
                    blockCredential(key, account.name);
                    safeAccountLog('auto_relogin_blocked', '应用宝2授权已明确失效，请重新扫码后再继续自动连回', key, account.name, {
                        reason, provider: 'appstore2', kind: info.kind,
                    });
                    if (escalated) logLoginBufferRescan(key, account.name, reason, 'appstore2');
                    return failed;
                }
                if (!stillCurrent()) return failed;
                if (recovery) recovery.failures += 1;
                safeAccountLog('auto_relogin_failed', `自动连回失败: ${message}`, key, account.name, {
                    reason, attempt: recovery?.attempts || 0, failures: recovery?.failures || 0,
                    provider: 'appstore2', kind: info.kind,
                });
                safeLog('错误', `账号 ${account.name} 自动连回失败: ${message}`, {
                    accountId: key, accountName: account.name, reason, provider: 'appstore2',
                });
                const cfg = getConfig();
                if (recovery && isReloginBudgetExhausted(cfg, recovery)) {
                    safeAccountLog('auto_relogin_blocked', '自动连回已达每日上限或连续失败熔断，请检查网络或重新扫码', key, account.name, {
                        reason, attempts: recovery.attempts, failures: recovery.failures,
                        dailyLimit: cfg.dailyLimit, provider: 'appstore2',
                    });
                }
                return failed;
            }
            if (info.definitive || escalated) blockCredential(key, account.name);
            safeAccountLog('startup_code_refresh_failed', `启动前自动换 Code 失败: ${message}`, key, account.name, {
                provider: 'appstore2', kind: info.kind,
            });
            if (escalated) logLoginBufferRescan(key, account.name, reason, 'appstore2');
            safeLog('错误', `账号 ${account.name} 启动前自动换 Code 失败: ${message}`, {
                accountId: key, accountName: account.name, provider: 'appstore2',
            });
            return failed;
        }
    }

    async function runCodeRefresh(accountId: string, reason: string, mode: CodeRefreshMode): Promise<CodeRefreshResult> {
        const key = keyOf(accountId);
        const failed: CodeRefreshResult = { ok: false, account: null, started: false };
        const cfg = getConfig();
        const epoch = reloginEpoch;
        if (mode === 'relogin' && !cfg.enabled) return failed;
        const account = findAccount(key);
        if (!account || !isWxPlatform(account.platform)) return failed;
        if (typeof isAccountRunning === 'function' && isAccountRunning(key)) return failed;
        let record: any;
        try { record = credentialStore.get(key); } catch { return failed; }
        if (!record || !record.loginBuffer || isBlocked(key)) return failed;
        const expectedGeneration = generation(key);
        const stillCurrent = () => isCurrent(key, expectedGeneration)
            && (mode !== 'relogin' || isReloginCurrent(epoch));
        const recovery = mode === 'relogin' ? getRecovery(key) : null;
        if (recovery && isReloginBudgetExhausted(cfg, recovery)) {
            safeAccountLog('auto_relogin_blocked', '自动连回已达每日上限或连续失败熔断，请检查网络或重新扫码', key, account.name, {
                reason, attempts: recovery.attempts, failures: recovery.failures, dailyLimit: cfg.dailyLimit,
                provider: String(record.provider || 'appstore'),
            });
            return failed;
        }
        if (recovery) recovery.attempts += 1;
        if (isAppstore2Record(record)) {
            return runAppstore2CodeRefresh(
                account,
                record,
                reason,
                mode,
                epoch,
                expectedGeneration,
                recovery,
                stillCurrent,
            );
        }
        let refreshed = false;
        try {
            const nearExpiry = !record.expiresAt || Number(record.expiresAt) <= now() + CREDENTIAL_NEAR_EXPIRY_MS;
            if (nearExpiry && record.refreshToken) {
                const updated = await refreshForCode(key, expectedGeneration, stillCurrent);
                if (!stillCurrent()) return failed;
                if (updated) { record = updated; refreshed = true; }
            }
            let code = '';
            try {
                code = String(await issueCode(record.loginBuffer, TARGET_APP_ID) || '').trim();
            } catch (error: any) {
                const message = String(error?.message || error || '');
                if (!refreshed && record.refreshToken && shouldRefreshForCodeError(message)) {
                    const updated = await refreshForCode(key, expectedGeneration, stillCurrent);
                    if (!stillCurrent()) return failed;
                    if (updated) { record = updated; refreshed = true; }
                    code = String(await issueCode(record.loginBuffer, TARGET_APP_ID) || '').trim();
                } else {
                    throw error;
                }
            }
            if (!stillCurrent()) return failed;
            if (!code) throw new Error('微信未返回新的 Code');
            // 一次性 Code 绝不重放；拿到与旧值相同的 Code 不能启动 Worker。
            if (code === String(account.code || '')) throw new Error('微信返回的 Code 与一次性旧 Code 相同');
            store.addOrUpdateAccount({ id: key, code, autoStart: true });
            const persisted = findAccount(key);
            if (!persisted || String(persisted.code || '') !== code) throw new Error('账号 Code 保存失败');
            credentialStore.update(key, { lastSuccessAt: now() });
            armKeepalive(key, 'normal');
            if (mode === 'relogin') {
                if (typeof isAccountRunning === 'function' && isAccountRunning(key)) return failed;
                if (!stillCurrent()) return failed;
                const started = startWorker(persisted);
                if (started === false) throw new Error('账号启动被拒绝');
                if (recovery) recovery.failures = 0;
                keepaliveFailures.delete(key);
                clearRelogin(key);
                safeAccountLog('auto_relogin', `自动换取新 Code 并重新连接成功: ${account.name}`, key, account.name, { reason });
                safeLog('系统', `账号 ${account.name} 已自动连回`, { accountId: key, accountName: account.name, reason });
                return { ok: true, account: persisted, started: true };
            }
            safeAccountLog('startup_code_refresh', `启动前已自动换取新 Code: ${account.name}`, key, account.name);
            return { ok: true, account: persisted, started: false };
        } catch (error: any) {
            const message = sanitizeWxCredentialError(error);
            const escalated = loginBufferRescanRequired(error) || noteLoginBufferRejection(key, error);
            if (mode === 'relogin') {
                // 开关关闭导致的取消不是失败，不应误记失败次数或阻断凭据。
                if (!isReloginCurrent(epoch)) return failed;
                if (isDefinitiveWxCredentialError(error) || escalated) {
                    blockCredential(key, account.name);
                    safeAccountLog('auto_relogin_blocked', '微信授权已明确失效，请重新扫码后再继续自动连回', key, account.name, { reason });
                    if (escalated) logLoginBufferRescan(key, account.name, reason, String(record?.provider || 'appstore'));
                    return failed;
                }
                if (!stillCurrent()) return failed;
                if (recovery) recovery.failures += 1;
                safeAccountLog('auto_relogin_failed', `自动连回失败: ${message}`, key, account.name, {
                    reason, attempt: recovery?.attempts || 0, failures: recovery?.failures || 0,
                });
                safeLog('错误', `账号 ${account.name} 自动连回失败: ${message}`, { accountId: key, accountName: account.name, reason });
                if (recovery && isReloginBudgetExhausted(cfg, recovery)) {
                    safeAccountLog('auto_relogin_blocked', '自动连回已达每日上限或连续失败熔断，请检查网络或重新扫码', key, account.name, {
                        reason, attempts: recovery.attempts, failures: recovery.failures, dailyLimit: cfg.dailyLimit,
                    });
                }
                return failed;
            }
            if (isDefinitiveWxCredentialError(error) || escalated) {
                blockCredential(key, account.name);
            }
            safeAccountLog('startup_code_refresh_failed', `启动前自动换 Code 失败: ${message}`, key, account.name);
            if (escalated) logLoginBufferRescan(key, account.name, reason, String(record?.provider || 'appstore'));
            safeLog('错误', `账号 ${account.name} 启动前自动换 Code 失败: ${message}`, {
                accountId: key,
                accountName: account.name,
            });
            return failed;
        }
    }

    function withCodeRefresh(accountId: string, reason: string, mode: CodeRefreshMode): Promise<CodeRefreshResult> {
        const key = keyOf(accountId);
        const running = codeRefreshInFlight.get(key);
        if (running) return running;
        const task = runCodeRefresh(key, reason, mode);
        codeRefreshInFlight.set(key, task);
        return task.finally(() => {
            if (codeRefreshInFlight.get(key) === task) codeRefreshInFlight.delete(key);
        });
    }

    async function refreshAccountCode(accountId: string, reason = 'manual_relogin'): Promise<boolean> {
        const result = await withCodeRefresh(accountId, reason, 'relogin');
        return result.ok && result.started;
    }

    async function refreshCodeForStartup(accountId: string): Promise<any | null> {
        const result = await withCodeRefresh(accountId, 'startup_recovery', 'startup');
        return result.ok ? result.account : null;
    }

    function scheduleKickoutRelogin(accountId: string, reason: string, details: any = {}): boolean {
        const key = keyOf(accountId);
        const cfg = getConfig();
        if (!cfg.enabled) return false;
        const account = findAccount(key);
        if (!account || !isWxPlatform(account.platform)) return false;
        let record: any;
        try { record = credentialStore.get(key); } catch { return false; }
        if (!record || !record.loginBuffer) {
            safeAccountLog('auto_relogin_unavailable', '该账号没有可复用的微信凭据，请重新扫码一次后再启用自动连回', key, account.name);
            return false;
        }
        // 雷电这类一次性票据没有刷新能力，排程只会反复失败，直接提示重扫。
        if (!getChannel(record.provider).canRefresh || !record.refreshToken) {
            safeAccountLog('auto_relogin_unavailable', '该账号的扫码渠道不支持自动续期，掉线后需要重新扫码', key, account.name, { reason });
            return false;
        }
        if (isBlocked(key)) {
            safeAccountLog('auto_relogin_blocked', '微信授权已失效，无法自动连回，请在面板重新扫码登录', key, account.name, { reason });
            return false;
        }
        // 换码请求在途时不要重复排程；pending/scheduler 守卫无法覆盖 timer 回调已启动的阶段。
        if (codeRefreshInFlight.has(key)) return true;
        if (pending.has(key) && typeof scheduler.has === 'function' && scheduler.has(reloginTaskName(key))) return true;
        const recovery = getRecovery(key);
        if (isReloginBudgetExhausted(cfg, recovery)) {
            safeAccountLog('auto_relogin_blocked', '自动连回已达每日上限或连续失败熔断，请检查网络或重新扫码', key, account.name, {
                reason, attempts: recovery.attempts, failures: recovery.failures, dailyLimit: cfg.dailyLimit,
                provider: String(record.provider || 'appstore'),
            });
            return false;
        }
        const delayMs = resolveKickoutDelayMs(cfg, recovery.attempts, now());
        const custom = isCustomDelayActive(cfg, now());
        const expectedGeneration = generation(key);
        const stillCurrent = () => isCurrent(key, expectedGeneration);
        const epoch = reloginEpoch;
        scheduler.clear(reloginTaskName(key));
        pending.set(key, { reason, details });
        scheduler.setTimeoutTask(reloginTaskName(key), delayMs, async () => {
            pending.delete(key);
            if (!stillCurrent() || !isReloginCurrent(epoch)) return;
            // Worker 未真正停机时不消耗每日预算反复重试，等后续离线事件重新排程。
            if (typeof isAccountRunning === 'function' && isAccountRunning(key)) {
                safeAccountLog('auto_relogin_skipped', '账号仍在运行，已跳过本次自动连回', key, account.name, { reason });
                return;
            }
            try {
                const ok = await refreshAccountCode(key, reason);
                if (!ok && stillCurrent() && isReloginCurrent(epoch) && !isBlocked(key)) scheduleKickoutRelogin(key, reason, details);
            } catch {
                if (stillCurrent() && isReloginCurrent(epoch) && !isBlocked(key)) scheduleKickoutRelogin(key, reason, details);
            }
        });
        // 等待期间只滚动长凭据，不提前申请 Code 或启动 Worker。
        armKeepalive(key, 'normal');
        const delayText = `${custom ? '自定义 ' : ''}${formatDelay(delayMs)}`;
        const triggerLabel = reason === 'heartbeat_timeout' ? '心跳超时断线' : '被踢下线或登录态失效';
        safeAccountLog('kickout_relogin_scheduled', `${triggerLabel}，${delayText}后自动连回（今日第 ${recovery.attempts + 1} 次）`, key, account.name, {
            reason, delayMs, attempt: recovery.attempts + 1, custom,
        });
        safeLog('系统', `账号 ${account.name} ${delayText}后自动尝试连回`, {
            accountId: key, accountName: account.name, reason, delayMs, attempt: recovery.attempts + 1,
        });
        return true;
    }

    function canAutoRelogin(accountId: string): boolean {
        const key = keyOf(accountId);
        const cfg = getConfig();
        if (!cfg.enabled) return false;
        const account = findAccount(key);
        if (!account || !isWxPlatform(account.platform)) return false;
        let record: any;
        try { record = credentialStore.get(key); } catch { return false; }
        if (!record || !record.loginBuffer) return false;
        if (!getChannel(record.provider).canRefresh || !record.refreshToken) return false;
        if (isBlocked(key)) return false;
        if (isReloginBudgetExhausted(cfg, peekRecovery(key))) return false;
        return true;
    }

    function onTerminalEvent(accountId: string, kind: string, payload: any = {}): boolean {
        const key = keyOf(accountId);
        if (kind === 'kickout') return scheduleKickoutRelogin(key, 'kickout', payload);
        // WS 400 表示旧登录态已被拒绝；heartbeat_timeout 表示旧连接已静默死亡且一次性 Code 已被消费，
        // 具备可复用微信长凭据时同样走受退避/预算/熔断保护的换新 Code 自动连回；普通 ws_close 保持既有停止策略。
        if (kind === 'ws_400') return scheduleKickoutRelogin(key, 'ws_400', payload);
        if (kind === 'disconnect' && String(payload?.source || '') === 'heartbeat_timeout') {
            return scheduleKickoutRelogin(key, 'heartbeat_timeout', payload);
        }
        return false;
    }

    function bindCredential(accountId: string): any {
        const key = keyOf(accountId);
        bumpGeneration(key);
        clearRelogin(key);
        scheduler.clear(keepaliveTaskName(key));
        keepaliveFailures.delete(key);
        preflightGovernor.resetAccount(key);
        recoveryState.delete(key);
        try { credentialStore.clearBlocked(key); } catch {}
        armKeepalive(key, 'normal');
        const account = findAccount(key);
        safeAccountLog('wx_credential_bound', '已保存微信自动连回凭据', key, account?.name || '');
        return getStatus(key);
    }

    function onManualStart(accountId: string): void {
        const key = keyOf(accountId);
        bumpGeneration(key);
        clearRelogin(key);
        // 手动启动时账号的 autoStart 可能尚未落盘；force 仅对应用宝2生效，确保新预检进入。
        armKeepalive(key, 'normal', true);
    }

    function onManualStop(accountId: string): void {
        const key = keyOf(accountId);
        bumpGeneration(key);
        clearRelogin(key);
        let record: any = null;
        try { record = credentialStore.get(key); } catch {}
        if (isAppstore2Record(record)) {
            // 应用宝2只对运行中/自动启动账号预检；手动停止后退出，下次手动启动再 force 进入。
            scheduler.clear(keepaliveTaskName(key));
            return;
        }
        // 旧应用宝保持原约定：手动停止只取消自动连回排程，长凭据仍需续期。
        armKeepalive(key, 'normal');
    }

    function forgetAccount(accountId: string): void {
        const key = keyOf(accountId);
        bumpGeneration(key);
        clearRelogin(key);
        scheduler.clear(keepaliveTaskName(key));
        keepaliveFailures.delete(key);
        preflightGovernor.resetAccount(key);
        recoveryState.delete(key);
        try { credentialStore.delete(key); } catch {}
    }

    /** 内存里出现过的账号与已持久化凭据账号的并集。 */
    function allTrackedIds(): Set<string> {
        const ids = new Set<string>([
            ...recoveryState.keys(),
            ...pending.keys(),
            ...generations.keys(),
        ]);
        try {
            for (const id of credentialStore.listAccountIds()) ids.add(id);
        } catch {}
        return ids;
    }

    function cancelReloginTasks(): void {
        // 递增 epoch 会让所有在途的自动连回在下一个检查点退出；
        // 只影响自动连回，不影响不受开关限制的启动前换 Code 与凭据保活。
        reloginEpoch += 1;
        for (const id of allTrackedIds()) clearRelogin(id);
        pending.clear();
    }

    function rescheduleAll(): number {
        const reloginEnabled = getConfig().enabled;
        if (!reloginEnabled) cancelReloginTasks();
        let count = 0;
        let ids: string[] = [];
        try { ids = credentialStore.listAccountIds(); } catch { return 0; }
        for (const id of ids) {
            const account = findAccount(id);
            if (!account || !isWxPlatform(account.platform) || isBlocked(id)) continue;
            // 旧应用宝保持原行为：关闭连回时不重新排程；应用宝2预检常开，不受连回开关影响。
            let record: any = null;
            try { record = credentialStore.get(id); } catch {}
            if (!reloginEnabled && !isAppstore2Record(record)) continue;
            if (armKeepalive(id, 'normal')) count += 1;
        }
        return count;
    }

    function getStatus(accountId: string): any {
        const key = keyOf(accountId);
        const cfg = getConfig();
        const recovery = peekRecovery(key);
        let credentialStatus: any = { bound: false, blocked: false, credentialReady: false, expiresAt: 0, lastSuccessAt: 0 };
        try { credentialStatus = credentialStore.describe(key); } catch {}
        let nextRunAt = 0;
        try {
            const snapshot = typeof scheduler.getSnapshot === 'function' ? scheduler.getSnapshot() : null;
            const task = snapshot?.tasks?.find((item: any) => item.name === reloginTaskName(key));
            nextRunAt = Number(task?.nextRunAt) || 0;
        } catch {}
        return {
            enabled: cfg.enabled,
            ...credentialStatus,
            pending: pending.has(key),
            nextRunAt,
            attempts: recovery.attempts,
            failures: recovery.failures,
            delayMinutes: cfg.delayMinutes,
            dailyLimit: cfg.dailyLimit,
            validUntil: cfg.validUntil,
        };
    }

    function shutdown(): void {
        shutdownRequested = true;
        shutdownEpoch += 1;
        cancelReloginTasks();
        for (const id of allTrackedIds()) scheduler.clear(keepaliveTaskName(id));
        keepaliveFailures.clear();
        preflightGovernor.reset();
    }

    return {
        canAutoRelogin,
        onTerminalEvent,
        scheduleKickoutRelogin,
        refreshAccountCode,
        refreshCodeForStartup,
        bindCredential,
        onManualStart,
        onManualStop,
        forgetAccount,
        rescheduleAll,
        getStatus,
        shutdown,
    };
}

module.exports = { createWxKickoutRecoveryService };
