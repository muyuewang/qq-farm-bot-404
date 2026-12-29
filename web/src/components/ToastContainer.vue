<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useToastStore } from '@/stores/toast'

const toastStore = useToastStore()
const { toasts } = storeToRefs(toastStore)

function getIcon(type: string) {
  switch (type) {
    case 'success': return 'i-carbon-checkmark-filled'
    case 'error': return 'i-carbon-error-filled'
    case 'warning': return 'i-carbon-warning-filled'
    default: return 'i-carbon-information-filled'
  }
}

function getToneClass(type: string) {
  switch (type) {
    case 'success': return 'text-[var(--success)]'
    case 'error': return 'text-[var(--danger)]'
    case 'warning': return 'text-[var(--warning)]'
    default: return 'text-[var(--theme-primary)]'
  }
}
</script>

<template>
  <div class="toast-host pointer-events-none fixed right-3 z-[9997] flex flex-col gap-2 md:right-6">
    <TransitionGroup name="toast">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        :role="toast.type === 'error' ? 'alert' : 'status'"
        aria-atomic="true"
        class="toast-surface pointer-events-auto max-w-full w-80 flex items-start gap-2.5 p-3.5 transition-all duration-300"
      >
        <div :class="[getIcon(toast.type), getToneClass(toast.type)]" class="mt-0.5 shrink-0 text-lg" />
        <div class="flex-1 break-words text-sm text-[var(--text-1)] leading-relaxed">
          {{ toast.message }}
        </div>
        <button
          aria-label="关闭通知"
          class="h-7 w-7 flex shrink-0 items-center justify-center rounded-md text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
          @click="toastStore.remove(toast.id)"
        >
          <div class="i-carbon-close" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-host {
  top: calc(var(--vv-top, 0px) + var(--topbar-safe, var(--topbar-h)) + 0.5rem);
  max-width: calc(var(--vv-width, 100vw) - 1.5rem);
}

.toast-surface {
  border: 1px solid var(--surface-border);
  border-radius: var(--r-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-2);
}

.toast-enter-active,
.toast-leave-active {
  transition:
    transform 0.2s ease,
    opacity 0.2s ease;
}

.toast-enter-from {
  opacity: 0;
  transform: translateX(18px);
}

.toast-leave-to {
  opacity: 0;
  transform: translateX(18px);
}
</style>
