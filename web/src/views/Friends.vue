<script setup lang="ts">
import type { FriendTabKey } from '@/components/friends/FriendsTabs.vue'
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import api from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import FriendsFriendList from '@/components/friends/FriendsFriendList.vue'
import CloseFriendPanel from '@/components/friends/CloseFriendPanel.vue'
import FriendsPageHeader from '@/components/friends/FriendsPageHeader.vue'
import FriendsSyncSettings from '@/components/friends/FriendsSyncSettings.vue'
import FriendsTabs from '@/components/friends/FriendsTabs.vue'
import RanchFriendsPanel from '@/components/ranch/RanchFriendsPanel.vue'
import RanchSceneHost from '@/components/ranch/RanchSceneHost.vue'
import { useAccountStore } from '@/stores/account'
import { useCloseFriendStore } from '@/stores/close-friend'
import { useFriendStore } from '@/stores/friend'
import { useSceneStore } from '@/stores/scene'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'
import { formatGoldAmount } from '@/utils/number-format'

const GID_BATCH_SEPARATOR_RE = /[,，\s]+/

const accountStore = useAccountStore()
const friendStore = useFriendStore()
const closeFriendStore = useCloseFriendStore()
const statusStore = useStatusStore()
const sceneStore = useSceneStore()
const toast = useToastStore()
const { currentAccountId, currentAccount } = storeToRefs(accountStore)
const { scene } = storeToRefs(sceneStore)
const {
  friends,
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
} = storeToRefs(friendStore)
const { status, loading: statusLoading, realtimeConnected, currentStatusReady } = storeToRefs(statusStore)

const TABS = [
  { key: 'friends', label: '好友列表', icon: 'i-carbon-user-multiple' },
  { key: 'closefriends', label: '密友', icon: 'i-carbon-friendship' },
  { key: 'blacklist', label: '好友黑名单', icon: 'i-carbon-list-blocked' },
  { key: 'visitors', label: '最近访客', icon: 'i-carbon-user-activity' },
  { key: 'stealblacklist', label: '不偷的好友', icon: 'i-carbon-list-checked' },
] as const

const activeTab = ref<FriendTabKey>('friends')

/**
 * 好友同样分属两个场景：农场好友走 /api/friends/*，牧场的「好友牧场」挂在
 * game_scene_id=2 的快照上，串门与牧场互动要先进场景再 quote → execute。
 * 黑名单、访客记录这些只有农场才有的概念在牧场场景下不展示。
 *
 * 牧场好友的详情由面板自己按 gid 单独读取，这里只负责整份好友列表，
 * 因此不再把单个好友的 hostGid 提到页面参数上。
 */
const showConfirm = ref(false)
const confirmMessage = ref('')
const confirmLoading = ref(false)
const pendingAction = ref<(() => Promise<any>) | null>(null)
const avatarErrorKeys = ref<Set<string>>(new Set())
const searchKeyword = ref('')
const localKnownFriendGidSyncCooldownSec = ref(300)
const localFriendsListCacheTtlSec = ref(60)
const showBatchAddGidModal = ref(false)
const batchGidInput = ref('')
const showGidListModal = ref(false)
const gidSearchKeyword = ref('')
const interactFilter = ref('all')
const interactFilters = [
  { key: 'all', label: '全部' },
  { key: 'steal', label: '偷菜' },
  { key: 'help', label: '帮忙' },
  { key: 'bad', label: '捣乱' },
]

/**
 * 好友狗状态由后端在每日同步和进过对方农场时写入缓存，当天没确认过的是 unknown。
 * unknown 不能归进「无护主犬」，否则会把没读到当成确认结论。
 */
const petFilter = ref<'all' | 'protect' | 'none'>('all')
const petFilters: Array<{ key: 'all' | 'protect' | 'none', label: string }> = [
  { key: 'all', label: '全部好友' },
  { key: 'protect', label: '护主犬' },
  { key: 'none', label: '无护主犬' },
]
const expandedFriends = ref<Set<string>>(new Set())
const currentPage = ref(1)
const pageSize = 25

const isQqAccount = computed(() => {
  const acc = currentAccount.value
  if (!acc)
    return false
  const platform = String(acc.platform || 'qq').toLowerCase()
  return platform === 'qq'
})

const knownFriendGidCount = computed(() => knownFriendGids.value.length)
const knownFriendGidSet = computed(() => new Set(knownFriendGids.value.map(Number)))
const friendGidSet = computed(() => new Set(friends.value.map(f => Number(f.gid))))
/**
 * 普通好友列表（GetGameFriendsReply 的 GameFriend）没有亲密度字段；官方「建立关系」
 * 面板里的普通好友亲密度由 GetCloseFriendCandidates 下发，随 /api/close-friend 概览
 * 的 candidates 分区缓存。这里按 gid 合并到好友卡片，只展示候选里确实有数值的好友。
 */
const candidateIntimacyByGid = computed(() => {
  const list = closeFriendStore.overview?.candidates?.candidates ?? []
  return new Map<string, number>(list.map((item: any) => [
    String(item?.gid ?? ''),
    Number(item?.intimacy) || 0,
  ]))
})
const blacklistGidSet = computed(() => new Set(blacklist.value.map(item => Number(item.gid))))
const stealBlacklistGidSet = computed(() => new Set(stealBlacklist.value.map(item => Number(item.gid))))

