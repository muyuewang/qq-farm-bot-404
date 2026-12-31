<script setup lang="ts">
/**
 * 琼酿换万金面板：Activity.vue 统一入口下的活动详情页。
 *
 * 设计对齐官方选择界面（2026-12-19 实机截图）：
 * - 紫色主题（黑布林/紫琼酿）替代通用绿色渐变；
 * - 头部大数卡：金豆余额 / 背包黑布林 / 酿造进度 / 剩余时间，一眼决策；
 * - 材料列表卡片式网格（勾选态高亮），底部操作栏固定展示预计可卖与开始按钮；
 * - 酿造中显示轮次轨道（第 1/2/3 轮）与报价，出售按钮突出分享 1.5 倍。
 */
import type { QingmeiIngredient, QingmeiMallOffer } from '@/stores/qingmei'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAccountStore } from '@/stores/account'
import { useQingmeiStore } from '@/stores/qingmei'
import { useToastStore } from '@/stores/toast'

const emit = defineEmits<{ back: [] }>()

const accountStore = useAccountStore()
const toast = useToastStore()
const store = useQingmeiStore()
const accountId = computed(() => String(accountStore.currentAccount?.id ?? ''))
const activity = computed(() => store.state)

const selectedCounts = ref<Record<string, string>>({})
const busy = computed(() => !!store.pending || store.loading)
const ingredients = computed(() => activity.value?.ingredients || [])
const selectedTotal = computed(() => Object.values(selectedCounts.value).reduce((sum, value) => sum + (Number(value) || 0), 0))
const quotes = computed(() => (activity.value?.quoteTotals || []).map((total, index) => ({
  round: index + 1,
  unitPrice: activity.value?.quotePrices[index] || '0',
  total,
})))
const canStart = computed(() => !!activity.value?.actions.start.enabled && !activity.value?.started && selectedTotal.value > 0)
const canContinue = computed(() => !!activity.value?.actions.continue.enabled)
const canSettle = computed(() => !!activity.value?.actions.settle.enabled)
const mallOffers = computed(() => activity.value?.mallOffers || [])
const confirmBuyOffer = ref<QingmeiMallOffer | null>(null)
const confirmBuyLoading = computed(() => !!confirmBuyOffer.value && store.pending === (confirmBuyOffer.value.kind === 'coupon' ? 'buy_coupon' : 'buy_diamond'))
/** 有库存的黑布林是否已全部勾选（用于全选/取消全选按钮的状态切换）。 */
const selectableIngredients = computed(() => ingredients.value.filter(item => Number(item.count) > 0))
const allSelected = computed(() => selectableIngredients.value.length > 0
  && selectableIngredients.value.every(item => !!selectedCounts.value[item.uid]))
/** 距活动结束的剩余天数/小时（决策信息：值不值得现在投入）。 */
const remainingText = computed(() => {
  const end = Number(activity.value?.endTime || 0)
  if (!end)
    return ''
  const diffSec = end - Date.now() / 1000
  if (diffSec <= 0)
    return '已结束'
  const days = Math.floor(diffSec / 86400)
  const hours = Math.floor((diffSec % 86400) / 3600)
  if (days > 0)
    return `剩余 ${days} 天 ${hours} 时`
  return `剩余 ${Math.max(1, hours)} 时`
})
/**
 * 已选黑布林的预计可卖金豆（官方选择界面同口径）：
 * Σ(数量 × 售价变异倍率乘积)，不乘首轮倍率也不乘分享倍率。
 * 2026-12-19 实机三图验证：9 个湿润+冰冻（×3）→ 官方 27；全选 → 官方 2110。
 * 已开始酿造后改用服务端真实报价的最后一轮累计值。
 */
const estimatedGold = computed(() => {
  if (!activity.value)
    return 0
  if (activity.value.started) {
    const totals = activity.value.quoteTotals || []
    return Number(totals[totals.length - 1]) || 0
  }
  const base = Object.entries(selectedCounts.value).reduce((sum, [uid, count]) => {
    const item = ingredients.value.find(entry => entry.uid === uid)
    const n = Number(count) || 0
    return sum + n * Math.max(1, item?.qingmeiUnitGold || 1)
  }, 0)
  return Math.round(base)
})

