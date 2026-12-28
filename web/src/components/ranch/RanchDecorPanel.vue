<script setup lang="ts">
import type { DecorComboEvaluation, DecorOptimizerEntry } from '@/utils/decor-optimizer'
import type { RanchDecorEntry, RanchRequest, RanchState } from '@/utils/ranch'
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useRanchStore } from '@/stores/ranch'
import { useToastStore } from '@/stores/toast'
import {
  comboSignature,
  currentDecorRank,
  DECOR_AURA_COLORS,
  DECOR_WEIGHT_PRESETS,
  decorAuraColor,
  decorEntryLabel,
  entryKey,
  formatDecorPct,
  formatDecorScore,
  planDecorReplacement,
  rankDecorCombos,
} from '@/utils/decor-optimizer'
import { formatDateTime } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()
const emit = defineEmits<{ request: [payload: RanchRequest], refresh: [] }>()

const decor = computed(() => props.state?.decor ?? null)
const placed = computed(() => decor.value?.placed || [])
const available = computed(() => decor.value?.available || [])
const buffs = computed(() => decor.value?.buffs || [])
const expandedUid = ref<number | null>(null)

const updatedText = computed(() => {
  const time = Number(decor.value?.updatedAtMs) || 0
  if (!time)
    return '—'
  return new Date(time).toLocaleString('zh-CN', { hour12: false })
})

const colorClass = (colorId: number) => {
  switch (colorId) {
    case 1: return 'bg-amber-400'
    case 2: return 'bg-purple-500'
    case 3: return 'bg-sky-500'
    case 4: return 'bg-gray-200'
    case 5: return 'bg-gray-800'
    default: return 'bg-gray-400'
  }
}

function place(entry: RanchDecorEntry) {
  if (!entry.uid)
    return
  emit('request', {
    action: 'placeDecor',
    input: { uid: entry.uid },
    title: `放置${entry.name}`,
    note: `放置 ${entry.colorName}·${entry.tierName}（成色值 ${entry.score}）到装扮位，获得对应光环加成。`,
  })
}

function claimGift(entry: RanchDecorEntry) {
  if (!entry.slot || entry.pendingGifts <= 0)
    return
  emit('request', {
    action: 'claimDecorReward',
    input: { slot: entry.slot },
    title: `领取${entry.name}的闪耀礼包`,
    note: `领取当前装扮位（${entry.colorName}·${entry.tierName}）已掉落的闪耀礼包 ×${entry.pendingGifts}，奖励会进入背包。`,
  })
}

function recall(entry: RanchDecorEntry) {
  if (!entry.slot)
    return
  emit('request', {
    action: 'recallDecor',
    input: { slot: entry.slot },
    title: `收回${entry.name}`,
    note: `收回后该闪耀动物会回到装扮仓库并空出装扮位，之后可在下方重新放置；同色系光环档位变化以服务端报价为准。`,
    danger: true,
  })
}

function toggle(entry: RanchDecorEntry) {
  if (!entry.uid)
    return
  expandedUid.value = expandedUid.value === entry.uid ? null : entry.uid
}

// ==================== 光环搭配建议 ====================
// 候选池 = 已放置 + 可放置，按估算分排序后给出 Top 5；一键替换走 quote → execute，
// 先收回再放置，任何一步失败立即停止，最终加成以服务端回包为准。
const accountStore = useAccountStore()
const ranchStore = useRanchStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)

const optimizerOpen = ref(false)
const presetName = ref(DECOR_WEIGHT_PRESETS[0]!.name)
const flatMode = ref(false)
const replacing = ref(false)
const pendingReplace = ref<{
  target: DecorComboEvaluation
  toRecall: DecorOptimizerEntry[]
  toPlace: DecorOptimizerEntry[]
} | null>(null)

function toOptimizerEntry(entry: RanchDecorEntry, isPlaced: boolean): DecorOptimizerEntry {
  return {
    uid: entry.uid,
    itemId: entry.itemId,
    slot: isPlaced ? entry.slot : null,
    name: entry.name,
    colorId: entry.colorId,
    tierName: entry.tierName,
    score: entry.score,
    placed: isPlaced,
    canPlace: true,
    pendingGifts: entry.pendingGifts,
  }
}

