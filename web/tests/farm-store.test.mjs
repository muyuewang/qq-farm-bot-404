import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const ts = require('typescript')

let currentAccountId = '1001'
let getCalls = []
let getHandler = async url => ({ data: { ok: true, data: url.includes('/api/lands') ? { lands: [] } : { pendingCount: 0 } } })
const api = {
  get: async (url, config) => {
    getCalls.push({ url, accountId: config?.headers?.['x-account-id'] })
    return getHandler(url, config)
  },
  post: async () => ({ data: { ok: true } }),
}

function loadStoreModule() {
  const imports = {
    '@/api': { __esModule: true, default: api },
    '@/stores/account': { useAccountStore: () => ({ currentAccountId }) },
  }
  const source = readFileSync(new URL('../src/stores/farm.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(id => imports[id] || require(id), module, module.exports)
  return module.exports
}

const { useFarmStore } = loadStoreModule()

function freshStore(accountId = '1001') {
  setActivePinia(createPinia())
  currentAccountId = accountId
  getCalls = []
  return useFarmStore()
}

test('concurrent fetchLands and dog gift reads for the same account are deduped', async () => {
  const store = freshStore()
  let release
  const gate = new Promise(resolve => { release = resolve })
  getHandler = async (url) => {
    await gate
    return { data: { ok: true, data: url.includes('/api/lands') ? { lands: [{ id: 1, status: 'growing' }] } : { pendingCount: 2 } } }
  }

  const first = Promise.all([store.fetchLands('1001'), store.fetchLands('1001')])
  const dog = Promise.all([store.fetchDogSkillGiftStatus('1001'), store.fetchDogSkillGiftStatus('1001')])
  assert.equal(getCalls.filter(call => call.url === '/api/lands').length, 1)
  assert.equal(getCalls.filter(call => call.url === '/api/dog/skill-gifts').length, 1)
  release()
  await Promise.all([first, dog])

  assert.equal(store.lands.length, 1)
  assert.equal(store.dogSkillGiftPendingCount, 2)
  assert.equal(store.loading, false)
  assert.equal(store.dogSkillGiftLoading, false)

  await store.fetchLands('1001')
  assert.equal(getCalls.filter(call => call.url === '/api/lands').length, 2)
})

test('a pending read for one account does not block another account', async () => {
  const store = freshStore('1001')
  let release
  const gate = new Promise(resolve => { release = resolve })
  getHandler = async () => {
    await gate
    return { data: { ok: true, data: { lands: [] } } }
  }

  const a = store.fetchLands('1001')
  const b = store.fetchLands('2002')
  assert.equal(getCalls.length, 2)
  release()
  await Promise.all([a, b])
})