<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'

type ShopTab = 'mall' | 'seed' | 'decoration' | 'mystery' | 'rare' | 'skin' | 'petDecor' | 'limited'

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
  { value: 'mall', label: '游戏商城' },
  { value: 'seed', label: L.seed },
  { value: 'decoration', label: L.decoration },
  { value: 'rare', label: L.rare },
  { value: 'limited', label: '限时商店' },
  { value: 'mystery', label: L.mystery },
  { value: 'skin', label: '场景装扮' },
  { value: 'petDecor', label: '宠物装扮' },
]

function tabClasses(active: boolean) {
  return active ? 'is-active' : ''
}
</script>

<template>
  <div class="min-w-0 w-full flex flex-wrap items-center gap-2 xl:w-auto xl:justify-end">
    <div class="max-w-full min-w-0 w-full flex-none overflow-x-auto xl:w-auto">
      <div class="segmented">
        <button
          v-for="item in tabs"
          :key="item.value"
          class="segmented-item"
          :class="tabClasses(tab === item.value)"
          :aria-pressed="tab === item.value"
          @click="emit('update:tab', item.value)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <div class="flex shrink-0 items-center gap-2">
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
  </div>
</template>
