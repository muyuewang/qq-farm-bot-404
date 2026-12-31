<script setup lang="ts">
import FarmScene from '@/components/FarmScene.vue'
import FriendRowCard from '@/components/friends/FriendRowCard.vue'
import InteractionItemsPanel from '@/components/InteractionItemsPanel.vue'

type FriendActionType = 'steal' | 'water' | 'weed' | 'bug' | 'bad' | 'helpHarvest' | 'helpPlant'

const props = defineProps<{
  friends: any[]
  accountId: string
  totalFriends: number
  totalPages: number
  pageSize: number
  blacklistGidSet: Set<number>
  stealBlacklistGidSet: Set<number>
  knownFriendGidSet: Set<number>
  expandedFriends: Set<string>
  friendLands: Record<string, any[]>
  friendLandsLoading: Record<string, boolean>
  isQqAccount: boolean
  canShowFriendAvatar: (friend: any) => boolean
  getFriendAvatar: (friend: any) => string
  getFriendLevel: (friend: any) => number
  getFriendGold: (friend: any) => number
  formatFriendGold: (value: unknown) => string
  getFriendStatusText: (friend: any) => string
  getFriendStatusHint: (friend: any) => string
}>()

const emit = defineEmits<{
  (e: 'toggleFriend', friendId: string): void
  (e: 'operate', friendId: string, type: FriendActionType, event: Event): void
  (e: 'toggleBlacklist', friend: any, event: Event): void
  (e: 'toggleStealBlacklist', friend: any, event: Event): void
  (e: 'removeKnownFriendGid', friend: any, event: Event): void
  (e: 'friendAvatarError', friend: any): void
  (e: 'deleteFriend', friend: any, event: Event): void
  (e: 'interactionUsed', friendId: string): void
}>()

const currentPage = defineModel<number>('currentPage', { required: true })

function goToPage(page: number) {
  currentPage.value = Math.max(1, Math.min(page, props.totalPages))
}

function getCloseFriendLevel(friend: any) {
  const level = Number(friend?.closeFriendLevel ?? friend?.closeFriend?.relationLevel ?? 0)
  if (!Number.isFinite(level) || level <= 0)
    return 0
  return Math.trunc(level)
}

function closeFriendTitle(friend: any) {
  const level = getCloseFriendLevel(friend)
  const relation = String(friend?.closeFriendTypeName || '').trim()
  const remark = String(friend?.closeFriendRemark || '').trim()
  return `密友${relation ? `（${remark || relation}）` : ''} ${level} 级`
}

function closeFriendHelpDisabled(friend: any, kind: 'helpHarvest' | 'helpPlant') {
  const setting = friend?.closeFriendPrivilegeSetting || friend?.closeFriend?.privilegeSetting
  if (kind === 'helpHarvest') {
    if (setting?.disableHelpHarvest === true || friend?.closeFriendCanHelpHarvest === false)
      return true
    const lands = props.friendLands[friend?.gid]
    if (Array.isArray(lands) && lands.length > 0)
      return !lands.some((land: any) => land?.status === 'harvestable')
    return false
  }
  if (setting?.disableHelpPlant === true || friend?.closeFriendCanHelpPlant === false)
    return true
  const lands = props.friendLands[friend?.gid]
  if (Array.isArray(lands) && lands.length > 0)
    return !lands.some((land: any) => land?.status === 'empty')
  return false
}

function closeFriendHelpDisabledTitle(friend: any, kind: 'helpHarvest' | 'helpPlant') {
  const setting = friend?.closeFriendPrivilegeSetting || friend?.closeFriend?.privilegeSetting
  if (kind === 'helpHarvest' && (setting?.disableHelpHarvest === true || friend?.closeFriendCanHelpHarvest === false))
    return '对方已关闭帮收权限'
  if (kind === 'helpPlant' && (setting?.disableHelpPlant === true || friend?.closeFriendCanHelpPlant === false))
    return '对方已关闭帮种权限'
  const lands = props.friendLands[friend?.gid]
  if (Array.isArray(lands) && lands.length > 0) {
    if (kind === 'helpHarvest' && !lands.some((land: any) => land?.status === 'harvestable'))
      return '当前没有可帮收的成熟地块'
    if (kind === 'helpPlant' && !lands.some((land: any) => land?.status === 'empty'))
      return '当前没有可帮种的空地'
  }
  return ''
}

function plantCount(friend: any, key: 'stealNum' | 'dryNum' | 'weedNum' | 'insectNum') {
  const n = Number(friend?.plant?.[key] || 0)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}
</script>

