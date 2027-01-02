/**
 * 餐厅菜品桌面包围盒裁剪、官方比例锚点与镜头自适应纯函数（零 DOM / Vue 依赖，可直接单测）。
 *
 * 官方 Prefab `map/furnitureView/ClientRstDishPlate` 与 `table_1111` 贴图实测参数：
 * - `OFFICIAL_TABLE_SPRITE_W`: 桌板 `table_1111.png` 官方原始宽度 212px（高度 183px）
 * - `MAIN_DISH_BOX_W`: 主餐（kind=1）在官方 `ClientRstDishPlate` 中的显示框边长 `baseWidth = 110`
 * - `SIDE_DRINK_BOX_W`: 配餐/饮料（kind=2）在官方 `ClientRstDishPlate` 中的显示框边长 `drinkBaseWidth = 130`
 * - `DISH_FRAME_SIZE`: 本地 450 张菜品图统一原图画布尺寸 `150×150`
 * - `TABLE_SURFACE_Y_RATIO`: `table_1111.png` 上桌面菱形中心垂直归一化坐标（实测 0.283~0.291，取 0.29）
 */

export const OFFICIAL_TABLE_SPRITE_W = 212
export const MAIN_DISH_BOX_W = 110
export const SIDE_DRINK_BOX_W = 130
export const DISH_FRAME_SIZE = 150
export const TABLE_SURFACE_Y_RATIO = 0.29

export const DISH_WIDTH_TO_TW = Number(((MAIN_DISH_BOX_W / OFFICIAL_TABLE_SPRITE_W) * (98 / DISH_FRAME_SIZE)).toFixed(3))
export const DISH_MAX_TO_TABLE_PART_WIDTH = 0.58
export const TABLE_HEIGHT_TO_TW = 0.62
export const DISH_SEAT_Y_OFFSET_TO_TH = 0.08
export const DISH_BBOX_ALPHA_THRESHOLD = 16
export const DISH_CROP_PADDING_PX = 2
export const CAMERA_FIT_PADDING_RATIO = 0.88

export interface DishContentBbox {
  x: number
  y: number
  w: number
  h: number
}

export const DEFAULT_DISH_BBOX: DishContentBbox = {
  x: 45,
  y: 38,
  w: 60,
  h: 76,
}

export interface DishPlacementRect {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}

/**
 * 将带大面积透明边的 150×150 菜品图按真实非透明包围盒裁剪并等比缩放绘制：
 * - 源裁剪框为 `bbox` 外扩 2px（钳制在 `[0, imgWidth] × [0, imgHeight]` 内）；
 * - 保证可见菜品内容宽度严格等于 `targetContentWidthPx`；
 * - 保证可见菜品水平中心精确落在 `anchorX`，盘底（`bbox.y + bbox.h`）精确落在 `anchorY`。
 */
export function computeDishPlacement(
  bbox: DishContentBbox,
  anchorX: number,
  anchorY: number,
  targetContentWidthPx: number,
  imgWidth = 150,
  imgHeight = 150,
): DishPlacementRect {
  const safeW = Math.max(1, Number(bbox.w) || DEFAULT_DISH_BBOX.w)
  const safeH = Math.max(1, Number(bbox.h) || DEFAULT_DISH_BBOX.h)
  const safeImgW = Math.max(1, Number(imgWidth) || 150)
  const safeImgH = Math.max(1, Number(imgHeight) || 150)
  const targetW = Math.max(1, Number(targetContentWidthPx) || 24)
  const k = targetW / safeW

  const sx = Math.max(0, Math.floor(bbox.x - DISH_CROP_PADDING_PX))
  const sy = Math.max(0, Math.floor(bbox.y - DISH_CROP_PADDING_PX))
  const sRight = Math.min(safeImgW, Math.ceil(bbox.x + safeW + DISH_CROP_PADDING_PX))
  const sBottom = Math.min(safeImgH, Math.ceil(bbox.y + safeH + DISH_CROP_PADDING_PX))
  const sw = Math.max(1, sRight - sx)
  const sh = Math.max(1, sBottom - sy)

  const dw = sw * k
  const dh = sh * k

  const contentCenterInCropX = (bbox.x + safeW / 2) - sx
  const contentBottomInCropY = (bbox.y + safeH) - sy
  const dx = anchorX - contentCenterInCropX * k
  const dy = anchorY - contentBottomInCropY * k

  return { sx, sy, sw, sh, dx, dy, dw, dh }
}

