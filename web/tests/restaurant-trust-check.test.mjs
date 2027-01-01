import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  formatEmployeeBranchReward,
  getEmployeeTrustOptionPreview,
  getEmployeeTrustPreviewList,
  getTrustCheckCostSummary,
  getTrustCheckSettledSummary,
  pickEmployeeTrustCheckView,
} from '../src/utils/restaurant-trust-check.ts'

const SAMPLE_OUTCOMES = [
  { senderOption: 1, receiverOption: 1, result: { senderWin: 1200, senderLose: 0, receiverWin: 800, receiverLose: 0 } },
  { senderOption: 1, receiverOption: 2, result: { senderWin: 0, senderLose: 300, receiverWin: 0, receiverLose: 400 } },
  { senderOption: 2, receiverOption: 1, result: { senderWin: 2400, senderLose: 0, receiverWin: 0, receiverLose: 1000 } },
  { senderOption: 2, receiverOption: 2, result: { senderWin: 0, senderLose: 1500, receiverWin: 900, receiverLose: 0 } },
]

test('pickEmployeeTrustCheckView 按官方优先级选取：进行中 > 可发起 > 带 outcomes 兜底', () => {
  const startable = { checkId: '0', senderOption: 0, receiverOption: 0, nextAction: 1, outcomes: SAMPLE_OUTCOMES }
  const fallback = { checkId: '0', senderOption: 0, receiverOption: 0, nextAction: 0, outcomes: SAMPLE_OUTCOMES }
  const active = { checkId: '98765', senderOption: 1, receiverOption: 0, nextAction: 2, outcomes: SAMPLE_OUTCOMES }

  assert.equal(pickEmployeeTrustCheckView([fallback, startable, active]), active)
  assert.equal(pickEmployeeTrustCheckView([fallback, startable]), startable)
  assert.equal(pickEmployeeTrustCheckView([fallback]), fallback)
  assert.equal(pickEmployeeTrustCheckView([{ checkId: '0', senderOption: 0, receiverOption: 0, nextAction: 0, outcomes: [] }]), null)
  assert.equal(pickEmployeeTrustCheckView([]), null)
  assert.equal(pickEmployeeTrustCheckView(null), null)
})

test('formatEmployeeBranchReward 与 getEmployeeTrustOptionPreview 准确格式化员工视角各分支且缺失时不伪造 0', () => {
  assert.equal(formatEmployeeBranchReward(1, { senderWin: 1200, senderLose: 0, receiverWin: 0, receiverLose: 0 }).text, '老板信任：收获 1200 金币')
  assert.equal(formatEmployeeBranchReward(2, { senderWin: 0, senderLose: 300, receiverWin: 0, receiverLose: 0 }).text, '老板检查：损失 300 金币')
  assert.equal(formatEmployeeBranchReward(1, { senderWin: 500, senderLose: 200, receiverWin: 0, receiverLose: 0 }).text, '老板信任：收获 500 / 损失 200 金币')
  assert.equal(formatEmployeeBranchReward(2, { senderWin: 0, senderLose: 0, receiverWin: 0, receiverLose: 0 }).text, '老板检查：0 金币')
  const missing = formatEmployeeBranchReward(1, null)
  assert.equal(missing.missing, true)
  assert.equal(missing.text, '老板信任：收益数据暂未下发')

  const view = { checkId: '0', senderOption: 0, receiverOption: 0, nextAction: 1, outcomes: SAMPLE_OUTCOMES }
  const diligent = getEmployeeTrustOptionPreview(view, 1)
  assert.equal(diligent.label, '认真工作')
  assert.equal(diligent.hasData, true)
  assert.equal(diligent.branches.length, 2)
  assert.equal(diligent.branches[0].text, '老板信任：收获 1200 金币')
  assert.equal(diligent.branches[1].text, '老板检查：损失 300 金币')

  const slack = getEmployeeTrustOptionPreview(view, 2)
  assert.equal(slack.label, '划水摸鱼')
  assert.equal(slack.hasData, true)
  assert.equal(slack.branches[0].text, '老板信任：收获 2400 金币')
  assert.equal(slack.branches[1].text, '老板检查：损失 1500 金币')

  const both = getEmployeeTrustPreviewList(view)
  assert.equal(both.length, 2)
  assert.equal(both[0].senderOption, 1)
  assert.equal(both[1].senderOption, 2)

  // outcomes 缺失时不伪造 0
  const emptyPreview = getEmployeeTrustOptionPreview({ checkId: '0', senderOption: 0, receiverOption: 0, nextAction: 1, outcomes: [] }, 1)
  assert.equal(emptyPreview.hasData, false)
  assert.equal(emptyPreview.branches.length, 0)
  assert.equal(emptyPreview.missingText, '收益数据暂未下发')
})

