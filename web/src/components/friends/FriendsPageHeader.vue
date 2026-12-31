<script setup lang="ts">
import type { FriendTabKey } from './FriendsTabs.vue'

defineProps<{
  activeTab: FriendTabKey
  friendsCount: number
  filteredFriendsCount: number
  blacklistCount: number
  stealBlacklistCount: number
  interactRecordsCount: number
  filteredInteractRecordsCount: number
}>()

const searchKeyword = defineModel<string>('searchKeyword', { required: true })
</script>

<template>
  <!-- 页面标题已经移到顶栏，这里只保留搜索和计数，避免同一页出现两个"好友" -->
  <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div v-if="activeTab === 'friends'" class="relative min-w-0 flex-1 sm:max-w-xs">
      <div class="i-carbon-search absolute left-3 top-1/2 text-[var(--text-3)] -translate-y-1/2" />
      <input
        v-model="searchKeyword"
        type="text"
        placeholder="搜索好友..."
        class="h-9 w-full border border-[var(--surface-border-strong)] rounded-lg bg-[var(--surface-1)] py-2 pl-9 pr-3 text-sm text-[var(--text-1)] outline-none transition-colors placeholder:text-[var(--text-3)] focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_1px_color-mix(in_srgb,var(--theme-primary)_24%,transparent)]"
      >
    </div>
    <div class="flex flex-wrap items-center gap-3 text-[var(--text-meta)] text-[var(--text-3)]">
      <span v-if="activeTab === 'friends' && friendsCount">
        共 {{ filteredFriendsCount }}/{{ friendsCount }} 名好友
      </span>
      <span v-if="activeTab === 'blacklist'">
        共 {{ blacklistCount }} 人
      </span>
      <span v-if="activeTab === 'stealblacklist'">
        共 {{ stealBlacklistCount }} 人
      </span>
      <span v-if="activeTab === 'visitors' && interactRecordsCount">
        共 {{ filteredInteractRecordsCount }}/{{ interactRecordsCount }} 条记录
      </span>
    </div>
  </div>
</template>
