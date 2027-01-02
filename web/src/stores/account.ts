import { useStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'

export type AccountTransitionState = 'starting' | 'stopping'
export type AccountToggleAction = 'start' | 'stop'

/** 启停完成后的防误触冷却窗口，避免连点两下在状态翻转瞬间触发反向操作。 */
export const ACCOUNT_TOGGLE_COOLDOWN_MS = 1200

export interface Account {
  id: string
  name: string
  nick?: string
  uin?: number
  qq?: string | number
  wxid?: string
  gid?: string | number
  openId?: string
  avatar?: string
  avatarUrl?: string
  username?: string
  platform?: string
  running?: boolean
  altBindMainAccountId?: string
  altWaitStealEnabled?: boolean
  // Add other fields as discovered
}

export interface AccountLog {
  time: string
  action: string
  msg: string
  reason?: string
}

export function getPlatformLabel(p?: string) {
  if (p === 'qq')
    return 'QQ'
  if (p === 'wx')
    return '微信'
  return ''
}

export function getPlatformClass(p?: string) {
  if (p === 'qq')
    return 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400'
  if (p === 'wx')
    return 'bg-green-100 text-green-600 dark:bg-green-900/30 dark:text-green-400'
  return ''
}

export const useAccountStore = defineStore('account', () => {
  const accounts = ref<Account[]>([])
  const currentAccountId = useStorage('current_account_id', '')
  const loading = ref(false)
  const logs = ref<AccountLog[]>([])
  const transitionStates = ref<Record<string, AccountTransitionState>>({})
  const cooldownUntil = ref<Record<string, number>>({})

  const cooldownTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const mutationSeqByAccount = new Map<string, number>()
  let requestSeq = 0
  let latestAppliedFetchSeq = 0

  function normalizeId(id: string | number | null | undefined): string {
    return String(id ?? '').trim()
  }

  function getAccountTransitionState(id: string | number | null | undefined): AccountTransitionState | null {
    const key = normalizeId(id)
    if (!key)
      return null
    return transitionStates.value[key] || null
  }

  function isAccountTransitioning(id: string | number | null | undefined): boolean {
    return getAccountTransitionState(id) !== null
  }

  function isAccountInCooldown(id: string | number | null | undefined, now = Date.now()): boolean {
    const key = normalizeId(id)
    if (!key)
      return false
    const until = cooldownUntil.value[key]
    if (!until)
      return false
    if (now >= until) {
      clearCooldown(key)
      return false
    }
    return true
  }

  function setTransitionState(id: string, state: AccountTransitionState | null) {
    const next = { ...transitionStates.value }
    if (state) {
      next[id] = state
    }
    else {
      delete next[id]
    }
    transitionStates.value = next
  }

  function clearCooldown(id: string) {
    const timer = cooldownTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      cooldownTimers.delete(id)
    }
    if (cooldownUntil.value[id] !== undefined) {
      const next = { ...cooldownUntil.value }
      delete next[id]
      cooldownUntil.value = next
    }
  }

  function startCooldown(id: string, durationMs = ACCOUNT_TOGGLE_COOLDOWN_MS) {
    clearCooldown(id)
    if (durationMs <= 0)
      return
    const until = Date.now() + durationMs
    cooldownUntil.value = { ...cooldownUntil.value, [id]: until }
    const timer = setTimeout(() => {
      cooldownTimers.delete(id)
      if (cooldownUntil.value[id] === until) {
        const next = { ...cooldownUntil.value }
        delete next[id]
        cooldownUntil.value = next
      }
    }, durationMs)
    if (typeof (timer as any)?.unref === 'function') {
      (timer as any).unref()
    }
    cooldownTimers.set(id, timer)
  }

  function setLocalAccountRunning(id: string, running: boolean) {
    accounts.value = accounts.value.map(acc =>
      String(acc.id) === id ? { ...acc, running } : acc,
    )
  }

  function applyAccounts(nextAccounts: Account[]) {
    accounts.value = nextAccounts

    if (accounts.value.length === 0) {
      currentAccountId.value = ''
      return
    }

    const found = accounts.value.find(a => String(a.id) === currentAccountId.value)
    if (!found && accounts.value[0]) {
      currentAccountId.value = String(accounts.value[0].id)
    }
  }

  const currentAccount = computed(() =>
    accounts.value.find(a => String(a.id) === currentAccountId.value),
  )

  async function fetchAccounts(options?: { bypassTransitionAccountId?: string }) {
    const seq = ++requestSeq
    const bypassId = normalizeId(options?.bypassTransitionAccountId)
    loading.value = true
    try {
      // api interceptor adds x-admin-token
      const res = await api.get('/api/accounts')
      if (seq < latestAppliedFetchSeq)
        return
      if (res.data.ok && res.data.data && res.data.data.accounts) {
        latestAppliedFetchSeq = seq
        const rawList: Account[] = Array.isArray(res.data.data.accounts) ? res.data.data.accounts : []
        const previousById = new Map(accounts.value.map(acc => [String(acc.id), acc]))
        const mergedList = rawList.map((acc) => {
          const key = String(acc.id)
          const prev = previousById.get(key)
          if (!prev)
            return acc
          const isStaleForAccount = seq < (mutationSeqByAccount.get(key) || 0)
          const isInFlightTransition = key !== bypassId && Boolean(transitionStates.value[key])
          if (isStaleForAccount || isInFlightTransition) {
            return { ...acc, running: prev.running }
          }
          return acc
        })
        applyAccounts(mergedList)
      }
      else {
        console.warn('[account] fetchAccounts returned unexpected payload, keeping previous account state')
      }
    }
    catch (e) {
      console.error('获取账号失败', e)
      // Keep the last usable account selection to avoid blanking the app on transient failures.
    }
    finally {
      loading.value = false
    }
  }

  function selectAccount(id: string) {
    currentAccountId.value = id
  }

  function setCurrentAccount(acc: Account) {
    selectAccount(acc.id)
  }

  async function runAccountToggle(
    id: string | number,
    action: AccountToggleAction,
    options?: { cooldownMs?: number },
  ): Promise<boolean> {
    const key = normalizeId(id)
    if (!key)
      return false
    if (isAccountTransitioning(key) || isAccountInCooldown(key))
      return false

    const transition: AccountTransitionState = action === 'start' ? 'starting' : 'stopping'
    setTransitionState(key, transition)
    mutationSeqByAccount.set(key, ++requestSeq)

    try {
      await api.post(`/api/accounts/${key}/${action}`)
      setLocalAccountRunning(key, action === 'start')
      mutationSeqByAccount.set(key, ++requestSeq)
      await fetchAccounts({ bypassTransitionAccountId: key })
      startCooldown(key, options?.cooldownMs ?? ACCOUNT_TOGGLE_COOLDOWN_MS)
      return true
    }
    catch (e) {
      clearCooldown(key)
      throw e
    }
    finally {
      setTransitionState(key, null)
    }
  }

  async function startAccount(id: string, options?: { cooldownMs?: number }) {
    return runAccountToggle(id, 'start', options)
  }

  async function stopAccount(id: string, options?: { cooldownMs?: number }) {
    return runAccountToggle(id, 'stop', options)
  }

  async function toggleAccount(
    id: string,
    expectedAction?: AccountToggleAction,
    options?: { cooldownMs?: number },
  ): Promise<boolean> {
    const key = normalizeId(id)
    if (!key)
      return false
    if (isAccountTransitioning(key) || isAccountInCooldown(key))
      return false

    const target = accounts.value.find(acc => String(acc.id) === key)
    if (expectedAction) {
      if (target) {
        if (expectedAction === 'start' && target.running)
          return false
        if (expectedAction === 'stop' && !target.running)
          return false
      }
      return runAccountToggle(key, expectedAction, options)
    }

    const derivedAction: AccountToggleAction = target?.running ? 'stop' : 'start'
    return runAccountToggle(key, derivedAction, options)
  }

  async function deleteAccount(id: string) {
    const key = normalizeId(id)
    await api.delete(`/api/accounts/${key}`)
    clearCooldown(key)
    setTransitionState(key, null)
    if (currentAccountId.value === key) {
      currentAccountId.value = ''
    }
    await fetchAccounts()
  }

  async function fetchLogs() {
    try {
      const res = await api.get('/api/account-logs?limit=100')
      if (Array.isArray(res.data)) {
        logs.value = res.data
      }
    }
    catch (e) {
      console.error('获取账号日志失败', e)
    }
  }

  async function addAccount(payload: any) {
    try {
      const response = await api.post('/api/accounts', payload)
      await fetchAccounts()
      return response.data
    }
    catch (e) {
      console.error('添加账号失败', e)
      throw e
    }
  }

  async function updateAccount(id: string, payload: any) {
    try {
      // core uses POST /api/accounts for both add and update (if id is present)
      await api.post('/api/accounts', { ...payload, id })
      await fetchAccounts()
    }
    catch (e) {
      console.error('更新账号失败', e)
      throw e
    }
  }

  return {
    accounts,
    currentAccountId,
    currentAccount,
    loading,
    logs,
    transitionStates,
    cooldownUntil,
    getAccountTransitionState,
    isAccountTransitioning,
    isAccountInCooldown,
    fetchAccounts,
    selectAccount,
    startAccount,
    stopAccount,
    toggleAccount,
    deleteAccount,
    fetchLogs,
    addAccount,
    updateAccount,
    setCurrentAccount,
  }
})
