import type { FacingDirection } from '../../../scene-core/spine38.ts'
/**
 * 餐厅动态场景纯模拟引擎（零 DOM / Vue / Spine 运行时依赖，可直接在 Node 22 中做单测）。
 *
 * 坐标约定：
 * - 所有实体与物件的位置 `(x, y)` 均采用官方等距地图浮点格坐标（与 `projectIsoCell(x, y, grid)` 完全一致）。
 * - 默认房间起点 `(3, 3)`，默认尺寸 `12x12`（随 `expansion` 扩建动态增长）。
 * - 区域划分（对齐 `RSTRestaurantMap.json`）：
 *   - 101 厨房: x ∈ [3, 5], y ∈ [5, roomMaxY]
 *   - 103 出餐区: x = 6, y ∈ [3, roomMaxY]
 *   - 102 大厅: x ∈ [7, roomMaxX], y ∈ [3, roomMaxY]
 *   - 107 学艺区: x ∈ [3, 5], y ∈ [3, 4]
 *   - 105 右上墙: y = 2, x ∈ [3, roomMaxX]（官方大门默认位于 x = 8..9, y = 2）
 *   - 106 左上墙: x = 2, y ∈ [3, roomMaxY]
 *   - 104 街区: 大门外侧街道（默认 y ∈ [-4, 1]）
 */
import bubbleLinesRaw from '../../../data/restaurantBubbleLines.json' with { type: 'json' }
import {

  resolveDirectionAnimation,
  resolveSafeRoleAndSkin,
} from '../../../scene-core/spine38.ts'
import {
  getSkinSpec,
  mapLocalCellToWorld,
  resolveDisplaySkinId,
} from '../../../utils/restaurant-decor-skin.ts'

export type { FacingDirection }

export type SimRoleGroup = 'owner' | 'chef' | 'waiter' | 'guard' | 'learner' | 'customer' | 'passerby'

export type SimActorState
  = | 'idle'
    | 'idle_sp'
    | 'walk'
    | 'cook'
    | 'carry'
    | 'serve'
    | 'sit'
    | 'eat'
    | 'study'

export interface SimActorSnapshot {
  id: string
  kind: SimRoleGroup
  role: string
  skin: string
  name: string
  x: number
  y: number
  facingDir: FacingDirection
  flipX: boolean
  state: SimActorState
  tableId?: string
  dishId?: number
  dishName?: string
  dishImg?: string
  carryDishImg?: string
  stoveX?: number
  stoveY?: number
}

export interface SimTrashProp {
  id: string
  trashId: string
  appearanceId: number
  trashSpriteKey: string
  placerGid: string
  x: number
  y: number
}

export interface SimSocialProp {
  id: string
  instanceId: string
  itemId: number
  useConfigId: number
  spineRole: string
  fallbackIcon: string
  placerGid: string
  placerAvatarUrl: string
  expiresAt: number
  x: number
  y: number
}

export interface SimTableDishProp {
  id: string
  tableId: string
  kind: 'main' | 'drink'
  x: number
  y: number
  dishId: number
  dishName: string
  dishImg: string
}

export interface SimCounterDishProp {
  id: string
  counterFurnitureId: string
  counterIndex: number
  tableId: string
  kind: 'main' | 'drink'
  dishId: number
  dishName: string
  dishImg: string
  x: number
  y: number
}

export interface SimBubbleSnapshot {
  id: string
  actorId: string
  text: string
  x: number
  y: number
  alpha: number
}

export interface RoomBounds {
  minX: number
  minY: number
  cols: number
  rows: number
  maxX: number
  maxY: number
  doorWall: 'right' | 'left'
  doorX: number
  doorY: number
  doorInsideX: number
  doorInsideY: number
  doorOutsideX: number
  doorOutsideY: number
}

export interface RestaurantSceneSnapshot {
  gid: string
  bounds: RoomBounds
  actors: SimActorSnapshot[]
  trashes: SimTrashProp[]
  socialProps: SimSocialProp[]
  tableDishes: SimTableDishProp[]
  counterDishes: SimCounterDishProp[]
  bubbles: SimBubbleSnapshot[]
}

/** 保安室外绕店巡逻环距离餐厅外边界的偏移（格），方便微调 */
export const GUARD_OUTDOOR_RING_OFFSET = 1.5

/** 店主在室外左下/右下前侧草坪贴边来回漫步的偏移距离（格），与保安外环错开 */
export const OWNER_LAWN_OUTSIDE_OFFSET = 1.05

/**
 * 构建店主室外前侧草坪（左下外边 → 前角 → 右下外边）的 L 形贴边折线路径：
 * 全部折点与线段均严格位于室内地板菱形之外，不进入室内、不去后墙街道。
 */
export function buildOwnerLawnPath(
  bounds: Pick<RoomBounds, 'minX' | 'minY' | 'maxX' | 'maxY'>,
  offset = OWNER_LAWN_OUTSIDE_OFFSET,
): Array<{ x: number, y: number }> {
  const d = Number.isFinite(offset) && offset >= 0.6 ? offset : OWNER_LAWN_OUTSIDE_OFFSET
  const insetX = Math.min(1.2, Math.max(0.4, (bounds.maxX - bounds.minX) * 0.2))
  const insetY = Math.min(1.2, Math.max(0.4, (bounds.maxY - bounds.minY) * 0.2))
  return [
    { x: bounds.minX + insetX, y: bounds.maxY + d },
    { x: bounds.maxX + 0.3, y: bounds.maxY + d },
    { x: bounds.maxX + d, y: bounds.maxY + 0.3 },
    { x: bounds.maxX + d, y: bounds.minY + insetY },
  ]
}

/** 可供用户真机截图对比后微调的场景常量 */
export const SCENE_SIM_TUNING = {
  /** 是否展示店主本人 */
  SHOW_HOST_OWNER: true,
  /** 顾客最小/最大同屏就餐人数 */
  MIN_DINERS: 2,
  MAX_DINERS: 7,
  /** 街区氛围行人数量 */
  PASSERBY_COUNT: 3,
  /** 角色默认移动速度（格/秒） */
  WALK_SPEED_CUSTOMER: 1.75,
  WALK_SPEED_WAITER: 2.05,
  WALK_SPEED_GUARD: 1.25,
  WALK_SPEED_OWNER: 1.05,
  WALK_SPEED_PASSERBY: 1.35,
  /** 性别/主角骨骼默认映射规则：characterId 为偶数选女主，否则选男主 */
  FEMALE_CHARACTER_ID_MOD_ZERO: true,
} as const

/**
 * 判定坐标是否位于餐厅外环草地/步道巡逻带内（严格在室内房间地板之外）。
 */
export function isOutsidePatrolRing(
  x: number,
  y: number,
  bounds: Pick<RoomBounds, 'minX' | 'minY' | 'maxX' | 'maxY'>,
): boolean {
  return x <= bounds.minX - 0.5
    || y <= bounds.minY - 0.5
    || x >= bounds.maxX + 0.5
    || y >= bounds.maxY + 0.5
}

const CUSTOMER_ROLES = [
  'customerF_001',
  'customerF_002',
  'customerF_003',
  'customerF_004',
  'customerF_005',
  'customerF_006',
  'customerM_001',
  'customerM_002',
  'customerM_003',
  'customerM_004',
  'customerM_005',
  'customerM_006',
] as const

const CHEF_ROLES = ['chefM_001', 'chefM_002'] as const
const WAITER_ROLES = ['waiterF_001', 'waiterF_002'] as const
const GUARD_ROLES = ['guardM_001'] as const

interface BubbleConfigFile {
  config?: {
    cooldownMinSec?: number
    cooldownMaxSec?: number
    durationMinSec?: number
    durationMaxSec?: number
    maxConcurrent?: number
  }
  groups?: Record<string, string[]>
}

const BUBBLE_DATA = bubbleLinesRaw as unknown as BubbleConfigFile

/** FNV-1a 32-bit 稳定字符串哈希 */
export function hashStringToUint32(input: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

/** 确定性 mulberry32 伪随机数生成器 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 根据 characterId 解析主角男女骨骼（真机核对后可在 SCENE_SIM_TUNING 调整） */
export function resolveMainCharacterRole(characterId: unknown, fallbackSeed = ''): string {
  const id = Number(characterId || 0)
  if (id > 0) {
    const isFemale = SCENE_SIM_TUNING.FEMALE_CHARACTER_ID_MOD_ZERO ? (id % 2 === 0) : (id % 2 === 1)
    return isFemale ? 'main_characterF' : 'main_characterM'
  }
  if (fallbackSeed) {
    return (hashStringToUint32(fallbackSeed) % 2 === 0) ? 'main_characterF' : 'main_characterM'
  }
  return 'main_characterM'
}

/** 将垃圾 appearanceId 或 trashId 映射到官方 6 种垃圾外观（trash:1..trash:6） */
export function resolveTrashSpriteKey(appearanceId: unknown, trashId: string): { appearanceId: number, key: string } {
  const raw = Number(appearanceId || 0)
  if (Number.isInteger(raw) && raw >= 1 && raw <= 6) {
    return { appearanceId: raw, key: `trash:${raw}` }
  }
  const hashed = (hashStringToUint32(String(trashId || raw || '0')) % 6) + 1
  return { appearanceId: hashed, key: `trash:${hashed}` }
}

/** 将社交道具映射到对应的有效花篮 Spine（禁止已损毁的 flowerbasket_10001）与兜底静态图标 */
export function resolveSocialItemVisual(itemId: unknown, useConfigId: unknown): { spineRole: string, fallbackIcon: string } {
  const id = Number(itemId || 0)
  const cfg = Number(useConfigId || 0)
  if (id === 6023 || cfg === 20002) {
    return { spineRole: 'flowerbasket_20002', fallbackIcon: `/restaurant-assets/items/${id || 6023}.png` }
  }
  if (id === 6022 || cfg === 20001) {
    return { spineRole: 'flowerbasket_20001', fallbackIcon: `/restaurant-assets/items/${id || 6022}.png` }
  }
  return {
    spineRole: 'flowerbasket_20001',
    fallbackIcon: id > 0 ? `/restaurant-assets/items/${id}.png` : '/restaurant-assets/items/6022.png',
  }
}

/**
 * 纯函数：将逻辑状态 + 朝向映射到 Spine 动画名与水平翻转。
 * 统一复用 `spine38.ts` 的官方方向映射，自动处理缺动画时的安全回退。
 */
export function resolveAnimationForState(
  roleGroup: SimRoleGroup,
  state: SimActorState,
  facingDir: FacingDirection,
  availableAnimations?: ReadonlySet<string> | readonly string[],
): { animName: string, flipX: boolean, loop: boolean } {
  let prefix = 'idle'
  const loop = true
  switch (state) {
    case 'walk':
      prefix = 'walk'
      break
    case 'cook':
      prefix = 'make'
      break
    case 'carry':
      prefix = 'food'
      break
    case 'serve':
      prefix = 'pose'
      break
    case 'sit':
      prefix = 'sit'
      break
    case 'eat':
      prefix = 'eat'
      break
    case 'study':
      prefix = 'study'
      break
    case 'idle_sp':
      prefix = 'idle'
      break
    case 'idle':
    default:
      prefix = 'idle'
      break
  }

  const mapped = resolveDirectionAnimation(prefix, facingDir)
  let animName = mapped.animName
  if (state === 'idle_sp' && roleGroup === 'guard') {
    animName = `${mapped.animName}_sp01`
  }

  if (availableAnimations) {
    const has = (name: string) => (
      availableAnimations instanceof Set
        ? availableAnimations.has(name)
        : (availableAnimations as readonly string[]).includes(name)
    )
    if (!has(animName)) {
      const idleMapped = resolveDirectionAnimation('idle', facingDir)
      if (has(idleMapped.animName)) {
        animName = idleMapped.animName
      }
      else if (has('idleF')) {
        animName = 'idleF'
      }
      else if (has('loop')) {
        animName = 'loop'
      }
      else {
        const first = availableAnimations instanceof Set
          ? availableAnimations.values().next().value
          : (availableAnimations as readonly string[])[0]
        if (first)
          animName = first
      }
    }
  }

  return {
    animName,
    flipX: mapped.flipX,
    loop,
  }
}

/**
 * 与 `projectIsoCell(x, y, grid)` 严格对齐的方向判定：
 * - `screenX = dx - dy`, `screenY = dx + dy`
 * - 右上 (screenX >= 0, screenY < 0) -> 1 (*B, scaleX = +1)
 * - 右下 (screenX >= 0, screenY >= 0) -> 2 (*F, scaleX = -1)
 * - 左下 (screenX < 0, screenY >= 0) -> 3 (*F, scaleX = +1)
 * - 左上 (screenX < 0, screenY < 0) -> 4 (*B, scaleX = -1)
 */
export function directionFromDelta(dx: number, dy: number, fallback: FacingDirection = 3): FacingDirection {
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4)
    return fallback
  const screenX = dx - dy
  const screenY = dx + dy
  if (screenY < 0) {
    return screenX >= 0 ? 1 : 4
  }
  return screenX >= 0 ? 2 : 3
}

interface Point2D {
  x: number
  y: number
}

interface DishPayload {
  dishId: number
  dishName: string
  dishImg: string
}

interface TableSlot {
  id: string
  tableX: number
  tableY: number
  seatX: number
  seatY: number
  approachX: number
  approachY: number
  serveX: number
  serveY: number
  seatFacing: FacingDirection
  serveFacing: FacingDirection
  occupiedBy: string | null
  servingDish: DishPayload | null
  servingDrink: DishPayload | null
  pendingDish: DishPayload | null
  pendingDrink: DishPayload | null
  orderPlaced: boolean
}

