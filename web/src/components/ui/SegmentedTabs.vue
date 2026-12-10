<script setup lang="ts">
/**
 * 全站唯一的页签形态。
 *
 * 之前个人页用独立胶囊、设置页用卡内填充页签、分析页用下划线、商城用分段控件，
 * 同一个交互长四种样子。这里统一成一个分段控件，选项、计数和图标都由调用方传入。
 */
export interface SegmentedOption {
  value: string | number
  label: string
  count?: number
  icon?: string
}

withDefaults(defineProps<{
  options: SegmentedOption[]
  ariaLabel?: string
}>(), {
  ariaLabel: '切换视图',
})

const model = defineModel<string | number>({ required: true })
</script>

<template>
  <div class="segmented" role="group" :aria-label="ariaLabel">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="segmented-item"
      :class="{ 'is-active': model === option.value }"
      :aria-pressed="model === option.value"
      @click="model = option.value"
    >
      <span v-if="option.icon" :class="option.icon" class="text-base" />
      <span>{{ option.label }}</span>
      <span v-if="option.count" class="segmented-count">{{ option.count }}</span>
    </button>
  </div>
</template>
