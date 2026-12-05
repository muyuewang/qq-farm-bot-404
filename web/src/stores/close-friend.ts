import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

/**
 * 密友（CloseFriendService）。
 *
 * 字段语义来自 2026-12-05 抓包并与游戏内「亲密详情」截图逐项对拍：
 * stats 的四个字段就是界面上的「密友天数 / 摘取作物 / 打理农场 / 道具互动」。
 * 关系类型与称谓选项由后端下发（服务端没有列表接口），页面不写死文案。
 */
export interface CloseFriendStatsDto {
  days: number
  stolenCrops: number
  farmTended: number
  itemInteractions: number
}

export interface CloseFriendDto {
  gid: string
  name: string
  avatarUrl: string
  level: number
  relationType: number
  relationTypeName: string
  relationLevel: number
  intimacy: number
  /** 抓包恒为 400，疑似「本级还差」，进度分母应为 intimacy + intimacyNext。 */
  intimacyNext: number
  remark: string
  stats: CloseFriendStatsDto
}

export interface CloseFriendApplicationDto {
  gid: string
  name: string
  avatarUrl: string
  level: number
  relationType: number
  relationTypeName: string
  status: number
  unread: boolean
  createdAt: number
}

export interface CloseFriendCandidateDto {
  gid: string
  name: string
  avatarUrl: string
  level: number
  intimacy: number
}

export interface CloseFriendInteractionDto {
  gid: string
  name: string
  avatarUrl: string
  level: number
  relationType: number
  relationTypeName: string
  relationLevel: number
  intimacy: number
  eventType: number
  eventLabel: string
  createdAt: number
}

export interface WeeklyIntimacyDto {
  gid: string
  /** 本周期剩余可获额度（抓包 490 / 480）。 */
  remaining: number
  limit: number
  /** 已获 = limit - remaining。 */
  gained: number
  periodStart: number
  periodEnd: number
}

export interface CloseFriendOverviewDto {
  weeklyLimit: number
  weeklies: WeeklyIntimacyDto[]
  weeklyError: string | null
  friends: { count: number, friends: CloseFriendDto[] } | null
  friendsError: string | null
  applications: { count: number, applications: CloseFriendApplicationDto[], unreadCount: number } | null
  applicationsError: string | null
  candidates: { count: number, candidates: CloseFriendCandidateDto[] } | null
  candidatesError: string | null
  interactions: { count: number, interactions: CloseFriendInteractionDto[], unread: number, page: number } | null
  interactionsError: string | null
  fetchedAt: number
  cached: boolean
}

export interface CloseFriendRelationOptionDto {
  type: number
  name: string
  /** 已由抓包或客户端配置表确证。 */
  verified: boolean
  /** 该关系最多可建立的人数（配置表 FriendIntimacyRelation.max_count）。 */
  maxCount?: number
  /** 建立该关系所需的最低亲密度（配置表 min_intimacy）。 */
  minIntimacy?: number
}

export interface CloseFriendOptionsDto {
  relations: CloseFriendRelationOptionDto[]
  remarks: Array<{ relationType: number, relationName: string, options: string[] }>
  /** 等级阈值来自 FriendIntimacyLevel：100 / 400 / 700 / 1000。 */
  levels?: Array<{ level: number, intimacyNeed: number, unlockDesc: string }>
}

function errorText(cause: any, fallback: string) {
  return String(cause?.response?.data?.error || cause?.response?.data?.message || cause?.message || fallback)
}

