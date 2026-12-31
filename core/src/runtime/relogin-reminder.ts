export {};

const { normalizePushParams, validatePushChannelConfig } = require('../config/push-channels');

interface ReloginReminderOptions {
    store: any;
    sendPushooMessage: (payload: any) => Promise<any>;
    log: (tag: string, msg: string, extra?: any) => void;
}

interface OfflineReminderPayload {
    accountId?: string;
    accountName?: string;
    reason?: string;
    offlineMs?: number;
}

function createReloginReminderService(options: ReloginReminderOptions) {
    const { store, sendPushooMessage, log } = options;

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
    } | { ok: false; reason: string } {
        const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
        if (!cfg) return { ok: false, reason: '未找到下线提醒配置' };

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
        if (!channel) return { ok: false, reason: '下线提醒配置不完整' };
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
        if (validationError) return { ok: false, reason: validationError };
        return { ok: true, channel, endpoint, token, secret, smtpHost, smtpPort, smtpUser, smtpPass, senderName, recipientEmail, params };
    }

    async function sendConfiguredPush(payload: { title?: string; content?: string; accountId?: string; accountName?: string; logLabel?: string } = {}): Promise<void> {
        const accountId = String(payload.accountId || '').trim();
        const accountName = String(payload.accountName || '').trim();
        const baseTitle = String(payload.title || '').trim();
        const content = String(payload.content || '').trim();
        const title = accountName ? `${baseTitle} ${accountName}` : baseTitle;
        const logLabel = String(payload.logLabel || '事件提醒').trim() || '事件提醒';
        try {
            const channelCfg = resolvePushChannel();
            if (channelCfg.ok === false) {
                log('错误', channelCfg.reason);
                return;
            }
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
                title,
                content,
            });
            if (result?.ok) {
                log('系统', `${logLabel}发送成功: ${accountName || accountId || title}`);
            } else {
                log('错误', `${logLabel}发送失败: ${result?.msg || 'unknown'}`);
            }
        } catch (e: any) {
            log('错误', `${logLabel}发送异常: ${e.message}`);
        }
    }

    async function triggerOfflineReminder(payload: OfflineReminderPayload = {}): Promise<void> {
        try {
            const accountId = String(payload.accountId || '').trim();
            const accountName = String(payload.accountName || '').trim();
            const reason = String(payload.reason || 'unknown');
            log('系统', `触发下线提醒: 账号=${accountName || accountId}, 原因=${reason}`, { accountId, accountName, reason });

            const cfg = store.getOfflineReminder ? store.getOfflineReminder() : null;
            if (!cfg) {
                log('错误', '未找到下线提醒配置');
                return;
            }

            const baseTitle = String(cfg.title || '账号下线提醒').trim();
            const channel = String(cfg.channel || '').trim().toLowerCase();
            const content = (channel === 'smtp' && String(cfg.emailContent || '').trim())
                ? String(cfg.emailContent).trim()
                : String(cfg.msg || '账号下线').trim();
            if (!baseTitle || !content) {
                log('错误', '下线提醒配置不完整');
                return;
            }

            await sendConfiguredPush({ title: baseTitle, content, accountId, accountName, logLabel: '下线提醒' });
        } catch (e: any) {
            log('错误', `下线提醒发送异常: ${e.message}`);
        }
    }

    return { getOfflineAutoDeleteMs, triggerOfflineReminder, sendConfiguredPush };
}

module.exports = { createReloginReminderService };
