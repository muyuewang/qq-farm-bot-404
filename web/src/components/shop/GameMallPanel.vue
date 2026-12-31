<script setup lang="ts">
import type { MallGoods, MallReward } from '@/stores/shop'
import { storeToRefs } from 'pinia'
import { computed, onUnmounted, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import PurchaseQuantityModal from '@/components/shop/PurchaseQuantityModal.vue'
import ShopEmptyState from '@/components/shop/ShopEmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useShopStore } from '@/stores/shop'
import { useToastStore } from '@/stores/toast'
import { formatCurrencyAmountByLabel } from '@/utils/number-format'

type FilterKey = 'all' | 'free' | 'discount' | 'fertilizer' | 'pet' | 'activity'

const ACTIVITY_ITEM_IDS = new Set([1028, 1029, 1030, 80101, 80102, 80103, 90031, 90032, 90033, 90034, 90041, 29004, 29005, 101305, 101613, 101618, 101619, 6001, 6002, 26030, 90042])

const accountStore = useAccountStore()
const shopStore = useShopStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { gameMall, gameMallLoading, gameMallPurchasingId, gameMallError } = storeToRefs(shopStore)

const filter = ref<FilterKey>('all')
const query = ref('')
const selected = ref<MallGoods | null>(null)
const clock = ref(Date.now())
let timer: number | undefined

const filters: Array<{ key: FilterKey, label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'free', label: '免费' },
  { key: 'discount', label: '折扣' },
  { key: 'fertilizer', label: '化肥' },
  { key: 'pet', label: '狗粮' },
  { key: 'activity', label: '活动限定' },
]

const LIMIT_LABELS: Record<number, string> = {
  1: '每日限购',
  2: '每周限购',
  3: '每月限购',
  4: '永久限购',
}

const goods = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return (gameMall.value?.goods || []).filter((entry) => {
    const names = [entry.name, ...entry.rewards.map(item => item.name)].join(' ').toLowerCase()
    if (keyword && !names.includes(keyword) && !String(entry.id).includes(keyword))
      return false
    if (filter.value === 'free')
      return entry.isFree
    if (filter.value === 'discount')
      return entry.isDiscounted || !!entry.discountText
    if (filter.value === 'fertilizer')
      return names.includes('化肥')
    if (filter.value === 'pet')
      return names.includes('狗粮')
    if (filter.value === 'activity')
      return entry.isDiscounted || entry.rewards.some(item => ACTIVITY_ITEM_IDS.has(Number(item.id)))
    return true
  })
})

const currencies = computed(() => gameMall.value?.currencies || [])

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds))
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  if (days > 0)
    return `${days}天${hours}小时`
  if (hours > 0)
    return `${hours}小时${minutes}分`
  return `${Math.max(1, minutes)}分钟`
}

const shopStatus = computed(() => {
  if (!gameMall.value || !gameMall.value.refreshCountdown)
    return ''
  const refreshAt = gameMall.value.serverTime + gameMall.value.refreshCountdown * 1000
  const seconds = Math.max(0, Math.floor((refreshAt - clock.value) / 1000))
  return `${formatDuration(seconds)}后刷新`
})

function discountRemaining(entry: MallGoods) {
  if (!entry.discountEndTime)
    return ''
  const end = entry.discountEndTime > 1e12 ? entry.discountEndTime : entry.discountEndTime * 1000
  const seconds = Math.floor((end - clock.value) / 1000)
  return seconds > 0 ? `折扣剩 ${formatDuration(seconds)}` : ''
}

function limitLabel(entry: MallGoods) {
  return entry.limit ? (LIMIT_LABELS[Number(entry.limit.type)] || '限购') : '限购'
}

