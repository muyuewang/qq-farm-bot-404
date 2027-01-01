const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');
const axios = require('axios').default;

const { getPushChannelFormats, normalizePushFormat, PUSH_CHANNEL_FORMATS } = require('../dist/config/push-channels');
const { buildPushCard, renderHtmlBody, renderMarkdownBody, renderPushContent, renderTelegramHtml, renderTelegramMarkdown } = require('../dist/services/push-format');
const { sendPushooMessage, sendMeowMessage } = require('../dist/services/push');
const {
    sendWebhookMessage,
    sendPushPlusMessage,
    sendPushPlusHxtripMessage,
    sendPushDeerMessage,
    sendWxPusherMessage,
    sendTelegramMessage,
    sendDiscordMessage,
    sendBarkMessage,
    sendWeComMessage,
    sendWeComBotMessage,
    sendFeishuMessage,
} = require('../dist/services/push-format-senders');
const {
    sendGotifyMessage,
    sendNtfyMessage,
    sendPushMeMessage,
    sendWxPusherSptMessage,
    sendOpushMessage,
    sendWePlusBotMessage,
    sendQywxamMessage,
    sendChronocatMessage,
} = require('../dist/services/push-extra');

const ROOT = path.resolve(__dirname, '../..');
const readSource = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const originalPost = axios.post;
const originalGet = axios.get;
after(() => { axios.post = originalPost; axios.get = originalGet; });

function stubPost(handler) {
    const calls = [];
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        const data = handler ? handler(url, body, options) : {};
        return { status: 200, data };
    };
    return calls;
}

function stubGet(handler) {
    const calls = [];
    axios.get = async (url, options) => {
        calls.push({ url, options });
        const data = handler ? handler(url, options) : {};
        return { status: 200, data };
    };
    return calls;
}

test('能力表按渠道返回支持的格式，企业微信三个渠道不开放卡片', () => {
    assert.equal(Object.keys(PUSH_CHANNEL_FORMATS).length, 34);
    assert.deepEqual(getPushChannelFormats('smtp'), ['text', 'html']);
    assert.deepEqual(getPushChannelFormats('webhook'), ['text', 'markdown', 'html']);
    assert.deepEqual(getPushChannelFormats('telegram'), ['text', 'markdown', 'html']);
    assert.deepEqual(getPushChannelFormats('discord'), ['text', 'markdown', 'card']);
    assert.deepEqual(getPushChannelFormats('feishu'), ['text', 'card']);
    assert.deepEqual(getPushChannelFormats('wecom'), ['text', 'markdown']);
    assert.deepEqual(getPushChannelFormats('wecombot'), ['text', 'markdown']);
    assert.deepEqual(getPushChannelFormats('qywxam'), ['text', 'markdown']);
    assert.deepEqual(getPushChannelFormats('qmsg'), ['text']);
    assert.equal(normalizePushFormat('telegram', 'html'), 'html');
    assert.equal(normalizePushFormat('telegram', 'card'), 'text');
    assert.equal(normalizePushFormat('qmsg', 'markdown'), 'text');
    assert.equal(normalizePushFormat('unknown-channel', 'markdown'), 'text');
});

