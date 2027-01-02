import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8')
}

test('账号设置页提供好友互动自动化区块与选定好友勾选', () => {
  const source = read('web/src/components/settings/panels/FriendSettingsPanel.vue')
  assert.match(source, /好友互动自动化/)
  assert.match(source, /close_friend_auto_enabled/)
  assert.match(source, /close_friend_auto_place_item/)
  assert.match(source, /close_friend_auto_claim_reward/)
  assert.match(source, /close_friend_auto_interval_minutes/)
  assert.match(source, /v-model="automation\.automation\.close_friend_auto_gids"/)
  assert.match(source, /只有勾选的才会放道具，普通好友即可/)
})

test('「刷新好友」按钮走统一的账号来源并给出加载与失败反馈', () => {
  const source = read('web/src/components/settings/panels/FriendSettingsPanel.vue')
  // 账号来源必须优先取设置页传入的当前账号，避免父级没传时按钮点了没反应。
  assert.match(source, /const closeFriendAccountId = computed\(\(\) => String\(props\.currentAccountId \|\| ''\)\)/)
  assert.match(source, /@click="reloadCloseFriendFriends\(true\)"/)
  assert.match(source, /:loading="closeFriendFriendsLoading"/)
  assert.match(source, /const result = await friendStore\.fetchFriends\(accountId, forceSync\)/)
  assert.match(source, /if \(!result\?\.ok\)/)
  assert.match(source, /好友列表为空，确认该账号已登录后再刷新/)
  assert.match(source, /watch\(\[closeFriendAccountId, needsCloseFriendList\]/)
})

test('好友 store 的拉取结果区分成功与拒绝，不再静默失败', () => {
  const store = read('web/src/stores/friend.ts')
  assert.match(store, /Promise<\{ ok: boolean, error\?: string \}>/)
  assert.match(store, /return \{ ok: false, error: res\.data\.error \|\| '读取好友列表失败' \}/)
  assert.match(store, /return \{ ok: true \}/)
})

test('前端配置类型与默认值覆盖密友自动化开关', () => {
  const setting = read('web/src/stores/setting.ts')
  assert.match(setting, /close_friend_auto_enabled\?: boolean/)
  assert.match(setting, /close_friend_auto_interval_minutes\?: number/)
  assert.match(setting, /close_friend_auto_gids\?: number\[\]/)

  const defaults = read('web/src/composables/settings/useAutomationSettings.ts')
  assert.match(defaults, /close_friend_auto_enabled: false/)
  assert.match(defaults, /close_friend_auto_interval_minutes: 30/)
  assert.match(defaults, /close_friend_auto_gids: \[\] as number\[\]/)
})
