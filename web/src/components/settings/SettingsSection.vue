<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, watch } from 'vue'
import { SETTINGS_VIEW_CONTEXT_KEY } from '@/components/settings/settings-view-context'

/**
 * 系统设置与账号设置的标准卡片：统一「图标 + 标题 + 徽标 + 说明 + 右侧操作」头部。
 *
 * id / data-nav 由父级透传（用于左侧目录锚点、ScrollSpy 与折叠联动），
 * 所以根元素不要自己写死 id。
 */
const props = withDefaults(defineProps<{
  title: string
  subtitle?: string
  icon: string
  tone?: 'green' | 'lime' | 'amber' | 'orange' | 'blue' | 'violet' | 'sky' | 'rose'
  collapsible?: boolean
  defaultCollapsed?: boolean
  badge?: string
  active?: boolean
  alwaysVisible?: boolean
}>(), {
  tone: 'green',
  collapsible: false,
  defaultCollapsed: false,
  active: undefined,
  alwaysVisible: false,
})

const attrs = useAttrs()
const ctx = inject(SETTINGS_VIEW_CONTEXT_KEY, null)

const sectionRef = ref<HTMLElement | null>(null)
// defaultCollapsed 仅在挂载初始化时生效，不 watch active 自动收起，避免用户刚点开关卡片就突然合上。
const isCollapsed = ref(props.collapsible && props.defaultCollapsed)

const sectionId = computed(() => {
  const raw = attrs.id
  return typeof raw === 'string' ? raw : ''
})

const normalizedQuery = computed(() => (ctx?.searchQuery.value || '').trim().toLowerCase())
const isSearchActive = computed(() => normalizedQuery.value.length > 0)
const isSearchMatched = ref(true)

function evaluateSearchMatch() {
  if (!isSearchActive.value) {
    isSearchMatched.value = true
    return
  }
  const text = (sectionRef.value?.textContent || '').toLowerCase()
  isSearchMatched.value = text.includes(normalizedQuery.value)
}

const isExpanded = computed(() => {
  if (!props.collapsible)
    return true
  if (isSearchActive.value && isSearchMatched.value)
    return true
  return !isCollapsed.value
})

const isVisible = computed(() => {
  if (isSearchActive.value && !isSearchMatched.value)
    return false
  if (ctx?.onlyEnabled.value && props.active === false && !props.alwaysVisible)
    return false
  return true
})

function toggleCollapsed() {
  if (!props.collapsible)
    return
  isCollapsed.value = !isCollapsed.value
}

function reportVisibility(visible: boolean) {
  if (ctx?.setSectionVisible && sectionId.value)
    ctx.setSectionVisible(sectionId.value, visible)
}

watch(
  normalizedQuery,
  async () => {
    await nextTick()
    evaluateSearchMatch()
  },
  { immediate: true },
)

watch(
  () => ctx?.expandCommand.value,
  (cmd) => {
    if (!cmd)
      return
    if (cmd.mode === 'expand') {
      isCollapsed.value = false
    }
    else if (cmd.mode === 'collapse') {
      if (props.collapsible)
        isCollapsed.value = true
    }
    else if (cmd.mode === 'expand-id') {
      if (cmd.targetId && cmd.targetId === sectionId.value)
        isCollapsed.value = false
    }
  },
)

watch(isVisible, (visible) => {
  reportVisibility(visible)
})

onMounted(() => {
  evaluateSearchMatch()
  reportVisibility(isVisible.value)
})

onBeforeUnmount(() => {
  if (ctx?.setSectionVisible && sectionId.value)
    ctx.setSectionVisible(sectionId.value, true)
})

const badgeClass = computed(() => {
  if (props.active === true)
    return 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/70 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800/60'
  return 'bg-[var(--surface-2)] text-[var(--text-2)] ring-1 ring-inset ring-[var(--surface-border)]'
})

const activeAccentClass: Record<string, string> = {
  green: 'border-l-emerald-500',
  lime: 'border-l-lime-500',
  amber: 'border-l-amber-500',
  orange: 'border-l-orange-500',
  blue: 'border-l-blue-500',
  violet: 'border-l-violet-500',
  sky: 'border-l-sky-500',
  rose: 'border-l-rose-500',
}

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
  <section
    ref="sectionRef"
    v-show="isVisible"
    class="farm-card settings-section scroll-mt-24 border border-l-[3px] border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 shadow-[var(--shadow-1)] transition-all duration-150 sm:p-5"
    :class="[
      active === true ? activeAccentClass[tone] : 'border-l-slate-300/80 dark:border-l-slate-600/80',
      collapsible ? 'hover:border-[var(--surface-border-strong)] hover:shadow-[var(--shadow-2)]' : '',
      collapsible && isExpanded ? 'border-[var(--surface-border-strong)]' : '',
      isSearchActive && isSearchMatched ? 'ring-1 ring-[var(--theme-primary)]/40' : '',
    ]"
  >
    <div
      class="flex flex-wrap gap-3"
      :class="[
        subtitle && isExpanded ? 'items-start' : 'items-center',
        isExpanded ? 'mb-4 border-b border-[var(--surface-border)] pb-3.5' : '',
      ]"
    >
      <button
        v-if="collapsible"
        type="button"
        :aria-expanded="isExpanded"
        class="group min-w-0 flex flex-1 items-center gap-3 rounded-lg text-left transition -m-1 p-1 hover:bg-gray-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-primary)]/40 dark:hover:bg-gray-700/35"
        @click="toggleCollapsed"
      >
        <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg" :class="toneClass[tone]">
          <span class="text-xl" :class="icon" aria-hidden="true" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm text-gray-900 font-semibold leading-5 sm:text-base dark:text-gray-100">
              {{ title }}
            </h4>
            <span
              v-if="badge"
              class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4"
              :class="badgeClass"
            >
              {{ badge }}
            </span>
          </div>
          <p v-if="subtitle && isExpanded" class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
            {{ subtitle }}
          </p>
        </div>
        <span class="h-7 w-7 flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] text-gray-500 transition-colors group-hover:bg-[var(--surface-3)] group-hover:text-gray-800 dark:text-gray-400 dark:group-hover:text-gray-100">
          <span
            class="i-carbon-chevron-down text-base transition-transform duration-200"
            :class="isExpanded ? 'rotate-180' : ''"
            aria-hidden="true"
          />
        </span>
      </button>

      <template v-else>
        <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg" :class="toneClass[tone]">
          <span class="text-xl" :class="icon" aria-hidden="true" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm text-gray-900 font-semibold leading-5 sm:text-base dark:text-gray-100">
              {{ title }}
            </h4>
            <span
              v-if="badge"
              class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4"
              :class="badgeClass"
            >
              {{ badge }}
            </span>
          </div>
          <p v-if="subtitle" class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
            {{ subtitle }}
          </p>
        </div>
      </template>

      <div v-if="$slots.extra" class="flex shrink-0 items-center gap-2">
        <slot name="extra" />
      </div>
    </div>

    <div v-show="isExpanded">
      <slot />
    </div>
  </section>
</template>
