import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const ts = require('typescript')

function fixture(name = 'restaurant') {
  setActivePinia(createPinia())
  const accounts = { currentAccountId: 'a' }
  const requests = []
  const request = (...args) => new Promise((resolve, reject) => {
    requests.push({ args, reply: data => resolve({ data }), reject })
  })
  const imports = {
    '@/api': { __esModule: true, default: { get: request, post: request } },
    '@/stores/account': { useAccountStore: () => accounts },
    '@/utils/push-channels': {
      normalizePushFormat: (_channel, format) => (['markdown', 'html', 'card'].includes(format) ? format : 'text'),
    },
  }
  const source = readFileSync(new URL(`../src/stores/${name}.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(id => imports[id] || require(id), mod, mod.exports)
  const store = name === 'restaurant' ? mod.exports.useRestaurantStore() : mod.exports.useSettingStore()
  return { store, requests, accounts }
}

test('餐厅不依赖浏览器存储，合并重复读取，超时和空结果都可以重试', async () => {
  const { store, requests } = fixture()
  const first = store.load('a')
  await store.load('a')
  assert.equal(requests.length, 1)
  assert.ok(requests[0].args[1].timeout > 45000)
  requests[0].reject({ code: 'ECONNABORTED' })
  await first
  assert.equal(store.loading, false)
  assert.match(store.error, /超时/)
  const empty = store.reload('a')
  requests[1].reply({ ok: true })
  await empty
  assert.equal(store.loading, false)
  assert.match(store.error, /读取失败/)
  const retry = store.reload('a')
  requests[2].reply({ ok: true, data: { exists: false } })
  await retry
  assert.equal(store.loading, false)
  assert.equal(store.error, '')
  assert.equal(store.state.exists, false)
})

test('切换账号或分区后旧响应不能覆盖新数据、清除新请求的加载标记', async () => {
  const { accounts, store, requests } = fixture()
  const first = store.load('a')
  accounts.currentAccountId = 'b'
  const second = store.load('b')
  const third = store.load('b', 'work')
  requests[0].reply({ ok: true, data: { exists: true } })
  requests[1].reject(new Error('过期请求'))
  await Promise.all([first, second])
  assert.equal(store.loading, true)
  assert.equal(store.state, null)
  assert.equal(store.error, '')
  requests[2].reply({ ok: false, error: '后台任务繁忙，排队超时' })
  await third
  assert.equal(store.loading, false)
  assert.match(store.error, /排队超时/)
})

test('账号已切换但视图尚未重置时，读取和操作都能收尾且不会串号', async () => {
  const { accounts, store, requests } = fixture()
  const load = store.load('a')
  accounts.currentAccountId = 'b'
  requests[0].reply({ ok: true, data: { exists: true } })
  await load
  assert.equal(store.loading, false)
  assert.equal(store.state, null)
  assert.equal(await store.operate('a', 'action'), null)
  accounts.currentAccountId = 'a'
  const op = store.operate('a', 'action')
  accounts.currentAccountId = ''
  requests[1].reply({ ok: true, data: { snapshot: { exists: true } } })
  assert.equal(await op, null)
  assert.equal(store.busy, false)
  assert.equal(store.state, null)
})

test('整页设置只提交一次自动化配置并保留 Worker 未确认提示，且保存不置位整页 loading', async () => {
  const { store, requests } = fixture('setting')
  const automation = { rare_shop_auto_refresh: true, mystery_shop_auto_buy: true }
  const saving = store.saveSettings('a', { automation, plantingStrategy: 'level' })
  assert.equal(store.loading, false, 'saveSettings 不应置位页面级 loading，避免卸载整页导致滚动条跳回顶部')
  assert.equal(requests[0].args[0], '/api/settings/save')
  assert.deepEqual(requests[0].args[1].automation, automation)
  requests[0].reply({ ok: false, unconfirmed: true, error: '等待确认' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.loading, false, '保存后的静默 fetchSettings 也不应置位页面级 loading')
  assert.equal(requests[1].args[0], '/api/settings')
  requests[1].reply({ ok: true, data: { automation } })
  assert.equal((await saving).unconfirmed, true)
  assert.equal(store.loading, false)
  assert.equal(requests.length, 2)
})
