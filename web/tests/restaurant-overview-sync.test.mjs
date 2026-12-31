import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createRestaurantOverviewLogSync,
  isRestaurantOverviewSyncLog,
} from '../src/utils/restaurant-overview-sync.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

function makeFakeTimers() {
  let nextId = 1
  const queue = new Map()
  return {
    setTimer(fn, ms) {
      const id = nextId++
      queue.set(id, { fn, ms })
      return id
    },
    clearTimer(id) {
      queue.delete(id)
    },
    size() {
      return queue.size
    },
    flushAll() {
      const items = [...queue.entries()]
      queue.clear()
      for (const [, item] of items)
        item.fn()
    },
  }
}

test('web/src/utils/restaurant-overview-sync.ts 只识别会改变餐厅状态的成功日志', () => {
  assert.equal(isRestaurantOverviewSyncLog({
    log: { id: '1', level: 'info', msg: '餐厅自动化「选菜与补货」完成：酸梅汤 补货 1 份', meta: { module: 'restaurant', event: 'restaurant_auto_restock', result: 'ok' } },
  }), true)
  assert.equal(isRestaurantOverviewSyncLog({
    log: { id: '1b', level: 'info', msg: '餐厅自动化本轮结束：完成 1 项', meta: { module: 'restaurant', event: 'restaurant_auto', result: 'ok' } },
  }), true)
  assert.equal(isRestaurantOverviewSyncLog({
    id: '2',
    level: 'info',
    msg: '已为 蜜汁叉烧 补货 666 份',
    meta: { module: 'restaurant', event: 'restaurant_restock', result: 'ok' },
  }), true)
  assert.equal(isRestaurantOverviewSyncLog({
    id: '3',
    level: 'info',
    msg: '餐厅自动化本轮跳过',
    meta: { module: 'restaurant', event: 'restaurant_auto_restock', result: 'skip' },
  }), false)
  assert.equal(isRestaurantOverviewSyncLog({
    id: '3b',
    level: 'info',
    msg: '餐厅自动化「按空岗雇佣员工」暂未雇佣：在岗 4/7，候选不满足岗位、时长或单次费用上限',
    meta: { module: 'restaurant', event: 'restaurant_auto_hire', result: 'skipped' },
  }), false)
  assert.equal(isRestaurantOverviewSyncLog({
    id: '4',
    level: 'error',
    msg: '餐厅自动化失败',
    meta: { module: 'restaurant', event: 'restaurant_auto_restock', result: 'error' },
  }), false)
  assert.equal(isRestaurantOverviewSyncLog({
    id: '5',
    level: 'warn',
    msg: '爆单计划回包没有奖励',
    meta: { module: 'restaurant', event: 'restaurant_battle_pass_empty_claim', result: 'warn' },
  }), false)
})

test('餐厅概览日志同步：历史补货日志不重复刷新，新补货日志防抖合并并支持忙时延后与切号清理', () => {
  const timers = makeFakeTimers()
  let canSync = true
  let busy = false
  let syncCalls = 0
  const ctrl = createRestaurantOverviewLogSync({
    debounceMs: 1200,
    canSync: () => canSync,
    isBusy: () => busy,
    onSync: () => { syncCalls += 1 },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })

  const histEntry = {
    log: { id: 'h1', ts: 1000, level: 'info', msg: '历史补货', meta: { event: 'restaurant_restock', result: 'ok' } },
  }
  assert.equal(ctrl.onLogs([histEntry], 2000), false, '首次加载早于快照时间的历史日志不触发额外刷新')
  assert.equal(timers.size(), 0)

  const live1 = {
    log: { id: 'l1', ts: 2500, level: 'info', msg: '蜜汁叉烧 补货 666 份', meta: { event: 'restaurant_restock', result: 'ok' } },
  }
  const live2 = {
    log: { id: 'l2', ts: 2600, level: 'info', msg: '餐厅自动化「选菜与补货」完成', meta: { event: 'restaurant_auto', result: 'ok' } },
  }
  assert.equal(ctrl.onLogs([histEntry, live1], 2000), true)
  assert.equal(ctrl.onLogs([histEntry, live1, live2], 2000), true)
  assert.equal(timers.size(), 1, '连续多条补货日志合并为一次防抖刷新')

  timers.flushAll()
  assert.equal(syncCalls, 1)

  // 触发时页面正忙：记录 pendingRetry，待忙完调用 flushIfPending 后补刷一次
  const live3 = {
    log: { id: 'l3', ts: 3000, level: 'info', msg: '口水鸡 补货 545 份', meta: { event: 'restaurant_restock', result: 'ok' } },
  }
  busy = true
  assert.equal(ctrl.onLogs([histEntry, live1, live2, live3], 2000), true)
  timers.flushAll()
  assert.equal(syncCalls, 1, 'busy 时不并发刷新')
  busy = false
  assert.equal(ctrl.flushIfPending(), true)
  assert.equal(syncCalls, 2)
  assert.equal(ctrl.flushIfPending(), false, '消费完 pendingRetry 后不重复触发')

  // 页面隐藏/离线时不调度
  canSync = false
  const live4 = {
    log: { id: 'l4', ts: 4000, level: 'info', msg: '酸梅汤 补货 1 份', meta: { event: 'restaurant_restock', result: 'ok' } },
  }
  assert.equal(ctrl.onLogs([histEntry, live1, live2, live3, live4], 2000), false)
  assert.equal(timers.size(), 0)

  // 切换账号 reset 取消待触发定时器，且首次历史日志若是比快照更新的补货日志会触发补刷
  canSync = true
  ctrl.reset()
  const newerOnInit = {
    log: { id: 'n1', ts: 5000, level: 'info', msg: '补货完成', meta: { event: 'restaurant_restock', result: 'ok' } },
  }
  assert.equal(ctrl.onLogs([newerOnInit], 4500), true)
  ctrl.dispose()
  assert.equal(timers.size(), 0, '卸载 dispose 清理定时器')
  timers.flushAll()
  assert.equal(syncCalls, 2)
})

test('web/src/views/Restaurant.vue 已接入概览日志驱动的右侧库存预警同步刷新与卸载清理', () => {
  const page = read('web/src/views/Restaurant.vue')
  assert.match(page, /createRestaurantOverviewLogSync/)
  assert.match(page, /overviewLogSync\.onLogs\(entries, Number\(state\.value\?\.fetchedAt \|\| 0\)\)/)
  assert.match(page, /overviewLogSync\.reset\(\)/)
  assert.match(page, /overviewLogSync\.flushIfPending\(\)/)
  assert.match(page, /overviewLogSync\.dispose\(\)/)
})
