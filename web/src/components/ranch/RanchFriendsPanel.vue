<script setup lang="ts">
import type { RanchSceneCommand, RanchSceneFriendSummary } from '@/components/ranch/scene/types'
import type { RanchDirectRequest, RanchFriendRanch, RanchItem, RanchRequest, RanchState } from '@/utils/ranch'
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import api from '@/api'
import FriendListToolbar from '@/components/friends/FriendListToolbar.vue'
import FriendRowCard from '@/components/friends/FriendRowCard.vue'
import RanchSceneCanvas from '@/components/ranch/scene/RanchSceneCanvas.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAccountStore } from '@/stores/account'
import { useRanchStore } from '@/stores/ranch'
import { useToastStore } from '@/stores/toast'
import { formatQuantity, friendGrassLimit, friendGrassRoom, itemListLine } from '@/utils/ranch'

/**
 * 好友牧场面板。
 *
 * 好友详情走 store 的 fetchFriendRanch 单独读取，不进全局快照：列表和展开详情各存一份，
 * 同一时间只展开一位好友，切换时自动收起上一位；操作完成后只刷新这一位，不会把整页翻一次。
 * 所有写操作仍然只 emit request，由外层 RanchSceneHost 统一走 quote → execute，
 * 价格、限额和资源校验都在后端，页面不自己估算。
 */
const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{
  request: [payload: RanchRequest]
  direct: [payload: RanchDirectRequest]
}>()

const { currentAccountId } = storeToRefs(useAccountStore())
const ranchStore = useRanchStore()
const toast = useToastStore()

const keyword = ref('')
const ranchFilter = ref<'all' | 'actionable' | 'steal' | 'midwife' | 'help'>('all')

const friends = computed(() => props.state?.friends || [])
const listReady = computed(() => Array.isArray(props.state?.friends))

/** 已展开的好友详情，按 gid 缓存；只在这里存，避免覆盖全局快照。 */
const details = ref<Record<string, RanchFriendRanch>>({})
const detailErrors = ref<Record<string, string>>({})
const expandedGid = ref<string | null>(null)
const loadingGid = ref('')
/** 刚提交过操作的好友：等写请求结束后只刷新这一位。 */
const pendingGid = ref('')
const grassInputs = reactive<Record<string, number>>({})
/** 请求序号：切账号或连续展开时丢弃过期响应。 */
let detailRequest = 0
let alive = true

onBeforeUnmount(() => alive = false)

/**
 * 牧场拜访黑名单。后端巡查按这份名单跳过好友，「不是好友」被服务端拒绝的 GID 也会自动进来。
 * 名单与农场好友黑名单彼此独立：牧场好友本身就是按场景单独同步的另一批人。
 */
const blacklistGids = ref<number[]>([])
const blacklistedSet = computed(() => new Set(blacklistGids.value))
const showBlacklist = ref(false)
const toggling = ref('')
/** 名单读取态：失败时不冒充「空名单」，否则界面会让人以为黑名单被清空了。 */
const blacklistLoading = ref(false)
const blacklistError = ref('')

function isActionableRanchFriend(friend: any) {
  if (blacklistedSet.value.has(Number(friend.gid)))
    return false
  return Boolean(friend.stealLotCount > 0 || friend.canMidwife || friend.helpCount > 0)
}

const ranchFilterOptions = computed(() => {
  const active = friends.value.filter(f => !blacklistedSet.value.has(Number(f.gid)))
  return [
    { key: 'all', label: '全部好友', count: friends.value.length },
    { key: 'actionable', label: '可互动', count: active.filter(isActionableRanchFriend).length },
    { key: 'steal', label: '可偷', count: active.filter(f => Number(f.stealLotCount || 0) > 0).length },
    { key: 'midwife', label: '可帮生产', count: active.filter(f => !!f.canMidwife).length },
    { key: 'help', label: '可清理', count: active.filter(f => Number(f.helpCount || 0) > 0).length },
  ]
})

const visibleFriends = computed(() => {
  const list = friends.value.filter((friend) => {
    const blocked = blacklistedSet.value.has(Number(friend.gid))
    if (ranchFilter.value === 'actionable')
      return !blocked && isActionableRanchFriend(friend)
    if (ranchFilter.value === 'steal')
      return !blocked && Number(friend.stealLotCount || 0) > 0
    if (ranchFilter.value === 'midwife')
      return !blocked && !!friend.canMidwife
    if (ranchFilter.value === 'help')
      return !blocked && Number(friend.helpCount || 0) > 0
    return true
  })
  const text = keyword.value.trim().toLowerCase()
  if (!text)
    return list
  return list.filter(friend => friend.name.toLowerCase().includes(text) || friend.gid.includes(text))
})

