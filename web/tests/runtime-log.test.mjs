import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import {
  formatRuntimeEventLabel,
  matchesRuntimeLog,
  matchesRuntimeSubmodule,
  mergeSceneLogs,
  normalizeRuntimeLog,
  recentSceneLogs,
  runtimeLogBadge,
  runtimeLogModule,
} from '../src/utils/runtime-log.ts'

function log(overrides = {}) {
  return normalizeRuntimeLog({ ts: 1, msg: '某条日志', ...overrides })
}

test('日志模块按 tag 归一化：meta.module 为空时也能按农场/牧场/系统筛选', () => {
  // 上游 #184 修复的核心：真实日志的模块信息多在 tag 上，meta.module 常为空。
  const farm = log({ tag: '农场' })
  const ranch = log({ tag: '牧场' })
  const error = log({ tag: '错误' })
  assert.equal(runtimeLogModule(farm), 'farm')
  assert.equal(runtimeLogModule(ranch), 'ranch')
  assert.equal(runtimeLogModule(error), 'system')

  assert.equal(matchesRuntimeLog(farm, { module: 'farm' }), true)
  assert.equal(matchesRuntimeLog(ranch, { module: 'ranch' }), true)
  assert.equal(matchesRuntimeLog(farm, { module: 'ranch' }), false)
  // 系统筛选包含错误/警告来源，错误 tag 归到 system。
  assert.equal(matchesRuntimeLog(error, { module: 'system' }), true)
  // 多选模块：农场需含降级为子模块的好友/仓库。
  assert.equal(matchesRuntimeLog(log({ tag: '好友' }), { module: 'farm,friend,warehouse' }), true)
})

test('子模块筛选：农场下的好友/仓库/土地与牧场下的好友/仓库', () => {
  const friendLog = log({ tag: '好友' })
  const warehouseLog = log({ tag: '仓库' })
  const landLog = log({ tag: '农场', action: 'farm_cycle' })
  assert.equal(matchesRuntimeSubmodule(friendLog, 'farm', 'friend'), true)
  assert.equal(matchesRuntimeSubmodule(warehouseLog, 'farm', 'warehouse'), true)
  assert.equal(matchesRuntimeSubmodule(friendLog, 'farm', 'warehouse'), false)
  // 土地按 event 白名单匹配，事件既有英文 code 也有中文。
  assert.equal(matchesRuntimeSubmodule(landLog, 'farm', 'land'), true, 'normalize 的 event 取自 meta.event/action')
  const chineseLand = normalizeRuntimeLog({ ts: 1, meta: { event: '土地推送通知' }, tag: '农场', msg: '' })
  assert.equal(matchesRuntimeSubmodule(chineseLand, 'farm', 'land'), true)
  // 未选子模块时全部通过。
  assert.equal(matchesRuntimeSubmodule(friendLog, 'farm', ''), true)

  const ranchSteal = normalizeRuntimeLog({ ts: 1, meta: { event: 'ranch_steal' }, tag: '牧场', msg: '' })
  assert.equal(matchesRuntimeSubmodule(ranchSteal, 'ranch', 'friend'), true)
})

test('场景日志合并服务端历史与实时推送：去重、只取本场景、按时间升序保留最近 N 条', () => {
  const entry = (ts, msg, meta) => ({ ts, time: '', tag: '系统', msg, accountId: '1', meta })
  const history = [
    entry(1, '巡检 1', { module: 'restaurant', event: 'restaurant_auto' }),
    entry(2, '补货', { module: 'system', event: 'restaurant_restock' }),
    entry(3, '巡检 3', { module: 'restaurant', event: 'restaurant_auto' }),
  ]
  // 实时推送里既有与历史重复的那条，也有农场日志和更新的餐厅日志。
  const live = [
    entry(3, '巡检 3', { module: 'restaurant', event: 'restaurant_auto' }),
    entry(4, '农场循环', { module: 'farm' }),
    entry(5, '巡检 5', { module: 'restaurant', event: 'restaurant_auto' }),
  ]
  const merge = (scene, limit) => mergeSceneLogs([recentSceneLogs(history, scene, limit), recentSceneLogs(live, scene, limit)], limit)
  assert.deepEqual(merge('restaurant', 10).map(item => item.msg), ['巡检 1', '补货', '巡检 3', '巡检 5'])
  assert.deepEqual(merge('restaurant', 2).map(item => item.msg), ['巡检 3', '巡检 5'])
  assert.deepEqual(merge('ranch', 10), [])
})

