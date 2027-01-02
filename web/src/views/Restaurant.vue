<script setup lang="ts">
import type { RestaurantPage, RestaurantSection } from '@/stores/restaurant'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import FriendListToolbar from '@/components/friends/FriendListToolbar.vue'
import FriendRowCard from '@/components/friends/FriendRowCard.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import RestaurantTaskPanel from '@/components/RestaurantTaskPanel.vue'
import RestaurantDecorRoom from '@/components/RestaurantDecorRoom.vue'
import RestaurantSceneCanvas from '@/components/restaurant/scene/RestaurantSceneCanvas.vue'
import { useDiamondBalance } from '@/composables/useDiamondBalance'
import { useSceneLogs } from '@/composables/useSceneLogs'
import catalogData from '@/data/restaurantCatalog.json'
import { getPlatformLabel, useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'
import { groupOpeningTasksByDay } from '@/utils/restaurant-opening'
import { createRestaurantOverviewLogSync } from '@/utils/restaurant-overview-sync'
import { resolveRestaurantCurrencyCounts } from '@/utils/restaurant-currency'
import { candidateCountdown, formatEmployeeRemaining, formatStaffCountdown } from '@/utils/restaurant-candidate-display'
import { decorBuffDisplay, tuitionPercent } from '@/utils/restaurant-career-display'
import { filterDecorCatalogItems, isDiamondDecorItem, type DecorQuickFilter } from '@/utils/restaurant-decor-ux'
import {
  getEmployeeTrustOptionPreview,
  getTrustCheckCostSummary,
  getTrustCheckSettledSummary,
  pickEmployeeTrustCheckView,
} from '@/utils/restaurant-trust-check'
import { formatRuntimeLogClock, runtimeLogRowClass } from '@/utils/runtime-log'

const props = defineProps<{ page: RestaurantPage }>()

interface SectionTab { key: RestaurantSection, label: string, icon: string }

const TABS: SectionTab[] = [
  { key: 'overview', label: '概览', icon: 'i-carbon-dashboard' },
  { key: 'personal', label: '个人', icon: 'i-carbon-sprout' },
  { key: 'decor', label: '装修', icon: 'i-carbon-home' },
  { key: 'recipes', label: '菜谱', icon: 'i-carbon-book' },
  { key: 'warehouse', label: '仓库', icon: 'i-carbon-cube' },
  { key: 'mall', label: '商城', icon: 'i-carbon-shopping-cart' },
  { key: 'work', label: '工作', icon: 'i-carbon-user-multiple' },
  { key: 'friends', label: '好友', icon: 'i-carbon-user-avatar' },
  { key: 'myTasks', label: '我的任务', icon: 'i-carbon-task' },
  { key: 'opening', label: '开业大吉', icon: 'i-carbon-gift' },
  { key: 'battlePass', label: '爆单计划', icon: 'i-carbon-growth' },
]
// 侧栏入口（page）到页内分区的归属；第一个是进入该页时的默认分区。
const PAGE_SECTIONS: Record<RestaurantPage, RestaurantSection[]> = {
  overview: ['overview'],
  personal: ['personal', 'decor', 'warehouse', 'work', 'myTasks'],
  friends: ['friends'],
  activity: ['opening', 'battlePass'],
  mall: ['mall'],
  recipes: ['recipes'],
}

const CATALOG: any = catalogData
const CUISINES = Object.entries(CATALOG.cuisines || {}).map(([id, name]) => ({ id: Number(id), name: String(name) }))
const CUISINE_OPTIONS = CUISINES.map(c => ({ label: c.name, value: c.id }))
const AVATAR_OPTIONS = [
  { label: '默认形象 1', value: 1 },
  { label: '默认形象 2', value: 2 },
]
const STAFF_ROLE_OPTIONS = [
  { label: '厨师', value: 1 },
  { label: '服务员', value: 2 },
  { label: '安保', value: 3 },
]
const TRUST_SENDER_OPTIONS: Array<{ label: string, value: 1 | 2 }> = [
  { label: '认真工作', value: 1 },
  { label: '划水摸鱼', value: 2 },
]
const TRUST_RECEIVER_OPTIONS: Array<{ label: string, value: 1 | 2 }> = [
  { label: '信任该员工', value: 1 },
  { label: '检查该员工', value: 2 },
]
const ITEM_NAMES: Record<string, string> = Object.fromEntries(Object.entries(CATALOG.items || {}).map(([id, meta]: [string, any]) => [id, String(meta?.name || '')]))
const RECIPE_STATUS_NAMES: Record<number, string> = { 0: '未掌握', 1: '待研发', 2: '已掌握', 3: '等级不足', 4: '研发中' }
const ITEM_ICONS: Record<string, string> = {
  '1001': '/restaurant-assets/items/1001.png',
  '1004': '/restaurant-assets/items/1004.png',
  '1034': '/restaurant-assets/items/1034.png',
  '1035': '/restaurant-assets/items/1035.png',
  '1036': '/restaurant-assets/items/1036.png',
  '1060': '/restaurant-assets/items/1060.svg',
  '1061': '/restaurant-assets/items/1061.svg',
  '1104': '/restaurant-assets/items/1104.png',
  '6020': '/restaurant-assets/items/6020.png',
  '6021': '/restaurant-assets/items/6021.png',
  '6022': '/restaurant-assets/items/6022.png',
  '6023': '/restaurant-assets/items/6023.png',
  '80041': '/restaurant-assets/items/80041.png',
  '80042': '/restaurant-assets/items/80042.png',
  '80043': '/restaurant-assets/items/80043.png',
  '101408': '/restaurant-assets/items/101408.svg',
  '101409': '/restaurant-assets/items/101408.svg',
  '101410': '/restaurant-assets/items/101408.svg',
  '101665': '/restaurant-assets/items/101665.svg',
  '101666': '/restaurant-assets/items/101665.svg',
  '101667': '/restaurant-assets/items/101665.svg',
  '101670': '/restaurant-assets/items/101665.svg',
  '101671': '/restaurant-assets/items/101665.svg',
  '390001': '/restaurant-assets/items/390001.png',
  '390002': '/restaurant-assets/items/390002.png',
  '390003': '/restaurant-assets/items/390003.png',
  '390004': '/restaurant-assets/items/390004.png',
  '390005': '/restaurant-assets/items/390005.png',
  '390006': '/restaurant-assets/items/390006.png',
}

const toast = useToastStore()
const restaurant = useRestaurantStore()
const { state, loading, busy, error, visit, layoutPreview, serverOffsetMs } = storeToRefs(restaurant)
const accountStore = useAccountStore()
const { currentAccountId, currentAccount } = storeToRefs(accountStore)
const statusStore = useStatusStore()
const { status, currentStatusReady, realtimeConnected } = storeToRefs(statusStore)
const failedAvatar = ref('')

const subTabs = computed(() => TABS.filter(tab => PAGE_SECTIONS[props.page].includes(tab.key)))
const section = ref<RestaurantSection>(PAGE_SECTIONS[props.page][0]!)
const sectionOptions = computed(() => subTabs.value.map(tab => ({ value: tab.key, label: tab.label, icon: tab.icon })))
const sectionModel = computed<string | number>({
  get: () => section.value,
  set: value => selectSection(String(value)),
})
const isOnline = computed(() => currentStatusReady.value && !!status.value?.connection?.connected)

const createForm = reactive({ name: '', cuisineId: 2, avatar: 1 })
const restockCounts = reactive<Record<number, string>>({})
const replaceSelection = reactive<Record<number, number>>({})
const hireRoles = reactive<Record<string, number>>({})
function candidateRoleKey(candidate: any): string {
  if (Number(candidate?.staffCfgId) > 0)
    return `cfg:${candidate.staffCfgId}`
  return `uid:${String(candidate?.person?.uid || candidate?.name || '')}`
}
function defaultCandidateRole(candidate: any): number {
  const scopeRole = Number((candidate?.buffs || []).find((b: any) => Number(b?.scopeRole) > 0)?.scopeRole || 0)
  if ([1, 2, 3].includes(scopeRole))
    return scopeRole
  return Number(candidate?.workingJob || 2)
}
const failedAvatars = reactive<Record<string, boolean>>({})
const failedImages = reactive<Record<string, boolean>>({})

const nowMs = ref(Date.now())
const effectiveNowMs = computed(() => nowMs.value + serverOffsetMs.value)
let ticker: ReturnType<typeof setInterval> | null = null

const recipeKind = ref<'main' | 'side'>('main')
const recipeCuisine = ref<'all' | number>('all')
const detailDish = ref<any>(null)
const decorTab = ref<'build' | 'skin'>('build')
const buildCategory = ref('全部')
const decorSearch = ref('')
const decorQuickFilter = ref<DecorQuickFilter>('all')
const selectedFurniture = ref<any>(null)
watch(decorTab, () => {
  buildCategory.value = '全部'
  decorSearch.value = ''
  selectedFurniture.value = null
})
const trialSelections = reactive<Record<number, number[]>>({})
const mallSlot = ref<number>(8)
const mallQuantities = reactive<Record<number, string>>({})

const displayName = computed(() => {
  const account = currentAccount.value
  const live = currentStatusReady.value ? status.value?.status?.name : ''
  return live || account?.nick || account?.name || '我的餐厅'
})
const avatar = computed(() => {
  const account = currentAccount.value
  const live = currentStatusReady.value ? String(status.value?.status?.avatarUrl || '').trim() : ''
  return live || String(account?.avatar || '').trim()
})
const platformLabel = computed(() => getPlatformLabel(currentAccount.value?.platform))
watch(avatar, () => { failedAvatar.value = '' })
const claimableTasks = computed(() => (state.value?.tasks || []).filter((t: any) => t.canClaim).length)
const ITEM_EMOJI: Record<string, string> = { '1004': '💎', '1034': '🪙', '1035': '⏱️', '1036': '🎫', '80041': '🥡' }
const CURRENCY_DEFS = [
  { id: 1034, name: '美食金币', icon: '/restaurant-assets/items/1034.png', emoji: '🪙', duration: false },
  { id: 1036, name: '厨神券', icon: '/restaurant-assets/items/1036.png', emoji: '🎫', duration: false },
  { id: 1004, name: '钻石', icon: '/restaurant-assets/items/1004.png', emoji: '💎', duration: false },
  { id: 1035, name: '时钟', icon: '/restaurant-assets/items/1035.png', emoji: '⏱️', duration: true },
]
const { diamond, refresh: refreshDiamond } = useDiamondBalance()
const assetTiles = computed(() => resolveRestaurantCurrencyCounts(CURRENCY_DEFS, state.value?.bagError ? null : state.value?.bag ?? null, diamond.value).map(item => ({
  ...item,
  display: item.count === null ? '—' : item.duration ? formatDurationSec(item.count) : fmt(item.count),
})))
const RESTAURANT_LOG_LIMIT = 30
const { entries: restaurantLogs, loading: logsLoading, refresh: loadRestaurantLogs, bindContainer: bindLogContainer, onScroll: onLogScroll } = useSceneLogs('restaurant', RESTAURANT_LOG_LIMIT, { enabled: props.page === 'overview' })
// 快照刷新时顺带刷新钻石（接口自带 30s 节流），余额与页面数据同步变化。
// 新日志平时靠实时推送合并；推送断开时随快照补拉一次，避免面板停在旧记录上（仅概览页有日志面板）。
watch(() => state.value?.fetchedAt, () => {
  void refreshDiamond()
  if (!realtimeConnected.value && section.value === 'overview')
    void loadRestaurantLogs()
})
const mallBalances = computed(() => assetTiles.value.filter(item => item.id !== 1035))
const opening = computed(() => state.value?.opening || null)
const battlePass = computed(() => state.value?.battlePass || null)
const openingDayExpanded = reactive<Record<string, boolean>>({})
const openingDayGroups = computed(() => groupOpeningTasksByDay(opening.value?.tasks || []))
function isOpeningDayExpanded(group: any): boolean {
  const override = openingDayExpanded[group.key]
  return typeof override === 'boolean' ? override : !group.complete
}
function toggleOpeningDay(group: any) {
  openingDayExpanded[group.key] = !isOpeningDayExpanded(group)
}
watch([() => currentAccountId.value, () => opening.value?.activityId], () => {
  for (const key of Object.keys(openingDayExpanded))
    delete openingDayExpanded[key]
})
// 个人页餐厅生涯直接调用官方实时接口 CareerInfoGet(scene=3)，不依赖概览快照缓存。
const liveCareer = ref<any>(null)
const liveCareerError = ref('')
const liveCareerLoading = ref(false)
const career = computed<any>(() => liveCareer.value || state.value?.career || null)
const liveBag = ref<any>(null)
const bagLoading = ref(false)
const useTargetItem = ref<any>(null)
const useTargetGid = ref('')
const useTargetBusy = ref(false)
const warehouseItems = computed<any[]>(() => {
  const source = liveBag.value?.items?.length
    ? liveBag.value.items
    : (state.value?.bag?.items || [])
  return source.map((item: any) => {
    const id = Number(item.itemId || 0)
    const meta = (CATALOG.items || {})[String(id)] || {}
    return {
      ...item,
      icon: item.icon || itemIcon(id),
      desc: item.desc || meta.desc || '',
      effectDesc: item.effectDesc || meta.effectDesc || '',
      canUse: item.canUse !== undefined ? !!item.canUse : Number(meta.canUse) === 1,
      realCount: Number(item.realCount ?? item.count ?? 0),
    }
  })
})

let accountGeneration = 0
watch(currentAccountId, (next, prev) => {
  accountGeneration++
  liveCareer.value = liveBag.value = null
  liveCareerLoading.value = bagLoading.value = false
  resignPreview.value = dismissPreview.value = trustCheck.value = detailDish.value = selectedFurniture.value = null
  if (!next || (prev && next !== prev))
    restaurant.reset(String(currentAccountId.value || ''))
})
async function loadLiveCareer() {
  const id = String(currentAccountId.value || '')
  const version = accountGeneration
  if (!id || liveCareerLoading.value)
    return
  liveCareerLoading.value = true
  try {
    const res = await api.get('/api/restaurant/career', {
      headers: { 'x-account-id': id },
      timeout: 30000,
      skipErrorToast: true,
    } as any)
    if (version !== accountGeneration)
      return
    if (!res.data?.ok)
      throw new Error(res.data?.error || '生涯读取失败')
    liveCareer.value = res.data.data || null
    liveCareerError.value = ''
  }
  catch (cause) {
    if (version !== accountGeneration)
      return
    liveCareerError.value = getApiErrorMessage(cause, '生涯读取失败')
  }
  finally {
    if (version === accountGeneration)
      liveCareerLoading.value = false
  }
}

async function loadLiveBag() {
  const id = String(currentAccountId.value || '')
  const version = accountGeneration
  if (!id || bagLoading.value)
    return
  bagLoading.value = true
  try {
    const res = await api.get('/api/restaurant/bag', {
      headers: { 'x-account-id': id },
      timeout: 30000,
      skipErrorToast: true,
    } as any)
    if (version !== accountGeneration)
      return
    if (!res.data?.ok)
      throw new Error(res.data?.error || '仓库读取失败')
    liveBag.value = res.data.data || null
  }
  catch (cause) {
    if (version !== accountGeneration)
      return
    toast.error(getApiErrorMessage(cause, '仓库实时数量读取失败'))
  }
  finally {
    if (version === accountGeneration)
      bagLoading.value = false
  }
}

function itemNeedsTarget(item: any): boolean {
  return Number(item?.itemId) !== 80041 && /好友|放置/.test(String(item?.effectDesc || ''))
}
async function confirmUseItem() {
  const item = useTargetItem.value
  if (!item || useTargetBusy.value)
    return
  if (itemNeedsTarget(item) && !useTargetGid.value) {
    toast.warning('请选择好友')
    return
  }
  useTargetBusy.value = true
  try {
    const result = await act('useItem', {
      itemId: Number(item.itemId),
      count: 1,
      ...(itemNeedsTarget(item) ? { hostGid: useTargetGid.value } : {}),
    })
    if (result) {
      useTargetItem.value = null
      useTargetGid.value = ''
      await loadLiveBag()
    }
  }
  finally {
    useTargetBusy.value = false
  }
}
async function useWarehouseItem(item: any) {
  if (itemNeedsTarget(item)) {
    useTargetItem.value = item
    useTargetGid.value = String(state.value?.friends?.[0]?.gid || '')
    return
  }
  const result = await act('useItem', { itemId: Number(item.itemId), count: 1 })
  if (result)
    await loadLiveBag()
}
const selfHudBuffs = computed(() => (career.value?.decorBuffs || []).map((b: any) => decorBuffDisplay(b)))
function careerDishIcon(id: unknown): string {
  return `/restaurant-assets/dishes/${Number(id || 0)}.png`
}
function careerDishName(id: unknown): string {
  return String(CATALOG.dishes?.[String(Number(id || 0))]?.name || `菜品 ${Number(id || 0)}`)
}
function cuisineName(id: number | string | null | undefined): string {
  return String(CATALOG.cuisines?.[String(Number(id || 0))] || state.value?.cuisineName || '未选择菜系')
}
const openingTierMax = computed(() => Math.max(1, ...(opening.value?.tiers || []).map((t: any) => Number(t.threshold || 0))))
const openingStarPercent = computed(() => Math.min(100, Math.round(Number(opening.value?.tierPoints || 0) / openingTierMax.value * 100)))
const battleScorePercent = computed(() => {
  const pass = battlePass.value
  if (!pass)
    return 0
  const tiers = pass.tiers || []
  const reachedTier = tiers.filter((t: any) => Number(t.tierId) <= Number(pass.level || 0)).pop()
  const nextTier = tiers.find((t: any) => Number(t.tierId) > Number(pass.level || 0))
  const base = Number(reachedTier?.threshold || 0)
  const target = Number(nextTier?.threshold || 0)
  if (target > base)
    return Math.min(100, Math.max(0, Math.round((Number(pass.score || 0) - base) / (target - base) * 100)))
  return 100
})
const battleScoreText = computed(() => {
  const pass = battlePass.value
  if (!pass)
    return ''
  const tiers = pass.tiers || []
  const reachedTier = tiers.filter((t: any) => Number(t.tierId) <= Number(pass.level || 0)).pop()
  const nextTier = tiers.find((t: any) => Number(t.tierId) > Number(pass.level || 0))
  const base = Number(reachedTier?.threshold || 0)
  const target = Number(nextTier?.threshold || 0)
  if (target > base)
    return `${Math.max(0, Number(pass.score || 0) - base)}/${target - base}`
  return fmt(pass.score)
})
const overviewForecast = computed(() => {
  const f = state.value?.businessForecast
  if (!f)
    return null
  const coinPerHour = Number(f.coinPerHour || 0)
  const expPerHour = Number(f.expPerHour || 0)
  const ordersPerHour = Number(f.ordersPerHour || 0)
  const sellOutAtMs = Number(f.sellOutAtMs || 0)
  if (!coinPerHour && !expPerHour && !ordersPerHour && !sellOutAtMs)
    return null
  return { coinPerHour, expPerHour, ordersPerHour, sellOutAtMs }
})
const orderDisplay = computed(() => {
  const liveCount = state.value?.orders?.length || 0
  const ordersPerHour = Number(overviewForecast.value?.ordersPerHour || 0)
  if (liveCount > 0) {
    return {
      mode: 'live' as const,
      kpiValue: `${liveCount} 单`,
      kpiTone: 'sky',
      badgeText: `${liveCount} 单接待中`,
      badgeClass: '',
      emptyIcon: '',
      emptyTitle: '',
      emptyDesc: '',
    }
  }
  if (ordersPerHour > 0) {
    return {
      mode: 'background' as const,
      kpiValue: '后台营业中',
      kpiTone: 'emerald',
      badgeText: '后台营业中',
      badgeClass: 'rest-tag--ok',
      emptyIcon: 'i-carbon-checkmark-outline text-emerald-500',
      emptyTitle: '后台正常营业中，暂无实时桌单',
      emptyDesc: `实时桌单仅在游戏客户端停留餐厅时出现，当前按约 ${fmt(ordersPerHour)} 单/时 自动结算`,
    }
  }
  const activeSlots = (state.value?.slots || []).filter((slot: any) => slot.active && slot.dishId > 0)
  const totalStock = activeSlots.reduce((sum: number, slot: any) => sum + Math.max(0, Number(slot.stock || 0)), 0)
  if (!activeSlots.length) {
    return {
      mode: 'stopped' as const,
      kpiValue: '未上架菜品',
      kpiTone: 'orange',
      badgeText: '未上架菜品',
      badgeClass: 'rest-tag--warn',
      emptyIcon: 'i-carbon-warning-alt text-amber-500',
      emptyTitle: '当前未产生营业订单',
      emptyDesc: '尚未上架在售菜品，前往「菜品」上架后即可开始营业',
    }
  }
  if (totalStock <= 0) {
    return {
      mode: 'stopped' as const,
      kpiValue: '已售罄',
      kpiTone: 'orange',
      badgeText: '已售罄',
      badgeClass: 'rest-tag--warn',
      emptyIcon: 'i-carbon-warning-alt text-amber-500',
      emptyTitle: '当前未产生营业订单',
      emptyDesc: '在售菜品库存已全部售罄，补货后即可恢复后台营业',
    }
  }
  return {
    mode: 'stopped' as const,
    kpiValue: '暂无产出',
    kpiTone: 'orange',
    badgeText: '暂无产出',
    badgeClass: 'rest-tag--warn',
    emptyIcon: 'i-carbon-warning-alt text-amber-500',
    emptyTitle: '当前未产生营业订单',
    emptyDesc: '经营预测为 0 单/时，请检查餐桌摆放或餐厅状态',
  }
})
const lastOfflineSettlement = computed(() => state.value?.lastOfflineSettlement || null)
function formatOfflineDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds || 0)))
  if (!total)
    return ''
  if (total < 60)
    return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60)
    return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return remMinutes ? `${hours} 小时 ${remMinutes} 分` : `${hours} 小时`
}
function formatSettlementClock(ms: number): string {
  const n = Number(ms || 0)
  if (!Number.isFinite(n) || n <= 0)
    return ''
  const d = new Date(n)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const employeeOverviewStats = computed(() => {
  const list = state.value?.employees || []
  const active = list.filter((emp: any) => !emp?.expired).length
  const expired = list.filter((emp: any) => emp?.expired).length
  const rawCapacity = Number(state.value?.employ?.capacity || 0)
  const capacity = Number.isFinite(rawCapacity) && rawCapacity > 0 ? rawCapacity : 0
  const expiredSuffix = expired > 0 ? `（另有已到期 ${expired} 人待结算）` : ''
  return {
    hired: active,
    active,
    expired,
    capacity,
    value: capacity > 0 ? `${active} / ${capacity} 人` : `${active} / — 人`,
    sub: expired > 0 ? `在岗 / 可雇佣（另有 ${expired} 人已到期）` : '在岗 / 当前等级可雇佣',
    title: capacity > 0
      ? `当前在岗 ${active} 人 / 当前等级可雇佣 ${capacity} 人${expiredSuffix}`
      : `当前在岗 ${active} 人 / 当前等级可雇佣上限待同步${expiredSuffix}`,
  }
})
const isStaffCapacityFull = computed(() => {
  const { active, capacity } = employeeOverviewStats.value
  const quotas = Array.isArray(state.value?.employ?.slots) ? state.value.employ.slots : []
  const totalQuotaCount = quotas.reduce((sum: number, q: any) => sum + Math.max(0, Number(q?.count) || 0), 0)
  return capacity > 0 && Math.max(active, totalQuotaCount) >= capacity
})
function roleQuotaStatus(role: number) {
  const r = Number(role || 0)
  const slots = Array.isArray(state.value?.employ?.slots) ? state.value.employ.slots : []
  const row = slots.find((q: any) => Number(q?.role ?? q?.job) === r)
  const max = Number(row?.max ?? row?.field3 ?? 0)
  const activeInRole = (state.value?.employees || []).filter((emp: any) => !emp?.expired && Number(emp?.role ?? emp?.job) === r).length
  const slotCount = Number(row?.count ?? 0)
  const count = Math.max(activeInRole, Number.isFinite(slotCount) && slotCount >= 0 ? slotCount : 0)
  const full = Number.isFinite(max) && max > 0 && count >= max
  return { count, max, full }
}
function hireBlockReason(role?: number): string {
  if (isStaffCapacityFull.value) {
    const { active, capacity } = employeeOverviewStats.value
    return `员工已满（${active}/${capacity}），请先解雇或等待到期后再招聘`
  }
  if (role) {
    const quota = roleQuotaStatus(role)
    if (quota.full) {
      const label = STAFF_ROLE_OPTIONS.find(opt => Number(opt.value) === Number(role))?.label || `岗位 ${role}`
      return `${label}岗位名额已满（${quota.count}/${quota.max}）`
    }
  }
  return ''
}
function formatWorkDuration(seconds: unknown): string {
  const sec = Math.max(0, Math.floor(Number(seconds || 0)))
  if (!sec)
    return '0 秒'
  const hours = Math.floor(sec / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  if (hours > 0)
    return mins > 0 ? `${hours} 时 ${mins} 分` : `${hours} 小时`
  if (mins > 0)
    return `${mins} 分钟`
  return `${sec} 秒`
}
const recipesReady = computed(() => {
  if (state.value?.recipesLoaded === true)
    return true
  if (state.value?.recipesLoaded === false)
    return false
  return (Array.isArray(state.value?.recipes) && state.value.recipes.length > 0)
    || state.value?.view === 'overview'
    || state.value?.view === 'recipes'
})
const overviewStats = computed<Array<{ key: string, label: string, value: string, sub?: string, title?: string, icon: string, tone: string }>>(() => [
  { key: 'slots', label: '在售菜品', value: `${(state.value?.slots || []).filter((slot: any) => slot.active && slot.dishId > 0).length} 道`, icon: 'i-carbon-restaurant', tone: 'amber' },
  { key: 'orders', label: '当前订单', value: orderDisplay.value.kpiValue, icon: 'i-carbon-receipt', tone: orderDisplay.value.kpiTone },
  {
    key: 'recipes',
    label: '已掌握菜谱',
    value: recipesReady.value
      ? `${recipeMasteryStats.value.mastered} / ${recipeMasteryStats.value.learnable} 道`
      : `— / ${recipeMasteryStats.value.learnable} 道`,
    sub: '已学会 / 当前等级可学习',
    title: recipesReady.value
      ? `已学会 ${recipeMasteryStats.value.mastered} 道 / 当前等级可学习 ${recipeMasteryStats.value.learnable} 道（主菜 ${recipeMasteryStats.value.mainMastered}/${recipeMasteryStats.value.mainLearnable}，配餐 ${recipeMasteryStats.value.sideMastered}/${recipeMasteryStats.value.sideLearnable}）`
      : '已掌握菜谱数据同步中…',
    icon: 'i-carbon-book',
    tone: 'orange',
  },
  {
    key: 'employees',
    label: '店铺员工',
    value: employeeOverviewStats.value.value,
    sub: employeeOverviewStats.value.sub,
    title: employeeOverviewStats.value.title,
    icon: 'i-carbon-user-multiple',
    tone: 'emerald',
  },
])
const overviewTodo = computed(() => [
  { label: '待补货', value: lowStockSlots.value.length, icon: 'i-carbon-inventory-management text-amber-500' },
  { label: '待领任务', value: claimableTasks.value, icon: 'i-carbon-task text-primary' },
  // 偷师只是状态，不需要处理：服务端一次只允许一处，有偷师时显示 1 但保持置灰。
  { label: '偷师进行中', value: activeDispatches.value.length, icon: 'i-carbon-education text-sky-500', muted: true },
  { label: '可清理垃圾', value: state.value?.social?.trashes?.length || 0, icon: 'i-carbon-clean text-violet-400' },
])
const mallTabs = computed<any[]>(() => state.value?.mall?.tabs || [])
const activeMallTab = computed<any>(() => mallTabs.value.find((tab: any) => Number(tab.slotType) === Number(mallSlot.value)) || mallTabs.value[0] || null)
const mallProducts = computed<any[]>(() => activeMallTab.value?.products || [])

const lowStockSlots = computed(() => (state.value?.slots || []).filter((slot: any) => slot.active && slot.dishId > 0 && slot.maxStock > 0 && slot.stock < slot.maxStock))
const slotGroups = computed(() => {
  const slots = state.value?.slots || []
  return [
    { key: 'main', label: '主菜', slots: slots.filter((slot: any) => slot.kind === 1) },
    { key: 'side', label: '配餐', slots: slots.filter((slot: any) => slot.kind === 2) },
  ].filter(group => group.slots.length)
})
const activeDispatches = computed(() => (state.value?.studyDispatches || []).filter((d: any) => [1, 2].includes(Number(d.status))))
const decorCatalogItems = computed(() => {
  const list = (state.value?.build?.items || []).filter((item: any) => decorTab.value === 'skin' ? !!item.isSkin : !item.isSkin)
  if (decorTab.value !== 'skin')
    return list
  return [...list].sort((a: any, b: any) => (
    Number(b.owned > 0) - Number(a.owned > 0)
    || Number(!isBuildLocked(b)) - Number(!isBuildLocked(a))
    || Number(a.furnitureTypeCode || 99) - Number(b.furnitureTypeCode || 99)
    || Number(a.furnitureCfgId || 0) - Number(b.furnitureCfgId || 0)
  ))
})
const SKIN_TYPE_ORDER = ['桌椅', '灶台', '出餐台', '地板', '墙纸', '门', '学艺台', '招牌', '地毯', '摆件', '墙饰']
const decorFilterOptions = computed(() => {
  const items = decorCatalogItems.value
  if (decorTab.value === 'skin') {
    const counts = new Map<string, number>()
    for (const item of items) {
      const t = String(item.furnitureType || item.category || '')
      if (t) counts.set(t, (counts.get(t) || 0) + 1)
    }
    const ordered = [
      ...SKIN_TYPE_ORDER.filter(t => (counts.get(t) || 0) > 0),
      ...Array.from(counts.keys()).filter(t => !SKIN_TYPE_ORDER.includes(t)),
    ]
    return [
      { key: '全部', label: '全部', count: items.length },
      ...ordered.map(t => ({ key: t, label: t, count: counts.get(t) || 0 })),
    ]
  }
  const baseCats = ['基础设施', '摆件', '墙饰', '地毯']
  return [
    { key: '全部', label: '全部', count: items.length },
    ...baseCats.map(cat => ({ key: cat, label: cat, count: items.filter((i: any) => i.category === cat).length })),
  ]
})
const buildItems = computed(() => filterDecorCatalogItems(decorCatalogItems.value, {
  tab: decorTab.value,
  category: buildCategory.value,
  query: decorSearch.value,
  quickFilter: decorQuickFilter.value,
}))
const restaurantLevelBar = computed(() => {
  const info = state.value?.info
  const lp = info?.levelProgress
  const level = Number(info?.level || 0)
  const exp = Number(info?.exp || 0)
  const expPerHour = Number(state.value?.businessForecast?.expPerHour || 0)
  if (lp?.available) {
    if (lp.maxLevel || lp.needed === null) {
      return {
        available: true,
        capped: true,
        percent: 100,
        valueText: `${fmt(exp)} 经验`,
        badgeText: '满级',
        subText: '已达当前最高等级',
      }
    }
    const current = Number(lp.current || 0)
    const needed = Math.max(1, Number(lp.needed || 1))
    const percent = Math.min(100, Math.max(0, Number(lp.percent ?? Math.round(current / needed * 100))))
    const remain = Math.max(0, needed - current)
    let etaText = ''
    if (remain > 0 && expPerHour > 0) {
      const totalMins = Math.max(1, Math.ceil(remain / expPerHour * 60))
      const days = Math.floor(totalMins / 1440)
      const hours = Math.floor((totalMins % 1440) / 60)
      const mins = totalMins % 60
      if (days > 0)
        etaText = ` · 约 ${days} 天 ${hours} 小时升级`
      else if (hours > 0)
        etaText = ` · 约 ${hours} 小时 ${mins} 分钟升级`
      else
        etaText = ` · 约 ${mins} 分钟升级`
    }
    return {
      available: true,
      capped: false,
      percent,
      valueText: `${fmt(current)} / ${fmt(needed)}`,
      badgeText: `${percent}%`,
      subText: `距 Lv.${level + 1} 还需 ${fmt(remain)} 经验${etaText}`,
    }
  }
  return {
    available: false,
    capped: false,
    percent: 0,
    valueText: `累计 ${fmt(exp)} 经验`,
    badgeText: expPerHour > 0 ? `+${fmt(expPerHour)}/时` : '升级表待同步',
    subText: expPerHour > 0 ? `当前 Lv.${level} · 预计每小时 +${fmt(expPerHour)} 经验（升级所需经验待同步官方配置表）` : `当前 Lv.${level} · 升级所需经验待同步官方配置表`,
  }
})
const decorPercent = computed(() => {
  const decor = state.value?.decor
  if (!decor || !decor.nextLevelScore)
    return 0
  return Math.min(100, Math.max(0, Math.round(decor.score / decor.nextLevelScore * 100)))
})
const warehousePercent = computed(() => {
  const bag = state.value?.bag
  if (!bag || !bag.capacity)
    return 0
  return Math.min(100, Math.round(bag.usedSlots / bag.capacity * 100))
})

function catalogDishLevel(dishId: unknown): number {
  const meta = CATALOG.dishes?.[String(Number(dishId || 0))]
  return Number(meta?.level || 0)
}

function resolveRecipeSlotState(recipe: any): any {
  const kind = recipe.type === 'side' ? 2 : 1
  const slots = (state.value?.slots || []).filter((slot: any) => Number(slot.kind) === kind)
  const currentSlot = slots.find((slot: any) => slot.active && Number(slot.dishId || 0) > 0 && Number(slot.dishId) === Number(recipe.recipeId))
  if (currentSlot) {
    const full = Number(currentSlot.maxStock || 0) > 0 && Number(currentSlot.stock || 0) >= Number(currentSlot.maxStock || 0)
    return full
      ? { kind: 'full', label: '已满', slotId: currentSlot.slotId }
      : { kind: 'restock', label: '补货', slotId: currentSlot.slotId }
  }
  const unlockedSlots = slots.filter((slot: any) => slot.unlocked)
  const emptySlot = unlockedSlots.find((slot: any) => Number(slot.dishId || 0) <= 0)
  if (emptySlot)
    return { kind: 'place', label: '上架', slotId: emptySlot.slotId }
  const occupiedSlots = unlockedSlots.filter((slot: any) => Number(slot.dishId || 0) > 0)
  if (!occupiedSlots.length)
    return { kind: 'slotFull', label: '槽位已满' }
  const target = occupiedSlots
    .filter((slot: any) => catalogDishLevel(slot.dishId) <= Number(recipe.level || 1))
    .sort((a: any, b: any) => catalogDishLevel(a.dishId) - catalogDishLevel(b.dishId) || Number(a.slotId) - Number(b.slotId))[0]
  return target
    ? { kind: 'replace', label: '替换', slotId: target.slotId, replaceDishName: target.dishName }
    : { kind: 'slotFull', label: '槽位已满' }
}

const completedRecipes = computed(() => {
  const map = new Map<number, any>()
  for (const p of state.value?.recipes || [])
    map.set(Number(p.recipeId), p)
  const currentLevel = Number(state.value?.info?.level || 0)
  return Object.entries(CATALOG.dishes || {}).map(([id, raw]: [string, any]) => {
    const recipeId = Number(id)
    const progress = map.get(recipeId) || null
    const status = Number(progress?.status ?? 0)
    const isSide = raw.type === 'side'
    const levelLocked = Number(progress?.levelLocked ? 1 : 0) === 1 || status === 3 || Number(raw.level || 1) > currentLevel
    const mastered = !levelLocked && (isSide || status === 2)
    const base = {
      ...raw,
      ...(progress || {}),
      recipeId,
      name: raw.name,
      type: raw.type,
      isSide,
      levelLocked,
      mastered,
      ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : [],
      typeName: isSide ? '配餐' : '主菜',
      cuisineName: raw.cuisineId ? (CATALOG.cuisines?.[String(raw.cuisineId)] || `菜系 ${raw.cuisineId}`) : '通用配餐',
      icon: `/restaurant-assets/dishes/${recipeId}.png`,
      progress,
      status,
      statusName: isSide ? (levelLocked ? '等级不足' : '可上架') : (RECIPE_STATUS_NAMES[status] || '未掌握'),
      trialProgress: progress?.trialProgress || { failCount: 0, canReveal: false, ingredientIds: [] },
      canResearch: !isSide && status === 1,
      proficiencyMax: Number(progress?.proficiencyMax || (isSide ? 0 : 4)) || 4,
    }
    let cardState: any
    if (levelLocked) {
      cardState = { kind: 'locked', label: `需餐厅${Number(raw.level || 1)}级` }
    } else if (isSide || status === 2) {
      cardState = resolveRecipeSlotState(base)
    } else if (status === 4) {
      cardState = { kind: 'researching' }
    } else if (status === 1) {
      cardState = { kind: 'research' }
    } else {
      cardState = { kind: 'proficiency' }
    }
    const currentProficiency = Math.max(0, Number(base.proficiency || 0))
    const proficiencyMax = Math.max(1, Number(base.proficiencyMax || 4))
    return {
      ...base,
      cardState,
      proficiencyPercent: cardState.kind === 'proficiency'
        ? Math.min(100, Math.round(currentProficiency / proficiencyMax * 100))
        : 0,
    }
  }).sort((a: any, b: any) => {
    const rank = (x: any) => (x.cardState.kind === 'researching' ? 0 : x.cardState.kind === 'research' ? 1 : x.levelLocked ? 3 : 2)
    return rank(a) - rank(b) || Number(a.level || 0) - Number(b.level || 0) || a.recipeId - b.recipeId
  })
})

/** 服务端正在研发的菜谱，与偷师横幅并列展示在菜谱页顶部。 */
const researchingRecipes = computed(() => completedRecipes.value.filter((recipe: any) => recipe.status === 4))
const masteredRecipes = computed(() => completedRecipes.value.filter((recipe: any) => recipe.mastered))
const recipeMasteryStats = computed(() => {
  let mastered = 0
  let learnable = 0
  let mainMastered = 0
  let mainLearnable = 0
  let sideMastered = 0
  let sideLearnable = 0
  for (const recipe of completedRecipes.value) {
    if (recipe.levelLocked)
      continue
    learnable += 1
    const isMastered = Boolean(recipe.mastered)
    if (isMastered)
      mastered += 1
    if (recipe.isSide) {
      sideLearnable += 1
      if (isMastered)
        sideMastered += 1
    }
    else {
      mainLearnable += 1
      if (isMastered)
        mainMastered += 1
    }
  }
  return {
    mastered,
    learnable,
    mainMastered,
    mainLearnable,
    sideMastered,
    sideLearnable,
  }
})

const filteredRecipes = computed(() => completedRecipes.value.filter((recipe: any) => {
  if (recipe.type !== recipeKind.value)
    return false
  if (recipeKind.value === 'main' && recipeCuisine.value !== 'all' && Number(recipe.cuisineId) !== Number(recipeCuisine.value))
    return false
  return true
}))

watch(
  () => [currentAccountId.value, section.value] as const,
  ([accountId, view]) => {
    if (!accountId) {
      restaurant.reset()
      return
    }
    if (!restaurant.hasFreshState(String(accountId), view, 30000))
      void restaurant.load(String(accountId), view)
    if (view === 'personal')
      void loadLiveCareer()
    if (view === 'warehouse')
      void loadLiveBag()
  },
  { immediate: true },
)

let silentSync = false
let syncTimer: ReturnType<typeof setInterval> | undefined
async function syncVisible() {
  if (
    document.hidden
    || busy.value
    || loading.value
    || silentSync
    || !currentAccountId.value
    || !isOnline.value
    || !!pendingCleanFriend.value
  ) {
    return
  }
  const page = section.value
  if (page === 'myTasks')
    return
  if (page === 'opening' || page === 'battlePass') {
    const event = page === 'opening' ? opening.value : battlePass.value
    if (event && event.endMs > 0 && Date.now() >= event.endMs)
      return
  }
  silentSync = true
  try {
    if (page === 'warehouse')
      await loadLiveBag()
    else
      await restaurant.load(String(currentAccountId.value), page, { silent: true })
  }
  finally {
    silentSync = false
    overviewLogSync.flushIfPending()
  }
}
const overviewLogSync = createRestaurantOverviewLogSync({
  debounceMs: 1200,
  canSync: () => !document.hidden && section.value === 'overview' && !!currentAccountId.value && isOnline.value,
  isBusy: () => busy.value || loading.value || silentSync,
  onSync: () => syncVisible(),
})
let countdownSyncTimer: ReturnType<typeof setTimeout> | null = null
let countdownRetryCount = 0
function clearCountdownSyncTimer(resetRetries = false) {
  if (countdownSyncTimer) {
    clearTimeout(countdownSyncTimer)
    countdownSyncTimer = null
  }
  if (resetRetries)
    countdownRetryCount = 0
}
const hasExpiredCountdownItem = computed(() => {
  if (section.value !== 'work' && section.value !== 'friends')
    return false
  const now = effectiveNowMs.value
  const cur = state.value
  if (!cur)
    return false
  if ((cur.employees || []).some((emp: any) => {
    if (emp?.expired)
      return false
    const endMs = Number(emp?.expireAtMs || (emp?.expireAt ? Number(emp.expireAt) * 1000 : 0))
    return endMs > 0 && endMs <= now
  }))
    return true
  if ((cur.candidates || []).some((cand: any) => {
    const st = Number(cand?.state || 0)
    if (st !== 1 && st !== 2 && st !== 3)
      return false
    const endMs = Number(cand?.availableUntilMs || (cand?.availableUntil ? Number(cand.availableUntil) * 1000 : 0))
    return endMs > 0 && endMs <= now
  }))
    return true
  if (section.value === 'friends' && (cur.friends || []).some((friend: any) => {
    const info = friend?.staffInfo
    if (!info || (!info.isWorking && !info.isResting))
      return false
    const endMs = Number(info.endAtMs || (info.endAt ? Number(info.endAt) * 1000 : 0))
    return endMs > 0 && endMs <= now
  }))
    return true
  return false
})
watch([hasExpiredCountdownItem, () => section.value, () => state.value?.fetchedAt], ([expired], [, , prevFetchedAt]) => {
  if (!expired) {
    clearCountdownSyncTimer(true)
    return
  }
  if (state.value?.fetchedAt !== prevFetchedAt)
    clearCountdownSyncTimer(false)
  if (countdownSyncTimer || countdownRetryCount >= 2 || document.hidden || !currentAccountId.value || !isOnline.value)
    return
  const delayMs = countdownRetryCount === 0 ? 5000 : 15000
  countdownSyncTimer = setTimeout(() => {
    countdownSyncTimer = null
    countdownRetryCount += 1
    void syncVisible()
  }, delayMs)
})
watch(currentAccountId, () => {
  overviewLogSync.reset()
  clearCountdownSyncTimer(true)
  expandedFriendGid.value = ''
  visitLoadingGid.value = ''
  visitDetails.value = {}
})
watch(restaurantLogs, (entries) => {
  overviewLogSync.onLogs(entries, Number(state.value?.fetchedAt || 0))
}, { immediate: true })
watch([busy, loading], ([isBusy, isLoading]) => {
  if (!isBusy && !isLoading)
    overviewLogSync.flushIfPending()
})
watch(state, (next) => {
  if (!next)
    return
  for (const candidate of next.candidates || []) {
    const key = candidateRoleKey(candidate)
    if (candidate.hireable && !(key in hireRoles))
      hireRoles[key] = defaultCandidateRole(candidate)
  }
  if (Array.isArray(next.mall?.tabs) && next.mall.tabs.length && !next.mall.tabs.some((tab: any) => Number(tab.slotType) === Number(mallSlot.value)))
    mallSlot.value = Number(next.mall.tabs[0].slotType || 8)
  if (silentSync)
    return
  detailDish.value = null
  selectedFurniture.value = null
  restaurant.clearLayoutPreview()
})

function handleModalKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape')
    return
  if (detailDish.value) {
    detailDish.value = null
    return
  }
  if (showRename.value) {
    showRename.value = false
    return
  }
  if (dismissPreview.value) {
    dismissPreview.value = null
    return
  }
  if (resignPreview.value) {
    resignPreview.value = null
    return
  }
  if (trustCheck.value) {
    trustCheck.value = null
    return
  }
  if (expandedFriendGid.value) {
    expandedFriendGid.value = ''
    restaurant.clearVisit()
  }
}

onMounted(() => {
  syncTimer = setInterval(syncVisible, 45_000)
  document.addEventListener('visibilitychange', syncVisible)
  window.addEventListener('keydown', handleModalKeydown)
  ticker = setInterval(() => { nowMs.value = Date.now() }, 1000)
})
onBeforeUnmount(() => {
  overviewLogSync.dispose()
  clearCountdownSyncTimer(true)
  clearInterval(syncTimer)
  document.removeEventListener('visibilitychange', syncVisible)
  window.removeEventListener('keydown', handleModalKeydown)
  if (ticker)
    clearInterval(ticker)
  restaurant.clearVisit()
  restaurant.clearLayoutPreview()
})

function selectSection(key: string) {
  const next = key as RestaurantSection
  if (next === section.value || busy.value || !subTabs.value.some(item => item.key === next))
    return
  section.value = next
}
function reload() {
  const id = String(currentAccountId.value || '')
  if (id)
    void restaurant.load(id, section.value)
}
async function act(action: string, payload: Record<string, unknown> = {}, options: { suppressNotice?: boolean } = {}) {
  const id = String(currentAccountId.value || '')
  if (!id)
    return null
  const result = await restaurant.operate(id, action, payload)
  if (result) {
    if (result.notice && !options.suppressNotice)
      toast.success(result.notice)
    if (result.refreshRequired && !result.snapshot && !busy.value)
      await restaurant.load(id, section.value)
  }
  else if (restaurant.error) {
    toast.error(restaurant.error)
  }
  return result
}
function hasStaffEmploymentId(employee: any): boolean {
  return /^[1-9]\d{0,18}$/.test(String(employee?.employmentId || ''))
}
async function changeStaffJob(employee: any, value: string | number) {
  const current = Number(employee?.role || 0)
  const job = Number(value || 0)
  if (!hasStaffEmploymentId(employee) || ![1, 2, 3].includes(job) || job === current)
    return
  await act('changeStaffJob', { employmentId: employee.employmentId, job })
}
function rebalanceStaffJobs() {
  return act('rebalanceStaffJobs', {})
}
function submitCreate() {
  const name = createForm.name.trim()
  if (!name) {
    toast.warning('请填写餐厅名称')
    return
  }
  void act('create', { name, cuisineId: Number(createForm.cuisineId), avatar: Number(createForm.avatar) })
}

const showRename = ref(false)
const renameInput = ref('')
const renameError = ref('')
function openRenameDialog() {
  renameInput.value = String(career.value?.name || state.value?.info?.name || '')
  renameError.value = ''
  showRename.value = true
}
async function submitRename() {
  const name = renameInput.value.trim()
  if (!name) {
    renameError.value = '请填写餐厅名称'
    return
  }
  if (name.length > 20) {
    renameError.value = '餐厅名称不能超过 20 个字'
    return
  }
  const result = await act('rename', { name })
  if (!result) {
    renameError.value = restaurant.error || '改名失败'
    return
  }
  showRename.value = false
  if (liveCareer.value)
    liveCareer.value = { ...liveCareer.value, name }
  await reload()
  void loadLiveCareer()
}

function avatarFailed(key: string): boolean {
  return !!failedImages[key]
}
function markAvatarFailed(key: string) {
  failedImages[key] = true
}
function avatarInitial(name: unknown): string {
  return String(name || '员').slice(0, 1)
}

const resignPreview = ref<any>(null)
const dismissPreview = ref<any>(null)
const trustCheck = ref<any>(null)
const trustOption = ref(1)
async function previewResign(job: any) {
  const result = await act('previewResign', { employmentId: job.employmentId }, { suppressNotice: true })
  if (result?.previewResign)
    resignPreview.value = { ...result.previewResign, shopName: job.shopName }
}
async function confirmResign() {
  const employmentId = resignPreview.value?.employmentId
  if (!employmentId)
    return
  const result = await act('resign', { employmentId })
  if (result) {
    resignPreview.value = null
    await reload()
  }
}
async function previewDismissStaff(employee: any) {
  if (!hasStaffEmploymentId(employee) || employee?.expired)
    return
  const result = await act('previewDismissStaff', { employmentId: employee.employmentId }, { suppressNotice: true })
  if (result?.previewDismissStaff) {
    dismissPreview.value = {
      ...result.previewDismissStaff,
      name: employee.name,
      role: Number(employee.role || 0),
      roleName: employee.roleName,
    }
  }
}
async function confirmDismissStaff() {
  const employmentId = dismissPreview.value?.employmentId
  if (!employmentId)
    return
  const result = await act('dismissStaff', {
    employmentId,
    name: dismissPreview.value?.name,
    role: dismissPreview.value?.role,
  })
  if (result) {
    dismissPreview.value = null
    await reload()
  }
}

const stoveRecommendedRatio = computed(() => {
  const capacity = Number(state.value?.employ?.capacity || 0)
  const placements = state.value?.layout?.placements
  if (!capacity || !Array.isArray(placements) || !placements.length)
    return null
  const stoves = placements.filter((p: any) => p?.furnitureType === '灶台' || Number(p?.furnitureTypeCode) === 2 || /灶台/.test(String(p?.furnitureName || ''))).length
  if (!stoves)
    return null
  const guard = capacity >= 2 ? 1 : 0
  const chef = Math.min(stoves, Math.max(0, capacity - guard))
  const waiter = Math.max(0, capacity - chef - guard)
  return { stoves, chef, waiter, guard }
})

function staffBuffMatchesRole(b: any, role: number): boolean {
  const type = Number(b?.type || 0)
  if (!type)
    return false
  const scopeRole = Number(b?.scopeRole ?? b?.scope_role ?? 0)
  const scopeKind = Number(b?.scopeKind ?? b?.scope_kind ?? 0)
  if (scopeKind === 1 || scopeRole === 0)
    return true
  return scopeRole === role
}

const activeStaffBuffMap = computed(() => {
  const map = new Map<number, { type: number, grade: number, name: string }>()
  const pushBuff = (b: any) => {
    const type = Number(b?.type || 0)
    const grade = Number(b?.grade || 0)
    if (!type)
      return
    const prev = map.get(type)
    if (!prev || grade > prev.grade)
      map.set(type, { type, grade, name: String(b?.name || `特长#${type}`) })
  }
  for (const b of state.value?.employ?.activeBuffs || [])
    pushBuff(b)
  for (const emp of state.value?.employees || []) {
    if (emp?.expired)
      continue
    const empRole = Number(emp?.role || 0)
    for (const b of emp?.buffs || []) {
      if (staffBuffMatchesRole(b, empRole))
        pushBuff(b)
    }
  }
  return map
})

const activeStaffBuffSummary = computed(() =>
  Array.from(activeStaffBuffMap.value.values()).sort((a, b) => b.grade - a.grade || a.type - b.type),
)

function buffGradeClass(grade: unknown): string {
  const g = Number(grade || 0)
  if (g >= 3)
    return 'buff-grade--3'
  if (g === 2)
    return 'buff-grade--2'
  if (g === 1)
    return 'buff-grade--1'
  return ''
}

function buffGradeLabel(buff: any): string {
  const name = String(buff?.name || '特长')
  const grade = Number(buff?.grade || 0)
  return grade > 0 ? `${name} Lv.${grade}` : name
}

function employeeBuffStatus(employee: any): { key: 'active' | 'dup' | 'none', label: string } {
  const allBuffs = (employee?.buffs || []).filter((b: any) => Number(b?.type || 0) > 0)
  if (!allBuffs.length)
    return { key: 'none', label: '无特长' }
  const empRole = Number(employee?.role || 0)
  const buffs = allBuffs.filter((b: any) => staffBuffMatchesRole(b, empRole))
  if (!buffs.length)
    return { key: 'none', label: '岗位未生效' }
  const others = (state.value?.employees || []).filter((e: any) =>
    e !== employee
    && !e?.expired
    && (String(e?.employmentId || '') !== String(employee?.employmentId || '') || String(e?.id || '') !== String(employee?.id || '')),
  )
  const otherMaxByType = new Map<number, number>()
  for (const other of others) {
    const otherRole = Number(other?.role || 0)
    for (const b of other?.buffs || []) {
      if (!staffBuffMatchesRole(b, otherRole))
        continue
      const type = Number(b?.type || 0)
      const grade = Number(b?.grade || 0)
      if (type > 0 && grade > (otherMaxByType.get(type) ?? -1))
        otherMaxByType.set(type, grade)
    }
  }
  const allCovered = buffs.every((b: any) => {
    const type = Number(b?.type || 0)
    const grade = Number(b?.grade || 0)
    return (otherMaxByType.get(type) ?? -1) >= grade
  })
  if (allCovered)
    return { key: 'dup', label: '重复低阶' }
  return { key: 'active', label: '生效中' }
}

function staffRemainingInfo(employee: any) {
  return formatEmployeeRemaining(employee, effectiveNowMs.value)
}

function staffRemainingText(employee: any): string {
  return staffRemainingInfo(employee).text
}

const staffAutoStatus = computed(() => state.value?.staffAutoStatus || null)
const staffAutoBannerVisible = computed(() => Boolean(staffAutoStatus.value && staffAutoStatus.value.status && staffAutoStatus.value.status !== 'idle'))
const staffAutoStatusMeta = computed(() => {
  const st = String(staffAutoStatus.value?.status || 'idle')
  if (st === 'hired')
    return { label: '已自动雇佣', tone: 'ok' }
  if (st === 'replaced')
    return { label: '已替换员工', tone: 'ok' }
  if (st === 'placeholder_waiting')
    return { label: '占位待替换', tone: 'warn' }
  if (st === 'watching')
    return { label: '监听倒计时', tone: 'info' }
  if (st === 'blocked')
    return { label: '已暂缓', tone: 'danger' }
  if (st === 'unknown_outcome')
    return { label: '结果待核对', tone: 'danger' }
  return { label: '自动巡检中', tone: 'info' }
})
const staffAutoNextWatchText = computed(() => {
  const endMs = Number(staffAutoStatus.value?.nextWatchTarget?.endAtMs || 0)
  if (!endMs)
    return ''
  const remainMs = endMs - effectiveNowMs.value
  return remainMs > 0 ? formatStaffCountdown(remainMs) : '即将复核'
})
function isWatchedCandidate(candidate: any): boolean {
  const watches = state.value?.staffCountdownWatches || []
  if (!Array.isArray(watches) || !watches.length)
    return false
  const uid = String(candidate?.person?.uid || '')
  const cfgId = Number(candidate?.staffCfgId || 0)
  return watches.some((w: any) => {
    if (w?.kind !== 'candidate_ready')
      return false
    if (Number(w?.source) === 2 && uid && String(w?.targetId || '') === uid)
      return true
    if (Number(w?.source) === 1 && cfgId > 0 && Number(w?.cfg || 0) === cfgId)
      return true
    return false
  })
}

const candidateFilter = ref<'all' | 'hireable' | 'buffed'>('all')

function candidateEval(candidate: any): { key: 'new' | 'upgrade' | 'dup' | 'none', label: string, score: number, peakGrade: number } {
  const buffs = (candidate?.buffs || []).filter((b: any) => Number(b?.type || 0) > 0)
  if (!buffs.length)
    return { key: 'none', label: '无特长', score: 0, peakGrade: 0 }
  const active = activeStaffBuffMap.value
  let hasNew = false
  let hasUpgrade = false
  let peakGrade = 0
  let score = 0
  for (const b of buffs) {
    const type = Number(b?.type || 0)
    const grade = Number(b?.grade || 0)
    if (grade > peakGrade)
      peakGrade = grade
    const existing = active.get(type)
    if (!existing) {
      hasNew = true
      score += 300 + grade * 40
    }
    else if (grade > existing.grade) {
      hasUpgrade = true
      score += 200 + (grade - existing.grade) * 50 + grade * 20
    }
  }
  if (hasNew)
    return { key: 'new', label: '新增特长', score, peakGrade }
  if (hasUpgrade)
    return { key: 'upgrade', label: '升级特长', score, peakGrade }
  return { key: 'dup', label: '重复特长', score: 10 + peakGrade, peakGrade }
}

const candidateFilterOptions = computed(() => {
  const list = state.value?.candidates || []
  return [
    { key: 'all' as const, label: '全部', count: list.length },
    { key: 'hireable' as const, label: '可雇佣', count: list.filter((c: any) => !!c?.hireable).length },
    { key: 'buffed' as const, label: '带特长', count: list.filter((c: any) => (c?.buffs || []).some((b: any) => Number(b?.type || 0) > 0)).length },
  ]
})

const filteredSortedCandidates = computed(() => {
  const list = [...(state.value?.candidates || [])].filter((c: any) => {
    if (candidateFilter.value === 'hireable')
      return !!c?.hireable
    if (candidateFilter.value === 'buffed')
      return (c?.buffs || []).some((b: any) => Number(b?.type || 0) > 0)
    return true
  })
  const minWage = (c: any) => {
    const wages = (c?.options || []).map((o: any) => Number(o?.wage || 0)).filter((w: number) => Number.isFinite(w) && w >= 0)
    return wages.length ? Math.min(...wages) : Number.MAX_SAFE_INTEGER
  }
  return list.sort((a: any, b: any) => {
    const hireDiff = Number(!!b?.hireable) - Number(!!a?.hireable)
    if (hireDiff)
      return hireDiff
    const ea = candidateEval(a)
    const eb = candidateEval(b)
    if (eb.score !== ea.score)
      return eb.score - ea.score
    if (eb.peakGrade !== ea.peakGrade)
      return eb.peakGrade - ea.peakGrade
    return minWage(a) - minWage(b)
  })
})
function trustSenderOptionLabel(value: unknown): string {
  const code = Number(value || 0)
  if (code === 1)
    return '认真工作'
  if (code === 2)
    return '划水摸鱼'
  return '未选择'
}
function trustReceiverOptionLabel(value: unknown): string {
  const code = Number(value || 0)
  if (code === 1)
    return '信任该员工'
  if (code === 2)
    return '检查该员工'
  return '待回应'
}
function trustNextActionLabel(value: unknown): string {
  const code = Number(value || 0)
  if (code === 1)
    return '发起互动'
  if (code === 2)
    return '回应互动'
  if (code === 3)
    return '查看结果'
  return '未知'
}
const selfJobTrustView = computed(() => pickEmployeeTrustCheckView(state.value?.employ?.selfJob?.trustChecks))
const selfJobTrustPreview = computed(() => getEmployeeTrustOptionPreview(selfJobTrustView.value, trustOption.value))
const selfJobTrustCost = computed(() => getTrustCheckCostSummary(selfJobTrustView.value, state.value?.bag))
const activeTrustSettled = computed(() => getTrustCheckSettledSummary(trustCheck.value))
const activeTrustExpected = computed(() => {
  const current = trustCheck.value
  if (!current)
    return null
  const source = Array.isArray(current.outcomes) && current.outcomes.length > 0 ? current : selfJobTrustView.value
  return getEmployeeTrustOptionPreview(source, current.senderOption)
})
const activeTrustCost = computed(() => getTrustCheckCostSummary(trustCheck.value, state.value?.bag))
async function startTrustCheck(job: any) {
  const option = Number(trustOption.value) === 2 ? 2 : 1
  const result = await act('trustCheckStart', { employmentId: job.employmentId, option })
  if (result?.trustCheck)
    trustCheck.value = { ...result.trustCheck, employmentId: job.employmentId, shopName: job.shopName }
  else if (result)
    await reload()
}
async function decideTrustCheck(option: number) {
  const current = trustCheck.value
  if (!current || (option !== 1 && option !== 2))
    return
  const result = await act('trustCheckDecide', { employmentId: current.employmentId, checkId: current.checkId, option })
  if (result) {
    trustCheck.value = result.trustCheck ? { ...result.trustCheck, employmentId: current.employmentId, shopName: current.shopName } : null
    await reload()
  }
}
async function markTrustCheckViewed() {
  const current = trustCheck.value
  if (!current)
    return
  const result = await act('trustCheckMarkViewed', { employmentId: current.employmentId, checkId: current.checkId })
  if (result) {
    trustCheck.value = null
    await reload()
  }
}
function restock(slot: any) {
  const raw = restockCounts[slot.slotId]
  const remaining = Math.max(0, Number(slot.maxStock) - Number(slot.stock))
  const count = raw === undefined || raw === '' ? remaining : Math.max(1, Math.min(remaining, Number(raw) || remaining))
  void act('restock', { dishId: slot.dishId, slotId: slot.slotId, count })
}
function replaceDish(slot: any) {
  const dishId = Number(replaceSelection[slot.slotId] || 0)
  if (!dishId) {
    toast.warning('请选择要上架的菜谱')
    return
  }
  void act('replaceDish', { slotId: slot.slotId, dishId })
}
function masteredChoices(slot: any) {
  const kind = Number(slot.kind) === 2 ? 2 : 1
  return masteredRecipes.value.filter((recipe: any) => (recipe.type === 'side' ? 2 : 1) === kind)
}
function masteredChoiceOptions(slot: any) {
  return masteredChoices(slot).map((recipe: any) => ({
    label: `${recipe.name}（Lv.${recipe.level || 1}）`,
    value: recipe.recipeId,
  }))
}
const friendTargetOptions = computed(() => (state.value?.friends || []).filter((f: any) => !f.hostType).map((f: any) => ({
  label: `${f.name}（${f.gid}）`,
  value: String(f.gid),
})))
type RestaurantFriendFilterKey = 'all' | 'actionable' | 'hireable' | 'buffed' | 'study' | 'clean' | 'bot'
const restaurantFriendKeyword = ref('')
const restaurantFriendFilter = ref<RestaurantFriendFilterKey>('all')
const restaurantFriendCuisine = ref<string>('all')
const restaurantFriends = computed<any[]>(() => Array.isArray(state.value?.friends) ? state.value.friends : [])
const hasActiveStudy = computed(() =>
  (state.value?.studyDispatches || []).some((d: any) => Number(d?.status) === 1 || Number(d?.status) === 2),
)
const pendingCleanFriend = ref<any>(null)
const expandedFriendGid = ref('')
const quickHireFriendGid = ref('')

const selfSceneVisit = computed(() => {
  const s = state.value
  if (!s)
    return null
  return {
    gid: `self_${String(currentAccountId.value || '0')}`,
    hostType: 0,
    info: s.info,
    cuisineId: s.cuisineId,
    cuisineName: s.cuisineName,
    decor: s.decor,
    layout: s.layout,
    expansion: s.expansion,
    employees: s.employees || [],
    slots: s.slots || [],
    learners: s.learners || [],
    social: s.social || { canCleanTrash: false, trashes: [], socialItems: [] },
    businessForecast: s.businessForecast || null,
  }
})

const selfSceneSummary = computed(() => {
  const s = state.value
  if (!s)
    return null
  const slots = Array.isArray(s.slots) ? s.slots : []
  const dishSlots = slots
    .filter((slot: any) => Number(slot?.kind) === 1 || Number(slot?.kind) === 2)
    .slice()
    .sort((a: any, b: any) => (Number(a?.kind || 0) - Number(b?.kind || 0)) || (Number(a?.slotId || 0) - Number(b?.slotId || 0)))
    .slice(0, 6)
    .map((slot: any) => {
      const kind = Number(slot?.kind || 0)
      const dishId = Number(slot?.dishId || 0)
      const active = Boolean(slot?.active && dishId > 0)
      const stock = Math.max(0, Number(slot?.stock || 0))
      const maxStock = Math.max(0, Number(slot?.maxStock || 0))
      const unlocked = slot?.unlocked !== false
      const unlockLevel = Math.max(0, Number(slot?.unlockLevel || 0))
      const stockPercent = maxStock > 0 ? Math.min(100, Math.max(0, Math.round((stock / maxStock) * 100))) : 0
      return {
        slotId: Number(slot?.slotId || 0),
        kind,
        kindName: String(slot?.kindName || (kind === 1 ? '主菜' : '配餐')),
        dishId,
        dishName: String(slot?.dishName || ''),
        dishIcon: String(slot?.dishIcon || (dishId > 0 ? `/restaurant-assets/dishes/${dishId}.png` : '')),
        stock,
        maxStock,
        active,
        unlocked,
        unlockLevel,
        soldOut: active && stock === 0,
        stockPercent,
      }
    })
  const activeSlots = slots.filter((slot: any) => slot?.active && Number(slot?.dishId || 0) > 0)
  const activeDishCount = activeSlots.length
  const totalStock = activeSlots.reduce((sum: number, slot: any) => sum + Math.max(0, Number(slot?.stock || 0)), 0)
  const totalMaxStock = activeSlots.reduce((sum: number, slot: any) => sum + Math.max(0, Number(slot?.maxStock || 0)), 0)
  const sellOutAtMs = Number(overviewForecast.value?.sellOutAtMs || 0)
  const sellOutText = sellOutAtMs > 0
    ? new Date(sellOutAtMs).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '-'

  const employees = Array.isArray(s.employees) ? s.employees.filter((e: any) => !e?.expired) : []
  const chefCount = employees.filter((e: any) => Number(e?.role) === 1).length
  const waiterCount = employees.filter((e: any) => Number(e?.role) === 2).length
  const securityCount = employees.filter((e: any) => Number(e?.role) === 3).length

  const decorScore = s.decor?.score != null ? Number(s.decor.score) : null
  const decorLevel = Number(s.decor?.level || 0)
  const cuisineName = s.cuisineName || '-'
  const restaurantLevel = Number(s.info?.level || 0)

  const coinPerHour = Number(overviewForecast.value?.coinPerHour || 0)
  const businessPrimary = coinPerHour > 0
    ? `${fmt(coinPerHour)} 金币/时`
    : (activeDishCount > 0 ? '营业中' : '-')
  const trashCount = Array.isArray(s.social?.trashes) ? s.social.trashes.length : 0
  const learnerCount = Array.isArray(s.learners) ? s.learners.length : 0

  return {
    dishSlots,
    activeDishCount,
    totalStock,
    totalMaxStock,
    sellOutText,
    employeeCount: employees.length,
    chefCount,
    waiterCount,
    securityCount,
    decorScore,
    decorLevel,
    cuisineName,
    restaurantLevel,
    businessPrimary,
    trashCount,
    learnerCount,
  }
})

const friendHireRoles = reactive<Record<string, number>>({})
const visitLoadingGid = ref('')
const visitDetails = ref<Record<string, any>>({})

watch(visit, (next) => {
  if (next?.gid)
    visitDetails.value = { ...visitDetails.value, [String(next.gid)]: next }
})

function friendVisitOf(gid: unknown) {
  const key = String(gid ?? '')
  if (!key)
    return null
  if (visit.value && String(visit.value.gid ?? '') === key)
    return visit.value
  return visitDetails.value[key] || null
}

function activeVisitSlots(detail: any) {
  return Array.isArray(detail?.slots) ? detail.slots.filter((s: any) => s.active && s.dishId > 0) : []
}

function visitStockPercent(slot: any) {
  const max = Number(slot?.maxStock || 0)
  const stock = Number(slot?.stock || 0)
  if (max <= 0)
    return 0
  return Math.min(100, Math.max(0, Math.round((stock / max) * 100)))
}

const cleanFriendModalTarget = computed(() => {
  const target = pendingCleanFriend.value
  if (!target)
    return null
  const parts: string[] = []
  if (target.restaurantLevel > 0)
    parts.push(`餐厅 Lv.${target.restaurantLevel}`)
  if (target.cuisineName)
    parts.push(target.cuisineName)
  parts.push(`GID ${target.gid}`)
  return {
    name: target.name,
    avatarUrl: target.avatarUrl || '',
    subtitle: parts.join(' · '),
    badge: target.trashCount > 0 ? `可清理 ${target.trashCount} 处` : '清理垃圾',
    badgeTone: 'emerald' as const,
  }
})
function hasFriendBuffs(friend: any): boolean {
  return !friend?.hostType && (friend?.staffInfo?.todayBuffs || []).some((b: any) => Number(b?.type || 0) > 0)
}

function defaultFriendHireRole(info: any): number {
  const buffs = (info?.todayBuffs || []).filter((b: any) => Number(b?.type || 0) > 0)
  let bestRole = 0
  let bestGrade = -1
  for (const b of buffs) {
    const role = Number(b?.scopeRole || 0)
    const grade = Number(b?.grade || 0)
    if (role >= 1 && role <= 3 && grade > bestGrade) {
      bestGrade = grade
      bestRole = role
    }
  }
  return bestRole || 1
}

function friendBuffEval(info: any): { key: 'new' | 'upgrade' | 'dup' | 'none', label: string } {
  const buffs = (info?.todayBuffs || []).filter((b: any) => Number(b?.type || 0) > 0)
  if (!buffs.length)
    return { key: 'none', label: '无特长' }
  const active = activeStaffBuffMap.value
  let hasNew = false
  let hasUpgrade = false
  for (const b of buffs) {
    const type = Number(b?.type || 0)
    const grade = Number(b?.grade || 0)
    const existing = active.get(type)
    if (!existing)
      hasNew = true
    else if (grade > existing.grade)
      hasUpgrade = true
  }
  if (hasNew)
    return { key: 'new', label: '新增' }
  if (hasUpgrade)
    return { key: 'upgrade', label: '升级' }
  return { key: 'dup', label: '已有' }
}

function friendStaffTiming(info: any): { text: string, urgent: boolean, expired: boolean } {
  const endMs = Number(info?.endAtMs || (info?.endAt ? Number(info.endAt) * 1000 : 0))
  if (!endMs)
    return { text: '', urgent: false, expired: false }
  const remainMs = endMs - effectiveNowMs.value
  if (remainMs <= 0)
    return { text: '', urgent: true, expired: true }
  const text = formatStaffCountdown(remainMs)
  const urgent = Math.ceil(remainMs / 1000) <= 600
  return { text, urgent, expired: false }
}

function friendStaffStatusPill(info: any): { text: string, cls: string } | null {
  if (!info)
    return null
  const timing = friendStaffTiming(info)
  const rem = timing.text
  const urgentCls = timing.urgent ? ' friend-staff-pill--urgent' : ''
  const rolePart = info.workingJobName ? `·${info.workingJobName}` : ''
  if (info.canHire)
    return { text: '可招聘', cls: 'friend-staff-pill--hireable' }
  if (info.inMyShop)
    return { text: `本店打工中${rolePart}${rem ? ` · 剩余 ${rem}` : (timing.expired ? ' · 已到期待刷新' : '')}`, cls: `friend-staff-pill--mine${urgentCls}` }
  if (info.isWorking) {
    const shopPart = info.employerShopName ? `（${info.employerShopName}）` : ''
    return { text: `打工中${shopPart}${rolePart}${rem ? ` · ${rem}` : (timing.expired ? ' · 已结束待刷新' : '')}`, cls: `friend-staff-pill--working${urgentCls}` }
  }
  if (info.isResting)
    return { text: `休息中${rem ? ` · ${rem}` : (timing.expired ? ' · 已结束待刷新' : '')}`, cls: `friend-staff-pill--resting${urgentCls}` }
  return null
}

function toggleQuickHire(friend: any) {
  const key = String(friend?.gid ?? '')
  if (!key)
    return
  if (quickHireFriendGid.value !== key && isStaffCapacityFull.value) {
    toast.warning(hireBlockReason())
    return
  }
  quickHireFriendGid.value = quickHireFriendGid.value === key ? '' : key
}

async function hireFriendFromList(friend: any, option: any) {
  const gidKey = String(friend?.gid ?? '')
  const info = friend?.staffInfo
  if (!gidKey || !info?.canHire || !option?.optionId)
    return
  const role = Number(friendHireRoles[gidKey] || defaultFriendHireRole(info))
  const blocked = hireBlockReason(role)
  if (blocked) {
    toast.warning(blocked)
    return
  }
  await act('hire', {
    staffCfgId: Number(friend.gid) || 0,
    optionId: Number(option.optionId),
    role,
    source: 2,
    targetId: gidKey,
  })
  quickHireFriendGid.value = ''
}

const restaurantFriendFilterOptions = computed(() => {
  const list = restaurantFriends.value
  return [
    { key: 'all', label: '全部好友', count: list.length },
    { key: 'actionable', label: '可互动', count: list.filter(f => Boolean(f.canStudy || f.canCleanTrash)).length },
    { key: 'hireable', label: '可招聘', count: list.filter(f => Boolean(!f.hostType && f.staffInfo?.canHire)).length },
    { key: 'buffed', label: '有特长', count: list.filter(f => hasFriendBuffs(f)).length },
    { key: 'study', label: '可偷师', count: list.filter(f => Boolean(f.canStudy)).length },
    { key: 'clean', label: '可打扫', count: list.filter(f => Boolean(f.canCleanTrash && !f.hostType)).length },
    { key: 'bot', label: '机器人', count: list.filter(f => Boolean(f.hostType)).length },
  ]
})
const restaurantFriendCuisineOptions = computed(() => {
  const counts = new Map<number, number>()
  for (const f of restaurantFriends.value) {
    const cid = Number(f?.cuisineId || 0)
    if (cid > 0)
      counts.set(cid, (counts.get(cid) || 0) + 1)
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([cid, count]) => ({ key: String(cid), label: cuisineName(cid), count }))
})
const filteredRestaurantFriends = computed(() => {
  const kw = restaurantFriendKeyword.value.trim().toLowerCase()
  return restaurantFriends.value.filter((friend) => {
    if (restaurantFriendFilter.value === 'actionable' && !(friend.canStudy || friend.canCleanTrash))
      return false
    if (restaurantFriendFilter.value === 'hireable' && !(!friend.hostType && friend.staffInfo?.canHire))
      return false
    if (restaurantFriendFilter.value === 'buffed' && !hasFriendBuffs(friend))
      return false
    if (restaurantFriendFilter.value === 'study' && !friend.canStudy)
      return false
    if (restaurantFriendFilter.value === 'clean' && !(friend.canCleanTrash && !friend.hostType))
      return false
    if (restaurantFriendFilter.value === 'bot' && !friend.hostType)
      return false
    if (restaurantFriendCuisine.value !== 'all' && String(friend.cuisineId || 0) !== restaurantFriendCuisine.value)
      return false
    if (!kw)
      return true
    return String(friend.name || '').toLowerCase().includes(kw)
      || String(friend.restaurantName || '').toLowerCase().includes(kw)
      || String(friend.gid || '').includes(kw)
  })
})
function restockRecipe(recipe: any) {
  const slotId = Number(recipe?.cardState?.slotId || 0)
  if (!slotId)
    return
  void act('restock', { slotId, dishId: recipe.recipeId })
}
function replaceRecipe(recipe: any) {
  const slotId = Number(recipe?.cardState?.slotId || 0)
  if (!slotId)
    return
  void act('replaceDish', { slotId, dishId: recipe.recipeId })
}
function hire(candidate: any, option: any) {
  const role = Number(hireRoles[candidateRoleKey(candidate)] || defaultCandidateRole(candidate))
  const blocked = hireBlockReason(role)
  if (blocked) {
    toast.warning(blocked)
    return
  }
  const targetId = candidate.person?.uid && candidate.person.uid !== '0' ? String(candidate.person.uid) : ''
  void act('hire', { staffCfgId: candidate.staffCfgId, optionId: option.optionId, role, source: candidate.type || 1, targetId })
}
function selectedIngredients(recipe: any): number[] {
  return trialSelections[Number(recipe?.recipeId)] || []
}
function toggleIngredient(recipe: any, id: number) {
  const key = Number(recipe.recipeId)
  const list = trialSelections[key] || []
  const next = list.includes(id) ? list.filter(x => x !== id) : [...list, id]
  if (next.length > 4) {
    toast.warning('一次最多选择 4 种食材')
    return
  }
  trialSelections[key] = next
}
function trialRecipe(recipe: any) {
  const ids = selectedIngredients(recipe)
  if (!ids.length) {
    toast.warning('请先选择用于试做的食材')
    return
  }
  void act('trial', { recipeId: recipe.recipeId, ingredientIds: ids })
}
function revealRecipe(recipe: any) {
  void act('revealRecipe', { recipeId: recipe.recipeId })
}
function research(recipe: any) {
  if (!recipe?.canResearch)
    return
  void act('research', { recipeId: recipe.recipeId })
}
function claimOpeningTask(task: any) {
  if (!task?.canClaim)
    return
  void act('claimOpeningTask', { taskId: task.taskId })
}
function claimOpeningTier(tier: any) {
  if (!tier?.canClaim)
    return
  void act('claimOpeningTier', { tierId: tier.tierId })
}
function claimOpeningAll() {
  if (!(opening.value?.claimableTaskCount || opening.value?.claimableTierCount))
    return
  void act('claimOpeningAll')
}
function claimBattlePass(tier: any) {
  if (!tier?.canClaim)
    return
  void act('claimBattlePass', { tierId: tier.tierId })
}
function claimBattlePassAll() {
  if (!battlePass.value?.claimableCount)
    return
  void act('claimBattlePassAll')
}
function formatDurationSec(raw: unknown): string {
  const total = Math.max(0, Math.floor(Number(raw) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return `${hours}时${minutes}分${seconds}秒`
}
function currencyEmoji(id: unknown): string {
  return ITEM_EMOJI[String(Number(id || 0))] || '🪙'
}
function unlockLabel(recipe: any): string {
  const level = Number(recipe?.level || 1)
  const current = Number(state.value?.info?.level || 0)
  if (Number(recipe?.status) === 3 || level > current)
    return `需餐厅${level}级`
  return `Lv.${level} 解锁`
}
function switchMallTab(slotType: number) {
  if (busy.value || Number(slotType) === Number(mallSlot.value))
    return
  mallSlot.value = Number(slotType)
}
function mallQuantity(product: any): number {
  const max = product?.remaining === null || product?.remaining === undefined ? 999 : Math.max(1, Number(product.remaining))
  const raw = mallQuantities[product.productId]
  const n = raw === undefined || raw === '' ? 1 : Math.floor(Number(raw) || 1)
  return Math.min(max, Math.max(1, n))
}
function buyMallProduct(product: any) {
  if (!product?.canBuy) {
    toast.warning(product?.unavailableReason || '该商品当前不可购买')
    return
  }
  void act('buyMallGoods', {
    slotType: Number(activeMallTab.value?.slotType || mallSlot.value),
    goodsId: product.productId,
    expected: { free: product.isFree, currency: product.price.itemId, unit: product.price.count, name: product.name },
    count: product.isFree ? 1 : mallQuantity(product),
  })
}
function mallButtonText(product: any): string {
  if (!product?.isFree)
    return '购买'
  if (product.isOwned || product.remaining === 0)
    return '已领取'
  if (product.share?.shareOnly && product.share?.status !== 2)
    return '需先分享'
  return '免费领取'
}
function productIcon(product: any): string {
  const pic = String(product?.pic || '').trim()
  if (pic && /^(https?:)?\/\//.test(pic))
    return pic
  return product?.rewards?.[0]?.icon || ''
}
function dispatchTuition(d: any): { itemId: number, name: string, amount: number } | null {
  const t = d?.tuition
  const amount = Number(t?.amount || 0)
  const itemId = Number(t?.itemId || 0)
  if (itemId <= 0 || amount <= 0)
    return null
  return { itemId, name: String(t?.name || `道具 ${itemId}`), amount }
}
function recallStudy(d: any) {
  const tuition = dispatchTuition(d)
  if (tuition) {
    if (tuition.itemId === 1004) {
      if (typeof window !== 'undefined' && !window.confirm(`结清该偷师学费需消耗钻石 ×${tuition.amount}，确认支付并结算吗？`))
        return
      void act('payStudyTuition', { dispatchId: d.dispatchId, allowDiamond: true })
      return
    }
    void act('payStudyTuition', { dispatchId: d.dispatchId })
    return
  }
  void act('recallStudy', { dispatchId: d.dispatchId })
}
async function focusFriendStudySection(gid: unknown) {
  await nextTick()
  document.getElementById(`visit-study-${String(gid ?? '')}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

async function visitFriend(friend: any, options?: { focusStudy?: boolean, forceReload?: boolean }) {
  if (!friend?.gid)
    return
  const gid = String(friend.gid)
  if (expandedFriendGid.value === gid && !options?.focusStudy && !options?.forceReload) {
    expandedFriendGid.value = ''
    restaurant.clearVisit()
    return
  }
  expandedFriendGid.value = gid
  visitLoadingGid.value = gid
  const hostType = Number(friend.hostType)
  try {
    const res = await act('visitFriend', {
      gid: friend.gid,
      ...(Number.isSafeInteger(hostType) ? { hostType } : {}),
    })
    if (res?.visit)
      visitDetails.value = { ...visitDetails.value, [gid]: res.visit }
    if (res && options?.focusStudy) {
      await focusFriendStudySection(gid)
    }
  }
  finally {
    if (visitLoadingGid.value === gid)
      visitLoadingGid.value = ''
  }
}
function cleanFriend(friend: any) {
  if (!friend?.gid)
    return
  const gid = String(friend.gid)
  const matched = restaurantFriends.value.find((item: any) => String(item?.gid ?? '') === gid)
  const detail = friendVisitOf(gid)
  const cid = Number(matched?.cuisineId || friend.cuisineId || 0)
  pendingCleanFriend.value = {
    gid,
    name: String(matched?.name || friend.name || detail?.info?.name || `GID ${gid}`),
    avatarUrl: String(matched?.avatarUrl || friend.avatarUrl || ''),
    restaurantLevel: Number(matched?.restaurantLevel || matched?.level || detail?.info?.level || 0),
    cuisineName: cid > 0 ? cuisineName(cid) : '',
    trashCount: Number(detail?.social?.trashes?.length ?? matched?.trashCount ?? friend.trashCount ?? 0),
  }
}
async function confirmCleanFriend() {
  const target = pendingCleanFriend.value
  if (!target?.gid)
    return
  const res = await act('cleanTrash', { gid: target.gid })
  if (res) {
    const cached = visitDetails.value[target.gid]
    if (cached) {
      visitDetails.value = {
        ...visitDetails.value,
        [target.gid]: {
          ...cached,
          social: { ...(cached.social || {}), canCleanTrash: false, trashes: [] },
        },
      }
    }
    pendingCleanFriend.value = null
  }
}
function dispatchStudy(candidate: any, targetDetail?: any) {
  const gid = String(targetDetail?.gid || visit.value?.gid || expandedFriendGid.value || '')
  if (!gid)
    return
  void act('dispatchStudy', {
    gid,
    recipeId: candidate.recipeId,
    hostType: Number(visit.value?.hostType || 0),
  })
}
function chooseFurniture(item: any) {
  selectedFurniture.value = item
  restaurant.clearLayoutPreview()
}
function isBuildLocked(item: any): boolean {
  if (item?.isSkin && Number(item?.owned || 0) > 0)
    return false
  return Number(item.unlockRestaurantLevel || 0) > Number(state.value?.info?.level || 0)
    || Number(item.unlockDecorLevel || 0) > Number(state.value?.decor?.level || 0)
}
function buildItemIconSrc(item: any): string {
  const key = `build-${item.furnitureCfgId}`
  const primary = String(item.furnitureIcon || '')
  const fallback = String(item.fallbackIcon || '')
  if (primary && !failedImages[key])
    return primary
  if (fallback && fallback !== primary && !failedImages[`${key}:fb`])
    return fallback
  return ''
}
function onBuildItemIconError(item: any) {
  const key = `build-${item.furnitureCfgId}`
  if (!failedImages[key]) {
    failedImages[key] = true
    return
  }
  failedImages[`${key}:fb`] = true
}
function lockText(item: any): string {
  const need: string[] = []
  if (Number(item.unlockRestaurantLevel || 0) > Number(state.value?.info?.level || 0))
    need.push(`餐厅${item.unlockRestaurantLevel}级解锁`)
  if (Number(item.unlockDecorLevel || 0) > Number(state.value?.decor?.level || 0))
    need.push(`装修${item.unlockDecorLevel}级解锁`)
  return need.join(' · ') || '已解锁'
}
function canChooseBuildItem(item: any): boolean {
  if (isBuildLocked(item))
    return false
  if (item.isSkin)
    return true
  return Number(item.remaining || 0) > 0 || Number(item.ownedCount || 0) > 0 || Number(item.price || 0) > 0
}
function buildItemStatus(item: any): string {
  if (isBuildLocked(item))
    return lockText(item)
  const priceUnit = isDiamondDecorItem(item) ? '钻石' : '美食金币'
  if (item.isSkin) {
    if (Number(item.owned || 0) > 0)
      return '已拥有'
    return Number(item.price || 0) > 0 ? `${fmt(item.price)} ${priceUnit}` : '剩余:0'
  }
  const remaining = Number(item.remaining || 0)
  if (remaining > 0 || Number(item.ownedCount || 0) > 0 || Number(item.price || 0) <= 0)
    return `剩余:${fmt(remaining)}`
  return `${fmt(item.price)} ${priceUnit}`
}

async function previewDecor(payload: any) {
  await act('previewLayout', payload)
}
async function saveDecor(payload: any) {
  const result = await act('saveLayout', payload)
  if (result)
    await reload()
}

function fmt(value: unknown): string {
  const n = Number(value || 0)
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '0'
}
function fmtSec(value: unknown): string {
  const n = Number(value || 0)
  if (!n)
    return '—'
  return new Date(n * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
function fmtRemaining(seconds: unknown): string {
  const n = Math.max(0, Number(seconds || 0))
  if (n <= 0)
    return '可召回'
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  const s = Math.floor(n % 60)
  if (h > 0)
    return `${h}时${String(m).padStart(2, '0')}分`
  return `${m}分${String(s).padStart(2, '0')}秒`
}
function dispatchRemaining(d: any): number {
  if (d.status !== 1)
    return 0
  const delta = Math.max(0, Math.floor((nowMs.value - Number(state.value?.fetchedAt || nowMs.value)) / 1000))
  return Math.max(0, Number(d.durationSec || 0) - Number(d.elapsedSec || 0) - delta)
}
function dispatchBadgeText(d: any): string {
  if (dispatchTuition(d))
    return '待结算'
  if (Number(d.status) === 2)
    return '可召回'
  return '偷师中'
}
function dispatchStatusText(d: any): string {
  const tuition = dispatchTuition(d)
  if (Number(d.status) === 2 && tuition)
    return `待缴学费 ${tuition.name} ×${tuition.amount}`
  if (Number(d.status) === 2)
    return '已完成，待召回'
  const remaining = dispatchRemaining(d)
  return remaining > 0 ? `剩余 ${fmtRemaining(remaining)}` : '等待同步完成'
}
function dispatchProgress(d: any): number {
  if (Number(d.status) === 2)
    return 100
  const total = Number(d.durationSec || 0)
  if (!total)
    return 0
  return Math.min(100, Math.max(0, Math.round((total - dispatchRemaining(d)) / total * 100)))
}
function researchRemaining(recipe: any): number {
  if (recipe.status !== 4)
    return 0
  const end = Number(recipe.researchEndMs || 0)
  if (end > 0)
    return Math.max(0, Math.ceil((end - nowMs.value) / 1000))
  return Math.max(0, Number(recipe.researchRemainingSec || 0))
}
/** 研发总时长由服务端下发，缺失时不伪造分母。 */
function researchProgress(recipe: any): number {
  const total = Number(recipe.researchDurationMs || 0) / 1000
  if (!total)
    return 0
  return Math.min(100, Math.max(0, Math.round((total - researchRemaining(recipe)) / total * 100)))
}
function researchStatusText(recipe: any): string {
  const remaining = researchRemaining(recipe)
  return remaining > 0 ? `剩余 ${fmtRemaining(remaining)}` : '等待同步完成'
}
function itemIcon(id: unknown): string {
  return ITEM_ICONS[String(Number(id || 0))] || ''
}
function itemName(id: unknown): string {
  return ITEM_NAMES[String(Number(id || 0))] || `道具 ${Number(id || 0)}`
}
function markImageFailed(key: string) {
  failedImages[key] = true
}
</script>

<style scoped src="@/styles/overview.css"></style>

<template>
  <div class="page-stack restaurant-page">
    <SegmentedTabs v-if="subTabs.length > 1" v-model="sectionModel" :options="sectionOptions" aria-label="餐厅分区" />

    <EmptyState v-if="!currentAccountId" title="请先选择账号" description="在左侧选择账号后查看餐厅" icon="i-carbon-user-avatar" />

    <template v-else>
      <div v-if="!state && loading" class="rest-card rest-muted">正在进入餐厅场景并读取数据…</div>

      <div v-else-if="error && !state" class="rest-card rest-error">
        <div class="rest-error__title">餐厅数据读取失败</div>
        <div class="rest-error__text">{{ error }}</div>
        <BaseButton variant="secondary" size="sm" @click="reload">重试</BaseButton>
      </div>

      <div v-else-if="state && !state.exists" class="rest-card create-card">
        <div class="rest-kicker">还没有餐厅</div>
        <h2 class="create-card__title">开设我的餐厅</h2>
        <p class="rest-muted-text">需要先在 QQ 经典农场中解锁餐厅玩法；创建后即可在这里补货、研发菜谱、偷师、装修和雇佣员工。</p>
        <div class="create-form">
          <label>
            <span>餐厅名称</span>
            <input v-model="createForm.name" maxlength="20" placeholder="比如：泉畔食坊">
          </label>
          <label>
            <span>主菜系</span>
            <BaseSelect v-model="createForm.cuisineId" size="sm" :options="CUISINE_OPTIONS" />
          </label>
          <label>
            <span>餐厅形象</span>
            <BaseSelect v-model="createForm.avatar" size="sm" :options="AVATAR_OPTIONS" />
          </label>
        </div>
        <BaseButton variant="primary" :loading="busy" @click="submitCreate">开张</BaseButton>
        <div v-if="error" class="rest-inline-error">{{ error }}</div>
      </div>

      <template v-else-if="state">
        <div v-if="error" class="rest-alert rest-alert--error">
          <span>{{ error }}</span>
          <BaseButton variant="secondary" size="sm" class="!h-7 !px-2 text-xs" @click="reload">重试</BaseButton>
        </div>

        <!-- 概览 -->
        <template v-if="section === 'overview'">
          <div class="overview-band">
            <div class="overview-grid">
              <!-- 账号与餐厅信息 -->
              <section class="ov-card ov-account ov-account--rest">
                <div class="ov-account__head">
                  <div class="ov-avatar" :class="{ 'is-online': isOnline }">
                    <img v-if="avatar && avatar !== failedAvatar" :key="avatar" :src="avatar" alt="" @error="failedAvatar = avatar">
                    <span v-else class="i-carbon-user-avatar" />
                    <i class="ov-avatar__dot" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="ov-account__name-row">
                      <strong class="ov-account__name" :title="displayName">{{ displayName }}</strong>
                      <span class="ov-level ov-level--rest">餐厅 Lv.{{ state.info.level }}</span>
                    </div>
                    <div class="ov-presence">
                      <span class="ov-presence__state" :class="isOnline ? 'is-online' : 'is-offline'">{{ isOnline ? '在线' : '离线' }}</span>
                      <span class="ov-presence__item"><span class="i-carbon-store" />{{ state.info.name }}</span>
                      <span class="ov-presence__pill">{{ state.cuisineName }}</span>
                      <span v-if="platformLabel" class="ov-presence__item">{{ platformLabel }}</span>
                    </div>
                  </div>
                  <BaseButton variant="ghost" class="!h-8 !w-8 !px-0" :loading="loading || busy" title="刷新餐厅" aria-label="刷新餐厅" @click="reload">
                    <span class="i-carbon-renew text-base" />
                  </BaseButton>
                </div>

                <div class="ov-exp-stack">
                  <div class="ov-exp">
                    <div class="ov-exp__labels">
                      <span class="ov-exp__title">
                        <img src="/restaurant-assets/items/1104.png" alt="" class="ov-exp__icon">
                        餐厅等级 · Lv.{{ state.info.level }}
                      </span>
                      <span class="ov-exp__value">{{ restaurantLevelBar.valueText }}<b>{{ restaurantLevelBar.badgeText }}</b></span>
                    </div>
                    <div class="ov-exp__track">
                      <div
                        class="ov-exp__bar ov-exp__bar--level"
                        :class="{ 'ov-exp__bar--pending': !restaurantLevelBar.available }"
                        :style="{ width: restaurantLevelBar.available ? `${restaurantLevelBar.percent}%` : '100%' }"
                      />
                    </div>
                  </div>

                  <div class="ov-exp">
                    <div class="ov-exp__labels">
                      <span class="ov-exp__title">
                        <img src="/restaurant-assets/ui/icon-score.png" alt="" class="ov-exp__icon">
                        装修评分 · Lv.{{ state.decor.level }}
                      </span>
                      <span class="ov-exp__value">{{ fmt(state.decor.score) }} / {{ fmt(state.decor.nextLevelScore) }}<b>{{ decorPercent }}%</b></span>
                    </div>
                    <div class="ov-exp__track">
                      <div class="ov-exp__bar ov-exp__bar--decor" :style="{ width: `${decorPercent}%` }" />
                    </div>
                  </div>
                </div>

                <div v-if="overviewForecast" class="ov-forecast-strip">
                  <span v-if="overviewForecast.coinPerHour > 0" class="ov-forecast-chip">
                    <img src="/restaurant-assets/items/1034.png" alt="">
                    +{{ fmt(overviewForecast.coinPerHour) }}/时
                  </span>
                  <span v-if="overviewForecast.expPerHour > 0" class="ov-forecast-chip">
                    <img src="/restaurant-assets/items/1104.png" alt="">
                    +{{ fmt(overviewForecast.expPerHour) }}/时
                  </span>
                  <span v-if="overviewForecast.ordersPerHour > 0" class="ov-forecast-chip">
                    <span class="i-carbon-receipt" />
                    {{ fmt(overviewForecast.ordersPerHour) }} 单/时
                  </span>
                  <span v-if="overviewForecast.sellOutAtMs > 0" class="ov-forecast-chip ov-forecast-chip--muted">
                    <span class="i-carbon-time" />
                    预计售罄 {{ new Date(overviewForecast.sellOutAtMs).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}
                  </span>
                </div>

                <div class="ov-account__foot">
                  <span :title="`${restaurantLevelBar.subText} · 距下一装修档还需 ${fmt(Math.max(0, state.decor.nextLevelScore - state.decor.score))} 评分`">{{ restaurantLevelBar.subText }}</span>
                </div>
              </section>

              <!-- 餐厅资产 -->
              <section class="ov-card ov-card--currency">
                <div class="ov-card__head">
                  <h3 class="ov-card__title">
                    <span class="i-carbon-wallet" aria-hidden="true" />
                    货币总览
                  </h3>
                  <span class="ov-card__hint">餐厅资产</span>
                </div>
                <div class="currency-list">
                  <div v-for="item in assetTiles" :key="item.id" class="currency-row" :class="`currency-row--${item.id}`">
                    <div class="currency-row__badge">
                      <img v-if="!failedImages[`asset-${item.id}`]" class="currency-row__icon" :src="item.icon" :alt="item.name" @error="failedImages[`asset-${item.id}`] = true">
                      <span v-else class="currency-row__emoji">{{ item.emoji }}</span>
                    </div>
                    <div class="currency-row__body">
                      <span class="currency-row__label">{{ item.name }}</span>
                      <strong class="currency-row__value" :title="item.display">{{ item.display }}</strong>
                    </div>
                  </div>
                </div>
              </section>

              <!-- 经营速览 -->
              <section class="ov-card ov-card--stats">
                <div class="ov-card__head">
                  <h3 class="ov-card__title">
                    <span class="i-carbon-chart-bar" aria-hidden="true" />
                    经营速览
                  </h3>
                  <span class="ov-presence__pill" title="餐厅仓库">
                    <span class="i-carbon-cube" aria-hidden="true" />
                    仓库 {{ state.bag?.usedSlots || 0 }}/{{ state.bag?.capacity || '—' }}
                  </span>
                </div>
                <div class="ov-tiles ov-tiles--icon">
                  <div v-for="item in overviewStats" :key="item.key" class="ov-tile ov-tile--rich" :class="`ov-tile--${item.tone}`" :title="item.title || undefined">
                    <span class="ov-tile__label">
                      <span class="ov-tile__badge"><i :class="item.icon" aria-hidden="true" /></span>
                      {{ item.label }}
                    </span>
                    <strong class="ov-tile__value tabular-nums">{{ item.value }}</strong>
                    <span v-if="item.sub" class="ov-tile__sub">{{ item.sub }}</span>
                  </div>
                </div>
              </section>
            </div>
          </div>

          <div class="overview-ops">
            <!-- 餐厅日志：与牧场概览同一套数据源与样式；宽屏时高度跟随右列 -->
            <div class="overview-ops__log-wrap">
              <section class="rest-card overview-ops__log">
              <div class="flex flex-none flex-wrap items-center justify-between gap-2">
                <h3 class="rest-card__title flex items-center gap-2">
                  <span class="i-carbon-catalog text-[var(--theme-primary)]" aria-hidden="true" />
                  餐厅日志 <small>{{ restaurantLogs.length }} 条</small>
                </h3>
                <BaseButton variant="secondary" size="sm" :loading="logsLoading" :disabled="logsLoading" @click="loadRestaurantLogs">
                  刷新
                </BaseButton>
              </div>
              <div v-if="state.automation" class="ov-auto-strip shrink-0">
                <span v-if="state.automation.error" class="rest-inline-error">{{ state.automation.error }}</span>
                <template v-else>
                  <span class="ov-auto-pill" :class="state.automation.nextRunAt ? 'ov-auto-pill--on' : 'ov-auto-pill--off'">
                    <i class="ov-auto-pill__dot" />
                    {{ state.automation.nextRunAt ? '下次巡查 ' + new Date(state.automation.nextRunAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '巡查已暂停' }}
                  </span>
                  <span class="ov-auto-budget">
                    今日已用/预留：
                    <b>金币 {{ fmt(state.automation.budget.spent[1034]) }}</b>
                    · <b>厨神券 {{ fmt(state.automation.budget.spent[1036]) }}</b>
                    · <b>钻石 {{ fmt(state.automation.budget.spent[1004]) }}</b>
                  </span>
                  <span v-if="state.automation.budget.pending" class="rest-inline-error">{{ state.automation.budget.pending }}结果待核对，今日自动消费暂停</span>
                </template>
              </div>
              <div :ref="bindLogContainer" class="overview-ops__log-body ui-subtle-panel relative max-h-[360px] min-h-[120px] overflow-x-hidden overflow-y-auto rounded-xl p-1.5 text-sm sm:p-2" @scroll="onLogScroll">
                <div v-if="!restaurantLogs.length" class="rest-empty rest-empty--icon">
                  <span class="i-carbon-document-blank" aria-hidden="true" />
                  <span>暂无餐厅日志</span>
                </div>
                <div
                  v-for="entry in restaurantLogs"
                  :key="entry.log.id"
                  class="grid grid-cols-1 mb-0.5 gap-x-2 gap-y-1 border rounded-lg px-2.5 py-1.5 transition-colors sm:grid-cols-[auto_1fr] sm:gap-y-0"
                  :class="runtimeLogRowClass(entry.log)"
                >
                  <span class="select-none whitespace-nowrap pt-0.5 text-xs text-gray-400 font-mono">{{ formatRuntimeLogClock(entry.log.time) }}</span>
                  <div class="min-w-0 flex flex-wrap items-start gap-1">
                    <span v-if="entry.badge" class="shrink-0 rounded px-1.5 py-0.5 text-xs font-bold" :class="entry.badge.class">
                      {{ entry.badge.text }}
                    </span>
                    <span class="min-w-0 break-words leading-5" :class="entry.log.level === 'error' ? 'text-red-600 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'">
                      {{ entry.log.msg }}
                    </span>
                  </div>
                </div>
              </div>
              </section>
            </div>
            <div class="overview-ops__side">
              <!-- 偷师进行中 -->
              <section v-if="activeDispatches.length" class="rest-card study-banner">
                <div
                  v-for="d in activeDispatches"
                  :key="d.dispatchId"
                  class="study-banner__item"
                  :class="{
                    'study-banner__item--tuition': !!dispatchTuition(d),
                    'study-banner__item--ready': !dispatchTuition(d) && Number(d.status) === 2,
                  }"
                >
                  <div class="study-banner__main">
                    <div class="study-banner__thumb">
                      <img
                        v-if="d.dish?.icon && !failedImages[`study-${d.recipeId}`]"
                        class="study-banner__img"
                        :src="d.dish.icon"
                        :alt="d.dish.name"
                        @error="markImageFailed(`study-${d.recipeId}`)"
                      >
                      <span v-else class="i-carbon-restaurant study-banner__fallback" aria-hidden="true" />
                    </div>
                    <div class="study-banner__info">
                      <div class="study-banner__top">
                        <span class="study-banner__badge">
                          <span v-if="dispatchTuition(d)" class="i-carbon-warning-alt" aria-hidden="true" />
                          <span v-else-if="Number(d.status) === 2" class="i-carbon-checkmark-outline" aria-hidden="true" />
                          <span v-else class="i-carbon-education" aria-hidden="true" />
                          <span>{{ dispatchBadgeText(d) }}</span>
                        </span>
                        <span class="study-banner__status" :title="dispatchStatusText(d)">
                          <span v-if="Number(d.status) === 1" class="i-carbon-time study-banner__status-icon" aria-hidden="true" />
                          <span class="study-banner__status-text">{{ dispatchStatusText(d) }}</span>
                        </span>
                      </div>
                      <div class="study-banner__target">
                        <strong class="study-banner__dish" :title="d.dish.name">{{ d.dish.name }}</strong>
                        <span class="study-banner__host" :title="`在 ${d.hostName} 的餐厅`">
                          <span class="i-carbon-store study-banner__host-icon" aria-hidden="true" />
                          <span class="study-banner__host-name">{{ d.hostName }}</span>
                        </span>
                      </div>
                      <div class="study-banner__meta">
                        <span class="recipe-level-chip">Lv.{{ d.dish.level || 1 }}</span>
                        <span class="study-banner__cuisine" :title="d.dish.cuisineName">{{ d.dish.cuisineName }}</span>
                      </div>
                    </div>
                  </div>
                  <div class="study-banner__foot">
                    <div class="study-banner__progress">
                      <div class="study-banner__progress-meta">
                        <span class="study-banner__mastery">熟练度 {{ d.pendingMastery ?? 0 }}/{{ d.targetMastery ?? 0 }}</span>
                        <span class="study-banner__pct">{{ dispatchProgress(d) }}%</span>
                      </div>
                      <div class="study-banner__track" role="progressbar" aria-label="偷师进度" :aria-valuenow="dispatchProgress(d)" aria-valuemin="0" aria-valuemax="100">
                        <div class="study-banner__fill" :style="{ width: `${dispatchProgress(d)}%` }" />
                      </div>
                    </div>
                    <div class="study-banner__actions">
                      <BaseButton
                        :variant="dispatchTuition(d) || Number(d.status) === 2 ? 'primary' : 'secondary'"
                        size="sm"
                        class="!h-7 !px-2.5 text-xs study-banner__primary-btn"
                        :class="{ 'study-banner__primary-btn--recall': !dispatchTuition(d) && Number(d.status) !== 2 }"
                        :loading="busy"
                        @click="recallStudy(d)"
                      >
                        {{ dispatchTuition(d) ? '缴学费结算' : '召回' }}
                      </BaseButton>
                      <BaseButton
                        variant="ghost"
                        size="sm"
                        class="!h-7 !px-2 text-xs study-banner__detail-btn"
                        @click="detailDish = d.dish"
                      >
                        查看
                      </BaseButton>
                    </div>
                  </div>
                </div>
              </section>

              <!-- 研发横幅：概览页与偷师横幅并列展示服务端进行中的菜谱研发 -->
              <section v-if="researchingRecipes.length" class="rest-card study-banner">
                <div
                  v-for="recipe in researchingRecipes"
                  :key="recipe.recipeId"
                  class="study-banner__item"
                >
                  <div class="study-banner__main">
                    <div class="study-banner__thumb">
                      <img
                        v-if="recipe.icon && !failedImages[`research-${recipe.recipeId}`]"
                        class="study-banner__img"
                        :src="recipe.icon"
                        :alt="recipe.name"
                        @error="markImageFailed(`research-${recipe.recipeId}`)"
                      >
                      <span v-else class="i-carbon-restaurant study-banner__fallback" aria-hidden="true" />
                    </div>
                    <div class="study-banner__info">
                      <div class="study-banner__top">
                        <span class="study-banner__badge">
                          <span class="i-carbon-time" aria-hidden="true" />
                          <span>研发中</span>
                        </span>
                        <span class="study-banner__status" :title="researchStatusText(recipe)">
                          <span class="i-carbon-time study-banner__status-icon" aria-hidden="true" />
                          <span class="study-banner__status-text">{{ researchStatusText(recipe) }}</span>
                        </span>
                      </div>
                      <div class="study-banner__target">
                        <strong class="study-banner__dish" :title="recipe.name">{{ recipe.name }}</strong>
                      </div>
                      <div class="study-banner__meta">
                        <span class="recipe-level-chip">Lv.{{ recipe.level || 1 }}</span>
                        <span class="study-banner__cuisine" :title="recipe.cuisineName">{{ recipe.cuisineName }}</span>
                      </div>
                    </div>
                  </div>
                  <div class="study-banner__foot">
                    <div class="study-banner__progress">
                      <div class="study-banner__progress-meta">
                        <span class="study-banner__mastery">研发进度</span>
                        <span class="study-banner__pct">{{ researchProgress(recipe) }}%</span>
                      </div>
                      <div class="study-banner__track" role="progressbar" aria-label="研发进度" :aria-valuenow="researchProgress(recipe)" aria-valuemin="0" aria-valuemax="100">
                        <div class="study-banner__fill" :style="{ width: `${researchProgress(recipe)}%` }" />
                      </div>
                    </div>
                    <div class="study-banner__actions">
                      <BaseButton
                        variant="ghost"
                        size="sm"
                        class="!h-7 !px-2 text-xs study-banner__detail-btn"
                        @click="detailDish = recipe"
                      >
                        查看
                      </BaseButton>
                    </div>
                  </div>
                </div>
              </section>

              <!-- 右侧上层卡片 -->
              <section class="rest-card ov-todo-card">
                <div class="rest-card__head">
                  <h3 class="rest-card__title flex items-center gap-2">
                    <span class="i-carbon-task text-[var(--theme-primary)]" aria-hidden="true" />
                    <span>待处理</span>
                  </h3>
                  <div class="rest-actions">
                    <BaseButton variant="primary" size="sm" :loading="busy" :disabled="!lowStockSlots.length" @click="act('restock', { all: true })">一键补货</BaseButton>
                    <BaseButton variant="secondary" size="sm" :loading="busy" @click="act('cleanTrash', { gid: '' })">清理自家垃圾</BaseButton>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <div v-for="item in overviewTodo" :key="item.label" class="rest-todo" :class="{ 'rest-todo--zero': item.muted || !item.value }">
                    <div class="rest-todo__head">
                      <span class="rest-todo__icon" :class="item.icon" />
                      <span class="rest-muted-text">{{ item.label }}</span>
                    </div>
                    <b>{{ item.value }}</b>
                  </div>
                </div>

                <div class="ov-stock-embed">
                  <div v-if="!lowStockSlots.length" class="ov-stock-embed__ok">
                    <span class="i-carbon-checkmark-outline text-emerald-500" aria-hidden="true" />
                    <span>菜品库存充足，暂时不需要补货</span>
                  </div>
                  <template v-else>
                    <div class="ov-stock-embed__head">
                      <span class="ov-stock-embed__title">
                        <span class="i-carbon-inventory-management text-amber-500" aria-hidden="true" />
                        库存预警
                      </span>
                      <span class="rest-tag rest-tag--warn">{{ lowStockSlots.length }} 个槽位未满</span>
                    </div>
                    <p class="rest-muted-text text-xs">
                      展示所有库存低于 100% 的在售槽位；自动补货按策略中的补货阈值与美食金币预算执行。
                    </p>
                    <div class="ov-stock-embed__list">
                      <div v-for="slot in lowStockSlots" :key="slot.slotId" class="rest-row rest-row--compact">
                        <div class="rest-row__dish flex-1">
                          <img class="dish-icon dish-icon--xs" :src="slot.dishIcon" :alt="slot.dishName" @error="markImageFailed(`slot-${slot.slotId}`)">
                          <div class="min-w-0 flex-1">
                            <div class="flex items-center justify-between gap-2">
                              <b class="truncate text-xs">{{ slot.dishName }}</b>
                              <span class="rest-muted-text shrink-0 text-xs tabular-nums">{{ slot.stock }} / {{ slot.maxStock }}</span>
                            </div>
                            <div class="decor-progress__bar mt-1">
                              <div :style="{ width: `${slot.maxStock > 0 ? Math.min(100, Math.round(slot.stock / slot.maxStock * 100)) : 0}%` }" />
                            </div>
                          </div>
                        </div>
                        <BaseButton variant="secondary" size="sm" class="!h-7 !px-2.5 text-xs" :loading="busy" @click="act('restock', { dishId: slot.dishId, slotId: slot.slotId })">补满</BaseButton>
                      </div>
                    </div>
                  </template>
                </div>
              </section>

              <!-- 第二层：当前订单与离线结算 -->
              <section class="rest-card ov-orders-card">
                <div class="rest-card__head">
                  <h3 class="rest-card__title flex items-center gap-2">
                    <span class="i-carbon-receipt text-[var(--theme-primary)]" aria-hidden="true" />
                    <span>当前订单</span>
                  </h3>
                  <span class="rest-tag" :class="orderDisplay.badgeClass">{{ orderDisplay.badgeText }}</span>
                </div>

                <div v-if="!state.orders.length" class="rest-empty rest-empty--icon rest-empty--stack flex-1 justify-center">
                  <div class="rest-empty__main">
                    <span :class="orderDisplay.emptyIcon" aria-hidden="true" />
                    <span>{{ orderDisplay.emptyTitle }}</span>
                  </div>
                  <div v-if="orderDisplay.emptyDesc" class="rest-muted-text rest-empty__desc">
                    {{ orderDisplay.emptyDesc }}
                  </div>
                </div>
                <div v-else>
                  <div v-for="order in state.orders" :key="`${order.orderId}:${order.tableId}`" class="rest-row rest-row--compact">
                    <div class="rest-row__dish">
                      <img v-if="order.mainDishIcon" class="dish-icon dish-icon--xs" :src="order.mainDishIcon" :alt="order.mainDishName">
                      <div class="min-w-0">
                        <b class="text-xs">订单 #{{ order.orderId }} · 桌号 {{ order.tableId }}</b>
                        <div class="rest-muted-text truncate text-xs">{{ order.mainDishName }} + {{ order.sideDishName }}</div>
                      </div>
                    </div>
                    <span class="rest-tag">{{ order.remainingSec > 0 ? `剩余 ${order.remainingSec} 秒` : '已完成' }}</span>
                  </div>
                </div>
                <div v-if="lastOfflineSettlement" class="ov-settlement">
                  <div class="ov-settlement__head">
                    <span class="ov-settlement__label">
                      <span class="i-carbon-recently-viewed" aria-hidden="true" />
                      最近离线结算
                    </span>
                    <span class="ov-settlement__meta tabular-nums">
                      {{ formatSettlementClock(lastOfflineSettlement.settledAtMs) }}<template v-if="formatOfflineDuration(lastOfflineSettlement.offlineSeconds)"> · 离线 {{ formatOfflineDuration(lastOfflineSettlement.offlineSeconds) }}</template>
                    </span>
                  </div>
                  <div class="ov-settlement__stats tabular-nums">
                    <span>主菜 {{ fmt(lastOfflineSettlement.mainSoldCount) }} 份</span>
                    <span>配餐 {{ fmt(lastOfflineSettlement.sideSoldCount) }} 份</span>
                    <span>金币 +{{ fmt(lastOfflineSettlement.coin) }}</span>
                    <span>经验 +{{ fmt(lastOfflineSettlement.exp) }}</span>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </template>

        <!-- 开业大吉 -->
        <template v-else-if="section === 'opening'">
          <div v-if="state.activityError" class="rest-alert rest-alert--error">
            <span>活动数据读取失败：{{ state.activityError }}</span>
            <BaseButton variant="secondary" size="sm" class="!h-7 !px-2 text-xs" :loading="loading || busy" @click="reload">重试</BaseButton>
          </div>
          <section v-if="opening" class="rest-card activity-card">
            <div class="rest-card__head">
              <div>
                <div class="rest-kicker">餐厅七日签到</div>
                <h3 class="rest-card__title">开业大吉 <small>星点 {{ fmt(opening.tierPoints) }}/{{ fmt(openingTierMax) }} · 可领 {{ opening.claimableTaskCount + opening.claimableTierCount }} 项</small></h3>
              </div>
              <BaseButton variant="primary" size="sm" :loading="busy" :disabled="!opening.claimableTaskCount && !opening.claimableTierCount" @click="claimOpeningAll">一键领取</BaseButton>
            </div>
            <div class="activity-progress"><div :style="{ width: `${openingStarPercent}%` }" /></div>
            <div v-if="opening.tiers.length" class="opening-tiers">
              <div v-for="tier in opening.tiers" :key="tier.tierId" class="opening-tier" :class="{ 'opening-tier--claimed': tier.claimed, 'opening-tier--ready': tier.canClaim }">
                <span class="opening-tier__icon">{{ tier.claimed ? '✅' : '🎁' }}</span>
                <b>{{ fmt(tier.threshold) }} 星</b>
                <div class="task-row__rewards">
                  <span v-for="r in tier.rewards" :key="`${tier.tierId}:${r.itemId}`" class="reward-chip">
                    <img v-if="itemIcon(r.itemId) && !failedImages[`item-${r.itemId}`]" :src="itemIcon(r.itemId)" :alt="r.name" @error="failedImages[`item-${r.itemId}`] = true">
                    {{ r.name }}×{{ fmt(r.amount) }}
                  </span>
                </div>
                <BaseButton v-if="tier.canClaim" variant="primary" size="sm" class="!h-7 !px-2 text-xs" :loading="busy" @click="claimOpeningTier(tier)">领取</BaseButton>
                <span v-else class="rest-tag" :class="{ 'rest-tag--muted': !tier.claimed }">{{ tier.claimed ? '已领取' : (tier.locked ? '未达成' : '待达成') }}</span>
              </div>
            </div>
            <div v-if="!openingDayGroups.length" class="rest-empty">暂无可展示的开业大吉任务</div>
            <div v-else class="opening-day-list">
              <section v-for="group in openingDayGroups" :key="group.key" class="opening-day" :class="{ 'opening-day--complete': group.complete }">
                <button type="button" class="opening-day__head" :aria-expanded="isOpeningDayExpanded(group)" @click="toggleOpeningDay(group)">
                  <span class="opening-day__arrow" :class="{ 'is-open': isOpeningDayExpanded(group) }" aria-hidden="true">
                    <span class="i-carbon-chevron-right" />
                  </span>
                  <b>{{ group.label }}</b>
                  <span class="opening-day__meta">{{ group.claimedCount }}/{{ group.total }}</span>
                  <span v-if="group.complete" class="rest-tag rest-tag--muted">已完成</span>
                  <span v-else-if="group.claimableCount" class="rest-tag rest-tag--warn">可领 {{ group.claimableCount }} 项</span>
                  <span v-else class="rest-tag rest-tag--muted">进行中</span>
                </button>
                <div v-show="isOpeningDayExpanded(group)" class="task-list opening-day__tasks">
                  <div v-for="task in group.tasks" :key="task.taskId" class="task-row">
                    <div class="task-row__main">
                      <b>{{ task.desc || `任务 #${task.taskId}` }}</b>
                      <div class="task-row__progress">
                        <div class="decor-progress__bar"><div :style="{ width: `${Math.min(100, task.target ? task.progress / task.target * 100 : 0)}%` }" /></div>
                        <span>{{ fmt(task.progress) }}/{{ fmt(task.target) }}</span>
                      </div>
                    </div>
                    <div class="task-row__rewards">
                      <span v-for="r in task.rewards" :key="`o-${task.taskId}:${r.itemId}`" class="reward-chip">
                        <img v-if="itemIcon(r.itemId) && !failedImages[`item-${r.itemId}`]" :src="itemIcon(r.itemId)" :alt="r.name" @error="failedImages[`item-${r.itemId}`] = true">
                        {{ r.name }}×{{ fmt(r.amount) }}
                      </span>
                    </div>
                    <BaseButton v-if="task.canClaim" variant="primary" size="sm" :loading="busy" @click="claimOpeningTask(task)">领取</BaseButton>
                    <span v-else-if="task.claimed" class="rest-tag rest-tag--muted">已领取</span>
                    <span v-else class="rest-tag rest-tag--muted">{{ task.locked ? '未解锁' : '进行中' }}</span>
                  </div>
                </div>
              </section>
            </div>
          </section>
          <section v-else-if="!loading" class="rest-card">
            <div class="rest-empty">当前没有进行中的开业大吉活动</div>
            <div class="rest-actions"><BaseButton variant="secondary" size="sm" :loading="loading || busy" @click="reload">刷新</BaseButton></div>
          </section>
        </template>

        <!-- 爆单计划 -->
        <template v-else-if="section === 'battlePass'">
          <div v-if="state.activityError" class="rest-alert rest-alert--error">
            <span>活动数据读取失败：{{ state.activityError }}</span>
            <BaseButton variant="secondary" size="sm" class="!h-7 !px-2 text-xs" :loading="loading || busy" @click="reload">重试</BaseButton>
          </div>
          <section v-if="battlePass" class="rest-card activity-card battle-pass-card">
            <div class="rest-card__head">
              <div>
                <div class="rest-kicker">餐厅成长基金</div>
                <h3 class="rest-card__title">爆单计划 <small>Lv.{{ battlePass.level }} · {{ battleScoreText }} 积分 · 可领 {{ battlePass.claimableCount }} 档</small></h3>
              </div>
              <BaseButton variant="primary" size="sm" :loading="busy" :disabled="!battlePass.claimableCount" @click="claimBattlePassAll">一键领取</BaseButton>
            </div>
            <div class="activity-progress"><div :style="{ width: `${battleScorePercent}%` }" /></div>
            <div class="rest-muted-text">当前积分 {{ fmt(battlePass.score) }}{{ battlePass.scoreItemName ? ` · 积分道具：${battlePass.scoreItemName}` : '' }}{{ battlePass.unlocked ? ' · 已解锁进阶奖励' : ' · 进阶奖励未解锁' }}</div>
            <div v-if="!battlePass.tiers.length" class="rest-empty">暂无可展示的爆单计划奖励</div>
            <div v-else class="bp-tier-grid">
              <div v-for="tier in battlePass.tiers" :key="`${tier.groupId}:${tier.tierId}`" class="bp-tier" :class="{ 'bp-tier--ready': tier.canClaim, 'bp-tier--claimed': tier.freeClaimed && (tier.paidClaimed || !battlePass.unlocked) }">
                <div class="bp-tier__head">
                  <b>Lv.{{ tier.tierId }}</b>
                  <span v-if="tier.canClaim" class="rest-tag rest-tag--warn">可领取</span>
                  <span v-else-if="tier.freeClaimed || tier.paidClaimed" class="rest-tag rest-tag--muted">已领取</span>
                  <span v-else class="rest-tag rest-tag--muted">未达成</span>
                </div>
                <div class="bp-tier__row">
                  <span class="bp-tier__label">免费</span>
                  <div class="task-row__rewards">
                    <span v-for="r in tier.freeRewards" :key="`bf-${tier.tierId}:${r.itemId}`" class="reward-chip">
                      <img v-if="itemIcon(r.itemId) && !failedImages[`item-${r.itemId}`]" :src="itemIcon(r.itemId)" :alt="r.name" @error="failedImages[`item-${r.itemId}`] = true">
                      {{ r.name }}×{{ fmt(r.amount) }}
                    </span>
                    <span v-if="!tier.freeRewards.length" class="rest-muted-text">—</span>
                  </div>
                  <span v-if="tier.freeClaimed" class="rest-muted-text">已领</span>
                </div>
                <div class="bp-tier__row">
                  <span class="bp-tier__label bp-tier__label--paid">进阶</span>
                  <div class="task-row__rewards">
                    <span v-for="r in tier.paidRewards" :key="`bp-${tier.tierId}:${r.itemId}`" class="reward-chip">
                      <img v-if="itemIcon(r.itemId) && !failedImages[`item-${r.itemId}`]" :src="itemIcon(r.itemId)" :alt="r.name" @error="failedImages[`item-${r.itemId}`] = true">
                      {{ r.name }}×{{ fmt(r.amount) }}
                    </span>
                    <span v-if="!tier.paidRewards.length" class="rest-muted-text">—</span>
                  </div>
                  <span v-if="tier.paidClaimed" class="rest-muted-text">已领</span>
                  <span v-else-if="!battlePass.unlocked" class="rest-muted-text">未解锁</span>
                </div>
                <BaseButton v-if="tier.canClaim" variant="primary" size="sm" :loading="busy" @click="claimBattlePass(tier)">领取</BaseButton>
              </div>
            </div>
          </section>
          <section v-else-if="!loading" class="rest-card">
            <div class="rest-empty">当前没有进行中的爆单计划活动</div>
            <div class="rest-actions"><BaseButton variant="secondary" size="sm" :loading="loading || busy" @click="reload">刷新</BaseButton></div>
          </section>
        </template>

        <!-- 装修：按小程序分「建造」「换肤」两个栏目，可视化房间拖拽编辑 -->
        <template v-else-if="section === 'decor'">
          <section class="rest-card build-card">
            <div class="rest-card__head">
              <h3 class="rest-card__title">装修 <small>装修等级 {{ state.decor.level }} · 餐厅 Lv.{{ state.info.level }}</small></h3>
            </div>
            <div v-if="state.buildError" class="rest-inline-error">家具目录读取失败：{{ state.buildError }}</div>
            <div class="decor-workspace">
              <div class="decor-workspace__canvas">
                <RestaurantDecorRoom
                  :placements="state.layout?.placements || []"
                  :owned="state.build?.owned || []"
                  :covers="state.layout?.covers || []"
                  :layout-id="state.layout?.layoutId || 0"
                  :expansion="state.expansion"
                  :busy="busy"
                  :layout-preview="layoutPreview"
                  :pending-item="selectedFurniture"
                  :mode="decorTab"
                  @preview="previewDecor"
                  @save="saveDecor"
                  @clear-pending="selectedFurniture = null"
                  @clear-preview="restaurant.clearLayoutPreview()"
                />
              </div>
              <div class="decor-workspace__panel">
                <div class="kind-switch decor-mode-switch" role="tablist" aria-label="装修栏目">
                  <button type="button" class="kind-btn" :class="{ 'kind-btn--active': decorTab === 'build' }" @click="decorTab = 'build'">
                    建造 <small>{{ (state.build?.items || []).filter((i: any) => !i.isSkin).length }}</small>
                  </button>
                  <button type="button" class="kind-btn" :class="{ 'kind-btn--active': decorTab === 'skin' }" @click="decorTab = 'skin'">
                    换肤 <small>{{ (state.build?.items || []).filter((i: any) => i.isSkin).length }}</small>
                  </button>
                </div>
                <div class="decor-catalog-tools">
                  <div class="decor-search-wrap">
                    <input
                      v-model.trim="decorSearch"
                      type="search"
                      class="decor-search-input"
                      :placeholder="decorTab === 'skin' ? '搜索皮肤名称、主题、家具类型或 ID...' : '搜索家具名称、分类、类型或 ID...'"
                      aria-label="搜索装修目录"
                    >
                    <button
                      v-if="decorSearch"
                      type="button"
                      class="decor-search-clear"
                      aria-label="清空搜索"
                      @click="decorSearch = ''"
                    >
                      ×
                    </button>
                  </div>
                  <div class="decor-quick-filters" role="group" aria-label="快捷筛选">
                    <button type="button" class="decor-quick-pill" :class="{ 'decor-quick-pill--active': decorQuickFilter === 'all' }" @click="decorQuickFilter = 'all'">
                      全部
                    </button>
                    <button type="button" class="decor-quick-pill" :class="{ 'decor-quick-pill--active': decorQuickFilter === 'owned' }" @click="decorQuickFilter = 'owned'">
                      已拥有
                    </button>
                    <button type="button" class="decor-quick-pill" :class="{ 'decor-quick-pill--active': decorQuickFilter === 'goldOnly' }" @click="decorQuickFilter = 'goldOnly'">
                      仅美食金币
                    </button>
                  </div>
                </div>
                <div class="filter-bar decor-filter-bar">
                  <button
                    v-for="opt in decorFilterOptions"
                    :key="opt.key"
                    type="button"
                    class="filter-chip"
                    :class="{ 'filter-chip--active': buildCategory === opt.key }"
                    @click="buildCategory = opt.key"
                  >
                    {{ opt.label }}
                    <small>{{ opt.count }}</small>
                  </button>
                </div>
                <div v-if="!buildItems.length" class="rest-empty">
                  <span>{{ decorTab === 'skin' ? '该分类暂无皮肤' : '该分类暂无家具' }}</span>
                  <button
                    v-if="decorSearch || decorQuickFilter !== 'all' || buildCategory !== '全部'"
                    type="button"
                    class="link-btn ml-2"
                    @click="decorSearch = ''; decorQuickFilter = 'all'; buildCategory = '全部'"
                  >
                    重置筛选
                  </button>
                </div>
                <div v-else class="build-grid">
                  <div
                    v-for="item in buildItems"
                    :key="`${item.cfgId}:${item.furnitureCfgId}`"
                    class="build-item"
                    :class="{
                      'build-item--selected': selectedFurniture?.furnitureCfgId === item.furnitureCfgId && selectedFurniture?.cfgId === item.cfgId,
                      'build-item--locked': isBuildLocked(item),
                      'build-item--clickable': canChooseBuildItem(item),
                    }"
                    :title="`${item.name || item.furnitureType} · ${item.category} · ${item.furnitureType} · 装修评分 ${fmt(item.score)} · ${buildItemStatus(item)}`"
                    @click="canChooseBuildItem(item) && chooseFurniture(item)"
                  >
                    <div class="build-item__main">
                      <div class="build-item__icon">
                        <img v-if="item.hasIcon && buildItemIconSrc(item)" :src="buildItemIconSrc(item)" :alt="item.name || item.furnitureType" loading="lazy" @error="onBuildItemIconError(item)">
                        <span v-else>🪑</span>
                        <span v-if="isDiamondDecorItem(item)" class="build-item__diamond">钻石</span>
                        <span class="build-item__score" :title="`装修评分 ${fmt(item.score)}`">★ {{ fmt(item.score) }}</span>
                        <span v-if="item.iconFallback && item.skinTheme" class="build-item__theme">{{ item.skinTheme }}</span>
                      </div>
                      <div class="build-item__body">
                        <b>
                          {{ item.name || item.furnitureType }}
                          <small v-if="!item.name">#{{ item.furnitureCfgId }}</small>
                        </b>
                        <div class="build-item__status" :class="{ 'build-item__status--locked': isBuildLocked(item) }">{{ buildItemStatus(item) }}</div>
                      </div>
                    </div>
                    <BaseButton variant="secondary" size="sm" class="build-item__action" :disabled="!canChooseBuildItem(item)" @click.stop="chooseFurniture(item)">
                      {{ item.isSkin ? '换肤' : '摆放' }}
                    </BaseButton>
                  </div>
                </div>

                <div v-if="selectedFurniture?.isSkin" class="skin-selection-tip">
                  <div class="rest-row__dish">
                    <img v-if="selectedFurniture.hasIcon" class="dish-icon dish-icon--sm" :src="selectedFurniture.furnitureIcon" :alt="selectedFurniture.name || selectedFurniture.furnitureType">
                    <div>
                      <b>换肤：{{ selectedFurniture.name || selectedFurniture.furnitureType }}</b>
                      <div class="rest-muted-text">{{ selectedFurniture.category }} · 在房间中点击高亮的同款家具即可应用，支持拖动调整位置</div>
                    </div>
                  </div>
                  <button type="button" class="link-btn" @click="selectedFurniture = null">取消选择</button>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- 个人 -->
        <template v-else-if="section === 'personal'">
          <section class="rest-card self-scene-card">
            <div class="rest-card__head">
              <div>
                <h3 class="rest-card__title">我的餐厅实景</h3>
                <p class="rest-card__sub">实时呈现自家装修、厨师做菜、服务员上菜与顾客就餐动态</p>
              </div>
              <div class="rest-actions">
                <BaseButton variant="ghost" size="sm" :loading="loading" :disabled="busy" @click="reload">
                  刷新
                </BaseButton>
                <BaseButton variant="secondary" size="sm" @click="selectSection('decor')">
                  去装修
                </BaseButton>
                <BaseButton
                  v-if="(state.social?.trashes?.length || 0) > 0"
                  variant="secondary"
                  size="sm"
                  :loading="busy"
                  :disabled="busy"
                  @click="act('cleanTrash', { gid: '' })"
                >
                  <img src="/restaurant-assets/ui/icon-clean.png" alt="" class="btn-icon">清理垃圾（{{ state.social?.trashes?.length || 0 }}）
                </BaseButton>
              </div>
            </div>
            <div class="self-scene-layout">
              <div class="self-scene-layout__scene">
                <div class="self-scene-stage-wrap">
                  <RestaurantSceneCanvas
                    class="rst-scene-stage--self"
                    mode="self"
                    :visit="selfSceneVisit"
                    :hud-buffs="selfHudBuffs"
                    :loading="loading"
                    :cleaning-busy="busy"
                    @clean-trash="act('cleanTrash', { gid: '' })"
                    @refresh="reload"
                  />
                </div>
              </div>

              <div class="self-scene-layout__panel">
                <div class="self-career-block">
                  <div class="self-career-block__head">
                    <div class="self-career-block__title-wrap">
                      <span class="self-career-block__title-icon" aria-hidden="true">
                        <span class="i-carbon-chart-bar" />
                      </span>
                      <h4 class="self-career-block__title">餐厅生涯</h4>
                    </div>
                    <BaseButton variant="ghost" size="sm" :loading="liveCareerLoading" title="刷新餐厅生涯" @click="loadLiveCareer">刷新</BaseButton>
                  </div>
                  <div v-if="liveCareerError" class="rest-inline-error">生涯读取失败：{{ liveCareerError }}</div>
                  <div v-else-if="!career" class="rest-empty !py-3">生涯信息待同步</div>
                  <template v-else>
                    <div class="career-grid">
                      <div class="career-stat career-stat--amber">
                        <div class="career-stat__icon">
                          <span class="i-carbon-store" aria-hidden="true" />
                        </div>
                        <div class="career-stat__body">
                          <div class="career-stat__head">
                            <span class="career-stat__label">餐馆名称</span>
                            <button type="button" class="career-rename-btn" title="编辑餐厅名" @click="openRenameDialog">
                              <span class="i-carbon-edit" aria-hidden="true" />编辑
                            </button>
                          </div>
                          <strong class="career-stat__value" :title="career.name || state.info.name">{{ career.name || state.info.name }}</strong>
                          <span class="career-stat__sub">{{ state.info.createdAtMs ? `开店 ${new Date(state.info.createdAtMs).toLocaleDateString('zh-CN')}` : '营业中' }}</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--sky">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/items/1104.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">餐厅等级 / 经验</span>
                          <strong class="career-stat__value">Lv.{{ career.level || state.info.level }}</strong>
                          <span class="career-stat__sub">累计经验 {{ fmt(career.exp || state.info.exp) }}</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--orange">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/ui/tab-main.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">当前菜系</span>
                          <strong class="career-stat__value">{{ cuisineName(career.cuisineId || state.cuisineId) }}</strong>
                          <span class="career-stat__sub">招牌主菜系</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--emerald">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/ui/icon-score.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">装潢等级 / 评分</span>
                          <strong class="career-stat__value">Lv.{{ career.decorLevel || state.decor.level || 0 }}</strong>
                          <span class="career-stat__sub">评分 {{ fmt(career.decorScore || state.decor.score) }}</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--gold">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/items/80041.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">累计售出</span>
                          <strong class="career-stat__value">{{ fmt(career.totalSold) }} <small>份</small></strong>
                          <span class="career-stat__sub">历史总出餐量</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--teal">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/ui/tab-side.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">主餐 / 配餐售出</span>
                          <strong class="career-stat__value">{{ fmt(career.totalMainSold) }} / {{ fmt(career.totalSideSold) }}</strong>
                          <span class="career-stat__sub">主菜 {{ fmt(career.totalMainSold) }} · 配餐 {{ fmt(career.totalSideSold) }}</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--violet">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/ui/icon-eat.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">蹭饭次数</span>
                          <strong class="career-stat__value">{{ fmt(career.freeloadCount) }} <small>次</small></strong>
                          <span class="career-stat__sub">串门品尝记录</span>
                        </div>
                      </div>

                      <div class="career-stat career-stat--rose">
                        <div class="career-stat__icon">
                          <img src="/restaurant-assets/items/6022.png" alt="" aria-hidden="true">
                        </div>
                        <div class="career-stat__body">
                          <span class="career-stat__label">收到鲜花</span>
                          <strong class="career-stat__value">{{ fmt(career.receivedFlowerCount) }} <small>朵</small></strong>
                          <span class="career-stat__sub">好友赠礼人气</span>
                        </div>
                      </div>
                    </div>
                  </template>
                </div>

                <div
                  v-if="state.hostTuition?.cap"
                  class="career-tuition-card"
                  :class="{
                    'career-tuition-card--done': tuitionPercent(state.hostTuition.earned?.amount, state.hostTuition.cap.amount) >= 100,
                  }"
                >
                  <div class="career-tuition-card__head">
                    <div class="career-tuition-card__heading">
                      <span class="career-tuition-card__icon" aria-hidden="true">
                        <span class="i-carbon-education" />
                      </span>
                      <div class="career-tuition-card__title-group">
                        <span class="career-tuition-card__title">今日偷师收益</span>
                        <span class="career-tuition-card__sub">今日已得 / 上限</span>
                      </div>
                    </div>
                    <span class="career-tuition-card__pct tabular-nums">{{ tuitionPercent(state.hostTuition.earned?.amount, state.hostTuition.cap.amount) }}%</span>
                  </div>
                  <div
                    class="career-tuition-card__val tabular-nums"
                    :title="`${fmt(state.hostTuition.earned?.amount || 0)} / ${fmt(state.hostTuition.cap.amount)} ${state.hostTuition.cap.name || ''}`"
                  >
                    <strong class="career-tuition-card__earned">{{ fmt(state.hostTuition.earned?.amount || 0) }}</strong>
                    <span class="career-tuition-card__cap">/ {{ fmt(state.hostTuition.cap.amount) }} {{ state.hostTuition.cap.name }}</span>
                  </div>
                  <div class="career-tuition-card__bar">
                    <div class="career-tuition-card__track">
                      <div
                        class="career-tuition-card__fill"
                        :style="{ width: `${tuitionPercent(state.hostTuition.earned?.amount, state.hostTuition.cap.amount)}%` }"
                      />
                    </div>
                  </div>
                  <div v-if="(state.hostTuition.earned?.amount || 0) <= 0" class="career-tuition-card__hint">
                    今日暂未收到偷师学费
                  </div>
                </div>

                <div v-if="selfSceneSummary" class="self-dish-panel">
                  <div class="self-dish-panel__head">
                    <div class="self-dish-panel__title">
                      <span class="self-dish-panel__title-icon">
                        <span class="i-carbon-restaurant" aria-hidden="true" />
                      </span>
                      <span>在售菜品</span>
                    </div>
                    <span class="self-dish-panel__badge tabular-nums">{{ selfSceneSummary.activeDishCount }}/6 在售</span>
                  </div>
                  <div v-if="selfSceneSummary.dishSlots.length" class="self-dish-grid">
                    <div
                      v-for="slot in selfSceneSummary.dishSlots"
                      :key="slot.slotId"
                      class="self-dish-slot"
                      :class="{
                        'self-dish-slot--empty': !slot.active,
                        'self-dish-slot--locked': !slot.unlocked,
                        'self-dish-slot--soldout': slot.soldOut,
                      }"
                    >
                      <div class="self-dish-slot__icon">
                        <img
                          v-if="slot.active && slot.dishIcon"
                          class="dish-icon self-dish-slot__img"
                          :src="slot.dishIcon"
                          :alt="slot.dishName"
                          loading="lazy"
                        >
                        <span
                          v-else-if="!slot.unlocked"
                          class="i-carbon-locked self-dish-slot__placeholder-icon"
                          aria-hidden="true"
                        />
                        <span
                          v-else
                          class="i-carbon-restaurant self-dish-slot__placeholder-icon"
                          aria-hidden="true"
                        />
                      </div>
                      <div class="self-dish-slot__body">
                        <div class="self-dish-slot__top">
                          <span
                            class="self-dish-slot__name"
                            :title="slot.active ? slot.dishName : (!slot.unlocked && slot.unlockLevel > 0 ? `Lv.${slot.unlockLevel} 解锁` : '未上架')"
                          >
                            {{ slot.active ? slot.dishName : (!slot.unlocked && slot.unlockLevel > 0 ? `Lv.${slot.unlockLevel} 解锁` : '未上架') }}
                          </span>
                          <span
                            class="self-dish-slot__kind"
                            :class="slot.kind === 1 ? 'self-dish-slot__kind--main' : 'self-dish-slot__kind--side'"
                          >
                            {{ slot.kind === 1 ? '主菜' : '配餐' }}
                          </span>
                        </div>
                        <template v-if="slot.active">
                          <div class="self-dish-slot__meta tabular-nums">
                            <span v-if="slot.soldOut" class="self-dish-slot__soldout">已售罄</span>
                            <span v-else class="self-dish-slot__stock">{{ slot.stock }}/{{ slot.maxStock }}</span>
                            <span class="self-dish-slot__pct">{{ slot.stockPercent }}%</span>
                          </div>
                          <div class="visit-menu__track self-dish-slot__track">
                            <div
                              class="visit-menu__fill"
                              :class="{ 'self-dish-slot__fill--soldout': slot.soldOut }"
                              :style="{ width: `${slot.stockPercent}%` }"
                            />
                          </div>
                        </template>
                        <div v-else class="self-dish-slot__empty-hint">
                          {{ !slot.unlocked && slot.unlockLevel > 0 ? `餐厅 Lv.${slot.unlockLevel} 开启` : '暂未上架' }}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div v-else class="rest-empty !py-3">暂无菜品槽位数据</div>
                </div>
              </div>
            </div>

            <div class="self-scene-extras">
              <div class="career-learners-card self-scene-extra-span-full">
                <div class="career-learners-card__head">
                  <span class="career-learners-card__title">
                    <span class="career-learners-card__icon" aria-hidden="true">
                      <span class="i-carbon-user-multiple" />
                    </span>
                    <span>好友偷师待结算</span>
                  </span>
                  <span
                    class="career-learners-card__count tabular-nums"
                    :class="{ 'career-learners-card__count--active': (state.hostLearners?.length || 0) > 0 }"
                  >{{ state.hostLearners?.length || 0 }} 位</span>
                </div>
                <div v-if="state.hostLearners?.length" class="career-learners-list">
                  <div
                    v-for="r in state.hostLearners"
                    :key="`${r.gid}:${r.dispatchId || r.dishId}`"
                    class="career-learner-row"
                  >
                    <div class="career-learner-row__avatar">
                      <img
                        v-if="r.avatar && !failedImages[`host-learner-${r.gid}:${r.dispatchId || r.dishId}`]"
                        :src="r.avatar"
                        :alt="r.name"
                        loading="lazy"
                        @error="failedImages[`host-learner-${r.gid}:${r.dispatchId || r.dishId}`] = true"
                      >
                      <span v-else class="i-carbon-user-avatar career-learner-row__avatar-fallback" aria-hidden="true" />
                    </div>
                    <div class="career-learner-row__info">
                      <span class="career-learner-row__name" :title="r.name">{{ r.name }}</span>
                      <span class="career-learner-row__dish" :title="r.dishName">{{ r.dishName }}</span>
                    </div>
                    <span
                      class="career-learner-row__fee tabular-nums"
                      :class="{ 'career-learner-row__fee--alt': Boolean(r.tuitionName && !r.tuitionName.includes('金币')) }"
                      :title="`${r.tuitionName || '学费'} × ${fmt(r.amount)}`"
                    >
                      <span class="i-carbon-wallet" aria-hidden="true" />
                      <span>{{ r.tuitionName || '学费' }} × {{ fmt(r.amount) }}</span>
                    </span>
                  </div>
                </div>
                <div v-else class="career-learners-empty">
                  <span class="i-carbon-user-multiple career-learners-empty__icon" aria-hidden="true" />
                  <span>暂无好友偷师待结算</span>
                </div>
              </div>

              <div v-if="career?.soldDishes?.length" class="self-scene-extra-card self-scene-extra-card--hot">
                <h4 class="career-section__title self-sub-title">
                  <span class="i-carbon-fire self-sub-title__icon" aria-hidden="true" />
                  <span>热销菜品</span>
                </h4>
                <div class="career-dish-grid">
                  <div v-for="d in career.soldDishes" :key="`sold-${d.id}`" class="career-dish">
                    <img :src="careerDishIcon(d.id)" :alt="careerDishName(d.id)" loading="lazy" @error="failedImages[`career-dish-${d.id}`] = true">
                    <span class="career-dish__name" :title="careerDishName(d.id)">{{ careerDishName(d.id) }}</span>
                    <b>售出 {{ fmt(d.count) }}</b>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- 菜谱 -->
        <template v-else-if="section === 'recipes'">
          <!-- 偷师横幅 -->
          <section v-if="activeDispatches.length" class="rest-card study-banner">
            <div
              v-for="d in activeDispatches"
              :key="d.dispatchId"
              class="study-banner__item"
              :class="{
                'study-banner__item--tuition': !!dispatchTuition(d),
                'study-banner__item--ready': !dispatchTuition(d) && Number(d.status) === 2,
              }"
            >
              <div class="study-banner__main">
                <div class="study-banner__thumb">
                  <img
                    v-if="d.dish?.icon && !failedImages[`study-${d.recipeId}`]"
                    class="study-banner__img"
                    :src="d.dish.icon"
                    :alt="d.dish.name"
                    @error="markImageFailed(`study-${d.recipeId}`)"
                  >
                  <span v-else class="i-carbon-restaurant study-banner__fallback" aria-hidden="true" />
                </div>
                <div class="study-banner__info">
                  <div class="study-banner__top">
                    <span class="study-banner__badge">
                      <span v-if="dispatchTuition(d)" class="i-carbon-warning-alt" aria-hidden="true" />
                      <span v-else-if="Number(d.status) === 2" class="i-carbon-checkmark-outline" aria-hidden="true" />
                      <span v-else class="i-carbon-education" aria-hidden="true" />
                      <span>{{ dispatchBadgeText(d) }}</span>
                    </span>
                    <span class="study-banner__status" :title="dispatchStatusText(d)">
                      <span v-if="Number(d.status) === 1" class="i-carbon-time study-banner__status-icon" aria-hidden="true" />
                      <span class="study-banner__status-text">{{ dispatchStatusText(d) }}</span>
                    </span>
                  </div>
                  <div class="study-banner__target">
                    <strong class="study-banner__dish" :title="d.dish.name">{{ d.dish.name }}</strong>
                    <span class="study-banner__host" :title="`在 ${d.hostName} 的餐厅`">
                      <span class="i-carbon-store study-banner__host-icon" aria-hidden="true" />
                      <span class="study-banner__host-name">{{ d.hostName }}</span>
                    </span>
                  </div>
                  <div class="study-banner__meta">
                    <span class="recipe-level-chip">Lv.{{ d.dish.level || 1 }}</span>
                    <span class="study-banner__cuisine" :title="d.dish.cuisineName">{{ d.dish.cuisineName }}</span>
                  </div>
                </div>
              </div>
              <div class="study-banner__foot">
                <div class="study-banner__progress">
                  <div class="study-banner__progress-meta">
                    <span class="study-banner__mastery">熟练度 {{ d.pendingMastery ?? 0 }}/{{ d.targetMastery ?? 0 }}</span>
                    <span class="study-banner__pct">{{ dispatchProgress(d) }}%</span>
                  </div>
                  <div class="study-banner__track" role="progressbar" aria-label="偷师进度" :aria-valuenow="dispatchProgress(d)" aria-valuemin="0" aria-valuemax="100">
                    <div class="study-banner__fill" :style="{ width: `${dispatchProgress(d)}%` }" />
                  </div>
                </div>
                <div class="study-banner__actions">
                  <BaseButton
                    :variant="dispatchTuition(d) || Number(d.status) === 2 ? 'primary' : 'secondary'"
                    size="sm"
                    class="!h-7 !px-2.5 text-xs study-banner__primary-btn"
                    :class="{ 'study-banner__primary-btn--recall': !dispatchTuition(d) && Number(d.status) !== 2 }"
                    :loading="busy"
                    @click="recallStudy(d)"
                  >
                    {{ dispatchTuition(d) ? '缴学费结算' : '召回' }}
                  </BaseButton>
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    class="!h-7 !px-2 text-xs study-banner__detail-btn"
                    @click="detailDish = d.dish"
                  >
                    查看
                  </BaseButton>
                </div>
              </div>
            </div>
          </section>

          <!-- 研发横幅：与偷师横幅并列展示服务端进行中的菜谱研发 -->
          <section v-if="researchingRecipes.length" class="rest-card study-banner">
            <div
              v-for="recipe in researchingRecipes"
              :key="recipe.recipeId"
              class="study-banner__item"
            >
              <div class="study-banner__main">
                <div class="study-banner__thumb">
                  <img
                    v-if="recipe.icon && !failedImages[`research-${recipe.recipeId}`]"
                    class="study-banner__img"
                    :src="recipe.icon"
                    :alt="recipe.name"
                    @error="markImageFailed(`research-${recipe.recipeId}`)"
                  >
                  <span v-else class="i-carbon-restaurant study-banner__fallback" aria-hidden="true" />
                </div>
                <div class="study-banner__info">
                  <div class="study-banner__top">
                    <span class="study-banner__badge">
                      <span class="i-carbon-time" aria-hidden="true" />
                      <span>研发中</span>
                    </span>
                    <span class="study-banner__status" :title="researchStatusText(recipe)">
                      <span class="i-carbon-time study-banner__status-icon" aria-hidden="true" />
                      <span class="study-banner__status-text">{{ researchStatusText(recipe) }}</span>
                    </span>
                  </div>
                  <div class="study-banner__target">
                    <strong class="study-banner__dish" :title="recipe.name">{{ recipe.name }}</strong>
                  </div>
                  <div class="study-banner__meta">
                    <span class="recipe-level-chip">Lv.{{ recipe.level || 1 }}</span>
                    <span class="study-banner__cuisine" :title="recipe.cuisineName">{{ recipe.cuisineName }}</span>
                  </div>
                </div>
              </div>
              <div class="study-banner__foot">
                <div class="study-banner__progress">
                  <div class="study-banner__progress-meta">
                    <span class="study-banner__mastery">研发进度</span>
                    <span class="study-banner__pct">{{ researchProgress(recipe) }}%</span>
                  </div>
                  <div class="study-banner__track" role="progressbar" aria-label="研发进度" :aria-valuenow="researchProgress(recipe)" aria-valuemin="0" aria-valuemax="100">
                    <div class="study-banner__fill" :style="{ width: `${researchProgress(recipe)}%` }" />
                  </div>
                </div>
                <div class="study-banner__actions">
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    class="!h-7 !px-2 text-xs study-banner__detail-btn"
                    @click="detailDish = recipe"
                  >
                    查看
                  </BaseButton>
                </div>
              </div>
            </div>
          </section>

          <!-- 在售菜品 -->
          <section class="rest-card">
            <div class="rest-card__head">
              <h3 class="rest-card__title">在售菜品 <small>主菜 / 配餐槽位分区展示 · 可直接补货或更换</small></h3>
              <BaseButton variant="secondary" size="sm" :loading="busy" :disabled="!lowStockSlots.length" @click="act('restock', { all: true })">一键补货</BaseButton>
            </div>
            <div v-if="!state.slots.length" class="rest-empty">未读取到菜品槽位</div>
            <div v-else class="slot-groups">
              <section v-for="group in slotGroups" :key="group.key" class="slot-group" :class="`slot-group--${group.key}`">
                <div class="slot-group__head">
                  <h4>{{ group.label }}槽位</h4>
                  <span>{{ group.slots.length }} 个槽位 · 已开放 {{ group.slots.filter((slot: any) => slot.unlocked).length }} 个</span>
                </div>
                <div class="slot-grid">
                  <div v-for="slot in group.slots" :key="slot.slotId" class="slot-card" :class="{ 'slot-card--locked': !slot.unlocked }">
                <div class="slot-card__head">
                  <span class="rest-tag">{{ slot.kindName }} · 槽位 {{ slot.slotId }}</span>
                  <span class="rest-muted-text">{{ !slot.unlocked ? `需餐厅${slot.unlockLevel}级解锁` : (slot.active && slot.dishId > 0 ? `库存 ${slot.stock}/${slot.maxStock}` : '未上架') }}</span>
                </div>
                <div class="slot-card__dish">
                  <img v-if="slot.dishIcon && slot.active && slot.dishId > 0" class="dish-icon" :src="slot.dishIcon" :alt="slot.dishName">
                  <div v-else class="dish-icon dish-icon--empty">{{ slot.unlocked ? '＋' : '🔒' }}</div>
                  <div>
                    <b>{{ !slot.unlocked ? `需餐厅${slot.unlockLevel}级` : (slot.active && slot.dishId > 0 ? slot.dishName : '空槽位') }}</b>
                    <div class="rest-muted-text">{{ !slot.unlocked ? `餐厅达到 ${slot.unlockLevel} 级后开放此${slot.kindName}槽位` : (slot.active && slot.dishId > 0 ? `#${slot.dishId}` : '从已掌握菜谱中选择上架') }}</div>
                  </div>
                </div>
                <div class="slot-card__bar"><div :style="{ width: `${slot.maxStock > 0 ? Math.min(100, slot.stock / slot.maxStock * 100) : 0}%` }" /></div>
                <div v-if="slot.unlocked && slot.active && slot.dishId > 0" class="slot-card__restock">
                  <input v-model="restockCounts[slot.slotId]" type="number" min="1" :max="Math.max(0, slot.maxStock - slot.stock)" :placeholder="`补满 ${Math.max(0, slot.maxStock - slot.stock)} 份`">
                  <BaseButton variant="secondary" size="sm" class="!h-[34px] shrink-0" :loading="busy" :disabled="slot.stock>= slot.maxStock" @click="restock(slot)">补货</BaseButton>
                </div>
                <div v-if="slot.unlocked" class="slot-card__replace">
                  <BaseSelect
                    v-model="replaceSelection[slot.slotId]"
                    size="sm"
                    class="min-w-0 flex-1"
                    :placeholder="`选择已掌握${slot.kindName}菜谱`"
                    :options="masteredChoiceOptions(slot)"
                  />
                  <BaseButton variant="secondary" size="sm" class="!h-[34px] shrink-0" :loading="busy" :disabled="!masteredChoices(slot).length" @click="replaceDish(slot)">{{ slot.active && slot.dishId > 0 ? '更换' : '上架' }}</BaseButton>
                </div>
              </div>
                </div>
              </section>
            </div>
          </section>

          <!-- 菜谱列表 -->
          <section class="rest-card recipe-book">
            <div class="rest-card__head">
              <h3 class="rest-card__title">菜谱图鉴 <small class="tabular-nums">共 {{ completedRecipes.length }} 道 · 主菜 {{ recipeMasteryStats.mainMastered }}/{{ recipeMasteryStats.mainLearnable }} · 配餐 {{ recipeMasteryStats.sideMastered }}/{{ recipeMasteryStats.sideLearnable }} · 官方菜谱数据</small></h3>
              <div class="kind-switch">
                <button type="button" class="kind-btn" :class="{ 'kind-btn--active': recipeKind === 'main' }" @click="recipeKind = 'main'; detailDish = null">
                  <img src="/restaurant-assets/ui/tab-main.png" alt="">主菜
                </button>
                <button type="button" class="kind-btn" :class="{ 'kind-btn--active': recipeKind === 'side' }" @click="recipeKind = 'side'; recipeCuisine = 'all'; detailDish = null">
                  <img src="/restaurant-assets/ui/tab-side.png" alt="">配餐
                </button>
              </div>
            </div>

            <div v-if="recipeKind === 'main'" class="cuisine-bar">
              <button type="button" class="cuisine-chip" :class="{ 'cuisine-chip--active': recipeCuisine === 'all' }" @click="recipeCuisine = 'all'">全部菜系</button>
              <button v-for="cuisine in CUISINES" :key="cuisine.id" type="button" class="cuisine-chip" :class="{ 'cuisine-chip--active': recipeCuisine === cuisine.id }" @click="recipeCuisine = cuisine.id">{{ cuisine.name }}</button>
            </div>
            <div v-else class="rest-muted-text">配餐为全菜系通用，可从好友餐厅偷师获得新配餐。</div>

            <div class="recipe-grid">
              <div v-for="recipe in filteredRecipes" :key="recipe.recipeId" class="recipe-card" :class="{ 'recipe-card--locked': recipe.levelLocked, 'recipe-card--side': recipe.isSide }">
                <div class="recipe-card__top">
                  <div class="recipe-card__thumb">
                    <img class="recipe-card__img" :src="recipe.icon" :alt="recipe.name" loading="lazy" @error="markImageFailed(`recipe-${recipe.recipeId}`)">
                    <span v-if="recipe.levelLocked" class="recipe-card__lock"><span class="i-carbon-locked" /></span>
                  </div>
                  <div class="recipe-card__info">
                    <div class="recipe-card__name-row">
                      <b>{{ recipe.name }}</b>
                      <span class="recipe-level-chip">Lv.{{ recipe.level || 1 }}</span>
                    </div>
                    <div class="rest-muted-text recipe-card__sub">{{ recipe.typeName }}<template v-if="!recipe.isSide"> · {{ recipe.cuisineName }}</template></div>
                    <div class="recipe-card__benefits">
                      <span>利润 <b>{{ fmt(recipe.profit) }}</b></span>
                      <span>经验 <b>{{ fmt(recipe.exp) }}</b></span>
                    </div>
                  </div>
                </div>
                <div class="recipe-card__foot">
                  <template v-if="recipe.cardState.kind === 'locked'">
                    <span class="recipe-state-pill recipe-state-pill--locked"><span class="i-carbon-locked" />{{ recipe.cardState.label }}</span>
                  </template>
                  <template v-else-if="recipe.cardState.kind === 'proficiency'">
                    <div class="recipe-proficiency">
                      <div class="recipe-proficiency__bar"><span :style="{ width: `${recipe.proficiencyPercent}%` }" /></div>
                      <span class="recipe-proficiency__text">熟练度 {{ Math.max(0, Number(recipe.proficiency || 0)) }}/{{ recipe.proficiencyMax }}</span>
                    </div>
                  </template>
                  <template v-else-if="recipe.cardState.kind === 'researching'">
                    <span class="recipe-state-pill recipe-state-pill--warn">研发中</span>
                    <span class="rest-muted-text">{{ fmtRemaining(researchRemaining(recipe)) }}</span>
                  </template>
                  <template v-else-if="recipe.cardState.kind === 'research'">
                    <span class="recipe-state-pill recipe-state-pill--warn">待研发</span>
                    <BaseButton v-if="recipe.status === 1" variant="secondary" size="sm" class="!h-7 !px-2 text-xs" :loading="busy" @click="detailDish = recipe">试做</BaseButton>
                    <BaseButton v-if="recipe.status === 1" variant="primary" size="sm" class="!h-7 !px-2 text-xs" :loading="busy" @click="research(recipe)">研发</BaseButton>
                  </template>
                  <template v-else-if="recipe.cardState.kind === 'full' || recipe.cardState.kind === 'slotFull'">
                    <span class="recipe-state-pill recipe-state-pill--full">{{ recipe.cardState.label }}</span>
                  </template>
                  <template v-else>
                    <span class="recipe-card__slot-hint">{{ recipe.cardState.kind === 'replace' && recipe.cardState.replaceDishName ? `替换 ${recipe.cardState.replaceDishName}` : recipe.cardState.kind === 'place' ? `槽位 ${recipe.cardState.slotId}` : `槽位 ${recipe.cardState.slotId}` }}</span>
                    <button
                      v-if="recipe.cardState.kind === 'restock'"
                      type="button"
                      class="recipe-action-btn recipe-action-btn--restock"
                      :disabled="busy"
                      @click="restockRecipe(recipe)"
                    >{{ recipe.cardState.label }}</button>
                    <button
                      v-else-if="recipe.cardState.kind === 'replace'"
                      type="button"
                      class="recipe-action-btn recipe-action-btn--replace"
                      :disabled="busy"
                      @click="replaceRecipe(recipe)"
                    >{{ recipe.cardState.label }}</button>
                    <button
                      v-else-if="recipe.cardState.kind === 'place'"
                      type="button"
                      class="recipe-action-btn recipe-action-btn--place"
                      :disabled="busy"
                      @click="replaceRecipe(recipe)"
                    >{{ recipe.cardState.label }}</button>
                  </template>
                  <button type="button" class="recipe-card__detail-link" @click="detailDish = recipe">详情</button>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- 仓库 -->
        <template v-else-if="section === 'warehouse'">
          <section class="rest-card">
            <div class="rest-card__head">
              <h3 class="rest-card__title">餐厅仓库 <small>{{ liveBag?.usedSlots ?? state.bag.usedSlots }}/{{ liveBag?.capacity ?? state.bag.capacity ?? '—' }} 格 · {{ warehouseItems.length }} 种道具</small></h3>
              <div class="flex items-center gap-2">
                <span class="rest-tag">{{ bagLoading ? '正在同步实时数量…' : '实时数量' }}</span>
                <BaseButton variant="ghost" size="sm" :loading="bagLoading" @click="loadLiveBag">刷新</BaseButton>
              </div>
            </div>
            <div v-if="state.bagError" class="rest-inline-error">仓库读取失败：{{ state.bagError }}</div>
            <div class="warehouse-bar"><div :style="{ width: `${warehousePercent}%` }" /></div>
            <div v-if="!warehouseItems.length" class="rest-empty">仓库里暂时没有餐厅道具</div>
            <div v-else class="warehouse-grid warehouse-grid--detail">
              <div v-for="item in warehouseItems" :key="item.itemId" class="warehouse-item warehouse-item--detail">
                <div class="warehouse-item__top">
                  <img v-if="item.icon && !failedImages[`bag-${item.itemId}`]" :src="item.icon" :alt="item.name" @error="failedImages[`bag-${item.itemId}`] = true">
                  <div v-else class="warehouse-item__fallback">{{ currencyEmoji(item.itemId) }}</div>
                  <div class="warehouse-item__info">
                    <b>{{ item.name }}</b>
                    <span class="warehouse-item__count">实时数量 ×{{ fmt(item.realCount) }}</span>
                    <span class="rest-tag" :class="item.canUse ? 'rest-tag--warn' : 'rest-tag--muted'">{{ item.canUse ? '可使用' : '不可直接使用' }}</span>
                  </div>
                </div>
                <p v-if="item.desc" class="warehouse-item__desc">{{ item.desc }}</p>
                <p v-if="item.effectDesc && item.effectDesc !== item.desc" class="warehouse-item__effect">{{ item.effectDesc.replace(/<[^>]*>/g, '') }}</p>
                <div class="warehouse-item__actions">
                  <BaseButton v-if="item.canUse" size="sm" variant="primary" :disabled="item.realCount <= 0 || busy" :loading="useTargetBusy && useTargetItem?.itemId === item.itemId" @click="useWarehouseItem(item)">使用</BaseButton>
                  <span v-else class="rest-muted-text">仅用于对应玩法</span>
                </div>
              </div>
            </div>
          </section>

          <!-- 使用互动类道具时选择好友 -->
          <section v-if="useTargetItem" class="rest-card">
            <div class="rest-card__head">
              <h3 class="rest-card__title">使用「{{ useTargetItem.name }}」 <small>请选择目标好友餐厅</small></h3>
              <button type="button" class="link-btn" @click="useTargetItem = null">取消</button>
            </div>
            <div v-if="!state.friends.length" class="rest-empty">未读取到好友列表，无法放置互动道具</div>
            <div v-else class="flex flex-wrap items-center gap-2">
              <BaseSelect
                v-model="useTargetGid"
                size="sm"
                class="min-w-[200px]"
                placeholder="请选择好友"
                :options="friendTargetOptions"
              />
              <BaseButton size="sm" variant="primary" :loading="useTargetBusy || busy" @click="confirmUseItem">确认使用 ×1</BaseButton>
            </div>
          </section>
        </template>

        <!-- 商城 -->
        <template v-else-if="section === 'mall'">
          <section class="rest-card">
            <div class="rest-card__head">
              <div>
                <div class="rest-kicker">餐厅商城</div>
                <h2 class="rest-card__heading">用美食金币和厨神券选购餐厅好物</h2>
              </div>
              <BaseButton variant="secondary" size="sm" :loading="loading || busy" @click="reload">刷新</BaseButton>
            </div>
            <div class="mall-balance">
              <span v-for="asset in mallBalances" :key="`mall-${asset.id}`" class="mall-balance__item">
                <img v-if="asset.icon && !failedImages[`mall-balance-${asset.id}`]" :src="asset.icon" :alt="asset.name" @error="failedImages[`mall-balance-${asset.id}`] = true">
                <span v-else>{{ asset.emoji }}</span>
                {{ asset.name }} <b>{{ asset.display }}</b>
              </span>
            </div>
            <div class="filter-bar">
              <button
                v-for="tab in mallTabs"
                :key="tab.slotType"
                type="button"
                class="filter-chip"
                :class="{ 'filter-chip--active': Number(activeMallTab?.slotType) === Number(tab.slotType) }"
                :disabled="busy"
                @click="switchMallTab(tab.slotType)"
              >
                {{ tab.name }}
                <small>{{ tab.products?.length || 0 }}</small>
              </button>
            </div>
            <div v-if="state.mall?.error" class="rest-inline-error">商城读取失败：{{ state.mall.error }}</div>
            <div v-if="activeMallTab?.error" class="rest-inline-error">{{ activeMallTab.name }}读取失败：{{ activeMallTab.error }}</div>
            <div v-if="activeMallTab?.refreshAtMs" class="rest-muted-text">商品列表自动刷新时间：{{ new Date(activeMallTab.refreshAtMs).toLocaleTimeString('zh-CN') }}</div>
          </section>

          <section class="rest-card">
            <h3 class="rest-card__title">商品列表 <small>{{ activeMallTab?.name || '餐厅商城' }} · {{ mallProducts.length }} 件</small></h3>
            <div v-if="!mallProducts.length" class="rest-empty">{{ loading ? '正在读取商城商品…' : '当前商城没有可展示的商品' }}</div>
            <div v-else class="mall-grid">
              <div v-for="product in mallProducts" :key="`${product.slotType}:${product.productId}`" class="mall-card" :class="{ 'mall-card--disabled': !product.canBuy }">
                <div class="mall-card__icon">
                  <img v-if="productIcon(product) && !failedImages[`mall-${product.productId}`]" :src="productIcon(product)" :alt="product.name" @error="failedImages[`mall-${product.productId}`] = true">
                  <span v-else>🎁</span>
                  <em v-if="product.hasDiscount && product.discountText" class="mall-card__discount">{{ product.discountText }}</em>
                </div>
                <div class="mall-card__body">
                  <b class="mall-card__name">{{ product.name }}</b>
                  <div class="mall-rewards">
                    <span v-for="reward in product.rewards" :key="`${product.productId}:${reward.itemId}`" class="reward-chip">
                      <img v-if="reward.icon && !failedImages[`mall-reward-${product.productId}-${reward.itemId}`]" :src="reward.icon" :alt="reward.name" @error="failedImages[`mall-reward-${product.productId}-${reward.itemId}`] = true">
                      {{ reward.name }} ×{{ fmt(reward.amount) }}
                    </span>
                  </div>
                  <div class="mall-card__meta">
                    <span>{{ product.restrictionText }}</span>
                    <span v-if="product.saleEndMs">截止 {{ new Date(product.saleEndMs).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }}</span>
                    <span v-if="!product.canBuy" class="rest-tag rest-tag--warn">{{ product.unavailableReason || '不可购买' }}</span>
                  </div>
                  <div class="mall-card__buy">
                    <div class="mall-price">
                      <template v-if="product.isFree">
                        <b>免费</b>
                      </template>
                      <template v-else>
                        <img v-if="product.price.icon && !failedImages[`mall-price-${product.productId}`]" :src="product.price.icon" :alt="product.price.name" @error="failedImages[`mall-price-${product.productId}`] = true">
                        <span v-else>{{ currencyEmoji(product.price.itemId) }}</span>
                        <b>{{ product.price.name }} ×{{ fmt(product.price.count) }}</b>
                        <del v-if="product.hasDiscount && product.price.originalPrice > product.price.count">{{ fmt(product.price.originalPrice) }}</del>
                      </template>
                    </div>
                    <div class="mall-buy-controls">
                      <input
                        v-if="!product.isFree"
                        class="mall-qty"
                        type="number"
                        min="1"
                        :max="product.remaining ?? 999"
                        :value="mallQuantity(product)"
                        :disabled="!product.canBuy || busy"
                        @input="mallQuantities[product.productId] = ($event.target as HTMLInputElement).value"
                      >
                      <BaseButton variant="primary" size="sm" :loading="busy" :disabled="!product.canBuy" @click="buyMallProduct(product)">{{ mallButtonText(product) }}</BaseButton>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- 工作：后厨排班台 -->
        <template v-else-if="section === 'work'">
          <!-- 1. 排班总览台 -->
          <section class="rest-card work-workbench">
            <div class="work-workbench__head">
              <div class="work-workbench__title-wrap">
                <h3 class="rest-card__title">后厨排班台</h3>
                <span class="work-capacity-pill" :class="{ 'work-capacity-pill--full': isStaffCapacityFull }">
                  在岗 {{ employeeOverviewStats.active }} / {{ employeeOverviewStats.capacity || '—' }}
                </span>
                <span v-if="employeeOverviewStats.expired > 0" class="rest-tag rest-tag--warn">已到期 {{ employeeOverviewStats.expired }}</span>
              </div>
              <BaseButton variant="secondary" size="sm" :loading="busy" :disabled="!state.employees.length" @click="rebalanceStaffJobs">按配比调整岗位</BaseButton>
            </div>

            <div v-if="state.employ.slots?.length || stoveRecommendedRatio" class="work-quota-bar">
              <div v-if="state.employ.slots?.length" class="work-quota-group">
                <span class="work-strip-label">岗位配额</span>
                <span
                  v-for="q in state.employ.slots"
                  :key="`quota-${q.role || q.roleName}`"
                  class="work-quota-chip"
                  :class="{ 'work-quota-chip--full': q.max > 0 && q.count >= q.max }"
                >
                  <span>{{ q.roleName }}</span>
                  <strong>{{ q.count }}/{{ q.max > 0 ? q.max : '不限' }}</strong>
                </span>
              </div>
              <div v-if="stoveRecommendedRatio" class="work-ratio-pill">
                推荐配比（{{ stoveRecommendedRatio.stoves }} 灶台）：厨师 {{ stoveRecommendedRatio.chef }} · 服务员 {{ stoveRecommendedRatio.waiter }} · 安保 {{ stoveRecommendedRatio.guard }}
              </div>
            </div>

            <div class="work-buff-strip">
              <span class="work-strip-label">团队生效特长</span>
              <template v-if="activeStaffBuffSummary.length">
                <span v-for="b in activeStaffBuffSummary" :key="`team-buff-${b.type}`" class="rest-tag" :class="buffGradeClass(b.grade)">{{ buffGradeLabel(b) }}</span>
              </template>
              <span v-else class="rest-muted-text">暂无生效特长</span>
            </div>

            <div
              v-if="staffAutoBannerVisible && staffAutoStatus"
              class="work-auto-strip"
              :class="`work-auto-strip--${staffAutoStatusMeta.tone}`"
            >
              <div class="work-auto-strip__main">
                <span class="work-auto-strip__pill">
                  <span class="work-auto-strip__dot" aria-hidden="true" />
                  <span>{{ staffAutoStatusMeta.label }}</span>
                </span>
                <span class="work-auto-strip__text">{{ staffAutoStatus.reasonText }}</span>
              </div>
              <div v-if="staffAutoStatus.nextWatchTarget && staffAutoNextWatchText" class="work-auto-strip__meta">
                <span class="work-auto-strip__watch tabular-nums">
                  <span class="i-carbon-time work-auto-strip__watch-icon" aria-hidden="true" />
                  <span>下次关注 {{ staffAutoStatus.nextWatchTarget.name }}</span>
                  <strong>{{ staffAutoNextWatchText }}</strong>
                </span>
              </div>
            </div>
          </section>

          <!-- 2. 店铺员工 + 我的兼职 -->
          <section class="work-primary-grid">
            <div class="rest-card work-roster-card">
              <div class="rest-card__head">
                <h3 class="rest-card__title">店铺员工 <small>{{ state.employees.length }} 名</small></h3>
                <span v-if="isStaffCapacityFull" class="rest-tag rest-tag--warn">编制定员已满</span>
              </div>
              <div v-if="!state.employees.length" class="rest-empty">暂无员工，可在下方人才市场雇佣</div>
              <div v-else class="work-roster-list">
                <article
                  v-for="employee in state.employees"
                  :key="employee.id || employee.instanceId"
                  class="work-staff-row"
                  :class="{ 'work-staff-row--expired': employee.expired }"
                >
                  <img v-if="employee.avatar && !avatarFailed(`employee-${employee.id || employee.instanceId}`)" class="employee-avatar employee-avatar--img" :src="employee.avatar" :alt="employee.name" @error="markAvatarFailed(`employee-${employee.id || employee.instanceId}`)">
                  <div v-else class="employee-avatar">{{ avatarInitial(employee.name) }}</div>
                  <div class="work-staff-row__main">
                    <div class="work-staff-row__title">
                      <b class="work-staff-row__name">{{ employee.name }}</b>
                      <span class="rest-tag" :class="employee.expired ? 'rest-tag--warn' : 'work-status-pill--active'">{{ employee.expired ? '已到期' : '在岗' }}</span>
                      <span v-if="employee.isPlaceholder" class="rest-tag staff-placeholder-badge">占位·等待替换</span>
                      <span v-if="employee.sourceName" class="rest-tag rest-tag--muted">{{ employee.sourceName }}</span>
                      <span class="rest-tag" :class="`staff-status--${employeeBuffStatus(employee).key}`">{{ employeeBuffStatus(employee).label }}</span>
                    </div>
                    <div v-if="employee.buffs?.length" class="work-staff-row__buffs">
                      <span v-for="b in employee.buffs" :key="`${employee.id}:${b.cfgId}:${b.type}`" class="rest-tag" :class="buffGradeClass(b.grade) || 'rest-tag--muted'">{{ buffGradeLabel(b) }}</span>
                    </div>
                    <div class="work-staff-row__meta">
                      <span class="tabular-nums" :class="{ 'staff-countdown--urgent': staffRemainingInfo(employee).urgent }">{{ staffRemainingText(employee) }}</span>
                      <span v-if="employee.expireAt">到期 {{ fmtSec(employee.expireAt) }}</span>
                    </div>
                  </div>
                  <div class="work-staff-row__controls">
                    <BaseSelect
                      v-if="hasStaffEmploymentId(employee)"
                      size="sm"
                      class="work-role-select"
                      :model-value="employee.role"
                      :options="STAFF_ROLE_OPTIONS"
                      :disabled="busy || employee.expired || employee.canChangeJob === false"
                      :title="employee.canChangeJob === false ? '该员工当前不可调整岗位' : '调整岗位'"
                      @change="changeStaffJob(employee, $event)"
                    />
                    <span v-else class="rest-tag">{{ employee.roleName }}</span>
                    <BaseButton
                      v-if="hasStaffEmploymentId(employee) && !employee.expired"
                      size="sm"
                      variant="ghost"
                      class="work-dismiss-btn"
                      :loading="busy"
                      @click="previewDismissStaff(employee)"
                    >
                      解雇
                    </BaseButton>
                  </div>
                </article>
              </div>
            </div>

            <div class="rest-card work-parttime-card">
              <div class="rest-card__head">
                <h3 class="rest-card__title">我的兼职 <small>好友也可来店打工</small></h3>
                <span class="rest-tag" :class="state.employ.selfJob ? 'work-status-pill--active' : 'rest-tag--muted'">{{ state.employ.selfJob ? '在岗兼职' : '空闲' }}</span>
              </div>
              <div v-if="state.employ.selfJob" class="work-slip">
                <div class="work-slip__head">
                  <img v-if="state.employ.selfJob.avatar && !avatarFailed('self-job')" class="employee-avatar employee-avatar--img" :src="state.employ.selfJob.avatar" :alt="state.employ.selfJob.name" @error="markAvatarFailed('self-job')">
                  <div v-else class="employee-avatar">{{ avatarInitial(state.employ.selfJob.name) }}</div>
                  <div class="min-w-0 flex-1">
                    <b class="work-slip__employer">雇主：{{ state.employ.selfJob.name || '—' }}</b>
                    <div class="rest-muted-text">{{ state.employ.selfJob.shopName || '—' }} · {{ state.employ.selfJob.roleName }}</div>
                  </div>
                </div>
                <dl class="work-slip-grid">
                  <div class="work-slip-grid__item">
                    <dt>工作餐厅</dt>
                    <dd>{{ state.employ.selfJob.shopName || '—' }}</dd>
                  </div>
                  <div class="work-slip-grid__item">
                    <dt>担任职位</dt>
                    <dd>{{ state.employ.selfJob.roleName }}</dd>
                  </div>
                  <div class="work-slip-grid__item">
                    <dt>今日特长</dt>
                    <dd>{{ state.employ.selfJob.specialty || '—' }}</dd>
                  </div>
                  <div class="work-slip-grid__item">
                    <dt>预计 / 实际工资</dt>
                    <dd>{{ fmt(state.employ.selfJob.expectWage) }} / {{ fmt(state.employ.selfJob.actualWage) }}</dd>
                  </div>
                  <div class="work-slip-grid__item">
                    <dt>开始时间</dt>
                    <dd>{{ fmtSec(state.employ.selfJob.dayStart) }}</dd>
                  </div>
                  <div class="work-slip-grid__item">
                    <dt>结束时间</dt>
                    <dd>{{ fmtSec(state.employ.selfJob.dayEnd) }}</dd>
                  </div>
                </dl>
                <div class="work-slip__actions">
                  <div class="work-slip__interact">
                    <SegmentedTabs
                      v-model="trustOption"
                      :options="TRUST_SENDER_OPTIONS"
                      aria-label="互动选择"
                    />
                    <BaseButton size="sm" variant="primary" :loading="busy" @click="startTrustCheck(state.employ.selfJob)">发起互动</BaseButton>
                  </div>
                  <BaseButton size="sm" variant="ghost" class="work-resign-btn" :loading="busy" @click="previewResign(state.employ.selfJob)">辞职</BaseButton>
                </div>
                <div class="work-trust-rewards work-trust-rewards--preview">
                  <div class="work-trust-rewards__head">
                    <span class="work-strip-label">互动收益 · {{ selfJobTrustPreview.label }}</span>
                    <div v-if="selfJobTrustCost" class="work-trust-cost">
                      <img
                        v-if="(selfJobTrustCost.icon || itemIcon(selfJobTrustCost.itemId)) && !avatarFailed(`self-trust-cost-${selfJobTrustCost.itemId}`)"
                        class="work-trust-cost__icon"
                        :src="selfJobTrustCost.icon || itemIcon(selfJobTrustCost.itemId)"
                        :alt="selfJobTrustCost.name"
                        @error="markAvatarFailed(`self-trust-cost-${selfJobTrustCost.itemId}`)"
                      >
                      <span>{{ selfJobTrustCost.text }}</span>
                    </div>
                  </div>
                  <div v-if="selfJobTrustPreview.hasData" class="work-trust-rewards__list">
                    <div
                      v-for="branch in selfJobTrustPreview.branches"
                      :key="`preview-${selfJobTrustPreview.senderOption}-${branch.receiverOption}`"
                      class="work-trust-reward-row"
                    >
                      <span class="work-trust-reward-row__title">{{ branch.label }}</span>
                      <div class="work-trust-reward-row__values">
                        <span v-if="branch.missing" class="work-trust-reward__zero">收益数据暂未下发</span>
                        <template v-else>
                          <span v-if="branch.win > 0" class="work-trust-reward__win">你收获 {{ fmt(branch.win) }} 金币</span>
                          <span v-if="branch.lose > 0" class="work-trust-reward__lose">你损失 {{ fmt(branch.lose) }} 金币</span>
                          <span v-if="branch.win <= 0 && branch.lose <= 0" class="work-trust-reward__zero">你收获 0 金币</span>
                        </template>
                      </div>
                    </div>
                  </div>
                  <p v-else class="rest-muted-text work-trust-rewards__empty">{{ selfJobTrustPreview.missingText }}</p>
                </div>
              </div>
              <div v-else class="rest-empty">暂无兼职信息，可在好友的餐厅求职</div>
              <div class="work-parttime__notes">
                <div v-if="state.employ.todayBuffs?.length" class="rest-muted-text">今日求职特长：{{ state.employ.todayBuffs.map((b: any) => b.name).join('、') }}</div>
                <div v-if="state.employ.activeBuffs?.length" class="rest-muted-text">当前生效增益：{{ state.employ.activeBuffs.map((b: any) => b.name).join('、') }}</div>
                <div class="rest-muted-text">员工职位：厨师 / 服务员 / 安保；到期前记得续聘。</div>
              </div>
            </div>
          </section>

          <!-- 3. 人才市场 -->
          <section class="rest-card work-market-card">
            <div class="rest-card__head">
              <div class="work-market__title-wrap">
                <h3 class="rest-card__title">人才市场 <small>{{ filteredSortedCandidates.length }}/{{ state.candidates.length }} 位候选</small></h3>
              </div>
              <div v-if="state.candidates.length" class="filter-bar">
                <button
                  v-for="opt in candidateFilterOptions"
                  :key="opt.key"
                  type="button"
                  class="filter-chip"
                  :class="{ 'filter-chip--active': candidateFilter === opt.key }"
                  @click="candidateFilter = opt.key"
                >
                  {{ opt.label }}
                  <small>{{ opt.count }}</small>
                </button>
              </div>
            </div>
            <div v-if="state.candidateError" class="rest-inline-error">人才市场读取失败：{{ state.candidateError }}</div>
            <div v-else-if="!filteredSortedCandidates.length" class="rest-empty">暂无符合条件的候选人</div>
            <div v-else class="work-candidate-grid">
              <article
                v-for="candidate in filteredSortedCandidates"
                :key="`${candidate.type}:${candidate.staffCfgId}:${candidate.person?.uid || candidate.name}`"
                class="work-candidate-card"
                :class="{ 'work-candidate-card--unavailable': !candidate.hireable }"
              >
                <div class="work-candidate-card__body">
                  <div class="work-candidate-card__top">
                    <img v-if="candidate.avatar && !avatarFailed(`candidate-${candidate.type}:${candidate.staffCfgId}:${candidate.person?.uid || candidate.name}`)" class="employee-avatar employee-avatar--img employee-avatar--candidate" :src="candidate.avatar" :alt="candidate.name" @error="markAvatarFailed(`candidate-${candidate.type}:${candidate.staffCfgId}:${candidate.person?.uid || candidate.name}`)">
                    <div v-else class="employee-avatar employee-avatar--candidate">{{ avatarInitial(candidate.name) }}</div>
                    <div class="min-w-0 flex-1">
                      <div class="work-candidate-card__head">
                        <b class="work-candidate-card__name">{{ candidate.name }}</b>
                        <span class="rest-tag">{{ candidate.typeName }}</span>
                        <span class="rest-tag" :class="`cand-eval--${candidateEval(candidate).key}`">{{ candidateEval(candidate).label }}</span>
                        <span v-if="isWatchedCandidate(candidate)" class="rest-tag staff-watch-badge">已监听·到点自动雇佣</span>
                      </div>
                      <div v-if="candidate.buffs?.length" class="work-candidate-card__buffs">
                        <span v-for="b in candidate.buffs" :key="`${candidate.staffCfgId}:${b.cfgId}:${b.type}`" class="rest-tag" :class="buffGradeClass(b.grade) || 'rest-tag--muted'">{{ buffGradeLabel(b) }}</span>
                      </div>
                    </div>
                  </div>

                  <div
                    class="work-candidate-status"
                    :class="`work-candidate-status--${candidateCountdown(candidate, effectiveNowMs).tone}`"
                  >
                    <span class="work-candidate-status__main">
                      <span class="work-candidate-status__dot" aria-hidden="true" />
                      <span
                        v-if="candidateCountdown(candidate, effectiveNowMs).stateKey === 'hireable'"
                        class="i-carbon-checkmark-outline work-candidate-status__icon"
                        aria-hidden="true"
                      />
                      <span
                        v-else
                        class="i-carbon-time work-candidate-status__icon"
                        aria-hidden="true"
                      />
                      <strong class="work-candidate-status__label">{{ candidateCountdown(candidate, effectiveNowMs).label }}</strong>
                    </span>
                    <span v-if="candidateCountdown(candidate, effectiveNowMs).countdownLabel" class="work-candidate-status__countdown tabular-nums">
                      {{ candidateCountdown(candidate, effectiveNowMs).countdownLabel }}
                    </span>
                    <span v-if="candidateCountdown(candidate, effectiveNowMs).hint" class="work-candidate-status__hint">
                      {{ candidateCountdown(candidate, effectiveNowMs).hint }}
                    </span>
                  </div>

                  <div v-if="candidate.restaurant || (candidate.employerShop && candidate.type === 2) || candidate.job?.roleName || candidate.job?.specialty" class="work-candidate-card__meta">
                    <div v-if="candidate.restaurant" class="work-candidate-meta__row">
                      <span class="i-carbon-store work-candidate-meta__icon" aria-hidden="true" />
                      <span>所属餐厅：{{ candidate.restaurant.name }} · Lv.{{ candidate.restaurant.level }} · 装修 {{ candidate.restaurant.decorScore }}</span>
                    </div>
                    <div v-if="candidate.employerShop && candidate.type === 2" class="work-candidate-meta__row">
                      <span class="i-carbon-home work-candidate-meta__icon" aria-hidden="true" />
                      <span>当前在职：{{ candidate.employerShop.name }}</span>
                    </div>
                    <div v-if="candidate.job?.roleName || candidate.job?.specialty" class="work-candidate-meta__row">
                      <span class="i-carbon-star work-candidate-meta__icon" aria-hidden="true" />
                      <span>
                        <template v-if="candidate.job?.roleName">擅长职位：{{ candidate.job.roleName }}</template>
                        <template v-if="candidate.job?.roleName && candidate.job?.specialty"> · </template>
                        <template v-if="candidate.job?.specialty">今日特长：{{ candidate.job.specialty }}</template>
                      </span>
                    </div>
                  </div>
                </div>

                <div class="work-candidate-card__footer">
                  <template v-if="candidate.hireable">
                    <div class="work-candidate-card__controls">
                      <BaseSelect
                        size="sm"
                        class="work-role-select"
                        :model-value="hireRoles[candidateRoleKey(candidate)] ?? defaultCandidateRole(candidate)"
                        :options="STAFF_ROLE_OPTIONS"
                        @update:model-value="hireRoles[candidateRoleKey(candidate)] = Number($event)"
                      />
                      <div class="work-candidate-card__options">
                        <BaseButton
                          v-for="option in candidate.options"
                          :key="option.optionId"
                          size="sm"
                          variant="secondary"
                          :loading="busy"
                          :disabled="busy || Boolean(hireBlockReason(hireRoles[candidateRoleKey(candidate)] ?? defaultCandidateRole(candidate)))"
                          :title="hireBlockReason(hireRoles[candidateRoleKey(candidate)] ?? defaultCandidateRole(candidate)) || undefined"
                          @click="hire(candidate, option)"
                        >
                          {{ option.durationName }} · {{ fmt(option.wage) }} 金币
                        </BaseButton>
                      </div>
                    </div>
                    <div
                      v-if="hireBlockReason(hireRoles[candidateRoleKey(candidate)] ?? defaultCandidateRole(candidate))"
                      class="work-candidate-card__block"
                      role="status"
                    >
                      {{ hireBlockReason(hireRoles[candidateRoleKey(candidate)] ?? defaultCandidateRole(candidate)) }}
                    </div>
                  </template>
                  <div v-else class="work-candidate-card__unavailable">
                    暂不可雇佣
                  </div>
                </div>
              </article>
            </div>
          </section>

          <!-- 4. 雇佣记录（默认折叠） -->
          <details class="rest-card work-history">
            <summary class="work-history__summary">
              <h3 class="rest-card__title work-history__title">
                <span class="work-history__chevron" aria-hidden="true">▸</span>
                <span>雇佣记录 <small>{{ state.employ.records?.length || 0 }} 条</small></span>
              </h3>
            </summary>
            <div class="work-history__body">
              <div v-if="!state.employ.records?.length" class="rest-empty">暂无雇佣记录</div>
              <div v-for="record in state.employ.records || []" :key="record.employmentId" class="work-record-row">
                <div class="work-record-row__info">
                  <img v-if="record.avatar && !avatarFailed(`record-${record.employmentId}`)" class="employee-avatar employee-avatar--img" :src="record.avatar" :alt="record.name" @error="markAvatarFailed(`record-${record.employmentId}`)">
                  <div v-else class="employee-avatar">{{ avatarInitial(record.name) }}</div>
                  <div class="min-w-0">
                    <b>{{ record.name }} · {{ record.roleName }}</b>
                    <div class="rest-muted-text">{{ fmtSec(record.startAt) }} ~ {{ fmtSec(record.endAt) }} · 工作 {{ formatWorkDuration(record.workSec) }}</div>
                  </div>
                </div>
                <span class="rest-tag work-record-row__pay">员工所得 {{ fmt(record.employeeFinal) }} · 雇主返还 {{ fmt(record.employerRefund) }}</span>
              </div>
            </div>
          </details>
        </template>

        <!-- 我的任务 -->
        <template v-else-if="section === 'myTasks'">
          <RestaurantTaskPanel @changed="reload" />
        </template>

        <!-- 好友 -->
        <template v-else-if="section === 'friends'">
          <div class="space-y-3">
            <FriendListToolbar
              v-model:keyword="restaurantFriendKeyword"
              placeholder="搜索好友昵称、店名或 GID..."
              :filters="restaurantFriendFilterOptions"
              :active-filter="restaurantFriendFilter"
              :total-count="restaurantFriends.length"
              :filtered-count="filteredRestaurantFriends.length"
              :refreshing="loading"
              @update:active-filter="restaurantFriendFilter = $event as RestaurantFriendFilterKey"
              @refresh="reload"
            >
              <template #extra>
                <span class="text-xs text-[var(--text-3)]">
                  共 {{ restaurantFriends.length }} 位餐厅好友（含系统机器人）
                </span>
              </template>
              <template v-if="restaurantFriendCuisineOptions.length > 1" #subbar>
                <span class="text-[11px] text-[var(--text-3)]">菜系：</span>
                <button
                  type="button"
                  class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                  :class="restaurantFriendCuisine === 'all'
                    ? 'text-[var(--on-primary)]'
                    : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
                  :style="restaurantFriendCuisine === 'all' ? { backgroundColor: 'var(--theme-primary)' } : {}"
                  @click="restaurantFriendCuisine = 'all'"
                >
                  全部
                </button>
                <button
                  v-for="item in restaurantFriendCuisineOptions"
                  :key="item.key"
                  type="button"
                  class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition"
                  :class="restaurantFriendCuisine === item.key
                    ? 'text-[var(--on-primary)]'
                    : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
                  :style="restaurantFriendCuisine === item.key ? { backgroundColor: 'var(--theme-primary)' } : {}"
                  @click="restaurantFriendCuisine = item.key"
                >
                  {{ item.label }} <span class="opacity-80 tabular-nums">{{ item.count }}</span>
                </button>
              </template>
            </FriendListToolbar>

            <div v-if="!restaurantFriends.length" class="ui-card px-6 py-10 text-center text-sm text-[var(--text-3)]">
              暂无餐厅好友，请点击刷新同步餐厅好友列表。
            </div>
            <div v-else-if="!filteredRestaurantFriends.length" class="ui-card px-6 py-8 text-center text-sm text-[var(--text-3)]">
              没有匹配当前筛选条件的餐厅好友。
            </div>

            <div v-else class="space-y-2.5">
              <FriendRowCard
                v-for="friend in filteredRestaurantFriends"
                :key="friend.gid"
                :name="friend.name"
                :gid="friend.gid"
                :avatar-url="friend.avatarUrl"
                :show-avatar="!failedAvatars[friend.gid]"
                :expanded="expandedFriendGid === String(friend.gid)"
                clickable
                @select="visitFriend(friend)"
                @avatar-error="failedAvatars[friend.gid] = true"
              >
                <template #badges>
                  <span class="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                    餐厅 Lv.{{ friend.restaurantLevel || friend.level || '—' }}
                  </span>
                  <span
                    v-if="friend.cuisineId"
                    class="rounded-full bg-[var(--surface-inset)] px-2 py-0.5 text-[11px] text-[var(--text-2)]"
                  >
                    {{ cuisineName(friend.cuisineId) }}
                  </span>
                  <span
                    v-if="friend.hostType"
                    class="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"
                  >
                    机器人
                  </span>
                  <span
                    v-else-if="friend.closeFriendLevel"
                    class="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:bg-violet-900/20 dark:text-violet-300"
                  >
                    密友 Lv.{{ friend.closeFriendLevel }}
                  </span>
                  <span
                    v-if="!friend.hostType && friendStaffStatusPill(friend.staffInfo)"
                    class="friend-staff-pill tabular-nums"
                    :class="friendStaffStatusPill(friend.staffInfo)!.cls"
                  >
                    {{ friendStaffStatusPill(friend.staffInfo)!.text }}
                  </span>
                </template>

                <template #meta>
                  <span
                    v-if="friend.canStudy"
                    class="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                  >
                    可偷师
                  </span>
                  <span
                    v-if="friend.canCleanTrash && !friend.hostType"
                    class="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    可打扫{{ friend.trashCount ? ` ${friend.trashCount} 处` : '' }}
                  </span>
                  <span
                    v-if="!friend.canStudy && !(friend.canCleanTrash && !friend.hostType)"
                    class="rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[11px] text-[var(--text-3)]"
                  >
                    暂无可互动
                  </span>
                  <template v-if="!friend.hostType && friend.staffInfo">
                    <span
                      v-for="b in friend.staffInfo.todayBuffs || []"
                      :key="`fbuff-${friend.gid}-${b.cfgId || b.type}-${b.grade}`"
                      class="rest-tag"
                      :class="buffGradeClass(b.grade)"
                      :title="b.desc || buffGradeLabel(b)"
                    >
                      {{ buffGradeLabel(b) }}
                    </span>
                    <span
                      v-if="friendBuffEval(friend.staffInfo).key === 'new' || friendBuffEval(friend.staffInfo).key === 'upgrade'"
                      class="rest-tag"
                      :class="`cand-eval--${friendBuffEval(friend.staffInfo).key}`"
                    >
                      {{ friendBuffEval(friend.staffInfo).label }}
                    </span>
                    <span
                      v-if="!(friend.staffInfo.todayBuffs || []).length"
                      class="rest-tag staff-status--none"
                    >
                      无特长
                    </span>
                  </template>
                  <span
                    v-if="friend.restaurantName && friend.restaurantName !== friend.name"
                    class="truncate text-[var(--text-3)]"
                  >
                    店名：{{ friend.restaurantName }}
                  </span>
                  <div
                    v-if="!friend.hostType && friend.staffInfo?.canHire && quickHireFriendGid === String(friend.gid)"
                    class="friend-hire-bar"
                    @click.stop
                  >
                    <BaseSelect
                      size="sm"
                      class="w-24"
                      :model-value="friendHireRoles[String(friend.gid)] ?? defaultFriendHireRole(friend.staffInfo)"
                      :options="STAFF_ROLE_OPTIONS"
                      @update:model-value="friendHireRoles[String(friend.gid)] = Number($event)"
                    />
                    <BaseButton
                      v-for="option in friend.staffInfo.options"
                      :key="option.optionId"
                      size="sm"
                      variant="secondary"
                      :loading="busy"
                      :disabled="busy || Boolean(hireBlockReason(friendHireRoles[String(friend.gid)] ?? defaultFriendHireRole(friend.staffInfo)))"
                      :title="hireBlockReason(friendHireRoles[String(friend.gid)] ?? defaultFriendHireRole(friend.staffInfo)) || undefined"
                      @click.stop="hireFriendFromList(friend, option)"
                    >
                      {{ option.durationName }} · {{ fmt(option.wage) }} 金币
                    </BaseButton>
                  </div>
                </template>

                <template #actions>
                  <button
                    v-if="!friend.hostType && friend.staffInfo?.canHire"
                    type="button"
                    class="inline-flex h-8 items-center gap-1 rounded-lg bg-sky-100 px-2.5 text-xs font-medium text-sky-800 transition hover:bg-sky-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-sky-900/35 dark:text-sky-300 dark:hover:bg-sky-900/55"
                    :disabled="busy || isStaffCapacityFull"
                    :title="isStaffCapacityFull ? hireBlockReason() : '选择岗位与时长，直接雇佣该好友'"
                    @click.stop="toggleQuickHire(friend)"
                  >
                    <span>{{ isStaffCapacityFull ? '已满员' : (quickHireFriendGid === String(friend.gid) ? '收起招聘' : '招聘') }}</span>
                  </button>
                  <button
                    type="button"
                    class="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-100 px-2.5 text-xs font-medium text-amber-800 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-amber-900/35 dark:text-amber-300 dark:hover:bg-amber-900/55"
                    :disabled="busy || !friend.canStudy || hasActiveStudy"
                    :title="hasActiveStudy ? '已有偷师进行中，等待结算后再派' : friend.canStudy ? '展开并选择该好友餐厅的可偷师菜谱' : '当前没有可偷师菜谱'"
                    @click="visitFriend(friend, { focusStudy: true })"
                  >
                    <span>偷师</span>
                  </button>
                  <button
                    type="button"
                    class="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-100 px-2.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-emerald-900/30 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
                    :disabled="busy || !!friend.hostType || !friend.canCleanTrash"
                    :title="friend.hostType ? '机器人餐厅不支持打扫' : friend.canCleanTrash ? `可清理 ${friend.trashCount || 1} 处垃圾` : '当前没有可清理的垃圾'"
                    @click="cleanFriend(friend)"
                  >
                    <img src="/restaurant-assets/ui/icon-clean.png" alt="" class="btn-icon">
                    <span>帮忙打扫{{ friend.canCleanTrash && !friend.hostType && friend.trashCount ? ` ${friend.trashCount}` : '' }}</span>
                  </button>
                  <button
                    type="button"
                    class="inline-flex h-8 items-center gap-1 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-2.5 text-xs font-medium text-[var(--text-1)] transition hover:border-[color-mix(in_srgb,var(--theme-primary)_35%,var(--surface-border))] disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="busy && visitLoadingGid !== String(friend.gid)"
                    @click="visitFriend(friend)"
                  >
                    <span>{{ expandedFriendGid === String(friend.gid) ? '收起' : '查看餐厅' }}</span>
                  </button>
                </template>

                <!-- 展开查看好友餐厅详情：与农场、牧场好友保持一致的页内展开交互 -->
                <template #detail>
                  <div v-if="visitLoadingGid === String(friend.gid) && !friendVisitOf(friend.gid)" class="flex items-center justify-center gap-2 py-6 text-xs text-[var(--text-3)]">
                    <span class="i-svg-spinners-ring-resize animate-spin text-sm text-[var(--theme-primary)]" />
                    <span>正在进入 {{ friend.name }} 的餐厅…</span>
                  </div>
                  <div v-else-if="!friendVisitOf(friend.gid)" class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-inset)] px-3 py-2.5 text-xs text-[var(--text-3)]">
                    <span>暂未读取到好友餐厅详情</span>
                    <BaseButton variant="secondary" size="sm" :loading="visitLoadingGid === String(friend.gid)" @click="visitFriend(friend, { forceReload: true })">
                      重新读取
                    </BaseButton>
                  </div>
                  <div v-else class="visit-inline">
                    <div class="visit-inline__layout">
                      <div class="visit-inline__scene">
                        <RestaurantSceneCanvas
                          :visit="friendVisitOf(friend.gid)"
                          :loading="visitLoadingGid === String(friend.gid)"
                          :cleaning-busy="busy"
                          @clean-trash="cleanFriend(friend)"
                          @refresh="visitFriend(friend, { forceReload: true })"
                        />
                      </div>

                      <div class="visit-inline__detail">
                        <div class="visit-overview-card">
                          <div class="visit-overview-card__head">
                            <div class="visit-overview-card__title">
                              <span class="i-carbon-store text-[var(--theme-primary)] shrink-0" />
                              <strong class="visit-overview-card__name">{{ friendVisitOf(friend.gid)!.info.name }}</strong>
                              <span v-if="friendVisitOf(friend.gid)!.cuisineName" class="rest-tag">{{ friendVisitOf(friend.gid)!.cuisineName }}</span>
                            </div>
                            <div class="visit-inline__bar-actions">
                              <BaseButton
                                variant="secondary"
                                size="sm"
                                :loading="busy"
                                :disabled="busy || !!friendVisitOf(friend.gid)!.hostType || !friendVisitOf(friend.gid)!.social?.canCleanTrash || !friendVisitOf(friend.gid)!.social?.trashes?.length"
                                :title="friendVisitOf(friend.gid)!.hostType ? '机器人餐厅不支持打扫' : (friendVisitOf(friend.gid)!.social?.canCleanTrash && friendVisitOf(friend.gid)!.social?.trashes?.length) ? `可清理 ${friendVisitOf(friend.gid)!.social.trashes.length} 处垃圾` : '当前没有可清理的垃圾'"
                                @click="cleanFriend(friend)"
                              >
                                <img src="/restaurant-assets/ui/icon-clean.png" alt="" class="btn-icon">帮忙打扫
                              </BaseButton>
                              <BaseButton
                                variant="ghost"
                                size="sm"
                                :loading="visitLoadingGid === String(friend.gid)"
                                :disabled="busy"
                                @click="visitFriend(friend, { forceReload: true })"
                              >
                                刷新
                              </BaseButton>
                            </div>
                          </div>
                          <div class="visit-overview-metrics">
                            <div class="visit-overview-metric">
                              <span class="visit-overview-metric__label">
                                <span class="visit-metric-icon visit-metric-icon--level" aria-hidden="true"><span class="i-carbon-star" /></span>
                                <span>餐厅等级</span>
                              </span>
                              <strong class="visit-overview-metric__value tabular-nums">Lv.{{ friendVisitOf(friend.gid)!.info.level }}</strong>
                            </div>
                            <div class="visit-overview-metric">
                              <span class="visit-overview-metric__label">
                                <span class="visit-metric-icon visit-metric-icon--decor" aria-hidden="true"><span class="i-carbon-home" /></span>
                                <span>装修评分</span>
                              </span>
                              <strong class="visit-overview-metric__value tabular-nums">Lv.{{ friendVisitOf(friend.gid)!.decor.level }}</strong>
                              <span class="visit-overview-metric__sub tabular-nums">评分 {{ fmt(friendVisitOf(friend.gid)!.decor.score) }}</span>
                            </div>
                            <div
                              class="visit-overview-metric"
                              :title="friendVisitOf(friend.gid)!.employees.map((e: any) => e.name).join('、') || '暂无员工'"
                            >
                              <span class="visit-overview-metric__label">
                                <span class="visit-metric-icon visit-metric-icon--staff" aria-hidden="true"><span class="i-carbon-user-multiple" /></span>
                                <span>在岗员工</span>
                              </span>
                              <strong class="visit-overview-metric__value tabular-nums">{{ friendVisitOf(friend.gid)!.employees.length }} 人</strong>
                              <span class="visit-overview-metric__sub">{{ friendVisitOf(friend.gid)!.cuisineName || '悬停看名单' }}</span>
                            </div>
                            <div class="visit-overview-metric">
                              <span class="visit-overview-metric__label">
                                <span class="visit-metric-icon visit-metric-icon--furniture" aria-hidden="true"><span class="i-carbon-cube" /></span>
                                <span>家具数量</span>
                              </span>
                              <strong class="visit-overview-metric__value tabular-nums">{{ friendVisitOf(friend.gid)!.layout.placements.length }} 件</strong>
                            </div>
                          </div>
                        </div>

                        <div class="visit-trash-banner" :class="friendVisitOf(friend.gid)!.social?.trashes?.length ? 'visit-trash-banner--active' : ''">
                          <template v-if="friendVisitOf(friend.gid)!.social?.trashes?.length">
                            <div class="visit-trash-banner__title">
                              <span class="visit-trash-banner__icon visit-trash-banner__icon--active" aria-hidden="true"><span class="i-carbon-clean" /></span>
                              <span>可清理垃圾 {{ friendVisitOf(friend.gid)!.social.trashes.length }} 处</span>
                            </div>
                            <div class="task-row__rewards">
                              <span v-for="trash in friendVisitOf(friend.gid)!.social.trashes.slice(0, 5)" :key="trash.trashId" class="reward-chip">{{ trash.itemName || '垃圾' }} ×{{ trash.itemCount || 1 }}</span>
                            </div>
                          </template>
                          <template v-else>
                            <span class="visit-trash-banner__icon visit-trash-banner__icon--ok" aria-hidden="true"><span class="i-carbon-checkmark-outline" /></span>
                            <span>好友餐厅当前没有可清理垃圾</span>
                          </template>
                        </div>

                        <div class="visit-section">
                          <div class="visit-section__head">
                            <div class="visit-section__title">
                              <span class="visit-section__title-icon visit-section__title-icon--menu" aria-hidden="true"><span class="i-carbon-restaurant" /></span>
                              <h4 class="rest-subtitle">在售菜品</h4>
                            </div>
                            <span class="visit-section__badge tabular-nums">{{ activeVisitSlots(friendVisitOf(friend.gid)).length }} 道</span>
                          </div>
                          <div v-if="activeVisitSlots(friendVisitOf(friend.gid)).length" class="visit-menu">
                            <div v-for="slot in activeVisitSlots(friendVisitOf(friend.gid))" :key="slot.slotId" class="visit-menu__item">
                              <img class="dish-icon dish-icon--sm" :src="slot.dishIcon" :alt="slot.dishName">
                              <div class="visit-menu__body">
                                <div class="visit-menu__name">{{ slot.dishName }}</div>
                                <div class="visit-menu__meta">
                                  <span class="rest-tag rest-tag--muted">{{ slot.kindName }}</span>
                                  <span class="tabular-nums">{{ slot.stock }}/{{ slot.maxStock }}</span>
                                </div>
                                <div class="visit-menu__track">
                                  <div class="visit-menu__fill" :style="{ width: `${visitStockPercent(slot)}%` }" />
                                </div>
                              </div>
                            </div>
                          </div>
                          <div v-else class="rest-empty !py-3">好友当前没有在售菜品</div>
                        </div>

                        <div :id="`visit-study-${friend.gid}`" class="visit-section">
                          <div class="visit-section__head">
                            <div class="visit-section__title">
                              <span class="visit-section__title-icon visit-section__title-icon--study" aria-hidden="true"><span class="i-carbon-book" /></span>
                              <h4 class="rest-subtitle">可偷师菜谱</h4>
                            </div>
                            <span class="visit-section__badge tabular-nums">{{ friendVisitOf(friend.gid)!.studyCandidates?.length || 0 }} 道</span>
                          </div>
                          <div v-if="!friendVisitOf(friend.gid)!.studyCandidates?.length" class="rest-empty !py-3">暂无可偷师菜谱，或好友未开放偷师</div>
                          <div v-else class="study-candidate-grid">
                            <div v-for="candidate in friendVisitOf(friend.gid)!.studyCandidates" :key="candidate.recipeId" class="study-candidate">
                              <div class="study-candidate__icon">
                                <img class="dish-icon" :src="candidate.dish.icon" :alt="candidate.dish.name" loading="lazy">
                              </div>
                              <div class="study-candidate__body">
                                <b class="study-candidate__name">{{ candidate.dish.name }}</b>
                                <div class="study-candidate__sub">{{ candidate.dish.typeName }} · {{ candidate.dish.cuisineName }}</div>
                                <div class="study-candidate__meta tabular-nums">
                                  <span class="study-candidate__tag">耗时 {{ fmtRemaining(candidate.durationSec) }}</span>
                                  <span class="study-candidate__tag">熟练上限 {{ candidate.mastery }}</span>
                                  <span v-if="candidate.cost" class="study-candidate__tag study-candidate__cost">消耗 {{ candidate.cost.name }} ×{{ candidate.cost.amount }}</span>
                                </div>
                              </div>
                              <BaseButton
                                variant="primary"
                                size="sm"
                                class="!h-8 shrink-0 !px-3 text-xs"
                                :loading="busy"
                                :disabled="busy || hasActiveStudy"
                                :title="hasActiveStudy ? '已有偷师进行中，等待结算后再派' : '派遣偷师该菜谱'"
                                @click="dispatchStudy(candidate, friendVisitOf(friend.gid))"
                              >
                                派遣偷师
                              </BaseButton>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
              </FriendRowCard>
            </div>
          </div>
        </template>
      </template>

      <!-- 帮忙打扫确认弹层：与农场/牧场共用统一好友确认弹窗风格 -->
      <ConfirmModal
        :show="!!pendingCleanFriend"
        :loading="busy"
        eyebrow="餐厅好友"
        icon="i-carbon-clean"
        tone="success"
        type="success"
        :target="cleanFriendModalTarget"
        title="帮忙打扫餐厅"
        message="将进入好友餐厅清理当前可打扫的垃圾，完成后自动同步按钮状态并领取打扫奖励。"
        confirm-text="确认打扫"
        @confirm="confirmCleanFriend"
        @close="!busy && (pendingCleanFriend = null)"
        @cancel="!busy && (pendingCleanFriend = null)"
      />

      <!-- 辞职确认弹层：统一使用 ConfirmModal -->
      <ConfirmModal
        :show="!!resignPreview"
        :loading="busy"
        eyebrow="餐厅员工 · 风险提示"
        icon="i-carbon-warning-alt"
        tone="danger"
        type="danger"
        title="确认辞职"
        :message="resignPreview ? `辞去「${resignPreview.shopName || '当前兼职'}」的兼职，预计损失 ${fmt(resignPreview.lostWage)} 工资，并结算已有工资。` : ''"
        confirm-text="确认辞职"
        @confirm="confirmResign"
        @close="!busy && (resignPreview = null)"
        @cancel="!busy && (resignPreview = null)"
      />

      <!-- 解雇员工确认弹层：先预览返还工资再确认解雇 -->
      <ConfirmModal
        :show="!!dismissPreview"
        :loading="busy"
        eyebrow="解雇预览 · 尚未执行"
        icon="i-carbon-warning-alt"
        tone="danger"
        type="danger"
        title="确认解雇员工"
        :message="dismissPreview ? `当前尚未解雇「${dismissPreview.name || '当前员工'}」（${dismissPreview.roleName || '员工'}）。只有点击「确认解雇」后才会执行，预计返还 ${fmt(dismissPreview.refund)} 美食金币并释放该岗位空位。` : ''"
        confirm-text="确认解雇"
        @confirm="confirmDismissStaff"
        @close="!busy && (dismissPreview = null)"
        @cancel="!busy && (dismissPreview = null)"
      />

      <!-- 互动（信任检查）面板 -->
      <div v-if="trustCheck" class="dish-modal" @click.self="trustCheck = null">
        <div class="dish-modal__panel">
          <div class="dish-modal__head">
            <h3>员工互动</h3>
            <button type="button" class="link-btn" @click="trustCheck = null">关闭</button>
          </div>
          <p class="rest-muted-text">「{{ trustCheck.shopName || '当前兼职' }}」· 互动 #{{ trustCheck.checkId }} · 截止 {{ fmtSec(trustCheck.deadlineAt) }}</p>
          <div class="info-list info-list--compact">
            <div><span>发起方</span><b>{{ trustSenderOptionLabel(trustCheck.senderOption) }}</b></div>
            <div><span>回应方</span><b>{{ trustReceiverOptionLabel(trustCheck.receiverOption) }}</b></div>
            <div><span>下一步操作</span><b>{{ trustNextActionLabel(trustCheck.nextAction) }}</b></div>
          </div>
          <div class="work-trust-rewards">
            <div class="work-trust-rewards__head">
              <span class="work-strip-label">{{ activeTrustSettled ? '互动收益 · 已结算' : (activeTrustExpected?.label ? `互动收益 · 预期（${activeTrustExpected.label}）` : '互动收益 · 预期') }}</span>
              <div v-if="activeTrustCost" class="work-trust-cost">
                <img
                  v-if="(activeTrustCost.icon || itemIcon(activeTrustCost.itemId)) && !avatarFailed(`trust-cost-${trustCheck.checkId}-${activeTrustCost.itemId}`)"
                  class="work-trust-cost__icon"
                  :src="activeTrustCost.icon || itemIcon(activeTrustCost.itemId)"
                  :alt="activeTrustCost.name"
                  @error="markAvatarFailed(`trust-cost-${trustCheck.checkId}-${activeTrustCost.itemId}`)"
                >
                <span>{{ activeTrustCost.text }}</span>
              </div>
            </div>
            <div v-if="activeTrustSettled" class="work-trust-rewards__list">
              <div class="work-trust-reward-row work-trust-reward-row--current">
                <span class="work-trust-reward-row__title">{{ activeTrustSettled.title ? `结算结果 · ${activeTrustSettled.title}` : '结算结果' }}</span>
                <div class="work-trust-reward-row__values">
                  <span v-if="activeTrustSettled.win > 0" class="work-trust-reward__win">你收获 +{{ fmt(activeTrustSettled.win) }} 金币</span>
                  <span v-if="activeTrustSettled.lose > 0" class="work-trust-reward__lose">你损失 -{{ fmt(activeTrustSettled.lose) }} 金币</span>
                  <span v-if="activeTrustSettled.win <= 0 && activeTrustSettled.lose <= 0" class="work-trust-reward__zero">你收获 0 金币</span>
                </div>
              </div>
            </div>
            <div v-else-if="activeTrustExpected?.hasData" class="work-trust-rewards__list">
              <div
                v-for="branch in activeTrustExpected.branches"
                :key="`modal-${activeTrustExpected.senderOption}-${branch.receiverOption}`"
                class="work-trust-reward-row"
              >
                <span class="work-trust-reward-row__title">{{ branch.label }}</span>
                <div class="work-trust-reward-row__values">
                  <span v-if="branch.missing" class="work-trust-reward__zero">收益数据暂未下发</span>
                  <template v-else>
                    <span v-if="branch.win > 0" class="work-trust-reward__win">你收获 {{ fmt(branch.win) }} 金币</span>
                    <span v-if="branch.lose > 0" class="work-trust-reward__lose">你损失 {{ fmt(branch.lose) }} 金币</span>
                    <span v-if="branch.win <= 0 && branch.lose <= 0" class="work-trust-reward__zero">你收获 0 金币</span>
                  </template>
                </div>
              </div>
            </div>
            <p v-else class="rest-muted-text work-trust-rewards__empty">收益数据暂未下发</p>
          </div>
          <div v-if="trustCheck.hasUnreadResult" class="rest-actions">
            <BaseButton size="sm" variant="secondary" :loading="busy" @click="markTrustCheckViewed">标记结果已读</BaseButton>
          </div>
          <div v-else class="rest-actions">
            <BaseButton v-for="opt in TRUST_RECEIVER_OPTIONS" :key="`decide-${opt.value}`" size="sm" variant="primary" :loading="busy" @click="decideTrustCheck(opt.value)">{{ opt.label }}</BaseButton>
          </div>
        </div>
      </div>

      <!-- 编辑餐厅名弹层 -->
      <div v-if="showRename" class="dish-modal" @click.self="showRename = false">
        <div class="dish-modal__panel">
          <div class="dish-modal__head">
            <h3>编辑餐厅名</h3>
            <button type="button" class="link-btn" @click="showRename = false">关闭</button>
          </div>
          <p class="rest-muted-text">使用官方 RenameRestaurant 接口保存，名称最多 20 个字。</p>
          <input v-model="renameInput" class="rename-input" type="text" maxlength="20" placeholder="请输入餐厅名称" @keyup.enter="submitRename">
          <div v-if="renameError" class="rest-inline-error">{{ renameError }}</div>
          <div class="rest-actions">
            <BaseButton size="sm" variant="secondary" @click="showRename = false">取消</BaseButton>
            <BaseButton size="sm" variant="primary" :loading="busy" @click="submitRename">保存名称</BaseButton>
          </div>
        </div>
      </div>

      <!-- 菜品详情弹层 -->
      <div v-if="detailDish" class="dish-modal" @click.self="detailDish = null">
        <div class="dish-modal__panel">
          <div class="dish-modal__head">
            <img class="dish-icon dish-icon--lg" :src="detailDish.icon" :alt="detailDish.name">
            <div>
              <h3>{{ detailDish.name }}</h3>
              <div class="rest-muted-text">{{ detailDish.typeName || (detailDish.type === 'side' ? '配餐' : '主菜') }} · {{ detailDish.cuisineName || '—' }}</div>
            </div>
            <button type="button" class="link-btn" @click="detailDish = null">关闭</button>
          </div>
          <p class="rest-muted-text">{{ detailDish.desc || '暂无菜品描述' }}</p>
          <div class="info-list info-list--compact">
            <div><span>售价</span><b>{{ fmt(detailDish.price) }}</b></div>
            <div><span>利润</span><b>{{ fmt(detailDish.profit) }}</b></div>
            <div><span>经验</span><b>{{ fmt(detailDish.exp) }}</b></div>
            <div><span>解锁等级</span><b>{{ unlockLabel(detailDish) }}</b></div>
          </div>
          <div v-if="detailDish.status === 1" class="trial-box">
            <h4 class="rest-subtitle">试做配方（选择食材）</h4>
            <div class="trial-chips">
              <button v-for="ing in detailDish.ingredients || []" :key="ing" type="button" class="cuisine-chip" :class="{ 'cuisine-chip--active': selectedIngredients(detailDish).includes(Number(ing)) }" @click="toggleIngredient(detailDish, Number(ing))">
                {{ itemName(ing) }}
              </button>
            </div>
            <div class="rest-muted-text">已选 {{ selectedIngredients(detailDish).length }} 种 · 试做失败 {{ detailDish.trialProgress?.failCount || 0 }} 次</div>
            <div v-if="detailDish.trialProgress?.ingredientIds?.length" class="rest-muted-text">上次提交：{{ detailDish.trialProgress.ingredientIds.map((id: number) => itemName(id)).join('、') }}</div>
            <div class="rest-actions">
              <BaseButton variant="secondary" size="sm" :disabled="!selectedIngredients(detailDish).length" :loading="busy" @click="trialRecipe(detailDish)">试做</BaseButton>
              <BaseButton variant="secondary" size="sm" v-if="detailDish.trialProgress?.canReveal" :loading="busy" @click="revealRecipe(detailDish)">查看正确配方</BaseButton>
              <BaseButton variant="primary" size="sm" :loading="busy" @click="research(detailDish)">开始研发</BaseButton>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.restaurant-page {
  --rest-ink: var(--text-1);
  --rest-card-soft: var(--surface-2);
  --rest-card-muted: var(--surface-inset);
  --rest-soft: var(--surface-inset);
  --rest-input: var(--surface-1);
  --rest-line-strong: var(--surface-border-strong);
  --rest-line-accent: color-mix(in srgb, var(--theme-primary) 36%, var(--surface-border));
  --rest-track: var(--surface-3);
  --rest-alert-bg: var(--surface-inset);
  --rest-ok-bg: color-mix(in srgb, var(--success) 13%, var(--surface-1));
  --rest-warn-bg: color-mix(in srgb, var(--danger) 12%, var(--surface-1));
  --rest-accent-ink: var(--theme-primary);
  --rest-danger: var(--danger);
  --rest-danger-ink: var(--danger);
  --rest-green-text: var(--success);
  --rest-icon-a: color-mix(in srgb, var(--theme-primary) 16%, var(--surface-1));
  --rest-icon-b: color-mix(in srgb, var(--theme-secondary) 12%, var(--surface-inset));
  --rest-muted: var(--text-2);
  --rest-orange: var(--theme-primary);
  --rest-orange-soft: color-mix(in srgb, var(--theme-primary) 12%, var(--surface-1));
  --rest-green: var(--success);
  --rest-card: var(--surface-1);
  --rest-line: var(--surface-border);
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 14px;
  color: var(--rest-ink);
}
.restaurant-page :deep(.ui-tab) { color: inherit; }

.rest-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; }
.rest-grid--hero { grid-template-columns: minmax(300px, 1.35fr) minmax(260px, 1fr); }
.rest-card {
  display: flex; min-width: 0; flex-direction: column; gap: 12px; padding: 16px;
  border: 1px solid var(--rest-line); border-radius: var(--r-lg);
  background: var(--rest-card);
  box-shadow: inset 0 1px 0 var(--glass-highlight), var(--shadow-1);
  transition: border-color 160ms ease, box-shadow 160ms ease;
}
.rest-hero {
  position: relative; overflow: hidden;
  background-image: linear-gradient(120deg, color-mix(in srgb, var(--surface-1) 94%, transparent), color-mix(in srgb, var(--theme-primary) 10%, var(--surface-2))), url('/restaurant-assets/ui/bg-create.png');
  background-size: cover;
}
.rest-hero__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.rest-hero__medal { font-size: 40px; filter: drop-shadow(0 4px 8px rgba(15, 23, 42, 0.14)); }
.rest-kicker { color: var(--rest-muted); font-size: 12px; letter-spacing: 0.08em; }
.rest-hero__title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rest-hero__title h2, .rest-card__heading { margin: 0; font-size: 22px; font-weight: 700; }
.rest-hero__meta, .rest-muted-text { color: var(--rest-muted); font-size: 13px; line-height: 1.5; }
.rest-muted { color: var(--rest-muted); }
.rest-badge, .rest-tag {
  display: inline-flex; align-items: center; width: fit-content; padding: 2px 8px; border-radius: 999px;
  background: var(--rest-orange-soft); color: var(--rest-accent-ink); font-size: 12px; line-height: 1.5; white-space: nowrap;
}
.rest-tag--ok { background: var(--rest-ok-bg); color: var(--rest-green); }
.rest-tag--warn { background: var(--rest-warn-bg); color: var(--rest-danger-ink); }
.rest-tag--muted { background: var(--rest-track); color: var(--rest-muted); }
.rest-empty--stack { flex-direction: column; gap: 6px; padding: 14px 8px; }
.rest-empty__main { display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--rest-ink); font-weight: 500; }
.rest-empty__desc { font-size: 12px; line-height: 1.5; max-width: 100%; }
.ov-settlement {
  margin-top: 8px; padding: 8px 10px; border-radius: 10px;
  border: 1px solid var(--rest-line); background: var(--rest-soft);
  display: flex; flex-direction: column; gap: 4px; font-size: 12px;
}
.ov-settlement__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.ov-settlement__label { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; color: var(--rest-ink); }
.ov-settlement__meta { color: var(--rest-muted); font-size: 11px; }
.ov-settlement__stats { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; color: var(--rest-muted); }
.rest-card__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.rest-card__title { margin: 0; font-size: 0.9375rem; font-weight: 700; line-height: 1.35; letter-spacing: -0.01em; }
.rest-card__title small { margin-left: 6px; color: var(--rest-muted); font-size: 12px; font-weight: 400; }
.rest-subtitle { margin: 4px 0 0; font-size: 14px; }
.rest-actions, .slot-card__restock, .slot-card__replace, .candidate-card__hire { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rest-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--rest-line); }
.rest-row:first-of-type { border-top: 0; }
.rest-row b { margin-right: 8px; }
.rest-row__dish { display: flex; align-items: center; gap: 10px; min-width: 0; }
.rest-empty { padding: 16px 0; color: var(--rest-muted); font-size: 13px; text-align: center; }
.rest-alert { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border-radius: 12px; background: var(--rest-alert-bg); color: var(--rest-muted); font-size: 13px; }
.rest-alert--error, .rest-error { border-color: rgba(220, 38, 38, 0.25); }
.rest-alert--error, .rest-inline-error, .rest-error__title { color: var(--rest-danger-ink); }
.rest-alert--ok { background: var(--rest-ok-bg); color: var(--rest-green); }
.rest-error { gap: 10px; }
.rest-error__text, .rest-inline-error { font-size: 13px; }
.rest-loading-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--rest-orange); animation: restPulse 1s infinite ease-in-out; }
@keyframes restPulse { 50% { opacity: 0.3; } }

.decor-progress { display: flex; flex-direction: column; gap: 4px; }
.decor-progress__head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; }
.decor-progress__bar, .slot-card__bar, .warehouse-bar { height: 8px; overflow: hidden; border-radius: 999px; background: var(--rest-track); }
.decor-progress__bar > div, .slot-card__bar > div, .warehouse-bar > div { height: 100%; border-radius: inherit; background: var(--theme-gradient); transition: width 0.4s ease; }
.stat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.stat-grid > div { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: 12px; background: var(--rest-soft); }
.stat-grid span { color: var(--rest-muted); font-size: 12px; }
.stat-grid b { font-size: 17px; }

.dish-icon { width: 52px; height: 52px; flex: 0 0 auto; border-radius: 14px; background: var(--rest-soft); object-fit: contain; border: 1px solid var(--rest-line); }
.dish-icon--xs { width: 34px; height: 34px; border-radius: 9px; }
.dish-icon--sm { width: 42px; height: 42px; border-radius: 12px; }
.dish-icon--lg { width: 72px; height: 72px; border-radius: 18px; }
.dish-icon--empty { display: grid; place-items: center; color: var(--rest-muted); font-size: 22px; border-style: dashed; }

.study-banner {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-color: color-mix(in srgb, var(--theme-primary) 32%, var(--rest-line));
  background: linear-gradient(135deg, var(--surface-1) 0%, color-mix(in srgb, var(--theme-primary) 7%, var(--surface-2)) 100%);
}
.study-banner__item {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}
.study-banner__item + .study-banner__item {
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--theme-primary) 16%, var(--rest-line));
}
.study-banner__main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.study-banner__thumb {
  width: 44px;
  height: 44px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  padding: 4px;
  border-radius: 11px;
  background: var(--surface-1);
  border: 1px solid color-mix(in srgb, var(--theme-primary) 24%, var(--rest-line));
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}
.study-banner__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.study-banner__fallback {
  font-size: 20px;
  color: var(--rest-muted);
}
.study-banner__info {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.study-banner__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.study-banner__badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--rest-orange);
  background: color-mix(in srgb, var(--theme-primary) 12%, var(--surface-1));
  border: 1px solid color-mix(in srgb, var(--theme-primary) 24%, transparent);
}
.study-banner__item--tuition .study-banner__badge {
  color: var(--rest-danger);
  background: color-mix(in srgb, var(--rest-danger) 11%, var(--surface-1));
  border-color: color-mix(in srgb, var(--rest-danger) 28%, transparent);
}
.study-banner__item--ready .study-banner__badge {
  color: var(--rest-green-text);
  background: color-mix(in srgb, var(--rest-green) 13%, var(--surface-1));
  border-color: color-mix(in srgb, var(--rest-green) 28%, transparent);
}
.study-banner__status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--rest-muted);
  font-variant-numeric: tabular-nums;
}
.study-banner__item--tuition .study-banner__status {
  color: var(--rest-danger);
  font-weight: 600;
}
.study-banner__status-icon {
  flex: 0 0 auto;
  font-size: 12px;
  opacity: 0.85;
}
.study-banner__status-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.study-banner__target {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 20px;
}
.study-banner__dish {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--rest-ink);
}
.study-banner__host {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 48%;
  padding: 1px 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--surface-2) 78%, var(--surface-1));
  border: 1px solid color-mix(in srgb, var(--rest-line) 85%, transparent);
  font-size: 11px;
  line-height: 1.4;
  color: var(--rest-muted);
}
.study-banner__host-icon {
  flex: 0 0 auto;
  font-size: 11px;
  opacity: 0.8;
}
.study-banner__host-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.study-banner__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--rest-muted);
}
.study-banner__cuisine {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.study-banner__foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.study-banner__progress {
  flex: 1 1 116px;
  min-width: 116px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.study-banner__progress-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.2;
}
.study-banner__mastery {
  color: var(--rest-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.study-banner__pct {
  color: var(--rest-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.study-banner__track {
  height: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-primary) 13%, var(--rest-track));
  overflow: hidden;
}
.study-banner__fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--theme-primary), color-mix(in srgb, var(--theme-primary) 70%, var(--rest-green)));
  transition: width 0.25s ease;
}
.study-banner__item--tuition .study-banner__fill {
  background: linear-gradient(90deg, var(--rest-danger), color-mix(in srgb, var(--rest-danger) 68%, var(--theme-primary)));
}
.study-banner__actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  /* 单按钮的研发卡片与双按钮的偷师卡片共用操作区宽度，进度条右端才能对齐。 */
  min-width: 92px;
  justify-content: flex-end;
  margin-left: auto;
}
.study-banner__primary-btn--recall {
  border-color: color-mix(in srgb, var(--theme-primary) 36%, var(--rest-line)) !important;
  background: color-mix(in srgb, var(--theme-primary) 11%, var(--surface-1)) !important;
  color: var(--rest-orange) !important;
}
.study-banner__primary-btn--recall:hover {
  border-color: color-mix(in srgb, var(--theme-primary) 54%, var(--rest-line)) !important;
  background: color-mix(in srgb, var(--theme-primary) 17%, var(--surface-1)) !important;
}
.study-banner__detail-btn {
  color: var(--rest-muted) !important;
}
.study-banner__detail-btn:hover {
  color: var(--rest-ink) !important;
}
@container (min-width: 560px) {
  .study-banner__item {
    flex-direction: row;
    align-items: center;
    gap: 14px;
  }
  .study-banner__main {
    flex: 1.15 1 240px;
    gap: 12px;
  }
  .study-banner__thumb {
    width: 48px;
    height: 48px;
    border-radius: 12px;
  }
  .study-banner__top {
    justify-content: flex-start;
    gap: 8px;
  }
  .study-banner__dish {
    font-size: 14.5px;
  }
  .study-banner__foot {
    flex: 1 1 260px;
    flex-wrap: nowrap;
    gap: 12px;
  }
  .study-banner__progress {
    flex: 1 1 140px;
    min-width: 124px;
  }
  .study-banner__actions {
    margin-left: 0;
  }
}

.task-list { display: flex; flex-direction: column; gap: 8px; }
.task-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-radius: 14px; background: var(--rest-soft); }
.task-row__main { flex: 1 1 220px; display: flex; flex-direction: column; gap: 5px; }
.task-row__progress { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--rest-muted); }
.task-row__progress .decor-progress__bar { flex: 1 1 120px; }
.task-row__rewards { display: flex; flex-wrap: wrap; gap: 6px; }
.overview-ops {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}
.overview-ops .rest-card { padding: 14px 16px; gap: 10px; }
.overview-ops .rest-card__title {
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
  font-size: 0.9375rem;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -0.01em;
}
.overview-ops .rest-card__title > span:first-child {
  flex: none;
  font-size: 1rem;
}
.overview-ops .rest-card__title small {
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--rest-soft);
  font-size: 0.75rem;
  font-weight: 500;
}
.overview-ops__side { display: flex; min-width: 0; flex-direction: column; gap: 12px; }
.rest-row--compact { padding: 7px 0; gap: 8px; }
.ov-stock-embed {
  display: flex; flex-direction: column; gap: 6px;
  padding-top: 8px; border-top: 1px dashed var(--rest-line-strong);
}
.ov-stock-embed__ok {
  display: flex; align-items: center; gap: 6px;
  padding: 6px 10px; border-radius: 10px;
  background: var(--rest-soft); color: var(--rest-muted); font-size: 12px;
}
.ov-stock-embed__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ov-stock-embed__title { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; color: var(--rest-ink); }
.ov-stock-embed__list { display: flex; flex-direction: column; }
.overview-ops__log-wrap { min-width: 0; }
@media (min-width: 1024px) {
  .overview-ops { flex: 1 1 auto; grid-template-columns: minmax(0, 3fr) minmax(280px, 1fr); gap: 16px; align-items: stretch; }
  .overview-ops__log-wrap { position: relative; min-height: 320px; }
  .overview-ops__log { position: absolute; inset: 0; min-height: 0; display: flex; flex-direction: column; }
  /* 日志不参与撑高：行高完全由右列两层卡片决定，日志在这个高度内滚动。 */
  .overview-ops__log-body { min-height: 0; max-height: none; flex: 1 1 0; }
  .ov-orders-card { flex: 1 1 auto; }
}
.career-section { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.career-section__title { margin: 0; font-size: 13px; font-weight: 700; color: var(--rest-muted); }
/* 概览双进度条：餐厅等级 + 装修评分，及概览卡片美化 */
.ov-account--rest {
  background: linear-gradient(155deg, var(--rest-card) 0%, var(--rest-card-soft) 100%);
  border-color: color-mix(in srgb, var(--rest-orange) 22%, var(--rest-line));
}
.ov-level--rest {
  background: var(--rest-orange-soft);
  color: var(--rest-accent-ink);
}
.ov-presence__pill {
  display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px;
  background: var(--rest-soft); border: 1px solid var(--rest-line); color: var(--rest-ink); font-size: 11px; font-weight: 600;
}
.ov-card__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ov-card__title { display: inline-flex; align-items: center; gap: 0.4375rem; font-size: 0.9375rem; font-weight: 700; line-height: 1.35; letter-spacing: -0.01em; }
.ov-card__hint { font-size: 0.75rem; font-weight: 500; color: var(--rest-muted); }
.ov-exp-stack { display: flex; flex-direction: column; gap: 7px; }
.ov-exp__title { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--rest-ink); }
.ov-exp__icon { width: 15px; height: 15px; object-fit: contain; }
.ov-exp__bar--level { background: var(--theme-gradient); }
.ov-exp__bar--decor { background: linear-gradient(90deg, #38bdf8, #22c55e); }
.ov-exp__bar--pending {
  opacity: 0.45;
  background: repeating-linear-gradient(-45deg, color-mix(in srgb, var(--theme-primary) 55%, transparent) 0 8px, color-mix(in srgb, var(--theme-secondary) 25%, transparent) 8px 16px);
}
.ov-forecast-strip {
  display: flex; flex-wrap: wrap; gap: 5px;
  padding: 6px 8px; border-radius: 10px;
  background: var(--rest-soft); border: 1px solid var(--rest-line);
}
.ov-forecast-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 8px; border-radius: 999px;
  background: var(--rest-input); border: 1px solid var(--rest-line);
  color: var(--rest-ink); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
}
.ov-forecast-chip img { width: 14px; height: 14px; object-fit: contain; }
.ov-forecast-chip--muted { color: var(--rest-muted); font-weight: 500; }
.ov-card--currency .currency-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; flex: 1; }
.ov-card--currency .currency-row { padding: 8px 10px; border-radius: 11px; transition: transform 0.15s ease, border-color 0.15s ease; }
.ov-card--currency .currency-row:hover { transform: translateY(-1px); border-color: color-mix(in srgb, var(--rest-orange) 40%, var(--rest-line)); }
.currency-row__badge {
  display: grid; width: 34px; height: 34px; flex: 0 0 34px; place-items: center;
  border-radius: 10px; background: rgba(241, 160, 77, 0.16);
}

.currency-row--1034 .currency-row__badge { background: rgba(234, 179, 8, 0.16); }
.currency-row--1036 .currency-row__badge { background: rgba(47, 143, 91, 0.16); }
.currency-row--1004 .currency-row__badge { background: rgba(59, 130, 246, 0.15); }
.currency-row--1035 .currency-row__badge { background: rgba(124, 58, 237, 0.15); }
.ov-tile--rich {
  --tile-accent: #d97932;
  --tile-tint: rgba(217, 121, 50, 0.14);
  border: 1px solid var(--rest-line);
  background: linear-gradient(150deg, var(--rest-card), var(--rest-soft));
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.ov-tile--rich:hover { transform: translateY(-1px); border-color: color-mix(in srgb, var(--tile-accent) 38%, var(--rest-line)); }
.ov-tile--amber { --tile-accent: #d97932; --tile-tint: rgba(241, 160, 77, 0.18); }
.ov-tile--sky { --tile-accent: #3b82f6; --tile-tint: rgba(59, 130, 246, 0.15); }
.ov-tile--orange { --tile-accent: #ea580c; --tile-tint: rgba(234, 88, 12, 0.15); }
.ov-tile--emerald { --tile-accent: #2f8f5b; --tile-tint: rgba(47, 143, 91, 0.16); }
.ov-tile--teal { --tile-accent: #0d9488; --tile-tint: rgba(13, 148, 136, 0.15); }
.ov-tile--violet { --tile-accent: #7c3aed; --tile-tint: rgba(124, 58, 237, 0.15); }
.ov-tile__badge {
  display: inline-grid; width: 22px; height: 22px; place-items: center;
  border-radius: 7px; background: var(--tile-tint); color: var(--tile-accent); font-size: 13px;
}
.ov-tile__sub {
  font-size: 11px; line-height: 1.3; color: var(--rest-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%;
}
.ov-auto-strip {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px;
  padding: 8px 11px; border-radius: 12px;
  background: var(--rest-soft); border: 1px solid var(--rest-line);
  font-size: 12px; color: var(--rest-muted);
}
.ov-auto-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 2px 9px; border-radius: 999px; font-weight: 600;
}
.ov-auto-pill__dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.ov-auto-pill--on { background: var(--rest-ok-bg); color: var(--rest-green); }
.ov-auto-pill--off { background: var(--rest-track); color: var(--rest-muted); }
.ov-auto-budget b { color: var(--rest-ink); font-weight: 600; font-variant-numeric: tabular-nums; }
.rest-empty--icon { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 14px 10px; }
.rest-empty--icon > span:first-child { font-size: 24px; opacity: 0.7; }
.ov-todo-card .rest-todo:not(.rest-todo--zero) { border-color: color-mix(in srgb, var(--rest-orange) 42%, var(--rest-line)); background: linear-gradient(145deg, var(--rest-card-soft), var(--rest-orange-soft)); }
/* 餐厅生涯 8 项可视化统计卡片 */
.career-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (min-width: 1024px) {
  .career-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
.career-stat {
  --stat-accent: #d97932;
  --stat-tint: rgba(217, 121, 50, 0.12);
  display: flex; align-items: center; gap: 11px; min-width: 0; padding: 12px 13px;
  border: 1px solid var(--rest-line); border-radius: 15px;
  background: linear-gradient(145deg, var(--rest-card), var(--rest-soft));
  box-shadow: 0 3px 10px rgba(105, 68, 32, 0.05);
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.career-stat:hover { transform: translateY(-1px); border-color: color-mix(in srgb, var(--stat-accent) 42%, var(--rest-line)); }
.career-stat--amber { --stat-accent: #d97932; --stat-tint: rgba(241, 160, 77, 0.18); }
.career-stat--sky { --stat-accent: #3b82f6; --stat-tint: rgba(59, 130, 246, 0.15); }
.career-stat--orange { --stat-accent: #ea580c; --stat-tint: rgba(234, 88, 12, 0.15); }
.career-stat--emerald { --stat-accent: #2f8f5b; --stat-tint: rgba(47, 143, 91, 0.16); }
.career-stat--gold { --stat-accent: #ca8a04; --stat-tint: rgba(234, 179, 8, 0.18); }
.career-stat--teal { --stat-accent: #0d9488; --stat-tint: rgba(13, 148, 136, 0.15); }
.career-stat--violet { --stat-accent: #7c3aed; --stat-tint: rgba(124, 58, 237, 0.15); }
.career-stat--rose { --stat-accent: #e11d48; --stat-tint: rgba(225, 29, 72, 0.14); }
.career-stat__icon {
  display: grid; width: 42px; height: 42px; flex: 0 0 42px; place-items: center;
  border-radius: 13px; background: var(--stat-tint); color: var(--stat-accent); font-size: 21px;
}
.career-stat__icon img { width: 28px; height: 28px; object-fit: contain; }
.career-stat__body { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 2px; }
.career-stat__head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.career-stat__label { color: var(--rest-muted); font-size: 12px; line-height: 1.3; white-space: nowrap; }
.career-stat__value {
  overflow: hidden; color: var(--rest-ink); font-size: 17px; font-weight: 750; line-height: 1.25;
  font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap;
}
.career-stat__value small { font-size: 12px; font-weight: 600; color: var(--rest-muted); }
.career-stat__sub { overflow: hidden; color: var(--rest-muted); font-size: 11px; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
.career-rename-btn {
  display: inline-flex; align-items: center; gap: 3px; flex: none; padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--rest-orange) 45%, transparent); border-radius: 999px;
  background: var(--rest-orange-soft); color: var(--rest-accent-ink); font-size: 11px; font-weight: 600;
  cursor: pointer; transition: filter 0.15s ease;
}
.career-rename-btn:hover { filter: brightness(0.96); }
.rename-input, .rst-select, .trust-option {
  height: 34px; padding: 0 10px; border: 1px solid var(--rest-line-strong); border-radius: 10px;
  background: var(--rest-input); color: var(--rest-ink); font-size: 13px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.skin-selection-tip {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 10px 12px; border: 1px dashed var(--rest-line-accent); border-radius: 14px; background: var(--rest-soft);
}
.self-job { display: flex; flex-direction: column; gap: 10px; }
.self-job__head { display: flex; align-items: center; gap: 10px; }
.employee-avatar--img { object-fit: cover; }
/* 热销菜品：小图 + 名称 + 售出数的紧凑卡片，按容器宽度自动多列。 */
.career-dish-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.career-dish {
  display: grid; grid-template-columns: 40px minmax(0, 1fr); grid-template-rows: auto auto; align-items: center;
  column-gap: 8px; padding: 6px 8px; border: 1px solid var(--rest-line); border-radius: 10px; background: var(--rest-card);
}
.career-dish img { width: 40px; height: 40px; grid-row: 1 / 3; object-fit: contain; }
.career-dish__name { overflow: hidden; font-size: 13px; white-space: nowrap; text-overflow: ellipsis; }
.career-dish b { font-size: 12px; color: var(--rest-orange); }
.reward-chip { display: inline-flex; align-items: center; gap: 3px; padding: 2px 7px; border-radius: 999px; background: var(--rest-input); color: var(--rest-muted); font-size: 12px; }
.reward-chip img { width: 18px; height: 18px; object-fit: contain; }

.create-card { max-width: 640px; gap: 14px; }
.create-card__title { margin: 0; font-size: 22px; }
.create-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.create-form label, .placement-form label { display: flex; flex-direction: column; gap: 5px; font-size: 13px; color: var(--rest-muted); }
.create-form input, .create-form select, .placement-form input, .slot-card input, .slot-card select, .candidate-card select {
  height: 34px; padding: 0 10px; border: 1px solid var(--rest-line-strong); border-radius: 10px;
  background: var(--rest-input); color: var(--rest-ink); font-size: 13px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.restaurant-page :is(input, select):focus {
  outline: none;
  border-color: var(--theme-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--theme-primary) 24%, transparent);
}
.restaurant-page select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 30px;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%238590a2' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  background-size: 12px 12px;
}
.info-list { display: flex; flex-direction: column; gap: 8px; }
.info-list > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
.info-list span { color: var(--rest-muted); }
.info-list--compact { gap: 5px; }
.decor-number { font-size: 34px; font-weight: 750; color: var(--rest-accent-ink); line-height: 1.1; }
.warehouse-bar { height: 6px; }
.warehouse-grid, .layout-grid, .build-grid, .recipe-grid, .slot-grid, .candidate-grid, .friend-grid, .study-candidate-grid { display: grid; gap: 10px; }
.warehouse-grid { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); }
.warehouse-item { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 6px; border-radius: 14px; background: var(--rest-soft); text-align: center; }
.warehouse-item img { width: 42px; height: 42px; object-fit: contain; }
.warehouse-item__fallback { width: 46px; height: 46px; flex: 0 0 46px; display: grid; place-items: center; border-radius: 12px; background: var(--rest-input); border: 1px solid var(--rest-line); font-size: 24px; }
.warehouse-item b { font-size: 12px; font-weight: 600; }
.warehouse-item span { color: var(--rest-muted); font-size: 12px; }
.warehouse-grid--detail { grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
.warehouse-item--detail {
  align-items: stretch; gap: 8px; padding: 12px; border: 1px solid var(--rest-line-strong);
  background: var(--rest-card-soft); text-align: left;
}
.warehouse-item--detail .warehouse-item__top { display: flex; align-items: center; gap: 10px; }
.warehouse-item--detail .warehouse-item__top img { width: 46px; height: 46px; flex: 0 0 46px; border-radius: 12px; background: var(--rest-input); padding: 3px; object-fit: contain; border: 1px solid var(--rest-line); }
.warehouse-item--detail .warehouse-item__info { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 3px; }
.warehouse-item--detail .warehouse-item__info b { font-size: 14px; font-weight: 700; color: var(--rest-ink); }
.warehouse-item--detail .warehouse-item__count { font-size: 12px; font-weight: 600; color: var(--rest-accent-ink); font-variant-numeric: tabular-nums; }
.warehouse-item--detail .warehouse-item__desc, .warehouse-item--detail .warehouse-item__effect { margin: 0; font-size: 12px; line-height: 1.45; color: var(--rest-muted); }
.warehouse-item--detail .warehouse-item__actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; padding-top: 6px; border-top: 1px dashed var(--rest-line); }

.layout-grid { grid-template-columns: repeat(auto-fill, minmax(74px, 1fr)); }
.layout-item { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 4px; border-radius: 12px; background: var(--rest-soft); font-size: 11px; color: var(--rest-muted); }
.layout-item img { width: 42px; height: 42px; object-fit: contain; }
.layout-item__fallback { width: 42px; height: 42px; display: grid; place-items: center; font-size: 22px; }

.filter-bar, .cuisine-bar { display: flex; gap: 7px; flex-wrap: wrap; }
.filter-chip, .cuisine-chip, .kind-btn {
  display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border: 1px solid var(--rest-line-strong);
  border-radius: 999px; background: var(--rest-input); color: var(--rest-ink); font-size: 13px; font-weight: 500; cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.filter-chip:hover, .cuisine-chip:hover, .kind-btn:hover { border-color: var(--rest-line-accent); background: var(--rest-soft); }
.filter-chip small { color: var(--rest-muted); font-size: 11px; }
.filter-chip--active, .cuisine-chip--active, .kind-btn--active { border-color: var(--theme-primary); background: var(--rest-orange-soft); color: var(--rest-accent-ink); font-weight: 600; }
.kind-switch { display: flex; gap: 6px; }
.decor-mode-switch { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 0; }
.decor-mode-switch .kind-btn { justify-content: center; padding: 6px 10px; border-radius: 10px; font-size: 13px; font-weight: 600; }
.decor-mode-switch .kind-btn small { font-size: 11px; opacity: 0.75; }
.kind-btn img { width: 18px; height: 18px; object-fit: contain; }

.decor-workspace { display: flex; flex-direction: column; gap: 14px; }
.decor-workspace__canvas { min-width: 0; }
.decor-workspace__panel { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.decor-catalog-tools { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.decor-search-wrap { position: relative; flex: 1 1 160px; min-width: 0; }
.decor-search-input {
  width: 100%; height: 30px; padding: 0 26px 0 10px;
  border: 1px solid var(--rest-line-strong); border-radius: 9px;
  background: var(--rest-input); color: var(--rest-ink); font-size: 12px;
  outline: none; transition: border-color 150ms ease, box-shadow 150ms ease;
}
.decor-search-input:focus { border-color: var(--theme-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-primary) 18%, transparent); }
.decor-search-clear {
  position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
  width: 18px; height: 18px; border: 0; border-radius: 999px;
  background: var(--rest-track); color: var(--rest-muted); font-size: 12px; line-height: 1;
  cursor: pointer; display: grid; place-items: center;
}
.decor-quick-filters { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.decor-quick-pill {
  border: 1px solid var(--rest-line-strong); border-radius: 999px;
  padding: 3px 8px; background: var(--rest-card-soft); color: var(--rest-muted);
  font-size: 11.5px; font-weight: 500; cursor: pointer; transition: all 150ms ease;
}
.decor-quick-pill:hover { border-color: var(--rest-line-accent); background: var(--rest-soft); color: var(--rest-ink); }
.decor-quick-pill--active {
  border-color: var(--theme-primary); background: var(--rest-orange-soft); color: var(--rest-accent-ink); font-weight: 600;
}
.decor-filter-bar { gap: 5px; }
.decor-filter-bar .filter-chip { padding: 4px 8px; font-size: 11.5px; }
.build-item__diamond {
  position: absolute; top: 4px; left: 4px; margin-left: 0; padding: 1px 5px; border-radius: 999px;
  background: color-mix(in srgb, #3b82f6 18%, var(--rest-card-soft)); color: #2563eb;
  font-size: 10px; font-weight: 700; line-height: 14px;
}
.dark .build-item__diamond { background: rgba(37, 99, 235, 0.35); color: #bfdbfe; }

.build-grid { grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; }
@media (min-width: 1200px) {
  .decor-workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(320px, 380px);
    align-items: start;
    gap: 14px;
  }
  .decor-workspace__canvas {
    position: sticky;
    top: 14px;
  }
  .decor-workspace__panel {
    max-height: calc(100vh - 96px);
    overflow-y: auto;
    padding-right: 4px;
  }
  .decor-workspace__panel .build-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
}
.build-item {
  display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 7px;
  border: 1px solid var(--rest-line-strong); border-radius: 12px; background: var(--rest-card-soft);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.build-item--clickable { cursor: pointer; }
.build-item--clickable:hover { border-color: var(--rest-line-accent); }
.build-item--selected { border-color: var(--theme-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-primary) 20%, transparent); }
.build-item--locked { opacity: 0.55; }
.build-item__main { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 0; }
.build-item__icon {
  position: relative; width: 100%; height: 82px; flex: 0 0 auto;
  display: grid; place-items: center; border-radius: 9px; background: var(--rest-input); overflow: hidden;
}
.build-item__icon img { width: 74px; height: 74px; max-width: 90%; max-height: 90%; object-fit: contain; }
.build-item__theme {
  position: absolute; left: 3px; right: 3px; bottom: 3px; padding: 0 4px; border-radius: 6px;
  background: rgba(179, 93, 31, 0.88); color: #fff; font-size: 9px; font-weight: 700; line-height: 14px; text-align: center;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.build-item__body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; text-align: center; }
.build-item__body b {
  display: block; font-size: 12px; line-height: 1.25;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.build-item__body small { color: var(--rest-muted); font-weight: 400; }
.build-item__score {
  position: absolute; top: 4px; right: 4px;
  display: inline-flex; align-items: center; gap: 2px; padding: 1px 5px; border-radius: 999px;
  background: color-mix(in srgb, #f5a623 22%, var(--rest-card-soft)); color: #b45309;
  font-size: 10px; font-weight: 700; line-height: 14px; white-space: nowrap; font-variant-numeric: tabular-nums;
}
.build-item__status {
  font-size: 11px; font-weight: 600; line-height: 1.25; color: var(--rest-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.build-item__status--locked { color: var(--rest-muted); }
.build-item__action {
  width: 100%; height: 26px; min-height: 26px; padding: 0 8px;
  font-size: 11.5px; border-radius: 8px; justify-content: center;
}
.placement-panel { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; padding: 14px; border-radius: 16px; background: var(--rest-soft); border: 1px dashed var(--rest-line-accent); }
.placement-panel__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.placement-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
.preview-box { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-radius: 12px; background: var(--rest-input); font-size: 13px; }
.link-btn { border: 0; background: transparent; color: var(--rest-accent-ink); font-size: 13px; cursor: pointer; padding: 0; }
.link-btn:hover { text-decoration: underline; }

.slot-groups { display: flex; flex-direction: column; gap: 18px; }
.slot-group { display: flex; flex-direction: column; gap: 10px; }
.slot-group + .slot-group { padding-top: 16px; border-top: 1px dashed var(--rest-line-strong); }
.slot-group__head { display: flex; align-items: baseline; gap: 8px; }
.slot-group__head h4 { margin: 0; color: var(--rest-ink); font-size: 14px; font-weight: 700; }
.slot-group__head span { color: var(--rest-muted); font-size: 12px; }
.slot-grid { grid-template-columns: repeat(auto-fill, minmax(268px, 1fr)); }
.slot-card {
  display: flex; flex-direction: column; gap: 10px; padding: 14px;
  border: 1px solid var(--rest-line-strong); border-radius: 14px;
  background: var(--rest-card-soft);
  box-shadow: inset 0 1px 0 var(--glass-highlight);
  transition: border-color 150ms ease, box-shadow 150ms ease;
}
.slot-card:hover { border-color: var(--rest-line-accent); }
.slot-card__head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.slot-card__dish { display: flex; align-items: center; gap: 10px; min-width: 0; }
.slot-card__dish b { display: block; font-size: 14px; line-height: 1.3; }
.slot-card__bar { height: 7px; }
.slot-card__restock, .slot-card__replace { flex-wrap: nowrap; }
.slot-card input { flex: 1 1 110px; min-width: 0; height: 34px; font-size: 13px; font-variant-numeric: tabular-nums; }
.slot-card select { flex: 1 1 140px; min-width: 0; height: 34px; font-size: 13px; }

.recipe-grid { grid-template-columns: repeat(auto-fill, minmax(236px, 1fr)); max-height: 640px; overflow: auto; padding-right: 4px; }
.recipe-card {
  display: flex; flex-direction: column; gap: 9px; padding: 12px;
  border: 1px solid var(--rest-line-strong); border-radius: 15px;
  background: linear-gradient(180deg, var(--rest-card), var(--rest-soft));
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
  transition: border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease;
}
.recipe-card:hover:not(.recipe-card--locked) { border-color: var(--rest-line-accent); }
.recipe-card--locked { opacity: 0.72; background: var(--rest-card-muted); }
.recipe-card__top { display: flex; align-items: flex-start; gap: 10px; }
.recipe-card__thumb { position: relative; display: grid; width: 58px; height: 58px; flex: 0 0 58px; place-items: center; overflow: hidden; border: 1px solid var(--rest-line-strong); border-radius: 14px; background: var(--rest-input); }
.recipe-card__img { width: 52px; height: 52px; flex: 0 0 auto; object-fit: contain; }
.recipe-card--locked .recipe-card__img { filter: grayscale(0.35); }
.recipe-card__lock { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(74, 46, 20, 0.36); color: #fff; font-size: 22px; }
.recipe-card__info { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 3px; }
.recipe-card__name-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.recipe-card__name-row b { overflow: hidden; color: var(--rest-ink); font-size: 14px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }
.recipe-level-chip { flex: none; padding: 1px 7px; border-radius: 999px; background: var(--rest-orange-soft); color: var(--rest-accent-ink); font-size: 11px; font-weight: 600; }
.recipe-card__sub { overflow: hidden; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.recipe-card__benefits { display: flex; gap: 10px; color: var(--rest-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.recipe-card__benefits b { color: var(--rest-ink); font-weight: 600; }
.recipe-card__foot { display: flex; align-items: center; gap: 7px; min-height: 32px; padding-top: 8px; border-top: 1px dashed var(--rest-line-strong); }
.recipe-card__slot-hint { min-width: 0; margin-right: auto; overflow: hidden; color: var(--rest-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.recipe-state-pill { display: inline-flex; align-items: center; gap: 4px; margin-right: auto; padding: 5px 11px; border-radius: 999px; font-size: 12px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
.recipe-state-pill--locked { background: var(--rest-track); color: var(--rest-muted); }
.recipe-state-pill--full { background: var(--rest-track); color: var(--rest-muted); }
.recipe-state-pill--warn { background: var(--rest-warn-bg); color: var(--rest-danger-ink); }
.recipe-action-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 64px; height: 30px; padding: 0 14px; border: 0; border-radius: 999px; color: #fff; font-size: 12px; font-weight: 700; white-space: nowrap; cursor: pointer; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.16); transition: filter 0.15s ease, transform 0.15s ease; }
.recipe-action-btn:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
.recipe-action-btn:disabled { opacity: 0.6; cursor: default; }
.recipe-action-btn--restock, .recipe-action-btn--place { background: var(--theme-gradient); color: var(--on-primary); }
.recipe-action-btn--replace { background: linear-gradient(180deg, #16a34a, #15803d); color: #fff; }
.recipe-proficiency { display: flex; min-width: 0; flex: 1; align-items: center; gap: 8px; }
.recipe-proficiency__bar { height: 10px; flex: 1; overflow: hidden; border-radius: 999px; background: var(--rest-track); }
.recipe-proficiency__bar > span { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--success), var(--theme-secondary)); transition: width 0.3s ease; }
.recipe-proficiency__text { flex: none; color: var(--rest-green-text); font-size: 11px; font-weight: 700; white-space: nowrap; }
.recipe-card__detail-link { flex: none; padding: 3px 7px; border: 0; border-radius: 6px; background: transparent; color: var(--rest-muted); font-size: 12px; font-weight: 500; cursor: pointer; transition: color 140ms ease, background-color 140ms ease; }
.recipe-card__detail-link:hover { color: var(--rest-ink); background: var(--rest-soft); }

.rest-card--staff { background-image: linear-gradient(135deg, color-mix(in srgb, var(--surface-1) 95%, transparent), color-mix(in srgb, var(--theme-primary) 7%, var(--surface-2))), url('/restaurant-assets/ui/bg-staff.png'); background-size: cover; background-position: center; }
.staff-summary-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.employee-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--rest-line); }
.employee-row:first-of-type { border-top: 0; }
.employee-role-select { height: 28px; padding: 0 26px 0 8px; border: 1px solid var(--rest-line-strong); border-radius: 8px; background: var(--rest-input); color: var(--rest-ink); font-size: 12px; font-weight: 600; }
.employee-avatar { width: 38px; height: 38px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; background: var(--theme-gradient); color: var(--on-primary); font-weight: 700; }
.employee-avatar--candidate { background: linear-gradient(145deg, #4ade80, #16a34a); }
.employee-row__body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.employee-row__head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.employee-row__buffs, .candidate-card__buffs { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 2px; }
.employee-row__actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.buff-grade--1 { background: rgba(16, 185, 129, 0.14); color: #047857; }
.buff-grade--2 { background: rgba(59, 130, 246, 0.15); color: #1d4ed8; }
.buff-grade--3 { background: rgba(245, 158, 11, 0.18); color: #b45309; font-weight: 600; }
.staff-status--active, .cand-eval--new { background: rgba(16, 185, 129, 0.14); color: #047857; }
.cand-eval--upgrade { background: rgba(59, 130, 246, 0.15); color: #1d4ed8; font-weight: 600; }
.staff-status--dup, .cand-eval--dup { background: rgba(245, 158, 11, 0.15); color: #b45309; }
.staff-status--none, .cand-eval--none { background: var(--rest-track); color: var(--rest-muted); }
.friend-staff-pill { display: inline-flex; align-items: center; border-radius: 9999px; padding: 2px 8px; font-size: 11px; font-weight: 500; line-height: 1.4; }
.friend-staff-pill--hireable { background: rgba(16, 185, 129, 0.14); color: #047857; }
.friend-staff-pill--mine { background: rgba(14, 165, 233, 0.14); color: #0369a1; }
.friend-staff-pill--working { background: rgba(245, 158, 11, 0.16); color: #b45309; }
.friend-staff-pill--resting { background: var(--surface-inset); color: var(--text-3); }
.friend-hire-bar { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; padding: 8px 10px; border: 1px solid var(--surface-border); border-radius: 10px; background: var(--surface-inset); }
.candidate-grid { grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); }
.candidate-card { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--rest-line-strong); border-radius: 14px; background: var(--rest-card-soft); }
.candidate-card__info { display: flex; gap: 10px; align-items: flex-start; }
.candidate-card__head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.friend-hero { flex-direction: row; align-items: center; justify-content: space-between; background-image: linear-gradient(100deg, color-mix(in srgb, var(--surface-1) 92%, transparent), color-mix(in srgb, var(--theme-primary) 10%, var(--surface-2))), url('/restaurant-assets/ui/bg-friend.png'); background-size: cover; }
.friend-hero__icon { width: 38px; height: 38px; object-fit: contain; }
.visit-card { border-color: var(--rest-line-accent); background: var(--rest-card-soft); }
.visit-inline { display: flex; flex-direction: column; gap: 12px; background: var(--surface-1); }
.self-scene-card {
  padding: 14px;
}
.self-scene-layout {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}
.self-scene-layout__scene {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  width: 100%;
}
.self-scene-stage-wrap {
  width: 100%;
  border-radius: 16px;
}
.self-scene-stage-wrap :deep(.rst-scene-stage) {
  width: 100%;
  height: auto;
  min-height: 0;
  aspect-ratio: 1000 / 700;
  border-radius: 16px;
  border: 1px solid rgba(111, 138, 99, 0.28);
}
.self-scene-layout__panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  height: auto;
  min-height: 0;
  overflow: visible;
  box-sizing: border-box;
  padding: 10px 11px;
  border-radius: 16px;
  background: var(--surface-1);
  border: 1px solid var(--rest-line-strong);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
}
@media (min-width: 1200px) {
  .self-scene-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(380px, 35%, 470px);
    align-items: stretch;
    gap: 14px;
  }
  .self-scene-layout__panel {
    height: 100%;
    min-height: 430px;
    align-self: stretch;
    overflow: hidden;
  }
  .self-scene-layout__panel > .self-career-block {
    flex: 4 1 auto;
    min-height: 0;
  }
  .self-scene-layout__panel > .career-tuition-card {
    flex: 0 0 auto;
  }
  .self-scene-layout__panel > .self-dish-panel {
    flex: 3 1 auto;
    min-height: 0;
  }
  .self-scene-layout__panel .career-grid {
    flex: 1 1 0;
    min-height: 0;
    grid-template-rows: repeat(4, minmax(0, 1fr));
  }
  .self-scene-layout__panel .self-dish-grid {
    flex: 1 1 0;
    min-height: 0;
    grid-template-rows: repeat(3, minmax(0, 1fr));
  }
  .self-scene-layout__panel .career-stat,
  .self-scene-layout__panel .self-dish-slot {
    height: 100%;
    box-sizing: border-box;
    align-items: center;
  }
}
.self-scene-extras {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  margin-top: 12px;
  align-items: stretch;
}
.self-scene-extra-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  border-radius: 14px;
  background: var(--rest-card-soft);
  border: 1px solid var(--rest-line);
  min-width: 0;
}
.self-scene-extra-card--hot,
.self-scene-extra-span-full {
  grid-column: 1 / -1;
}
.self-scene-extras .career-dish-grid {
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}
.self-scene-extras .career-dish {
  padding: 7px 10px;
  gap: 2px 8px;
}
.self-scene-extras .career-dish img {
  width: 32px;
  height: 32px;
}
.self-scene-extras .career-dish__name {
  font-size: 12.5px;
}
.self-scene-extras .career-learners-card {
  padding: 14px 16px;
  border-radius: 14px;
  min-width: 0;
}
.self-scene-extras .career-learners-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 8px;
}
@media (max-width: 900px) {
  .self-scene-extras {
    grid-template-columns: 1fr;
  }
  .self-scene-extras .career-learners-list {
    grid-template-columns: 1fr;
  }
}
.self-career-block {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
.self-career-block__head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.self-career-block__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.self-career-block__title-icon {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  border-radius: 7px;
  display: inline-grid;
  place-items: center;
  font-size: 13px;
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
}
.self-career-block__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--rest-ink);
}
.self-scene-layout__panel .career-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.self-scene-layout__panel .career-stat {
  gap: 6px;
  padding: clamp(4px, 0.65vh, 9px) 7px;
  border-radius: 11px;
  min-width: 0;
}
.self-scene-layout__panel .career-stat__body {
  min-width: 0;
}
.self-scene-layout__panel .career-stat__icon {
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  border-radius: 7px;
  font-size: 13px;
}
.self-scene-layout__panel .career-stat__icon img {
  width: 17px;
  height: 17px;
}
.self-scene-layout__panel .career-stat__label {
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.self-scene-layout__panel .career-stat__value {
  font-size: 12.5px;
  line-height: 1.25;
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  word-break: break-word;
  font-variant-numeric: tabular-nums;
}
.self-scene-layout__panel .career-stat__value small {
  font-size: 11px;
}
.self-scene-layout__panel .career-stat__sub {
  font-size: 10.5px;
  line-height: 1.25;
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: anywhere;
}
.self-scene-layout__panel .career-rename-btn {
  padding: 1px 5px;
  font-size: 10.5px;
  flex: 0 0 auto;
}
.self-scene-layout__panel .career-tuition-card {
  flex: 0 0 auto;
  padding: 9px 11px;
  border-radius: 12px;
  gap: 6px;
}
.self-scene-layout__panel .career-tuition-card__head {
  gap: 8px;
}
.self-scene-layout__panel .career-tuition-card__heading {
  gap: 7px;
}
.self-scene-layout__panel .career-tuition-card__icon {
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  border-radius: 8px;
  font-size: 13px;
}
.self-scene-layout__panel .career-tuition-card__title {
  font-size: 12px;
}
.self-scene-layout__panel .career-tuition-card__sub {
  font-size: 10.5px;
}
.self-scene-layout__panel .career-tuition-card__pct {
  padding: 2px 7px;
  font-size: 10.5px;
}
.self-scene-layout__panel .career-tuition-card__val {
  gap: 2px 5px;
}
.self-scene-layout__panel .career-tuition-card__earned {
  font-size: 17px;
}
.self-scene-layout__panel .career-tuition-card__cap {
  font-size: 11px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.self-scene-layout__panel .career-tuition-card__track {
  height: 7px;
}
.self-scene-layout__panel .career-tuition-card__hint {
  font-size: 10.5px;
}
.self-scene-layout__panel .self-dish-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 9px;
  border-radius: 12px;
}
.self-scene-layout__panel .self-dish-panel__title {
  font-size: 12.5px;
}
.self-scene-layout__panel .self-dish-panel__title-icon {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  font-size: 13px;
}
.self-scene-layout__panel .self-dish-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.self-scene-layout__panel .self-dish-slot {
  gap: 7px;
  padding: clamp(4px, 0.7vh, 10px) 8px;
  border-radius: 10px;
}
.self-scene-layout__panel .self-dish-slot__icon {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 8px;
}
.self-scene-layout__panel .self-dish-slot__name {
  font-size: 12px;
}
.self-scene-layout__panel .self-dish-slot__meta,
.self-scene-layout__panel .self-dish-slot__empty-hint {
  font-size: 10.5px;
  white-space: nowrap;
}
.self-sub-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.self-sub-title__icon {
  font-size: 13px;
  color: var(--theme-primary);
}

.career-tuition-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 15px;
  border-radius: 14px;
  background: linear-gradient(145deg, color-mix(in srgb, #6366f1 7%, var(--surface-1)) 0%, var(--rest-card-soft) 100%);
  border: 1px solid color-mix(in srgb, #6366f1 22%, var(--rest-line));
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
}
.career-tuition-card--done {
  background: linear-gradient(145deg, color-mix(in srgb, #10b981 9%, var(--surface-1)) 0%, var(--rest-card-soft) 100%);
  border-color: color-mix(in srgb, #10b981 30%, var(--rest-line));
}
.career-tuition-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.career-tuition-card__heading {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.career-tuition-card__title-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.career-tuition-card__title {
  font-size: 13px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--rest-ink);
}
.career-tuition-card__sub {
  font-size: 11px;
  line-height: 1.2;
  color: var(--rest-muted);
}
.career-tuition-card__icon {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 10px;
  display: inline-grid;
  place-items: center;
  font-size: 16px;
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.18), rgba(6, 182, 212, 0.16));
  color: #4f46e5;
  box-shadow: inset 0 0 0 1px rgba(99, 102, 241, 0.16);
}
.career-tuition-card--done .career-tuition-card__icon {
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(20, 184, 166, 0.16));
  color: #059669;
  box-shadow: inset 0 0 0 1px rgba(16, 185, 129, 0.22);
}
.career-tuition-card__pct {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  color: #4f46e5;
  background: rgba(99, 102, 241, 0.12);
  border: 1px solid rgba(99, 102, 241, 0.2);
}
.career-tuition-card--done .career-tuition-card__pct {
  color: #047857;
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.26);
}
.career-tuition-card__val {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
}
.career-tuition-card__earned {
  font-size: 24px;
  font-weight: 800;
  line-height: 1.1;
  letter-spacing: -0.02em;
  color: var(--rest-ink);
}
.career-tuition-card__cap {
  font-size: 12px;
  font-weight: 500;
  color: var(--rest-muted);
}
.career-tuition-card__bar {
  display: flex;
  align-items: center;
}
.career-tuition-card__track {
  width: 100%;
  height: 9px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, #6366f1 12%, var(--surface-inset));
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.08);
}
.career-tuition-card__fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6366f1 0%, #06b6d4 100%);
  transition: width 260ms ease;
}
.career-tuition-card--done .career-tuition-card__fill {
  background: linear-gradient(90deg, #10b981 0%, #14b8a6 100%);
}
.career-tuition-card__hint {
  font-size: 11.5px;
  color: var(--rest-muted);
  line-height: 1.35;
}
:global(.dark) .career-tuition-card__icon {
  color: #a5b4fc;
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.28), rgba(6, 182, 212, 0.2));
}
:global(.dark) .career-tuition-card--done .career-tuition-card__icon {
  color: #6ee7b7;
}
:global(.dark) .career-tuition-card__pct {
  color: #c7d2fe;
  background: rgba(99, 102, 241, 0.22);
  border-color: rgba(129, 140, 248, 0.34);
}
:global(.dark) .career-tuition-card--done .career-tuition-card__pct {
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.22);
  border-color: rgba(52, 211, 153, 0.34);
}
.career-learners-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 15px;
  border-radius: 14px;
  background: linear-gradient(145deg, color-mix(in srgb, #10b981 5%, var(--surface-1)) 0%, var(--rest-card-soft) 100%);
  border: 1px solid color-mix(in srgb, #10b981 18%, var(--rest-line));
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
}
.career-learners-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.career-learners-card__title {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-size: 13px;
  font-weight: 700;
  color: var(--rest-ink);
}
.career-learners-card__icon {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 10px;
  display: inline-grid;
  place-items: center;
  font-size: 16px;
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.18), rgba(20, 184, 166, 0.16));
  color: #059669;
  box-shadow: inset 0 0 0 1px rgba(16, 185, 129, 0.18);
}
.career-learners-card__count {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--rest-muted);
  background: var(--surface-inset);
  border: 1px solid var(--rest-line);
}
.career-learners-card__count--active {
  color: #047857;
  background: rgba(16, 185, 129, 0.13);
  border-color: rgba(16, 185, 129, 0.24);
}
:global(.dark) .career-learners-card__icon {
  color: #6ee7b7;
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.26), rgba(20, 184, 166, 0.2));
}
:global(.dark) .career-learners-card__count--active {
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.2);
  border-color: rgba(52, 211, 153, 0.3);
}
.career-learners-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.career-learner-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 11px;
  background: var(--surface-1);
  border: 1px solid color-mix(in srgb, var(--surface-border) 82%, transparent);
  transition: border-color 140ms ease, background-color 140ms ease;
  min-width: 0;
}
.career-learner-row:nth-child(even) {
  background: color-mix(in srgb, var(--surface-inset) 48%, var(--surface-1));
}
.career-learner-row:hover {
  border-color: color-mix(in srgb, #10b981 30%, var(--surface-border));
}
.career-learner-row__avatar {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  border-radius: 999px;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--surface-inset);
  border: 1.5px solid color-mix(in srgb, #10b981 26%, var(--rest-line));
}
.career-learner-row__avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.career-learner-row__avatar-fallback {
  font-size: 17px;
  color: var(--rest-muted);
}
.career-learner-row__info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.career-learner-row__name {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--rest-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.career-learner-row__dish {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: var(--rest-muted);
  background: var(--surface-inset);
  border: 1px solid color-mix(in srgb, var(--surface-border) 72%, transparent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.career-learner-row__fee {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.24);
  color: #b45309;
  font-size: 11.5px;
  font-weight: 600;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.career-learner-row__fee--alt {
  background: rgba(99, 102, 241, 0.12);
  border-color: rgba(99, 102, 241, 0.22);
  color: #4338ca;
}
:global(.dark) .career-learner-row__fee {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.3);
}
:global(.dark) .career-learner-row__fee--alt {
  color: #a5b4fc;
  background: rgba(99, 102, 241, 0.22);
  border-color: rgba(129, 140, 248, 0.32);
}
.career-learners-empty {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12px;
  color: var(--rest-muted);
  text-align: center;
  padding: 16px 12px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--surface-inset) 55%, var(--surface-1));
  border: 1px dashed color-mix(in srgb, var(--surface-border) 90%, transparent);
}
.career-learners-empty__icon {
  font-size: 20px;
  opacity: 0.6;
}
.self-stat-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 16px;
  background: linear-gradient(135deg, var(--surface-1) 0%, var(--rest-card-soft) 100%);
  border: 1px solid var(--rest-line-strong);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.03);
  transition: border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
}
.self-stat-card:hover {
  border-color: var(--rest-line-accent);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06);
}
.self-stat-card__icon {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 12px;
  display: grid;
  place-items: center;
  font-size: 20px;
}
.self-stat-card__icon--stock {
  background: rgba(217, 139, 58, 0.14);
  color: #c47a28;
}
.self-stat-card__icon--staff {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}
.self-stat-card__icon--decor {
  background: rgba(99, 102, 241, 0.14);
  color: #4f46e5;
}
.self-stat-card__icon--biz {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}
.self-stat-card__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.self-stat-card__label {
  font-size: 12px;
  color: var(--rest-muted);
  font-weight: 500;
  line-height: 1.3;
}
.self-stat-card__value {
  font-size: 17px;
  font-weight: 700;
  color: var(--rest-ink);
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.self-stat-card__sub {
  font-size: 11px;
  color: var(--rest-muted);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.self-stat-card__pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 1px;
}
.self-stat-pill {
  font-size: 11px;
  line-height: 1.4;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface-inset);
  border: 1px solid color-mix(in srgb, var(--surface-border) 75%, transparent);
  color: var(--rest-muted);
  font-variant-numeric: tabular-nums;
}
.self-dish-panel {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 14px;
  background: var(--rest-card-soft);
  border: 1px solid var(--rest-line);
}
.self-dish-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: 0 0 auto;
}
.self-dish-panel__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--rest-ink);
}
.self-dish-panel__title-icon {
  width: 24px;
  height: 24px;
  border-radius: 8px;
  display: inline-grid;
  place-items: center;
  font-size: 14px;
  background: rgba(217, 139, 58, 0.14);
  color: #c47a28;
}
.self-dish-panel__badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--rest-muted);
  background: var(--surface-inset);
  border: 1px solid color-mix(in srgb, var(--surface-border) 80%, transparent);
}
.self-dish-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.self-dish-slot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  min-width: 0;
  border-radius: 12px;
  background: var(--surface-1);
  border: 1px solid color-mix(in srgb, var(--surface-border) 85%, transparent);
  transition: border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
}
.self-dish-slot:hover {
  border-color: var(--rest-line-accent);
  transform: translateY(-1px);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.05);
}
.self-dish-slot--empty {
  background: var(--surface-inset);
  border-style: dashed;
  opacity: 0.78;
}
.self-dish-slot--soldout {
  border-color: rgba(239, 68, 68, 0.35);
}
.self-dish-slot__icon {
  width: 42px;
  height: 42px;
  flex: 0 0 42px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  overflow: hidden;
  background: var(--surface-inset);
  border: 1px solid color-mix(in srgb, var(--surface-border) 70%, transparent);
}
.self-dish-slot__img {
  width: 38px;
  height: 38px;
  object-fit: contain;
  transform: scale(1.22);
}
.self-dish-slot__placeholder-icon {
  font-size: 16px;
  color: var(--rest-muted);
  opacity: 0.65;
}
.self-dish-slot__body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.self-dish-slot__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}
.self-dish-slot__name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--rest-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.self-dish-slot--empty .self-dish-slot__name {
  font-weight: 600;
  color: var(--rest-muted);
}
.self-dish-slot__kind {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.35;
}
.self-dish-slot__kind--main {
  background: rgba(217, 139, 58, 0.14);
  color: #c47a28;
}
.self-dish-slot__kind--side {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}
.self-dish-slot__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
  color: var(--rest-muted);
}
.self-dish-slot__soldout {
  color: #dc2626;
  font-weight: 700;
}
.self-dish-slot__pct {
  font-size: 10px;
  opacity: 0.85;
}
.self-dish-slot__track {
  margin-top: 1px;
}
.self-dish-slot__fill--soldout {
  background: #ef4444;
}
.self-dish-slot__empty-hint {
  font-size: 11px;
  color: var(--rest-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.visit-inline__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.visit-inline__scene {
  min-width: 0;
  width: 100%;
}
.visit-inline__detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  align-self: stretch;
  height: auto;
  min-height: 100%;
  max-height: none;
  box-sizing: border-box;
  overflow: visible;
  overscroll-behavior: auto;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 16px;
  padding: 12px;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
  color: #374151;
}
.visit-overview-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid #e5e7eb;
  border-radius: 14px;
  background: #ffffff;
}
.visit-overview-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  flex-wrap: wrap;
}
.visit-overview-card__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 160px;
}
.visit-overview-card__name {
  font-size: 15px;
  font-weight: 700;
  color: #1f2937;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.visit-overview-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.visit-overview-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid #e5e7eb;
  background: #f8fafc;
  min-width: 0;
}
.visit-overview-metric__label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: #6b7280;
}
.visit-metric-icon {
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  border-radius: 6px;
  display: inline-grid;
  place-items: center;
  font-size: 11px;
}
.visit-metric-icon--level {
  background: #fef3c7;
  color: #b45309;
}
.visit-metric-icon--decor {
  background: #e0e7ff;
  color: #4338ca;
}
.visit-metric-icon--staff {
  background: #d1fae5;
  color: #047857;
}
.visit-metric-icon--furniture {
  background: #e0f2fe;
  color: #0369a1;
}
.visit-overview-metric__value {
  font-size: 14px;
  font-weight: 700;
  color: #1f2937;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.visit-overview-metric__sub {
  font-size: 11px;
  color: #6b7280;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.visit-section__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.visit-section__title-icon {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  border-radius: 7px;
  display: inline-grid;
  place-items: center;
  font-size: 13px;
}
.visit-section__title-icon--menu {
  background: #ffedd5;
  color: #c2410c;
}
.visit-section__title-icon--study {
  background: #dbeafe;
  color: #1d4ed8;
}
.visit-trash-banner__icon {
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  border-radius: 6px;
  display: inline-grid;
  place-items: center;
  font-size: 12px;
}
.visit-trash-banner__icon--active {
  background: #ffedd5;
  color: #c2410c;
}
.visit-trash-banner__icon--ok {
  background: #d1fae5;
  color: #047857;
}
@media (max-width: 1100px) {
  .visit-inline__layout {
    grid-template-columns: 1fr;
  }
  .visit-inline__detail {
    min-height: 0;
  }
}
@media (max-width: 640px) {
  .visit-overview-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.visit-inline__detail .visit-section {
  background: #ffffff;
  border-color: #e5e7eb;
}
.visit-inline__detail .visit-section__head .rest-subtitle {
  color: #1f2937;
}
.visit-inline__detail .visit-section__badge {
  background: #f1f5f9;
  border-color: #e2e8f0;
  color: #475569;
}
.visit-inline__detail .visit-menu {
  max-height: none;
  overflow-y: visible;
}
.visit-inline__detail .study-candidate-grid {
  max-height: none;
  overflow-y: visible;
}
.visit-inline__detail :is(.visit-menu__item, .study-candidate) {
  background: #f8fafc;
  border-color: #e5e7eb;
}
.visit-inline__detail .study-candidate:hover {
  border-color: #cbd5e1;
  background: #f1f5f9;
}
.visit-inline__detail .visit-menu__name,
.visit-inline__detail .study-candidate__name {
  color: #1f2937;
}
.visit-inline__detail .visit-menu__meta,
.visit-inline__detail .study-candidate__sub,
.visit-inline__detail .rest-empty {
  color: #6b7280;
}
.visit-inline__detail .visit-menu__track {
  background: #e2e8f0;
}
.visit-inline__detail .study-candidate__icon {
  background: #ffffff;
  border-color: #e5e7eb;
}
.visit-inline__detail .study-candidate__tag {
  background: #ffffff;
  border-color: #e2e8f0;
  color: #475569;
}
.visit-inline__detail .rest-tag {
  background: #f1f5f9;
  border-color: #e2e8f0;
  color: #475569;
}
.visit-inline__detail .visit-trash-banner:not(.visit-trash-banner--active) {
  background: #f8fafc;
  border-color: #e5e7eb;
  color: #4b5563;
}
.visit-inline__detail .visit-trash-banner--active {
  background: #fff7ed;
  border-color: #fed7aa;
  color: #9a3412;
}
.visit-inline__bar-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.visit-menu__track {
  margin-top: 3px; height: 4px; width: 100%; overflow: hidden;
  border-radius: 999px; background: color-mix(in srgb, var(--surface-border) 80%, transparent);
}
.visit-menu__fill {
  height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, var(--theme-primary), color-mix(in srgb, var(--theme-primary) 72%, #34d399));
  transition: width 220ms ease;
}
.visit-modal__panel { width: min(760px, 100%); gap: 14px; padding: 20px; }
.visit-modal__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--rest-line); }
.visit-modal__title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }
.visit-modal__title-row h3 { margin: 0; font-size: 18px; font-weight: 700; color: var(--rest-ink); }
.visit-modal__head-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.dish-modal__close {
  display: inline-grid; place-items: center; width: 32px; height: 32px;
  border: 1px solid var(--rest-line-strong); border-radius: 10px;
  background: var(--rest-soft); color: var(--rest-muted); font-size: 16px; cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease;
}
.dish-modal__close:hover { color: var(--rest-ink); border-color: var(--rest-line-accent); background: var(--rest-card-soft); }
.visit-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.visit-stats > div {
  display: flex; flex-direction: column; gap: 4px; padding: 10px 12px;
  border: 1px solid var(--rest-line-strong); border-radius: 12px;
  background: var(--rest-soft); font-size: 12px; color: var(--rest-muted); min-width: 0;
}
.visit-stats b { color: var(--rest-ink); font-size: 14px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.visit-section {
  display: flex; flex-direction: column; gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--surface-border);
  border-radius: 14px;
  background: var(--rest-card-soft);
}
.visit-section__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.visit-section__head .rest-subtitle { margin: 0; font-size: 14px; font-weight: 700; color: var(--rest-ink); }
.visit-section__badge {
  display: inline-flex; align-items: center;
  padding: 2px 8px; border-radius: 999px;
  background: var(--surface-inset); border: 1px solid var(--surface-border);
  font-size: 11px; font-weight: 600; color: var(--text-2);
}
.visit-menu {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap: 8px;
  max-height: 260px; overflow-y: auto; padding-right: 2px;
}
.visit-menu__item {
  display: flex; align-items: center; gap: 9px; padding: 8px 10px;
  border: 1px solid var(--rest-line-strong); border-radius: 12px;
  background: var(--rest-soft); min-width: 0;
}
.visit-menu__body { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.visit-menu__name { font-size: 13px; font-weight: 600; color: var(--rest-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.visit-menu__meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--rest-muted); }
.visit-trash-banner {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; padding: 9px 12px;
  border: 1px solid var(--rest-line-strong); border-radius: 12px;
  background: var(--rest-soft); font-size: 12px; color: var(--rest-muted);
}
.visit-trash-banner--active {
  border-color: color-mix(in srgb, var(--theme-primary) 42%, var(--rest-line-strong));
  background: var(--rest-orange-soft); color: var(--rest-ink);
}
.visit-trash-banner__title { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; }
.study-candidate-grid {
  grid-template-columns: 1fr;
  max-height: 300px;
  overflow-y: auto;
  padding-right: 2px;
}
.study-candidate {
  display: flex; align-items: center; gap: 10px; padding: 10px 12px;
  border-radius: 12px; background: var(--rest-card-soft); border: 1px solid var(--rest-line-strong);
  transition: border-color 140ms ease, background-color 140ms ease;
}
.study-candidate:hover { border-color: var(--rest-line-accent); }
.study-candidate__icon {
  width: 44px; height: 44px; flex: 0 0 44px;
  display: grid; place-items: center;
  border-radius: 10px; background: var(--surface-inset);
  border: 1px solid color-mix(in srgb, var(--surface-border) 75%, transparent);
  padding: 4px;
}
.study-candidate__icon .dish-icon { width: 34px; height: 34px; object-fit: contain; }
.study-candidate__body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.study-candidate__name { font-size: 14px; font-weight: 700; color: var(--rest-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.study-candidate__sub { font-size: 11px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.study-candidate__meta { display: flex; flex-wrap: wrap; gap: 4px 6px; font-size: 11px; color: var(--text-2); margin-top: 2px; }
.study-candidate__tag {
  display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 6px;
  background: var(--surface-inset); border: 1px solid color-mix(in srgb, var(--surface-border) 70%, transparent);
}
.study-candidate__cost { color: var(--rest-accent-ink); font-weight: 600; }
.friend-grid { grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); }
.friend-card { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 12px; border: 1px solid var(--rest-line-strong); border-radius: 14px; background: var(--rest-card-soft); transition: border-color 150ms ease; }
.friend-card:hover { border-color: var(--rest-line-accent); }
.friend-card__avatar { width: 44px; height: 44px; flex: 0 0 auto; border-radius: 50%; object-fit: cover; }
.friend-card__avatar--fallback { display: grid; place-items: center; background: linear-gradient(145deg, #f8c47b, #d97932); color: #fff; font-weight: 700; }
.friend-card__body { flex: 1 1 110px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.friend-card__actions { display: flex; gap: 6px; flex-wrap: wrap; width: 100%; }
.btn-icon { width: 15px; height: 15px; margin-right: 2px; vertical-align: -2px; object-fit: contain; }

.dish-modal { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 18px; background: rgba(15, 23, 42, 0.48); backdrop-filter: blur(4px); }
.dish-modal__panel { width: min(460px, 100%); max-height: 85vh; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; padding: 18px; border: 1px solid var(--rest-line-strong); border-radius: 18px; background: var(--rest-card); box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28); }
.dish-modal__head { display: flex; align-items: center; gap: 10px; }
.dish-modal__head h3 { margin: 0; font-size: 18px; }
.dish-modal__head .link-btn { margin-left: auto; }
@media (max-width: 640px) {
  .visit-stats { grid-template-columns: 1fr; }
  .visit-modal__panel { padding: 14px; }
}
@media (max-width: 720px) {
  .rest-grid--hero { grid-template-columns: 1fr; }
  .recipe-grid { max-height: 520px; }
}
.trial-box { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--rest-line); border-radius: 14px; background: var(--rest-soft); }
.trial-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.rest-todo { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--rest-line, var(--rest-line-strong)); border-radius: 10px; background: var(--rest-soft); }
.rest-todo--zero { opacity: 0.55; }
.rest-todo__head { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.rest-todo__icon { font-size: 15px; }
.rest-todo b { color: var(--rest-ink, var(--rest-ink)); font-size: 16px; }
.rest-actions--todo { margin-top: 10px; }
.mall-balance { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 10px; }
.mall-balance__item { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border: 1px solid var(--rest-line-strong); border-radius: 999px; background: var(--rest-soft); color: var(--rest-muted); font-size: 12px; }
.mall-balance__item img { width: 18px; height: 18px; object-fit: contain; }
.mall-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 12px; }
.mall-card { display: flex; gap: 12px; padding: 12px; border: 1px solid var(--rest-line-strong); border-radius: 14px; background: var(--rest-card-soft); }
.mall-card--disabled { opacity: 0.72; }
.mall-card__icon { position: relative; width: 64px; height: 64px; flex: 0 0 auto; display: grid; place-items: center; overflow: hidden; border-radius: 14px; background: linear-gradient(145deg, var(--rest-icon-a), var(--rest-icon-b)); font-size: 28px; }
.mall-card__icon img { width: 52px; height: 52px; object-fit: contain; }
.mall-card__discount { position: absolute; left: 0; bottom: 0; width: 100%; padding: 1px 0; background: #e06b3c; color: #fff; font-size: 10px; font-style: normal; text-align: center; }
.mall-card__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
.mall-card__name { color: var(--rest-ink); font-size: 15px; }
.mall-rewards { display: flex; flex-wrap: wrap; gap: 5px; }
.mall-rewards .reward-chip img { width: 16px; height: 16px; margin-right: 2px; object-fit: contain; vertical-align: -3px; }
.mall-card__meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--rest-muted); font-size: 12px; }
.mall-card__buy { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; }
.mall-price { display: flex; align-items: center; gap: 4px; color: var(--rest-ink); font-size: 13px; }
.mall-price img { width: 18px; height: 18px; object-fit: contain; }
.mall-price del { color: var(--rest-muted); font-size: 11px; }
.mall-buy-controls { display: flex; align-items: center; gap: 6px; }
.mall-qty { width: 56px; height: 32px; padding: 0 6px; border: 1px solid var(--rest-line-strong); border-radius: 10px; background: var(--rest-input); color: var(--rest-ink); font-size: 13px; text-align: center; }
.ov-tile__img { width: 18px; height: 18px; flex: none; object-fit: contain; }
.ov-tile__emoji { display: inline-flex; width: 18px; height: 18px; flex: none; align-items: center; justify-content: center; font-size: 15px; line-height: 1; }
.activity-card { gap: 10px; }
.activity-progress { height: 9px; overflow: hidden; border-radius: 999px; background: var(--rest-track); }
.activity-progress > div { height: 100%; border-radius: inherit; background: var(--theme-gradient); transition: width 0.3s ease; }
.opening-tiers { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.opening-tier { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 10px; border: 1px solid var(--rest-line-strong); border-radius: 12px; background: var(--rest-soft); }
.opening-tier--ready { border-color: var(--theme-primary); box-shadow: 0 4px 12px color-mix(in srgb, var(--theme-primary) 14%, transparent); }
.opening-tier--claimed { opacity: 0.68; }
.opening-tier__icon { font-size: 18px; }
.opening-day-list { display: flex; flex-direction: column; gap: 8px; }
.opening-day { border: 1px solid var(--rest-line-strong); border-radius: 14px; background: var(--rest-card-soft); overflow: hidden; }
.opening-day--complete { opacity: 0.86; }
.opening-day__head { width: 100%; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 12px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.opening-day__head:hover { background: var(--rest-soft); }
.opening-day__head:focus-visible { outline: 2px solid var(--theme-primary); outline-offset: -2px; }
.opening-day__arrow { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; flex: 0 0 auto; font-size: 14px; color: var(--rest-muted); transition: transform 0.18s ease; }
.opening-day__arrow.is-open { transform: rotate(90deg); }
.opening-day__meta { margin-right: auto; font-size: 12px; color: var(--rest-muted); }
.opening-day__tasks { padding: 0 10px 10px; }
.bp-tier-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
.bp-tier { display: flex; flex-direction: column; gap: 7px; padding: 10px; border: 1px solid var(--rest-line-strong); border-radius: 12px; background: var(--rest-card-soft); }
.bp-tier--ready { border-color: var(--theme-primary); box-shadow: 0 4px 12px color-mix(in srgb, var(--theme-primary) 14%, transparent); }
.bp-tier--claimed { opacity: 0.72; }
.bp-tier__head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.bp-tier__row { display: flex; align-items: flex-start; gap: 6px; }
.bp-tier__label { flex: 0 0 auto; padding: 2px 6px; border-radius: 6px; background: var(--rest-ok-bg); color: var(--rest-green); font-size: 11px; }
.bp-tier__label--paid { background: var(--rest-orange-soft); color: var(--rest-accent-ink); }
.slot-card--locked { opacity: 0.78; background: var(--rest-card-soft); }
.recipe-card__unlock--locked { color: var(--rest-accent-ink); font-weight: 600; }

/* 工作：后厨排班台 */
.work-workbench { gap: 12px; }
.work-workbench__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.work-workbench__title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.work-capacity-pill {
  display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px;
  border: 1px solid var(--rest-line-accent); background: var(--rest-orange-soft); color: var(--rest-accent-ink);
  font-size: 12px; font-weight: 600; line-height: 1.4;
}
.work-capacity-pill--full {
  border-color: color-mix(in srgb, var(--rest-danger) 42%, var(--rest-line-strong));
  background: var(--rest-warn-bg); color: var(--rest-danger-ink);
}
.work-quota-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 10px 12px; border: 1px solid var(--rest-line); border-radius: var(--r-lg, 12px); background: var(--rest-card-soft);
}
.work-quota-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.work-strip-label { color: var(--rest-muted); font-size: 12px; font-weight: 600; white-space: nowrap; }
.work-quota-chip {
  display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 8px;
  border: 1px solid var(--rest-line-strong); background: var(--rest-card); color: var(--rest-ink); font-size: 12px;
}
.work-quota-chip strong { font-weight: 700; font-variant-numeric: tabular-nums; }
.work-quota-chip--full {
  border-color: color-mix(in srgb, var(--rest-danger) 40%, var(--rest-line-strong));
  background: var(--rest-warn-bg); color: var(--rest-danger-ink);
}
.work-ratio-pill {
  padding: 4px 10px; border-radius: 8px; background: var(--rest-soft); color: var(--rest-muted); font-size: 12px;
}
.work-buff-strip { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.work-primary-grid { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr); gap: 14px; align-items: start; }
.work-roster-list { display: flex; flex-direction: column; gap: 8px; }
.work-staff-row {
  display: flex; align-items: center; gap: 12px; padding: 11px 12px;
  border: 1px solid var(--rest-line); border-radius: var(--r-lg, 12px); background: var(--rest-card-soft);
  transition: border-color 0.16s ease;
}
.work-staff-row:hover { border-color: var(--rest-line-strong); }
.work-staff-row--expired { opacity: 0.78; background: var(--rest-card-muted); }
.work-staff-row__main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.work-staff-row__title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.work-staff-row__name { min-width: 0; color: var(--rest-ink); font-size: 14px; overflow-wrap: anywhere; }
.work-staff-row__buffs { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.work-staff-row__meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; color: var(--rest-muted); font-size: 12px; }
.work-staff-row__controls { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.work-role-select { width: 96px; flex: 0 0 auto; }
.work-trust-select { width: 122px; flex: 0 0 auto; }
.work-status-pill--active { background: var(--rest-ok-bg); color: var(--rest-green-text); }
.work-dismiss-btn, .work-resign-btn {
  color: var(--rest-danger-ink);
}
.work-dismiss-btn:hover, .work-resign-btn:hover {
  background: var(--rest-warn-bg);
}

.work-slip { display: flex; flex-direction: column; gap: 12px; }
.work-slip__head {
  display: flex; align-items: center; gap: 10px; padding: 10px 12px;
  border: 1px solid var(--rest-line); border-radius: var(--r-lg, 12px); background: var(--rest-card-soft);
}
.work-slip__employer { display: block; color: var(--rest-ink); font-size: 14px; overflow-wrap: anywhere; }
.work-slip-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0;
}
.work-slip-grid__item {
  padding: 8px 10px; border: 1px solid var(--rest-line); border-radius: 10px; background: var(--rest-card-soft);
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
}
.work-slip-grid__item dt { color: var(--rest-muted); font-size: 11px; }
.work-slip-grid__item dd { margin: 0; color: var(--rest-ink); font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.work-slip__actions {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding-top: 8px; border-top: 1px solid var(--rest-line);
}
.work-slip__interact { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.work-parttime__notes { display: flex; flex-direction: column; gap: 4px; padding-top: 8px; border-top: 1px solid var(--rest-line); }

.work-market__title-wrap { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.work-candidate-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; align-items: stretch;
}
.work-candidate-card {
  display: flex; flex-direction: column; gap: 12px; padding: 13px;
  border: 1px solid var(--rest-line-strong); border-radius: var(--r-lg, 12px); background: var(--rest-card-soft);
  transition: border-color 0.16s ease;
}
.work-candidate-card:hover { border-color: var(--rest-line-accent); }
.work-candidate-card--unavailable { opacity: 0.88; background: var(--rest-card-muted); }
.work-candidate-card__body { display: flex; flex-direction: column; gap: 9px; flex: 1 1 auto; }
.work-candidate-card__top { display: flex; align-items: flex-start; gap: 10px; }
.work-candidate-card__head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.work-candidate-card__name { min-width: 0; color: var(--rest-ink); font-size: 14px; overflow-wrap: anywhere; }
.work-candidate-card__buffs { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 5px; }
.work-candidate-status {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px;
  padding: 6px 9px; border-radius: 9px; border: 1px solid var(--rest-line);
  font-size: 12px; line-height: 1.35;
}
.work-candidate-status__main {
  display: inline-flex; align-items: center; gap: 5px;
}
.work-candidate-status__dot {
  width: 7px; height: 7px; border-radius: 999px; flex: 0 0 7px; background: currentColor;
}
.work-candidate-status__icon { font-size: 13px; flex-shrink: 0; }
.work-candidate-status__label { font-weight: 700; }
.work-candidate-status__countdown { font-weight: 600; }
.work-candidate-status__hint {
  margin-left: auto; font-size: 11px; opacity: 0.88;
}
.work-candidate-status--green {
  background: rgba(16, 185, 129, 0.12); border-color: rgba(16, 185, 129, 0.3);
  color: #047857;
}
.work-candidate-status--amber {
  background: rgba(245, 158, 11, 0.14); border-color: rgba(245, 158, 11, 0.36);
  color: #b45309;
}
.work-candidate-status--blue {
  background: rgba(59, 130, 246, 0.12); border-color: rgba(59, 130, 246, 0.32);
  color: #1d4ed8;
}
.work-candidate-status--orange {
  background: rgba(249, 115, 22, 0.12); border-color: rgba(249, 115, 22, 0.32);
  color: #c2410c;
}
.work-candidate-status--muted {
  background: var(--rest-soft); border-color: var(--rest-line);
  color: var(--rest-muted);
}
:global(.dark) .work-candidate-status--green { color: #6ee7b7; }
:global(.dark) .work-candidate-status--amber { color: #fcd34d; }
:global(.dark) .work-candidate-status--blue { color: #93c5fd; }
:global(.dark) .work-candidate-status--orange { color: #fdba74; }
.work-candidate-card__meta {
  display: flex; flex-direction: column; gap: 4px; padding: 8px 10px;
  border-radius: 10px; background: var(--rest-soft); color: var(--rest-muted); font-size: 12px; line-height: 1.45;
  overflow-wrap: anywhere;
}
.work-candidate-meta__row {
  display: flex; align-items: flex-start; gap: 6px;
}
.work-candidate-meta__icon {
  flex: 0 0 auto; margin-top: 2px; font-size: 13px; color: var(--theme-primary); opacity: 0.85;
}
.work-candidate-card__footer {
  margin-top: auto; padding-top: 10px; border-top: 1px solid var(--rest-line);
  display: flex; flex-direction: column; gap: 8px;
}
.work-candidate-card__controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.work-candidate-card__options { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex: 1 1 auto; }
.work-candidate-card__block {
  padding: 6px 9px; border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--rest-danger) 36%, var(--rest-line));
  background: var(--rest-warn-bg); color: var(--rest-danger-ink); font-size: 12px; line-height: 1.4;
}
.work-candidate-card__unavailable {
  padding: 6px 10px; border-radius: 8px; background: var(--rest-soft); color: var(--rest-muted);
  font-size: 12px; text-align: center;
}

.work-history { padding: 0; overflow: hidden; }
.work-history__summary {
  display: flex; align-items: center; gap: 10px; padding: 14px 16px;
  cursor: pointer; list-style: none; user-select: none;
}
.work-history__summary::-webkit-details-marker { display: none; }
.work-history__summary:hover { background: var(--rest-soft); }
.work-history__summary:focus-visible { outline: 2px solid var(--theme-primary); outline-offset: -2px; }
.work-history__title { display: flex; align-items: center; gap: 8px; }
.work-history__chevron { display: inline-flex; color: var(--rest-muted); font-size: 13px; transition: transform 0.16s ease; }
.work-history[open] .work-history__chevron { transform: rotate(90deg); }
.work-history__body {
  display: flex; flex-direction: column; gap: 8px; padding: 0 16px 14px;
  border-top: 1px solid var(--rest-line);
}
.work-record-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding-top: 10px;
}
.work-record-row + .work-record-row { border-top: 1px solid var(--rest-line); }
.work-record-row__info { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 220px; }
.work-record-row__pay { white-space: nowrap; }

.work-trust-rewards {
  display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
  border: 1px solid var(--rest-line); border-radius: var(--r-lg, 12px); background: var(--rest-card-soft);
}
.work-trust-rewards--preview { gap: 6px; padding: 8px 10px; }
.work-trust-rewards__empty { margin: 0; font-size: 12px; }
.work-trust-rewards__head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
}
.work-trust-cost {
  display: inline-flex; align-items: center; gap: 4px; color: var(--rest-muted); font-size: 12px;
}
.work-trust-cost b { color: var(--rest-ink); font-weight: 600; }
.work-trust-cost__icon { width: 16px; height: 16px; object-fit: contain; flex: none; }
.work-trust-cost__fallback { font-size: 13px; line-height: 1; }
.work-trust-rewards__list { display: flex; flex-direction: column; gap: 6px; }
.work-trust-reward-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 7px 10px; border: 1px solid var(--rest-line); border-radius: 10px; background: var(--rest-card);
}
.work-trust-reward-row--current {
  border-color: var(--rest-line-accent); background: var(--rest-orange-soft);
}
.work-trust-reward-row__title { color: var(--rest-ink); font-size: 12px; font-weight: 600; }
.work-trust-reward-row__values { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; font-weight: 600; }
.work-trust-reward__win { color: var(--rest-green-text); }
.work-trust-reward__lose { color: var(--rest-danger-ink); }
.work-trust-reward__zero { color: var(--rest-muted); }

@media (max-width: 900px) {
  .work-primary-grid { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .work-auto-strip { flex-direction: column; align-items: flex-start; gap: 6px; padding: 8px 10px; }
  .work-auto-strip__main { flex: 0 0 auto; width: 100%; }
  .work-auto-strip__meta { width: 100%; }
  .work-staff-row { flex-wrap: wrap; align-items: flex-start; }
  .work-staff-row__controls { width: 100%; justify-content: flex-end; padding-top: 6px; border-top: 1px dashed var(--rest-line); }
  .work-slip-grid { grid-template-columns: 1fr; }
  .work-candidate-grid { grid-template-columns: 1fr; }
  .work-record-row__pay { white-space: normal; }
}

/* 暗色模式：餐厅页所有 --rest-* 语义变量改用全局暗色表面与高对比文字。 */
.dark .restaurant-page {
  color-scheme: dark;
  --rest-ink: #e8ecf3;
  --rest-muted: #b4bdcb;
  --rest-orange: #f2a65a;
  --rest-orange-soft: rgba(242, 166, 90, 0.16);
  --rest-green: #6fd08c;
  --rest-card: #1c232e;
  --rest-card-soft: #222a36;
  --rest-card-muted: #252c37;
  --rest-soft: #232b36;
  --rest-input: #1a202a;
  --rest-line: rgba(255, 255, 255, 0.09);
  --rest-line-strong: rgba(255, 255, 255, 0.16);
  --rest-line-accent: rgba(242, 166, 90, 0.42);
  --rest-track: #333c49;
  --rest-alert-bg: #2a303b;
  --rest-ok-bg: rgba(74, 222, 128, 0.13);
  --rest-warn-bg: rgba(248, 113, 113, 0.15);
  --rest-accent-ink: #ffc07a;
  --rest-danger-ink: #ff9b94;
  --rest-green-text: #a6d86a;
  --rest-icon-a: #3a2f24;
  --rest-icon-b: #2b241c;
}
.dark .restaurant-page .rest-card { box-shadow: inset 0 1px 0 var(--glass-highlight), var(--shadow-1); }
.dark .restaurant-page .rest-hero {
  background-image: linear-gradient(120deg, color-mix(in srgb, var(--surface-1) 93%, transparent), color-mix(in srgb, var(--theme-primary) 10%, var(--surface-2))), url('/restaurant-assets/ui/bg-create.png');
}
.dark .restaurant-page .rest-card--staff {
  background-image: linear-gradient(135deg, color-mix(in srgb, var(--surface-1) 95%, transparent), color-mix(in srgb, var(--theme-primary) 8%, var(--surface-2))), url('/restaurant-assets/ui/bg-staff.png');
}
.dark .restaurant-page .friend-hero {
  background-image: linear-gradient(100deg, color-mix(in srgb, var(--surface-1) 94%, transparent), color-mix(in srgb, var(--theme-primary) 10%, var(--surface-2))), url('/restaurant-assets/ui/bg-friend.png');
}
.dark .restaurant-page .dish-modal { background: rgba(0, 0, 0, 0.55); }
.dark .restaurant-page .recipe-card__lock { background: rgba(0, 0, 0, 0.48); }

.work-auto-strip {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: var(--r-lg, 12px);
  border: 1px solid var(--rest-line);
  background: var(--rest-card-soft);
}
.work-auto-strip--ok {
  background: color-mix(in srgb, #10b981 7%, var(--rest-card-soft));
  border-color: color-mix(in srgb, #10b981 26%, var(--rest-line));
}
.work-auto-strip--info {
  background: color-mix(in srgb, #3b82f6 7%, var(--rest-card-soft));
  border-color: color-mix(in srgb, #3b82f6 25%, var(--rest-line));
}
.work-auto-strip--warn {
  background: color-mix(in srgb, #f59e0b 9%, var(--rest-card-soft));
  border-color: color-mix(in srgb, #f59e0b 30%, var(--rest-line));
}
.work-auto-strip--danger {
  background: color-mix(in srgb, var(--rest-danger) 8%, var(--rest-card-soft));
  border-color: color-mix(in srgb, var(--rest-danger) 30%, var(--rest-line));
}
.work-auto-strip__main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 240px;
}
.work-auto-strip__pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
  border: 1px solid transparent;
  background: var(--rest-soft);
  color: var(--rest-ink);
}
.work-auto-strip--ok .work-auto-strip__pill {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.28);
  color: #047857;
}
.work-auto-strip--info .work-auto-strip__pill {
  background: rgba(59, 130, 246, 0.14);
  border-color: rgba(59, 130, 246, 0.28);
  color: #1d4ed8;
}
.work-auto-strip--warn .work-auto-strip__pill {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.34);
  color: #b45309;
}
.work-auto-strip--danger .work-auto-strip__pill {
  background: var(--rest-warn-bg);
  border-color: color-mix(in srgb, var(--rest-danger) 34%, transparent);
  color: var(--rest-danger-ink);
}
.work-auto-strip__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: 0 0 auto;
}
.work-auto-strip__text {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--rest-ink);
  min-width: 0;
  overflow-wrap: anywhere;
}
.work-auto-strip__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.work-auto-strip__watch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 8px;
  background: var(--rest-card);
  border: 1px solid var(--rest-line);
  font-size: 12px;
  color: var(--rest-muted);
}
.work-auto-strip__watch strong {
  color: var(--rest-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.work-auto-strip__watch-icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  opacity: 0.85;
}
.dark .restaurant-page .work-auto-strip--ok {
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(52, 211, 153, 0.24);
}
.dark .restaurant-page .work-auto-strip--ok .work-auto-strip__pill {
  background: rgba(16, 185, 129, 0.2);
  border-color: rgba(52, 211, 153, 0.34);
  color: #6ee7b7;
}
.dark .restaurant-page .work-auto-strip--info {
  background: rgba(59, 130, 246, 0.11);
  border-color: rgba(96, 165, 250, 0.25);
}
.dark .restaurant-page .work-auto-strip--info .work-auto-strip__pill {
  background: rgba(59, 130, 246, 0.2);
  border-color: rgba(96, 165, 250, 0.34);
  color: #93c5fd;
}
.dark .restaurant-page .work-auto-strip--warn {
  background: rgba(245, 158, 11, 0.11);
  border-color: rgba(251, 191, 36, 0.26);
}
.dark .restaurant-page .work-auto-strip--warn .work-auto-strip__pill {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.34);
  color: #fcd34d;
}
.dark .restaurant-page .work-auto-strip--danger {
  background: rgba(239, 68, 68, 0.11);
  border-color: rgba(248, 113, 113, 0.28);
}
.dark .restaurant-page .work-auto-strip--danger .work-auto-strip__pill {
  background: rgba(239, 68, 68, 0.2);
  border-color: rgba(248, 113, 113, 0.35);
  color: #fca5a5;
}
.staff-placeholder-badge {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
  border: 1px solid rgba(245, 158, 11, 0.34);
}
.staff-watch-badge {
  background: rgba(59, 130, 246, 0.14);
  color: #1d4ed8;
  border: 1px solid rgba(59, 130, 246, 0.34);
}
.staff-countdown--urgent,
.friend-staff-pill--urgent {
  color: #d97706;
  font-weight: 700;
}
.dark .restaurant-page .staff-placeholder-badge {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.32);
  color: #fcd34d;
}
.dark .restaurant-page .staff-watch-badge {
  background: rgba(59, 130, 246, 0.2);
  border-color: rgba(96, 165, 250, 0.32);
  color: #93c5fd;
}
.dark .restaurant-page .staff-countdown--urgent,
.dark .restaurant-page .friend-staff-pill--urgent {
  color: #fbbf24;
}
</style>

<style>
/* 仅覆盖餐厅场景，避免共用概览样式影响农场和牧场。
   使用 :root.dark .restaurant-page.restaurant-page 提高权重，覆盖上方 scoped 暗色兜底色，
   确保暗色模式下所有背景、表面色与强调色随 8 套主题配色动态切换。 */
:root.dark .restaurant-page.restaurant-page {
  --rest-ink: var(--text-1);
  --rest-muted: var(--text-2);
  --rest-card: var(--surface-1);
  --rest-card-soft: var(--surface-2);
  --rest-card-muted: var(--surface-inset);
  --rest-soft: var(--surface-inset);
  --rest-input: var(--surface-2);
  --rest-line: var(--surface-border);
  --rest-line-strong: var(--surface-border-strong);
  --rest-line-accent: color-mix(in srgb, var(--theme-primary) 40%, var(--surface-border));
  --rest-track: var(--surface-3);
  --rest-alert-bg: var(--surface-inset);
  --rest-ok-bg: color-mix(in srgb, var(--success) 14%, var(--surface-1));
  --rest-warn-bg: color-mix(in srgb, var(--danger) 15%, var(--surface-1));
  --rest-orange: var(--theme-primary);
  --rest-orange-soft: color-mix(in srgb, var(--theme-primary) 15%, var(--surface-1));
  --rest-accent-ink: var(--theme-primary);
  --rest-danger: var(--danger);
  --rest-danger-ink: var(--danger);
  --rest-green: var(--success);
  --rest-green-text: var(--success);
  --rest-icon-a: color-mix(in srgb, var(--theme-primary) 16%, var(--surface-2));
  --rest-icon-b: color-mix(in srgb, var(--theme-secondary) 12%, var(--surface-inset));
  color-scheme: dark;
}
.dark .restaurant-page :is(.rest-card, .dish-modal__panel, .visit-card, .rest-hero, .friend-hero, .rest-card--staff) {
  background: var(--rest-card);
  border-color: var(--rest-line);
  color: var(--rest-ink);
  box-shadow: var(--ui-shadow-sm);
}
.dark .restaurant-page :is(
  .currency-row, .rest-todo, .stat-grid > div, .task-row, .warehouse-item, .layout-item,
  .build-item, .placement-panel, .preview-box, .slot-card, .recipe-card, .recipe-card__thumb,
  .candidate-card, .visit-stats > div, .visit-menu__item, .visit-trash-banner, .study-candidate, .friend-card, .trial-box,
  .mall-balance__item, .mall-card, .mall-card__icon, .opening-tier, .bp-tier, .rest-alert,
  .filter-chip, .cuisine-chip, .kind-btn, .dish-icon, .dish-modal__close, .build-item__icon, .career-stat,
  .skin-selection-tip, .ov-tile--rich, .ov-forecast-strip, .ov-auto-strip, input, select, textarea
) {
  background-color: var(--ui-surface-soft);
  border-color: var(--rest-line);
  color: var(--rest-ink);
}
.dark .restaurant-page :is(
  .dish-modal__panel, .dish-modal__close, .visit-trash-banner, .slot-card, .recipe-card,
  .study-candidate, .friend-card, .candidate-card, .warehouse-item--detail, .build-item,
  input, select, textarea
) {
  border-color: var(--rest-line-strong);
}
.dark .restaurant-page .visit-trash-banner--active {
  background-color: var(--rest-orange-soft);
  border-color: color-mix(in srgb, var(--theme-primary) 42%, var(--rest-line-strong));
}
.dark .restaurant-page :is(.ov-forecast-chip, .ov-presence__pill) {
  background: var(--ui-surface);
  border-color: var(--rest-line);
  color: var(--rest-ink);
}
.dark .restaurant-page .ov-account--rest {
  background: linear-gradient(155deg, var(--ui-surface), color-mix(in srgb, var(--theme-primary) 7%, var(--ui-surface)));
}
.dark .restaurant-page .ov-exp__title { color: var(--rest-ink); }
.dark .restaurant-page .ov-auto-budget b { color: var(--rest-ink); }
.dark .restaurant-page .ov-todo-card .rest-todo:not(.rest-todo--zero) {
  border-color: color-mix(in srgb, var(--theme-primary) 40%, var(--rest-line));
  background: color-mix(in srgb, var(--theme-primary) 12%, var(--ui-surface-soft));
}
.dark .restaurant-page :is(.career-stat__value, .warehouse-item__info b) { color: var(--rest-ink); }
.dark .restaurant-page :is(.career-stat__label, .career-stat__sub, .warehouse-item__desc, .warehouse-item__effect) { color: var(--rest-muted); }
.dark .restaurant-page .career-rename-btn { background: var(--rest-orange-soft); color: var(--rest-orange); border-color: color-mix(in srgb, var(--rest-orange) 40%, transparent); }
.dark .restaurant-page :is(.currency-row__value, .rest-card__title, .rest-card__heading, .mall-card__name, .rest-row b, .rest-todo b) {
  color: var(--rest-ink);
}
.dark .restaurant-page :is(.currency-row__label, .rest-card__title small, .mall-card__meta, .mall-price del, .rest-todo__head) {
  color: var(--rest-muted);
}
/* Currency tiles follow semantic surface & theme tokens in dark mode while keeping high contrast. */
.dark .restaurant-page .currency-row {
  background: linear-gradient(150deg, var(--surface-1), var(--surface-inset));
  border-color: var(--surface-border);
  color: var(--text-1);
}
.dark .restaurant-page .currency-row__label { color: var(--text-2); }
.dark .restaurant-page .currency-row__value { color: var(--text-1); }
.dark .restaurant-page :is(.rest-todo--zero, .recipe-card--locked, .slot-card--locked, .opening-tier--claimed) {
  opacity: 1;
  color: var(--rest-muted);
  background: color-mix(in srgb, var(--ui-surface-soft) 55%, var(--ui-surface));
}
.dark .restaurant-page .rest-todo--zero b { color: var(--rest-muted); }
.dark .restaurant-page :is(.rest-badge, .rest-tag, .reward-chip, .recipe-level-chip, .bp-tier__label, .mall-price, .recipe-state-pill--warn) {
  color: var(--rest-orange);
  background: var(--rest-orange-soft);
  border-color: var(--rest-line);
}
.dark .restaurant-page .build-item__score {
  background: color-mix(in srgb, #fbbf24 18%, transparent);
  color: #fbbf24;
}
/* 夜间模式下建造/换肤页签需要更强的前景与底色对比，选中项用实心主题色。 */
.dark .restaurant-page .decor-mode-switch .kind-btn {
  background: color-mix(in srgb, var(--ui-primary) 16%, var(--ui-surface-soft));
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--surface-border-strong));
  color: var(--text-1);
  font-weight: 700;
}
.dark .restaurant-page .decor-mode-switch .kind-btn small {
  color: inherit;
  opacity: 0.85;
}
.dark .restaurant-page .decor-mode-switch .kind-btn:hover:not(.kind-btn--active) {
  background: color-mix(in srgb, var(--ui-primary) 24%, var(--ui-surface-soft));
  border-color: color-mix(in srgb, var(--ui-primary) 60%, var(--surface-border-strong));
  color: var(--text-1);
}
.dark .restaurant-page .decor-mode-switch .kind-btn--active {
  background: var(--ui-primary);
  border-color: var(--ui-primary);
  color: var(--on-primary);
  box-shadow: 0 2px 10px color-mix(in srgb, var(--ui-primary) 30%, transparent);
}
.dark .restaurant-page .decor-mode-switch .kind-btn--active small {
  color: inherit;
  opacity: 0.9;
}
/* 夜间模式分类筛选与换肤小按钮：未选中提亮，选中项使用实心主题色。 */
.dark .restaurant-page .decor-filter-bar .filter-chip {
  background: color-mix(in srgb, var(--ui-primary) 14%, var(--ui-surface-soft));
  border-color: color-mix(in srgb, var(--ui-primary) 38%, var(--surface-border-strong));
  color: var(--text-1);
  font-weight: 600;
}
.dark .restaurant-page .decor-filter-bar .filter-chip small {
  color: inherit;
  opacity: 0.82;
}
.dark .restaurant-page .decor-filter-bar .filter-chip:hover:not(.filter-chip--active) {
  background: color-mix(in srgb, var(--ui-primary) 22%, var(--ui-surface-soft));
  border-color: color-mix(in srgb, var(--ui-primary) 55%, var(--surface-border-strong));
  color: var(--text-1);
}
.dark .restaurant-page .decor-filter-bar .filter-chip--active {
  background: var(--ui-primary);
  border-color: var(--ui-primary);
  color: var(--on-primary);
  font-weight: 700;
  box-shadow: 0 2px 8px color-mix(in srgb, var(--ui-primary) 26%, transparent);
}
.dark .restaurant-page .decor-filter-bar .filter-chip--active small {
  color: inherit;
  opacity: 0.9;
}
.dark .restaurant-page .build-item__action {
  background: color-mix(in srgb, var(--ui-primary) 14%, var(--ui-surface-strong));
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--surface-border-strong));
  color: var(--text-1);
  font-weight: 600;
}
.dark .restaurant-page .build-item__action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ui-primary) 24%, var(--ui-surface-strong));
  border-color: var(--ui-primary);
  color: var(--text-1);
}
.dark .restaurant-page :is(.filter-chip--active, .cuisine-chip--active, .kind-btn--active, .build-item--selected, .bp-tier--ready, .opening-tier--ready) {
  background: var(--ui-primary-soft);
  color: var(--ui-primary);
  border-color: var(--ui-primary);
}
.dark .restaurant-page :is(.link-btn, .decor-number) { color: var(--ui-primary); }
.dark .restaurant-page :is(.rest-tag--muted, .recipe-state-pill--locked, .recipe-proficiency__text) {
  color: var(--rest-muted);
  background: var(--ui-surface);
}
.dark .restaurant-page :is(.rest-tag--warn, .rest-alert--error, .recipe-card__unlock--locked) {
  color: var(--rest-danger);
  background: color-mix(in srgb, #f05c52 14%, var(--ui-surface));
}
.dark .restaurant-page :is(.rest-inline-error, .rest-error__title) { color: var(--rest-danger); }
.dark .restaurant-page :is(.rest-tag--ok, .rest-alert--ok, .recipe-state-pill--full) {
  color: var(--rest-green);
  background: color-mix(in srgb, #36c783 14%, var(--ui-surface));
}
.dark .restaurant-page .ov-settlement {
  background: var(--ui-surface);
  border-color: var(--ui-border-strong);
}
.dark .restaurant-page .study-banner.study-banner {
  background: linear-gradient(135deg, var(--surface-1) 0%, color-mix(in srgb, var(--theme-primary) 11%, var(--surface-2)) 100%);
  border-color: color-mix(in srgb, var(--theme-primary) 36%, var(--rest-line));
  box-shadow: inset 0 1px 0 var(--glass-highlight);
}
.dark .restaurant-page .study-banner__thumb {
  background: var(--surface-2);
  border-color: color-mix(in srgb, var(--theme-primary) 28%, var(--rest-line));
  box-shadow: none;
}
.dark .restaurant-page .study-banner__host {
  background: var(--surface-inset);
  border-color: var(--rest-line);
  color: var(--rest-muted);
}
.dark .restaurant-page .study-banner__primary-btn--recall {
  background: color-mix(in srgb, var(--theme-primary) 16%, var(--surface-1)) !important;
  border-color: color-mix(in srgb, var(--theme-primary) 42%, var(--rest-line)) !important;
  color: var(--theme-primary) !important;
}
.dark .restaurant-page :is(.activity-progress, .slot-card__bar, .decor-progress__bar, .warehouse-bar, .recipe-proficiency__bar, .study-banner__track) {
  background: var(--ui-border-strong);
}
.dark .restaurant-page :is(.buff-grade--1, .staff-status--active, .cand-eval--new, .friend-staff-pill--hireable) {
  background: rgba(52, 211, 153, 0.16);
  color: #6ee7b7;
}
.dark .restaurant-page :is(.buff-grade--2, .cand-eval--upgrade, .friend-staff-pill--mine) {
  background: rgba(96, 165, 250, 0.18);
  color: #93c5fd;
}
.dark .restaurant-page :is(.buff-grade--3, .staff-status--dup, .cand-eval--dup, .friend-staff-pill--working) {
  background: rgba(251, 191, 36, 0.18);
  color: #fcd34d;
}
.dark .restaurant-page :is(.staff-status--none, .cand-eval--none, .friend-staff-pill--resting) {
  background: var(--ui-surface);
  color: var(--rest-muted);
}
.dark .restaurant-page :is(.recipe-action-btn--restock, .recipe-action-btn--place) { color: var(--on-primary); }
.dark .restaurant-page .recipe-action-btn--replace { color: #fff; }
.dark .restaurant-page .recipe-action-btn:disabled { background: var(--ui-surface); color: var(--rest-muted); opacity: 1; }
</style>
