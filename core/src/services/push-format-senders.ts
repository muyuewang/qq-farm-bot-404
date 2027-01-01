export {};
/**
 * 将原先依赖 pushoo 固定格式的渠道改为项目内直连，以便按所选格式发送并支持失败降级。
 * 所有函数返回与 push.ts 归一化流程兼容的对象：成功 code=0，失败带 error。
 */
const axios = require('axios').default;
const { composeMarkdownTitle, escapeHtml, renderTelegramHtml, renderTelegramMarkdown } = require('./push-format');

function okResult(data: any, msg = 'ok') {
    return { code: '0', msg, data };
}

function failResult(message: string, data: any = null) {
    return { code: 'error', msg: message, error: { message }, data };
}

function assertRequiredText(name: string, value: any): string {
    const text = String(value || '').trim();
    if (!text) throw new Error(`${name} 不能为空`);
    return text;
}

function clampText(text: unknown, max: number): string {
    const chars = Array.from(String(text ?? ''));
    if (chars.length <= max) return chars.join('');
    return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

async function sendWebhookMessage(payload: any) {
    const endpoint = assertRequiredText('Webhook 接口地址', payload.endpoint);
    const body: Record<string, any> = { title: payload.title, content: payload.content };
    if (payload.token) body.token = payload.token;
    const response = await axios.post(endpoint, body);
    return okResult(response.data);
}

async function sendPushPlusMessage(payload: any) {
    const token = assertRequiredText('Push Plus Token', payload.token);
    const template = payload.format === 'html' ? 'html' : payload.format === 'markdown' ? 'markdown' : 'txt';
    const response = await axios.post('https://www.pushplus.plus/send', {
        token,
        title: payload.title,
        content: payload.content,
        template,
    });
    const data = response.data || {};
    return Number(data.code) === 200 ? okResult(data) : failResult(String(data.msg || data.message || 'Push Plus 推送失败'), data);
}

async function sendPushPlusHxtripMessage(payload: any) {
    const token = assertRequiredText('Push Plus Hxtrip Token', payload.token);
    // 该服务最稳定的模板是 html；纯文本模式同样用 html 模板承载，只做转义和换行保留。
    const content = payload.format === 'html'
        ? payload.content
        : `<div style="white-space:pre-wrap;">${escapeHtml(payload.rawContent)}</div>`;
    const response = await axios.post('http://pushplus.hxtrip.com/send', {
        token,
        title: payload.title,
        content,
        template: 'html',
    });
    const data = response.data || {};
    const code = Number(data.code);
    return (code === 200 || code === 0) ? okResult(data) : failResult(String(data.msg || data.message || 'Push Plus Hxtrip 推送失败'), data);
}

async function sendPushDeerMessage(payload: any) {
    const token = assertRequiredText('PushDeer PushKey', payload.token);
    const response = await axios.post('https://api2.pushdeer.com/message/push', {
        pushkey: token,
        text: payload.title,
        desp: payload.content,
        type: payload.format === 'markdown' ? 'markdown' : 'text',
    });
    const data = response.data || {};
    return Number(data.code) === 0 ? okResult(data) : failResult(String(data.error || data.msg || 'PushDeer 推送失败'), data);
}

async function sendWxPusherMessage(payload: any) {
    const token = assertRequiredText('WxPusher Token', payload.token);
    const [appTokenRaw, topicIdsRaw] = token.split('#');
    const appToken = String(appTokenRaw || '').trim();
    if (!appToken || !topicIdsRaw) throw new Error('WxPusher Token 需要 appToken#topicId');
    const topicIds = String(topicIdsRaw).split(',').map(item => Number(item.trim())).filter(id => Number.isFinite(id) && id > 0);
    if (!topicIds.length) throw new Error('WxPusher Token 缺少有效的 topicId');
    const contentType = payload.format === 'html' ? 2 : payload.format === 'markdown' ? 3 : 1;
    const response = await axios.post('https://wxpusher.zjiecode.com/api/send/message', {
        appToken,
        content: payload.content,
        summary: payload.title,
        contentType,
        topicIds,
    });
    const data = response.data || {};
    return Number(data.code) === 1000 ? okResult(data) : failResult(String(data.msg || data.message || 'WxPusher 推送失败'), data);
}

async function sendTelegramMessage(payload: any) {
    const token = assertRequiredText('Telegram Token', payload.token);
    const [botToken, chatId] = token.split('#');
    if (!botToken || !chatId) throw new Error('Telegram Token 需要 botToken#chatId');
    let text: string;
    let parseMode: string | undefined;
    if (payload.format === 'html') {
        text = renderTelegramHtml(payload.title, payload.rawContent);
        parseMode = 'HTML';
    } else if (payload.format === 'markdown') {
        text = renderTelegramMarkdown(payload.title, payload.rawContent);
        parseMode = 'MarkdownV2';
    } else {
        text = payload.title ? `${payload.title}\n\n${payload.rawContent}` : payload.rawContent;
    }
    const body: Record<string, any> = { chat_id: chatId, text };
    if (parseMode) body.parse_mode = parseMode;
    const response = await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, body);
    const data = response.data || {};
    return data.ok === true ? okResult(data) : failResult(String(data.description || 'Telegram 推送失败'), data);
}

