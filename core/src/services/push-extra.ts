export {};
/**
 * qinglong 新增推送渠道实现（Gotify / Ntfy / PushMe / WxPusher SPT / WPush / Opush /
 * OpeniLink / Synology Chat / 微加机器人 / 智能微秘书 / Chronocat / 企业微信应用消息 / 喵Push）。
 * 返回与 push.ts 归一化流程兼容的对象：成功 code=0，失败带 error。
 */
const axios = require('axios').default;
const { normalizePushParams } = require('../config/push-channels');
const { composeMarkdownTitle } = require('./push-format');
const { sendWeComAppWithCredentials } = require('./push-format-senders');

function okResult(data: any, msg = 'ok') {
    return { code: '0', msg, data };
}

function failResult(message: string, data: any = null) {
    return { code: 'error', msg: message, error: { message }, data };
}

function encodeRfc2047(text: string): string {
    return `=?utf-8?B?${Buffer.from(String(text || ''), 'utf8').toString('base64')}?=`;
}

async function sendGotifyMessage(payload: any) {
    const endpoint = String(payload.endpoint || '').trim().replace(/\/+$/, '');
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    if (payload.format === 'markdown') {
        const priority = Number(params.priority || '0');
        const response = await axios.post(`${endpoint}/message?token=${encodeURIComponent(token)}`, {
            title: payload.title,
            message: payload.content,
            priority: Number.isFinite(priority) ? priority : 0,
            extras: { 'client::display': { contentType: 'text/markdown' } },
        }, { headers: { 'Content-Type': 'application/json' } });
        const data = response.data || {};
        return data.id ? okResult(data) : failResult(String(data.message || data.error || 'Gotify 推送失败'), data);
    }
    const body = new URLSearchParams({
        title: payload.title,
        message: payload.content,
        priority: params.priority || '0',
    }).toString();
    const response = await axios.post(`${endpoint}/message?token=${encodeURIComponent(token)}`, body, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    const data = response.data || {};
    return data.id ? okResult(data) : failResult(String(data.message || 'Gotify 推送失败'), data);
}

async function sendNtfyMessage(payload: any) {
    const endpoint = String(payload.endpoint || '').trim().replace(/\/+$/, '') || 'https://ntfy.sh';
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const headers: Record<string, string> = {
        Title: encodeRfc2047(payload.title),
        Priority: params.priority || '3',
    };
    if (payload.format === 'markdown') headers['X-Markdown'] = 'yes';
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await axios.post(`${endpoint}/${encodeURIComponent(params.topic)}`, payload.content, { headers });
    const data = response.data || {};
    return data.id ? okResult(data) : failResult(String(data.error || data.message || 'Ntfy 推送失败'), data);
}

async function sendPushMeMessage(payload: any) {
    const endpoint = String(payload.endpoint || '').trim() || 'https://push.i-i.me';
    const token = String(payload.token || '').trim();
    const body: Record<string, any> = { push_key: token, title: payload.title, content: payload.content };
    if (payload.format === 'markdown') body.type = 'markdown';
    else if (payload.format === 'html') body.type = 'html';
    const response = await axios.post(endpoint, body);
    const data = response.data;
    const ok = data === 'success'
        || (typeof data === 'string' && data.trim().toLowerCase() === 'success')
        || (data && typeof data === 'object' && (data.success === true || data.code === 200 || data.code === 0));
    return ok ? okResult(data) : failResult(String((data && (data.message || data.msg)) || data || 'PushMe 推送失败'), data);
}

async function sendWxPusherSptMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const spts = token.split(',').map(item => item.trim()).filter(Boolean);
    if (!spts.length) return failResult('WxPusher SPT 不能为空');
    if (spts.length > 10) return failResult('WxPusher SPT 最多支持 10 个');
    const contentType = payload.format === 'html' ? 2 : payload.format === 'markdown' ? 3 : 1;
    const body = {
        content: payload.content,
        summary: payload.title,
        contentType,
        ...(spts.length === 1 ? { spt: spts[0] } : { sptList: spts }),
    };
    const response = await axios.post('https://wxpusher.zjiecode.com/api/send/message/simple-push', body, {
        headers: { 'Content-Type': 'application/json' },
    });
    const data = response.data || {};
    return data.code === 1000 ? okResult(data) : failResult(String(data.msg || 'WxPusher SPT 推送失败'), data);
}

