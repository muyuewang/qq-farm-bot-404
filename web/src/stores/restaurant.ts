import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'

function getApiErrorMessage(cause: any, fallback: string): string {
  const data = cause?.response?.data
  return String(data?.errorMessage || data?.error || cause?.message || fallback)
}

export type RestaurantSection = 'overview' | 'opening' | 'battlePass' | 'activity' | 'personal' | 'recipes' | 'warehouse' | 'work' | 'friends' | 'mall' | 'decor' | 'myTasks' | 'settings'

export interface RestaurantOperationResult {
  status: 'confirmed' | 'skipped'
  snapshot?: any
  notice?: string
  refreshRequired?: boolean
  sceneRestored?: boolean
  completed?: number
  costs?: Array<{ itemId: number, name: string, amount: number, amountText?: string, icon?: string }>
  rewards?: Array<{ itemId: number, name: string, amount: number, amountText?: string, icon?: string }>
  visit?: any
  layoutPreview?: any
  previewResign?: any
  trustCheck?: any
}

export const useRestaurantStore = defineStore('restaurant', () => {
  const state = ref<any>(null)
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')
  const receivedAt = ref(0)
  const visit = ref<any>(null)
  const layoutPreview = ref<any>(null)
  let owner = ''
  let generation = 0
  let lastView: RestaurantSection = 'overview'

  function current(id: string, version: number) {
    return id === owner && version === generation
      && String(localStorage.getItem('current_account_id') || '') === id
  }

  function reset(accountId = '') {
    generation++
    owner = accountId
    lastView = 'overview'
    state.value = null
    loading.value = false
    busy.value = false
    error.value = ''
    notice.value = ''
    visit.value = null
    layoutPreview.value = null
  }

  async function load(accountId: string, view: RestaurantSection = 'overview') {
    if (!accountId)
      return
    if (owner !== accountId)
      reset(accountId)
    const version = ++generation
    lastView = view
    loading.value = true
    error.value = ''
    try {
      const response = await api.get('/api/restaurant', {
        params: { view },
        headers: { 'x-account-id': accountId },
        timeout: 45000,
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(response.data?.error || '餐厅数据读取失败')
      if (current(accountId, version)) {
        state.value = response.data.data
        receivedAt.value = Date.now()
        notice.value = ''
        if (view !== 'friends')
          visit.value = null
      }
    }
    catch (cause) {
      if (current(accountId, version))
        error.value = getApiErrorMessage(cause, '餐厅数据读取失败')
    }
    finally {
      if (current(accountId, version))
        loading.value = false
    }
  }

  async function reload(accountId: string) {
    await load(accountId, lastView)
  }

  async function operate(accountId: string, action: string, input: Record<string, unknown> = {}): Promise<RestaurantOperationResult | null> {
    if (!accountId || busy.value || loading.value || owner !== accountId)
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
      if (result.snapshot)
        state.value = result.snapshot
      if (result.visit)
        visit.value = result.visit
      if (result.layoutPreview)
        layoutPreview.value = result.layoutPreview
      if (action === 'saveLayout')
        layoutPreview.value = null
      notice.value = result.notice || '操作完成'
      receivedAt.value = Date.now()
      return result
    }
    catch (cause) {
      if (current(accountId, version))
        error.value = getApiErrorMessage(cause, '餐厅操作未完成，请刷新核对')
      return null
    }
    finally {
      if (current(accountId, version))
        busy.value = false
    }
  }

  function clearVisit() {
    visit.value = null
  }

  function clearLayoutPreview() {
    layoutPreview.value = null
  }

  return { state, loading, busy, error, notice, receivedAt, visit, layoutPreview, load, reload, operate, reset, clearVisit, clearLayoutPreview }
})