function refreshRanchFriends() {
  const accountId = String(currentAccountId.value || '')
  if (!accountId)
    return
  void ranchStore.fetchView(accountId, 'friends')
}

function silentRefreshRanchFriends() {
  const accountId = String(currentAccountId.value || '')
  if (
    document.hidden
    || showBlacklist.value
    || !accountId
    || ranchStore.loading
    || ranchStore.acting
    || ranchStore.quoting
  ) {
    return
  }
  void ranchStore.fetchView(accountId, 'friends', {}, { silent: true })
}

// 牧场好友页在可见状态下定时无感刷新，不弹出读取提示条，静默更新可偷/可帮生产/可清理状态。
useIntervalFn(silentRefreshRanchFriends, 45_000)

/** 黑名单视图：能对上好友列表的补昵称头像，纯 GID 的兜底显示 GID。 */
const blacklistItems = computed(() => blacklistGids.value.map((gid) => {
  const friend = friends.value.find(entry => Number(entry.gid) === gid)
  return { gid, name: friend?.name || `GID:${gid}`, avatarUrl: friend?.avatarUrl || '' }
}))

function detailOf(gid: string) {
  return details.value[gid] || null
}

function collapse(gid: string) {
  if (expandedGid.value === gid)
    expandedGid.value = null
}

function collapseAll() {
  expandedGid.value = null
}

function grassRoomOf(detail: RanchFriendRanch | null) {
  return friendGrassRoom(detail?.feedMachine)
}

function grassLimitOf(detail: RanchFriendRanch | null) {
  return friendGrassLimit(detail)
}

/** 详情到手后把赠送数量重置为当前上限，避免沿用上一次的旧值。 */
function syncGrassInput(gid: string, detail: RanchFriendRanch | null) {
  const limit = grassLimitOf(detail)
  grassInputs[gid] = limit > 0 ? limit : 0
}

async function loadDetail(gid: string) {
  const accountId = String(currentAccountId.value || '')
  if (!accountId || !gid)
    return
  const request = ++detailRequest
  loadingGid.value = gid
  detailErrors.value = { ...detailErrors.value, [gid]: '' }
  const result = await ranchStore.fetchFriendRanch(accountId, gid)
  // 账号切走或又展开了别的卡片时，这份回包已经过期。
  if (!alive || request !== detailRequest || accountId !== String(currentAccountId.value || ''))
    return
  loadingGid.value = ''
  if (!result.ok || !result.ranch) {
    detailErrors.value = { ...detailErrors.value, [gid]: result.error || '读取好友牧场失败' }
    return
  }
  details.value = { ...details.value, [gid]: result.ranch }
  syncGrassInput(gid, result.ranch)
}

async function toggle(gid: string, event?: MouseEvent) {
  if (!gid)
    return
  if (expandedGid.value === gid) {
    collapse(gid)
    return
  }
  // 收起上一位后下方卡片整体上移：记录按钮位置，展开后把滚动条补回同一视点。
  const trigger = event?.currentTarget as HTMLElement | undefined
  const scrollEl = trigger?.closest('.custom-scrollbar') as HTMLElement | null
  const triggerTop = trigger?.getBoundingClientRect().top
  collapseAll()
  expandedGid.value = gid
  await nextTick()
  if (scrollEl && trigger && triggerTop !== undefined)
    scrollEl.scrollTop += trigger.getBoundingClientRect().top - triggerTop
  // 已有缓存时先展示旧数据，同时后台刷新一次，好友那边刚变化的产物也能跟上。
  await loadDetail(gid)
}

async function reloadDetail(gid: string) {
  if (expandedGid.value !== gid)
    return
  await loadDetail(gid)
}

/** 写请求结束后只刷新刚操作过的好友：acting 由 true 回到 false 即一次提交结束。 */
watch(() => ranchStore.acting, (acting, was) => {
  if (!was || acting)
    return
  const gid = pendingGid.value
  pendingGid.value = ''
  if (gid && expandedGid.value === gid)
    void loadDetail(gid)
})

function buildRanchTarget(
  gid: string,
  name: string,
  badge?: string,
  badgeTone: 'primary' | 'amber' | 'emerald' | 'sky' | 'danger' | 'muted' = 'primary',
) {
  const friend = friends.value.find(item => String(item.gid) === String(gid))
  const parts: string[] = []
  if (friend?.bigFarmLevel && friend.bigFarmLevel > 0)
    parts.push(`牧场 Lv.${friend.bigFarmLevel}`)
  parts.push(`GID ${gid}`)
  return {
    name: friend?.name || name,
    avatarUrl: friend?.avatarUrl || '',
    subtitle: parts.join(' · '),
    badge,
    badgeTone,
  }
}

