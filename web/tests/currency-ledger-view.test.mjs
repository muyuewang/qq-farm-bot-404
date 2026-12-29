// 本测试文件覆盖以下源文件（供契约测试追踪）：
// web/src/utils/currency-ledger-view.ts
// web/src/stores/currency-ledger.ts
// web/src/components/ledger/CurrencyLedgerPanel.vue
// web/src/views/CurrencyLedger.vue
// web/src/stores/operation-ledger.ts
// web/src/components/ledger/OperationLedgerPanel.vue

import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import {
  formatExact,
  formatInTimeZone,
  groupLedgerByDay,
  isUnattributedReason,
  ledgerDayLabel,
  operatingOf,
  reasonOptionsFor,
  signedText,
  unattributedOf,
  unattributedText,
} from '../src/utils/currency-ledger-view.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')
const read = rel => readFileSync(resolve(repo, rel), 'utf8')

// ===== 纯函数 =====

test('时间按传入时区显示：同一时刻在上海与 UTC 的显示不同，跨日界线正确', () => {
  const ts = Date.parse('2026-12-27T16:30:05Z')
  assert.equal(formatInTimeZone(ts, 'Asia/Shanghai'), '12-28 00:30:05')
  assert.equal(formatInTimeZone(ts, 'UTC'), '12-27 16:30:05')
})

