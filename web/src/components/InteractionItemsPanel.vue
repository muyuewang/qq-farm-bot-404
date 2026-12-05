<script setup lang="ts">
import type { InteractionAttempt, InteractionItem } from '@/stores/interaction'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useFarmStore } from '@/stores/farm'
import { useInteractionStore } from '@/stores/interaction'
import { useToastStore } from '@/stores/toast'
import { formatDateTime, toMillis } from '@/utils/ranch'

/**
 * 特殊互动道具操作面板。
 *
 * - mode="friend"：作用于指定好友农场，按 targetKind 分为选地块与整场两种。
 * - mode="self"：作用于自己的农场，同样按地块批量使用。
 *
 * 库存、可作用地块与逐地块结果全部来自后端，前端只负责选择与展示。
 * 自动化流程复用同一批后端校验，页面不额外放宽任何前置条件。
 */
const props = withDefaults(defineProps<{
  accountId: string
  mode?: 'self' | 'friend'
  gid?: string
  lands?: any[]
  defaultExpanded?: boolean
}>(), {
  mode: 'self',
  gid: '',
  lands: () => [],
  defaultExpanded: false,
})

const emit = defineEmits<{
  (e: 'used'): void
}>()

const interactionStore = useInteractionStore()
const farmStore = useFarmStore()
const toastStore = useToastStore()
const { socialEvents } = storeToRefs(farmStore)

const expanded = ref(props.defaultExpanded)
const selectedItemId = ref('')
const selectedLandIds = ref<Set<string>>(new Set())
const results = ref<InteractionAttempt[]>([])
const resultMessage = ref('')
const confirm = ref({
  show: false,
  itemName: '',
  count: 0,
  mode: 'land' as 'land' | 'farm',
  itemId: '',
})
/** 放置前是否先清掉农场里已有的同类互动道具（服务端同种道具同时在场上限 1）。 */
const cleanExisting = ref(false)
const cleanConfirm = ref({ show: false, loading: false })

const isFriendMode = computed(() => props.mode === 'friend')

const items = computed<InteractionItem[]>(() => (isFriendMode.value ? interactionStore.friendItems : interactionStore.selfItems))
const loading = computed(() => (isFriendMode.value ? interactionStore.friendItemsLoading : interactionStore.selfItemsLoading))
const loadError = computed(() => (isFriendMode.value ? interactionStore.friendItemsError : interactionStore.selfItemsError))

const selectedItem = computed<InteractionItem | null>(() => items.value.find(item => item.itemId === selectedItemId.value) || null)

/** 自己农场里已放置、农场主可以点燃/清理的农场级道具（烟花桶、小兔子等）。 */
const placedFarmItems = computed(() => (isFriendMode.value ? [] : (socialEvents.value || []).filter((event: any) => event?.cleanable)))

/** 可点选的地块：未解锁与主人占用的地块后端会拒绝，这里不显示以免误导。 */
const landOptions = computed(() => {
  const list = Array.isArray(props.lands) ? props.lands : []
  return list
    .filter((land: any) => land?.unlocked && !land?.occupiedByMaster)
    .map((land: any) => ({
      id: String(land?.id ?? ''),
      label: land?.plantName || land?.phaseName || `地块 ${land?.id ?? ''}`,
      hasPlant: Boolean(land?.plantName || land?.plantImage || land?.status),
    }))
    .filter((land: any) => land.id !== '')
})

const selectedCount = computed(() => selectedLandIds.value.size)

const maxCount = computed(() => Math.max(0, Number(selectedItem.value?.count) || 0))

function selectItem(item: InteractionItem) {
  selectedItemId.value = item.itemId
  selectedLandIds.value.clear()
  results.value = []
  resultMessage.value = ''
}

function toggleLand(landId: string) {
  if (selectedLandIds.value.has(landId))
    selectedLandIds.value.delete(landId)
  else
    selectedLandIds.value.add(landId)
}

function selectAllLands() {
  const limit = maxCount.value > 0 ? maxCount.value : landOptions.value.length
  selectedLandIds.value.clear()
  for (const land of landOptions.value.slice(0, limit))
    selectedLandIds.value.add(land.id)
}

function clearLands() {
  selectedLandIds.value.clear()
}

