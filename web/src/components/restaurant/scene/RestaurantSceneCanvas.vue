<script setup lang="ts">
import type { DishContentBbox, TablePartRect } from './dish-layout'
import type {
  DoorFrameRect,
  RestaurantSceneSnapshot,
  RoomBounds,
  SimCounterDishProp,
  SimTableDishProp,
  SimTrashProp,
} from './restaurant-sim'
import type { SpineActorInstance } from '@/scene-core/spine38'
import type { DecorBuffDisplay } from '@/utils/restaurant-career-display'
import type { IsoGridLike, ResolvedDecorSprite } from '@/utils/restaurant-decor-skin'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  resolveActorLayerBand,
  SCENE_LAYER_BAND,
  sortSceneRenderItems,
  WORLD_SUB_ORDER,
} from '@/scene-core/depth-sort'
import {
  CHAR_HEIGHT_TO_WALL_RATIO,
  computeCharacterScaleForWall,
  createSpineActorInstance,
  createSpineCanvasRenderer,
  drawSpineActor,
  loadSpineAsset,
  resolveSafeRoleAndSkin,
  setSpineActorAnimation,
  setSpineActorSkin,
  stepSpineActor,
} from '@/scene-core/spine38'
import {
  computeStreetBackgroundRect,
  OFFICIAL_WALL_HEIGHT_RATIO,
  projectIsoCell,
  resolveDecorRenderParts,
  resolveDisplaySkinId,
  resolveFloorSurfaceSkin,
  resolveWallSurfaceSkin,
} from '@/utils/restaurant-decor-skin'
import {
  computeDishPlacement,
  computeFitCameraTransform,
  computeTableDishItemAnchor,
  DEFAULT_DISH_BBOX,
  DISH_BBOX_ALPHA_THRESHOLD,
  resolveCountertopPart,
  resolveTabletopPart,
} from './dish-layout'
import {
  computeDoorCutoutPolygon,
  computeRoomBounds,
  getVisitPlacements,
  resolveAnimationForState,
  RestaurantSceneSim,
  selectDoorFrameRect,
  shouldWheelZoom,
} from './restaurant-sim'
import { computeSignNameLayout, computeSlantedSignTextLayout, isSignFurniture, selectSignBoardRect } from './sign-name-layout'

const props = withDefaults(defineProps<{
  visit: any
  mode?: 'friend' | 'self'
  loading?: boolean
  cleaningBusy?: boolean
  hudBuffs?: DecorBuffDisplay[]
}>(), {
  mode: 'friend',
  hudBuffs: () => [],
})

const emit = defineEmits<{
  (e: 'cleanTrash', trash: SimTrashProp): void
  (e: 'refresh'): void
}>()

const STAGE_W = 1000
const STAGE_H = 700
const MIN_FLOOR_COORD = 3
const FLOOR_BASE_ID = 18040001
const WALL_BASE_ID = 18050001
const DOOR_BASE_ID = 18060001
const MIN_ZOOM = 0.72
const MAX_ZOOM = 2.6

const containerRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const isSceneReady = ref(false)
const hoveredTrash = ref<SimTrashProp | null>(null)
const camera = ref({ zoom: 1, panX: 0, panY: 0 })

// 全局共享图片与菜品非透明包围盒缓存（避免切换好友或重绘时重复请求/扫描）
const imageCache = new Map<string, HTMLImageElement | 'loading' | 'error'>()
const dishBboxCache = new Map<string, DishContentBbox>()
const spineActorPool = new Map<string, SpineActorInstance>()
const spineLoadingKeys = new Set<string>()
const spineFailedRoles = new Set<string>()

const sim = new RestaurantSceneSim()
let spineRenderer: any = null
let wallOffscreenCanvas: HTMLCanvasElement | null = null
let rafId = 0
let lastFrameTs = 0
let isVisible = true
let isDocVisible = typeof document !== 'undefined' ? !document.hidden : true
let intersectionObserver: IntersectionObserver | null = null
let resizeObserver: ResizeObserver | null = null
let canvasCssW = 360
let canvasCssH = 480
let dpr = 1

interface TrashHitBox {
  trash: SimTrashProp
  cx: number
  cy: number
  radius: number
}
let lastTrashHitBoxes: TrashHitBox[] = []

// 指针交互（拖拽平移 + 双指缩放）
const activePointers = new Map<number, { x: number, y: number }>()
let dragState: { startX: number, startY: number, startPanX: number, startPanY: number, moved: boolean } | null = null
let pinchStartDist = 0
let pinchStartZoom = 1

function ensureImage(src: string): HTMLImageElement | null {
  if (!src)
    return null
  const existing = imageCache.get(src)
  if (existing instanceof HTMLImageElement)
    return existing
  if (existing === 'loading' || existing === 'error')
    return null
  imageCache.set(src, 'loading')
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    imageCache.set(src, img)
  }
  img.onerror = () => {
    imageCache.set(src, 'error')
  }
  img.src = src
  return null
}

function getDishContentBbox(src: string, img: HTMLImageElement): DishContentBbox {
  const cached = dishBboxCache.get(src)
  if (cached)
    return cached
  const natW = img.naturalWidth || img.width || 150
  const natH = img.naturalHeight || img.height || 150
  if (typeof document === 'undefined' || natW <= 0 || natH <= 0) {
    dishBboxCache.set(src, DEFAULT_DISH_BBOX)
    return DEFAULT_DISH_BBOX
  }
  try {
    const off = document.createElement('canvas')
    off.width = natW
    off.height = natH
    const octx = off.getContext('2d', { willReadFrequently: true })
    if (!octx) {
      dishBboxCache.set(src, DEFAULT_DISH_BBOX)
      return DEFAULT_DISH_BBOX
    }
    octx.clearRect(0, 0, natW, natH)
    octx.drawImage(img, 0, 0, natW, natH)
    const data = octx.getImageData(0, 0, natW, natH).data
    let minX = natW
    let minY = natH
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < natH; y++) {
      const rowOffset = y * natW * 4
      for (let x = 0; x < natW; x++) {
        if (data[rowOffset + x * 4 + 3]! > DISH_BBOX_ALPHA_THRESHOLD) {
          if (x < minX)
            minX = x
          if (x > maxX)
            maxX = x
          if (y < minY)
            minY = y
          if (y > maxY)
            maxY = y
        }
      }
    }
    const bbox: DishContentBbox = (maxX >= minX && maxY >= minY)
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : DEFAULT_DISH_BBOX
    dishBboxCache.set(src, bbox)
    return bbox
  }
  catch {
    dishBboxCache.set(src, DEFAULT_DISH_BBOX)
    return DEFAULT_DISH_BBOX
  }
}

function getBaseId(item: any): number {
  const b = Number(item?.baseId || 0)
  if (b > 0)
    return b
  return Number(item?.furnitureCfgId || item?.itemId || 0)
}

function isSurfaceFurniture(item: any): boolean {
  const base = getBaseId(item)
  const type = String(item?.furnitureType || '')
  return base === FLOOR_BASE_ID || base === WALL_BASE_ID || type === '地板' || type === '墙纸'
}

function isCarpetFurniture(item: any): boolean {
  return Number(item?.furnitureTypeCode || item?.typeCode || 0) === 8
    || String(item?.furnitureType || '') === '地毯'
}

function isWallFurniture(item: any): boolean {
  const tc = Number(item?.furnitureTypeCode || item?.typeCode || 0)
  const zid = Number(item?.pos?.zoneId ?? item?.zoneId ?? 0)
  const type = String(item?.furnitureType || '')
  return tc === 5 || tc === 6 || tc === 10 || tc === 11 || zid === 105 || zid === 106 || type === '门' || type === '墙饰' || type === '门牌'
}

function isDoorFurniture(item: any): boolean {
  return getBaseId(item) === DOOR_BASE_ID
    || Number(item?.furnitureTypeCode || item?.typeCode || 0) === 6
    || String(item?.furnitureType || '') === '门'
}

const roomBounds = computed<RoomBounds>(() => computeRoomBounds(props.visit))