function requestSteal(gid: string, name: string) {
  const friend = friends.value.find(item => String(item.gid) === String(gid))
  pendingGid.value = gid
  emit('request', {
    action: 'steal',
    input: { hostGid: gid },
    eyebrow: '牧场好友',
    icon: 'i-carbon-shopping-bag',
    tone: 'amber',
    target: buildRanchTarget(gid, name, friend?.stealLotCount ? `可偷 ${friend.stealLotCount} 批` : '货架偷取', 'amber'),
    title: '偷取牧场产物',
    note: '将按进入牧场时的实时可偷货架执行，每日可偷次数由服务端控制。',
  })
}

function requestProduce(gid: string, name: string) {
  pendingGid.value = gid
  emit('direct', {
    action: 'produceFriend',
    input: { hostGid: gid },
    title: `帮${name}的牧场生产`,
  })
}

function requestClean(gid: string, name: string) {
  const friend = friends.value.find(item => String(item.gid) === String(gid))
  const detail = detailOf(gid)
  const count = detail?.cleanableHazards || friend?.helpCount || 0
  pendingGid.value = gid
  emit('request', {
    action: 'cleanFriend',
    input: { hostGid: gid },
    eyebrow: '牧场好友',
    icon: 'i-carbon-clean',
    tone: 'success',
    target: buildRanchTarget(gid, name, count > 0 ? `可清理 ${count} 处` : '清理栏舍', 'emerald'),
    title: '清理好友栏舍',
    note: '只清理他人投放且允许清理的蚊子或便便，自己放的蚊子不会被清除。',
  })
}

function requestStroke(gid: string, name: string, ranchId: string, animalId: string | number, animalName: string) {
  pendingGid.value = gid
  emit('request', {
    action: 'stroke',
    input: { hostGid: gid, ranchId, animalId },
    eyebrow: '牧场好友 · 抚摸互动',
    icon: 'i-carbon-favorite',
    tone: 'sky',
    target: buildRanchTarget(gid, name, animalName, 'sky'),
    title: `抚摸${animalName}`,
    note: '抚摸有概率触发巨大变异，每日次数由服务端下发。',
  })
}

function requestMosquito(gid: string, name: string, ranchId: string, ranchName: string) {
  pendingGid.value = gid
  emit('request', {
    action: 'putMosquito',
    input: { hostGid: gid, ranchId },
    eyebrow: '牧场好友 · 对抗互动',
    icon: 'i-carbon-warning-alt',
    tone: 'danger',
    target: buildRanchTarget(gid, name, ranchName, 'danger'),
    title: `向${ranchName}放蚊子`,
    note: '会影响好友的牧场产出，每日次数与每栏上限由服务端控制。',
    danger: true,
  })
}

function requestGrass(gid: string, name: string) {
  const detail = detailOf(gid)
  const machine = detail?.feedMachine
  const count = Math.floor(Number(grassInputs[gid]) || 0)
  const limit = grassLimitOf(detail)
  if (!machine || count <= 0) {
    toast.error('请填写要赠送的牧草数量')
    return
  }
  if (count > limit) {
    toast.error(`最多可赠送 ${formatQuantity(String(limit))} 份牧草`)
    return
  }
  pendingGid.value = gid
  emit('request', {
    action: 'addGrass',
    input: { hostGid: gid, facilityId: machine.id, count },
    eyebrow: '牧场好友 · 赠送牧草',
    icon: 'i-carbon-wheat',
    tone: 'success',
    target: buildRanchTarget(gid, name, `牧草 ×${count}`, 'emerald'),
    title: '赠送牧草',
    note: '牧草从当前账号背包扣除，直接补进好友牧草机；机器已满或库存不足时服务端会拒绝。',
  })
}

function shelfText(shelf: { products: RanchItem[] }) {
  return shelf.products.length ? itemListLine(shelf.products) : '货架已空'
}

function friendSummaryOf(gid: string, canMidwife?: boolean): RanchSceneFriendSummary | null {
  const detail = detailOf(gid)
  if (!detail)
    return null
  return {
    strokeRemaining: detail.strokeRemaining,
    mosquitoRemaining: detail.mosquitoRemaining,
    cleanableHazards: detail.cleanableHazards,
    canSteal: detail.canSteal,
    canMidwife: Boolean(canMidwife),
    mosquitoRoomByRanch: Object.fromEntries(detail.ranches.map(row => [row.id, row.mosquitoRoom])),
  }
}

