import skinCatalogRaw from '../data/restaurantFurnitureSkinCatalog.json' with { type: 'json' }
import mapConfigRaw from '../data/restaurantMapConfig.json' with { type: 'json' }

export const OFFICIAL_CELL_W = 216
export const OFFICIAL_CELL_H = 108
export const OFFICIAL_TW = OFFICIAL_CELL_W / 2
export const OFFICIAL_TH = OFFICIAL_CELL_H / 2
export const OFFICIAL_WALL_HEIGHT_RATIO = 365 / OFFICIAL_TW
export const STREET_BACKGROUND_SRC = '/restaurant-assets/ui/street-background.png'

export interface SkinPartSpec {
  image: string
  layer?: 'back' | 'front'
  flipX?: boolean
  anchor: [number, number]
  cell?: [number, number]
  offset?: [number, number]
  size: [number, number]
}

export interface SkinVariantSpec {
  dirs: number[]
  body?: SkinPartSpec
  parts?: SkinPartSpec[]
}

export interface SkinCatalogEntry {
  footprint: [number, number]
  sortPriority?: number
  variants: SkinVariantSpec[]
}

export interface SkinCatalogFile {
  version: number
  skins: Record<string, SkinCatalogEntry>
}

export interface IsoGridLike {
  cx: number
  cy: number
  tw: number
  th: number
  mid: number
}

export interface ResolvedSkinPart {
  key: string
  image: string
  src: string
  layer: 'back' | 'front'
  flipX: boolean
  worldCell: [number, number]
  left: number
  top: number
  width: number
  height: number
  leftPct: number
  topPct: number
  widthPct: number
  heightPct: number
  relLeftPct: number
  relTopPct: number
  relWidthPct: number
  relHeightPct: number
}

export interface ResolvedDecorSprite {
  skinId: string
  footprint: [number, number]
  sortPriority: number
  boxLeft: number
  boxTop: number
  boxWidth: number
  boxHeight: number
  leftPct: number
  topPct: number
  widthPct: number
  heightPct: number
  parts: ResolvedSkinPart[]
}

export interface ResolvedSurfaceTileSpec {
  skinId: string
  image: string
  src: string
  flipX: boolean
  width: number
  height: number
  anchorX: number
  anchorY: number
  offsetX: number
  offsetY: number
}

const SKIN_CATALOG = skinCatalogRaw as unknown as SkinCatalogFile

// 官方 RestaurantFurniture.json 中多等级默认皮肤表（桌椅 / 灶台 Lv.1~5）
const MULTI_LEVEL_DEFAULT_SKINS: Record<number, number[]> = {
  18010001: [180100010001, 180100010002, 180100010003, 180100010004, 180100010005],
  18020001: [180200010001, 180200010002, 180200010003, 180200010004, 180200010005],
}

export function getSkinCatalog(): SkinCatalogFile {
  return SKIN_CATALOG
}

export function hasSkinSpec(skinId: string | number): boolean {
  const key = String(skinId || '')
  return Boolean(key && SKIN_CATALOG.skins[key])
}

export function getSkinSpec(skinId: string | number): SkinCatalogEntry | null {
  const key = String(skinId || '')
  if (!key) return null
  return SKIN_CATALOG.skins[key] || null
}

/**
 * 解析家具在画布上应该展示的官方皮肤 ID（不修改原始 skinId）。
 * 优先级：显式 skinId > 后端解析的 displaySkinId > isSkin 时的 furnitureCfgId > 按 baseId + level 推导的默认皮肤。
 */
export interface DecorSkinItemLike {
  skinId?: number | string | null
  displaySkinId?: number | string | null
  baseId?: number | string | null
  furnitureCfgId?: number | string | null
  itemId?: number | string | null
  level?: number | string | null
  isSkin?: boolean
  [key: string]: any
}

