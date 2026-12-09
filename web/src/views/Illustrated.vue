<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import CollectionsPanel from '@/components/illustrated/CollectionsPanel.vue'
import IllustratedItemCard from '@/components/illustrated/IllustratedItemCard.vue'
import RanchIllustratedPanel from '@/components/ranch/RanchIllustratedPanel.vue'
import RanchSceneHost from '@/components/ranch/RanchSceneHost.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useCollectionsStore } from '@/stores/collections'
import { CROP_ILLUSTRATED_TYPE, MUTANT_ILLUSTRATED_TYPE, useIllustratedStore } from '@/stores/illustrated'
import { useSceneStore } from '@/stores/scene'
import { useToastStore } from '@/stores/toast'
import { collectionsProgress } from '@/utils/collections'

const accountStore = useAccountStore()
const illustratedStore = useIllustratedStore()
const collectionsStore = useCollectionsStore()
const sceneStore = useSceneStore()
const toast = useToastStore()

const { currentAccountId } = storeToRefs(accountStore)
const { scene } = storeToRefs(sceneStore)
const { loaded, loading, claiming, error, refreshRequired } = storeToRefs(illustratedStore)
const { snapshot: collectionsSnapshot, acting: collectionsActing } = storeToRefs(collectionsStore)

/** 藏品册走 /api/collections，与 /api/illustrated 是两套后端快照，用独立的页签值区分。 */
const COLLECTIONS_TAB = 'collections'

/**
 * 牧场图鉴挂在 game_scene_id=2 的牧场快照上，和农场图鉴不是同一份数据，
 * 因此这一页跟随顶部栏的全局场景切换，而不是在牧场入口再复制一个图鉴页。
 */

/** 筛选值跨两本书共用，切换页签时回到「全部」，避免带着对家页签的档位进来。 */
const activeFilter = ref<string>('all')
/** 后端一次请求同时返回两本图鉴，这里的切换只是本地展示维度 */
const illustratedType = ref<number | typeof COLLECTIONS_TAB>(CROP_ILLUSTRATED_TYPE)

const isCollections = computed(() => illustratedType.value === COLLECTIONS_TAB)
const activeBook = computed(() => (typeof illustratedType.value === 'number' ? illustratedStore.bookByType[illustratedType.value] : null))
const items = computed(() => activeBook.value?.items || [])
const claimableLevels = computed(() => (activeBook.value?.levels || []).filter(level => level.canClaim))

const filteredItems = computed(() => {
  if (activeFilter.value === 'unlocked')
    return items.value.filter(item => item.unlocked)
  if (activeFilter.value === 'locked')
    return items.value.filter(item => !item.unlocked)
  return items.value
})

/**
 * 两本书共用同一套头部骨架：4 个统计胶囊 + 一行筛选 + 固定顺序的操作按钮。
 * 页签切换时只有文字和档位数量变化，元素不会跨行跳动，也不改动首屏高度。
 */
const collectionFilterTabs: Array<{ value: string, label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'activatable', label: '可激活' },
  { value: 'upgradeable', label: '可升星' },
  { value: 'activated', label: '已激活' },
  { value: 'locked', label: '未解锁' },
]

const illustratedFilterTabs: Array<{ value: string, label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unlocked', label: '已解锁' },
  { value: 'locked', label: '未解锁' },
]

const filterTabs = computed(() => (isCollections.value ? collectionFilterTabs : illustratedFilterTabs))

const displayedCollectionName = computed(() => {
  const id = collectionsSnapshot.value?.display?.itemId
  if (!id)
    return ''
  const all = (collectionsSnapshot.value?.series || []).flatMap(series => series.items)
  return all.find(item => String(item.id) === id)?.name || `藏品 ${id}`
})

const statPills = computed<Array<{ text: string, tone: 'blue' | 'emerald' | 'amber' | 'gray' }>>(() => {
  if (isCollections.value) {
    return [
      { text: collectionsProgress(collectionsSnapshot.value)?.text || '收藏分未读取', tone: 'blue' },
      { text: `已激活 ${collectionsSnapshot.value?.activatedCount ?? 0}/${collectionsSnapshot.value?.totalCount ?? 0}`, tone: 'emerald' },
      { text: `可升星 ${collectionsStore.upgradableCount}`, tone: 'amber' },
      { text: `展台：${displayedCollectionName.value || '未设置'}`, tone: 'gray' },
    ]
  }
  return [
    { text: `${unlockedCount.value}/${items.value.length} 已解锁`, tone: 'emerald' as const },
    { text: `${lockedCount.value}/${items.value.length} 未解锁`, tone: 'gray' as const },
    { text: `Lv.${activeBook.value?.level ?? 0}`, tone: 'amber' as const },
    { text: `可领取 ${claimableLevels.value.length} 个等级`, tone: 'blue' as const },
  ]
})