function getAction(entry: MallGoods) {
  const blocked = (label: string, reason = entry.unavailableReason || label) => ({ enabled: false, label, reason })
  if (entry.purchaseStatus === 'owned')
    return blocked('已拥有')
  if (entry.purchaseStatus === 'sold_out' || entry.limit?.remaining === 0)
    return blocked(entry.isFree ? '已领取' : '售罄')
  if (entry.purchaseStatus === 'ad_required')
    return blocked('广告领取')
  if (entry.purchaseStatus === 'share_required')
    return blocked('需先分享')
  if (entry.purchaseStatus === 'svip_required')
    return blocked('SVIP 限定', '需要 SVIP 会员身份')
  if (entry.purchaseStatus === 'unavailable' || !entry.purchasable)
    return blocked('暂不可购买')
  if (!entry.isFree) {
    if (entry.price.id <= 0 || entry.price.count <= 0)
      return blocked('价格未确认', '商品价格未确认，请刷新商城')
    if (entry.price.balance === null)
      return blocked('余额未确认', '余额暂不可用，请刷新商城')
    if (entry.price.balance < entry.price.count)
      return blocked('余额不足', `${entry.price.name || '货币'}余额不足`)
  }
  return { enabled: true, label: entry.isFree ? '领取' : '购买', reason: '' }
}

function maxCount(entry: MallGoods) {
  const limit = entry.limit?.remaining ?? 9999
  if (entry.isFree)
    return Math.max(1, Math.min(9999, limit))
  const unit = Number(entry.price.count) || 0
  const balance = entry.price.balance
  if (unit <= 0 || balance === null)
    return 1
  return Math.max(1, Math.min(9999, limit, Math.floor(balance / unit)))
}

function rewardSummary(entry: MallGoods) {
  return entry.rewards.map(item => `${item.name} ×${item.count}`).join('\n')
}

function choose(entry: MallGoods) {
  if (getAction(entry).enabled && gameMallPurchasingId.value === null)
    selected.value = entry
}

function closeModal() {
  if (gameMallPurchasingId.value !== null)
    return
  selected.value = null
}

async function confirmPurchase(quantity: number) {
  const target = selected.value
  const accountId = String(currentAccountId.value || '')
  if (!target || !accountId)
    return
  const result = await shopStore.purchaseGameMall(accountId, target, quantity)
  if (!result.ok) {
    toast.error(result.error || '购买游戏商城商品失败')
    return
  }
  const rewards = result.data?.purchase?.rewards as MallReward[] | undefined
  const summary = rewards?.length ? rewards.map(item => `${item.name} x${item.count}`).join('、') : `${target.name} x${quantity}`
  toast.success(`${target.isFree ? '领取成功' : '购买成功'}：${summary}`)
  selected.value = null
}

watch(filter, () => {
  query.value = ''
})

watch(gameMall, (catalog) => {
  if (!selected.value)
    return
  selected.value = catalog?.goods.find(entry => entry.id === selected.value?.id) || null
})

watch(currentAccountId, () => {
  selected.value = null
  filter.value = 'all'
  query.value = ''
})

timer = window.setInterval(() => clock.value = Date.now(), 1000)

onUnmounted(() => {
  if (timer)
    window.clearInterval(timer)
})
</script>

