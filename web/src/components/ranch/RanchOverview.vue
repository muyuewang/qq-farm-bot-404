<script setup lang="ts">
import type { RanchFacility } from '@/utils/ranch'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import RanchCareerPanel from '@/components/ranch/RanchCareerPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useSceneLogs } from '@/composables/useSceneLogs'
import { useAccountStore } from '@/stores/account'
import { useRanchStore } from '@/stores/ranch'
import { formatQuantity, formatSeconds, RANCH_BUCKET_IDS } from '@/utils/ranch'
import { formatRuntimeLogClock, runtimeLogRowClass } from '@/utils/runtime-log'

/**
 * 牧场总览。
 *
 * 牧场在协议上是独立的 game_scene_id=2：等级、经验、货币、罐头桶和栏舍全部来自
 * GET /api/ranch 的基础快照，与农场 Dashboard 依赖的 status 字段没有交集，
 * 因此这里不复用农场那套卡片。
 *
 * 也不套 RanchSceneHost：那个壳自带标题栏和一条合并的资源条，而总览页本身就要把
 * 货币和库存拆成两张卡，套上去同一批数值会重复出现。但场景约定照旧——每次读快照
 * 都要临时切场景，所以不做定时轮询，只在挂载、页面重新可见和切账号时拉取。
 */
const accountStore = useAccountStore()
const ranchStore = useRanchStore()

const { currentAccountId, currentAccount } = storeToRefs(accountStore)
const { state, loading, loaded, error } = storeToRefs(ranchStore)

/** 后端 snapshot 的 currencies 固定为 [1007 金券, 1002 点券, 1005 金豆豆, 1008 松果, 7002 便便]。 */
const ASSET_ITEM_IDS = [1007, 1002, 1005, 1008]
const GRASS_ITEM_ID = 7001
const MANURE_ITEM_ID = 7002
const LOG_LIMIT = 30

const unlocked = computed(() => state.value?.unlocked === true)
const resources = computed(() => state.value?.resources || [])
const facilities = computed(() => state.value?.facilities || [])
const ranches = computed(() => facilities.value.filter((facility: RanchFacility) => facility.isRanch))
const grassMachines = computed(() => facilities.value.filter((facility: RanchFacility) => facility.isGrassMachine))
const pendingOperations = computed(() => state.value?.pending || [])

const displayName = computed(() => {
  const account = currentAccount.value
  return account?.nick || account?.name || '未命名牧场'
})

const avatarUrl = computed(() => String(currentAccount.value?.avatarUrl || currentAccount.value?.avatar || ''))

/** 等级经验：neededExp 为 null 表示配置表里没有下一级，此时不能拿 0 当分母显示 0%。 */
const expInfo = computed(() => {
  const snapshot = state.value
  if (!snapshot)
    return { percent: 0, current: '—', needed: '—', remain: '', capped: false }
  if (snapshot.neededExp === null)
    return { percent: 100, current: formatQuantity(snapshot.currentExp), needed: '—', remain: '已达当前最高等级', capped: true }
  return {
    percent: snapshot.progressPercent,
    current: formatQuantity(snapshot.currentExp),
    needed: formatQuantity(snapshot.neededExp),
    remain: `距 Lv.${snapshot.level + 1} 还需 ${formatQuantity(expRemain(snapshot.currentExp, snapshot.neededExp))} 经验`,
    capped: false,
  }
})

/** 经验是十进制字符串，直接相减，避免超过 2^53 后失真。 */
function expRemain(current: string, needed: string) {
  try {
    const remain = BigInt(needed) - BigInt(current)
    return remain > 0n ? remain.toString() : '0'
  }
  catch {
    return '0'
  }
}

const assets = computed(() =>
  resources.value.filter(resource => ASSET_ITEM_IDS.includes(resource.itemId)),
)

function findResource(itemId: number) {
  return resources.value.find(resource => resource.itemId === itemId) || null
}

const grassResource = computed(() => findResource(GRASS_ITEM_ID))
const manureResource = computed(() => findResource(MANURE_ITEM_ID))
const normalBucket = computed(() => findResource(RANCH_BUCKET_IDS.normal))
const organicBucket = computed(() => findResource(RANCH_BUCKET_IDS.organic))

