<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import api from '@/api'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import TravelDogPriority from '@/components/settings/TravelDogPriority.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import {
  CHARITY_FLOWER_ACTIVITY_WINDOW,
  CHUANSHU_ACTIVITY_WINDOW,
  isWithinActivityWindowMs,
  MILK_TEA_ACTIVITY_WINDOW,
  MILK_TEA_BUSINESS_WINDOW,
  PET_DIARY_ACTIVITY_WINDOW,
  QINGMEI_ACTIVITY_WINDOW,
  RAIN_POEM_ACTIVITY_WINDOW,
  SHARE_REWARD_ACTIVITY_WINDOW,
  WISH_SIGN_ACTIVITY_WINDOW,
} from '@/constants/activity-windows'
import { useAccountStore } from '@/stores/account'
import { useFriendStore } from '@/stores/friend'
import { auditTravelWhitelist, cleanedTravelWhitelist, normalizeTravelWhitelist } from '@/utils/travel-whitelist.mjs'

const props = defineProps<{
  currentAccountId: string | number | null | undefined
  saving: boolean
}>()

const automation = defineModel<any>('automation', { required: true })

const qixiFriends = ref<Array<{ gid: number, name: string }>>([])
const SHOW_STAR_ACTIVITY = false
const SHOW_QIXI_ACTIVITY = false
const nowMs = ref(Date.now())
let nowTimer: ReturnType<typeof window.setInterval> | null = null

const showMilkTeaActivity = computed(() => isWithinActivityWindowMs(MILK_TEA_ACTIVITY_WINDOW, nowMs.value))
const showMilkTeaBusiness = computed(() => isWithinActivityWindowMs(MILK_TEA_BUSINESS_WINDOW, nowMs.value))
const milkTeaSettings = computed(() => [
  { key: 'mall_coupon_gift_buy', label: '自动购买点券礼包', detail: '买完奶茶点券礼包剩余限额，余额不足时跳过' },
  { key: 'milk_tea_cashier', label: '自动领取收益', detail: '领取店铺累计营业收益' },
  { key: 'milk_tea_wages', label: '自动领取工资', detail: '领取已结算的打工工资' },
  { key: 'milk_tea_share_daily', label: '自动领取每日快乐值', detail: '领取每日快乐值奖励' },
  { key: 'milk_tea_share_rewards', label: '自动领取快乐值奖励', detail: '领取已达成的快乐值档位奖励' },
  { key: 'milk_tea_fund_rewards', label: '自动领取成长基金奖励', detail: '仅领取已解锁且达到条件的奖励' },
  ...(showMilkTeaBusiness.value
    ? [
        { key: 'milk_tea_upgrade', label: '自动升级店铺', detail: '营业额达到要求后升级' },
        { key: 'milk_tea_craft', label: '自动制作奶茶', detail: '加工全部已解锁配方对应的果实' },
        { key: 'milk_tea_boost', label: '自动使用宣传喇叭', detail: '使用背包中已有的宣传喇叭' },
        { key: 'milk_tea_hire', label: '自动雇佣员工', detail: '按列表顺序选择首个符合类型的空闲好友' },
        { key: 'milk_tea_seed_buy', label: '自动购买已解锁种子', detail: '不使用钻石' },
      ]
    : []),
])

const showRainPoemActivity = computed(() => isWithinActivityWindowMs(RAIN_POEM_ACTIVITY_WINDOW, nowMs.value))
const showCharityFlowerActivity = computed(() => isWithinActivityWindowMs(CHARITY_FLOWER_ACTIVITY_WINDOW, nowMs.value))
const showPetDiaryActivity = computed(() => isWithinActivityWindowMs(PET_DIARY_ACTIVITY_WINDOW, nowMs.value))
const showWishSignActivity = computed(() => isWithinActivityWindowMs(WISH_SIGN_ACTIVITY_WINDOW, nowMs.value))
const showShareRewardActivity = computed(() => isWithinActivityWindowMs(SHARE_REWARD_ACTIVITY_WINDOW, nowMs.value))
const showChuanshuActivity = computed(() => isWithinActivityWindowMs(CHUANSHU_ACTIVITY_WINDOW, nowMs.value))
const showQingMeiActivity = computed(() => isWithinActivityWindowMs(QINGMEI_ACTIVITY_WINDOW, nowMs.value))

function countOn(keys: string[]): number {
  const auto = automation.value?.automation || {}
  return keys.filter(key => auto[key] === true).length
}

function countBadge(keys: string[]): string {
  const count = countOn(keys)
  return count > 0 ? `已开 ${count}/${keys.length} 项` : '未开启'
}

const dailyKeys = ['task', 'star_solar_claim']
const petKeys = ['pet_auto_feed', 'pet_auto_feed_use_coupon']
const qingmeiKeys = ['qingmei_auto_claim_seed', 'qingmei_auto_brew_sell', 'qingmei_auto_buy_coupon', 'qingmei_auto_buy_diamond']
const starKeys = ['star_passport_claim', 'star_record_claim']
const qixiKeys = ['qixi_dew_use', 'qixi_bridge_build', 'qixi_sachet_gift']
const rainPoemKeys = ['rain_poem_bottle_buy', 'rain_poem_weather_collect', 'rain_poem_summon_use', 'rain_poem_prank_use', 'rain_poem_research_unlock']
const charityKeys = ['charity_flower_share_claim', 'charity_flower_donate', 'charity_flower_reward_claim', 'charity_flower_public_fund_claim']
const wishSignKeys = ['wish_sign_draw', 'wish_sign_claim']
const shareRewardKeys = ['share_reward_share', 'share_reward_daily', 'share_reward_milestones']
const milkTeaKeys = computed(() => milkTeaSettings.value.map(item => item.key))
const petDiaryKeys = [
  'pet_diary_adopt',
  'pet_diary_feed',
  'pet_diary_draw',
  'pet_diary_story_claim',
  'pet_diary_seed_claim',
  'pet_diary_solar_claim',
  'pet_diary_treasure_open',
  'pet_diary_compensation_claim',
  'pet_diary_battle',
  'pet_diary_charm_equip',
]

