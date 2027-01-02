import type { RanchSceneFacility, RanchSceneLayout } from '../../../utils/ranch.ts'
import type { RanchBubbleHitBox, RanchHitTarget, RanchSimAnimalState, RanchSimWalkerState } from './types.ts'
import { facilityOriginWorld, tileToWorld, worldToTile } from './ranch-projection.ts'

/** 气泡绘制与命中尺寸（对照官方 UnitBubble.prefab 131×140 / Icon 125×125 比例） */
export const BUBBLE_DRAW_METRICS = {
  bgW: 126,
  bgH: 135,
  iconSize: 104,
  iconOffsetY: -2,
  fallbackRadius: 36,
  hideBgIconSize: 86,
  pillOffsetY: 56,
  pillHeight: 26,
  pillFontPx: 20,
  hitRadius: 54,
  hideBgHitRadius: 42,
  hideBgHitRx: 46,
  hideBgHitRy: 60,
  hideBgHitOffsetY: 14,
  animalHeadOffsetY: 80,
} as const

export interface SpriteLayerOffset {
  cx: number
  cy: number
  w: number
  h: number
}

export interface PenEllipse {
  cx: number
  cy: number
  rx: number
  ry: number
}

export interface PenLayoutSpec {
  grass: SpriteLayerOffset
  fenceBack: SpriteLayerOffset
  house: SpriteLayerOffset
  fenceFront: SpriteLayerOffset
  wander: PenEllipse
  houseBlock: PenEllipse
  bubbleAnchor: { x: number, y: number }
  mosquitoOrbit: { cx: number, cy: number, rx: number, ry: number }
}

/** 已由官方 prefab 核验的 5×5 窝（coop）视觉拼装与游走椭圆 */
export const COOP_LAYOUT: PenLayoutSpec = {
  grass: { cx: 41.014, cy: -4.194, w: 999, h: 475 },
  fenceBack: { cx: 8.871, cy: -27.404, w: 951, h: 506 },
  house: { cx: -60.141, cy: -136.620, w: 257 * 1.1, h: 220 * 1.1 },
  fenceFront: { cx: -1.59, cy: 79.09, w: 930, h: 295 },
  wander: { cx: 25, cy: -5, rx: 335, ry: 130 },
  houseBlock: { cx: -60, cy: -115, rx: 100, ry: 68 },
  bubbleAnchor: { x: -20, y: -235 },
  mosquitoOrbit: { cx: 0, cy: -10, rx: 200, ry: 95 },
}

/** 已由官方 prefab 核验的 5×5 棚（shed）视觉拼装与游走椭圆 */
export const SHED_LAYOUT: PenLayoutSpec = {
  grass: { cx: 2.976, cy: -4.977, w: 923, h: 476 },
  fenceBack: { cx: 8.871, cy: -27.404, w: 951, h: 506 },
  house: { cx: -3.659, cy: -266.117, w: 365, h: 305 },
  fenceFront: { cx: -1.8, cy: 79, w: 930, h: 295 },
  wander: { cx: 15, cy: -5, rx: 335, ry: 135 },
  houseBlock: { cx: -5, cy: -205, rx: 175, ry: 85 },
  bubbleAnchor: { x: 0, y: -415 },
  mosquitoOrbit: { cx: 0, cy: -10, rx: 200, ry: 95 },
}

export const BUILDING_SPRITE_OFFSETS = {
  main: { cx: 2.206, cy: -96.251, w: 743, h: 567, bubble: { x: 0, y: -375 } },
  lab: { cx: 3.477, cy: -103.083, w: 475, h: 387, bubble: { x: 0, y: -265 } },
  board: { cx: 0, cy: -80, w: 121, h: 157, bubble: { x: 0, y: -170 } },
  grassMachine: { bubble: { x: 0, y: -250 } },
} as const

