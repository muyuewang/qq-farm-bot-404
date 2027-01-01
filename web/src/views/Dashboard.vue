<script setup lang="ts">
import type { RuntimeLogEntry } from '@/utils/runtime-log'
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import api from '@/api'
import RanchOverview from '@/components/ranch/RanchOverview.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { getPlatformLabel, useAccountStore } from '@/stores/account'
import { useBagStore } from '@/stores/bag'
import { useIllustratedStore } from '@/stores/illustrated'
import { useSceneStore } from '@/stores/scene'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'
import {
  createCountdownSlot,
  createUptimeAnchor,
  getCountdownRingStyle,
  getDisabledRingStyle,
  resetCountdownSlot,
  resolveUptimeSec,
  syncCountdownSlot,
  syncUptimeAnchor,
  tickCountdownSlot,
} from '@/utils/dashboard-countdown'
import { createDashboardRefresh } from '@/utils/dashboard-refresh'
import { formatCouponAmount, formatGoldAmount, formatGoldBeanAmount } from '@/utils/number-format'
import { compactRuntimeLogs, formatRuntimeEventLabel, LOG_SUBMODULES, matchesRuntimeLog, matchesRuntimeSubmodule, normalizeRuntimeLog } from '@/utils/runtime-log'

const statusStore = useStatusStore()
const accountStore = useAccountStore()
const bagStore = useBagStore()
const illustratedStore = useIllustratedStore()
const sceneStore = useSceneStore()
const toastStore = useToastStore()

const { scene } = storeToRefs(sceneStore)
/** 牧场总览与农场的状态字段没有交集，整页按场景分流，不共用同一套卡片。 */
const isRanchScene = computed(() => scene.value === 'ranch')

const {
  status,
  statusReceivedAtMono,
  logs: statusLogs,
  accountLogs: statusAccountLogs,
  realtimeConnected,
  currentStatusReady,
} = storeToRefs(statusStore)
const { currentAccountId, currentAccount } = storeToRefs(accountStore)
const { dashboardItems } = storeToRefs(bagStore)
const failedAvatar = ref('')
const avatarUrl = computed(() => {
  const live = currentStatusReady.value ? String(status.value?.status?.avatarUrl || '').trim() : ''
  return live || String(currentAccount.value?.avatarUrl || currentAccount.value?.avatar || '').trim()
})
const platformLabel = computed(() => getPlatformLabel(currentAccount.value?.platform))
watch(avatarUrl, () => { failedAvatar.value = '' })

const logContainer = ref<HTMLElement | null>(null)
const autoScroll = ref(true)
const lastBagFetchAt = ref(0)
const illustratedLevels = ref<{ crop: number | null, mutant: number | null }>({ crop: null, mutant: null })
let illustratedLevelRequestId = 0
// /api/status 不含钻石：余额需经 pay 服务单独查询，所以这里独立拉取并节流，避免每次推送都打一次充值接口。
const diamondBalance = ref<number | null>(null)
const lastDiamondFetchAt = ref(0)
let diamondRequestId = 0
const clearingLogs = ref(false)
const refreshingLogs = ref(false)
const pendingLogCount = ref(0)
const logScrollStates = new Map<string, { top: number, atBottom: boolean }>()

const filter = reactive({
  module: '',
  submodule: '',
  event: '',
  keyword: '',
})

const hasActiveLogFilter = computed(() =>
  !!(filter.module || filter.submodule || filter.event || filter.keyword),
)
// 一级模块切换时清掉旧子模块，避免留下「农场/好友」却切到牧场的错配。
const submoduleOptions = computed(() => LOG_SUBMODULES[filter.module] || [])
const currentAccountDisconnected = computed(() =>
  currentStatusReady.value && !status.value?.connection?.connected,
)

const allLogs = computed(() => {
  const merged = [
    ...(statusLogs.value || []).map((log: any) => normalizeRuntimeLog(log)),
    ...(statusAccountLogs.value || []).map((log: any) => normalizeRuntimeLog(log, true)),
  ]
  const unique = new Map<string, RuntimeLogEntry>()
  for (const log of merged)
    unique.set(log.id, log)
  return [...unique.values()].sort((a, b) => a.ts - b.ts)
})

const filteredLogs = computed(() => allLogs.value.filter((log) => {
  return matchesRuntimeLog(log, filter)
    && matchesRuntimeSubmodule(log, filter.module, filter.submodule)
}))

const visibleLogs = computed(() => compactRuntimeLogs(filteredLogs.value))

const modules = [
  { label: '全部模块', value: '' },
  { label: '农场', value: 'farm' },
  { label: '牧场', value: 'ranch' },
  { label: '餐厅', value: 'restaurant' },
  { label: '好友', value: 'friend' },
  { label: '仓库', value: 'warehouse' },
  { label: '商城', value: 'shop' },
  { label: '任务', value: 'task' },
  { label: '活动', value: 'activity' },
  { label: '宠物', value: 'pet' },
  { label: '系统', value: 'system' },
]

