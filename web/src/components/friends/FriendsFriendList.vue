<script setup lang="ts">
import FarmScene from '@/components/FarmScene.vue'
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
  if (kind === 'helpHarvest')
    return setting?.disableHelpHarvest === true || friend?.closeFriendCanHelpHarvest === false
  return setting?.disableHelpPlant === true || friend?.closeFriendCanHelpPlant === false
}

function closeFriendHelpDisabledTitle(friend: any, kind: 'helpHarvest' | 'helpPlant') {
  return closeFriendHelpDisabled(friend, kind)
    ? `对方已关闭${kind === 'helpHarvest' ? '帮收' : '帮种'}权限`
    : ''
}
</script>

<template>
  <div
    v-for="friend in friends"
    :key="friend.gid"
    class="overflow-hidden rounded-lg bg-white shadow dark:bg-gray-800"
  >
    <div
      class="flex flex-col cursor-pointer justify-between gap-4 p-4 transition sm:flex-row sm:items-center hover:bg-gray-50 dark:hover:bg-gray-700/50"
      :class="blacklistGidSet.has(Number(friend.gid)) ? 'opacity-50' : ''"
      @click="emit('toggleFriend', friend.gid)"
    >
      <div class="flex items-center gap-3">
        <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 ring-1 ring-gray-100 dark:bg-gray-600 dark:ring-gray-700">
          <img
            v-if="canShowFriendAvatar(friend)"
            :src="getFriendAvatar(friend)"
            class="h-full w-full object-cover"
            loading="lazy"
            @error="emit('friendAvatarError', friend)"
          >
          <div v-else class="i-carbon-user text-gray-400" />
        </div>
        <div>
          <div class="flex items-center gap-2 font-bold">
            {{ friend.name }} ({{ friend.gid }})

            <span v-if="blacklistGidSet.has(Number(friend.gid))" class="rounded bg-gray-200 px-1.5 py-0.5 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-400">已屏蔽</span>
            <span v-if="friend.petState === 'protect'" class="rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-600 dark:bg-red-900/30 dark:text-red-400">护主犬</span>
          </div>
          <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-400">
            <span
              v-if="getFriendLevel(friend) > 0"
              class="rounded bg-gray-100 px-1.5 py-0.5 text-gray-500 dark:bg-gray-700 dark:text-gray-300"
            >
              Lv.{{ getFriendLevel(friend) }}
            </span>
            <span
              v-if="getCloseFriendLevel(friend) > 0"
              class="rounded bg-violet-50 px-1.5 py-0.5 font-medium text-violet-600 dark:bg-violet-900/20 dark:text-violet-300"
              :title="closeFriendTitle(friend)"
            >
              密友 Lv.{{ getCloseFriendLevel(friend) }}
            </span>
            <span
              v-if="getFriendGold(friend) > 0"
              class="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:bg-amber-900/20 dark:text-amber-300"
            >
              金币 {{ formatFriendGold(friend.gold) }}
            </span>
            <span
              v-if="friend.intimacy > 0"
              class="rounded bg-pink-50 px-1.5 py-0.5 text-pink-600 dark:bg-pink-900/20 dark:text-pink-300"
              title="来自好友列表的亲密度"
            >
              ♡ 亲密度 {{ friend.intimacy }}
            </span>
            <span
              v-if="friend.petState === 'other' || friend.petState === 'protect'"
              class="rounded bg-gray-100 px-1.5 py-0.5 text-gray-500 dark:bg-gray-700 dark:text-gray-300"
            >
              {{ friend.pet?.name }}
            </span>
          </div>
          <div class="text-sm" :class="getFriendStatusText(friend) !== '无操作' ? 'text-green-500 font-medium' : 'text-gray-400'">
            {{ getFriendStatusText(friend) }}
          </div>
          <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {{ getFriendStatusHint(friend) }}
          </div>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <button
          class="rounded bg-blue-100 px-3 py-2 text-sm text-blue-700 transition hover:bg-blue-200"
          @click="emit('operate', friend.gid, 'steal', $event)"
        >
          偷取
        </button>
        <button
          class="rounded bg-cyan-100 px-3 py-2 text-sm text-cyan-700 transition hover:bg-cyan-200"
          @click="emit('operate', friend.gid, 'water', $event)"
        >
          浇水
        </button>
        <button
          class="rounded bg-green-100 px-3 py-2 text-sm text-green-700 transition hover:bg-green-200"
          @click="emit('operate', friend.gid, 'weed', $event)"
        >
          除草
        </button>
        <button
          class="rounded bg-orange-100 px-3 py-2 text-sm text-orange-700 transition hover:bg-orange-200"
          @click="emit('operate', friend.gid, 'bug', $event)"
        >
          除虫
        </button>
        <template v-if="getCloseFriendLevel(friend) >= 4">
          <button
            class="rounded bg-teal-100 px-3 py-2 text-sm text-teal-700 transition hover:bg-teal-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-teal-900/30 dark:text-teal-300 dark:hover:bg-teal-900/50"
            :disabled="closeFriendHelpDisabled(friend, 'helpHarvest')"
            :title="closeFriendHelpDisabledTitle(friend, 'helpHarvest') || '帮密友收获成熟作物'"
            @click="emit('operate', friend.gid, 'helpHarvest', $event)"
          >
            帮收
          </button>
          <button
            class="rounded bg-lime-100 px-3 py-2 text-sm text-lime-700 transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-lime-900/30 dark:text-lime-300 dark:hover:bg-lime-900/50"
            :disabled="closeFriendHelpDisabled(friend, 'helpPlant')"
            :title="closeFriendHelpDisabledTitle(friend, 'helpPlant') || '帮密友空地播种（消耗自己背包种子）'"
            @click="emit('operate', friend.gid, 'helpPlant', $event)"
          >
            帮种
          </button>
        </template>
        <button
          class="rounded bg-red-100 px-3 py-2 text-sm text-red-700 transition hover:bg-red-200"
          @click="emit('operate', friend.gid, 'bad', $event)"
        >
          捣乱
        </button>
        <button
          class="rounded px-3 py-2 text-sm transition"
          :class="blacklistGidSet.has(Number(friend.gid))
            ? 'bg-gray-200 text-gray-600 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'
            : 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-700/50 dark:text-gray-400 dark:hover:bg-gray-700'"
          @click="emit('toggleBlacklist', friend, $event)"
        >
          {{ blacklistGidSet.has(Number(friend.gid)) ? '移出黑名单' : '加入黑名单' }}
        </button>
        <button
          class="rounded px-3 py-2 text-sm transition"
          :class="stealBlacklistGidSet.has(Number(friend.gid))
            ? 'bg-amber-200 text-amber-800 hover:bg-amber-300 dark:bg-amber-900/40 dark:text-amber-300 dark:hover:bg-amber-900/60'
            : 'bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/40'"
          title="只停自动偷菜；帮助、捣乱与手动偷取不受影响"
          @click="emit('toggleStealBlacklist', friend, $event)"
        >
          {{ stealBlacklistGidSet.has(Number(friend.gid)) ? '恢复偷取' : '不偷此好友' }}
        </button>
        <button
          v-if="isQqAccount && knownFriendGidSet.has(Number(friend.gid))"
          class="rounded bg-amber-100 px-3 py-2 text-sm text-amber-700 transition dark:bg-amber-900/30 hover:bg-amber-200 dark:text-amber-400 dark:hover:bg-amber-900/50"
          @click="emit('removeKnownFriendGid', friend, $event)"
        >
          移出同步列表
        </button>
        <button
          class="border border-red-200 rounded px-3 py-2 text-sm text-red-600 transition dark:border-red-800 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/30"
          title="游戏内删除该好友，并自动加入黑名单"
          @click="emit('deleteFriend', friend, $event)"
        >
          删除好友
        </button>
      </div>
    </div>

    <div v-if="expandedFriends.has(friend.gid)" class="border-t bg-gray-50 p-4 space-y-3 dark:border-gray-700 dark:bg-gray-900/50">
      <div v-if="friendLandsLoading[friend.gid]" class="flex justify-center py-4">
        <div class="i-svg-spinners-90-ring-with-bg text-2xl text-blue-500" />
      </div>
      <div v-else-if="!friendLands[friend.gid] || friendLands[friend.gid]?.length === 0" class="py-4 text-center text-gray-500">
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
    </div>
  </div>

  <div v-if="totalFriends > pageSize" class="mt-4 flex flex-wrap items-center justify-center gap-2">
    <button
      class="border border-gray-200 rounded bg-white px-3 py-1.5 text-sm text-gray-600 transition dark:border-gray-600 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-700"
      :disabled="currentPage === 1"
      @click="goToPage(1)"
    >
      首页
    </button>
    <button
      class="border border-gray-200 rounded bg-white px-3 py-1.5 text-sm text-gray-600 transition dark:border-gray-600 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-700"
      :disabled="currentPage === 1"
      @click="goToPage(currentPage - 1)"
    >
      上一页
    </button>
    <div class="flex items-center gap-1">
      <template v-for="p in totalPages" :key="p">
        <button
          v-if="p === 1 || p === totalPages || (p >= currentPage - 1 && p <= currentPage + 1)"
          class="h-8 w-8 rounded text-sm transition"
          :class="p === currentPage
            ? 'text-white'
            : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'"
          :style="p === currentPage ? { backgroundColor: 'var(--theme-primary)' } : {}"
          @click="goToPage(p)"
        >
          {{ p }}
        </button>
        <span
          v-else-if="p === currentPage - 2 || p === currentPage + 2"
          class="px-1 text-gray-400"
        >...</span>
      </template>
    </div>
    <button
      class="border border-gray-200 rounded bg-white px-3 py-1.5 text-sm text-gray-600 transition dark:border-gray-600 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-700"
      :disabled="currentPage === totalPages"
      @click="goToPage(currentPage + 1)"
    >
      下一页
    </button>
    <button
      class="border border-gray-200 rounded bg-white px-3 py-1.5 text-sm text-gray-600 transition dark:border-gray-600 dark:bg-gray-800 hover:bg-gray-50 dark:text-gray-300 disabled:opacity-50 dark:hover:bg-gray-700"
      :disabled="currentPage === totalPages"
      @click="goToPage(totalPages)"
    >
      末页
    </button>
    <span class="text-sm text-gray-500 dark:text-gray-400">
      共 {{ totalFriends }} 位好友
    </span>
  </div>
</template>