const gridMetrics = computed<IsoGridLike & { cols: number, rows: number, wallH: number }>(() => {
  const bounds = roomBounds.value
  const cols = Math.max(10, Math.min(26, bounds.maxX))
  const rows = Math.max(10, Math.min(26, bounds.maxY))
  const roomCols = cols - MIN_FLOOR_COORD + 1
  const roomRows = rows - MIN_FLOOR_COORD + 1
  const sumSpan = roomCols + roomRows
  const tw = Math.min(46, 940 / sumSpan, 650 / (sumSpan / 2 + OFFICIAL_WALL_HEIGHT_RATIO))
  const th = tw / 2
  const wallH = OFFICIAL_WALL_HEIGHT_RATIO * tw
  const mid = (2 * MIN_FLOOR_COORD + cols + rows) / 2
  const cx = STAGE_W / 2 - ((cols - rows) / 2) * tw
  const cy = STAGE_H / 2 + wallH / 2 + 4
  return { cols, rows, mid, cx, cy, tw, th, wallH }
})

/**
 * 计算场景有效内容包围盒（房间四角 + 墙顶 + 大门 + 室外街区行人走廊），
 * 用于竖屏/宽屏自适应构图，避免大面积绿色空边。
 */
const sceneContentBounds = computed(() => {
  const g = gridMetrics.value
  const b = roomBounds.value
  const topCorner = projectIsoCell(MIN_FLOOR_COORD, MIN_FLOOR_COORD, g)
  const rightCorner = projectIsoCell(g.cols, MIN_FLOOR_COORD, g)
  const leftCorner = projectIsoCell(MIN_FLOOR_COORD, g.rows, g)
  const bottomCorner = projectIsoCell(g.cols, g.rows, g)
  const streetPt = projectIsoCell(b.doorOutsideX, b.doorOutsideY, g)

  const minX = Math.min(leftCorner.x - g.tw, streetPt.x - g.tw * 1.4) - g.tw * 0.45
  const maxX = Math.max(rightCorner.x + g.tw, streetPt.x + g.tw * 1.4) + g.tw * 0.45
  const minY = Math.min(topCorner.y - g.th - g.wallH, streetPt.y - g.wallH * 0.7) - g.th * 1.6
  const maxY = Math.max(bottomCorner.y + g.th, streetPt.y + g.th * 1.2) + g.th * 0.9

  const width = Math.max(200, maxX - minX)
  const height = Math.max(200, maxY - minY)
  return {
    minX,
    maxX,
    minY,
    maxY,
    width,
    height,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  }
})

const activeSurfaceSkins = computed(() => {
  const furnitures = getVisitPlacements(props.visit)
  const covers = Array.isArray(props.visit?.layout?.covers) ? props.visit.layout.covers : []

  let floorSkin = '180400010001'
  let wallSkin = '180500010001'

  const floorItem = furnitures.find((f: any) => getBaseId(f) === FLOOR_BASE_ID || String(f?.furnitureType || '') === '地板')
  if (floorItem) {
    const resolved = resolveDisplaySkinId(floorItem)
    if (resolved)
      floorSkin = resolved
  }
  else {
    const floorCover = covers.find((c: any) => String(c?.itemId || '').startsWith(String(FLOOR_BASE_ID)))
    if (floorCover?.itemId) {
      const resolved = resolveDisplaySkinId({ skinId: floorCover.itemId, baseId: FLOOR_BASE_ID })
      if (resolved)
        floorSkin = resolved
    }
  }

  const wallItem = furnitures.find((f: any) => getBaseId(f) === WALL_BASE_ID || String(f?.furnitureType || '') === '墙纸')
  if (wallItem) {
    const resolved = resolveDisplaySkinId(wallItem)
    if (resolved)
      wallSkin = resolved
  }
  else {
    const wallCover = covers.find((c: any) => String(c?.itemId || '').startsWith(String(WALL_BASE_ID)))
    if (wallCover?.itemId) {
      const resolved = resolveDisplaySkinId({ skinId: wallCover.itemId, baseId: WALL_BASE_ID })
      if (resolved)
        wallSkin = resolved
    }
  }

  return { floorSkin, wallSkin }
})

interface ResolvedFurnitureRender {
  key: string
  simId: string
  item: any
  pos: { zoneId: number, x: number, y: number, direction: number }
  isWall: boolean
  isCarpet: boolean
  isDoor: boolean
  isSign: boolean
  sprite: ResolvedDecorSprite | null
}

const resolvedFurnitures = computed<ResolvedFurnitureRender[]>(() => {
  const furnitures = getVisitPlacements(props.visit)
  const g = gridMetrics.value
  const list: ResolvedFurnitureRender[] = []
  for (let i = 0; i < furnitures.length; i++) {
    const f = furnitures[i]
    if (isSurfaceFurniture(f))
      continue
    const rawPos = f?.pos || f
    const pos = {
      zoneId: Number(rawPos?.zoneId ?? f?.zoneId ?? 102),
      x: Number(rawPos?.x ?? f?.x ?? MIN_FLOOR_COORD),
      y: Number(rawPos?.y ?? f?.y ?? MIN_FLOOR_COORD),
      direction: Number(rawPos?.direction ?? f?.direction ?? 1),
    }
    const sprite = resolveDecorRenderParts(f, pos, g, STAGE_W, STAGE_H)
    const simId = String(f?.instanceId || f?.id || `f_${i}_${Math.round(pos.x)}_${Math.round(pos.y)}`)
    list.push({
      key: `furn_${f?.instanceId || i}_${pos.x}_${pos.y}`,
      simId,
      item: f,
      pos,
      isWall: isWallFurniture(f),
      isCarpet: isCarpetFurniture(f),
      isDoor: isDoorFurniture(f),
      isSign: isSignFurniture(f),
      sprite,
    })
  }
  return list
})

function getActiveDoorFrameRect(): DoorFrameRect | null {
  const door = resolvedFurnitures.value.find(rf => rf.isDoor && rf.sprite?.parts?.length)
  if (!door?.sprite)
    return null
  return selectDoorFrameRect(door.sprite.parts)
}

const hudInfo = computed(() => {
  const v = props.visit
  if (!v)
    return null
  const defaultTitle = props.mode === 'self' ? '我的餐厅' : `好友 #${v.gid || ''}`
  const name = String(v.info?.name || v.restaurantName || v.name || defaultTitle).trim()
  const level = Number(v.info?.level ?? v.level ?? 0)
  const cuisine = String(v.cuisineName || v.cuisine || '').trim()
  const decorScore = Number(v.decor?.score ?? v.decorScore ?? v.layout?.decorScore ?? 0)
  const hourlyIncome = Number(v.businessForecast?.coinPerHour ?? v.businessForecast?.hourlyIncome ?? v.businessForecast?.coinsPerHour ?? 0)
  const soldOutAt = Number(v.businessForecast?.sellOutAtMs ?? v.businessForecast?.soldOutAt ?? 0)
  let soldOutText = ''
  if (v.businessForecast?.soldOut) {
    soldOutText = '已售罄'
  }
  else if (soldOutAt > 0) {
    const targetMs = soldOutAt > 1e12 ? soldOutAt : soldOutAt * 1000
    const d = new Date(targetMs)
    const now = new Date()
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const sameDay = d.getFullYear() === now.getFullYear()
      && d.getMonth() === now.getMonth()
      && d.getDate() === now.getDate()
    soldOutText = sameDay ? `预计 ${hh}:${mm} 售罄` : `预计 ${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm} 售罄`
  }
  const trashCount = Array.isArray(v.social?.trashes) ? v.social.trashes.length : 0
  const learnerCount = Array.isArray(v.learners) ? v.learners.length : 0
  const canCleanTrash = props.mode === 'self'
    ? trashCount > 0
    : Boolean(v.social?.canCleanTrash && !v.hostType && trashCount > 0)
  return {
    name,
    level,
    cuisine,
    decorScore,
    hourlyIncome,
    soldOutText,
    trashCount,
    learnerCount,
    canCleanTrash,
    isBot: Boolean(v.hostType),
  }
})

function resetCamera() {
  camera.value = { zoom: 1, panX: 0, panY: 0 }
}