export function getPenLayoutSpec(kind: 'coop' | 'shed', width = 5): PenLayoutSpec {
  const base = kind === 'shed' ? SHED_LAYOUT : COOP_LAYOUT
  const factor = width > 0 && width !== 5 ? width / 5 : 1
  if (factor === 1)
    return base
  const scaleSprite = (s: SpriteLayerOffset): SpriteLayerOffset => ({
    cx: s.cx * factor,
    cy: s.cy * factor,
    w: s.w * factor,
    h: s.h * factor,
  })
  const scaleEllipse = (e: PenEllipse): PenEllipse => ({
    cx: e.cx * factor,
    cy: e.cy * factor,
    rx: e.rx * factor,
    ry: e.ry * factor,
  })
  return {
    grass: scaleSprite(base.grass),
    fenceBack: scaleSprite(base.fenceBack),
    house: scaleSprite(base.house),
    fenceFront: scaleSprite(base.fenceFront),
    wander: scaleEllipse(base.wander),
    houseBlock: scaleEllipse(base.houseBlock),
    bubbleAnchor: { x: base.bubbleAnchor.x * factor, y: base.bubbleAnchor.y * factor },
    mosquitoOrbit: {
      cx: base.mosquitoOrbit.cx * factor,
      cy: base.mosquitoOrbit.cy * factor,
      rx: base.mosquitoOrbit.rx * factor,
      ry: base.mosquitoOrbit.ry * factor,
    },
  }
}

export function isPointInEllipse(x: number, y: number, e: PenEllipse, eps = 1e-6): boolean {
  const dx = (x - e.cx) / e.rx
  const dy = (y - e.cy) / e.ry
  return dx * dx + dy * dy <= 1 + eps
}

export function isPointStrictlyInEllipse(x: number, y: number, e: PenEllipse, eps = 1e-6): boolean {
  const dx = (x - e.cx) / e.rx
  const dy = (y - e.cy) / e.ry
  return dx * dx + dy * dy < 1 - eps
}

/** 判点是否落在合法栏舍游走区域内：在游走椭圆内且不在房屋排除椭圆内。 */
export function isPointInWanderArea(x: number, y: number, spec: PenLayoutSpec): boolean {
  return isPointInEllipse(x, y, spec.wander) && !isPointStrictlyInEllipse(x, y, spec.houseBlock)
}

/** 把点夹紧到合法栏舍游走区域内（保证不出椭圆且不穿进房屋）。 */
export function clampPointToWanderArea(x: number, y: number, spec: PenLayoutSpec): { x: number, y: number } {
  let px = x
  let py = y
  // 1. 先夹进外椭圆
  const wdx = (px - spec.wander.cx) / spec.wander.rx
  const wdy = (py - spec.wander.cy) / spec.wander.ry
  const wDist = Math.hypot(wdx, wdy)
  if (wDist > 0.98) {
    const k = 0.98 / wDist
    px = spec.wander.cx + (px - spec.wander.cx) * k
    py = spec.wander.cy + (py - spec.wander.cy) * k
  }
  // 2. 若在房屋排除椭圆内，沿中心向外推到边界外
  if (isPointStrictlyInEllipse(px, py, spec.houseBlock)) {
    let hdx = (px - spec.houseBlock.cx) / spec.houseBlock.rx
    let hdy = (py - spec.houseBlock.cy) / spec.houseBlock.ry
    const hDist = Math.hypot(hdx, hdy)
    if (hDist < 1e-5) {
      hdx = 0
      hdy = 1
    }
    else {
      hdx /= hDist
      hdy /= hDist
    }
    px = spec.houseBlock.cx + hdx * spec.houseBlock.rx * 1.04
    py = spec.houseBlock.cy + hdy * spec.houseBlock.ry * 1.04
    // 再夹回外椭圆
    const wdx2 = (px - spec.wander.cx) / spec.wander.rx
    const wdy2 = (py - spec.wander.cy) / spec.wander.ry
    const wDist2 = Math.hypot(wdx2, wdy2)
    if (wDist2 > 0.98) {
      const k = 0.98 / wDist2
      px = spec.wander.cx + (px - spec.wander.cx) * k
      py = spec.wander.cy + (py - spec.wander.cy) * k
    }
  }
  // 最终安全兜底：取游走椭圆下方空旷点
  if (!isPointInWanderArea(px, py, spec)) {
    px = spec.wander.cx
    py = spec.wander.cy + spec.wander.ry * 0.45
  }
  return { x: px, y: py }
}

