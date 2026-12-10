import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const read = rel => readFileSync(resolve(here, rel), 'utf8')

// 文件路径写成仓库相对路径，改动覆盖契约（core/tests/current-change-coverage.test.js）
// 靠这份清单判断本次改动有没有被测试引用。
const SOURCE = {
  'web/src/components/SidebarSceneSwitch.vue': read('../src/components/SidebarSceneSwitch.vue'),
  'web/src/components/Sidebar.vue': read('../src/components/Sidebar.vue'),
  'web/src/layouts/DefaultLayout.vue': read('../src/layouts/DefaultLayout.vue'),
  'web/src/views/Personal.vue': read('../src/views/Personal.vue'),
  'web/src/views/Settings.vue': read('../src/views/Settings.vue'),
  'web/src/components/GiftCodeRedeemPanel.vue': read('../src/components/GiftCodeRedeemPanel.vue'),
  'web/src/stores/scene.ts': read('../src/stores/scene.ts'),
  'web/src/router/menu.ts': read('../src/router/menu.ts'),
  'docs/giftcode-20261201.md': read('../../docs/giftcode-20261201.md'),
}

test('场景切换在侧栏顶部，位于品牌之下、「概览」之上的导航之前', () => {
  const sidebar = SOURCE['web/src/components/Sidebar.vue']
  const brand = sidebar.indexOf('class="sidebar-brand"')
  const switcher = sidebar.indexOf('<SidebarSceneSwitch />')
  const nav = sidebar.indexOf('class="sidebar-nav')

  assert.ok(brand >= 0, '侧栏品牌区不见了，无法判断切换按钮的位置')
  assert.ok(switcher > brand, '场景切换必须在品牌之下，不能挤进品牌行')
  assert.ok(nav > switcher, '场景切换必须在主导航之前，「概览」才会排在它下面')

  // 概览仍是菜单第一项：切换按钮之后紧跟的就是概览。
  const menu = SOURCE['web/src/router/menu.ts']
  const routes = menu.slice(menu.indexOf('export const menuRoutes'))
  const firstLabel = routes.match(/label: '([^']+)'/)
  assert.equal(firstLabel?.[1], '概览')
})

test('侧栏两个按钮：农场与牧场，读写全局场景且不发请求', () => {
  const switcher = SOURCE['web/src/components/SidebarSceneSwitch.vue']

  assert.match(switcher, /label: '农场'/)
  assert.match(switcher, /label: '牧场'/)
  // 两个按钮而不是一个「去牧场」切换键：当前场景要能一眼看出来。
  assert.match(switcher, /v-for="option in OPTIONS"/)
  assert.match(switcher, /:aria-pressed="scene === option\.value"/)
  assert.match(switcher, /sceneStore\.setScene\(option\.value\)/)
  assert.match(switcher, /role="group"/)
  assert.match(switcher, /aria-label="切换游戏场景"/)

  // 场景只是浏览偏好，组件里不能自己存一份、也不能顺手拉数据。
  assert.doesNotMatch(switcher, /modelValue/)
  assert.doesNotMatch(switcher, /localStorage/)
  assert.doesNotMatch(switcher, /api\.|\$fetch|axios/)
})

test('首次进入默认农场，选择结果按场景键持久化', () => {
  const sceneStore = SOURCE['web/src/stores/scene.ts']
  assert.match(sceneStore, /localStorage\.getItem\(SCENE_KEY\) === 'ranch' \? 'ranch' : 'farm'/, '默认场景必须是农场')
  assert.match(sceneStore, /localStorage\.setItem\(SCENE_KEY, value\)/)
})

test('桌面端场景切换只在侧栏，顶栏仅保留抽屉收起时的紧凑兜底', () => {
  const layout = SOURCE['web/src/layouts/DefaultLayout.vue']
  const sceneSwitches = layout.match(/<SceneSwitch\b[^>]*\/>/g) || []
  assert.equal(sceneSwitches.length, 1, '顶栏只该保留一个场景开关')
  assert.match(sceneSwitches[0], /class="lg:hidden"/, '顶栏开关必须只在移动端出现，桌面端交给侧栏')
})