<template>
  <div class="space-y-4">
    <div class="ui-card flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div class="min-w-0 flex flex-wrap items-center gap-2.5">
        <span class="ui-card-title">
          <span class="i-carbon-shopping-bag text-[var(--theme-primary)]" />
          游戏商城
        </span>
        <span v-if="shopStatus" class="ui-pill ui-pill--primary">
          <span class="i-carbon-time" />
          {{ shopStatus }}
        </span>
        <span v-else-if="!currencies.length" class="text-xs text-[var(--text-3)]">
          化肥、狗粮与每日福利等商品，购买前会重新核对价格与内容。
        </span>
      </div>
      <div v-if="currencies.length" class="ui-asset-bar">
        <div
          v-for="currency in currencies"
          :key="currency.id"
          class="ui-currency-pill"
        >
          <span
            class="ui-currency-pill__icon"
            :class="currency.name.includes('点券') ? 'ui-currency-pill__icon--coupon' : currency.name.includes('钻石') ? 'ui-currency-pill__icon--diamond' : currency.name.includes('金豆') ? 'ui-currency-pill__icon--bean' : 'ui-currency-pill__icon--gold'"
          >
            <img v-if="currency.image" :src="currency.image" :alt="currency.name">
            <span v-else class="i-carbon-wallet" />
          </span>
          <span class="ui-currency-pill__body">
            <span class="ui-currency-pill__label">{{ currency.name }}</span>
            <strong class="ui-currency-pill__value">
              {{ currency.balanceKnown ? formatCurrencyAmountByLabel(currency.count, currency.name) : '未确认' }}
            </strong>
          </span>
        </div>
      </div>
    </div>

    <div v-if="gameMall" class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" role="group" aria-label="游戏商城商品筛选">
        <button
          v-for="entry in filters"
          :key="entry.key"
          type="button"
          class="h-8 border rounded-lg px-3 text-xs font-medium transition"
          :class="filter === entry.key
            ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_12%,transparent)] text-[var(--theme-primary)]'
            : 'border-[var(--surface-border-strong)] bg-[var(--surface-1)] text-[var(--text-2)] hover:border-[var(--theme-primary)] hover:text-[var(--text-1)]'"
          :aria-pressed="filter === entry.key"
          @click="filter = entry.key"
        >
          {{ entry.label }}
        </button>
      </div>
      <label class="h-8 w-full flex items-center gap-1.5 border border-[var(--surface-border-strong)] rounded-lg bg-[var(--surface-1)] px-2.5 text-[var(--text-3)] transition focus-within:border-[var(--theme-primary)] focus-within:shadow-[0_0_0_1px_color-mix(in_srgb,var(--theme-primary)_24%,transparent)] sm:w-56">
        <span class="i-carbon-search shrink-0" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          placeholder="搜索商品或内容"
          aria-label="搜索游戏商城商品"
          class="min-w-0 flex-1 border-0 bg-transparent text-xs text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)]"
        >
      </label>
    </div>

    <div v-if="!currentAccountId" class="ui-subtle-panel p-8 text-center text-sm text-[var(--text-3)]">
      请先选择账号，再查看游戏商城。
    </div>

    <div v-else-if="gameMallLoading && !gameMall" class="ui-subtle-panel p-8 text-center text-sm text-[var(--text-3)]">
      正在读取游戏商城...
    </div>

    <div v-else-if="gameMallError && !gameMall" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ gameMallError }}
    </div>

    <template v-else>
      <div v-if="gameMallError" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
        {{ gameMallError }}
      </div>

      <ShopEmptyState v-if="!goods.length" :message="gameMall ? '没有匹配的游戏商城商品，换个筛选或关键词试试。' : '暂无上架的游戏商城商品，请稍后刷新看看。'" />

      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
        <article
          v-for="item in goods"
          :key="item.id"
          class="ui-card-interactive h-full min-h-[272px] min-w-0 flex flex-col overflow-hidden border rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]"
          :class="getAction(item).enabled ? 'border-[var(--surface-border-strong)]' : 'border-[var(--surface-border)] opacity-75'"
        >
          <div class="relative grid h-24 shrink-0 place-items-center bg-gradient-to-br from-amber-50 to-white dark:from-amber-950/20 dark:to-gray-900/30">
            <span class="absolute left-0 top-0 rounded-br-lg bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 font-semibold dark:bg-gray-700 dark:text-gray-300">
              #{{ item.id }}
            </span>
            <span
              v-if="item.isFree || item.discountText"
              class="absolute right-0 top-0 rounded-bl-lg bg-red-50 px-2 py-0.5 text-[11px] text-red-600 font-semibold dark:bg-red-900/30 dark:text-red-300"
            >
              {{ item.isFree ? '免费' : item.discountText }}
            </span>
            <img v-if="item.rewards[0]?.image" :src="item.rewards[0].image" :alt="item.rewards[0].name || item.name" class="max-h-16 max-w-16 object-contain">
            <div v-else class="grid h-16 w-16 place-items-center rounded-xl bg-white text-lg text-amber-600 font-bold shadow-sm dark:bg-gray-800">
              {{ String(item.rewards[0]?.name || item.name || '?').slice(0, 1) }}
            </div>
          </div>

          <div class="min-h-[136px] flex flex-1 flex-col p-3">
            <div class="flex items-start justify-between gap-2">
              <h3 class="line-clamp-2 min-w-0 text-sm text-gray-900 font-semibold dark:text-gray-100" :title="`${item.name} #${item.id}`">
                {{ item.name }}
              </h3>
              <span v-if="item.limit" class="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                限购
              </span>
            </div>

            <ul class="mt-1.5 max-h-20 space-y-0.5 overflow-y-auto text-xs text-gray-500 dark:text-gray-400" :title="rewardSummary(item)">
              <li v-for="reward in item.rewards" :key="`${reward.id}:${reward.count}`" class="flex items-center gap-1.5">
                <img v-if="reward.image" :src="reward.image" :alt="reward.name" class="h-4 w-4 shrink-0 object-contain">
                <span class="min-w-0 flex-1 truncate">{{ reward.name }}</span>
                <span class="shrink-0 tabular-nums">×{{ reward.count }}</span>
              </li>
            </ul>

            <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400">
              <span v-if="item.limit">{{ limitLabel(item) }} {{ item.limit.bought }}/{{ item.limit.max }}</span>
              <span v-if="discountRemaining(item)" class="text-amber-600 dark:text-amber-400">{{ discountRemaining(item) }}</span>
            </div>

            <div class="mt-auto pt-2">
              <div class="min-h-[36px] flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div v-if="item.isFree" class="text-sm text-emerald-600 font-bold dark:text-emerald-400">
                    免费
                  </div>
                  <div v-else class="flex flex-wrap items-center gap-1 text-sm text-amber-600 font-bold dark:text-amber-400">
                    <img v-if="item.price.image" :src="item.price.image" :alt="item.price.name" class="h-4 w-4 shrink-0 object-contain">
                    <span>{{ formatCurrencyAmountByLabel(item.price.count, item.price.name) }}</span>
                    <span class="text-[11px] font-normal text-gray-500 dark:text-gray-400">{{ item.price.name }}</span>
                    <del v-if="item.originalPrice" class="text-[11px] font-normal text-gray-400">{{ formatCurrencyAmountByLabel(item.originalPrice, item.price.name) }}</del>
                  </div>
                  <div v-if="item.price.balance !== null && !item.isFree" class="mt-0.5 text-[11px] text-gray-400 truncate">
                    余额 {{ formatCurrencyAmountByLabel(item.price.balance, item.price.name) }}
                  </div>
                </div>
                <BaseButton
                  variant="primary"
                  size="sm"
                  class="shrink-0"
                  :loading="gameMallPurchasingId === item.id"
                  :disabled="!getAction(item).enabled || gameMallPurchasingId !== null"
                  :title="getAction(item).reason"
                  @click="choose(item)"
                >
                  {{ getAction(item).label }}
                </BaseButton>
              </div>
              <p
                class="mt-1 h-4 truncate text-[11px] leading-4"
                :class="!getAction(item).enabled && getAction(item).reason ? 'text-amber-600 dark:text-amber-400' : 'text-transparent'"
                :title="getAction(item).reason"
              >
                {{ !getAction(item).enabled && getAction(item).reason ? getAction(item).reason : '\u00A0' }}
              </p>
            </div>
          </div>
        </article>
      </div>
    </template>

    <PurchaseQuantityModal
      :show="!!selected"
      :title="selected?.isFree ? '确认领取' : '确认购买'"
      :item-name="selected?.name || ''"
      :unit-price="Number(selected?.price.count || 0)"
      :currency-label="selected?.price.name || '货币'"
      :balance="selected?.price.balance ?? null"
      :max-quantity="selected ? maxCount(selected) : 1"
      :is-free="selected?.isFree === true"
      :confirm-label="selected?.isFree ? '确认领取' : '确认购买'"
      :loading="gameMallPurchasingId !== null"
      @confirm="confirmPurchase"
      @close="closeModal"
      @cancel="closeModal"
    />
  </div>
</template>