export {};

import type { NotificationTypes, PushNotificationCandidate, PushNotificationType } from '../config/notification-types';

const { normalizeNotificationTypes } = require('../config/notification-types');
const { isPushChannelUnconfigured, normalizePushFormat, normalizePushParams, validatePushChannelConfig } = require('../config/push-channels');
const { claimNotificationDedupeKey } = require('../services/notification-dedupe');
const { formatSystemDateTime24 } = require('../utils/utils');

interface ReloginReminderOptions {
    store: any;
    sendPushooMessage: (payload: any) => Promise<any>;
    log: (tag: string, msg: string, extra?: any) => void;
    /** 相邻两条通知的最小发送间隔（毫秒）；测试可传 0。 */
    sendIntervalMs?: number;
    /** 随机抖动上限（毫秒），避免固定节奏触发风控。 */
    sendJitterMs?: number;
    sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_PUSH_SEND_INTERVAL_MS = 4000;
const DEFAULT_PUSH_SEND_JITTER_MS = 2000;

interface OfflineReminderPayload {
    accountId?: string;
    accountName?: string;
    reason?: string;
    offlineMs?: number;
    detail?: string;
}

interface PushPayload {
    candidates?: PushNotificationCandidate[];
    title?: string;
    content?: string;
    accountId?: string;
    accountName?: string;
    logLabel?: string;
}

function createReloginReminderService(options: ReloginReminderOptions) {
    const {
        store,
        sendPushooMessage,
        log,
        sendIntervalMs = DEFAULT_PUSH_SEND_INTERVAL_MS,
        sendJitterMs = DEFAULT_PUSH_SEND_JITTER_MS,
        sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    } = options;

    // 所有通知共用同一条串行发送队列：相邻两条之间保持最小间隔并带随机抖动，
    // 避免日报、活动提醒、账号事件等同一时刻触发时挤在一起触发推送渠道限流/风控。
    let sendQueue: Promise<any> = Promise.resolve();
    let nextAllowedSendAt = 0;
    let loggedUnconfiguredSkip = false;

    function logUnconfiguredSkipOnce() {
        if (loggedUnconfiguredSkip) return;
        loggedUnconfiguredSkip = true;
        log('系统', '未配置推送渠道，已跳过推送提醒（可在设置中配置推送方式）');
    }

    function enqueuePush<T>(task: () => Promise<T>): Promise<T> {
        const run = sendQueue.then(async () => {
            const waitMs = nextAllowedSendAt - Date.now();
            if (waitMs > 0) await sleep(waitMs);
            try {
                return await task();
            } finally {
                const jitter = sendJitterMs > 0 ? Math.floor(Math.random() * sendJitterMs) : 0;
                nextAllowedSendAt = Date.now() + Math.max(0, sendIntervalMs) + jitter;
            }
        });
        sendQueue = run.catch(() => {});
        return run;
    }

    function getOfflineAutoDeleteMs(): number {
        const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
        const sec = Math.max(0, Number.parseInt(cfg?.offlineDeleteSec, 10) || 0);
        return sec === 0 ? Infinity : sec * 1000;
    }

    function resolvePushChannel(): {
        ok: true;
        channel: string;
        endpoint: string;
        token: string;
        secret: string;
        smtpHost: string;
        smtpPort: number;
        smtpUser: string;
        smtpPass: string;
        senderName: string;
        recipientEmail: string;
        params: Record<string, string>;
        pushFormat: string;
    } | { ok: false; skipped: true; reason: string } | { ok: false; skipped: false; reason: string } {
        const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
        if (!cfg || isPushChannelUnconfigured(cfg)) return { ok: false, skipped: true, reason: '未配置推送渠道' };

        const channel = String(cfg.channel || '').trim().toLowerCase();
        const endpoint = String(cfg.endpoint || '').trim();
        const token = String(cfg.token || '').trim();
        const secret = String(cfg.secret || '').trim();
        const smtpHost = String(cfg.smtpHost || '').trim();
        const smtpPort = Number.parseInt(cfg.smtpPort, 10) || 465;
        const smtpUser = String(cfg.smtpUser || '').trim();
        const smtpPass = String(cfg.smtpPass || '').trim();
        const senderName = String(cfg.senderName || '').trim();
        const recipientEmail = String(cfg.recipientEmail || '').trim();
        const params = normalizePushParams(cfg.params);
        const validationError = validatePushChannelConfig({
            ...cfg,
            channel,
            endpoint,
            token,
            params,
            smtpHost,
            smtpUser,
            smtpPass,
            recipientEmail,
        });
        if (validationError) return { ok: false, skipped: false, reason: validationError };
        return {
            ok: true,
            channel,
            pushFormat: normalizePushFormat(channel, cfg.pushFormat),
            endpoint,
            token,
            secret,
            smtpHost,
            smtpPort,
            smtpUser,
            smtpPass,
            senderName,
            recipientEmail,
            params,
        };
    }

    function selectAllowedCandidate(payload: PushPayload, types: NotificationTypes): PushNotificationCandidate | null {
        const candidates = Array.isArray(payload.candidates) && payload.candidates.length
            ? payload.candidates
            : [{ title: payload.title, content: payload.content }];
        for (const candidate of candidates) {
            if (!candidate) continue;
            if (candidate.type && !Object.hasOwn(types, candidate.type)) continue;
            if (candidate.type && types[candidate.type as PushNotificationType] !== true) continue;
            if (!candidate.title && !candidate.content && !payload.title && !payload.content) continue;
            return candidate;
        }
        return null;
    }

    function sendConfiguredPush(payload: PushPayload = {}): Promise<void> {
        const accountId = String(payload.accountId || '').trim();
        const accountName = String(payload.accountName || '').trim();
        const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
        const types = normalizeNotificationTypes(cfg?.notificationTypes);
        const notification = selectAllowedCandidate(payload, types);
        if (!notification) return Promise.resolve();
        const baseTitle = String(notification.title || payload.title || '').trim();
        const content = String(notification.content || payload.content || '').trim();
        const title = accountName ? `${baseTitle} ${accountName}` : baseTitle;
        const logLabel = String(payload.logLabel || '事件提醒').trim() || '事件提醒';
        const initialChannelCfg = resolvePushChannel();
        if (initialChannelCfg.ok === false && initialChannelCfg.skipped) {
            logUnconfiguredSkipOnce();
            return Promise.resolve();
        }
        if (notification.dedupeKey) {
            const dedupeKey = `${accountId || 'global'}:${notification.dedupeKey}`;
            if (!claimNotificationDedupeKey(dedupeKey)) return Promise.resolve();
        }
        return enqueuePush(async () => {
            try {
                const channelCfg = resolvePushChannel();
                if (channelCfg.ok === false) {
                    if (channelCfg.skipped) {
                        logUnconfiguredSkipOnce();
                    } else {
                        log('错误', channelCfg.reason);
                    }
                    return;
                }
                loggedUnconfiguredSkip = false;
                if (!title || !content) {
                    log('错误', '推送标题或内容为空');
                    return;
                }
                const result = await sendPushooMessage({
                    channel: channelCfg.channel,
                    endpoint: channelCfg.endpoint,
                    token: channelCfg.token,
                    secret: channelCfg.secret,
                    smtpHost: channelCfg.smtpHost,
                    smtpPort: channelCfg.smtpPort,
                    smtpUser: channelCfg.smtpUser,
                    smtpPass: channelCfg.smtpPass,
                    senderName: channelCfg.senderName,
                    recipientEmail: channelCfg.recipientEmail,
                    params: channelCfg.params,
                    format: channelCfg.pushFormat,
                    title,
                    content,
                });
                if (result?.ok) {
                    const fallbackHint = result.fallbackUsed ? '（目标格式发送失败，已回退纯文本）' : '';
                    log('系统', `${logLabel}发送成功${fallbackHint}: ${accountName || accountId || title}`);
                } else {
                    log('错误', `${logLabel}发送失败: ${result?.msg || 'unknown'}`);
                }
            } catch (e: any) {
                log('错误', `${logLabel}发送异常: ${e.message}`);
            }
        });
    }

    async function triggerOfflineReminder(payload: OfflineReminderPayload = {}): Promise<void> {
        try {
            const accountId = String(payload.accountId || '').trim();
            const accountName = String(payload.accountName || '').trim();
            const reason = String(payload.reason || 'unknown');
            const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
            if (!cfg || isPushChannelUnconfigured(cfg)) {
                logUnconfiguredSkipOnce();
                return;
            }

            const types = normalizeNotificationTypes(cfg.notificationTypes);
            if (types.offline !== true) {
                return;
            }

            log('系统', `触发下线提醒: 账号=${accountName || accountId}, 原因=${reason}`, { accountId, accountName, reason });

            const displayName = accountName || (accountId ? `账号 ${accountId}` : '账号');
            const customTitle = String(cfg.title || '').trim();
            const baseTitle = customTitle || `${displayName}已下线`;
            const channel = String(cfg.channel || '').trim().toLowerCase();
            const customContent = channel === 'smtp'
                ? String(cfg.emailContent || '').trim()
                : String(cfg.msg || '').trim();
            const content = customContent || buildDefaultOfflineContent(payload);

            await sendConfiguredPush({
                candidates: [{ type: 'offline', title: baseTitle, content }],
                accountId,
                accountName: customTitle ? accountName : '',
                logLabel: '下线提醒',
            });
        } catch (e: any) {
            log('错误', `下线提醒发送异常: ${e.message}`);
        }
    }

    return { getOfflineAutoDeleteMs, triggerOfflineReminder, sendConfiguredPush };
}

function lastLines(text: string, maxLines: number = 3): string[] {
    return String(text || '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .slice(-maxLines);
}

function describeOfflineReason(payload: OfflineReminderPayload): string {
    const reason = String(payload.reason || 'unknown');
    const detailLines = lastLines(String(payload.detail || ''), 3);
    if (reason === 'offline_timeout') {
        const minutes = Math.round((Number(payload.offlineMs) || 0) / 60000);
        return minutes > 0 ? `持续离线 ${minutes} 分钟` : '持续离线超时';
    }
    if (reason.startsWith('kickout:')) {
        const rest = reason.slice('kickout:'.length).trim();
        const body = detailLines.length ? detailLines.join('\n') : rest;
        return body ? `被踢下线：${body}` : '被踢下线';
    }
    if (reason.startsWith('disconnect:')) {
        const meta = reason.slice('disconnect:'.length).trim();
        const body = detailLines.length ? detailLines.join('\n') : meta;
        if (body === '连接已断开') return '连接已断开';
        return body ? `连接断开：${body}` : '连接断开';
    }
    if (detailLines.length) return detailLines.join('\n');
    return reason;
}

function buildDefaultOfflineContent(payload: OfflineReminderPayload): string {
    const offlineMs = Math.max(0, Number(payload.offlineMs) || 0);
    const offlineAt = offlineMs > 0 ? Date.now() - offlineMs : Date.now();
    return `下线时间：${formatSystemDateTime24(offlineAt)}\n下线原因：${describeOfflineReason(payload)}`;
}

module.exports = { createReloginReminderService, DEFAULT_PUSH_SEND_INTERVAL_MS, DEFAULT_PUSH_SEND_JITTER_MS };
