<script setup lang="ts">
import type { RanchQuoteHandle } from '@/stores/ranch'
import type { RanchRequest } from '@/utils/ranch'
import { computed, ref, watch } from 'vue'
import { useModalFocus } from '@/composables/useModalFocus'
import { useRanchStore } from '@/stores/ranch'
import { describeQuote, itemLine } from '@/utils/ranch'

const props = defineProps<{
  show: boolean
  accountId: string | null
  request: RanchRequest | null
}>()

const emit = defineEmits<{
  close: []
  done: [result: { ok: boolean, message?: string, error?: string, action?: string }]
}>()

const ranchStore = useRanchStore()
const surface = ref<HTMLElement | null>(null)
const handle = ref<RanchQuoteHandle | null>(null)
const quoteError = ref('')
const avatarFailed = ref(false)

useModalFocus(() => props.show, surface, () => close())

watch(() => props.request?.target?.avatarUrl, () => {
  avatarFailed.value = false
})

const summary = computed(() => describeQuote(handle.value?.quote))
const loading = computed(() => ranchStore.quoting || ranchStore.acting)
const canConfirm = computed(() => !!handle.value && !loading.value)
const modalTone = computed(() => {
  if (props.request?.tone)
    return props.request.tone
  return props.request?.danger ? 'danger' : 'primary'
})
const iconClass = computed(() => {
  if (props.request?.icon)
    return props.request.icon
  if (props.request?.danger)
    return 'i-carbon-warning-alt'
  if (summary.value.skipped)
    return 'i-carbon-information'
  return 'i-carbon-checkmark-outline'
})
const targetInitial = computed(() => {
  const name = String(props.request?.target?.name || '').trim()
  return name ? name.slice(0, 1).toUpperCase() : '友'
})

async function loadQuote() {
  handle.value = null
  quoteError.value = ''
  if (!props.request || !props.accountId)
    return
  const result = await ranchStore.quote(props.accountId, props.request.action, props.request.input)
  if (result) {
    handle.value = result
    // 取价阶段就已确认无可执行事件时，立即无感重置好友列表上的对应按钮，不等用户点确认。
    if (result.skipped)
      ranchStore.clearFriendActionState(props.request.action, props.request.input)
  }
  else {
    quoteError.value = ranchStore.error || '牧场报价失败'
    if (ranchStore.errorCode !== 'TIMEOUT')
      ranchStore.clearFriendActionState(props.request.action, props.request.input)
  }
}

function close() {
  if (loading.value)
    return
  handle.value = null
  quoteError.value = ''
  emit('close')
}

async function confirm() {
  if (!canConfirm.value || !props.accountId || !handle.value)
    return
  const action = handle.value.action
  // 后端把报价标成 skipped 时没有要执行的内容，「已知悉」只关闭弹窗，不发写请求，并清理陈旧的可操作标记。
  if (summary.value.skipped) {
    ranchStore.clearFriendActionState(action, props.request?.input)
    emit('done', { ok: true, action, message: handle.value.quote.message || '当前没有需要执行的操作' })
    close()
    return
  }
  const result = await ranchStore.execute(props.accountId, handle.value)
  emit('done', {
    ok: result.ok,
    action,
    message: result.ok ? (result.message || '操作已完成') : undefined,
    error: result.ok ? undefined : (result.error || '牧场操作失败'),
  })
  if (result.ok)
    close()
}

watch(() => [props.show, props.request] as const, ([show]) => {
  if (show)
    loadQuote()
}, { immediate: true })
</script>

