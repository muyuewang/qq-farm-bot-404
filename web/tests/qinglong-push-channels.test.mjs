import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('推送渠道选项包含 qinglong 新增渠道并保留原有渠道', () => {
    const composable = read('web/src/composables/settings/useUserSettings.ts')
    for (const label of ['Gotify', 'Ntfy', 'PushMe', 'WxPusher 极简 (SPT)', 'WPush', 'Opush', 'OpeniLink', 'Synology Chat', '微加机器人', '智能微秘书', 'Chronocat', '企业微信应用消息', '喵Push'])
        assert.ok(composable.includes("label: '" + label + "'"), '推送方式选项缺少 ' + label)
    for (const existing of ['SMTP 邮件', 'Webhook(自定义接口)', '钉钉', 'Bark', 'Telegram', '飞书', 'WxPusher'])
        assert.ok(composable.includes("label: '" + existing + "'"), '原有渠道不应丢失 ' + existing)
    assert.match(composable, /params: \{\},/)
})

test('推送渠道字段定义覆盖 qinglong 新渠道的必要参数', () => {
    const util = read('web/src/utils/push-channels.ts')
    for (const channel of ['gotify', 'ntfy', 'pushme', 'wxpusherspt', 'wpush', 'opush', 'openilink', 'synologychat', 'weplusbot', 'aibotk', 'chronocat', 'qywxam', 'meowpush'])
        assert.ok(util.includes('  ' + channel + ': ['), '缺少渠道字段定义 ' + channel)
    for (const label of ['Gotify 服务器地址', 'PushMe Key', 'SPT', 'API Key', '推送 Key', 'App Token', 'Chat Webhook 地址', '用户令牌', 'ApiKey', 'Chronocat 地址', 'CorpID', '推送密钥（mp 开头）'])
        assert.ok(util.includes(label), '缺少渠道文案 ' + label)
    assert.match(util, /export function getChannelFields/)
    assert.match(util, /export function getPushFieldValue/)
    assert.match(util, /export function setPushFieldValue/)
})

test('下线提醒卡片只对 Webhook 显示接口地址，其他渠道展示自身字段', () => {
    const card = read('web/src/components/settings/OfflineReminderCard.vue')
    assert.match(card, /getChannelFields/)
    assert.match(card, /getPushFieldValue/)
    assert.match(card, /setPushFieldValue/)
    assert.match(card, /v-if="channelFields.length"/)
    assert.match(card, /v-if="config\.channel === 'webhook'"/)
    assert.doesNotMatch(card, /config\.channel !== 'webhook'/)
    assert.match(card, /interface OfflineReminderConfig \{[\s\S]*?params: Record<string, string>/)
    assert.match(card, /下线提醒/)
})

test('前端离线配置类型与默认值包含 params 并做深合并', () => {
    const store = read('web/src/stores/setting.ts')
    assert.match(store, /export interface OfflineConfig \{[\s\S]*?params: Record<string, string>/)
    assert.match(store, /channel: 'smtp',\n    params: \{\},/)
    assert.match(store, /params: \{\n      \.\.\.\(input\?\.params \|\| \{\}\),\n    \},/)
})