const optimizerPlaced = computed<DecorOptimizerEntry[]>(() => placed.value.map(entry => toOptimizerEntry(entry, true)))
const optimizerPool = computed<DecorOptimizerEntry[]>(() => {
  const current = decor.value
  if (!current)
    return []
  return [
    ...current.placed.map(entry => toOptimizerEntry(entry, true)),
    ...current.available.map(entry => toOptimizerEntry(entry, false)),
  ]
})

const activeWeights = computed(() => {
  return DECOR_WEIGHT_PRESETS.find(preset => preset.name === presetName.value)?.weights ?? DECOR_WEIGHT_PRESETS[0]!.weights
})

const topCombos = computed(() => rankDecorCombos(optimizerPool.value, activeWeights.value, {
  flatMode: flatMode.value,
  slots: decor.value?.limit || 3,
  topN: 5,
}))

const currentRankInfo = computed(() => currentDecorRank(optimizerPlaced.value, optimizerPool.value, activeWeights.value, {
  flatMode: flatMode.value,
  slots: decor.value?.limit || 3,
}))

const currentSig = computed(() => comboSignature(optimizerPlaced.value))

function comboPctList(row: DecorComboEvaluation) {
  return DECOR_AURA_COLORS
    .filter(color => (row.pct[color.key] || 0) > 0)
    .map(color => ({ key: color.key, colorId: color.colorId, name: color.name, attr: color.attr, pct: row.pct[color.key] || 0 }))
}

/** 颜色标签沿用页面已有的色系色块，不引入额外动态类名。 */
const auraPillClass = (colorId: number) => {
  switch (colorId) {
    case 1: return 'bg-amber-400 text-amber-950'
    case 2: return 'bg-purple-500 text-white'
    case 3: return 'bg-sky-500 text-white'
    case 4: return 'bg-gray-300 text-gray-800'
    case 5: return 'bg-gray-800 text-white'
    default: return 'bg-gray-400 text-white'
  }
}

function requestReplace(row: DecorComboEvaluation) {
  if (!currentAccountId.value) {
    toast.warning('请先选择账号')
    return
  }
  const plan = planDecorReplacement(optimizerPlaced.value, row.combo)
  if (plan.blockedByGifts.length > 0) {
    toast.warning(`请先领取「${plan.blockedByGifts.map(decorEntryLabel).join('、')}」的待领礼包后再替换`)
    return
  }
  if (plan.toRecall.length === 0 && plan.toPlace.length === 0) {
    toast.info('当前已使用该方案')
    return
  }
  pendingReplace.value = { target: row, toRecall: plan.toRecall, toPlace: plan.toPlace }
}

const replaceMessage = computed(() => {
  const plan = pendingReplace.value
  if (!plan)
    return ''
  const parts: string[] = []
  if (plan.toRecall.length)
    parts.push(`将先收回：${plan.toRecall.map(decorEntryLabel).join('、')}`)
  if (plan.toPlace.length)
    parts.push(`随后放置：${plan.toPlace.map(decorEntryLabel).join('、')}`)
  parts.push('将逐个走报价后再执行，最终光环加成以服务端回包为准，确认一键替换？')
  return parts.join('\n')
})

function cancelReplace() {
  if (replacing.value)
    return
  pendingReplace.value = null
}