/** 在栏舍游走区域内采样目标点，最多尝试 12 次尽量与相邻动物保持 minSpacing 间距。 */
export function sampleWanderTarget(
  spec: PenLayoutSpec,
  neighbors: ReadonlyArray<{ x: number, y: number }>,
  rng: () => number,
  minSpacing = 45,
): { x: number, y: number } {
  let best = { x: spec.wander.cx, y: spec.wander.cy + spec.wander.ry * 0.35 }
  let bestScore = -1
  for (let attempt = 0; attempt < 12; attempt++) {
    const angle = rng() * Math.PI * 2
    const radius = Math.sqrt(rng()) * 0.92
    const cx = spec.wander.cx + Math.cos(angle) * spec.wander.rx * radius
    const cy = spec.wander.cy + Math.sin(angle) * spec.wander.ry * radius
    if (!isPointInWanderArea(cx, cy, spec))
      continue
    let minDist = Number.POSITIVE_INFINITY
    for (const n of neighbors) {
      const d = Math.hypot(cx - n.x, cy - n.y)
      if (d < minDist) minDist = d
    }
    if (minDist >= minSpacing)
      return { x: cx, y: cy }
    if (minDist > bestScore) {
      bestScore = minDist
      best = { x: cx, y: cy }
    }
  }
  return clampPointToWanderArea(best.x, best.y, spec)
}

function stableHash(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

/** 根据 hazard.id 确定性计算便便在栏舍游走椭圆内的固定落点，避免刷新乱跳。 */
export function computeDungLocalPos(hazardId: string, index: number, spec: PenLayoutSpec): { x: number, y: number } {
  const h1 = stableHash(`${hazardId}:a:${index}`)
  const h2 = stableHash(`${hazardId}:r:${index}`)
  const angle = h1 * Math.PI * 2
  const r = (0.28 + h2 * 0.56)
  const rawX = spec.wander.cx + Math.cos(angle) * spec.wander.rx * r
  const rawY = spec.wander.cy + Math.sin(angle) * spec.wander.ry * r
  return clampPointToWanderArea(rawX, rawY, spec)
}

/**
 * 命中测试（世界坐标）：
 * 优先级：掉落礼包角标 > 闪耀 walker >（聚焦栏舍内的）单只动物 > 设施（优先 worldToTile 逆算格坐标匹配） > 空白。
 */
/** 栏舍稳定排序：窝（coop）在前、棚（shed）在后，同类再按坐标/等级/ID 排序。 */
export function sortPenFacilities<T extends Pick<RanchSceneFacility, 'kind' | 'positionX' | 'positionY' | 'level' | 'id'>>(
  facilities: ReadonlyArray<T>,
): T[] {
  const kindRank = (k: string) => (k === 'coop' ? 0 : k === 'shed' ? 1 : 2)
  return [...facilities].sort((a, b) =>
    kindRank(a.kind) - kindRank(b.kind)
    || (a.positionX - b.positionX)
    || (a.positionY - b.positionY)
    || (b.level - a.level)
    || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }),
  )
}

