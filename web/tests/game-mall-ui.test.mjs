import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('商城将游戏商城设为第一个页签并默认展示', () => {
  const view = read('web/src/views/Shop.vue')
  assert.match(view, /import GameMallPanel/)
  assert.match(view, /const tab = ref<[^>]+>\('mall'\)/)
  assert.match(view, /<GameMallPanel \/>/)
  assert.match(view, /next === 'mall' && !gameMall\.value/)
  assert.match(view, /tab\.value === 'mall' \? shopStore\.fetchGameMall/)

  const toolbar = read('web/src/components/shop/ShopTabToolbar.vue')
  assert.match(toolbar, /'mall'/)
  const mallIndex = toolbar.indexOf("value: 'mall'")
  const seedIndex = toolbar.indexOf("value: 'seed'")
  assert.ok(mallIndex >= 0 && mallIndex < seedIndex, '游戏商城应排在种子商店前面')
  assert.match(toolbar, /游戏商城/)
})

test('游戏商城面板沿用本地组件体系并支持化肥、狗粮、活动限定筛选', () => {
  const panel = read('web/src/components/shop/GameMallPanel.vue')
  assert.match(panel, /BaseButton/)
  assert.match(panel, /PurchaseQuantityModal/)
  assert.match(panel, /ShopEmptyState/)
  assert.match(panel, /label: '化肥'/)
  assert.match(panel, /label: '狗粮'/)
  assert.match(panel, /label: '活动限定'/)
  assert.match(panel, /names\.includes\('化肥'\)/)
  assert.match(panel, /names\.includes\('狗粮'\)/)
  assert.match(panel, /ACTIVITY_ITEM_IDS/)
  assert.doesNotMatch(panel, /from 'naive-ui/)
  assert.doesNotMatch(panel, /NCard|NModal/)
})

test('游戏商城 store 使用 slotType 1 读取并带价格内容复核购买', () => {
  const store = read('web/src/stores/shop.ts')
  assert.match(store, /fetchGameMall/)
  assert.match(store, /purchaseGameMall/)
  assert.match(store, /slotType:\s*1,\s*subSlotType:\s*1/)
  assert.match(store, /slotType:\s*1,[\s\S]*expectedPrice:/)
  assert.match(store, /gameMallPurchasingId/)
  assert.match(store, /gameMallLoading/)
})