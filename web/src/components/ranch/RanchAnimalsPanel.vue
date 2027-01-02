<script setup lang="ts">
import type { RanchSceneCommand } from '@/components/ranch/scene/types'
import type { RanchAnimal, RanchDirectRequest, RanchFacility, RanchFeedStage, RanchRequest, RanchState } from '@/utils/ranch'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import RanchCareerPanel from '@/components/ranch/RanchCareerPanel.vue'
import RanchFeedMenu from '@/components/ranch/RanchFeedMenu.vue'
import RanchSceneCanvas from '@/components/ranch/scene/RanchSceneCanvas.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useRanchStore } from '@/stores/ranch'
import { batchTargets, formatSeconds, hazardSummaryText, isRanchDirectAction, RANCH_AUTOMATION_DEFAULTS, sortFacilities } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{
  request: [payload: RanchRequest]
  direct: [payload: RanchDirectRequest]
  refresh: []
}>()

const { currentAccountId } = storeToRefs(useAccountStore())
const ranchStore = useRanchStore()
const selectedFacilityId = ref<string | null>(null)

/**
 * 喂养菜单的阶段默认值取自动化默认值。
 *
 * 这里刻意不读 useSettingStore：设置只在策略页加载，个人页进牧场时那份 automation
 * 是空对象，读出来同样会回落到默认值，却多了一层跨页面耦合。菜单里的选择也不回写
 * 自动化配置——手动喂一次不该悄悄改掉自动策略。
 */
const normalStageDefault = computed<RanchFeedStage>(() => RANCH_AUTOMATION_DEFAULTS.ranch_feed_normal_stage)
const organicStageDefault = computed<RanchFeedStage>(() => RANCH_AUTOMATION_DEFAULTS.ranch_feed_organic_stage)

/** 窝固定排在棚前面：服务器返回顺序不固定，直接渲染会让同一账号每次刷新位置都在变。 */
const ranches = computed(() => sortFacilities((props.state?.facilities || []).filter((facility: RanchFacility) => facility.isRanch)))
const cleanable = computed(() => batchTargets(props.state, 'clean'))
const cleanBreakdown = computed(() => hazardSummaryText(ranches.value.flatMap(facility => facility.ranch?.hazards || [])))
const harvestAll = computed(() => batchTargets(props.state, 'harvest'))
const produceAll = computed(() => batchTargets(props.state, 'produce'))

/** 顶部按窝/棚汇总，方便一眼看出哪类栏舍还空着。 */
const penSummary = computed(() => [
  { housing: '窝', type: 6 },
  { housing: '棚', type: 7 },
].map(({ housing, type }) => {
  const pens = ranches.value.filter(facility => Number(facility.moduleType) === type)
  return {
    housing,
    count: pens.length,
    free: pens.reduce((sum, facility) => sum + Math.max(0, (facility.ranch?.capacity ?? 0) - (facility.ranch?.count ?? 0)), 0),
  }
}).filter(row => row.count > 0))

/**
 * 生产确认（TriggerProduce）与货架上架是两个时点：服务端下发 deliveringUntilMs，到期后才真正上架。
 * 到点自动刷新一次，免得用户盯着「催产成功」却看不到新货。
 */
let deliveryTimer: ReturnType<typeof setTimeout> | null = null
const deliveryAt = computed(() => {
  const times = ranches.value
    .flatMap(facility => facility.ranch?.animals || [])
    .map(animal => animal.deliveringUntilMs)
    .filter((time): time is number => typeof time === 'number' && time > 0)
  return times.length ? Math.min(...times) : null
})

function clearDeliveryTimer() {
  if (deliveryTimer !== null) {
    clearTimeout(deliveryTimer)
    deliveryTimer = null
  }
}

watch(deliveryAt, (target) => {
  clearDeliveryTimer()
  if (target === null)
    return
  // 已经过期的时点不再排期：挂载时直接刷新一次没有意义，只会白白多进一次牧场场景。
  const remaining = target - Date.now()
  if (remaining <= 0)
    return
  // 多留 2 秒余量：客户端时钟与服务器时钟存在偏差，卡着毫秒刷新容易读到「还没上架」。
  deliveryTimer = setTimeout(() => {
    deliveryTimer = null
    emit('refresh')
  }, remaining + 2000)
}, { immediate: true })

