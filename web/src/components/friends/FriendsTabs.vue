<script setup lang="ts">
import { computed } from 'vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import type { SegmentedOption } from '@/components/ui/SegmentedTabs.vue'

export type FriendTabKey = 'friends' | 'closefriends' | 'blacklist' | 'visitors' | 'stealblacklist'

export interface FriendTabItem {
  key: FriendTabKey
  label: string
  icon: string
}

const props = defineProps<{
  tabs: readonly FriendTabItem[]
  blacklistCount: number
  stealBlacklistCount: number
}>()

const activeTab = defineModel<FriendTabKey>('activeTab', { required: true })

const options = computed<SegmentedOption[]>(() => props.tabs.map((tab) => {
  const count = tab.key === 'blacklist'
    ? props.blacklistCount
    : tab.key === 'stealblacklist' ? props.stealBlacklistCount : 0
  return { value: tab.key, label: tab.label, icon: tab.icon, count }
}))
</script>

<template>
  <!-- 和全站其它分区用同一个分段控件，不再单独维护一套下划线页签 -->
  <div class="mb-4 min-w-0 overflow-x-auto">
    <SegmentedTabs v-model="activeTab" :options="options" aria-label="好友分区" />
  </div>
</template>
