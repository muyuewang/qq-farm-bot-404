<script setup lang="ts">
import type { ResourceCurrency } from '@/utils/number-format'
import { formatCurrencyAmount } from '@/utils/number-format'

const props = defineProps<{
  accountName?: string
  level: number
  gold: number | null
  coupon: number | null
  diamond: number | null
  goldBean: number | null
}>()

const L = {
  gold: '\u91D1\u5E01',
  coupon: '\u70B9\u5238',
  diamond: '\u94BB\u77F3',
  goldBean: '\u91D1\u8C46\u8C46',
  none: '\u672A\u9009\u62E9',
  unknown: '\u672A\u786E\u8BA4',
}

const resourcePills = [
  {
    label: L.gold,
    icon: '/game-config/resource-icons/gold.png',
    value: () => props.gold,
    currency: 'gold' as ResourceCurrency,
    class: 'text-[var(--text-1)]',
  },
  {
    label: L.coupon,
    icon: '/game-config/resource-icons/coupon.png',
    value: () => props.coupon,
    currency: 'coupon' as ResourceCurrency,
    class: 'text-[var(--text-1)]',
  },
  {
    label: L.diamond,
    icon: '/game-config/resource-icons/diamond.png',
    value: () => props.diamond,
    currency: 'coupon' as ResourceCurrency,
    class: 'text-[var(--text-1)]',
  },
  {
    label: L.goldBean,
    icon: '/game-config/resource-icons/gold-bean.png',
    value: () => props.goldBean,
    currency: 'goldBean' as ResourceCurrency,
    class: 'text-[var(--text-1)]',
  },
]
</script>

<template>
  <div class="min-w-0 flex flex-wrap items-center gap-2">
    <div
      v-for="item in resourcePills"
      :key="item.label"
      class="h-8 flex items-center gap-2 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2.5 text-xs"
      :class="item.class"
    >
      <img :src="item.icon" :alt="item.label" class="h-4.5 w-4.5 shrink-0 object-contain">
      <span>{{ item.label }} {{ item.value() === null ? L.unknown : formatCurrencyAmount(item.value(), item.currency) }}</span>
    </div>
    <div class="h-8 flex items-center rounded-lg bg-[var(--surface-2)] px-2.5 text-xs text-[var(--text-2)]">
      Lv.{{ level }} {{ accountName || L.none }}
    </div>
  </div>
</template>
