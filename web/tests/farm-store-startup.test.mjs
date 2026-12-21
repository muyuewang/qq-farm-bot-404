import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const ts = require('typescript')

let currentAccountId = '1'
let getHandler = async () => ({ data: { ok: true, data: {} } })
const api = {
  get: (...args) => getHandler(...args),
}

function loadFarmStoreModule() {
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

const { useFarmStore } = loadFarmStoreModule()

function freshStore() {
  setActivePinia(createPinia())
  return useFarmStore()
}

function connectionNotReady() {
  const error = new Error('Request failed with status code 500')
  error.isAxiosError = true
  error.response = { status: 500, data: { ok: false, error: '账号未连接' } }
  return Promise.reject(error)
}

test('扫码后账号启动窗口内，种子和农田读取失败不会泄漏为未处理异常', async () => {
  const store = freshStore()
  getHandler = connectionNotReady
  const originalError = console.error
  console.error = () => {}
  try {
    await assert.doesNotReject(store.fetchSeeds('1'))
    await assert.doesNotReject(store.fetchLands('1'))
  }
  finally {
    console.error = originalError
  }
  assert.equal(store.loading, false)
})

test('连接就绪后种子和农田数据恢复正常写入', async () => {
  const store = freshStore()
  getHandler = async (url) => {
    if (url === '/api/seeds')
      return { data: { ok: true, data: [{ seedId: 1001, name: '白萝卜种子' }] } }
    return {
      data: {
        ok: true,
        data: {
          lands: [{ id: 1, status: 'empty' }],
          summary: { total: 1 },
          weather: { name: '晴' },
          socialEvents: [{ eventId: 9, cleanable: true }],
        },
      },
    }
  }
  await store.fetchSeeds('1')
  await store.fetchLands('1')
  assert.equal(store.seeds[0].seedId, 1001)
  assert.equal(store.lands[0].id, 1)
  assert.equal(store.socialEvents[0].eventId, 9)
})