test('时区缺省或非法时不抛错，退回本地时间', () => {
  const ts = Date.parse('2026-12-27T16:30:05Z')
  assert.match(formatInTimeZone(ts), /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.match(formatInTimeZone(ts, 'Not/AZone'), /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
})

test('按服务端 day 字段分组，保持倒序；标签区分今天/昨天/跨年', () => {
  const entries = [
    { id: 'e5', ts: 5, day: '2026-12-28' },
    { id: 'e4', ts: 4, day: '2026-12-28' },
    { id: 'e3', ts: 3, day: '2026-12-27' },
    { id: 'e1', ts: 1, day: '2026-12-20' },
    { id: 'e0', ts: 0, day: '2025-12-31' },
  ]
  const groups = groupLedgerByDay(entries)
  assert.deepEqual(groups.map(g => [g.day, g.entries.length]), [['2026-12-28', 2], ['2026-12-27', 1], ['2026-12-20', 1], ['2025-12-31', 1]])
  assert.equal(ledgerDayLabel('2026-12-28', '2026-12-28'), '今天 · 12-28')
  assert.equal(ledgerDayLabel('2026-12-27', '2026-12-28'), '昨天 · 12-27')
  assert.equal(ledgerDayLabel('2026-12-20', '2026-12-28'), '12-20')
  assert.equal(ledgerDayLabel('2025-12-31', '2026-12-28'), '2025-12-31')
  assert.equal(ledgerDayLabel('', '2026-12-28'), '日期未知')
  // 跨月/跨年的「昨天」
  assert.equal(ledgerDayLabel('2026-12-31', '2027-01-01'), '昨天 · 12-31')
})

test('经营/未归因两桶：优先用后端给的 operating/unattributed，老接口从 reasons 兜底推算', () => {
  const login = { reasonKey: 'login_sync', reason: '登录校准（离线期间的变化）', income: 34864381, expense: 7889956, count: 20 }
  const push = { reasonKey: 'server_push', reason: '服务端推送（无对应请求）', income: 0, expense: 747000, count: 10 }
  const sell = { reasonKey: 'ItemService.Sell', reason: '出售', income: 1000, expense: 0, count: 3 }
  const seed = { reasonKey: 'farm.buy_seed:20100', reason: '购买种子「竹笋」', income: 0, expense: 400, count: 2 }
  const legacy = { income: 34865381, expense: 8637356, net: 26228025, count: 35, reasons: [sell, login, seed, push] }

  const operating = operatingOf(legacy)
  assert.deepEqual([operating.income, operating.expense, operating.net, operating.count], [1000, 400, 600, 5])
  assert.deepEqual(operating.reasons.map(r => r.reasonKey), ['ItemService.Sell', 'farm.buy_seed:20100'])
  const unattributed = unattributedOf(legacy)
  assert.deepEqual([unattributed.income, unattributed.expense, unattributed.net, unattributed.count], [34864381, 8636956, 26227425, 30])
  // 两桶相加等于旧的总净额
  assert.equal(operating.net + unattributed.net, legacy.net)

  // 新接口直接给桶
  const fresh = {
    ...legacy,
    operating: { income: 1000, expense: 400, net: 600, count: 5, reasons: [sell, seed] },
    unattributed: { income: 34864381, expense: 8636956, net: 26227425, count: 30, reasons: [login, push] },
  }
  assert.deepEqual(operatingOf(fresh), fresh.operating)
  assert.deepEqual(unattributedOf(fresh), fresh.unattributed)
  // 无数据的币种（例如从未有过钻石余额）：两桶都是 0，不报错
  assert.deepEqual(operatingOf(undefined), { income: 0, expense: 0, net: 0, count: 0, reasons: [], net: 0 })
  assert.equal(unattributedOf(null).count, 0)
})

test('带符号与精确数字格式：0 不带正负号，未归因净额为负时保留 -', () => {
  const fmt = (n) => `${n}`
  assert.equal(signedText(0, fmt), '0')
  assert.equal(signedText(123, fmt), '+123')
  assert.equal(signedText(-456, fmt), '-456')
  const negativeBucket = { income: 0, expense: 747000, net: -747000, count: 10, reasons: [] }
  assert.equal(unattributedText(negativeBucket, fmt), '-747000')
  assert.equal(formatExact(34864381), '34,864,381')
  assert.equal(isUnattributedReason('login_sync'), true)
  assert.equal(isUnattributedReason('server_push'), true)
  assert.equal(isUnattributedReason('balance_refresh'), true)
  assert.equal(isUnattributedReason('ItemService.Sell'), false)
})

test('原因筛选选项：随币种收窄、去重、未归因有标记', () => {
  const options = [
    { currency: 'gold', reasonKey: 'ItemService.Sell', reason: '出售', count: 2551, unattributed: false },
    { currency: 'gold', reasonKey: 'login_sync', reason: '登录校准（离线期间的变化）', count: 20, unattributed: true },
    { currency: 'coupon', reasonKey: 'ItemService.Sell', reason: '出售', count: 5, unattributed: false },
  ]
  const all = reasonOptionsFor(options, '')
  assert.equal(all.length, 2, '「全部」时同 reasonKey 合并为一条：出售（多币种）+ 登录校准')
  assert.ok(all.some(o => o.label === '[多币种] 出售（2556 笔）' && o.value === 'ItemService.Sell'), '金币与点券的出售笔数相加，与筛选结果一致')
  assert.ok(all.some(o => o.label === '[金币] 登录校准（离线期间的变化）（20 笔 · 未归因）' && o.value === 'login_sync'))
  const couponOnly = reasonOptionsFor(options, 'coupon')
  assert.deepEqual(couponOnly.map(o => o.label), ['出售（5 笔）'])
  assert.deepEqual(reasonOptionsFor(options, 'diamond'), [], '没有钻石流水时选项为空，不报错')
})

// ===== 静态契约（组件/ store 关键行为） =====

test('货币 store：单页 200 条、带 reason/keyword 参数、导出走 CSV 端点、游标失效保留已加载并回首页重拉', () => {
  const store = read('web/src/stores/currency-ledger.ts')
  assert.match(store, /const PAGE_SIZE = 200/)
  assert.match(store, /params\.reason = reason\.value/)
  assert.match(store, /params\.keyword = keyword\.value\.trim\(\)/)
  assert.match(store, /\/api\/currency-ledger\/export/)
  assert.match(store, /responseType: 'blob'/)
  // cursorInvalid：保留已加载的明细（不先清空），提示并回到首页重拉
  assert.match(store, /if \(data\.data\.cursorInvalid\) \{[\s\S]{0,200}fetch\(\)/)
  // 加载更多失败不进整页 error，已加载列表照常展示
  assert.match(store, /loadMoreError\.value = e\?\.response\?\.data\?\.error \|\| e\?\.message \|\| '流水读取失败'/)
  // 切换币种时清空原因筛选，避免空结果
  assert.match(store, /reason\.value = ''\n\s+fetch\(\)/)
  // 换代丢弃过期响应
  assert.match(store, /if \(current !== generation\)\n\s+return/)
})

test('货币面板：汇总卡区分经营与未归因、可展开全部原因、原因筛选、按天分组、空态不按币种特判', () => {
  const panel = read('web/src/components/ledger/CurrencyLedgerPanel.vue')
  assert.match(panel, /operatingOf\(s\)/)
  assert.match(panel, /unattributedOf\(s\)/)
  assert.match(panel, /经营净额 · 收入/)
  assert.match(panel, /未归因（离线校准等）/)
  assert.match(panel, /展开其余 \$\{card\.restCount\} 项 ▾/)
  assert.match(panel, /store\.setReason\(/)
  assert.match(panel, /store\.setKeyword\(/)
  assert.match(panel, /groupLedgerByDay\(store\.entries\)/)
  assert.match(panel, /ledgerDayLabel\(group\.day, store\.today\)/)
  assert.match(panel, /formatInTimeZone\(ts, store\.timeZone \|\| undefined\)/)
  // 钻石与其它币种共用同一句空态，不写任何钻石专属说明
  assert.match(panel, /暂无货币流水，运行后每笔金币、点券、钻石、金豆变化会自动记录。/)
  assert.equal(/没有使用过钻石|钻石不进入背包推送|这里为空是正常的/.test(panel), false)
  assert.equal(panel.includes("store.currency === 'diamond'"), false)
  assert.equal(/diamond.*说明|钻石.{0,6}(为空是正常|没有使用过)/.test(panel), false)
  // 余额悬停显示精确数字
  assert.match(panel, /formatExact\(entry\.balanceBefore\)/)
  assert.match(panel, /formatExact\(entry\.delta\)/)
})

test('货币页面：可见时自动刷新、离开清理定时器，可手动关闭', () => {
  const view = read('web/src/views/CurrencyLedger.vue')
  assert.match(view, /const AUTO_REFRESH_MS = 30000/)
  assert.match(view, /setInterval\(\(\) => \{/)
  assert.match(view, /if \(document\.hidden\)/)
  assert.match(view, /!currencyStore\.loading && !currencyStore\.loadingMore && !currencyStore\.exporting/)
  assert.match(view, /startAutoRefresh\(\)/)
  assert.match(view, /stopAutoRefresh\(\)/)
  assert.match(view, /v-model="autoRefreshEnabled"/)
})

test('操作流水：按服务端时区显示时间、可导出 CSV、农场明细附均价/果实数', () => {
  const panel = read('web/src/components/ledger/OperationLedgerPanel.vue')
  assert.match(panel, /formatInTimeZone\(ts, store\.timeZone \|\| undefined\)/)
  assert.match(panel, /store\.exportCsv\(\)/)
  assert.match(panel, /farmExtrasText\(/)
  assert.match(panel, /均价/)
  assert.match(panel, /入包果实/)
  const store = read('web/src/stores/operation-ledger.ts')
  assert.match(store, /\/api\/operation-ledger\/export/)
  assert.match(store, /timeZone\.value = data\.data\.timeZone \|\| ''/)
  assert.match(store, /async function exportCsv\(\)/)
})
