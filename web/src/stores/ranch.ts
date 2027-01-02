import type { QuoteResult, RanchAction, RanchState, RanchView } from '@/utils/ranch'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'
import {
  buildRanchBody,
  buildRanchDirectBody,
  buildRanchExecuteBody,
  describeOperateResult,
  describeQuote,
  mapRanchState,
  RANCH_ENDPOINT,
  RANCH_OPTIONS_ENDPOINT,
} from '@/utils/ranch'

export interface RanchActionResult {
  ok: boolean
  status?: 'confirmed' | 'skipped' | 'unknown'
  data?: any
  error?: string
  message?: string
  errorCode?: string
  /** 报价已被后端标为无需执行，属正常分支，不算失败。 */
  skipped?: boolean
}

export interface RanchQuoteHandle {
  action: RanchAction
  input: Record<string, any>
  quote: QuoteResult
  summary: string
  skipped: boolean
}

/**
 * 牧场状态与操作 store。
 * 一次请求同时拿到基础快照和当前视图段落，视图切换即重新拉取；
 * 写操作统一走 quote → execute 两阶段，execute 复用 quote 时的那份入参，
 * 避免前端重新拼出与 signature 不一致的 body（后端会直接 RANCH_OFFER_CHANGED）。
 */
export const useRanchStore = defineStore('ranch', () => {
  const state = ref<RanchState | null>(null)
  const activeView = ref<RanchView>('animals')
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref('')
  const errorCode = ref('')
  const refreshRequired = ref(false)
  /** 弹窗期间的报价与执行状态，分开记录以免用户看到旧报价却按新状态提交。 */
  const quoting = ref(false)
  const acting = ref(false)
  const quoteHandle = ref<RanchQuoteHandle | null>(null)
  const animalOptions = ref<Array<{ value: number, label: string, kind: string, shine?: boolean }>>([])
  /** 动物选项的加载态：设置页要区分「还没拉到」与「确实为空」，否则会误显示成没有可选动物。 */
  const animalOptionsLoading = ref(false)
  const animalOptionsError = ref('')
  /** 当前视图段落需要的查询参数（商店 id、好友 gid），写操作后按同一套参数重拉。 */
  const viewParams = ref<Record<string, any>>({})

  let fetchRequestId = 0
  let inflightFetch: { key: string, promise: Promise<RanchState | null> } | null = null

  const unlocked = computed(() => state.value?.unlocked === true)
  const facilities = computed(() => state.value?.facilities || [])
  const pendingCount = computed(() => state.value?.pending.length || 0)

  function clearRanchData() {
    fetchRequestId += 1
    state.value = null
    loaded.value = false
    loading.value = false
    quoting.value = false
    acting.value = false
    quoteHandle.value = null
    error.value = ''
    errorCode.value = ''
    refreshRequired.value = false
    viewParams.value = {}
    inflightFetch = null
    clearedFriendOps.clear()
  }

  function readError(data: any, fallback: string) {
    return {
      message: String(data?.error || data?.errorMessage || fallback),
      code: String(data?.errorCode || ''),
    }
  }

  const STALE_RANCH_OP_GUARD_MS = 3 * 60 * 1000
  const clearedFriendOps = new Map<string, { observedCount: number, clearedAt: number }>()

  function ranchGuardKey(gid: string, action: 'steal' | 'produceFriend' | 'cleanFriend') {
    return `${gid}:${action}`
  }

  function reconcileRanchState(next: RanchState | null): RanchState | null {
    if (!next || !Array.isArray(next.friends) || clearedFriendOps.size === 0)
      return next
    const now = Date.now()
    let changed = false
    const friends = next.friends.map((friend) => {
      const gid = String(friend.gid)
      let row = friend
      const stealKey = ranchGuardKey(gid, 'steal')
      const stealEntry = clearedFriendOps.get(stealKey)
      if (stealEntry) {
        const count = Number(row.stealLotCount || 0)
        if (!row.canSteal && count <= 0 || count > stealEntry.observedCount || (now - stealEntry.clearedAt) > STALE_RANCH_OP_GUARD_MS) {
          clearedFriendOps.delete(stealKey)
        }
        else {
          row = { ...row, canSteal: false, stealLotCount: 0 }
          changed = true
        }
      }
      const midKey = ranchGuardKey(gid, 'produceFriend')
      const midEntry = clearedFriendOps.get(midKey)
      if (midEntry) {
        const count = Number(row.midwifeCount || 0)
        if (!row.canMidwife && count <= 0 || count > midEntry.observedCount || (now - midEntry.clearedAt) > STALE_RANCH_OP_GUARD_MS) {
          clearedFriendOps.delete(midKey)
        }
        else {
          row = { ...row, canMidwife: false, midwifeCount: 0 }
          changed = true
        }
      }
      const helpKey = ranchGuardKey(gid, 'cleanFriend')
      const helpEntry = clearedFriendOps.get(helpKey)
      if (helpEntry) {
        const count = Number(row.helpCount || 0)
        if (!row.canHelp && count <= 0 || count > helpEntry.observedCount || (now - helpEntry.clearedAt) > STALE_RANCH_OP_GUARD_MS) {
          clearedFriendOps.delete(helpKey)
        }
        else {
          row = { ...row, canHelp: false, helpCount: 0 }
          changed = true
        }
      }
      return row
    })
    return changed ? { ...next, friends } : next
  }

  async function doFetchView(accountId: string, view: RanchView, params: Record<string, any>, silent = false) {
    const requestId = ++fetchRequestId
    if (!silent) {
      loading.value = true
      error.value = ''
      errorCode.value = ''
    }
    try {
      const { data } = await api.get(RANCH_ENDPOINT, {
        params: { view, ...params },
        headers: { 'x-account-id': accountId },
        // 后端 getRanchState 超时给到 40s，前端留出余量，避免先于后端中断还要多弹一次超时提示。
        timeout: 45000,
        skipErrorToast: true,
      } as any)
      // 慢响应回来时账号或视图已经切走，直接丢弃，避免把旧视图段落写进新视图。
      if (requestId !== fetchRequestId)
        return null
      if (data?.ok) {
        state.value = reconcileRanchState(mapRanchState(data.data))
        loaded.value = true
        activeView.value = view
        viewParams.value = params
        refreshRequired.value = false
      }
      else if (!silent) {
        const failure = readError(data, '获取牧场数据失败')
        error.value = failure.message
        errorCode.value = failure.code
      }
      return state.value
    }
    catch (err: any) {
      if (requestId === fetchRequestId && !silent) {
        const failure = readError(err?.response?.data, '获取牧场数据失败')
        const timedOut = err?.code === 'ECONNABORTED' || /timeout/i.test(String(err?.message || ''))
        error.value = err?.message === 'canceled' ? '' : (timedOut ? '请求超时，请稍后重试' : failure.message)
        errorCode.value = timedOut ? 'TIMEOUT' : failure.code
      }
      return null
    }
    finally {
      if (requestId === fetchRequestId && !silent)
        loading.value = false
    }
  }

  async function fetchView(
    accountId: string,
    view: RanchView = activeView.value,
    params: Record<string, any> = {},
    options?: { silent?: boolean },
  ) {
    if (!accountId)
      return null
    // 同一账号、同一视图的请求还在路上时复用它，避免用户连续点刷新或组件重复挂载把后端队列越堆越长。
    const key = `${accountId}|${view}|${JSON.stringify(params)}`
    if (inflightFetch?.key === key)
      return inflightFetch.promise
    const promise = doFetchView(accountId, view, params, options?.silent === true)
    inflightFetch = { key, promise }
    void promise.finally(() => {
      if (inflightFetch?.promise === promise)
        inflightFetch = null
    })
    return promise
  }

  async function switchView(accountId: string, view: RanchView, params: Record<string, any> = {}) {
    if (view === activeView.value && loaded.value && !error.value)
      return state.value
    return fetchView(accountId, view, params)
  }

  /**
   * 读取单个好友牧场详情。
   *
   * 刻意不写回 state：好友页要同时保留整份好友列表和多张已展开的卡片，
   * 若像 fetchView 那样整份覆盖，列表就会被单个好友的详情顶掉。
   * 结果由调用方按 gid 自行缓存，失败时返回原因供卡片内部重试。
   */
  async function fetchFriendRanch(accountId: string, hostGid: string): Promise<{ ok: boolean, ranch: RanchState['friendRanch'], error: string }> {
    if (!accountId || !hostGid)
      return { ok: false, ranch: null, error: '缺少账号或好友标识' }
    try {
      const { data } = await api.get(RANCH_ENDPOINT, {
        params: { view: 'friends', hostGid },
        headers: { 'x-account-id': accountId },
        skipErrorToast: true,
      } as any)
      if (!data?.ok) {
        const failure = readError(data, '读取好友牧场失败')
        return { ok: false, ranch: null, error: failure.message }
      }
      return { ok: true, ranch: mapRanchState(data.data)?.friendRanch ?? null, error: '' }
    }
    catch (err: any) {
      const failure = readError(err?.response?.data, '读取好友牧场失败')
      return { ok: false, ranch: null, error: failure.message }
    }
  }

  /** 报价：只读预览，不产生任何写操作，好友动作会真实进出好友牧场，因此按钮文案不能写成「试算免费」。 */
  async function quote(accountId: string, action: RanchAction, input: Record<string, any> = {}): Promise<RanchQuoteHandle | null> {
    if (!accountId)
      return null
    const built = buildRanchBody(action, input)
    if (!built.ok) {
      error.value = built.error
      return null
    }
    quoting.value = true
    quoteHandle.value = null
    try {
      const { data } = await api.post(`${RANCH_ENDPOINT}/${action}/quote`, built.body, {
        headers: { 'x-account-id': accountId },
      })
      if (!data?.ok) {
        const failure = readError(data, '牧场报价失败')
        error.value = failure.message
        errorCode.value = failure.code
        return null
      }
      const result = data.data as QuoteResult
      const summary = describeQuote(result)
      quoteHandle.value = { action, input: built.body, quote: result, summary: summary.summary, skipped: summary.skipped }
      return quoteHandle.value
    }
    catch (err: any) {
      const failure = readError(err?.response?.data, '牧场报价失败')
      error.value = failure.message
      errorCode.value = failure.code
      return null
    }
    finally {
      quoting.value = false
    }
  }

  function clearFriendActionState(action: RanchAction, input?: Record<string, any>) {
    const targetGid = input?.hostGid !== undefined && input?.hostGid !== null ? String(input.hostGid) : ''
    if (!targetGid || !state.value?.friends?.length)
      return
    if (action !== 'steal' && action !== 'produceFriend' && action !== 'cleanFriend')
      return
    const prevFriend = state.value.friends.find(f => String(f.gid) === targetGid)
    const observedCount = action === 'steal'
      ? Math.max(Number(prevFriend?.stealLotCount || 0), 1)
      : action === 'produceFriend'
        ? Math.max(Number(prevFriend?.midwifeCount || 0), 1)
        : Math.max(Number(prevFriend?.helpCount || 0), 1)
    clearedFriendOps.set(ranchGuardKey(targetGid, action), {
      observedCount,
      clearedAt: Date.now(),
    })
    state.value = {
      ...state.value,
      friends: state.value.friends.map((friend) => {
        if (String(friend.gid) !== targetGid)
          return friend
        if (action === 'steal')
          return { ...friend, canSteal: false, stealLotCount: 0 }
        if (action === 'produceFriend')
          return { ...friend, canMidwife: false, midwifeCount: 0 }
        if (action === 'cleanFriend')
          return { ...friend, canHelp: false, helpCount: 0 }
        return friend
      }),
    }
  }

  /** 写请求返回后的统一收尾：采用回包快照、标记是否需要重拉，两阶段与直投共用。 */
  function applyWriteResult(accountId: string, payload: any, action?: RanchAction, input?: Record<string, any>): RanchActionResult {
    const outcome = describeOperateResult(payload)
    // 后端回包里带最新基础快照时直接采用，避免操作完页面还停留在旧进度。
    const snapshot = mapRanchState(payload?.snapshot)
    if (snapshot) {
      // 基础快照不含视图段落；animals / facilities 两段本身就在快照里，但 animals 视图额外带有 career 生涯段，
      // 写操作回包的基础快照不含 career，需保留现有 career，避免在「我的牧场」操作后生涯卡片闪烁或消失。
      // 其余视图写完后必须重新拉取该段，否则限购、库存这类刚变化的信息会一直停在操作前的值。
      const mergedScene = snapshot.scene && snapshot.scene.shineWalkers === null && state.value?.scene?.shineWalkers
        ? { ...snapshot.scene, shineWalkers: state.value.scene.shineWalkers }
        : snapshot.scene
      state.value = baseOnly(activeView.value)
        ? { ...snapshot, scene: mergedScene, career: snapshot.career ?? state.value?.career ?? null }
        : { ...snapshot, scene: mergedScene, ...sectionsOf(state.value) }
      if (action)
        clearFriendActionState(action, input)
      loaded.value = true
      refreshRequired.value = payload?.refreshRequired === true
      if (!baseOnly(activeView.value))
        void fetchView(accountId, activeView.value, viewParams.value, { silent: true })
    }
    else {
      if (action)
        clearFriendActionState(action, input)
      refreshRequired.value = true
    }
    return { ok: true, status: outcome.status, message: outcome.message, data: payload }
  }

  /** 执行报价过的动作；handle 缺失或被跳过时不发起写请求。 */
  async function execute(accountId: string, handle?: RanchQuoteHandle | null): Promise<RanchActionResult> {
    const target = handle || quoteHandle.value
    if (!accountId)
      return { ok: false, error: '请先选择账号' }
    if (!target)
      return { ok: false, error: '请先获取牧场报价' }
    const built = buildRanchExecuteBody(target.action, target.input, target.quote)
    if (!built.ok)
      return { ok: false, error: built.error, skipped: built.skipped }
    acting.value = true
    try {
      const { data } = await api.post(`${RANCH_ENDPOINT}/${target.action}`, built.body, {
        headers: { 'x-account-id': accountId },
      })
      if (!data?.ok) {
        const failure = readError(data, '牧场操作失败')
        error.value = failure.message
        errorCode.value = failure.code
        clearFriendActionState(target.action, target.input)
        if (!baseOnly(activeView.value))
          void fetchView(accountId, activeView.value, viewParams.value, { silent: true })
        return { ok: false, error: failure.message, errorCode: failure.code }
      }
      quoteHandle.value = null
      return applyWriteResult(accountId, data.data, target.action, target.input)
    }
    catch (err: any) {
      const failure = readError(err?.response?.data, '牧场操作失败')
      error.value = failure.message
      errorCode.value = failure.code
      if (err?.response) {
        clearFriendActionState(target.action, target.input)
        if (!baseOnly(activeView.value))
          void fetchView(accountId, activeView.value, viewParams.value, { silent: true })
      }
      refreshRequired.value = true
      return { ok: false, error: failure.message, errorCode: failure.code }
    }
    finally {
      acting.value = false
    }
  }

  /**
   * 直投：喂养 / 催产 / 收获 / 清理不改动资源交易，跳过报价弹窗直接执行。
   * 只对这四个动作开放，其余动作仍必须走报价，避免绕开成本确认。
   */
  async function executeDirect(accountId: string, action: RanchAction, input: Record<string, any> = {}): Promise<RanchActionResult> {
    if (!accountId)
      return { ok: false, error: '请先选择账号' }
    const built = buildRanchDirectBody(action, input)
    if (!built.ok)
      return { ok: false, error: built.error }
    acting.value = true
    try {
      const { data } = await api.post(`${RANCH_ENDPOINT}/${action}`, built.body, {
        headers: { 'x-account-id': accountId },
      })
      if (!data?.ok) {
        const failure = readError(data, '牧场操作失败')
        error.value = failure.message
        errorCode.value = failure.code
        clearFriendActionState(action, input)
        if (!baseOnly(activeView.value))
          void fetchView(accountId, activeView.value, viewParams.value, { silent: true })
        return { ok: false, error: failure.message, errorCode: failure.code }
      }
      return applyWriteResult(accountId, data.data, action, input)
    }
    catch (err: any) {
      const failure = readError(err?.response?.data, '牧场操作失败')
      error.value = failure.message
      errorCode.value = failure.code
      if (err?.response) {
        clearFriendActionState(action, input)
        if (!baseOnly(activeView.value))
          void fetchView(accountId, activeView.value, viewParams.value, { silent: true })
      }
      refreshRequired.value = true
      return { ok: false, error: failure.message, errorCode: failure.code }
    }
    finally {
      acting.value = false
    }
  }

  /** 新快照没有段落信息，沿用同视图的旧段落，等刚才发出的刷新覆盖，避免面板先空一帧。 */
  function sectionsOf(previous: RanchState | null): Partial<RanchState> {
    if (!previous)
      return {}
    return {
      bag: previous.bag,
      shop: previous.shop,
      market: previous.market,
      canShop: previous.canShop,
      tasks: previous.tasks,
      book: previous.book,
      lab: previous.lab,
      decor: previous.decor,
      activities: previous.activities,
      friends: previous.friends,
      friendRanch: previous.friendRanch,
      dailyShare: previous.dailyShare,
    }
  }

  /** animals 与 facilities 两个分区的数据全在基础快照里，写完不必再拉一次。 */
  function baseOnly(view: RanchView) {
    return view === 'animals' || view === 'facilities'
  }

  /** 待核对记录是唯一不需要报价的写动作（后端没有 acknowledge/quote 路由）。 */
  async function acknowledge(accountId: string, id: string): Promise<RanchActionResult> {
    if (!accountId)
      return { ok: false, error: '请先选择账号' }
    if (!id)
      return { ok: false, error: '缺少待核对记录标识，未发起请求' }
    acting.value = true
    try {
      const { data } = await api.post(`${RANCH_ENDPOINT}/acknowledge`, { id }, {
        headers: { 'x-account-id': accountId },
      })
      if (!data?.ok) {
        const failure = readError(data, '解除牧场待核对保护失败')
        return { ok: false, error: failure.message, errorCode: failure.code }
      }
      refreshRequired.value = true
      return { ok: true, status: 'confirmed', message: '已解除该操作的资源预留', data: data.data }
    }
    catch (err: any) {
      const failure = readError(err?.response?.data, '解除牧场待核对保护失败')
      return { ok: false, error: failure.message, errorCode: failure.code }
    }
    finally {
      acting.value = false
    }
  }

  async function fetchAutomationOptions() {
    if (animalOptionsLoading.value)
      return
    animalOptionsLoading.value = true
    animalOptionsError.value = ''
    try {
      const { data } = await api.get(RANCH_OPTIONS_ENDPOINT)
      animalOptions.value = data?.ok && Array.isArray(data.data)
        ? data.data.map((row: any) => ({ value: Number(row.value), label: String(row.label || ''), kind: String(row.kind || ''), shine: row.shine === true }))
        : []
      // 接口成功但列表为空也要说明原因，避免设置页以为「就是没有动物可选」。
      if (!animalOptions.value.length)
        animalOptionsError.value = data?.ok ? '服务端未返回可养动物' : (data?.error || '动物选项读取失败')
    }
    catch (err: any) {
      // 失败时清空列表并留下可重试的错误，不把空数组冒充成成功结果。
      animalOptions.value = []
      animalOptionsError.value = err?.response?.data?.error || err?.message || '动物选项读取失败'
    }
    finally {
      animalOptionsLoading.value = false
    }
  }

  return {
    state,
    activeView,
    loading,
    loaded,
    error,
    errorCode,
    refreshRequired,
    quoting,
    acting,
    quoteHandle,
    animalOptions,
    animalOptionsLoading,
    animalOptionsError,
    viewParams,
    unlocked,
    facilities,
    pendingCount,
    clearRanchData,
    fetchView,
    switchView,
    fetchFriendRanch,
    quote,
    execute,
    executeDirect,
    clearFriendActionState,
    acknowledge,
    fetchAutomationOptions,
  }
})