const filteredKnownFriendGids = computed(() => {
  const keyword = gidSearchKeyword.value.trim().toLowerCase()
  const list = knownFriendGids.value.map(gid => ({
    gid: Number(gid),
    synced: friendGidSet.value.has(Number(gid)),
  }))
  if (!keyword)
    return list
  return list.filter(item => String(item.gid).includes(keyword))
})

const syncedGidCount = computed(() => filteredKnownFriendGids.value.filter(item => item.synced).length)
const unsyncedGidCount = computed(() => filteredKnownFriendGids.value.filter(item => !item.synced).length)
const hasAnyFriendData = computed(() =>
  friends.value.length > 0 || blacklist.value.length > 0 || interactRecords.value.length > 0,
)
const pageLoading = computed(() =>
  loading.value || statusLoading.value || (activeTab.value === 'visitors' && interactLoading.value),
)
const showInitialLoading = computed(() =>
  !!currentAccountId.value && pageLoading.value && !hasAnyFriendData.value,
)
const currentAccountDisconnected = computed(() =>
  currentStatusReady.value && !status.value?.connection?.connected,
)

async function handleRemoveGidFromList(gid: number) {
  if (!currentAccountId.value)
    return
  await friendStore.removeKnownFriendGid(currentAccountId.value, gid)
}

async function handleRemoveUnsyncedGids() {
  if (!currentAccountId.value)
    return
  const unsyncedGids = filteredKnownFriendGids.value.filter(item => !item.synced).map(item => item.gid)
  if (unsyncedGids.length === 0) {
    toast.info('没有需要删除的未同步 GID')
    return
  }
  const result = await friendStore.removeUnsyncedKnownFriendGids(currentAccountId.value, unsyncedGids)
  if (result.ok && result.removedCount > 0) {
    toast.success(`已删除 ${result.removedCount} 个未同步的 GID`)
  }
}

function openGidListModal() {
  gidSearchKeyword.value = ''
  showGidListModal.value = true
}

function confirmAction(msg: string, action: () => Promise<any>) {
  confirmMessage.value = msg
  pendingAction.value = action
  showConfirm.value = true
}

async function onConfirm() {
  if (pendingAction.value) {
    try {
      confirmLoading.value = true
      await pendingAction.value()
    }
    catch (e: any) {
      toast.error(e?.message || '操作失败')
    }
    finally {
      confirmLoading.value = false
      pendingAction.value = null
      showConfirm.value = false
    }
  }
  else {
    showConfirm.value = false
  }
}

const sortedFriends = computed(() => {
  return [...friends.value].sort((a: any, b: any) => {
    const levelA = Number(a?.level || 0)
    const levelB = Number(b?.level || 0)
    return levelB - levelA
  })
})

const protectDogCount = computed(
  () => friends.value.filter((friend: any) => friend?.petState === 'protect').length,
)
const noGuardDogCount = computed(
  () => friends.value.filter((friend: any) => friend?.petState === 'none').length,
)
const hasPetState = computed(
  () => friends.value.some((friend: any) => friend?.petState && friend.petState !== 'unknown'),
)

const filteredFriends = computed(() => {
  const list = petFilter.value === 'all'
    ? sortedFriends.value
    : sortedFriends.value.filter((friend: any) => friend?.petState === petFilter.value)
  const keyword = searchKeyword.value.trim().toLowerCase()
  if (!keyword)
    return list

  return list.filter((friend: any) => {
    const name = String(friend?.name || '').toLowerCase()
    const gid = String(friend?.gid || '')
    const uin = String(friend?.uin || '')
    const petName = String(friend?.pet?.name || '').toLowerCase()
    return name.includes(keyword) || gid.includes(keyword) || uin.includes(keyword) || petName.includes(keyword)
  })
})

const totalPages = computed(() => Math.ceil(filteredFriends.value.length / pageSize) || 1)

const paginatedFriends = computed(() => {
  const start = (currentPage.value - 1) * pageSize
  const end = start + pageSize
  return filteredFriends.value.slice(start, end)
})

watch(searchKeyword, () => {
  currentPage.value = 1
})

watch(petFilter, () => {
  currentPage.value = 1
})

const filteredInteractRecords = computed(() => {
  if (interactFilter.value === 'all')
    return interactRecords.value

  const actionTypeMap: Record<string, number> = {
    steal: 1,
    help: 2,
    bad: 3,
  }
  const targetActionType = actionTypeMap[interactFilter.value] || 0
  return interactRecords.value.filter((record: any) => Number(record?.actionType) === targetActionType)
})

const visibleInteractRecords = computed(() => filteredInteractRecords.value.slice(0, 50))

async function loadData() {
  // 牧场场景只读牧场快照，农场好友数据等切回农场时再拉。
  if (scene.value === 'ranch')
    return
  if (currentAccountId.value) {
    const acc = currentAccount.value
    if (!acc)
      return

    if (!realtimeConnected.value) {
      await statusStore.fetchStatus(currentAccountId.value)
    }

    if (acc.running) {
      avatarErrorKeys.value.clear()
      friendStore.fetchFriends(currentAccountId.value)
      friendStore.fetchBlacklist(currentAccountId.value)
      friendStore.fetchStealBlacklist(currentAccountId.value)
      friendStore.fetchInteractRecords(currentAccountId.value)
      // 概览有后端缓存且是响应式 store，避免 loadData 每次重复请求；账号切换时已清空。
      if (!closeFriendStore.overview)
        closeFriendStore.fetchOverview(currentAccountId.value)
      if (isQqAccount.value) {
        friendStore.fetchKnownFriendSettings(currentAccountId.value)
      }
    }
  }
}