function openConfirm() {
  const item = selectedItem.value
  if (!item)
    return
  if (item.targetKind === 'farm') {
    confirm.value = {
      show: true,
      itemName: item.name,
      count: 1,
      mode: 'farm',
      itemId: item.itemId,
    }
    return
  }
  if (selectedLandIds.value.size === 0) {
    toastStore.warning('请先选择要使用的地块')
    return
  }
  confirm.value = {
    show: true,
    itemName: item.name,
    count: selectedLandIds.value.size,
    mode: 'land',
    itemId: item.itemId,
  }
}

async function execute() {
  const item = selectedItem.value
  if (!item || !props.accountId) {
    confirm.value.show = false
    return
  }

  try {
    const landIds = Array.from(selectedLandIds.value)
    let data = null
    if (isFriendMode.value) {
      data = confirm.value.mode === 'farm'
        ? await interactionStore.useFriendFarmItem(props.accountId, props.gid, item.itemId)
        : await interactionStore.useFriendLandBatch(props.accountId, props.gid, item.itemId, landIds)
    }
    else if (confirm.value.mode === 'farm') {
      data = await interactionStore.useSelfFarmItem(props.accountId, item.itemId, {
        cleanExisting: cleanExisting.value,
      })
    }
    else {
      data = await interactionStore.useSelfLandBatch(props.accountId, item.itemId, landIds)
    }

    results.value = Array.isArray(data?.results) ? data.results : []
    resultMessage.value = String(data?.message || '')
    const successCount = Number(data?.successCount) || 0
    // 业务失败也可能返回 HTTP 200（successCount=0 + limitReached），不能一律当成功提示。
    if (successCount > 0)
      toastStore.success(resultMessage.value || `已使用 ${successCount} 个${item.name}`)
    else
      toastStore.error(resultMessage.value || `${item.name} 未能成功使用`)

    selectedLandIds.value.clear()
    // 使用后库存与地块都会变化，通知父级刷新土地快照。
    emit('used')
  }
  catch (error: any) {
    toastStore.error(String(error?.response?.data?.error || error?.message || '使用失败'))
  }
  finally {
    confirm.value.show = false
  }
}

async function cleanPlaced(itemId = 0) {
  if (!props.accountId || cleanConfirm.value.loading)
    return
  cleanConfirm.value.loading = true
  try {
    const data = await interactionStore.cleanOwnFarmItems(props.accountId, itemId)
    const cleaned = Number(data?.cleanedCount) || 0
    const message = String(data?.message || '')
    if (cleaned > 0)
      toastStore.success(message || `已清理 ${cleaned} 种互动道具`)
    else
      toastStore.warning(message || '自己农场当前没有已放置的互动道具')
    resultMessage.value = message
    results.value = []
    emit('used')
  }
  catch (error: any) {
    toastStore.error(String(error?.response?.data?.error || error?.message || '清理互动道具失败'))
  }
  finally {
    cleanConfirm.value.loading = false
    cleanConfirm.value.show = false
  }
}

async function refresh() {
  if (!props.accountId)
    return
  if (isFriendMode.value)
    await interactionStore.fetchFriendItems(props.accountId)
  else
    await interactionStore.fetchSelfItems(props.accountId)
}

watch(expanded, (value) => {
  if (value && items.value.length === 0 && !loading.value)
    refresh()
})

watch(() => props.accountId, (value) => {
  selectedItemId.value = ''
  selectedLandIds.value.clear()
  results.value = []
  if (value && expanded.value)
    refresh()
})

watch(() => props.gid, () => {
  selectedItemId.value = ''
  selectedLandIds.value.clear()
  results.value = []
})

