import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Issue #70：关掉偷菜和帮助后，首页「下次检查倒计时」仍在倒数，也没有动作日志。
// 后端 core/src/core/worker.ts 已把关闭态下成 -1 + helpDisabled/stealDisabled，
// 这里守住 web/src/views/Dashboard.vue 的展示与计时行为。
const here = dirname(fileURLToPath(import.meta.url))
const read = rel => readFileSync(resolve(here, rel), 'utf8')
const dashboard = read('../src/views/Dashboard.vue')

test('关闭的帮助/偷菜环显示「已关闭」而不是继续倒数', () => {
  assert.match(dashboard, /nextHelpCheck\.value = '已关闭'/)
  assert.match(dashboard, /nextStealCheck\.value = '已关闭'/)
  // 关闭分支必须排在递减分支前面，否则会先进「> 0 就减一秒」。
  const helpDisabledBranch = dashboard.indexOf("if (helpDisabled.value) {\n    nextHelpCheck.value = '已关闭'")
  const helpTick = dashboard.indexOf('localNextHelpRemainSec--')
  assert.ok(helpDisabledBranch >= 0, '帮助关闭分支缺失')
  assert.ok(helpDisabledBranch < helpTick, '关闭分支必须先于倒计时递减')
})

test('关闭态环用中性灰，和「检查中」的彩色环区分', () => {
  assert.match(dashboard, /function getDisabledRingStyle\(\)/)
  assert.match(dashboard, /helpDisabled \? getDisabledRingStyle\(\)/)
  assert.match(dashboard, /stealDisabled \? getDisabledRingStyle\(\)/)
  assert.match(dashboard, /i-carbon-power/)
})

test('两种关闭信号都识别，旧版后端缺字段时不误报', () => {
  assert.match(dashboard, /const helpRemainRaw = Number\(newVal\.nextChecks\.helpRemainSec\)/)
  assert.match(dashboard, /helpDisabled\.value = newVal\.nextChecks\.helpDisabled === true \|\| helpRemainRaw < 0/)
  assert.match(dashboard, /stealDisabled\.value = newVal\.nextChecks\.stealDisabled === true \|\| stealRemainRaw < 0/)
})

test('切账号时关闭态跟着重置，避免上一账号的灰环残留', () => {
  assert.match(dashboard, /helpDisabled\.value = false\n  stealDisabled\.value = false/)
})
