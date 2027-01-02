export {};

export const PUSH_CHANNEL_NONE = 'none';

export const PUSHOO_CHANNELS = new Set([
    'smtp', 'webhook', 'qmsg', 'serverchan', 'pushplus', 'pushplushxtrip',
    'dingtalk', 'wecom', 'bark', 'gocqhttp', 'onebot', 'atri',
    'pushdeer', 'igot', 'telegram', 'feishu', 'ifttt', 'wecombot',
    'discord', 'wxpusher', 'meow',
    'gotify', 'ntfy', 'pushme', 'wxpusherspt', 'wpush', 'opush', 'openilink',
    'synologychat', 'weplusbot', 'aibotk', 'chronocat', 'qywxam', 'meowpush',
]);

/** 推送正文格式：默认纯文本，Markdown/HTML 失败可降级回纯文本。 */
export type PushMessageFormat = 'text' | 'markdown' | 'html' | 'card';

export const DEFAULT_PUSH_FORMAT: PushMessageFormat = 'text';

/** 各渠道原生支持的正文格式；未登记的渠道一律只发纯文本。 */
export const PUSH_CHANNEL_FORMATS: Record<string, PushMessageFormat[]> = {
    smtp: ['text', 'html'],
    webhook: ['text', 'markdown', 'html'],
    qmsg: ['text'],
    serverchan: ['text', 'markdown'],
    pushplus: ['text', 'markdown', 'html'],
    pushplushxtrip: ['text', 'html'],
    dingtalk: ['text', 'markdown', 'card'],
    // 企业微信模板卡片强制要求带跳转 URL，这里按“不主动放链接”的要求不开放卡片。
    wecom: ['text', 'markdown'],
    bark: ['text', 'markdown'],
    gocqhttp: ['text'],
    onebot: ['text'],
    atri: ['text'],
    pushdeer: ['text', 'markdown'],
    igot: ['text'],
    telegram: ['text', 'markdown', 'html'],
    feishu: ['text', 'card'],
    ifttt: ['text'],
    wecombot: ['text', 'markdown'],
    discord: ['text', 'markdown', 'card'],
    wxpusher: ['text', 'markdown', 'html'],
    meow: ['text', 'html'],
    gotify: ['text', 'markdown'],
    ntfy: ['text', 'markdown'],
    pushme: ['text', 'markdown', 'html'],
    wxpusherspt: ['text', 'markdown', 'html'],
    wpush: ['text', 'markdown', 'html'],
    opush: ['text', 'markdown'],
    openilink: ['text'],
    synologychat: ['text', 'markdown'],
    weplusbot: ['text', 'html'],
    aibotk: ['text'],
    chronocat: ['text', 'markdown'],
    qywxam: ['text', 'markdown'],
    meowpush: ['text'],
};

const PUSH_MESSAGE_FORMATS = new Set<PushMessageFormat>(['text', 'markdown', 'html', 'card']);

export function getPushChannelFormats(channel: unknown): PushMessageFormat[] {
    const key = String(channel || '').trim().toLowerCase();
    const formats = PUSH_CHANNEL_FORMATS[key];
    return formats ? [...formats] : [DEFAULT_PUSH_FORMAT];
}

export function normalizePushFormat(channel: unknown, value: unknown): PushMessageFormat {
    const formats = getPushChannelFormats(channel);
    const normalized = String(value ?? '').trim().toLowerCase() as PushMessageFormat;
    return formats.includes(normalized) ? normalized : DEFAULT_PUSH_FORMAT;
}

export function isPushMessageFormat(value: unknown): value is PushMessageFormat {
    return typeof value === 'string' && PUSH_MESSAGE_FORMATS.has(value as PushMessageFormat);
}

export function normalizePushParams(input: unknown): Record<string, string> {
    const src: Record<string, any> = (input && typeof input === 'object' && !Array.isArray(input)) ? input as Record<string, any> : {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(src)) {
        if (value === undefined || value === null) continue;
        const text = String(value).trim();
        if (text) out[key] = text;
    }
    return out;
}

