import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveRestaurantCurrencyCounts, RESTAURANT_DIAMOND_ITEM_ID } from '../src/utils/restaurant-currency.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

const DEFS = [
  { id: 1034, name: '美食金币' },
  { id: 1004, name: '钻石' },
  { id: 1035, name: '时钟' },
]
const countsOf = tiles => Object.fromEntries(tiles.map(tile => [tile.id, tile.count]))

test('web/src/utils/restaurant-currency.ts 钻石不在餐厅背包里，数量取钻石余额接口，未读到时为 null', () => {
  const bag = { virtualItems: [{ itemId: 1034, count: 120 }, { itemId: 1035, count: 3600 }] }
  assert.equal(RESTAURANT_DIAMOND_ITEM_ID, 1004)
  assert.deepEqual(countsOf(resolveRestaurantCurrencyCounts(DEFS, bag, 88)), { 1034: 120, 1004: 88, 1035: 3600 })
  assert.deepEqual(countsOf(resolveRestaurantCurrencyCounts(DEFS, bag, null)), { 1034: 120, 1004: null, 1035: 3600 }, '钻石未读到不显示成 0')
  assert.equal(countsOf(resolveRestaurantCurrencyCounts(DEFS, bag, 0))[1004], 0, '0 是有效余额')
})

test('餐厅背包没读到时背包货币为 null，读到但没有该货币时为 0', () => {
  assert.deepEqual(countsOf(resolveRestaurantCurrencyCounts(DEFS, null, 5)), { 1034: null, 1004: 5, 1035: null })
  assert.deepEqual(countsOf(resolveRestaurantCurrencyCounts(DEFS, { items: [] }, 5)), { 1034: 0, 1004: 5, 1035: 0 })
  const legacy = { allItems: [{ id: 1034, count: 7 }] }
  assert.equal(countsOf(resolveRestaurantCurrencyCounts(DEFS, legacy, 5))[1034], 7, '兼容 allItems 与 id 字段')
})

test('餐厅页货币总览与商城余额接上钻石余额接口，未知数量显示破折号', () => {
  const page = read('web/src/views/Restaurant.vue')
  assert.match(page, /useDiamondBalance\(\)/)
  assert.match(page, /resolveRestaurantCurrencyCounts\(CURRENCY_DEFS, state\.value\?\.bagError \? null : state\.value\?\.bag \?\? null, diamond\.value\)/, '仓库读取失败时余额未知')
  assert.match(page, /item\.count === null \? '—'/)
  assert.match(page, /watch\(\(\) => state\.value\?\.fetchedAt, \(\) => \{\s*void refreshDiamond\(\)/)
  const composable = read('web/src/composables/useDiamondBalance.ts')
  assert.match(composable, /api\.get\('\/api\/diamond'/)
  assert.match(composable, /DIAMOND_TTL_MS = 30_000/)
})
