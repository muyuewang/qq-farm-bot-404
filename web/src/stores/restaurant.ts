import type { TrustCheckView } from '@/utils/restaurant-trust-check'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

function getApiErrorMessage(cause: any, fallback: string): string {
  const data = cause?.response?.data
  return String(data?.errorMessage || data?.error || cause?.message || fallback)
}

export type RestaurantSection = 'overview' | 'opening' | 'battlePass' | 'activity' | 'personal' | 'recipes' | 'warehouse' | 'work' | 'friends' | 'mall' | 'decor' | 'myTasks'
/** 侧栏入口对应的餐厅大分区；个人、活动下再用页内页签细分到 RestaurantSection。 */
export type RestaurantPage = 'overview' | 'personal' | 'friends' | 'activity' | 'mall' | 'recipes'

export interface RestaurantOfflineSettlement {
  offlineSeconds: number
  startedAtMs: number
  mainSoldCount: number
  sideSoldCount: number
  coin: number
  exp: number
  settledAtMs: number
}

export interface RestaurantState {
  exists?: boolean
  recipesLoaded?: boolean
  employLoaded?: boolean
  offlineSettlement?: Omit<RestaurantOfflineSettlement, 'settledAtMs'> | null
  lastOfflineSettlement?: RestaurantOfflineSettlement | null
  [key: string]: any
}

/**
 * 窄视图（如 personal / friends）不会拉取全量菜谱或雇佣上限。
 * 同一账号内切换视图时，保留已同步过的 recipes 与 employ.capacity/slots，避免概览 KPI 在刷新间隙闪现假数据。
 */
export function mergeRestaurantSnapshot(prev: RestaurantState | null, next: RestaurantState, view: RestaurantSection): RestaurantState {
  if (!prev || !next || next.exists === false || prev.exists === false)
    return next

  const merged: RestaurantState = { ...next }

  const nextHasRecipes = next.recipesLoaded === true
    || (next.recipesLoaded !== false && (view === 'overview' || view === 'recipes' || (Array.isArray(next.recipes) && next.recipes.length > 0)))
  const prevHasRecipes = prev.recipesLoaded === true || (Array.isArray(prev.recipes) && prev.recipes.length > 0)
  if (!nextHasRecipes && prevHasRecipes) {
    merged.recipes = prev.recipes
    merged.recipesLoaded = true
  }

  const nextCapacity = Number(next.employ?.capacity || 0)
  const prevCapacity = Number(prev.employ?.capacity || 0)
  const nextHasEmploy = next.employLoaded === true
    || (next.employLoaded !== false && (view === 'overview' || view === 'work' || view === 'friends' || nextCapacity > 0))
  const prevHasEmploy = prev.employLoaded === true || prevCapacity > 0
  if (!nextHasEmploy && prevHasEmploy && prev.employ) {
    merged.employ = {
      ...prev.employ,
      ...(next.employ || {}),
      capacity: prev.employ.capacity,
      slots: Array.isArray(prev.employ.slots) && prev.employ.slots.length > 0 ? prev.employ.slots : (next.employ?.slots || []),
    }
    merged.employLoaded = true
  }

  if (!next.staffAutoStatus && prev.staffAutoStatus)
    merged.staffAutoStatus = prev.staffAutoStatus
  if (!Array.isArray(next.staffCountdownWatches) && Array.isArray(prev.staffCountdownWatches))
    merged.staffCountdownWatches = prev.staffCountdownWatches

  return merged
}

export interface RestaurantOperationResult {
  status: 'confirmed' | 'skipped'
  snapshot?: RestaurantState | null
  notice?: string
  refreshRequired?: boolean
  sceneRestored?: boolean
  completed?: number
  costs?: Array<{ itemId: number, name: string, amount: number, amountText?: string, icon?: string }>
  rewards?: Array<{ itemId: number, name: string, amount: number, amountText?: string, icon?: string }>
  visit?: any
  layoutPreview?: any
  autoDecorPlan?: any
  previewResign?: any
  previewDismissStaff?: any
  trustCheck?: TrustCheckView | null
}

