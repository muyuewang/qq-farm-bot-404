<script setup lang="ts">
import type { RareShopSlot } from '@/stores/shop'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import PurchaseQuantityModal from '@/components/shop/PurchaseQuantityModal.vue'
import ShopEmptyState from '@/components/shop/ShopEmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useShopStore } from '@/stores/shop'
import { useToastStore } from '@/stores/toast'
import { formatCurrencyAmountByLabel } from '@/utils/number-format'

const accountStore = useAccountStore()
const shopStore = useShopStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { rare, rareLoading, rareRefreshing, rarePurchasingIndex, rareError } = storeToRefs(shopStore)

const selected = ref<RareShopSlot | null>(null)
const quantityVisible = ref(false)

const L = {
  soldOut: '已售罄',
  insufficient: '余额不足',
  unavailable: '暂不可购买',
  unknownBalance: '余额未确认',
  buy: '购买',
  empty: '当前没有稀有种子，可点击上方「看广告刷新」换架后再来购买。',
  noAccount: '请先选择账号，再查看稀有商店。',
}

const slots = computed(() => rare.value?.goods || [])
const adRemaining = computed(() => Math.max(0, Number(rare.value?.adRemaining) || 0))
const nextRefreshLabel = computed(() => {
  const timestamp = Number(rare.value?.nextRefreshTime) || 0
  if (timestamp <= 0)
    return ''
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
})

function slotTotal(slot: RareShopSlot) {
  return Math.max(0, Number(slot.price.count) || 0) * Math.max(0, Number(slot.remaining) || 0)
}

function maxCount(slot: RareShopSlot) {
  const unitPrice = Math.max(0, Number(slot.price.count) || 0)
  const balance = slot.price.balance
  const affordable = balance !== null && unitPrice > 0
    ? Math.floor(balance / unitPrice)
    : slot.remaining
  return Math.max(1, Math.min(slot.remaining || 1, affordable, 999))
}

function canBuy(slot: RareShopSlot) {
  return slot.available && slot.affordable === true && slot.remaining > 0 && rarePurchasingIndex.value === null
}

function statusLabel(slot: RareShopSlot) {
  if (slot.remaining <= 0)
    return L.soldOut
  if (slot.status === 'insufficient')
    return L.insufficient
  if (slot.status !== 'available')
    return L.unavailable
  if (slot.affordable === null)
    return L.unknownBalance
  return L.buy
}

function choose(slot: RareShopSlot) {
  if (!canBuy(slot))
    return
  selected.value = slot
  quantityVisible.value = true
}

async function refreshByAd() {
  const accountId = String(currentAccountId.value || '')
  if (!accountId || rareRefreshing.value)
    return
  const result = await shopStore.refreshRareShop(accountId)
  if (result.ok)
    toast.success('稀有货架已刷新')
  else
    toast.error(result.error || '看广告刷新失败')
}

function closeQuantity() {
  if (rarePurchasingIndex.value !== null)
    return
  quantityVisible.value = false
  selected.value = null
}

async function confirmPurchase(quantity: number) {
  const slot = selected.value
  const accountId = String(currentAccountId.value || '')
  if (!slot || !accountId)
    return
  const result = await shopStore.purchaseRareShop(accountId, slot, quantity)
  if (result.ok) {
    const reward = result.data?.purchase?.reward
    toast.success(reward?.name ? `已购买 ${reward.name} x${reward.count}` : `已购买 ${slot.reward.name} x${quantity}`)
    quantityVisible.value = false
    selected.value = null
  }
  else {
    toast.error(result.error || '购买稀有种子失败')
  }
}

