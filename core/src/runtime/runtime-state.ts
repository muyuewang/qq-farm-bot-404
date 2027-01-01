export {};
const { EventEmitter } = require('node:events');
const { getRuntimeConfig } = require('../config/config');
const { createModuleLogger } = require('../services/logger');
const { getTodayKey, loadPersistedStats } = require('../services/stats');
const { formatSystemDateTime24 } = require('../utils/utils');

interface RuntimeStateOptions {
    store: any;
    operationKeys?: string[];
}

interface LogEntry {
    time: string;
    tag: string;
    msg: string;
    meta: Record<string, any>;
    ts: number;
    _searchText?: string;
    [key: string]: any;
}

interface AccountLogEntry {
    time: string;
    action: string;
    msg: string;
    accountId: string;
    accountName: string;
    [key: string]: any;
}

interface LogFilters {
    keyword?: string;
    tag?: string;
    module?: string;
    event?: string;
    isWarn?: boolean | string;
    timeFrom?: string;
    timeTo?: string;
}

function createRuntimeState(options: RuntimeStateOptions) {
    const {
        store,
        operationKeys = [],
    } = options;

    const workers: Record<string, any> = {};
    const globalLogs: LogEntry[] = [];
    const accountLogs: AccountLogEntry[] = [];
    const runtimeEvents = new EventEmitter();
    let configRevision = Date.now();
    const runtimeLogger = createModuleLogger('runtime');

    function nextConfigRevision(): number {
        configRevision += 1;
        return configRevision;
    }

    function buildConfigSnapshotForAccount(accountId: string): any {
        const { ui: _ui, ...accountConfig } = store.getConfigSnapshot(accountId);
        const offlineReminder = store.getOfflineReminder ? store.getOfflineReminder() : null;
        return {
            ...accountConfig,
            notificationTypes: offlineReminder?.notificationTypes,
            notificationSettings: offlineReminder?.notificationSettings,
            systemTimeZone: getRuntimeConfig().timeZone,
            systemServerUrl: getRuntimeConfig().serverUrl,
            systemClientVersion: getRuntimeConfig().clientVersion,
            systemWxClientVersion: getRuntimeConfig().wxClientVersion,
            systemDeviceInfo: getRuntimeConfig().deviceInfo,
            __revision: configRevision,
        };
    }

    function log(tag: string, msg: string, extra: Record<string, any> = {}): void {
        const time = formatSystemDateTime24();
        const level = tag === '错误' ? 'error' : 'info';
        runtimeLogger[level](msg, { tag, ...extra });
        const moduleName = (tag === '系统' || tag === '错误') ? 'system' : '';
        const entry: LogEntry = {
            time,
            tag,
            msg,
            meta: moduleName ? { module: moduleName } : {},
            ts: Date.now(),
            ...extra,
        };
        entry._searchText = `${entry.msg || ''} ${entry.tag || ''} ${JSON.stringify(entry.meta || {})}`.toLowerCase();
        globalLogs.push(entry);
        if (globalLogs.length > 1000) globalLogs.shift();
        runtimeEvents.emit('log', entry);
    }

    function addAccountLog(action: string, msg: string, accountId = '', accountName = '', extra: Record<string, any> = {}): void {
        const entry: AccountLogEntry = {
            time: formatSystemDateTime24(),
            action,
            msg,
            accountId: accountId ? String(accountId) : '',
            accountName: accountName || '',
            ...extra,
        };
        accountLogs.push(entry);
        if (accountLogs.length > 300) accountLogs.shift();
        runtimeEvents.emit('account_log', entry);
    }

    function normalizeStatusForPanel(data: any, accountId: string, accountName: string): any {
        const src = (data && typeof data === 'object') ? data : {};
        const ops = (src.operations && typeof src.operations === 'object') ? { ...src.operations } : {};
        for (const k of operationKeys) {
            if (ops[k] === undefined || ops[k] === null || Number.isNaN(Number(ops[k]))) {
                ops[k] = 0;
            } else {
                ops[k] = Number(ops[k]);
            }
        }
        return {
            ...src,
            accountId,
            accountName,
            operations: ops,
        };
    }

    function buildDefaultOperations(): Record<string, number> {
        const ops: Record<string, number> = {};
        for (const k of operationKeys) ops[k] = 0;
        return ops;
    }

    function buildDefaultStatus(accountId: string): any {
        const id = String(accountId || '');
        const operations = buildDefaultOperations();
        let totalSteal = 0;

        if (id) {
            const saved = loadPersistedStats(id);
            const todayKey = getTodayKey();
            if (saved) {
                if (saved.date === todayKey && saved.operations) {
                    for (const k of operationKeys) {
                        if (saved.operations[k] !== undefined) {
                            operations[k] = Number(saved.operations[k]) || 0;
                        }
                    }
                }
                if (typeof saved.totalSteal === 'number') {
                    totalSteal = saved.totalSteal;
                }
            }
        }

        return {
            connection: { connected: false },
            status: { name: '', level: 0, gold: 0, exp: 0, platform: 'qq' },
            uptime: 0,
            operations,
            totalSteal,
            sessionExpGained: 0,
            sessionGoldGained: 0,
            sessionCouponGained: 0,
            lastExpGain: 0,
            lastGoldGain: 0,
            limits: {},
            wsError: null,
            automation: store.getAutomation(accountId),
            preferredSeed: store.getPreferredSeed(accountId),
            expProgress: { current: 0, needed: 0, level: 0 },
            configRevision,
            accountId: id,
        };
    }

    function filterLogs(list: LogEntry[], filters: LogFilters = {}): LogEntry[] {
        const f = filters || {};
        const keyword = String(f.keyword || '').trim().toLowerCase();
        const keywordTerms = keyword ? keyword.split(/\s+/).filter(Boolean) : [];
        const tag = String(f.tag || '').trim();
        const moduleName = String(f.module || '').trim();
        const eventName = String(f.event || '').trim();
        const isWarn = f.isWarn;
        const timeFromMs = f.timeFrom ? Date.parse(String(f.timeFrom)) : Number.NaN;
        const timeToMs = f.timeTo ? Date.parse(String(f.timeTo)) : Number.NaN;
        return (list || []).filter((l) => {
            const logMs = Number(l && l.ts) || Date.parse(String((l && l.time) || ''));
            if (Number.isFinite(timeFromMs) && Number.isFinite(logMs) && logMs < timeFromMs) return false;
            if (Number.isFinite(timeToMs) && Number.isFinite(logMs) && logMs > timeToMs) return false;
            if (tag && String(l.tag || '') !== tag) return false;
            if (moduleName) {
                // 日志的模块信息多数落在 tag 上（meta.module 常为空），按 tag 归一化后一起匹配，
                // 否则「按模块筛选」对农场/牧场/任务等日志几乎全部筛不出来。
                const logModule = String((l.meta || {}).module || '');
                const logTag = String(l.tag || '');
                const TAG_MODULE: Record<string, string> = {
                    '农场': 'farm', '好友': 'friend', '仓库': 'warehouse',
                    '牧场': 'ranch', '任务': 'task', '系统': 'system', '错误': 'system',
                    'QQ机器人': 'qqbot',
                };
                const tagModule = TAG_MODULE[logTag] || '';
                const modules = String(moduleName).split(',').map(part => part.trim()).filter(Boolean);
                const matched = modules.some((name) => {
                    if (name === 'system') return logModule === 'system' || tagModule === 'system';
                    return logModule === name || tagModule === name;
                });
                if (!matched) return false;
            }
            if (eventName && String((l.meta || {}).event || '') !== eventName) return false;
            if (isWarn !== undefined && isWarn !== null && String(isWarn) !== '') {
                const expected = String(isWarn) === '1' || String(isWarn).toLowerCase() === 'true';
                if (!!l.isWarn !== expected) return false;
            }
            if (keywordTerms.length > 0) {
                const text = String(l._searchText || `${l.msg || ''} ${l.tag || ''}`).toLowerCase();
                for (const term of keywordTerms) {
                    if (!text.includes(term)) return false;
                }
            }
            return true;
        });
    }

    return {
        workers,
        globalLogs,
        accountLogs,
        runtimeEvents,
        nextConfigRevision,
        buildConfigSnapshotForAccount,
        log,
        addAccountLog,
        normalizeStatusForPanel,
        buildDefaultStatus,
        filterLogs,
    };
}

