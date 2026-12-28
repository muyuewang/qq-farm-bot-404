<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useModalFocus } from '@/composables/useModalFocus'

type ModalType = 'primary' | 'danger' | 'success' | 'secondary'

const props = withDefaults(defineProps<{
  show: boolean
  title?: string
  message?: string
  confirmText?: string
  cancelText?: string
  loading?: boolean
  isAlert?: boolean
  type?: ModalType
  confirmationCode?: string
}>(), {
  title: '\u786E\u8BA4\u64CD\u4F5C',
  message: '\u786E\u5B9A\u8981\u6267\u884C\u6B64\u64CD\u4F5C\u5417\uFF1F',
  confirmText: '\u786E\u5B9A',
  cancelText: '\u53D6\u6D88',
  loading: false,
  isAlert: false,
  type: 'primary',
  confirmationCode: '',
})

const emit = defineEmits<{
  (e: 'confirm'): void
  (e: 'cancel'): void
  (e: 'close'): void
}>()

const surface = ref<HTMLElement | null>(null)
const dialogId = useId()
useModalFocus(() => props.show, surface, closeModal)

const confirmDisabled = computed(() => {
  if (props.loading)
    return true
  return false
})
const confirmVariant = computed<ModalType>(() => props.type || 'primary')
const modalTone = computed(() => props.type || 'primary')
const iconClass = computed(() => {
  if (props.isAlert)
    return props.type === 'danger' ? 'i-carbon-warning' : 'i-carbon-information'
  if (props.type === 'danger')
    return 'i-carbon-warning-alt'
  if (props.type === 'success')
    return 'i-carbon-checkmark'
  return 'i-carbon-help'
})

function closeModal() {
  if (props.loading)
    return
  emit('close')
}

function cancel() {
  if (props.loading)
    return
  emit('cancel')
}

function confirm() {
  if (confirmDisabled.value)
    return
  emit('confirm')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="confirm-modal">
      <div
        v-if="show"
        class="confirm-modal-overlay"
        @click="closeModal"
      >
        <div
          ref="surface"
          class="confirm-modal"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="`${dialogId}-title`"
          :aria-describedby="`${dialogId}-message`"
          :aria-busy="loading"
          tabindex="-1"
          :data-tone="modalTone"
          @click.stop
        >
          <div class="confirm-modal-icon">
            <div :class="iconClass" />
          </div>

          <div class="confirm-modal-content">
            <h3 :id="`${dialogId}-title`" class="confirm-modal-title">
              {{ title }}
            </h3>
            <p :id="`${dialogId}-message`" class="confirm-modal-message">
              {{ message }}
            </p>
          </div>

          <div class="confirm-modal-actions" :class="{ 'is-alert': isAlert }">
            <BaseButton
              v-if="!isAlert"
              class="confirm-modal-button"
              variant="secondary"
              :disabled="loading"
              @click="cancel"
            >
              {{ cancelText }}
            </BaseButton>
            <BaseButton
              class="confirm-modal-button"
              :variant="confirmVariant"
              :loading="loading"
              :disabled="confirmDisabled"
              @click="confirm"
            >
              {{ confirmText }}
            </BaseButton>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.confirm-modal-overlay {
  position: fixed;
  top: var(--vv-top, 0px);
  left: var(--vv-left, 0px);
  width: var(--vv-width, 100vw);
  height: var(--vv-height, 100vh);
  z-index: 10050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.42);
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
}

.confirm-modal {
  width: min(100%, 420px);
  border: 1px solid var(--surface-border);
  border-radius: var(--r-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-3);
  padding: 26px 24px 22px;
  text-align: center;
}

.confirm-modal-icon {
  display: inline-flex;
  width: 48px;
  height: 48px;
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--theme-primary) 24%, transparent);
  border-radius: 50%;
  background: color-mix(in srgb, var(--theme-primary) 10%, transparent);
  color: var(--theme-primary);
  font-size: 1.35rem;
}

.confirm-modal[data-tone='danger'] {
  border-color: color-mix(in srgb, var(--danger) 26%, var(--surface-border));
}

.confirm-modal[data-tone='danger'] .confirm-modal-icon {
  border-color: color-mix(in srgb, var(--danger) 28%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

.confirm-modal[data-tone='success'] .confirm-modal-icon {
  border-color: color-mix(in srgb, var(--success) 28%, transparent);
  background: color-mix(in srgb, var(--success) 10%, transparent);
  color: var(--success);
}

.confirm-modal-content {
  margin-top: 14px;
}

.confirm-modal-title {
  margin: 0;
  color: var(--text-1);
  font-size: 1.0625rem;
  font-weight: 600;
  line-height: 1.3;
}

.confirm-modal[data-tone='danger'] .confirm-modal-title {
  color: var(--text-1);
}

.confirm-modal-message {
  margin: 8px 0 0;
  white-space: pre-line;
  color: var(--text-2);
  font-size: 0.875rem;
  line-height: 1.65;
}

.confirm-modal-actions {
  display: grid;
  gap: 8px;
  grid-template-columns: 1fr 1fr;
  margin-top: 22px;
}

.confirm-modal-actions.is-alert {
  grid-template-columns: 1fr;
}

.confirm-modal-button {
  min-height: 2.5rem;
  border-radius: var(--r-sm);
  font-weight: 600;
}

.confirm-modal-enter-active,
.confirm-modal-leave-active {
  transition: opacity 0.2s ease;
}

.confirm-modal-enter-from,
.confirm-modal-leave-to {
  opacity: 0;
}

.confirm-modal-enter-active .confirm-modal,
.confirm-modal-leave-active .confirm-modal {
  transition: transform 0.2s ease;
}

.confirm-modal-enter-from .confirm-modal,
.confirm-modal-leave-to .confirm-modal {
  transform: translateY(8px) scale(0.97);
}

@media (max-width: 480px) {
  .confirm-modal-overlay {
    align-items: flex-end;
    padding-bottom: max(16px, env(safe-area-inset-bottom, 0px));
  }

  .confirm-modal {
    padding: 24px 22px 22px;
  }
}
</style>