onBeforeUnmount(clearDeliveryTimer)

/** 一键动作让后端自己挑目标（input.all），页面不复制它的筛选条件，避免两边判据不一致。 */
function batchDirect(action: 'harvest' | 'produce' | 'clean', count: number) {
  const titles = { harvest: '一键收获全部产物', produce: '一键催产全部可生产动物', clean: '一键清理全部栏舍' }
  emit('direct', { action, input: { all: true }, title: `${titles[action]}（${count} 项）` })
}

/** 单只动作：能直投的直接执行，放生这类不可逆动作仍走报价确认。 */
function animalAct(animal: RanchAnimal, entry: RanchAnimal['actions'][number]) {
  const title = `${entry.label}：${animal.name}`
  if (isRanchDirectAction(entry.action)) {
    emit('direct', { action: entry.action, input: entry.input, title })
    return
  }
  emit('request', {
    action: entry.action,
    input: entry.input,
    title,
    danger: entry.danger,
    note: entry.action === 'release' ? '放生后动物离开栏舍，已产出的产物保留；服务端会再次核对状态。' : undefined,
  })
}

function stageText(animal: RanchAnimal) {
  const countdown = animal.countdown === null ? '' : ` · ${formatSeconds(animal.countdown)} 后变化`
  return `${animal.stageName}${countdown}`
}

/**
 * 禁用原因做成人话提示：后端只下发布尔位，页面不猜规则，只说「为什么点不了」。
 * 缺草是常见卡点，单独一句，避免用户以为是界面坏了。
 */
const harvestHint = computed(() => harvestAll.value.total ? '' : '当前没有可收获的产物或货架')
const produceHint = computed(() => produceAll.value.animals ? '' : '当前没有可催产的动物')
const cleanHint = computed(() => cleanable.value.hazards ? '' : '当前栏舍没有蚊子或便便')
const grassBlockedCount = computed(() => ranches.value
  .flatMap(facility => facility.ranch?.animals || [])
  .filter(animal => animal.grassBlocked)
  .length)

const sceneStatsBadge = computed(() => {
  const scene = props.state?.scene
  if (!scene)
    return ''
  const penCount = scene.facilities.filter(f => f.kind === 'coop' || f.kind === 'shed').length
  const animalCount = scene.facilities.reduce((sum, f) => sum + f.animals.length, 0)
  const walkerCount = scene.shineWalkers?.length || 0
  return walkerCount > 0
    ? `${penCount} 座栏舍 · ${animalCount} 只动物 · ${walkerCount} 只闪耀漫步`
    : `${penCount} 座栏舍 · ${animalCount} 只动物`
})

