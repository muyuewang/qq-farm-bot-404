<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

const props = defineProps<{
  variant?: 'primary' | 'secondary' | 'danger' | 'success' | 'ghost' | 'outline' | 'text'
  size?: 'sm' | 'md' | 'lg'
  loading?: boolean
  disabled?: boolean
  block?: boolean
  to?: string
  href?: string
  type?: 'button' | 'submit' | 'reset'
}>()

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const componentTag = computed(() => {
  if (props.to)
    return props.disabled || props.loading ? 'a' : RouterLink
  if (props.href)
    return 'a'
  return 'button'
})

const baseClasses = 'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium base-button transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55 active:scale-[0.99]'

const variantClasses = computed(() => {
  switch (props.variant) {
    case 'primary':
      return 'text-[var(--on-primary)] shadow-sm hover:brightness-108 focus:ring-[var(--theme-primary)]'
    case 'secondary':
      return 'border border-[var(--surface-border)] bg-[var(--surface-1)] text-[var(--text-1)] shadow-sm hover:border-[color-mix(in_srgb,var(--theme-primary)_30%,var(--surface-border))] hover:bg-[var(--surface-2)] focus:ring-[var(--theme-primary)]'
    case 'success':
      return 'bg-green-600 text-white hover:bg-green-700 focus:ring-green-500 shadow-sm dark:bg-green-600 dark:hover:bg-green-500'
    case 'danger':
      return 'bg-red-600 text-white hover:bg-red-700 focus:ring-red-500 shadow-sm dark:bg-red-600 dark:hover:bg-red-500'
    case 'ghost':
      return 'text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]'
    case 'outline':
      return 'border border-[var(--surface-border)] bg-transparent text-[var(--text-1)] hover:border-[color-mix(in_srgb,var(--theme-primary)_30%,var(--surface-border))] hover:bg-[var(--surface-2)] focus:ring-[var(--theme-primary)]'
    case 'text':
      return 'hover:underline p-0 bg-transparent shadow-none hover:bg-transparent'
    default:
      return 'text-[var(--on-primary)] shadow-sm hover:brightness-108 focus:ring-[var(--theme-primary)]'
  }
})

const sizeClasses = computed(() => {
  if (props.variant === 'text')
    return ''

  switch (props.size) {
    case 'sm':
      return 'h-8 px-3 text-[0.8125rem]'
    case 'lg':
      return 'h-11 px-5 text-base'
    default:
      return 'h-9 px-3.5 text-sm'
  }
})

const widthClasses = computed(() => props.block ? 'w-full' : '')

const buttonStyle = computed(() => {
  if (props.variant === 'primary' || (!props.variant && props.variant !== 'secondary' && props.variant !== 'danger' && props.variant !== 'success' && props.variant !== 'ghost' && props.variant !== 'outline' && props.variant !== 'text')) {
    return { background: 'var(--theme-primary)' }
  }
  if (props.variant === 'text') {
    return { color: 'var(--theme-primary)' }
  }
  return {}
})
</script>

<template>
  <component
    :is="componentTag"
    :to="to"
    :href="disabled || loading ? undefined : href"
    :tabindex="disabled || loading ? -1 : undefined"
    :type="!to && !href ? (type || 'button') : undefined"
    :disabled="!to && !href ? disabled || loading : undefined"
    :aria-disabled="disabled || loading || undefined"
    :aria-busy="loading || undefined"
    :class="[baseClasses, variantClasses, sizeClasses, widthClasses]"
    :style="buttonStyle"
    v-bind="$attrs"
    @click="disabled || loading ? $event.preventDefault() : emit('click', $event)"
  >
    <div v-if="loading" class="i-svg-spinners-ring-resize mr-2 animate-spin" />
    <slot />
  </component>
</template>