async function sendWPushMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const body: Record<string, any> = {
        apikey: token,
        title: payload.title,
        content: payload.content,
        channel: params.channel || 'wechat',
    };
    if (params.topicCode) body.topic_code = params.topicCode;
    const response = await axios.post('https://api.wpush.cn/api/v1/send', body, {
        headers: { 'Content-Type': 'application/json' },
    });
    const data = response.data || {};
    return data.code === 0 ? okResult(data) : failResult(String(data.message || data.msg || 'WPush 推送失败'), data);
}

async function sendOpushMessage(payload: any) {
    let key = String(payload.token || '').trim();
    if (!/^https?:\/\//i.test(key)) key = `https://opu.sh/${key}`;
    const params = normalizePushParams(payload.params);
    const body: Record<string, any> = { title: payload.title };
    if (payload.format === 'markdown') body.markdown = payload.content;
    else body.body = payload.content;
    if (params.group) body.group = params.group;
    if (params.level) body.level = params.level;
    if (params.url) body.url = params.url;
    const response = await axios.post(key, body, { headers: { 'Content-Type': 'application/json' } });
    const data = response.data || {};
    return data.code === 200 ? okResult(data) : failResult(String(data.message || data.msg || 'Opush 推送失败'), data);
}

async function sendOpeniLinkMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const base = String(payload.endpoint || '').trim().replace(/\/+$/, '') || 'https://hub.openilink.com';
    const body: Record<string, any> = { type: 'text', content: `${payload.title}\n\n${payload.content}` };
    if (params.contextToken) body.context_token = params.contextToken;
    const response = await axios.post(`${base}/bot/v1/message/send`, body, {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    const data = response.data || {};
    return data.ok === true ? okResult(data) : failResult(String(data.error || data.message || 'OpeniLink 推送失败'), data);
}

async function sendSynologyChatMessage(payload: any) {
    const endpoint = String(payload.endpoint || '').trim();
    const token = String(payload.token || '').trim();
    const url = `${endpoint}${token}`;
    const format = payload.format === 'markdown' ? 'markdown' : 'text';
    const text = format === 'markdown'
        ? composeMarkdownTitle(payload.title, payload.content)
        : (payload.title ? `${payload.title}\n${payload.content}` : payload.content);
    const body = new URLSearchParams({ payload: JSON.stringify({ text }) }).toString();
    const response = await axios.post(url, body, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    const data = response.data || {};
    return data.success === true ? okResult(data) : failResult(String(data.message || 'Synology Chat 推送失败'), data);
}

async function sendWePlusBotMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    let content = String(payload.content || '');
    let template = 'txt';
    if (payload.format === 'html') {
        template = 'html';
    } else if (content.length > 800) {
        content = content.replace(/[\n\r]/g, '<br>');
        template = 'html';
    }
    const body = {
        token,
        title: payload.title,
        content,
        template,
        receiver: params.receiver || '',
        version: params.version || 'pro',
    };
    const response = await axios.post('https://www.weplusbot.com/send', body, {
        headers: { 'Content-Type': 'application/json' },
    });
    const data = response.data || {};
    return data.code === 200 ? okResult(data) : failResult(String(data.msg || data.message || '微加机器人推送失败'), data);
}

async function sendAibotkMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const type = params.type;
    if (type !== 'room' && type !== 'contact') return failResult('智能微秘书发送目标类型无效');
    const url = type === 'room'
        ? 'https://api-bot.aibotk.com/openapi/v1/chat/room'
        : 'https://api-bot.aibotk.com/openapi/v1/chat/contact';
    const message = { type: 1, content: `【QQ Farm Bot】\n\n${payload.title}\n${payload.content}` };
    const body = type === 'room'
        ? { apiKey: token, roomName: params.name, message }
        : { apiKey: token, name: params.name, message };
    const response = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' } });
    const data = response.data || {};
    return data.code === 0 ? okResult(data) : failResult(String(data.error || data.msg || '智能微秘书推送失败'), data);
}

async function sendChronocatMessage(payload: any) {
    const endpoint = String(payload.endpoint || '').trim().replace(/\/+$/, '');
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const targets: Array<{ chatType: number; peerUin: string }> = [];
    for (const [chatType, prefix] of [[1, 'user_id'], [2, 'group_id']] as const) {
        for (const match of String(params.qq || '').matchAll(new RegExp(`${prefix}=(\\d+)`, 'g'))) {
            targets.push({ chatType, peerUin: match[1] });
        }
    }
    if (!targets.length) return failResult('Chronocat 未找到有效的 QQ 目标');
    if (payload.format === 'markdown') {
        const markdown = composeMarkdownTitle(payload.title, payload.content);
        const escaped = String(markdown)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/\n/g, '&#10;');
        const content = `<chronocat:markdown content="${escaped}"/>`;
        const results = await Promise.all(targets.map(async (target) => {
            try {
                const channelId = target.chatType === 1 ? `private:${target.peerUin}` : target.peerUin;
                const response = await axios.post(`${endpoint}/v1/message.create`, {
                    channel_id: channelId,
                    content,
                }, {
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    validateStatus: () => true,
                });
                return response.status >= 200 && response.status < 300;
            } catch {
                return false;
            }
        }));
        return results.every(Boolean) ? okResult({ targets: targets.length }) : failResult('Chronocat Markdown 推送失败');
    }
    const results = await Promise.all(targets.map(async (peer) => {
        try {
            const response = await axios.post(`${endpoint}/api/message/send`, {
                peer,
                elements: [{ elementType: 1, textElement: { content: `${payload.title}\n\n${payload.content}` } }],
            }, {
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                validateStatus: () => true,
            });
            return response.status >= 200 && response.status < 300;
        } catch {
            return false;
        }
    }));
    return results.every(Boolean) ? okResult({ targets: targets.length }) : failResult('Chronocat 推送失败');
}

