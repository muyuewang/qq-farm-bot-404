<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  name: string
  gid: string | number
  avatarUrl?: string
  showAvatar?: boolean
  dimmed?: boolean
  clickable?: boolean
  expanded?: boolean
}>(), {
  avatarUrl: '',
  showAvatar: true,
  dimmed: false,
  clickable: false,
  expanded: false,
})

const emit = defineEmits<{
  (e: 'select', event: MouseEvent): void
  (e: 'avatarError'): void
}>()

const localFailed = ref(false)
watch(() => props.avatarUrl, () => {
  localFailed.value = false
})

const canRenderImg = computed(() => {
  if (!props.showAvatar || localFailed.value)
    return false
  const src = String(props.avatarUrl || '').trim()
  return /^(?:https?:\/\/|\/)/i.test(src)
})

const initial = computed(() => String(props.name || props.gid || '?').trim().slice(0, 1) || '?')

function onImgError() {
  localFailed.value = true
  emit('avatarError')
}
</script>

<template>
  <div
    class="ui-card overflow-hidden transition-colors hover:border-[color-mix(in_srgb,var(--theme-primary)_35%,var(--surface-border))]"
    :class="{ 'opacity-60': dimmed }"
  >
    <div
      class="flex flex-col justify-between gap-3 p-3.5 transition-colors sm:flex-row sm:items-center"
      :class="clickable ? 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--surface-inset)_55%,transparent)]' : ''"
      @click="clickable && emit('select', $event)"
    >
      <div class="flex min-w-0 flex-1 items-center gap-3">
        <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--surface-inset)] ring-1 ring-[var(--surface-border)]">
          <img
            v-if="canRenderImg"
            :src="avatarUrl"
            :alt="name"
            class="h-full w-full object-cover"
            loading="lazy"
            @error="onImgError"
          >
          <span
            v-else
            class="h-full w-full flex items-center justify-center text-sm font-semibold text-[var(--text-2)]"
          >
            {{ initial }}
          </span>
        </div>

        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="max-w-full truncate text-sm font-semibold text-[var(--text-1)]">{{ name }}</span>
            <span class="shrink-0 text-xs text-[var(--text-3)] tabular-nums">({{ gid }})</span>
            <slot name="badges" />
          </div>
          <div v-if="$slots.meta" class="flex flex-wrap items-center gap-1.5 text-xs">
            <slot name="meta" />
          </div>
        </div>
      </div>

      <div
        v-if="$slots.actions"
        class="flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end"
        @click.stop
      >
        <slot name="actions" />
      </div>
    </div>

    <div
      v-if="expanded && $slots.detail"
      class="border-t border-[var(--surface-border)] bg-white p-3.5 space-y-3 dark:bg-[var(--surface-1)]"
    >
      <slot name="detail" />
    </div>
  </div>
</template>
