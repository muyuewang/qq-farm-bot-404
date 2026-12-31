<script setup lang="ts">
import type { RanchCareer } from '@/utils/ranch'
import { computed, reactive } from 'vue'
import { formatQuantity } from '@/utils/ranch'

/**
 * 牧场生涯。
 *
 * 数据来自生涯接口的 ranch 段（core/src/services/career.ts），在「个人 → 我的牧场」（animals 视图）下发。
 * 三个累计数是服务端长期累计值，不是本次会话统计，所以不加「今日」之类的措辞。
 */
const props = defineProps<{ career: RanchCareer }>()

const failedIcons = reactive<Record<string, boolean>>({})

const metrics = computed(() => [
  {
    key: 'harvest',
    label: '累计收获',
    icon: 'i-carbon-crop-growth',
    tone: 'emerald',
    value: formatQuantity(props.career.harvest),
  },
  {
    key: 'mature',
    label: '培养成熟',
    icon: 'i-carbon-growth',
    tone: 'sky',
    value: formatQuantity(props.career.mature),
  },
  {
    key: 'steal',
    label: '累计偷取',
    icon: 'i-carbon-shopping-bag',
    tone: 'amber',
    value: formatQuantity(props.career.steal),
  },
])

function toBigIntCount(raw: string): bigint {
  return /^-?\d+$/.test(raw) ? BigInt(raw) : 0n
}

/** 产物排行：count 是十进制字符串，可能超出安全整数，必须用 BigInt 比较与求比例。 */
const ranking = computed(() => {
  const sorted = [...props.career.products]
    .sort((left, right) => {
      const a = toBigIntCount(left.count)
      const b = toBigIntCount(right.count)
      return a === b ? 0 : (a > b ? -1 : 1)
    })
    .slice(0, 4)

  const maxCount = sorted[0] ? toBigIntCount(sorted[0].count) : 0n
  return sorted.map((product, index) => {
    const count = toBigIntCount(product.count)
    const percent = maxCount > 0n && count > 0n
      ? Math.max(8, Math.min(100, Number((count * 100n) / maxCount)))
      : 0
    return {
      ...product,
      rank: index + 1,
      percent,
    }
  })
})

function markIconFailed(productId: string) {
  failedIcons[productId] = true
}

function getFallbackLabel(name: string) {
  const trimmed = name.trim()
  return trimmed ? trimmed.slice(0, 1) : '产'
}
</script>

<template>
  <section class="ui-card ranch-career">
    <div class="ranch-career__head">
      <div class="ranch-career__title-wrap">
        <span class="ranch-career__emblem">
          <span class="i-carbon-trophy" aria-hidden="true" />
        </span>
        <div class="min-w-0">
          <h3 class="ranch-career__title">
            牧场生涯
          </h3>
        </div>
      </div>
      <div class="ranch-career__tags">
        <span v-if="career.products.length" class="ranch-career__tag">
          已产出 {{ career.products.length }} 种
        </span>
        <span class="ranch-career__tag ranch-career__tag--muted">历史累计</span>
      </div>
    </div>

    <div class="ranch-career__body" :class="{ 'ranch-career__body--split': ranking.length > 0 }">
      <div class="ranch-career__metrics">
        <div
          v-for="metric in metrics"
          :key="metric.key"
          class="ranch-career__metric"
          :data-tone="metric.tone"
        >
          <div class="ranch-career__metric-top">
            <span class="ranch-career__metric-icon">
              <span :class="metric.icon" aria-hidden="true" />
            </span>
            <span class="ranch-career__metric-label">{{ metric.label }}</span>
          </div>
          <div class="ranch-career__metric-value tabular-nums" :title="metric.value">
            {{ metric.value }}
          </div>
        </div>
      </div>

      <div v-if="ranking.length" class="ranch-career__ranking">
        <div class="ranch-career__section-label">
          <span>热门产物</span>
          <span class="tabular-nums">TOP {{ ranking.length }}</span>
        </div>
        <div class="ranch-career__products">
          <div
            v-for="product in ranking"
            :key="product.id"
            class="ranch-career__product"
          >
            <div class="ranch-career__thumb">
              <img
                v-if="product.image && !failedIcons[product.id]"
                :src="product.image"
                :alt="product.name"
                loading="lazy"
                @error="markIconFailed(product.id)"
              >
              <span v-else class="ranch-career__thumb-fallback" aria-hidden="true">
                {{ getFallbackLabel(product.name) }}
              </span>
              <span class="ranch-career__rank" :data-rank="product.rank">{{ product.rank }}</span>
            </div>
            <div class="ranch-career__product-body">
              <div class="ranch-career__product-row">
                <span class="ranch-career__product-name" :title="product.name">{{ product.name }}</span>
                <b class="ranch-career__product-count tabular-nums">{{ formatQuantity(product.count) }}</b>
              </div>
              <div class="ranch-career__bar" aria-hidden="true">
                <div class="ranch-career__bar-fill" :data-rank="product.rank" :style="{ width: `${product.percent}%` }" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ranch-career {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
}