export function resolveDisplaySkinId(item: DecorSkinItemLike | null | undefined): string {
  if (!item) return ''
  const rawSkin = Number(item.skinId || 0)
  if (rawSkin > 0 && hasSkinSpec(rawSkin)) return String(rawSkin)

  const displaySkin = Number(item.displaySkinId || 0)
  if (displaySkin > 0 && hasSkinSpec(displaySkin)) return String(displaySkin)

  const cfgId = Number(item.furnitureCfgId || item.itemId || 0)
  if (cfgId > 0 && hasSkinSpec(cfgId)) return String(cfgId)

  const baseId = Number(item.baseId || cfgId || 0)
  if (baseId > 0) {
    if (hasSkinSpec(baseId)) return String(baseId)
    const tiers = MULTI_LEVEL_DEFAULT_SKINS[baseId]
    if (tiers?.length) {
      const lv = Math.max(1, Math.round(Number(item.level) || 1))
      const idx = Math.min(tiers.length - 1, lv - 1)
      const tierSkin = String(tiers[idx])
      if (hasSkinSpec(tierSkin)) return tierSkin
    }
    const defaultSingle = `${baseId}0001`
    if (hasSkinSpec(defaultSingle)) return defaultSingle
  }
  return ''
}

export function resolveSkinVariant(spec: SkinCatalogEntry, direction: number): SkinVariantSpec | null {
  if (!spec?.variants?.length) return null
  const dir = Number(direction) || 1
  const exact = spec.variants.find(v => Array.isArray(v.dirs) && v.dirs.includes(dir))
  if (exact) return exact
  return spec.variants[0] || null
}

/**
 * 将官方目录中按 dir=1 定义的局部格子坐标 (cx, cy) 旋转映射到世界等距网格坐标 (wx, wy)。
 * 4 向旋转矩阵（与 Cocos 客户端及 1801/1808/1809/1810/1811 全部锚点严格一致）：
 * - dir=1 (0°):   (x + cx, y + cy)
 * - dir=2 (90°):  (x + (H - 1 - cy), y + cx)
 * - dir=3 (180°): (x + (W - 1 - cx), y + (H - 1 - cy))
 * - dir=4 (270°): (x + cy, y + (W - 1 - cx))
 */
export function mapLocalCellToWorld(
  x: number,
  y: number,
  fpW: number,
  fpH: number,
  direction: number,
  cx: number,
  cy: number,
): [number, number] {
  const dir = Number(direction) || 1
  switch (dir) {
    case 2:
      return [x + (fpH - 1 - cy), y + cx]
    case 3:
      return [x + (fpW - 1 - cx), y + (fpH - 1 - cy)]
    case 4:
      return [x + cy, y + (fpW - 1 - cx)]
    case 1:
    default:
      return [x + cx, y + cy]
  }
}

export function projectIsoCell(x: number, y: number, grid: IsoGridLike): { x: number, y: number } {
  return {
    x: grid.cx + (x - y) * grid.tw,
    y: grid.cy + (x + y - grid.mid) * grid.th,
  }
}