export interface TablePartRect {
  left: number
  top: number
  width: number
  height: number
}

export interface TablePartLike extends TablePartRect {
  image?: string
  layer?: string
  flipX?: boolean
  src?: string
}

function getPartImageKey(part: TablePartLike): string {
  const rawImage = String(part?.image || '').trim().toLowerCase()
  if (rawImage)
    return rawImage
  const rawSrc = String(part?.src || '').trim()
  if (!rawSrc)
    return ''
  const file = rawSrc.split('/').pop() || ''
  return file.replace(/\.[^.]+$/, '').toLowerCase()
}

function pickLargestPart<T extends TablePartLike>(parts: T[]): T | null {
  if (!parts.length)
    return null
  let best = parts[0]!
  let bestArea = best.width * best.height
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!
    const area = p.width * p.height
    if (area > bestArea) {
      bestArea = area
      best = p
    }
  }
  return best
}

/**
 * 从桌椅组合部件中准确选出桌板部件：
 * 1. 优先返回 `image` 以 `table` 开头的部件（不受 `layer === 'back' | 'front'` 影响）；
 * 2. 若无 `table` 前缀，排除 `chair` / `seat` / `backrest` 后取面积最大者；
 * 3. 若均不匹配则回退面积最大部件；空数组返回 `null`。
 */
export function resolveTabletopPart<T extends TablePartLike>(parts: T[]): T | null {
  if (!Array.isArray(parts) || parts.length === 0)
    return null
  const valid = parts.filter(p => p && p.width > 0 && p.height > 0)
  if (!valid.length)
    return null

  const tableParts = valid.filter(p => getPartImageKey(p).startsWith('table'))
  if (tableParts.length > 0)
    return pickLargestPart(tableParts)

  const nonChairParts = valid.filter((p) => {
    const name = getPartImageKey(p)
    return !name.startsWith('chair') && !name.startsWith('seat') && !name.startsWith('backrest')
  })
  if (nonChairParts.length > 0)
    return pickLargestPart(nonChairParts)

  return pickLargestPart(valid)
}

/**
 * 从出餐台组合部件中选出台面部件：
 * 优先返回 `image`（或文件名）以 `counter` 开头的部件（不受 `layer` 限制，多件时取面积最大者），
 * 若无匹配则回退面积最大部件；空数组返回 `null`。
 */
export function resolveCountertopPart<T extends TablePartLike>(parts: T[]): T | null {
  if (!Array.isArray(parts) || parts.length === 0)
    return null
  const valid = parts.filter(p => p && p.width > 0 && p.height > 0)
  if (!valid.length)
    return null

  const counterParts = valid.filter(p => getPartImageKey(p).startsWith('counter'))
  if (counterParts.length > 0)
    return pickLargestPart(counterParts)

  return pickLargestPart(valid)
}

/**
 * 按官方 `ClientRstDishPlate` 比例计算单件桌面主餐或饮料的锚点与可见内容目标宽度：
 * - `main`（主餐）：框宽 = `part.width * (110 / 212)`，落在桌面菱形中心略偏左；
 * - `drink`（饮料）：框宽 = `part.width * (130 / 212)`，落在桌面菱形中心右前方，与主餐并排不重叠。
 */
