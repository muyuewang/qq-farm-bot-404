<script setup lang="ts">
import type { IllustratedGroupMode } from '@/utils/illustrated'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import CollectionsPanel from '@/components/illustrated/CollectionsPanel.vue'
import IllustratedItemCard from '@/components/illustrated/IllustratedItemCard.vue'
import RanchIllustratedPanel from '@/components/ranch/RanchIllustratedPanel.vue'
import RanchSceneHost from '@/components/ranch/RanchSceneHost.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import { useAccountStore } from '@/stores/account'
import { useCollectionsStore } from '@/stores/collections'
import { CROP_ILLUSTRATED_TYPE, MUTANT_ILLUSTRATED_TYPE, useIllustratedStore } from '@/stores/illustrated'
import { useSceneStore } from '@/stores/scene'
import { useToastStore } from '@/stores/toast'
import { collectionsProgress } from '@/utils/collections'
import {
  groupIllustrated,
  illustratedCompletion,
  searchIllustrated,
} from '@/utils/illustrated'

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
/** 搜索框在两本书之间共用，切页签时清空，避免带着上一本的关键词进来。 */
const searchKeyword = ref('')

const isCollections = computed(() => illustratedType.value === COLLECTIONS_TAB)
const activeBook = computed(() => (typeof illustratedType.value === 'number' ? illustratedStore.bookByType[illustratedType.value] : null))
const items = computed(() => activeBook.value?.items || [])
const claimableLevels = computed(() => (activeBook.value?.levels || []).filter(level => level.canClaim))

const filteredItems = computed(() => {
  const byStatus = activeFilter.value === 'unlocked'
    ? items.value.filter(item => item.unlocked)
    : activeFilter.value === 'locked'
      ? items.value.filter(item => !item.unlocked)
      : items.value
  return searchIllustrated(byStatus, searchKeyword.value)
})

/**
 * 分组维度。品质档来自官方 sort 高位（已与 ItemInfo.rarity 交叉校验），
 * 种植层级来自 sort 百位段，状态分组就是已收录 / 未收录两档。
 */
const groupMode = ref<IllustratedGroupMode>('rarity')
const groupModeOptions: Array<{ value: IllustratedGroupMode, label: string }> = [
  { value: 'rarity', label: '按品质' },
  { value: 'layer', label: '按层级' },
  { value: 'status', label: '按状态' },
]
const groupedItems = computed(() => groupIllustrated(filteredItems.value, groupMode.value))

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
  const completion = illustratedCompletion(items.value)
  return [
    { text: `${completion.percent}% 已收录`, tone: 'emerald' as const },
    { text: `Lv.${activeBook.value?.level ?? 0}`, tone: 'amber' as const },
    { text: `可领取 ${claimableLevels.value.length} 个等级`, tone: 'blue' as const },
  ]
})

const PILL_TONE_CLASS: Record<string, string> = {
  blue: 'bg-[color-mix(in_srgb,var(--theme-primary)_10%,transparent)] text-[var(--theme-primary)]',
  emerald: 'bg-[color-mix(in_srgb,var(--success)_10%,transparent)] text-[var(--success)]',
  amber: 'bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] text-[var(--warning)]',
  gray: 'bg-[var(--surface-2)] text-[var(--text-2)]',
}

/** 页签切换后筛选档位含义不同，统一回到「全部」。 */
watch(illustratedType, () => {
  activeFilter.value = 'all'
  searchKeyword.value = ''
})

/** 未读标记来自服务端下发，只有 marked 才上报，避免把已读项重复提交。 */
const freshItems = computed(() => items.value.filter(item => item.isNew && item.fruitId > 0))
const clearing = ref(false)

const typeTabs: Array<{ value: number | typeof COLLECTIONS_TAB, label: string }> = [
  { value: CROP_ILLUSTRATED_TYPE, label: '作物图鉴' },
  { value: MUTANT_ILLUSTRATED_TYPE, label: '变异图鉴' },
  { value: COLLECTIONS_TAB, label: '蓝晶藏品' },
]

