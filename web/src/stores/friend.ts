import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

export interface BlacklistItem {
  gid: number
  name: string
  avatarUrl: string
}

export interface KnownFriendSettings {
  knownFriendGids: number[]
  knownFriendGidSyncCooldownSec: number
  friendsListCacheTtlSec: number
}

export const useFriendStore = defineStore('friend', () => {
  const friends = ref<any[]>([])
  /** 当前 friends 列表属于哪个账号：换号后旧列表不能直接拿去当新账号的好友用。 */
  const friendsAccountId = ref('')
  const loading = ref(false)
  const friendLands = ref<Record<string, any[]>>({})
  const friendLandsLoading = ref<Record<string, boolean>>({})
  const blacklist = ref<BlacklistItem[]>([])
  /** 不偷的好友名单：只停自动偷菜，不影响帮忙与捣乱；手动偷取也不受它影响。 */
  const stealBlacklist = ref<BlacklistItem[]>([])
  const interactRecords = ref<any[]>([])
  const interactLoading = ref(false)
  const interactError = ref('')

  const knownFriendGids = ref<number[]>([])
  const knownFriendGidSyncCooldownSec = ref(600)
  const friendsListCacheTtlSec = ref(60)
  const knownFriendSettingsLoading = ref(false)
  const knownFriendSettingsSaving = ref(false)

  type PlantOpField = 'stealNum' | 'dryNum' | 'weedNum' | 'insectNum'
  const PLANT_OP_FIELDS: PlantOpField[] = ['stealNum', 'dryNum', 'weedNum', 'insectNum']
  /** 好友刚操作完或已实测无事件时，服务端 GetAll 摘要往往延迟更新（或持续上报不可偷的成熟作物），用短期防回弹守卫压住相同/更小的陈旧计数。 */
  const STALE_PLANT_OP_GUARD_MS = 10 * 60 * 1000
  const clearedPlantOps = new Map<string, { observedCount: number, clearedAt: number }>()

  function guardKey(accountId: string, friendId: string, field: PlantOpField) {
    return `${accountId}:${friendId}:${field}`
  }

  function markPlantOpCleared(accountId: string, friendId: string, field: PlantOpField, observedCount: number) {
    const prev = clearedPlantOps.get(guardKey(accountId, friendId, field))
    const nextObserved = Math.max(Number(observedCount) || 0, prev?.observedCount || 0)
    clearedPlantOps.set(guardKey(accountId, friendId, field), {
      observedCount: nextObserved,
      clearedAt: Date.now(),
    })
  }

  function reconcileFriendsPlantWithGuards(accountId: string, list: any[]) {
    const now = Date.now()
    return list.map((friend: any) => {
      const gid = String(friend?.gid ?? '')
      if (!gid || !friend?.plant)
        return friend
      let changed = false
      const nextPlant = { ...friend.plant }
      for (const field of PLANT_OP_FIELDS) {
        const key = guardKey(accountId, gid, field)
        const entry = clearedPlantOps.get(key)
        if (!entry)
          continue
        const serverNum = Number(nextPlant[field] || 0)
        // 服务端已降为 0 或出现比上次更多的新事件或守卫超时：释放守卫，让后续新事件正常亮起。
        if (serverNum <= 0 || serverNum > entry.observedCount || (now - entry.clearedAt) > STALE_PLANT_OP_GUARD_MS) {
          clearedPlantOps.delete(key)
          continue
        }
        nextPlant[field] = 0
        changed = true
      }
      return changed ? { ...friend, plant: nextPlant } : friend
    })
  }

  function clearFriendData() {
    friends.value = []
    friendsAccountId.value = ''
    friendLands.value = {}
    friendLandsLoading.value = {}
    blacklist.value = []
    stealBlacklist.value = []
    interactRecords.value = []
    interactError.value = ''
    knownFriendGids.value = []
    knownFriendGidSyncCooldownSec.value = 600
    friendsListCacheTtlSec.value = 60
    clearedPlantOps.clear()
  }

  function isCurrentAccount(accountId: string) {
    const accountStore = useAccountStore()
    const currentId = String((accountStore.currentAccountId as { value?: string })?.value ?? accountStore.currentAccountId ?? '')
    return currentId === String(accountId)
  }

  function buildPlantSummaryFromDetail(lands: any[], summary: any) {
    const detailLands = Array.isArray(lands) ? lands : []
    const countLands = (predicate: (land: any) => boolean) => {
      let count = 0
      for (const land of detailLands) {
        if (!land || !land.unlocked || land.occupiedByMaster)
          continue
        if (predicate(land))
          count++
      }
      return count
    }

    // 后端 summary 已按蔬菜黑名单、多格副地占用与 1001040 冷却过滤，存在时优先采信，避免展开土地反咬清空守卫。
    const stealNum = Array.isArray(summary?.stealable)
      ? summary.stealable.length
      : countLands(land => land.status === 'stealable')
    const dryNum = Array.isArray(summary?.needWater)
      ? summary.needWater.length
      : countLands(land => Boolean(land.needWater))
    const weedNum = Array.isArray(summary?.needWeed)
      ? summary.needWeed.length
      : countLands(land => Boolean(land.needWeed))
    const insectNum = Array.isArray(summary?.needBug)
      ? summary.needBug.length
      : countLands(land => Boolean(land.needBug))

    return {
      stealNum: Number(stealNum) || 0,
      dryNum: Number(dryNum) || 0,
      weedNum: Number(weedNum) || 0,
      insectNum: Number(insectNum) || 0,
    }
  }

  function syncFriendPlantSummary(accountId: string, friendId: string, lands: any[], summary: any) {
    const key = String(friendId)
    const idx = friends.value.findIndex(f => String(f?.gid || '') === key)
    if (idx < 0)
      return

    const prevPlant = friends.value[idx]?.plant || {}
    const nextPlant = buildPlantSummaryFromDetail(lands, summary)
    for (const field of PLANT_OP_FIELDS) {
      const prevNum = Number(prevPlant[field] || 0)
      if (nextPlant[field] <= 0 && prevNum > 0)
        markPlantOpCleared(accountId, key, field, prevNum)
      else if (nextPlant[field] > 0)
        clearedPlantOps.delete(guardKey(accountId, key, field))
    }
    friends.value[idx] = {
      ...friends.value[idx],
      plant: nextPlant,
    }
  }

  /**
   * 拉取好友列表。返回结果而不是只写状态：设置页「刷新好友」需要区分
   * 「成功拿到空列表」和「后端明确拒绝」，否则按钮点了看起来什么都没发生。
   * silent=true 时走无感后台刷新，不闪动 loading 与错误吐司。
   */
  async function fetchFriends(accountId: string, forceSync = false, options?: { silent?: boolean }): Promise<{ ok: boolean, error?: string }> {
    if (!accountId)
      return { ok: false, error: '请先选择账号' }
    const requestedId = String(accountId)
    const silent = options?.silent === true
    if (!silent)
      loading.value = true
    try {
      const res = await api.get('/api/friends', {
        headers: { 'x-account-id': accountId },
        params: forceSync ? { forceSync: 'true' } : {},
        ...(silent ? { skipErrorToast: true } : {}),
      } as any)
      if (!isCurrentAccount(requestedId))
        return { ok: false, error: '账号已切换' }
      if (res.data.ok) {
        friends.value = reconcileFriendsPlantWithGuards(requestedId, res.data.data || [])
        friendsAccountId.value = requestedId
        return { ok: true }
      }
      return { ok: false, error: res.data.error || '读取好友列表失败' }
    }
    catch (err: any) {
      return { ok: false, error: err?.response?.data?.error || err?.message || '读取好友列表失败' }
    }
    finally {
      if (!silent)
        loading.value = false
    }
  }

  async function fetchInteractRecords(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    interactLoading.value = true
    interactError.value = ''

    try {
      const res = await api.get('/api/interact-records', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        interactRecords.value = Array.isArray(res.data.data) ? res.data.data : []
      }
      else {
        interactError.value = res.data.error || '加载访客记录失败'
      }
    }
    catch (error: any) {
      interactError.value = error?.response?.data?.error || error?.message || '加载访客记录失败'
    }
    finally {
      interactLoading.value = false
    }
  }

  async function fetchBlacklist(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    try {
      const res = await api.get('/api/friend-blacklist', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        blacklist.value = res.data.data || []
      }
    }
    catch { /* ignore */ }
  }

  async function toggleBlacklist(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    const res = await api.post('/api/friend-blacklist/toggle', { gid }, {
      headers: { 'x-account-id': accountId },
    })
    if (res.data.ok) {
      blacklist.value = res.data.data || []
    }
  }

  async function fetchStealBlacklist(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    try {
      const res = await api.get('/api/steal-blacklist', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        stealBlacklist.value = res.data.data || []
      }
    }
    catch { /* ignore */ }
  }

  async function toggleStealBlacklist(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    const res = await api.post('/api/steal-blacklist/toggle', { gid }, {
      headers: { 'x-account-id': accountId },
    })
    if (res.data.ok) {
      stealBlacklist.value = res.data.data || []
    }
  }

  async function fetchFriendLands(accountId: string, friendId: string) {
    if (!accountId || !friendId)
      return
    const requestedId = String(accountId)
    friendLandsLoading.value[friendId] = true
    try {
      const res = await api.get(`/api/friend/${friendId}/lands`, {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        const lands = res.data.data.lands || []
        const summary = res.data.data.summary || null
        friendLands.value[friendId] = lands
        syncFriendPlantSummary(requestedId, friendId, lands, summary)
      }
    }
    finally {
      friendLandsLoading.value[friendId] = false
    }
  }

  /** 游戏内删除好友：后端会同时把该 GID 写入黑名单并清出同步列表。 */
  async function delFriend(accountId: string, friendId: string) {
    if (!accountId || !friendId)
      return { ok: false, message: '参数无效' }
    try {
      const res = await api.post(`/api/friend/${friendId}/delete`, {}, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data?.ok) {
        friends.value = friends.value.filter((f: any) => String(f?.gid ?? '') !== String(friendId))
        delete friendLands.value[friendId]
        await fetchBlacklist(accountId)
      }
      return { ok: Boolean(res.data?.ok), message: res.data?.error || res.data?.message || '' }
    }
    catch (e: any) {
      return { ok: false, message: e?.response?.data?.error || e?.message || '删除好友失败' }
    }
  }

  function clearPlantOpEvent(
    accountId: string,
    friendId: string,
    opType: string,
    remainingPlant?: Partial<Record<PlantOpField, number>> | null,
  ) {
    const fieldByOp: Record<string, PlantOpField> = {
      steal: 'stealNum',
      water: 'dryNum',
      weed: 'weedNum',
      bug: 'insectNum',
    }
    const field = fieldByOp[opType]
    if (!field && !remainingPlant)
      return
    friends.value = friends.value.map((friend: any) => {
      if (String(friend?.gid ?? '') !== String(friendId))
        return friend
      const prevPlant = friend.plant || {}
      const nextPlant = { ...prevPlant }
      if (remainingPlant) {
        for (const f of PLANT_OP_FIELDS) {
          if (remainingPlant[f] === undefined)
            continue
          const nextNum = Math.max(0, Number(remainingPlant[f]) || 0)
          const prevNum = Number(prevPlant[f] || 0)
          nextPlant[f] = nextNum
          if (nextNum <= 0 && prevNum > 0)
            markPlantOpCleared(accountId, friendId, f, prevNum)
          else if (nextNum > 0)
            clearedPlantOps.delete(guardKey(accountId, friendId, f))
        }
      }
      if (field) {
        const prevNum = Number(prevPlant[field] || 0)
        markPlantOpCleared(accountId, friendId, field, Math.max(prevNum, 1))
        nextPlant[field] = 0
      }
      return {
        ...friend,
        plant: nextPlant,
      }
    })
  }

  async function operate(accountId: string, friendId: string, opType: string) {
    if (!accountId || !friendId)
      return { ok: false, message: '参数无效' }
    const isNetworkIssue = (msg: string) => /timeout|network|未连接|已断开|未登录|登录失效|账号未运行/i.test(msg)
    try {
      const res = await api.post(`/api/friend/${friendId}/op`, { opType }, {
        headers: { 'x-account-id': accountId },
      })
      const result = res.data?.data || res.data || {}
      const msg = String(result?.message || res.data?.error || '')
      // 无论成功执行还是服务端告知事件已消失（非网络断连异常），立即无感清掉该按钮对应事件并挂防回弹守卫；
      // 不立即 forceSync 拉 GetAll，避免 QQ 服务端陈旧的 steal_plant_num 立刻把刚清掉的按钮重新点亮。
      if (!isNetworkIssue(msg))
        clearPlantOpEvent(accountId, friendId, opType, result?.remainingPlant)
      if (friendLands.value[friendId]) {
        await fetchFriendLands(accountId, friendId)
      }
      return result
    }
    catch (e: any) {
      const msg = String(e?.response?.data?.error || e?.message || '操作失败')
      if (e?.response && !isNetworkIssue(msg))
        clearPlantOpEvent(accountId, friendId, opType)
      return { ok: false, message: msg }
    }
  }

  function applyKnownFriendSettings(data: KnownFriendSettings | null | undefined) {
    if (!data)
      return
    knownFriendGids.value = Array.isArray(data.knownFriendGids) ? data.knownFriendGids : []
    knownFriendGidSyncCooldownSec.value = Number.isFinite(data.knownFriendGidSyncCooldownSec)
      ? Math.max(30, Math.min(86400, data.knownFriendGidSyncCooldownSec))
      : 600
    friendsListCacheTtlSec.value = Number.isFinite(data.friendsListCacheTtlSec)
      ? Math.max(10, Math.min(86400, data.friendsListCacheTtlSec))
      : 60
  }

  async function fetchKnownFriendSettings(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    knownFriendSettingsLoading.value = true
    try {
      const res = await api.get('/api/friend-known-gids', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsLoading.value = false
    }
  }

  async function saveKnownFriendSettings(accountId: string, payload: Partial<KnownFriendSettings>) {
    if (!accountId)
      return
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids', payload, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function removeKnownFriendGid(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/remove', { gid }, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function batchAddKnownFriendGids(accountId: string, gids: number[]) {
    if (!accountId || !gids || gids.length === 0)
      return { ok: false, addedCount: 0 }
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/batch-add', { gids }, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
      return { ok: res.data.ok, addedCount: res.data.addedCount || 0 }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function removeUnsyncedKnownFriendGids(accountId: string, gids: number[]) {
    if (!accountId || !gids || gids.length === 0)
      return { ok: false, removedCount: 0 }
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/batch-remove', { gids }, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
      return { ok: res.data.ok, removedCount: res.data.removedCount || 0 }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  return {
    friends,
    friendsAccountId,
    loading,
    friendLands,
    friendLandsLoading,
    blacklist,
    stealBlacklist,
    interactRecords,
    interactLoading,
    interactError,
    knownFriendGids,
    knownFriendGidSyncCooldownSec,
    friendsListCacheTtlSec,
    knownFriendSettingsLoading,
    knownFriendSettingsSaving,
    clearFriendData,
    fetchFriends,
    fetchBlacklist,
    toggleBlacklist,
    fetchStealBlacklist,
    toggleStealBlacklist,
    fetchInteractRecords,
    fetchFriendLands,
    operate,
    delFriend,
    fetchKnownFriendSettings,
    saveKnownFriendSettings,
    removeKnownFriendGid,
    batchAddKnownFriendGids,
    removeUnsyncedKnownFriendGids,
  }
})