export function computeTableDishItemAnchor(
  kind: 'main' | 'drink',
  bbox: DishContentBbox,
  part: TablePartRect,
): { anchorX: number, anchorY: number, targetContentWidthPx: number } {
  const safeW = Math.max(1, Number(part.width) || OFFICIAL_TABLE_SPRITE_W)
  const safeH = Math.max(1, Number(part.height) || 183)
  const boxPx = safeW * (kind === 'main'
    ? MAIN_DISH_BOX_W / OFFICIAL_TABLE_SPRITE_W
    : SIDE_DRINK_BOX_W / OFFICIAL_TABLE_SPRITE_W)
  const scaleK = boxPx / DISH_FRAME_SIZE
  const bboxW = Math.max(1, Number(bbox?.w) || DEFAULT_DISH_BBOX.w)
  const targetContentWidthPx = Math.max(4, bboxW * scaleK)

  const diamondCx = part.left + safeW * 0.5
  const diamondCy = part.top + safeH * TABLE_SURFACE_Y_RATIO
  if (kind === 'drink') {
    return {
      anchorX: diamondCx + safeW * 0.18,
      anchorY: diamondCy + safeH * 0.05,
      targetContentWidthPx,
    }
  }
  return {
    anchorX: diamondCx - safeW * 0.12,
    anchorY: diamondCy + safeH * 0.04,
    targetContentWidthPx,
  }
}

/**
 * 兼容旧调用的桌面正中锚点计算（默认返回桌面菱形中心 `v = 0.29` 与官方主餐比例基准宽）。
 */
export function computeTableDishAnchor(
  part: TablePartRect,
  tw: number,
  surfaceYRatio = TABLE_SURFACE_Y_RATIO,
): { anchorX: number, anchorY: number, targetContentWidthPx: number } {
  const safeW = Math.max(1, Number(part.width) || 60)
  const safeH = Math.max(1, Number(part.height) || 60)
  const ratio = Number.isFinite(surfaceYRatio) ? surfaceYRatio : TABLE_SURFACE_Y_RATIO
  const anchorX = part.left + safeW * 0.5
  const anchorY = part.top + safeH * ratio
  const officialMainW = safeW * (MAIN_DISH_BOX_W / OFFICIAL_TABLE_SPRITE_W) * (98 / DISH_FRAME_SIZE)
  const targetContentWidthPx = Math.max(8, Math.min(safeW * DISH_MAX_TO_TABLE_PART_WIDTH, officialMainW || tw * 0.5))
  return { anchorX, anchorY, targetContentWidthPx }
}

export interface CameraContentBox {
  width: number
  height: number
  centerX: number
  centerY: number
}

export interface FitCameraTransform {
  scale: number
  offsetX: number
  offsetY: number
  fitScale: number
}

/**
 * 镜头自适应缩放与平移纯函数：
 * 在宽画布（我的餐厅铺满）与半栏/窄屏画布（好友餐厅）下，均将整间餐厅主体饱满居中展示。
 */
export function computeFitCameraTransform(
  box: CameraContentBox,
  viewW: number,
  viewH: number,
  zoom = 1,
  panX = 0,
  panY = 0,
  paddingRatio = CAMERA_FIT_PADDING_RATIO,
): FitCameraTransform {
  const safeW = Math.max(1, Number(viewW) || 360)
  const safeH = Math.max(1, Number(viewH) || 480)
  const safeBoxW = Math.max(1, Number(box.width) || 200)
  const safeBoxH = Math.max(1, Number(box.height) || 200)
  const safePadding = Number.isFinite(paddingRatio) && paddingRatio > 0 ? paddingRatio : CAMERA_FIT_PADDING_RATIO
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1

  const fitScale = Math.max(0.15, Math.min(safeW / safeBoxW, safeH / safeBoxH) * safePadding)
  const scale = fitScale * safeZoom
  const offsetX = safeW / 2 - box.centerX * scale + (Number.isFinite(panX) ? panX : 0)
  const offsetY = safeH / 2 - box.centerY * scale + (Number.isFinite(panY) ? panY : 0)

  return { scale, offsetX, offsetY, fitScale }
}