<template>
  <Teleport to="body">
    <Transition name="unified-confirm-modal">
      <div v-if="show && request" class="unified-confirm-overlay" @click="close">
        <div
          ref="surface"
          class="unified-confirm-dialog"
          role="dialog"
          aria-modal="true"
          :aria-busy="loading"
          :data-tone="modalTone"
          tabindex="-1"
          @click.stop
        >
          <div class="unified-confirm-body">
            <div class="unified-confirm-header">
              <div class="unified-confirm-icon">
                <div :class="iconClass" />
              </div>
              <div class="unified-confirm-heading">
                <span v-if="request.eyebrow" class="unified-confirm-eyebrow">
                  {{ request.eyebrow }}
                </span>
                <div class="unified-confirm-title-row">
                  <h3 class="unified-confirm-title">
                    {{ request.title }}
                  </h3>
                  <span
                    v-if="request.danger"
                    class="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-600 dark:bg-rose-950/40 dark:text-rose-300"
                  >
                    不可撤销
                  </span>
                </div>
                <p v-if="!request.target && request.note" class="unified-confirm-message unified-confirm-message--compact">
                  {{ request.note }}
                </p>
              </div>
              <button
                type="button"
                class="unified-confirm-close"
                aria-label="关闭"
                :disabled="loading"
                @click="close"
              >
                <span class="i-carbon-close" />
              </button>
            </div>

            <div v-if="request.target" class="unified-confirm-target">
              <div class="unified-confirm-target__avatar">
                <img
                  v-if="request.target.avatarUrl && !avatarFailed"
                  :src="request.target.avatarUrl"
                  :alt="request.target.name"
                  @error="avatarFailed = true"
                >
                <span v-else>{{ targetInitial }}</span>
              </div>
              <div class="unified-confirm-target__info">
                <div class="unified-confirm-target__name">
                  {{ request.target.name }}
                </div>
                <div v-if="request.target.subtitle" class="unified-confirm-target__sub">
                  {{ request.target.subtitle }}
                </div>
              </div>
              <span
                v-if="request.target.badge"
                class="unified-confirm-target__badge"
                :data-badge-tone="request.target.badgeTone || 'primary'"
              >
                {{ request.target.badge }}
              </span>
            </div>

            <p v-if="request.target && request.note" class="unified-confirm-message">
              {{ request.note }}
            </p>

            <div class="unified-confirm-section">
              <div
                v-if="handle?.quote?.message && handle.quote.message !== request.note"
                class="unified-confirm-notice unified-confirm-notice--warn"
              >
                <span class="i-carbon-information mt-0.5 shrink-0 text-sm" />
                <span>{{ handle.quote.message }}</span>
              </div>

              <div v-if="ranchStore.quoting" class="unified-confirm-quote-card flex items-center justify-center gap-2 py-4 text-xs text-[var(--text-3)]">
                <span class="i-svg-spinners-ring-resize animate-spin text-sm text-[var(--theme-primary)]" />
                <span>正在向服务端实时核对…</span>
              </div>

              <div v-else-if="quoteError" class="unified-confirm-notice unified-confirm-notice--error">
                <span class="i-carbon-warning mt-0.5 shrink-0 text-sm" />
                <span>{{ quoteError }}</span>
              </div>

              <template v-else-if="handle">
                <div class="unified-confirm-quote-card">
                  <p class="unified-confirm-quote-title">
                    {{ handle.quote.label || request.title }}
                  </p>
                  <p class="unified-confirm-quote-desc">
                    {{ summary.summary }}
                  </p>
                </div>

                <div v-if="summary.detail.length" class="unified-confirm-items">
                  <div
                    v-for="item in summary.detail"
                    :key="`${item.id}-${item.count}`"
                    class="unified-confirm-item"
                  >
                    <img v-if="item.image" :src="item.image" :alt="item.name">
                    <span class="truncate">{{ itemLine(item) }}</span>
                  </div>
                </div>

                <div v-if="summary.skipped" class="unified-confirm-notice unified-confirm-notice--warn">
                  <span class="i-carbon-information mt-0.5 shrink-0 text-sm" />
                  <span>当前没有需要执行的操作，确认后不会发起写请求。</span>
                </div>

                <p class="unified-confirm-footnote">
                  价格与奖励由服务端当场核算，若期间状态变化会拒绝并提示重新确认。
                </p>
              </template>

              <div v-if="ranchStore.acting && handle" class="unified-confirm-notice unified-confirm-notice--info">
                <span class="i-svg-spinners-ring-resize mt-0.5 shrink-0 animate-spin text-sm" />
                <span>{{ ranchStore.error || '正在执行…' }}</span>
              </div>
            </div>
          </div>

          <div class="unified-confirm-footer">
            <button
              type="button"
              class="unified-confirm-btn unified-confirm-btn--cancel"
              :disabled="loading"
              @click="close"
            >
              取消
            </button>
            <button
              type="button"
              class="unified-confirm-btn"
              :class="request.danger ? 'unified-confirm-btn--danger' : (modalTone === 'success' ? 'unified-confirm-btn--success' : 'unified-confirm-btn--primary')"
              :disabled="!canConfirm"
              @click="confirm"
            >
              <span v-if="loading" class="i-svg-spinners-ring-resize animate-spin text-sm" />
              <span>{{ summary.skipped ? '已知悉' : '确认执行' }}</span>
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped src="@/styles/confirm-dialog.css"></style>