function onCanvasCommand(gid: string, name: string, payload: RanchSceneCommand) {
  const detail = detailOf(gid)
  const friend = friends.value.find(item => String(item.gid) === String(gid))
  if (!detail)
    return
  switch (payload.kind) {
    case 'friend-stroke': {
      const ranch = detail.ranches.find(row => row.id === payload.ranchId)
      const animal = ranch?.animals.find(item => item.id === payload.animalId)
      if (detail.strokeRemaining === 0 || (animal && (!animal.canStroke || animal.stroked))) {
        toast.info('今日剩余次数不足或当前不可操作')
        return
      }
      requestStroke(gid, name, payload.ranchId, payload.animalId, payload.animalName)
      return
    }
    case 'friend-steal': {
      if (!detail.canSteal) {
        toast.info('今日剩余次数不足或当前不可操作')
        return
      }
      requestSteal(gid, name)
      return
    }
    case 'friend-clean': {
      if (!detail.cleanableHazards) {
        toast.info('今日剩余次数不足或当前不可操作')
        return
      }
      requestClean(gid, name)
      return
    }
    case 'friend-produce': {
      if (!friend?.canMidwife) {
        toast.info('今日剩余次数不足或当前不可操作')
        return
      }
      requestProduce(gid, name)
      return
    }
    case 'friend-mosquito': {
      const ranch = detail.ranches.find(row => row.id === payload.ranchId)
      if (detail.mosquitoRemaining === 0 || (ranch && ranch.mosquitoRoom <= 0)) {
        toast.info('今日剩余次数不足或当前不可操作')
        return
      }
      requestMosquito(gid, name, payload.ranchId, payload.ranchName)
      return
    }
    default:
      return
  }
}

async function loadBlacklist() {
  const accountId = String(currentAccountId.value || '')
  if (!accountId || blacklistLoading.value)
    return
  blacklistLoading.value = true
  blacklistError.value = ''
  try {
    const { data } = await api.get('/api/ranch-friend-blacklist', {
      headers: { 'x-account-id': accountId },
      skipErrorToast: true,
    } as any)
    if (!data?.ok)
      throw new Error(data?.error || '牧场黑名单读取失败')
    blacklistGids.value = Array.isArray(data.data?.gids) ? data.data.gids.map((gid: any) => Number(gid)) : []
  }
  catch (cause: any) {
    // 失败时保留上一次读到的名单，只把错误显示出来供重试。
    blacklistError.value = cause?.response?.data?.error || cause?.message || '牧场黑名单读取失败'
  }
  finally {
    blacklistLoading.value = false
  }
}

/**
 * 加入/移出黑名单。
 * 显式传 blacklisted 而不是让后端按当前状态取反：并发或重复点击时取反会抖到相反结果。
 * 后端回包带最终状态与最新全量 gids，直接覆盖本地。
 */
async function toggleBlacklist(gid: string | number) {
  const target = Number(gid)
  const accountId = String(currentAccountId.value || '')
  if (!accountId || toggling.value)
    return
  const wanted = !blacklistedSet.value.has(target)
  toggling.value = String(target)
  try {
    const { data } = await api.post('/api/ranch-friend-blacklist/toggle', { gid: target, blacklisted: wanted }, {
      headers: { 'x-account-id': accountId },
      skipErrorToast: true,
    } as any)
    if (!data?.ok)
      throw new Error(data?.error || '操作失败')
    blacklistGids.value = Array.isArray(data.data?.gids) ? data.data.gids.map((item: any) => Number(item)) : []
    blacklistError.value = ''
    // 拉黑后这张卡片不能再展开，否则会出现「已拉黑但仍可操作」的矛盾状态。
    if (wanted)
      collapse(String(target))
    // 以服务端返回的最终状态为准，避免网络重试后本地提示与实际相反。
    const actual = data.data?.blacklisted === true
    toast.success(actual ? '已加入牧场黑名单，巡查不再拜访' : '已移出牧场黑名单')
  }
  catch (cause: any) {
    toast.error(cause?.response?.data?.error || cause?.message || '操作失败')
  }
  finally {
    toggling.value = ''
  }
}

onMounted(() => {
  void loadBlacklist()
})

// 切换账号时重读名单并清掉好友详情，避免把上一个账号的数据显示到新账号上。
watch(currentAccountId, () => {
  blacklistGids.value = []
  blacklistError.value = ''
  showBlacklist.value = false
  details.value = {}
  detailErrors.value = {}
  pendingGid.value = ''
  loadingGid.value = ''
  detailRequest++
  collapseAll()
  void loadBlacklist()
})
</script>