export function hitTestScene(
  worldX: number,
  worldY: number,
  layout: RanchSceneLayout | null,
  options: {
    focusedFacilityId: string | null
    animals: ReadonlyArray<RanchSimAnimalState>
    walkers: ReadonlyArray<RanchSimWalkerState>
    mode?: 'self' | 'friend'
  },
): RanchHitTarget | null {
  if (!layout)
    return null

  const isSelfMode = (options.mode ?? 'self') === 'self'

  // 1. 闪耀动物掉落礼包角标（仅自家可领奖的 walker 命中，优先级最高）
  if (isSelfMode) {
    for (const w of options.walkers) {
      if (w.walker.canClaimReward !== false && w.walker.pendingGifts > 0) {
        const badgeX = w.worldX + 52
        const badgeY = w.worldY - 168
        if (Math.hypot(worldX - badgeX, worldY - badgeY) <= 36) {
          return { kind: 'decor-gift', walkerSlot: w.walker.slot, walkerKey: w.key }
        }
      }
    }
  }

  // 2. 闪耀 walker 本体
  for (let i = options.walkers.length - 1; i >= 0; i--) {
    const w = options.walkers[i]!
    if (Math.abs(worldX - w.worldX) <= 72 && worldY >= w.worldY - 180 && worldY <= w.worldY + 24) {
      return { kind: 'walker', walkerSlot: w.walker.slot, walkerKey: w.key }
    }
  }

  // 3. 聚焦栏舍内的单只动物（按前排优先反向遍历）
  if (options.focusedFacilityId) {
    const facility = layout.facilities.find(f => f.id === options.focusedFacilityId)
    if (facility) {
      const origin = facilityOriginWorld(facility)
      const penAnimals = options.animals
        .filter(a => a.facilityId === facility.id)
        .sort((a, b) => b.localY - a.localY)
      for (const a of penAnimals) {
        const ax = origin.x + a.localX
        const ay = origin.y + a.localY
        const scale = Math.max(0.7, Math.min(2.2, (a.animal.stageScale || 1) * ((a.animal.scaleBp || 10000) / 10000)))
        const halfW = 48 * scale
        const topH = 96 * scale
        if (Math.abs(worldX - ax) <= halfW && worldY >= ay - topH && worldY <= ay + 18) {
          return { kind: 'animal', facilityId: facility.id, animalKey: a.key, animalId: a.animal.id }
        }
      }
    }
  }

  // 4. 设施命中：优先通过 worldToTile 逆算格坐标
  const tile = worldToTile(worldX, worldY)
  const gx = Math.floor(tile.col)
  const gy = Math.floor(tile.row)

  // 4a. 先用 cell.occupiedBy 精确匹配
  const cell = layout.cells.find(c => c.x === gx && c.y === gy)
  if (cell && cell.occupiedBy && cell.occupiedBy !== '0') {
    const byOcc = layout.facilities.find(f => f.id === cell.occupiedBy || f.occupiedCellIds.includes(cell.id))
    if (byOcc)
      return { kind: 'facility', facilityId: byOcc.id }
  }

  // 4b. 再按设施 [positionX, positionX + width) × [positionY, positionY + height) 矩形匹配
  for (let i = layout.facilities.length - 1; i >= 0; i--) {
    const f = layout.facilities[i]!
    const w = Math.max(1, f.width || 1)
    const h = Math.max(1, f.height || 1)
    if (gx >= f.positionX && gx < f.positionX + w && gy >= f.positionY && gy < f.positionY + h) {
      return { kind: 'facility', facilityId: f.id }
    }
  }

  // 4c. 建筑立面（屋顶/气泡附近）轻量兜底命中
  for (let i = layout.facilities.length - 1; i >= 0; i--) {
    const f = layout.facilities[i]!
    const origin = facilityOriginWorld(f)
    const rx = Math.max(120, (f.width || 3) * 58)
    const topY = f.kind === 'shed' ? 320 : f.kind === 'main' ? 300 : 220
    if (Math.abs(worldX - origin.x) <= rx && worldY >= origin.y - topY && worldY <= origin.y + 80) {
      return { kind: 'facility', facilityId: f.id }
    }
  }

  return null
}

/**
 * 气泡命中测试（世界坐标）：遍历所有覆盖点击点的气泡框，返回距中心最近的一个（距离相等取后压入的顶层气泡），无命中返回 null。
 */
export function pickBubbleHit(
  boxes: ReadonlyArray<RanchBubbleHitBox>,
  wx: number,
  wy: number,
): RanchBubbleHitBox | null {
  let best: RanchBubbleHitBox | null = null
  let bestDistSq = Number.POSITIVE_INFINITY
  for (const box of boxes) {
    const dx = wx - box.cx
    const dy = wy - box.cy
    const inside = (box.rx !== undefined && box.ry !== undefined)
      ? (Math.abs(dx) <= box.rx && Math.abs(dy) <= box.ry)
      : (dx * dx + dy * dy <= box.r * box.r)
    if (!inside)
      continue
    const distSq = dx * dx + dy * dy
    if (distSq <= bestDistSq) {
      bestDistSq = distSq
      best = box
    }
  }
  return best
}

/** 供测试或渲染查询设施占地菱形四个顶点的世界坐标。 */
export function facilityFootprintDiamond(facility: Pick<RanchSceneFacility, 'positionX' | 'positionY' | 'width' | 'height'>) {
  const x = Number(facility.positionX) || 0
  const y = Number(facility.positionY) || 0
  const w = Math.max(1, Number(facility.width) || 1)
  const h = Math.max(1, Number(facility.height) || 1)
  return [
    tileToWorld(x, y),
    tileToWorld(x + w, y),
    tileToWorld(x + w, y + h),
    tileToWorld(x, y + h),
  ]
}