if (props.defaultExpanded)
  refresh()
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white dark:border-gray-700 dark:bg-gray-800">
    <button
      class="w-full flex items-center justify-between gap-3 px-4 py-3 text-left"
      @click="expanded = !expanded"
    >
      <span class="flex items-center gap-2 text-sm text-gray-700 font-medium dark:text-gray-200">
        <span class="i-carbon-magic-wand text-base text-amber-500" />
        互动道具
        <span v-if="items.length" class="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
          {{ items.length }}
        </span>
      </span>
      <span class="flex items-center gap-2 text-xs text-gray-400">
        <span v-if="loading" class="i-svg-spinners-90-ring-with-bg" />
        <span class="i-carbon-chevron-down transition" :class="expanded ? 'rotate-180' : ''" />
      </span>
    </button>

    <div v-if="expanded" class="border-t border-gray-100 p-4 dark:border-gray-700">
      <div v-if="loading" class="flex justify-center py-6">
        <span class="i-svg-spinners-90-ring-with-bg text-2xl text-blue-500" />
      </div>

      <div v-else-if="loadError" class="flex flex-col items-center gap-2 py-4 text-center text-sm text-red-500">
        <span>{{ loadError }}</span>
        <BaseButton variant="secondary" size="sm" @click="refresh">
          重试
        </BaseButton>
      </div>

      <div v-else-if="items.length === 0" class="py-4 text-center text-sm text-gray-500 dark:text-gray-400">
        {{ isFriendMode ? '背包中暂无可用于好友农场的互动道具' : '背包中暂无可对自己农场使用的互动道具' }}
      </div>

      <template v-else>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="item in items"
            :key="item.itemId"
            class="flex items-center gap-2 border rounded-lg px-2.5 py-2 text-left transition"
            :class="selectedItemId === item.itemId
              ? 'border-amber-500 bg-amber-50 dark:border-amber-500 dark:bg-amber-900/20'
              : 'border-gray-200 bg-white dark:border-gray-600 dark:bg-gray-700/40 hover:border-amber-300 dark:hover:border-amber-600'"
            @click="selectItem(item)"
          >
            <img v-if="item.image" :src="item.image" :alt="item.name" class="h-8 w-8 object-contain" loading="lazy">
            <span v-else class="h-8 w-8 flex items-center justify-center rounded bg-gray-100 text-xs text-gray-400 dark:bg-gray-600">
              {{ item.name.slice(0, 1) }}
            </span>
            <span class="min-w-0">
              <span class="block max-w-36 truncate text-sm text-gray-700 dark:text-gray-200">{{ item.name }}</span>
              <span class="block text-xs text-gray-400">
                ×{{ item.count }}
                <span v-if="item.targetKind === 'farm'"> · 整场</span>
                <span v-else> · 选地块</span>
              </span>
            </span>
          </button>
        </div>

        <div v-if="selectedItem" class="mt-3 border-t border-gray-100 pt-3 space-y-3 dark:border-gray-700">
          <p v-if="selectedItem.description" class="text-xs text-gray-500 dark:text-gray-400">
            {{ selectedItem.description }}
          </p>

          <template v-if="selectedItem.targetKind === 'land'">
            <div class="flex flex-wrap items-center gap-2">
              <BaseButton variant="secondary" size="sm" @click="selectAllLands">
                全选地貌
              </BaseButton>
              <BaseButton variant="ghost" size="sm" @click="clearLands">
                清空
              </BaseButton>
              <span class="text-xs text-gray-400">已选 {{ selectedCount }} / 库存 {{ maxCount }}</span>
            </div>

            <div v-if="landOptions.length === 0" class="text-xs text-gray-400">
              暂无可选地块，请先展开该农场的地块数据。
            </div>
            <div v-else class="flex flex-wrap gap-1.5">
              <button
                v-for="land in landOptions"
                :key="land.id"
                class="border rounded px-2 py-1 text-xs transition"
                :class="selectedLandIds.has(land.id)
                  ? 'border-amber-500 bg-amber-500 text-white'
                  : 'border-gray-200 bg-white text-gray-600 dark:border-gray-600 dark:bg-gray-700/40 dark:text-gray-300 hover:border-amber-400'"
                :title="land.label"
                @click="toggleLand(land.id)"
              >
                #{{ land.id }}
              </button>
            </div>
          </template>

          <template v-else>
            <!-- 农场级道具：服务端对「同种道具同时在场上限」有约束，撞上限必须由农场主先点燃/清理。 -->
            <div v-if="!isFriendMode && placedFarmItems.length > 0" class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs dark:border-amber-700/50 dark:bg-amber-900/20">
              <div class="flex items-center justify-between gap-2">
                <span class="text-amber-700 dark:text-amber-300">
                  农场已有 {{ placedFarmItems.length }} 个互动道具，同种道具同时在场上限 1 个
                </span>
                <BaseButton variant="ghost" size="sm" :loading="cleanConfirm.loading" @click="cleanConfirm.show = true">
                  去清理
                </BaseButton>
              </div>
              <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-gray-500 dark:text-gray-400">
                <span v-for="(event, index) in placedFarmItems" :key="`${event.itemId}-${index}`">
                  {{ event.itemName || `道具${event.itemId}` }}
                  <span v-if="toMillis(event.expiresAt)"> · {{ formatDateTime(toMillis(event.expiresAt)) }} 消失</span>
                </span>
              </div>
            </div>

            <label v-if="!isFriendMode && placedFarmItems.length > 0" class="flex cursor-pointer items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <input v-model="cleanExisting" type="checkbox" class="h-3.5 w-3.5 accent-amber-500">
              放置前先清掉同类道具（点燃烟花还会回经验）
            </label>
          </template>

          <div class="flex flex-wrap items-center gap-2">
            <BaseButton
              variant="primary"
              :loading="interactionStore.submitting"
              :disabled="selectedItem.targetKind === 'land' && selectedCount === 0"
              @click="openConfirm"
            >
              {{ interactionStore.submitting ? '提交中…' : selectedItem.targetKind === 'farm' ? (isFriendMode ? '使用到该农场' : '放置到我的农场') : `使用到 ${selectedCount} 块地` }}
            </BaseButton>
            <BaseButton variant="secondary" @click="refresh">
              刷新库存
            </BaseButton>
          </div>
        </div>

        <div v-if="results.length > 0" class="mt-3 border-t border-gray-100 pt-3 space-y-1 dark:border-gray-700">
          <p v-if="resultMessage" class="text-xs text-gray-500 dark:text-gray-400">
            {{ resultMessage }}
          </p>
          <p
            v-for="(result, index) in results"
            :key="`${result.landId}-${index}`"
            class="text-xs"
            :class="result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'"
          >
            {{ result.landId ? `#${result.landId} ` : '' }}{{ result.message }}
          </p>
        </div>
      </template>

      <!-- 已放置的农场级道具：常驻入口，农场刚刷新或刚清完时也能点，不依赖库存里是否有同类道具。
           服务端同种道具同时在场上限为 1，撞上限（1033011）不能继续放，必须先清理。 -->
      <div v-if="!isFriendMode" class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-gray-700">
        <span class="text-xs text-gray-500 dark:text-gray-400">
          <template v-if="placedFarmItems.length > 0">
            农场里已放置 {{ placedFarmItems.length }} 个互动道具
          </template>
          <template v-else>
            农场里暂无已放置的互动道具
          </template>
        </span>
        <BaseButton variant="secondary" size="sm" :loading="cleanConfirm.loading" @click="cleanConfirm.show = true">
          {{ placedFarmItems.length > 0 ? `清理互动道具（${placedFarmItems.length}）` : '检查并清理' }}
        </BaseButton>
      </div>
    </div>

    <ConfirmModal
      :show="confirm.show"
      title="确认使用互动道具"
      :message="confirm.mode === 'farm'
        ? `确定对${isFriendMode ? '该好友的农场' : '自己的农场'}使用 1 个${confirm.itemName}？`
        : `确定对选中的 ${confirm.count} 块地依次使用${confirm.itemName}？\n每块地消耗 1 个，失败地块会被跳过。`"
      type="primary"
      :loading="interactionStore.submitting"
      confirm-text="确认使用"
      @confirm="execute"
      @close="confirm.show = false"
      @cancel="confirm.show = false"
    />

    <ConfirmModal
      :show="cleanConfirm.show"
      title="清理农场互动道具"
      :message="placedFarmItems.length > 0
        ? `确认点燃/清理农场里已放置的 ${placedFarmItems.length} 个互动道具？\n清理后同种道具可以再次放置，点燃烟花还会获得经验。`
        : '农场里暂未检测到已放置的互动道具。\n仍可执行一次检查，服务端会返回最新状态。'"
      type="primary"
      :loading="cleanConfirm.loading"
      confirm-text="清理"
      @confirm="cleanPlaced(0)"
      @close="cleanConfirm.show = false"
      @cancel="cleanConfirm.show = false"
    />
  </div>
</template>