const PILL_TONE_CLASS: Record<string, string> = {
  blue: 'bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-300',
  emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300',
  amber: 'bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  gray: 'bg-gray-50 text-gray-600 dark:bg-gray-900/40 dark:text-gray-300',
}

/** 页签切换后筛选档位含义不同，统一回到「全部」。 */
watch(illustratedType, () => {
  activeFilter.value = 'all'
})

/** 未读标记来自服务端下发，只有 marked 才上报，避免把已读项重复提交。 */
const freshItems = computed(() => items.value.filter(item => item.isNew && item.fruitId > 0))
const clearing = ref(false)

const unlockedCount = computed(() => items.value.filter(item => item.unlocked).length)
const lockedCount = computed(() => Math.max(0, items.value.length - unlockedCount.value))

const typeTabs: Array<{ value: number | typeof COLLECTIONS_TAB, label: string }> = [
  { value: CROP_ILLUSTRATED_TYPE, label: '作物图鉴' },
  { value: MUTANT_ILLUSTRATED_TYPE, label: '变异图鉴' },
  { value: COLLECTIONS_TAB, label: '蓝晶藏品' },
]

function segmentedButtonClasses(active: boolean) {
  return active
    ? 'text-white shadow-sm'
    : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700'
}

function getUnlockHint(item: any) {
  if (item.unlocked)
    return item.reward ? `收录奖励 ${item.reward.name} x${item.reward.count}` : '已获得收录奖励'
  if (illustratedType.value === CROP_ILLUSTRATED_TYPE && item.shopSeed && !item.shopSeed.locked && !item.shopSeed.soldOut)
    return '可在商城种子商店购买该种子'
  return '未达到收录条件'
}

function getProgressHint(item: any) {
  if (item.isNew)
    return '本次新增收录'
  return item.unlocked ? '已收录' : '尚未收录'
}

function getItemStatusLabel(item: any) {
  return item.unlocked ? '已收录' : '未收录'
}

async function refresh() {
  // 牧场场景只读牧场快照，这份农场图鉴数据没有消费方，切回农场时再拉取。
  if (!currentAccountId.value || scene.value === 'ranch')
    return
  await illustratedStore.fetchSnapshot(currentAccountId.value)
}

/** 刷新按钮跟着当前页签走，两个快照各刷各的。 */
async function refreshActive() {
  if (!currentAccountId.value)
    return
  if (isCollections.value) {
    await collectionsStore.fetchSnapshot(currentAccountId.value)
    return
  }
  await refresh()
}

async function claimCollectionMilestones() {
  if (!currentAccountId.value || collectionsActing.value)
    return
  const result = await collectionsStore.operate(currentAccountId.value, 'claim')
  if (!result.ok) {
    toast.error(result.error || '领取收藏分数奖励失败')
    return
  }
  if (result.status === 'skipped') {
    toast.info(result.message || '当前没有可达成的分数档位')
    return
  }
  toast.success(result.message || '收藏分数奖励已领取')
}

async function claimLevelRewards() {
  if (!currentAccountId.value || !activeBook.value?.claimable || typeof illustratedType.value !== 'number')
    return
  const result = await illustratedStore.claimRewards(currentAccountId.value, illustratedType.value)
  if (result.ok) {
    const rewards = result.data?.rewards || []
    const claimed = result.data?.claimedLevels?.length || 0
    toast.success(`已领取 ${claimed} 个图鉴等级奖励${rewards.length ? `：${rewards.map((r: any) => `${r.name} x${r.count}`).join('、')}` : ''}`)
    if (result.data?.refreshRequired)
      await refresh()
  }
  else {
    toast.error(result.error || '领取图鉴奖励失败')
  }
}

async function clearAllNew() {
  const accountId = currentAccountId.value
  // 只提交当前图鉴里确实带未读标记的条目，已读的不再重复上报。
  const fruitIds = freshItems.value.map(item => item.fruitId)
  if (clearing.value || loading.value || !accountId || scene.value === 'ranch')
    return
  if (!fruitIds.length) {
    toast.warning('当前图鉴没有未读条目')
    return
  }
  clearing.value = true
  try {
    const result = await illustratedStore.clearNew(accountId, fruitIds)
    if (!result.ok) {
      toast.error(result.error || '图鉴已读清除失败')
      return
    }
    const cleared: number[] = result.data?.cleared || []
    if (cleared.length)
      toast.success(`已读 ${cleared.length} 条新增图鉴`)
    else
      toast.warning('没有可清除的未读图鉴')
  }
  finally {
    clearing.value = false
  }
}

watch(currentAccountId, () => {
  illustratedStore.clearIllustratedData()
  refresh()
})

watch(scene, () => {
  refresh()
})

onMounted(() => {
  refresh()
})
</script>