/** 判断推送渠道是否未配置（显式选择 none 或所有渠道凭据/目标字段均为空）。 */
export function isPushChannelUnconfigured(payload: Record<string, any> = {}): boolean {
    const channel = String(payload?.channel || '').trim().toLowerCase();
    if (!channel || channel === PUSH_CHANNEL_NONE) return true;
    const endpoint = String(payload?.endpoint || '').trim();
    const token = String(payload?.token || '').trim();
    const secret = String(payload?.secret || '').trim();
    const smtpHost = String(payload?.smtpHost || '').trim();
    const smtpUser = String(payload?.smtpUser || '').trim();
    const smtpPass = String(payload?.smtpPass || '').trim();
    const recipientEmail = String(payload?.recipientEmail || '').trim();
    const params = normalizePushParams(payload?.params);
    return !endpoint && !token && !secret && !smtpHost && !smtpUser && !smtpPass && !recipientEmail && Object.keys(params).length === 0;
}

/** 返回不完整原因；空串表示配置完整。旧的单渠道字段和新渠道的 params 字段都在这校验。 */
export function validatePushChannelConfig(payload: Record<string, any> = {}): string {
    const channel = String(payload.channel || '').trim().toLowerCase();
    const endpoint = String(payload.endpoint || '').trim();
    const token = String(payload.token || '').trim();
    const smtpHost = String(payload.smtpHost || '').trim();
    const smtpUser = String(payload.smtpUser || '').trim();
    const smtpPass = String(payload.smtpPass || '').trim();
    const recipientEmail = String(payload.recipientEmail || '').trim();
    const params = normalizePushParams(payload.params);
    if (!channel) return '推送渠道不能为空';
    if (channel === PUSH_CHANNEL_NONE) return '当前未启用推送渠道';
    if (channel === 'smtp') {
        if (!smtpHost || !smtpUser || !smtpPass || !recipientEmail) {
            return 'SMTP 邮件需要填写服务器地址、邮箱账号、授权码和收件人邮箱';
        }
        return '';
    }
    if (channel === 'webhook') return endpoint ? '' : 'Webhook 渠道需要填写接口地址';
    if (channel === 'dingtalk') return (endpoint || token) ? '' : '钉钉渠道需要填写 Webhook 地址';
    switch (channel) {
        case 'gotify':
            return endpoint && token ? '' : 'Gotify 需要填写服务器地址和 Token';
        case 'ntfy':
            return params.topic ? '' : 'Ntfy 需要填写 Topic';
        case 'pushme':
            return token ? '' : 'PushMe 需要填写 Push Key';
        case 'wxpusherspt':
            return token ? '' : 'WxPusher 极简推送需要填写 SPT';
        case 'wpush':
            return token ? '' : 'WPush 需要填写 API Key';
        case 'opush':
            return token ? '' : 'Opush 需要填写推送 Key';
        case 'openilink':
            return token ? '' : 'OpeniLink 需要填写 App Token';
        case 'synologychat':
            return endpoint ? '' : 'Synology Chat 需要填写 Webhook 地址';
        case 'weplusbot':
            return token ? '' : '微加机器人需要填写用户令牌';
        case 'aibotk':
            return token && params.type && params.name ? '' : '智能微秘书需要填写 ApiKey、发送目标和名称';
        case 'chronocat':
            return endpoint && token && params.qq ? '' : 'Chronocat 需要填写地址、Token 和 QQ 目标';
        case 'qywxam':
            return params.corpId && params.corpSecret && params.touser && params.agentId
                ? '' : '企业微信应用消息需要填写 CorpID、CorpSecret、成员 ID 和 AgentID';
        case 'meowpush':
            if (!token) return '喵Push 需要填写推送密钥';
            if (!token.startsWith('mp')) return '喵Push 推送密钥需以 mp 开头';
            return '';
        default:
            return token ? '' : '当前推送渠道需要填写 Token';
    }
}

module.exports = {
    PUSH_CHANNEL_NONE,
    PUSHOO_CHANNELS,
    DEFAULT_PUSH_FORMAT,
    PUSH_CHANNEL_FORMATS,
    getPushChannelFormats,
    normalizePushFormat,
    isPushMessageFormat,
    normalizePushParams,
    isPushChannelUnconfigured,
    validatePushChannelConfig,
};