<template>
  <div class="space-y-2.5">
    <FriendRowCard
      v-for="friend in friends"
      :key="friend.gid"
      :name="friend.name"
      :gid="friend.gid"
      :avatar-url="getFriendAvatar(friend)"
      :show-avatar="canShowFriendAvatar(friend)"
      :dimmed="blacklistGidSet.has(Number(friend.gid))"
      :expanded="expandedFriends.has(friend.gid)"
      clickable
      @select="emit('toggleFriend', friend.gid)"
      @avatar-error="emit('friendAvatarError', friend)"
    >
      <template #badges>
        <span
          v-if="getFriendLevel(friend) > 0"
          class="rounded-full bg-[var(--surface-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-2)]"
        >
          Lv.{{ getFriendLevel(friend) }}
        </span>
        <span
          v-if="getCloseFriendLevel(friend) > 0"
          class="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:bg-violet-900/20 dark:text-violet-300"
          :title="closeFriendTitle(friend)"
        >
          密友 Lv.{{ getCloseFriendLevel(friend) }}
        </span>
        <span
          v-if="getFriendGold(friend) > 0"
          class="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700 dark:bg-amber-900/20 dark:text-amber-300"
        >
          金币 {{ formatFriendGold(friend.gold) }}
        </span>
        <span
          v-if="friend.intimacy > 0"
          class="rounded-full bg-pink-50 px-2 py-0.5 text-[11px] text-pink-600 dark:bg-pink-900/20 dark:text-pink-300"
          title="来自好友列表的亲密度"
        >
          ♡ 亲密度 {{ friend.intimacy }}
        </span>
        <span
          v-if="friend.petState === 'protect'"
          class="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-600 dark:bg-red-900/30 dark:text-red-400"
        >
          护主犬
        </span>
        <span
          v-if="friend.petState === 'other' || friend.petState === 'protect'"
          class="rounded-full bg-[var(--surface-inset)] px-2 py-0.5 text-[11px] text-[var(--text-3)]"
        >
          {{ friend.pet?.name }}
        </span>
        <span
          v-if="blacklistGidSet.has(Number(friend.gid))"
          class="rounded-full bg-gray-200 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-gray-700 dark:text-gray-300"
        >
          已屏蔽
        </span>
      </template>

      <template #meta>
        <span
          class="rounded px-1.5 py-0.5 text-[11px] font-medium"
          :class="getFriendStatusText(friend) !== '无操作'
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
            : 'bg-[var(--surface-inset)] text-[var(--text-3)]'"
        >
          {{ getFriendStatusText(friend) }}
        </span>
        <span class="truncate text-[var(--text-3)]">
          {{ getFriendStatusHint(friend) }}
        </span>
      </template>

      <template #actions>
        <button
          type="button"
          class="h-8 rounded-lg bg-blue-100 px-2.5 text-xs font-medium text-blue-700 transition hover:bg-blue-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-blue-900/30 dark:text-blue-300 dark:hover:bg-blue-900/50"
          :disabled="plantCount(friend, 'stealNum') <= 0"
          :title="plantCount(friend, 'stealNum') > 0 ? `可偷 ${plantCount(friend, 'stealNum')} 块` : '当前没有可偷作物'"
          @click="emit('operate', friend.gid, 'steal', $event)"
        >
          偷取{{ plantCount(friend, 'stealNum') > 0 ? ` ${plantCount(friend, 'stealNum')}` : '' }}
        </button>
        <button
          type="button"
          class="h-8 rounded-lg bg-cyan-100 px-2.5 text-xs font-medium text-cyan-700 transition hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-cyan-900/30 dark:text-cyan-300 dark:hover:bg-cyan-900/50"
          :disabled="plantCount(friend, 'dryNum') <= 0"
          :title="plantCount(friend, 'dryNum') > 0 ? `可浇水 ${plantCount(friend, 'dryNum')} 块` : '当前没有缺水地块'"
          @click="emit('operate', friend.gid, 'water', $event)"
        >
          浇水{{ plantCount(friend, 'dryNum') > 0 ? ` ${plantCount(friend, 'dryNum')}` : '' }}
        </button>
        <button
          type="button"
          class="h-8 rounded-lg bg-green-100 px-2.5 text-xs font-medium text-green-700 transition hover:bg-green-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-green-900/30 dark:text-green-300 dark:hover:bg-green-900/50"
          :disabled="plantCount(friend, 'weedNum') <= 0"
          :title="plantCount(friend, 'weedNum') > 0 ? `可除草 ${plantCount(friend, 'weedNum')} 块` : '当前没有杂草'"
          @click="emit('operate', friend.gid, 'weed', $event)"
        >
          除草{{ plantCount(friend, 'weedNum') > 0 ? ` ${plantCount(friend, 'weedNum')}` : '' }}
        </button>
        <button
          type="button"
          class="h-8 rounded-lg bg-orange-100 px-2.5 text-xs font-medium text-orange-700 transition hover:bg-orange-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-orange-900/30 dark:text-orange-300 dark:hover:bg-orange-900/50"
          :disabled="plantCount(friend, 'insectNum') <= 0"
          :title="plantCount(friend, 'insectNum') > 0 ? `可除虫 ${plantCount(friend, 'insectNum')} 块` : '当前没有害虫'"
          @click="emit('operate', friend.gid, 'bug', $event)"
        >
          除虫{{ plantCount(friend, 'insectNum') > 0 ? ` ${plantCount(friend, 'insectNum')}` : '' }}
        </button>
        <template v-if="getCloseFriendLevel(friend) >= 4">
          <button
            type="button"
            class="h-8 rounded-lg bg-teal-100 px-2.5 text-xs font-medium text-teal-700 transition hover:bg-teal-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-teal-900/30 dark:text-teal-300 dark:hover:bg-teal-900/50"
            :disabled="closeFriendHelpDisabled(friend, 'helpHarvest')"
            :title="closeFriendHelpDisabledTitle(friend, 'helpHarvest') || '帮密友收获成熟作物'"
            @click="emit('operate', friend.gid, 'helpHarvest', $event)"
          >
            帮收
          </button>
          <button
            type="button"
            class="h-8 rounded-lg bg-lime-100 px-2.5 text-xs font-medium text-lime-700 transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-lime-900/30 dark:text-lime-300 dark:hover:bg-lime-900/50"
            :disabled="closeFriendHelpDisabled(friend, 'helpPlant')"
            :title="closeFriendHelpDisabledTitle(friend, 'helpPlant') || '帮密友空地播种（消耗自己背包种子）'"
            @click="emit('operate', friend.gid, 'helpPlant', $event)"
          >
            帮种
          </button>
        </template>
        <button
          type="button"
          class="h-8 rounded-lg bg-red-100 px-2.5 text-xs font-medium text-red-700 transition hover:bg-red-200 dark:bg-red-900/30 dark:text-red-300 dark:hover:bg-red-900/50"
          @click="emit('operate', friend.gid, 'bad', $event)"
        >
          捣乱
        </button>
        <button
          type="button"
          class="h-8 rounded-lg px-2.5 text-xs font-medium transition"
          :class="blacklistGidSet.has(Number(friend.gid))
            ? 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600'
            : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
          @click="emit('toggleBlacklist', friend, $event)"
        >
          {{ blacklistGidSet.has(Number(friend.gid)) ? '移出黑名单' : '拉黑' }}
        </button>
        <button
          type="button"
          class="h-8 rounded-lg px-2.5 text-xs font-medium transition"
          :class="stealBlacklistGidSet.has(Number(friend.gid))
            ? 'bg-amber-200 text-amber-800 hover:bg-amber-300 dark:bg-amber-900/40 dark:text-amber-300 dark:hover:bg-amber-900/60'
            : 'bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/40'"
          title="只停自动偷菜；帮助、捣乱与手动偷取不受影响"
          @click="emit('toggleStealBlacklist', friend, $event)"
        >
          {{ stealBlacklistGidSet.has(Number(friend.gid)) ? '恢复偷取' : '不偷' }}
        </button>
        <button
          v-if="isQqAccount && knownFriendGidSet.has(Number(friend.gid))"
          type="button"
          class="h-8 rounded-lg bg-amber-100 px-2.5 text-xs font-medium text-amber-700 transition dark:bg-amber-900/30 hover:bg-amber-200 dark:text-amber-400 dark:hover:bg-amber-900/50"
          @click="emit('removeKnownFriendGid', friend, $event)"
        >
          移出同步
        </button>
        <button
          type="button"
          class="h-8 border border-red-200 rounded-lg px-2.5 text-xs font-medium text-red-600 transition dark:border-red-800 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/30"
          title="游戏内删除该好友，并自动加入黑名单"
          @click="emit('deleteFriend', friend, $event)"
        >
          删除
        </button>
      </template>

      <template #detail>
        <div v-if="friendLandsLoading[friend.gid]" class="flex justify-center py-4">
          <div class="i-svg-spinners-90-ring-with-bg text-2xl text-[var(--theme-primary)]" />
        </div>
        <div v-else-if="!friendLands[friend.gid] || friendLands[friend.gid]?.length === 0" class="py-4 text-center text-xs text-[var(--text-3)]">
          当前没有返回土地数据，可稍后重试或先确认该好友农场是否可访问。
        </div>
        <FarmScene v-else :lands="friendLands[friend.gid] || []" />
        <InteractionItemsPanel
          v-if="accountId"
          :account-id="accountId"
          mode="friend"
          :gid="String(friend.gid)"
          :lands="friendLands[friend.gid] || []"
          @used="emit('interactionUsed', String(friend.gid))"
        />
      </template>
    </FriendRowCard>
  </div>

  <div v-if="totalFriends > pageSize" class="mt-4 flex flex-wrap items-center justify-center gap-2">
    <button
      class="border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-2)] transition hover:text-[var(--text-1)] disabled:cursor-not-allowed disabled:opacity-40"
      :disabled="currentPage <= 1"
      @click="goToPage(currentPage - 1)"
    >
      上一页
    </button>
    <span class="px-2 text-xs text-[var(--text-3)] tabular-nums">
      第 {{ currentPage }} / {{ totalPages }} 页（共 {{ totalFriends }} 位）
    </span>
    <button
      class="border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-2)] transition hover:text-[var(--text-1)] disabled:cursor-not-allowed disabled:opacity-40"
      :disabled="currentPage >= totalPages"
      @click="goToPage(currentPage + 1)"
    >
      下一页
    </button>
  </div>
</template>