async function confirmReplace() {
  const plan = pendingReplace.value
  if (!plan || replacing.value)
    return
  const accountId = String(currentAccountId.value || '')
  if (!accountId) {
    toast.error('请先选择账号')
    return
  }
  replacing.value = true
  try {
    for (const item of plan.toRecall) {
      if (!item.slot)
        continue
      const handle = await ranchStore.quote(accountId, 'recallDecor', { slot: item.slot })
      if (!handle) {
        toast.error(ranchStore.error || `收回「${item.name}」的报价失败，已停止替换`)
        return
      }
      if (handle.skipped) {
        toast.warning(handle.summary || `收回「${item.name}」无需执行，已停止替换`)
        return
      }
      const result = await ranchStore.execute(accountId, handle)
      if (!result.ok) {
        toast.error(result.error || `收回「${item.name}」失败，已停止替换`)
        return
      }
      if (result.status === 'unknown') {
        toast.error(result.message || `收回「${item.name}」结果未确认，已停止替换，请刷新核对后再操作`)
        return
      }
    }
    for (const item of plan.toPlace) {
      if (!item.uid)
        continue
      const handle = await ranchStore.quote(accountId, 'placeDecor', { uid: item.uid })
      if (!handle) {
        toast.error(ranchStore.error || `放置「${item.name}」的报价失败，已停止替换`)
        return
      }
      if (handle.skipped) {
        toast.warning(handle.summary || `放置「${item.name}」无需执行，已停止替换`)
        return
      }
      const result = await ranchStore.execute(accountId, handle)
      if (!result.ok) {
        toast.error(result.error || `放置「${item.name}」失败，已停止替换`)
        return
      }
      if (result.status === 'unknown') {
        toast.error(result.message || `放置「${item.name}」结果未确认，已停止替换，请刷新核对后再操作`)
        return
      }
    }
    pendingReplace.value = null
    toast.success('已按推荐方案替换闪耀动物')
    emit('refresh')
  }
  finally {
    replacing.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <span class="inline-grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-50 text-xl text-amber-600 dark:bg-amber-900/30 dark:text-amber-300">
          <span class="i-carbon-star" />
        </span>
        <div class="min-w-0">
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            闪耀动物装扮
          </div>
          <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            放置圈养后的闪耀成体，按色系获得牧场光环加成，最多同时生效 {{ decor?.limit ?? 3 }} 只。
          </div>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <BaseButton
          v-if="optimizerPool.length > 1"
          variant="secondary"
          size="sm"
          :aria-expanded="optimizerOpen"
          @click="optimizerOpen = !optimizerOpen"
        >
          {{ optimizerOpen ? '收起搭配建议' : '搭配建议' }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="$emit('refresh')">
          刷新
        </BaseButton>
      </div>
    </div>

    <div v-if="!decor" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      牧场装扮数据未下发，请点击刷新重新读取。
    </div>

    <template v-else>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            已放置装扮
          </div>
          <div class="mt-1 text-2xl text-gray-900 font-bold dark:text-gray-100">
            {{ placed.length }} / {{ decor.limit }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            待领取闪耀礼包
          </div>
          <div class="mt-1 text-2xl font-bold" :class="decor.pendingGifts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-gray-100'">
            {{ decor.pendingGifts }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            光环状态
          </div>
          <div class="mt-1 text-lg font-semibold" :class="decor.hasBuff ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-900 dark:text-gray-100'">
            {{ decor.hasBuff ? '光环生效中' : '暂无光环加成' }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            最近更新
          </div>
          <div class="mt-1 text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ updatedText }}
          </div>
        </div>
      </div>

      <section class="space-y-3">
        <div class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          五色系光环
        </div>
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="buff in buffs"
            :key="buff.colorId"
            class="rounded-lg border bg-white p-4 shadow-sm dark:bg-gray-800"
            :class="buff.count > 0 || buff.percent > 0 ? 'border-amber-200 dark:border-amber-800/60' : 'border-gray-200 dark:border-gray-700'"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <span class="h-2.5 w-2.5 shrink-0 rounded-full" :class="colorClass(buff.colorId)" />
                <span class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">{{ buff.colorName }} · {{ buff.buffName }}</span>
              </div>
              <span class="shrink-0 rounded bg-gray-50 px-1.5 py-0.5 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                {{ buff.percent }}%（{{ buff.count }} 只）
              </span>
            </div>
            <p class="mt-1.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
              {{ buff.desc }}
            </p>
          </article>
        </div>
      </section>

      <section v-if="optimizerOpen && optimizerPool.length > 1" class="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="光环搭配侧重预设">
            <button
              v-for="preset in DECOR_WEIGHT_PRESETS"
              :key="preset.name"
              type="button"
              class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              :class="presetName === preset.name
                ? 'border-amber-400 bg-amber-50 text-amber-700 dark:border-amber-600 dark:bg-amber-900/30 dark:text-amber-300'
                : 'border-gray-200 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'"
              @click="presetName = preset.name"
            >
              {{ preset.name }}
            </button>
          </div>
          <label class="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
            <input v-model="flatMode" type="checkbox" class="h-3.5 w-3.5">
            <span>只数模式（按同色只数均权，不按成色加权）</span>
          </label>
        </div>

        <div v-if="currentRankInfo.rank" class="text-xs text-gray-600 dark:text-gray-300">
          当前装扮排第 <strong class="text-gray-900 dark:text-gray-100">{{ currentRankInfo.rank }}</strong> / {{ currentRankInfo.total }} 名（综合估算分 {{ formatDecorScore(currentRankInfo.current?.score || 0) }}）
        </div>

        <ul class="space-y-2">
          <li
            v-for="(row, idx) in topCombos"
            :key="comboSignature(row.combo)"
            class="rounded-lg border p-3"
            :class="comboSignature(row.combo) === currentSig
              ? 'border-emerald-300 bg-emerald-50/50 dark:border-emerald-700 dark:bg-emerald-900/20'
              : 'border-gray-200 dark:border-gray-700'"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                  <span class="rounded bg-gray-100 px-1.5 py-0.5 font-semibold text-gray-700 dark:bg-gray-700 dark:text-gray-200">#{{ idx + 1 }}</span>
                  <span class="text-gray-600 tabular-nums dark:text-gray-300">估算分 {{ formatDecorScore(row.score) }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <span
                    v-for="entry in row.combo"
                    :key="entryKey(entry)"
                    class="inline-flex items-center gap-1 rounded bg-gray-50 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-gray-700/60 dark:text-gray-300"
                  >
                    <b class="rounded px-1 py-0.5 text-[11px] font-medium" :class="auraPillClass(entry.colorId)">
                      {{ decorAuraColor(entry.colorId)?.name || '未知' }}
                    </b>
                    <span>{{ entry.name }}<template v-if="entry.tierName">·{{ entry.tierName }}</template>({{ entry.score }})</span>
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <span
                    v-for="item in comboPctList(row)"
                    :key="item.key"
                    class="inline-flex items-center gap-1 rounded bg-gray-50 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-gray-700/60 dark:text-gray-300"
                  >
                    <b class="rounded px-1 py-0.5 text-[11px] font-medium" :class="auraPillClass(item.colorId)">{{ item.name }}</b>
                    <span>{{ item.attr }} {{ formatDecorPct(item.pct) }}</span>
                  </span>
                </div>
              </div>
              <div class="shrink-0">
                <span
                  v-if="comboSignature(row.combo) === currentSig"
                  class="inline-flex items-center rounded bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                >
                  当前方案
                </span>
                <BaseButton
                  v-else
                  variant="primary"
                  size="sm"
                  :disabled="replacing"
                  :loading="replacing && pendingReplace?.target === row"
                  @click="requestReplace(row)"
                >
                  一键替换
                </BaseButton>
              </div>
            </div>
          </li>
        </ul>
        <p class="text-xs text-gray-500 dark:text-gray-400">
          搭配估算仅用于挑选方向，最终光环加成以放置后服务端回包为准。
        </p>
      </section>

      <section class="space-y-3">
        <div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            当前装扮位
          </div>
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            已放置 {{ placed.length }} / {{ decor.limit }}
          </div>
        </div>
        <div v-if="placed.length === 0" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          还没有放置闪耀动物，从下方可放置列表选择一只。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="entry in placed"
            :key="`${entry.uid ?? entry.itemId}-${entry.slot}`"
            class="rounded-lg border border-emerald-200 bg-white p-3 shadow-sm dark:border-emerald-800/60 dark:bg-gray-800"
          >
            <div class="flex items-center gap-3">
              <img v-if="entry.image" :src="entry.image" :alt="entry.name" class="h-12 w-12 shrink-0 object-contain">
              <div v-else class="grid h-12 w-12 shrink-0 place-items-center rounded bg-gray-100 text-gray-400 dark:bg-gray-700">
                <span class="i-carbon-star" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ entry.name }}
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                  <span class="inline-flex items-center gap-1">
                    <span class="h-2 w-2 rounded-full" :class="colorClass(entry.colorId)" />
                    {{ entry.colorName }}·{{ entry.tierName }}
                  </span>
                  <span>成色值 {{ entry.score }}</span>
                </div>
              </div>
              <span class="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                位置 {{ entry.slot }}
              </span>
            </div>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2 dark:border-gray-700">
              <span class="text-xs" :class="entry.pendingGifts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'">
                <template v-if="entry.pendingGifts > 0">闪耀礼包 ×{{ entry.pendingGifts }} 待领取</template>
                <template v-else-if="entry.nextDropAtMs > 0">下次掉落：{{ formatDateTime(entry.nextDropAtMs) }}</template>
                <template v-else>已放置</template>
              </span>
              <div class="flex items-center gap-1.5">
                <BaseButton
                  v-if="entry.pendingGifts > 0"
                  variant="primary"
                  size="sm"
                  @click="claimGift(entry)"
                >
                  领取礼包
                </BaseButton>
                <BaseButton
                  variant="secondary"
                  size="sm"
                  @click="recall(entry)"
                >
                  收回
                </BaseButton>
              </div>
            </div>
          </article>
        </div>
      </section>

      <section class="space-y-3">
        <div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            可放置闪耀动物
          </div>
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ available.length }} 只
          </div>
        </div>
        <div v-if="available.length === 0" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          暂无可放置的闪耀成体，可在动物培育所培育闪耀幼崽并放养成熟。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="entry in available"
            :key="`${entry.uid ?? entry.itemId}`"
            class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
          >
            <div class="flex items-center gap-3">
              <img v-if="entry.image" :src="entry.image" :alt="entry.name" class="h-12 w-12 shrink-0 object-contain">
              <div v-else class="grid h-12 w-12 shrink-0 place-items-center rounded bg-gray-100 text-gray-400 dark:bg-gray-700">
                <span class="i-carbon-star" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ entry.name }}
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                  <span class="inline-flex items-center gap-1">
                    <span class="h-2 w-2 rounded-full" :class="colorClass(entry.colorId)" />
                    {{ entry.colorName }}·{{ entry.tierName }}
                  </span>
                  <span>成色值 {{ entry.score }}</span>
                </div>
              </div>
              <BaseButton
                variant="primary"
                size="sm"
                :disabled="placed.length >= decor.limit"
                @click="place(entry)"
              >
                放置
              </BaseButton>
            </div>
            <button
              type="button"
              class="mt-3 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
              @click="toggle(entry)"
            >
              <span class="i-carbon-information" />
              {{ expandedUid === entry.uid ? '收起详情' : '查看详情' }}
            </button>
            <div v-if="expandedUid === entry.uid" class="mt-2 space-y-1 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
              <div>物品 ID：{{ entry.itemId }}<span v-if="entry.animalId"> · 动物 ID：{{ entry.animalId }}</span></div>
              <div v-if="entry.placedAtMs">获得时间：{{ new Date(entry.placedAtMs).toLocaleString('zh-CN', { hour12: false }) }}</div>
            </div>
          </article>
        </div>
      </section>

      <p v-if="placed.length >= decor.limit" class="text-xs text-amber-600 dark:text-amber-400">
        装扮位已满（{{ decor.limit }} 只）。可以收回已放置的闪耀动物后再放置新的闪耀成体。
      </p>
    </template>

    <ConfirmModal
      :show="!!pendingReplace"
      title="一键替换闪耀装扮"
      :message="replaceMessage"
      confirm-text="确认替换"
      :loading="replacing"
      type="primary"
      @confirm="confirmReplace"
      @cancel="cancelReplace"
      @close="cancelReplace"
    />
  </div>
</template>