export const useRestaurantStore = defineStore('restaurant', () => {
  const accounts = useAccountStore()
  const state = ref<RestaurantState | null>(null)
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')
  const receivedAt = ref(0)
  const serverOffsetMs = ref(0)
  const visit = ref<any>(null)
  const layoutPreview = ref<any>(null)
  let owner = ''
  let generation = 0
  let lastView: RestaurantSection = 'overview'
  let loadedView: RestaurantSection | '' = ''

  function syncServerClock(snapshot: RestaurantState | null | undefined) {
    const srv = Number(snapshot?.serverNowMs || 0)
    if (Number.isFinite(srv) && srv > 0)
      serverOffsetMs.value = srv - Date.now()
  }

  function ownsRequest(id: string, version: number) {
    return id === owner && version === generation
  }

  function current(id: string, version: number) {
    return ownsRequest(id, version) && String(accounts.currentAccountId || '') === id
  }

  function reset(accountId = '') {
    generation++
    owner = accountId
    lastView = 'overview'
    loadedView = ''
    state.value = null
    receivedAt.value = 0
    serverOffsetMs.value = 0
    loading.value = false
    busy.value = false
    error.value = ''
    notice.value = ''
    visit.value = null
    layoutPreview.value = null
  }

  async function load(accountId: string, view: RestaurantSection = 'overview', options?: { silent?: boolean }) {
    if (!accountId || String(accounts.currentAccountId || '') !== accountId)
      return
    if (owner !== accountId)
      reset(accountId)
    const silent = options?.silent === true
    if (busy.value || (loading.value && lastView === view))
      return
    const version = ++generation
    lastView = view
    if (!silent) {
      loading.value = true
      error.value = ''
    }
    try {
      const response = await api.get('/api/restaurant', {
        params: { view },
        headers: { 'x-account-id': accountId },
        // 等待 Worker 的 45 秒超时响应，保留代理和网络传输余量。
        timeout: 50000,
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok || !response.data.data)
        throw new Error(response.data?.error || '餐厅数据读取失败')
      if (current(accountId, version)) {
        syncServerClock(response.data.data)
        state.value = mergeRestaurantSnapshot(state.value, response.data.data, view)
        receivedAt.value = Date.now()
        loadedView = view
        if (!silent) {
          notice.value = ''
          if (view !== 'friends')
            visit.value = null
        }
      }
    }
    catch (cause: any) {
      if (current(accountId, version) && !silent)
        error.value = cause?.code === 'ECONNABORTED' ? '餐厅数据读取超时，请稍后重试' : getApiErrorMessage(cause, '餐厅数据读取失败')
    }
    finally {
      if (ownsRequest(accountId, version) && !silent)
        loading.value = false
    }
  }

  async function reload(accountId: string) {
    await load(accountId, lastView)
  }

  async function operate(accountId: string, action: string, input: Record<string, unknown> = {}): Promise<RestaurantOperationResult | null> {
    if (!accountId || busy.value || loading.value || !current(accountId, generation))
      return null
    const version = generation
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      const response = await api.post(`/api/restaurant/${action}`, { ...input, view: lastView }, {
        headers: { 'x-account-id': accountId },
        timeout: 45000,
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(response.data?.error || '餐厅操作未完成')
      if (!current(accountId, version))
        return null
      const result: RestaurantOperationResult = response.data.data
      if (result.snapshot) {
        syncServerClock(result.snapshot)
        state.value = mergeRestaurantSnapshot(state.value, result.snapshot, lastView)
      }
      if (result.visit)
        visit.value = result.visit
      if (result.layoutPreview)
        layoutPreview.value = result.layoutPreview
      if (action === 'saveLayout')
        layoutPreview.value = null
      // 进店核对时，用服务端真实返回的垃圾与可偷师菜谱状态无感同步好友行按钮，避免陈旧事件按钮一直亮着。
      const targetGid = input?.gid !== undefined && input?.gid !== null ? String(input.gid) : ''
      if (action === 'visitFriend' && result.visit && targetGid && Array.isArray(state.value?.friends)) {
        const trashesCount = Array.isArray(result.visit.social?.trashes) ? result.visit.social.trashes.length : 0
        const liveCanClean = !result.visit.hostType && result.visit.social?.canCleanTrash === true && trashesCount > 0
        const liveCanStudy = Array.isArray(result.visit.studyCandidates) && result.visit.studyCandidates.length > 0
        state.value = {
          ...state.value,
          friends: state.value.friends.map((friend: any) =>
            String(friend?.gid ?? '') === targetGid
              ? { ...friend, canCleanTrash: liveCanClean, trashCount: trashesCount, canStudy: liveCanStudy }
              : friend,
          ),
        }
      }
      // 好友打扫或派遣偷师完成后，立即无感清掉本地对应的可操作事件，避免等待下次刷新前按钮仍可点。
      if (action === 'cleanTrash' && targetGid && (result.status === 'confirmed' || result.status === 'skipped')) {
        if (Array.isArray(state.value?.friends)) {
          state.value = {
            ...state.value,
            friends: state.value.friends.map((friend: any) =>
              String(friend?.gid ?? '') === targetGid
                ? { ...friend, canCleanTrash: false, trashCount: 0 }
                : friend,
            ),
          }
        }
        if (visit.value && String(visit.value.gid ?? '') === targetGid) {
          visit.value = {
            ...visit.value,
            social: { ...(visit.value.social || {}), canCleanTrash: false, trashes: [] },
          }
        }
      }
      if (action === 'dispatchStudy' && targetGid && result.status === 'confirmed') {
        if (Array.isArray(state.value?.friends)) {
          state.value = {
            ...state.value,
            friends: state.value.friends.map((friend: any) =>
              String(friend?.gid ?? '') === targetGid
                ? { ...friend, canStudy: false }
                : friend,
            ),
          }
        }
        if (state.value) {
          const existing = Array.isArray(state.value.studyDispatches) ? state.value.studyDispatches : []
          if (!existing.some((d: any) => Number(d?.status) === 1 || Number(d?.status) === 2)) {
            state.value = {
              ...state.value,
              studyDispatches: [...existing, { dispatchId: `pending-${Date.now()}`, hostGid: targetGid, recipeId: Number(input?.recipeId || 0), status: 1 }],
            }
          }
        }
        if (visit.value && String(visit.value.gid ?? '') === targetGid && Array.isArray(visit.value.studyCandidates)) {
          visit.value = {
            ...visit.value,
            studyCandidates: visit.value.studyCandidates.filter((c: any) => Number(c?.recipeId) !== Number(input?.recipeId)),
          }
        }
      }
      notice.value = result.notice || '操作完成'
      receivedAt.value = Date.now()
      return result
    }
    catch (cause: any) {
      if (current(accountId, version)) {
        const message = getApiErrorMessage(cause, '餐厅操作未完成，请刷新核对')
        error.value = message
        const targetGid = input?.gid !== undefined && input?.gid !== null ? String(input.gid) : ''
        const isNetworkError = cause?.code === 'ECONNABORTED' || /timeout|network|未连接|已断开|未登录/i.test(message)
        // 事件已消失导致的业务拒绝（如已无垃圾、满位、刚偷过或正在偷师）时，立即无感重置对应按钮。
        if (!isNetworkError && targetGid && Array.isArray(state.value?.friends)) {
          if (action === 'cleanTrash') {
            state.value = {
              ...state.value,
              friends: state.value.friends.map((friend: any) =>
                String(friend?.gid ?? '') === targetGid ? { ...friend, canCleanTrash: false, trashCount: 0 } : friend,
              ),
            }
            if (visit.value && String(visit.value.gid ?? '') === targetGid) {
              visit.value = {
                ...visit.value,
                social: { ...(visit.value.social || {}), canCleanTrash: false, trashes: [] },
              }
            }
          }
          else if (action === 'dispatchStudy') {
            state.value = {
              ...state.value,
              friends: state.value.friends.map((friend: any) =>
                String(friend?.gid ?? '') === targetGid ? { ...friend, canStudy: false } : friend,
              ),
            }
            if (/1054105|正在其他好友家偷师/.test(message) && state.value) {
              const existing = Array.isArray(state.value.studyDispatches) ? state.value.studyDispatches : []
              if (!existing.some((d: any) => Number(d?.status) === 1 || Number(d?.status) === 2)) {
                state.value = {
                  ...state.value,
                  studyDispatches: [...existing, { dispatchId: `active-${Date.now()}`, hostGid: targetGid, recipeId: Number(input?.recipeId || 0), status: 1 }],
                }
              }
            }
          }
        }
      }
      return null
    }
    finally {
      if (ownsRequest(accountId, version))
        busy.value = false
    }
  }

  function clearVisit() {
    visit.value = null
  }

  function clearLayoutPreview() {
    layoutPreview.value = null
  }

  function hasFreshState(accountId: string, view: RestaurantSection = 'overview', ttlMs = 30000): boolean {
    if (!accountId || owner !== accountId || !state.value || receivedAt.value <= 0)
      return false
    if (Date.now() - receivedAt.value >= ttlMs)
      return false
    return loadedView === view
  }

  return { state, loading, busy, error, notice, receivedAt, serverOffsetMs, visit, layoutPreview, load, reload, operate, reset, clearVisit, clearLayoutPreview, hasFreshState }
})
