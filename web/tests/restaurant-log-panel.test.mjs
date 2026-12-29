import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('web/src/views/Restaurant.vue 餐厅概览有日志面板，历史按场景从服务端取、贴底自动滚到最新', () => {
  const page = read('web/src/views/Restaurant.vue')
  assert.match(page, /useSceneLogs\('restaurant', RESTAURANT_LOG_LIMIT, \{ enabled: props\.page === 'overview' \}\)/, '只有概览页有日志面板，其它分区不拉日志')
  assert.doesNotMatch(page, /statusStore\.fetchLogs/, '不能覆盖农场共用的日志列表')
  assert.match(page, /餐厅日志/)
  assert.match(page, /暂无餐厅日志/)
  assert.match(page, /:ref="bindLogContainer"[^>]*@scroll="onLogScroll"/)
  assert.match(page, /v-for="entry in restaurantLogs"/)
  assert.match(page, /:class="runtimeLogRowClass\(entry\.log\)"/)
  assert.match(page, /formatRuntimeLogClock\(entry\.log\.time\)/)
  assert.match(page, /:loading="logsLoading"[^>]*@click="loadRestaurantLogs"/)
  // 实时推送断开时，页面数据刷新顺带补拉日志；只在有日志面板的概览页补拉。
  assert.match(page, /if \(!realtimeConnected\.value && section\.value === 'overview'\)\s*void loadRestaurantLogs\(\)/)
})

test('牧场与餐厅日志共用同一套徽标、行样式和时间格式', () => {
  const ranch = read('web/src/components/ranch/RanchOverview.vue')
  assert.match(ranch, /useSceneLogs\('ranch', LOG_LIMIT\)/)
  assert.match(ranch, /runtimeLogRowClass\(entry\.log\)/)
  assert.doesNotMatch(ranch, /function logBadge|function logRowClass|function formatLogTime/, '牧场不再各自维护一份')
})

test('餐厅概览：日志在左，偷师、待处理、库存预警、订单依次排在日志右侧', () => {
  const page = read('web/src/views/Restaurant.vue')
  const overview = page.slice(page.indexOf('<!-- 概览 -->'), page.indexOf('<!-- 开业大吉 -->'))
  const at = text => overview.indexOf(text)
  const ops = at('<div class="overview-ops">')
  const log = at('餐厅日志 <small>')
  const side = at('<div class="overview-ops__side">')
  assert.ok(ops >= 0 && log > ops && side > log, '左列是日志，右列在其后')
  const order = ['<!-- 偷师进行中 -->', '待处理', '库存预警', '当前订单'].map(at)
  assert.ok(order[0] > side, '偷师应在右列')
  assert.deepEqual([...order].sort((a, b) => a - b), order, '右列顺序：偷师、待处理、库存预警、订单')
  const style = page.slice(page.indexOf('<style scoped>'))
  assert.match(style, /\.overview-ops \{[^}]*display: grid;/)
  assert.match(style, /@media \(min-width: 1024px\) \{[^}]*\.overview-ops \{[^}]*grid-template-columns:/)
})

test('待处理里的「偷师进行中」只是状态：有偷师时显示 1 也置灰，其它项为 0 时置灰', () => {
  const page = read('web/src/views/Restaurant.vue')
  assert.match(page, /\{ label: '偷师进行中', value: activeDispatches\.value\.length, icon: '[^']+', muted: true \}/)
  assert.match(page, /class="rest-todo" :class="\{ 'rest-todo--zero': item\.muted \|\| !item\.value \}"/)
})
