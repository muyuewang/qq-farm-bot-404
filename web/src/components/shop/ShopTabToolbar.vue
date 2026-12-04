<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'

type ShopTab = 'seed' | 'decoration' | 'mystery' | 'rare'

defineProps<{
  tab: ShopTab
  ascending: boolean
  loading: boolean
  disabled: boolean
}>()

const emit = defineEmits<{
  (e: 'update:tab', value: ShopTab): void
  (e: 'toggleAscending'): void
  (e: 'refresh'): void
}>()

const L = {
  seed: '\u79CD\u5B50\u5546\u5E97',
  decoration: '\u9053\u5177\u5546\u5E97',
  mystery: '\u795E\u79D8\u5546\u4EBA',
  rare: '\u7A00\u6709\u5546\u5E97',
  asc: '\u7B49\u7EA7\u5347\u5E8F',
  desc: '\u7B49\u7EA7\u964D\u5E8F',
  sort: '\u6392\u5E8F',
  refresh: '\u5237\u65B0',
}

const tabs: Array<{ value: ShopTab, label: string }> = [
  { value: 'seed', label: L.seed },
  { value: 'decoration', label: L.decoration },
  { value: 'rare', label: L.rare },
  { value: 'mystery', label: L.mystery },
]

function tabClasses(active: boolean) {
  return active
    ? 'text-white shadow-sm'
    : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700'
}
</script>

<template>
  <div class="min-w-0 w-full flex flex-wrap items-center gap-2 xl:w-auto xl:justify-end">
    <div class="max-w-full min-w-0 w-full flex-none overflow-x-auto pb-1 xl:w-auto">
      <div class="inline-flex max-w-full flex-wrap gap-0.5 border border-gray-200 rounded-lg bg-white p-0.5 dark:border-gray-700 dark:bg-gray-800">
        <button
          v-for="item in tabs"
          :key="item.value"
          class="shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium transition"
          :class="tabClasses(tab === item.value)"
          :style="tab === item.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
          @click="emit('update:tab', item.value)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <BaseButton
      variant="outline"
      size="sm"
      :disabled="tab !== 'seed'"
      class="shrink-0 whitespace-nowrap"
      @click="tab === 'seed' && emit('toggleAscending')"
    >
      {{ tab === 'seed' ? (ascending ? L.asc : L.desc) : L.sort }}
    </BaseButton>
    <BaseButton size="sm" class="shrink-0 whitespace-nowrap" variant="primary" :loading="loading" :disabled="disabled" @click="emit('refresh')">
      {{ L.refresh }}
    </BaseButton>
  </div>
</template>
