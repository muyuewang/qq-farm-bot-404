import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { createDashboardRefresh } from '../src/utils/dashboard-refresh.ts'

// web/src/utils/dashboard-refresh.ts 在真实组件中的健康状态来源由 worker 同步。
function harness() {
  const state = { active: 'A', paused: false, calls: [] }
  const bag = Promise.withResolvers()
  const reads = createDashboardRefresh({
    activeAccount: () => state.active,
    paused: () => state.paused,
    async bag(id) {
      state.calls.push(`${id}.bag`)
      if (id === 'A')
        await bag.promise
    },
    async diamond(id) { state.calls.push(`${id}.diamond`) },
    async illustrated(id) { state.calls.push(`${id}.illustrated`) },
  })
  return { state, reads, bag }
}

test('操作推送、轮询、连接就绪重叠时合并范围，依次查询背包、余额和图鉴', async () => {
  const { reads, state, bag } = harness()
  const first = reads.refresh('bag')
  await Promise.resolve()
  assert.equal(first, reads.refresh('poll'))
  assert.equal(first, reads.refresh('full'))
  assert.equal(first, reads.refresh('bag'))
  assert.deepEqual(state.calls, ['A.bag'])
  bag.resolve()
  await first
  assert.deepEqual(state.calls, ['A.bag', 'A.diamond', 'A.illustrated'])
  await reads.refresh('poll')
  await reads.refresh('bag')
  assert.deepEqual(state.calls.slice(3), ['A.bag', 'A.diamond', 'A.bag'])
})

test('网关退避期间跳过轮询，恢复后不会补发旧轮次剩余请求', async () => {
  const { reads, state, bag } = harness()
  const first = reads.refresh('full')
  await Promise.resolve()
  state.paused = true
  reads.cancel()
  await reads.refresh('poll')
  state.paused = false
  bag.resolve()
  await first
  assert.deepEqual(state.calls, ['A.bag'])
  await reads.refresh('poll')
  assert.deepEqual(state.calls.slice(1), ['A.bag', 'A.diamond', 'A.illustrated'])
  state.paused = true
  reads.cancel()
  await reads.refresh('poll')
  state.paused = false
  await reads.refresh('poll')
  assert.deepEqual(state.calls.slice(4), ['A.bag', 'A.diamond'])
})

test('页面打开时已退避，恢复后只补一次首屏，操作变化不会提前刷新图鉴', async () => {
  const { state, reads, bag } = harness()
  state.paused = true
  await reads.refresh('full')
  await reads.refresh('bag')
  assert.deepEqual(state.calls, [])
  state.paused = false
  bag.resolve()
  await reads.refresh('poll')
  await reads.refresh('poll')
  assert.deepEqual(state.calls, ['A.bag', 'A.diamond', 'A.illustrated', 'A.bag', 'A.diamond'])
})

test('切换账号不会串号，卸载后异步状态刷新不能重新启动读取', async () => {
  const { reads, state, bag } = harness()
  const first = reads.refresh('full')
  await Promise.resolve()
  state.active = 'B'
  await reads.refresh('full')
  bag.resolve()
  await first
  reads.dispose()
  await reads.refresh('poll')
  assert.deepEqual(state.calls, ['A.bag', 'B.bag', 'B.diamond', 'B.illustrated'])
})

test('后端已退避但推送还未到达时停止本轮，下一次轮询补齐图鉴', async () => {
  const calls = []
  const reads = createDashboardRefresh({
    activeAccount: () => 'A',
    paused: () => false,
    async bag() { calls.push('bag') },
    async diamond() {
      calls.push('diamond')
      return calls.length > 2
    },
    async illustrated() { calls.push('illustrated') },
  })
  await reads.refresh('full')
  assert.deepEqual(calls, ['bag', 'diamond'])
  await reads.refresh('poll')
  await reads.refresh('poll')
  assert.deepEqual(calls.slice(2), ['bag', 'diamond', 'illustrated', 'bag', 'diamond'])
})

test('读取失败释放本轮，不继续发送或卡住后续查询', async () => {
  const { reads, state, bag } = harness()
  const first = reads.refresh('full')
  bag.reject(new Error('timeout'))
  await assert.rejects(first, /timeout/)
  state.active = 'B'
  await reads.refresh('poll')
  assert.deepEqual(state.calls, ['A.bag', 'B.bag', 'B.diamond'])
})