<template>
  <div class="space-y-3">
    <div v-if="!listReady" class="ui-card px-6 py-10 text-center text-sm text-[var(--text-3)]">
      好友牧场数据未下发，请点击刷新重新读取。
    </div>

    <template v-else>
      <FriendListToolbar
        v-model:keyword="keyword"
        placeholder="搜索好友昵称或 GID..."
        :show-search="!showBlacklist"
        :filters="showBlacklist ? [] : ranchFilterOptions"
        :active-filter="ranchFilter"
        :total-count="showBlacklist ? blacklistGids.length : friends.length"
        :filtered-count="showBlacklist ? blacklistItems.length : visibleFriends.length"
        :refreshing="showBlacklist ? blacklistLoading : ranchStore.loading"
        @update:active-filter="ranchFilter = $event as 'all' | 'actionable' | 'steal' | 'midwife' | 'help'"
        @refresh="showBlacklist ? loadBlacklist() : refreshRanchFriends()"
      >
        <template #extra>
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition"
            :class="showBlacklist
              ? 'text-[var(--on-primary)]'
              : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
            :style="showBlacklist ? { backgroundColor: 'var(--theme-primary)' } : {}"
            @click="showBlacklist = !showBlacklist"
          >
            <span>{{ showBlacklist ? '返回好友列表' : `牧场黑名单 (${blacklistGids.length})` }}</span>
          </button>
        </template>
      </FriendListToolbar>

      <template v-if="showBlacklist">
        <p class="ui-subtle-panel px-3 py-2 text-xs text-[var(--text-3)] leading-5">
          黑名单里的好友不会被自动巡查、偷取或清理；拜访时被服务端判定「不是好友」的对象也会自动加入。
        </p>
        <!-- 名单读取失败时不显示「黑名单为空」，否则会让人误以为已清空。 -->
        <div v-if="blacklistError" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-950/40 dark:text-red-300">
          <span>{{ blacklistError }}</span>
          <BaseButton variant="secondary" size="sm" :loading="blacklistLoading" @click="loadBlacklist()">
            重试
          </BaseButton>
        </div>
        <p v-else-if="blacklistLoading && !blacklistGids.length" class="px-3 py-6 text-center text-sm text-[var(--text-3)]">
          正在读取牧场黑名单…
        </p>
        <div v-else-if="!blacklistItems.length" class="ui-card px-6 py-10 text-center text-sm text-[var(--text-3)]">
          黑名单为空，在好友列表里点「拉黑」即可加入。
        </div>
        <div v-else class="space-y-2.5">
          <FriendRowCard
            v-for="row in blacklistItems"
            :key="row.gid"
            :name="row.name"
            :gid="row.gid"
            :avatar-url="row.avatarUrl"
          >
            <template #badges>
              <span class="rounded-full bg-red-50 px-2 py-0.5 text-[11px] text-red-600 dark:bg-red-950/40 dark:text-red-300">
                已拉黑
              </span>
            </template>
            <template #actions>
              <BaseButton
                variant="secondary"
                size="sm"
                :loading="toggling === String(row.gid)"
                @click="toggleBlacklist(row.gid)"
              >
                移出黑名单
              </BaseButton>
            </template>
          </FriendRowCard>
        </div>
      </template>

      <template v-else>
        <div v-if="!friends.length" class="ui-card px-6 py-10 text-center text-sm text-[var(--text-3)]">
          没有可访问的牧场好友。
        </div>
        <div v-else-if="!visibleFriends.length" class="ui-card px-6 py-8 text-center text-sm text-[var(--text-3)]">
          没有匹配当前筛选条件的好友。
        </div>

        <div v-else class="space-y-2.5">
          <FriendRowCard
            v-for="friend in visibleFriends"
            :key="friend.gid"
            :name="friend.name"
            :gid="friend.gid"
            :avatar-url="friend.avatarUrl"
            :dimmed="blacklistedSet.has(Number(friend.gid))"
            :clickable="!blacklistedSet.has(Number(friend.gid))"
            :expanded="expandedGid === friend.gid"
            @select="toggle(friend.gid, $event)"
          >
            <template #badges>
              <!-- 牧场等级来自后端名单：每日抚摸按它从高到低安排，卡片上标出来方便核对顺序。 -->
              <span
                v-if="friend.bigFarmLevel > 0"
                class="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                牧场 Lv.{{ friend.bigFarmLevel }}
              </span>
              <span
                v-if="blacklistedSet.has(Number(friend.gid))"
                class="rounded-full bg-red-50 px-2 py-0.5 text-[11px] text-red-600 dark:bg-red-950/40 dark:text-red-300"
              >
                已拉黑
              </span>
            </template>

            <template #meta>
              <!-- 巡查判据由后端整条下发，这里只做展示，不自行推断可偷/可帮生产/可清理。 -->
              <template v-if="!blacklistedSet.has(Number(friend.gid))">
                <span v-if="friend.stealLotCount" class="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                  可偷 {{ friend.stealLotCount }} 批
                </span>
                <span v-if="friend.canMidwife" class="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">
                  可帮生产{{ friend.midwifeCount ? ` ${friend.midwifeCount} 次` : '' }}
                </span>
                <span v-if="friend.helpCount" class="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                  可帮 {{ friend.helpCount }} 次
                </span>
                <span v-if="!friend.stealLotCount && !friend.canMidwife && !friend.helpCount" class="rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[11px] text-[var(--text-3)]">
                  暂无互动
                </span>
              </template>
            </template>

            <template #actions>
              <button
                type="button"
                class="h-8 rounded-lg bg-amber-100 px-2.5 text-xs font-medium text-amber-800 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-amber-900/30 dark:text-amber-300 dark:hover:bg-amber-900/50"
                :disabled="ranchStore.acting || ranchStore.quoting || blacklistedSet.has(Number(friend.gid)) || !friend.stealLotCount"
                :title="blacklistedSet.has(Number(friend.gid)) ? '已拉黑' : friend.stealLotCount ? `可偷 ${friend.stealLotCount} 批` : '当前没有可偷产物'"
                @click="requestSteal(friend.gid, friend.name)"
              >
                偷取{{ friend.stealLotCount ? ` ${friend.stealLotCount}` : '' }}
              </button>
              <button
                type="button"
                class="h-8 rounded-lg bg-sky-100 px-2.5 text-xs font-medium text-sky-700 transition hover:bg-sky-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-sky-900/30 dark:text-sky-300 dark:hover:bg-sky-900/50"
                :disabled="ranchStore.acting || ranchStore.quoting || blacklistedSet.has(Number(friend.gid)) || !friend.canMidwife"
                :title="blacklistedSet.has(Number(friend.gid)) ? '已拉黑' : friend.canMidwife ? '帮好友生产' : '当前没有可帮生产的动物'"
                @click="requestProduce(friend.gid, friend.name)"
              >
                帮生产{{ friend.canMidwife && friend.midwifeCount ? ` ${friend.midwifeCount}` : '' }}
              </button>
              <button
                type="button"
                class="h-8 rounded-lg bg-emerald-100 px-2.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-emerald-900/30 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
                :disabled="ranchStore.acting || ranchStore.quoting || blacklistedSet.has(Number(friend.gid)) || !friend.helpCount"
                :title="blacklistedSet.has(Number(friend.gid)) ? '已拉黑' : friend.helpCount ? `可清理 ${friend.helpCount} 次` : '当前没有可清理异常物'"
                @click="requestClean(friend.gid, friend.name)"
              >
                清理{{ friend.helpCount ? ` ${friend.helpCount}` : '' }}
              </button>
              <button
                type="button"
                class="h-8 rounded-lg px-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
                :class="blacklistedSet.has(Number(friend.gid))
                  ? 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600'
                  : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
                :disabled="toggling === friend.gid"
                @click="toggleBlacklist(friend.gid)"
              >
                {{ blacklistedSet.has(Number(friend.gid)) ? '移出黑名单' : '拉黑' }}
              </button>
              <button
                type="button"
                class="h-8 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-2.5 text-xs font-medium text-[var(--text-1)] transition hover:border-[color-mix(in_srgb,var(--theme-primary)_35%,var(--surface-border))] disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="blacklistedSet.has(Number(friend.gid))"
                @click="toggle(friend.gid, $event)"
              >
                {{ expandedGid === friend.gid ? '收起' : '查看牧场' }}
              </button>
            </template>

            <!-- 展开区：详情走单独接口，未拿到前不猜任何状态 -->
            <template #detail>
              <div v-if="loadingGid === friend.gid && !detailOf(friend.gid)" class="py-6 text-center text-xs text-gray-500">
                正在进入{{ friend.name }}的牧场…
              </div>
              <div v-else-if="detailErrors[friend.gid]" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-950/40 dark:text-red-300">
                <span>{{ detailErrors[friend.gid] }}</span>
                <BaseButton variant="secondary" size="sm" :loading="loadingGid === friend.gid" @click="reloadDetail(friend.gid)">
                  重试
                </BaseButton>
              </div>

              <template v-else-if="detailOf(friend.gid)">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    牧场 Lv.{{ detailOf(friend.gid)!.level }}
                  </span>
                  <span
                    v-if="detailOf(friend.gid)!.feedMachine"
                    class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300"
                  >
                    牧草机 {{ formatQuantity(detailOf(friend.gid)!.feedMachine!.count) }} / {{ formatQuantity(detailOf(friend.gid)!.feedMachine!.capacity) }}
                  </span>
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    今日抚摸剩余 {{ detailOf(friend.gid)!.strokeRemaining ?? '未下发' }} 次
                  </span>
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    今日放蚊剩余 {{ detailOf(friend.gid)!.mosquitoRemaining ?? '未下发' }} 次
                  </span>
                  <BaseButton variant="ghost" size="sm" :loading="loadingGid === friend.gid" @click="reloadDetail(friend.gid)">
                    刷新
                  </BaseButton>
                </div>

                <div
                  v-if="detailOf(friend.gid)!.scene"
                  class="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-1)] p-3 shadow-sm dark:bg-gray-800/80"
                >
                  <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2">
                      <span class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
                        <span class="i-carbon-sprout h-4 w-4" />
                      </span>
                      <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-[var(--text-1)]">
                          好友牧场实景
                        </p>
                        <p class="truncate text-[11px] text-[var(--text-3)]">
                          {{ detailOf(friend.gid)?.name || friend.name }}的栏舍、动物状态与闪耀漫步
                        </p>
                      </div>
                    </div>
                    <BaseButton
                      variant="secondary"
                      size="sm"
                      :loading="loadingGid === friend.gid"
                      :disabled="loadingGid === friend.gid || ranchStore.acting"
                      @click="reloadDetail(friend.gid)"
                    >
                      <span class="i-carbon-renew mr-1 h-3.5 w-3.5" />
                      刷新画面
                    </BaseButton>
                  </div>
                  <RanchSceneCanvas
                    :scene="detailOf(friend.gid)!.scene"
                    mode="friend"
                    :friend-name="detailOf(friend.gid)?.name || friend.name"
                    :loading="loadingGid === friend.gid"
                    :acting="ranchStore.acting"
                    :server-time="state?.serverTime || 0"
                    :scope-key="`friend:${friend.gid}`"
                    :friend-summary="friendSummaryOf(friend.gid, friend.canMidwife)"
                    @command="onCanvasCommand(friend.gid, friend.name, $event)"
                    @refresh="reloadDetail(friend.gid)"
                  />
                </div>
                <div
                  v-else
                  class="flex flex-wrap items-center justify-between gap-2 border border-amber-200 rounded-lg bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <span>重启后端后刷新可查看好友牧场实景</span>
                  <BaseButton variant="secondary" size="sm" :loading="loadingGid === friend.gid" @click="reloadDetail(friend.gid)">
                    刷新
                  </BaseButton>
                </div>

                <!-- 生涯统计是服务端长期累计值；对方没开放或查询失败时整行不出现。 -->
                <div v-if="detailOf(friend.gid)!.career" class="flex flex-wrap gap-2">
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    累计收获 {{ formatQuantity(detailOf(friend.gid)!.career!.harvest) }}
                  </span>
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    培养成熟 {{ formatQuantity(detailOf(friend.gid)!.career!.mature) }}
                  </span>
                  <span class="rounded-lg bg-gray-50 px-2 py-1 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                    累计偷取 {{ formatQuantity(detailOf(friend.gid)!.career!.steal) }}
                  </span>
                </div>

                <div class="flex flex-wrap items-center gap-2 border border-gray-200 rounded-lg px-2.5 py-2 dark:border-gray-700">
                  <span class="text-xs text-gray-600 dark:text-gray-300">
                    背包牧草 {{ formatQuantity(detailOf(friend.gid)!.grassAvailable) }}
                  </span>
                  <BaseInput
                    v-model.number="grassInputs[friend.gid]"
                    type="number"
                    :min="1"
                    :max="grassLimitOf(detailOf(friend.gid)) || 1"
                    class="w-24"
                    :disabled="!grassLimitOf(detailOf(friend.gid))"
                  />
                  <BaseButton
                    variant="primary"
                    size="sm"
                    :disabled="!grassLimitOf(detailOf(friend.gid))"
                    @click="requestGrass(friend.gid, friend.name)"
                  >
                    赠送牧草
                  </BaseButton>
                  <span v-if="!detailOf(friend.gid)!.feedMachine" class="text-[12px] text-gray-400">
                    对方还没有可用的牧草机
                  </span>
                  <span v-else-if="grassRoomOf(detailOf(friend.gid)) <= 0" class="text-[12px] text-gray-400">
                    对方牧草机已满
                  </span>
                  <span v-else-if="!grassLimitOf(detailOf(friend.gid))" class="text-[12px] text-gray-400">
                    背包牧草不足
                  </span>
                  <span v-else class="text-[12px] text-gray-400">
                    最多可送 {{ formatQuantity(String(grassLimitOf(detailOf(friend.gid)))) }} 份
                  </span>
                  <BaseButton
                    variant="primary"
                    size="sm"
                    :disabled="!friend.canMidwife"
                    :title="friend.canMidwife ? '' : '对方当前没有可帮生产的动物'"
                    @click="requestProduce(friend.gid, friend.name)"
                  >
                    帮忙生产
                  </BaseButton>
                  <BaseButton
                    variant="secondary"
                    size="sm"
                    :disabled="!detailOf(friend.gid)!.cleanableHazards"
                    @click="requestClean(friend.gid, friend.name)"
                  >
                    一键清理 {{ detailOf(friend.gid)!.cleanableHazards ? `(${detailOf(friend.gid)!.cleanableHazards})` : '' }}
                  </BaseButton>
                  <BaseButton
                    variant="secondary"
                    size="sm"
                    :disabled="!detailOf(friend.gid)!.canSteal"
                    @click="requestSteal(friend.gid, friend.name)"
                  >
                    一键偷取
                  </BaseButton>
                </div>

                <div v-if="!detailOf(friend.gid)!.ranches.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-6 text-center text-sm text-gray-500 dark:border-gray-700">
                  该好友尚未建造窝或棚。
                </div>

                <div class="grid gap-3 lg:grid-cols-2">
                  <div
                    v-for="row in detailOf(friend.gid)!.ranches"
                    :key="row.id"
                    class="border border-gray-200 rounded-lg p-3 dark:border-gray-700"
                  >
                    <div class="flex items-center gap-2">
                      <span class="i-fas-paw h-4 w-4 shrink-0" :style="{ color: 'var(--theme-primary)' }" />
                      <p class="min-w-0 flex-1 truncate text-sm font-medium">
                        {{ row.name }}
                      </p>
                      <span class="shrink-0 rounded bg-gray-50 px-1.5 py-0.5 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                        蚊子 {{ row.mosquitoes }} / {{ row.mosquitoLimit || '未配置' }}
                      </span>
                      <BaseButton
                        variant="outline"
                        size="sm"
                        :disabled="!(row.mosquitoRoom > 0) || detailOf(friend.gid)!.mosquitoRemaining === 0"
                        @click="requestMosquito(friend.gid, friend.name, row.id, row.name)"
                      >
                        放蚊子
                      </BaseButton>
                    </div>

                    <div v-if="row.animals.length" class="grid grid-cols-[repeat(auto-fill,minmax(116px,1fr))] mt-2.5 gap-2">
                      <div
                        v-for="animal in row.animals"
                        :key="`${row.id}-${animal.id}`"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 dark:border-gray-700"
                      >
                        <p class="truncate text-xs font-medium">
                          {{ animal.name }}
                        </p>
                        <p class="truncate text-[12px] text-gray-500">
                          {{ animal.stageName }} · 产物 {{ formatQuantity(animal.produceCount) }}
                        </p>
                        <BaseButton
                          variant="secondary"
                          size="sm"
                          class="mt-1.5 w-full"
                          :disabled="!animal.canStroke || animal.stroked || detailOf(friend.gid)!.strokeRemaining === 0"
                          @click="requestStroke(friend.gid, friend.name, row.id, animal.id, animal.name)"
                        >
                          {{ animal.stroked ? '今日已抚摸' : '抚摸' }}
                        </BaseButton>
                      </div>
                    </div>
                    <p v-else class="mt-2 text-xs text-gray-500">
                      {{ row.name }}里暂时没有动物。
                    </p>
                  </div>
                </div>

                <div class="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
                  <div class="flex items-center gap-2">
                    <span class="i-carbon-shopping-bag h-4 w-4 shrink-0 text-amber-500" />
                    <p class="min-w-0 flex-1 truncate text-sm font-medium">
                      货架产物
                    </p>
                    <span class="shrink-0 rounded bg-gray-50 px-1.5 py-0.5 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                      可偷 {{ detailOf(friend.gid)!.stealableShelves }} 个
                    </span>
                  </div>
                  <div
                    v-for="row in detailOf(friend.gid)!.ranches"
                    :key="`shelf-${row.id}`"
                    class="mt-2 space-y-1.5"
                  >
                    <div
                      v-for="shelf in row.shelves"
                      :key="`${row.id}-${shelf.slot}`"
                      class="flex items-center gap-2 rounded-lg bg-gray-50 px-2 py-1.5 text-xs dark:bg-gray-900/40"
                    >
                      <span class="shrink-0 text-gray-500">{{ row.name }} 架 {{ shelf.slot }}</span>
                      <span class="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">{{ shelfText(shelf) }}</span>
                      <span
                        v-if="shelf.canSteal"
                        class="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[12px] text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                      >
                        可偷
                      </span>
                    </div>
                  </div>
                  <p v-if="!detailOf(friend.gid)!.ranches.some(row => row.shelves.length)" class="mt-2 text-xs text-gray-500">
                    好友的货架上暂时没有产物。
                  </p>
                </div>
              </template>
            </template>
          </FriendRowCard>
        </div>
      </template>
    </template>
  </div>
</template>