async function sendQywxamMessage(payload: any) {
    const params = normalizePushParams(payload.params);
    return sendWeComAppWithCredentials({
        corpId: params.corpId,
        corpSecret: params.corpSecret,
        agentId: params.agentId,
        touser: params.touser,
    }, payload, String(payload.endpoint || '').trim() || 'https://qyapi.weixin.qq.com');
}

async function sendMeowPushMessage(payload: any) {
    const token = String(payload.token || '').trim();
    const params = normalizePushParams(payload.params);
    const body = String(payload.content || '').trim() || String(payload.title || '').trim();
    if (!token.startsWith('mp') || !body) return failResult('喵Push 推送密钥未以 mp 开头或正文为空');
    const group = params.group || '';
    if (Array.from(group).length > 64) return failResult('喵Push 通知分组不得超过 64 个字符');
    const level = params.level || '';
    if (level && !['passive', 'active', 'time-sensitive'].includes(level)) return failResult('喵Push 通知级别无效');
    if (params.url && (Array.from(params.url).length > 2048 || /\s/u.test(params.url))) return failResult('喵Push 通知链接无效');
    const requestBody: Record<string, any> = {
        key: token,
        title: Array.from(String(payload.title || '')).slice(0, 256).join('') || undefined,
        body: Array.from(body).slice(0, 4000).join(''),
    };
    if (group) requestBody.group = group;
    if (level) requestBody.level = level;
    if (params.url) requestBody.url = params.url;
    const response = await axios.post('https://send.meowpush.com/', requestBody, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 15000,
    });
    const data = response.data || {};
    const accepted = Number.isInteger(data.accepted) && data.accepted > 0 && data.failed === 0;
    return accepted ? okResult(data) : failResult('喵Push 通知未能全部受理', data);
}

const SENDERS: Record<string, (payload: any) => Promise<any>> = {
    gotify: sendGotifyMessage,
    ntfy: sendNtfyMessage,
    pushme: sendPushMeMessage,
    wxpusherspt: sendWxPusherSptMessage,
    wpush: sendWPushMessage,
    opush: sendOpushMessage,
    openilink: sendOpeniLinkMessage,
    synologychat: sendSynologyChatMessage,
    weplusbot: sendWePlusBotMessage,
    aibotk: sendAibotkMessage,
    chronocat: sendChronocatMessage,
    qywxam: sendQywxamMessage,
    meowpush: sendMeowPushMessage,
};

function hasNewChannelSender(channel: string): boolean {
    return Object.hasOwn(SENDERS, channel);
}

async function sendNewChannelMessage(channel: string, payload: any): Promise<any> {
    return SENDERS[channel](payload);
}

module.exports = {
    hasNewChannelSender,
    sendNewChannelMessage,
    sendGotifyMessage,
    sendNtfyMessage,
    sendPushMeMessage,
    sendWxPusherSptMessage,
    sendWPushMessage,
    sendOpushMessage,
    sendOpeniLinkMessage,
    sendSynologyChatMessage,
    sendWePlusBotMessage,
    sendAibotkMessage,
    sendChronocatMessage,
    sendQywxamMessage,
    sendMeowPushMessage,
};