function getUnlockHint(item: any) {
  if (item.unlocked)
    return item.reward ? '已获得收录奖励' : '已收录'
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
    <div v-if="scene === 'farm'" class="space-y-4">
      <div class="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
        <div class="min-w-0 flex flex-col gap-2.5">
          <SegmentedTabs v-model="illustratedType" :options="typeTabs" aria-label="图鉴类型" />
          <!-- 统计胶囊跟着当前图鉴换文字，位置固定，不挤动右侧筛选 -->
          <div class="flex flex-wrap items-center gap-2">
            <span
              v-for="(pill, index) in statPills"
              :key="index"
              class="h-7 flex items-center rounded-lg px-2.5 text-xs"
              :class="PILL_TONE_CLASS[pill.tone]"
            >
              {{ pill.text }}
            </span>
          </div>
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <!-- 搜索与分组只对图鉴两本有效，蓝晶藏品册按系列分组，不需要这两个控件 -->
          <BaseInput
            v-if="!isCollections"
            v-model="searchKeyword"
            type="search"
            class="w-44"
            placeholder="搜索名称 / 编号"
            aria-label="搜索图鉴条目"
          />
          <SegmentedTabs v-if="!isCollections" v-model="groupMode" :options="groupModeOptions" aria-label="分组方式" />
          <SegmentedTabs v-model="activeFilter" :options="filterTabs" aria-label="筛选" />
          <div class="flex shrink-0 items-center gap-2">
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
              variant="secondary"
              :loading="isCollections ? collectionsStore.loading : loading"
              @click="refreshActive"
            >
              刷新
            </BaseButton>
          </div>
        </div>
      </div>

      <CollectionsPanel v-if="isCollections" :filter="activeFilter" />

      <div v-else-if="!currentAccountId" class="ui-subtle-panel p-8 text-center text-sm text-[var(--text-3)]">
        请先选择账号，再查看图鉴。
      </div>

      <div v-else-if="loading && !loaded" class="ui-subtle-panel p-8 text-center text-sm text-[var(--text-3)]">
        正在加载图鉴数据...
      </div>

      <div v-else-if="error && !loaded" class="rounded-xl bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] p-8 text-center text-sm text-[var(--danger)]">
        {{ error }}
      </div>

      <div v-else-if="!loaded" class="ui-subtle-panel p-8 text-center text-sm text-[var(--text-3)]">
        暂无图鉴数据，请点击刷新重新读取。
      </div>

      <div v-else class="space-y-4">
        <div v-if="error" class="rounded-xl bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] px-4 py-3 text-sm text-[var(--danger)]">
          {{ error }}
        </div>
        <div v-if="refreshRequired" class="rounded-xl bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-4 py-3 text-sm text-[var(--warning)]">
          奖励已领取，但后端未能返回最新图鉴快照，请点击刷新确认进度。
        </div>
        <div v-if="filteredItems.length === 0" class="border border-[var(--surface-border)] rounded-xl border-dashed bg-[var(--surface-1)] px-6 py-10 text-center text-sm text-[var(--text-3)]">
          {{ searchKeyword ? `没有匹配「${searchKeyword}」的图鉴条目` : '暂无图鉴项目' }}
        </div>

        <!--
          按品质 / 层级 / 状态分组渲染，组头带计数。
          组内沿用与藏品册一致的列宽，切换页签或分组时卡片不会整体重排。
        -->
        <section v-for="group in groupedItems" :key="group.key" class="space-y-2">
          <header class="flex items-center gap-2">
            <span v-if="group.color" class="h-2 w-2 shrink-0 rounded-full" :style="{ background: group.color }" />
            <h3 class="text-sm text-[var(--text-1)] font-semibold">
              {{ group.title }}
            </h3>
            <span class="tabular text-xs text-[var(--text-3)]">
              {{ group.unlocked }}/{{ group.total }} 已收录
            </span>
          </header>
          <div class="grid grid-cols-2 gap-3 2xl:grid-cols-6 lg:grid-cols-4 sm:grid-cols-3 xl:grid-cols-5">
            <IllustratedItemCard
              v-for="item in group.items"
              :key="item.seedId"
              :item="item"
              :status-label="getItemStatusLabel(item)"
              :progress-hint="getProgressHint(item)"
              :unlock-hint="getUnlockHint(item)"
            />
          </div>
        </section>
      </div>
    </div>

    <RanchSceneHost v-else view="illustrated" title="牧场图鉴" icon="i-carbon-book">
      <template #default="{ state, onRequest }">
        <RanchIllustratedPanel :state="state" @request="onRequest" />
      </template>
    </RanchSceneHost>
  </section>
</template>
