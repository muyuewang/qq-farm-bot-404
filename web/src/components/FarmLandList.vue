<script setup lang="ts">
import { computed } from 'vue'
import MutantAnimationOverlay from '@/components/MutantAnimationOverlay.vue'

const props = defineProps<{
  lands: any[]
  /** 卡片密度：默认 4×6 大卡片、平铺（不限列数）。 */
  size?: 'default' | 'tile'
}>()

/** 两种布局的网格类必须写成字面量，否则 UnoCSS 扫描不到。 */
const GRID_CLASS = {
  default: 'grid grid-cols-[repeat(2,minmax(0,300px))] justify-center gap-3 sm:grid-cols-[repeat(4,minmax(0,300px))]',
  tile: 'grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2',
}

const IMAGE_BOX_CLASS = { default: 'h-20', tile: 'h-12' }
const IMAGE_CLASS = { default: 'h-20 w-20', tile: 'h-12 w-12' }
const NAME_CLASS = { default: 'text-base', tile: 'text-sm' }

const sizeKey = computed(() => props.size || 'default')

const STATUS_LABEL: Record<string, string> = {
  harvestable: '可收获',
  stealable: '可采摘',
  harvested: '已成熟',
  growing: '生长中',
  dead: '已枯萎',
  empty: '空地',
  locked: '未解锁',
}

const STATUS_CLASS: Record<string, string> = {
  harvestable: 'bg-orange-50 text-orange-600 dark:bg-orange-950/40 dark:text-orange-300',
  stealable: 'bg-purple-50 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300',
  harvested: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300',
  growing: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300',
  dead: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
  empty: 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400',
  locked: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300',
}

/** 土地等级名称与官方 LandLevel.json 对齐（1..6）。 */
const LAND_LEVEL_NAMES = ['普通土地', '红土地', '黑土地', '金土地', '紫晶土地', '蓝晶土地']

/** 卡片底色跟随土地等级，顺序与 LAND_LEVEL_NAMES 一一对应。 */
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

function statusClass(land: any) {
  return STATUS_CLASS[String(land?.status || '')] || STATUS_CLASS.empty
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
  if (status === 'harvestable')
    return '可收获'
  if (status === 'dead')
    return '已枯萎'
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

function levelName(land: any) {
  const level = Math.max(1, Number(land?.level) || 1)
  return LAND_LEVEL_NAMES[level - 1] || `Lv.${level} 土地`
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

function isGrowing(land: any) {
  return String(land?.status || '') === 'growing'
}

function seasonText(land: any) {
  const total = Number(land?.totalSeason) || 1
  if (total <= 1)
    return '季 1/1'
  return `季 ${Number(land?.currentSeason) || 1}/${total}`
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!rows.length" class="rounded-lg bg-gray-50 px-6 py-10 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
      暂无土地数据
    </div>

    <!-- 卡片宽度有上限并整体居中：窗口拉宽时不再把每张卡拉成长条；平铺模式铺满可用宽度 -->
    <div v-else :class="GRID_CLASS[sizeKey]">
      <div
        v-for="land in rows"
        :key="land.id"
        class="flex flex-col border rounded-xl p-2.5 transition-shadow duration-150 hover:shadow-md hover:ring-1 hover:ring-black/5 dark:hover:ring-white/10"
        :class="cardClass(land)"
      >
        <!-- 顶部：地块编号 + 当前生长阶段 -->
        <div class="flex items-start justify-between gap-1">
          <span class="flex items-center gap-1 text-xs text-gray-400 font-mono">
            <span class="i-carbon-grid text-[13px]" />
            {{ land.id }}
          </span>
          <span class="flex-none rounded bg-black/5 px-1 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
            {{ stageText(land) }}
          </span>
        </div>

        <!-- 作物图：变异特效与场景视图共用同一套动画层 -->
        <div class="mt-1.5 flex items-center justify-center" :class="IMAGE_BOX_CLASS[sizeKey]">
          <MutantAnimationOverlay
            v-if="imageUrl(land)"
            :effects="mutants(land)"
            :class="IMAGE_CLASS[sizeKey]"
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
        <p class="mt-1 flex items-center justify-center gap-1 text-gray-900 font-medium dark:text-gray-100" :class="NAME_CLASS[sizeKey]">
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

        <!-- 土地等级 + 季 -->
        <p class="mt-1.5 flex items-center justify-center gap-1.5 text-[12px] text-gray-600 dark:text-gray-300">
          <span class="rounded bg-amber-50 px-1 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">{{ levelName(land) }}</span>
          <span class="text-gray-400">{{ seasonText(land) }}</span>
        </p>

        <!-- 标签：需求 / 变异 / 状态（自家地块不显示偷取相关标签） -->
        <div class="mt-1.5 min-h-9 flex flex-wrap content-start items-start justify-center gap-1 text-[11px]">
          <span v-if="land.needWater" class="rounded-full bg-sky-50 px-1.5 py-0.5 text-sky-600 dark:bg-sky-950/40 dark:text-sky-300">需要浇水</span>
          <span v-if="land.needWeed" class="rounded-full bg-emerald-50 px-1.5 py-0.5 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300">需要除草</span>
          <span v-if="land.needBug" class="rounded-full bg-rose-50 px-1.5 py-0.5 text-rose-600 dark:bg-rose-950/40 dark:text-rose-300">需要除虫</span>
          <span
            v-for="effect in mutants(land)"
            :key="`${land.id}-${effect.id}`"
            :title="mutantTitle(effect)"
            class="inline-flex items-center gap-0.5 rounded-full bg-purple-50 px-1.5 py-0.5 text-purple-600 dark:bg-purple-950/40 dark:text-purple-300"
          >
            <img
              v-if="mutantIconUrl(effect)"
              :src="mutantIconUrl(effect)"
              alt=""
              class="h-3 w-3 object-contain"
              loading="lazy"
              referrerpolicy="no-referrer"
            >
            {{ effect.name }}
          </span>
          <span
            v-if="!isGrowing(land)"
            class="rounded-full px-1.5 py-0.5"
            :class="statusClass(land)"
          >{{ statusLabel(land) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
