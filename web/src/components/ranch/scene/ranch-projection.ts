import type { RanchSceneFacility } from '../../../utils/ranch'
import type { RanchCameraState } from './types'

export const RANCH_TILE_WIDTH = 256
export const RANCH_TILE_HEIGHT = 128
export const RANCH_HALF_TILE_W = RANCH_TILE_WIDTH / 2 // 128
export const RANCH_HALF_TILE_H = RANCH_TILE_HEIGHT / 2 // 64
export const BASE_ANIMAL_SCALE = 1.0
export const WALKER_BODY_SCALE = 1.5
export const MIN_ANIMAL_SCALE = 0.35
export const MAX_ANIMAL_SCALE = 4.0

export interface WorldPoint {
  x: number
  y: number
}

export interface TilePoint {
  col: number
  row: number
}

/** 等距瓦片坐标 (col, row) → 世界像素坐标 (x, y)（Y 轴向下）。 */
export function tileToWorld(col: number, row: number): WorldPoint {
  return {
    x: (col - row) * RANCH_HALF_TILE_W,
    y: (col + row) * RANCH_HALF_TILE_H,
  }
}

/** 世界像素坐标 (x, y) → 等距瓦片坐标 (col, row)（tileToWorld 精确逆变换）。 */
export function worldToTile(x: number, y: number): TilePoint {
  const halfSum = y / RANCH_HALF_TILE_H
  const halfDiff = x / RANCH_HALF_TILE_W
  return {
    col: (halfSum + halfDiff) / 2,
    row: (halfSum - halfDiff) / 2,
  }
}

/** 设施占地菱形中心在世界坐标系下的原点。 */
export function facilityOriginWorld(
  facility: Pick<RanchSceneFacility, 'positionX' | 'positionY' | 'width' | 'height'>,
): WorldPoint {
  const w = Math.max(1, Number(facility.width) || 1)
  const h = Math.max(1, Number(facility.height) || 1)
  const centerCol = (Number(facility.positionX) || 0) + w / 2
  const centerRow = (Number(facility.positionY) || 0) + h / 2
  return tileToWorld(centerCol, centerRow)
}

/**
 * 建筑等距绘制深度：返回越小越靠后（先画），越大越靠前（后画）。
 * 与占地中心的世界 Y 严格一致，便于和散步的闪耀动物按脚底世界 Y 交错排序。
 */
export function computeFacilityDepth(
  facility: Pick<RanchSceneFacility, 'positionX' | 'positionY' | 'width' | 'height'>,
): number {
  return facilityOriginWorld(facility).y
}

/**
 * 动物绘制缩放：BASE_ANIMAL_SCALE * stageScale * (scaleBp / 10000)，夹紧在 [0.35, 4.0]。
 */
export function computeAnimalScale(
  stageScale: number,
  scaleBp: number,
  extraMultiplier = 1,
): number {
  const s = Number.isFinite(stageScale) && stageScale > 0 ? stageScale : 1
  const bp = Number.isFinite(scaleBp) && scaleBp > 0 ? scaleBp : 10000
  const m = Number.isFinite(extraMultiplier) && extraMultiplier > 0 ? extraMultiplier : 1
  const raw = BASE_ANIMAL_SCALE * s * (bp / 10000) * m
  return Math.min(MAX_ANIMAL_SCALE, Math.max(MIN_ANIMAL_SCALE, raw))
}

/**
 * 官方 Spine 骨架的 `y = 0` 即脚底地面原点：直接把地面点 `groundScreenY` 作为 `anchorY` 传入 `drawSpineActor`，
 * 不再叠加 `minY * scale` 偏移，避免动物浮空或下陷。
 */
export function computeGroundAnchorY(groundScreenY: number): number {
  return groundScreenY
}

/**
 * 兼容导出：沿用官方地面原点锚定（直接返回 `groundScreenY`）。
 */