export function resolveDecorRenderParts(
  item: DecorSkinItemLike,
  pos: { zoneId?: number, x: number, y: number, direction: number },
  grid: IsoGridLike,
  stageW = 1000,
  stageH = 700,
): ResolvedDecorSprite | null {
  const skinId = resolveDisplaySkinId(item)
  if (!skinId) return null
  const spec = getSkinSpec(skinId)
  if (!spec) return null
  const dir = Number(pos?.direction || 1)
  const variant = resolveSkinVariant(spec, dir)
  if (!variant) return null

  const rawParts: Array<{ spec: SkinPartSpec, order: number }> = []
  let seq = 0
  if (variant.body) rawParts.push({ spec: variant.body, order: seq++ })
  if (Array.isArray(variant.parts)) {
    for (const part of variant.parts) {
      if (part) rawParts.push({ spec: part, order: seq++ })
    }
  }
  if (!rawParts.length) return null

  // 绘制顺序：back 层优先于 front 层，同层保持目录声明顺序
  rawParts.sort((a, b) => {
    const la = a.spec.layer === 'front' ? 1 : 0
    const lb = b.spec.layer === 'front' ? 1 : 0
    if (la !== lb) return la - lb
    return a.order - b.order
  })

  const scale = grid.tw / OFFICIAL_TW
  const fpW = Math.max(1, Number(spec.footprint?.[0] || 1))
  const fpH = Math.max(1, Number(spec.footprint?.[1] || 1))
  const originX = Number(pos.x || 0)
  const originY = Number(pos.y || 0)

  const computed = rawParts.map(({ spec: part }, index) => {
    const [cx, cy] = part.cell || [0, 0]
    const [wx, wy] = mapLocalCellToWorld(originX, originY, fpW, fpH, dir, cx, cy)
    const p = projectIsoCell(wx, wy, grid)
    const [ox, oy] = part.offset || [0, 0]
    // Cocos 坐标系 y 轴向上，屏幕坐标系 y 轴向下
    const anchorWorldX = p.x + ox * scale
    const anchorWorldY = p.y - oy * scale
    const width = part.size[0] * scale
    const height = part.size[1] * scale
    const ax = part.anchor[0]
    const ay = part.anchor[1]
    const flipX = Boolean(part.flipX)
    const effAx = flipX ? 1 - ax : ax
    const left = anchorWorldX - width * effAx
    const top = anchorWorldY - height * (1 - ay)
    const layer: 'back' | 'front' = part.layer === 'front' ? 'front' : 'back'
    return {
      key: `${skinId}-${part.image}-${layer}-${index}`,
      image: part.image,
      src: `/restaurant-assets/furniture-skins/${skinId}/${part.image}.png`,
      layer,
      flipX,
      worldCell: [wx, wy] as [number, number],
      left,
      top,
      width,
      height,
    }
  })

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const part of computed) {
    if (part.left < minX) minX = part.left
    if (part.top < minY) minY = part.top
    if (part.left + part.width > maxX) maxX = part.left + part.width
    if (part.top + part.height > maxY) maxY = part.top + part.height
  }
  const boxWidth = Math.max(1e-3, maxX - minX)
  const boxHeight = Math.max(1e-3, maxY - minY)

  const parts: ResolvedSkinPart[] = computed.map(part => ({
    ...part,
    leftPct: (part.left / stageW) * 100,
    topPct: (part.top / stageH) * 100,
    widthPct: (part.width / stageW) * 100,
    heightPct: (part.height / stageH) * 100,
    relLeftPct: ((part.left - minX) / boxWidth) * 100,
    relTopPct: ((part.top - minY) / boxHeight) * 100,
    relWidthPct: (part.width / boxWidth) * 100,
    relHeightPct: (part.height / boxHeight) * 100,
  }))

  return {
    skinId,
    footprint: [fpW, fpH],
    sortPriority: Number(spec.sortPriority || 0),
    boxLeft: minX,
    boxTop: minY,
    boxWidth,
    boxHeight,
    leftPct: (minX / stageW) * 100,
    topPct: (minY / stageH) * 100,
    widthPct: (boxWidth / stageW) * 100,
    heightPct: (boxHeight / stageH) * 100,
    parts,
  }
}

export function resolveFloorSurfaceSkin(skinId: string | number, grid: IsoGridLike): ResolvedSurfaceTileSpec | null {
  const resolved = hasSkinSpec(skinId) ? String(skinId) : '180400010001'
  const spec = getSkinSpec(resolved)
  const body = spec ? resolveSkinVariant(spec, 1)?.body : null
  if (!body) return null
  const scale = grid.tw / OFFICIAL_TW
  const [ox, oy] = body.offset || [0, 0]
  return {
    skinId: resolved,
    image: body.image,
    src: `/restaurant-assets/furniture-skins/${resolved}/${body.image}.png`,
    flipX: Boolean(body.flipX),
    width: body.size[0] * scale,
    height: body.size[1] * scale,
    anchorX: body.anchor[0],
    anchorY: body.anchor[1],
    offsetX: ox * scale,
    offsetY: oy * scale,
  }
}

export function resolveWallSurfaceSkin(
  skinId: string | number,
  side: 'right' | 'left',
  grid: IsoGridLike,
): ResolvedSurfaceTileSpec | null {
  const resolved = hasSkinSpec(skinId) ? String(skinId) : '180500010001'
  const spec = getSkinSpec(resolved)
  // 官方目录：dirs=[1] 贴东北右墙（zoneId=105），dirs=[2]（flipX=true）贴西北左墙（zoneId=106）
  const dir = side === 'right' ? 1 : 2
  const body = spec ? resolveSkinVariant(spec, dir)?.body : null
  if (!body) return null
  const scale = grid.tw / OFFICIAL_TW
  const [ox, oy] = body.offset || [0, 0]
  return {
    skinId: resolved,
    image: body.image,
    src: `/restaurant-assets/furniture-skins/${resolved}/${body.image}.png`,
    flipX: Boolean(body.flipX),
    width: body.size[0] * scale,
    height: body.size[1] * scale,
    anchorX: body.anchor[0],
    anchorY: body.anchor[1],
    offsetX: ox * scale,
    offsetY: oy * scale,
  }
}