useIntervalFn(() => {
  for (const gid in friendLands.value) {
    if (friendLands.value[gid]) {
      friendLands.value[gid] = friendLands.value[gid].map((l: any) =>
        l.matureInSec > 0 ? { ...l, matureInSec: l.matureInSec - 1 } : l,
      )
    }
  }
}, 1000)

watch(currentAccountId, (newId, oldId) => {
  expandedFriends.value.clear()
  if (oldId !== undefined && newId !== oldId) {
    friendStore.clearFriendData()
    statusStore.clearAccountScopedData()
    closeFriendStore.clearCloseFriendData()
  }
  loadData()
}, { immediate: true })

watch(() => [currentAccount.value?.id, currentAccount.value?.running] as const, ([id, running], [oldId, oldRunning]) => {
  if (!id)
    return

  if (oldId !== undefined && id !== oldId)
    expandedFriends.value.clear()

  if (id !== oldId || running !== oldRunning)
    loadData()
})

watch(scene, () => {
  loadData()
})

async function handleRefreshFriends() {
  if (!currentAccountId.value)
    return
  try {
    await api.post('/api/friends/clear-cache', {}, {
      headers: { 'x-account-id': currentAccountId.value },
    })
  }
  catch {
    // ignore
  }
  await friendStore.fetchFriends(currentAccountId.value, true)
}

function toggleFriend(friendId: string) {
  if (expandedFriends.value.has(friendId)) {
    expandedFriends.value.delete(friendId)
  }
  else {
    expandedFriends.value.clear()
    expandedFriends.value.add(friendId)
    if (currentAccountId.value && currentAccount.value?.running) {
      friendStore.fetchFriendLands(currentAccountId.value, friendId)
    }
  }
}

async function handleOp(friendId: string, type: string, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return

  const opNames: Record<string, string> = {
    steal: '偷取',
    water: '浇水',
    weed: '除草',
    bug: '除虫',
    bad: '捣乱',
  }

  if (type === 'bad') {
    confirmAction('确定对好友执行捣乱操作吗?', async () => {
      toast.info('已在捣乱中，间隔较长，请稍后返回好友土地查看')
      friendStore.operate(currentAccountId.value!, friendId, type)
      return { ok: true }
    })
  }
  else {
    confirmAction(`确定对好友执行${opNames[type] || type}操作吗?`, async () => {
      const result = await friendStore.operate(currentAccountId.value!, friendId, type)
      if (result?.ok) {
        toast.success(result.message || `${opNames[type] || type}完成`)
      }
      else {
        toast.error(result?.message || `${opNames[type] || type}失败`)
      }
      return result
    })
  }
}

async function handleToggleBlacklist(friend: any, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return
  await friendStore.toggleBlacklist(currentAccountId.value, Number(friend.gid))
}

async function handleToggleStealBlacklist(friend: any, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return
  await friendStore.toggleStealBlacklist(currentAccountId.value, Number(friend.gid))
}

/** 互动道具使用后会改变地块状态与背包库存，重新拉一次好友土地快照。 */
async function handleInteractionUsed(friendId: string) {
  if (!currentAccountId.value || !friendId)
    return
  await friendStore.fetchFriendLands(currentAccountId.value, friendId)
}

/** 游戏内删除好友：后端会同步写入黑名单并从同步列表移除，这里只做确认与结果提示。 */
function handleDeleteFriend(friend: any, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return
  const name = friend?.name || friend?.remark || `GID ${friend?.gid}`
  confirmAction(`确定要在游戏内删除好友「${name}」吗？\n删除后该好友会被加入黑名单，不再自动访问。`, async () => {
    const result = await friendStore.delFriend(currentAccountId.value!, String(friend.gid))
    if (result.ok) {
      expandedFriends.value.delete(String(friend.gid))
      toast.success(result.message || '删除好友成功')
    }
    else {
      toast.error(result.message || '删除好友失败')
    }
    return result
  })
}

function getFriendStatusText(friend: any) {
  const p = friend.plant || {}
  const info = []
  if (p.stealNum)
    info.push(`偷${p.stealNum}`)
  if (p.dryNum)
    info.push(`水${p.dryNum}`)
  if (p.weedNum)
    info.push(`草${p.weedNum}`)
  if (p.insectNum)
    info.push(`虫${p.insectNum}`)
  return info.length ? info.join(' ') : '无操作'
}

function getFriendStatusHint(friend: any) {
  const plant = friend?.plant || {}
  if (Number(plant.stealNum || 0) > 0)
    return `当前可偷 ${plant.stealNum} 块地，适合优先展开查看。`
  if (Number(plant.dryNum || 0) > 0 || Number(plant.weedNum || 0) > 0 || Number(plant.insectNum || 0) > 0)
    return '当前有可帮忙状态，可展开查看浇水、除草和除虫详情。'
  return '当前没有明显的手动互动提示，可先作为普通好友资料查看。'
}

function getFriendLevel(friend: any) {
  const level = Number.parseInt(String(friend?.level ?? ''), 10)
  if (!Number.isFinite(level) || level <= 0)
    return 0
  return level
}

function getFriendGold(friend: any) {
  const gold = Number.parseInt(String(friend?.gold ?? ''), 10)
  if (!Number.isFinite(gold) || gold < 0)
    return 0
  return gold
}

function formatFriendGold(value: unknown) {
  const gold = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(gold) || gold < 0)
    return '0'
  return formatGoldAmount(gold)
}

