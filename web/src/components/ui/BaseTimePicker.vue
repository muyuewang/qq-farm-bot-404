<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  modelValue: string
  label?: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const hours = Array.from({ length: 24 }, (_, index) => index)
const minutes = Array.from({ length: 12 }, (_, index) => index * 5)
const rootRef = ref<HTMLElement | null>(null)
const hourText = ref('00')
const minuteText = ref('00')
const openPart = ref<'hour' | 'minute' | null>(null)
let lastEmitted = ''

function pad(value: number) {
  return String(value).padStart(2, '0')
}

function parseTime(value: string) {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(String(value || '').trim())
  if (!match)
    return { hour: 0, minute: 0 }
  return {
    hour: Math.min(23, Math.max(0, Number(match[1]))),
    minute: Math.min(59, Math.max(0, Number(match[2]))),
  }
}

function applyValue(value: string) {
  const { hour, minute } = parseTime(value)
  hourText.value = pad(hour)
  minuteText.value = pad(minute)
}

watch(() => props.modelValue, (value) => {
  if (value && value !== lastEmitted)
    applyValue(value)
}, { immediate: true })

function sanitizeDigits(raw: string) {
  return raw.replace(/\D/g, '').slice(0, 2)
}

function onHourInput(event: Event) {
  hourText.value = sanitizeDigits((event.target as HTMLInputElement).value)
}

function onMinuteInput(event: Event) {
  minuteText.value = sanitizeDigits((event.target as HTMLInputElement).value)
}

function commit() {
  if (props.disabled)
    return
  const hourRaw = Number.parseInt(hourText.value, 10)
  const minuteRaw = Number.parseInt(minuteText.value, 10)
  if (!Number.isFinite(hourRaw) || hourRaw < 0 || hourRaw > 23
    || !Number.isFinite(minuteRaw) || minuteRaw < 0 || minuteRaw > 59) {
    applyValue(props.modelValue)
    return
  }
  const next = `${pad(hourRaw)}:${pad(minuteRaw)}`
  hourText.value = pad(hourRaw)
  minuteText.value = pad(minuteRaw)
  if (next !== props.modelValue) {
    lastEmitted = next
    emit('update:modelValue', next)
  }
}

function pickHour(hour: number) {
  hourText.value = pad(hour)
  openPart.value = null
  commit()
}

function pickMinute(minute: number) {
  minuteText.value = pad(minute)
  openPart.value = null
  commit()
}

function onFocus(part: 'hour' | 'minute') {
  if (props.disabled)
    return
  openPart.value = part
}

function onBlur() {
  commit()
  window.setTimeout(() => {
    if (openPart.value)
      openPart.value = null
  }, 120)
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!rootRef.value?.contains(event.target as Node)) {
    commit()
    openPart.value = null
  }
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))
</script>

<template>
  <div ref="rootRef" class="relative">
    <div v-if="label" class="mb-1 text-xs text-[var(--text-3)] font-medium">
      {{ label }}
    </div>
    <div class="inline-flex items-center gap-1 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2 py-1" :class="disabled ? 'opacity-60' : ''">
      <input
        :value="hourText"
        class="w-7 border-0 bg-transparent p-0 text-center text-sm text-[var(--text-1)] font-semibold outline-none"
        inputmode="numeric"
        maxlength="2"
        aria-label="小时"
        :disabled="disabled"
        @input="onHourInput"
        @focus="onFocus('hour')"
        @blur="onBlur"
        @keydown.enter.prevent="commit"
      >
      <span class="text-sm text-[var(--text-3)]">:</span>
      <input
        :value="minuteText"
        class="w-7 border-0 bg-transparent p-0 text-center text-sm text-[var(--text-1)] font-semibold outline-none"
        inputmode="numeric"
        maxlength="2"
        aria-label="分钟"
        :disabled="disabled"
        @input="onMinuteInput"
        @focus="onFocus('minute')"
        @blur="onBlur"
        @keydown.enter.prevent="commit"
      >
      <span class="i-carbon-time ml-1 text-[var(--text-3)]" />
    </div>

    <div
      v-if="openPart"
      class="absolute left-0 top-full z-30 mt-1 max-h-56 w-24 overflow-y-auto border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] p-1 shadow-[var(--shadow-2)]"
    >
      <template v-if="openPart === 'hour'">
        <button
          v-for="hour in hours"
          :key="hour"
          type="button"
          class="block w-full rounded px-2 py-1 text-left text-sm"
          :class="hour === Number(hourText) ? 'bg-[var(--theme-primary)] text-white' : 'text-[var(--text-1)] hover:bg-[var(--surface-2)]'"
          @mousedown.prevent
          @click="pickHour(hour)"
        >
          {{ pad(hour) }}
        </button>
      </template>
      <template v-else>
        <button
          v-for="minute in minutes"
          :key="minute"
          type="button"
          class="block w-full rounded px-2 py-1 text-left text-sm"
          :class="minute === Number(minuteText) ? 'bg-[var(--theme-primary)] text-white' : 'text-[var(--text-1)] hover:bg-[var(--surface-2)]'"
          @mousedown.prevent
          @click="pickMinute(minute)"
        >
          {{ pad(minute) }}
        </button>
      </template>
    </div>
  </div>
</template>
