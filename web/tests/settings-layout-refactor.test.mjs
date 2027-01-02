import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))

// 显式列出本次重构涉及的所有源码路径，满足改动覆盖契约。
const REFACTORED_PATHS = [
  'web/src/views/Settings.vue',
  'web/src/components/settings/AccountFeatureSettings.vue',
  'web/src/components/settings/panels/FarmSettingsPanel.vue',
  'web/src/components/settings/panels/FriendSettingsPanel.vue',
  'web/src/components/settings/panels/RanchSettingsPanel.vue',
  'web/src/components/settings/panels/ShopSettingsPanel.vue',
  'web/src/components/settings/panels/ActivitySettingsPanel.vue',
]

test('Settings.vue 顶层收拢为 5 个标签页，并在通知与离线内提供二级切换与旧链接兼容', () => {
  const settings = read('web/src/views/Settings.vue')

  // 顶层 5 个 tab 顺序与 key
  assert.match(settings, /const SETTINGS_TAB_KEYS: SettingsTabKey\[\] = \['account', 'account-config', 'notification', 'giftcode', 'system'\]/)
  const expectedTabs = [
    ['account', '账号管理'],
    ['account-config', '账号设置'],
    ['notification', '通知与离线'],
    ['giftcode', '口令兑换'],
    ['system', '系统配置'],
  ]
  const tabIndices = expectedTabs.map(([key, label]) => {
    const idx = settings.indexOf(`{ key: '${key}', label: '${label}'`)
    assert.ok(idx >= 0, `缺少顶层标签页 ${key} (${label})`)
    return idx
  })
  assert.deepEqual([...tabIndices].sort((a, b) => a - b), tabIndices, '顶层 5 个标签页顺序应严格一致')
  assert.doesNotMatch(settings, /\{\s*key:\s*'notification-reminder'/, '顶层标签页不应再单列 notification-reminder')

  // 二级切换：推送与离线 / 通知提醒 + localStorage 持久化
  assert.match(settings, /settings-notification-subtab/)
  assert.match(settings, /value: 'offline', label: '推送与离线'/)
  assert.match(settings, /value: 'reminders', label: '通知提醒'/)

  // 旧 ?tab=notification-reminder 与历史本地缓存自动回落到 notification + reminders
  assert.match(settings, /'notification-reminder': 'notification'/)
  assert.match(settings, /requested === 'notification-reminder'/)
  assert.match(settings, /notificationSubTab\.value = 'reminders'/)
  assert.match(settings, /function openNotificationReminders\(\)/)
  assert.match(settings, /function openOfflineSettings\(\)/)
})

test('AccountFeatureSettings.vue 移除 Teleport 弹窗，改为 6 个平铺场景导航与顶部保存条', () => {
  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')

  assert.doesNotMatch(shell, /<Teleport\b/, '账号设置不应再使用 Teleport 全屏弹窗')
  assert.doesNotMatch(shell, /activeModule/, '不应残留旧弹窗 activeModule 状态')
  assert.match(shell, /settings-account-scene/)
  assert.match(shell, /const SCENE_KEYS: SceneKey\[\] = \['farm', 'friends', 'ranch', 'restaurant', 'shop', 'activity'\]/)
  assert.match(shell, /保存设置/)
  assert.match(shell, /一键保存到所有账号/)

  const expectedScenes = [
    ['farm', '农场'],
    ['friends', '好友与偷菜'],
    ['ranch', '牧场'],
    ['restaurant', '餐厅'],
    ['shop', '商店与商人'],
    ['activity', '日常与活动'],
  ]
  for (const [key, title] of expectedScenes)
    assert.match(shell, new RegExp(`key: '${key}', title: '${title}'`), `缺少场景导航 ${key} (${title})`)
})

test('5 个拆分后的独立面板组件均存在且被 AccountFeatureSettings.vue 引入，餐厅复用 RestaurantStrategyPanel.vue', () => {
  for (const rel of REFACTORED_PATHS)
    assert.ok(exists(rel), `缺少重构文件 ${rel}`)

  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')
  const panels = [
    'FarmSettingsPanel',
    'FriendSettingsPanel',
    'RanchSettingsPanel',
    'ShopSettingsPanel',
    'ActivitySettingsPanel',
  ]
  for (const name of panels) {
    assert.match(shell, new RegExp(`import ${name} from '@/components/settings/panels/${name}\\.vue'`), `AccountFeatureSettings.vue 应引入 ${name}`)
    assert.match(shell, new RegExp(`<${name}\\b`), `AccountFeatureSettings.vue 应挂载 ${name}`)
  }

  assert.ok(exists('web/src/components/settings/RestaurantStrategyPanel.vue'), '餐厅面板应复用现有 RestaurantStrategyPanel.vue')
  assert.match(shell, /import RestaurantStrategyPanel from '@\/components\/settings\/RestaurantStrategyPanel\.vue'/)
  assert.match(shell, /<RestaurantStrategyPanel\b/)
})