test('getTrustCheckCostSummary 展示消耗并在背包可读时附带拥有量，缺失时不报错', () => {
  const view = {
    checkId: '0',
    senderOption: 0,
    receiverOption: 0,
    nextAction: 1,
    costItem: { itemId: 1034, name: '美食金币', amount: 500, icon: '/restaurant-assets/items/1034.png' },
  }
  const withBag = getTrustCheckCostSummary(view, {
    allItems: [{ itemId: 1034, count: 25000, realCount: 25000 }],
  })
  assert.ok(withBag)
  assert.equal(withBag.ownedCount, 25000)
  assert.equal(withBag.text, '消耗：美食金币 ×500（拥有 25000）')

  const withoutBag = getTrustCheckCostSummary(view, null)
  assert.ok(withoutBag)
  assert.equal(withoutBag.ownedCount, null)
  assert.equal(withoutBag.text, '消耗：美食金币 ×500')

  assert.equal(getTrustCheckCostSummary({ ...view, costItem: { itemId: 1034, name: '美食金币', amount: 0 } }), null)
  assert.equal(getTrustCheckCostSummary({ ...view, costItem: null }), null)
})

test('getTrustCheckSettledSummary 准确识别已结算实际收益并排除未结算空对象', () => {
  // 未结算的空默认 result 不应被误判为已结算
  const pending = getTrustCheckSettledSummary({
    checkId: '101',
    senderOption: 1,
    receiverOption: 0,
    nextAction: 2,
    hasUnreadResult: false,
    result: { senderWin: 0, senderLose: 0, receiverWin: 0, receiverLose: 0 },
  })
  assert.equal(pending, null)

  // 已结算：摸鱼成功（2, 1）
  const winSettled = getTrustCheckSettledSummary({
    checkId: '102',
    senderOption: 2,
    receiverOption: 1,
    nextAction: 3,
    hasUnreadResult: true,
    result: { senderWin: 2400, senderLose: 0, receiverWin: 0, receiverLose: 1000 },
  })
  assert.ok(winSettled)
  assert.equal(winSettled.title, '摸鱼成功')
  assert.equal(winSettled.text, '本次收益：+2400 金币')

  // 已结算：摸鱼被抓（2, 2）
  const loseSettled = getTrustCheckSettledSummary({
    checkId: '103',
    senderOption: 2,
    receiverOption: 2,
    nextAction: 3,
    hasUnreadResult: false,
    result: { senderWin: 0, senderLose: 1500, receiverWin: 900, receiverLose: 0 },
  })
  assert.ok(loseSettled)
  assert.equal(loseSettled.title, '摸鱼被抓')
  assert.equal(loseSettled.text, '本次收益：-1500 金币')

  // 已结算但收益为 0（双向奔赴 1, 1）
  const zeroSettled = getTrustCheckSettledSummary({
    checkId: '104',
    senderOption: 1,
    receiverOption: 1,
    nextAction: 3,
    hasUnreadResult: true,
    result: { senderWin: 0, senderLose: 0, receiverWin: 0, receiverLose: 0 },
  })
  assert.ok(zeroSettled)
  assert.equal(zeroSettled.title, '双向奔赴')
  assert.equal(zeroSettled.text, '本次收益：0 金币')
})

test('web/src/utils/restaurant-trust-check.ts 源码契约：纯函数模块使用 senderWin/senderLose 且缺失时不伪造 0', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const helperRelPath = 'web/src/utils/restaurant-trust-check.ts'
  const source = fs.readFileSync(path.join(root, helperRelPath), 'utf8')

  assert.match(source, /export function formatEmployeeBranchReward/)
  assert.match(source, /export function getEmployeeTrustOptionPreview/)
  assert.match(source, /export function getTrustCheckSettledSummary/)
  assert.match(source, /result\.senderWin/)
  assert.match(source, /result\.senderLose/)
  assert.match(source, /收益数据暂未下发/)
})
