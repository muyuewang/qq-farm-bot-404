import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createCountdownSlot,
  createUptimeAnchor,
  getCountdownAngleDeg,
  getCountdownProgress,
  getCountdownRingStyle,
  getDisabledRingStyle,
  resolveUptimeSec,
  syncCountdownSlot,
  syncUptimeAnchor,
  tickCountdownSlot,
} from '../src/utils/dashboard-countdown.ts'

// Issue #70：关掉偷菜和帮助后，首页「下次检查倒计时」仍在倒数，也没有动作日志。
// 同时守住修改巡查间隔 / 3 秒状态同步推送时，圆环分母与进度必须单调平滑，不回跳到 100%。
const here = dirname(fileURLToPath(import.meta.url))
const read = rel => readFileSync(resolve(here, rel), 'utf8')
const dashboard = read('../src/views/Dashboard.vue')

test('关闭的帮助/偷菜环显示「已关闭」而不是继续倒数', () => {
  assert.match(dashboard, /nextHelpCheck\.value = '已关闭'/)
  assert.match(dashboard, /nextStealCheck\.value = '已关闭'/)
  // 关闭分支必须阻止帮助/偷菜槽位继续倒数，且渲染时优先于格式化的倒计时文案。
  const helpDisabledBranch = dashboard.indexOf('if (helpDisabled.value) {\n    localNextHelpRemainSec.value = 0\n    helpCountdownTotal.value = 1\n    nextHelpCheck.value = \'已关闭\'')
  const helpRenderBranch = dashboard.indexOf('nextHelpCheck.value = helpCountdown.remainSec > 0')
  assert.ok(helpDisabledBranch >= 0, '帮助关闭分支缺失')
  assert.ok(helpDisabledBranch < helpRenderBranch, '关闭分支必须先于倒计时展示')
  assert.match(dashboard, /if \(!helpDisabled\.value\)\s+tickCountdownSlot\(helpCountdown, now\)/)
  assert.match(dashboard, /if \(!stealDisabled\.value\)\s+tickCountdownSlot\(stealCountdown, now\)/)
})

test('关闭态环用中性灰，和「检查中」的彩色环区分', () => {
  assert.match(dashboard, /getDisabledRingStyle/)
  assert.match(dashboard, /helpDisabled \? getDisabledRingStyle\(\)/)
  assert.match(dashboard, /stealDisabled \? getDisabledRingStyle\(\)/)
  assert.match(dashboard, /i-carbon-power/)
  assert.deepEqual(getDisabledRingStyle(), {
    background: 'conic-gradient(var(--text-3) 0%, var(--surface-3) 0)',
  })
})

test('两种关闭信号都识别，旧版后端缺字段时不误报', () => {
  assert.match(dashboard, /const helpRemainRaw = Number\(newVal\.nextChecks\.helpRemainSec\)/)
  assert.match(dashboard, /helpDisabled\.value = newVal\.nextChecks\.helpDisabled === true \|\| helpRemainRaw < 0/)
  assert.match(dashboard, /stealDisabled\.value = newVal\.nextChecks\.stealDisabled === true \|\| stealRemainRaw < 0/)
})

test('切账号时关闭态跟着重置，避免上一账号的灰环残留', () => {
  assert.match(dashboard, /helpDisabled\.value = false\n {2}stealDisabled\.value = false/)
})

