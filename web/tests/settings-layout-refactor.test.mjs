import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))

// 显式列出本次重构与打磨涉及的所有源码路径，满足改动覆盖契约。
const REFACTORED_PATHS = [
  'web/src/views/Settings.vue',
  'web/src/components/settings/SettingsSection.vue',
  'web/src/components/settings/settings-view-context.ts',
  'web/src/components/settings/AccountFeatureSettings.vue',
  'web/src/components/settings/RestaurantStrategyPanel.vue',
  'web/src/components/settings/panels/FarmSettingsPanel.vue',
  'web/src/components/settings/panels/FriendSettingsPanel.vue',
  'web/src/components/settings/panels/RanchSettingsPanel.vue',
  'web/src/components/settings/panels/ShopSettingsPanel.vue',
  'web/src/components/settings/panels/ActivitySettingsPanel.vue',
]

test('Settings.vue 顶层收拢为 5 个标签页，并在通知与离线内提供二级切换与旧链接兼容', () => {
  const settings = read('web/src/views/Settings.vue')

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

  assert.match(settings, /settings-notification-subtab/)
  assert.match(settings, /value: 'offline', label: '推送与离线'/)
  assert.match(settings, /value: 'reminders', label: '通知提醒'/)

  assert.match(settings, /'notification-reminder': 'notification'/)
  assert.match(settings, /requested === 'notification-reminder'/)
  assert.match(settings, /notificationSubTab\.value = 'reminders'/)
  assert.match(settings, /function openNotificationReminders\(\)/)
  assert.match(settings, /function openOfflineSettings\(\)/)
  assert.match(settings, /overflow-x-clip/, '外层卡片应使用 overflow-x-clip 以允许内部 sticky 吸顶/吸底')
  assert.match(settings, /:saved-version="accountSettingsSavedVersion"/)
})