const events = [
  { label: '全部事件', value: '' },
  { label: '农场巡查', value: '农场循环' },
  { label: '收获作物', value: '收获作物' },
  { label: '清理枯枝', value: '铲除植物' },
  { label: '种植种子', value: '种植种子' },
  { label: '施加化肥', value: '施肥' },
  { label: '土地提醒', value: '土地推送通知' },
  { label: '选择种子', value: '选择种子' },
  { label: '购买种子', value: '购买种子' },
  { label: '购买化肥', value: '购买化肥' },
  { label: '开启礼盒', value: '开启化肥礼包' },
  { label: '获取任务', value: '扫描任务' },
  { label: '完成任务', value: '领取任务' },
  { label: '免费礼包', value: 'mall_free_gifts' },
  { label: '分享奖励', value: 'daily_share' },
  { label: '会员礼包', value: 'vip_daily_gift' },
  { label: '月卡礼包', value: 'month_card_gift' },
  { label: '图鉴奖励', value: '图鉴奖励' },
  { label: '邮箱领取', value: 'email_rewards' },
  { label: '出售成功', value: 'sell_success' },
  { label: '神秘商人', value: '神秘商人自动购买' },
  { label: '稀有商店', value: '稀有商店自动购买' },
  { label: '土地升级', value: '升级土地' },
  { label: '土地解锁', value: '解锁土地' },
  { label: '好友巡查', value: '好友巡查循环' },
  { label: '访问好友', value: '进入农场' },
  { label: '激活宠物', value: '激活宠物' },
  { label: '派出宠物', value: '派出宠物' },
  { label: '召回宠物', value: '召回宠物' },
  { label: '喂食宠物', value: '喂食宠物' },
  { label: '资本模式派出', value: '资本模式派出' },
  { label: '资本模式召回', value: '资本模式召回' },
  // 牧场事件统一用 ranch_ 前缀，与后端 log('牧场', ..., { event: 'ranch_xxx' }) 一一对应。
  { label: '牧场巡查', value: 'ranch_automation' },
  { label: '购买牧场商品', value: 'ranch_buy' },
  { label: '放养幼崽', value: 'ranch_place' },
  { label: '补充牧草', value: 'ranch_addGrass' },
  { label: '填充罐头', value: 'ranch_useCan' },
  { label: '喂养动物', value: 'ranch_feed' },
  { label: '牧场生产', value: 'ranch_produce' },
  { label: '牧场收获', value: 'ranch_harvest' },
  { label: '出售牧场产物', value: 'ranch_sell' },
  { label: '清理牧场', value: 'ranch_clean' },
  { label: '升级牧场建筑', value: 'ranch_upgrade' },
  { label: '解锁牧场棚', value: 'ranch_activateShed' },
  { label: '完成建筑升级', value: 'ranch_completeUpgrade' },
  { label: '领取牧场任务', value: 'ranch_claimTasks' },
  { label: '牧场成长任务', value: 'ranch_reportEntry' },
  { label: '牧场集市兑换', value: 'ranch_exchange' },
  { label: '牧场图鉴奖励', value: 'ranch_claimIllustrated' },
  { label: '牧场每日分享', value: 'ranch_claimDailyShare' },
  { label: '购买牧场罐头', value: 'ranch_buyCan' },
  { label: '偷取好友牧场', value: 'ranch_steal' },
  { label: '抚摸好友动物', value: 'ranch_stroke' },
  { label: '放生动物', value: 'ranch_release' },
  { label: '放蚊子', value: 'ranch_putMosquito' },
  { label: '清理好友牧场', value: 'ranch_cleanFriend' },
  { label: '拜访好友牧场', value: 'ranch_friend' },
  { label: '离开好友牧场', value: 'ranch_friend_leave' },
  { label: '牧场黑名单', value: 'ranch_friend_blacklist' },
  { label: '恢复场景', value: 'ranch_scene_restore' },
  { label: '牧场任务', value: 'ranch_task_claim' },
  { label: '牧场分享礼包', value: 'ranch_daily_share' },
  { label: '牧场每日福利', value: 'ranch_daily_benefit' },
  // 餐厅事件统一用 restaurant_ 前缀
  { label: '餐厅巡查', value: 'restaurant_auto' },
  { label: '读取餐厅', value: 'restaurant_read' },
  { label: '餐厅自动偷师', value: 'restaurant_auto_study' },
  { label: '餐厅召回偷师', value: 'restaurant_auto_recall_study' },
  { label: '餐厅好友巡查', value: 'restaurant_auto_patrol' },
  { label: '餐厅选菜补货', value: 'restaurant_auto_restock' },
  { label: '餐厅研发菜谱', value: 'restaurant_auto_research' },
  { label: '餐厅雇佣员工', value: 'restaurant_auto_hire' },
  { label: '餐厅解雇员工', value: 'restaurant_dismiss_staff' },
  { label: '餐厅领取工资', value: 'restaurant_auto_claim_reward' },
  { label: '餐厅设施升级', value: 'restaurant_auto_upgrade_facilities' },
  { label: '餐厅好友送花', value: 'restaurant_auto_gift_decor' },
  { label: '餐厅打扫垃圾', value: 'restaurant_auto_clean_trash' },
  { label: '餐厅清理社交', value: 'restaurant_auto_clean_social' },
]

const eventLabelMap: Record<string, string> = Object.fromEntries(
  events.filter(event => event.value).map(event => [event.value, event.label]),
)

function formatAccountDisplayName(primary?: string | null, remark?: string | null) {
  const a = String(primary || '').trim()
  const b = String(remark || '').trim()
  if (!a)
    return b
  if (!b)
    return a
  const aNorm = a.toLowerCase()
  const bNorm = b.toLowerCase()
  if (aNorm === bNorm)
    return a
  if (bNorm.includes(aNorm))
    return b
  if (aNorm.includes(bNorm))
    return a
  return `${a} (${b})`
}

const displayName = computed(() => {
  const account = accountStore.currentAccount
  const gameName = status.value?.status?.name

  if (gameName)
    return formatAccountDisplayName(gameName, account?.name)

  if (currentAccountDisconnected.value)
    return formatAccountDisplayName(account?.nick, account?.name) || '未登录'

  return formatAccountDisplayName(account?.nick, account?.name) || '未命名'
})

const expRate = computed(() => {
  const farmRate = status.value?.farmRate
  if (farmRate?.available && Number.isFinite(Number(farmRate.expPerHour))) {
    return `${Math.floor(Number(farmRate.expPerHour))}/小时`
  }
  const gain = status.value?.sessionExpGained || 0
  const uptime = status.value?.uptime || 0
  if (!uptime)
    return '0/小时'
  const rate = gain / (uptime / 3600)
  return `${Math.floor(rate)}/小时`
})

const timeToLevel = computed(() => {
  const gain = status.value?.sessionExpGained || 0
  const uptime = status.value?.uptime || 0
  const current = status.value?.levelProgress?.current || 0
  const needed = status.value?.levelProgress?.needed || 0
  const farmRate = status.value?.farmRate
  const ratePerHour = farmRate?.available && Number.isFinite(Number(farmRate.expPerHour))
    ? Number(farmRate.expPerHour)
    : (uptime > 0 ? gain / (uptime / 3600) : 0)

  if (!needed || ratePerHour <= 0)
    return ''

  const expNeeded = Math.max(0, needed - current)
  const minsToLevel = expNeeded / (ratePerHour / 60)

  if (minsToLevel < 60)
    return `约 ${Math.ceil(minsToLevel)} 分钟后升级`
  return `约 ${(minsToLevel / 60).toFixed(1)} 小时后升级`
})

const fertilizerNormal = computed(() => dashboardItems.value.find((item: any) => Number(item.id) === 1011))
const fertilizerOrganic = computed(() => dashboardItems.value.find((item: any) => Number(item.id) === 1012))

const nextFarmCheck = ref('--:--:--')
const nextHelpCheck = ref('--:--:--')
const nextStealCheck = ref('--:--:--')
const localUptime = ref(0)

/**
 * 偷菜、帮助在设置里关掉后，好友班次仍然要给放虫放草和密友互动跑，
 * 但这两环不该继续显示倒计时——用户会以为开关没生效。
 * 后端把关闭态下成 -1，这里转成「已关闭」，环只留一圈灰。
 */
const helpDisabled = ref(false)
const stealDisabled = ref(false)

const farmCountdown = createCountdownSlot()
const helpCountdown = createCountdownSlot()
const stealCountdown = createCountdownSlot()
const uptimeAnchor = createUptimeAnchor()

const localNextFarmRemainSec = ref(0)
const localNextHelpRemainSec = ref(0)
const localNextStealRemainSec = ref(0)
const farmCountdownTotal = ref(1)
const helpCountdownTotal = ref(1)
const stealCountdownTotal = ref(1)

