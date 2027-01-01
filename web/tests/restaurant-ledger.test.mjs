// 餐厅流水统一接入农场/牧场流水页：
// web/src/views/CurrencyLedger.vue
// web/src/stores/currency-ledger.ts
// web/src/stores/operation-ledger.ts
// web/src/components/ledger/CurrencyLedgerPanel.vue
// web/src/components/ledger/OperationLedgerPanel.vue
// web/src/utils/operation-ledger-view.ts
// web/src/router/menu.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeEntry } from '../src/utils/operation-ledger-view.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('餐厅流水统一进农场/牧场流水页：同一菜单入口、货币/农作物/牧场/餐厅四个页签', () => {
  const menu = read('web/src/router/menu.ts')
  assert.match(menu, /path: 'currency-ledger'[\s\S]*?scenes: \['farm', 'ranch', 'restaurant'\]/)
  assert.doesNotMatch(menu, /RestaurantLedger\.vue/, '餐厅不再单独使用另一套流水页面')
  assert.equal(fs.existsSync(path.join(ROOT, 'web/src/views/RestaurantLedger.vue')), false, '独立餐厅流水页应移除')
  const view = read('web/src/views/CurrencyLedger.vue')
  assert.match(view, /type TabKey = 'currency' \| 'farm' \| 'ranch' \| 'restaurant'/)
  for (const tab of ['currency', 'farm', 'ranch', 'restaurant'])
    assert.match(view, new RegExp("key: '" + tab + "'"))
  assert.match(view, /<OperationLedgerPanel v-else-if="activeTab === 'restaurant'" scene="restaurant" \/>/)
})

test('货币流水页合并展示农场与餐厅货币，经营操作支持餐厅场景', () => {
  const panel = read('web/src/components/ledger/CurrencyLedgerPanel.vue')
  assert.match(panel, /restaurantCoin', label: '美食金币'/)
  assert.match(panel, /restaurantCoupon', label: '厨神券'/)
  assert.match(panel, /restaurantClock', label: '时钟'/)
  assert.match(panel, /\[\.\.\.FARM_CURRENCIES, \.\.\.RESTAURANT_CURRENCIES\]/, '统一货币页要同时展示农场与餐厅货币')
  assert.doesNotMatch(panel, /store\.scope/)
  const store = read('web/src/stores/currency-ledger.ts')
  assert.doesNotMatch(store, /scope:\s*scope\.value/, '统一页不再按场景拆分货币流水')
  const operationStore = read('web/src/stores/operation-ledger.ts')
  assert.match(operationStore, /OperationScene = 'farm' \| 'ranch' \| 'restaurant'/)
  assert.match(operationStore, /餐厅流水/)
})

test('餐厅经营操作面板展示操作次数与美食金币收支，明细优先显示操作说明', () => {
  const panel = read('web/src/components/ledger/OperationLedgerPanel.vue')
  assert.match(panel, /scene: 'farm' \| 'ranch' \| 'restaurant'/)
  assert.match(panel, /label: '操作次数'/)
  assert.match(panel, /暂无餐厅经营流水/)
  const text = describeEntry({ id: '1', ts: 1, action: 'restock', label: '餐厅补货', notice: '槽位1 补货 2 份', completed: 1 }, new Set(), String)
  assert.equal(text.title, '餐厅补货')
  assert.equal(text.detail, '槽位1 补货 2 份')
})