test('统一转换层生成 Markdown、HTML 与卡片字段，不生成链接或 IP', () => {
    const raw = '下线时间：2027-01-01 16:20:33\n下线原因：被踢下线：登录态失效\n建议尽快重新登录';
    const markdown = renderMarkdownBody(raw);
    assert.match(markdown, /\*\*下线时间：\*\*2027-01-01 16:20:33/);
    assert.match(markdown, /\*\*下线原因：\*\*被踢下线：登录态失效/);
    assert.ok(!/https?:\/\//i.test(markdown));
    assert.ok(!/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(markdown));
    const html = renderHtmlBody(raw);
    assert.match(html, /<strong>下线时间：<\/strong>2027-01-01 16:20:33/);
    assert.match(html, /<div style=/);
    assert.ok(!/<a\b/i.test(html));
    assert.ok(!/https?:\/\//i.test(html));
    const escaped = renderHtmlBody('<script>alert(1)</script>');
    assert.match(escaped, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(escaped, /<script>/);
    const card = buildPushCard('测试账号已下线', raw);
    assert.equal(card.title, '测试账号已下线');
    assert.deepEqual(card.fields, [
        { label: '下线时间', value: '2027-01-01 16:20:33' },
        { label: '下线原因', value: '被踢下线：登录态失效' },
    ]);
    assert.deepEqual(card.paragraphs, ['建议尽快重新登录']);
    const htmlContent = renderPushContent('测试账号已下线', raw, 'html');
    assert.equal(htmlContent.content, html);
    assert.equal(renderPushContent('测试账号已下线', raw, 'text').content, raw);
});

test('Telegram Markdown 正确转义且 HTML 模式使用支持的标签', () => {
    const md = renderTelegramMarkdown('测试账号（1）', '时间：2027-01-01 16:20:33\n状态：被踢下线!');
    assert.match(md, /^\*测试账号（1）\*/);
    assert.match(md, /2027\\-01\\-01 16:20:33/);
    assert.match(md, /被踢下线\\!/);
    const html = renderTelegramHtml('<b>标题</b>', '状态：在线 & 正常');
    assert.match(html, /<b>&lt;b&gt;标题&lt;\/b&gt;<\/b>/);
    assert.match(html, /在线 &amp; 正常/);
});

test('Telegram 发送器按格式设置 parse_mode，文本模式不设置', async () => {
    const calls = stubPost(() => ({ ok: true }));
    const base = { token: 'bot123#456', title: '测试标题', rawContent: '状态：在线', markdown: '**状态：**在线', html: '<b>状态：</b>在线' };
    const markdown = await sendTelegramMessage({ ...base, format: 'markdown' });
    assert.equal(markdown.code, '0');
    assert.equal(calls[0].url, 'https://api.telegram.org/botbot123/sendMessage');
    assert.equal(calls[0].body.parse_mode, 'MarkdownV2');
    assert.match(calls[0].body.text, /\*测试标题\*/);
    const html = await sendTelegramMessage({ ...base, format: 'html' });
    assert.equal(html.code, '0');
    assert.equal(calls[1].body.parse_mode, 'HTML');
    assert.match(calls[1].body.text, /<b>测试标题<\/b>/);
    await sendTelegramMessage({ ...base, format: 'text' });
    assert.equal(calls[2].body.parse_mode, undefined);
    assert.match(calls[2].body.text, /^测试标题/);
});

test('PushPlus、PushDeer、WxPusher 按格式提交模板或 contentType', async () => {
    let calls = stubPost(() => ({ code: 200 }));
    await sendPushPlusMessage({ format: 'html', token: 't', title: 'T', content: '<div>H</div>' });
    await sendPushPlusMessage({ format: 'markdown', token: 't', title: 'T', content: '**M**' });
    await sendPushPlusMessage({ format: 'text', token: 't', title: 'T', content: 'P' });
    assert.deepEqual(calls.map(call => call.body.template), ['html', 'markdown', 'txt']);
    assert.deepEqual(calls.map(call => call.body.content), ['<div>H</div>', '**M**', 'P']);
    calls = stubPost(() => ({ code: 0 }));
    await sendPushDeerMessage({ format: 'markdown', token: 'pd', title: 'T', content: '**M**' });
    await sendPushDeerMessage({ format: 'text', token: 'pd', title: 'T', content: 'P' });
    assert.deepEqual(calls.map(call => call.body.type), ['markdown', 'text']);
    calls = stubPost(() => ({ code: 1000 }));
    await sendWxPusherMessage({ format: 'html', token: 'app#1,2', title: 'T', content: '<div>H</div>' });
    await sendWxPusherMessage({ format: 'markdown', token: 'app#1', title: 'T', content: '**M**' });
    await sendWxPusherMessage({ format: 'text', token: 'app#1', title: 'T', content: 'P' });
    assert.deepEqual(calls.map(call => call.body.contentType), [2, 3, 1]);
    assert.deepEqual(calls[0].body.topicIds, [1, 2]);
});

test('企微应用、企微群机器人与飞书按格式发送，飞书卡片不带链接', async () => {
    const getCalls = stubGet(() => ({ access_token: 'at' }));
    let posts = stubPost(() => ({ errcode: 0 }));
    await sendWeComMessage({ format: 'markdown', token: 'corp#secret#100#u1', title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
    assert.equal(getCalls.length, 1);
    assert.equal(posts[0].body.msgtype, 'markdown');
    assert.match(posts[0].body.markdown.content, /\*\*T\*\*/);
    await sendQywxamMessage({ format: 'markdown', params: { corpId: 'corp', corpSecret: 'secret', agentId: '100', touser: 'u1' }, title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
    assert.equal(posts[1].body.msgtype, 'markdown');
    await sendWeComBotMessage({ format: 'markdown', token: 'key', title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
    assert.equal(posts[2].body.msgtype, 'markdown');
    assert.match(posts[2].body.markdown.content, /\*\*T\*\*/);
    posts = stubPost(() => ({ code: 0 }));
    await sendFeishuMessage({ format: 'card', token: 'hook-token', title: 'T', markdown: '**M**', rawContent: 'P' });
    assert.equal(posts[0].body.msg_type, 'interactive');
    assert.equal(posts[0].body.card.schema, '2.0');
    assert.equal(posts[0].body.card.header.title.content, 'T');
    assert.ok(!JSON.stringify(posts[0].body).includes('http'));
    await sendFeishuMessage({ format: 'text', token: 'hook-token', title: 'T', rawContent: 'P' });
    assert.equal(posts[1].body.msg_type, 'text');
    posts = stubPost(() => ({ code: '0' }));
    await sendWeComBotMessage({ format: 'markdown', token: 'key', title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
});

test('Gotify、Ntfy、PushMe、Opush、WxPusher SPT、微加机器人按格式发送', async () => {
    let posts = stubPost(() => ({ id: 1 }));
    await sendGotifyMessage({ format: 'markdown', endpoint: 'https://gotify.example', token: 't', title: 'T', content: '**M**' });
    assert.equal(posts[0].options.headers['Content-Type'], 'application/json');
    assert.equal(posts[0].body.message, '**M**');
    assert.equal(posts[0].body.extras['client::display'].contentType, 'text/markdown');
    posts = stubPost(() => ({ id: 'n1' }));
    await sendNtfyMessage({ format: 'markdown', token: '', params: { topic: 'farm' }, title: 'T', content: '**M**' });
    assert.equal(posts[0].options.headers['X-Markdown'], 'yes');
    posts = stubPost(() => ({ code: 200 }));
    await sendPushMeMessage({ format: 'markdown', token: 'key', title: 'T', content: '**M**' });
    await sendPushMeMessage({ format: 'html', token: 'key', title: 'T', content: '<div>H</div>' });
    assert.deepEqual(posts.map(call => call.body.type), ['markdown', 'html']);
});

test('Opush、WxPusher SPT、微加机器人、Chronocat 按格式发送', async () => {
    let posts = stubPost(() => ({ code: 200 }));
    await sendOpushMessage({ format: 'markdown', token: 'key', title: 'T', content: '**M**' });
    assert.equal(posts[0].body.markdown, '**M**');
    assert.equal(posts[0].body.body, undefined);
    posts = stubPost(() => ({ code: 1000 }));
    await sendWxPusherSptMessage({ format: 'markdown', token: 'spt1', title: 'T', content: '**M**' });
    assert.equal(posts[0].body.contentType, 3);
    assert.equal(posts[0].body.content, '**M**');
    await sendWxPusherSptMessage({ format: 'html', token: 'spt1', title: 'T', content: '<div>H</div>' });
    assert.equal(posts[1].body.contentType, 2);
    await sendWxPusherSptMessage({ format: 'text', token: 'spt1', title: 'T', content: 'P' });
    assert.equal(posts[2].body.contentType, 1);
    posts = stubPost(() => ({ code: 200 }));
    await sendWePlusBotMessage({ format: 'html', token: 'tk', title: 'T', content: '<div>H</div>' });
    assert.equal(posts[0].body.template, 'html');
    assert.equal(posts[0].body.content, '<div>H</div>');
    await sendWePlusBotMessage({ format: 'text', token: 'tk', title: 'T', content: 'P'.repeat(801) });
    assert.equal(posts[1].body.template, 'html');
    posts = stubPost(() => ({ status: 200 }));
    const chrono = await sendChronocatMessage({ format: 'markdown', endpoint: 'http://127.0.0.1:16530', token: 'tk', params: { qq: 'user_id=123;group_id=456' }, title: 'T', content: '**M**' });
    assert.equal(chrono.code, '0');
    assert.equal(posts.length, 2);
    assert.equal(posts[0].url, 'http://127.0.0.1:16530/v1/message.create');
    assert.equal(posts[0].body.channel_id, 'private:123');
    assert.equal(posts[1].body.channel_id, '456');
    assert.match(posts[0].body.content, /chronocat:markdown/);
});

test('Webhook、Discord、Bark、MeoW 按格式发送', async () => {
    let posts = stubPost(() => ({}));
    await sendWebhookMessage({ format: 'markdown', endpoint: 'https://hook.example', title: 'T', content: '**M**' });
    assert.deepEqual(posts[0].body, { title: 'T', content: '**M**' });
    posts = stubPost(() => ({}));
    await sendDiscordMessage({ format: 'card', token: 'id#token', title: 'T', rawContent: '状态：在线', card: { title: 'T', fields: [{ label: '状态', value: '在线' }], paragraphs: [] } });
    assert.ok(Array.isArray(posts[0].body.embeds));
    assert.equal(posts[0].body.embeds[0].title, 'T');
    assert.equal(posts[0].body.embeds[0].url, undefined);
    assert.ok(!JSON.stringify(posts[0].body).includes('http'));
    await sendDiscordMessage({ format: 'markdown', token: 'id#token', title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
    assert.match(posts[1].body.content, /^\*\*T\*\*/);
    posts = stubPost(() => ({ code: 200 }));
    const getCalls = stubGet(() => ({ code: 200 }));
    await sendBarkMessage({ format: 'markdown', token: 'bark-key', title: 'T', content: '**M**', markdown: '**M**', rawContent: 'P' });
    assert.equal(posts[0].url, 'https://api.day.app/bark-key');
    assert.equal(posts[0].body.markdown, '**M**');
    assert.equal(posts[0].body.action, 'none');
    await sendBarkMessage({ format: 'text', token: 'bark-key', title: 'T', content: 'P' });
    assert.equal(getCalls[0].url, 'https://api.day.app/bark-key/T/P/');
    posts = stubPost(() => ({ status: 200 }));
    const meow = await sendMeowMessage({ format: 'html', endpoint: 'https://api.chuckfang.com', token: 'nick', title: 'T', content: '<div>H</div>', html: '<div>H</div>', rawContent: 'P' });
    assert.equal(meow.status, 200);
    assert.match(posts[0].url, /\?msgType=html&htmlHeight=350$/);
    assert.equal(posts[0].body.msg, '<div>H</div>');
});

test('Markdown 或 HTML 发送失败后自动重试纯文本，卡片不重试', async () => {
    let calls = [];
    let attempt = 0;
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        attempt += 1;
        return { status: 200, data: attempt === 1 ? { code: 1001, msg: 'markdown not supported' } : { code: 1000 } };
    };
    const result = await sendPushooMessage({
        channel: 'wxpusherspt',
        token: 'spt1',
        title: '账号下线提醒',
        content: '下线时间：2027-01-01 16:20:33\n下线原因：被踢下线',
        format: 'markdown',
    });
    assert.equal(result.ok, true);
    assert.equal(result.requestedFormat, 'markdown');
    assert.equal(result.usedFormat, 'text');
    assert.equal(result.fallbackUsed, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(call => call.body.contentType), [3, 1]);
    assert.equal(calls[1].body.content, '下线时间：2027-01-01 16:20:33\n下线原因：被踢下线');
    calls = [];
    attempt = 0;
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        attempt += 1;
        if (attempt === 1) throw new Error('html rejected');
        return { status: 200, data: {} };
    };
    const htmlResult = await sendPushooMessage({
        channel: 'webhook',
        endpoint: 'https://hook.example',
        title: 'T',
        content: '状态：在线',
        format: 'html',
    });
    assert.equal(htmlResult.ok, true);
    assert.equal(htmlResult.fallbackUsed, true);
    assert.equal(calls.length, 2);
    assert.match(calls[0].body.content, /<div style=/);
    assert.equal(calls[1].body.content, '状态：在线');
    calls = [];
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        throw new Error('card rejected');
    };
    const cardResult = await sendPushooMessage({
        channel: 'discord',
        token: 'id#token',
        title: 'T',
        content: '状态：在线',
        format: 'card',
    });
    assert.equal(cardResult.ok, false);
    assert.equal(calls.length, 1);
});

test('不支持的格式自动回退纯文本，钉钉卡片不带按钮或链接', async () => {
    let calls = stubPost(() => ({ errcode: 0 }));
    const ignored = await sendPushooMessage({ channel: 'telegram', token: 'bot#chat', title: 'T', content: '状态：在线', format: 'card' });
    assert.equal(calls[0].url, 'https://api.telegram.org/botbot/sendMessage');
    assert.equal(ignored.requestedFormat, 'text');
    assert.equal(calls[0].body.parse_mode, undefined);
    calls = stubPost(() => ({ errcode: 0 }));
    const card = await sendPushooMessage({
        channel: 'dingtalk',
        endpoint: 'https://oapi.dingtalk.com/robot/send?access_token=test-token',
        title: 'T',
        content: '状态：在线',
        format: 'card',
    });
    assert.equal(card.ok, true);
    assert.equal(calls[0].body.msgtype, 'actionCard');
    assert.equal(calls[0].body.actionCard.singleURL, undefined);
    assert.equal(calls[0].body.actionCard.btns, undefined);
});

test('格式功能接线覆盖所有改动文件', () => {
    const files = [
        'core/src/config/push-channels.ts',
        'core/src/services/push-format.ts',
        'core/src/services/push-format-senders.ts',
        'core/src/services/push.ts',
        'core/src/services/push-extra.ts',
        'core/src/types/config.ts',
        'core/src/models/store/shared-state.ts',
        'core/src/models/store/global-config.ts',
        'core/src/runtime/relogin-reminder.ts',
        'core/src/controllers/admin/account-routes.ts',
        'web/src/utils/push-channels.ts',
        'web/src/stores/setting.ts',
        'web/src/composables/settings/useUserSettings.ts',
        'web/src/components/settings/OfflineReminderCard.vue',
    ];
    for (const file of files) assert.ok(readSource(file).length > 0, file);
    assert.match(readSource('core/src/config/push-channels.ts'), /PUSH_CHANNEL_FORMATS/);
    assert.match(readSource('core/src/services/push-format.ts'), /renderPushContent/);
    assert.match(readSource('core/src/services/push-format-senders.ts'), /sendFormatChannelMessage/);
    assert.match(readSource('core/src/services/push.ts'), /fallbackUsed: true/);
    assert.match(readSource('core/src/services/push-extra.ts'), /client::display/);
    assert.match(readSource('core/src/types/config.ts'), /pushFormat: PushMessageFormat/);
    assert.match(readSource('core/src/models/store/shared-state.ts'), /pushFormat: 'text'/);
    assert.match(readSource('core/src/models/store/global-config.ts'), /normalizePushFormat/);
    assert.match(readSource('core/src/runtime/relogin-reminder.ts'), /format: channelCfg\.pushFormat/);
    assert.match(readSource('core/src/controllers/admin/account-routes.ts'), /normalizePushFormat\(channel, cfg\.pushFormat\)/);
    assert.match(readSource('core/src/services/push.ts'), /requestedFormat: format/);
});
