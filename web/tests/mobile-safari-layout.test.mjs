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
  'web/src/App.vue': read('../src/App.vue'),
  'web/src/style.css': read('../src/style.css'),
  'web/src/layouts/DefaultLayout.vue': read('../src/layouts/DefaultLayout.vue'),
  'web/src/components/Sidebar.vue': read('../src/components/Sidebar.vue'),
  'web/src/components/TopAccountMenu.vue': read('../src/components/TopAccountMenu.vue'),
}

test('iOS Safari 固定视口根节点，禁止整页拖动与横向偏移', () => {
  const style = SOURCE['web/src/style.css']
  assert.match(style, /html,\s*\n?body\s*\{[^}]*overflow:\s*hidden/s)
  assert.match(style, /html,\s*\n?body\s*\{[^}]*overscroll-behavior:\s*none/s)
  assert.match(style, /body\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s)
  assert.match(style, /#app\s*\{[^}]*height:\s*100%;[^}]*width:\s*100%;[^}]*overflow:\s*hidden;/s)

  const app = SOURCE['web/src/App.vue']
  assert.doesNotMatch(app, /h-screen|w-screen/, '应用根节点不能继续使用 100vh/100vw，Safari 动态工具栏下会超出可视区域')
  assert.match(app, /class="app-root h-full w-full overflow-hidden/)
  assert.match(app, /\.app-root\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*overflow:\s*hidden;/s)
})

test('移动端顶栏适配顶部安全区，内容区避开左右与底部安全区', () => {
  const layout = SOURCE['web/src/layouts/DefaultLayout.vue']
  assert.doesNotMatch(layout, /height:\s*100dvh|width:\s*100vw/, '壳层尺寸改用固定视口的 100%，避免动态视口导致空白')
  assert.match(layout, /\.app-shell\s*\{[^}]*height:\s*100%;[^}]*width:\s*100%;[^}]*max-width:\s*100%;/s)
  assert.match(layout, /\.app-topbar\s*\{[^}]*height:\s*calc\(var\(--topbar-h\) \+ env\(safe-area-inset-top, 0px\)\);[^}]*padding:\s*env\(safe-area-inset-top, 0px\)/s)
  assert.match(layout, /env\(safe-area-inset-left, 0px\)/)
  assert.match(layout, /env\(safe-area-inset-right, 0px\)/)
  assert.match(layout, /\.app-scroll\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;[^}]*overflow-x:\s*hidden;/s)
  assert.match(layout, /\.app-content\s*\{[^}]*env\(safe-area-inset-bottom, 0px\)/s)

  const sidebar = SOURCE['web/src/components/Sidebar.vue']
  assert.match(sidebar, /\.app-sidebar\s*\{[^}]*padding-top:\s*env\(safe-area-inset-top, 0px\);[^}]*padding-bottom:\s*env\(safe-area-inset-bottom, 0px\);/s)
})

test('Safari 账号下拉菜单不依赖 focusout 关闭，点击添加账号/管理账号不会被提前卸载', () => {
  const menu = SOURCE['web/src/components/TopAccountMenu.vue']
  assert.doesNotMatch(menu, /@focusout|onMenuFocusout/, 'iOS Safari 点击按钮时 relatedTarget 为空，focusout 会提前关掉菜单导致点击失效')
  assert.match(menu, /class="fixed inset-0 z-\[9998\] bg-transparent"/)
  assert.match(menu, /@click="closeDropdown"/)
  assert.match(menu, /@keydown\.escape\.stop\.prevent="closeDropdown"/)
  assert.match(menu, /@click="openAddAccount"/)
  assert.match(menu, /<router-link[\s\S]*?to="\/settings"[\s\S]*?管理账号/)
  assert.match(menu, /focus\(\{ preventScroll: true \}\)/)
})