test('AccountFeatureSettings.vue 提供顶部 6 场景横向吸顶栏、统一工具栏、切场景自动回顶与底部粘性保存条', () => {
  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')

  assert.doesNotMatch(shell, /<Teleport\b/, '账号设置不应再使用 Teleport 全屏弹窗')
  assert.doesNotMatch(shell, /activeModule/, '不应残留旧弹窗 activeModule 状态')
  assert.doesNotMatch(shell, /backdrop-blur/, '不添加全屏 backdrop-filter')
  assert.match(shell, /settings-account-scene/)
  assert.match(shell, /const SCENE_KEYS: SceneKey\[\] = \['farm', 'friends', 'ranch', 'restaurant', 'shop', 'activity'\]/)

  // 顶部 6 场景轻量横向吸顶导航条
  assert.match(shell, /sticky top-0 z-20/)
  assert.match(shell, /border-b-2/)
  assert.match(shell, /正在配置：/)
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

  // 去掉折叠后冗余的左侧 ScrollSpy 目录，改用单栏宽敞布局 + 切场景自动回顶
  assert.doesNotMatch(shell, /<aside\b/, '不应保留冗余的左侧目录栏')
  assert.doesNotMatch(shell, /aria-label="页内目录"/, '不应保留旧页内目录')
  assert.doesNotMatch(shell, /IntersectionObserver/, '去掉左侧 ScrollSpy 后不应残留 IntersectionObserver')
  assert.match(shell, /function scrollToTop\(/)
  assert.match(shell, /\.closest\('\.app-scroll'\)/)
  assert.match(shell, /watch\(activeScene,[\s\S]*?scrollToTop\(\)/)

  // 底部保存条：脏状态检测、粘性浮起与还原按钮
  assert.match(shell, /hasUnsavedChanges/)
  assert.match(shell, /sticky bottom-0 z-20/)
  assert.match(shell, /有未保存的更改/)
  assert.match(shell, /还原更改/)
  assert.match(shell, /revertChanges/)
  assert.match(shell, /保存设置/)
  assert.match(shell, /一键保存到所有账号/)
})

test('全部 6 个场景面板均统一使用 SettingsSection 卡片风格，且 SettingsSection 支持圆角与锚点偏移', () => {
  for (const rel of REFACTORED_PATHS)
    assert.ok(exists(rel), `缺少重构文件 ${rel}`)

  const section = read('web/src/components/settings/SettingsSection.vue')
  assert.match(section, /rounded-xl/)
  assert.match(section, /scroll-mt-24/)
  assert.match(section, /<slot name="extra" \/>/)

  const panelFiles = [
    'web/src/components/settings/panels/FarmSettingsPanel.vue',
    'web/src/components/settings/panels/FriendSettingsPanel.vue',
    'web/src/components/settings/panels/RanchSettingsPanel.vue',
    'web/src/components/settings/panels/ShopSettingsPanel.vue',
    'web/src/components/settings/panels/ActivitySettingsPanel.vue',
    'web/src/components/settings/RestaurantStrategyPanel.vue',
  ]
  for (const file of panelFiles) {
    const src = read(file)
    assert.match(src, /import SettingsSection from '@\/components\/settings\/SettingsSection\.vue'/, `${file} 应引入 SettingsSection`)
    assert.match(src, /<SettingsSection\b/, `${file} 应使用 SettingsSection 作为一级卡片`)
  }

  // ActivitySettingsPanel 不再残留杂色边框或底色
  const activityPanel = read('web/src/components/settings/panels/ActivitySettingsPanel.vue')
  assert.doesNotMatch(activityPanel, /border-rose-100|border-amber-200|bg-amber-50\/40|border-violet-100|border-orange-100/)

  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')
  for (const name of ['FarmSettingsPanel', 'FriendSettingsPanel', 'RanchSettingsPanel', 'ShopSettingsPanel', 'ActivitySettingsPanel']) {
    assert.match(shell, new RegExp(`import ${name} from '@/components/settings/panels/${name}\\.vue'`))
    assert.match(shell, new RegExp(`<${name}\\b`))
  }
  assert.match(shell, /import RestaurantStrategyPanel from '@\/components\/settings\/RestaurantStrategyPanel\.vue'/)
  assert.match(shell, /<RestaurantStrategyPanel\b/)
})

test('RestaurantStrategyPanel 移除重复总开关与无效保存按钮，并将立即执行移至餐厅总开关卡片', () => {
  const panel = read('web/src/components/settings/RestaurantStrategyPanel.vue')
  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.doesNotMatch(panel, /启用餐厅日常自动化/, '餐厅策略设置中不应重复渲染启用餐厅日常自动化开关')
  assert.doesNotMatch(panel, /MASTER\[0\]/, '不应再绑定重复的 MASTER 总开关')
  assert.doesNotMatch(panel, /保存餐厅策略/, '不应保留无效的保存餐厅策略按钮')
  assert.doesNotMatch(panel, /立即执行一轮自动化/, '立即执行按钮已上移至餐厅自动化总开关卡片')
  assert.match(panel, /defineExpose\(\{[\s\S]*runAutomation[\s\S]*running[\s\S]*canRunAutomation/)
  assert.match(panel, /id="restaurant-strategy"/)
  assert.match(panel, /id="restaurant-decor"/)
  assert.match(panel, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/, '剩余 3 个数字输入框应自然三列均衡对齐')
  assert.match(panel, /restaurant_auto_enabled/)

  const masterStart = shell.indexOf('id="restaurant-master"')
  const masterEnd = shell.indexOf('</SettingsSection>', masterStart)
  assert.ok(masterStart >= 0 && masterEnd > masterStart, '应存在 restaurant-master 卡片')
  const masterBlock = shell.slice(masterStart, masterEnd)
  assert.match(masterBlock, /立即执行一轮自动化/)
  assert.match(masterBlock, /restaurantPanelRef\?\.runAutomation\(\)/)
})

test('RanchSettingsPanel 闪耀幼崽自动培育拆分为培育方式与点券消耗两个均衡横向子区块', () => {
  const panel = read('web/src/components/settings/panels/RanchSettingsPanel.vue')
  assert.match(panel, /id="ranch-lab"/)
  assert.doesNotMatch(panel, /v-if="automation\.automation\.ranch_lab_auto === true"\s+id="ranch-lab"/, 'ranch-lab 卡片应常驻显示，不再因开关关闭而隐藏')
  assert.match(panel, /ranchLabToggleDisabled/)
  assert.match(panel, /v-model="automation\.automation\.ranch_lab_auto"/)
  assert.match(panel, /培育方式/)
  assert.match(panel, /ranchLabNeedsAnimal \? 'sm:grid-cols-2' : ''/)
  assert.match(panel, /grid-cols-1 gap-2\.5 sm:grid-cols-2 xl:grid-cols-3/)
  assert.match(panel, /松果用完后允许用点券/)
  assert.match(panel, /每周最多用点券几次/)
})

test('保存设置不置位整页 loading 防乱跳，好友偷菜与自动施肥开关无误联动', () => {
  const settingStore = read('web/src/stores/setting.ts')
  const saveBlockStart = settingStore.indexOf('async function saveSettings(')
  const saveBlockEnd = settingStore.indexOf('async function saveOfflineConfig(')
  assert.ok(saveBlockStart >= 0 && saveBlockEnd > saveBlockStart)
  const saveBlock = settingStore.slice(saveBlockStart, saveBlockEnd)
  assert.doesNotMatch(saveBlock, /loading\.value\s*=\s*true/, 'saveSettings 不应置位页面级 loading')
  assert.match(saveBlock, /fetchSettings\(accountId, \{ silent: true \}\)/, 'saveSettings 回读应使用 silent 模式')

  const friendPanel = read('web/src/components/settings/panels/FriendSettingsPanel.vue')
  assert.match(friendPanel, /id="friend-master"/, '好友巡查总开关应独立成顶部卡片')
  assert.doesNotMatch(friendPanel, /const stealEnabled\s*=/, '不应再定义耦合 friend 与 friend_steal 的 stealEnabled')
  assert.match(friendPanel, /v-model="automation\.automation\.friend_steal"/, '自动偷菜应直接绑定 friend_steal')

  const farmPanel = read('web/src/components/settings/panels/FarmSettingsPanel.vue')
  const fertMatch = farmPanel.match(/const fertilizerEnabled = computed\(\{[\s\S]*?\}\)/)
  assert.ok(fertMatch, '应存在 fertilizerEnabled 计算属性')
  assert.doesNotMatch(fertMatch[0], /land_upgrade/, '自动施肥开关不应与升级土地耦合')

  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.match(shell, /function isFertilizerActive\([\s\S]*?typeof auto\.fertilizer === 'string' && auto\.fertilizer\.trim\(\) !== '' && auto\.fertilizer !== 'none'/, '应使用 isFertilizerActive 避免 undefined !== "none" 误亮绿点')
  assert.equal((shell.match(/auto\.fertilizer !== 'none'/g) || []).length, 1, 'auto.fertilizer !== "none" 仅应出现在 isFertilizerActive 保护函数内')
  assert.match(shell, /function getSceneActiveCount\(/)
  assert.match(shell, /:title="sceneStatusTitle\(scene\.key\)"/)
})

test('A+B+C 升级：可折叠分组、去框中框轻列表行、搜索筛选与跨场景跳转', () => {
  const ctxPath = 'web/src/components/settings/settings-view-context.ts'
  assert.ok(exists(ctxPath), '缺少 settings-view-context.ts')
  const ctxSrc = read(ctxPath)
  assert.match(ctxSrc, /InjectionKey/)
  assert.match(ctxSrc, /SETTINGS_VIEW_CONTEXT_KEY/)
  assert.match(ctxSrc, /expandCommand/)
  assert.match(ctxSrc, /searchQuery/)
  assert.match(ctxSrc, /onlyEnabled/)
  assert.match(ctxSrc, /setSectionVisible/)

  const section = read('web/src/components/settings/SettingsSection.vue')
  assert.match(section, /SETTINGS_VIEW_CONTEXT_KEY/)
  assert.match(section, /collapsible\?: boolean/)
  assert.match(section, /defaultCollapsed\?: boolean/)
  assert.match(section, /badge\?: string/)
  assert.match(section, /active\?: boolean/)
  assert.match(section, /alwaysVisible\?: boolean/)
  assert.match(section, /v-show="isVisible"/)
  assert.match(section, /v-show="isExpanded"/)
  assert.match(section, /i-carbon-chevron-down/)
  assert.match(section, /ring-1 ring-\[var\(--theme-primary\)\]\/40/)

  const shell = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.match(shell, /provide\(SETTINGS_VIEW_CONTEXT_KEY/)
  assert.match(shell, /placeholder="搜索设置项…"/)
  assert.match(shell, /仅看已开启/)
  assert.match(shell, /全部展开/)
  assert.match(shell, /全部收起/)
  assert.match(shell, /crossSceneMatches/)
  assert.match(shell, /在「\{\{ scene\.title \}\}」找到 →/)
  assert.match(shell, /清除筛选/)
  assert.match(shell, /sendExpandCommand\('expand'\)/)
  assert.match(shell, /sendExpandCommand\('collapse'\)/)
  assert.match(shell, /showChuanshuActivity\s*\?\s*\['travel_auto_enabled'/)

  const collapsiblePanels = [
    'web/src/components/settings/RestaurantStrategyPanel.vue',
    'web/src/components/settings/panels/FarmSettingsPanel.vue',
    'web/src/components/settings/panels/FriendSettingsPanel.vue',
    'web/src/components/settings/panels/RanchSettingsPanel.vue',
    'web/src/components/settings/panels/ShopSettingsPanel.vue',
    'web/src/components/settings/panels/ActivitySettingsPanel.vue',
  ]
  for (const file of collapsiblePanels) {
    const src = read(file)
    assert.match(src, /\bcollapsible\b/, `${file} 应接入 collapsible`)
    assert.doesNotMatch(src, /border border-gray-100 rounded-lg bg-gray-50\/70 px-3 py-2\.5/, `${file} 不应保留厚重灰底实线开关小方框`)
  }

  const restaurant = read('web/src/components/settings/RestaurantStrategyPanel.vue')
  assert.doesNotMatch(restaurant, /border:\s*1px solid var\(--ui-border\);\s*border-radius:\s*var\(--ui-radius-control\);/, 'RestaurantStrategyPanel 不应保留 .automation-setting-item 独立边框框中框')

  // 所有内容/策略/统计/活动分组默认收起，不再按条件自动展开
  const guardPanel = read('web/src/components/restaurant/RestaurantGuardPanel.vue')
  assert.match(restaurant, /id="restaurant-strategy"[\s\S]*?\bcollapsible\b[\s\S]*?\bdefault-collapsed\b/)
  assert.match(restaurant, /id="restaurant-safety"[\s\S]*?\bcollapsible\b[\s\S]*?\bdefault-collapsed\b/)
  assert.match(guardPanel, /id="restaurant-guard"[\s\S]*?\bcollapsible\b[\s\S]*?\bdefault-collapsed\b/)
  const ranchPanel = read('web/src/components/settings/panels/RanchSettingsPanel.vue')
  assert.match(ranchPanel, /id="ranch-rhythm"[\s\S]*?\bcollapsible\b[\s\S]*?\bdefault-collapsed\b/)

  for (const file of collapsiblePanels) {
    const src = read(file)
    assert.doesNotMatch(src, /:default-collapsed=/, `${file} 应统一使用无条件 default-collapsed`)
  }

  // 外层沿用白色主表面，顶部吸顶导航条补齐顶部圆角以贴合外层 .ui-card 边框，同时保留卡片阴影/边框/左侧状态色条
  assert.doesNotMatch(shell, /bg-\[var\(--surface-inset\)\]/)
  assert.match(shell, /sticky top-0 z-20[^\n]*rounded-t-\[var\(--r-lg\)\]/)
  assert.match(section, /shadow-\[var\(--shadow-1\)\]/)
  assert.match(section, /border-\[var\(--surface-border\)\]/)
  assert.match(section, /border-l-\[3px\]/)

  // 内嵌在 SettingsSection 中的 StrategySettingsTab 不再渲染比父标题更大的多余 h3
  const strategyTab = read('web/src/components/settings/StrategySettingsTab.vue')
  const farmPanel = read('web/src/components/settings/panels/FarmSettingsPanel.vue')
  assert.match(strategyTab, /showHeader\?: boolean/)
  assert.match(strategyTab, /v-if="showHeader && title"/)
  assert.match(farmPanel, /<StrategySettingsTab[\s\S]*?:show-header="false"/)
  assert.doesNotMatch(farmPanel, /title="选种策略与巡田频率"/)
})

test('Settings.vue 保存农场设置后同步回填大小号绑定字段并刷新账号列表徽标', () => {
  const settings = read('web/src/views/Settings.vue')
  assert.match(settings, /localAutomationSettings\.value\.altBindMainAccountId\s*=/)
  assert.match(settings, /localAutomationSettings\.value\.altWaitStealEnabled\s*=/)
  assert.match(settings, /localAutomationSettings\.value\.altWaitStealTimeoutMinutes\s*=/)
  assert.match(settings, /if \(_module === 'farm' \|\| _module === 'planting'\)\s*void fetchAccounts\(\)/)
})
