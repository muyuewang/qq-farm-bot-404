<script setup lang="ts">
/**
 * 空数据 / 未选账号 / 加载失败的统一占位。
 * 之前每页各写一段 `rounded-lg bg-white p-8 text-center`，图标尺寸和文案层级都不一样。
 */
withDefaults(defineProps<{
  icon?: string
  title: string
  description?: string
  /** card 用在页面级占位，panel 嵌在卡片内部时用，避免双层边框。 */
  variant?: 'card' | 'panel'
  tone?: 'neutral' | 'danger'
}>(), {
  icon: 'i-carbon-information',
  variant: 'card',
  tone: 'neutral',
  description: '',
})
</script>

<template>
  <div
    class="empty-state"
    :class="[variant === 'card' ? 'ui-card' : 'empty-state--panel', tone === 'danger' ? 'is-danger' : '']"
  >
    <span class="empty-state-icon" :class="icon" />
    <p class="empty-state-title">
      {{ title }}
    </p>
    <p v-if="description" class="empty-state-desc">
      {{ description }}
    </p>
    <div v-if="$slots.action" class="empty-state-action">
      <slot name="action" />
    </div>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  min-height: 11rem;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2rem 1.5rem;
  text-align: center;
}

.empty-state--panel {
  border: 1px dashed var(--surface-border);
  border-radius: var(--r-md);
  background: var(--surface-inset);
}

.empty-state-icon {
  display: inline-grid;
  width: 3rem;
  height: 3rem;
  place-items: center;
  margin-bottom: 0.75rem;
  border: 1px solid var(--surface-border);
  border-radius: 1rem;
  background: var(--surface-inset);
  color: var(--text-3);
  font-size: 1.5rem;
}

.is-danger .empty-state-icon {
  border-color: color-mix(in srgb, var(--danger) 28%, transparent);
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}

.empty-state-title {
  color: var(--text-1);
  font-size: 0.875rem;
  font-weight: 600;
}

.empty-state-desc {
  max-width: 26rem;
  margin-top: 0.375rem;
  color: var(--text-3);
  font-size: 0.8125rem;
  line-height: 1.6;
}

.empty-state-action {
  margin-top: 1rem;
}
</style>