function fmt(value: string | number | null | undefined) {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '0'
}
function formatTime(value?: string) {
  const n = Number(value || 0)
  return n > 0 ? new Date(n * 1000).toLocaleString('zh-CN', { hour12: false }) : '—'
}
function toggleIngredient(item: QingmeiIngredient) {
  if (busy.value)
    return
  const next = { ...selectedCounts.value }
  if (next[item.uid])
    delete next[item.uid]
  else next[item.uid] = item.count
  selectedCounts.value = next
}
function setCount(uid: string, value: unknown) {
  selectedCounts.value = { ...selectedCounts.value, [uid]: String(value ?? '') }
}
function resetSelection() {
  selectedCounts.value = {}
}
function toggleSelectAll() {
  if (busy.value || !selectableIngredients.value.length)
    return
  if (allSelected.value) {
    resetSelection()
    return
  }
  const next: Record<string, string> = {}
  for (const item of selectableIngredients.value) next[item.uid] = item.count
  selectedCounts.value = next
}
async function refresh() {
  if (!accountId.value || busy.value)
    return
  const ok = await store.load(accountId.value, true)
  if (!ok && store.error)
    toast.error(store.error)
}
async function claimSeed() {
  if (busy.value || !activity.value?.actions.claimSeed.enabled)
    return
  const result = await store.claimSeed(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '黑布林种子已领取' : '领取失败'))
}
async function startBrew() {
  if (!canStart.value || busy.value)
    return
  const list = Object.entries(selectedCounts.value)
    .filter(([, count]) => String(count).trim() !== '')
    .map(([uid, count]) => ({ uid, count: String(count).trim() }))
  if (!list.length) {
    toast.error('至少选择一组黑布林')
    return
  }
  for (const item of list) {
    const source = ingredients.value.find(entry => entry.uid === item.uid)
    const number = Number(item.count)
    if (!Number.isInteger(number) || number <= 0) {
      toast.error('投入数量必须是正整数')
      return
    }
    if (source && number > Number(source.count)) {
      toast.error('投入数量超过背包拥有数量')
      return
    }
  }
  const result = await store.startBrew(list, accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已开始酿造' : '开始酿造失败'))
  if (result.ok)
    resetSelection()
}
async function continueBrew() {
  if (!canContinue.value || busy.value)
    return
  const result = await store.continueBrew(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已生成新报价' : '继续酿造失败'))
}
async function settleBrew() {
  if (!canSettle.value || busy.value)
    return
  const result = await store.settleBrew(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已出售' : '出售失败'))
}
function askBuyMallOffer(offer: QingmeiMallOffer) {
  if (busy.value || !offer.purchasable)
    return
  confirmBuyOffer.value = offer
}
async function confirmBuyMallOffer() {
  const offer = confirmBuyOffer.value
  if (!offer || busy.value)
    return
  const result = await store.purchaseMallOffer(offer.kind, accountId.value)
  confirmBuyOffer.value = null
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '礼包购买成功' : '购买失败'))
}
function closeBuyConfirm() {
  if (confirmBuyLoading.value)
    return
  confirmBuyOffer.value = null
}
function mallOfferActionLabel(offer: QingmeiMallOffer) {
  if (busy.value && store.pending === (offer.kind === 'coupon' ? 'buy_coupon' : 'buy_diamond'))
    return '购买中…'
  const limit = offer.limit
  if (limit && limit.remaining <= 0)
    return limit.type === 1 ? '今日已购' : '已购满'
  if (!offer.purchasable)
    return '暂不可购'
  return `购买（${fmt(offer.price.count)} ${offer.price.name || (offer.kind === 'coupon' ? '点券' : '钻石')}）`
}

watch(accountId, (id) => {
  resetSelection()
  if (id)
    void store.load(id)
  else store.clear()
}, { immediate: true })

let timer: ReturnType<typeof setInterval> | null = null
function visibilityChanged() {
  if (document.visibilityState === 'visible' && accountId.value)
    void store.load(accountId.value)
}
onMounted(() => {
  document.addEventListener('visibilitychange', visibilityChanged)
  timer = setInterval(() => {
    if (document.visibilityState === 'visible' && accountId.value)
      void store.load(accountId.value)
  }, 60_000)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', visibilityChanged)
  if (timer)
    clearInterval(timer)
})
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部横幅：紫色主题 + 返回/刷新 + 核心状态大数卡 -->
    <section class="overflow-hidden rounded-xl from-violet-600 via-purple-600 to-fuchsia-500 bg-gradient-to-br p-5 text-white shadow-sm">
      <div class="flex items-start justify-between gap-4">
        <div class="flex items-center gap-3">
          <button class="rounded-lg bg-white/20 px-3 py-2 text-sm transition hover:bg-white/30" @click="emit('back')">
            <span class="i-carbon-arrow-left" />返回
          </button>
          <div>
            <p class="text-xs text-white/70">
              QQ 农场限时活动
            </p>
            <h1 class="mt-0.5 text-xl text-white font-bold drop-shadow-sm sm:text-2xl">
              {{ activity?.name || '琼酿换万金' }}
            </h1>
          </div>
        </div>
        <BaseButton variant="secondary" size="sm" :loading="store.loading" :disabled="busy" @click="refresh">
          刷新
        </BaseButton>
      </div>

      <div class="grid grid-cols-2 mt-4 gap-3 text-center sm:grid-cols-4">
        <div class="rounded-lg bg-white/15 p-3">
          <div class="text-xs text-white/70">
            {{ activity?.rewardItem.name || '金豆豆' }}
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ activity?.rewardBalanceKnown ? fmt(activity.rewardBalance) : '—' }}
          </div>
        </div>
        <div class="rounded-lg bg-white/15 p-3">
          <div class="text-xs text-white/70">
            背包{{ activity?.ingredient.name || '黑布林' }}
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ activity?.balanceKnown ? fmt(activity.balance) : '—' }}
          </div>
        </div>
        <div class="rounded-lg bg-white/15 p-3">
          <div class="text-xs text-white/70">
            酿造进度
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ activity?.started ? `第 ${activity.currentRound || 1}/${activity.maxRounds} 轮` : '未开始' }}
          </div>
        </div>
        <div class="rounded-lg bg-white/15 p-3">
          <div class="text-xs text-white/70">
            活动剩余
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ remainingText || '—' }}
          </div>
        </div>
      </div>
      <p v-if="activity" class="mt-3 text-[11px] text-white/60">
        {{ formatTime(activity.startTime) }} — {{ formatTime(activity.endTime) }}
      </p>
    </section>

    <div v-if="store.error" class="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
      {{ store.error }}
    </div>

    <div v-if="!activity" class="rounded-lg bg-white p-8 text-center text-sm text-gray-500 shadow-sm dark:bg-gray-800 dark:text-gray-400">
      <span v-if="store.loading">正在加载琼酿换万金活动…</span>
      <span v-else>当前账号暂未发现琼酿换万金活动</span>
    </div>

    <template v-else>
      <!-- 每日种子：紧凑横条卡片 -->
      <section class="rounded-xl bg-white p-4 shadow-sm dark:bg-gray-800">
        <div class="flex flex-wrap items-center gap-3">
          <div class="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-emerald-50 dark:bg-emerald-900/20">
            <img v-if="activity.dailySeed.reward.image" :src="activity.dailySeed.reward.image" alt="黑布林种子" class="h-10 w-10 object-contain">
            <div v-else class="i-carbon-sprout text-2xl text-emerald-500" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              今日种子 · {{ activity.dailySeed.reward.name || '黑布林种子' }}
              <span class="text-emerald-600 dark:text-emerald-300">× {{ fmt(activity.dailySeed.reward.count || '24') }}</span>
            </div>
            <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              每日领取一次，种出的黑布林可投入酿造
            </div>
          </div>
          <BaseButton
            variant="primary"
            size="sm"
            :loading="store.pending === 'claimSeed'"
            :disabled="busy || !activity.actions.claimSeed.enabled"
            @click="claimSeed"
          >
            {{ activity.dailySeed.claimed ? '已领取' : '领取种子' }}
          </BaseButton>
        </div>
      </section>

      <!-- 酿造区：未开始 = 材料选择；已开始 = 轮次轨道 + 报价 -->
      <section class="rounded-xl bg-white p-4 shadow-sm dark:bg-gray-800">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
            <span class="i-carbon-chemistry text-purple-500" />
            紫琼酿
            <span v-if="activity.started" class="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] text-purple-700 dark:bg-purple-900/30 dark:text-purple-200">
              酿造中 · 第 {{ activity.currentRound || 1 }}/{{ activity.maxRounds }} 轮
            </span>
          </h2>
          <div class="flex flex-wrap gap-2">
            <BaseButton v-if="activity.started && canContinue" variant="secondary" size="sm" :loading="store.pending === 'continue'" :disabled="busy" @click="continueBrew">
              继续酿造
            </BaseButton>
            <BaseButton v-if="activity.started && canSettle" variant="primary" size="sm" :loading="store.pending === 'settle'" :disabled="busy" @click="settleBrew">
              分享并出售（1.5 倍）
            </BaseButton>
          </div>
        </div>

        <!-- 酿造中：轮次轨道 -->
        <div v-if="activity.started" class="mt-4">
          <div class="flex items-center gap-2">
            <template v-for="round in activity.maxRounds" :key="round">
              <div
                class="h-8 w-8 flex shrink-0 items-center justify-center rounded-full text-sm font-semibold"
                :class="(activity.currentRound || 0) >= round
                  ? 'bg-purple-600 text-white'
                  : 'bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-500'"
              >
                {{ round }}
              </div>
              <span v-if="round < activity.maxRounds" class="h-0.5 flex-1 rounded" :class="(activity.currentRound || 0) > round ? 'bg-purple-500' : 'bg-gray-200 dark:bg-gray-700'" />
            </template>
            <div
              class="ml-1 h-8 flex shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold"
              :class="canSettle ? 'bg-amber-400 text-amber-900' : 'bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-500'"
            >
              <span class="i-carbon-currency text-sm" />
              1.5× 出售
            </div>
          </div>

          <div v-if="activity.quote" class="mt-3 rounded-lg bg-purple-50 px-3 py-2 text-sm text-purple-800 dark:bg-purple-900/20 dark:text-purple-200">
            第 {{ activity.quote.round }} 轮报价：{{ fmt(activity.quote.totalGold) }} {{ activity.rewardItem.name || '金豆豆' }}
            <span v-if="activity.quote.doubled" class="ml-1 rounded bg-amber-200 px-1.5 py-0.5 text-xs text-amber-900">暴击</span>
          </div>

          <div v-if="quotes.length" class="grid grid-cols-3 mt-3 gap-2">
            <div
              v-for="quote in quotes"
              :key="quote.round"
              class="border rounded-lg p-2 text-center"
              :class="quote.round === (activity.currentRound || 0)
                ? 'border-purple-300 bg-purple-50 dark:border-purple-800 dark:bg-purple-900/20'
                : 'border-gray-100 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/30'"
            >
              <div class="text-[11px] text-gray-500 dark:text-gray-400">
                第 {{ quote.round }} 轮
              </div>
              <div class="mt-0.5 text-sm text-gray-900 font-semibold dark:text-gray-100">
                {{ fmt(quote.total) }}
              </div>
            </div>
          </div>
        </div>

        <!-- 未开始：材料选择 -->
        <div v-else class="mt-4 space-y-3">
          <div v-if="ingredients.length === 0" class="rounded-lg bg-gray-50 px-4 py-3 text-sm text-gray-500 dark:bg-gray-900/30 dark:text-gray-400">
            背包暂无可投入的黑布林，领取种子种植收获后会出现在这里
          </div>
          <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-3 border border-purple-100 rounded-lg bg-purple-50/60 px-3 py-2 dark:border-purple-900/30 dark:bg-purple-900/10">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 text-xs text-purple-700 transition disabled:cursor-not-allowed dark:text-purple-300 hover:text-purple-900 disabled:opacity-50"
                :disabled="busy || !selectableIngredients.length"
                @click="toggleSelectAll"
              >
                <span :class="allSelected ? 'i-carbon-checkbox-checked-filled' : 'i-carbon-checkbox'" class="text-sm" />
                {{ allSelected ? '取消全选' : '全选' }}
              </button>
              <span class="text-xs text-gray-500 dark:text-gray-400">
                已选 <strong class="text-purple-600 dark:text-purple-300">{{ fmt(selectedTotal) }}</strong> 个
                <template v-if="activity.balanceKnown"> / 共 {{ fmt(activity.balance) }} 个</template>
              </span>
            </div>

            <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              <button
                v-for="item in ingredients"
                :key="item.key"
                type="button"
                class="relative flex items-center gap-2.5 border rounded-xl p-2.5 text-left transition disabled:cursor-not-allowed"
                :class="selectedCounts[item.uid]
                  ? 'border-purple-400 bg-purple-50 ring-1 ring-purple-300 dark:border-purple-600 dark:bg-purple-900/20 dark:ring-purple-800'
                  : 'border-gray-100 bg-white hover:border-purple-200 hover:bg-purple-50/40 dark:border-gray-700 dark:bg-gray-800/60 dark:hover:border-purple-800'"
                :disabled="busy"
                @click="toggleIngredient(item)"
              >
                <span
                  class="absolute right-2 top-2 grid h-4.5 w-4.5 place-items-center rounded-full text-[10px] text-white"
                  :class="selectedCounts[item.uid] ? 'bg-purple-600' : 'bg-gray-200 dark:bg-gray-600'"
                >
                  <span v-if="selectedCounts[item.uid]" class="i-carbon-checkmark" />
                </span>
                <span class="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-gray-50 dark:bg-gray-900/40">
                  <img v-if="item.image" :src="item.image" alt="" class="h-9 w-9 object-contain">
                  <span v-else class="i-carbon-fruit-bowl text-2xl text-lime-600" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1">
                    <span class="truncate text-sm text-gray-900 font-medium dark:text-gray-100">
                      {{ item.name || '黑布林' }}
                    </span>
                    <!-- 官方金色徽标 = 变异次数 -->
                    <span
                      v-if="item.qingmeiMutantCount > 0"
                      class="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-100 px-1 py-px text-[11px] text-amber-700 dark:bg-amber-900/30 dark:text-amber-200"
                    >
                      <span class="i-carbon-star-filled text-[10px]" />{{ item.qingmeiMutantCount }}
                    </span>
                  </span>
                  <span class="mt-0.5 block truncate text-[11px] text-gray-500 dark:text-gray-400">
                    <template v-if="item.mutantTypeNames.length">{{ item.mutantTypeNames.join('、') }} · </template>
                    拥有 {{ fmt(item.count) }}
                    <template v-if="item.qingmeiUnitGold > 1"> · 单价 {{ item.qingmeiUnitGold }}</template>
                  </span>
                </span>
              </button>
            </div>

            <div v-if="Object.keys(selectedCounts).some(uid => selectedCounts[uid])" class="space-y-2">
              <div
                v-for="(count, uid) in selectedCounts"
                :key="uid"
                class="flex items-center gap-2 border border-purple-100 rounded-lg bg-white px-3 py-2 dark:border-purple-900/30 dark:bg-gray-800"
              >
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded bg-gray-50 dark:bg-gray-900/40">
                  <img v-if="ingredients.find(entry => entry.uid === uid)?.image" :src="ingredients.find(entry => entry.uid === uid)!.image" alt="" class="h-6 w-6 object-contain">
                </span>
                <span class="min-w-0 flex-1 truncate text-xs text-gray-600 dark:text-gray-300">
                  {{ ingredients.find(entry => entry.uid === uid)?.mutantTypeNames.join('、') || '无变异' }}
                  · 拥有 {{ fmt(ingredients.find(entry => entry.uid === uid)?.count) }}
                </span>
                <div class="w-32">
                  <BaseInput
                    :model-value="count"
                    type="number"
                    min="1"
                    :max="ingredients.find(entry => entry.uid === uid)?.count"
                    label="投入数量"
                    @update:model-value="setCount(uid, $event)"
                  />
                </div>
              </div>
            </div>

            <!-- 底部操作栏：预计可卖 + 开始酿造 -->
            <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl from-amber-50 to-purple-50 bg-gradient-to-r px-4 py-3 dark:from-amber-900/10 dark:to-purple-900/10">
              <div>
                <div class="text-[11px] text-gray-500 dark:text-gray-400">
                  预计可卖（酿造后分享 1.5 倍另计）
                </div>
                <div class="mt-0.5 flex items-baseline gap-1">
                  <span class="i-carbon-currency text-lg text-amber-500" />
                  <strong class="text-xl text-amber-600 dark:text-amber-300">{{ fmt(estimatedGold) }}</strong>
                  <span class="text-xs text-gray-500 dark:text-gray-400">金豆豆 · 已选 {{ fmt(selectedTotal) }} 个</span>
                </div>
              </div>
              <BaseButton variant="primary" :loading="store.pending === 'start'" :disabled="busy || !canStart" @click="startBrew">
                开始酿造
              </BaseButton>
            </div>
          </template>
        </div>
      </section>

      <!-- 特惠商城礼包 -->
      <section v-if="mallOffers.length || activity.mallError" class="rounded-xl bg-white p-4 shadow-sm dark:bg-gray-800">
        <div class="flex items-center justify-between gap-2">
          <h2 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
            <span class="i-carbon-shopping-bag text-amber-500" />
            特惠商城礼包
          </h2>
          <span class="text-xs text-gray-500 dark:text-gray-400">每份含黑布林种子 ×12</span>
        </div>
        <p v-if="activity.mallError" class="mt-2 text-xs text-amber-700 dark:text-amber-300">
          礼包暂时读取失败：{{ activity.mallError }}
        </p>
        <div v-if="mallOffers.length" class="grid mt-3 gap-3 sm:grid-cols-2">
          <div
            v-for="offer in mallOffers"
            :key="offer.goodsId"
            class="min-w-0 flex flex-col gap-2 border border-amber-100 rounded-xl bg-amber-50/50 p-3 dark:border-amber-900/30 dark:bg-amber-900/10"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ offer.name || (offer.kind === 'coupon' ? '黑布林点券礼包' : '黑布林钻石礼包') }}
                </div>
                <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  {{ offer.limit?.typeName || (offer.kind === 'coupon' ? '每日限购' : '永久限购') }}
                  <strong class="text-amber-600 dark:text-amber-300">
                    {{ offer.limit ? `${offer.limit.bought}/${offer.limit.max}` : '不限' }}
                  </strong>
                  <span v-if="offer.limit && offer.limit.remaining > 0" class="ml-1">余 {{ offer.limit.remaining }}</span>
                </div>
              </div>
              <span v-if="offer.discountText" class="shrink-0 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] text-rose-700 dark:bg-rose-900/30 dark:text-rose-200">
                {{ offer.discountText }}
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 text-xs text-gray-600 dark:text-gray-300">
              <span class="min-w-0 truncate">
                {{ (offer.rewards || []).map(r => `${r.name || '黑布林种子'}×${r.count}`).join('、') }}
              </span>
              <span class="shrink-0">
                {{ fmt(offer.price.count) }} {{ offer.price.name || (offer.kind === 'coupon' ? '点券' : '钻石') }}
                <span class="text-gray-400">· 余额 {{ offer.price.balance === null ? '--' : fmt(offer.price.balance) }}</span>
              </span>
            </div>
            <BaseButton
              class="mt-1 w-full"
              :variant="offer.kind === 'diamond' ? 'secondary' : 'primary'"
              :disabled="busy || !offer.purchasable"
              @click="askBuyMallOffer(offer)"
            >
              {{ mallOfferActionLabel(offer) }}
            </BaseButton>
          </div>
        </div>
        <p class="mt-2 text-[11px] text-gray-500 leading-4 dark:text-gray-400">
          价格与限购以实时目录为准；购买后种子直接进入背包，种出的黑布林可在上方投入酿造。
        </p>
      </section>

      <details v-if="activity.rules">
        <summary class="cursor-pointer text-xs text-gray-500 transition dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">
          活动规则说明
        </summary>
        <p class="mt-2 whitespace-pre-line rounded-lg bg-gray-50 p-3 text-xs text-gray-500 leading-5 dark:bg-gray-900/30 dark:text-gray-400">
          {{ activity.rules }}
        </p>
      </details>
    </template>

    <ConfirmModal
      :show="!!confirmBuyOffer"
      :title="`确认购买${confirmBuyOffer?.name || '黑布林礼包'}？`"
      :message="confirmBuyOffer ? `将消耗 ${fmt(confirmBuyOffer.price.count)} ${confirmBuyOffer.price.name || (confirmBuyOffer.kind === 'coupon' ? '点券' : '钻石')} 购买 ${confirmBuyOffer.name || '黑布林礼包'}，${confirmBuyOffer.limit?.typeName || ''}剩余 ${confirmBuyOffer.limit ? confirmBuyOffer.limit.remaining : '-'} 次。` : ''"
      confirm-text="确认购买"
      cancel-text="再想想"
      :loading="confirmBuyLoading"
      type="primary"
      @confirm="confirmBuyMallOffer"
      @cancel="closeBuyConfirm"
      @close="closeBuyConfirm"
    />
  </div>
</template>