interface InternalCounterDish extends SimCounterDishProp {
  reservedBy: string | null
}

interface CounterSpot {
  id: string
  x: number
  y: number
  fx: number
  fy: number
  facing: FacingDirection
}

export interface DoorFrameRect {
  left: number
  top: number
  width: number
  height: number
  flipX?: boolean
}

export interface DoorPartLike {
  key?: string
  image?: string
  src?: string
  left: number
  top: number
  width: number
  height: number
  flipX?: boolean
}

/**
 * 门洞挖空相对门框外接矩形的内缩比例（基于 180600010001~180600010011 全部 11 套门皮肤
 * door_frame_0001.png 的实测透明开口与门楣/门柱像素边界统一校准）：
 * - 左右各内缩 10%，确保门洞严格位于门框左右柱内侧且中心与门框中心零偏移；
 * - 顶部中心内缩门框高度 20% 并沿等距墙面斜率倾斜，避免任何皮肤在门楣上方穿帮或下方露墙。
 */
export const DOOR_CUTOUT_INSET_X_RATIO = 0.1
export const DOOR_CUTOUT_TOP_RATIO = 0.2

/**
 * 从已解析的门家具部件列表中优先选择 `door_frame` 门框矩形（无门框部件时回退面积最大部件）。
 */
export function selectDoorFrameRect(parts: readonly DoorPartLike[] | null | undefined): DoorFrameRect | null {
  if (!parts || parts.length === 0)
    return null
  const framePart = parts.find(p =>
    /door_frame/i.test(String(p.image || ''))
    || /door_frame/i.test(String(p.src || ''))
    || /door_frame/i.test(String(p.key || '')),
  )
  const chosen = framePart || parts.reduce<DoorPartLike | null>((best, cur) => {
    if (!best)
      return cur
    return (cur.width * cur.height > best.width * best.height) ? cur : best
  }, null)
  if (!chosen || !(chosen.width > 0) || !(chosen.height > 0))
    return null
  return {
    left: chosen.left,
    top: chosen.top,
    width: chosen.width,
    height: chosen.height,
    flipX: Boolean(chosen.flipX),
  }
}

/**
 * 判断滚轮事件是否应触发画布缩放：
 * 仅在按住 Ctrl 或 Meta（含 macOS Cmd 与触控板双指捏合手势）时拦截并缩放，
 * 普通上下滚轮事件不拦截，确保页面正常滚动。
 */
export function shouldWheelZoom(event: { ctrlKey?: boolean, metaKey?: boolean } | null | undefined): boolean {
  return Boolean(event && (event.ctrlKey || event.metaKey))
}

export interface DoorCutoutGeometry {
  pA: Point2D
  pB: Point2D
  pBotA: Point2D
  pBotB: Point2D
  pTopA: Point2D
  pTopB: Point2D
  pPeak: Point2D
  baseCenter: Point2D
  polygon: Point2D[]
}

/**
 * 门洞挖空多边形与门洞地面中心共享纯函数（同时供离屏墙面 `destination-out` 与寻路验证使用）。
 * 墙脚线在等距投影中严格对应：
 * - 右上墙 (`doorWall === 'right'`): `y = bounds.minY - 0.5`
 * - 左上墙 (`doorWall === 'left'`): `x = bounds.minX - 0.5`
 *
 * 当传入真实门家具的 `doorFrameRect`（`door_frame_0001` 的屏幕渲染矩形）时，
 * 门洞水平范围与上沿直接按门框矩形内缩推导，底边严格贴合墙脚线，确保门洞与门框像素级对齐；
 * 未传入时保持按 `bounds.doorX/doorY` 推导的兼容兜底几何。
 */
export function computeDoorCutoutPolygon<TGrid extends { wallH: number }>(
  bounds: Pick<RoomBounds, 'doorWall' | 'doorX' | 'doorY'>,
  grid: TGrid,
  projectFn: (x: number, y: number, g: TGrid) => Point2D,
  doorFrameRect?: DoorFrameRect | null,
): DoorCutoutGeometry {
  if (doorFrameRect && doorFrameRect.width > 0 && doorFrameRect.height > 0) {
    const baseRef = projectFn(bounds.doorX, bounds.doorY, grid)
    const stepRef = bounds.doorWall === 'right'
      ? projectFn(bounds.doorX + 1, bounds.doorY, grid)
      : projectFn(bounds.doorX, bounds.doorY + 1, grid)
    const dxStep = stepRef.x - baseRef.x
    const slope = Math.abs(dxStep) > 1e-4
      ? (stepRef.y - baseRef.y) / dxStep
      : (bounds.doorWall === 'right' ? 0.5 : -0.5)

    const insetX = doorFrameRect.width * DOOR_CUTOUT_INSET_X_RATIO
    const xA = doorFrameRect.left + insetX
    const xB = doorFrameRect.left + doorFrameRect.width - insetX
    const centerX = (xA + xB) / 2

    const yBaseA = baseRef.y + (xA - baseRef.x) * slope
    const yBaseB = baseRef.y + (xB - baseRef.x) * slope
    const pA: Point2D = { x: xA, y: yBaseA }
    const pB: Point2D = { x: xB, y: yBaseB }
    const pBotA: Point2D = { x: xA, y: yBaseA + 2 }
    const pBotB: Point2D = { x: xB, y: yBaseB + 2 }

    const topCenterY = doorFrameRect.top + doorFrameRect.height * DOOR_CUTOUT_TOP_RATIO
    const archLift = Math.min(doorFrameRect.height * 0.025, 4)
    const minTopY = doorFrameRect.top + doorFrameRect.height * 0.06
    const yTopA = Math.min(yBaseA - 10, Math.max(minTopY, topCenterY + (xA - centerX) * slope))
    const yTopB = Math.min(yBaseB - 10, Math.max(minTopY, topCenterY + (xB - centerX) * slope))
    const pTopA: Point2D = { x: xA, y: yTopA }
    const pTopB: Point2D = { x: xB, y: yTopB }
    const pPeak: Point2D = {
      x: centerX,
      y: Math.min((yBaseA + yBaseB) / 2 - 12, Math.max(minTopY, topCenterY - archLift)),
    }
    const baseCenter: Point2D = {
      x: centerX,
      y: (yBaseA + yBaseB) / 2,
    }

    return {
      pA,
      pB,
      pBotA,
      pBotB,
      pTopA,
      pTopB,
      pPeak,
      baseCenter,
      polygon: [pBotA, pTopA, pPeak, pTopB, pBotB],
    }
  }

  const doorHalfSpan = 0.72
  const doorHeight = grid.wallH * 0.74
  const archLift = grid.wallH * 0.09

  const baseCenter = projectFn(bounds.doorX, bounds.doorY, grid)
  const pA = bounds.doorWall === 'right'
    ? projectFn(bounds.doorX - doorHalfSpan, bounds.doorY, grid)
    : projectFn(bounds.doorX, bounds.doorY - doorHalfSpan, grid)
  const pB = bounds.doorWall === 'right'
    ? projectFn(bounds.doorX + doorHalfSpan, bounds.doorY, grid)
    : projectFn(bounds.doorX, bounds.doorY + doorHalfSpan, grid)

  const pBotA = { x: pA.x, y: pA.y + 2 }
  const pBotB = { x: pB.x, y: pB.y + 2 }
  const pTopA = { x: pA.x, y: pA.y - doorHeight + archLift * 0.5 }
  const pTopB = { x: pB.x, y: pB.y - doorHeight + archLift * 0.5 }
  const pPeak = {
    x: (pA.x + pB.x) / 2,
    y: (pA.y + pB.y) / 2 - doorHeight - archLift,
  }

  return {
    pA,
    pB,
    pBotA,
    pBotB,
    pTopA,
    pTopB,
    pPeak,
    baseCenter,
    polygon: [pBotA, pTopA, pPeak, pTopB, pBotB],
  }
}

interface InternalCustomer {
  id: string
  role: string
  x: number
  y: number
  facingDir: FacingDirection
  phase: 'entering' | 'sitting' | 'eating' | 'leaving'
  tableId: string
  path: Point2D[]
  timer: number
  dishId: number
  dishName: string
  dishImg: string
}

interface InternalPasserby {
  id: string
  role: string
  x: number
  y: number
  facingDir: FacingDirection
  targetX: number
  targetY: number
  speed: number
  directionSign: 1 | -1
}

interface InternalWaiter {
  id: string
  role: string
  name: string
  x: number
  y: number
  facingDir: FacingDirection
  phase: 'to_counter' | 'pickup' | 'to_table' | 'serve' | 'idle'
  path: Point2D[]
  timer: number
  targetTableId: string
  targetCounterIndex: number
  reservedTableId: string
  carryTableId: string
  carryDish: DishPayload | null
  carryDrink: DishPayload | null
  targetCounterFacing: FacingDirection
  targetServeFacing: FacingDirection
}

interface InternalGuard {
  id: string
  role: string
  name: string
  x: number
  y: number
  facingDir: FacingDirection
  phase: 'walk' | 'idle' | 'idle_sp'
  waypointIndex: number
  path: Point2D[]
  timer: number
}

interface InternalOwner {
  id: string
  role: string
  skin: string
  name: string
  x: number
  y: number
  facingDir: FacingDirection
  phase: 'idle' | 'walk'
  waypointIndex: number
  directionSign: 1 | -1
  path: Point2D[]
  timer: number
}

interface InternalBubble {
  id: string
  actorId: string
  text: string
  age: number
  duration: number
}

interface ActiveDishInfo {
  dishId: number
  dishName: string
  dishImg: string
  stock: number
  kind: 1 | 2
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(Math.max(val, min), max)
}

function cellKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`
}

function rotateLocalOffset(dx: number, dy: number, dir: number): [number, number] {
  switch (Number(dir) || 1) {
    case 2:
      return [-dy, dx]
    case 3:
      return [-dx, -dy]
    case 4:
      return [dy, -dx]
    case 1:
    default:
      return [dx, dy]
  }
}

function moveAlongPath(
  curX: number,
  curY: number,
  path: Point2D[],
  maxDist: number,
): { x: number, y: number, dx: number, dy: number, arrived: boolean } {
  let x = curX
  let y = curY
  let remaining = maxDist
  let lastDx = 0
  let lastDy = 0

  while (path.length > 0 && remaining > 1e-4) {
    const wp = path[0]!
    const dx = wp.x - x
    const dy = wp.y - y
    const dist = Math.hypot(dx, dy)
    if (dist <= remaining || dist < 1e-4) {
      if (dist >= 1e-4) {
        lastDx = dx
        lastDy = dy
      }
      x = wp.x
      y = wp.y
      remaining -= dist
      path.shift()
    }
    else {
      const ratio = remaining / dist
      lastDx = dx
      lastDy = dy
      x += dx * ratio
      y += dy * ratio
      remaining = 0
    }
  }

  return {
    x,
    y,
    dx: lastDx,
    dy: lastDy,
    arrived: path.length === 0,
  }
}

/**
 * 轻量网格 4 邻接正交 BFS 寻路：
 * - 严格沿整数网格中心逐格正交步进（禁止斜线切桌角）；
 * - 若当前浮点位置偏离起始可走格中心，先平滑走回 `(sx, sy)` 格中心再进入网格路径；
 * - 若起终点位于障碍格内，自动吸附到最近可走格。
 */
export function findGridPath(
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  obstacles: ReadonlySet<string>,
  bounds: Pick<RoomBounds, 'minX' | 'minY' | 'maxX' | 'maxY'>,
  extraBlocked?: ReadonlySet<string>,
): Point2D[] {
  const minX = bounds.minX
  const minY = bounds.minY
  const maxX = bounds.maxX
  const maxY = bounds.maxY
  const maxRadius = Math.max(4, (maxX - minX) + (maxY - minY))

  const inBounds = (cx: number, cy: number) => cx >= minX && cx <= maxX && cy >= minY && cy <= maxY
  const isBlocked = (cx: number, cy: number) => obstacles.has(`${cx},${cy}`) || Boolean(extraBlocked?.has(`${cx},${cy}`))

  const nearestWalkable = (fx: number, fy: number): [number, number] => {
    const bx = clamp(Math.round(fx), minX, maxX)
    const by = clamp(Math.round(fy), minY, maxY)
    if (!isBlocked(bx, by))
      return [bx, by]
    for (let r = 1; r <= maxRadius; r++) {
      let best: [number, number] | null = null
      let bestDist = Number.POSITIVE_INFINITY
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = bx + dx
          const ny = by + dy
          if (inBounds(nx, ny) && !isBlocked(nx, ny)) {
            const d = Math.hypot(nx - fx, ny - fy)
            if (d < bestDist) {
              bestDist = d
              best = [nx, ny]
            }
          }
        }
      }
      if (best)
        return best
    }
    return [bx, by]
  }

  const rawSx = clamp(Math.round(startX), minX, maxX)
  const rawSy = clamp(Math.round(startY), minY, maxY)
  // 起点自身豁免 extraBlocked 阻塞，防止角色暂时处于非目标格时卡死原地
  const [sx, sy] = (!obstacles.has(`${rawSx},${rawSy}`) && extraBlocked?.has(`${rawSx},${rawSy}`))
    ? [rawSx, rawSy]
    : nearestWalkable(startX, startY)
  const [gx, gy] = nearestWalkable(goalX, goalY)

  if (sx === gx && sy === gy) {
    return [{ x: gx, y: gy }]
  }

  const startK = `${sx},${sy}`
  const goalK = `${gx},${gy}`
  const visited = new Set<string>([startK])
  const parent = new Map<string, string>()
  const queue: Array<[number, number]> = [[sx, sy]]
  let head = 0
  let found = false

  // 仅使用 4 邻接正交步，确保两相邻路径格连线绝不穿过任何其他障碍格内部
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]

  while (head < queue.length) {
    const [cx, cy] = queue[head++]!
    const ck = `${cx},${cy}`
    if (ck === goalK) {
      found = true
      break
    }
    for (const [dx, dy] of dirs) {
      const nx = cx + dx
      const ny = cy + dy
      if (!inBounds(nx, ny))
        continue
      const nk = `${nx},${ny}`
      if (visited.has(nk))
        continue
      if (isBlocked(nx, ny))
        continue
      visited.add(nk)
      parent.set(nk, ck)
      queue.push([nx, ny])
    }
  }

  if (!found) {
    return [{ x: sx, y: sy }]
  }

  const waypoints: Point2D[] = []
  // 若起始浮点坐标不在起始格中心，先对齐到起始格中心再正交前进
  if (Math.hypot(startX - sx, startY - sy) > 1e-3) {
    waypoints.push({ x: sx, y: sy })
  }

  const rawCells: Array<[number, number]> = []
  let cur: string | undefined = goalK
  while (cur && cur !== startK) {
    const [px, py] = cur.split(',').map(Number)
    rawCells.push([px!, py!])
    cur = parent.get(cur)
  }
  rawCells.reverse()

  for (const [cx, cy] of rawCells) {
    waypoints.push({ x: cx, y: cy })
  }
  return waypoints
}

export function getVisitPlacements(visit: any): any[] {
  if (Array.isArray(visit?.layout?.placements))
    return visit.layout.placements
  if (Array.isArray(visit?.layout?.furnitures))
    return visit.layout.furnitures
  return []
}

function getFurnitureBaseId(f: any): number {
  const b = Number(f?.baseId || 0)
  if (b > 0)
    return b
  return Number(f?.furnitureCfgId || f?.itemId || 0)
}

function isDoorPlacement(f: any): boolean {
  const baseId = getFurnitureBaseId(f)
  const typeStr = String(f?.furnitureType || '')
  const typeCode = Number(f?.furnitureTypeCode || f?.typeCode || 0)
  return baseId === 18060001 || typeStr === '门' || typeCode === 6
}

export function computeRoomBounds(visit: any): RoomBounds {
  const minX = 3
  const minY = 3
  const furnitures = getVisitPlacements(visit)
  const covers = Array.isArray(visit?.layout?.covers) ? visit.layout.covers : []
  const floorCoverCount = covers
    .filter((c: any) => Math.floor(Number(c?.itemId || 0) / 10000) === 18040001 || String(c?.itemId || '').startsWith('18040001'))
    .reduce((sum: number, c: any) => sum + Number(c?.cellCount || 0), 0)

  const expX = Number(visit?.expansion?.x || 0)
  const expY = Number(visit?.expansion?.y || 0)
  const expCols = Math.max(0, Number(visit?.expansion?.cols || visit?.expansion?.width || 0))
  const expRows = Math.max(0, Number(visit?.expansion?.rows || visit?.expansion?.height || 0))

  let maxX = 14
  let maxY = 14
  if (expX > 0 && expX <= 10 && expY > 0 && expY <= 10) {
    maxX = 14 + expX
    maxY = 14 + expY
  }
  else if (expX >= 10 && expY >= 10) {
    const isSize = floorCoverCount > 0 && floorCoverCount === expX * expY
    maxX = isSize ? minX + expX - 1 : expX
    maxY = isSize ? minY + expY - 1 : expY
  }
  else if (expCols >= 10 && expRows >= 10) {
    maxX = minX + expCols - 1
    maxY = minY + expRows - 1
  }

  for (const f of furnitures) {
    const p = f?.pos || f
    const fx = Number(p?.x ?? f?.x ?? 0)
    const fy = Number(p?.y ?? f?.y ?? 0)
    if (fx > maxX && fx <= 26)
      maxX = fx
    if (fy > maxY && fy <= 26)
      maxY = fy
  }

  maxX = clamp(maxX, 10, 26)
  maxY = clamp(maxY, 10, 26)
  const cols = Math.max(8, maxX - minX + 1)
  const rows = Math.max(8, maxY - minY + 1)

  // 从真实门家具提取门洞位置与所在墙面：
  // 画布墙脚线严格位于右上墙 y = minY - 0.5、左上墙 x = minX - 0.5；
  // 沿墙位置直接取门家具格子的投影中点（整数格中心，不加 0.5 也不偏移到 y-1）。
  let doorWall: 'right' | 'left' = 'right'
  let doorX = clamp(8, minX + 2, maxX - 1)
  let doorY = minY - 0.5

  const doorItem = furnitures.find(isDoorPlacement)
  if (doorItem) {
    const p = doorItem?.pos || doorItem
    const fx = Math.round(Number(p?.x ?? doorItem?.x ?? 8))
    const fy = Math.round(Number(p?.y ?? doorItem?.y ?? minY))
    const zid = Number(p?.zoneId ?? doorItem?.zoneId ?? 0)
    const isLeftWall = zid === 106 || (zid !== 105 && fx <= minX && fy > minY)
    if (isLeftWall) {
      doorWall = 'left'
      doorX = minX - 0.5
      doorY = clamp(fy, minY, maxY)
    }
    else {
      doorWall = 'right'
      doorX = clamp(fx, minX, maxX)
      doorY = minY - 0.5
    }
  }

  // 门内点落于门洞正内侧的整数可走格，门外点与门洞中心共线（严格正交穿过门洞）
  const doorInsideX = doorWall === 'right' ? doorX : minX
  const doorInsideY = doorWall === 'right' ? minY : doorY
  const doorOutsideX = doorWall === 'right' ? doorX : minX - 2
  const doorOutsideY = doorWall === 'right' ? minY - 2 : doorY

  return {
    minX,
    minY,
    cols,
    rows,
    maxX,
    maxY,
    doorWall,
    doorX,
    doorY,
    doorInsideX,
    doorInsideY,
    doorOutsideX,
    doorOutsideY,
  }
}

export class RestaurantSceneSim {
  private gid = ''
  private rng: () => number = createSeededRng(1)
  private bounds: RoomBounds = computeRoomBounds(null)
  private obstacles = new Set<string>()
  private seatCells = new Set<string>()
  private nonChefForbiddenCells = new Set<string>()
  private waiterForbiddenCells = new Set<string>()
  private diningCenter: Point2D = { x: 8, y: 8 }
  private tables: TableSlot[] = []
  private stoveSpots: Array<{ x: number, y: number, stoveX: number, stoveY: number, facing: FacingDirection }> = []
  private counterSpots: CounterSpot[] = []
  private hasCounterFurniture = false
  private studySpots: Array<{ x: number, y: number, facing: FacingDirection }> = []
  private patrolWaypoints: Point2D[] = []
  private ownerLawnWaypoints: Point2D[] = []

  private owner: InternalOwner | null = null
  private chefs: Array<{ id: string, role: string, name: string, x: number, y: number, stoveX: number, stoveY: number, facingDir: FacingDirection, atStove: boolean }> = []
  private waiters: InternalWaiter[] = []
  private guards: InternalGuard[] = []
  private learners: Array<{ id: string, role: string, skin: string, name: string, x: number, y: number, facingDir: FacingDirection }> = []
  private customers: InternalCustomer[] = []
  private passersby: InternalPasserby[] = []

  private trashes: SimTrashProp[] = []
  private socialProps: SimSocialProp[] = []
  private counterDishes: InternalCounterDish[] = []
  private activeDishes: ActiveDishInfo[] = []
  private mainDishes: ActiveDishInfo[] = []
  private sideDrinks: ActiveDishInfo[] = []
  private bubbles: InternalBubble[] = []

  private customerSeq = 0
  private counterDishSeq = 0
  private bubbleSeq = 0
  private spawnTimer = 0.5
  private bubbleTimer = 1.6
  private targetDinerCount = 3
  private isSoldOut = false

  constructor(visit?: any) {
    if (visit) {
      this.reset(visit)
    }
  }

  public getGid(): string {
    return this.gid
  }

  public getObstacles(): ReadonlySet<string> {
    return this.obstacles
  }

  public getSeatCells(): ReadonlySet<string> {
    return this.seatCells
  }

  public getNonChefForbiddenCells(): ReadonlySet<string> {
    return new Set(this.nonChefForbiddenCells)
  }

  public reset(visit: any): void {
    this.gid = String(visit?.gid || '0')
    this.rng = createSeededRng(hashStringToUint32(`rst-sim:${this.gid}`) || 1337)
    this.customers = []
    this.passersby = []
    this.waiters = []
    this.guards = []
    this.counterDishes = []
    this.bubbles = []
    this.owner = null
    this.customerSeq = 0
    this.counterDishSeq = 0
    this.bubbleSeq = 0
    this.spawnTimer = 0.35
    this.bubbleTimer = 1.5

    this.extractLayoutAndSpots(visit)
    this.syncDynamicFields(visit)
    this.initOwner(visit)
    this.initPassersby()
    this.seedInitialDiners()
  }

  /**
   * 增量刷新餐厅快照：同步垃圾、花篮、菜品、偷师者与员工，
   * 保留当前正在行走/就餐的顾客与行人，避免界面闪烁重置。
   */
  public updateSnapshot(visit: any): void {
    const nextGid = String(visit?.gid || '0')
    if (!this.gid || nextGid !== this.gid) {
      this.reset(visit)
      return
    }
    this.extractLayoutAndSpots(visit)
    this.syncDynamicFields(visit)
  }

  private extractLayoutAndSpots(visit: any): void {
    this.bounds = computeRoomBounds(visit)
    const furnitures = getVisitPlacements(visit)
    const obstacles = new Set<string>()
    const seatCells = new Set<string>()

    const prevTableMap = new Map(this.tables.map(t => [t.id, t]))
    const nextTables: TableSlot[] = []
    const stoves: Array<{ x: number, y: number, stoveX: number, stoveY: number, facing: FacingDirection }> = []
    const counters: CounterSpot[] = []
    const studies: Array<{ x: number, y: number, facing: FacingDirection }> = []

    const inRoom = (x: number, y: number) =>
      x >= this.bounds.minX && x <= this.bounds.maxX && y >= this.bounds.minY && y <= this.bounds.maxY

    // 第一遍：按家具真实占地（与画布 mapLocalCellToWorld 完全一致）逐格标记静态障碍
    // 排除非阻挡地面/墙面装饰（地板/墙纸/地毯/墙饰/门/门牌）
    for (const f of furnitures) {
      const baseId = getFurnitureBaseId(f)
      const typeStr = String(f?.furnitureType || '')
      const typeCode = Number(f?.furnitureTypeCode || f?.typeCode || 0)
      const pos = f?.pos || f
      const fx = Math.round(Number(pos?.x ?? f?.x ?? 0))
      const fy = Math.round(Number(pos?.y ?? f?.y ?? 0))
      const dir = Number(pos?.direction ?? f?.direction ?? 1)
      const zoneId = Number(pos?.zoneId ?? f?.zoneId ?? 0)

      if (
        baseId === 18040001 || baseId === 18050001 || baseId === 18060001
        || typeStr === '地板' || typeStr === '墙纸' || typeStr === '地毯' || typeStr === '墙饰' || typeStr === '门' || typeStr === '门牌'
        || typeCode === 5 || typeCode === 6 || typeCode === 8 || typeCode === 10 || typeCode === 11
        || zoneId === 105 || zoneId === 106
      ) {
        continue
      }

      const isTable = baseId === 18010001 || typeStr === '桌椅' || typeCode === 1
      const skinId = resolveDisplaySkinId(f)
      const spec = skinId ? getSkinSpec(skinId) : null
      const fpW = Math.max(1, Number(f?.gridWidth || spec?.footprint?.[0] || 1))
      const fpH = Math.max(1, Number(f?.gridHeight || spec?.footprint?.[1] || (isTable ? 2 : 1)))

      for (let cx = 0; cx < fpW; cx++) {
        for (let cy = 0; cy < fpH; cy++) {
          const [wx, wy] = mapLocalCellToWorld(fx, fy, fpW, fpH, dir, cx, cy)
          if (inRoom(wx, wy))
            obstacles.add(cellKey(wx, wy))
        }
      }

      if (isTable) {
        const [chairX, chairY] = mapLocalCellToWorld(fx, fy, fpW, fpH, dir, 0, Math.min(1, fpH - 1))
        if (inRoom(chairX, chairY))
          seatCells.add(cellKey(chairX, chairY))
      }
    }

    const pickBestAdjacent = (
      tx: number,
      ty: number,
      preferredOffsets: Array<[number, number]>,
      avoidCell?: [number, number],
    ): [number, number] => {
      for (const [ox, oy] of preferredOffsets) {
        const nx = tx + ox
        const ny = ty + oy
        if (avoidCell && nx === avoidCell[0] && ny === avoidCell[1])
          continue
        if (inRoom(nx, ny) && !obstacles.has(cellKey(nx, ny)))
          return [nx, ny]
      }
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>) {
        const nx = tx + ox
        const ny = ty + oy
        if (avoidCell && nx === avoidCell[0] && ny === avoidCell[1])
          continue
        if (inRoom(nx, ny) && !obstacles.has(cellKey(nx, ny)))
          return [nx, ny]
      }
      return [clamp(tx, this.bounds.minX, this.bounds.maxX), clamp(ty, this.bounds.minY, this.bounds.maxY)]
    }

    // 第二遍：按官方 RSTRestaurantFurniture.json 的 points 与真实 furnitureType/baseId 提取交互点
    const stoveFurnitureCells: Array<[number, number]> = []
    const counterFurnitureList: Array<{ id: string, x: number, y: number }> = []
    for (let i = 0; i < furnitures.length; i++) {
      const f = furnitures[i]
      const pos = f?.pos || f
      const fx = Math.round(Number(pos?.x ?? f?.x ?? 0))
      const fy = Math.round(Number(pos?.y ?? f?.y ?? 0))
      const dir = Number(pos?.direction ?? f?.direction ?? 1)
      const zoneId = Number(pos?.zoneId ?? f?.zoneId ?? 0)
      const baseId = getFurnitureBaseId(f)
      const typeStr = String(f?.furnitureType || '')
      const typeCode = Number(f?.furnitureTypeCode || f?.typeCode || 0)
      const id = String(f?.instanceId || f?.id || `f_${i}_${fx}_${fy}`)

      if (baseId === 18010001 || typeStr === '桌椅' || typeCode === 1 || (zoneId === 102 && baseId >= 18010000 && baseId < 18020000)) {
        // 官方 18010001 points: "7:3:0:0;6:3:0:1" -> (0,0) 桌格, (0,1) 椅位
        const fpW = Math.max(1, Number(f?.gridWidth || 1))
        const fpH = Math.max(2, Number(f?.gridHeight || 2))
        const [tableX, tableY] = mapLocalCellToWorld(fx, fy, fpW, fpH, dir, 0, 0)
        const [chairX, chairY] = mapLocalCellToWorld(fx, fy, fpW, fpH, dir, 0, 1)
        const [approachX, approachY] = pickBestAdjacent(
          chairX,
          chairY,
          [[chairX - tableX, chairY - tableY], [1, 0], [-1, 0], [0, 1], [0, -1]],
          [tableX, tableY],
        )
        const [serveX, serveY] = pickBestAdjacent(
          tableX,
          tableY,
          [[-1, 0], [0, -1], [1, 0], [0, 1]],
          [chairX, chairY],
        )
        const seatFacing = directionFromDelta(tableX - chairX, tableY - chairY, 3)
        const serveFacing = directionFromDelta(tableX - serveX, tableY - serveY, 2)
        const prev = prevTableMap.get(id)
        nextTables.push({
          id,
          tableX,
          tableY,
          seatX: chairX,
          seatY: chairY,
          approachX,
          approachY,
          serveX,
          serveY,
          seatFacing,
          serveFacing,
          occupiedBy: prev?.occupiedBy || null,
          servingDish: prev?.servingDish || null,
          servingDrink: prev?.servingDrink || null,
          pendingDish: prev?.pendingDish || null,
          pendingDrink: prev?.pendingDrink || null,
          orderPlaced: prev?.orderPlaced || false,
        })
      }
      else if (baseId === 18020001 || typeStr === '灶台' || typeCode === 2 || (zoneId === 101 && baseId >= 18020000 && baseId < 18030000)) {
        // 官方 18020001 points: "2:3:-1:0" -> 站立偏移 (-1, 0)
        const skinId = resolveDisplaySkinId(f)
        const spec = skinId ? getSkinSpec(skinId) : null
        const fpW = Math.max(1, Number(f?.gridWidth || spec?.footprint?.[0] || 1))
        const fpH = Math.max(1, Number(f?.gridHeight || spec?.footprint?.[1] || 1))
        for (let cx = 0; cx < fpW; cx++) {
          for (let cy = 0; cy < fpH; cy++) {
            const [wx, wy] = mapLocalCellToWorld(fx, fy, fpW, fpH, dir, cx, cy)
            if (inRoom(wx, wy))
              stoveFurnitureCells.push([wx, wy])
          }
        }
        const [rx, ry] = rotateLocalOffset(-1, 0, dir)
        const [sx, sy] = pickBestAdjacent(fx, fy, [[rx, ry], [-1, 0], [1, 0], [0, 1], [0, -1]])
        // 厨师优先采用正面朝向 (2 或 3) 以播放 makeF 并与 chef_onlywok 的 makeF_hand 严丝合缝同步
        const rawChefFacing = directionFromDelta(fx - sx, fy - sy, 2)
        const chefFacing: FacingDirection = rawChefFacing === 1 ? 2 : rawChefFacing === 4 ? 3 : rawChefFacing
        stoves.push({
          x: sx,
          y: sy,
          stoveX: fx,
          stoveY: fy,
          facing: chefFacing,
        })
      }
      else if (baseId === 18030001 || typeStr === '出餐台' || typeCode === 3 || zoneId === 103) {
        counterFurnitureList.push({ id, x: fx, y: fy })
      }
      else if (baseId === 18070001 || typeStr === '学艺台' || typeCode === 7 || zoneId === 107) {
        // 官方 18070001 points: "11:2:0:-1" -> 站立偏移 (0, -1)，限制在学艺区附近
        const [rx, ry] = rotateLocalOffset(0, -1, dir)
        const [lx, ly] = pickBestAdjacent(fx, fy, [[rx, ry], [0, 1], [1, 0], [-1, 0], [0, -1]])
        studies.push({
          x: lx,
          y: ly,
          facing: directionFromDelta(fx - lx, fy - ly, 1),
        })
      }
    }

    // 兜底设施坐标，保证空布局也能正常演出
    if (nextTables.length === 0) {
      const defaults: Array<[number, number]> = [
        [this.bounds.minX + 5, this.bounds.minY + 3],
        [this.bounds.minX + 8, this.bounds.minY + 3],
        [this.bounds.minX + 5, this.bounds.minY + 7],
        [this.bounds.minX + 8, this.bounds.minY + 7],
      ]
      defaults.forEach(([tx, ty], idx) => {
        const id = `fallback_table_${idx}`
        const prev = prevTableMap.get(id)
        obstacles.add(cellKey(tx, ty))
        obstacles.add(cellKey(tx, ty + 1))
        seatCells.add(cellKey(tx, ty + 1))
        nextTables.push({
          id,
          tableX: tx,
          tableY: ty,
          seatX: tx,
          seatY: ty + 1,
          approachX: tx,
          approachY: ty + 2,
          serveX: tx - 1,
          serveY: ty,
          seatFacing: 1,
          serveFacing: 2,
          occupiedBy: prev?.occupiedBy || null,
          servingDish: prev?.servingDish || null,
          servingDrink: prev?.servingDrink || null,
          pendingDish: prev?.pendingDish || null,
          pendingDrink: prev?.pendingDrink || null,
          orderPlaced: prev?.orderPlaced || false,
        })
      })
    }
    if (stoves.length === 0) {
      stoves.push(
        { x: this.bounds.minX + 1, y: this.bounds.minY + 4, stoveX: this.bounds.minX + 2, stoveY: this.bounds.minY + 4, facing: 2 },
        { x: this.bounds.minX + 1, y: this.bounds.minY + 7, stoveX: this.bounds.minX + 2, stoveY: this.bounds.minY + 7, facing: 2 },
      )
    }
    if (studies.length === 0) {
      studies.push(
        { x: this.bounds.minX, y: this.bounds.minY, facing: 1 },
        { x: this.bounds.minX + 1, y: this.bounds.minY + 1, facing: 1 },
      )
    }

    // 基于真实家具分布计算大厅重心、厨房重心与旋转无关的厨房方向向量 K_dir
    const diningCenter: Point2D = {
      x: nextTables.reduce((sum, t) => sum + t.tableX, 0) / nextTables.length,
      y: nextTables.reduce((sum, t) => sum + t.tableY, 0) / nextTables.length,
    }
    let kitchenCenter: Point2D
    if (stoveFurnitureCells.length > 0) {
      kitchenCenter = {
        x: stoveFurnitureCells.reduce((sum, c) => sum + c[0], 0) / stoveFurnitureCells.length,
        y: stoveFurnitureCells.reduce((sum, c) => sum + c[1], 0) / stoveFurnitureCells.length,
      }
    }
    else if (counterFurnitureList.length > 0) {
      kitchenCenter = {
        x: counterFurnitureList.reduce((sum, c) => sum + c.x, 0) / counterFurnitureList.length,
        y: counterFurnitureList.reduce((sum, c) => sum + c.y, 0) / counterFurnitureList.length,
      }
    }
    else {
      kitchenCenter = { x: diningCenter.x - 1, y: diningCenter.y }
    }
    const kdx = kitchenCenter.x - diningCenter.x
    const kdy = kitchenCenter.y - diningCenter.y
    const kDir = Math.abs(kdx) >= Math.abs(kdy)
      ? { x: kdx >= 0 ? 1 : -1, y: 0 }
      : { x: 0, y: kdy >= 0 ? 1 : -1 }

    // 构建非厨师禁区集合（灶台占格 + 厨师站位 + 出餐台沿厨房方向内侧整片区域）
    const nonChefForbidden = new Set<string>()
    for (const [sx, sy] of stoveFurnitureCells) {
      nonChefForbidden.add(cellKey(sx, sy))
    }
    for (const s of stoves) {
      nonChefForbidden.add(cellKey(s.x, s.y))
    }
    if (counterFurnitureList.length > 0) {
      for (const cf of counterFurnitureList) {
        for (let step = 1; ; step++) {
          const kx = cf.x + kDir.x * step
          const ky = cf.y + kDir.y * step
          if (!inRoom(kx, ky))
            break
          nonChefForbidden.add(cellKey(kx, ky))
        }
      }
    }
    else {
      // 无出餐台时：将任一灶台格曼哈顿距离 <= 1 且位于 K_dir 方向侧的邻格加入禁区兜底
      const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      for (const [sx, sy] of stoveFurnitureCells) {
        for (const [dx, dy] of dirs) {
          if (dx * kDir.x + dy * kDir.y < 0)
            continue
          const nx = sx + dx
          const ny = sy + dy
          if (inRoom(nx, ny))
            nonChefForbidden.add(cellKey(nx, ny))
        }
      }
    }

    const waiterForbidden = new Set<string>(nonChefForbidden)
    for (const st of studies) {
      waiterForbidden.add(cellKey(st.x, st.y))
    }

    // 出餐台取餐点仅取大厅侧（fx - kDir.x, fy - kDir.y）及垂直侧非禁区可行走格
    const perpX = kDir.y
    const perpY = kDir.x
    const studyCornerCheck = (cx: number, cy: number) =>
      kDir.x < 0 && cy <= this.bounds.minY + 1 && cx <= this.bounds.minX + 2
    for (const cf of counterFurnitureList) {
      const candidates: Array<[number, number]> = [
        [cf.x - kDir.x, cf.y - kDir.y],
        [cf.x + perpX, cf.y + perpY],
        [cf.x - perpX, cf.y - perpY],
      ]
      for (const [cx, cy] of candidates) {
        if (!inRoom(cx, cy))
          continue
        const key = cellKey(cx, cy)
        if (obstacles.has(key) || waiterForbidden.has(key) || studyCornerCheck(cx, cy))
          continue
        counters.push({
          id: cf.id,
          x: cx,
          y: cy,
          fx: cf.x,
          fy: cf.y,
          facing: directionFromDelta(cf.x - cx, cf.y - cy, 4),
        })
        break
      }
    }

    this.hasCounterFurniture = counterFurnitureList.length > 0 && counters.length > 0

    if (counters.length === 0) {
      // 大厅重心附近安全兜底取餐点（严格避开非厨师禁区与学艺位）
      const dcx = clamp(Math.round(diningCenter.x), this.bounds.minX, this.bounds.maxX)
      const dcy = clamp(Math.round(diningCenter.y), this.bounds.minY, this.bounds.maxY)
      const maxR = Math.max(4, this.bounds.cols + this.bounds.rows)
      for (let r = 0; r <= maxR && counters.length < 3; r++) {
        for (let dy = -r; dy <= r && counters.length < 3; dy++) {
          for (let dx = -r; dx <= r && counters.length < 3; dx++) {
            if (Math.abs(dx) !== r && Math.abs(dy) !== r)
              continue
            const nx = dcx + dx
            const ny = dcy + dy
            if (!inRoom(nx, ny))
              continue
            const key = cellKey(nx, ny)
            if (obstacles.has(key) || waiterForbidden.has(key) || studyCornerCheck(nx, ny))
              continue
            counters.push({
              id: `fallback_counter_${counters.length}`,
              x: nx,
              y: ny,
              fx: nx,
              fy: ny,
              facing: directionFromDelta(kDir.x, kDir.y, 4),
            })
          }
        }
      }
    }

    // 餐桌旁服务员上菜站位：选离灶台最远的非禁区正交邻格（平局靠大厅重心）
    const stoveRefPoints: Array<[number, number]> = stoveFurnitureCells.length > 0
      ? stoveFurnitureCells
      : stoves.map(s => [s.x, s.y])
    for (const table of nextTables) {
      const rawNeighbors: Array<[number, number]> = [
        [table.tableX + 1, table.tableY],
        [table.tableX - 1, table.tableY],
        [table.tableX, table.tableY + 1],
        [table.tableX, table.tableY - 1],
      ]
      const validNeighbors = rawNeighbors.filter(([nx, ny]) =>
        !(nx === table.seatX && ny === table.seatY)
        && inRoom(nx, ny)
        && !obstacles.has(cellKey(nx, ny))
        && !nonChefForbidden.has(cellKey(nx, ny)),
      )
      const preferredNeighbors = validNeighbors.filter(([nx, ny]) => !waiterForbidden.has(cellKey(nx, ny)))
      const candidatePool = preferredNeighbors.length > 0 ? preferredNeighbors : validNeighbors
      if (candidatePool.length > 0) {
        let best = candidatePool[0]!
        let bestStoveDist = -1
        let bestDiningDist = Number.POSITIVE_INFINITY
        for (const [nx, ny] of candidatePool) {
          let minStoveDist = Number.POSITIVE_INFINITY
          for (const [sx, sy] of stoveRefPoints) {
            const d = Math.abs(nx - sx) + Math.abs(ny - sy)
            if (d < minStoveDist)
              minStoveDist = d
          }
          const diningDist = Math.hypot(nx - diningCenter.x, ny - diningCenter.y)
          if (minStoveDist > bestStoveDist || (minStoveDist === bestStoveDist && diningDist < bestDiningDist)) {
            best = [nx, ny]
            bestStoveDist = minStoveDist
            bestDiningDist = diningDist
          }
        }
        table.serveX = best[0]
        table.serveY = best[1]
        table.serveFacing = directionFromDelta(table.tableX - best[0], table.tableY - best[1], 2)
      }
    }

    this.obstacles = obstacles
    this.seatCells = seatCells
    this.nonChefForbiddenCells = nonChefForbidden
    this.waiterForbiddenCells = waiterForbidden
    this.diningCenter = diningCenter
    this.tables = nextTables
    this.stoveSpots = stoves
    this.counterSpots = counters
    this.studySpots = studies

    // 保安室外绕店外环巡逻路径（严格沿外墙外草地/步道矩形环路正交连接，永不进入室内）
    const outMinX = this.bounds.minX - GUARD_OUTDOOR_RING_OFFSET
    const outMaxX = this.bounds.maxX + GUARD_OUTDOOR_RING_OFFSET
    const outMinY = this.bounds.minY - GUARD_OUTDOOR_RING_OFFSET
    const outMaxY = this.bounds.maxY + GUARD_OUTDOOR_RING_OFFSET
    const midX = (this.bounds.minX + this.bounds.maxX) / 2
    const midY = (this.bounds.minY + this.bounds.maxY) / 2
    this.patrolWaypoints = [
      { x: outMaxX, y: midY },
      { x: outMaxX, y: outMaxY },
      { x: midX, y: outMaxY },
      { x: outMinX, y: outMaxY },
      { x: outMinX, y: midY },
      { x: outMinX, y: outMinY },
      { x: midX, y: outMinY },
      { x: outMaxX, y: outMinY },
    ]
    this.ownerLawnWaypoints = buildOwnerLawnPath(this.bounds)
  }

  private planPath(fromX: number, fromY: number, toX: number, toY: number, extraBlocked?: ReadonlySet<string>): Point2D[] {
    return findGridPath(fromX, fromY, toX, toY, this.obstacles, this.bounds, extraBlocked)
  }

  private syncDynamicFields(visit: any): void {
    // 1. 菜品列表（按 kind 区分主菜与配餐饮料）与售罄状态
    const rawSlots = Array.isArray(visit?.slots)
      ? visit.slots.filter((s: any) => s?.active !== false && Number(s?.dishId || 0) > 0)
      : (Array.isArray(visit?.dishes) ? visit.dishes : [])
    this.activeDishes = rawSlots
      .map((d: any): ActiveDishInfo => {
        const rawKind = Number(d?.kind ?? (d?.kindName === '配餐' ? 2 : d?.kindName === '主菜' ? 1 : 1))
        return {
          dishId: Number(d?.dishId || d?.id || 0),
          dishName: String(d?.dishName || d?.name || ''),
          dishImg: String(d?.dishIcon || d?.image || d?.img || (d?.dishId ? `/restaurant-assets/dishes/${d.dishId}.png` : '')),
          stock: Number(d?.stock ?? d?.remainCount ?? d?.count ?? 1),
          kind: rawKind === 2 ? 2 : 1,
        }
      })
      .filter((d: ActiveDishInfo) => d.dishId > 0)
    this.mainDishes = this.activeDishes.filter(d => d.kind === 1)
    this.sideDrinks = this.activeDishes.filter(d => d.kind === 2)

    const hasStock = this.activeDishes.some(d => d.stock > 0)
    const sellOutAtMs = Number(visit?.businessForecast?.sellOutAtMs || 0)
    const forecastSoldOut = Boolean(visit?.businessForecast?.soldOut)
      || (sellOutAtMs > 0 && sellOutAtMs <= Date.now() && !hasStock)
    this.isSoldOut = (this.activeDishes.length > 0 && !hasStock) || forecastSoldOut

    const ordersPerHour = Number(visit?.businessForecast?.ordersPerHour || 0)
    const baseDiners = ordersPerHour > 0
      ? Math.round(ordersPerHour / 10) + 2
      : Math.min(4, this.tables.length)
    const maxCap = Math.min(this.tables.length, SCENE_SIM_TUNING.MAX_DINERS)
    this.targetDinerCount = this.isSoldOut
      ? Math.min(2, maxCap)
      : clamp(baseDiners, Math.min(SCENE_SIM_TUNING.MIN_DINERS, maxCap), Math.max(1, maxCap))

    // 2. 员工同步（跳过已到期员工）
    const rawStaffs = Array.isArray(visit?.employees)
      ? visit.employees
      : (Array.isArray(visit?.staffs) ? visit.staffs : [])
    const staffs = rawStaffs.filter((st: any) => !st?.expired)
    const chefStaffs: any[] = []
    const waiterStaffs: any[] = []
    const guardStaffs: any[] = []
    for (const st of staffs) {
      const roleNum = Number(st?.role ?? st?.roleType ?? st?.jobType ?? 0)
      const roleKey = String(st?.roleName || st?.role || st?.job || st?.type || '').toLowerCase()
      if (roleNum === 1 || roleKey.includes('cook') || roleKey.includes('chef') || roleKey.includes('厨')) {
        chefStaffs.push(st)
      }
      else if (roleNum === 2 || roleKey.includes('waiter') || roleKey.includes('server') || roleKey.includes('服务')) {
        waiterStaffs.push(st)
      }
      else if (roleNum === 3 || roleKey.includes('guard') || roleKey.includes('security') || roleKey.includes('安保') || roleKey.includes('保安')) {
        guardStaffs.push(st)
      }
    }

    // 明确提供 employees/staffs 数组时严格按实际在职人数生成（0 人即不生成、不设上限）；完全未提供时兜底 1 厨师 + 1 服务员 + 0 保安
    const hasExplicitEmployees = Array.isArray(visit?.employees) || Array.isArray(visit?.staffs)
    const inRoomBounds = (x: number, y: number) =>
      x >= this.bounds.minX && x <= this.bounds.maxX && y >= this.bounds.minY && y <= this.bounds.maxY

    const chefCount = hasExplicitEmployees ? chefStaffs.length : Math.max(chefStaffs.length, 1)
    const usedChefCells = new Set<string>()
    const studyCellSet = new Set(this.studySpots.map(s => cellKey(s.x, s.y)))
    const pickOverflowChefCell = (anchorX: number, anchorY: number): [number, number] => {
      const ax = clamp(Math.round(anchorX), this.bounds.minX, this.bounds.maxX)
      const ay = clamp(Math.round(anchorY), this.bounds.minY, this.bounds.maxY)
      const maxR = Math.max(6, this.bounds.cols + this.bounds.rows)
      const passes: Array<{ kitchenOnly: boolean, avoidStudy: boolean }> = [
        { kitchenOnly: true, avoidStudy: true },
        { kitchenOnly: false, avoidStudy: true },
        { kitchenOnly: false, avoidStudy: false },
      ]
      for (const pass of passes) {
        for (let r = 0; r <= maxR; r++) {
          const candidates: Array<[number, number]> = []
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (r > 0 && Math.max(Math.abs(dx), Math.abs(dy)) !== r)
                continue
              const nx = ax + dx
              const ny = ay + dy
              if (!inRoomBounds(nx, ny))
                continue
              const k = cellKey(nx, ny)
              if (this.obstacles.has(k) || usedChefCells.has(k))
                continue
              if (pass.kitchenOnly && !this.nonChefForbiddenCells.has(k))
                continue
              if (pass.avoidStudy && studyCellSet.has(k))
                continue
              candidates.push([nx, ny])
            }
          }
          if (candidates.length > 0) {
            candidates.sort((a, b) => {
              const da = Math.hypot(a[0] - ax, a[1] - ay)
              const db = Math.hypot(b[0] - ax, b[1] - ay)
              return da - db || a[1] - b[1] || a[0] - b[0]
            })
            return candidates[0]!
          }
        }
      }
      return [ax, ay]
    }

    this.chefs = []
    for (let idx = 0; idx < chefCount; idx++) {
      const spot = this.stoveSpots[idx % this.stoveSpots.length]!
      const st = chefStaffs[idx]
      const safe = resolveSafeRoleAndSkin(CHEF_ROLES[idx % CHEF_ROLES.length]!, 'default', 'chef')
      const hasOwnStove = idx < this.stoveSpots.length && !usedChefCells.has(cellKey(spot.x, spot.y))
      const [cx, cy] = hasOwnStove ? [spot.x, spot.y] : pickOverflowChefCell(spot.x, spot.y)
      usedChefCells.add(cellKey(cx, cy))
      this.chefs.push({
        id: `chef_${idx}`,
        role: safe.role,
        name: String(st?.name || `厨师${idx + 1}`),
        x: cx,
        y: cy,
        stoveX: spot.stoveX,
        stoveY: spot.stoveY,
        facingDir: spot.facing,
        atStove: hasOwnStove,
      })
    }

    const waiterCount = hasExplicitEmployees ? waiterStaffs.length : Math.max(waiterStaffs.length, 1)
    if (this.waiters.length !== waiterCount) {
      this.waiters = []
      for (let idx = 0; idx < waiterCount; idx++) {
        const rawStart = this.counterSpots[idx % this.counterSpots.length] || { id: '', x: Math.round(this.diningCenter.x), y: Math.round(this.diningCenter.y), fx: Math.round(this.diningCenter.x), fy: Math.round(this.diningCenter.y), facing: 4 as FacingDirection }
        const waiterId = `waiter_${idx}`
        const [wx, wy] = this.pickUnreservedWalkable(rawStart.x, rawStart.y, waiterId, this.waiterForbiddenCells)
        const st = waiterStaffs[idx]
        const safe = resolveSafeRoleAndSkin(WAITER_ROLES[idx % WAITER_ROLES.length]!, 'default', 'waiter')
        this.waiters.push({
          id: waiterId,
          role: safe.role,
          name: String(st?.name || `服务员${idx + 1}`),
          x: wx,
          y: wy,
          facingDir: rawStart.facing,
          phase: 'idle',
          path: [],
          timer: 0.2 + (idx % 6) * 0.25,
          targetTableId: '',
          targetCounterIndex: idx % Math.max(1, this.counterSpots.length),
          reservedTableId: '',
          carryTableId: '',
          carryDish: null,
          carryDrink: null,
          targetCounterFacing: rawStart.facing,
          targetServeFacing: 2,
        })
      }
    }

    const guardCount = guardStaffs.length
    if (this.guards.length !== guardCount) {
      const wps = this.patrolWaypoints
      const segLengths: number[] = []
      let totalPerimeter = 0
      for (let i = 0; i < wps.length; i++) {
        const a = wps[i]!
        const b = wps[(i + 1) % wps.length]!
        const len = Math.hypot(b.x - a.x, b.y - a.y)
        segLengths.push(len)
        totalPerimeter += len
      }
      this.guards = Array.from({ length: guardCount }, (_, idx) => {
        const st = guardStaffs[idx]
        const safe = resolveSafeRoleAndSkin(GUARD_ROLES[idx % GUARD_ROLES.length]!, 'default', 'guard')
        let gx = wps[0]?.x ?? 0
        let gy = wps[0]?.y ?? 0
        let nextWpIdx = wps.length > 1 ? 1 : 0
        let guardFacing: FacingDirection = 3
        if (wps.length > 0 && totalPerimeter > 0) {
          let remain = (idx / Math.max(1, guardCount)) * totalPerimeter
          for (let s = 0; s < wps.length; s++) {
            const segLen = segLengths[s] || 0
            if (remain <= segLen || s === wps.length - 1) {
              const a = wps[s]!
              const b = wps[(s + 1) % wps.length]!
              const t = segLen > 0 ? clamp(remain / segLen, 0, 1) : 0
              gx = a.x + (b.x - a.x) * t
              gy = a.y + (b.y - a.y) * t
              nextWpIdx = (s + 1) % wps.length
              guardFacing = directionFromDelta(b.x - a.x, b.y - a.y, 3)
              break
            }
            remain -= segLen
          }
        }
        return {
          id: `guard_${idx}`,
          role: safe.role,
          name: String(st?.name || `保安${idx + 1}`),
          x: gx,
          y: gy,
          facingDir: guardFacing,
          phase: 'idle',
          waypointIndex: nextWpIdx,
          path: [],
          timer: 0.8 + (idx % 5) * 0.45,
        }
      })
    }

    // 3. 偷师者（严格按 visit.learners 真实人数，每人落在互不重叠的非障碍整数可走格上）
    const rawLearners = Array.isArray(visit?.learners) ? visit.learners : []
    const occupiedLearnerCells = new Set<string>()
    const chefCells = new Set(this.chefs.map(c => cellKey(c.x, c.y)))

    const pickDistinctLearnerCell = (anchorX: number, anchorY: number): [number, number] => {
      const ax = clamp(Math.round(anchorX), this.bounds.minX, this.bounds.maxX)
      const ay = clamp(Math.round(anchorY), this.bounds.minY, this.bounds.maxY)
      const canUse = (cx: number, cy: number, avoidChefs: boolean) => {
        if (!inRoomBounds(cx, cy))
          return false
        const k = cellKey(cx, cy)
        if (this.obstacles.has(k) || occupiedLearnerCells.has(k))
          return false
        if (avoidChefs && chefCells.has(k))
          return false
        return true
      }
      if (canUse(ax, ay, true))
        return [ax, ay]
      for (const avoidChefs of [true, false]) {
        for (let r = 1; r <= 6; r++) {
          const candidates: Array<[number, number]> = []
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== r)
                continue
              const nx = ax + dx
              const ny = ay + dy
              if (canUse(nx, ny, avoidChefs))
                candidates.push([nx, ny])
            }
          }
          if (candidates.length > 0) {
            candidates.sort((a, b) => {
              const da = Math.hypot(a[0] - ax, a[1] - ay)
              const db = Math.hypot(b[0] - ax, b[1] - ay)
              return da - db || a[1] - b[1] || a[0] - b[0]
            })
            return candidates[0]!
          }
        }
      }
      return [ax, ay]
    }

    this.learners = rawLearners.map((l: any, idx: number) => {
      const baseSpot = this.studySpots[idx % this.studySpots.length]!
      const gid = String(l?.gid || l?.dispatchId || idx)
      const safe = resolveSafeRoleAndSkin(resolveMainCharacterRole(l?.characterId, gid), 'clo01', 'learner')
      const [lx, ly] = pickDistinctLearnerCell(baseSpot.x, baseSpot.y)
      occupiedLearnerCells.add(cellKey(lx, ly))
      return {
        id: `learner_${gid}_${idx}`,
        role: safe.role,
        skin: safe.skin,
        name: String(l?.name || '偷师者'),
        x: lx,
        y: ly,
        facingDir: baseSpot.facing,
      }
    })

    // 4. 垃圾（按 trashId 稳定哈希到大厅可行走格，刷新不跳动、不叠家具）
    const rawTrashes = Array.isArray(visit?.social?.trashes) ? visit.social.trashes : []
    const hallMinX = this.bounds.minX + 4
    const hallMaxX = Math.max(hallMinX + 2, this.bounds.maxX - 1)
    const hallMinY = this.bounds.minY + 1
    const hallMaxY = Math.max(hallMinY + 2, this.bounds.maxY - 1)

    this.trashes = rawTrashes.map((tr: any, idx: number) => {
      const trashId = String(tr?.trashId || tr?.trash_id || `trash_${idx}`)
      const h1 = hashStringToUint32(`trash-x:${this.gid}:${trashId}`)
      const h2 = hashStringToUint32(`trash-y:${this.gid}:${trashId}`)
      const spanX = Math.max(1, Math.floor(hallMaxX - hallMinX))
      const spanY = Math.max(1, Math.floor(hallMaxY - hallMinY))
      let gx = hallMinX + (h1 % (spanX * 2)) * 0.5
      let gy = hallMinY + (h2 % (spanY * 2)) * 0.5
      if (this.obstacles.has(cellKey(gx, gy))) {
        gx = clamp(gx + 0.65, hallMinX, hallMaxX)
        gy = clamp(gy + 0.55, hallMinY, hallMaxY)
      }
      const visual = resolveTrashSpriteKey(tr?.appearanceId ?? tr?.appearance_id, trashId)
      return {
        id: `trash_${trashId}`,
        trashId,
        appearanceId: visual.appearanceId,
        trashSpriteKey: visual.key,
        placerGid: String(tr?.placerGid || tr?.placer_gid || ''),
        x: Number(gx.toFixed(2)),
        y: Number(gy.toFixed(2)),
      }
    })

    // 5. 社交道具 / 花篮（使用真实 x, y 坐标，越界时安全兜底到门口附近）
    const rawSocialItems = Array.isArray(visit?.social?.socialItems) ? visit.social.socialItems : []
    this.socialProps = rawSocialItems.map((si: any, idx: number) => {
      const instanceId = String(si?.instanceId || si?.instance_id || `social_${idx}`)
      const rawX = Number(si?.x)
      const rawY = Number(si?.y)
      const hasValidPos = Number.isFinite(rawX) && Number.isFinite(rawY) && (rawX > 0 || rawY > 0)
      const x = hasValidPos
        ? rawX
        : clamp(this.bounds.doorInsideX - 1.2 + idx * 0.9, this.bounds.minX + 1, this.bounds.maxX - 1)
      const y = hasValidPos
        ? rawY
        : clamp(this.bounds.doorInsideY + 0.6, this.bounds.minY + 1, this.bounds.maxY - 1)
      const itemId = Number(si?.itemId || si?.item_id || 0)
      const useConfigId = Number(si?.useConfigId || si?.use_config_id || 0)
      const visual = resolveSocialItemVisual(itemId, useConfigId)
      const safe = resolveSafeRoleAndSkin(visual.spineRole, 'default', 'social')
      return {
        id: `social_${instanceId}`,
        instanceId,
        itemId,
        useConfigId,
        spineRole: safe.role,
        fallbackIcon: visual.fallbackIcon,
        placerGid: String(si?.placerGid || si?.placer_gid || ''),
        placerAvatarUrl: String(si?.placerAvatarUrl || si?.placer_avatar_url || ''),
        expiresAt: Number(si?.expiresAt || si?.expires_at || 0),
        x,
        y,
      }
    })
  }

  private initOwner(visit: any): void {
    if (!SCENE_SIM_TUNING.SHOW_HOST_OWNER) {
      this.owner = null
      return
    }
    const ownerId = `owner_${this.gid}`
    const lawnPts = this.ownerLawnWaypoints.length >= 2 ? this.ownerLawnWaypoints : buildOwnerLawnPath(this.bounds)
    const startPt = lawnPts[0]!
    const nextPt = lawnPts[1]!
    const charId = visit?.info?.characterId ?? visit?.characterId
    const ownerName = String(visit?.info?.name || visit?.name || visit?.restaurantName || '店主')
    const safe = resolveSafeRoleAndSkin(resolveMainCharacterRole(charId, this.gid), 'clo01', 'owner')
    this.owner = {
      id: ownerId,
      role: safe.role,
      skin: safe.skin,
      name: ownerName,
      x: startPt.x,
      y: startPt.y,
      facingDir: directionFromDelta(nextPt.x - startPt.x, nextPt.y - startPt.y, 2),
      phase: 'walk',
      waypointIndex: 1,
      directionSign: 1,
      path: [{ x: nextPt.x, y: nextPt.y }],
      timer: 0,
    }
  }

  private initPassersby(): void {
    this.passersby = []
    for (let i = 0; i < SCENE_SIM_TUNING.PASSERBY_COUNT; i++) {
      this.passersby.push(this.createPasserby(i, true))
    }
  }

  private createPasserby(idx: number, randomProgress: boolean): InternalPasserby {
    const dirSign: 1 | -1 = idx % 2 === 0 ? 1 : -1
    const role = CUSTOMER_ROLES[Math.floor(this.rng() * CUSTOMER_ROLES.length)]!
    const speed = SCENE_SIM_TUNING.WALK_SPEED_PASSERBY * (0.85 + this.rng() * 0.3)
    const lanes = [-1.5, -2.3, -3.1] as const
    const laneOffset = lanes[idx % lanes.length]!

    if (this.bounds.doorWall === 'right') {
      // 官方街区 zone 104 (y ∈ [-4, -1])，沿右后墙外主干道往返漫步，远离 y=2 墙线
      const minSpanX = this.bounds.minX - 0.8
      const maxSpanX = this.bounds.maxX - 0.5
      const startX = dirSign === 1 ? minSpanX : maxSpanX
      const endX = dirSign === 1 ? maxSpanX : minSpanX
      const progress = randomProgress ? this.rng() : 0
      const x = startX + (endX - startX) * progress
      return {
        id: `passerby_${idx}`,
        role,
        x,
        y: laneOffset,
        facingDir: directionFromDelta(endX - startX, 0, 2),
        targetX: endX,
        targetY: laneOffset,
        speed,
        directionSign: dirSign,
      }
    }

    // 门在左上墙时，街道沿 x ∈ [-4, -1] 走 y 方向
    const minSpanY = this.bounds.minY - 0.8
    const maxSpanY = this.bounds.maxY - 0.5
    const startY = dirSign === 1 ? minSpanY : maxSpanY
    const endY = dirSign === 1 ? maxSpanY : minSpanY
    const progress = randomProgress ? this.rng() : 0
    const y = startY + (endY - startY) * progress
    return {
      id: `passerby_${idx}`,
      role,
      x: laneOffset,
      y,
      facingDir: directionFromDelta(0, endY - startY, 3),
      targetX: laneOffset,
      targetY: endY,
      speed,
      directionSign: dirSign,
    }
  }

  /**
   * 保证第 0 秒起就有 2~3 位顾客在真实椅位上就坐/用餐，无需等待漫长入场才看到用餐演出。
   */
  private seedInitialDiners(): void {
    const desired = Math.min(this.tables.length, Math.max(2, Math.min(3, this.targetDinerCount)))
    for (let i = 0; i < desired; i++) {
      const table = this.tables.find(t => !t.occupiedBy)
      if (!table)
        break
      const dish = this.pickMainDish()
      const drink = this.pickSideDrink()
      const id = `customer_${++this.customerSeq}`
      const startEating = i < Math.max(1, desired - 1)
      table.occupiedBy = id
      table.servingDish = startEating && dish.dishId > 0 ? dish : null
      table.servingDrink = startEating && drink ? drink : null
      table.pendingDish = !startEating && dish.dishId > 0 ? dish : null
      table.pendingDrink = !startEating && drink ? drink : null
      table.orderPlaced = false
      this.customers.push({
        id,
        role: CUSTOMER_ROLES[Math.floor(this.rng() * CUSTOMER_ROLES.length)]!,
        x: table.seatX,
        y: table.seatY,
        facingDir: table.seatFacing,
        phase: startEating ? 'eating' : 'sitting',
        tableId: table.id,
        path: [],
        timer: startEating ? (4.5 + this.rng() * 5.0) : (1.2 + this.rng() * 0.8),
        dishId: startEating ? dish.dishId : 0,
        dishName: startEating ? dish.dishName : '',
        dishImg: startEating ? dish.dishImg : '',
      })
    }
  }

  private pickFromPool(pool: ActiveDishInfo[]): { dishId: number, dishName: string, dishImg: string } | null {
    if (pool.length === 0)
      return null
    const withStock = pool.filter(d => d.stock > 0)
    const candidates = withStock.length > 0 ? withStock : pool
    const chosen = candidates[Math.floor(this.rng() * candidates.length)]!
    return {
      dishId: chosen.dishId,
      dishName: chosen.dishName,
      dishImg: chosen.dishImg,
    }
  }

  private pickMainDish(): { dishId: number, dishName: string, dishImg: string } {
    const picked = this.pickFromPool(this.mainDishes) || this.pickFromPool(this.activeDishes)
    return picked || { dishId: 0, dishName: '', dishImg: '' }
  }

  private pickSideDrink(): { dishId: number, dishName: string, dishImg: string } | null {
    return this.pickFromPool(this.sideDrinks)
  }

  public step(rawDtSec: number): void {
    const dt = clamp(Number.isFinite(rawDtSec) ? rawDtSec : 0, 0, 0.25)
    if (dt <= 0)
      return

    this.stepOwner(dt)
    this.stepWaiters(dt)
    this.stepGuards(dt)
    this.stepCustomers(dt)
    this.stepPassersby(dt)
    this.stepBubbles(dt)
  }

  private useCounterFlow(): boolean {
    return this.hasCounterFurniture && this.waiters.length > 0 && this.counterSpots.length > 0
  }

  /**
   * 将某桌做好的菜放到一台空闲的出餐台上（每台最多同时 1 份主菜 + 1 份饮料）。
   * 返回是否成功摆台。
   */
  private placeOrderOnCounter(table: TableSlot): boolean {
    if (this.counterSpots.length === 0)
      return false
    const needMain = Boolean(table.pendingDish && table.pendingDish.dishId > 0)
    const needDrink = Boolean(table.pendingDrink && table.pendingDrink.dishId > 0)
    if (!needMain && !needDrink)
      return false

    // 选择尚未被主菜/饮料占满的出餐台
    let chosenIdx = -1
    for (let idx = 0; idx < this.counterSpots.length; idx++) {
      const onCounter = this.counterDishes.filter(d => d.counterIndex === idx)
      const hasMain = onCounter.some(d => d.kind === 'main')
      const hasDrink = onCounter.some(d => d.kind === 'drink')
      if ((!needMain || !hasMain) && (!needDrink || !hasDrink)) {
        chosenIdx = idx
        break
      }
    }
    if (chosenIdx < 0)
      return false

    const spot = this.counterSpots[chosenIdx]!
    if (needMain && table.pendingDish) {
      this.counterDishes.push({
        id: `counter_dish_${++this.counterDishSeq}_main`,
        counterFurnitureId: spot.id,
        counterIndex: chosenIdx,
        tableId: table.id,
        kind: 'main',
        dishId: table.pendingDish.dishId,
        dishName: table.pendingDish.dishName,
        dishImg: table.pendingDish.dishImg,
        x: spot.fx,
        y: spot.fy,
        reservedBy: null,
      })
    }
    if (needDrink && table.pendingDrink) {
      this.counterDishes.push({
        id: `counter_dish_${++this.counterDishSeq}_drink`,
        counterFurnitureId: spot.id,
        counterIndex: chosenIdx,
        tableId: table.id,
        kind: 'drink',
        dishId: table.pendingDrink.dishId,
        dishName: table.pendingDrink.dishName,
        dishImg: table.pendingDrink.dishImg,
        x: spot.fx,
        y: spot.fy,
        reservedBy: null,
      })
    }
    table.orderPlaced = true
    return true
  }

  private isCellReservedByOther(cx: number, cy: number, selfId: string): boolean {
    const k = cellKey(cx, cy)
    for (const c of this.chefs) {
      if (c.id !== selfId && cellKey(c.x, c.y) === k)
        return true
    }
    for (const l of this.learners) {
      if (l.id !== selfId && cellKey(l.x, l.y) === k)
        return true
    }
    for (const w of this.waiters) {
      if (w.id === selfId)
        continue
      if (cellKey(w.x, w.y) === k)
        return true
      const dest = w.path[w.path.length - 1]
      if (dest && cellKey(dest.x, dest.y) === k)
        return true
    }
    return false
  }

  private pickUnreservedWalkable(tx: number, ty: number, selfId: string, extraBlocked?: ReadonlySet<string>): [number, number] {
    const bx = clamp(Math.round(tx), this.bounds.minX, this.bounds.maxX)
    const by = clamp(Math.round(ty), this.bounds.minY, this.bounds.maxY)
    const isValid = (cx: number, cy: number, checkReserved: boolean) =>
      cx >= this.bounds.minX && cx <= this.bounds.maxX
      && cy >= this.bounds.minY && cy <= this.bounds.maxY
      && !this.obstacles.has(cellKey(cx, cy))
      && !extraBlocked?.has(cellKey(cx, cy))
      && (!checkReserved || !this.isCellReservedByOther(cx, cy, selfId))
    if (isValid(bx, by, true))
      return [bx, by]
    const maxR = Math.max(6, this.bounds.cols + this.bounds.rows)
    for (let r = 1; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r)
            continue
          const nx = bx + dx
          const ny = by + dy
          if (isValid(nx, ny, true))
            return [nx, ny]
        }
      }
    }
    for (let r = 0; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dy) !== r)
            continue
          const nx = bx + dx
          const ny = by + dy
          if (isValid(nx, ny, false))
            return [nx, ny]
        }
      }
    }
    return [bx, by]
  }

  private stepOwner(dt: number): void {
    if (!this.owner)
      return
    const lawnPts = this.ownerLawnWaypoints.length >= 2 ? this.ownerLawnWaypoints : buildOwnerLawnPath(this.bounds)
    if (this.owner.phase === 'idle') {
      this.owner.timer -= dt
      if (this.owner.timer <= 0) {
        const target = lawnPts[clamp(this.owner.waypointIndex, 0, lawnPts.length - 1)]!
        this.owner.path = [{ x: target.x, y: target.y }]
        this.owner.phase = 'walk'
      }
    }
    else {
      const m = moveAlongPath(this.owner.x, this.owner.y, this.owner.path, SCENE_SIM_TUNING.WALK_SPEED_OWNER * dt)
      this.owner.x = m.x
      this.owner.y = m.y
      this.owner.facingDir = directionFromDelta(m.dx, m.dy, this.owner.facingDir)
      if (m.arrived) {
        if (this.owner.waypointIndex >= lawnPts.length - 1) {
          this.owner.directionSign = -1
          this.owner.waypointIndex = Math.max(0, lawnPts.length - 2)
          this.owner.phase = 'idle'
          this.owner.timer = 0.8 + this.rng() * 0.8
        }
        else if (this.owner.waypointIndex <= 0) {
          this.owner.directionSign = 1
          this.owner.waypointIndex = Math.min(lawnPts.length - 1, 1)
          this.owner.phase = 'idle'
          this.owner.timer = 0.8 + this.rng() * 0.8
        }
        else {
          this.owner.waypointIndex += this.owner.directionSign
          const nextPt = lawnPts[clamp(this.owner.waypointIndex, 0, lawnPts.length - 1)]!
          this.owner.path = [{ x: nextPt.x, y: nextPt.y }]
        }
      }
    }
  }

  private stepWaiters(dt: number): void {
    for (const w of this.waiters) {
      if (w.phase === 'to_counter') {
        const m = moveAlongPath(w.x, w.y, w.path, SCENE_SIM_TUNING.WALK_SPEED_WAITER * dt)
        w.x = m.x
        w.y = m.y
        w.facingDir = directionFromDelta(m.dx, m.dy, w.facingDir)
        if (m.arrived) {
          const stillHasOrder = this.counterDishes.some(d => d.reservedBy === w.id && d.tableId === w.reservedTableId)
          if (stillHasOrder) {
            w.phase = 'pickup'
            w.timer = 0.4 + this.rng() * 0.4
            w.facingDir = w.targetCounterFacing
          }
          else {
            w.reservedTableId = ''
            w.phase = 'idle'
            w.timer = 0.25
          }
        }
      }
      else if (w.phase === 'pickup') {
        w.timer -= dt
        if (w.timer <= 0) {
          const picked = this.counterDishes.filter(d => d.reservedBy === w.id && d.tableId === w.reservedTableId)
          this.counterDishes = this.counterDishes.filter(d => !(d.reservedBy === w.id && d.tableId === w.reservedTableId))
          const mainEntry = picked.find(d => d.kind === 'main')
          const drinkEntry = picked.find(d => d.kind === 'drink')
          const target = this.tables.find(t => t.id === w.reservedTableId)
          if ((mainEntry || drinkEntry) && target) {
            w.carryDish = mainEntry ? { dishId: mainEntry.dishId, dishName: mainEntry.dishName, dishImg: mainEntry.dishImg } : null
            w.carryDrink = drinkEntry ? { dishId: drinkEntry.dishId, dishName: drinkEntry.dishName, dishImg: drinkEntry.dishImg } : null
            w.carryTableId = target.id
            w.targetTableId = target.id
            w.targetServeFacing = target.serveFacing
            const [sx, sy] = this.pickUnreservedWalkable(target.serveX, target.serveY, w.id, this.waiterForbiddenCells)
            w.path = this.planPath(w.x, w.y, sx, sy, this.waiterForbiddenCells)
            w.phase = 'to_table'
          }
          else {
            w.carryDish = null
            w.carryDrink = null
            w.carryTableId = ''
            w.reservedTableId = ''
            w.phase = 'idle'
            w.timer = 0.25
          }
        }
      }
      else if (w.phase === 'to_table') {
        const m = moveAlongPath(w.x, w.y, w.path, SCENE_SIM_TUNING.WALK_SPEED_WAITER * dt)
        w.x = m.x
        w.y = m.y
        w.facingDir = directionFromDelta(m.dx, m.dy, w.facingDir)
        if (m.arrived) {
          const table = this.tables.find(t => t.id === w.carryTableId)
          if (table && (w.carryDish || w.carryDrink)) {
            table.servingDish = w.carryDish
            table.servingDrink = w.carryDrink
            table.pendingDish = null
            table.pendingDrink = null
            table.orderPlaced = false
            const cust = this.customers.find(c => c.tableId === table.id && c.phase === 'sitting')
            if (cust) {
              cust.dishId = w.carryDish?.dishId || w.carryDrink?.dishId || 0
              cust.dishName = w.carryDish?.dishName || w.carryDrink?.dishName || ''
              cust.dishImg = w.carryDish?.dishImg || w.carryDrink?.dishImg || ''
              cust.phase = 'eating'
              cust.timer = 5.0 + this.rng() * 4.5
            }
          }
          w.carryDish = null
          w.carryDrink = null
          w.carryTableId = ''
          w.reservedTableId = ''
          w.phase = 'serve'
          w.timer = 0.7 + this.rng() * 0.5
          w.facingDir = w.targetServeFacing
        }
      }
      else if (w.phase === 'serve') {
        w.timer -= dt
        if (w.timer <= 0) {
          w.phase = 'idle'
          w.timer = 0.2
        }
      }
      else {
        // idle：仅当出餐台存在未预定的待取菜时才前往取餐，绝不凭空取菜
        w.timer -= dt
        if (w.timer <= 0) {
          const nextOrder = this.counterDishes.find(d => !d.reservedBy)
          if (nextOrder) {
            for (const d of this.counterDishes) {
              if (!d.reservedBy && d.counterIndex === nextOrder.counterIndex && d.tableId === nextOrder.tableId) {
                d.reservedBy = w.id
              }
            }
            const spot = this.counterSpots[nextOrder.counterIndex] || this.counterSpots[0]
            if (spot) {
              const [cx, cy] = this.pickUnreservedWalkable(spot.x, spot.y, w.id, this.waiterForbiddenCells)
              w.targetCounterIndex = nextOrder.counterIndex
              w.reservedTableId = nextOrder.tableId
              w.targetCounterFacing = spot.facing
              w.path = this.planPath(w.x, w.y, cx, cy, this.waiterForbiddenCells)
              w.phase = 'to_counter'
            }
            else {
              w.timer = 0.3
            }
          }
          else {
            w.timer = 0.25
          }
        }
      }
    }
  }

  private stepGuards(dt: number): void {
    for (const g of this.guards) {
      if (g.phase === 'walk') {
        const m = moveAlongPath(g.x, g.y, g.path, SCENE_SIM_TUNING.WALK_SPEED_GUARD * dt)
        g.x = m.x
        g.y = m.y
        g.facingDir = directionFromDelta(m.dx, m.dy, g.facingDir)
        if (m.arrived) {
          g.phase = this.rng() < 0.4 ? 'idle_sp' : 'idle'
          g.timer = 1.6 + this.rng() * 2.2
          g.waypointIndex = (g.waypointIndex + 1) % this.patrolWaypoints.length
        }
      }
      else {
        g.timer -= dt
        if (g.timer <= 0) {
          const wp = this.patrolWaypoints[g.waypointIndex % this.patrolWaypoints.length]!
          // 室外绕店外环巡逻点已按顺时针正交沿四条外边排布，直连下一环路点绝不进入室内
          g.path = [{ x: wp.x, y: wp.y }]
          g.phase = 'walk'
        }
      }
    }
  }

  private stepCustomers(dt: number): void {
    this.spawnTimer -= dt
    const activeDiners = this.customers.filter(c => c.phase !== 'leaving').length
    if (this.spawnTimer <= 0 && activeDiners < this.targetDinerCount) {
      const freeTables = this.tables.filter(t => !t.occupiedBy)
      if (freeTables.length > 0) {
        const table = freeTables[Math.floor(this.rng() * freeTables.length)]!
        const id = `customer_${++this.customerSeq}`
        table.occupiedBy = id
        table.servingDish = null
        table.servingDrink = null
        table.pendingDish = null
        table.pendingDrink = null
        table.orderPlaced = false

        const startX = this.bounds.doorOutsideX
        const startY = this.bounds.doorOutsideY
        // 严格正交穿过门洞 -> 门内可走格 -> BFS 走到座位旁可走格 -> 最后一格正交入座
        const insidePath = this.planPath(this.bounds.doorInsideX, this.bounds.doorInsideY, table.approachX, table.approachY)
        const fullPath: Point2D[] = [
          { x: this.bounds.doorX, y: this.bounds.doorY },
          { x: this.bounds.doorInsideX, y: this.bounds.doorInsideY },
          ...insidePath,
          { x: table.seatX, y: table.seatY },
        ]

        this.customers.push({
          id,
          role: CUSTOMER_ROLES[Math.floor(this.rng() * CUSTOMER_ROLES.length)]!,
          x: startX,
          y: startY,
          facingDir: directionFromDelta(this.bounds.doorX - startX, this.bounds.doorY - startY, 3),
          phase: 'entering',
          tableId: table.id,
          path: fullPath,
          timer: 0,
          dishId: 0,
          dishName: '',
          dishImg: '',
        })
      }
      this.spawnTimer = 1.4 + this.rng() * 2.2
    }

    const counterFlowEnabled = this.useCounterFlow()
    const nextCustomers: InternalCustomer[] = []
    for (const c of this.customers) {
      const table = this.tables.find(t => t.id === c.tableId)
      if (c.phase === 'entering') {
        const m = moveAlongPath(c.x, c.y, c.path, SCENE_SIM_TUNING.WALK_SPEED_CUSTOMER * dt)
        c.x = m.x
        c.y = m.y
        c.facingDir = directionFromDelta(m.dx, m.dy, c.facingDir)
        if (m.arrived) {
          c.phase = 'sitting'
          c.facingDir = table?.seatFacing || 1
          if (table) {
            const dish = this.pickMainDish()
            const drink = this.pickSideDrink()
            table.pendingDish = dish.dishId > 0 ? dish : null
            table.pendingDrink = drink
            table.orderPlaced = false
          }
          c.timer = 1.2 + this.rng() * 1.0
        }
        nextCustomers.push(c)
      }
      else if (c.phase === 'sitting') {
        c.timer -= dt
        if (c.timer <= 0) {
          if (table && counterFlowEnabled) {
            if (!table.orderPlaced) {
              if (!table.pendingDish && !table.pendingDrink) {
                const dish = this.pickMainDish()
                const drink = this.pickSideDrink()
                table.pendingDish = dish.dishId > 0 ? dish : null
                table.pendingDrink = drink
              }
              const hasAnyDish = Boolean((table.pendingDish && table.pendingDish.dishId > 0) || (table.pendingDrink && table.pendingDrink.dishId > 0))
              if (!hasAnyDish) {
                c.phase = 'eating'
                c.timer = 5.0 + this.rng() * 4.5
              }
              else if (this.placeOrderOnCounter(table)) {
                // 已摆上出餐台，等待服务员取菜端上桌（设安全兜底超时避免极端卡死）
                c.timer = 25
              }
              else {
                // 出餐台暂满，稍后重试
                c.timer = 0.5
              }
            }
            else {
              // 安全超时兜底：直接上桌开吃并清理该桌残留出餐台菜
              this.counterDishes = this.counterDishes.filter(d => d.tableId !== table.id)
              table.servingDish = table.pendingDish
              table.servingDrink = table.pendingDrink
              table.pendingDish = null
              table.pendingDrink = null
              table.orderPlaced = false
              c.dishId = table.servingDish?.dishId || 0
              c.dishName = table.servingDish?.dishName || ''
              c.dishImg = table.servingDish?.dishImg || ''
              c.phase = 'eating'
              c.timer = 5.0 + this.rng() * 4.5
            }
          }
          else {
            // 降级兜底：无出餐台或无服务员时直接上桌开吃
            const dish = table?.pendingDish || this.pickMainDish()
            const drink = table?.pendingDrink !== undefined ? table.pendingDrink : this.pickSideDrink()
            c.dishId = dish.dishId
            c.dishName = dish.dishName
            c.dishImg = dish.dishImg
            if (table) {
              table.servingDish = dish.dishId > 0 ? dish : null
              table.servingDrink = drink
              table.pendingDish = null
              table.pendingDrink = null
              table.orderPlaced = false
            }
            c.phase = 'eating'
            c.timer = 5.0 + this.rng() * 4.5
          }
        }
        nextCustomers.push(c)
      }
      else if (c.phase === 'eating') {
        c.timer -= dt
        if (c.timer <= 0) {
          if (table) {
            this.counterDishes = this.counterDishes.filter(d => d.tableId !== table.id)
            table.occupiedBy = null
            table.servingDish = null
            table.servingDrink = null
            table.pendingDish = null
            table.pendingDrink = null
            table.orderPlaced = false
          }
          // 先从座位正交退回座位旁可走格，再沿 4 邻接 BFS 走到门内格并正交穿过门洞离店
          const exitStartX = table ? table.approachX : Math.round(c.x)
          const exitStartY = table ? table.approachY : Math.round(c.y)
          const toDoor = this.planPath(exitStartX, exitStartY, this.bounds.doorInsideX, this.bounds.doorInsideY)
          c.phase = 'leaving'
          c.path = [
            { x: exitStartX, y: exitStartY },
            ...toDoor,
            { x: this.bounds.doorX, y: this.bounds.doorY },
            { x: this.bounds.doorOutsideX, y: this.bounds.doorOutsideY },
          ]
        }
        nextCustomers.push(c)
      }
      else {
        const m = moveAlongPath(c.x, c.y, c.path, SCENE_SIM_TUNING.WALK_SPEED_CUSTOMER * dt)
        c.x = m.x
        c.y = m.y
        c.facingDir = directionFromDelta(m.dx, m.dy, c.facingDir)
        if (!m.arrived) {
          nextCustomers.push(c)
        }
      }
    }
    this.customers = nextCustomers
  }

  private stepPassersby(dt: number): void {
    for (let i = 0; i < this.passersby.length; i++) {
      const p = this.passersby[i]!
      const dx = p.targetX - p.x
      const dy = p.targetY - p.y
      const dist = Math.hypot(dx, dy)
      const stepDist = p.speed * dt
      if (dist <= stepDist || dist < 1e-4) {
        // 到街道尽头平滑掉头往返，不瞬移闪现
        p.x = p.targetX
        p.y = p.targetY
        p.directionSign = p.directionSign === 1 ? -1 : 1
        if (this.bounds.doorWall === 'right') {
          const minSpanX = this.bounds.minX - 0.8
          const maxSpanX = this.bounds.maxX - 0.5
          p.targetX = p.directionSign === 1 ? maxSpanX : minSpanX
          p.facingDir = directionFromDelta(p.targetX - p.x, 0, p.facingDir)
        }
        else {
          const minSpanY = this.bounds.minY - 0.8
          const maxSpanY = this.bounds.maxY - 0.5
          p.targetY = p.directionSign === 1 ? maxSpanY : minSpanY
          p.facingDir = directionFromDelta(0, p.targetY - p.y, p.facingDir)
        }
      }
      else {
        const ratio = stepDist / dist
        p.x += dx * ratio
        p.y += dy * ratio
        p.facingDir = directionFromDelta(dx, dy, p.facingDir)
      }
    }
  }

  private stepBubbles(dt: number): void {
    const maxConcurrent = Number(BUBBLE_DATA.config?.maxConcurrent || 3)
    const minDur = Number(BUBBLE_DATA.config?.durationMinSec || 2.8)
    const maxDur = Number(BUBBLE_DATA.config?.durationMaxSec || 4.0)
    const minCd = Number(BUBBLE_DATA.config?.cooldownMinSec || 5)
    const maxCd = Number(BUBBLE_DATA.config?.cooldownMaxSec || 12)

    this.bubbles = this.bubbles
      .map(b => ({ ...b, age: b.age + dt }))
      .filter(b => b.age < b.duration)

    this.bubbleTimer -= dt
    if (this.bubbleTimer <= 0 && this.bubbles.length < maxConcurrent) {
      const candidates = this.collectBubbleCandidates()
      const busyIds = new Set(this.bubbles.map(b => b.actorId))
      const available = candidates.filter(c => !busyIds.has(c.id))
      if (available.length > 0) {
        const picked = available[Math.floor(this.rng() * available.length)]!
        const lines = BUBBLE_DATA.groups?.[picked.kind] || BUBBLE_DATA.groups?.common || []
        if (lines.length > 0) {
          const text = lines[Math.floor(this.rng() * lines.length)]!
          this.bubbles.push({
            id: `bubble_${++this.bubbleSeq}`,
            actorId: picked.id,
            text,
            age: 0,
            duration: minDur + this.rng() * Math.max(0.4, maxDur - minDur),
          })
        }
      }
      this.bubbleTimer = (minCd * 0.45) + this.rng() * Math.max(1, (maxCd - minCd) * 0.5)
    }
  }

  private collectBubbleCandidates(): Array<{ id: string, kind: SimRoleGroup }> {
    const list: Array<{ id: string, kind: SimRoleGroup }> = []
    if (this.owner)
      list.push({ id: this.owner.id, kind: 'owner' })
    for (const c of this.chefs)
      list.push({ id: c.id, kind: 'chef' })
    for (const w of this.waiters)
      list.push({ id: w.id, kind: 'waiter' })
    for (const g of this.guards)
      list.push({ id: g.id, kind: 'guard' })
    for (const l of this.learners)
      list.push({ id: l.id, kind: 'learner' })
    for (const cu of this.customers)
      list.push({ id: cu.id, kind: 'customer' })
    for (const p of this.passersby)
      list.push({ id: p.id, kind: 'passerby' })
    return list
  }

  public getSnapshot(): RestaurantSceneSnapshot {
    const actors: SimActorSnapshot[] = []
    const posByActorId = new Map<string, Point2D>()

    if (this.owner) {
      const state: SimActorState = this.owner.phase === 'walk' ? 'walk' : 'idle'
      const mapped = resolveAnimationForState('owner', state, this.owner.facingDir)
      actors.push({
        id: this.owner.id,
        kind: 'owner',
        role: this.owner.role,
        skin: this.owner.skin,
        name: this.owner.name,
        x: this.owner.x,
        y: this.owner.y,
        facingDir: this.owner.facingDir,
        flipX: mapped.flipX,
        state,
      })
      posByActorId.set(this.owner.id, { x: this.owner.x, y: this.owner.y })
    }

    for (const c of this.chefs) {
      const chefState: SimActorState = c.atStove ? 'cook' : 'idle'
      const mapped = resolveAnimationForState('chef', chefState, c.facingDir)
      actors.push({
        id: c.id,
        kind: 'chef',
        role: c.role,
        skin: 'default',
        name: c.name,
        x: c.x,
        y: c.y,
        stoveX: c.stoveX,
        stoveY: c.stoveY,
        facingDir: c.facingDir,
        flipX: mapped.flipX,
        state: chefState,
      })
      posByActorId.set(c.id, { x: c.x, y: c.y })
    }

    for (const w of this.waiters) {
      let state: SimActorState = 'idle'
      if (w.phase === 'to_counter')
        state = 'walk'
      else if (w.phase === 'to_table')
        state = 'carry'
      else if (w.phase === 'serve')
        state = 'serve'
      const mapped = resolveAnimationForState('waiter', state, w.facingDir)
      const carryDishImg = state === 'carry'
        ? (w.carryDish?.dishImg || w.carryDrink?.dishImg || undefined)
        : undefined
      actors.push({
        id: w.id,
        kind: 'waiter',
        role: w.role,
        skin: 'default',
        name: w.name,
        x: w.x,
        y: w.y,
        facingDir: w.facingDir,
        flipX: mapped.flipX,
        state,
        ...(carryDishImg ? { carryDishImg } : {}),
      })
      posByActorId.set(w.id, { x: w.x, y: w.y })
    }

    for (const g of this.guards) {
      const state: SimActorState = g.phase
      const mapped = resolveAnimationForState('guard', state, g.facingDir)
      actors.push({
        id: g.id,
        kind: 'guard',
        role: g.role,
        skin: 'default',
        name: g.name,
        x: g.x,
        y: g.y,
        facingDir: g.facingDir,
        flipX: mapped.flipX,
        state,
      })
      posByActorId.set(g.id, { x: g.x, y: g.y })
    }

    for (const l of this.learners) {
      const mapped = resolveAnimationForState('learner', 'study', l.facingDir)
      actors.push({
        id: l.id,
        kind: 'learner',
        role: l.role,
        skin: l.skin || 'clo01',
        name: l.name,
        x: l.x,
        y: l.y,
        facingDir: l.facingDir,
        flipX: mapped.flipX,
        state: 'study',
      })
      posByActorId.set(l.id, { x: l.x, y: l.y })
    }

    for (const c of this.customers) {
      let state: SimActorState = 'walk'
      if (c.phase === 'sitting')
        state = 'sit'
      else if (c.phase === 'eating')
        state = 'eat'
      const mapped = resolveAnimationForState('customer', state, c.facingDir)
      actors.push({
        id: c.id,
        kind: 'customer',
        role: c.role,
        skin: 'default',
        name: '',
        x: c.x,
        y: c.y,
        facingDir: c.facingDir,
        flipX: mapped.flipX,
        state,
        tableId: c.tableId,
        dishId: c.dishId,
        dishName: c.dishName,
        dishImg: c.dishImg,
      })
      posByActorId.set(c.id, { x: c.x, y: c.y })
    }

    for (const p of this.passersby) {
      const mapped = resolveAnimationForState('passerby', 'walk', p.facingDir)
      actors.push({
        id: p.id,
        kind: 'passerby',
        role: p.role,
        skin: 'default',
        name: '',
        x: p.x,
        y: p.y,
        facingDir: p.facingDir,
        flipX: mapped.flipX,
        state: 'walk',
      })
      posByActorId.set(p.id, { x: p.x, y: p.y })
    }

    const tableDishes: SimTableDishProp[] = []
    for (const t of this.tables) {
      if (t.servingDish && t.servingDish.dishId > 0) {
        tableDishes.push({
          id: `dish_${t.id}_main`,
          tableId: t.id,
          kind: 'main',
          x: t.tableX,
          y: t.tableY,
          dishId: t.servingDish.dishId,
          dishName: t.servingDish.dishName,
          dishImg: t.servingDish.dishImg,
        })
      }
      if (t.servingDrink && t.servingDrink.dishId > 0) {
        tableDishes.push({
          id: `dish_${t.id}_side`,
          tableId: t.id,
          kind: 'drink',
          x: t.tableX,
          y: t.tableY,
          dishId: t.servingDrink.dishId,
          dishName: t.servingDrink.dishName,
          dishImg: t.servingDrink.dishImg,
        })
      }
    }

    const bubbles: SimBubbleSnapshot[] = []
    for (const b of this.bubbles) {
      const pos = posByActorId.get(b.actorId)
      if (!pos)
        continue
      const fadeIn = clamp(b.age / 0.25, 0, 1)
      const fadeOut = clamp((b.duration - b.age) / 0.45, 0, 1)
      bubbles.push({
        id: b.id,
        actorId: b.actorId,
        text: b.text,
        x: pos.x,
        y: pos.y,
        alpha: Math.min(fadeIn, fadeOut),
      })
    }

    const counterDishes: SimCounterDishProp[] = this.counterDishes.map(d => ({
      id: d.id,
      counterFurnitureId: d.counterFurnitureId,
      counterIndex: d.counterIndex,
      tableId: d.tableId,
      kind: d.kind,
      dishId: d.dishId,
      dishName: d.dishName,
      dishImg: d.dishImg,
      x: d.x,
      y: d.y,
    }))

    return {
      gid: this.gid,
      bounds: { ...this.bounds },
      actors,
      trashes: this.trashes.map(t => ({ ...t })),
      socialProps: this.socialProps.map(s => ({ ...s })),
      tableDishes,
      counterDishes,
      bubbles,
    }
  }
}