function qixiPriority() {
  return Array.isArray(automation.value.automation.qixi_friend_priority) ? automation.value.automation.qixi_friend_priority : []
}
function toggleQixiFriend(gid: number) {
  const list = qixiPriority()
  automation.value.automation.qixi_friend_priority = list.includes(gid) ? list.filter((id: number) => id !== gid) : [...list, gid]
}
function moveQixiFriend(index: number, direction: number) {
  const list = [...qixiPriority()]
  const target = index + direction
  if (target < 0 || target >= list.length)
    return
  const currentValue = list[index]
  list[index] = list[target]
  list[target] = currentValue
  automation.value.automation.qixi_friend_priority = list
}
function friendName(gid: number) {
  return (qixiFriends.value || []).find(item => item.gid === gid)?.name || `好友 ${gid}`
}
async function loadQixiFriends() {
  // 活动已结束、模块被常量关闭时不发请求，避免设置页弹无关的失败提示。
  if (!SHOW_QIXI_ACTIVITY || !props.currentAccountId)
    return
  try {
    const { data } = await api.get('/api/friends', {
      headers: { 'x-account-id': props.currentAccountId },
      skipErrorToast: true,
    } as any)
    qixiFriends.value = (Array.isArray(data?.data) ? data.data : [])
      .map((friend: any) => ({ gid: Number(friend?.gid), name: String(friend?.name || friend?.nickname || '') }))
      .filter((friend: any) => Number.isFinite(friend.gid) && friend.gid > 0)
  }
  catch {
    qixiFriends.value = []
  }
}

// ==================== 同游白名单（宠物旅行） ====================
const friendStore = useFriendStore()
const { friends: friendList } = storeToRefs(friendStore)
const travelFriendFilter = ref('')
const travelFriendLoading = ref(false)
const travelFriendError = ref('')
const travelAvatarErrors = ref<Set<string>>(new Set())
const accountStore = useAccountStore()
const travelFriendAccountId = computed(() => String(props.currentAccountId || ''))

/** 只认属于当前账号的好友列表：friendStore 是全局单例，切号后旧账号的列表不能拿来给新账号勾选/审计。 */
const travelFriendsForAccount = computed(() => (
  travelFriendAccountId.value && friendStore.friendsAccountId === travelFriendAccountId.value
    ? (friendList.value || [])
    : []
))
const travelFriendChoices = computed(() => travelFriendsForAccount.value.map((friend: any) => {
  const uid = String(friend?.gid ?? '')
  const name = String(friend?.name || '').trim() || `GID:${uid}`
  return { uid, name, avatarUrl: String(friend?.avatarUrl || '') }
}).filter(item => /^[1-9]\d{4,19}$/.test(item.uid)))
const filteredTravelFriends = computed(() => {
  const keyword = travelFriendFilter.value.trim().toLowerCase()
  return keyword ? travelFriendChoices.value.filter(item => `${item.name}${item.uid}`.toLowerCase().includes(keyword)) : travelFriendChoices.value
})
/** 当前账号自己的 gid（来自 /api/accounts 的运行时状态；读不到时为空，后端仍会按登录态剔除自己）。 */
const travelSelfGid = computed(() => String(accountStore.currentAccount?.gid ?? '').trim())
/** 好友列表是否已属于当前账号且非空：为空可能只是读取失败，不能据此把白名单条目误判成「已不是好友」。 */
const travelFriendListReady = computed(() => !!travelFriendAccountId.value
  && friendStore.friendsAccountId === travelFriendAccountId.value
  && travelFriendChoices.value.length > 0)
const travelFriendUids = computed(() => travelFriendChoices.value.map(item => item.uid))
const travelInviteAudit = computed(() => auditTravelWhitelist(whitelist('invite'), travelFriendUids.value, travelSelfGid.value, travelFriendListReady.value))
const travelAcceptAudit = computed(() => auditTravelWhitelist(whitelist('accept'), travelFriendUids.value, travelSelfGid.value, travelFriendListReady.value))
const travelInvalidCount = computed(() => travelInviteAudit.value.invalidCount + travelAcceptAudit.value.invalidCount)
/** 失效条目的来源说明：自己的 gid（不能邀请/接受自己）与已不在当前好友列表的 uid。 */
const travelStaleHint = computed(() => {
  const parts: string[] = []
  const selfCount = travelInviteAudit.value.self.length + travelAcceptAudit.value.self.length
  const nonFriendCount = travelInviteAudit.value.nonFriends.length + travelAcceptAudit.value.nonFriends.length
  if (selfCount)
    parts.push(`自己的 ID${travelSelfGid.value ? `（${travelSelfGid.value}）` : ''} ${selfCount} 处`)
  if (nonFriendCount)
    parts.push(`已不在当前好友列表的 uid ${nonFriendCount} 条`)
  return parts.join('、')
})