function monotonicNow() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function resetDashboardState() {
  illustratedLevelRequestId += 1
  illustratedLevels.value = { crop: null, mutant: null }
  diamondRequestId += 1
  diamondBalance.value = null
  lastDiamondFetchAt.value = 0
  lastBagFetchAt.value = 0
  localUptime.value = 0
  uptimeAnchor.baseSec = 0
  uptimeAnchor.syncedAtMonoMs = null
  resetCountdownSlot(farmCountdown)
  resetCountdownSlot(helpCountdown)
  resetCountdownSlot(stealCountdown)
  localNextFarmRemainSec.value = 0
  localNextHelpRemainSec.value = 0
  localNextStealRemainSec.value = 0
  farmCountdownTotal.value = 1
  helpCountdownTotal.value = 1
  stealCountdownTotal.value = 1
  helpDisabled.value = false
  stealDisabled.value = false
  nextFarmCheck.value = '--:--:--'
  nextHelpCheck.value = '--:--:--'
  nextStealCheck.value = '--:--:--'
}

const OP_META: Record<string, { label: string, icon: string, color: string }> = {
  harvest: { label: '收获', icon: 'i-carbon-crop-growth', color: 'text-green-500' },
  water: { label: '浇水', icon: 'i-carbon-rain-drop', color: 'text-blue-400' },
  weed: { label: '除草', icon: 'i-carbon-cut', color: 'text-yellow-500' },
  bug: { label: '除虫', icon: 'i-carbon-pest', color: 'text-red-400' },
  farming: { label: '一键务农', icon: 'i-carbon-clean', color: 'text-teal-500' },
  fertilize: { label: '施肥', icon: 'i-carbon-chemistry', color: 'text-emerald-500' },
  plant: { label: '种植', icon: 'i-carbon-tree', color: 'text-lime-500' },
  steal: { label: '偷菜', icon: 'i-carbon-run', color: 'text-orange-500' },
  helpFarming: { label: '帮务农', icon: 'i-carbon-crop-growth', color: 'text-teal-400' },
  helpWater: { label: '帮浇水', icon: 'i-carbon-rain-drop', color: 'text-blue-300' },
  goldenBugClear: { label: '清黄金虫', icon: 'i-carbon-clean', color: 'text-amber-500' },
  goldenBugPut: { label: '放黄金虫', icon: 'i-carbon-pest', color: 'text-yellow-500' },
  helpWeed: { label: '帮除草', icon: 'i-carbon-cut', color: 'text-yellow-400' },
  helpBug: { label: '帮除虫', icon: 'i-carbon-pest', color: 'text-red-300' },
  taskClaim: { label: '任务', icon: 'i-carbon-task-complete', color: 'text-indigo-500' },
  sell: { label: '出售', icon: 'i-carbon-shopping-cart', color: 'text-pink-500' },
  tongQiGift: { label: '同气礼包', icon: 'i-carbon-gift', color: 'text-rose-500' },
}

const filteredOperations = computed(() => {
  const operations = status.value?.operations || {}
  const result: Record<string, number> = {}

  for (const key of Object.keys(operations)) {
    if (key !== 'upgrade' && key !== 'levelUp')
      result[key] = operations[key]
  }

  return result
})

const totalOperationsCount = computed(() =>
  Object.values(filteredOperations.value).reduce((sum, val) => sum + Math.max(0, Number(val) || 0), 0),
)

function getEventLabel(event: string) {
  return formatRuntimeEventLabel(event, eventLabelMap)
}

function formatBucketTime(item: any) {
  if (!item)
    return '0.0h'
  if (item.hoursText)
    return item.hoursText.replace('小时', 'h')
  return `${(Number(item.count || 0) / 3600).toFixed(1)}h`
}

function applyCountdownDisplay() {
  if (currentAccountDisconnected.value) {
    localNextFarmRemainSec.value = 0
    localNextHelpRemainSec.value = 0
    localNextStealRemainSec.value = 0
    nextFarmCheck.value = '账号未登录'
    nextHelpCheck.value = '账号未登录'
    nextStealCheck.value = '账号未登录'
    return
  }

  localNextFarmRemainSec.value = farmCountdown.remainSec
  farmCountdownTotal.value = farmCountdown.totalSec
  if (farmCountdown.initialized)
    nextFarmCheck.value = farmCountdown.remainSec > 0 ? formatDuration(farmCountdown.remainSec) : '检查中...'
  else
    nextFarmCheck.value = '--:--:--'

  if (helpDisabled.value) {
    localNextHelpRemainSec.value = 0
    helpCountdownTotal.value = 1
    nextHelpCheck.value = '已关闭'
  }
  else {
    localNextHelpRemainSec.value = helpCountdown.remainSec
    helpCountdownTotal.value = helpCountdown.totalSec
    if (helpCountdown.initialized)
      nextHelpCheck.value = helpCountdown.remainSec > 0 ? formatDuration(helpCountdown.remainSec) : '检查中...'
    else
      nextHelpCheck.value = '--:--:--'
  }

  if (stealDisabled.value) {
    localNextStealRemainSec.value = 0
    stealCountdownTotal.value = 1
    nextStealCheck.value = '已关闭'
  }
  else {
    localNextStealRemainSec.value = stealCountdown.remainSec
    stealCountdownTotal.value = stealCountdown.totalSec
    if (stealCountdown.initialized)
      nextStealCheck.value = stealCountdown.remainSec > 0 ? formatDuration(stealCountdown.remainSec) : '检查中...'
    else
      nextStealCheck.value = '--:--:--'
  }
}

function updateCountdowns() {
  if (currentAccountDisconnected.value) {
    applyCountdownDisplay()
    return
  }

  const now = monotonicNow()
  localUptime.value = resolveUptimeSec(uptimeAnchor, now)
  tickCountdownSlot(farmCountdown, now)
  if (!helpDisabled.value)
    tickCountdownSlot(helpCountdown, now)
  if (!stealDisabled.value)
    tickCountdownSlot(stealCountdown, now)
  applyCountdownDisplay()
}

