import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('牧场概览不会重复叠加刷新请求，日志刷新使用独立 loading', () => {
  const panel = read('web/src/components/ranch/RanchOverview.vue')
  // 日志改由 useSceneLogs 按场景从服务端读取，loading 与在途去重都在 composable 里，和快照刷新互不影响。
  assert.match(panel, /loading: logsLoading,[^\n]*useSceneLogs\('ranch', LOG_LIMIT\)/)
  assert.match(panel, /if \(!currentAccountId\.value \|\| loading\.value\)/)
  assert.match(read('web/src/composables/useSceneLogs.ts'), /if \(!id \|\| \(loading\.value && inflightAccount === id\)\)/)
  assert.match(panel, /:ref="bindLogContainer"[^>]*@scroll="onLogScroll"/)
  assert.match(panel, /:loading="logsLoading"/)
  assert.match(panel, /:loading="loading" :disabled="loading"/)
  assert.doesNotMatch(panel, /setInterval/)
})

test('牧场状态 store 合并同视图并发请求，并为读取请求留出 45s 超时', () => {
  const store = read('web/src/stores/ranch.ts')
  assert.match(store, /inflightFetch/)
  assert.match(store, /if \(inflightFetch\?\.key === key\)/)
  assert.match(store, /timeout: 45000/)
  assert.match(store, /skipErrorToast: true/)
  assert.match(store, /timedOut \? '请求超时，请稍后重试'/)
  assert.match(store, /fetchRequestId \+= 1/)
})