test('首页收到状态推送后不立即额外减 1，且监听 status 时立即同步当前账号数据', () => {
  assert.match(dashboard, /watch\(\[status, currentStatusReady\]/)
  assert.match(dashboard, /\{ immediate: true \}/)
  assert.doesNotMatch(dashboard, /localNextFarmRemainSec--/)
  assert.doesNotMatch(dashboard, /localNextHelpRemainSec--/)
  assert.doesNotMatch(dashboard, /localNextStealRemainSec--/)
  assert.doesNotMatch(dashboard, /function syncCountdownTotal/)
})

test('同周期 3 秒推送带轻微抖动时，总时长与圆环进度单调递减绝不回弹', () => {
  const slot = createCountdownSlot()
  const cycleKey = 1_798_564_220_000

  // 初始同步：300s 周期刚刚开始
  syncCountdownSlot(slot, {
    remainSec: 300,
    remainMs: 300_000,
    totalSec: 300,
    totalMs: 300_000,
    cycleKey,
  }, 0, 0)
  assert.equal(slot.totalSec, 300)
  assert.equal(slot.remainSec, 300)

  let prevRemain = slot.remainSec
  let prevProgress = getCountdownProgress(slot.remainSec, slot.totalSec)

  // 模拟连续 60 秒运行，每 3 秒收到一次服务端推送（故意带 +800ms~+1200ms 网络/取整正抖动）
  for (let sec = 1; sec <= 60; sec++) {
    const now = sec * 1000
    tickCountdownSlot(slot, now)
    if (sec % 3 === 0) {
      const jitterMs = 950
      const serverRemainMs = Math.max(0, 300_000 - now + jitterMs)
      syncCountdownSlot(slot, {
        remainSec: Math.ceil(serverRemainMs / 1000),
        remainMs: serverRemainMs,
        totalSec: 300,
        totalMs: 300_000,
        cycleKey,
      }, now, now)
    }

    const progress = getCountdownProgress(slot.remainSec, slot.totalSec)
    assert.equal(slot.totalSec, 300, `第 ${sec}s 总时长不能被抖动覆盖`)
    assert.ok(slot.remainSec <= prevRemain, `第 ${sec}s 剩余秒数不得回跳: ${slot.remainSec} > ${prevRemain}`)
    assert.ok(progress <= prevProgress, `第 ${sec}s 圆环进度不得回弹: ${progress} > ${prevProgress}`)
    prevRemain = slot.remainSec
    prevProgress = progress
  }

  assert.equal(slot.remainSec, 240)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 80)
})

test('用户修改巡查间隔（调长或调短）后，圆环分母立刻切到新周期并平滑倒数', () => {
  const slot = createCountdownSlot()

  // 原来是 300s 周期，已经跑到剩余 247s
  syncCountdownSlot(slot, {
    remainSec: 247,
    remainMs: 247_000,
    totalSec: 300,
    totalMs: 300_000,
    cycleKey: 1_798_564_300_000,
  }, 1000, 1000)
  assert.equal(slot.totalSec, 300)
  assert.equal(slot.remainSec, 247)
  assert.ok(Math.abs(getCountdownProgress(slot.remainSec, slot.totalSec) - (247 / 300) * 100) < 0.01)

  // 1) 调短到 30s：服务端重排新 cycleKey 和 total=30s
  syncCountdownSlot(slot, {
    remainSec: 30,
    remainMs: 30_000,
    totalSec: 30,
    totalMs: 30_000,
    cycleKey: 1_798_564_083_000,
  }, 2000, 2000)
  assert.equal(slot.totalSec, 30)
  assert.equal(slot.remainSec, 30)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 100)

  tickCountdownSlot(slot, 17_000)
  assert.equal(slot.remainSec, 15)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 50)

  // 2) 调长到 180s：服务端重排新 cycleKey 和 total=180s
  syncCountdownSlot(slot, {
    remainSec: 180,
    remainMs: 180_000,
    totalSec: 180,
    totalMs: 180_000,
    cycleKey: 1_798_564_250_000,
  }, 18_000, 18_000)
  assert.equal(slot.totalSec, 180)
  assert.equal(slot.remainSec, 180)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 100)
})

test('从设置页切回首页时按单调接收时间折算已流逝秒数，半途进入也显示真实占比', () => {
  const slot = createCountdownSlot()
  const cycleKey = 1_798_564_120_000

  // 状态在 mono=10_000ms 时通过 WS 收到（120s 周期剩 55s），用户 2s 后在 mono=12_000ms 切回首页挂载
  syncCountdownSlot(slot, {
    remainSec: 55,
    remainMs: 55_000,
    totalSec: 120,
    totalMs: 120_000,
    cycleKey,
  }, 10_000, 12_000)

  assert.equal(slot.totalSec, 120)
  assert.equal(slot.remainSec, 53)
  assert.ok(Math.abs(getCountdownProgress(slot.remainSec, slot.totalSec) - (53 / 120) * 100) < 0.01)
})

test('到期进入检查中后，下一轮随机到不同间隔时正确切换分母', () => {
  const slot = createCountdownSlot()

  syncCountdownSlot(slot, {
    remainSec: 60,
    remainMs: 60_000,
    totalSec: 60,
    totalMs: 60_000,
    cycleKey: 100_000,
  }, 0, 0)

  // 进入检查中（remain=0）
  syncCountdownSlot(slot, {
    remainSec: 0,
    remainMs: 0,
    totalSec: 60,
    totalMs: 60_000,
    cycleKey: 0,
  }, 60_000, 60_000)
  assert.equal(slot.remainSec, 0)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 0)

  // 检查结束，下一轮在 [60, 180] 随机到 145s
  syncCountdownSlot(slot, {
    remainSec: 145,
    remainMs: 145_000,
    totalSec: 145,
    totalMs: 145_000,
    cycleKey: 247_000,
  }, 62_000, 62_000)
  assert.equal(slot.totalSec, 145)
  assert.equal(slot.remainSec, 145)
  assert.equal(getCountdownProgress(slot.remainSec, slot.totalSec), 100)
})