watch([status, currentStatusReady], ([newVal, ready]) => {
  if (!ready || !newVal)
    return

  const now = monotonicNow()
  const receivedAt = statusReceivedAtMono.value > 0 ? statusReceivedAtMono.value : now
  const connected = !!newVal.connection?.connected

  if (newVal.uptime !== undefined)
    localUptime.value = syncUptimeAnchor(uptimeAnchor, newVal.uptime, connected, receivedAt, now)

  if (!connected) {
    resetCountdownSlot(farmCountdown)
    resetCountdownSlot(helpCountdown)
    resetCountdownSlot(stealCountdown)
    helpDisabled.value = false
    stealDisabled.value = false
    applyCountdownDisplay()
    return
  }

  if (newVal.nextChecks) {
    const farmRemainSec = Number(newVal.nextChecks.farmRemainSec) || 0
    // 关闭态后端下发 -1；旧版后端没有这两个字段时按「开着」处理，不会误报已关闭。
    const helpRemainRaw = Number(newVal.nextChecks.helpRemainSec)
    const stealRemainRaw = Number(newVal.nextChecks.stealRemainSec)
    helpDisabled.value = newVal.nextChecks.helpDisabled === true || helpRemainRaw < 0
    stealDisabled.value = newVal.nextChecks.stealDisabled === true || stealRemainRaw < 0
    const helpRemainSec = helpDisabled.value ? 0 : Math.max(0, helpRemainRaw || 0)
    const stealRemainSec = stealDisabled.value ? 0 : Math.max(0, stealRemainRaw || 0)

    syncCountdownSlot(farmCountdown, {
      remainSec: farmRemainSec,
      remainMs: newVal.nextChecks.farmRemainMs,
      totalSec: newVal.nextChecks.farmTotalSec,
      totalMs: newVal.nextChecks.farmTotalMs,
      cycleKey: newVal.nextChecks.farmNextRunAt,
    }, receivedAt, now)

    syncCountdownSlot(helpCountdown, {
      remainSec: helpRemainSec,
      remainMs: helpDisabled.value ? 0 : newVal.nextChecks.helpRemainMs,
      totalSec: helpDisabled.value ? 0 : (newVal.nextChecks.helpTotalSec ?? newVal.nextChecks.friendTotalSec),
      totalMs: helpDisabled.value ? 0 : (newVal.nextChecks.helpTotalMs ?? newVal.nextChecks.friendTotalMs),
      cycleKey: helpDisabled.value ? null : newVal.nextChecks.friendNextRunAt,
      disabled: helpDisabled.value,
    }, receivedAt, now)

    syncCountdownSlot(stealCountdown, {
      remainSec: stealRemainSec,
      remainMs: stealDisabled.value ? 0 : newVal.nextChecks.stealRemainMs,
      totalSec: stealDisabled.value ? 0 : (newVal.nextChecks.stealTotalSec ?? newVal.nextChecks.friendTotalSec),
      totalMs: stealDisabled.value ? 0 : (newVal.nextChecks.stealTotalMs ?? newVal.nextChecks.friendTotalMs),
      cycleKey: stealDisabled.value ? null : newVal.nextChecks.friendNextRunAt,
      disabled: stealDisabled.value,
    }, receivedAt, now)

    applyCountdownDisplay()
  }
}, { immediate: true })

function formatDuration(seconds: number) {
  if (seconds <= 0)
    return '00:00:00'

  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainSeconds = Math.floor(seconds % 60)
  const pad = (value: number) => value.toString().padStart(2, '0')

  if (days > 0)
    return `${days}天 ${pad(hours)}:${pad(minutes)}:${pad(remainSeconds)}`
  return `${pad(hours)}:${pad(minutes)}:${pad(remainSeconds)}`
}

function getLogTagClass(tag: string) {
  if (tag === '错误')
    return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
  if (tag === '系统')
    return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
  if (tag === '活动')
    return 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300'
  if (tag === '餐厅')
    return 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
  if (tag === '宠物')
    return 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300'
  if (tag === '警告')
    return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300'
  return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300'
}

function getLogRowClass(log: RuntimeLogEntry) {
  if (log.level === 'error')
    return 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/20'
  if (log.level === 'warn')
    return 'border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/20'
  return 'border-transparent hover:bg-white/55 dark:hover:bg-gray-800/45'
}

function getLogMsgClass(tag: string) {
  if (tag === '错误')
    return 'text-red-600 dark:text-red-400'
  return 'text-gray-700 dark:text-gray-300'
}

function formatLogTime(timeStr: string) {
  if (!timeStr)
    return ''
  const parts = timeStr.split(' ')
  return parts.length > 1 ? parts[1] : timeStr
}

function formatLogTimeRange(log: RuntimeLogEntry) {
  const start = formatLogTime(log.time)
  if (!log.lastTs || log.lastTs === log.ts)
    return start
  return `${start}–${new Date(log.lastTs).toLocaleTimeString('zh-CN', { hour12: false })}`
}

function getLogScrollStateKey() {
  return [currentAccountId.value, filter.module, filter.event, filter.keyword].join('|')
}

function restoreLogScroll() {
  nextTick(() => {
    const element = logContainer.value
    if (!element)
      return
    const saved = logScrollStates.get(getLogScrollStateKey())
    if (saved && !saved.atBottom) {
      element.scrollTop = saved.top
      autoScroll.value = false
    }
    else {
      scrollToBottom()
    }
  })
}

async function refreshRuntimeLogs() {
  if (!currentAccountId.value || refreshingLogs.value)
    return
  refreshingLogs.value = true
  try {
    await Promise.all([
      statusStore.fetchLogs(currentAccountId.value, { limit: 300 }),
      statusStore.fetchAccountLogs(currentAccountId.value, 300),
    ])
    toastStore.success('日志已刷新')
  }
  finally {
    refreshingLogs.value = false
  }
}

function getOpName(key: string | number) {
  return OP_META[String(key)]?.label || String(key)
}

function getOpIcon(key: string | number) {
  return OP_META[String(key)]?.icon || 'i-carbon-circle-dash'
}

function getOpColor(key: string | number) {
  return OP_META[String(key)]?.color || 'text-gray-400'
}

function getExpPercent(progress: any) {
  if (!progress || !progress.needed)
    return 0
  return Math.min(100, Math.max(0, (progress.current / progress.needed) * 100))
}

// 退避仅暂停消耗游戏网关的读取。状态和日志仍然同步，才能观察到恢复。
const dashboardAccount = computed(() =>
  !isRanchScene.value && currentAccount.value?.running && currentStatusReady.value
  && status.value?.connection?.connected
    ? currentAccountId.value
    : '',
)

const gatewayBackoff = computed(() => !!status.value?.connection?.gatewayBackoff)
const dashboardReads = createDashboardRefresh({
  paused: () => gatewayBackoff.value,
  activeAccount: () => dashboardAccount.value,
  bag: refreshBag,
  diamond: refreshDiamond,
  illustrated: refreshIllustratedLevels,
})

async function refreshBag(accountId: string) {
  const now = Date.now()
  if (now - lastBagFetchAt.value < 2500)
    return

  lastBagFetchAt.value = now
  return bagStore.fetchBag(accountId)
}