function whitelist(kind: 'invite' | 'accept'): string[] {
  const key = kind === 'invite' ? 'travel_auto_invite_uids' : 'travel_auto_accept_uids'
  return Array.isArray(automation.value?.automation?.[key]) ? automation.value.automation[key] : []
}
function isWhitelisted(kind: 'invite' | 'accept', uid: string): boolean {
  return whitelist(kind).includes(uid)
}
function toggleWhitelist(kind: 'invite' | 'accept', uid: string, checked: boolean): void {
  const key = kind === 'invite' ? 'travel_auto_invite_uids' : 'travel_auto_accept_uids'
  const next = normalizeTravelWhitelist(whitelist(kind)).filter(item => item !== uid)
  if (checked)
    next.push(uid)
  automation.value.automation[key] = next
}
/** 批量只作用于当前筛选结果，不会把筛掉的人也顺手勾上。 */
function selectWhitelist(kind: 'invite' | 'accept', checked: boolean): void {
  const visible = filteredTravelFriends.value.map(item => item.uid)
  const key = kind === 'invite' ? 'travel_auto_invite_uids' : 'travel_auto_accept_uids'
  const current = normalizeTravelWhitelist(whitelist(kind))
  automation.value.automation[key] = checked
    ? [...new Set([...current, ...visible])]
    : current.filter(uid => !visible.includes(uid))
}
/** 清理失效条目：去掉自己与已不在好友列表里的 uid。好友列表没读到时不按「非好友」清理，只剔自己。 */
function cleanInvalidWhitelist(): void {
  const self = travelSelfGid.value
  for (const kind of ['invite', 'accept'] as const) {
    const key = kind === 'invite' ? 'travel_auto_invite_uids' : 'travel_auto_accept_uids'
    const current = whitelist(kind)
    const next = travelFriendListReady.value
      ? cleanedTravelWhitelist(current, travelFriendUids.value, self)
      : normalizeTravelWhitelist(current).filter(uid => !(self && self !== '0' && uid === self))
    if (next.length !== current.length || next.some((uid, index) => uid !== current[index]))
      automation.value.automation[key] = next
  }
}
function markTravelAvatarError(uid: string): void {
  travelAvatarErrors.value = new Set([...travelAvatarErrors.value, uid])
}
async function reloadTravelFriends(forceSync = false): Promise<void> {
  const accountId = String(props.currentAccountId || '')
  if (!accountId) {
    travelFriendError.value = '请先选择账号'
    return
  }
  travelFriendLoading.value = true
  travelFriendError.value = ''
  try {
    const result = await friendStore.fetchFriends(accountId, forceSync)
    if (!result?.ok)
      travelFriendError.value = result?.error || '读取好友列表失败'
    else if (!travelFriendChoices.value.length)
      travelFriendError.value = '好友列表为空，确认该账号已登录后再刷新'
  }
  catch (error: any) {
    travelFriendError.value = error?.message || '读取好友列表失败'
  }
  finally {
    travelFriendLoading.value = false
  }
}

onMounted(() => {
  loadQixiFriends()
  nowTimer = window.setInterval(() => {
    nowMs.value = Date.now()
  }, 60000)
})
onUnmounted(() => {
  if (nowTimer)
    window.clearInterval(nowTimer)
})
watch(() => props.currentAccountId, loadQixiFriends)
watch([travelFriendAccountId, () => automation.value?.automation?.travel_auto_enabled], () => {
  if (!automation.value?.automation?.travel_auto_enabled)
    return
  if (friendStore.friendsAccountId !== travelFriendAccountId.value)
    void reloadTravelFriends()
}, { immediate: true })
</script>

