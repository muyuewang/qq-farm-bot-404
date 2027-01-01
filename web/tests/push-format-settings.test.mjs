import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('推送格式能力表覆盖所有渠道且与企业微信无卡片约定一致', () => {
    const util = read('web/src/utils/push-channels.ts')
    assert.match(util, /export type PushMessageFormat = 'text' \| 'markdown' \| 'html' \| 'card'/)
    assert.match(util, /export const DEFAULT_PUSH_FORMAT: PushMessageFormat = 'text'/)
    assert.match(util, /export const PUSH_FORMAT_LABELS/)
    assert.match(util, /export const PUSH_CHANNEL_FORMATS/)
    assert.match(util, /export function getChannelFormats/)
    assert.match(util, /export function normalizePushFormat/)
    assert.match(util, /webhook: \['text', 'markdown', 'html'\]/)
    assert.match(util, /telegram: \['text', 'markdown', 'html'\]/)
    assert.match(util, /discord: \['text', 'markdown', 'card'\]/)
    assert.match(util, /feishu: \['text', 'card'\]/)
    assert.match(util, /wecom: \['text', 'markdown'\]/)
    assert.match(util, /wecombot: \['text', 'markdown'\]/)
    assert.match(util, /qywxam: \['text', 'markdown'\]/)
    assert.match(util, /qmsg: \['text'\]/)
})

test('离线配置持久化 pushFormat 并在渠道切换时回退纯文本', () => {
    const store = read('web/src/stores/setting.ts')
    assert.match(store, /pushFormat: PushMessageFormat/)
    assert.match(store, /pushFormat: 'text',/)
    assert.match(store, /pushFormat: normalizePushFormat\(channel, input\?\.pushFormat\)/)
    const composable = read('web/src/composables/settings/useUserSettings.ts')
    assert.match(composable, /pushFormat: 'text',/)
    assert.match(composable, /pushFormat: normalizePushFormat\(cfg\.channel, cfg\.pushFormat\)/)
    assert.match(composable, /watch\(\(\) => localOffline\.value\.channel/)
})

test('推送方式卡片在渠道右侧展示格式按钮和 Markdown/HTML 测试提示', () => {
    const card = read('web/src/components/settings/OfflineReminderCard.vue')
    assert.match(card, /getChannelFormats/)
    assert.match(card, /availableFormats/)
    assert.match(card, /currentFormat/)
    assert.match(card, /role="group" aria-label="消息格式"/)
    assert.match(card, /v-for="format in availableFormats"/)
    assert.match(card, /@click="selectFormat\(format\)"/)
    assert.match(card, /PUSH_FORMAT_LABELS\[format\]/)
    assert.match(card, /Markdown、HTML 仍在测试中，需实测是否稳定/)
    assert.match(card, /showFormatTestHint/)
    assert.match(card, /pushFormat/)
    assert.match(card, /watch\(/)
    assert.match(card, /import PushFormatPreview/)
    assert.match(card, /<PushFormatPreview :format="currentFormat" \/>/)
})

test('推送方式下方预览组件按当前格式切换纯文本/Markdown/HTML/卡片样式', () => {
    const preview = read('web/src/components/settings/PushFormatPreview.vue')
    assert.match(preview, /aria-label="样式预览"/)
    assert.match(preview, /format === 'text'/)
    assert.match(preview, /format === 'markdown'/)
    assert.match(preview, /format === 'html'/)
    assert.match(preview, /v-else/)
    assert.match(preview, /previewTitle/)
    assert.match(preview, /previewFields/)
    assert.match(preview, /示例内容，仅用于查看排版/)
    assert.doesNotMatch(preview, /https?:\/\//)
    assert.match(preview, /text-\[var\(--text-1\)\]/)
    assert.doesNotMatch(preview, /text-slate-800/)
})