async function refreshDiamond(accountId: string) {
  const now = Date.now()
  // 钻石余额走 pay 服务，节流 30s 避免频繁打充值接口
  if (now - lastDiamondFetchAt.value < 30000)
    return

  const requestId = ++diamondRequestId
  try {
    lastDiamondFetchAt.value = now
    const { data } = await api.get('/api/diamond', {
      headers: { 'x-account-id': accountId },
    })
    if (requestId !== diamondRequestId || accountId !== currentAccountId.value)
      return
    if (data.gatewayBackoff)
      return false
    if (data.ok && typeof data.data?.diamond === 'number')
      diamondBalance.value = data.data.diamond
  }
  catch {
    // 失败时保留上次已知值，不归零，并暂停本轮后续读取。
    return false
  }
}

async function refreshIllustratedLevels(accountId: string) {
  const requestId = ++illustratedLevelRequestId
  try {
    // 新版后端只有一个快照接口：作物与超变两本图鉴在同一次请求里返回。
    await illustratedStore.fetchSnapshot(accountId)
    if (requestId !== illustratedLevelRequestId || accountId !== currentAccountId.value)
      return
    const snapshot = illustratedStore.snapshot
    illustratedLevels.value = {
      crop: snapshot.crop ? snapshot.crop.level : null,
      mutant: snapshot.mutant ? snapshot.mutant.level : null,
    }
  }
  catch {
    if (requestId === illustratedLevelRequestId)
      illustratedLevels.value = { crop: null, mutant: null }
  }
}

async function refresh(forceReloadLogs = false) {
  if (!currentAccountId.value)
    return

  // 牧场场景走 RanchOverview 自己的快照读取，这里不再拉农场 status / 背包，
  // 否则切到牧场后仍会按 10 秒节拍请求农场接口。
  if (isRanchScene.value)
    return

  const account = currentAccount.value
  if (!account)
    return

  // 首次加载、断线回退时走 HTTP；实时连接正常时优先依赖 WS 推送。
  if (!realtimeConnected.value) {
    await statusStore.fetchStatus(currentAccountId.value)
    await statusStore.fetchAccountLogs(currentAccountId.value)
  }

  if (forceReloadLogs || !realtimeConnected.value)
    await statusStore.fetchLogs(currentAccountId.value, { limit: 300 })

  await dashboardReads.refresh('poll')
}

function syncRealtimeAccount() {
  if (currentAccountId.value)
    statusStore.connectRealtime(currentAccountId.value)
}

function onLogFilterChange() {
  // 一级模块变了，二级选项已不适用：清掉旧选择再套用新筛选。
  if (filter.submodule && !submoduleOptions.value.some(option => option.value === filter.submodule))
    filter.submodule = ''
  pendingLogCount.value = 0
  restoreLogScroll()
}

function onLogSearchTrigger() {
  pendingLogCount.value = 0
  restoreLogScroll()
}

watch(currentAccountId, async (newId, oldId) => {
  if (oldId !== undefined && newId !== oldId) {
    statusStore.clearAccountScopedData()
    bagStore.clearBag()
    resetDashboardState()
  }
  syncRealtimeAccount()
  // 牧场场景由 RanchOverview 监听 currentAccountId 自行重读快照，这里不重复拉农场数据。
  if (isRanchScene.value)
    return
  await refresh(true)
  scrollToBottom()
})

// 首次就绪、换号、切回农场触发完整读取。网关恢复只补未完成项，避免慢图鉴触发反复刷新。
watch([dashboardAccount, gatewayBackoff], ([accountId], [previousId]) => {
  dashboardReads.cancel()
  if (accountId)
    void dashboardReads.refresh(accountId === previousId ? 'poll' : 'full')
}, { immediate: true })

onUnmounted(dashboardReads.dispose)

watch(() => JSON.stringify(status.value?.operations || {}), (next, prev) => {
  if (!realtimeConnected.value || next === prev || isRanchScene.value)
    return
  void dashboardReads.refresh('bag')
})

function onLogScroll(event: Event) {
  const element = event.target as HTMLElement
  if (!element)
    return
  autoScroll.value = element.scrollHeight - element.scrollTop - element.clientHeight < 50
  logScrollStates.set(getLogScrollStateKey(), { top: element.scrollTop, atBottom: autoScroll.value })
  if (autoScroll.value)
    pendingLogCount.value = 0
}

async function clearLogs() {
  if (!currentAccountId.value)
    return
  if (!window.confirm('确认清空当前账号的页面运行记录？此操作不会删除磁盘诊断日志。'))
    return

  clearingLogs.value = true
  try {
    const { data } = await api.delete('/api/logs')
    if (data?.ok) {
      toastStore.success('日志已清空')
      await refresh(true)
    }
    else {
      toastStore.error(`清空失败: ${data?.error || '未知错误'}`)
    }
  }
  catch (error: any) {
    const message = error?.response?.data?.error || error?.message || '请求失败'
    toastStore.error(`清空失败: ${message}`)
  }
  finally {
    clearingLogs.value = false
  }
}

watch(filteredLogs, (next, previous) => {
  nextTick(() => {
    if (logContainer.value && autoScroll.value) {
      logContainer.value.scrollTop = logContainer.value.scrollHeight
      pendingLogCount.value = 0
    }
    else if (next.length > (previous?.length || 0)) {
      pendingLogCount.value += next.length - (previous?.length || 0)
    }
  })
}, { deep: true })

function scrollToBottom() {
  nextTick(() => {
    if (logContainer.value)
      logContainer.value.scrollTop = logContainer.value.scrollHeight
    autoScroll.value = true
    pendingLogCount.value = 0
  })
}

onMounted(async () => {
  statusStore.setRealtimeLogsEnabled(true)
  syncRealtimeAccount()
  // 牧场总览自己读快照与牧场日志，这里不拉农场 status / 背包 / 图鉴。
  if (isRanchScene.value)
    return
  await refresh()
  scrollToBottom()
})

// 场景切换时补一次对应侧的数据：牧场侧由 RanchOverview 在挂载时自行读取，
// 但切回农场时该组件已卸载，需要在这里把农场数据重新拉起来。
watch(isRanchScene, async (ranch) => {
  if (ranch)
    return
  await refresh()
  scrollToBottom()
})

// Auto refresh fallback every 10s (WS 断开或启用筛选时回退 HTTP)
useIntervalFn(refresh, 10000)
// Countdown timer (250ms 采样单调时钟，避免 1s 定时器相位抖动造成跳秒/停顿；秒数未变时不触发 DOM 更新)
useIntervalFn(updateCountdowns, 250)
</script>

<style scoped src="@/styles/overview.css"></style>

<style scoped>
.log-header {
  container-type: inline-size;
}

.log-header__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.log-header__actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}

.log-header__filters {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}

.log-header__search,
.log-header__select {
  min-width: 0;
  width: 100%;
}

.log-toolbar-input :deep(.base-input) {
  height: 34px;
  min-height: 34px;
  padding-top: 0.25rem;
  padding-bottom: 0.25rem;
  font-size: 0.75rem;
}

.log-toolbar-input :deep(button) {
  height: 34px;
  width: 34px;
}