function getFriendAvatar(friend: any) {
  const direct = String(friend?.avatarUrl || friend?.avatar_url || '').trim()
  if (direct)
    return direct
  const uin = String(friend?.uin || '').trim()
  if (uin)
    return `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=100`
  return ''
}

function getFriendAvatarKey(friend: any) {
  const key = String(friend?.gid || friend?.uin || '').trim()
  return key || String(friend?.name || '').trim()
}

function canShowFriendAvatar(friend: any) {
  const key = getFriendAvatarKey(friend)
  if (!key)
    return false
  return !!getFriendAvatar(friend) && !avatarErrorKeys.value.has(key)
}

function handleFriendAvatarError(friend: any) {
  const key = getFriendAvatarKey(friend)
  if (!key)
    return
  avatarErrorKeys.value.add(key)
}

async function handleRemoveFromBlacklist(gid: number) {
  if (!currentAccountId.value)
    return
  await friendStore.toggleBlacklist(currentAccountId.value, gid)
}

async function refreshInteractRecords() {
  if (!currentAccountId.value)
    return
  await friendStore.fetchInteractRecords(currentAccountId.value)
}

function getInteractAvatar(record: any) {
  return String(record?.avatarUrl || '').trim()
}

function getInteractAvatarKey(record: any) {
  const key = String(record?.visitorGid || record?.key || record?.nick || '').trim()
  return key ? `interact:${key}` : ''
}

function canShowInteractAvatar(record: any) {
  const key = getInteractAvatarKey(record)
  if (!key)
    return false
  return !!getInteractAvatar(record) && !avatarErrorKeys.value.has(key)
}

function handleInteractAvatarError(record: any) {
  const key = getInteractAvatarKey(record)
  if (!key)
    return
  avatarErrorKeys.value.add(key)
}

function getInteractBadgeClass(actionType: number) {
  if (Number(actionType) === 1)
    return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
  if (Number(actionType) === 2)
    return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300'
  if (Number(actionType) === 3)
    return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
  return 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
}

