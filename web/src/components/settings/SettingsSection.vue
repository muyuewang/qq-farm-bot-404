<script setup lang="ts">
/**
 * 系统设置里的标准卡片：统一「图标 + 标题 + 说明 + 右侧操作」的头部。
 *
 * 为什么要抽出来：设置页的卡片会一直加，每张手写一遍 header 必然漂移
 * （图标色、间距、圆角各写各的）。这里固定一套，新增分区只要一行标签。
 *
 * id / data-nav 由父级透传（用于左侧目录锚点与滚动高亮），
 * 所以根元素不要自己写死 id。
 */
withDefaults(defineProps<{
  title: string
  subtitle?: string
  icon: string
  tone?: 'green' | 'amber' | 'blue' | 'violet' | 'sky' | 'rose'
}>(), { tone: 'green' })

const toneClass: Record<string, string> = {
  green: 'bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400',
  blue: 'bg-blue-50 text-blue-600 dark:bg-blue-900/25 dark:text-blue-400',
  violet: 'bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-400',
  sky: 'bg-sky-50 text-sky-600 dark:bg-sky-900/25 dark:text-sky-400',
  rose: 'bg-rose-50 text-rose-600 dark:bg-rose-900/25 dark:text-rose-400',
}
</script>

<template>
  <section class="farm-card settings-section rounded-lg p-4">
    <div class="mb-4 flex gap-3" :class="subtitle ? 'items-start' : 'items-center'">
      <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg" :class="toneClass[tone]">
        <span class="text-xl" :class="icon" />
      </div>
      <div class="min-w-0 flex-1">
        <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
          {{ title }}
        </h4>
        <p v-if="subtitle" class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
          {{ subtitle }}
        </p>
      </div>
      <slot name="extra" />
    </div>
    <slot />
  </section>
</template>
