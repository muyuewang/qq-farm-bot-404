import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

export interface Land {
  id: number
  plantName?: string
  phaseName?: string
  phase?: number
  imagePhase?: number
  seedImage?: string
  plantImage?: string
  status: string
  matureInSec: number
  phaseStartTime?: number
  phaseEndTime?: number
  needWater?: boolean
  needWeed?: boolean
  needBug?: boolean
  /** 列表视图用到的展示字段，均由 /api/lands 下发。 */
  currentSeason?: number
  totalSeason?: number
  plantSize?: number
  /** 2x2 作物在协议里占 4 个地块条目，从地块会带 occupiedByMaster=true。 */
  occupiedByMaster?: boolean
  masterLandId?: number
  [key: string]: any
}

export const useFarmStore = defineStore('farm', () => {
  const lands = ref<Land[]>([])
  const seeds = ref<any[]>([])
  const summary = ref<any>({})
  const weather = ref<any>(null)
  /** 农场里已放置的农场级互动道具（烟花 / 小兔子 / 大葱 / 青蛙），由 /api/lands 下发。 */
  const socialEvents = ref<any[]>([])
  const loading = ref(false)
  const dogSkillGiftPendingCount = ref(0)
  const dogSkillGiftLoading = ref(false)
  const dogSkillGiftError = ref('')
  const pendingLandsFetches = new Map<string, Promise<void>>()
  const pendingDogSkillFetches = new Map<string, Promise<void>>()

  function clearFarmData() {
    lands.value = []
    seeds.value = []
    summary.value = {}
    weather.value = null
    socialEvents.value = []
    dogSkillGiftPendingCount.value = 0
    dogSkillGiftError.value = ''
  }

  function isCurrentAccount(accountId: string) {
    const accountStore = useAccountStore()
    const currentId = String((accountStore.currentAccountId as { value?: string })?.value ?? accountStore.currentAccountId ?? '')
    return currentId === String(accountId)
  }

  async function fetchLands(accountId: string) {
    if (!accountId)
      return
    const key = String(accountId)
    const pending = pendingLandsFetches.get(key)
    if (pending)
      return pending
    const request = fetchLandsOnce(key).finally(() => {
      if (pendingLandsFetches.get(key) === request)
        pendingLandsFetches.delete(key)
      loading.value = pendingLandsFetches.size > 0
    })
    pendingLandsFetches.set(key, request)
    loading.value = true
    return request
  }

  async function fetchLandsOnce(requestedId: string) {
    try {
      const { data } = await api.get('/api/lands', {
        headers: { 'x-account-id': requestedId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (data && data.ok) {
        lands.value = data.data.lands || []
        summary.value = data.data.summary || {}
        weather.value = data.data.weather || null
        // 已放置的互动道具数量有服务端上限（同种同时在场上限 1），页面要据此提示先清理。
        socialEvents.value = Array.isArray(data.data.socialEvents) ? data.data.socialEvents : []
      }
    }
    catch (error) {
      // 账号刚启动时 Worker 可能尚未登录；保留现状，等待下一次连接就绪后的刷新。
      console.error('获取农田详情失败', error)
    }
  }

  async function fetchSeeds(accountId: string) {
    if (!accountId)
      return
    try {
      const requestedId = String(accountId)
      const { data } = await api.get('/api/seeds', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (data && data.ok)
        seeds.value = data.data || []
    }
    catch (error) {
      // 启动阶段读取种子失败不应冒泡成全局未处理异常；保留已有列表，稍后刷新即可恢复。
      console.error('获取种子列表失败', error)
    }
  }

  async function fetchDogSkillGiftStatus(accountId: string) {
    if (!accountId)
      return
    const key = String(accountId)
    const pending = pendingDogSkillFetches.get(key)
    if (pending)
      return pending
    const request = fetchDogSkillGiftStatusOnce(key).finally(() => {
      if (pendingDogSkillFetches.get(key) === request)
        pendingDogSkillFetches.delete(key)
      dogSkillGiftLoading.value = pendingDogSkillFetches.size > 0
    })
    pendingDogSkillFetches.set(key, request)
    dogSkillGiftLoading.value = true
    return request
  }

  async function fetchDogSkillGiftStatusOnce(requestedId: string) {
    dogSkillGiftError.value = ''
    try {
      const { data } = await api.get('/api/dog/skill-gifts', {
        headers: { 'x-account-id': requestedId },
      })
      if (isCurrentAccount(requestedId) && data?.ok)
        dogSkillGiftPendingCount.value = Math.max(0, Number(data.data?.pendingCount) || 0)
    }
    catch (error: any) {
      if (isCurrentAccount(requestedId))
        dogSkillGiftError.value = String(error?.response?.data?.error || error?.message || '礼包状态读取失败')
    }
  }

  async function claimDogSkillGifts(accountId: string) {
    if (!accountId)
      return null
    dogSkillGiftLoading.value = true
    dogSkillGiftError.value = ''
    try {
      const { data } = await api.post('/api/dog/skill-gifts/claim', {}, {
        headers: { 'x-account-id': accountId },
      })
      if (!data?.ok)
        throw new Error(data?.error || '礼包拾取失败')
      if (isCurrentAccount(accountId))
        dogSkillGiftPendingCount.value = Math.max(0, Number(data.data?.pending) || 0)
      return data.data
    }
    catch (error: any) {
      if (isCurrentAccount(accountId))
        dogSkillGiftError.value = String(error?.response?.data?.error || error?.message || '礼包拾取失败')
      return null
    }
    finally {
      dogSkillGiftLoading.value = false
    }
  }

  async function operate(accountId: string, opType: string) {
    if (!accountId)
      return
    await api.post('/api/farm/operate', { opType }, {
      headers: { 'x-account-id': accountId },
    })
    await fetchLands(accountId)
  }

  async function fertilizeLand(accountId: string, landId: number) {
    if (!accountId)
      return
    // 上游接口要求显式化肥类型；页面确认文案一直是“有机肥料催熟”。
    const { data } = await api.post('/api/farm/fertilize', { landId, fertilizerType: 'organic' }, {
      headers: { 'x-account-id': accountId },
    })
    await fetchLands(accountId)
    return data
  }

  /**
   * 一键施肥：后端会重新读取最新土地快照，只对生长中的作物发送一次批量请求，
   * 超时或部分成功都不会自动重试，避免重复推进阶段或重复消耗化肥。
   */
  async function fertilizeAllLands(accountId: string, fertilizerType: 'normal' | 'organic') {
    if (!accountId)
      return null
    const { data } = await api.post('/api/farm/fertilize-all', { fertilizerType }, {
      headers: { 'x-account-id': accountId },
    })
    await fetchLands(accountId)
    return data?.data ?? null
  }

  return {
    lands,
    summary,
    weather,
    socialEvents,
    seeds,
    loading,
    dogSkillGiftPendingCount,
    dogSkillGiftLoading,
    dogSkillGiftError,
    clearFarmData,
    fetchLands,
    fetchSeeds,
    fetchDogSkillGiftStatus,
    claimDogSkillGifts,
    operate,
    fertilizeLand,
    fertilizeAllLands,
  }
})
