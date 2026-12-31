<script setup lang="ts">
import type { RanchCareer } from '@/utils/ranch'
import { computed, reactive } from 'vue'
import { formatQuantity } from '@/utils/ranch'

/**
 * 牧场生涯。
 *
 * 数据来自生涯接口的 ranch 段（core/src/services/career.ts），只有 overview 视图会带。
 * 三个累计数是服务端长期累计值，不是本次会话统计，所以不加「今日」之类的措辞。
 */
const props = defineProps<{ career: RanchCareer }>()

const failedIcons = reactive<Record<string, boolean>>({})

const metrics = computed(() => [
  {
    key: 'harvest',
    label: '累计收获',
    icon: 'i-carbon-crop-growth',
    toneClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
    value: formatQuantity(props.career.harvest),
  },
  {
    key: 'mature',
    label: '培养成熟',
    icon: 'i-carbon-growth',
    toneClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
    value: formatQuantity(props.career.mature),
  },
  {
    key: 'steal',
    label: '累计偷取',
    icon: 'i-carbon-shopping-bag',
    toneClass: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
    value: formatQuantity(props.career.steal),
  },
])

/** 产物排行：count 是十进制字符串，可能超出安全整数，必须用 BigInt 比较。 */
const ranking = computed(() => [...props.career.products]
  .sort((left, right) => {
    const a = BigInt(/^-?\d+$/.test(left.count) ? left.count : '0')
    const b = BigInt(/^-?\d+$/.test(right.count) ? right.count : '0')
    return a === b ? 0 : (a > b ? -1 : 1)
  })
  .slice(0, 4))

function markIconFailed(productId: string) {
  failedIcons[productId] = true
}

function getFallbackLabel(name: string) {
  const trimmed = name.trim()
  return trimmed ? trimmed.slice(0, 1) : '产'
}
</script>

<template>
  <div class="ui-card flex flex-col gap-2.5 p-3.5">
    <div class="ui-card-head">
      <h3 class="ui-card-title">
        <span class="i-carbon-trophy text-[var(--theme-primary)]" />
        <span>牧场生涯</span>
      </h3>
      <span class="ui-card-count">历史累计</span>
    </div>

    <div class="grid gap-2.5 lg:grid-cols-2">
      <div class="grid grid-cols-3 gap-2">
        <div
          v-for="metric in metrics"
          :key="metric.key"
          class="ui-subtle-panel min-w-0 rounded-xl px-3 py-2 transition hover:border-[var(--theme-primary)]/35 hover:shadow-sm"
        >
          <div class="flex items-center gap-1.5 text-xs text-[var(--text-2)]">
            <span class="h-5 w-5 inline-flex shrink-0 items-center justify-center rounded-md" :class="metric.toneClass">
              <span class="text-xs" :class="metric.icon" />
            </span>
            <span class="truncate">{{ metric.label }}</span>
          </div>
          <div class="mt-1.5 truncate text-lg text-[var(--text-1)] font-bold leading-tight tabular-nums" :title="metric.value">
            {{ metric.value }}
          </div>
        </div>
      </div>

      <div v-if="ranking.length" class="grid grid-cols-2 gap-2 border-[var(--surface-border)] text-xs lg:border-l lg:pl-3.5">
        <div
          v-for="product in ranking"
          :key="product.id"
          class="ui-subtle-panel min-w-0 flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 transition hover:border-[var(--theme-primary)]/35 hover:shadow-sm hover:-translate-y-0.5"
        >
          <div class="h-8 w-8 flex shrink-0 items-center justify-center overflow-hidden border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)]">
            <img
              v-if="product.image && !failedIcons[product.id]"
              :src="product.image"
              :alt="product.name"
              class="h-6 w-6 object-contain"
              loading="lazy"
              @error="markIconFailed(product.id)"
            >
            <span
              v-else
              class="text-xs text-[var(--theme-primary)] font-semibold"
              aria-hidden="true"
            >
              {{ getFallbackLabel(product.name) }}
            </span>
          </div>
          <div class="min-w-0 flex flex-1 items-center justify-between gap-2">
            <span class="min-w-0 truncate text-[var(--text-2)] font-medium" :title="product.name">{{ product.name }}</span>
            <b class="shrink-0 text-sm text-[var(--text-1)] font-bold tabular-nums">{{ formatQuantity(product.count) }}</b>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
