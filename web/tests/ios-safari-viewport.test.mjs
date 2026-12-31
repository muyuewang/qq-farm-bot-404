import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 回归锁：iOS Safari 的布局视口 / 可视视口不一致、状态栏安全区、
// 以及点击按钮不获焦导致的 focusout 提前关闭。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('viewport 保留 viewport-fit=cover 让 env() 生效，并禁止缩放拖动', () => {
  const html = read('web/index.html')
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /maximum-scale=1\.0, user-scalable=no/)
})

test('根容器用 visualViewport 锁定可视区域，document 不再被整页拖动', () => {
  const app = read('web/src/App.vue')
  assert.match(app, /window\.visualViewport/)
  assert.match(app, /style\.setProperty\('--vv-top'/)
  assert.match(app, /watchViewport\(syncVisualViewport\)/)

  const style = read('web/src/style.css')
  assert.match(style, /body\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0/)

  const layout = read('web/src/layouts/DefaultLayout.vue')
  assert.match(layout, /overscroll-behavior:\s*none/)

  const tokens = read('web/src/styles/tokens.css')
  assert.match(tokens, /--topbar-safe:\s*var\(--topbar-h\)/)
  assert.doesNotMatch(tokens, /44px/)

  const viewport = read('web/src/utils/visual-viewport.ts')
  assert.match(viewport, /function getViewportMetrics/)
  assert.match(viewport, /function watchViewport/)
})

test('iOS 点击不获焦时 focusout 不提前关闭下拉菜单', () => {
  const menu = read('web/src/components/TopAccountMenu.vue')
  assert.match(menu, /function onMenuFocusout[\s\S]*?if \(!next\)\s*\n\s*return/)

  const select = read('web/src/components/ui/BaseSelect.vue')
  assert.match(select, /function onFocusout[\s\S]*?if \(!next\)\s*\n\s*return/)
})

test('移动端浮层、侧栏、气泡与安全区跟随可视视口', () => {
  assert.match(read('web/src/components/ConfirmModal.vue'), /styles\/confirm-dialog\.css/)
  assert.match(read('web/src/styles/confirm-dialog.css'), /var\(--vv-top, 0px\)/)
  assert.match(read('web/src/styles/confirm-dialog.css'), /env\(safe-area-inset-bottom/)
  assert.match(read('web/src/components/Sidebar.vue'), /height:\s*var\(--vv-height/)
  assert.match(read('web/src/components/LandCard.vue'), /toLayoutRect\(visualRect\)/)
  assert.match(read('web/src/components/ToastContainer.vue'), /var\(--topbar-safe/)
  assert.match(read('web/src/composables/useModalFocus.ts'), /focus\(\{ preventScroll: true \}\)/)
})

test('背包种子优先级拖拽改到排名拖柄，卡片可纵向滑动', () => {
  const bag = read('web/src/components/settings/BagSeedPriority.vue')
  assert.match(bag, /touch-pan-y/)
  assert.match(bag, /@pointerdown="start\(\$event, seed\.seedId\)"/)
  assert.match(bag, /data-seed-card/)
})

test('Safari 修复文档保留视口与 focusout 实现约定', () => {
  const doc = read('docs/ios-safari-mobile-fix.md')
  assert.match(doc, /visualViewport/)
  assert.match(doc, /relatedTarget/)
})
