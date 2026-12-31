const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const axios = require('axios').default;
const {
    sendGotifyMessage,
    sendNtfyMessage,
    sendWxPusherSptMessage,
    sendQywxamMessage,
    sendChronocatMessage,
    sendSynologyChatMessage,
    sendMeowPushMessage,
} = require('../dist/services/push-extra');

const originalPost = axios.post;
const originalGet = axios.get;
after(() => { axios.post = originalPost; axios.get = originalGet; });

function stubPost(handler) {
    const calls = [];
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        return { status: 200, data: handler ? handler(url, body, options) : { ok: true }, ...(handler ? {} : {}) };
    };
    return calls;
}

test('Gotify 使用表单请求并携带标题内容与优先级', async () => {
    const calls = stubPost(() => ({ id: 1 }));
    const result = await sendGotifyMessage({
        endpoint: 'https://gotify.example/',
        token: 'app-token',
        params: { priority: '5' },
        title: '测试标题',
        content: '日报内容',
    });
    assert.equal(result.code, '0');
    assert.equal(calls[0].url, 'https://gotify.example/message?token=app-token');
    assert.match(calls[0].body, /title=/);
    assert.match(calls[0].body, /priority=5/);
    assert.equal(calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
});

test('Ntfy 发送到 topic 并编码标题与鉴权头', async () => {
    const calls = stubPost(() => ({ id: 'n1' }));
    const result = await sendNtfyMessage({
        endpoint: '',
        token: 'tk',
        params: { topic: 'farm', priority: '4' },
        title: '账号下线提醒',
        content: '内容',
    });
    assert.equal(result.code, '0');
    assert.equal(calls[0].url, 'https://ntfy.sh/farm');
    assert.match(calls[0].options.headers.Title, /^=\?utf-8\?B\?/);
    assert.equal(calls[0].options.headers.Priority, '4');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer tk');
});

test('WxPusher SPT 多 SPT 使用 sptList，单个使用 spt', async () => {
    let calls = stubPost(() => ({ code: 1000 }));
    let result = await sendWxPusherSptMessage({ token: 'spt1,spt2', title: 'T', content: 'C' });
    assert.equal(result.code, '0');
    assert.deepEqual(calls[0].body.sptList, ['spt1', 'spt2']);
    calls = stubPost(() => ({ code: 1000 }));
    result = await sendWxPusherSptMessage({ token: 'spt1', title: 'T', content: 'C' });
    assert.equal(result.code, '0');
    assert.equal(calls[0].body.spt, 'spt1');
});

test('企业微信应用消息先取 token 再发送 text 消息', async () => {
    const calls = stubPost(() => ({ errcode: 0 }));
    axios.get = async (url, options) => {
        assert.equal(url, 'https://qyapi.weixin.qq.com/cgi-bin/gettoken');
        assert.equal(options.params.corpid, 'corp');
        assert.equal(options.params.corpsecret, 'secret');
        return { data: { access_token: 'token-1' } };
    };
    const result = await sendQywxamMessage({
        params: { corpId: 'corp', corpSecret: 'secret', touser: 'user1|user2', agentId: '100' },
        title: 'T',
        content: 'C',
    });
    assert.equal(result.code, '0');
    assert.match(calls[0].url, /message\/send\?access_token=token-1/);
    assert.equal(calls[0].body.touser, 'user1|user2');
    assert.equal(calls[0].body.agentid, '100');
    assert.equal(calls[0].body.msgtype, 'text');
});

test('Chronocat 按 user_id/group_id 拆分为多个目标', async () => {
    const original = axios.post;
    const calls = [];
    axios.post = async (url, body, options) => {
        calls.push({ url, body, options });
        return { status: 200 };
    };
    try {
        const result = await sendChronocatMessage({
            endpoint: 'http://127.0.0.1:16530/',
            token: 'tk',
            params: { qq: 'user_id=123;group_id=456' },
            title: 'T',
            content: 'C',
        });
        assert.equal(result.code, '0');
        assert.equal(calls.length, 2);
        assert.deepEqual(calls.map(call => call.body.peer), [
            { chatType: 1, peerUin: '123' },
            { chatType: 2, peerUin: '456' },
        ]);
        assert.equal(calls[0].url, 'http://127.0.0.1:16530/api/message/send');
        assert.equal(calls[0].options.headers.Authorization, 'Bearer tk');
    } finally {
        axios.post = original;
    }
});

test('Synology Chat 拼接地址并提交 payload 表单', async () => {
    const calls = stubPost(() => ({ success: true }));
    const result = await sendSynologyChatMessage({
        endpoint: 'https://chat.example/incoming',
        token: '?token=abc',
        title: 'T',
        content: 'C',
    });
    assert.equal(result.code, '0');
    assert.equal(calls[0].url, 'https://chat.example/incoming?token=abc');
    const payload = new URLSearchParams(calls[0].body).get('payload');
    assert.deepEqual(JSON.parse(payload), { text: 'T\nC' });
});

test('喵Push 需要 mp 开头密钥并校验受理结果', async () => {
    let calls = stubPost(() => ({ accepted: 1, failed: 0 }));
    let result = await sendMeowPushMessage({ token: 'mp-key', params: { group: 'farm', level: 'active' }, title: 'T', content: 'C' });
    assert.equal(result.code, '0');
    assert.equal(calls[0].body.key, 'mp-key');
    assert.equal(calls[0].body.group, 'farm');
    assert.equal(calls[0].body.level, 'active');
    result = await sendMeowPushMessage({ token: 'bad-key', title: 'T', content: 'C' });
    assert.equal(result.code, 'error');
});
