<script setup lang="ts">
import { computed } from 'vue'
import MutantAnimationOverlay from '@/components/MutantAnimationOverlay.vue'

const props = defineProps<{
  lands: any[]
}>()

const GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2'

const STATUS_LABEL: Record<string, string> = {
  harvestable: '可收获',
  stealable: '可采摘',
  harvested: '已成熟',
  growing: '生长中',
  dead: '已枯萎',
  empty: '空地',
  locked: '未解锁',
}

/** 土地等级名称与官方 LandLevel.json 对齐（1..6）。 */
const LAND_LEVEL_SHORT_NAMES = ['普土', '红土', '黑土', '金土', '紫晶', '蓝晶']
const LAND_LEVEL_NAMES = ['普通土地', '红土地', '黑土地', '金土地', '紫晶土地', '蓝晶土地']

/** 卡片底色按土地等级区分。 */
const LAND_LEVEL_CARD_CLASS = [
  'border-stone-200 bg-stone-50 dark:border-stone-700 dark:bg-stone-900/40',
  'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30',
  'border-stone-300 bg-stone-200 dark:border-stone-600 dark:bg-stone-800/60',
  'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30',
  'border-purple-200 bg-purple-50 dark:border-purple-900 dark:bg-purple-950/30',
  'border-sky-200 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/30',
]

const PROGRESS_GRADIENT = 'linear-gradient(90deg,#fb7185,#fb923c,#facc15,#4ade80,#38bdf8,#c084fc)'

// 2x2 作物在协议里占 4 个地块条目，只保留主地块，避免同一作物出现四张卡。
// 地块按编号 1..N 排，对应游戏里 4 列 × 6 行的土地布局。
const rows = computed(() => (Array.isArray(props.lands) ? props.lands : [])
  .filter(land => land && !land.occupiedByMaster)
  .slice()
  .sort((a, b) => Number(a.id) - Number(b.id)))

function statusLabel(land: any) {
  return STATUS_LABEL[String(land?.status || '')] || '未知'
}

function imageUrl(land: any) {
  return String(land?.plantImage || land?.seedImage || '').trim()
}