/** 栏舍动物总数：只有 isRanch 设施带 ranch 段，牧草机不计入。 */
const animalTotals = computed(() => {
  return ranches.value.reduce((totals, facility) => {
    totals.count += facility.ranch?.count || 0
    totals.capacity += facility.ranch?.capacity || 0
    return totals
  }, { count: 0, capacity: 0 })
})

const animalOccupancyPercent = computed(() => {
  const { count, capacity } = animalTotals.value
  if (!capacity)
    return 0
  return Math.min(100, Math.max(0, Math.round(count / capacity * 100)))
})

/**
 * 待处理统计只累加后端已给出的布尔判据：
 * harvestReady / needProduce / hazardCount 来自设施摘要；
 * 可喂养按动物动作位的 enabled 统计，它已经把「罐头桶是否为空」算进去了，
 * 因此不会出现「显示可喂养但点了必然失败」的情况。
 */
const todo = computed(() => {
  let harvest = 0
  let produce = 0
  let feed = 0
  let hazard = 0
  for (const facility of ranches.value) {
    harvest += facility.summary.harvestReady
    produce += facility.summary.needProduce
    hazard += facility.summary.hazardCount
    for (const animal of facility.ranch?.animals || []) {
      if (animal.actions.some(action => action.action === 'feed' && action.enabled))
        feed += 1
    }
  }
  return { harvest, produce, feed, hazard }
})

const hasTodo = computed(() => todo.value.harvest + todo.value.produce + todo.value.feed + todo.value.hazard > 0)

// 历史从服务端按场景留存的日志里取（共享缓冲里的牧场日志会被农场日志挤掉，重启也会丢）。
const { entries: ranchLogs, loading: logsLoading, refresh: loadLogs, bindContainer: bindLogContainer, onScroll: onLogScroll } = useSceneLogs('ranch', LOG_LIMIT)

function refresh() {
  if (!currentAccountId.value || loading.value)
    return
  // overview 视图在基础快照之外多带一份牧场生涯统计；animals / facilities 两段本来就在
  // 基础快照里，所以总览要的字段一个不少，不必再多读一次设施分区。
  void ranchStore.fetchView(currentAccountId.value, 'overview')
}

function refreshAll() {
  refresh()
  void loadLogs()
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible')
    refreshAll()
}

function assetIcon(resource: { itemId: number }) {
  const icons: Record<number, string> = {
    1002: 'i-carbon-ticket',
    1005: 'i-carbon-currency-yen',
    1007: 'i-carbon-ticket',
    1008: 'i-carbon-tree',
  }
  return icons[resource.itemId] || 'i-carbon-circle-dash'
}

function facilityFillPercent(facility: RanchFacility) {
  const capacity = facility.ranch?.capacity || 0
  const count = facility.ranch?.count || 0
  if (!capacity)
    return 0
  return Math.min(100, Math.max(0, count / capacity * 100))
}

function grassFillPercent(facility: RanchFacility) {
  const capacity = Number(facility.capacity) || 0
  const count = Number(facility.feed?.count ?? 0) || 0
  if (!capacity)
    return 0
  return Math.min(100, Math.max(0, count / capacity * 100))
}

// 切账号后旧快照属于上一个牧场，先清空再重读，避免把 A 的等级和库存留在 B 的页面上。
watch(currentAccountId, (newId, oldId) => {
  if (oldId === undefined || newId === oldId)
    return
  ranchStore.clearRanchData()
  refreshAll()
})

