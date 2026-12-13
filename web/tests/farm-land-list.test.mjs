import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8')
}

test('土地详情保留场景视图并记忆详情视图切换', () => {
  const panel = read('web/src/components/FarmPanel.vue')
  assert.match(panel, /import FarmLandList from '@\/components\/FarmLandList\.vue'/)
  // 原方案（FarmScene）必须仍在，切换只是加分支。
  assert.match(panel, /<FarmScene[\s\S]{0,200}@fertilize="handleLandFertilize"/)
  assert.match(panel, /v-if="viewMode === 'scene'"/)
  assert.match(panel, /<FarmLandList v-else :lands="lands" \/>/)
  assert.match(panel, /viewMode === 'scene' \? '详情' : '场景'/)
  assert.doesNotMatch(panel, /farm_land_card_size/)
  // 偏好落到 localStorage，键名固定，避免以后改名导致用户选择丢失。
  assert.match(panel, /const FARM_VIEW_STORAGE_KEY = 'farm_land_view'/)
  assert.match(panel, /localStorage\.setItem\(FARM_VIEW_STORAGE_KEY, viewMode\.value\)/)
  // 列表视图下 farmViewport 为 null，切回场景必须重新量宽。
  assert.match(panel, /watch\(viewMode,[\s\S]{0,120}nextTick\(updateFarmStageSize\)/)
})

test('土地列表按地块号排序并合并 2x2 从地块', () => {
  const list = read('web/src/components/FarmLandList.vue')
  assert.match(list, /filter\(land => land && !land\.occupiedByMaster\)/)
  assert.match(list, /sort\(\(a, b\) => Number\(a\.id\) - Number\(b\.id\)\)/)
})

test('土地详情固定使用自适应平铺卡片', () => {
  const list = read('web/src/components/FarmLandList.vue')
  assert.doesNotMatch(list, /const groups = computed/)
  assert.doesNotMatch(list, /group\.level/)
  assert.match(list, /repeat\(auto-fill,minmax\(190px,1fr\)\)/)
  assert.doesNotMatch(list, /repeat\(4,minmax\(0,300px\)\)/)
  // 纯展示，不提供任何操作入口。
  assert.doesNotMatch(list, /@click=/)
})

test('土地列表展示作物名称、图片、状态、阶段与剩余成熟', () => {
  const list = read('web/src/components/FarmLandList.vue')
  assert.match(list, /land\.plantName/)
  assert.match(list, /land\?\.plantImage \|\| land\?\.seedImage/)
  assert.match(list, /statusLabel\(land\)/)
  assert.match(list, /land\?\.phaseName/)
  assert.match(list, /formatRemain\(land\.matureInSec\)/)
  // 需求标签按游戏内说法：需要浇水 / 需要除草 / 需要除虫。
  assert.match(list, /需要浇水/)
  assert.match(list, /需要除草/)
  assert.match(list, /需要除虫/)
  assert.doesNotMatch(list, /缺水|缺草|缺虫/)
  // 变异图标的名称在悬浮提示中显示，图标 URL 由 effect.icon 拼出。
  assert.match(list, /v-for="effect in mutants\(land\)"/)
  assert.match(list, /land\?\.mutantEffects/)
  assert.match(list, /title="需要除虫">\s*<svg class="h-4 w-4" viewBox="0 0 32 32" aria-hidden="true">[\s\S]*?<circle cx="16" cy="18"/)
  assert.match(list, /justify-center gap-2/)
  assert.match(list, /justify-end gap-1/)
  assert.match(list, /justify-start gap-1/)
  assert.match(list, /:title="mutantTitle\(effect\)"/)
  assert.match(list, /function mutantIconUrl/)
  assert.match(list, /seed_images_named\/mutant\/\$\{icon\}\.png/)
  assert.match(list, /v-if="mutantIconUrl\(effect\)"/)
  assert.doesNotMatch(list, /effect\.image/)
  // 自家地块不显示「可偷」，成熟只标可收获。
  assert.doesNotMatch(list, /可偷/)
  assert.doesNotMatch(list, /stealableNow/)
  // 卡片样式：右上角显示生长阶段（不再是土地等级），48px 作物图 + 估算进度条。
  assert.match(list, /LAND_LEVEL_NAMES/)
  assert.match(list, /\{\{ stageText\(land\) \}\}/)
  assert.doesNotMatch(list, /Lv\.\{\{ Number\(land\.level\) \|\| 1 \}\}/)
  assert.match(list, /<MutantAnimationOverlay[\s\S]{0,150}class="h-12 w-12"/)
  assert.match(list, /progressPercent\(land\)/)
  assert.match(list, /PROGRESS_GRADIENT/)
  // 进度条底槽描边 + 卡片悬停高亮。
  assert.match(list, /border-gray-300\/80/)
  assert.match(list, /hover:shadow-md/)
  // 卡片底色跟随土地等级（普通/红/黑/金/紫晶/蓝晶）。
  assert.match(list, /LAND_LEVEL_CARD_CLASS/)
  assert.match(list, /:class="cardClass\(land\)"/)
  // 只看信息，不暴露操作入口。
  assert.doesNotMatch(list, /@click=/)
})

test('列表视图的变异作物复用场景动画层', () => {
  const list = read('web/src/components/FarmLandList.vue')
  assert.match(list, /import MutantAnimationOverlay from '@\/components\/MutantAnimationOverlay\.vue'/)
  assert.match(list, /<MutantAnimationOverlay[\s\S]{0,120}:effects="mutants\(land\)"/)

  const overlay = read('web/src/components/MutantAnimationOverlay.vue')
  // 与 LandCard 同一套判定：id 或 icon 命中即生效。
  assert.match(overlay, /has\(5, 'golden'\)/)
  assert.match(overlay, /has\(1, 'frozen'\)/)
  assert.match(overlay, /has\(4, 'moist'\)/)
  assert.match(overlay, /has\(12, 'lightning'\)/)
  assert.match(overlay, /OfficialCrystalMutation/)
  // 动画本身要在，且尊重系统减弱动效设置。
  assert.match(overlay, /@keyframes mv-golden-glow/)
  assert.match(overlay, /@keyframes mv-drop-fall/)
  assert.match(overlay, /prefers-reduced-motion/)
})

test('没有状态需求时不渲染状态组与分隔竖线', () => {
  const list = read('web/src/components/FarmLandList.vue')
  assert.match(list, /function hasNeeds\(land: any\)/)
  assert.match(list, /Boolean\(land\?\.needWater \|\| land\?\.needBug \|\| land\?\.needWeed\)/)
  // 状态组为空时整组隐藏；竖线只在状态与变异同时存在时出现，单独变异图标保持居中。
  assert.match(list, /<div v-if="hasNeeds\(land\)" class="flex min-w-0 items-center justify-end gap-1">/)
  assert.match(list, /v-if="hasNeeds\(land\) && mutants\(land\)\.length"/)
  assert.doesNotMatch(list, /v-if="mutants\(land\)\.length" class="h-5 border-l/)
})