// 只看信息，不追求精确：直接消费服务端给的剩余秒数，随父组件每秒递减。
function formatRemain(sec: number) {
  const total = Math.max(0, Math.floor(Number(sec) || 0))
  if (!total)
    return '—'
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${h > 0 ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** 与牧场卡片的「阶段 · 倒计时」对齐，一行说清当前阶段。 */
function stageText(land: any) {
  const status = String(land?.status || '')
  if (status === 'locked' || status === 'empty')
    return statusLabel(land)
  return String(land?.phaseName || '').trim() || statusLabel(land)
}

/**
 * 生长进度：用「剩余成熟 / 总生长时长」反推。
 * 土地 buff、浇水施肥会加速，所以这是估算值，只用于呈现条形进度。
 */
function progressPercent(land: any) {
  const status = String(land?.status || '')
  if (status === 'harvestable' || status === 'stealable')
    return 100
  if (status !== 'growing')
    return 0
  const total = Number(land?.totalGrowTime) || 0
  const remain = Math.max(0, Number(land?.matureInSec) || 0)
  if (total <= 0)
    return 0
  return Math.max(3, Math.min(100, Math.round((1 - remain / total) * 100)))
}

function showProgress(land: any) {
  const status = String(land?.status || '')
  return status === 'growing' || status === 'harvestable' || status === 'stealable'
}

function levelShortName(land: any) {
  const level = Math.max(1, Number(land?.level) || 1)
  return LAND_LEVEL_SHORT_NAMES[level - 1] || String(level)
}

function levelName(land: any) {
  const level = Math.max(1, Number(land?.level) || 1)
  return LAND_LEVEL_NAMES[level - 1] || `${level}级土地`
}

function hasResonance(land: any) {
  return [5, 6].includes(Number(land?.level)) && mutants(land).length > 0
}

/** 未解锁的地块保留等级底色，只压暗，方便对照它以后是什么土地。 */
function cardClass(land: any) {
  const level = Math.max(1, Number(land?.level) || 1)
  const base = LAND_LEVEL_CARD_CLASS[Math.min(LAND_LEVEL_CARD_CLASS.length, level) - 1]
  return land.status === 'locked' ? `${base} opacity-60` : base
}

/** 变异效果由后端按 mutant_config_ids 解析，名称与 tag 都在 effect 里。 */
function mutants(land: any) {
  return Array.isArray(land?.mutantEffects) ? land.mutantEffects : []
}

/** 状态图标组是否有内容；为空时整组与分隔线都不渲染。 */
function hasNeeds(land: any) {
  return Boolean(land?.needWater || land?.needBug || land?.needWeed)
}

function mutantTitle(effect: any) {
  const name = String(effect?.name || '变异')
  const tag = String(effect?.tag || '')
  return tag && tag !== '无' ? `${name} · ${tag}` : name
}

/**
 * 后端 mutantEffects 只下发 `icon`（Cocos 资源名去掉路径），没有现成图片 URL，
 * 与场景视图 LandCard 保持同一套拼接规则。
 */
function mutantIconUrl(effect: any) {
  const icon = String(effect?.icon || '').trim()
  if (!icon)
    return ''
  return icon === 'lightning'
    ? '/activity/rain-poem/lightning-sense.png?v=2'
    : `/game-config/seed_images_named/mutant/${icon}.png`
}

</script>

<template>
  <div class="space-y-3">
    <div v-if="!rows.length" class="rounded-lg bg-gray-50 px-6 py-10 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
      暂无土地数据
    </div>

    <!-- 卡片宽度有上限并整体居中：窗口拉宽时不再把每张卡拉成长条；平铺模式铺满可用宽度 -->
    <div v-else :class="GRID_CLASS">
      <div
        v-for="land in rows"
        :key="land.id"
        class="flex flex-col border rounded-xl p-2.5 transition-shadow duration-150 hover:shadow-md hover:ring-1 hover:ring-black/5 dark:hover:ring-white/10"
        :class="cardClass(land)"
      >
        <!-- 左上显示地块、土地等级和共鸣，右上显示作物阶段。 -->
        <div class="flex min-h-5 items-start justify-between gap-1">
          <div class="flex min-w-0 items-center gap-1 text-[11px] text-gray-600 dark:text-gray-300">
            <span class="font-mono">#{{ land.id }}</span>
            <span class="flex h-4 flex-none items-center justify-center rounded-full border border-current px-1 text-[9px] font-semibold" :title="levelName(land)">{{ levelShortName(land) }}</span>
            <img
              v-if="hasResonance(land)"
              :src="Number(land.level) === 6 ? '/game-config/resource-icons/resonance-blue.png' : '/game-config/resource-icons/resonance-purple.png'"
              alt="变异共鸣"
              class="h-4 w-4 flex-none object-contain"
              title="变异共鸣"
            >
          </div>
          <span class="max-w-[58%] truncate rounded bg-black/5 px-1 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300" :title="stageText(land)">
            {{ stageText(land) }}
          </span>
        </div>

        <!-- 作物图：变异特效与场景视图共用同一套动画层 -->
        <div class="mt-1.5 flex h-12 items-center justify-center">
          <MutantAnimationOverlay
            v-if="imageUrl(land)"
            :effects="mutants(land)"
            class="h-12 w-12"
          >
            <img
              :src="imageUrl(land)"
              alt=""
              class="h-full w-full object-contain"
              loading="lazy"
              referrerpolicy="no-referrer"
            >
          </MutantAnimationOverlay>
          <div v-else class="i-carbon-sprout text-3xl text-gray-300" />
        </div>

        <!-- 名称 -->
        <p class="mt-1 flex items-center justify-center gap-1 text-sm text-gray-900 font-medium dark:text-gray-100">
          <span class="truncate">{{ land.plantName || '空地' }}</span>
          <span
            v-if="Number(land.plantSize) > 1"
            class="flex-none rounded bg-amber-100 px-1 text-[11px] text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
          >2x2</span>
        </p>

        <!-- 剩余成熟倒计时 -->
        <p
          class="mt-0.5 flex items-center justify-center gap-1 text-xs"
          :class="Number(land.matureInSec) > 0 ? 'text-orange-600 dark:text-orange-300' : 'text-gray-400'"
        >
          <span class="i-carbon-time text-[12px]" />
          <span class="font-mono">{{ Number(land.matureInSec) > 0 ? formatRemain(land.matureInSec) : '—' }}</span>
        </p>

        <!-- 彩虹进度条：估算值，见 progressPercent。底槽加描边，否则浅色渐变末端看不出进度边界 -->
        <div
          v-if="showProgress(land)"
          class="mt-1.5 h-2 w-full overflow-hidden border border-gray-300/80 rounded-full bg-gray-100 dark:border-gray-600 dark:bg-gray-700"
          :title="`生长进度约 ${progressPercent(land)}%（按剩余成熟时间估算）`"
        >
          <div
            class="h-full rounded-full transition-[width] duration-500"
            :style="{ width: `${progressPercent(land)}%`, backgroundImage: PROGRESS_GRADIENT }"
          />
        </div>

        <!-- 状态图标预留固定高度；两侧都有内容时才在状态与变异之间画竖线。 -->
        <div class="mt-2 flex min-h-7 items-center justify-center gap-2">
          <div v-if="hasNeeds(land)" class="flex min-w-0 items-center justify-end gap-1">
            <span v-if="land.needWater" class="flex h-6 w-6 flex-none items-center justify-center rounded-full border border-sky-400 bg-white/70 text-sky-600 dark:bg-gray-900/60 dark:text-sky-300" title="需要浇水"><span class="i-carbon-rain-drop" /></span>
            <span v-if="land.needBug" class="flex h-6 w-6 flex-none items-center justify-center rounded-full border border-rose-400 bg-white/70 text-rose-600 dark:bg-gray-900/60 dark:text-rose-300" title="需要除虫">
              <svg class="h-4 w-4" viewBox="0 0 32 32" aria-hidden="true">
                <path fill="currentColor" d="M25 11h-3.1a7 7 0 0 0-2-2.3l2.3-3.1-1.6-1.2-2.6 3.5a7 7 0 0 0-4 0l-2.6-3.5-1.6 1.2 2.3 3.1a7 7 0 0 0-2 2.3H7v2h2.5a8 8 0 0 0-.2 2H5v2h4.3c.2 1 .6 2 1.2 2.8L7 25l1.5 1.3 3.7-4.2c1.1.8 2.4 1.2 3.8 1.2s2.7-.4 3.8-1.2l3.7 4.2L25 25l-3.5-5.2c.6-.8 1-1.8 1.2-2.8H27v-2h-4.3a8 8 0 0 0-.2-2H25v-2Zm-9-2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z" />
                <circle cx="16" cy="14" r="1.4" fill="currentColor" />
                <circle cx="16" cy="18" r="1.4" fill="currentColor" />
              </svg>
            </span>
            <span v-if="land.needWeed" class="flex h-6 w-6 flex-none items-center justify-center rounded-full border border-emerald-400 bg-white/70 text-emerald-600 dark:bg-gray-900/60 dark:text-emerald-300" title="需要除草"><span class="i-carbon-sprout" /></span>
          </div>
          <span v-if="hasNeeds(land) && mutants(land).length" class="h-5 border-l border-gray-400/70 dark:border-gray-500" />
          <div v-if="mutants(land).length" class="flex min-w-0 items-center justify-start gap-1">
            <span
              v-for="effect in mutants(land)"
              :key="`${land.id}-${effect.id}`"
              :title="mutantTitle(effect)"
              class="flex h-6 w-6 flex-none items-center justify-center overflow-hidden rounded-full border border-purple-400 bg-white/70 dark:bg-gray-900/60"
            >
              <img v-if="mutantIconUrl(effect)" :src="mutantIconUrl(effect)" alt="" class="h-4 w-4 object-contain" loading="lazy" referrerpolicy="no-referrer">
              <span v-else class="i-carbon-star text-purple-600" />
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
