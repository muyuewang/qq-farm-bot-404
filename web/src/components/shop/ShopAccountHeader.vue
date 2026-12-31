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
    tone: 'ui-currency-pill__icon--gold',
  },
  {
    label: L.coupon,
    icon: '/game-config/resource-icons/coupon.png',
    value: () => props.coupon,
    currency: 'coupon' as ResourceCurrency,
    tone: 'ui-currency-pill__icon--coupon',
  },
  {
    label: L.diamond,
    icon: '/game-config/resource-icons/diamond.png',
    value: () => props.diamond,
    currency: 'coupon' as ResourceCurrency,
    tone: 'ui-currency-pill__icon--diamond',
  },
  {
    label: L.goldBean,
    icon: '/game-config/resource-icons/gold-bean.png',
    value: () => props.goldBean,
    currency: 'goldBean' as ResourceCurrency,
    tone: 'ui-currency-pill__icon--bean',
  },
]
</script>

<template>
  <div class="ui-asset-bar min-w-0">
    <div
      v-for="item in resourcePills"
      :key="item.label"
      class="ui-currency-pill"
    >
      <span class="ui-currency-pill__icon" :class="item.tone">
        <img :src="item.icon" :alt="item.label">
      </span>
      <span class="ui-currency-pill__body">
        <span class="ui-currency-pill__label">{{ item.label }}</span>
        <strong class="ui-currency-pill__value">{{ item.value() === null ? L.unknown : formatCurrencyAmount(item.value(), item.currency) }}</strong>
      </span>
    </div>
    <div class="ui-account-pill">
      <span class="ui-account-pill__lv">Lv.{{ level }}</span>
      <span class="ui-account-pill__name" :title="accountName || L.none">{{ accountName || L.none }}</span>
    </div>
  </div>
</template>