/**
 * 按当前服务器时刻刷新缓存状态里的下次检查剩余时间。
 * worker 每 3 秒同步一次快照，期间前端重新订阅或轮询 /api/status 时若直接返回旧 remainSec，
 * 会出现 1~3 秒的倒计时回跳；利用同机下发的 nextRunAt 实时重算可消除陈旧偏移。
 */
function refreshStatusNextChecks(status: any, nowMs: number = Date.now()): any {
    if (!status || typeof status !== 'object') return status;
    if (!status.connection?.connected) return status;
    const raw = status.nextChecks;
    if (!raw || typeof raw !== 'object') return status;

    const farmNextRunAt = Number(raw.farmNextRunAt || 0);
    const friendNextRunAt = Number(raw.friendNextRunAt || 0);
    if (!(farmNextRunAt > 0) && !(friendNextRunAt > 0)) return status;

    const nextChecks: Record<string, any> = { ...raw };
    if (farmNextRunAt > 0) {
        const farmRemainMs = Math.max(0, farmNextRunAt - nowMs);
        nextChecks.farmRemainMs = farmRemainMs;
        nextChecks.farmRemainSec = Math.max(0, Math.ceil(farmRemainMs / 1000));
    }
    if (friendNextRunAt > 0) {
        const friendRemainMs = Math.max(0, friendNextRunAt - nowMs);
        const friendRemainSec = Math.max(0, Math.ceil(friendRemainMs / 1000));
        const helpOff = raw.helpDisabled === true || Number(raw.helpRemainSec) < 0;
        const stealOff = raw.stealDisabled === true || Number(raw.stealRemainSec) < 0;
        nextChecks.friendRemainMs = friendRemainMs;
        nextChecks.friendRemainSec = friendRemainSec;
        nextChecks.helpRemainMs = helpOff ? -1 : friendRemainMs;
        nextChecks.helpRemainSec = helpOff ? -1 : friendRemainSec;
        nextChecks.stealRemainMs = stealOff ? -1 : friendRemainMs;
        nextChecks.stealRemainSec = stealOff ? -1 : friendRemainSec;
    }

    return {
        ...status,
        nextChecks,
    };
}

module.exports = {
    createRuntimeState,
    refreshStatusNextChecks,
};