function formatInteractTime(timestamp: number) {
  const ts = Number(timestamp) || 0
  if (!ts)
    return '--'

  const date = new Date(ts)
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  const minute = 60 * 1000
  const hour = 60 * minute

  if (diff >= 0 && diff < minute)
    return '刚刚'
  if (diff >= minute && diff < hour)
    return `${Math.floor(diff / minute)} 分钟前`

  const sameDay = now.getFullYear() === date.getFullYear()
    && now.getMonth() === date.getMonth()
    && now.getDate() === date.getDate()

  if (sameDay) {
    return `今天 ${date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })}`
  }

  if (now.getFullYear() === date.getFullYear()) {
    return `${date.getMonth() + 1}-${date.getDate()} ${date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })}`
  }

  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function normalizeKnownFriendGidSyncCooldownSec(value: number) {
  const v = Number.parseInt(String(value || ''), 10)
  if (!Number.isFinite(v) || v <= 0)
    return 600
  return Math.max(30, Math.min(86400, v))
}

function normalizeFriendsListCacheTtlSec(value: number) {
  const v = Number.parseInt(String(value || ''), 10)
  if (!Number.isFinite(v) || v <= 0)
    return 60
  return Math.max(10, Math.min(86400, v))
}

async function handleRemoveKnownFriendGid(friend: any, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return
  const gid = Number(friend?.gid) || 0
  const name = String(friend?.name || `GID ${gid}`).trim()
  confirmAction(
    `确定将 ${name} 移出同步列表吗？后续如果最近访客再次命中，这个 GID 仍可被自动同步回来。`,
    async () => {
      await friendStore.removeKnownFriendGid(currentAccountId.value!, gid)
      await refreshFriendsAfterKnownGidChange()
      toast.success(`已移出同步列表: ${name}`)
    },
  )
}

async function refreshFriendsAfterKnownGidChange() {
  if (!currentAccountId.value)
    return
  await friendStore.fetchFriends(currentAccountId.value, true)
}

async function handleSaveKnownFriendSettings() {
  if (!currentAccountId.value)
    return
  const cooldownSec = normalizeKnownFriendGidSyncCooldownSec(localKnownFriendGidSyncCooldownSec.value)
  const cacheTtlSec = normalizeFriendsListCacheTtlSec(localFriendsListCacheTtlSec.value)
  await friendStore.saveKnownFriendSettings(currentAccountId.value, {
    knownFriendGidSyncCooldownSec: cooldownSec,
    friendsListCacheTtlSec: cacheTtlSec,
  })
  toast.success('设置已保存')
}

async function handleRefreshKnownFriendSettings() {
  if (!currentAccountId.value)
    return
  await friendStore.fetchKnownFriendSettings(currentAccountId.value)
}

watch(knownFriendGidSyncCooldownSec, (val) => {
  localKnownFriendGidSyncCooldownSec.value = val
}, { immediate: true })

watch(friendsListCacheTtlSec, (val) => {
  localFriendsListCacheTtlSec.value = val
}, { immediate: true })

function parseBatchGids(input: string): number[] {
  const text = String(input || '').trim()
  if (!text)
    return []
  const gids: number[] = []
  const parts = text.split(GID_BATCH_SEPARATOR_RE).map(s => s.trim()).filter(Boolean)
  for (const part of parts) {
    const num = Number.parseInt(part, 10)
    if (Number.isFinite(num) && num > 0 && !gids.includes(num)) {
      gids.push(num)
    }
  }
  return gids
}

async function handleBatchAddKnownFriendGids() {
  if (!currentAccountId.value)
    return
  const gids = parseBatchGids(batchGidInput.value)
  if (gids.length === 0) {
    toast.error('请输入有效的 GID 列表')
    return
  }
  const result = await friendStore.batchAddKnownFriendGids(currentAccountId.value, gids)
  if (result.ok) {
    batchGidInput.value = ''
    showBatchAddGidModal.value = false
    await refreshFriendsAfterKnownGidChange()
    toast.success(`已批量添加 ${result.addedCount} 个 GID`)
  }
}
</script>

<template>
  <div class="min-w-0">
    <template v-if="scene === 'farm'">
      <FriendsPageHeader
        v-model:search-keyword="searchKeyword"
        :active-tab="activeTab"
        :friends-count="friends.length"
        :filtered-friends-count="filteredFriends.length"
        :blacklist-count="blacklist.length"
        :steal-blacklist-count="stealBlacklist.length"
        :interact-records-count="interactRecords.length"
        :filtered-interact-records-count="filteredInteractRecords.length"
      />

      <FriendsTabs
        v-model:active-tab="activeTab"
        :tabs="TABS"
        :blacklist-count="blacklist.length"
        :steal-blacklist-count="stealBlacklist.length"
      />

      <div v-if="showInitialLoading" class="flex justify-center py-12">
        <div class="i-svg-spinners-90-ring-with-bg text-4xl text-[var(--theme-primary)]" />
      </div>

      <div v-else-if="!currentAccountId" class="flex flex-col items-center justify-center gap-4 ui-card p-12 text-center text-[var(--text-3)]">
        <div class="i-carbon-user-offline text-4xl text-gray-400" />
        <div>
          <div class="text-lg text-gray-700 font-medium dark:text-gray-300">
            未登录账号
          </div>
          <div class="mt-1 text-sm text-gray-400">
            请先添加农场账号
          </div>
        </div>
      </div>

      <div v-else-if="currentAccountDisconnected && !hasAnyFriendData" class="flex flex-col items-center justify-center gap-4 ui-card p-12 text-center text-[var(--text-3)]">
        <div class="i-carbon-connection-signal-off text-4xl text-gray-400" />
        <div>
          <div class="text-lg text-gray-700 font-medium dark:text-gray-300">
            账号未登录
          </div>
          <div class="mt-1 text-sm text-gray-400">
            请先运行账号或检查网络连接
          </div>
        </div>
      </div>

      <template v-else>
        <div v-if="activeTab === 'friends'" class="space-y-4">
          <FriendsSyncSettings
            v-if="currentAccountId && isQqAccount"
            v-model:known-friend-gid-sync-cooldown-sec="localKnownFriendGidSyncCooldownSec"
            v-model:friends-list-cache-ttl-sec="localFriendsListCacheTtlSec"
            :known-friend-gid-count="knownFriendGidCount"
            :unsynced-gid-count="unsyncedGidCount"
            :loading="knownFriendSettingsLoading"
            :saving="knownFriendSettingsSaving"
            @open-gid-list="openGidListModal"
            @refresh-settings="handleRefreshKnownFriendSettings"
            @save-settings="handleSaveKnownFriendSettings"
            @open-batch-add="showBatchAddGidModal = true"
          />

          <div v-if="friends.length === 0" class="ui-card p-8 text-center text-[var(--text-3)]">
            <div class="i-carbon-user-multiple mx-auto mb-3 text-4xl text-gray-300" />
            <div class="text-base text-gray-700 font-medium dark:text-gray-200">
              暂无好友数据
            </div>
            <p class="mt-2 text-sm text-gray-400">
              可以先刷新好友列表，或等待最近访客为 QQ 账号补充新的 GID。
            </p>
          </div>

          <template v-else>
            <div class="flex flex-wrap items-center gap-2 rounded-lg bg-white p-3 shadow dark:bg-gray-800">
              <button
                v-for="filter in petFilters"
                :key="filter.key"
                class="rounded-full px-3 py-1 text-xs transition"
                :class="petFilter === filter.key
                  ? 'text-white'
                  : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'"
                :style="petFilter === filter.key ? { backgroundColor: 'var(--theme-primary)' } : {}"
                @click="petFilter = filter.key"
              >
                {{ filter.label }}
                <span v-if="hasPetState && filter.key !== 'all'" class="ml-1 opacity-75">
                  {{ filter.key === 'protect' ? protectDogCount : noGuardDogCount }}
                </span>
              </button>
              <span v-if="!hasPetState" class="text-xs text-gray-400">
                好友狗状态要等每日同步或进过对方农场后才会确认
              </span>
              <div class="flex-1" />
              <button
                class="rounded bg-gray-100 px-3 py-1.5 text-sm text-gray-600 transition dark:bg-gray-700 hover:bg-gray-200 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-600"
                :disabled="loading"
                @click="handleRefreshFriends"
              >
                <div v-if="loading" class="i-svg-spinners-90-ring-with-bg mr-1 inline-block align-text-bottom" />
                刷新列表
              </button>
            </div>

            <FriendsFriendList
              v-model:current-page="currentPage"
              :friends="paginatedFriends"
              :account-id="currentAccountId || ''"
              :total-friends="filteredFriends.length"
              :total-pages="totalPages"
              :page-size="pageSize"
              :blacklist-gid-set="blacklistGidSet"
              :steal-blacklist-gid-set="stealBlacklistGidSet"
              :known-friend-gid-set="knownFriendGidSet"
              :candidate-intimacy-by-gid="candidateIntimacyByGid"
              :expanded-friends="expandedFriends"
              :friend-lands="friendLands"
              :friend-lands-loading="friendLandsLoading"
              :is-qq-account="isQqAccount"
              :can-show-friend-avatar="canShowFriendAvatar"
              :get-friend-avatar="getFriendAvatar"
              :get-friend-level="getFriendLevel"
              :get-friend-gold="getFriendGold"
              :format-friend-gold="formatFriendGold"
              :get-friend-status-text="getFriendStatusText"
              :get-friend-status-hint="getFriendStatusHint"
              @toggle-friend="toggleFriend"
              @operate="handleOp"
              @toggle-blacklist="handleToggleBlacklist"
              @toggle-steal-blacklist="handleToggleStealBlacklist"
              @remove-known-friend-gid="handleRemoveKnownFriendGid"
              @friend-avatar-error="handleFriendAvatarError"
              @interaction-used="handleInteractionUsed"
              @delete-friend="handleDeleteFriend"
            />
          </template>
        </div>

        <div v-else-if="activeTab === 'blacklist'" class="space-y-4">
          <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                黑名单数量
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ blacklist.length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                好友总数
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ friends.length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                说明
              </div>
              <div class="mt-1 text-sm text-gray-700 font-medium dark:text-gray-200">
                自动偷菜与帮助会跳过这些好友
              </div>
            </div>
          </div>

          <div class="ui-card p-4">
            <p class="text-sm text-gray-500 dark:text-gray-400">
              加入黑名单的好友在自动偷菜和帮助时会被跳过。
            </p>
          </div>

          <div v-if="blacklist.length === 0" class="ui-card p-8 text-center text-[var(--text-3)]">
            <div class="i-carbon-list-blocked mx-auto mb-3 text-4xl text-gray-300" />
            <div class="text-base text-gray-700 font-medium dark:text-gray-200">
              暂无黑名单好友
            </div>
            <p class="mt-2 text-sm text-gray-400">
              被加入黑名单的好友会在自动偷菜和帮助时被跳过，只有明确不想互动的对象才建议放进来。
            </p>
          </div>

          <div v-else class="space-y-2">
            <div
              v-for="item in blacklist"
              :key="item.gid"
              class="flex items-center justify-between ui-card p-4"
            >
              <div class="flex items-center gap-3">
                <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 ring-1 ring-gray-100 dark:bg-gray-600 dark:ring-gray-700">
                  <img
                    v-if="item.avatarUrl"
                    :src="item.avatarUrl"
                    class="h-full w-full object-cover"
                    loading="lazy"
                    @error="($event.target as HTMLImageElement).style.display = 'none'"
                  >
                  <div v-else class="i-carbon-user text-gray-400" />
                </div>
                <div>
                  <span class="font-medium">{{ item.name || `GID:${item.gid}` }}</span>
                  <span class="ml-2 text-sm text-gray-400">({{ item.gid }})</span>
                </div>
              </div>
              <button
                class="rounded bg-red-100 px-3 py-1.5 text-sm text-red-600 dark:bg-red-900/30 hover:bg-red-200 dark:text-red-400 dark:hover:bg-red-900/50"
                @click="handleRemoveFromBlacklist(item.gid)"
              >
                移出黑名单
              </button>
            </div>
          </div>
        </div>

        <!-- 不偷的好友：只停自动偷菜；帮助、捣乱与手动偷取不受影响（设计档 §2.5）。 -->
        <div v-else-if="activeTab === 'stealblacklist'" class="space-y-4">
          <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                不偷名单人数
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ stealBlacklist.length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                好友总数
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ friends.length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                说明
              </div>
              <div class="mt-1 text-sm text-gray-700 font-medium dark:text-gray-200">
                自动偷菜会跳过这些好友
              </div>
            </div>
          </div>

          <div class="ui-card p-4">
            <p class="text-sm text-gray-500 dark:text-gray-400">
              不偷名单只影响自动偷菜：这些好友需要帮忙时照常帮、捣乱照常做，手动「偷取」按钮也不受该名单影响。
            </p>
          </div>

          <div v-if="stealBlacklist.length === 0" class="ui-card p-8 text-center text-[var(--text-3)]">
            <div class="i-carbon-list-checked mx-auto mb-3 text-4xl text-gray-300" />
            <div class="text-base text-gray-700 font-medium dark:text-gray-200">
              暂无「不偷」好友
            </div>
            <p class="mt-2 text-sm text-gray-400">
              在好友卡片上点「不偷此好友」即可加入；加入后只停自动偷菜，不影响帮助与捣乱。
            </p>
          </div>

          <div v-else class="space-y-2">
            <div
              v-for="item in stealBlacklist"
              :key="item.gid"
              class="flex items-center justify-between ui-card p-4"
            >
              <div class="flex items-center gap-3">
                <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 ring-1 ring-gray-100 dark:bg-gray-600 dark:ring-gray-700">
                  <img
                    v-if="item.avatarUrl"
                    :src="item.avatarUrl"
                    class="h-full w-full object-cover"
                    loading="lazy"
                    @error="($event.target as HTMLImageElement).style.display = 'none'"
                  >
                  <div v-else class="i-carbon-user text-gray-400" />
                </div>
                <div>
                  <span class="font-medium">{{ item.name || `GID:${item.gid}` }}</span>
                  <span class="ml-2 text-sm text-gray-400">({{ item.gid }})</span>
                </div>
              </div>
              <button
                class="rounded bg-amber-100 px-3 py-1.5 text-sm text-amber-700 dark:bg-amber-900/30 hover:bg-amber-200 dark:text-amber-300 dark:hover:bg-amber-900/50"
                @click="handleToggleStealBlacklist(item, $event)"
              >
                恢复偷取
              </button>
            </div>
          </div>
        </div>

        <!-- 密友：独立页签，面板自带概览条与刷新，不共用好友列表的空操作栏。 -->
        <div v-else-if="activeTab === 'closefriends'" class="space-y-4">
          <CloseFriendPanel />
        </div>

        <div v-else-if="activeTab === 'visitors'" class="space-y-4">
          <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                访客总数
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ interactRecords.length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                偷菜记录
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ interactRecords.filter(record => Number(record?.actionType) === 1).length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                帮忙记录
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ interactRecords.filter(record => Number(record?.actionType) === 2).length }}
              </div>
            </div>
            <div class="ui-subtle-panel px-4 py-3">
              <div class="text-xs text-gray-500 dark:text-gray-400">
                捣乱记录
              </div>
              <div class="mt-1 text-lg font-semibold">
                {{ interactRecords.filter(record => Number(record?.actionType) === 3).length }}
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-for="item in interactFilters"
              :key="item.key"
              class="rounded-full px-3 py-1 text-xs transition"
              :class="interactFilter === item.key
                ? 'text-white'
                : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'"
              :style="interactFilter === item.key ? { backgroundColor: 'var(--theme-primary)' } : {}"
              @click="interactFilter = item.key"
            >
              {{ item.label }}
            </button>
            <button
              class="rounded bg-gray-100 px-3 py-1.5 text-xs text-gray-600 transition disabled:cursor-not-allowed dark:bg-gray-700 hover:bg-gray-200 dark:text-gray-300 disabled:opacity-60 dark:hover:bg-gray-600"
              :disabled="interactLoading"
              @click="refreshInteractRecords"
            >
              {{ interactLoading ? '刷新中...' : '刷新' }}
            </button>
            <div class="text-xs text-gray-400">
              仅展示最近 50 条访客记录
            </div>
          </div>

          <div v-if="!!interactError" class="rounded-lg bg-red-50 px-4 py-6 text-center text-sm text-red-600 dark:bg-red-900/20 dark:text-red-300">
            {{ interactError }}
          </div>

          <div v-else-if="visibleInteractRecords.length === 0" class="ui-card p-8 text-center text-[var(--text-3)]">
            <div class="i-carbon-user-activity mx-auto mb-3 text-4xl text-gray-300" />
            <div class="text-base text-gray-700 font-medium dark:text-gray-200">
              暂无访客记录
            </div>
            <p class="mt-2 text-sm text-gray-400">
              有新访客后会同步展示在这里，QQ 账号也会用它补充已知 GID；如果这里长期为空，好友同步也会相对受限。
            </p>
          </div>

          <div v-else class="space-y-3">
            <div
              v-for="record in visibleInteractRecords"
              :key="record.key"
              class="flex items-start gap-3 ui-card p-4"
            >
              <div class="h-12 w-12 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 ring-1 ring-gray-100 dark:bg-gray-700 dark:ring-gray-600">
                <img
                  v-if="canShowInteractAvatar(record)"
                  :src="getInteractAvatar(record)"
                  class="h-full w-full object-cover"
                  loading="lazy"
                  @error="handleInteractAvatarError(record)"
                >
                <div v-else class="i-carbon-user-avatar text-xl text-gray-400" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="mb-1 flex flex-wrap items-center gap-2">
                  <span class="max-w-full truncate text-base text-gray-800 font-medium dark:text-gray-100">
                    {{ record.nick || `GID:${record.visitorGid}` }}
                  </span>
                  <span
                    class="rounded-full px-2 py-0.5 text-xs font-medium"
                    :class="getInteractBadgeClass(record.actionType)"
                  >
                    {{ record.actionLabel }}
                  </span>
                  <span v-if="record.level" class="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">
                    Lv.{{ record.level }}
                  </span>
                  <span v-if="record.visitorGid" class="text-xs text-gray-400">
                    GID {{ record.visitorGid }}
                  </span>
                </div>
                <div class="text-sm text-gray-600 dark:text-gray-300">
                  {{ record.actionDetail || record.actionLabel }}
                </div>
              </div>
              <div class="shrink-0 text-right text-xs text-gray-400">
                {{ formatInteractTime(record.serverTimeMs) }}
              </div>
            </div>

            <div v-if="filteredInteractRecords.length > visibleInteractRecords.length" class="text-center text-xs text-gray-400">
              仅展示最近 {{ visibleInteractRecords.length }} 条
            </div>
          </div>
        </div>
      </template>
    </template>

    <RanchSceneHost v-else view="friends" title="好友牧场" icon="i-carbon-user-multiple">
      <template #default="{ state, onRequest, onDirect }">
        <RanchFriendsPanel :state="state" @request="onRequest" @direct="onDirect" />
      </template>
    </RanchSceneHost>

    <ConfirmModal
      :show="showConfirm"
      :loading="confirmLoading"
      title="确认操作"
      :message="confirmMessage"
      @confirm="onConfirm"
      @close="!confirmLoading && (showConfirm = false)"
      @cancel="!confirmLoading && (showConfirm = false)"
    />

    <Teleport to="body">
      <div
        v-if="showBatchAddGidModal"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        @click.self="showBatchAddGidModal = false"
      >
        <div class="max-w-lg w-full rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
          <h3 class="mb-4 text-lg text-gray-800 font-semibold dark:text-gray-100">
            批量新增 GID
          </h3>
          <p class="mb-3 text-sm text-gray-500 dark:text-gray-400">
            支持一行一个或用逗号/空格分隔，自动去重
          </p>
          <textarea
            v-model="batchGidInput"
            rows="8"
            placeholder="每行一个 GID，或用逗号、空格分隔&#10;例如：&#10;12345678&#10;87654321&#10;或&#10;12345678, 87654321, 11111111"
            class="mb-4 w-full border border-gray-300 rounded-lg bg-white p-3 text-sm dark:border-gray-600 focus:border-[var(--theme-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--theme-primary)]"
          />
          <div class="flex justify-end gap-3">
            <button
              class="border border-gray-300 rounded-lg bg-white px-4 py-2 text-sm text-gray-700 transition dark:border-gray-600 dark:bg-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-600"
              @click="showBatchAddGidModal = false"
            >
              取消
            </button>
            <button
              class="rounded-lg px-4 py-2 text-sm text-white transition disabled:opacity-50"
              :disabled="knownFriendSettingsSaving || !batchGidInput.trim()"
              :style="{ backgroundColor: 'var(--theme-primary)' }"
              @click="handleBatchAddKnownFriendGids"
            >
              <div v-if="knownFriendSettingsSaving" class="i-svg-spinners-90-ring-with-bg mr-1 inline-block align-text-bottom" />
              确认添加
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="showGidListModal"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        @click.self="showGidListModal = false"
      >
        <div class="max-h-[80vh] max-w-2xl w-full flex flex-col rounded-lg bg-white shadow-xl dark:bg-gray-800">
          <div class="flex shrink-0 items-center justify-between border-b border-gray-200 p-4 dark:border-gray-700">
            <div>
              <h3 class="text-lg text-gray-800 font-semibold dark:text-gray-100">
                已导入的 GID 列表
              </h3>
              <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
                共 {{ knownFriendGidCount }} 个 GID，
                <span class="text-yellow-600 dark:text-yellow-400">已同步 {{ syncedGidCount }} 个</span>，
                <span class="text-red-600 dark:text-red-400">未同步 {{ unsyncedGidCount }} 个</span>
              </p>
            </div>
            <button
              class="rounded-lg p-2 text-gray-400 transition hover:bg-gray-100 dark:hover:bg-gray-700"
              @click="showGidListModal = false"
            >
              <div class="i-carbon-close text-xl" />
            </button>
          </div>

          <div class="shrink-0 border-b border-gray-200 p-4 dark:border-gray-700">
            <div class="flex gap-2">
              <input
                v-model="gidSearchKeyword"
                type="text"
                placeholder="搜索 GID..."
                class="flex-1 border border-gray-300 rounded-lg bg-white px-3 py-2 text-sm dark:border-gray-600 focus:border-[var(--theme-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--theme-primary)]"
              >
              <button
                class="shrink-0 rounded-lg bg-red-100 px-3 py-2 text-sm text-red-700 transition dark:bg-red-900/30 hover:bg-red-200 dark:text-red-400 disabled:opacity-50 dark:hover:bg-red-900/50"
                :disabled="knownFriendSettingsSaving || unsyncedGidCount === 0"
                @click="handleRemoveUnsyncedGids"
              >
                <div v-if="knownFriendSettingsSaving" class="i-svg-spinners-90-ring-with-bg mr-1 inline-block align-text-bottom" />
                删除未同步 ({{ unsyncedGidCount }})
              </button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto p-4">
            <div v-if="filteredKnownFriendGids.length === 0" class="py-8 text-center text-gray-500 dark:text-gray-400">
              暂无数据
            </div>
            <div v-else class="grid gap-2 lg:grid-cols-3 sm:grid-cols-2">
              <div
                v-for="item in filteredKnownFriendGids"
                :key="item.gid"
                class="flex items-center justify-between border rounded-lg p-2 transition"
                :class="[
                  item.synced
                    ? 'border-yellow-300 bg-yellow-50 dark:border-yellow-700/50 dark:bg-yellow-900/20'
                    : 'border-red-300 bg-red-50 dark:border-red-700/50 dark:bg-red-900/20',
                ]"
              >
                <div class="flex items-center gap-2">
                  <span
                    class="text-sm font-mono"
                    :class="item.synced ? 'text-yellow-700 dark:text-yellow-400' : 'text-red-700 dark:text-red-400'"
                  >
                    {{ item.gid }}
                  </span>
                  <span
                    v-if="item.synced"
                    class="rounded bg-yellow-200 px-1 py-0.5 text-xs text-yellow-700 dark:bg-yellow-800/50 dark:text-yellow-300"
                  >
                    已同步
                  </span>
                  <span
                    v-else
                    class="rounded bg-red-200 px-1 py-0.5 text-xs text-red-700 dark:bg-red-800/50 dark:text-red-300"
                  >
                    未同步
                  </span>
                </div>
                <button
                  class="rounded p-1 text-gray-400 transition hover:bg-gray-200 hover:text-red-500 dark:hover:bg-gray-700"
                  :disabled="knownFriendSettingsSaving"
                  @click="handleRemoveGidFromList(item.gid)"
                >
                  <div class="i-carbon-trash-can text-sm" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
