<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useFriendStore } from '@/stores/friend'

const props = defineProps<{ accountId: string, disabled?: boolean }>()
const automation = defineModel<Record<string, any>>({ required: true })
const labels = ref(new Map<string, string>())
const loading = ref(false)
const hint = ref('')
const limit = 100
let controller: AbortController | undefined
let loaded = false

function validId(id: string) {
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807')
}

function ids(values: unknown): string[] {
  if (!Array.isArray(values))
    return []
  return [...new Set(values.filter(id => typeof id === 'string' || Number.isSafeInteger(id)).map(String).filter(validId))]
}

const blocked = computed(() => ids(automation.value.restaurant_friend_blacklist))
const allowed = computed(() => ids(automation.value.restaurant_friend_gids).filter(id => !blocked.value.includes(id)))
const decorGiftGids = computed(() => ids(automation.value.restaurant_decor_gift_gids).filter(id => !blocked.value.includes(id)))
const decorGiftOptions = computed(() => {
  const options = new Map(labels.value)
  for (const id of decorGiftGids.value) {
    if (!options.has(id))
      options.set(id, `GID ${id}`)
  }
  return Array.from(options, ([value, label]) => ({
    value,
    label,
    disabled: blocked.value.includes(value) || (decorGiftGids.value.length >= limit && !decorGiftGids.value.includes(value)),
  }))
})

function updateDecorGift(values: string[]) {
  if (props.disabled)
    return
  const next = ids(values).filter(id => !blocked.value.includes(id)).slice(0, limit)
  automation.value = { ...automation.value, restaurant_decor_gift_gids: next }
}

function toggleDecorGift(value: string, checked: boolean) {
  updateDecorGift(checked ? [...decorGiftGids.value, value] : decorGiftGids.value.filter(id => id !== value))
}

function addDecorGiftFromInput(event: Event) {
  const input = event.target as HTMLInputElement
  const id = input.value.trim()
  if (validId(id) && !blocked.value.includes(id) && decorGiftGids.value.length < limit) {
    updateDecorGift([...decorGiftGids.value, id])
    input.value = ''
  }
}
const lists = computed(() => [
  { title: '白名单', blacklist: false, values: allowed.value },
  { title: '黑名单', blacklist: true, values: blocked.value },
].map((list) => {
  const options = new Map(labels.value)
  for (const id of list.values) {
    if (!options.has(id))
      options.set(id, `GID ${id}`)
  }
  return {
    ...list,
    options: Array.from(options, ([value, label]) => ({
      value,
      label,
      disabled: (!list.blacklist && blocked.value.includes(value))
        || (list.values.length >= limit && !list.values.includes(value)),
    })),
  }
}))

function update(blacklist: boolean, values: string[]) {
  if (props.disabled)
    return
  const next = ids(values).slice(0, limit)
  const denied = blacklist ? next : blocked.value
  // Never restore previous permissions implicitly when an exclusion is cleared.
  const visits = (blacklist ? allowed.value : next).filter(id => !denied.includes(id))
  automation.value = { ...automation.value, restaurant_friend_gids: visits, restaurant_friend_blacklist: denied }
}

function toggleValue(blacklist: boolean, value: string, checked: boolean) {
  const values = blacklist ? blocked.value : allowed.value
  update(blacklist, checked ? [...values, value] : values.filter(id => id !== value))
}
function addFromInput(event: Event, blacklist: boolean) {
  const input = event.target as HTMLInputElement
  const option = createOption(input.value, blacklist)
  if (!option.disabled) {
    update(blacklist, [...(blacklist ? blocked.value : allowed.value), option.value])
    input.value = ''
  }
}

function move(index: number, step: -1 | 1) {
  const next = [...allowed.value]
  const position = index + step
  if (index < 0 || index >= next.length || position < 0 || position >= next.length)
    return
  const [id] = next.splice(index, 1)
  next.splice(position, 0, id!)
  update(false, next)
}

function createOption(text: string, blacklist: boolean) {
  const id = text.trim()
  const valid = validId(id) && (blacklist || !blocked.value.includes(id))
  return {
    value: id,
    label: valid ? `添加 GID ${id}` : '请搜索好友，或输入可添加的数字 GID',
    disabled: !valid || (blacklist ? blocked.value : allowed.value).length >= limit,
  }
}

const friendStore = useFriendStore()