export function computeAnimalFootAnchorY(
  groundScreenY: number,
  _boundsMinY = 0,
  _scale = 1,
): number {
  return computeGroundAnchorY(groundScreenY)
}

/**
 * 计算栏舍动物头顶气泡中心 Y（世界/屏幕坐标系 Y 轴向下）：
 * 以成年骨架实测高度 `adultHeight * scale` 估算动物头顶位置，再上移 `headOffsetY`（默认 80px），
 * 使 `bgH = 135` 的气泡底光下缘（`headY + 67.5`）落在头顶上方约 12.5px，不遮挡动物脸部。
 */
export function computeAnimalBubbleHeadY(
  groundY: number,
  adultHeight: number,
  scale: number,
  headOffsetY = 80,
): number {
  const h = Number.isFinite(adultHeight) && adultHeight > 0 ? adultHeight : 100
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  return groundY - Math.max(70, h * s) - headOffsetY
}

export function worldToScreen(
  worldX: number,
  worldY: number,
  camera: RanchCameraState,
): WorldPoint {
  return {
    x: worldX * camera.scale + camera.offsetX,
    y: worldY * camera.scale + camera.offsetY,
  }
}

export function screenToWorld(
  screenX: number,
  screenY: number,
  camera: RanchCameraState,
): WorldPoint {
  const safeScale = Number.isFinite(camera.scale) && camera.scale > 0 ? camera.scale : 1
  return {
    x: (screenX - camera.offsetX) / safeScale,
    y: (screenY - camera.offsetY) / safeScale,
  }
}

/**
 * 计算初始适配镜头：覆盖所有设施包围盒（无设施时回退完整网格中心），
 * 始终返回有限正缩放和平移，绝不产生 NaN。
 */
export function computeInitialCamera(
  facilities: ReadonlyArray<Pick<RanchSceneFacility, 'positionX' | 'positionY' | 'width' | 'height'>>,
  viewportWidth: number,
  viewportHeight: number,
  gridWidth = 25,
  gridHeight = 25,
): RanchCameraState {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 800
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 600

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  if (facilities.length > 0) {
    for (const f of facilities) {
      const origin = facilityOriginWorld(f)
      const padX = Math.max(260, (Math.max(1, f.width || 3) * RANCH_HALF_TILE_W) * 0.85)
      const padTop = 360
      const padBottom = 220
      if (origin.x - padX < minX) minX = origin.x - padX
      if (origin.x + padX > maxX) maxX = origin.x + padX
      if (origin.y - padTop < minY) minY = origin.y - padTop
      if (origin.y + padBottom > maxY) maxY = origin.y + padBottom
    }
  }
  else {
    const gw = Math.max(1, gridWidth || 25)
    const gh = Math.max(1, gridHeight || 25)
    const corners = [
      tileToWorld(0, 0),
      tileToWorld(gw, 0),
      tileToWorld(0, gh),
      tileToWorld(gw, gh),
    ]
    for (const pt of corners) {
      if (pt.x < minX) minX = pt.x
      if (pt.x > maxX) maxX = pt.x
      if (pt.y < minY) minY = pt.y
      if (pt.y > maxY) maxY = pt.y
    }
  }

  const worldW = Math.max(600, maxX - minX)
  const worldH = Math.max(450, maxY - minY)
  const padRatio = 0.92
  const scale = Math.min(1.15, Math.max(0.14, Math.min((vw * padRatio) / worldW, (vh * padRatio) / worldH)))
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2

  return {
    scale,
    offsetX: vw / 2 - centerX * scale,
    offsetY: vh / 2 - centerY * scale,
  }
}

/** 仅 Ctrl/Cmd + 滚轮缩放画布，普通滚轮直接放行滚动页面。 */
export function shouldWheelZoom(event: { ctrlKey?: boolean, metaKey?: boolean }): boolean {
  return Boolean(event.ctrlKey || event.metaKey)
}
