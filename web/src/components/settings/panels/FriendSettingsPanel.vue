<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import StrategyTimingPanel from '@/components/settings/StrategyTimingPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useFriendStore } from '@/stores/friend'

const props = defineProps<{
  currentAccountId: string | number | null | undefined
  saving: boolean
}>()

const strategy = defineModel<any>('strategy', { required: true })
const automation = defineModel<any>('automation', { required: true })

const stealBlacklistCount = computed(() =>
  Array.isArray(automation.value.stealBlacklist) ? automation.value.stealBlacklist.length : 0,
)

const interactEnabledCount = computed(() => {
  const auto = automation.value?.automation || {}
  return [
    auto.friend_help === true,
    auto.friend_bad === true,
    auto.friend_golden_bug === true,
    auto.friend_help_exp_limit === true,
    auto.friend_close_help_harvest === true,
    auto.friend_close_help_plant === true,
  ].filter(Boolean).length
})

// ==================== 好友互动自动化（密友玩法） ====================
// 放道具的目标从好友列表勾选，普通好友即可，不必先成为密友；密友关系只影响亲密度额度查询。
const friendStore = useFriendStore()
const { friends: friendList } = storeToRefs(friendStore)
const closeFriendFriendsLoading = ref(false)
const closeFriendFriendsError = ref('')
const closeFriendFriendOptions = computed(() => (friendList.value || [])
  .map((friend: any) => ({
    gid: Number(friend?.gid) || 0,
    label: `${friend?.name || `GID:${friend?.gid}`}（${friend?.gid}）`,
  }))
  .filter(item => item.gid > 0))

/** 拉列表用的账号：优先用设置页传进来的当前账号，避免只认 props 时点了没反应。 */
const closeFriendAccountId = computed(() => String(props.currentAccountId || ''))

function needsCloseFriendList(): boolean {
  return automation.value?.automation?.close_friend_auto_enabled === true
    && automation.value?.automation?.close_friend_auto_place_item === true
}

async function reloadCloseFriendFriends(forceSync = false): Promise<void> {
  if (!needsCloseFriendList())
    return
  const accountId = closeFriendAccountId.value
  if (!accountId) {
    closeFriendFriendsError.value = '请先选择账号'
    return
  }
  closeFriendFriendsLoading.value = true
  closeFriendFriendsError.value = ''
  try {
    const result = await friendStore.fetchFriends(accountId, forceSync)
    if (!result?.ok)
      closeFriendFriendsError.value = result?.error || '读取好友列表失败'
    else if (!closeFriendFriendOptions.value.length)
      closeFriendFriendsError.value = '好友列表为空，确认该账号已登录后再刷新'
  }
  catch (error: any) {
    closeFriendFriendsError.value = error?.message || '读取好友列表失败'
  }
  finally {
    closeFriendFriendsLoading.value = false
  }
}

watch([closeFriendAccountId, needsCloseFriendList], () => {
  reloadCloseFriendFriends()
})

