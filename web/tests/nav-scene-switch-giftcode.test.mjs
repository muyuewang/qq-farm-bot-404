import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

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

function simulateRouteErrors(storage = new Map(), { online = true, pathname = '/panel/' } = {}) {
  const source = read('../src/router/index.ts').replace('import.meta.env.BASE_URL', '\'/\'')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const navigated = []
  const windowListeners = {}
  let errorHandler
  let afterEach
  const router = {
    beforeEach() {},
    afterEach(callback) { afterEach = callback },
    onError(callback) { errorHandler = callback },
    resolve(path) { return { href: `/panel${path}` } },
  }
  const imports = {
    '@vueuse/core': { useStorage: () => ({ value: '' }) },
    'nprogress': { configure() {}, done() {} },
    'vue': {},
    'vue-router': { createRouter: () => router, createWebHistory() {} },
    '@/stores/scene': {},
    './menu': { menuRoutes: [] },
  }
  runInNewContext(outputText, {
    require: id => imports[id],
    exports: {},
    console: { error() {} },
    navigator: { onLine: online },
    window: {
      addEventListener: (type, listener) => { windowListeners[type] = listener },
      sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
      location: { pathname, search: '', hash: '', reload: () => navigated.push(pathname), replace: href => navigated.push(href) },
    },
  })
  function preloadFail(message) {
    const event = {
      payload: { message },
      prevented: false,
      preventDefault() {
        this.prevented = true
      },
    }
    windowListeners['vite:preloadError']?.(event)
    return event.prevented
  }
  return { fail: (message, fullPath) => errorHandler?.({ message }, { fullPath }), preloadFail, success: () => afterEach(), navigated }
}

test('旧路由模块首次加载失败时重新打开目标地址，重新打开后仍失败也不会循环', () => {
  const storage = new Map()
  const target = '/personal?tab=tasks#list'
  const currentTab = simulateRouteErrors(storage)
  currentTab.fail('Failed to fetch dynamically imported module: /assets/DefaultLayout-old.js', target)
  assert.deepEqual(currentTab.navigated, [`/panel${target}`])

  const reloadedTab = simulateRouteErrors(storage, { pathname: '/panel/personal' })
  reloadedTab.fail('Importing a module script failed.', '/personal')
  assert.deepEqual(reloadedTab.navigated, [])

  reloadedTab.success()
  reloadedTab.fail('error loading dynamically imported module', '/personal')
  assert.deepEqual(reloadedTab.navigated, ['/panel/personal'])
})

test('场景壳内的异步分包失效时重载当前页一次，导航成功后也不会再次循环', () => {
  const storage = new Map()
  const tab = simulateRouteErrors(storage, { pathname: '/panel/recipes' })
  assert.equal(tab.preloadFail('Failed to fetch dynamically imported module: /assets/Restaurant-old.js'), true)
  assert.deepEqual(tab.navigated, ['/panel/recipes'])

  // 重载后路由导航成功会清掉路由重试标记，但分包重试标记必须保留，否则仍失效时会无限刷新。
  const reloaded = simulateRouteErrors(storage, { pathname: '/panel/recipes' })
  reloaded.success()
  assert.equal(reloaded.preloadFail('Failed to fetch dynamically imported module: /assets/Restaurant-old.js'), false)
  assert.deepEqual(reloaded.navigated, [])
})

test('离线或普通路由错误不自动重载', () => {
  const offline = simulateRouteErrors(new Map(), { online: false })
  offline.fail('error loading dynamically imported module: /assets/DefaultLayout-old.js', '/personal')
  assert.deepEqual(offline.navigated, [])
  const online = simulateRouteErrors()
  online.fail('Cannot read properties of undefined', '/personal')
  assert.equal(online.preloadFail('Cannot read properties of undefined'), false)
  assert.deepEqual(online.navigated, [])
})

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
  assert.match(sceneStore, /saved === 'ranch' \|\| saved === 'restaurant' \? saved : 'farm'/, '默认场景必须是农场')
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
