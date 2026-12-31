<script setup lang="ts">
export interface FriendFilterOption {
  key: string
  label: string
  count?: number
}

withDefaults(defineProps<{
  placeholder?: string
  filters?: FriendFilterOption[]
  activeFilter?: string
  totalCount?: number
  filteredCount?: number
  showSearch?: boolean
  showRefresh?: boolean
  refreshing?: boolean
  refreshLabel?: string
}>(), {
  placeholder: '搜索好友昵称或 GID...',
  filters: () => [],
  activeFilter: 'all',
  totalCount: 0,
  filteredCount: 0,
  showSearch: true,
  showRefresh: true,
  refreshing: false,
  refreshLabel: '刷新列表',
})

const emit = defineEmits<{
  (e: 'update:activeFilter', key: string): void
  (e: 'refresh'): void
}>()

const keyword = defineModel<string>('keyword', { default: '' })
</script>

<template>
  <div class="ui-card flex flex-col gap-2.5 p-3">
    <div class="flex flex-wrap items-center gap-2.5">
      <div v-if="showSearch" class="relative min-w-44 flex-1 sm:max-w-xs">
        <span class="i-carbon-search pointer-events-none absolute left-3 top-1/2 text-sm text-[var(--text-3)] -translate-y-1/2" />
        <input
          v-model="keyword"
          type="text"
          :placeholder="placeholder"
          class="h-8.5 w-full border border-[var(--surface-border-strong)] rounded-lg bg-[var(--surface-1)] py-1.5 pl-8.5 pr-8 text-xs text-[var(--text-1)] outline-none transition-colors placeholder:text-[var(--text-3)] focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_1px_color-mix(in_srgb,var(--theme-primary)_24%,transparent)]"
        >
        <button
          v-if="keyword"
          type="button"
          class="absolute right-2 top-1/2 rounded p-0.5 text-[var(--text-3)] transition -translate-y-1/2 hover:text-[var(--text-1)]"
          aria-label="清空搜索"
          @click="keyword = ''"
        >
          <span class="i-carbon-close block text-xs" />
        </button>
      </div>

      <div v-if="filters.length" class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="item in filters"
          :key="item.key"
          type="button"
          class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition"
          :class="activeFilter === item.key
            ? 'text-[var(--on-primary)] shadow-xs'
            : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
          :style="activeFilter === item.key ? { backgroundColor: 'var(--theme-primary)' } : {}"
          @click="emit('update:activeFilter', item.key)"
        >
          <span>{{ item.label }}</span>
          <span v-if="item.count !== undefined" class="text-[11px] opacity-85 tabular-nums">{{ item.count }}</span>
        </button>
      </div>

      <slot name="extra" />

      <div class="ml-auto flex flex-wrap items-center gap-2">
        <span v-if="totalCount > 0" class="text-xs text-[var(--text-3)] tabular-nums">
          <template v-if="filteredCount !== totalCount">
            显示 {{ filteredCount }} / {{ totalCount }} 位
          </template>
          <template v-else>
            共 {{ totalCount }} 位
          </template>
        </span>
        <button
          v-if="showRefresh"
          type="button"
          class="inline-flex h-8 items-center gap-1.5 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 text-xs font-medium text-[var(--text-2)] transition hover:border-[color-mix(in_srgb,var(--theme-primary)_35%,var(--surface-border))] hover:text-[var(--text-1)] disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="refreshing"
          @click="emit('refresh')"
        >
          <span v-if="refreshing" class="i-svg-spinners-90-ring-with-bg text-sm" />
          <span v-else class="i-carbon-renew text-sm" />
          <span>{{ refreshLabel }}</span>
        </button>
      </div>
    </div>

    <div v-if="$slots.subbar" class="flex flex-wrap items-center gap-1.5 border-t border-[var(--surface-border)] pt-2">
      <slot name="subbar" />
    </div>
  </div>
</template>