test('口令兑换从个人页移出，设置里单列一个分区', () => {
  const personal = SOURCE['web/src/views/Personal.vue']
  assert.doesNotMatch(personal, /GiftCodeRedeemPanel/, '个人页不该再挂口令兑换面板')
  assert.doesNotMatch(personal, /giftcode/i, '个人页不该再留口令兑换分区键')
  assert.doesNotMatch(personal, /口令/, '个人页不该再留口令兑换文案')

  const settings = SOURCE['web/src/views/Settings.vue']
  assert.match(settings, /type SettingsTabKey = [^\n]*\| 'giftcode'/, '设置分区键缺 giftcode')
  assert.match(settings, /SETTINGS_TAB_KEYS[^\n]*'giftcode'/, 'giftcode 必须进白名单，否则 ?tab=giftcode 会被忽略')
  assert.match(settings, /key: 'giftcode', label: '口令兑换'/)
  assert.match(settings, /<GiftCodeRedeemPanel v-else-if="activeTab === 'giftcode'" \/>/)

  // 分区顺序：口令兑换排在账号相关之后、离线与系统配置之前，不再跟着「我的农场」页签走。
  const order = ['account', 'account-config', 'giftcode', 'notification', 'system']
    .map(key => settings.indexOf(`{ key: '${key}'`))
  assert.ok(order.every(index => index >= 0), '设置分区顺序不完整')
  assert.deepEqual([...order].sort((a, b) => a - b), order, '设置分区顺序必须是账号 → 账号设置 → 口令兑换 → 离线 → 系统')
})

test('口令兑换面板按令牌体系重排，仍复用同一个兑换接口', () => {
  const panel = SOURCE['web/src/components/GiftCodeRedeemPanel.vue']

  // 后端动作不能因为换页面而换接口或放宽前置校验。
  assert.match(panel, /api\.post\('\/api\/giftcode\/redeem'/)
  assert.match(panel, /accountIds: selectedIds\.value/)
  assert.match(panel, /同一口令码在同一账号通常只能使用一次/)

  // 单选 / 全选 / 仅当前账号，一个页面覆盖单人兑换与统一兑换。
  assert.match(panel, /function selectAll\(/)
  assert.match(panel, /function selectCurrent\(/)
  assert.match(panel, /function clearSelection\(/)
  assert.match(panel, />\s*全选\s*</)
  assert.match(panel, />\s*仅当前账号\s*</)

  // 视觉跟随设计令牌：不再自己写白色卡片和 gray 灰阶（旧版在深色下是另一套灰）。
  assert.match(panel, /ui-subtle-panel/)
  assert.match(panel, /var\(--surface-border\)/)
  assert.match(panel, /var\(--theme-primary\)/)
  assert.doesNotMatch(panel, /bg-white|dark:bg-gray-|text-gray-\d/, '口令兑换面板仍在用旧灰阶')

  // 结果三态（成功 / 结果未知 / 失败）必须各自有语义色，不能都靠绿红两色糊过去。
  assert.match(panel, /outcomeUnknown/)
  assert.match(panel, /var\(--success\)/)
  assert.match(panel, /var\(--warning\)/)
  assert.match(panel, /var\(--danger\)/)
})

test('口令兑换文档的入口位置与实现一致', () => {
  const doc = SOURCE['docs/giftcode-20261201.md']
  // 文档里的「界面」一行必须指到真实文件，否则下次按文档找入口会找到不存在的卡片。
  assert.match(doc, /\| 界面 \| `web\/src\/components\/GiftCodeRedeemPanel\.vue`/)
  assert.match(doc, /设置 → 口令兑换分区/)
})