.ranch-career__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ranch-career__title-wrap {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.ranch-career__emblem {
  display: inline-flex;
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: color-mix(in srgb, var(--theme-primary) 11%, transparent);
  color: var(--theme-primary);
  font-size: 1rem;
}

.ranch-career__title {
  margin: 0;
  color: var(--text-1);
  font-size: 0.9375rem;
  font-weight: 700;
  line-height: 1.3;
}

.ranch-career__tags {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ranch-career__tag {
  padding: 2px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--theme-primary) 10%, transparent);
  color: var(--theme-primary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
}

.ranch-career__tag--muted {
  background: var(--surface-inset);
  color: var(--text-3);
}

.ranch-career__body {
  display: grid;
  gap: 12px;
}

@media (min-width: 1024px) {
  .ranch-career__body--split {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr);
    align-items: stretch;
  }
}

.ranch-career__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 460px) {
  .ranch-career__metrics {
    grid-template-columns: 1fr;
  }
}

.ranch-career__metric {
  --metric-color: var(--theme-primary);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid color-mix(in srgb, var(--metric-color) 18%, var(--surface-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--metric-color) 5%, var(--surface-2));
  transition: border-color 140ms ease;
}

.ranch-career__metric:hover {
  border-color: color-mix(in srgb, var(--metric-color) 36%, var(--surface-border));
}

.ranch-career__metric[data-tone='emerald'] {
  --metric-color: #16a34a;
}

.ranch-career__metric[data-tone='sky'] {
  --metric-color: #0284c7;
}

.ranch-career__metric[data-tone='amber'] {
  --metric-color: #d97706;
}

:global(.dark) .ranch-career__metric[data-tone='emerald'] {
  --metric-color: #4ade80;
}

:global(.dark) .ranch-career__metric[data-tone='sky'] {
  --metric-color: #38bdf8;
}

:global(.dark) .ranch-career__metric[data-tone='amber'] {
  --metric-color: #fbbf24;
}

.ranch-career__metric-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ranch-career__metric-icon {
  display: inline-flex;
  width: 24px;
  height: 24px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: color-mix(in srgb, var(--metric-color) 14%, transparent);
  color: var(--metric-color);
  font-size: 0.8125rem;
}

.ranch-career__metric-label {
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ranch-career__metric-value {
  color: var(--text-1);
  font-size: 1.25rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ranch-career__ranking {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

@media (min-width: 1024px) {
  .ranch-career__ranking {
    border-left: 1px solid var(--surface-border);
    padding-left: 14px;
  }
}

.ranch-career__section-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
}

.ranch-career__products {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 560px) {
  .ranch-career__products {
    grid-template-columns: 1fr;
  }
}

.ranch-career__product {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--surface-border);
  border-radius: 10px;
  background: var(--surface-2);
  transition: border-color 140ms ease;
}

.ranch-career__product:hover {
  border-color: color-mix(in srgb, var(--theme-primary) 32%, var(--surface-border));
}

.ranch-career__thumb {
  position: relative;
  display: flex;
  width: 36px;
  height: 36px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--surface-border);
  border-radius: 8px;
  background: var(--surface-1);
}

.ranch-career__thumb img {
  width: 26px;
  height: 26px;
  object-fit: contain;
}

.ranch-career__thumb-fallback {
  color: var(--theme-primary);
  font-size: 0.75rem;
  font-weight: 700;
}

.ranch-career__rank {
  position: absolute;
  top: -5px;
  left: -5px;
  display: inline-flex;
  min-width: 16px;
  height: 16px;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  border-radius: 5px;
  background: var(--surface-inset);
  color: var(--text-2);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.ranch-career__rank[data-rank='1'] {
  background: #f59e0b;
  color: #fff;
}

.ranch-career__rank[data-rank='2'] {
  background: #64748b;
  color: #fff;
}

.ranch-career__rank[data-rank='3'] {
  background: #c27803;
  color: #fff;
}

.ranch-career__product-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.ranch-career__product-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.ranch-career__product-name {
  color: var(--text-2);
  font-size: 0.78125rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ranch-career__product-count {
  flex: 0 0 auto;
  color: var(--text-1);
  font-size: 0.84375rem;
  font-weight: 700;
}

.ranch-career__bar {
  height: 4px;
  width: 100%;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface-border) 85%, transparent);
}

.ranch-career__bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--theme-primary);
}

.ranch-career__bar-fill[data-rank='1'] {
  background: #f59e0b;
}

.ranch-career__bar-fill[data-rank='2'] {
  background: #0284c7;
}

.ranch-career__bar-fill[data-rank='3'] {
  background: #16a34a;
}
</style>