watch(currentAccountId, () => {
  quantityVisible.value = false
  selected.value = null
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 border border-gray-200 rounded-xl bg-gray-50 px-4 py-3 dark:border-gray-700 dark:bg-gray-900/30 sm:flex-row sm:items-center sm:justify-between">
      <div class="min-w-0 space-y-1">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-700 dark:text-gray-200">
          <span class="inline-flex items-center gap-1.5 font-medium">
            <span class="i-carbon-flash text-amber-500" />
            稀有货架
          </span>
          <span v-if="nextRefreshLabel" class="text-xs text-gray-500 dark:text-gray-400">
            {{ nextRefreshLabel }} 轮换
          </span>
          <span class="text-xs" :class="adRemaining > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-500 dark:text-gray-400'">
            广告刷新 {{ adRemaining }} 次
          </span>
        </div>
        <p class="text-xs text-gray-500 dark:text-gray-400">
          看广告刷新每轮货架仅一次，成功后货架重新补满；未购买的货架在刷新后会被替换。
        </p>
      </div>
      <BaseButton
        class="shrink-0"
        size="sm"
        variant="outline"
        :loading="rareRefreshing"
        :disabled="!currentAccountId || !rare || rareRefreshing || adRemaining <= 0"
        :title="adRemaining <= 0 ? '本周期看广告刷新次数已用完' : '看广告刷新稀有货架，每轮货架仅一次'"
        @click="refreshByAd"
      >
        <span class="i-carbon-video" />
        看广告刷新
      </BaseButton>
    </div>

    <ul class="space-y-1.5 rounded-xl border border-gray-200 bg-white px-3.5 py-3 text-xs text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
      <li class="flex items-start gap-2">
        <span class="i-carbon-video mt-0.5 shrink-0" />
        <span>看广告刷新每轮货架<strong class="font-semibold">仅一次</strong>，成功后货架重新补满，可直接购买新刷出的稀有种子。</span>
      </li>
      <li class="flex items-start gap-2">
        <span class="i-carbon-repeat mt-0.5 shrink-0" />
        <span>自动流程到点后会先买当前货架，再看广告刷新并购买新货架；本周期次数用完不再重试。</span>
      </li>
    </ul>

    <div v-if="!currentAccountId" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
      {{ L.noAccount }}
    </div>

    <div v-else-if="rareLoading && !rare" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
      正在读取稀有商店...
    </div>

    <div v-else-if="rareError && !rare?.goods.length" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ rareError }}
    </div>

    <template v-else>
      <div v-if="rareError" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
        {{ rareError }}
      </div>

      <ShopEmptyState v-if="!slots.length" :message="L.empty" />

      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
        <article
          v-for="slot in slots"
          :key="slot.index"
          class="min-h-[250px] min-w-0 flex flex-col overflow-hidden border rounded-lg bg-white shadow-sm dark:bg-gray-800"
          :class="slot.remaining > 0 ? 'border-gray-200 dark:border-gray-700' : 'border-gray-200 opacity-65 dark:border-gray-700'"
        >
          <div class="relative grid h-28 place-items-center bg-gradient-to-br from-amber-50 to-white dark:from-amber-950/20 dark:to-gray-900/30">
            <span class="absolute left-0 top-0 rounded-br-lg bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 font-semibold dark:bg-gray-700 dark:text-gray-300">
              货架 {{ slot.index }}
            </span>
            <span
              v-if="slot.discountText"
              class="absolute right-0 top-0 rounded-bl-lg bg-red-50 px-2 py-0.5 text-[11px] text-red-600 font-semibold dark:bg-red-900/30 dark:text-red-300"
            >
              {{ slot.discountText }}
            </span>
            <span
              class="absolute bottom-1.5 right-2 rounded-full px-2 py-0.5 text-[11px] font-semibold"
              :class="slot.remaining > 0 ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300' : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-300'"
            >
              剩 {{ slot.remaining }} 颗
            </span>
            <img v-if="slot.reward.image" :src="slot.reward.image" :alt="slot.reward.name" class="max-h-16 max-w-16 object-contain">
            <div v-else class="grid h-16 w-16 place-items-center rounded-xl bg-white text-lg text-amber-600 font-bold shadow-sm dark:bg-gray-800">
              {{ String(slot.reward.name || '?').slice(0, 1) }}
            </div>
          </div>

          <div class="min-h-[122px] flex flex-1 flex-col p-3">
            <div class="line-clamp-2 text-center text-sm text-gray-900 font-semibold dark:text-gray-100">
              {{ slot.reward.name }}
            </div>
            <div class="mt-1 text-center">
              <span class="text-xs text-gray-500 dark:text-gray-400">单价</span>
              <span class="ml-1 text-sm text-amber-600 font-bold dark:text-amber-400">
                {{ formatCurrencyAmountByLabel(slot.price.count, slot.price.name) }}
              </span>
              <span class="ml-0.5 text-xs text-gray-500 dark:text-gray-400">{{ slot.price.name }}</span>
            </div>
            <div class="mt-1 text-center text-[12px] text-gray-500 dark:text-gray-400">
              整格 {{ formatCurrencyAmountByLabel(slotTotal(slot), slot.price.name) }} {{ slot.price.name }}
            </div>
            <div class="mt-1.5 flex items-center justify-center gap-2 text-[12px] text-gray-500 dark:text-gray-400">
              <span>限购 {{ slot.boughtCount }}/{{ slot.totalLimit }}</span>
              <span v-if="slot.price.balance !== null">余额 {{ formatCurrencyAmountByLabel(slot.price.balance, slot.price.name) }}</span>
            </div>
            <p v-if="slot.status !== 'available'" class="mt-1 text-center text-[12px] text-amber-600 dark:text-amber-400">
              {{ statusLabel(slot) }}
            </p>
            <BaseButton
              class="mt-auto w-full"
              variant="primary"
              :disabled="!canBuy(slot)"
              :loading="rarePurchasingIndex === slot.index"
              @click="choose(slot)"
            >
              {{ statusLabel(slot) }}
            </BaseButton>
          </div>
        </article>
      </div>
    </template>

    <PurchaseQuantityModal
      :show="quantityVisible"
      title="购买稀有种子"
      :item-name="selected ? `${selected.reward.name}（每份 1 颗）` : ''"
      :unit-price="Number(selected?.price.count || 0)"
      :currency-label="selected?.price.name || '货币'"
      :balance="selected?.price.balance ?? null"
      :max-quantity="selected ? maxCount(selected) : 1"
      :loading="rarePurchasingIndex !== null"
      @confirm="confirmPurchase"
      @close="closeQuantity"
      @cancel="closeQuantity"
    />
  </div>
</template>