export const useCloseFriendStore = defineStore('close-friend', () => {
  const overview = ref<CloseFriendOverviewDto | null>(null)
  const options = ref<CloseFriendOptionsDto | null>(null)
  const loading = ref(false)
  const error = ref('')
  const accountId = ref('')
  let requestVersion = 0
  let optionsInFlight: Promise<void> | null = null

  function isCurrent(version: number, id: string) {
    return version === requestVersion && accountId.value === id
  }

  function reset() {
    overview.value = null
    error.value = ''
    loading.value = false
    accountId.value = ''
  }

  /** 选项是全局静态配置，取到一次就够；失败静默，页面用兜底文案。 */
  async function fetchOptions(): Promise<void> {
    if (options.value)
      return
    if (optionsInFlight)
      return optionsInFlight
    optionsInFlight = (async () => {
      try {
        const { data } = await api.get('/api/close-friend/options')
        if (data?.ok)
          options.value = data.data as CloseFriendOptionsDto
      }
      catch {
        // 静默失败：页面仍有兜底选项可用。
      }
      finally {
        optionsInFlight = null
      }
    })()
    return optionsInFlight
  }

  async function fetchOverview(id: string, force = false) {
    const acc = String(id || '').trim()
    if (!acc) {
      reset()
      return
    }
    if (accountId.value !== acc)
      overview.value = null
    accountId.value = acc
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.get('/api/close-friend', {
        headers: { 'x-account-id': acc },
        params: force ? { refresh: 'true' } : {},
      })
      if (!isCurrent(version, acc))
        return
      if (!data?.ok)
        throw new Error(String(data?.error || '密友数据加载失败'))
      overview.value = data.data as CloseFriendOverviewDto
    }
    catch (cause: any) {
      if (!isCurrent(version, acc))
        return
      error.value = errorText(cause, '密友数据加载失败')
    }
    finally {
      if (isCurrent(version, acc))
        loading.value = false
    }
  }

  /** 写操作统一走这里：成功后强制刷新概览，失败抛给调用方提示。 */
  async function mutate(url: string, body: Record<string, any>): Promise<void> {
    const acc = String(accountId.value || '').trim()
    if (!acc)
      throw new Error('当前没有选中的账号')
    const { data } = await api.post(url, body, { headers: { 'x-account-id': acc } })
    if (!data?.ok)
      throw new Error(String(data?.error || '密友操作失败'))
    await fetchOverview(acc, true)
  }

  function apply(gid: string, relationType: number) {
    return mutate('/api/close-friend/apply', { gid, relationType })
  }

  function accept(gid: string) {
    return mutate('/api/close-friend/accept', { gid })
  }

  function reject(gid: string) {
    return mutate('/api/close-friend/reject', { gid })
  }

  function dissolve(gid: string) {
    return mutate('/api/close-friend/dissolve', { gid })
  }

  function setRemark(gid: string, remark: string) {
    return mutate('/api/close-friend/remark', { gid, remark })
  }

  /** 领取互动记录里的密友奖励（事件类型 1 = 亲密度等级提升）。 */
  function claimReward(gid: string, eventType = 1) {
    return mutate('/api/close-friend/claim-reward', { gid, eventType })
  }

  /** 把互动记录标记已读（按页，默认第 1 页；失败静默，不影响浏览）。 */
  async function markInteractionsViewed(page = 1): Promise<void> {
    const acc = String(accountId.value || '').trim()
    if (!acc)
      return
    try {
      const { data } = await api.post('/api/close-friend/interactions/viewed', { page }, { headers: { 'x-account-id': acc } })
      if (data?.ok)
        await fetchOverview(acc, true)
    }
    catch {
      // 已读是锦上添花的动作，失败不弹错。
    }
  }

  /** 账号切换时清掉上一个账号的密友数据，避免串号展示。 */
  function clearCloseFriendData() {
    reset()
    const accountStore = useAccountStore()
    // 仅用于让订阅方感知账号上下文，实际清理由 reset 完成。
    void accountStore
  }

  return {
    overview,
    options,
    loading,
    error,
    reset,
    clearCloseFriendData,
    fetchOverview,
    fetchOptions,
    apply,
    accept,
    reject,
    dissolve,
    setRemark,
    claimReward,
    markInteractionsViewed,
  }
})