function zoomCameraBy(delta: number) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.value.zoom + delta))
  camera.value = { ...camera.value, zoom: Number(next.toFixed(2)) }
}

function retryFailedSpines() {
  spineFailedRoles.clear()
}

function ensureSpineInstance(actorKey: string, role: string, skin: string, roleGroup: string, preferredAnim: string) {
  const safe = resolveSafeRoleAndSkin(role, skin, roleGroup)
  if (spineFailedRoles.has(safe.role))
    return null
  const existing = spineActorPool.get(actorKey)
  if (existing && existing.role === safe.role) {
    return existing
  }
  if (spineLoadingKeys.has(actorKey))
    return null
  spineLoadingKeys.add(actorKey)
  loadSpineAsset(safe.role)
    .then(async (asset) => {
      const instance = await createSpineActorInstance(asset, safe.skin, preferredAnim, true)
      spineActorPool.set(actorKey, instance)
      isSceneReady.value = true
    })
    .catch((err) => {
      spineFailedRoles.add(safe.role)
      console.warn(`[RestaurantSceneCanvas] Spine asset fallback for "${safe.role}":`, err?.message || err)
    })
    .finally(() => {
      spineLoadingKeys.delete(actorKey)
    })
  return null
}

function getStageTransform() {
  return computeFitCameraTransform(
    sceneContentBounds.value,
    canvasCssW,
    canvasCssH,
    camera.value.zoom,
    camera.value.panX,
    camera.value.panY,
  )
}

function stageToCss(sx: number, sy: number) {
  const t = getStageTransform()
  return { x: sx * t.scale + t.offsetX, y: sy * t.scale + t.offsetY, scale: t.scale }
}

function drawFlippedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  left: number,
  top: number,
  width: number,
  height: number,
  flipX: boolean,
) {
  if (!flipX) {
    ctx.drawImage(img, left, top, width, height)
    return
  }
  ctx.save()
  ctx.translate(left + width, top)
  ctx.scale(-1, 1)
  ctx.drawImage(img, 0, 0, width, height)
  ctx.restore()
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

/**
 * 在离屏画布上绘制双侧墙面与墙纸，并用 `destination-out` 在真实门位置镂空出透视对齐的门洞，
 * 让门后方的真实街景自然透出（完全替代不透明的 `door-hole.png`）。
 */
function renderWallLayerWithDoorCutout(
  mainCtx: CanvasRenderingContext2D,
  g: IsoGridLike & { cols: number, rows: number, wallH: number },
  bounds: RoomBounds,
  startPt: { x: number, y: number },
  leftEnd: { x: number, y: number },
  rightEnd: { x: number, y: number },
) {
  if (typeof document === 'undefined')
    return
  if (!wallOffscreenCanvas) {
    wallOffscreenCanvas = document.createElement('canvas')
    wallOffscreenCanvas.width = STAGE_W
    wallOffscreenCanvas.height = STAGE_H
  }
  const wctx = wallOffscreenCanvas.getContext('2d')
  if (!wctx)
    return

  wctx.clearRect(0, 0, STAGE_W, STAGE_H)
  wctx.globalCompositeOperation = 'source-over'

  // 左墙底色
  wctx.fillStyle = '#a9be95'
  wctx.beginPath()
  wctx.moveTo(startPt.x, startPt.y - g.wallH)
  wctx.lineTo(leftEnd.x, leftEnd.y - g.wallH)
  wctx.lineTo(leftEnd.x, leftEnd.y)
  wctx.lineTo(startPt.x, startPt.y)
  wctx.closePath()
  wctx.fill()

  // 右墙底色
  wctx.fillStyle = '#92ab80'
  wctx.beginPath()
  wctx.moveTo(startPt.x, startPt.y - g.wallH)
  wctx.lineTo(rightEnd.x, rightEnd.y - g.wallH)
  wctx.lineTo(rightEnd.x, rightEnd.y)
  wctx.lineTo(startPt.x, startPt.y)
  wctx.closePath()
  wctx.fill()

  const leftWallSpec = resolveWallSurfaceSkin(activeSurfaceSkins.value.wallSkin, 'left', g)
  const rightWallSpec = resolveWallSurfaceSkin(activeSurfaceSkins.value.wallSkin, 'right', g)
  const wallBleed = 0.6

  if (leftWallSpec) {
    const img = ensureImage(leftWallSpec.src)
    if (img) {
      const w = leftWallSpec.width + wallBleed
      const h = leftWallSpec.height + wallBleed
      const effAx = leftWallSpec.flipX ? 1 - leftWallSpec.anchorX : leftWallSpec.anchorX
      for (let y = MIN_FLOOR_COORD; y <= g.rows; y++) {
        const p = projectIsoCell(2, y, g)
        const left = p.x + leftWallSpec.offsetX - w * effAx
        const top = p.y - leftWallSpec.offsetY - h * (1 - leftWallSpec.anchorY)
        drawFlippedImage(wctx, img, left, top, w, h, leftWallSpec.flipX)
      }
    }
  }
  if (rightWallSpec) {
    const img = ensureImage(rightWallSpec.src)
    if (img) {
      const w = rightWallSpec.width + wallBleed
      const h = rightWallSpec.height + wallBleed
      const effAx = rightWallSpec.flipX ? 1 - rightWallSpec.anchorX : rightWallSpec.anchorX
      for (let x = MIN_FLOOR_COORD; x <= g.cols; x++) {
        const p = projectIsoCell(x, 2, g)
        const left = p.x + rightWallSpec.offsetX - w * effAx
        const top = p.y - rightWallSpec.offsetY - h * (1 - rightWallSpec.anchorY)
        drawFlippedImage(wctx, img, left, top, w, h, rightWallSpec.flipX)
      }
    }
  }

  // 右墙轻柔侧光阴影
  wctx.fillStyle = 'rgba(54, 38, 22, 0.08)'
  wctx.beginPath()
  wctx.moveTo(startPt.x, startPt.y - g.wallH)
  wctx.lineTo(rightEnd.x, rightEnd.y - g.wallH)
  wctx.lineTo(rightEnd.x, rightEnd.y)
  wctx.lineTo(startPt.x, startPt.y)
  wctx.closePath()
  wctx.fill()

  // 使用 destination-out 沿真实门框贴图内侧开口镂空透明门洞（无门家具时自动回退几何推导）
  const doorFrameRect = getActiveDoorFrameRect()
  const doorGeo = computeDoorCutoutPolygon(bounds, g, projectIsoCell, doorFrameRect)

  wctx.save()
  wctx.globalCompositeOperation = 'destination-out'
  wctx.fillStyle = '#000'
  wctx.beginPath()
  wctx.moveTo(doorGeo.pBotA.x, doorGeo.pBotA.y)
  wctx.lineTo(doorGeo.pTopA.x, doorGeo.pTopA.y)
  wctx.quadraticCurveTo(doorGeo.pPeak.x, doorGeo.pPeak.y, doorGeo.pTopB.x, doorGeo.pTopB.y)
  wctx.lineTo(doorGeo.pBotB.x, doorGeo.pBotB.y)
  wctx.closePath()
  wctx.fill()
  wctx.restore()

  // 仅在无真实门皮肤兜底时绘制门洞边缘微弱木框高光
  if (!doorFrameRect) {
    wctx.save()
    wctx.globalCompositeOperation = 'source-over'
    wctx.strokeStyle = 'rgba(116, 82, 50, 0.45)'
    wctx.lineWidth = Math.max(1.5, g.tw * 0.06)
    wctx.beginPath()
    wctx.moveTo(doorGeo.pA.x, doorGeo.pA.y)
    wctx.lineTo(doorGeo.pTopA.x, doorGeo.pTopA.y)
    wctx.quadraticCurveTo(doorGeo.pPeak.x, doorGeo.pPeak.y, doorGeo.pTopB.x, doorGeo.pTopB.y)
    wctx.lineTo(doorGeo.pB.x, doorGeo.pB.y)
    wctx.stroke()
    wctx.restore()
  }

  mainCtx.drawImage(wallOffscreenCanvas, 0, 0)
}

function renderFrame(dtSec: number) {
  const canvas = canvasRef.value
  if (!canvas || !props.visit)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  sim.step(dtSec)
  const snap: RestaurantSceneSnapshot = sim.getSnapshot()
  const g = gridMetrics.value

  // 步进当前活跃 Spine 实例并清理过期顾客实例
  const activeActorIds = new Set<string>()
  for (const a of snap.actors) {
    activeActorIds.add(a.id)
    const inst = spineActorPool.get(a.id)
    if (inst) {
      const resolvedAnim = resolveAnimationForState(a.kind, a.state, a.facingDir, inst.animationNames)
      setSpineActorSkin(inst, a.skin || 'default')
      setSpineActorAnimation(inst, resolvedAnim.animName, resolvedAnim.loop)
      stepSpineActor(inst, dtSec)
    }
    else {
      const fallbackAnim = resolveAnimationForState(a.kind, a.state, a.facingDir)
      ensureSpineInstance(a.id, a.role, a.skin || 'default', a.kind, fallbackAnim.animName)
    }
    // 仅为处于灶台炒菜状态的厨师维护配套 chef_onlywok 锅/手/火焰骨骼实例（待命溢出厨师不叠锅）
    if (a.kind === 'chef' && a.state === 'cook') {
      const wokKey = `${a.id}__wok`
      activeActorIds.add(wokKey)
      const wokInst = spineActorPool.get(wokKey)
      if (wokInst) {
        setSpineActorSkin(wokInst, 'default')
        setSpineActorAnimation(wokInst, 'makeF_hand', true)
        stepSpineActor(wokInst, dtSec)
      }
      else {
        ensureSpineInstance(wokKey, 'chef_onlywok', 'default', 'chef', 'makeF_hand')
      }
    }
  }
  for (const s of snap.socialProps) {
    activeActorIds.add(s.id)
    const inst = spineActorPool.get(s.id)
    if (inst) {
      setSpineActorAnimation(inst, 'loop', true)
      stepSpineActor(inst, dtSec)
    }
    else {
      ensureSpineInstance(s.id, s.spineRole, 'default', 'social', 'loop')
    }
  }
  for (const key of [...spineActorPool.keys()]) {
    if (!activeActorIds.has(key))
      spineActorPool.delete(key)
  }

  // 清空并设置 DPR + 镜头变换（边缘草地底色对齐 street-background.png 外缘）
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = '#799f69'
  ctx.fillRect(0, 0, canvasCssW, canvasCssH)

  const tf = getStageTransform()
  ctx.translate(tf.offsetX, tf.offsetY)
  ctx.scale(tf.scale, tf.scale)

  // 1. 官方街景底图（直接按 computeStreetBackgroundRect 官方原尺寸与锚点绘制，与装修页 1:1 对齐马路）
  const bgRect = computeStreetBackgroundRect(g, STAGE_W, STAGE_H)
  const bgImg = ensureImage(bgRect.src)
  if (bgImg) {
    ctx.drawImage(bgImg, bgRect.left, bgRect.top, bgRect.width, bgRect.height)
  }

  // 2. 房间几何边界与地面平铺（后墙放入统一任务队列 WALL 层，使后墙外行人自然被后墙遮挡）
  const start = projectIsoCell(MIN_FLOOR_COORD, MIN_FLOOR_COORD, g)
  const startPt = { x: start.x, y: start.y - g.th }
  const endR = projectIsoCell(g.cols, MIN_FLOOR_COORD, g)
  const endL = projectIsoCell(MIN_FLOOR_COORD, g.rows, g)
  const frontB = projectIsoCell(g.cols, g.rows, g)
  const rightEnd = { x: endR.x + g.tw, y: endR.y }
  const leftEnd = { x: endL.x - g.tw, y: endL.y }
  const bottomEnd = { x: frontB.x, y: frontB.y + g.th }

  // 3. 地面底色兜底 + 官方地砖切片平铺
  ctx.fillStyle = '#f5e4be'
  ctx.beginPath()
  ctx.moveTo(startPt.x, startPt.y)
  ctx.lineTo(rightEnd.x, rightEnd.y)
  ctx.lineTo(bottomEnd.x, bottomEnd.y)
  ctx.lineTo(leftEnd.x, leftEnd.y)
  ctx.closePath()
  ctx.fill()

  const floorSpec = resolveFloorSurfaceSkin(activeSurfaceSkins.value.floorSkin, g)
  if (floorSpec) {
    const img = ensureImage(floorSpec.src)
    if (img) {
      const imgW = floorSpec.width + 0.6
      const imgH = floorSpec.height + 0.6
      for (let y = MIN_FLOOR_COORD; y <= g.rows; y++) {
        for (let x = MIN_FLOOR_COORD; x <= g.cols; x++) {
          const p = projectIsoCell(x, y, g)
          const imgX = p.x + floorSpec.offsetX - imgW * floorSpec.anchorX
          const imgY = p.y - floorSpec.offsetY - imgH * (1 - floorSpec.anchorY)
          ctx.drawImage(img, imgX, imgY, imgW, imgH)
        }
      }
    }
  }

  // 4. 构建统一深度排序绘制队列（墙后街区行人 -> 离屏后墙/墙饰 -> 地毯 -> 家具/角色/菜品 -> 气泡）
  interface RenderTask {
    id: string
    layerBand: number
    depth: number
    subOrder: number
    draw: () => void
  }

  const tasks: RenderTask[] = [
    {
      id: '__wall_layer_cutout__',
      layerBand: SCENE_LAYER_BAND.WALL,
      depth: -999,
      subOrder: 0,
      draw: () => {
        renderWallLayerWithDoorCutout(ctx, g, snap.bounds, startPt, leftEnd, rightEnd)
      },
    },
  ]

  // 按餐桌 simId 与出餐台 simId 预先分组菜品，直接跟随对应台面部件同一深度绘制
  const tableDishesByTableId = new Map<string, SimTableDishProp[]>()
  for (const td of snap.tableDishes) {
    const list = tableDishesByTableId.get(td.tableId)
    if (list)
      list.push(td)
    else
      tableDishesByTableId.set(td.tableId, [td])
  }
  const counterDishesByFurnitureId = new Map<string, SimCounterDishProp[]>()
  for (const cd of snap.counterDishes) {
    const list = counterDishesByFurnitureId.get(cd.counterFurnitureId)
    if (list)
      list.push(cd)
    else
      counterDishesByFurnitureId.set(cd.counterFurnitureId, [cd])
  }

  const drawTableDishesOnPart = (dishes: Array<{ kind: 'main' | 'drink', dishImg: string }> | undefined, partRect: TablePartRect) => {
    if (!dishes || dishes.length === 0)
      return
    const prepared: Array<{
      dishImg: HTMLImageElement
      bbox: DishContentBbox
      anchor: { anchorX: number, anchorY: number, targetContentWidthPx: number }
    }> = []
    for (const td of dishes) {
      const dishImg = ensureImage(td.dishImg)
      if (!dishImg)
        continue
      const bbox = getDishContentBbox(td.dishImg, dishImg)
      const anchor = computeTableDishItemAnchor(td.kind === 'drink' ? 'drink' : 'main', bbox, partRect)
      prepared.push({ dishImg, bbox, anchor })
    }
    if (prepared.length === 0)
      return
    prepared.sort((a, b) => a.anchor.anchorY - b.anchor.anchorY)
    for (const item of prepared) {
      ctx.save()
      ctx.fillStyle = 'rgba(80, 50, 20, 0.13)'
      ctx.beginPath()
      ctx.ellipse(
        item.anchor.anchorX,
        item.anchor.anchorY,
        item.anchor.targetContentWidthPx * 0.45,
        item.anchor.targetContentWidthPx * 0.14,
        0,
        0,
        Math.PI * 2,
      )
      ctx.fill()
      const rect = computeDishPlacement(
        item.bbox,
        item.anchor.anchorX,
        item.anchor.anchorY,
        item.anchor.targetContentWidthPx,
        item.dishImg.naturalWidth || 150,
        item.dishImg.naturalHeight || 150,
      )
      ctx.drawImage(item.dishImg, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh)
      ctx.restore()
    }
  }

  // 家具（拆分为 back/front 部件参与与角色真实前后穿插）
  const shopName = String(props.visit?.info?.name || '').trim()
  let signNameDrawn = false
  for (const rf of resolvedFurnitures.value) {
    if (rf.sprite) {
      const fp = rf.sprite.footprint
      const baseDepth = (rf.pos.x + (fp[0] - 1) * 0.5) + (rf.pos.y + (fp[1] - 1) * 0.5)
      const tableDishes = tableDishesByTableId.get(rf.simId)
      const counterDishes = counterDishesByFurnitureId.get(rf.simId)
      const tabletopPart = tableDishes?.length ? resolveTabletopPart(rf.sprite.parts) : null
      const countertopPart = counterDishes?.length ? resolveCountertopPart(rf.sprite.parts) : null
      let maxPartDepth = baseDepth
      for (const part of rf.sprite.parts) {
        const partDepth = rf.isCarpet
          ? baseDepth
          : (part.worldCell[0] + part.worldCell[1])
        if (partDepth > maxPartDepth)
          maxPartDepth = partDepth
        const band = rf.isWall
          ? SCENE_LAYER_BAND.WALL
          : rf.isCarpet
            ? SCENE_LAYER_BAND.CARPET_SHADOW
            : SCENE_LAYER_BAND.WORLD_SORTED
        const sub = part.layer === 'front'
          ? WORLD_SUB_ORDER.FURNITURE_FRONT
          : WORLD_SUB_ORDER.FURNITURE_BACK
        tasks.push({
          id: `${rf.key}_${part.key}`,
          layerBand: band,
          depth: partDepth + rf.sprite.sortPriority * 0.01,
          subOrder: sub,
          draw: () => {
            const img = ensureImage(part.src)
            if (img) {
              drawFlippedImage(ctx, img, part.left, part.top, part.width, part.height, part.flipX)
              if (part === tabletopPart && tableDishes?.length) {
                drawTableDishesOnPart(tableDishes, part)
              }
              if (part === countertopPart && counterDishes?.length) {
                drawTableDishesOnPart(counterDishes, part)
              }
            }
          },
        })
      }
      if (rf.isSign && shopName && !signNameDrawn) {
        const signPart = selectSignBoardRect(rf.sprite.parts)
        const signLayout = signPart ? computeSlantedSignTextLayout(signPart, shopName) : null
        if (signLayout) {
          signNameDrawn = true
          tasks.push({
            id: `${rf.key}_sign_name`,
            layerBand: rf.isWall ? SCENE_LAYER_BAND.WALL : SCENE_LAYER_BAND.WORLD_SORTED,
            depth: maxPartDepth + rf.sprite.sortPriority * 0.01 + 0.005,
            subOrder: WORLD_SUB_ORDER.FURNITURE_FRONT + 1,
            draw: () => {
              ctx.save()
              ctx.translate(signLayout.cx, signLayout.cy)
              ctx.transform(1, signLayout.skewY, 0, 1, 0, 0)
              ctx.font = `700 ${signLayout.fontSize}px ${signLayout.fontFamily}`
              ctx.textAlign = 'center'
              ctx.textBaseline = 'middle'
              ctx.fillStyle = signLayout.color
              ctx.fillText(signLayout.text, 0, 0, signLayout.maxWidth)
              ctx.restore()
            },
          })
        }
      }
    }
    else if (rf.item?.furnitureIcon) {
      const p = projectIsoCell(rf.pos.x, rf.pos.y, g)
      const size = g.tw * 1.85
      const tableDishes = tableDishesByTableId.get(rf.simId)
      const counterDishes = counterDishesByFurnitureId.get(rf.simId)
      tasks.push({
        id: `${rf.key}_fallback`,
        layerBand: rf.isWall ? SCENE_LAYER_BAND.WALL : SCENE_LAYER_BAND.WORLD_SORTED,
        depth: rf.pos.x + rf.pos.y,
        subOrder: WORLD_SUB_ORDER.FURNITURE_BACK,
        draw: () => {
          const img = ensureImage(rf.item.furnitureIcon)
          if (img) {
            ctx.drawImage(img, p.x - size / 2, p.y - size * 0.82, size, size)
            const fallbackRect = {
              left: p.x - g.tw,
              top: p.y - g.tw * 0.95,
              width: g.tw * 2,
              height: g.tw * 1.75,
            }
            if (tableDishes?.length) {
              drawTableDishesOnPart(tableDishes, fallbackRect)
            }
            if (counterDishes?.length) {
              drawTableDishesOnPart(counterDishes, fallbackRect)
            }
          }
        },
      })
      if (rf.isSign && shopName && !signNameDrawn) {
        const signLayout = computeSlantedSignTextLayout(
          {
            left: p.x - size / 2,
            top: p.y - size * 0.82,
            width: size,
            height: size * (191 / 230),
            flipX: Number(rf.pos.direction) === 3,
            src: String(rf.item.furnitureIcon || ''),
          },
          shopName,
        )
        if (signLayout) {
          signNameDrawn = true
          tasks.push({
            id: `${rf.key}_sign_name_fallback`,
            layerBand: rf.isWall ? SCENE_LAYER_BAND.WALL : SCENE_LAYER_BAND.WORLD_SORTED,
            depth: rf.pos.x + rf.pos.y + 0.005,
            subOrder: WORLD_SUB_ORDER.FURNITURE_FRONT + 1,
            draw: () => {
              ctx.save()
              ctx.translate(signLayout.cx, signLayout.cy)
              ctx.transform(1, signLayout.skewY, 0, 1, 0, 0)
              ctx.font = `700 ${signLayout.fontSize}px ${signLayout.fontFamily}`
              ctx.textAlign = 'center'
              ctx.textBaseline = 'middle'
              ctx.fillStyle = signLayout.color
              ctx.fillText(signLayout.text, 0, 0, signLayout.maxWidth)
              ctx.restore()
            },
          })
        }
      }
    }
  }

  // 无招牌家具时：在店门门楣上方墙面固定绘制木匾与店名，不随任何角色移动
  if (shopName && !signNameDrawn) {
    const doorGeo = computeDoorCutoutPolygon(snap.bounds, g, projectIsoCell, getActiveDoorFrameRect())
    const plaqueW = Math.max(78, Math.min(136, g.tw * 2.5))
    const plaqueH = 22
    const plaqueLeft = doorGeo.pPeak.x - plaqueW / 2
    const plaqueTop = doorGeo.pPeak.y - Math.max(14, g.wallH * 0.14) - plaqueH / 2
    const signLayout = computeSignNameLayout({ left: plaqueLeft, top: plaqueTop, width: plaqueW, height: plaqueH }, shopName)
    if (signLayout) {
      tasks.push({
        id: 'shop_sign_lintel_fallback',
        layerBand: SCENE_LAYER_BAND.WALL,
        depth: 999,
        subOrder: WORLD_SUB_ORDER.FURNITURE_FRONT + 2,
        draw: () => {
          ctx.save()
          drawRoundedRectPath(ctx, plaqueLeft, plaqueTop, plaqueW, plaqueH, 6)
          ctx.fillStyle = 'rgba(245, 226, 194, 0.94)'
          ctx.fill()
          ctx.lineWidth = 1.5
          ctx.strokeStyle = '#8c5a2b'
          ctx.stroke()
          ctx.font = `700 ${signLayout.fontSize}px ${signLayout.fontFamily}`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = signLayout.color
          ctx.fillText(signLayout.text, signLayout.x, signLayout.y, signLayout.maxWidth)
          ctx.restore()
        },
      })
    }
  }

  // 垃圾（官方真实贴图等比绘制 + 落地阴影 + 命中盒收集）
  const nextTrashHits: TrashHitBox[] = []
  for (const tr of snap.trashes) {
    const p = projectIsoCell(tr.x, tr.y, g)
    const baseH = Math.max(20, Math.min(34, g.tw * 0.68))
    const isHovered = hoveredTrash.value?.trashId === tr.trashId
    nextTrashHits.push({ trash: tr, cx: p.x, cy: p.y - baseH * 0.42, radius: Math.max(16, baseH * 0.68) })
    tasks.push({
      id: tr.id,
      layerBand: SCENE_LAYER_BAND.WORLD_SORTED,
      depth: tr.x + tr.y,
      subOrder: WORLD_SUB_ORDER.GROUND_PROP,
      draw: () => {
        const img = ensureImage(`/restaurant-assets/scene/trash-${tr.appearanceId}.png`)
        const natW = img?.naturalWidth || 48
        const natH = img?.naturalHeight || 48
        const aspect = natH > 0 ? natW / natH : 1
        const drawH = Math.max(18, Math.min(36, baseH * (natH / 48)))
        const drawW = drawH * aspect

        ctx.save()
        ctx.fillStyle = 'rgba(38, 28, 16, 0.22)'
        ctx.beginPath()
        ctx.ellipse(p.x, p.y + 1, Math.max(8, drawW * 0.44), Math.max(3.5, drawW * 0.17), 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()

        if (isHovered && hudInfo.value?.canCleanTrash) {
          ctx.save()
          const highlightR = Math.max(drawW, drawH) * 0.62
          ctx.beginPath()
          ctx.arc(p.x, p.y - drawH * 0.42, highlightR, 0, Math.PI * 2)
          ctx.fillStyle = 'rgba(255, 232, 140, 0.38)'
          ctx.fill()
          ctx.strokeStyle = '#f59e0b'
          ctx.lineWidth = 2
          ctx.stroke()
          ctx.restore()
        }
        if (img) {
          ctx.drawImage(img, p.x - drawW / 2, p.y - drawH + 3, drawW, drawH)
        }
      },
    })
  }
  lastTrashHitBoxes = nextTrashHits

  // 社交道具 / 花篮（Spine 动画按墙高比例归一化，或静态图标兜底）
  for (const sp of snap.socialProps) {
    const p = projectIsoCell(sp.x, sp.y, g)
    tasks.push({
      id: sp.id,
      layerBand: SCENE_LAYER_BAND.WORLD_SORTED,
      depth: sp.x + sp.y,
      subOrder: WORLD_SUB_ORDER.GROUND_PROP + 2,
      draw: () => {
        const actor = spineActorPool.get(sp.id)
        if (actor && spineRenderer) {
          const spScale = computeCharacterScaleForWall(g.wallH, actor.boneHeight, 0.42)
          drawSpineActor(ctx, spineRenderer, actor, p.x, p.y + g.th * 0.15, spScale, false, actor.bodyCenterX)
        }
        else {
          const icon = ensureImage(sp.fallbackIcon)
          const sz = g.tw * 1.15
          if (icon)
            ctx.drawImage(icon, p.x - sz / 2, p.y - sz * 0.85, sz, sz)
        }
      },
    })
  }

  // 角色（店主 / 厨师 / 服务员 / 保安 / 偷师者 / 顾客 / 街区行人；后墙外侧角色排在 WALL 之下）
  const defaultCharScale = computeCharacterScaleForWall(g.wallH, 295, CHAR_HEIGHT_TO_WALL_RATIO)
  for (const a of snap.actors) {
    const p = projectIsoCell(a.x, a.y, g)
    const inst = spineActorPool.get(a.id)
    const actorScale = inst
      ? computeCharacterScaleForWall(g.wallH, inst.boneHeight, CHAR_HEIGHT_TO_WALL_RATIO)
      : defaultCharScale

    const actorLayerBand = resolveActorLayerBand(a, snap.bounds)

    tasks.push({
      id: a.id,
      layerBand: actorLayerBand,
      depth: a.x + a.y,
      subOrder: WORLD_SUB_ORDER.CHARACTER,
      draw: () => {
        // 脚底柔和投影
        ctx.save()
        ctx.fillStyle = 'rgba(38, 28, 16, 0.22)'
        ctx.beginPath()
        ctx.ellipse(p.x, p.y + 2, g.tw * 0.42, g.th * 0.34, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()

        if (inst && spineRenderer) {
          drawSpineActor(ctx, spineRenderer, inst, p.x, p.y + 2, actorScale, a.flipX, inst.bodyCenterX)
        }

        // 服务员端菜行走时，在腰胸位置叠加展示其携带的主菜盘
        if (a.kind === 'waiter' && a.state === 'carry' && a.carryDishImg) {
          const carryImg = ensureImage(a.carryDishImg)
          if (carryImg) {
            const bbox = getDishContentBbox(a.carryDishImg, carryImg)
            const charHeightPx = (inst?.boneHeight || 295) * actorScale
            const carryRect = computeDishPlacement(
              bbox,
              p.x,
              p.y - charHeightPx * 0.36,
              Math.max(12, g.tw * 0.62),
              carryImg.naturalWidth || 150,
              carryImg.naturalHeight || 150,
            )
            ctx.save()
            ctx.drawImage(
              carryImg,
              carryRect.sx,
              carryRect.sy,
              carryRect.sw,
              carryRect.sh,
              carryRect.dx,
              carryRect.dy,
              carryRect.dw,
              carryRect.dh,
            )
            ctx.restore()
          }
        }

        // 仅给偷师来访者绘制头顶精简名牌（店名已固定绘制在招牌/门楣上，不再顶在店主头顶走动）
        if (a.kind === 'learner' && a.name) {
          const bodyHeightPx = (inst?.boneHeight || 295) * actorScale
          const labelY = p.y - bodyHeightPx - 8
          const tag = `偷师·${a.name}`
          ctx.save()
          ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
          const twText = Math.min(110, ctx.measureText(tag).width + 12)
          drawRoundedRectPath(ctx, p.x - twText / 2, labelY - 14, twText, 16, 8)
          ctx.fillStyle = 'rgba(37, 99, 235, 0.86)'
          ctx.fill()
          ctx.fillStyle = '#fff'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(tag.slice(0, 10), p.x, labelY - 6)
          ctx.restore()
        }
      },
    })

    // 厨师正面炒菜（makeF）时，将 chef_onlywok 拆为独立渲染任务，深度按对应灶台格 + 0.004 排在灶台台面与前脸之上
    if (a.kind === 'chef' && a.state === 'cook' && (a.facingDir === 2 || a.facingDir === 3) && inst && spineRenderer) {
      const wokInst = spineActorPool.get(`${a.id}__wok`)
      if (wokInst) {
        const stoveDepth = Number.isFinite(a.stoveX) && Number.isFinite(a.stoveY)
          ? Number(a.stoveX) + Number(a.stoveY)
          : a.x + a.y + 1
        tasks.push({
          id: `${a.id}__wok`,
          layerBand: actorLayerBand,
          depth: stoveDepth + 0.004,
          subOrder: WORLD_SUB_ORDER.CHARACTER,
          draw: () => {
            drawSpineActor(ctx, spineRenderer, wokInst, p.x, p.y + 2, actorScale, a.flipX, inst.bodyCenterX)
          },
        })
      }
    }
  }

  // 对话气泡（顶层，最多 3 个，圆角高对比配色）
  for (const b of snap.bubbles) {
    const p = projectIsoCell(b.x, b.y, g)
    const inst = spineActorPool.get(b.actorId)
    const actorScale = inst
      ? computeCharacterScaleForWall(g.wallH, inst.boneHeight, CHAR_HEIGHT_TO_WALL_RATIO)
      : defaultCharScale
    const bodyHeightPx = (inst?.boneHeight || 295) * actorScale
    tasks.push({
      id: b.id,
      layerBand: SCENE_LAYER_BAND.BUBBLE,
      depth: b.x + b.y,
      subOrder: 0,
      draw: () => {
        ctx.save()
        ctx.globalAlpha = b.alpha
        ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
        const display = b.text.length > 16 ? `${b.text.slice(0, 15)}…` : b.text
        const boxW = Math.min(176, Math.max(54, ctx.measureText(display).width + 18))
        const boxH = 24
        const bx = p.x - boxW / 2
        const by = p.y - bodyHeightPx - boxH - 12
        drawRoundedRectPath(ctx, bx, by, boxW, boxH, 10)
        ctx.fillStyle = 'rgba(255, 253, 247, 0.94)'
        ctx.fill()
        ctx.strokeStyle = 'rgba(122, 86, 48, 0.38)'
        ctx.lineWidth = 1.2
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(p.x - 4, by + boxH)
        ctx.lineTo(p.x + 4, by + boxH)
        ctx.lineTo(p.x, by + boxH + 5)
        ctx.closePath()
        ctx.fillStyle = 'rgba(255, 253, 247, 0.94)'
        ctx.fill()
        ctx.fillStyle = '#3b2b1d'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(display, p.x, by + boxH / 2 + 0.5)
        ctx.restore()
      },
    })
  }

  const sorted = sortSceneRenderItems(tasks)
  for (const t of sorted) {
    t.draw()
  }

  ctx.restore()
}

function hitTestTrash(clientX: number, clientY: number): SimTrashProp | null {
  if (!hudInfo.value?.canCleanTrash)
    return null
  const canvas = canvasRef.value
  if (!canvas)
    return null
  const rect = canvas.getBoundingClientRect()
  const cssX = clientX - rect.left
  const cssY = clientY - rect.top
  for (let i = lastTrashHitBoxes.length - 1; i >= 0; i--) {
    const hb = lastTrashHitBoxes[i]
    if (!hb)
      continue
    const sc = stageToCss(hb.cx, hb.cy)
    const r = Math.max(16, hb.radius * sc.scale)
    if (Math.hypot(cssX - sc.x, cssY - sc.y) <= r) {
      return hb.trash
    }
  }
  return null
}

function onWheel(event: WheelEvent) {
  if (!shouldWheelZoom(event))
    return
  event.preventDefault()
  const canvas = canvasRef.value
  if (!canvas)
    return
  const rect = canvas.getBoundingClientRect()
  const cx = event.clientX - rect.left
  const cy = event.clientY - rect.top
  const oldTf = getStageTransform()
  const stageX = (cx - oldTf.offsetX) / oldTf.scale
  const stageY = (cy - oldTf.offsetY) / oldTf.scale

  const factor = event.deltaY < 0 ? 1.1 : 0.91
  const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.value.zoom * factor))
  const box = sceneContentBounds.value
  const newScale = Math.max(0.15, oldTf.fitScale) * nextZoom
  const newPanX = cx - stageX * newScale - (canvasCssW / 2 - box.centerX * newScale)
  const newPanY = cy - stageY * newScale - (canvasCssH / 2 - box.centerY * newScale)
  camera.value = {
    zoom: Number(nextZoom.toFixed(3)),
    panX: Math.min(480, Math.max(-480, newPanX)),
    panY: Math.min(360, Math.max(-360, newPanY)),
  }
}

function onPointerDown(event: PointerEvent) {
  const canvas = canvasRef.value
  if (!canvas)
    return
  canvas.setPointerCapture?.(event.pointerId)
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (activePointers.size === 1) {
    dragState = {
      startX: event.clientX,
      startY: event.clientY,
      startPanX: camera.value.panX,
      startPanY: camera.value.panY,
      moved: false,
    }
  }
  else if (activePointers.size === 2) {
    const pts = [...activePointers.values()]
    const p0 = pts[0]
    const p1 = pts[1]
    if (p0 && p1) {
      pinchStartDist = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1
      pinchStartZoom = camera.value.zoom
      dragState = null
    }
  }
}

function onPointerMove(event: PointerEvent) {
  if (activePointers.has(event.pointerId)) {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }
  if (activePointers.size === 2) {
    const pts = [...activePointers.values()]
    const p0 = pts[0]
    const p1 = pts[1]
    const dist = p0 && p1 ? Math.hypot(p1.x - p0.x, p1.y - p0.y) : 0
    if (pinchStartDist > 0) {
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinchStartZoom * (dist / pinchStartDist)))
      camera.value = { ...camera.value, zoom: Number(nextZoom.toFixed(3)) }
    }
    return
  }
  if (dragState) {
    const dx = event.clientX - dragState.startX
    const dy = event.clientY - dragState.startY
    if (!dragState.moved && Math.hypot(dx, dy) > 5)
      dragState.moved = true
    if (dragState.moved) {
      camera.value = {
        ...camera.value,
        panX: Math.min(480, Math.max(-480, dragState.startPanX + dx)),
        panY: Math.min(360, Math.max(-360, dragState.startPanY + dy)),
      }
      hoveredTrash.value = null
      return
    }
  }
  hoveredTrash.value = hitTestTrash(event.clientX, event.clientY)
}