<template>
  <section class="space-y-4">
    <div v-if="scene === 'farm'" class="rounded-lg bg-white p-4 shadow-sm dark:bg-gray-800">
      <div class="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div class="min-w-0 flex flex-wrap items-center gap-3">
          <div class="flex shrink-0 items-center gap-2">
            <div class="i-carbon-book text-2xl text-emerald-500" />
            <h1 class="text-xl font-bold">
              图鉴
            </h1>
          </div>
          <!-- 两本书共用一套胶囊：DOM 结构与数量不变，切换页签只换文字，不会把右半区挤到下一行 -->
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span
              v-for="(pill, index) in statPills"
              :key="index"
              class="h-8 flex items-center rounded-lg px-3 text-xs"
              :class="PILL_TONE_CLASS[pill.tone]"
            >
              {{ pill.text }}
            </span>
          </div>
        </div>

        <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <div class="inline-flex max-w-full flex-wrap gap-0.5 border border-gray-200 rounded-lg bg-white p-0.5 dark:border-gray-700 dark:bg-gray-800">
            <button
              v-for="item in typeTabs"
              :key="item.value"
              class="shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium transition"
              :class="segmentedButtonClasses(illustratedType === item.value)"
              :style="illustratedType === item.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
              @click="illustratedType = item.value"
            >
              {{ item.label }}
            </button>
          </div>
          <!-- 筛选段控件位置固定，只替换档位；刷新按钮恒在最右 -->
          <div class="inline-flex max-w-full flex-wrap gap-0.5 border border-gray-200 rounded-lg bg-white p-0.5 dark:border-gray-700 dark:bg-gray-800">
            <button
              v-for="item in filterTabs"
              :key="item.value"
              class="shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium transition"
              :class="segmentedButtonClasses(activeFilter === item.value)"
              :style="activeFilter === item.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
              @click="activeFilter = item.value"
            >
              {{ item.label }}
            </button>
          </div>
          <BaseButton
            v-if="!isCollections"
            size="sm"
            class="shrink-0 whitespace-nowrap"
            variant="primary"
            :loading="claiming"
            :disabled="!currentAccountId || !activeBook?.claimable"
            @click="claimLevelRewards"
          >
            领取等级奖励
          </BaseButton>
          <BaseButton
            v-else
            size="sm"
            class="shrink-0 whitespace-nowrap"
            variant="primary"
            :loading="collectionsActing"
            :disabled="!currentAccountId || collectionsStore.claimableMilestones.length === 0"
            @click="claimCollectionMilestones"
          >
            领取分数奖励（{{ collectionsStore.claimableMilestones.length }}）
          </BaseButton>
          <BaseButton
            v-if="!isCollections"
            size="sm"
            class="shrink-0 whitespace-nowrap"
            variant="secondary"
            :loading="clearing"
            :disabled="!currentAccountId || loading || !freshItems.length"
            @click="clearAllNew"
          >
            全部已读{{ freshItems.length ? ` ${freshItems.length}` : '' }}
          </BaseButton>
          <BaseButton
            size="sm"
            class="shrink-0 whitespace-nowrap"
            variant="primary"
            :loading="isCollections ? collectionsStore.loading : loading"
            @click="refreshActive"
          >
            刷新
          </BaseButton>
        </div>
      </div>

      <CollectionsPanel v-if="isCollections" :filter="activeFilter" />

      <div v-else-if="!currentAccountId" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
        请先选择账号，再查看图鉴。
      </div>

      <div v-else-if="loading && !loaded" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
        正在加载图鉴数据...
      </div>

      <div v-else-if="error && !loaded" class="rounded-lg bg-red-50 p-8 text-center text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
        {{ error }}
      </div>

      <div v-else-if="!loaded" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
        暂无图鉴数据，请点击刷新重新读取。
      </div>

      <div v-else class="space-y-4">
        <div v-if="error" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
          {{ error }}
        </div>
        <div v-if="refreshRequired" class="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
          奖励已领取，但后端未能返回最新图鉴快照，请点击刷新确认进度。
        </div>
        <div v-if="filteredItems.length === 0" class="border border-gray-200 rounded-lg border-dashed bg-white px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700 dark:bg-gray-900/30 dark:text-gray-400">
          暂无图鉴项目
        </div>

        <!-- 与藏品册同一套列宽，切换页签时卡片不会整体重排 -->
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          <IllustratedItemCard
            v-for="item in filteredItems"
            :key="item.seedId"
            :item="item"
            :status-label="getItemStatusLabel(item)"
            :progress-hint="getProgressHint(item)"
            :unlock-hint="getUnlockHint(item)"
          />
        </div>
      </div>
    </div>

    <RanchSceneHost v-else view="illustrated" title="牧场图鉴" icon="i-carbon-book">
      <template #default="{ state, onRequest }">
        <RanchIllustratedPanel :state="state" @request="onRequest" />
      </template>
    </RanchSceneHost>
  </section>
</template>
