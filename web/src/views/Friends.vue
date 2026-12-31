<script setup lang="ts">
import type { ConfirmModalTarget } from '@/components/ConfirmModal.vue'
import type { FriendTabKey } from '@/components/friends/FriendsTabs.vue'
import { useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import api from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import CloseFriendPanel from '@/components/friends/CloseFriendPanel.vue'
import FriendListToolbar from '@/components/friends/FriendListToolbar.vue'
import FriendsFriendList from '@/components/friends/FriendsFriendList.vue'
import FriendsPageHeader from '@/components/friends/FriendsPageHeader.vue'
import FriendsSyncSettings from '@/components/friends/FriendsSyncSettings.vue'
import FriendsTabs from '@/components/friends/FriendsTabs.vue'
import RanchFriendsPanel from '@/components/ranch/RanchFriendsPanel.vue'
import RanchSceneHost from '@/components/ranch/RanchSceneHost.vue'
import { useAccountStore } from '@/stores/account'
import { useFriendStore } from '@/stores/friend'
import { useSceneStore } from '@/stores/scene'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'
import { formatGoldAmount } from '@/utils/number-format'

const GID_BATCH_SEPARATOR_RE = /[,，\s]+/

const accountStore = useAccountStore()
const friendStore = useFriendStore()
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
const confirmTitle = ref('确认操作')
const confirmMessage = ref('')
const confirmEyebrow = ref('')
const confirmIcon = ref('')
const confirmTone = ref<'primary' | 'danger' | 'success' | 'amber' | 'sky'>('primary')
const confirmTarget = ref<ConfirmModalTarget | null>(null)
const confirmButtonText = ref('确认执行')
const confirmType = ref<'primary' | 'danger' | 'success' | 'secondary'>('primary')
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

function confirmAction(
  msg: string,
  action: () => Promise<any>,
  options?: {
    title?: string
    eyebrow?: string
    icon?: string
    tone?: 'primary' | 'danger' | 'success' | 'amber' | 'sky'
    target?: ConfirmModalTarget | null
    type?: 'primary' | 'danger' | 'success' | 'secondary'
    confirmText?: string
  },
) {
  confirmTitle.value = options?.title || '确认操作'
  confirmMessage.value = msg
  confirmEyebrow.value = options?.eyebrow || ''
  confirmIcon.value = options?.icon || ''
  confirmTone.value = options?.tone || (options?.type === 'danger' ? 'danger' : options?.type === 'success' ? 'success' : 'primary')
  confirmTarget.value = options?.target || null
  confirmType.value = options?.type || 'primary'
  confirmButtonText.value = options?.confirmText || '确认执行'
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

// 保持后端返回的默认顺序，操作完事件消失后不重新排序引起列表跳动。
const sortedFriends = computed(() => friends.value)

const protectDogCount = computed(
  () => friends.value.filter((friend: any) => friend?.petState === 'protect').length,
)
const noGuardDogCount = computed(
  () => friends.value.filter((friend: any) => friend?.petState === 'none').length,
)
const hasPetState = computed(
  () => friends.value.some((friend: any) => friend?.petState && friend.petState !== 'unknown'),
)
const petFilterOptions = computed(() => petFilters.map(item => ({
  key: item.key,
  label: item.label,
  count: hasPetState.value && item.key !== 'all'
    ? (item.key === 'protect' ? protectDogCount.value : noGuardDogCount.value)
    : undefined,
})))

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

function silentRefreshFarmFriends() {
  if (
    document.hidden
    || scene.value !== 'farm'
    || activeTab.value !== 'friends'
    || !currentAccountId.value
    || !currentAccount.value?.running
    || loading.value
    || showConfirm.value
    || confirmLoading.value
  ) {
    return
  }
  void friendStore.fetchFriends(currentAccountId.value, true, { silent: true })
}

// 农场好友页在可见状态下定时无感刷新，及时同步已被他人抢走或新出现的可操作事件。
useIntervalFn(silentRefreshFarmFriends, 45_000)

const documentVisibility = useDocumentVisibility()
watch(documentVisibility, (state, prev) => {
  if (state === 'visible' && prev === 'hidden')
    silentRefreshFarmFriends()
})

watch(currentAccountId, (newId, oldId) => {
  expandedFriends.value.clear()
  if (oldId !== undefined && newId !== oldId) {
    friendStore.clearFriendData()
    statusStore.clearAccountScopedData()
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

function buildFarmFriendTarget(
  friend: any,
  friendId: string,
  badge?: string,
  badgeTone: ConfirmModalTarget['badgeTone'] = 'primary',
): ConfirmModalTarget {
  const name = String(friend?.name || friend?.remark || `GID ${friendId}`)
  const level = getFriendLevel(friend)
  const parts: string[] = []
  if (level > 0)
    parts.push(`农场 Lv.${level}`)
  parts.push(`GID ${friendId}`)
  return {
    name,
    avatarUrl: friend && canShowFriendAvatar(friend) ? getFriendAvatar(friend) : '',
    subtitle: parts.join(' · '),
    badge,
    badgeTone,
  }
}

async function handleOp(friendId: string, type: string, e: Event) {
  e.stopPropagation()
  if (!currentAccountId.value)
    return

  const friend = friends.value.find((item: any) => String(item?.gid ?? '') === String(friendId))
  const plant = friend?.plant || {}

  const opMeta: Record<string, {
    label: string
    icon: string
    tone: 'primary' | 'danger' | 'success' | 'amber' | 'sky'
    badgeTone: ConfirmModalTarget['badgeTone']
    badge?: string
    message: string
    confirmText: string
  }> = {
    steal: {
      label: '偷取作物',
      icon: 'i-carbon-shopping-bag',
      tone: 'sky',
      badgeTone: 'sky',
      badge: Number(plant.stealNum || 0) > 0 ? `可偷 ${plant.stealNum} 块` : undefined,
      message: '将进入好友农场并按当前成熟状态执行偷取，完成后自动更新按钮状态。',
      confirmText: '确认偷取',
    },
    water: {
      label: '帮忙浇水',
      icon: 'i-carbon-rain-drop',
      tone: 'sky',
      badgeTone: 'sky',
      badge: Number(plant.dryNum || 0) > 0 ? `缺水 ${plant.dryNum} 块` : undefined,
      message: '将帮好友给缺水地块浇水，照顾对方农田并获取互助经验。',
      confirmText: '确认浇水',
    },
    weed: {
      label: '帮忙除草',
      icon: 'i-carbon-sprout',
      tone: 'success',
      badgeTone: 'emerald',
      badge: Number(plant.weedNum || 0) > 0 ? `杂草 ${plant.weedNum} 块` : undefined,
      message: '将帮好友清理田间杂草，完成后自动同步状态。',
      confirmText: '确认除草',
    },
    bug: {
      label: '帮忙除虫',
      icon: 'i-carbon-clean',
      tone: 'amber',
      badgeTone: 'amber',
      badge: Number(plant.insectNum || 0) > 0 ? `害虫 ${plant.insectNum} 块` : undefined,
      message: '将帮好友清除田间害虫，完成后自动同步状态。',
      confirmText: '确认除虫',
    },
    helpHarvest: {
      label: '帮密友收获',
      icon: 'i-carbon-wheat',
      tone: 'success',
      badgeTone: 'emerald',
      badge: '密友特权',
      message: '将帮该密友收获已成熟的作物，果实归好友所有。',
      confirmText: '确认帮收',
    },
    helpPlant: {
      label: '帮密友播种',
      icon: 'i-carbon-sprout',
      tone: 'success',
      badgeTone: 'emerald',
      badge: '消耗背包种子',
      message: '帮种会消耗自己背包里的种子为密友空地播种，请确认是否继续。',
      confirmText: '确认帮种',
    },
  }

  if (type === 'bad') {
    confirmAction('将向好友农田放草或放虫，间隔较长且受每日次数限制，是否继续？', async () => {
      toast.info('已在捣乱中，间隔较长，请稍后返回好友土地查看')
      friendStore.operate(currentAccountId.value!, friendId, type)
      return { ok: true }
    }, {
      eyebrow: '农场好友 · 对抗互动',
      title: '对好友捣乱',
      icon: 'i-carbon-warning-alt',
      tone: 'danger',
      type: 'danger',
      target: buildFarmFriendTarget(friend, friendId, '放草 / 放虫', 'danger'),
      confirmText: '确认捣乱',
    })
  }
  else {
    const meta = opMeta[type] || {
      label: type,
      icon: 'i-carbon-checkmark-outline',
      tone: 'primary' as const,
      badgeTone: 'primary' as const,
      message: `确定对好友执行${type}操作吗？`,
      confirmText: '确认执行',
    }
    confirmAction(meta.message, async () => {
      const result = await friendStore.operate(currentAccountId.value!, friendId, type)
      if (result?.ok) {
        toast.success(result.message || `${meta.label}完成`)
      }
      else {
        toast.error(result?.message || `${meta.label}失败`)
      }
      return result
    }, {
      eyebrow: '农场好友',
      title: meta.label,
      icon: meta.icon,
      tone: meta.tone,
      type: meta.tone === 'success' ? 'success' : 'primary',
      target: buildFarmFriendTarget(friend, friendId, meta.badge, meta.badgeTone),
      confirmText: meta.confirmText,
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
  const gid = String(friend?.gid ?? '')
  confirmAction('删除后该好友将从游戏好友列表移除，并自动加入黑名单，不再自动访问。', async () => {
    const result = await friendStore.delFriend(currentAccountId.value!, gid)
    if (result.ok) {
      expandedFriends.value.delete(gid)
      toast.success(result.message || '删除好友成功')
    }
    else {
      toast.error(result.message || '删除好友失败')
    }
    return result
  }, {
    eyebrow: '农场好友 · 高风险操作',
    title: '删除游戏内好友',
    icon: 'i-carbon-trash-can',
    tone: 'danger',
    type: 'danger',
    target: buildFarmFriendTarget(friend, gid, '不可撤销', 'danger'),
    confirmText: '确认删除',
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
        v-if="activeTab !== 'friends'"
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
            <FriendListToolbar
              v-model:keyword="searchKeyword"
              placeholder="搜索好友昵称或 GID..."
              :filters="petFilterOptions"
              :active-filter="petFilter"
              :total-count="friends.length"
              :filtered-count="filteredFriends.length"
              :refreshing="loading"
              @update:active-filter="petFilter = $event as 'all' | 'protect' | 'none'"
              @refresh="handleRefreshFriends"
            >
              <template v-if="!hasPetState" #extra>
                <span class="text-xs text-[var(--text-3)]">
                  好友狗状态要等每日同步或进过对方农场后才会确认
                </span>
              </template>
            </FriendListToolbar>

            <div v-if="filteredFriends.length === 0" class="ui-card p-8 text-center text-sm text-[var(--text-3)]">
              没有匹配的好友。
            </div>

            <FriendsFriendList
              v-else
              v-model:current-page="currentPage"
              :friends="paginatedFriends"
              :account-id="currentAccountId || ''"
              :total-friends="filteredFriends.length"
              :total-pages="totalPages"
              :page-size="pageSize"
              :blacklist-gid-set="blacklistGidSet"
              :steal-blacklist-gid-set="stealBlacklistGidSet"
              :known-friend-gid-set="knownFriendGidSet"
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
              class="rounded-full px-3 py-1 text-xs font-medium transition"
              :class="interactFilter === item.key
                ? 'text-[var(--on-primary)]'
                : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
              :style="interactFilter === item.key ? { backgroundColor: 'var(--theme-primary)' } : {}"
              @click="interactFilter = item.key"
            >
              {{ item.label }}
            </button>
            <button
              class="border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-2)] transition disabled:cursor-not-allowed hover:border-[color-mix(in_srgb,var(--theme-primary)_30%,var(--surface-border))] hover:text-[var(--text-1)] disabled:opacity-60"
              :disabled="interactLoading"
              @click="refreshInteractRecords"
            >
              {{ interactLoading ? '刷新中...' : '刷新' }}
            </button>
            <div class="text-xs text-[var(--text-3)]">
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
      :eyebrow="confirmEyebrow"
      :icon="confirmIcon"
      :tone="confirmTone"
      :target="confirmTarget"
      :title="confirmTitle"
      :message="confirmMessage"
      :type="confirmType"
      :confirm-text="confirmButtonText"
      @confirm="onConfirm"
      @close="!confirmLoading && (showConfirm = false)"
      @cancel="!confirmLoading && (showConfirm = false)"
    />

    <Teleport to="body">
      <Transition name="unified-confirm-modal">
        <div
          v-if="showBatchAddGidModal"
          class="unified-confirm-overlay"
          @click.self="showBatchAddGidModal = false"
        >
          <div class="unified-confirm-dialog unified-confirm-dialog--wide" role="dialog" aria-modal="true" data-tone="primary">
            <div class="unified-confirm-body">
              <div class="unified-confirm-header">
                <div class="unified-confirm-icon">
                  <div class="i-carbon-user-follow" />
                </div>
                <div class="unified-confirm-heading">
                  <span class="unified-confirm-eyebrow">农场好友 · 同步设置</span>
                  <h3 class="unified-confirm-title">
                    批量新增 GID
                  </h3>
                  <p class="unified-confirm-message unified-confirm-message--compact">
                    支持一行一个或用逗号、空格分隔，系统会自动去重。
                  </p>
                </div>
                <button
                  type="button"
                  class="unified-confirm-close"
                  aria-label="关闭"
                  @click="showBatchAddGidModal = false"
                >
                  <span class="i-carbon-close" />
                </button>
              </div>
              <textarea
                v-model="batchGidInput"
                rows="7"
                placeholder="每行一个 GID，或用逗号、空格分隔&#10;例如：&#10;12345678&#10;87654321&#10;或&#10;12345678, 87654321, 11111111"
                class="mt-4 w-full border border-[var(--surface-border)] rounded-xl bg-[var(--surface-inset)] p-3 text-sm text-[var(--text-1)] font-mono focus:border-[var(--theme-primary)] focus:outline-none focus:shadow-[0_0_0_2px_color-mix(in_srgb,var(--theme-primary)_20%,transparent)]"
              />
            </div>
            <div class="unified-confirm-footer">
              <button
                type="button"
                class="unified-confirm-btn unified-confirm-btn--cancel"
                @click="showBatchAddGidModal = false"
              >
                取消
              </button>
              <button
                type="button"
                class="unified-confirm-btn unified-confirm-btn--primary"
                :disabled="knownFriendSettingsSaving || !batchGidInput.trim()"
                @click="handleBatchAddKnownFriendGids"
              >
                <span v-if="knownFriendSettingsSaving" class="i-svg-spinners-ring-resize animate-spin text-sm" />
                <span>确认添加</span>
              </button>
            </div>
          </div>
        </div>
      </Transition>

      <Transition name="unified-confirm-modal">
        <div
          v-if="showGidListModal"
          class="unified-confirm-overlay"
          @click.self="showGidListModal = false"
        >
          <div class="unified-confirm-dialog unified-confirm-dialog--xl" role="dialog" aria-modal="true" data-tone="primary">
            <div class="unified-confirm-body flex min-h-0 flex-1 flex-col">
              <div class="unified-confirm-header shrink-0">
                <div class="unified-confirm-icon">
                  <div class="i-carbon-list-boxes" />
                </div>
                <div class="unified-confirm-heading">
                  <span class="unified-confirm-eyebrow">农场好友 · 同步清单</span>
                  <h3 class="unified-confirm-title">
                    已导入的 GID 列表
                  </h3>
                  <p class="unified-confirm-message unified-confirm-message--compact tabular-nums">
                    共 {{ knownFriendGidCount }} 个 GID ·
                    <span class="font-medium text-emerald-600 dark:text-emerald-400">已同步 {{ syncedGidCount }}</span> ·
                    <span class="font-medium text-rose-600 dark:text-rose-400">未同步 {{ unsyncedGidCount }}</span>
                  </p>
                </div>
                <button
                  type="button"
                  class="unified-confirm-close"
                  aria-label="关闭"
                  @click="showGidListModal = false"
                >
                  <span class="i-carbon-close" />
                </button>
              </div>

              <div class="mt-4 flex shrink-0 gap-2">
                <input
                  v-model="gidSearchKeyword"
                  type="text"
                  placeholder="搜索 GID..."
                  class="flex-1 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-inset)] px-3 py-2 text-sm text-[var(--text-1)] focus:border-[var(--theme-primary)] focus:outline-none focus:shadow-[0_0_0_2px_color-mix(in_srgb,var(--theme-primary)_20%,transparent)]"
                >
                <button
                  type="button"
                  class="shrink-0 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600 transition dark:bg-rose-950/40 hover:bg-rose-100 dark:text-rose-300 disabled:opacity-45 dark:hover:bg-rose-950/60"
                  :disabled="knownFriendSettingsSaving || unsyncedGidCount === 0"
                  @click="handleRemoveUnsyncedGids"
                >
                  <span v-if="knownFriendSettingsSaving" class="i-svg-spinners-ring-resize mr-1 inline-block animate-spin align-text-bottom" />
                  删除未同步 ({{ unsyncedGidCount }})
                </button>
              </div>

              <div class="mt-3.5 min-h-0 flex-1 overflow-y-auto pr-0.5">
                <div v-if="filteredKnownFriendGids.length === 0" class="py-10 text-center text-sm text-[var(--text-3)]">
                  暂无匹配的 GID
                </div>
                <div v-else class="grid gap-2 lg:grid-cols-3 sm:grid-cols-2">
                  <div
                    v-for="item in filteredKnownFriendGids"
                    :key="item.gid"
                    class="flex items-center justify-between border rounded-xl px-2.5 py-2 transition"
                    :class="[
                      item.synced
                        ? 'border-emerald-200/80 bg-emerald-50/70 dark:border-emerald-800/50 dark:bg-emerald-950/25'
                        : 'border-rose-200/80 bg-rose-50/70 dark:border-rose-800/50 dark:bg-rose-950/25',
                    ]"
                  >
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span
                        class="truncate text-xs font-semibold font-mono"
                        :class="item.synced ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'"
                      >
                        {{ item.gid }}
                      </span>
                      <span
                        class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                        :class="item.synced
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'"
                      >
                        {{ item.synced ? '已同步' : '未同步' }}
                      </span>
                    </div>
                    <button
                      type="button"
                      class="rounded-lg p-1 text-[var(--text-3)] transition hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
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
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped src="@/styles/confirm-dialog.css"></style>
