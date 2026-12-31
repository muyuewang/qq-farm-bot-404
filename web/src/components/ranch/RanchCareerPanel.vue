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

/** 产物列表按累计产出倒序展示全部已产出种类，count 可能超出安全整数，用 BigInt 比较。 */
const products = computed(() => [...props.career.products]
  .sort((left, right) => {
    const a = toBigIntCount(left.count)
    const b = toBigIntCount(right.count)
    return a === b ? 0 : (a > b ? -1 : 1)
  })
  .map((product, index) => ({
    ...product,
    rank: index + 1,
  })))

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
    <div class="ranch-career__top">
      <div class="ranch-career__title-wrap">
        <span class="ranch-career__emblem">
          <span class="i-carbon-trophy" aria-hidden="true" />
        </span>
        <h3 class="ranch-career__title">
          牧场生涯
        </h3>
        <span class="ranch-career__tag">历史累计</span>
      </div>

      <div class="ranch-career__metrics">
        <div
          v-for="metric in metrics"
          :key="metric.key"
          class="ranch-career__metric"
          :data-tone="metric.tone"
        >
          <span class="ranch-career__metric-icon">
            <span :class="metric.icon" aria-hidden="true" />
          </span>
          <span class="ranch-career__metric-label">{{ metric.label }}</span>
          <strong class="ranch-career__metric-value tabular-nums" :title="metric.value">
            {{ metric.value }}
          </strong>
        </div>
      </div>
    </div>

    <div v-if="products.length" class="ranch-career__products-wrap">
      <div class="ranch-career__products-head">
        <span>热门产物</span>
        <span class="tabular-nums">共 {{ products.length }} 种</span>
      </div>
      <div class="ranch-career__products">
        <div
          v-for="product in products"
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
            <span v-if="product.rank <= 3" class="ranch-career__rank" :data-rank="product.rank">{{ product.rank }}</span>
          </div>
          <span class="ranch-career__product-name" :title="product.name">{{ product.name }}</span>
          <strong class="ranch-career__product-count tabular-nums" :title="formatQuantity(product.count)">
            {{ formatQuantity(product.count) }}
          </strong>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ranch-career {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px;
}

.ranch-career__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.ranch-career__title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ranch-career__emblem {
  display: inline-flex;
  width: 26px;
  height: 26px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-primary) 11%, transparent);
  color: var(--theme-primary);
  font-size: 0.9375rem;
}

.ranch-career__title {
  margin: 0;
  color: var(--text-1);
  font-size: 0.875rem;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
}

.ranch-career__tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--surface-inset);
  color: var(--text-3);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  white-space: nowrap;
}

.ranch-career__metrics {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

.ranch-career__metric {
  --metric-color: var(--theme-primary);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 5px 10px;
  border: 1px solid color-mix(in srgb, var(--metric-color) 18%, var(--surface-border));
  border-radius: 8px;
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

.ranch-career__metric-icon {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: color-mix(in srgb, var(--metric-color) 14%, transparent);
  color: var(--metric-color);
  font-size: 0.75rem;
}

.ranch-career__metric-label {
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 500;
  white-space: nowrap;
}

.ranch-career__metric-value {
  color: var(--text-1);
  font-size: 0.9375rem;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.2;
  white-space: nowrap;
}

.ranch-career__products-wrap {
  display: flex;
  flex-direction: column;
  gap: 7px;
  border-top: 1px solid var(--surface-border);
  padding-top: 9px;
}

.ranch-career__products-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
}

.ranch-career__products {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
  gap: 6px;
}

.ranch-career__product {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 5px 9px 5px 6px;
  border: 1px solid var(--surface-border);
  border-radius: 8px;
  background: var(--surface-2);
  transition: border-color 140ms ease;
}

.ranch-career__product:hover {
  border-color: color-mix(in srgb, var(--theme-primary) 32%, var(--surface-border));
}

.ranch-career__thumb {
  position: relative;
  display: flex;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--surface-border);
  border-radius: 6px;
  background: var(--surface-1);
}

.ranch-career__thumb img {
  width: 20px;
  height: 20px;
  object-fit: contain;
}

.ranch-career__thumb-fallback {
  color: var(--theme-primary);
  font-size: 0.7rem;
  font-weight: 700;
}

.ranch-career__rank {
  position: absolute;
  top: -4px;
  left: -4px;
  display: inline-flex;
  min-width: 14px;
  height: 14px;
  align-items: center;
  justify-content: center;
  padding: 0 3px;
  border-radius: 4px;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
}

.ranch-career__rank[data-rank='1'] {
  background: #f59e0b;
}

.ranch-career__rank[data-rank='2'] {
  background: #64748b;
}

.ranch-career__rank[data-rank='3'] {
  background: #c27803;
}

.ranch-career__product-name {
  min-width: 0;
  flex: 1;
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ranch-career__product-count {
  flex: 0 0 auto;
  color: var(--text-1);
  font-size: 0.8125rem;
  font-weight: 700;
}

@media (max-width: 640px) {
  .ranch-career__metrics {
    width: 100%;
    justify-content: flex-start;
  }

  .ranch-career__metric {
    flex: 1 1 auto;
    justify-content: center;
  }
}
</style>
