const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { PUSH_CHANNEL_NONE, isPushChannelUnconfigured, normalizePushParams, validatePushChannelConfig, PUSHOO_CHANNELS } = require('../dist/config/push-channels');
const { hasNewChannelSender } = require('../dist/services/push-extra');

test('新渠道全部登记且具备发送实现', () => {
    const channels = ['gotify', 'ntfy', 'pushme', 'wxpusherspt', 'wpush', 'opush', 'openilink', 'synologychat', 'weplusbot', 'aibotk', 'chronocat', 'qywxam', 'meowpush'];
    for (const channel of channels) {
        assert.equal(PUSHOO_CHANNELS.has(channel), true, channel);
        assert.equal(hasNewChannelSender(channel), true, channel);
    }
    assert.equal(PUSHOO_CHANNELS.has('meow'), true);
    assert.equal(PUSHOO_CHANNELS.has('smtp'), true);
});

test('推送参数归一化会去除空白值并转换为字符串', () => {
    const params = normalizePushParams({ topic: '  my-topic  ', priority: 3, empty: '  ', none: null });
    assert.deepEqual(params, { topic: 'my-topic', priority: '3' });
    assert.deepEqual(normalizePushParams(['bad']), {});
});

test('旧的单渠道校验保持不变', () => {
    assert.equal(validatePushChannelConfig({}), '推送渠道不能为空');
    assert.equal(validatePushChannelConfig({ channel: 'none' }), '当前未启用推送渠道');
    assert.match(validatePushChannelConfig({ channel: 'smtp' }), /SMTP/);
    assert.match(validatePushChannelConfig({ channel: 'webhook' }), /Webhook/);
    assert.equal(validatePushChannelConfig({ channel: 'webhook', endpoint: 'https://example.test' }), '');
    assert.match(validatePushChannelConfig({ channel: 'qmsg' }), /Token/);
    assert.equal(validatePushChannelConfig({ channel: 'qmsg', token: 'k' }), '');
});

test('PUSH_CHANNEL_NONE 与 isPushChannelUnconfigured 判定未配置与部分配置', () => {
    assert.equal(PUSH_CHANNEL_NONE, 'none');
    assert.equal(PUSHOO_CHANNELS.has(PUSH_CHANNEL_NONE), false);
    assert.equal(isPushChannelUnconfigured(), true);
    assert.equal(isPushChannelUnconfigured({ channel: '' }), true);
    assert.equal(isPushChannelUnconfigured({ channel: 'none' }), true);
    assert.equal(isPushChannelUnconfigured({ channel: 'webhook', endpoint: '' }), true);
    assert.equal(isPushChannelUnconfigured({ channel: 'smtp', smtpHost: 'smtp.qq.com' }), false);
    assert.equal(isPushChannelUnconfigured({ channel: 'meowpush', token: 'bad' }), false);
    assert.equal(isPushChannelUnconfigured({ channel: 'ntfy', params: { topic: 'farm' } }), false);
});

test('qinglong 新渠道按必要字段校验', () => {
    assert.equal(validatePushChannelConfig({ channel: 'gotify', endpoint: 'https://push.example', token: 't' }), '');
    assert.match(validatePushChannelConfig({ channel: 'gotify', endpoint: 'https://push.example' }), /Gotify/);
    assert.equal(validatePushChannelConfig({ channel: 'ntfy', params: { topic: 'farm' } }), '');
    assert.match(validatePushChannelConfig({ channel: 'ntfy' }), /Topic/);
    assert.equal(validatePushChannelConfig({ channel: 'pushme', token: 'k' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'wxpusherspt', token: 'spt1' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'wpush', token: 'k' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'opush', token: 'k' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'openilink', token: 'k' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'synologychat', endpoint: 'https://chat.example' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'weplusbot', token: 'k' }), '');
    assert.equal(validatePushChannelConfig({ channel: 'aibotk', token: 'k', params: { type: 'room', name: '群' } }), '');
    assert.match(validatePushChannelConfig({ channel: 'aibotk', token: 'k', params: { name: '群' } }), /智能微秘书/);
    assert.equal(validatePushChannelConfig({ channel: 'chronocat', endpoint: 'http://127.0.0.1:16530', token: 't', params: { qq: 'user_id=123' } }), '');
    assert.equal(validatePushChannelConfig({ channel: 'qywxam', params: { corpId: 'a', corpSecret: 'b', touser: 'c', agentId: '1' } }), '');
    assert.match(validatePushChannelConfig({ channel: 'qywxam', params: { corpId: 'a' } }), /企业微信应用消息/);
    assert.match(validatePushChannelConfig({ channel: 'meowpush', token: 'abc' }), /mp/);
    assert.equal(validatePushChannelConfig({ channel: 'meowpush', token: 'mp-key' }), '');
});

test('qinglong 推送渠道在配置、分发、提醒与测试接口中完成接线', () => {
    const root = path.resolve(__dirname, '../..');
    const readSource = relative => fs.readFileSync(path.join(root, relative), 'utf8');
    const files = [
        'core/src/config/push-channels.ts',
        'core/src/services/push-extra.ts',
        'core/src/services/push-format.ts',
        'core/src/services/push-format-senders.ts',
        'core/src/services/push.ts',
        'core/src/runtime/relogin-reminder.ts',
        'core/src/controllers/admin/account-routes.ts',
        'core/src/models/store/global-config.ts',
        'core/src/models/store/shared-state.ts',
        'core/src/types/config.ts',
    ];
    for (const file of files) assert.ok(readSource(file).length > 0, file);
    assert.match(readSource('core/src/services/push.ts'), /result = await sendNewChannelMessage\(channel, sendPayload\)/);
    assert.match(readSource('core/src/services/push.ts'), /hasFormatChannelSender\(channel\)/);
    assert.match(readSource('core/src/runtime/relogin-reminder.ts'), /params: channelCfg\.params/);
    assert.match(readSource('core/src/controllers/admin/account-routes.ts'), /normalizePushParams\(cfg\.params\)/);
    assert.match(readSource('core/src/models/store/global-config.ts'), /normalizePushParams\(src\.params\)/);
    assert.match(readSource('core/src/models/store/shared-state.ts'), /PUSHOO_CHANNELS.*config\/push-channels/);
    assert.match(readSource('core/src/types/config.ts'), /params: Record<string, string>/);
});