<template>
  <div class="space-y-4">
    <!-- 日常任务 -->
    <SettingsSection
      id="activity-daily"
      title="日常任务"
      subtitle="自动完成并领取每日日常任务奖励"
      icon="i-carbon-task"
      tone="green"
      collapsible
      always-visible
      :active="countOn(dailyKeys) > 0"
      :badge="countBadge(dailyKeys)"
    >
      <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动完成日常任务</span>
          <BaseSwitch v-model="automation.automation.task" class="shrink-0" :disabled="saving" aria-label="自动完成日常任务" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取节令小札奖励</span>
          <BaseSwitch v-model="automation.automation.star_solar_claim" class="shrink-0" :disabled="saving" aria-label="自动领取节令小札奖励" />
        </div>
      </div>
    </SettingsSection>

    <!-- 宠物看护 -->
    <SettingsSection
      id="activity-pet"
      title="宠物看护"
      subtitle="看护剩余时长不足目标天数时自动补狗粮：背包优先，不足时按允许的币种买 1 份"
      icon="i-carbon-favorite"
      tone="amber"
      collapsible
      :default-collapsed="countOn(petKeys) === 0"
      :active="countOn(petKeys) > 0"
      :badge="countBadge(petKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">看护不足时自动买狗粮并喂食</span>
            <BaseSwitch v-model="automation.automation.pet_auto_feed" class="shrink-0" aria-label="看护不足时自动买狗粮并喂食" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">允许用点券购买狗粮</span>
            <BaseSwitch v-model="automation.automation.pet_auto_feed_use_coupon" class="shrink-0" aria-label="允许用点券购买狗粮" />
          </div>
        </div>
        <div v-if="automation.automation.pet_auto_feed" class="border-t border-gray-100 pt-3 space-y-2 dark:border-gray-700/60">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseInput
              v-model.number="automation.automation.pet_auto_feed_target_days"
              label="目标看护时长（天）"
              type="number"
              min="1"
              max="30"
              step="1"
            />
          </div>
          <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
            默认只使用金币购买狗粮。打开「允许用点券购买狗粮」后才会花点券（1002），同档次优先点券；点券买的是 1/3/5 天组合包（共 9 天），触发时会把背包里可用狗粮一次全部喂完（不按缺口截断，仍受 30 天上限约束）。钻石与币种未确认的商品一律不买，余额不足直接跳过。没有上场犬只时不喂食。
          </p>
        </div>
      </div>
    </SettingsSection>

    <!-- 琼酿换万金 -->
    <SettingsSection
      v-if="showQingMeiActivity"
      id="activity-qingmei"
      title="琼酿换万金"
      subtitle="每日领取黑布林种子，自动投入全部黑布林酿制紫琼酿并分享出售；仅在活动有效期内显示"
      icon="i-carbon-gift"
      tone="violet"
      collapsible
      :default-collapsed="countOn(qingmeiKeys) === 0"
      :active="countOn(qingmeiKeys) > 0"
      :badge="countBadge(qingmeiKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取每日黑布林种子</span>
            <BaseSwitch v-model="automation.automation.qingmei_auto_claim_seed" class="shrink-0" aria-label="自动领取每日黑布林种子" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动酿造并分享出售</span>
            <BaseSwitch v-model="automation.automation.qingmei_auto_brew_sell" class="shrink-0" aria-label="自动酿造并分享出售" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动用点券购买每日限购黑布林礼包</span>
            <BaseSwitch v-model="automation.automation.qingmei_auto_buy_coupon" class="shrink-0" aria-label="自动用点券购买每日限购黑布林礼包" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动用钻石购买永久限购黑布林礼包</span>
            <BaseSwitch v-model="automation.automation.qingmei_auto_buy_diamond" class="shrink-0" aria-label="自动用钻石购买永久限购黑布林礼包" />
          </div>
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          特惠商城活动礼包：点券礼包每份 60 点券（每日限购 1 次）、钻石礼包每份 60 钻石（永久限购 6 次），每份含黑布林种子 ×12。两项都会消耗付费货币，默认关闭；只购买实时目录显示可购且限购未满的礼包，价格、余额与限购以后端实时校验为准，失败当天不再重试，活动结束后自动关闭。
        </p>
      </div>
    </SettingsSection>

    <!-- 川蜀纪行 · 宠物旅行 -->
    <SettingsSection
      v-if="showChuanshuActivity"
      id="activity-chuanshu"
      title="川蜀纪行 · 宠物旅行"
      subtitle="领奖、出游与看护换岗；仅在活动有效期内显示，活动结束后不再排程"
      icon="i-carbon-events"
      tone="violet"
      collapsible
      :default-collapsed="automation.automation.travel_auto_enabled !== true"
      :active="automation.automation.travel_auto_enabled === true"
      :badge="automation.automation.travel_auto_enabled === true ? '已开启' : '未开启'"
    >
      <template #extra>
        <span
          v-if="automation.automation.travel_auto_enabled"
          class="hidden rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600 sm:inline-block dark:bg-gray-700 dark:text-gray-300"
        >
          {{ automation.automation.travel_auto_start_trip === false ? '川蜀纪行·宠物旅行（仅接受同游邀请）' : '川蜀纪行·宠物旅行' }}
        </span>
        <BaseSwitch v-model="automation.automation.travel_auto_enabled" label="开启宠物旅行自动化" />
      </template>

      <div v-if="automation.automation.travel_auto_enabled" class="space-y-4">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取信件奖励</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_letter" class="shrink-0" aria-label="自动领取信件奖励" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取游历结算</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_settle" class="shrink-0" aria-label="自动领取游历结算" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取川蜀战令</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_pass" class="shrink-0" aria-label="自动领取川蜀战令" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取初始道具（见面礼）</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_initial" class="shrink-0" aria-label="自动领取初始道具（见面礼）" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动收取好友赠送的明信片</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_card" class="shrink-0" aria-label="自动收取好友赠送的明信片" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取图鉴进度奖励</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_book_progress" class="shrink-0" aria-label="自动领取图鉴进度奖励" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动激活收集到的文创藏品</span>
            <BaseSwitch v-model="automation.automation.travel_auto_activate_collection" class="shrink-0" aria-label="自动激活收集到的文创藏品" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取藏品评分奖励</span>
            <BaseSwitch v-model="automation.automation.travel_auto_claim_collection_score" class="shrink-0" aria-label="自动领取藏品评分奖励" />
          </div>
        </div>

        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          图鉴进度与藏品评分奖励每 30 分钟检查一次，达标就领、已领档位不重复领；文创藏品只点亮到 1 星，后续升星仍需在「个人 → 宠物 → 旅行 → 旅行纪念」手动确认材料。
        </p>

        <div class="border-t border-gray-100 pt-3.5 space-y-3 dark:border-gray-700/60">
          <div>
            <BaseSwitch v-model="automation.automation.travel_auto_start_trip" label="自动出发（自己带行囊出游）" />
            <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              关闭后不主动自己出游，只接受下面白名单里好友的同游邀请；需同时开启「自动接受指定好友的同游邀请」并勾选好友。关闭期间不会自动买食物，领取类动作照常执行。
            </p>
          </div>
          <div class="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
            <BaseSwitch v-model="automation.automation.travel_auto_guard_swap" label="看护换岗" />
            <BaseSwitch v-model="automation.automation.travel_auto_buy_food" label="缺货时自动买食物" />
          </div>
          <div v-if="automation.automation.travel_auto_buy_food" class="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <BaseSwitch v-model="automation.automation.travel_auto_buy_allow_gold" label="允许金币" />
            <BaseSwitch v-model="automation.automation.travel_auto_buy_allow_coupon" label="允许点券" />
            <BaseSwitch v-model="automation.automation.travel_auto_buy_allow_diamond" label="允许钻石" />
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseInput
              v-model.number="automation.automation.travel_auto_food_count"
              label="每次携带食物份数（1~9）"
              type="number"
              min="1"
              max="9"
              hint="默认 1 份；实际不超过所选食物的可携带上限，库存不足且允许自动购买时按差额补买。"
            />
            <BaseInput
              v-model.number="automation.automation.travel_auto_toy_count"
              label="每次携带玩具份数（0~9）"
              type="number"
              min="0"
              max="9"
              hint="默认 1 份；0 表示不带玩具，实际不超过食物份数与玩具库存。"
            />
          </div>
        </div>

        <div class="border-t border-gray-100 pt-3 dark:border-gray-700/60">
          <TravelDogPriority v-model="automation.automation" />
        </div>

        <!-- 同游邀请：默认关，必须先勾好友，空列表谁都不处理 -->
        <div class="travel-whitelist">
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <BaseSwitch v-model="automation.automation.travel_auto_invite" label="自动邀请指定好友同游" />
            <BaseSwitch v-model="automation.automation.travel_auto_accept_invite" label="自动接受指定好友的同游邀请" />
          </div>
          <div class="travel-whitelist__head">
            <div class="travel-whitelist__title">
              <span class="travel-whitelist__name">同游白名单</span>
              <span class="travel-whitelist__hint">不勾 = 谁都不邀请 / 不接受</span>
            </div>
            <input v-model="travelFriendFilter" class="travel-whitelist__search" placeholder="搜昵称或 ID" type="search" aria-label="搜昵称或 ID">
            <div class="travel-whitelist__tools">
              <span class="travel-whitelist__count" title="只统计当前好友列表里、且不是自己的条目；失效条目不计入">邀请 {{ travelInviteAudit.valid.length }} · 接受 {{ travelAcceptAudit.valid.length }}</span>
              <button type="button" class="travel-whitelist__link" :disabled="travelFriendLoading" @click="reloadTravelFriends(true)">
                {{ travelFriendLoading ? '刷新中…' : '刷新好友' }}
              </button>
            </div>
          </div>
          <div v-if="travelInvalidCount > 0" class="travel-whitelist__stale">
            <span class="travel-whitelist__stale-text">
              白名单里另有 {{ travelInvalidCount }} 条不会生效：{{ travelStaleHint }}
            </span>
            <button type="button" class="travel-whitelist__link" @click="cleanInvalidWhitelist">
              清理无效条目
            </button>
          </div>
          <p v-if="travelFriendError" class="mt-2 text-xs text-rose-500 leading-5 dark:text-rose-400">
            {{ travelFriendError }}
          </p>
          <p v-else-if="!travelFriendChoices.length" class="mt-2 text-xs text-gray-500 leading-5 dark:text-gray-400">
            没有读到好友列表。确认该账号已连接后点「刷新好友」。
          </p>
          <div v-else class="travel-whitelist__table">
            <div class="travel-whitelist__row travel-whitelist__row--head">
              <span class="travel-whitelist__col-who">
                <span>好友</span>
                <em v-if="filteredTravelFriends.length !== travelFriendChoices.length">{{ filteredTravelFriends.length }} / {{ travelFriendChoices.length }}</em>
              </span>
              <span class="travel-whitelist__col-act" :class="{ 'is-on': automation.automation.travel_auto_invite }">邀请</span>
              <span class="travel-whitelist__col-act" :class="{ 'is-on': automation.automation.travel_auto_accept_invite }">接受</span>
            </div>
            <div class="travel-whitelist__body">
              <div
                v-for="option in filteredTravelFriends"
                :key="option.uid"
                class="travel-whitelist__row"
                :class="{ 'is-picked': isWhitelisted('invite', option.uid) || isWhitelisted('accept', option.uid) }"
              >
                <div class="travel-whitelist__who" :title="`${option.name}（${option.uid}）`">
                  <img
                    v-if="option.avatarUrl && !travelAvatarErrors.has(option.uid)"
                    class="travel-whitelist__avatar"
                    :src="option.avatarUrl"
                    alt=""
                    loading="lazy"
                    @error="markTravelAvatarError(option.uid)"
                  >
                  <span v-else class="travel-whitelist__avatar is-empty">{{ option.name.slice(0, 1) }}</span>
                  <span class="travel-whitelist__nick">{{ option.name }}</span>
                  <span class="travel-whitelist__uid">{{ option.uid }}</span>
                </div>
                <span class="travel-whitelist__col-act">
                  <input
                    type="checkbox"
                    :checked="isWhitelisted('invite', option.uid)"
                    :aria-label="`邀请 ${option.name} 同游`"
                    @change="toggleWhitelist('invite', option.uid, ($event.target as HTMLInputElement).checked)"
                  >
                </span>
                <span class="travel-whitelist__col-act">
                  <input
                    type="checkbox"
                    :checked="isWhitelisted('accept', option.uid)"
                    :aria-label="`接受 ${option.name} 的同游邀请`"
                    @change="toggleWhitelist('accept', option.uid, ($event.target as HTMLInputElement).checked)"
                  >
                </span>
              </div>
              <p v-if="!filteredTravelFriends.length" class="travel-whitelist__empty">
                没有匹配「{{ travelFriendFilter }}」的好友
              </p>
            </div>
          </div>
          <div v-if="travelFriendChoices.length" class="travel-whitelist__bulk">
            <span class="travel-whitelist__bulk-label">邀请</span>
            <button type="button" class="travel-whitelist__link" @click="selectWhitelist('invite', true)">
              全选
            </button>
            <button type="button" class="travel-whitelist__link" @click="selectWhitelist('invite', false)">
              清空
            </button>
            <span class="travel-whitelist__bulk-label">接受</span>
            <button type="button" class="travel-whitelist__link" @click="selectWhitelist('accept', true)">
              全选
            </button>
            <button type="button" class="travel-whitelist__link" @click="selectWhitelist('accept', false)">
              清空
            </button>
            <span class="travel-whitelist__hint">批量只作用于当前筛选结果</span>
          </div>
          <p class="travel-whitelist__note">
            只有当前好友列表里、且不是自己的白名单条目会生效；邀请只在出发后 60 分钟内发出，且只发给「当前可邀请」的好友；已经发过、正在等对方响应的人不会重复邀请。接受邀请 = 带着邀请人的邀请码出发与好友结伴（游戏没有单独的「接受」接口），所以自己已经有宠物在旅行时不会接受。
          </p>
        </div>
      </div>
      <p v-else class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        开启后可配置旅行领奖、行囊携带、出行犬只优先级与同游白名单。
      </p>
    </SettingsSection>

    <!-- 心许千灯星垂野 -->
    <SettingsSection
      v-if="SHOW_STAR_ACTIVITY"
      id="activity-star"
      title="心许千灯星垂野"
      subtitle="千星游记与观星礼录领取"
      icon="i-carbon-star"
      tone="violet"
      collapsible
      :default-collapsed="countOn(starKeys) === 0"
      :active="countOn(starKeys) > 0"
      :badge="countBadge(starKeys)"
    >
      <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取千星游记</span>
          <BaseSwitch v-model="automation.automation.star_passport_claim" class="shrink-0" aria-label="领取千星游记" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取观星礼录</span>
          <BaseSwitch v-model="automation.automation.star_record_claim" class="shrink-0" aria-label="领取观星礼录" />
        </div>
      </div>
    </SettingsSection>

    <!-- 鹊桥寄情 -->
    <SettingsSection
      v-if="SHOW_QIXI_ACTIVITY"
      id="activity-qixi"
      title="鹊桥寄情"
      subtitle="灵露、鹊桥与香囊赠送"
      icon="i-carbon-favorite"
      tone="rose"
      collapsible
      :default-collapsed="countOn(qixiKeys) === 0"
      :active="countOn(qixiKeys) > 0"
      :badge="countBadge(qixiKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">使用鹊羽灵露</span>
            <BaseSwitch v-model="automation.automation.qixi_dew_use" class="shrink-0" aria-label="使用鹊羽灵露" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">驻建鹊桥</span>
            <BaseSwitch v-model="automation.automation.qixi_bridge_build" class="shrink-0" aria-label="驻建鹊桥" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">赠送鹊羽香囊</span>
            <BaseSwitch v-model="automation.automation.qixi_sachet_gift" class="shrink-0" aria-label="赠送鹊羽香囊" />
          </div>
        </div>

        <div v-if="automation.automation.qixi_sachet_gift" class="border-t border-gray-100 pt-3 space-y-3 dark:border-gray-700/70">
          <div class="text-sm font-medium">
            香囊好友优先级
          </div>
          <div v-for="(gid, index) in qixiPriority()" :key="gid" class="flex items-center gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm dark:bg-gray-900/40">
            <span class="w-6 text-gray-400">{{ Number(index) + 1 }}</span>
            <span class="flex-1">{{ friendName(Number(gid)) }}</span>
            <button :disabled="Number(index) === 0" @click="moveQixiFriend(Number(index), -1)">
              ↑
            </button>
            <button :disabled="Number(index) === qixiPriority().length - 1" @click="moveQixiFriend(Number(index), 1)">
              ↓
            </button>
            <button class="text-red-500" @click="toggleQixiFriend(Number(gid))">
              ×
            </button>
          </div>
          <div class="flex flex-wrap gap-2">
            <button v-for="friend in qixiFriends.filter(item => !qixiPriority().includes(item.gid))" :key="friend.gid" class="border rounded-full px-3 py-1.5 text-xs" @click="toggleQixiFriend(friend.gid)">
              + {{ friend.name }}
            </button>
          </div>
        </div>
      </div>
    </SettingsSection>

    <!-- 雨落成诗 -->
    <SettingsSection
      v-if="showRainPoemActivity"
      id="activity-rain-poem"
      title="雨落成诗"
      subtitle="天气采集、雷雨召唤与气象研究"
      icon="i-carbon-rain"
      tone="sky"
      collapsible
      :default-collapsed="countOn(rainPoemKeys) === 0"
      :active="countOn(rainPoemKeys) > 0"
      :badge="countBadge(rainPoemKeys)"
    >
      <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">购买天气采集瓶</span>
          <BaseSwitch v-model="automation.automation.rain_poem_bottle_buy" class="shrink-0" aria-label="购买天气采集瓶" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">采集好友雷雨</span>
          <BaseSwitch v-model="automation.automation.rain_poem_weather_collect" class="shrink-0" aria-label="采集好友雷雨" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">使用雷雨召唤瓶</span>
          <BaseSwitch v-model="automation.automation.rain_poem_summon_use" class="shrink-0" aria-label="使用雷雨召唤瓶" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">使用青蛙与乌云使坏瓶</span>
          <BaseSwitch v-model="automation.automation.rain_poem_prank_use" class="shrink-0" aria-label="使用青蛙与乌云使坏瓶" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">解锁气象研究</span>
          <BaseSwitch v-model="automation.automation.rain_poem_research_unlock" class="shrink-0" aria-label="解锁气象研究" />
        </div>
      </div>
    </SettingsSection>

    <!-- 公益小红花 -->
    <SettingsSection
      v-if="showCharityFlowerActivity"
      id="activity-charity-flower"
      title="公益小红花"
      subtitle="分享奖励、爱心捐赠、档位奖励与公益金"
      icon="i-carbon-favorite"
      tone="rose"
      collapsible
      :default-collapsed="countOn(charityKeys) === 0"
      :active="countOn(charityKeys) > 0"
      :badge="countBadge(charityKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取每日分享奖励</span>
            <BaseSwitch v-model="automation.automation.charity_flower_share_claim" class="shrink-0" aria-label="领取每日分享奖励" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">送出全部爱心</span>
            <BaseSwitch v-model="automation.automation.charity_flower_donate" class="shrink-0" aria-label="送出全部爱心" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取爱心档位奖励</span>
            <BaseSwitch v-model="automation.automation.charity_flower_reward_claim" class="shrink-0" aria-label="领取爱心档位奖励" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取并送出 1 元公益金</span>
            <BaseSwitch v-model="automation.automation.charity_flower_public_fund_claim" class="shrink-0" aria-label="领取并送出 1 元公益金" />
          </div>
        </div>
        <p class="text-xs text-amber-600 leading-5 dark:text-amber-400">
          该开关会执行真实的 1 元公益助力，每个角色活动期仅一次；仅在官方状态可领取且账号已同意腾讯公益平台协议时执行。
        </p>
      </div>
    </SettingsSection>

    <!-- 秋祈良愿 -->
    <SettingsSection
      v-if="showWishSignActivity"
      id="activity-wish-sign"
      title="秋祈良愿"
      subtitle="每日祈愿和领取好运奖励。烟花可在个人背包使用"
      icon="i-carbon-star"
      tone="amber"
      collapsible
      :default-collapsed="countOn(wishSignKeys) === 0"
      :active="countOn(wishSignKeys) > 0"
      :badge="countBadge(wishSignKeys)"
    >
      <template #extra>
        <span class="hidden rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600 sm:inline-block dark:bg-gray-700 dark:text-gray-300">
          2026-09-24 00:00 — 2026-10-07 23:59
        </span>
      </template>

      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动祈愿</span>
            <BaseSwitch v-model="automation.automation.wish_sign_draw" class="shrink-0" aria-label="自动祈愿" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取祈愿奖励</span>
            <BaseSwitch v-model="automation.automation.wish_sign_claim" class="shrink-0" aria-label="自动领取祈愿奖励" />
          </div>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseSelect
            v-model="automation.automation.wish_sign_choice"
            label="自动祈愿方向"
            :options="[
              { label: '财运', value: 1 }, { label: '感情', value: 2 }, { label: '前程', value: 3 },
              { label: '生活', value: 4 }, { label: '农耕', value: 5 }, { label: '人际', value: 6 },
            ]"
          />
        </div>
      </div>
    </SettingsSection>

    <!-- 快乐不独享 -->
    <SettingsSection
      v-if="showShareRewardActivity"
      id="activity-share-reward"
      title="快乐不独享"
      subtitle="自动分享领取首次分享快乐值，无需好友点击；自动领取每日快乐值和已达成的档位奖励"
      icon="i-carbon-share"
      tone="orange"
      collapsible
      :default-collapsed="countOn(shareRewardKeys) === 0"
      :active="countOn(shareRewardKeys) > 0"
      :badge="countBadge(shareRewardKeys)"
    >
      <template #extra>
        <span class="hidden rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-600 sm:inline-block dark:bg-gray-700 dark:text-gray-300">
          2026-09-24 00:00 — 2026-10-12 23:59
        </span>
      </template>

      <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动分享</span>
          <BaseSwitch v-model="automation.automation.share_reward_share" class="shrink-0" aria-label="自动分享" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取每日快乐值</span>
          <BaseSwitch v-model="automation.automation.share_reward_daily" class="shrink-0" aria-label="自动领取每日快乐值" />
        </div>
        <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
          <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取档位奖励</span>
          <BaseSwitch v-model="automation.automation.share_reward_milestones" class="shrink-0" aria-label="自动领取档位奖励" />
        </div>
      </div>
    </SettingsSection>

    <!-- 奶茶热销中 -->
    <SettingsSection
      v-if="showMilkTeaActivity"
      id="activity-milk-tea"
      title="奶茶热销中"
      subtitle="奶茶店铺收益领取、制作加工、雇佣员工与活动礼包"
      icon="i-carbon-cafe"
      tone="amber"
      collapsible
      :default-collapsed="countOn(milkTeaKeys) === 0"
      :active="countOn(milkTeaKeys) > 0"
      :badge="countBadge(milkTeaKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div
            v-for="setting in milkTeaSettings"
            :key="setting.key"
            class="min-w-0 flex items-center justify-between gap-4 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35"
          >
            <div class="min-w-0">
              <div :id="`milk-tea-setting-${setting.key}`" class="text-sm text-gray-800 font-medium leading-5 dark:text-gray-200">
                {{ setting.label }}
              </div>
              <p class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
                {{ setting.detail }}
              </p>
            </div>
            <BaseSwitch v-model="automation.automation[setting.key]" class="shrink-0" :aria-labelledby="`milk-tea-setting-${setting.key}`" />
          </div>
        </div>
        <div v-if="showMilkTeaBusiness" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseSelect
            v-model="automation.automation.milk_tea_hire_duration"
            label="雇佣时长"
            :options="[
              { label: '4 小时', value: 1 },
              { label: '12 小时', value: 2 },
              { label: '24 小时', value: 3 },
            ]"
          />
          <BaseSelect
            v-model="automation.automation.milk_tea_hire_talent"
            label="雇佣类型"
            :options="[
              { label: '任意好友', value: 0 },
              { label: '金牌销售', value: 9001 },
              { label: '金牌宣传', value: 9002 },
              { label: '金牌服务', value: 9003 },
              { label: '实习员工（默默搬砖）', value: 9004 },
            ]"
          />
        </div>
        <p v-if="showMilkTeaBusiness" class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          指定类型无空闲好友时，依次选择其他空闲好友、实习员工；均不可用则等待下次检查。时长或奶茶券不足时跳过。
        </p>
      </div>
    </SettingsSection>

    <!-- 萌宠成长日记 -->
    <SettingsSection
      v-if="showPetDiaryActivity"
      id="activity-pet-diary"
      title="萌宠成长日记"
      subtitle="比熊养成、爪印手记、宝藏护送与节令赠礼"
      icon="i-carbon-favorite"
      tone="violet"
      collapsible
      :default-collapsed="countOn(petDiaryKeys) === 0"
      :active="countOn(petDiaryKeys) > 0"
      :badge="countBadge(petDiaryKeys)"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领养并领取比熊</span>
            <BaseSwitch v-model="automation.automation.pet_diary_adopt" class="shrink-0" aria-label="领养并领取比熊" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动投喂（每日 16 次）</span>
            <BaseSwitch v-model="automation.automation.pet_diary_feed" class="shrink-0" aria-label="自动投喂（每日 16 次）" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动寻宝（每日 10 次）</span>
            <BaseSwitch v-model="automation.automation.pet_diary_draw" class="shrink-0" aria-label="自动寻宝（每日 10 次）" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取爪印手记奖励</span>
            <BaseSwitch v-model="automation.automation.pet_diary_story_claim" class="shrink-0" aria-label="领取爪印手记奖励" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取活动种子礼包</span>
            <BaseSwitch v-model="automation.automation.pet_diary_seed_claim" class="shrink-0" aria-label="领取活动种子礼包" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取节令赠礼</span>
            <BaseSwitch v-model="automation.automation.pet_diary_solar_claim" class="shrink-0" aria-label="领取节令赠礼" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">护送完成后开启宝藏</span>
            <BaseSwitch v-model="automation.automation.pet_diary_treasure_open" class="shrink-0" aria-label="护送完成后开启宝藏" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">领取夺宝补偿</span>
            <BaseSwitch v-model="automation.automation.pet_diary_compensation_claim" class="shrink-0" aria-label="领取夺宝补偿" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动好友夺宝</span>
            <BaseSwitch v-model="automation.automation.pet_diary_battle" class="shrink-0" aria-label="自动好友夺宝" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动选择锦囊（含免费刷新）</span>
            <BaseSwitch v-model="automation.automation.pet_diary_charm_equip" class="shrink-0" aria-label="自动选择锦囊（含免费刷新）" />
          </div>
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          投喂与寻宝消耗萌宠元气糕，元气糕来自收获活动作物，元气糕不足时自动跳过。锦囊只使用每日免费刷新额度，不消耗点券或钻石。
        </p>
        <p class="text-xs text-amber-600 leading-5 dark:text-amber-400">
          自动夺宝轮转检查好友并跳过好友黑名单，按初级、中级、高级顺序使用宝藏允许的已有挑战书，不自动购买。拾物小铺兑换仍需手动选择商品。
        </p>
      </div>
    </SettingsSection>
  </div>
