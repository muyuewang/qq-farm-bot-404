import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('商城接入限时商店页签并沿用本地组件体系', () => {
  const view = read('web/src/views/Shop.vue')
  assert.match(view, /import LimitedMallPanel/)
  assert.match(view, /tab === 'limited'/)
  assert.match(view, /<LimitedMallPanel \/>/)
  assert.match(view, /fetchLimitedMall/)
  assert.match(view, /tab !== 'limited'/)

  const toolbar = read('web/src/components/shop/ShopTabToolbar.vue')
  assert.match(toolbar, /'limited'/)
  assert.match(toolbar, /value: 'limited'/)
  assert.match(toolbar, /限时商店/)
  const rareIndex = toolbar.indexOf("value: 'rare'")
  const limitedIndex = toolbar.indexOf("value: 'limited'")
  const mysteryIndex = toolbar.indexOf("value: 'mystery'")
  const skinIndex = toolbar.indexOf("value: 'skin'")
  assert.ok(rareIndex >= 0 && limitedIndex > rareIndex && mysteryIndex > limitedIndex, '稀有商店、限时商店、神秘商人应按顺序排列')
  assert.ok(rareIndex < skinIndex && mysteryIndex < skinIndex, '稀有商店和神秘商人应排在场景装扮前面')

  const panel = read('web/src/components/shop/LimitedMallPanel.vue')
  assert.match(panel, /BaseButton/)
  assert.match(panel, /PurchaseQuantityModal/)
  assert.match(panel, /ShopEmptyState/)
  assert.match(panel, /h-4 truncate/)
  assert.match(panel, /\\u00A0/)
  assert.doesNotMatch(panel, /from 'naive-ui/)
  assert.doesNotMatch(panel, /NCard|NModal/)
})

test('商城 store 的限时商店接口带账号隔离、价格漂移复核与购买态保护', () => {
  const store = read('web/src/stores/shop.ts')
  assert.match(store, /fetchLimitedMall/)
  assert.match(store, /\/api\/game-mall'/)
  assert.match(store, /slotType:\s*5,\s*subSlotType:\s*1/)
  assert.match(store, /\/api\/game-mall\/purchase'/)
  assert.match(store, /slotType:\s*5,[\s\S]*expectedPrice:/)
  assert.match(store, /limitedMallPurchasingId/)
  assert.match(store, /limitedMallLoading/)
})

test('限时商店仅在切到该页签时读取，避免进入商城多发请求', () => {
  const view = read('web/src/views/Shop.vue')
  assert.match(view, /next === 'limited' && !limitedMall\.value/)
  assert.match(view, /tab\.value === 'limited' \? shopStore\.fetchLimitedMall/)
})

test('商城购买可调数量上限覆盖后端 9999 限制，底部工具栏仍可刷新当前页签', () => {
  const modal = read('web/src/components/shop/PurchaseQuantityModal.vue')
  assert.match(modal, /Math\.min\(9999/)
  assert.doesNotMatch(modal, /Math\.min\(99, configuredMax/)
})