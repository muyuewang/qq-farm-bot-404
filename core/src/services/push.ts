export {};
/**
 * 推送接口封装（基于 pushoo）
 */

const crypto = require('node:crypto');
const net = require('node:net');
const tls = require('node:tls');
const axios = require('axios').default;
const pushoo = require('pushoo').default;
const { normalizePushFormat, normalizePushParams } = require('../config/push-channels');
const { hasNewChannelSender, sendNewChannelMessage } = require('./push-extra');
const { hasFormatChannelSender, sendFormatChannelMessage } = require('./push-format-senders');
const { composeMarkdownTitle, renderHtmlDocument, renderPushContent } = require('./push-format');

const DINGTALK_WEBHOOK_PREFIX = 'https://oapi.dingtalk.com/robot/send?access_token=';
const MEOW_DEFAULT_BASE_URL = 'https://api.chuckfang.com';

function assertRequiredText(name: string, value: any): string {
    const text: string = String(value || '').trim();
    if (!text) {
        throw new Error(`${name} 不能为空`);
    }
    return text;
}

function createDingTalkSign(secretInput: any, timestampInput: any): string {
    const secret = assertRequiredText('钉钉加签密钥', secretInput);
    const timestamp = Math.trunc(Number(timestampInput));
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
        throw new Error('钉钉加签时间戳无效');
    }
    return crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}\n${secret}`, 'utf8')
        .digest('base64');
}

function buildDingTalkWebhook(endpointInput: any, tokenInput: any, secretInput: any = '', timestampInput: any = Date.now()): string {
    const endpoint = String(endpointInput || '').trim();
    const token = String(tokenInput || '').trim();
    const credential = assertRequiredText('钉钉 Webhook 地址', endpoint || token);
    const rawUrl = /^https?:\/\//i.test(credential)
        ? credential
        : `${DINGTALK_WEBHOOK_PREFIX}${encodeURIComponent(credential)}`;

    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error('钉钉 Webhook 地址格式无效');
    }
    const isOfficialWebhook = url.protocol === 'https:'
        && url.hostname.toLowerCase() === 'oapi.dingtalk.com'
        && url.pathname === '/robot/send'
        && !!url.searchParams.get('access_token');
    if (!isOfficialWebhook) {
        throw new Error('钉钉 Webhook 地址格式无效');
    }

    const secret = String(secretInput || '').trim();
    if (secret) {
        const timestamp = Math.trunc(Number(timestampInput));
        const sign = createDingTalkSign(secret, timestamp);
        url.searchParams.set('timestamp', String(timestamp));
        url.searchParams.set('sign', sign);
    }
    return url.toString();
}

async function sendDingTalkMessage(payload: any): Promise<any> {
    const url = buildDingTalkWebhook(payload.endpoint, payload.token, payload.secret);
    const title = assertRequiredText('title', payload.title);
    const content = assertRequiredText('content', payload.rawContent ?? payload.content);
    const format = payload.format || 'text';
    const markdownBody = String(payload.markdown ?? '');
    let body: any;
    if (format === 'card') {
        // 不传按钮与跳转链接，满足不主动放置链接的要求。
        body = {
            msgtype: 'actionCard',
            actionCard: {
                title,
                text: composeMarkdownTitle(title, markdownBody),
            },
        };
    } else if (format === 'markdown') {
        body = {
            msgtype: 'markdown',
            markdown: {
                title,
                text: composeMarkdownTitle(title, markdownBody),
            },
        };
    } else {
        body = {
            msgtype: 'text',
            text: {
                content: `${title}\n${content}`,
            },
        };
    }
    const response = await axios.post(url, body);
    return response.data;
}

/**
 * 发送 MeoW 推送（鸿蒙 MeoW 消息推送 API）
 * @param payload
 * @param payload.token 必填 用户昵称（作为路径参数）
 * @param payload.endpoint 可选 自定义接口地址（默认 https://api.chuckfang.com）
 * @param payload.title 必填 推送标题
 * @param payload.content 必填 推送内容
 * @returns MeoW 推送结果
 */
async function sendMeowMessage(payload: any): Promise<any> {
    const nickname = assertRequiredText('MeoW 昵称', payload.token);
    const title = assertRequiredText('title', payload.title);
    const rawContent = assertRequiredText('content', payload.rawContent ?? payload.content);
    const format = payload.format || 'text';
    const baseUrl = String(payload.endpoint || MEOW_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(baseUrl)) {
        throw new Error('MeoW 接口地址格式无效');
    }
    const url = new URL(`${baseUrl}/${encodeURIComponent(nickname)}`);
    if (format === 'html') {
        url.searchParams.set('msgType', 'html');
        url.searchParams.set('htmlHeight', '350');
    }
    const content = format === 'html' ? String(payload.html ?? rawContent) : rawContent;
    const response = await axios.post(url.toString(), {
        title,
        msg: content,
    });
    const data: any = (response && response.data && typeof response.data === 'object') ? response.data : {};
    const status: number = Number(data.status);
    if (Number.isFinite(status) && status !== 200) {
        // MeoW 业务状态码非 200 视为失败，转为 error 结构便于统一结果判断
        return {
            status,
            error: {
                message: String(data.msg || data.message || 'MeoW 推送失败'),
            },
        };
    }
    return data;
}

// 各渠道成功码并不统一：bark 回 { code: 200, message: 'success' }，pushplus 回 { code: 200 }，
// Server酱 回 { code: 0 }，钉钉回 { errcode: 0 }，MeoW 回 { status: 200 }。
// 把这些统一视作成功，避免「通知已收到却提示失败」。
const PUSH_SUCCESS_CODES = new Set(['', 'ok', '0', '200', 'success', 'true']);

/** 判断推送渠道返回值是否表示成功。raw.error 存在即视为失败。 */
function isPushResultSuccess(raw: any): boolean {
    if (!raw || typeof raw !== 'object') return false;
    if (raw.error) return false;
    // 渠道若给了显式状态字段，以它为准，避免 status=500 之类被空 code 兜成成功
    const status = String(raw.status ?? '').trim().toLowerCase();
    if (status) return PUSH_SUCCESS_CODES.has(status);
    const code = String(raw.code ?? raw.errcode ?? '').trim().toLowerCase();
    return PUSH_SUCCESS_CODES.has(code);
}

/**
 * 发送推送
 * @param payload
 * @param payload.channel 必填 推送渠道（pushoo 平台名，如 webhook）
 * @param payload.endpoint Webhook 接口地址（webhook、dingtalk 渠道使用）
 * @param payload.token 除 webhook、dingtalk 外的渠道必填；兼容旧版钉钉 access token
 * @param payload.secret 钉钉机器人加签密钥（可选）
 * @param payload.title 必填 推送标题
 * @param payload.content 必填 推送内容
 * @returns 推送结果
 */
function encodeMimeHeader(text: string): string {
    return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function sendSmtpMessage(payload: any = {}): Promise<any> {
    const smtpHost = assertRequiredText('SMTP 服务器地址', payload.smtpHost);
    const smtpPort = Number.parseInt(payload.smtpPort, 10) || 465;
    const smtpUser = assertRequiredText('邮箱账号', payload.smtpUser);
    const smtpPass = assertRequiredText('授权码', payload.smtpPass);
    const recipientRaw = assertRequiredText('收件人邮箱', payload.recipientEmail);
    const recipients = recipientRaw.split(/[,;\s]+/).map((s: string) => s.trim()).filter(Boolean);
    if (recipients.length === 0) {
        return Promise.reject(new Error('收件人邮箱不能为空'));
    }
    const senderName = String(payload.senderName || '').trim();
    const title = assertRequiredText('title', payload.title);
    const rawContent = assertRequiredText('content', payload.rawContent ?? payload.content);
    const format = payload.format || 'text';
    const content = format === 'html' ? renderHtmlDocument(rawContent) : rawContent;

    return new Promise((resolve, reject) => {
        const useDirectTls = smtpPort === 465;
        let socket: any = useDirectTls
            ? tls.connect({ host: smtpHost, port: smtpPort, servername: smtpHost, rejectUnauthorized: true })
            : net.createConnection({ host: smtpHost, port: smtpPort });

        let settled = false;
        let buffer = '';
        let collected: string[] = [];
        const pendingResolvers: Array<(resp: { code: number; text: string }) => void> = [];
        const pendingRejecters: Array<(err: Error) => void> = [];

        const finish = (err: Error | null, res?: any) => {
            if (settled) return;
            settled = true;
            try { socket.destroy(); } catch {}
            if (err) {
                while (pendingRejecters.length) pendingRejecters.shift()!(err);
                reject(err);
            } else {
                resolve(res);
            }
        };

        const attachListeners = (sock: any) => {
            sock.setTimeout(15000);
            sock.on('timeout', () => finish(new Error('SMTP 连接超时')));
            sock.on('error', (err: Error) => finish(new Error(`SMTP 连接错误: ${err.message}`)));
            sock.on('data', (chunk: Buffer) => {
                buffer += chunk.toString('utf8');
                const lines = buffer.split('\r\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line) continue;
                    collected.push(line);
                    const match = line.match(/^(\d{3})([ -])(.*)$/);
                    if (match && match[2] === ' ') {
                        const code = Number.parseInt(match[1], 10);
                        const text = collected.join('\n');
                        collected = [];
                        if (pendingResolvers.length) {
                            pendingRejecters.shift();
                            pendingResolvers.shift()!({ code, text });
                        }
                    }
                }
            });
        };

        const readResponse = (): Promise<{ code: number; text: string }> => new Promise((res, rej) => {
            pendingResolvers.push(res);
            pendingRejecters.push(rej);
        });

        const sendCmd = async (cmd: string, expectedCodes: number[]): Promise<{ code: number; text: string }> => {
            const p = readResponse();
            socket.write(`${cmd}\r\n`, 'utf8');
            const resp = await p;
            if (!expectedCodes.includes(resp.code)) {
                throw new Error(`SMTP 响应异常 (${resp.code}): ${resp.text}`);
            }
            return resp;
        };

        attachListeners(socket);

        (async () => {
            const greeting = await readResponse();
            if (greeting.code !== 220) {
                throw new Error(`SMTP 握手失败 (${greeting.code}): ${greeting.text}`);
            }
            await sendCmd('EHLO localhost', [250]);
            if (!useDirectTls) {
                await sendCmd('STARTTLS', [220]);
                socket.removeAllListeners('data');
                socket.removeAllListeners('error');
                socket.removeAllListeners('timeout');
                socket = tls.connect({ socket, servername: smtpHost, rejectUnauthorized: true });
                buffer = '';
                attachListeners(socket);
                await sendCmd('EHLO localhost', [250]);
            }
            await sendCmd('AUTH LOGIN', [334]);
            await sendCmd(Buffer.from(smtpUser, 'utf8').toString('base64'), [334]);
            await sendCmd(Buffer.from(smtpPass, 'utf8').toString('base64'), [235]);
            await sendCmd(`MAIL FROM:<${smtpUser}>`, [250]);
            for (const rcpt of recipients) {
                await sendCmd(`RCPT TO:<${rcpt}>`, [250, 251]);
            }
            await sendCmd('DATA', [354]);
            const fromHeader = senderName
                ? `${encodeMimeHeader(senderName)} <${smtpUser}>`
                : `<${smtpUser}>`;
            const bodyBase64 = Buffer.from(content, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
            const rawEmail = [
                `From: ${fromHeader}`,
                `To: ${recipients.map((r: string) => `<${r}>`).join(', ')}`,
                `Subject: ${encodeMimeHeader(title)}`,
                `Date: ${new Date().toUTCString()}`,
                'MIME-Version: 1.0',
                'Content-Type: ' + (format === 'html' ? 'text/html' : 'text/plain') + '; charset=UTF-8',
                'Content-Transfer-Encoding: base64',
                '',
                bodyBase64,
                '.',
            ].join('\r\n');
            const dataResp = await sendCmd(rawEmail, [250]);
            try { await sendCmd('QUIT', [221]); } catch {}
            finish(null, { code: '0', msg: '邮件发送成功', detail: dataResp.text });
        })().catch((err: Error) => finish(err));
    });
}

function normalizePushSendResult(result: any): { ok: boolean; code: string; msg: string; raw: any } {
    const raw: any = (result && typeof result === 'object') ? result : { data: result };
    const hasError: boolean = !!(raw && raw.error);
    const code: string = String(raw.code || raw.errcode || (hasError ? 'error' : 'ok'));
    const message: string = String(raw.msg || raw.errmsg || raw.message || (hasError ? (raw.error.message || 'push failed') : 'ok'));
    const ok: boolean = isPushResultSuccess(raw);
    return { ok, code, msg: message, raw };
}

async function sendPushooMessage(payload: any = {}): Promise<any> {
    const channel: string = assertRequiredText('channel', payload.channel);
    const endpoint: string = String(payload.endpoint || '').trim();
    const rawToken: string = String(payload.token || '').trim();
    const secret: string = String(payload.secret || '').trim();
    const params: Record<string, string> = normalizePushParams(payload.params);
    const isDirectChannel: boolean = channel === 'webhook' || channel === 'smtp' || channel === 'dingtalk'
        || hasNewChannelSender(channel) || hasFormatChannelSender(channel);
    const token: string = isDirectChannel
        ? rawToken
        : assertRequiredText('token', rawToken);
    const title: string = assertRequiredText('title', payload.title);
    const content: string = assertRequiredText('content', payload.content);
    const format = normalizePushFormat(channel, payload.format);

    async function attempt(formatToSend: string) {
        try {
            const rendered = renderPushContent(title, content, formatToSend);
            const sendPayload = {
                ...payload,
                channel,
                endpoint,
                token,
                secret,
                params,
                title,
                rawContent: rendered.rawContent,
                content: formatToSend === 'card' ? rendered.rawContent : rendered.content,
                markdown: rendered.markdown,
                html: rendered.html,
                card: rendered.card,
                format: formatToSend,
            };
            let result: any;
            if (hasFormatChannelSender(channel)) {
                result = await sendFormatChannelMessage(channel, sendPayload);
            } else if (hasNewChannelSender(channel)) {
                result = await sendNewChannelMessage(channel, sendPayload);
            } else if (channel === 'smtp') {
                result = await sendSmtpMessage(sendPayload);
            } else if (channel === 'dingtalk') {
                result = await sendDingTalkMessage(sendPayload);
            } else if (channel === 'meow') {
                result = await sendMeowMessage(sendPayload);
            } else {
                const request: any = { title, content: sendPayload.content };
                if (token) request.token = token;
                result = await pushoo(channel, request);
            }
            return normalizePushSendResult(result);
        } catch (e: any) {
            const message = String(e && e.message ? e.message : e || 'push failed');
            return { ok: false, code: 'error', msg: message, raw: { error: { message } } };
        }
    }

    const first = await attempt(format);
    if (first.ok) {
        return { ...first, requestedFormat: format, usedFormat: format, fallbackUsed: false };
    }
    if (format === 'markdown' || format === 'html') {
        const fallback = await attempt('text');
        if (fallback.ok) {
            return { ...fallback, requestedFormat: format, usedFormat: 'text', fallbackUsed: true, fallbackReason: first.msg };
        }
        return { ...fallback, requestedFormat: format, usedFormat: 'text', fallbackUsed: false, primaryError: first.msg };
    }
    return { ...first, requestedFormat: format, usedFormat: format, fallbackUsed: false };
}

module.exports = {
    buildDingTalkWebhook,
    createDingTalkSign,
    isPushResultSuccess,
    sendMeowMessage,
    sendPushooMessage,
};
