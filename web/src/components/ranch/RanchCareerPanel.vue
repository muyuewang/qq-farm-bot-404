<script setup lang="ts">
import type { RanchCareer } from '@/utils/ranch'
import { computed } from 'vue'
import { formatQuantity } from '@/utils/ranch'

/**
 * 牧场生涯。
 *
 * 数据来自生涯接口的 ranch 段（core/src/services/career.ts），在「个人 → 我的牧场」（animals 视图）下发。
 * 三个累计数是服务端长期累计值，不是本次会话统计，所以不加「今日」之类的措辞。
 */
const props = defineProps<{ career: RanchCareer }>()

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
</script>

<template>
  <section class="ui-card ranch-career">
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
  </section>
</template>

<style scoped>
.ranch-career {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 10px 14px;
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
  padding: 6px 11px;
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
