<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useModalFocus } from '@/composables/useModalFocus'

export type ModalType = 'primary' | 'danger' | 'success' | 'secondary'

export interface ConfirmModalTarget {
  name: string
  avatarUrl?: string
  subtitle?: string
  badge?: string
  badgeTone?: 'primary' | 'amber' | 'emerald' | 'sky' | 'danger' | 'muted'
}

const props = withDefaults(defineProps<{
  show: boolean
  title?: string
  message?: string
  eyebrow?: string
  icon?: string
  tone?: 'primary' | 'danger' | 'success' | 'amber' | 'sky'
  target?: ConfirmModalTarget | null
  confirmText?: string
  cancelText?: string
  loading?: boolean
  isAlert?: boolean
  type?: ModalType
  confirmationCode?: string
}>(), {
  title: '\u786E\u8BA4\u64CD\u4F5C',
  message: '\u786E\u5B9A\u8981\u6267\u884C\u6B64\u64CD\u4F5C\u5417\uFF1F',
  eyebrow: '',
  icon: '',
  tone: undefined,
  target: null,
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
const avatarFailed = ref(false)
const dialogId = useId()
useModalFocus(() => props.show, surface, closeModal)

watch(() => props.target?.avatarUrl, () => {
  avatarFailed.value = false
})

const confirmDisabled = computed(() => props.loading)
const modalTone = computed(() => props.tone || (props.type === 'secondary' ? 'primary' : props.type) || 'primary')
const confirmBtnClass = computed(() => {
  if (props.type === 'danger')
    return 'unified-confirm-btn--danger'
  if (props.type === 'success')
    return 'unified-confirm-btn--success'
  if (props.type === 'secondary')
    return 'unified-confirm-btn--cancel'
  return 'unified-confirm-btn--primary'
})
const iconClass = computed(() => {
  if (props.icon)
    return props.icon
  if (props.isAlert)
    return props.type === 'danger' ? 'i-carbon-warning' : 'i-carbon-information'
  if (props.type === 'danger')
    return 'i-carbon-warning-alt'
  if (props.type === 'success')
    return 'i-carbon-checkmark'
  return 'i-carbon-checkmark-outline'
})
const targetInitial = computed(() => {
  const name = String(props.target?.name || '').trim()
  return name ? name.slice(0, 1).toUpperCase() : '友'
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
    <Transition name="unified-confirm-modal">
      <div
        v-if="show"
        class="unified-confirm-overlay"
        @click="closeModal"
      >
        <div
          ref="surface"
          class="unified-confirm-dialog"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="`${dialogId}-title`"
          :aria-describedby="`${dialogId}-message`"
          :aria-busy="loading"
          tabindex="-1"
          :data-tone="modalTone"
          @click.stop
        >
          <div class="unified-confirm-body">
            <div class="unified-confirm-header">
              <div class="unified-confirm-icon">
                <div :class="iconClass" />
              </div>
              <div class="unified-confirm-heading">
                <span v-if="eyebrow" class="unified-confirm-eyebrow">
                  {{ eyebrow }}
                </span>
                <div class="unified-confirm-title-row">
                  <h3 :id="`${dialogId}-title`" class="unified-confirm-title">
                    {{ title }}
                  </h3>
                </div>
                <p
                  v-if="!target && message"
                  :id="`${dialogId}-message`"
                  class="unified-confirm-message unified-confirm-message--compact"
                >
                  {{ message }}
                </p>
              </div>
              <button
                type="button"
                class="unified-confirm-close"
                aria-label="关闭"
                :disabled="loading"
                @click="closeModal"
              >
                <span class="i-carbon-close" />
              </button>
            </div>

            <div v-if="target" class="unified-confirm-target">
              <div class="unified-confirm-target__avatar">
                <img
                  v-if="target.avatarUrl && !avatarFailed"
                  :src="target.avatarUrl"
                  :alt="target.name"
                  @error="avatarFailed = true"
                >
                <span v-else>{{ targetInitial }}</span>
              </div>
              <div class="unified-confirm-target__info">
                <div class="unified-confirm-target__name">
                  {{ target.name }}
                </div>
                <div v-if="target.subtitle" class="unified-confirm-target__sub">
                  {{ target.subtitle }}
                </div>
              </div>
              <span
                v-if="target.badge"
                class="unified-confirm-target__badge"
                :data-badge-tone="target.badgeTone || 'primary'"
              >
                {{ target.badge }}
              </span>
            </div>

            <p v-if="target && message" :id="`${dialogId}-message`" class="unified-confirm-message">
              {{ message }}
            </p>
          </div>

          <div class="unified-confirm-footer" :class="{ 'is-alert': isAlert }">
            <button
              v-if="!isAlert"
              type="button"
              class="unified-confirm-btn unified-confirm-btn--cancel"
              :disabled="loading"
              @click="cancel"
            >
              {{ cancelText }}
            </button>
            <button
              type="button"
              class="unified-confirm-btn"
              :class="confirmBtnClass"
              :disabled="confirmDisabled"
              @click="confirm"
            >
              <span v-if="loading" class="i-svg-spinners-ring-resize animate-spin text-sm" />
              <span>{{ confirmText }}</span>
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="@/styles/confirm-dialog.css"></style>