export interface StreetBackgroundRect {
  src: string
  left: number
  top: number
  width: number
  height: number
  leftPct: number
  topPct: number
  widthPct: number
  heightPct: number
  scale: number
  anchorCell: [number, number]
  anchorScreenX: number
  anchorScreenY: number
  anchorRatioX: number
  anchorRatioY: number
}

interface OfficialMapConfigEntry {
  backgrounds?: string
  grid?: { tile_width?: number, tile_height?: number }
  anchor_cell?: { x?: number, y?: number }
  restaurant?: { x?: number, y?: number, cols?: number, rows?: number }
}

const OFFICIAL_MAP_CONFIG: OfficialMapConfigEntry = (
  Array.isArray(mapConfigRaw) ? mapConfigRaw[0] : mapConfigRaw
) as OfficialMapConfigEntry

/**
 * 街景底图相对官方原始配置的上移比例（相对背景图高度）：
 * 实测 14x14 餐厅在 street-background.png (1024x1024) 上，原始锚点 (40.48%) 会使后墙墙脚线
 * 顶点落在 y≈403.35，位于草坪边界 (y≈410.0) 上方约 6.6px（视觉压到马路路沿）；
 * 将街景底图整体上移 1.4% 高度（约 14.34 图像像素），使后墙墙脚线顶点落到 y≈417.69，
 * 处于草坪边界下方约 7.7 图像像素，让餐厅完整坐落于草坪内而不压马路。
 */
export const STREET_BG_SHIFT_UP_Y_RATIO = 0.014

/**
 * 按官方 RSTRestaurantMapConfig.json（initial_background:0:820:5000:5000、anchor_cell=(15,15)、
 * tile_width=218、tile_height=108）计算街景背景图在等距画布上的精确屏幕矩形，
 * 并应用 `STREET_BG_SHIFT_UP_Y_RATIO` 垂直偏移使后墙脚线完全落在草坪边界以内。
 */
export function computeStreetBackgroundRect(
  grid: IsoGridLike,
  stageW = 1000,
  stageH = 700,
): StreetBackgroundRect {
  const bgParts = String(OFFICIAL_MAP_CONFIG?.backgrounds || 'initial_background:0:820:5000:5000').split(':')
  const bgCenterWorldX = Number(bgParts[1] ?? 0)
  const bgCenterWorldY = Number(bgParts[2] ?? 820)
  const bgWorldW = Number(bgParts[3] ?? 5000)
  const bgWorldH = Number(bgParts[4] ?? 5000)

  const tileW = Number(OFFICIAL_MAP_CONFIG?.grid?.tile_width ?? 218)
  const tileH = Number(OFFICIAL_MAP_CONFIG?.grid?.tile_height ?? 108)
  const anchorX = Number(OFFICIAL_MAP_CONFIG?.anchor_cell?.x ?? 15)
  const anchorY = Number(OFFICIAL_MAP_CONFIG?.anchor_cell?.y ?? 15)
  const restX = Number(OFFICIAL_MAP_CONFIG?.restaurant?.x ?? 3)
  const restY = Number(OFFICIAL_MAP_CONFIG?.restaurant?.y ?? 3)

  const dx = restX - anchorX
  const dy = restY - anchorY
  const topCornerWorldX = (dx - dy) * (tileW / 2)
  const topCornerWorldY = -(dx + dy) * (tileH / 2)

  const scale = grid.tw / (tileW / 2)
  const width = bgWorldW * scale
  const height = bgWorldH * scale

  const topCornerScreen = projectIsoCell(restX, restY, grid)
  const bgCenterX = topCornerScreen.x + (bgCenterWorldX - topCornerWorldX) * scale
  const bgCenterY = topCornerScreen.y + (topCornerWorldY - bgCenterWorldY) * scale
  const left = bgCenterX - width / 2
  const top = bgCenterY - height / 2 - height * STREET_BG_SHIFT_UP_Y_RATIO

  return {
    src: STREET_BACKGROUND_SRC,
    left,
    top,
    width,
    height,
    leftPct: (left / stageW) * 100,
    topPct: (top / stageH) * 100,
    widthPct: (width / stageW) * 100,
    heightPct: (height / stageH) * 100,
    scale,
    anchorCell: [restX, restY],
    anchorScreenX: topCornerScreen.x,
    anchorScreenY: topCornerScreen.y,
    anchorRatioX: (topCornerScreen.x - left) / width,
    anchorRatioY: (topCornerScreen.y - top) / height,
  }
}
