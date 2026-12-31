import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
const ts = require('typescript')
const { ref } = require('vue')

function defer() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let getHandler = async () => ({ data: { ok: true, data: { accounts: [] } } })
let postHandler = async () => ({ data: { ok: true } })
const deleteHandler = async () => ({ data: { ok: true } })
let postCalls = []
let getCalls = []

const api = {
  get: async (url) => {
    getCalls.push(url)
    return getHandler(url)
  },
  post: async (url, body) => {
    postCalls.push({ url, body })
    return postHandler(url, body)
  },
  delete: async url => deleteHandler(url),
}

function loadTsModule(relativePath, extraImports = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const module = { exports: {} }
  const imports = {
    '@/api': { __esModule: true, default: api },
    '@vueuse/core': {
      useStorage: (_key, initial) => ref(initial),
      useIntervalFn: () => ({ pause() {}, resume() {}, isActive: ref(false) }),
    },
    ...extraImports,
  }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(id => imports[id] || require(id), module, module.exports)
  return module.exports
}

const accountStoreModule = loadTsModule('../src/stores/account.ts')
const { useAccountStore } = accountStoreModule

function freshStore(initialAccounts = [
  { id: '1', name: '一号', platform: 'qq', running: false },
  { id: '2', name: '二号', platform: 'wx', running: false },
]) {
  setActivePinia(createPinia())
  postCalls = []
  getCalls = []
  const store = useAccountStore()
  store.accounts = initialAccounts.map(acc => ({ ...acc }))
  return store
}

test('并发连点拦截与多账号互不阻塞：启动中禁止同账号重入，另一账号可独立启动', async () => {
  const store = freshStore()
  const gate1 = defer()
  const gate2 = defer()
  const serverRunning = { 1: false, 2: false }

  postHandler = async (url) => {
    if (url === '/api/accounts/1/start') {
      await gate1.promise
      serverRunning[1] = true
    }
    if (url === '/api/accounts/2/start') {
      await gate2.promise
      serverRunning[2] = true
    }
    return { data: { ok: true } }
  }
  getHandler = async () => ({
    data: {
      ok: true,
      data: {
        accounts: [
          { id: '1', name: '一号', platform: 'qq', running: serverRunning[1] },
          { id: '2', name: '二号', platform: 'wx', running: serverRunning[2] },
        ],
      },
    },
  })

  const first = store.startAccount('1', { cooldownMs: 80 })
  assert.equal(store.getAccountTransitionState('1'), 'starting')
  assert.equal(store.isAccountTransitioning('1'), true)

  // 同账号重复点击 start / toggle 均必须被严格拦截
  assert.equal(await store.startAccount('1', { cooldownMs: 80 }), false)
  assert.equal(await store.toggleAccount('1', 'start', { cooldownMs: 80 }), false)
  assert.equal(postCalls.filter(c => c.url === '/api/accounts/1/start').length, 1)

  // 不同账号互不阻塞
  const secondAccount = store.startAccount('2', { cooldownMs: 80 })
  assert.equal(store.getAccountTransitionState('2'), 'starting')
  assert.equal(postCalls.filter(c => c.url === '/api/accounts/2/start').length, 1)

  gate1.resolve()
  gate2.resolve()
  assert.equal(await first, true)
  assert.equal(await secondAccount, true)
  assert.equal(store.getAccountTransitionState('1'), null)
  assert.equal(store.getAccountTransitionState('2'), null)
  assert.equal(store.accounts.find(a => a.id === '1')?.running, true)
  assert.equal(store.accounts.find(a => a.id === '2')?.running, true)
})

test('冷却期防误关：启动刚完成后连点不会立刻触发 stop，冷却结束后恢复可操作', async () => {
  const store = freshStore()
  let serverRunning = false

  postHandler = async (url) => {
    if (url.endsWith('/start'))
      serverRunning = true
    if (url.endsWith('/stop'))
      serverRunning = false
    return { data: { ok: true } }
  }
  getHandler = async () => ({
    data: {
      ok: true,
      data: { accounts: [{ id: '1', name: '一号', platform: 'qq', running: serverRunning }] },
    },
  })

  assert.equal(await store.startAccount('1', { cooldownMs: 60 }), true)
  assert.equal(store.accounts[0].running, true)
  assert.equal(store.isAccountInCooldown('1'), true)

  // 刚启动完成的第二下点击（即使 running 已翻转为 true）必须被冷却拦截
  assert.equal(await store.toggleAccount('1'), false)
  assert.equal(await store.stopAccount('1'), false)
  assert.equal(postCalls.filter(c => c.url === '/api/accounts/1/stop').length, 0)

  // 等待冷却结束
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.equal(store.isAccountInCooldown('1'), false)

  assert.equal(await store.toggleAccount('1', 'stop', { cooldownMs: 40 }), true)
  assert.equal(postCalls.filter(c => c.url === '/api/accounts/1/stop').length, 1)
  assert.equal(store.accounts[0].running, false)
})

