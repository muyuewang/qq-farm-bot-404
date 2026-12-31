<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import { formatGoldAmount } from '@/utils/number-format'

defineProps<{
  item: any
  currentLevel: number
  canAfford: boolean
  statusLabel: string
  hint: string
}>()

const emit = defineEmits<{
  (e: 'buy', item: any): void
}>()

const L = {
  price: '价格',
  gold: '金币',
  requiredLevel: '需求等级',
  seasons: '季数',
  exp: '每季经验',
  buy: '立即购买',
  canBuy: '可购买',
  priceUnknown: '价格未确认',
  valueUnknown: '—',
}
</script>

<template>
  <article class="ui-card-interactive min-h-[216px] min-w-0 flex flex-col overflow-hidden border border-[var(--surface-border-strong)] rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]">
    <div class="relative grid h-24 place-items-center border-b border-[var(--surface-border)] bg-[var(--surface-inset)]">
      <span class="absolute left-0 top-0 rounded-br-lg bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 font-semibold dark:bg-gray-700 dark:text-gray-300">
        #{{ item.itemId }}
      </span>
      <span class="absolute right-0 top-0 rounded-bl-lg bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 font-semibold dark:bg-emerald-900/20 dark:text-emerald-300">
        Lv.{{ item.seedLevel }}
      </span>
      <img v-if="item.image" :src="item.image" :alt="item.name" class="max-h-14 max-w-14 object-contain">
      <div v-else class="grid h-14 w-14 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
        {{ String(item.name || '?').slice(0, 1) }}
      </div>
    </div>

    <div class="min-h-[120px] flex flex-1 flex-col p-3">
      <div class="line-clamp-2 text-center text-sm text-gray-900 font-semibold dark:text-gray-100">
        {{ item.name }}
      </div>
      <div class="mt-1 text-center text-xs text-amber-600 font-semibold dark:text-amber-400">
        {{ item.price === null ? L.priceUnknown : `${L.price} ${formatGoldAmount(item.price)} ${L.gold}` }}
      </div>
      <div class="mt-2 text-[12px] text-gray-500 leading-5 dark:text-gray-400">
        <div>{{ L.requiredLevel }} {{ item.requiredLevel }}</div>
        <div class="truncate">
          {{ L.seasons }} {{ item.seasons ?? L.valueUnknown }} / {{ L.exp }} {{ item.expPerSeason?.toLocaleString?.() ?? L.valueUnknown }}
        </div>
      </div>
      <p class="line-clamp-2 mt-1 text-[12px] text-gray-500 leading-5 dark:text-gray-400">
        {{ hint }}
      </p>
      <BaseButton
        class="mt-auto w-full"
        variant="primary"
        :disabled="!item.id || !item.unlocked || item.isSoldOut || currentLevel < item.requiredLevel || !canAfford"
        @click="emit('buy', item)"
      >
        {{ statusLabel === L.canBuy ? L.buy : statusLabel }}
      </BaseButton>
    </div>
  </article>
</template>