function onPointerUp(event: PointerEvent) {
  const wasClick = dragState && !dragState.moved && activePointers.size <= 1
  activePointers.delete(event.pointerId)
  dragState = null
  if (wasClick) {
    const hit = hitTestTrash(event.clientX, event.clientY)
    if (hit && !props.cleaningBusy) {
      emit('cleanTrash', hit)
    }
  }
}

function onPointerLeave() {
  hoveredTrash.value = null
}

function syncCanvasSize() {
  const wrap = containerRef.value
  const canvas = canvasRef.value
  if (!wrap || !canvas)
    return
  const rect = wrap.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0)
    return
  canvasCssW = Math.round(rect.width)
  canvasCssH = Math.round(rect.height)
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(canvasCssW * dpr)
  canvas.height = Math.round(canvasCssH * dpr)
}

function startLoop() {
  if (rafId)
    return
  lastFrameTs = performance.now()
  const tick = (now: number) => {
    rafId = 0
    if (!isVisible || !isDocVisible)
      return
    const dt = Math.min(0.1, Math.max(0.001, (now - lastFrameTs) / 1000))
    lastFrameTs = now
    renderFrame(dt)
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function onVisibilityChange() {
  isDocVisible = !document.hidden
  if (isVisible && isDocVisible)
    startLoop()
  else
    stopLoop()
}

watch(
  () => props.visit,
  (nextVisit) => {
    if (!nextVisit)
      return
    const prevGid = sim.getGid()
    const nextGid = String(nextVisit.gid || '0')
    if (prevGid && prevGid !== nextGid) {
      spineActorPool.clear()
      retryFailedSpines()
      resetCamera()
    }
    sim.updateSnapshot(nextVisit)
  },
  { immediate: true, deep: false },
)

defineExpose({
  resetCamera,
  retryFailedSpines,
})

onMounted(async () => {
  syncCanvasSize()
  const canvas = canvasRef.value
  if (canvas) {
    const ctx = canvas.getContext('2d')
    if (ctx) {
      try {
        spineRenderer = await createSpineCanvasRenderer(ctx)
      }
      catch (err: any) {
        console.warn('[RestaurantSceneCanvas] Failed to init Spine renderer:', err?.message || err)
      }
    }
  }

  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    resizeObserver = new ResizeObserver(() => syncCanvasSize())
    resizeObserver.observe(containerRef.value)
  }
  if (typeof IntersectionObserver !== 'undefined' && containerRef.value) {
    intersectionObserver = new IntersectionObserver((entries) => {
      const entry = entries[0]
      isVisible = Boolean(entry?.isIntersecting)
      if (isVisible && isDocVisible)
        startLoop()
      else
        stopLoop()
    }, { threshold: 0.05 })
    intersectionObserver.observe(containerRef.value)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  startLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  intersectionObserver?.disconnect()
  intersectionObserver = null
  resizeObserver?.disconnect()
  resizeObserver = null
  spineActorPool.clear()
  activePointers.clear()
  wallOffscreenCanvas = null
})
</script>

<template>
  <div class="rst-scene-shell">
    <!-- 顶部精简信息条（HUD） -->
    <div v-if="hudInfo" class="rst-scene-hud">
      <div class="rst-scene-hud__left">
        <span class="rst-scene-hud__name">{{ hudInfo.name }}</span>
        <span v-if="hudInfo.level > 0" class="rst-scene-hud__pill">Lv.{{ hudInfo.level }}</span>
        <span v-if="hudInfo.cuisine" class="rst-scene-hud__pill">{{ hudInfo.cuisine }}</span>
        <span v-if="hudInfo.decorScore > 0" class="rst-scene-hud__meta">装修 {{ hudInfo.decorScore }}</span>
        <template v-if="mode === 'self' && hudInfo.decorScore > 0 && hudBuffs.length">
          <span
            v-for="(b, bi) in hudBuffs"
            :key="`hud-buff-${bi}`"
            class="rst-scene-hud__buff"
            :class="`rst-scene-hud__buff--${b.tone}`"
            :title="b.label"
          >
            <span v-if="b.kind === 'coin'" class="i-carbon-wallet rst-scene-hud__buff-icon" aria-hidden="true" />
            <span v-else-if="b.kind === 'exp'" class="i-carbon-growth rst-scene-hud__buff-icon" aria-hidden="true" />
            <span v-else class="i-carbon-star rst-scene-hud__buff-icon" aria-hidden="true" />
            <span class="rst-scene-hud__buff-text">{{ b.title }} <strong class="tabular-nums">{{ b.valueText }}</strong></span>
          </span>
        </template>
      </div>
      <div class="rst-scene-hud__right">
        <span v-if="hudInfo.hourlyIncome > 0" class="rst-scene-hud__meta">{{ hudInfo.hourlyIncome }}/时</span>
        <span v-if="hudInfo.soldOutText" class="rst-scene-hud__pill rst-scene-hud__pill--warn">{{ hudInfo.soldOutText }}</span>
        <span v-if="hudInfo.trashCount > 0" class="rst-scene-hud__pill rst-scene-hud__pill--amber">
          垃圾 {{ hudInfo.trashCount }}
        </span>
        <span v-if="hudInfo.learnerCount > 0" class="rst-scene-hud__pill rst-scene-hud__pill--blue">
          偷师 {{ hudInfo.learnerCount }}
        </span>
      </div>
    </div>

    <!-- 主画布舞台（我的餐厅铺满全宽 / 好友餐厅左半栏自适应高度） -->
    <div
      ref="containerRef"
      class="rst-scene-stage"
      :class="[`rst-scene-stage--${mode}`, { 'rst-scene-stage--pointer': Boolean(hoveredTrash) }]"
    >
      <template v-if="!visit">
        <div class="rst-scene-empty">
          {{ loading ? (mode === 'self' ? '正在加载自家餐厅场景…' : '正在加载好友餐厅场景…') : (mode === 'self' ? '暂无自家餐厅数据' : '暂无好友餐厅数据') }}
        </div>
      </template>
      <template v-else>
        <canvas
          ref="canvasRef"
          class="rst-scene-canvas"
          @wheel="onWheel"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @pointerleave="onPointerLeave"
        />

        <!-- 轻量加载提示（不阻塞舞台） -->
        <div v-if="loading || !isSceneReady" class="rst-scene-badge-loading">
          {{ loading ? '同步餐厅数据…' : '加载角色动画…' }}
        </div>

        <!-- 悬停垃圾提示 -->
        <div v-if="hoveredTrash" class="rst-scene-trash-tip">
          {{ cleaningBusy ? '正在清理垃圾…' : '点击清理垃圾' }}
        </div>

        <!-- 右下角镜头控制 -->
        <div class="rst-scene-cam-tools">
          <button type="button" class="rst-cam-btn" title="缩小" @click="zoomCameraBy(-0.18)">
            −
          </button>
          <button type="button" class="rst-cam-btn" title="放大" @click="zoomCameraBy(0.18)">
            +
          </button>
          <button type="button" class="rst-cam-btn rst-cam-btn--reset" title="重置视角" @click="resetCamera">
            重置视角
          </button>
        </div>
      </template>
    </div>

    <!-- 底部操作插槽（复用父组件现有偷师/打扫/刷新按钮） -->
    <div v-if="$slots.actions" class="rst-scene-actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
.rst-scene-shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.rst-scene-hud {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 6px 10px;
  border-radius: 10px;
  background: rgba(255, 250, 240, 0.85);
  border: 1px solid rgba(138, 114, 95, 0.2);
  font-size: 12px;
}

.dark .rst-scene-hud {
  background: rgba(30, 38, 48, 0.82);
  border-color: rgba(180, 189, 203, 0.18);
}

.rst-scene-hud__left,
.rst-scene-hud__right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.rst-scene-hud__left {
  flex: 1 1 auto;
}

.rst-scene-hud__right {
  flex: 0 0 auto;
}

.rst-scene-hud__name {
  font-weight: 700;
  color: var(--rest-ink, #3b2b1d);
}

.dark .rst-scene-hud__name {
  color: var(--rest-ink, #e8ecf3);
}

.rst-scene-hud__meta {
  color: var(--rest-muted, #7d6755);
  font-variant-numeric: tabular-nums;
}

.rst-scene-hud__pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(63, 143, 91, 0.14);
  color: #2f6f46;
  font-size: 11px;
  font-weight: 600;
}

.rst-scene-hud__pill--warn {
  background: rgba(217, 139, 58, 0.18);
  color: #a65718;
}

.rst-scene-hud__pill--amber {
  background: rgba(245, 158, 11, 0.18);
  color: #b45309;
}

.rst-scene-hud__pill--blue {
  background: rgba(59, 130, 246, 0.16);
  color: #1d4ed8;
}

.dark .rst-scene-hud__pill {
  background: rgba(111, 208, 140, 0.18);
  color: #8ce2a6;
}

.dark .rst-scene-hud__pill--warn,
.dark .rst-scene-hud__pill--amber {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}

.dark .rst-scene-hud__pill--blue {
  background: rgba(96, 165, 250, 0.2);
  color: #93c5fd;
}

.rst-scene-hud__buff {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(138, 114, 95, 0.22);
  background: rgba(148, 163, 184, 0.14);
  color: var(--rest-muted, #5c4b3c);
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
  max-width: 100%;
}

.rst-scene-hud__buff-icon {
  font-size: 11px;
  flex: 0 0 auto;
}

.rst-scene-hud__buff-text {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rst-scene-hud__buff-text strong {
  font-weight: 700;
}

.rst-scene-hud__buff--gold {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.32);
  color: #b45309;
}

.rst-scene-hud__buff--teal {
  background: rgba(20, 184, 166, 0.13);
  border-color: rgba(20, 184, 166, 0.3);
  color: #0f766e;
}

.rst-scene-hud__buff--muted {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.28);
  color: var(--rest-muted, #5c4b3c);
}

.dark .rst-scene-hud__buff--gold {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.32);
  color: #fcd34d;
}

.dark .rst-scene-hud__buff--teal {
  background: rgba(20, 184, 166, 0.2);
  border-color: rgba(94, 234, 212, 0.3);
  color: #5eead4;
}

.dark .rst-scene-hud__buff--muted {
  background: rgba(148, 163, 184, 0.18);
  border-color: rgba(148, 163, 184, 0.3);
  color: #cbd5e1;
}

.rst-scene-stage {
  position: relative;
  width: 100%;
  height: clamp(520px, 64vh, 640px);
  min-height: 480px;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid rgba(111, 138, 99, 0.3);
  background: #8db95e;
  touch-action: none;
  user-select: none;
}

.rst-scene-stage--friend {
  height: clamp(540px, 66vh, 680px);
  min-height: 500px;
}

.rst-scene-stage--pointer {
  cursor: pointer;
}

.rst-scene-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.rst-scene-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: #fff;
  font-size: 13px;
  background: rgba(34, 48, 30, 0.45);
}

.rst-scene-badge-loading {
  position: absolute;
  top: 10px;
  left: 10px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(24, 32, 26, 0.72);
  color: #fff;
  font-size: 11px;
  pointer-events: none;
}

.rst-scene-trash-tip {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(180, 83, 9, 0.9);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
}

.rst-scene-cam-tools {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 4px;
}

.rst-cam-btn {
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 8px;
  padding: 4px 8px;
  background: rgba(26, 36, 28, 0.72);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(4px);
}

.rst-cam-btn:hover {
  background: rgba(26, 36, 28, 0.88);
}

.rst-cam-btn--reset {
  padding: 4px 10px;
}

.rst-scene-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 1100px) {
  .rst-scene-stage--friend {
    height: clamp(420px, 56vh, 560px);
    min-height: 380px;
  }
}

@media (max-width: 640px) {
  .rst-scene-stage,
  .rst-scene-stage--friend {
    height: clamp(360px, 54vh, 480px);
    min-height: 340px;
  }
}
</style>
