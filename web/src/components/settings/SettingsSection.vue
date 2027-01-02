<script setup lang="ts">
/**
 * 系统设置里的标准卡片：统一「图标 + 标题 + 说明 + 右侧操作」的头部。
 *
 * id / data-nav 由父级透传（用于左侧目录锚点与滚动高亮），
 * 所以根元素不要自己写死 id。
 */
withDefaults(defineProps<{
  title: string
  subtitle?: string
  icon: string
  tone?: 'green' | 'lime' | 'amber' | 'orange' | 'blue' | 'violet' | 'sky' | 'rose'
}>(), { tone: 'green' })

const toneClass: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-600 ring-1 ring-inset ring-emerald-200/70 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800/60',
  lime: 'bg-lime-50 text-lime-700 ring-1 ring-inset ring-lime-200/70 dark:bg-lime-950/40 dark:text-lime-300 dark:ring-lime-800/60',
  amber: 'bg-amber-50 text-amber-600 ring-1 ring-inset ring-amber-200/70 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-800/60',
  orange: 'bg-orange-50 text-orange-600 ring-1 ring-inset ring-orange-200/70 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-800/60',
  blue: 'bg-blue-50 text-blue-600 ring-1 ring-inset ring-blue-200/70 dark:bg-blue-950/40 dark:text-blue-300 dark:ring-blue-800/60',
  violet: 'bg-violet-50 text-violet-600 ring-1 ring-inset ring-violet-200/70 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-800/60',
  sky: 'bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-200/70 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-800/60',
  rose: 'bg-rose-50 text-rose-600 ring-1 ring-inset ring-rose-200/70 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-800/60',
}
</script>

<template>
  <section class="farm-card settings-section scroll-mt-24 border border-gray-200/80 rounded-xl bg-white p-4 sm:p-5 dark:border-gray-700/80 dark:bg-gray-800/80">
    <div class="mb-4 flex flex-wrap gap-3 border-b border-gray-100 pb-3.5 dark:border-gray-700/70" :class="subtitle ? 'items-start' : 'items-center'">
      <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg" :class="toneClass[tone]">
        <span class="text-xl" :class="icon" aria-hidden="true" />
      </div>
      <div class="min-w-0 flex-1">
        <h4 class="text-sm text-gray-900 font-semibold leading-5 sm:text-base dark:text-gray-100">
          {{ title }}
        </h4>
        <p v-if="subtitle" class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
          {{ subtitle }}
        </p>
      </div>
      <div v-if="$slots.extra" class="flex shrink-0 items-center gap-2">
        <slot name="extra" />
      </div>
    </div>
    <slot />
  </section>
</template>
