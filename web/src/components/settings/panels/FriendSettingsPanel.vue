<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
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

const stealEnabled = computed({
  get: () => automation.value.automation.friend === true && automation.value.automation.friend_steal === true,
  set: (enabled: boolean) => {
    automation.value.automation.friend_steal = enabled
    if (enabled)
      automation.value.automation.friend = true
  },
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
    <!-- 分区 1：偷菜设置与不偷名单 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-3 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              偷菜设置与不偷名单
            </h4>
            <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-300">
              不偷名单 {{ stealBlacklistCount }} 位
            </span>
          </div>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            决定自动偷谁、成熟后延迟与同轮好友之间的偷菜间隔。
          </p>
        </div>
        <BaseSwitch
          v-model="stealEnabled"
          label="自动偷菜"
          :disabled="saving"
        />
      </div>

      <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        偷菜沿用下方「好友巡查间隔」。自动偷菜会跳过不偷名单里的好友，手动「偷取」按钮不受该名单影响；设了成熟后延迟时，作物成熟后要等够这段时间，再等下一次巡查来，所以实际偷取会晚于成熟 —— 晚多少取决于这段延迟、当轮巡查跑多久和下一轮的排期，静默时段另算。开关打开即自动运行。
      </p>

      <div class="grid gap-3 sm:grid-cols-2">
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

      <p class="text-xs text-gray-500 dark:text-gray-400">
        成熟后延迟：作物成熟后要等够这段时间、再等下一次巡查来才偷（0 = 成熟即偷，上限 1440 分钟）。偷菜间隔只把同一轮里连续偷菜摊开，不影响成熟后延迟（0–300 秒）。
      </p>
    </section>

    <!-- 分区 2：好友帮助、捣乱与密友 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            好友帮助、捣乱与密友
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            控制好友互动总开关、帮忙/捣乱、黄金虫策略及密友互动自动化。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.friend"
          label="好友自动化"
          :disabled="saving"
        />
      </div>

      <div class="rounded-lg bg-gray-50/70 p-3 space-y-3 dark:bg-gray-900/25">
        <div class="text-xs text-gray-600 font-medium dark:text-gray-400">
          好友互动
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseSwitch v-model="automation.automation.friend_help" label="帮助好友" />
          <BaseSwitch v-model="automation.automation.friend_bad" label="好友捣乱" />
          <BaseSwitch v-model="automation.automation.friend_golden_bug" label="放黄金虫" />
          <BaseSwitch v-model="automation.automation.friend_help_exp_limit" label="经验满只帮护主犬" />
          <BaseSwitch v-model="automation.automation.friend_close_help_harvest" label="密友4级自动帮收" />
          <BaseSwitch v-model="automation.automation.friend_close_help_plant" label="密友4级自动帮种（用背包种子）" />
        </div>
      </div>

      <div v-if="automation.automation.friend_golden_bug" class="border border-gray-100 rounded-lg p-3 space-y-3 dark:border-gray-700">
        <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
          黄金虫策略
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <BaseInput v-model.number="automation.goldenBugKeepCount" label="黄金虫保留数量" type="number" min="0" />
          <BaseInput v-model.number="automation.goldenBugRoundLimit" label="黄金虫单轮上限" type="number" min="1" />
        </div>
      </div>

      <div class="border border-gray-100 rounded-lg p-3 space-y-3 dark:border-gray-700">
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
              好友互动自动化
            </div>
            <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              对选定好友放农场级互动道具，并领取密友互动与等级提升奖励。
            </p>
          </div>
          <BaseSwitch v-model="automation.automation.close_friend_auto_enabled" label="开启" />
        </div>

        <template v-if="automation.automation.close_friend_auto_enabled">
          <div class="grid gap-3 rounded bg-gray-50 p-3 sm:grid-cols-2 dark:bg-gray-900/40">
            <BaseSwitch v-model="automation.automation.close_friend_auto_place_item" label="自动对选定好友放互动道具" />
            <BaseSwitch v-model="automation.automation.close_friend_auto_claim_reward" label="自动领取互动 / 等级提升奖励" />
            <BaseInput
              v-model.number="automation.automation.close_friend_auto_interval_minutes"
              label="执行间隔（分钟）"
              type="number"
              min="5"
              max="1440"
            />
          </div>

          <div v-if="automation.automation.close_friend_auto_place_item" class="space-y-2">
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
              class="grid grid-cols-1 max-h-56 gap-1 overflow-auto border border-gray-100 rounded p-2 sm:grid-cols-2 dark:border-gray-700"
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
            <p v-else-if="closeFriendFriendsError" class="text-xs text-rose-500 dark:text-rose-400">
              {{ closeFriendFriendsError }}
            </p>
            <p v-else class="text-xs text-gray-500 dark:text-gray-400">
              没有读到好友列表，点「刷新好友」重试。
            </p>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              每个好友每种道具每轮最多放一个，单轮最多 8 个；放置前会查该好友的每周亲密度额度，额度为 0 或已达同时在场上限就跳过。
            </p>
          </div>
        </template>
      </div>
    </section>

    <!-- 分区 3：好友申请过滤与巡查节奏 -->
    <section class="border border-gray-200 rounded-xl bg-white p-4 space-y-4 dark:border-gray-700 dark:bg-gray-800/80">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-gray-700">
        <div class="min-w-0">
          <h4 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            好友申请过滤与巡查节奏
          </h4>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            设置自动通过好友申请的等级门槛、好友巡查间隔与静默时段。
          </p>
        </div>
        <BaseSwitch
          v-model="automation.automation.friend_auto_accept"
          label="自动通过好友申请"
          :disabled="saving"
        />
      </div>

      <div v-if="automation.automation.friend_auto_accept" class="grid gap-3 sm:grid-cols-2">
        <BaseInput
          v-model.number="automation.autoAcceptFriendMinLevel"
          label="自动通过好友最低等级"
          type="number"
          min="0"
          max="200"
        />
      </div>

      <StrategyTimingPanel v-model:settings="strategy" section="friends" />
    </section>
  </div>
</template>