test('兼容旧版无 cycleKey/totalSec 后端：1~2 秒抖动不改分母，大幅改间隔可切换周期', () => {
  const slot = createCountdownSlot()

  syncCountdownSlot(slot, { remainSec: 120 }, 0, 0)
  assert.equal(slot.totalSec, 120)

  // 本地走到 116s，旧版后端推送 117s（+1s 抖动）——绝不能把 total 压成 117
  tickCountdownSlot(slot, 4000)
  assert.equal(slot.remainSec, 116)
  syncCountdownSlot(slot, { remainSec: 117 }, 4000, 4000)
  assert.equal(slot.totalSec, 120)
  assert.equal(slot.remainSec, 116)

  // 用户改短间隔为 30s（落差 > 2.5s），旧版后端也能切换新周期
  syncCountdownSlot(slot, { remainSec: 30 }, 5000, 5000)
  assert.equal(slot.totalSec, 30)
  assert.equal(slot.remainSec, 30)
})

test('关闭态清空倒计时槽位且不再递减，重新开启后按新周期正常起跑', () => {
  const slot = createCountdownSlot()
  syncCountdownSlot(slot, {
    remainSec: 100,
    remainMs: 100_000,
    totalSec: 300,
    totalMs: 300_000,
    cycleKey: 500_000,
  }, 0, 0)

  syncCountdownSlot(slot, { remainSec: 0, disabled: true }, 1000, 1000)
  assert.equal(slot.initialized, false)
  assert.equal(slot.remainSec, 0)
  assert.equal(slot.totalSec, 1)

  tickCountdownSlot(slot, 5000)
  assert.equal(slot.remainSec, 0)

  syncCountdownSlot(slot, {
    remainSec: 240,
    remainMs: 240_000,
    totalSec: 300,
    totalMs: 300_000,
    cycleKey: 800_000,
  }, 6000, 6000)
  assert.equal(slot.initialized, true)
  assert.equal(slot.totalSec, 300)
  assert.equal(slot.remainSec, 240)
})

test('运行时长锚点单调推进，收到 3 秒状态同步不会重复 +1 或回退', () => {
  const anchor = createUptimeAnchor()
  assert.equal(syncUptimeAnchor(anchor, 100, true, 0, 0), 100)
  assert.equal(resolveUptimeSec(anchor, 1000), 101)
  assert.equal(resolveUptimeSec(anchor, 2000), 102)
  // 第 3 秒收到服务端 uptime=102（轻微偏差）不倒退也不双增
  assert.equal(syncUptimeAnchor(anchor, 102, true, 3000, 3000), 103)
  // 断开后定格
  assert.equal(syncUptimeAnchor(anchor, 103, false, 4000, 4000), 103)
  assert.equal(resolveUptimeSec(anchor, 9000), 103)
})

test('web/src/utils/dashboard-countdown.ts 圆环按 360 度圆周比例缩短，覆盖满圈/四分之三/半圈/零圈', () => {
  assert.equal(getCountdownAngleDeg(120, 120), 360)
  assert.equal(getCountdownAngleDeg(90, 120), 270)
  assert.equal(getCountdownAngleDeg(60, 120), 180)
  assert.equal(getCountdownAngleDeg(30, 120), 90)
  assert.equal(getCountdownAngleDeg(0, 120), 0)
  assert.deepEqual(getCountdownRingStyle(60, 120, '#22c55e'), {
    background: 'conic-gradient(#22c55e 0deg 180deg, color-mix(in srgb, #22c55e 14%, transparent) 180deg 360deg)',
  })
})

test('web/src/stores/status.ts 记录状态到达的单调时钟戳供首页倒计时折算', () => {
  const statusStore = read('../src/stores/status.ts')
  assert.match(statusStore, /const statusReceivedAtMono = ref\(0\)/)
  assert.match(statusStore, /statusReceivedAtMono\.value = monotonicNow\(\)/)
})