function focusFacility(facilityId: string | null) {
  selectedFacilityId.value = facilityId
  if (!facilityId)
    return
  const el = document.getElementById(`ranch-facility-${facilityId}`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function onSceneCommand(cmd: RanchSceneCommand) {
  if (cmd.kind === 'claim-decor') {
    emit('request', {
      action: 'claimDecorReward',
      input: { slot: cmd.slot },
      title: `领取${cmd.name || '闪耀动物'}的闪耀礼包`,
    })
    return
  }
  if (cmd.kind !== 'self-animal')
    return
  const ranch = ranches.value.find(f => f.id === cmd.ranchId)
  const animal = ranch?.ranch?.animals.find(a => a.id === cmd.animalId)
  const sceneAnimal = props.state?.scene?.facilities
    .find(f => f.id === cmd.ranchId)
    ?.animals.find(a => a.id === cmd.animalId)
  const matchedEntry = animal?.actions.find(entry => entry.action === cmd.action)
  const preferredName = sceneAnimal?.name || animal?.name || `动物 #${cmd.animalId}`
  if (animal && matchedEntry) {
    animalAct({ ...animal, name: preferredName }, matchedEntry)
    return
  }
  const title = `${cmd.label}：${preferredName}`
  if (isRanchDirectAction(cmd.action)) {
    emit('direct', { action: cmd.action, input: cmd.input, title })
    return
  }
  emit('request', {
    action: cmd.action,
    input: cmd.input,
    title,
    danger: cmd.danger,
    note: cmd.action === 'release' ? '放生后动物离开栏舍，已产出的产物保留；服务端会再次核对状态。' : undefined,
  })
}
</script>

<template>
  <div class="space-y-3">
    <RanchCareerPanel v-if="state?.career" :career="state.career" />

    <div
      v-if="state?.scene"
      class="rounded-2xl border border-[var(--surface-border,rgba(148,163,184,0.28))] bg-white p-3.5 shadow-sm dark:border-gray-700 dark:bg-gray-800"
    >
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2.5">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
            <span class="i-carbon-sprout h-4 w-4" />
          </span>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-semibold text-gray-900 dark:text-gray-100">牧场实景</span>
              <span
                v-if="sceneStatsBadge"
                class="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                {{ sceneStatsBadge }}
              </span>
            </div>
            <p class="truncate text-[11px] text-gray-500 dark:text-gray-400">
              栏舍动物、生产状态与闪耀漫步实时画面
            </p>
          </div>
        </div>
        <BaseButton
          variant="secondary"
          size="sm"
          :loading="ranchStore.loading"
          :disabled="ranchStore.loading || ranchStore.acting"
          @click="emit('refresh')"
        >
          <span class="i-carbon-renew mr-1 h-3.5 w-3.5" />
          刷新
        </BaseButton>
      </div>
      <RanchSceneCanvas
        :scene="state.scene"
        mode="self"
        :loading="ranchStore.loading"
        :acting="ranchStore.acting"
        :server-time="state.serverTime"
        :scope-key="String(currentAccountId || '')"
        :selected-facility-id="selectedFacilityId"
        @command="onSceneCommand"
        @refresh="emit('refresh')"
        @focus-facility="focusFacility"
      />
    </div>
    <div
      v-else-if="state && !state.scene"
      class="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <span>当前后端尚未下发牧场网格数据，重启后端后刷新即可查看牧场实景</span>
      <BaseButton variant="secondary" size="sm" :loading="ranchStore.loading" @click="emit('refresh')">
        刷新
      </BaseButton>
    </div>

    <div v-if="!state" class="rounded-lg bg-gray-50 px-6 py-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
      尚未读到牧场数据，请先点击上方「刷新」。
    </div>

    <div v-else-if="!ranches.length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      当前没有已建造的窝或棚，请在设施分区建造或升级栏舍。
    </div>

    <div v-if="state" class="flex flex-wrap items-center gap-2">
      <span
        v-for="row in penSummary"
        :key="row.housing"
        class="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-600 dark:bg-gray-900/40 dark:text-gray-300"
      >
        {{ row.housing }} {{ row.count }} 座 · 空位 {{ row.free }}
      </span>
      <span v-if="grassBlockedCount" class="rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
        {{ grassBlockedCount }} 只因缺草受阻
      </span>
    </div>

    <div v-if="state" class="flex flex-wrap gap-2">
      <BaseButton
        variant="primary"
        size="sm"
        :disabled="!harvestAll.total"
        :title="harvestHint || '一键收获全部产物'"
        @click="batchDirect('harvest', harvestAll.total)"
      >
        一键收获 {{ harvestAll.animals + harvestAll.shelves }} 项
      </BaseButton>
      <BaseButton
        variant="secondary"
        size="sm"
        :disabled="!produceAll.animals"
        :title="produceHint || '一键催产全部可生产动物'"
        @click="batchDirect('produce', produceAll.animals)"
      >
        一键催产 {{ produceAll.animals }} 只
      </BaseButton>
      <BaseButton
        variant="secondary"
        size="sm"
        :disabled="!cleanable.hazards"
        :title="cleanHint || '一键清理全部栏舍'"
        @click="batchDirect('clean', cleanable.hazards)"
      >
        一键清理 {{ cleanable.hazards }} 处{{ cleanBreakdown ? `（${cleanBreakdown}）` : '' }}
      </BaseButton>
    </div>

    <!--
      喂养单独成一块：它按桶类型和阶段策略批量挑动物，与上面「一键收获/催产/清理」
      那种「全部符合条件的都做」不是同一类判断，混在按钮行里会让人以为也是一键全喂。
    -->
    <RanchFeedMenu
      v-if="state"
      :state="state"
      :default-normal-stage="normalStageDefault"
      :default-organic-stage="organicStageDefault"
      @direct="emit('direct', $event)"
    />

    <div
      v-for="facility in ranches"
      :id="`ranch-facility-${facility.id}`"
      :key="facility.id"
      class="border border-gray-200 rounded-xl bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="text-sm font-semibold">{{ facility.name }}</span>
          <span class="rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Lv.{{ facility.level }}</span>
          <span class="text-xs text-gray-500">{{ facility.summary.animalText }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span v-if="facility.summary.hazardCount" class="rounded bg-amber-50 px-2 py-1 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
            {{ facility.summary.hazardText }}
          </span>
          <span class="rounded bg-gray-50 px-2 py-1 text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">{{ facility.summary.shelfText }}</span>
        </div>
      </div>

      <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] mt-3 gap-3">
        <div
          v-for="animal in facility.ranch?.animals || []"
          :key="animal.id"
          class="relative flex h-full flex-col border border-gray-200 rounded-lg p-3 dark:border-gray-700"
          :class="animal.grassBlocked ? 'bg-amber-50/60 dark:bg-amber-950/20' : 'bg-gray-50/60 dark:bg-gray-900/30'"
        >
          <div
            v-if="animal.mutation?.type > 0"
            class="absolute right-2 top-2 z-10 h-8 w-8 overflow-hidden rounded-full border-2 border-white bg-white shadow-sm ring-1 ring-purple-400/70 dark:border-gray-800 dark:bg-gray-900 dark:ring-purple-300/70"
            title="巨大变异"
          >
            <img src="/ranch-assets/mutation-big.png" alt="巨大变异" class="h-full w-full rounded-full object-contain">
          </div>
          <div class="flex items-center gap-2" :class="{ 'pr-8': animal.mutation?.type > 0 }">
            <img v-if="animal.image" :src="animal.image" :alt="animal.name" class="h-9 w-9 shrink-0 rounded object-contain">
            <div v-else class="i-carbon-ai-status h-9 w-9 shrink-0 text-2xl text-gray-300" />
            <div class="min-w-0">
              <p class="truncate text-sm font-medium">
                {{ animal.name }}
              </p>
              <p class="truncate text-[12px] text-gray-500" :title="stageText(animal)">
                {{ stageText(animal) }}
              </p>
            </div>
          </div>
          <div class="mt-2 flex min-h-11 flex-wrap content-start gap-1 text-[12px] text-gray-500">
            <span class="rounded bg-white px-1.5 py-0.5 dark:bg-gray-800">产物 {{ animal.produceCount }}{{ animal.maxProduceCount ? ` / ${animal.maxProduceCount}` : '' }}</span>
            <span v-if="animal.mutation?.type > 0" class="rounded bg-purple-50 px-1.5 py-0.5 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300">巨大变异</span>
            <span v-if="animal.limitedCanUsed" class="rounded bg-blue-50 px-1.5 py-0.5 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300" title="每只动物仅能使用一次普通罐头，已用后仍可用有机罐头加速">普通罐头已用</span>
            <span v-if="animal.grassBlocked" class="rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">缺草</span>
          </div>
          <div class="mt-auto flex flex-wrap gap-1.5 pt-2">
            <button
              v-for="entry in animal.actions"
              :key="entry.action"
              class="border rounded px-2 py-1 text-[12px] transition disabled:cursor-not-allowed disabled:opacity-50"
              :class="entry.danger
                ? 'border-red-200 text-red-600 dark:border-red-900 dark:text-red-300'
                : 'border-gray-200 text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-700'"
              :disabled="!entry.enabled"
              :title="entry.reason || entry.label"
              @click="animalAct(animal, entry)"
            >
              {{ entry.label }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="!facility.ranch?.animals.length" class="mt-3 rounded-lg bg-gray-50 px-3 py-4 text-center text-xs text-gray-500 dark:bg-gray-900/40">
        该{{ facility.name }}为空，可在同一页的「我的背包」里选中幼崽后放养。
      </div>
    </div>
  </div>
</template>