@container (min-width: 440px) {
  .log-header__filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (min-width: 580px) {
  .log-header__filters {
    grid-template-columns: minmax(0, 1.35fr) repeat(2, minmax(0, 1fr));
  }

  .log-header__grid.has-submodule .log-header__filters {
    grid-template-columns: minmax(0, 1.2fr) repeat(3, minmax(0, 1fr));
  }
}

@container (min-width: 760px) {
  .log-header__grid:not(.has-submodule) {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px 10px;
  }

  .log-header__grid:not(.has-submodule) .log-header__title {
    order: 1;
  }

  .log-header__grid:not(.has-submodule) .log-header__filters {
    order: 2;
    grid-column: auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .log-header__grid:not(.has-submodule) .log-header__actions {
    order: 3;
  }

  .log-header__grid:not(.has-submodule) .log-header__search {
    width: 168px;
    flex: 0 1 180px;
  }

  .log-header__grid:not(.has-submodule) .log-header__select {
    width: 120px;
    flex: 0 0 auto;
  }
}

@container (min-width: 900px) {
  .log-header__grid.has-submodule {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px 10px;
  }

  .log-header__grid.has-submodule .log-header__title {
    order: 1;
  }

  .log-header__grid.has-submodule .log-header__filters {
    order: 2;
    grid-column: auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .log-header__grid.has-submodule .log-header__actions {
    order: 3;
  }

  .log-header__grid.has-submodule .log-header__search {
    width: 156px;
    flex: 0 1 172px;
  }

  .log-header__grid.has-submodule .log-header__select {
    width: 116px;
    flex: 0 0 auto;
  }
}
</style>

<template>
  <RanchOverview v-if="isRanchScene" />
  <div v-else class="flex flex-auto flex-col gap-3 sm:gap-3.5">
    <div class="overview-band">
      <div class="overview-grid">
        <!-- 账号与农场状态 -->
        <section class="ov-card ov-account">
          <div class="ov-account__head">
            <div class="ov-avatar" :class="{ 'is-online': status?.connection?.connected }">
              <img v-if="avatarUrl && avatarUrl !== failedAvatar" :key="avatarUrl" :src="avatarUrl" alt="" @error="failedAvatar = avatarUrl">
              <span v-else class="i-carbon-user-avatar" />
              <i class="ov-avatar__dot" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="ov-account__name-row">
                <strong class="ov-account__name" :title="displayName">{{ displayName }}</strong>
                <span class="ov-level">农场 Lv.{{ status?.status?.level || 0 }}</span>
              </div>
              <div class="ov-presence">
                <span class="ov-presence__state" :class="status?.connection?.connected ? 'is-online' : 'is-offline'">
                  {{ status?.connection?.connected ? '在线' : currentStatusReady ? '离线' : '检查中' }}
                </span>
                <span class="ov-presence__pill">
                  <span class="i-carbon-time" />
                  {{ formatDuration(localUptime) }}
                </span>
                <span v-if="platformLabel" class="ov-presence__item">{{ platformLabel }}</span>
              </div>
            </div>
            <BaseButton variant="ghost" class="!h-8 !w-8 !px-0" :loading="refreshingLogs" title="刷新概览" aria-label="刷新概览" @click="refresh(true)">
              <span class="i-carbon-renew text-base" />
            </BaseButton>
          </div>

          <div class="ov-exp-stack">
            <div class="ov-exp">
              <div class="ov-exp__labels">
                <span class="ov-exp__title">
                  <span class="i-fas-bolt text-[var(--data-exp)]" />
                  农场经验 · Lv.{{ status?.status?.level || 0 }}
                </span>
                <span class="ov-exp__value">
                  {{ status?.levelProgress?.current || 0 }} / {{ status?.levelProgress?.needed || '?' }}
                  <b>{{ Math.round(getExpPercent(status?.levelProgress)) }}%</b>
                </span>
              </div>
              <div class="ov-exp__track">
                <div
                  class="ov-exp__bar"
                  :style="{ width: `${getExpPercent(status?.levelProgress)}%` }"
                />
              </div>
            </div>
          </div>

          <div class="ov-forecast-strip">
            <span class="ov-forecast-chip">
              <span class="i-carbon-growth text-[var(--theme-primary)]" />
              效率 {{ expRate }}
            </span>
            <span v-if="(status?.sessionExpGained || 0) > 0" class="ov-forecast-chip">
              <span class="i-fas-bolt text-[var(--data-exp)]" />
              本轮 +{{ formatCouponAmount(status?.sessionExpGained || 0) }} 经验
            </span>
            <span v-if="totalOperationsCount > 0" class="ov-forecast-chip ov-forecast-chip--muted">
              <span class="i-carbon-task-complete text-[var(--success)]" />
              今日动作 {{ totalOperationsCount }} 次
            </span>
            <span v-if="timeToLevel" class="ov-forecast-chip ov-forecast-chip--muted">
              <span class="i-carbon-hourglass" />
              {{ timeToLevel }}
            </span>
          </div>

          <div class="ov-account__foot">
            <span>本轮会话运行 <b>{{ formatDuration(localUptime) }}</b> · {{ status?.connection?.connected ? '实时推送已连接' : currentStatusReady ? '当前未连接游戏' : '正在同步连接状态' }}</span>
          </div>
        </section>

        <!-- 货币总览 -->
        <section class="ov-card ov-card--currency">
          <div class="ov-card__head">
            <h3 class="ov-card__title">
              <span class="i-carbon-wallet" aria-hidden="true" />
              货币总览
            </h3>
            <span class="ov-card__hint">农场资产</span>
          </div>
          <div class="currency-list">
            <div class="currency-row">
              <div class="currency-row__badge currency-row__badge--gold">
                <img src="/game-config/resource-icons/gold.png" alt="金币" class="currency-row__icon">
              </div>
              <div class="currency-row__body">
                <span class="currency-row__label">金币</span>
                <strong class="currency-row__value" :title="formatGoldAmount(status?.status?.gold || 0)">
                  {{ formatGoldAmount(status?.status?.gold || 0) }}
                </strong>
                <span
                  v-if="(status?.sessionGoldGained || 0) !== 0"
                  class="currency-row__delta"
                  :class="(status?.sessionGoldGained || 0) > 0 ? 'is-up' : 'is-down'"
                >
                  {{ (status?.sessionGoldGained || 0) > 0 ? '+' : '' }}{{ formatGoldAmount(status?.sessionGoldGained || 0) }}
                </span>
              </div>
            </div>

            <div class="currency-row">
              <div class="currency-row__badge currency-row__badge--coupon">
                <img src="/game-config/resource-icons/coupon.png" alt="点券" class="currency-row__icon">
              </div>
              <div class="currency-row__body">
                <span class="currency-row__label">点券</span>
                <strong class="currency-row__value" :title="formatCouponAmount(status?.status?.coupon || 0)">
                  {{ formatCouponAmount(status?.status?.coupon || 0) }}
                </strong>
                <span
                  v-if="(status?.sessionCouponGained || 0) !== 0"
                  class="currency-row__delta"
                  :class="(status?.sessionCouponGained || 0) > 0 ? 'is-up' : 'is-down'"
                >
                  {{ (status?.sessionCouponGained || 0) > 0 ? '+' : '' }}{{ formatCouponAmount(status?.sessionCouponGained || 0) }}
                </span>
              </div>
            </div>

            <div class="currency-row">
              <div class="currency-row__badge currency-row__badge--diamond">
                <img src="/game-config/resource-icons/diamond.png" alt="钻石" class="currency-row__icon">
              </div>
              <div class="currency-row__body">
                <span class="currency-row__label">钻石</span>
                <strong class="currency-row__value">
                  {{ diamondBalance === null ? '--' : formatCouponAmount(diamondBalance) }}
                </strong>
              </div>
            </div>

            <div class="currency-row">
              <div class="currency-row__badge currency-row__badge--bean">
                <img src="/game-config/resource-icons/gold-bean.png" alt="金豆豆" class="currency-row__icon">
              </div>
              <div class="currency-row__body">
                <span class="currency-row__label">金豆</span>
                <strong class="currency-row__value" :title="formatGoldBeanAmount(status?.status?.goldBean || 0)">
                  {{ formatGoldBeanAmount(status?.status?.goldBean || 0) }}
                </strong>
              </div>
            </div>
          </div>
        </section>

        <!-- 核心储备与图鉴 -->
        <section class="ov-card ov-card--stats">
          <div class="ov-card__head">
            <h3 class="ov-card__title">
              <span class="i-carbon-chart-bar" aria-hidden="true" />
              核心储备
            </h3>
            <span class="ov-card__hint">实时看板</span>
          </div>
          <div class="ov-tiles">
            <div class="ov-tile ov-tile--rich ov-tile--amber">
              <span class="ov-tile__label">
                <span class="ov-tile__badge">
                  <img src="/game-config/resource-icons/fertilizer-normal.png" alt="普通化肥">
                </span>
                普通化肥
              </span>
              <strong class="ov-tile__value">{{ formatBucketTime(fertilizerNormal) }}</strong>
            </div>
            <div class="ov-tile ov-tile--rich ov-tile--emerald">
              <span class="ov-tile__label">
                <span class="ov-tile__badge">
                  <img src="/game-config/resource-icons/fertilizer-organic.png" alt="有机化肥">
                </span>
                有机化肥
              </span>
              <strong class="ov-tile__value">{{ formatBucketTime(fertilizerOrganic) }}</strong>
            </div>
            <div class="ov-tile ov-tile--rich ov-tile--sky">
              <span class="ov-tile__label">
                <span class="ov-tile__badge">
                  <img src="/game-config/resource-icons/illustrated-crop.png" alt="作物图鉴">
                </span>
                作物图鉴
              </span>
              <strong class="ov-tile__value">Lv.{{ illustratedLevels.crop ?? '—' }}</strong>
            </div>
            <div class="ov-tile ov-tile--rich ov-tile--violet">
              <span class="ov-tile__label">
                <span class="ov-tile__badge">
                  <img src="/game-config/resource-icons/illustrated-mutant.png" alt="超变图鉴">
                </span>
                超变图鉴
              </span>
              <strong class="ov-tile__value">Lv.{{ illustratedLevels.mutant ?? '—' }}</strong>
            </div>
          </div>
        </section>
      </div>
    </div>

    <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(280px,1fr)] lg:flex-auto lg:items-stretch lg:gap-4">
      <div class="min-w-0 lg:relative lg:min-h-[320px]">
        <div class="ui-card-elevated flex flex-col p-3.5 sm:p-4 lg:absolute lg:inset-0">
          <div class="log-header mb-2.5 flex-none">
            <div class="log-header__grid" :class="{ 'has-submodule': submoduleOptions.length > 0 }">
              <h3 class="ui-card-title log-header__title shrink-0">
                <span class="i-carbon-document text-[var(--theme-primary)]" />
                <span>运行日志</span>
                <span class="ui-card-count">{{ visibleLogs.length }} 条</span>
              </h3>

              <div class="log-header__actions">
                <BaseButton
                  v-if="hasActiveLogFilter"
                  variant="ghost"
                  size="sm"
                  class="!h-[34px]"
                  @click="Object.assign(filter, { module: '', submodule: '', event: '', keyword: '' }); onLogFilterChange()"
                >
                  <div class="i-carbon-filter-remove mr-1" />
                  重置
                </BaseButton>
                <BaseButton
                  variant="secondary"
                  size="sm"
                  class="!h-[34px]"
                  :loading="refreshingLogs"
                  @click="refreshRuntimeLogs"
                >
                  <div class="i-carbon-renew mr-1" />
                  刷新
                </BaseButton>
                <BaseButton
                  variant="secondary"
                  size="sm"
                  class="!h-[34px]"
                  :loading="clearingLogs"
                  @click="clearLogs"
                >
                  <div class="i-carbon-trash-can mr-1" />
                  清空
                </BaseButton>
              </div>

              <div class="log-header__filters">
                <BaseInput
                  v-model="filter.keyword"
                  placeholder="搜索日志内容"
                  class="log-toolbar-input log-header__search"
                  clearable
                  @keyup.enter="onLogSearchTrigger"
                  @clear="onLogSearchTrigger"
                />

                <BaseSelect
                  v-model="filter.module"
                  size="sm"
                  :options="modules"
                  class="log-header__select"
                  @change="onLogFilterChange"
                />

                <BaseSelect
                  v-if="submoduleOptions.length"
                  v-model="filter.submodule"
                  size="sm"
                  :options="submoduleOptions"
                  class="log-header__select"
                  @change="onLogFilterChange"
                />

                <BaseSelect
                  v-model="filter.event"
                  size="sm"
                  :options="events"
                  class="log-header__select"
                  @change="onLogFilterChange"
                />
              </div>
            </div>
          </div>

          <div ref="logContainer" class="ui-subtle-panel relative max-h-[360px] min-h-[180px] overflow-x-hidden overflow-y-auto rounded-xl p-1.5 text-sm sm:p-2 lg:max-h-none lg:min-h-0 lg:flex-1" @scroll="onLogScroll">
            <div v-if="!visibleLogs.length" class="ov-empty">
              <span class="ov-empty__icon i-carbon-document-blank" />
              <div class="ov-empty__title">
                {{ hasActiveLogFilter ? '没有符合条件的日志' : '暂无日志' }}
              </div>
              <div class="ov-empty__desc">
                {{ hasActiveLogFilter ? '可以调整或重置筛选条件。' : '运行账号后，这里会持续追加巡查、种植、任务和出售记录。' }}
              </div>
            </div>
            <div
              v-for="log in visibleLogs"
              :key="log.id"
              class="grid grid-cols-1 mb-1 gap-x-2.5 gap-y-1 border rounded-lg px-3 py-2 transition-colors sm:grid-cols-[auto_1fr] sm:gap-y-0"
              :class="getLogRowClass(log)"
            >
              <span class="select-none whitespace-nowrap pt-0.5 text-xs text-[var(--text-3)] font-mono">{{ formatLogTimeRange(log) }}</span>
              <div class="min-w-0">
                <div class="flex flex-wrap items-start gap-1">
                  <span class="shrink-0 rounded px-1.5 py-0.5 text-xs font-bold" :class="getLogTagClass(log.tag)">{{ log.tag }}</span>
                  <span v-if="log.event && log.source !== 'account'" class="shrink-0 rounded bg-[color-mix(in_srgb,var(--theme-primary)_11%,transparent)] px-1.5 py-0.5 text-xs text-[var(--theme-primary)]">{{ getEventLabel(log.event) }}</span>
                  <span class="tabular min-w-0 break-words leading-6" :class="getLogMsgClass(log.tag)">{{ log.msg }}</span>
                  <span v-if="(log.repeatCount || 1) > 1" class="shrink-0 rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-xs text-[var(--text-2)] font-medium">×{{ log.repeatCount }}</span>
                </div>
              </div>
            </div>

            <button
              v-if="pendingLogCount"
              class="sticky bottom-2 left-1/2 z-10 flex items-center gap-1 rounded-full px-3 py-1.5 text-xs text-[var(--on-primary)] shadow-lg -translate-x-1/2"
              style="background: var(--theme-primary)"
              @click="scrollToBottom"
            >
              <div class="i-carbon-arrow-down" />
              {{ pendingLogCount }} 条新日志
            </button>
          </div>
        </div>
      </div>

      <div class="min-w-0 flex flex-col gap-3">
        <div class="ui-card flex shrink-0 flex-col gap-2.5 p-3.5">
          <div class="ui-card-head">
            <h3 class="ui-card-title">
              <span class="i-carbon-hourglass text-[var(--theme-primary)]" />
              <span>下次检查倒计时</span>
            </h3>
            <span class="ui-card-count">自动巡查</span>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <div class="min-w-0 flex flex-col items-center text-center">
              <div
                class="h-16 w-16 flex items-center justify-center rounded-full p-1"
                :style="getCountdownRingStyle(localNextFarmRemainSec, farmCountdownTotal, '#22c55e')"
              >
                <div class="h-full w-full flex flex-col items-center justify-center rounded-full bg-[var(--surface-1)]">
                  <div class="i-carbon-sprout text-lg text-green-500" />
                  <span class="mt-0.5 text-[11px] text-[var(--text-2)]">农场</span>
                </div>
              </div>
              <div class="tabular mt-1 w-full truncate text-xs text-[var(--text-1)] font-bold font-mono 2xl:text-sm" :title="nextFarmCheck">
                {{ nextFarmCheck }}
              </div>
            </div>
            <div class="min-w-0 flex flex-col items-center text-center">
              <div
                class="h-16 w-16 flex items-center justify-center rounded-full p-1"
                :style="helpDisabled ? getDisabledRingStyle() : getCountdownRingStyle(localNextHelpRemainSec, helpCountdownTotal, 'var(--theme-primary)')"
              >
                <div class="h-full w-full flex flex-col items-center justify-center rounded-full bg-[var(--surface-1)]" :class="helpDisabled ? 'opacity-45' : ''">
                  <div class="i-carbon-user-multiple text-lg text-[var(--theme-primary)]" />
                  <span class="mt-0.5 text-[11px] text-[var(--text-2)]">帮助</span>
                </div>
              </div>
              <div class="tabular mt-1 w-full flex items-center justify-center gap-1 text-xs font-bold font-mono 2xl:text-sm" :class="helpDisabled ? 'text-[var(--text-3)]' : 'text-[var(--text-1)]'" :title="nextHelpCheck">
                <div v-if="helpDisabled" class="i-carbon-power shrink-0 text-xs" />
                <span class="truncate">{{ nextHelpCheck }}</span>
              </div>
            </div>
            <div class="min-w-0 flex flex-col items-center text-center">
              <div
                class="h-16 w-16 flex items-center justify-center rounded-full p-1"
                :style="stealDisabled ? getDisabledRingStyle() : getCountdownRingStyle(localNextStealRemainSec, stealCountdownTotal, '#f97316')"
              >
                <div class="h-full w-full flex flex-col items-center justify-center rounded-full bg-[var(--surface-1)]" :class="stealDisabled ? 'opacity-45' : ''">
                  <div class="i-carbon-run text-lg text-orange-500" />
                  <span class="mt-0.5 text-[11px] text-[var(--text-2)]">偷菜</span>
                </div>
              </div>
              <div class="tabular mt-1 w-full flex items-center justify-center gap-1 text-xs font-bold font-mono 2xl:text-sm" :class="stealDisabled ? 'text-[var(--text-3)]' : 'text-[var(--text-1)]'" :title="nextStealCheck">
                <div v-if="stealDisabled" class="i-carbon-power shrink-0 text-xs" />
                <span class="truncate">{{ nextStealCheck }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="ui-card flex flex-1 flex-col gap-2.5 p-3.5">
          <div class="ui-card-head">
            <h3 class="ui-card-title">
              <span class="i-carbon-chart-column text-[var(--theme-primary)]" />
              <span>今日统计</span>
            </h3>
            <span class="ui-card-count">本轮累计</span>
          </div>
          <div v-if="currentAccountDisconnected" class="ov-empty ui-subtle-panel flex-1 justify-center rounded-xl">
            <span class="ov-empty__icon i-carbon-connection-signal-off" />
            <div class="ov-empty__title">账号未登录</div>
            <div class="ov-empty__desc">请先运行账号或检查网络连接。</div>
          </div>
          <div v-else-if="!Object.keys(filteredOperations).length" class="ov-empty ui-subtle-panel flex-1 justify-center rounded-xl">
            <span class="ov-empty__icon i-carbon-chart-column" />
            <div class="ov-empty__title">暂无主动作统计</div>
            <div class="ov-empty__desc">通常是刚启动、刚切换账号，或本轮巡查尚未完成。</div>
          </div>
          <div v-else class="ov-todo-grid">
            <div
              v-for="(val, key) in filteredOperations"
              :key="key"
              class="ov-todo-tile"
              :class="val > 0 ? 'ov-todo-tile--active' : 'ov-todo-tile--zero'"
            >
              <div class="ov-todo-tile__head">
                <span class="shrink-0 text-sm" :class="[getOpIcon(key), getOpColor(key)]" />
                <span class="truncate" :title="getOpName(key)">{{ getOpName(key) }}</span>
              </div>
              <strong class="ov-todo-tile__value">{{ val }}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