function resolveDiscordWebhookUrl(token: string): string {
    if (/^https?:\/\//i.test(token)) return token;
    return `https://discord.com/api/webhooks/${token.replace(/#/, '/')}`;
}

async function sendDiscordMessage(payload: any) {
    const token = assertRequiredText('Discord Webhook', payload.token);
    const url = resolveDiscordWebhookUrl(token);
    let body: Record<string, any>;
    if (payload.format === 'card') {
        const card = payload.card || {};
        const parts: string[] = [];
        for (const field of Array.isArray(card.fields) ? card.fields : []) {
            parts.push(`**${field.label}：**${field.value}`);
        }
        for (const paragraph of Array.isArray(card.paragraphs) ? card.paragraphs : []) parts.push(paragraph);
        const embed: Record<string, any> = { color: 0x2563EB };
        const title = String(card.title || payload.title || '').trim();
        if (title) embed.title = clampText(title, 256);
        const description = parts.join('\n').trim();
        if (description) embed.description = clampText(description, 4096);
        body = { embeds: [embed] };
    } else {
        const content = payload.format === 'markdown'
            ? composeMarkdownTitle(payload.title, payload.markdown)
            : (payload.title ? `${payload.title}\n\n${payload.rawContent}` : payload.rawContent);
        body = { content: clampText(content, 2000) };
    }
    const response = await axios.post(url, body);
    return okResult(response.data);
}

function resolveBarkBase(token: string): string {
    const base = /^https?:\/\//i.test(token) ? token : `https://api.day.app/${token}`;
    return base.replace(/\/+$/, '');
}

async function sendBarkMessage(payload: any) {
    const token = assertRequiredText('Bark Token', payload.token);
    const base = resolveBarkBase(token);
    let data: any;
    if (payload.format === 'markdown') {
        const response = await axios.post(base, { title: payload.title, markdown: payload.markdown, action: 'none' });
        data = response.data || {};
    } else {
        const response = await axios.get(`${base}/${encodeURIComponent(payload.title)}/${encodeURIComponent(payload.content)}/`);
        data = response.data || {};
    }
    return Number(data.code) === 200 ? okResult(data) : failResult(String(data.message || data.msg || 'Bark 推送失败'), data);
}

async function sendWeComAppWithCredentials(
    credentials: { corpId: string; corpSecret: string; agentId: string; touser?: string },
    payload: any,
    baseUrl = 'https://qyapi.weixin.qq.com',
) {
    const corpId = assertRequiredText('CorpID', credentials.corpId);
    const corpSecret = assertRequiredText('CorpSecret', credentials.corpSecret);
    const agentId = assertRequiredText('AgentID', credentials.agentId);
    const touser = String(credentials.touser || '@all').trim() || '@all';
    const base = String(baseUrl || '').trim().replace(/\/+$/, '') || 'https://qyapi.weixin.qq.com';
    const tokenResponse = await axios.get(`${base}/cgi-bin/gettoken`, {
        params: { corpid: corpId, corpsecret: corpSecret },
    });
    const tokenData = tokenResponse.data || {};
    if (!tokenData.access_token) return failResult(String(tokenData.errmsg || '企业微信获取 access_token 失败'), tokenData);
    const body: Record<string, any> = {
        touser,
        agentid: agentId,
        safe: '0',
    };
    if (payload.format === 'markdown') {
        body.msgtype = 'markdown';
        body.markdown = { content: composeMarkdownTitle(payload.title, payload.markdown) };
    } else {
        body.msgtype = 'text';
        body.text = { content: payload.title ? `${payload.title}\n\n${payload.rawContent}` : payload.rawContent };
    }
    const response = await axios.post(`${base}/cgi-bin/message/send?access_token=${encodeURIComponent(tokenData.access_token)}`, body);
    const data = response.data || {};
    return Number(data.errcode) === 0 ? okResult(data) : failResult(String(data.errmsg || '企业微信应用消息推送失败'), data);
}

async function sendWeComMessage(payload: any) {
    const token = assertRequiredText('企业微信 Token', payload.token);
    const parts = token.split('#');
    if (parts.length < 3) throw new Error('企业微信 Token 需要 corpId#corpSecret#agentId[#touser]');
    return sendWeComAppWithCredentials({
        corpId: parts[0],
        corpSecret: parts[1],
        agentId: parts[2],
        touser: parts[3] || '@all',
    }, payload);
}

async function sendWeComBotMessage(payload: any) {
    const token = assertRequiredText('企业微信群机器人 Key', payload.token);
    const body: Record<string, any> = payload.format === 'markdown'
        ? { msgtype: 'markdown', markdown: { content: composeMarkdownTitle(payload.title, payload.markdown) } }
        : { msgtype: 'text', text: { content: payload.title ? `${payload.title}\n${payload.rawContent}` : payload.rawContent } };
    const response = await axios.post(`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${encodeURIComponent(token)}`, body);
    const data = response.data || {};
    return Number(data.errcode) === 0 ? okResult(data) : failResult(String(data.errmsg || '企业微信群机器人推送失败'), data);
}

function isLegacyFeishuWebhook(url: string): boolean {
    return url.startsWith('https://open.feishu.cn/open-apis/bot/hook/');
}

function resolveFeishuUrl(token: string): string {
    if (/^https?:\/\//i.test(token)) return token;
    return `https://open.feishu.cn/open-apis/bot/v2/hook/${token}`;
}

function isFeishuSuccess(data: any): boolean {
    if (!data || typeof data !== 'object') return true;
    if (data.code !== undefined && data.code !== null) return Number(data.code) === 0;
    if (data.StatusCode !== undefined && data.StatusCode !== null) return Number(data.StatusCode) === 0;
    return true;
}

async function sendFeishuMessage(payload: any) {
    const token = assertRequiredText('飞书 Webhook', payload.token);
    const url = resolveFeishuUrl(token);
    const legacy = isLegacyFeishuWebhook(url);
    let body: Record<string, any>;
    if (payload.format === 'card') {
        if (legacy) {
            body = {
                msg_type: 'interactive',
                card: {
                    config: { wide_screen_mode: true },
                    header: { title: { tag: 'plain_text', content: payload.title || '通知' } },
                    elements: [{ tag: 'div', text: { tag: 'lark_md', content: payload.markdown } }],
                },
            };
        } else {
            body = {
                msg_type: 'interactive',
                card: {
                    schema: '2.0',
                    header: {
                        title: { tag: 'plain_text', content: payload.title || '通知' },
                        template: 'blue',
                    },
                    body: { elements: [{ tag: 'markdown', content: payload.markdown }] },
                },
            };
        }
    } else if (legacy) {
        body = { title: payload.title, text: payload.rawContent };
    } else {
        body = { msg_type: 'text', content: { text: payload.title ? `${payload.title}\n${payload.rawContent}` : payload.rawContent } };
    }
    const response = await axios.post(url, body);
    const data = response.data || {};
    return isFeishuSuccess(data) ? okResult(data) : failResult(String(data.msg || data.message || '飞书推送失败'), data);
}

const SENDERS: Record<string, (payload: any) => Promise<any>> = {
    webhook: sendWebhookMessage,
    pushplus: sendPushPlusMessage,
    pushplushxtrip: sendPushPlusHxtripMessage,
    pushdeer: sendPushDeerMessage,
    wxpusher: sendWxPusherMessage,
    telegram: sendTelegramMessage,
    discord: sendDiscordMessage,
    bark: sendBarkMessage,
    wecom: sendWeComMessage,
    wecombot: sendWeComBotMessage,
    feishu: sendFeishuMessage,
};

function hasFormatChannelSender(channel: string): boolean {
    return Object.hasOwn(SENDERS, channel);
}

async function sendFormatChannelMessage(channel: string, payload: any): Promise<any> {
    return SENDERS[channel](payload);
}

module.exports = {
    hasFormatChannelSender,
    sendFormatChannelMessage,
    sendWebhookMessage,
    sendPushPlusMessage,
    sendPushPlusHxtripMessage,
    sendPushDeerMessage,
    sendWxPusherMessage,
    sendTelegramMessage,
    sendDiscordMessage,
    sendBarkMessage,
    sendWeComAppWithCredentials,
    sendWeComMessage,
    sendWeComBotMessage,
    sendFeishuMessage,
};