test('期望动作与当前状态不一致时忽略操作，避免旧 UI 快照误触反向启停', async () => {
  const store = freshStore([{ id: '1', name: '一号', platform: 'qq', running: true }])
  postHandler = async () => ({ data: { ok: true } })
  getHandler = async () => ({
    data: { ok: true, data: { accounts: [{ id: '1', name: '一号', platform: 'qq', running: true }] } },
  })

  assert.equal(await store.toggleAccount('1', 'start'), false)
  assert.equal(postCalls.length, 0)
})

test('3 秒轮询竞态：启停前发出的旧 fetchAccounts 迟到返回不得覆盖新状态', async () => {
  const store = freshStore([{ id: '1', name: '一号', platform: 'qq', running: false }])
  const stalePollGate = defer()
  let getCount = 0

  getHandler = async () => {
    getCount++
    if (getCount === 1) {
      // 模拟启停前发出的旧轮询响应，直到启动完成后才迟到返回 running: false
      await stalePollGate.promise
      return { data: { ok: true, data: { accounts: [{ id: '1', name: '一号', platform: 'qq', running: false }] } } }
    }
    return { data: { ok: true, data: { accounts: [{ id: '1', name: '一号', platform: 'qq', running: true }] } } }
  }
  postHandler = async () => ({ data: { ok: true } })

  const stalePoll = store.fetchAccounts()
  assert.equal(await store.startAccount('1', { cooldownMs: 30 }), true)
  assert.equal(store.accounts[0].running, true)

  // 释放旧轮询，不应把 running 覆盖回 false
  stalePollGate.resolve()
  await stalePoll
  assert.equal(store.accounts[0].running, true)
})

test('接口失败时及时清理过渡态、不进入冷却，并抛出错误以便提示重试', async () => {
  const store = freshStore([{ id: '1', name: '一号', platform: 'wx', running: false }])
  postHandler = async () => {
    throw new Error('微信换码失败')
  }

  await assert.rejects(() => store.startAccount('1', { cooldownMs: 1000 }), /微信换码失败/)
  assert.equal(store.getAccountTransitionState('1'), null)
  assert.equal(store.isAccountInCooldown('1'), false)
  assert.equal(store.accounts[0].running, false)
})

test('useAccountSettings：启动中账号不计入 stoppedAccountsCount，失败时弹窗提示', async () => {
  setActivePinia(createPinia())
  postCalls = []
  const alerts = []
  const store = useAccountStore()
  store.accounts = [
    { id: '1', name: '启动中账号', platform: 'wx', running: false },
    { id: '2', name: '真已停止账号', platform: 'qq', running: false },
  ]

  const settingsModule = loadTsModule('../src/composables/settings/useAccountSettings.ts', {
    'vue-router': { useRouter: () => ({ push() {} }) },
    '@/stores/account': accountStoreModule,
    '@/stores/user': {
      useUserStore: () => ({ isAdmin: true, isExpired: false, accountLimit: -1 }),
    },
  })

  const settings = settingsModule.useAccountSettings((message, type) => {
    alerts.push({ message, type })
  })

  assert.equal(settings.stoppedAccountsCount.value, 2)

  // 启动 1 号账号期间，stoppedAccountsCount 应排除正在 starting 的 1 号
  const gate = defer()
  postHandler = async () => {
    await gate.promise
    throw new Error('换码失败，请重新扫码')
  }

  const toggling = settings.toggleAccount(store.accounts[0], 'start')
  assert.equal(store.getAccountTransitionState('1'), 'starting')
  assert.equal(settings.stoppedAccountsCount.value, 1)

  gate.resolve()
  await toggling
  assert.equal(store.getAccountTransitionState('1'), null)
  assert.equal(settings.stoppedAccountsCount.value, 2)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].type, 'danger')
  assert.match(alerts[0].message, /换码失败/)
})

test('账号启停链路源码契约：AccountSettingsTab 与 Settings 正确接线过渡态、防冒泡与样式', () => {
  const checkedFiles = [
    'web/src/stores/account.ts',
    'web/src/composables/settings/useAccountSettings.ts',
    'web/src/components/settings/AccountSettingsTab.vue',
    'web/src/views/Settings.vue',
  ]
  assert.equal(checkedFiles.length, 4)

  const vueSource = readFileSync(new URL('../src/components/settings/AccountSettingsTab.vue', import.meta.url), 'utf8')
  assert.match(vueSource, /@click\.stop="emit\('toggle'/)
  assert.match(vueSource, /@click\.stop="emit\('delete'/)
  assert.match(vueSource, /启动中/)
  assert.match(vueSource, /停止中/)
  assert.match(vueSource, /whitespace-nowrap/)
  assert.match(vueSource, /min-w-\[5\.75rem\]/)
  assert.match(vueSource, /sm:w-24/)
  assert.match(vueSource, /:aria-busy=/)

  const settingsSource = readFileSync(new URL('../src/views/Settings.vue', import.meta.url), 'utf8')
  assert.match(settingsSource, /:account-transition-states="accountTransitionStates"/)
  assert.match(settingsSource, /:account-cooldown-until="accountCooldownUntil"/)
})