function buildFriendLabels(rows: any[], partial = false) {
  const choices = new Map<string, string>()
  // Preserve labels for saved IDs, not stale unselected candidates, on a partial refresh.
  if (partial) {
    for (const gid of [...allowed.value, ...blocked.value, ...decorGiftGids.value]) {
      const previous = labels.value.get(gid)
      if (previous)
        choices.set(gid, previous)
    }
  }
  for (const row of rows) {
    const gid = String(row?.gid ?? '')
    if (validId(gid) && (typeof row.gid === 'string' || Number.isSafeInteger(row.gid)))
      choices.set(gid, row.name ? `${row.name} · ${gid}` : `GID ${gid}`)
  }
  return choices
}

function seedFromStore(accountId: string) {
  if (!accountId || friendStore.friendsAccountId !== accountId || !Array.isArray(friendStore.friends) || !friendStore.friends.length)
    return false
  labels.value = buildFriendLabels(friendStore.friends)
  return labels.value.size > 0
}

function clearCache() {
  controller?.abort()
  labels.value = new Map()
  loaded = false
  loading.value = false
  hint.value = ''
}

watch(() => props.accountId, (accountId) => {
  clearCache()
  if (!accountId)
    return
  seedFromStore(accountId)
  void loadCache()
}, { immediate: true })
onBeforeUnmount(() => controller?.abort())

async function loadCache() {
  const accountId = props.accountId
  if (!accountId || loading.value)
    return
  const request = new AbortController()
  controller = request
  loading.value = true
  try {
    const { data } = await api.get('/api/friends/cache', {
      headers: { 'x-account-id': accountId },
      signal: request.signal,
      skipErrorToast: true,
    } as any)
    if (request.signal.aborted || props.accountId !== accountId)
      return
    if (!data?.ok || !Array.isArray(data.data))
      throw new Error('cache')
    let rows = data.data
    let partial = !!data.partial
    // 冷启动尚未进入农场「好友」页时缓存可能为空，回退到 /api/friends 主动拉取一次避免全员显示数字 GID。
    if (rows.length === 0) {
      try {
        const live = await api.get('/api/friends', {
          headers: { 'x-account-id': accountId },
          signal: request.signal,
          skipErrorToast: true,
        } as any)
        if (request.signal.aborted || props.accountId !== accountId)
          return
        if (live.data?.ok && Array.isArray(live.data.data) && live.data.data.length > 0) {
          rows = live.data.data
          partial = false
        }
      }
      catch {
        // 账号未连接或拉取失败时保留空缓存提示，不打断手动输入 GID
      }
    }
    const choices = buildFriendLabels(rows, partial)
    if (choices.size > 0 || !seedFromStore(accountId))
      labels.value = choices
    loaded = true
    hint.value = partial
      ? '目前只读到部分好友，已保留当前名单。'
      : labels.value.size ? '' : '暂无好友缓存，可手动添加 GID，或在农场「好友」页刷新后再读取。'
  }
  catch {
    if (!request.signal.aborted)
      hint.value = '未能读取缓存，已保留当前名单，仍可手动添加 GID。'
  }
  finally {
    if (!request.signal.aborted)
      loading.value = false
  }
}

function onToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open && !loaded)
    void loadCache()
}
</script>