onMounted(() => {
  void reloadCloseFriendFriends()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 好友巡查总开关（独立于各个子动作开关，避免误联动） -->
    <SettingsSection
      id="friend-master"
      title="好友巡查总开关"
      subtitle="控制是否执行好友巡查循环（偷菜、帮忙、捣乱、密友帮收帮种）；关闭后下方子项配置原样保留"
      icon="i-carbon-user-activity"
      tone="blue"
      always-visible
      :active="automation.automation.friend === true"
      :badge="automation.automation.friend === true ? '已开启' : '已暂停'"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.friend"
          aria-label="好友巡查总开关"
          :disabled="saving"
        />
      </template>

      <div
        v-if="automation.automation.friend !== true"
        class="border border-amber-200 rounded-lg bg-amber-50/80 p-3 text-xs text-amber-700 leading-5 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300"
      >
        好友巡查总开关已暂停：下方「自动偷菜」与各项好友互动子开关会保留各自配置但暂不执行，重新打开总开关即可恢复。
      </div>
      <p v-else class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        下方「自动偷菜」、帮助、捣乱与密友帮收帮种开关彼此独立配置，仅在总开关开启时生效。
      </p>
    </SettingsSection>

    <!-- 分区 1：偷菜设置 -->
    <SettingsSection
      id="friend-steal"
      title="偷菜设置与不偷名单"
      subtitle="决定自动偷谁、成熟后延迟与同轮好友之间的偷菜间隔"
      icon="i-carbon-shopping-bag"
      tone="sky"
      collapsible
      default-collapsed
      :active="automation.automation.friend === true && automation.automation.friend_steal === true"
      :badge="automation.automation.friend_steal === true ? `不偷 ${stealBlacklistCount} 位` : '未开启'"
      :class="{ 'opacity-65': automation.automation.friend !== true }"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.friend_steal"
          label="自动偷菜"
          :disabled="saving"
        />
      </template>

      <div class="space-y-3">
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          偷菜沿用下方「好友巡查间隔」。自动偷菜会跳过不偷名单里的好友，手动「偷取」按钮不受该名单影响；设了成熟后延迟时，作物成熟后要等够这段时间，再等下一次巡查来，所以实际偷取会晚于成熟 —— 晚多少取决于这段延迟、当轮巡查跑多久和下一轮的排期，静默时段另算。开关打开即自动运行。
        </p>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseInput
            v-model.number="automation.stealMatureDelayMinutes"
            label="成熟后延迟（分钟）"
            type="number"
            min="0"
            max="1440"
          />
          <BaseInput
            v-model.number="automation.stealDelaySeconds"
            label="同一轮两位好友之间的偷菜间隔（秒）"
            type="number"
            min="0"
            max="300"
          />
        </div>

        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          成熟后延迟：作物成熟后要等够这段时间、再等下一次巡查来才偷（0 = 成熟即偷，上限 1440 分钟）。偷菜间隔只把同一轮里连续偷菜摊开，不影响成熟后延迟（0–300 秒）。
        </p>
      </div>
    </SettingsSection>

    <!-- 分区 2：好友帮助与捣乱 -->
    <SettingsSection
      id="friend-interact"
      title="好友帮助与捣乱"
      subtitle="控制帮忙、捣乱、黄金虫策略及密友帮收帮种（需开启上方好友巡查总开关）"
      icon="i-carbon-user-multiple"
      tone="blue"
      collapsible
      default-collapsed
      :active="automation.automation.friend === true && interactEnabledCount > 0"
      :badge="interactEnabledCount > 0 ? `已开 ${interactEnabledCount}/6 项` : '未开启'"
      :class="{ 'opacity-65': automation.automation.friend !== true }"
    >
      <div class="space-y-4">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">帮助好友</span>
            <BaseSwitch v-model="automation.automation.friend_help" class="shrink-0" aria-label="帮助好友" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">好友捣乱</span>
            <BaseSwitch v-model="automation.automation.friend_bad" class="shrink-0" aria-label="好友捣乱" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">放黄金虫</span>
            <BaseSwitch v-model="automation.automation.friend_golden_bug" class="shrink-0" aria-label="放黄金虫" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">经验满只帮护主犬</span>
            <BaseSwitch v-model="automation.automation.friend_help_exp_limit" class="shrink-0" aria-label="经验满只帮护主犬" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">密友4级自动帮收</span>
            <BaseSwitch v-model="automation.automation.friend_close_help_harvest" class="shrink-0" aria-label="密友4级自动帮收" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">密友4级自动帮种（用背包种子）</span>
            <BaseSwitch v-model="automation.automation.friend_close_help_plant" class="shrink-0" aria-label="密友4级自动帮种（用背包种子）" />
          </div>
        </div>

        <div v-if="automation.automation.friend_golden_bug" class="border-t border-gray-100 pt-3.5 space-y-3 dark:border-gray-700/70">
          <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
            黄金虫策略
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseInput v-model.number="automation.goldenBugKeepCount" label="黄金虫保留数量" type="number" min="0" />
            <BaseInput v-model.number="automation.goldenBugRoundLimit" label="黄金虫单轮上限" type="number" min="1" />
          </div>
        </div>
      </div>
    </SettingsSection>

    <!-- 分区 3：好友互动自动化（密友） -->
    <SettingsSection
      id="friend-close"
      title="好友互动自动化"
      subtitle="对选定好友放农场级互动道具，并领取密友互动与等级提升奖励"
      icon="i-carbon-favorite"
      tone="rose"
      collapsible
      default-collapsed
      :active="automation.automation.close_friend_auto_enabled === true"
      :badge="automation.automation.close_friend_auto_enabled === true ? '已开启' : '未开启'"
    >
      <template #extra>
        <BaseSwitch v-model="automation.automation.close_friend_auto_enabled" label="开启" :disabled="saving" />
      </template>

      <div v-if="automation.automation.close_friend_auto_enabled" class="space-y-4">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动对选定好友放互动道具</span>
            <BaseSwitch v-model="automation.automation.close_friend_auto_place_item" class="shrink-0" aria-label="自动对选定好友放互动道具" />
          </div>
          <div class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <span class="text-sm text-gray-800 font-medium dark:text-gray-200">自动领取互动 / 等级提升奖励</span>
            <BaseSwitch v-model="automation.automation.close_friend_auto_claim_reward" class="shrink-0" aria-label="自动领取互动 / 等级提升奖励" />
          </div>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseInput
            v-model.number="automation.automation.close_friend_auto_interval_minutes"
            label="执行间隔（分钟）"
            type="number"
            min="5"
            max="1440"
          />
        </div>

        <div v-if="automation.automation.close_friend_auto_place_item" class="space-y-2.5">
          <div class="flex items-center justify-between gap-3">
            <span class="text-xs text-gray-600 font-medium dark:text-gray-400">
              选定好友（只有勾选的才会放道具，普通好友即可）
            </span>
            <BaseButton
              size="sm"
              variant="ghost"
              :loading="closeFriendFriendsLoading"
              @click="reloadCloseFriendFriends(true)"
            >
              刷新好友
            </BaseButton>
          </div>
          <div
            v-if="closeFriendFriendOptions.length"
            class="grid grid-cols-1 max-h-56 gap-1 overflow-auto border border-gray-100 rounded-lg p-2 sm:grid-cols-2 dark:border-gray-700"
          >
            <label
              v-for="option in closeFriendFriendOptions"
              :key="option.gid"
              class="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-xs text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-700/60"
            >
              <input
                v-model="automation.automation.close_friend_auto_gids"
                :value="option.gid"
                type="checkbox"
                class="h-3.5 w-3.5"
              >
              <span class="truncate">{{ option.label }}</span>
            </label>
          </div>
          <p v-else-if="closeFriendFriendsError" class="text-xs text-rose-500 leading-5 dark:text-rose-400">
            {{ closeFriendFriendsError }}
          </p>
          <p v-else class="text-xs text-gray-500 leading-5 dark:text-gray-400">
            没有读到好友列表，点「刷新好友」重试。
          </p>
          <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
            每个好友每种道具每轮最多放一个，单轮最多 8 个；放置前会查该好友的每周亲密度额度，额度为 0 或已达同时在场上限就跳过。
          </p>
        </div>
      </div>
      <p v-else class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        开启后可配置对指定好友自动放置农场互动道具与领取密友奖励。
      </p>
    </SettingsSection>

    <!-- 分区 4：好友申请过滤与巡查节奏 -->
    <SettingsSection
      id="friend-timing"
      title="好友申请过滤与巡查节奏"
      subtitle="设置自动通过好友申请的等级门槛、好友巡查间隔与静默时段"
      icon="i-carbon-time"
      tone="green"
      collapsible
      default-collapsed
      always-visible
      :active="automation.automation.friend_auto_accept === true"
      :badge="automation.automation.friend_auto_accept === true ? '自动通过' : '手动通过'"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.friend_auto_accept"
          label="自动通过好友申请"
          :disabled="saving"
        />
      </template>

      <div class="space-y-4">
        <div v-if="automation.automation.friend_auto_accept" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseInput
            v-model.number="automation.autoAcceptFriendMinLevel"
            label="自动通过好友最低等级"
            type="number"
            min="0"
            max="200"
          />
        </div>

        <StrategyTimingPanel v-model:settings="strategy" section="friends" />
      </div>
    </SettingsSection>
  </div>
</template>