test('场景日志倒扫：按 tag 推出的模块也算本场景，可按原始条目过滤账号', () => {
  const raw = [
    { ts: 1, tag: '牧场', msg: '牧场喂食', accountId: '1' },
    { ts: 2, tag: '牧场', msg: '别的账号', accountId: '2' },
    { ts: 3, tag: '农场', msg: '农场', accountId: '1' },
  ]
  assert.deepEqual(recentSceneLogs(raw, 'ranch', 10, entry => entry.accountId === '1').map(item => item.msg), ['牧场喂食'])
  assert.deepEqual(recentSceneLogs(raw, 'ranch', 10).map(item => item.msg), ['牧场喂食', '别的账号'])
})

test('场景面板不显示页面读取餐厅的成功计时，失败的照常显示', () => {
  const raw = [
    { ts: 1, msg: '读取餐厅成功', accountId: '1', meta: { module: 'restaurant', event: 'restaurant_read', result: 'success' } },
    { ts: 2, msg: '读取餐厅排队超时', accountId: '1', meta: { module: 'restaurant', event: 'restaurant_read', result: 'queue_timeout' } },
    { ts: 3, msg: '巡检', accountId: '1', meta: { module: 'restaurant', event: 'restaurant_auto' } },
  ]
  assert.deepEqual(recentSceneLogs(raw, 'restaurant', 10).map(item => item.msg), ['读取餐厅排队超时', '巡检'])
})

test('餐厅与系统英文事件标识统一转为中文展示名，不再裸露英文 key', () => {
  assert.equal(formatRuntimeEventLabel('restaurant_read'), '读取餐厅')
  assert.equal(formatRuntimeEventLabel('restaurant_auto_study'), '餐厅自动偷师')
  assert.equal(formatRuntimeEventLabel('restaurant_auto_recall_study'), '餐厅召回偷师')
  assert.equal(formatRuntimeEventLabel('restaurant_auto_upgrade_facilities'), '餐厅设施升级')
  assert.equal(formatRuntimeEventLabel('antidata_roundtrip'), '安全数据上报')
  assert.equal(formatRuntimeEventLabel('close_friend_auto'), '密友互动')
  assert.equal(runtimeLogModule(log({ tag: '餐厅' })), 'restaurant')
})

test('运行日志徽章映射：统一完成/跳过/失败/警告，兼容历史 skip 与读取失败码，纯过程 info 不误标', () => {
  assert.equal(runtimeLogBadge(log({ meta: { result: 'ok' } }))?.text, '完成')
  assert.equal(runtimeLogBadge(log({ meta: { result: 'success' } }))?.text, '完成')
  for (const res of ['skipped', 'skip', 'none', 'ignored', 'already_claimed', 'unavailable', 'locked', 'not_open']) {
    assert.equal(runtimeLogBadge(log({ meta: { result: res } }))?.text, '跳过', `result=${res} 应显示跳过`)
  }
  for (const res of ['error', 'failed', 'queue_timeout', 'enter_failed', 'read_failed', 'restore_failed', 'custom_error']) {
    assert.equal(runtimeLogBadge(log({ meta: { result: res } }))?.text, '失败', `result=${res} 应显示失败`)
  }
  for (const res of ['warn', 'degraded', 'tolerated']) {
    assert.equal(runtimeLogBadge(log({ meta: { result: res } }))?.text, '警告', `result=${res} 应显示警告`)
  }
  // 无 result 时按 level 兜底
  assert.equal(runtimeLogBadge(log({ isWarn: true }))?.text, '警告')
  assert.equal(runtimeLogBadge(log({ level: 'error' }))?.text, '失败')
  // 纯过程 info 或非终态 result 返回 null，避免误标「完成」
  assert.equal(runtimeLogBadge(log({ level: 'info' })), null)
  assert.equal(runtimeLogBadge(log({ meta: { result: 'start' } })), null)
  assert.equal(runtimeLogBadge(log({ meta: { result: 'info' } })), null)
  // 徽章样式同时包含浅色与暗色主题类
  assert.match(runtimeLogBadge(log({ meta: { result: 'skipped' } }))?.class || '', /dark:bg-gray-700\/60/)
})