</template>

<style scoped>
/* 同游白名单：一个好友一行、邀请 / 接受两列并排勾选。 */
.travel-whitelist {
  display: flex;
  flex-direction: column;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--ui-surface-soft) 78%, transparent);
}

.travel-whitelist__head {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px 10px;
  margin-top: 12px;
}

.travel-whitelist__title {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 8px;
  margin-right: auto;
}

.travel-whitelist__name {
  color: var(--ui-ink);
  font-size: 13px;
  font-weight: 600;
}

.travel-whitelist__hint {
  color: var(--ui-subtle);
  font-size: 11px;
  line-height: 16px;
}

.travel-whitelist__search {
  flex: 0 0 auto;
  width: 168px;
  padding: 5px 9px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 12px;
}
.travel-whitelist__search:focus,
.travel-whitelist__search:focus-visible {
  outline: none;
  border-color: var(--theme-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--theme-primary) 24%, transparent);
}

.travel-whitelist__tools {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.travel-whitelist__count {
  color: var(--ui-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.travel-whitelist__table {
  margin-top: 10px;
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
}

.travel-whitelist__body {
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.travel-whitelist__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 72px 72px;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 10px;
}

.travel-whitelist__row--head {
  min-height: 30px;
  border-bottom: 1px solid var(--ui-border);
  background: color-mix(in srgb, var(--ui-surface-soft) 70%, transparent);
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 600;
}

.travel-whitelist__col-who {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.travel-whitelist__col-who em {
  color: var(--ui-subtle);
  font-size: 11px;
  font-style: normal;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.travel-whitelist__col-act {
  display: flex;
  align-items: center;
  justify-content: center;
}

.travel-whitelist__row--head .travel-whitelist__col-act.is-on {
  color: var(--ui-primary);
}

.travel-whitelist__row:not(.travel-whitelist__row--head):hover {
  background: color-mix(in srgb, var(--ui-primary-soft) 45%, transparent);
}

.travel-whitelist__row.is-picked {
  background: color-mix(in srgb, var(--ui-primary-soft) 28%, transparent);
}

.travel-whitelist__who {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.travel-whitelist__avatar {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: var(--ui-surface-soft);
  object-fit: cover;
}

.travel-whitelist__avatar.is-empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 600;
}

.travel-whitelist__nick {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.travel-whitelist__uid {
  flex: 0 0 auto;
  color: var(--ui-subtle);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.travel-whitelist__empty {
  padding: 12px 10px;
  color: var(--ui-subtle);
  font-size: 12px;
}

.travel-whitelist__bulk {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}

.travel-whitelist__bulk-label {
  color: var(--ui-muted);
  font-size: 11px;
}

.travel-whitelist__link {
  padding: 0;
  border: none;
  background: none;
  color: var(--ui-primary);
  cursor: pointer;
  font-size: 11px;
}

.travel-whitelist__link:hover {
  text-decoration: underline;
}

.travel-whitelist__link:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
}

.travel-whitelist__bulk .travel-whitelist__hint {
  margin-left: 4px;
}

.travel-whitelist__note {
  margin-top: 8px;
  color: var(--ui-muted);
  font-size: 11px;
  line-height: 18px;
}

.travel-whitelist__stale {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-top: 8px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, #b4762b 40%, var(--ui-border));
  border-radius: 8px;
  background: color-mix(in srgb, #b4762b 8%, transparent);
  color: var(--ui-muted);
  font-size: 11px;
  line-height: 17px;
}

.travel-whitelist__stale-text {
  flex: 1 1 220px;
  min-width: 0;
}

@media (max-width: 720px) {
  .travel-whitelist__head {
    flex-wrap: wrap;
  }

  .travel-whitelist__title {
    flex: 1 1 100%;
    margin-right: 0;
  }

  .travel-whitelist__search {
    flex: 1 1 auto;
    width: auto;
  }

  .travel-whitelist__row {
    grid-template-columns: minmax(0, 1fr) 56px 56px;
  }
}
</style>