<template>
  <div class="mt-4 min-w-0 text-sm">
    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <BaseInput
        id="restaurant-study-limit" v-model.number="automation.restaurant_study_limit"
        label="单次偷师学费上限（美食金币）" type="number"
        :min="0" :max="1000000000" :precision="0" :disabled="disabled"
      />
      <div class="min-w-0 flex flex-wrap items-center gap-2">
        <BaseSwitch v-model="automation.restaurant_quiet_enabled" label="好友静默时段" :disabled="disabled" />
        <template v-if="automation.restaurant_quiet_enabled">
          <input v-model="automation.restaurant_quiet_start" type="time" aria-label="静默开始时间" class="visit-hour" :disabled="disabled">
          <span>至</span>
          <input v-model="automation.restaurant_quiet_end" type="time" aria-label="静默结束时间" class="visit-hour" :disabled="disabled">
        </template>
      </div>
    </div>
    <p class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
      学费上限为 0 时仅接受明确免费的课程。按账号时区静默，可跨午夜，起止相同表示全天；静默时仍可召回已完成的任务。
    </p>
    <details :key="accountId" class="mt-3" @toggle="onToggle">
      <summary class="cursor-pointer font-medium">
        好友访问范围 · 白名单 {{ allowed.length }} 人 / 黑名单 {{ blocked.length }} 人
      </summary>
      <div class="my-2 flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-gray-500 dark:text-gray-400">白名单为空不访问。加入黑名单会移出白名单，解除后需重新添加。</span>
        <BaseButton variant="ghost" size="sm" :disabled="disabled || !accountId" :loading="loading" @click="loadCache">
          <span class="i-carbon-renew mr-1" />重读好友缓存
        </BaseButton>
      </div>
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div v-for="list in lists" :key="list.title" class="min-w-0">
          <div class="mb-1 text-xs text-gray-500 dark:text-gray-400">
            {{ list.title }} · {{ list.values.length }}/{{ limit }}
          </div>
          <div class="visit-picker">
            <input
              type="search"
              class="visit-hour mb-2 w-full"
              placeholder="搜索昵称，或按 Enter 输入 GID 添加"
              :disabled="disabled"
              @keydown.enter.prevent="addFromInput($event, list.blacklist)"
            >
            <div class="visit-options">
              <label
                v-for="opt in list.options"
                :key="opt.value"
                class="visit-option"
                :class="{ 'visit-option--disabled': opt.disabled }"
              >
                <input
                  type="checkbox"
                  :checked="list.values.includes(String(opt.value))"
                  :disabled="disabled || (opt.disabled && !list.values.includes(String(opt.value)))"
                  @change="toggleValue(list.blacklist, String(opt.value), ($event.target as HTMLInputElement).checked)"
                >
                <span>{{ opt.label }}</span>
              </label>
              <span v-if="!list.options.length" class="text-xs text-gray-500">暂无好友选项</span>
            </div>
          </div>
        </div>
      </div>
      <p v-if="hint" class="mt-2 text-xs text-gray-500 dark:text-gray-400" role="status">
        {{ hint }}
      </p>
      <ol v-if="allowed.length > 1" class="m-0 mt-3 max-h-56 list-none overflow-auto p-0" aria-label="轮访顺序">
        <li v-for="(gid, index) in allowed" :key="gid" class="min-w-0 flex items-center gap-2 py-1">
          <span class="text-xs text-gray-500 tabular-nums">{{ index + 1 }}</span>
          <span class="min-w-0 flex-1 truncate">{{ labels.get(gid) || `GID ${gid}` }}</span>
          <BaseButton size="sm" variant="ghost" :aria-label="`上移 ${gid}`" :disabled="disabled || index === 0" @click="move(index, -1)">
            <span class="i-carbon-chevron-up" />
          </BaseButton>
          <BaseButton size="sm" variant="ghost" :aria-label="`下移 ${gid}`" :disabled="disabled || index === allowed.length - 1" @click="move(index, 1)">
            <span class="i-carbon-chevron-down" />
          </BaseButton>
        </li>
      </ol>
    </details>
    <details :key="`decor-gift-${accountId}`" class="mt-3" @toggle="onToggle">
      <summary class="cursor-pointer font-medium">
        餐厅送花目标好友 · 已选 {{ decorGiftGids.length }} 人
      </summary>
      <div class="my-2 flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-gray-500 dark:text-gray-400">仅当开启「自动将餐厅鲜花送给指定好友」时生效；目标为空、每周亲密度已满或非密友无法加亲密时不送花。</span>
        <BaseButton variant="ghost" size="sm" :disabled="disabled || !accountId" :loading="loading" @click="loadCache">
          <span class="i-carbon-renew mr-1" />重读好友缓存
        </BaseButton>
      </div>
      <div class="visit-picker">
        <input
          type="search"
          class="visit-hour mb-2 w-full"
          placeholder="按 Enter 输入好友 GID 添加送花目标"
          :disabled="disabled"
          @keydown.enter.prevent="addDecorGiftFromInput($event)"
        >
        <div class="visit-options">
          <label
            v-for="opt in decorGiftOptions"
            :key="opt.value"
            class="visit-option"
            :class="{ 'visit-option--disabled': opt.disabled }"
          >
            <input
              type="checkbox"
              :checked="decorGiftGids.includes(String(opt.value))"
              :disabled="disabled || (opt.disabled && !decorGiftGids.includes(String(opt.value)))"
              @change="toggleDecorGift(String(opt.value), ($event.target as HTMLInputElement).checked)"
            >
            <span>{{ opt.label }}</span>
          </label>
          <span v-if="!decorGiftOptions.length" class="text-xs text-gray-500">暂无好友选项</span>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.visit-picker {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  padding: 8px;
  background: var(--ui-surface-strong);
}
.visit-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 180px;
  overflow: auto;
}
.visit-option {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  cursor: pointer;
  font-size: 12px;
}
.visit-option--disabled { opacity: .55; cursor: not-allowed; }
.visit-hour {
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  color: inherit;
  background: var(--ui-surface-strong);
}
</style>