onMounted(() => {
  refreshAll()
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<style scoped src="@/styles/overview.css"></style>

<template>
  <div class="flex flex-auto flex-col gap-3">
    <div v-if="!currentAccountId" class="ui-card ov-empty min-h-40 rounded-xl p-6">
      <span class="ov-empty__icon i-carbon-user-avatar" />
      <div class="ov-empty__title">请先选择账号</div>
      <div class="ov-empty__desc">选择账号后会读取牧场快照，显示等级、资产、库存和栏舍状态。</div>
    </div>

    <div v-else-if="loading && !loaded" class="ui-card ov-empty min-h-40 rounded-xl p-6">
      <span class="ov-empty__icon i-carbon-renew animate-spin" />
      <div class="ov-empty__title">正在进入牧场场景读取总览…</div>
    </div>

    <div v-else-if="error && !loaded" class="ui-card ov-empty min-h-40 rounded-xl p-6">
      <span class="ov-empty__icon i-carbon-warning-alt text-[var(--danger)]" />
      <div class="text-sm text-[var(--danger)] font-medium">
        {{ error }}
      </div>
      <BaseButton variant="secondary" size="sm" @click="refreshAll">
        重新读取
      </BaseButton>
    </div>

    <div v-else-if="loaded && !unlocked" class="ui-card ov-empty min-h-40 rounded-xl p-6">
      <span class="ov-empty__icon i-carbon-locked text-[var(--warning)]" />
      <div class="text-sm text-[var(--warning)] font-medium">
        {{ state?.reason || '牧场尚未解锁，请先在游戏中完成开启条件。' }}
      </div>
    </div>

    <!-- 把 state 为空也归到这一支：模板后段按非空快照渲染，缺了判空会到处 `?` 反而更易漏。 -->
    <div v-else-if="!loaded || !state" class="ui-card ov-empty min-h-40 rounded-xl p-6">
      <span class="ov-empty__icon i-carbon-document-blank" />
      <div class="ov-empty__title">暂无牧场数据，点击刷新重新读取。</div>
      <BaseButton variant="secondary" size="sm" @click="refreshAll">
        读取牧场
      </BaseButton>
    </div>

    <template v-else>
      <div v-if="error" class="border border-[color-mix(in_srgb,var(--danger)_28%,transparent)] rounded-xl bg-[color-mix(in_srgb,var(--danger)_10%,var(--surface-1))] px-4 py-3 text-sm text-[var(--danger)]">
        {{ error }}
      </div>

      <div
        v-if="pendingOperations.length"
        class="border border-[color-mix(in_srgb,var(--warning)_32%,transparent)] rounded-xl bg-[color-mix(in_srgb,var(--warning)_10%,var(--surface-1))] px-4 py-3 text-xs text-[var(--warning)] leading-5"
      >
        有 {{ pendingOperations.length }} 笔操作结果待核对，后端会继续预留对应资源并拒绝同类操作。请到「个人 → 设施」确认后再解除保护。
      </div>

      <div class="overview-band">
        <div class="overview-grid">
          <!-- 账号与牧场主卡 -->
          <section class="ov-card ov-account">
            <div class="ov-account__head">
              <div class="ov-avatar is-online">
                <img v-if="avatarUrl" :src="avatarUrl" :alt="displayName">
                <span v-else class="i-carbon-user-avatar" />
                <i class="ov-avatar__dot" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="ov-account__name-row">
                  <strong class="ov-account__name" :title="displayName">{{ displayName }}</strong>
                  <span class="ov-level">牧场 Lv.{{ state?.level ?? 0 }}</span>
                </div>
                <div class="ov-presence">
                  <span class="ov-presence__state is-online">已解锁</span>
                  <span class="ov-presence__pill">
                    <span class="i-carbon-wheat" />
                    牧草机 {{ grassMachines.length }} 台
                  </span>
                  <span v-if="pendingOperations.length" class="ui-pill ui-pill--warning">
                    <span class="i-carbon-warning-alt" />
                    {{ pendingOperations.length }} 笔待核对
                  </span>
                </div>
              </div>
              <BaseButton variant="ghost" class="!h-8 !w-8 !px-0" :loading="loading" :disabled="loading" title="刷新牧场" aria-label="刷新牧场" @click="refreshAll">
                <span class="i-carbon-renew text-base" />
              </BaseButton>
            </div>

            <div class="ov-exp-stack">
              <div class="ov-exp">
                <div class="ov-exp__labels">
                  <span class="ov-exp__title">
                    <span class="i-carbon-growth text-[var(--theme-primary)]" />
                    牧场经验 · Lv.{{ state?.level ?? 0 }}
                  </span>
                  <span class="ov-exp__value">
                    {{ expInfo.current }} / {{ expInfo.needed }}
                    <b v-if="!expInfo.capped">{{ expInfo.percent }}%</b>
                    <b v-else>满级</b>
                  </span>
                </div>
                <div class="ov-exp__track">
                  <div
                    class="ov-exp__bar"
                    :style="{ width: `${expInfo.percent}%` }"
                  />
                </div>
              </div>

              <div class="ov-exp">
                <div class="ov-exp__labels">
                  <span class="ov-exp__title">
                    <span class="i-carbon-store text-[var(--success)]" />
                    栏舍在养容量
                  </span>
                  <span class="ov-exp__value">
                    {{ animalTotals.count }} / {{ animalTotals.capacity }}
                    <b>{{ animalOccupancyPercent }}%</b>
                  </span>
                </div>
                <div class="ov-exp__track">
                  <div
                    class="ov-exp__bar"
                    :style="{ width: `${animalOccupancyPercent}%`, background: 'linear-gradient(90deg, var(--success), var(--theme-secondary))' }"
                  />
                </div>
              </div>
            </div>

            <div class="ov-forecast-strip">
              <span v-if="todo.harvest > 0" class="ov-forecast-chip">
                <span class="i-carbon-crop-growth text-emerald-500" />
                可收获 {{ todo.harvest }}
              </span>
              <span v-if="todo.produce > 0" class="ov-forecast-chip">
                <span class="i-carbon-arrow-up-right text-sky-500" />
                可生产 {{ todo.produce }}
              </span>
              <span v-if="todo.feed > 0" class="ov-forecast-chip">
                <span class="i-carbon-flash text-amber-500" />
                可喂养 {{ todo.feed }}
              </span>
              <span v-if="todo.hazard > 0" class="ov-forecast-chip">
                <span class="i-carbon-clean text-rose-500" />
                待清理 {{ todo.hazard }}
              </span>
              <span v-if="!hasTodo" class="ov-forecast-chip ov-forecast-chip--muted">
                <span class="i-carbon-checkmark-outline text-[var(--success)]" />
                状态良好
              </span>
              <span v-if="state.hourglassSeconds !== null" class="ov-forecast-chip">
                <span class="i-carbon-hourglass text-violet-500" />
                沙漏 {{ formatSeconds(state.hourglassSeconds) }}
              </span>
            </div>

            <div class="ov-account__foot">
              <span :title="expInfo.remain">{{ expInfo.remain }}</span>
            </div>
          </section>

          <!-- 货币总览 -->
          <section class="ov-card ov-card--currency">
            <div class="ov-card__head">
              <h3 class="ov-card__title">
                <span class="i-carbon-wallet" aria-hidden="true" />
                货币总览
              </h3>
              <span class="ov-card__hint">牧场资产</span>
            </div>
            <div v-if="!assets.length" class="ov-empty flex-1">
              <span class="ov-empty__desc">牧场未下发货币余额</span>
            </div>
            <div v-else class="currency-list">
              <div v-for="asset in assets" :key="asset.key" class="currency-row">
                <div
                  class="currency-row__badge"
                  :class="asset.itemId === 1007 ? 'currency-row__badge--gold' : asset.itemId === 1002 ? 'currency-row__badge--coupon' : asset.itemId === 1005 ? 'currency-row__badge--bean' : 'currency-row__badge--emerald'"
                >
                  <img v-if="asset.image" :src="asset.image" :alt="asset.label" class="currency-row__icon">
                  <span v-else :class="assetIcon(asset)" />
                </div>
                <div class="currency-row__body">
                  <span class="currency-row__label">{{ asset.label }}</span>
                  <strong class="currency-row__value" :title="asset.value">{{ asset.value }}</strong>
                  <span v-if="asset.locked && asset.locked !== '0'" class="currency-row__delta is-muted">
                    锁定 {{ formatQuantity(asset.locked) }}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <!-- 牧场库存 -->
          <section class="ov-card ov-card--stats">
            <div class="ov-card__head">
              <h3 class="ov-card__title">
                <span class="i-carbon-inventory-management" aria-hidden="true" />
                牧场库存
              </h3>
              <span class="ov-card__hint">实时看板</span>
            </div>
            <div class="ov-tiles">
              <div class="ov-tile ov-tile--rich ov-tile--lime">
                <span class="ov-tile__label">
                  <span class="ov-tile__badge"><i class="i-carbon-wheat" aria-hidden="true" /></span>
                  牧草
                </span>
                <strong class="ov-tile__value" :title="grassResource?.value ?? '—'">{{ grassResource?.value ?? '—' }}</strong>
              </div>
              <div class="ov-tile ov-tile--rich ov-tile--amber">
                <span class="ov-tile__label">
                  <span class="ov-tile__badge"><i class="i-carbon-renew" aria-hidden="true" /></span>
                  便便
                </span>
                <strong class="ov-tile__value" :title="manureResource?.value ?? '—'">{{ manureResource?.value ?? '—' }}</strong>
              </div>
              <div class="ov-tile ov-tile--rich ov-tile--sky">
                <span class="ov-tile__label">
                  <span class="ov-tile__badge"><i class="i-carbon-container-software" aria-hidden="true" /></span>
                  普通罐头
                </span>
                <strong class="ov-tile__value" :title="normalBucket?.value ?? '—'">{{ normalBucket?.value ?? '—' }}</strong>
              </div>
              <div class="ov-tile ov-tile--rich ov-tile--emerald">
                <span class="ov-tile__label">
                  <span class="ov-tile__badge"><i class="i-carbon-container-software" aria-hidden="true" /></span>
                  有机罐头
                </span>
                <strong class="ov-tile__value" :title="organicBucket?.value ?? '—'">{{ organicBucket?.value ?? '—' }}</strong>
              </div>
            </div>
          </section>
        </div>

        <!-- 生涯是四张卡里唯一带列表的，占满整行才不会把产物名挤成省略号。 -->
        <RanchCareerPanel v-if="state.career" :career="state.career" />
      </div>

      <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(280px,1fr)] lg:flex-auto lg:items-stretch">
        <div class="min-w-0 lg:relative lg:min-h-[320px]">
          <div class="ui-card-elevated flex flex-col p-3.5 sm:p-4 lg:absolute lg:inset-0">
            <div class="ui-card-head mb-2.5 flex-none">
              <h3 class="ui-card-title">
                <span class="i-carbon-document text-[var(--theme-primary)]" />
                <span>牧场日志</span>
                <span class="ui-card-count">{{ ranchLogs.length }} 条</span>
              </h3>
              <BaseButton variant="secondary" size="sm" :loading="logsLoading" :disabled="logsLoading" @click="loadLogs">
                <div class="i-carbon-renew mr-1" />
                刷新
              </BaseButton>
            </div>

            <div :ref="bindLogContainer" class="ui-subtle-panel relative max-h-[360px] min-h-[180px] overflow-x-hidden overflow-y-auto rounded-xl p-1.5 text-sm sm:p-2 lg:max-h-none lg:min-h-0 lg:flex-1" @scroll="onLogScroll">
              <div v-if="!ranchLogs.length" class="ov-empty">
                <span class="ov-empty__icon i-carbon-document-blank" />
                <div class="ov-empty__title">暂无牧场日志</div>
                <div class="ov-empty__desc">牧场自动化执行巡查、购买、投喂和交友动作后，会在这里追加记录。</div>
              </div>
              <div
                v-for="entry in ranchLogs"
                :key="entry.log.id"
                class="grid grid-cols-1 mb-0.5 gap-x-2 gap-y-1 border rounded-lg px-2.5 py-1.5 transition-colors sm:grid-cols-[auto_1fr] sm:gap-y-0"
                :class="runtimeLogRowClass(entry.log)"
              >
                <span class="select-none whitespace-nowrap pt-0.5 text-xs text-[var(--text-3)] font-mono">{{ formatRuntimeLogClock(entry.log.time) }}</span>
                <div class="min-w-0 flex flex-wrap items-start gap-1">
                  <span
                    v-if="entry.badge"
                    class="shrink-0 rounded px-1.5 py-0.5 text-xs font-bold"
                    :class="entry.badge.class"
                  >
                    {{ entry.badge.text }}
                  </span>
                  <span class="min-w-0 break-words leading-5" :class="entry.log.level === 'error' ? 'text-[var(--danger)]' : 'text-[var(--text-1)]'">
                    {{ entry.log.msg }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="min-w-0 flex flex-col gap-3">
          <div class="ui-card flex shrink-0 flex-col gap-2.5 p-3.5">
            <div class="ui-card-head">
              <h3 class="ui-card-title">
                <span class="i-carbon-task-complete text-[var(--theme-primary)]" />
                <span>待处理</span>
              </h3>
              <span class="ui-pill" :class="hasTodo ? 'ui-pill--primary' : ''">
                {{ hasTodo ? `${todo.harvest + todo.produce + todo.feed + todo.hazard} 项` : '已清空' }}
              </span>
            </div>
            <div class="ov-todo-grid">
              <div class="ov-todo-tile" :class="todo.harvest > 0 ? 'ov-todo-tile--active' : 'ov-todo-tile--zero'">
                <div class="ov-todo-tile__head">
                  <span class="i-carbon-crop-growth shrink-0 text-sm text-emerald-500" />
                  <span class="truncate">可收获</span>
                </div>
                <strong class="ov-todo-tile__value">{{ todo.harvest }}</strong>
              </div>
              <div class="ov-todo-tile" :class="todo.produce > 0 ? 'ov-todo-tile--active' : 'ov-todo-tile--zero'">
                <div class="ov-todo-tile__head">
                  <span class="i-carbon-arrow-up-right shrink-0 text-sm text-sky-500" />
                  <span class="truncate">可生产</span>
                </div>
                <strong class="ov-todo-tile__value">{{ todo.produce }}</strong>
              </div>
              <div class="ov-todo-tile" :class="todo.feed > 0 ? 'ov-todo-tile--active' : 'ov-todo-tile--zero'">
                <div class="ov-todo-tile__head">
                  <span class="i-carbon-flash shrink-0 text-sm text-amber-500" />
                  <span class="truncate">可喂养</span>
                </div>
                <strong class="ov-todo-tile__value">{{ todo.feed }}</strong>
              </div>
              <div class="ov-todo-tile" :class="todo.hazard > 0 ? 'ov-todo-tile--active' : 'ov-todo-tile--zero'">
                <div class="ov-todo-tile__head">
                  <span class="i-carbon-clean shrink-0 text-sm text-rose-500" />
                  <span class="truncate">待清理</span>
                </div>
                <strong class="ov-todo-tile__value">{{ todo.hazard }}</strong>
              </div>
            </div>
          </div>

          <div class="ui-card flex flex-1 flex-col gap-2.5 p-3.5">
            <div class="ui-card-head">
              <h3 class="ui-card-title">
                <span class="i-carbon-building text-[var(--theme-primary)]" />
                <span>牧场设施</span>
              </h3>
              <span class="ui-card-count">{{ ranches.length + grassMachines.length }} 处</span>
            </div>
            <div v-if="!ranches.length && !grassMachines.length" class="ov-empty ui-subtle-panel flex-1 justify-center rounded-xl">
              <span class="ov-empty__icon i-carbon-building" />
              <div class="ov-empty__title">暂未读取到设施</div>
              <div class="ov-empty__desc">到「个人 → 设施」可查看升级与投喂详情。</div>
            </div>
            <div v-else class="flex flex-col gap-1.5">
              <div
                v-for="facility in ranches"
                :key="facility.id"
                class="ui-subtle-panel rounded-xl px-2.5 py-2"
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="min-w-0 flex items-center gap-1.5">
                    <span class="truncate text-xs text-[var(--text-1)] font-semibold">{{ facility.name }}</span>
                    <span class="tabular shrink-0 text-[11px] text-[var(--text-3)]">Lv.{{ facility.level }}</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <span v-if="facility.summary.hazardCount" class="ui-pill ui-pill--danger">
                      {{ facility.summary.hazardCount }} 待清理
                    </span>
                    <span class="tabular text-xs text-[var(--text-1)] font-bold">{{ facility.ranch?.count ?? 0 }}/{{ facility.ranch?.capacity ?? 0 }}</span>
                  </div>
                </div>
                <div class="ui-progress-track mt-1.5">
                  <div class="ui-progress-bar" :style="{ width: `${facilityFillPercent(facility)}%` }" />
                </div>
              </div>

              <div
                v-for="facility in grassMachines"
                :key="facility.id"
                class="ui-subtle-panel rounded-xl px-2.5 py-2"
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="min-w-0 flex items-center gap-1.5">
                    <span class="truncate text-xs text-[var(--text-1)] font-semibold">{{ facility.name }}</span>
                    <span class="tabular shrink-0 text-[11px] text-[var(--text-3)]">Lv.{{ facility.level }}</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <span class="tabular text-[11px] text-[var(--text-3)]">{{ formatSeconds(facility.feed?.remainingSec) }}</span>
                    <span class="tabular text-xs text-[var(--text-1)] font-bold">{{ formatQuantity(facility.feed?.count) }}/{{ formatQuantity(facility.capacity) }}</span>
                  </div>
                </div>
                <div class="ui-progress-track mt-1.5">
                  <div class="ui-progress-bar" :style="{ width: `${grassFillPercent(facility)}%` }" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
