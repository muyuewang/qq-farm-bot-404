<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

/** 餐厅装修可视化编辑器：按官方等距地图、区域规则、家具占格比例与朝向渲染，支持拖拽吸附、旋转、换肤与预览保存。 */
const props = defineProps<{
  placements: any[]
  owned: any[]
  covers?: any[]
  layoutId?: number
  expansion?: { x?: number | string, y?: number | string } | null
  busy?: boolean
  layoutPreview?: any
  pendingItem?: any
  mode?: 'build' | 'skin'
}>()

const emit = defineEmits<{
  (e: 'preview', payload: any): void
  (e: 'save', payload: any): void
  (e: 'clear-pending'): void
  (e: 'clear-preview'): void
}>()

const STAGE_W = 1000
const STAGE_H = 700
const MIN_FLOOR_COORD = 3

interface FurnitureSpec {
  w: number
  h: number
  defaultDir: number
  mask: number
  canDrag: boolean
  layer: number
  typeCode: number
}

// 官方 RSTRestaurantFurniture.json 占格/朝向/层级的静态兜底（后端未透传时仍保持与游戏 100% 一致）。
const FALLBACK_FURNITURE_SPECS: Record<number, FurnitureSpec> = {
  18010001: { w: 1, h: 2, defaultDir: 2, mask: 15, canDrag: true, layer: 1, typeCode: 1 },
  18020001: { w: 1, h: 1, defaultDir: 1, mask: 15, canDrag: true, layer: 6, typeCode: 2 },
  18030001: { w: 1, h: 1, defaultDir: 1, mask: 1, canDrag: false, layer: 7, typeCode: 3 },
  18040001: { w: 1, h: 1, defaultDir: 1, mask: 1, canDrag: false, layer: 4, typeCode: 4 },
  18050001: { w: 1, h: 1, defaultDir: 1, mask: 3, canDrag: false, layer: 2, typeCode: 5 },
  18060001: { w: 2, h: 1, defaultDir: 1, mask: 1, canDrag: false, layer: 3, typeCode: 6 },
  18070001: { w: 1, h: 1, defaultDir: 1, mask: 1, canDrag: false, layer: 6, typeCode: 7 },
  18080001: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080002: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080008: { w: 3, h: 2, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080009: { w: 3, h: 3, defaultDir: 1, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080010: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080011: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080012: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080013: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080014: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080015: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080016: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080017: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080018: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080019: { w: 2, h: 2, defaultDir: 1, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080020: { w: 2, h: 2, defaultDir: 1, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080021: { w: 2, h: 2, defaultDir: 1, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080022: { w: 3, h: 3, defaultDir: 1, mask: 15, canDrag: true, layer: 5, typeCode: 8 },
  18080023: { w: 3, h: 2, defaultDir: 1, mask: 15, canDrag: true, layer: 5, typeCode: 8 },
  18080024: { w: 4, h: 4, defaultDir: 1, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18080025: { w: 4, h: 4, defaultDir: 1, mask: 1, canDrag: true, layer: 5, typeCode: 8 },
  18080026: { w: 3, h: 3, defaultDir: 1, mask: 15, canDrag: true, layer: 5, typeCode: 8 },
  18080027: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 5, typeCode: 8 },
  18090003: { w: 1, h: 1, defaultDir: 1, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090004: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090005: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090006: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090007: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090008: { w: 2, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090012: { w: 2, h: 2, defaultDir: 1, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090013: { w: 1, h: 2, defaultDir: 1, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090016: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090017: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090021: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090022: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090023: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18090024: { w: 1, h: 1, defaultDir: 4, mask: 9, canDrag: true, layer: 1, typeCode: 9 },
  18100014: { w: 2, h: 1, defaultDir: 1, mask: 3, canDrag: true, layer: 3, typeCode: 10 },
  18100015: { w: 2, h: 1, defaultDir: 1, mask: 3, canDrag: true, layer: 3, typeCode: 10 },
  18100026: { w: 2, h: 1, defaultDir: 1, mask: 3, canDrag: true, layer: 3, typeCode: 10 },
  18110001: { w: 2, h: 1, defaultDir: 1, mask: 6, canDrag: true, layer: 3, typeCode: 11 },
}

const TYPE_NAME_TO_CODE: Record<string, number> = {
  桌椅: 1,
  灶台: 2,
  出餐台: 3,
  地板: 4,
  墙纸: 5,
  门: 6,
  学艺台: 7,
  地毯: 8,
  摆件: 9,
  墙饰: 10,
  招牌: 11,
}

// 官方 RSTRestaurantZone.json 区域允许的家具类型与朝向掩码
const ZONE_RULES: Record<number, { name: string, types: number[], dirMask: number }> = {
  101: { name: '厨房', types: [2, 4, 8, 9], dirMask: 15 },
  102: { name: '大厅', types: [1, 4, 8, 9], dirMask: 15 },
  103: { name: '出餐区', types: [3, 4], dirMask: 15 },
  105: { name: '东北墙', types: [5, 6, 10, 11], dirMask: 5 },
  106: { name: '西北墙', types: [5, 10, 11], dirMask: 10 },
  107: { name: '学艺区', types: [4, 7, 8], dirMask: 15 },
}

// 官方 RSTRestaurantFurnitureOverlap.json 叠放白名单（地毯可与地面设施叠放，墙纸可与墙面设施叠放）
const ALLOWED_OVERLAP_TYPES: Record<number, number[]> = {
  1: [8],
  2: [8],
  5: [6, 10, 11],
  6: [5],
  7: [8],
  8: [1, 2, 7, 9],
  9: [8],
  10: [5],
  11: [5],
}

const WALL_ZONES = new Set([105, 106])
const FLOOR_BASE_ID = 18040001
const WALL_BASE_ID = 18050001
const DOOR_BASE_ID = 18060001
const SIGN_BASE_ID = 18110001
const CHAIR_BASE_ID = 18010001
const DIRECTION_LABELS: Record<number, string> = {
  1: '右上 ↗',
  2: '右下 ↘',
  3: '左下 ↙',
  4: '左上 ↖',
}
const DIRECTION_ARROWS: Record<number, string> = {
  1: '↗',
  2: '↘',
  3: '↙',
  4: '↖',
}

interface LocalPlacement {
  [key: string]: any
  _key: string
  _isNew: boolean
  _removed: boolean
  _origPos: {
    zoneId: number
    x: number
    y: number
    direction: number
    skinId: number
    furnitureName?: string
    furnitureType?: string
    furnitureCategory?: string
    furnitureIcon?: string
    fallbackIcon?: string
    iconFallback?: boolean
    skinTheme?: string
    hasIcon?: boolean
  } | null
  pos: { zoneId: number, x: number, y: number, direction: number }
}

const items = ref<LocalPlacement[]>([])
const selectedKey = ref('')
const failedIcons = ref<Record<string, boolean>>({})
const stageRef = ref<HTMLElement | null>(null)
const drag = ref<{ key: string, startX: number, startY: number, moved: boolean } | null>(null)
const hoverCell = ref<{ zoneId: number, x: number, y: number, w: number, h: number, valid: boolean } | null>(null)
const ghostPos = ref<{ zoneId: number, x: number, y: number, direction: number } | null>(null)
let keySeq = 0
let baseSig = ''

function baseIdOf(item: any): number {
  const base = Number(item?.baseId || 0)
  if (base > 0) return base
  if (item?.isSkin) return 0
  return Number(item?.furnitureCfgId || item?.itemId || 0)
}

function typeCodeOf(item: any): number {
  const direct = Number(item?.furnitureTypeCode || item?.typeCode || 0)
  if (direct > 0) return direct
  const base = baseIdOf(item)
  if (FALLBACK_FURNITURE_SPECS[base]?.typeCode) return FALLBACK_FURNITURE_SPECS[base]!.typeCode
  const name = String(item?.furnitureType || '')
  if (TYPE_NAME_TO_CODE[name]) return TYPE_NAME_TO_CODE[name]!
  const category = String(item?.furnitureCategory || item?.category || '')
  if (TYPE_NAME_TO_CODE[category]) return TYPE_NAME_TO_CODE[category]!
  return 9
}

function furnitureSpecOf(item: any): FurnitureSpec {
  const base = baseIdOf(item)
  const fallback = FALLBACK_FURNITURE_SPECS[base]
  const typeCode = typeCodeOf(item)
  const isWallType = typeCode === 5 || typeCode === 6 || typeCode === 10 || typeCode === 11
  const w = Math.max(1, Number(item?.gridWidth || fallback?.w || 1))
  const h = Math.max(1, Number(item?.gridHeight || fallback?.h || 1))
  const defaultDir = Number(item?.defaultDirection || fallback?.defaultDir || (typeCode === 1 ? 2 : 1))
  const mask = Number(item?.directionMask || fallback?.mask || (isWallType ? (typeCode === 11 ? 6 : typeCode === 6 ? 1 : 3) : 9))
  const canDrag = item?.canDrag !== undefined ? Boolean(item.canDrag) : (fallback ? fallback.canDrag : ![3, 4, 5, 6, 7].includes(typeCode))
  const layer = Number(item?.placeLayer || fallback?.layer || (typeCode === 8 ? 5 : isWallType ? 3 : 1))
  return { w, h, defaultDir, mask, canDrag, layer, typeCode }
}

/** 官方规则：grid_size 按 dir=1（右上）定义；dir=2（右下）或 dir=4（左上）时宽高互换。 */
function itemFootprint(item: any, direction?: number): { w: number, h: number } {
  const spec = furnitureSpecOf(item)
  const dir = Number(direction ?? item?.pos?.direction ?? spec.defaultDir ?? 1)
  if (dir === 2 || dir === 4)
    return { w: spec.h, h: spec.w }
  return { w: spec.w, h: spec.h }
}

function isWallItem(item: any): boolean {
  const tc = typeCodeOf(item)
  if (tc === 5 || tc === 6 || tc === 10 || tc === 11) return true
  if (item?._origPos && WALL_ZONES.has(Number(item._origPos.zoneId))) return true
  if (WALL_ZONES.has(Number(item?.pos?.zoneId))) return true
  return String(item?.furnitureCategory || item?.category || '') === '墙饰'
}

function isDoorItem(item: any): boolean {
  return baseIdOf(item) === DOOR_BASE_ID || typeCodeOf(item) === 6
}

function isSignItem(item: any): boolean {
  return baseIdOf(item) === SIGN_BASE_ID || typeCodeOf(item) === 11
}

function isChairTableItem(item: any): boolean {
  return baseIdOf(item) === CHAIR_BASE_ID || typeCodeOf(item) === 1
}

function isCarpetItem(item: any): boolean {
  return typeCodeOf(item) === 8
}

function isWallSurfaceItem(item: any): boolean {
  return baseIdOf(item) === WALL_BASE_ID || String(item?.furnitureType || '') === '墙纸'
}

function isFloorSurfaceItem(item: any): boolean {
  return baseIdOf(item) === FLOOR_BASE_ID || String(item?.furnitureType || '') === '地板'
}

function isSurfaceItem(item: any): boolean {
  return isWallSurfaceItem(item) || isFloorSurfaceItem(item)
}

// 从地板 cover 的格子总数推导 expansion 是「房间宽/高（如 12×12=144）」还是「最大网格坐标（如 14×14 对应 3..14）」。
// 注意：不再按未证实编码的 cell_ids 过滤底板，房间地面始终按完整矩形 [3..cols]×[3..rows] 铺满。
const floorCoverCellCount = computed(() => {
  let maxCount = 0
  for (const cover of props.covers || []) {
    const idStr = String(cover?.itemId || cover?.item_id || '')
    if (idStr && !idStr.startsWith(String(FLOOR_BASE_ID))) continue
    const count = Number(cover?.cellCount || (Array.isArray(cover?.cellIds) ? cover.cellIds.length : 0) || (Array.isArray(cover?.cell_ids) ? cover.cell_ids.length : 0))
    if (count > maxCount) maxCount = count
  }
  return maxCount
})

interface GridMetrics {
  cols: number
  rows: number
  roomCols: number
  roomRows: number
  mid: number
  cx: number
  cy: number
  tw: number
  th: number
  wallH: number
}

const grid = computed<GridMetrics>(() => {
  const expX = Math.round(Number(props.expansion?.x) || 0)
  const expY = Math.round(Number(props.expansion?.y) || 0)
  const floorCount = floorCoverCellCount.value

  let maxX: number
  let maxY: number
  if (expX > 0 && expX <= 10 && expY > 0 && expY <= 10) {
    // 扩建次数口径（0..10）→ 初始 12×12（3..14）+ 扩建格数
    maxX = 14 + expX
    maxY = 14 + expY
  }
  else if (expX >= 10 && expY >= 10) {
    // 若地板总格数恰好等于 expX * expY（如 12×12=144、14×14=196），说明 expansion 给的是室内格数，坐标为 3..(2+exp)
    if (floorCount > 0 && floorCount === expX * expY) {
      maxX = MIN_FLOOR_COORD + expX - 1
      maxY = MIN_FLOOR_COORD + expY - 1
    }
    else {
      maxX = expX
      maxY = expY
    }
  }
  else {
    maxX = 14
    maxY = 14
  }

  for (const p of props.placements || []) {
    const px = Number(p?.pos?.x || 0)
    const py = Number(p?.pos?.y || 0)
    const fp = itemFootprint(p, Number(p?.pos?.direction || 1))
    const zoneId = Number(p?.pos?.zoneId || 0)
    if (zoneId !== 106 && px >= MIN_FLOOR_COORD) maxX = Math.max(maxX, px + fp.w - 1)
    if (zoneId !== 105 && py >= MIN_FLOOR_COORD) maxY = Math.max(maxY, py + fp.h - 1)
  }

  const cols = Math.max(10, Math.min(26, maxX))
  const rows = Math.max(10, Math.min(26, maxY))
  const roomCols = cols - MIN_FLOOR_COORD + 1
  const roomRows = rows - MIN_FLOOR_COORD + 1
  const sumSpan = roomCols + roomRows
  // 同时约束水平与垂直包络，确保墙体顶和底角在 1000×700 舞台内留足呼吸边距。
  const tw = Math.min(32, 860 / sumSpan, 580 / (sumSpan / 2 + 102 / 32))
  const th = tw / 2
  // 与官方 128×128 墙纸切片（正面宽 32px、高 102px）严格保持 102/32 比例。
  const wallH = (102 / 32) * tw
  const mid = (2 * MIN_FLOOR_COORD + cols + rows) / 2
  const cx = STAGE_W / 2 - ((cols - rows) / 2) * tw
  const cy = STAGE_H / 2 + wallH / 2 + 8
  return { cols, rows, roomCols, roomRows, mid, cx, cy, tw, th, wallH }
})

function clonePos(pos: any) {
  return {
    zoneId: Number(pos?.zoneId ?? pos?.category ?? 102),
    x: Number(pos?.x ?? pos?.subcategory ?? 0),
    y: Number(pos?.y ?? 0),
    direction: Number(pos?.direction ?? 1),
  }
}

function serverSignature() {
  const placements = (props.placements || []).map((p: any) => [
    p.instanceId,
    Number(p.pos?.zoneId ?? 102),
    Number(p.pos?.x ?? 0),
    Number(p.pos?.y ?? 0),
    Number(p.pos?.direction ?? 1),
    Number(p.skinId ?? 0),
  ])
  return `${props.expansion?.x || 14}x${props.expansion?.y || 14}:${floorCoverCellCount.value}:${JSON.stringify(placements)}`
}

function loadFromServer() {
  baseSig = serverSignature()
  items.value = (props.placements || []).map((p: any) => {
    const pos = clonePos(p.pos)
    return {
      ...p,
      pos: { zoneId: pos.zoneId, x: pos.x, y: pos.y, direction: pos.direction },
      _key: `s-${p.instanceId}`,
      _isNew: false,
      _removed: false,
      _origPos: {
        ...pos,
        skinId: Number(p.skinId || 0),
        furnitureName: p.furnitureName || '',
        furnitureType: p.furnitureType || '',
        furnitureCategory: p.furnitureCategory || '',
        furnitureIcon: p.furnitureIcon || '',
        fallbackIcon: p.fallbackIcon || '',
        iconFallback: !!p.iconFallback,
        skinTheme: p.skinTheme || '',
        hasIcon: !!p.hasIcon,
      },
    }
  })
  selectedKey.value = ''
  hoverCell.value = null
  ghostPos.value = null
}

watch(serverSignature, (sig) => {
  if (sig !== baseSig)
    loadFromServer()
}, { immediate: true })

watch(() => props.pendingItem, (item) => {
  if (item) {
    selectedKey.value = ''
    ghostPos.value = null
  }
})

const selectedItem = computed(() => items.value.find(i => i._key === selectedKey.value) || null)
const wallSurfaceItems = computed(() => items.value.filter(i => !i._removed && isWallSurfaceItem(i)))
const floorSurfaceItems = computed(() => items.value.filter(i => !i._removed && isFloorSurfaceItem(i)))
const visibleItems = computed(() => items.value.filter(i => !i._removed && !isSurfaceItem(i)))
const doorItems = computed(() => visibleItems.value.filter(isDoorItem))

const activeWallIcon = computed(() => {
  const placed = wallSurfaceItems.value[0]
  if (placed) {
    const src = resolveSpriteIcon(placed, `surface-wall-${placed._key}`)
    if (src) return src
  }
  const cover = (props.covers || []).find((c: any) => String(c?.itemId || '').startsWith(String(WALL_BASE_ID)))
  if (cover?.itemId) return `/restaurant-assets/furniture/${cover.itemId}.png`
  return `/restaurant-assets/furniture/${WALL_BASE_ID}.png`
})

const activeFloorIcon = computed(() => {
  const placed = floorSurfaceItems.value[0]
  if (placed) {
    const src = resolveSpriteIcon(placed, `surface-floor-${placed._key}`)
    if (src) return src
  }
  const cover = (props.covers || []).find((c: any) => String(c?.itemId || '').startsWith(String(FLOOR_BASE_ID)))
  if (cover?.itemId) return `/restaurant-assets/furniture/${cover.itemId}.png`
  return `/restaurant-assets/furniture/${FLOOR_BASE_ID}.png`
})

const pendingSkinSurface = computed<'wall' | 'floor' | null>(() => {
  const pending = props.pendingItem
  if (!pending?.isSkin) return null
  const pendingBase = Number(pending.baseId || 0)
  if (pendingBase === WALL_BASE_ID || String(pending.furnitureType || '') === '墙纸') return 'wall'
  if (pendingBase === FLOOR_BASE_ID || String(pending.furnitureType || '') === '地板') return 'floor'
  return null
})

function posChanged(a: any, b: any) {
  if (!b) return true
  return Number(a?.zoneId) !== Number(b?.zoneId)
    || Number(a?.x) !== Number(b?.x)
    || Number(a?.y) !== Number(b?.y)
    || Number(a?.direction) !== Number(b?.direction)
}

function isItemDirty(item: LocalPlacement) {
  if (item._removed || item._isNew) return true
  if (!item._origPos) return false
  return posChanged(item.pos, item._origPos)
    || Number(item.skinId || 0) !== Number(item._origPos.skinId || 0)
}

const pendingIsSkin = computed(() => !!props.pendingItem?.isSkin)

function matchesPendingSkin(item: any): boolean {
  const pending = props.pendingItem
  if (!pending?.isSkin || item?._removed) return false
  const pendingBase = Number(pending.baseId || 0)
  if (pendingBase > 0) return baseIdOf(item) === pendingBase
  return String(item?.furnitureType || '') === String(pending.furnitureType || '')
    && String(item?.furnitureCategory || '') === String(pending.category || '')
}

const skinTargets = computed(() => {
  if (!pendingIsSkin.value) return []
  return items.value.filter(matchesPendingSkin)
})

const dirtyCount = computed(() => items.value.filter(isItemDirty).length)
const dirty = computed(() => dirtyCount.value > 0)

function buildChange() {
  const serverMap = new Map<number, any>()
  for (const p of props.placements || [])
    serverMap.set(Number(p.instanceId), p)
  const added: any[] = []
  const updated: any[] = []
  const removedInstanceIds: number[] = []
  const aliveServer = new Set<number>()

  for (const item of items.value) {
    if (item._removed) continue
    const id = Number(item.instanceId || 0)
    const pos = {
      zoneId: Number(item.pos.zoneId),
      x: Number(item.pos.x),
      y: Number(item.pos.y),
      direction: Number(item.pos.direction),
    }
    if (id > 0 && serverMap.has(id)) {
      aliveServer.add(id)
      const orig = serverMap.get(id)
      if (posChanged(pos, orig.pos) || Number(item.skinId || 0) !== Number(orig.skinId || 0)) {
        updated.push({ instanceId: id, pos, ...(Number(item.skinId || 0) > 0 ? { skinId: Number(item.skinId) } : {}) })
      }
    }
    else {
      const entry: any = { pos }
      if (id > 0) entry.instanceId = id
      else entry.furnitureCfgId = Number(item.furnitureCfgId || item.itemId || 0)
      if (Number(item.skinId || 0) > 0) entry.skinId = Number(item.skinId)
      added.push(entry)
    }
  }
  for (const id of serverMap.keys()) {
    if (!aliveServer.has(id)) removedInstanceIds.push(id)
  }
  const layoutId = Number(props.layoutId || 0)
  return {
    ...(layoutId > 0 ? { layoutId } : {}),
    added,
    updated,
    removedInstanceIds,
  }
}

function proj(x: number, y: number) {
  const g = grid.value
  return {
    x: g.cx + (x - y) * g.tw,
    y: g.cy + (x + y - g.mid) * g.th,
  }
}

function pointFromEvent(event: PointerEvent | MouseEvent) {
  const el = stageRef.value
  if (!el) return { fx: MIN_FLOOR_COORD, fy: MIN_FLOOR_COORD }
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return { fx: MIN_FLOOR_COORD, fy: MIN_FLOOR_COORD }
  const sx = (event.clientX - rect.left) / rect.width * STAGE_W
  const sy = (event.clientY - rect.top) / rect.height * STAGE_H
  const g = grid.value
  const a = (sx - g.cx) / g.tw
  const b = (sy - g.cy) / g.th
  return {
    fx: (a + b + g.mid) / 2,
    fy: (b - a + g.mid) / 2,
  }
}

function allowedDirections(item: any): number[] {
  const spec = furnitureSpecOf(item)
  if (isWallItem(item)) {
    if (isDoorItem(item) || isWallSurfaceItem(item)) return [1]
    if (isSignItem(item)) return [2, 3]
    return [1, 2]
  }
  const dirs: number[] = []
  for (let d = 1; d <= 4; d++) {
    if (spec.mask & (1 << (d - 1))) dirs.push(d)
  }
  return dirs.length ? dirs : [spec.defaultDir || 1]
}

function wallDirectionFor(item: any, zoneId: number): number {
  const spec = furnitureSpecOf(item)
  const zoneMask = ZONE_RULES[zoneId]?.dirMask ?? 15
  const combined = spec.mask & zoneMask
  for (let d = 1; d <= 4; d++) {
    if (combined & (1 << (d - 1))) return d
  }
  return zoneId === 105 ? (isSignItem(item) ? 3 : 1) : 2
}

function canRotateItem(item: any): boolean {
  return allowedDirections(item).length > 1
}

function canDragItem(item: any): boolean {
  return furnitureSpecOf(item).canDrag
}

function directionLabel(dir: number): string {
  return DIRECTION_LABELS[Number(dir)] || `朝向 ${dir}`
}

function directionArrow(dir: number): string {
  return DIRECTION_ARROWS[Number(dir)] || ''
}

function zoneBounds(zoneId: number): { minX: number, maxX: number, minY: number, maxY: number } {
  const g = grid.value
  switch (zoneId) {
    case 101:
      return { minX: 3, maxX: 5, minY: 5, maxY: g.rows }
    case 102:
      return { minX: 7, maxX: g.cols, minY: 3, maxY: g.rows }
    case 103:
      return { minX: 6, maxX: 6, minY: 3, maxY: g.rows }
    case 105:
      return { minX: 3, maxX: g.cols, minY: 2, maxY: 2 }
    case 106:
      return { minX: 2, maxX: 2, minY: 3, maxY: g.rows }
    case 107:
      return { minX: 3, maxX: 5, minY: 3, maxY: 4 }
    default:
      return { minX: 3, maxX: g.cols, minY: 3, maxY: g.rows }
  }
}

function allowedZonesFor(item: any): number[] {
  const tc = typeCodeOf(item)
  const list: number[] = []
  for (const [idStr, rule] of Object.entries(ZONE_RULES)) {
    if (rule.types.includes(tc)) list.push(Number(idStr))
  }
  return list.length ? list : [102]
}

function inferZone(item: any): number {
  const zones = allowedZonesFor(item)
  if (zones.includes(102)) return 102
  if (zones.includes(106)) return 106
  return zones[0] || 102
}

function canTypesOverlap(aType: number, bType: number): boolean {
  return Boolean(ALLOWED_OVERLAP_TYPES[aType]?.includes(bType) || ALLOWED_OVERLAP_TYPES[bType]?.includes(aType))
}

function isPlacementValid(item: any, pos: { zoneId: number, x: number, y: number, direction: number }, excludeKey = ''): boolean {
  const tc = typeCodeOf(item)
  const allowedZones = allowedZonesFor(item)
  if (!allowedZones.includes(pos.zoneId)) return false
  const fp = itemFootprint(item, pos.direction)
  const zb = zoneBounds(pos.zoneId)
  if (pos.x < zb.minX || pos.y < zb.minY || pos.x + fp.w - 1 > zb.maxX || pos.y + fp.h - 1 > zb.maxY)
    return false

  for (const other of visibleItems.value) {
    if (other._key === excludeKey) continue
    if (canTypesOverlap(tc, typeCodeOf(other))) continue
    const ofp = itemFootprint(other, other.pos.direction)
    const ox = Number(other.pos.x || 0)
    const oy = Number(other.pos.y || 0)
    const overlapX = pos.x < ox + ofp.w && pos.x + fp.w > ox
    const overlapY = pos.y < oy + ofp.h && pos.y + fp.h > oy
    if (overlapX && overlapY) return false
  }
  return true
}

function isSpriteFlipped(item: any): boolean {
  const dir = Number(item?.pos?.direction || 1)
  const zoneId = Number(item?.pos?.zoneId || 0)
  // 官方所有墙面素材（墙纸/门/窗/墙饰/招牌）均为左下→右上（贴合西北左墙 zoneId=106），贴东北右墙（zoneId=105）时水平镜像。
  // （180600010008.png 门牌上的 "Open" 原图即为镜像 "nepO"，贴在 105 东北墙水平镜像后正好正向显示 Open。）
  if (isWallItem(item)) {
    if (zoneId === 105) return true
    if (zoneId === 106) return false
    return dir === 1 || dir === 3
  }
  // 桌椅（18010001，grid 1×2）：原图是 dir=2（右下 ↘，沿 x 轴占 2×1，椅在左上、桌在右下）。
  // dir=2/4 占 2×1（沿 ↖↔↘ 轴）不镜像；dir=3/1 占 1×2（沿 ↗↔↙ 轴）水平镜像，保证长轴与真实占格严格重合。
  if (isChairTableItem(item))
    return dir === 1 || dir === 3
  // 灶台（1×1）在 dir=2/3 时镜像
  if (typeCodeOf(item) === 2)
    return dir === 2 || dir === 3
  // 地毯与摆件：原图按官方 default_direction 绘制；若默认朝左上（dir=4，如 2×1 地毯/书架），dir=2/4 不镜像，dir=1/3 镜像；
  // 若默认朝右上（dir=1，如 1×2 面包台），dir=1/3 不镜像，dir=2/4 镜像。
  const spec = furnitureSpecOf(item)
  if (spec.defaultDir === 4 || spec.defaultDir === 2)
    return dir === 1 || dir === 3
  return dir === 2 || dir === 4
}

function spriteImgStyle(item: any) {
  return isSpriteFlipped(item) ? { transform: 'scaleX(-1)' } : undefined
}

function ghostImgStyle(pos: any, pending: any) {
  return isSpriteFlipped({ ...pending, pos }) ? { transform: 'scaleX(-1)' } : undefined
}

/** 桌椅在 dir=1（↗）与 dir=4（↖）时椅子位于前侧（静态图集只有后侧椅视角），在椅格额外给出清晰朝向座标，消除歧义。 */
function chairSeatOverlay(item: any): { cx: number, cy: number, arrow: string, points: string } | null {
  if (!isChairTableItem(item)) return null
  const dir = Number(item?.pos?.direction || 2)
  if (dir !== 1 && dir !== 4) return null
  const x = Number(item?.pos?.x || 3)
  const y = Number(item?.pos?.y || 3)
  const seatX = dir === 4 ? x + 1 : x
  const seatY = dir === 1 ? y + 1 : y
  const p = proj(seatX, seatY)
  return {
    cx: p.x,
    cy: p.y,
    arrow: DIRECTION_ARROWS[dir] || '',
    points: diamondPoints(seatX, seatY, 4),
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function resolveCell(event: PointerEvent | MouseEvent, item: any): { zoneId: number, x: number, y: number, direction: number } {
  const { fx, fy } = pointFromEvent(event)
  const spec = furnitureSpecOf(item)
  if (isWallItem(item)) {
    const allowed = allowedZonesFor(item)
    const can105 = allowed.includes(105)
    const can106 = allowed.includes(106)
    const curZone = Number(item?.pos?.zoneId || item?._origPos?.zoneId || (can105 ? 105 : 106))
    let zoneId = curZone
    if (can105 && can106) {
      const preferTopRight = curZone === 105
      const wantTopRight = preferTopRight
        ? Math.abs(fy - 2) <= Math.abs(fx - 2) + 0.8
        : Math.abs(fy - 2) < Math.abs(fx - 2) - 0.8
      zoneId = wantTopRight ? 105 : 106
    }
    else {
      zoneId = can105 ? 105 : 106
    }
    const direction = wallDirectionFor(item, zoneId)
    const fp = itemFootprint(item, direction)
    const zb = zoneBounds(zoneId)
    if (zoneId === 105) {
      const x = clamp(Math.round(fx - (fp.w - 1) / 2), zb.minX, Math.max(zb.minX, zb.maxX - fp.w + 1))
      return { zoneId: 105, x, y: 2, direction }
    }
    const y = clamp(Math.round(fy - (fp.h - 1) / 2), zb.minY, Math.max(zb.minY, zb.maxY - fp.h + 1))
    return { zoneId: 106, x: 2, y, direction }
  }

  const direction = Number(item?.pos?.direction || spec.defaultDir || 1)
  const fp = itemFootprint(item, direction)
  const targetX = fx - (fp.w - 1) / 2
  const targetY = fy - (fp.h - 1) / 2
  const candidates = allowedZonesFor(item)
  let best = { zoneId: candidates[0] || 102, x: MIN_FLOOR_COORD, y: MIN_FLOOR_COORD, dist: Infinity }
  for (const zid of candidates) {
    const zb = zoneBounds(zid)
    if (zb.maxX - zb.minX + 1 < fp.w || zb.maxY - zb.minY + 1 < fp.h) continue
    const cx = clamp(Math.round(targetX), zb.minX, zb.maxX - fp.w + 1)
    const cy = clamp(Math.round(targetY), zb.minY, zb.maxY - fp.h + 1)
    const dist = Math.hypot(cx - targetX, cy - targetY)
    if (dist < best.dist)
      best = { zoneId: zid, x: cx, y: cy, dist }
  }
  return { zoneId: best.zoneId, x: best.x, y: best.y, direction }
}

function diamondPoints(x: number, y: number, inset = 0) {
  const g = grid.value
  const p = proj(x, y)
  const tw = g.tw - inset
  const th = g.th - inset / 2
  return `${p.x},${p.y - th} ${p.x + tw},${p.y} ${p.x},${p.y + th} ${p.x - tw},${p.y}`
}

function footprintDiamondPoints(x: number, y: number, w: number, h: number, inset = 0) {
  const g = grid.value
  const tw = g.tw - inset
  const th = g.th - inset / 2
  const top = proj(x, y)
  const right = proj(x + w - 1, y)
  const bottom = proj(x + w - 1, y + h - 1)
  const left = proj(x, y + h - 1)
  return `${top.x},${top.y - th} ${right.x + tw},${right.y} ${bottom.x},${bottom.y + th} ${left.x - tw},${left.y}`
}

function wallSpanQuadPoints(zoneId: number, x: number, y: number, w: number, h: number) {
  const g = grid.value
  if (zoneId === 105) {
    const p1 = proj(x, MIN_FLOOR_COORD)
    const p2 = proj(x + w - 1, MIN_FLOOR_COORD)
    const lx = p1.x
    const ly = p1.y - g.th
    const rx = p2.x + g.tw
    const ry = p2.y
    return `${lx},${ly - g.wallH} ${rx},${ry - g.wallH} ${rx},${ry} ${lx},${ly}`
  }
  const p1 = proj(MIN_FLOOR_COORD, y)
  const p2 = proj(MIN_FLOOR_COORD, y + h - 1)
  const rx = p1.x
  const ry = p1.y - g.th
  const lx = p2.x - g.tw
  const ly = p2.y
  return `${rx},${ry - g.wallH} ${lx},${ly - g.wallH} ${lx},${ly} ${rx},${ry}`
}

function rectFloorPoints(minX: number, maxX: number, minY: number, maxY: number) {
  return footprintDiamondPoints(minX, minY, maxX - minX + 1, maxY - minY + 1)
}

const zonePolygons = computed(() => {
  const g = grid.value
  return {
    kitchen: rectFloorPoints(3, 5, 5, g.rows),
    study: rectFloorPoints(3, 5, 3, 4),
    serve: rectFloorPoints(6, 6, 3, g.rows),
  }
})

const floorCells = computed(() => {
  const g = grid.value
  // 官方 128×128 地板菱形有效像素：x∈[2,124](宽122,中心63), y∈[33,94](高61,中心63.5)
  const fs = (2 * g.tw + 0.8) / 122
  const size = 128 * fs
  const cells: Array<{ x: number, y: number, points: string, imgX: number, imgY: number, imgSize: number }> = []
  for (let y = MIN_FLOOR_COORD; y <= g.rows; y++) {
    for (let x = MIN_FLOOR_COORD; x <= g.cols; x++) {
      const p = proj(x, y)
      cells.push({
        x,
        y,
        points: diamondPoints(x, y),
        imgX: p.x - 63 * fs,
        imgY: p.y - 63.5 * fs,
        imgSize: size,
      })
    }
  }
  return cells
})

const wallTiles = computed(() => {
  const g = grid.value
  // 官方 128×128 墙纸切片：正面底边从 (51,124) 到 (83,108)（宽32、高差-16），左侧为 8px 厚度边。
  const s = (g.tw + 0.35) / 32
  const size = 128 * s
  const left: Array<{ key: string, x: number, y: number, size: number }> = []
  const right: Array<{ key: string, x: number, y: number, size: number }> = []
  for (let y = MIN_FLOOR_COORD; y <= g.rows; y++) {
    const p = proj(MIN_FLOOR_COORD, y)
    const ax = p.x
    const ay = p.y - g.th
    left.push({ key: `wl-${y}`, x: ax - 83 * s, y: ay - 108 * s, size })
  }
  for (let x = MIN_FLOOR_COORD; x <= g.cols; x++) {
    const p = proj(x, MIN_FLOOR_COORD)
    const ax = p.x
    const ay = p.y - g.th
    right.push({ key: `wr-${x}`, x: -(ax + 83 * s), y: ay - 108 * s, size })
  }
  return { left, right }
})

const walls = computed(() => {
  const g = grid.value
  const start = proj(MIN_FLOOR_COORD, MIN_FLOOR_COORD)
  const startPoint = { x: start.x, y: start.y - g.th }
  const endRight = proj(g.cols, MIN_FLOOR_COORD)
  const endLeft = proj(MIN_FLOOR_COORD, g.rows)
  const frontBottom = proj(g.cols, g.rows)
  const rightEnd = { x: endRight.x + g.tw, y: endRight.y }
  const leftEnd = { x: endLeft.x - g.tw, y: endLeft.y }
  const bottomEnd = { x: frontBottom.x, y: frontBottom.y + g.th }
  return {
    right: `${startPoint.x},${startPoint.y - g.wallH} ${rightEnd.x},${rightEnd.y - g.wallH} ${rightEnd.x},${rightEnd.y} ${startPoint.x},${startPoint.y}`,
    left: `${startPoint.x},${startPoint.y - g.wallH} ${leftEnd.x},${leftEnd.y - g.wallH} ${leftEnd.x},${leftEnd.y} ${startPoint.x},${startPoint.y}`,
    floorOutline: `${startPoint.x},${startPoint.y} ${rightEnd.x},${rightEnd.y} ${bottomEnd.x},${bottomEnd.y} ${leftEnd.x},${leftEnd.y}`,
  }
})

// 门口地面迎宾暖光（门位 x..x+1, y=3..4），提升大门营业氛围与空间定位。
const doorWelcomeBeams = computed(() => {
  const g = grid.value
  return doorItems.value.map((door) => {
    const x = Number(door.pos?.x || 8)
    const fp = itemFootprint(door, door.pos?.direction)
    const pLeft = proj(x, MIN_FLOOR_COORD)
    const pRight = proj(x + fp.w - 1, MIN_FLOOR_COORD)
    const t1x = pLeft.x
    const t1y = pLeft.y - g.th
    const t2x = pRight.x + g.tw
    const t2y = pRight.y
    const b1x = t1x - g.tw * 1.45
    const b1y = t1y + g.th * 1.45
    const b2x = t2x - g.tw * 1.45
    const b2y = t2y + g.th * 1.45
    return {
      key: `beam-${door._key}`,
      points: `${t1x},${t1y} ${t2x},${t2y} ${b2x},${b2y} ${b1x},${b1y}`,
    }
  })
})

const chairOverlays = computed(() => {
  const list: Array<{ key: string, cx: number, cy: number, arrow: string, points: string }> = []
  for (const item of visibleItems.value) {
    const ov = chairSeatOverlay(item)
    if (ov) list.push({ key: `chair-${item._key}`, ...ov })
  }
  return list
})

const selectedFootprint = computed(() => {
  const item = selectedItem.value
  if (!item || item._removed || isSurfaceItem(item)) return null
  const fp = itemFootprint(item, item.pos.direction)
  const valid = isPlacementValid(item, item.pos, item._key)
  if (WALL_ZONES.has(Number(item.pos.zoneId))) {
    return {
      points: wallSpanQuadPoints(Number(item.pos.zoneId), Number(item.pos.x), Number(item.pos.y), fp.w, fp.h),
      valid,
    }
  }
  return {
    points: footprintDiamondPoints(Number(item.pos.x), Number(item.pos.y), fp.w, fp.h),
    valid,
  }
})

const hoverFootprintPoints = computed(() => {
  const h = hoverCell.value
  if (!h) return ''
  if (WALL_ZONES.has(h.zoneId))
    return wallSpanQuadPoints(h.zoneId, h.x, h.y, h.w, h.h)
  return footprintDiamondPoints(h.x, h.y, h.w, h.h)
})

function computeSpriteMetrics(item: any, pos: { zoneId: number, x: number, y: number, direction: number }) {
  const g = grid.value
  const spec = furnitureSpecOf(item)
  const fp = itemFootprint(item, pos.direction)
  const x = Number(pos.x || MIN_FLOOR_COORD)
  const y = Number(pos.y || MIN_FLOOR_COORD)
  const zoneId = Number(pos.zoneId || 102)

  // 墙面设施（门 / 招牌 / 墙饰）：精确按所占墙砖跨度与墙高 wallH 缩放，紧贴地墙接缝。
  if (WALL_ZONES.has(zoneId) || isWallItem(item)) {
    const onRightWall = zoneId !== 106
    const span = onRightWall ? fp.w : fp.h
    let seamX: number
    let seamY: number
    if (onRightWall) {
      const p1 = proj(x, MIN_FLOOR_COORD)
      const p2 = proj(x + span - 1, MIN_FLOOR_COORD)
      seamX = (p1.x + p2.x + g.tw) / 2
      seamY = (p1.y - g.th + p2.y) / 2
    }
    else {
      const p1 = proj(MIN_FLOOR_COORD, y)
      const p2 = proj(MIN_FLOOR_COORD, y + span - 1)
      seamX = (p1.x + p2.x - g.tw) / 2
      seamY = (p1.y - g.th + p2.y) / 2
    }

    if (isDoorItem(item)) {
      // 对照实机装修图：门宽严格占 2 格墙砖（2*tw），门头装饰刚好齐平墙顶檐口（3.84*tw）。
      const pxWidth = span * g.tw * 1.92
      return {
        leftPct: (seamX / STAGE_W) * 100,
        topPct: (seamY / STAGE_H) * 100,
        widthPct: (pxWidth / STAGE_W) * 100,
        anchorY: '-89%',
        zIndex: 24,
      }
    }
    if (isSignItem(item)) {
      // 对照实机装修图：招牌跨 2 格墙砖，悬挂在墙面上偏高位置（66% 墙高）。
      const pxWidth = span * g.tw * 0.96
      return {
        leftPct: (seamX / STAGE_W) * 100,
        topPct: ((seamY - g.wallH * 0.66) / STAGE_H) * 100,
        widthPct: (pxWidth / STAGE_W) * 100,
        anchorY: '-50%',
        zIndex: 26,
      }
    }
    // 普通墙饰（1×1 窗/挂画与 2×1 货架/拱窗按实机墙面占比校准）
    const pxWidth = span >= 2 ? span * g.tw * 1.25 : g.tw * 1.65
    return {
      leftPct: (seamX / STAGE_W) * 100,
      topPct: ((seamY - g.wallH * 0.56) / STAGE_H) * 100,
      widthPct: (pxWidth / STAGE_W) * 100,
      anchorY: '-50%',
      zIndex: 25,
    }
  }

  // 地面设施：以真实占格 (w × h) 中心 proj(x+(w-1)/2, y+(h-1)/2) 与菱形水平跨度 (w+h)*tw 按实机比例缩放。
  const center = proj(x + (fp.w - 1) / 2, y + (fp.h - 1) / 2)
  const diamondW = (fp.w + fp.h) * g.tw
  const bottomY = center.y + (fp.w + fp.h) * g.th / 2
  const depthZ = 40 + Math.round(((x + fp.w - 1) + (y + fp.h - 1)) * 4 + (x + fp.w - 1))

  if (isCarpetItem(item)) {
    const isSmall2x1 = spec.w * spec.h === 2
    const pxWidth = isSmall2x1
      ? diamondW * 0.88 * (128 / 95)
      : diamondW * 0.92 * (128 / 123)
    return {
      leftPct: (center.x / STAGE_W) * 100,
      topPct: (center.y / STAGE_H) * 100,
      widthPct: (pxWidth / STAGE_W) * 100,
      anchorY: '-50%',
      zIndex: 8,
    }
  }

  if (isChairTableItem(item)) {
    // 对照实机装修图：桌面占满单格 90%，2.50*tw 时对桌布局紧凑贴合且留出过道。
    const pxWidth = g.tw * 2.5
    return {
      leftPct: (center.x / STAGE_W) * 100,
      topPct: (bottomY / STAGE_H) * 100,
      widthPct: (pxWidth / STAGE_W) * 100,
      anchorY: '-82%',
      zIndex: depthZ,
    }
  }

  // 出餐台（1×1 连续柜体，无缝衔接成排）
  if (spec.typeCode === 3) {
    const pxWidth = g.tw * 2.04
    return {
      leftPct: (center.x / STAGE_W) * 100,
      topPct: (bottomY / STAGE_H) * 100,
      widthPct: (pxWidth / STAGE_W) * 100,
      anchorY: '-89%',
      zIndex: depthZ,
    }
  }

  // 灶台 / 学艺台（1×1 基础设施，与实机单格紧凑排布一致）
  if (spec.typeCode === 2 || spec.typeCode === 7) {
    const pxWidth = g.tw * 1.96
    return {
      leftPct: (center.x / STAGE_W) * 100,
      topPct: (bottomY / STAGE_H) * 100,
      widthPct: (pxWidth / STAGE_W) * 100,
      anchorY: '-89%',
      zIndex: depthZ,
    }
  }

  // 摆件（1×1 / 2×1 / 1×2 / 2×2）：对照实机面包柜、鲸鱼盆栽、书架与黑板牌比例校准。
  const spanCells = fp.w + fp.h
  const pxWidth = spanCells <= 2 ? g.tw * 1.65 : (spanCells === 3 ? g.tw * 2.55 : g.tw * 2.85)
  return {
    leftPct: (center.x / STAGE_W) * 100,
    topPct: (bottomY / STAGE_H) * 100,
    widthPct: (pxWidth / STAGE_W) * 100,
    anchorY: '-90%',
    zIndex: depthZ,
  }
}

function spriteStyle(item: any) {
  const m = computeSpriteMetrics(item, item?.pos || { zoneId: 102, x: 3, y: 3, direction: 1 })
  return {
    'left': `${m.leftPct}%`,
    'top': `${m.topPct}%`,
    'width': `${m.widthPct}%`,
    '--anchor-y': m.anchorY,
    'zIndex': m.zIndex,
  }
}

function ghostStyle(pos: any) {
  const m = computeSpriteMetrics(props.pendingItem || {}, pos)
  return {
    'left': `${m.leftPct}%`,
    'top': `${m.topPct}%`,
    'width': `${m.widthPct}%`,
    '--anchor-y': m.anchorY,
  }
}

function pendingAsItem() {
  const item = props.pendingItem
  if (!item) return null
  const spec = furnitureSpecOf(item)
  const zoneId = inferZone(item)
  const direction = WALL_ZONES.has(zoneId) ? wallDirectionFor(item, zoneId) : spec.defaultDir
  return {
    ...item,
    furnitureCfgId: item.furnitureCfgId,
    furnitureType: item.furnitureType,
    furnitureCategory: item.category,
    furnitureName: item.name,
    furnitureIcon: item.furnitureIcon,
    hasIcon: item.hasIcon,
    pos: { zoneId, x: 0, y: 0, direction },
  }
}

function markIconFailed(key: string) {
  failedIcons.value = { ...failedIcons.value, [key]: true }
}

function resolveSpriteIcon(item: any, key: string): string {
  const primary = String(item?.furnitureIcon || '')
  const fallback = String(item?.fallbackIcon || '')
  if (primary && !failedIcons.value[key]) return primary
  if (fallback && fallback !== primary && !failedIcons.value[`${key}:fb`]) return fallback
  return ''
}

function handleSpriteIconError(item: any, key: string) {
  const primary = String(item?.furnitureIcon || '')
  const fallback = String(item?.fallbackIcon || '')
  if (primary && !failedIcons.value[key]) {
    markIconFailed(key)
    return
  }
  if (fallback && !failedIcons.value[`${key}:fb`])
    markIconFailed(`${key}:fb`)
}

function notifyDirty() {
  emit('clear-preview')
}

function onItemPointerDown(event: PointerEvent, item: LocalPlacement) {
  if (props.busy) return
  if (event.button !== undefined && event.button !== 0) return
  event.stopPropagation()
  if (pendingIsSkin.value) {
    event.preventDefault()
    applyPendingSkin(item)
    return
  }
  event.preventDefault()
  selectedKey.value = item._key
  if (!canDragItem(item)) return
  const fp = itemFootprint(item, item.pos.direction)
  drag.value = { key: item._key, startX: event.clientX, startY: event.clientY, moved: false }
  hoverCell.value = {
    zoneId: Number(item.pos.zoneId),
    x: Number(item.pos.x),
    y: Number(item.pos.y),
    w: fp.w,
    h: fp.h,
    valid: isPlacementValid(item, item.pos, item._key),
  }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerUp)
}

function onItemClick(event: MouseEvent, item: LocalPlacement) {
  event.stopPropagation()
  if (props.busy) return
  if (pendingIsSkin.value) {
    applyPendingSkin(item)
    return
  }
  selectedKey.value = item._key
}

function applyPendingSurfaceSkin(surface: 'wall' | 'floor') {
  if (!pendingIsSkin.value || pendingSkinSurface.value !== surface || props.busy) return
  const targets = surface === 'wall' ? wallSurfaceItems.value : floorSurfaceItems.value
  if (!targets.length) return
  applyPendingSkin(targets[0]!)
}

function applyPendingSkin(target: LocalPlacement) {
  const pending = props.pendingItem
  if (!pending?.isSkin || props.busy) return
  if (!matchesPendingSkin(target)) {
    selectedKey.value = target._key
    return
  }
  const skinId = Number(pending.furnitureCfgId || pending.skinId || 0)
  const targets = skinTargets.value
  if (!skinId || !targets.length) return
  for (const item of targets) {
    item.skinId = skinId
    item.furnitureName = pending.name || pending.furnitureName || item.furnitureName
    item.furnitureType = pending.furnitureType || item.furnitureType
    item.furnitureCategory = pending.category || pending.furnitureCategory || item.furnitureCategory
    item.furnitureIcon = pending.furnitureIcon || item.furnitureIcon
    item.fallbackIcon = pending.fallbackIcon || item.fallbackIcon || ''
    item.iconFallback = !!pending.iconFallback
    item.skinTheme = pending.skinTheme || ''
    item.hasIcon = pending.hasIcon !== false && !!(pending.furnitureIcon || pending.fallbackIcon)
    failedIcons.value = {
      ...failedIcons.value,
      [`i-${item._key}`]: false,
      [`i-${item._key}:fb`]: false,
      [`sel-${item._key}`]: false,
      [`sel-${item._key}:fb`]: false,
      [`surface-wall-${item._key}`]: false,
      [`surface-wall-${item._key}:fb`]: false,
      [`surface-floor-${item._key}`]: false,
      [`surface-floor-${item._key}:fb`]: false,
    }
  }
  selectedKey.value = isSurfaceItem(target) ? '' : target._key
  ghostPos.value = null
  hoverCell.value = null
  emit('clear-pending')
  notifyDirty()
}

function onWindowPointerMove(event: PointerEvent) {
  const currentDrag = drag.value
  if (!currentDrag) return
  const item = items.value.find(i => i._key === currentDrag.key)
  if (!item) return
  const dx = event.clientX - currentDrag.startX
  const dy = event.clientY - currentDrag.startY
  if (!currentDrag.moved && Math.hypot(dx, dy) < 4) return
  currentDrag.moved = true
  const cell = resolveCell(event, item)
  const fp = itemFootprint(item, cell.direction)
  item.pos = { ...item.pos, ...cell }
  hoverCell.value = {
    zoneId: cell.zoneId,
    x: cell.x,
    y: cell.y,
    w: fp.w,
    h: fp.h,
    valid: isPlacementValid(item, cell, item._key),
  }
  notifyDirty()
}

function onWindowPointerUp() {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
  drag.value = null
  hoverCell.value = null
}

function onStagePointerMove(event: PointerEvent) {
  if (drag.value) return
  if (pendingIsSkin.value) {
    ghostPos.value = null
    hoverCell.value = null
    return
  }
  const pending = pendingAsItem()
  if (!pending) {
    hoverCell.value = null
    return
  }
  const cell = resolveCell(event, pending)
  const fp = itemFootprint(pending, cell.direction)
  ghostPos.value = cell
  hoverCell.value = {
    zoneId: cell.zoneId,
    x: cell.x,
    y: cell.y,
    w: fp.w,
    h: fp.h,
    valid: isPlacementValid(pending, cell),
  }
}

function onStagePointerLeave() {
  if (!drag.value) {
    ghostPos.value = null
    hoverCell.value = null
  }
}

function findUnplacedOwned(item: any) {
  const placedServer = new Set((props.placements || []).map((p: any) => Number(p.instanceId)))
  const usedLocal = new Set(items.value.filter(i => !i._removed && Number(i.instanceId) > 0).map(i => Number(i.instanceId)))
  return (props.owned || []).find((o: any) => Number(o.furnitureCfgId) === Number(item?.furnitureCfgId)
    && !placedServer.has(Number(o.instanceId))
    && !usedLocal.has(Number(o.instanceId)))
}

function onStageClick(event: MouseEvent) {
  if (pendingIsSkin.value) return
  const pending = props.pendingItem
  if (!pending || props.busy) {
    selectedKey.value = ''
    return
  }
  const dummy = pendingAsItem()
  if (!dummy) return
  const cell = resolveCell(event, dummy)
  const revived = items.value.find(i => i._removed && Number(i.furnitureCfgId) === Number(pending.furnitureCfgId))
  if (revived) {
    revived._removed = false
    revived.pos = { ...revived.pos, zoneId: cell.zoneId, x: cell.x, y: cell.y, direction: cell.direction }
    selectedKey.value = revived._key
    ghostPos.value = null
    hoverCell.value = null
    emit('clear-pending')
    notifyDirty()
    return
  }
  const owned = findUnplacedOwned(pending)
  const spec = furnitureSpecOf(pending)
  const newItem: LocalPlacement = {
    instanceId: owned ? Number(owned.instanceId) : 0,
    furnitureCfgId: Number(pending.furnitureCfgId),
    itemId: Number(pending.furnitureCfgId),
    baseId: pending.baseId || Number(pending.furnitureCfgId),
    skinId: Number(owned?.skinId || 0),
    level: Number(owned?.level || 1),
    furnitureName: pending.name || pending.furnitureType || '家具',
    furnitureType: pending.furnitureType,
    furnitureTypeCode: spec.typeCode,
    furnitureCategory: pending.category || pending.furnitureCategory,
    furnitureIcon: pending.furnitureIcon,
    fallbackIcon: pending.fallbackIcon || '',
    hasIcon: pending.hasIcon,
    gridWidth: spec.w,
    gridHeight: spec.h,
    defaultDirection: spec.defaultDir,
    directionMask: spec.mask,
    canDrag: spec.canDrag,
    placeLayer: spec.layer,
    pos: {
      zoneId: cell.zoneId,
      x: cell.x,
      y: cell.y,
      direction: cell.direction,
    },
    _key: `n-${++keySeq}`,
    _isNew: true,
    _removed: false,
    _origPos: null,
  }
  items.value.push(newItem)
  selectedKey.value = newItem._key
  ghostPos.value = null
  hoverCell.value = null
  emit('clear-pending')
  notifyDirty()
}

function rotateSelected() {
  const item = selectedItem.value
  if (!item || !canRotateItem(item)) return
  if (isWallItem(item)) {
    const onRightWall = Number(item.pos?.zoneId) === 105
    const nextZone = onRightWall ? 106 : 105
    const nextDir = wallDirectionFor(item, nextZone)
    const fp = itemFootprint(item, nextDir)
    const zb = zoneBounds(nextZone)
    if (nextZone === 106) {
      item.pos = {
        ...item.pos,
        zoneId: 106,
        x: 2,
        y: clamp(Number(item.pos?.x || MIN_FLOOR_COORD), zb.minY, Math.max(zb.minY, zb.maxY - fp.h + 1)),
        direction: nextDir,
      }
    }
    else {
      item.pos = {
        ...item.pos,
        zoneId: 105,
        x: clamp(Number(item.pos?.y || MIN_FLOOR_COORD), zb.minX, Math.max(zb.minX, zb.maxX - fp.w + 1)),
        y: 2,
        direction: nextDir,
      }
    }
    notifyDirty()
    return
  }

  const dirs = allowedDirections(item)
  const cur = Number(item.pos?.direction || dirs[0] || 1)
  const idx = dirs.indexOf(cur)
  const next = dirs[(idx + 1) % dirs.length] ?? dirs[0] ?? 1
  const fp = itemFootprint(item, next)
  const zb = zoneBounds(Number(item.pos?.zoneId || 102))
  // 旋转后若长宽互换导致边缘超出本区域范围，自动贴边回退 1 格，避免触发占格越界。
  const nx = clamp(Number(item.pos?.x || zb.minX), zb.minX, Math.max(zb.minX, zb.maxX - fp.w + 1))
  const ny = clamp(Number(item.pos?.y || zb.minY), zb.minY, Math.max(zb.minY, zb.maxY - fp.h + 1))
  item.pos = { ...item.pos, x: nx, y: ny, direction: next }
  notifyDirty()
}

function storeSelected() {
  const item = selectedItem.value
  if (!item || !canDragItem(item)) return
  if (item._isNew)
    items.value = items.value.filter(i => i._key !== item._key)
  else
    item._removed = true
  selectedKey.value = ''
  notifyDirty()
}

function resetSelected() {
  const item = selectedItem.value
  if (!item) return
  if (item._isNew || !item._origPos) {
    items.value = items.value.filter(i => i._key !== item._key)
    selectedKey.value = ''
  }
  else {
    item._removed = false
    item.pos = {
      zoneId: item._origPos.zoneId,
      x: item._origPos.x,
      y: item._origPos.y,
      direction: item._origPos.direction,
    }
    item.skinId = Number(item._origPos.skinId || 0)
    item.furnitureName = item._origPos.furnitureName || item.furnitureName
    item.furnitureType = item._origPos.furnitureType || item.furnitureType
    item.furnitureCategory = item._origPos.furnitureCategory || item.furnitureCategory
    item.furnitureIcon = item._origPos.furnitureIcon || item.furnitureIcon
    item.fallbackIcon = item._origPos.fallbackIcon || ''
    item.iconFallback = !!item._origPos.iconFallback
    item.skinTheme = item._origPos.skinTheme || ''
    item.hasIcon = item._origPos.hasIcon !== false && !!(item.furnitureIcon || item.fallbackIcon)
    failedIcons.value = {
      ...failedIcons.value,
      [`i-${item._key}`]: false,
      [`i-${item._key}:fb`]: false,
      [`sel-${item._key}`]: false,
      [`sel-${item._key}:fb`]: false,
    }
  }
  notifyDirty()
}

function resetAll() {
  loadFromServer()
  notifyDirty()
}

function cancelPending() {
  ghostPos.value = null
  hoverCell.value = null
  emit('clear-pending')
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
})

function recycleAll() {
  if (props.busy) return
  const removable = items.value.filter(i => !i._removed && !isSurfaceItem(i) && canDragItem(i))
  const count = removable.length
  if (!count) return
  if (typeof window !== 'undefined' && !window.confirm(`确定将店内 ${count} 件可收纳家具收回仓库吗？固定设施与墙纸地板会保留，点击保存后生效。`))
    return
  for (const item of removable) {
    item._removed = true
  }
  selectedKey.value = ''
  ghostPos.value = null
  notifyDirty()
}

function previewLayout() {
  if (!dirty.value || props.busy) return
  emit('preview', buildChange())
}

function saveLayout() {
  if (!dirty.value || props.busy) return
  const payload: any = buildChange()
  if (previewSummary.value) {
    const previewCosts = previewSummary.value.costs || []
    payload.expectedCosts = previewCosts.map((c: any) => ({
      itemId: Number(c.itemId || 0),
      amount: Math.abs(Number(c.amount || 0)),
    }))
    const diamondCost = previewCosts.reduce((sum: number, c: any) => (
      Number(c?.itemId) === 1004 ? sum + Math.abs(Number(c?.amount || 0)) : sum
    ), 0)
    if (diamondCost > 0) {
      if (typeof window !== 'undefined' && !window.confirm(`本次装修将消耗钻石 ×${diamondCost}，确认保存吗？`))
        return
      payload.allowDiamond = true
    }
  }
  emit('save', payload)
}

const previewSummary = computed(() => {
  const pv = props.layoutPreview
  if (!pv) return null
  const costs = pv.costs || (pv.cost ? [pv.cost] : [])
  return {
    decorChange: pv.decorChange,
    costs,
  }
})

function zoneDisplayName(zoneId: number): string {
  return ZONE_RULES[Number(zoneId)]?.name || `区域 ${zoneId}`
}

function applyDraftPlacements(draftPlacements: any[], options?: { keepPreview?: boolean }) {
  if (!Array.isArray(draftPlacements)) return
  const serverMap = new Map<number, any>()
  for (const p of props.placements || [])
    serverMap.set(Number(p.instanceId), p)

  const nextItems: LocalPlacement[] = []
  const keptServerIds = new Set<number>()

  for (const raw of draftPlacements) {
    const id = Number(raw?.instanceId || 0)
    const pos = clonePos(raw?.pos)
    const orig = id > 0 ? serverMap.get(id) : null
    if (orig) {
      keptServerIds.add(id)
      const origPos = clonePos(orig.pos)
      nextItems.push({
        ...orig,
        ...raw,
        instanceId: id,
        skinId: Number(raw?.skinId ?? orig.skinId ?? 0),
        pos,
        _key: `s-${id}`,
        _isNew: false,
        _removed: false,
        _origPos: {
          ...origPos,
          skinId: Number(orig.skinId || 0),
          furnitureName: orig.furnitureName || '',
          furnitureType: orig.furnitureType || '',
          furnitureCategory: orig.furnitureCategory || '',
          furnitureIcon: orig.furnitureIcon || '',
          fallbackIcon: orig.fallbackIcon || '',
          iconFallback: !!orig.iconFallback,
          skinTheme: orig.skinTheme || '',
          hasIcon: !!orig.hasIcon,
        },
      })
    }
    else {
      const spec = furnitureSpecOf(raw)
      nextItems.push({
        ...raw,
        instanceId: id > 0 ? id : 0,
        furnitureCfgId: Number(raw?.furnitureCfgId || raw?.itemId || 0),
        itemId: Number(raw?.itemId || raw?.furnitureCfgId || 0),
        baseId: Number(raw?.baseId || raw?.furnitureCfgId || raw?.itemId || 0),
        skinId: Number(raw?.skinId || 0),
        level: Number(raw?.level || 1),
        furnitureTypeCode: spec.typeCode,
        gridWidth: spec.w,
        gridHeight: spec.h,
        defaultDirection: spec.defaultDir,
        directionMask: spec.mask,
        canDrag: spec.canDrag,
        placeLayer: spec.layer,
        pos,
        _key: `n-${++keySeq}`,
        _isNew: true,
        _removed: false,
        _origPos: null,
      })
    }
  }

  for (const [id, orig] of serverMap.entries()) {
    if (keptServerIds.has(id)) continue
    const origPos = clonePos(orig.pos)
    nextItems.push({
      ...orig,
      pos: { ...origPos },
      _key: `s-${id}`,
      _isNew: false,
      _removed: true,
      _origPos: {
        ...origPos,
        skinId: Number(orig.skinId || 0),
        furnitureName: orig.furnitureName || '',
        furnitureType: orig.furnitureType || '',
        furnitureCategory: orig.furnitureCategory || '',
        furnitureIcon: orig.furnitureIcon || '',
        fallbackIcon: orig.fallbackIcon || '',
        iconFallback: !!orig.iconFallback,
        skinTheme: orig.skinTheme || '',
        hasIcon: !!orig.hasIcon,
      },
    })
  }

  items.value = nextItems
  selectedKey.value = ''
  hoverCell.value = null
  ghostPos.value = null
  failedIcons.value = {}
  emit('clear-pending')
  if (!options?.keepPreview)
    notifyDirty()
}

defineExpose({
  applyDraftPlacements,
})
</script>

<template>
  <div class="decor-editor">
    <div class="decor-editor__bar">
      <div class="decor-editor__bar-left">
        <span class="decor-editor__size">场地 {{ grid.roomCols }} × {{ grid.roomRows }}</span>
        <span class="decor-editor__meta">店内 {{ placements.length }} 件</span>
        <span v-if="dirty" class="decor-editor__dirty">待保存 {{ dirtyCount }} 处修改</span>
        <span v-else class="decor-editor__meta">拖动家具调整位置，双击或点「旋转」切换朝向</span>
      </div>
      <div class="decor-editor__bar-right">
        <BaseButton size="sm" :disabled="busy || !placements.length" @click="recycleAll">一键回收</BaseButton>
        <BaseButton size="sm" :disabled="busy || !dirty" @click="resetAll">还原</BaseButton>
      </div>
    </div>

    <div
      ref="stageRef"
      class="decor-stage"
      :class="{
        'decor-stage--placing': !!pendingItem && !pendingIsSkin,
        'decor-stage--skinning': pendingIsSkin && skinTargets.length > 0,
      }"
      @pointermove="onStagePointerMove"
      @pointerleave="onStagePointerLeave"
      @click="onStageClick"
    >
      <svg class="decor-stage__svg" viewBox="0 0 1000 700" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="decor-wall-left" x1="0" y1="0" x2="0.2" y2="1">
            <stop offset="0" stop-color="#b8c9a5" />
            <stop offset="1" stop-color="#8fa77f" />
          </linearGradient>
          <linearGradient id="decor-wall-right" x1="0" y1="0" x2="0.2" y2="1">
            <stop offset="0" stop-color="#9fb68d" />
            <stop offset="1" stop-color="#7d986f" />
          </linearGradient>
          <linearGradient id="decor-door-light" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#fff4c4" stop-opacity="0.58" />
            <stop offset="1" stop-color="#fff4c4" stop-opacity="0" />
          </linearGradient>
          <linearGradient id="decor-floor-base" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#fbf0d6" />
            <stop offset="1" stop-color="#f0dcb3" />
          </linearGradient>
        </defs>
        <!-- 底层墙体与地面兜底 -->
        <polygon :points="walls.left" fill="url(#decor-wall-left)" stroke="#6f8a63" stroke-width="2" />
        <polygon :points="walls.right" fill="url(#decor-wall-right)" stroke="#6f8a63" stroke-width="2" />
        <polygon :points="walls.floorOutline" fill="url(#decor-floor-base)" />
        <!-- 墙纸切片沿左右两面墙等距平铺（与游戏房间一致） -->
        <g class="decor-surface-wall">
          <image
            v-for="tile in wallTiles.left"
            :key="tile.key"
            :href="activeWallIcon"
            :x="tile.x"
            :y="tile.y"
            :width="tile.size"
            :height="tile.size"
            preserveAspectRatio="none"
          />
          <image
            v-for="tile in wallTiles.right"
            :key="tile.key"
            :href="activeWallIcon"
            :x="tile.x"
            :y="tile.y"
            :width="tile.size"
            :height="tile.size"
            transform="scale(-1, 1)"
            preserveAspectRatio="none"
          />
          <!-- 右墙轻微侧光阴影，增强等距立体感 -->
          <polygon :points="walls.right" fill="rgba(54, 38, 22, 0.08)" pointer-events="none" />
        </g>
        <!-- 地板切片沿室内等距菱形网格平铺 -->
        <g class="decor-surface-floor">
          <image
            v-for="cell in floorCells"
            :key="`f-${cell.x}:${cell.y}`"
            :href="activeFloorIcon"
            :x="cell.imgX"
            :y="cell.imgY"
            :width="cell.imgSize"
            :height="cell.imgSize"
            preserveAspectRatio="none"
          />
          <polygon
            v-for="cell in floorCells"
            :key="`${cell.x}:${cell.y}`"
            :points="cell.points"
            fill="none"
            stroke="rgba(137, 95, 55, 0.13)"
            stroke-width="0.85"
          />
          <!-- 轻微功能区提示（学艺区 / 厨房 / 出餐带），拖拽摆放时直观感知区域边界 -->
          <polygon :points="zonePolygons.study" fill="rgba(116, 152, 212, 0.07)" stroke="rgba(116, 152, 212, 0.22)" stroke-width="1" stroke-dasharray="4 3" />
          <polygon :points="zonePolygons.kitchen" fill="rgba(224, 154, 72, 0.06)" stroke="rgba(205, 134, 52, 0.2)" stroke-width="1" stroke-dasharray="4 3" />
          <polygon :points="zonePolygons.serve" fill="rgba(122, 92, 62, 0.09)" stroke="rgba(122, 92, 62, 0.25)" stroke-width="1" />
          <!-- 大门入口迎宾暖光 -->
          <polygon
            v-for="beam in doorWelcomeBeams"
            :key="beam.key"
            :points="beam.points"
            fill="url(#decor-door-light)"
            pointer-events="none"
          />
        </g>
        <!-- 前侧椅（dir=1 ↗ / dir=4 ↖）座椅格朝向标识，让对桌布局的椅位一目了然 -->
        <g v-if="chairOverlays.length" class="decor-chair-hints" pointer-events="none">
          <g v-for="ov in chairOverlays" :key="ov.key">
            <polygon :points="ov.points" fill="rgba(255, 214, 138, 0.28)" stroke="rgba(191, 117, 41, 0.55)" stroke-width="1.2" />
            <text
              :x="ov.cx"
              :y="ov.cy + 4"
              text-anchor="middle"
              fill="#914d12"
              font-size="11"
              font-weight="700"
            >{{ ov.arrow }}</text>
          </g>
        </g>
        <!-- 换肤交互热区：选中墙纸或地板皮肤时点击整面墙/地面即可应用 -->
        <g
          v-if="pendingSkinSurface === 'wall' && wallSurfaceItems.length"
          class="decor-surface-hit"
          @click.stop="applyPendingSurfaceSkin('wall')"
        >
          <polygon :points="walls.left" fill="rgba(242, 179, 82, 0.16)" stroke="#e4973b" stroke-width="3" stroke-dasharray="8 6" />
          <polygon :points="walls.right" fill="rgba(242, 179, 82, 0.16)" stroke="#e4973b" stroke-width="3" stroke-dasharray="8 6" />
        </g>
        <g
          v-if="pendingSkinSurface === 'floor' && floorSurfaceItems.length"
          class="decor-surface-hit"
          @click.stop="applyPendingSurfaceSkin('floor')"
        >
          <polygon :points="walls.floorOutline" fill="rgba(242, 179, 82, 0.16)" stroke="#e4973b" stroke-width="3" stroke-dasharray="8 6" />
        </g>
        <!-- 选中家具真实占格高亮 -->
        <polygon
          v-if="selectedFootprint"
          :points="selectedFootprint.points"
          :fill="selectedFootprint.valid ? 'rgba(63, 143, 91, 0.2)' : 'rgba(216, 74, 58, 0.26)'"
          :stroke="selectedFootprint.valid ? '#3f8f5b' : '#d84a3a'"
          stroke-width="2"
        />
        <!-- 拖拽或待摆放多格预览框 -->
        <polygon
          v-if="hoverFootprintPoints"
          :points="hoverFootprintPoints"
          :fill="hoverCell?.valid ? 'rgba(63, 143, 91, 0.26)' : 'rgba(216, 74, 58, 0.28)'"
          :stroke="hoverCell?.valid ? '#3f8f5b' : '#d84a3a'"
          stroke-width="2.4"
        />
      </svg>

      <div
        v-for="item in visibleItems"
        :key="item._key"
        class="decor-sprite"
        :class="{
          'decor-sprite--wall': isWallItem(item),
          'decor-sprite--door': isDoorItem(item),
          'decor-sprite--carpet': isCarpetItem(item),
          'decor-sprite--locked': !canDragItem(item),
          'decor-sprite--selected': selectedKey === item._key,
          'decor-sprite--dirty': isItemDirty(item),
          'decor-sprite--dragging': drag?.key === item._key,
          'decor-sprite--skin-target': matchesPendingSkin(item),
        }"
        :style="spriteStyle(item)"
        :title="`${item.furnitureName || item.furnitureType || '家具'} · ${zoneDisplayName(item.pos.zoneId)} (${item.pos.x}, ${item.pos.y}) · ${itemFootprint(item).w}×${itemFootprint(item).h}格 · ${directionLabel(item.pos.direction)}`"
        @pointerdown="onItemPointerDown($event, item)"
        @click="onItemClick($event, item)"
        @dblclick.stop="selectedKey = item._key; rotateSelected()"
      >
        <img
          v-if="item.hasIcon && resolveSpriteIcon(item, `i-${item._key}`)"
          :src="resolveSpriteIcon(item, `i-${item._key}`)"
          :alt="item.furnitureName || item.furnitureType"
          :style="spriteImgStyle(item)"
          draggable="false"
          @error="handleSpriteIconError(item, `i-${item._key}`)"
        >
        <span v-else class="decor-sprite__fallback">{{ (item.furnitureType || '家具').slice(0, 1) }}</span>
        <span
          v-if="isChairTableItem(item) && (Number(item.pos.direction) === 1 || Number(item.pos.direction) === 4)"
          class="decor-sprite__chair-dir"
          :class="Number(item.pos.direction) === 4 ? 'decor-sprite__chair-dir--br' : 'decor-sprite__chair-dir--bl'"
          :title="`椅朝向：${directionLabel(item.pos.direction)}`"
        >{{ directionArrow(item.pos.direction) }}</span>
        <span v-if="selectedKey === item._key && canRotateItem(item)" class="decor-sprite__dir" :title="directionLabel(item.pos.direction)">{{ directionArrow(item.pos.direction) }}</span>
        <span v-if="item.iconFallback && item.skinTheme" class="decor-sprite__theme">{{ item.skinTheme }}</span>
        <span v-if="selectedKey === item._key && item._isNew" class="decor-sprite__badge">新</span>
      </div>

      <div
        v-if="ghostPos && pendingItem"
        class="decor-sprite decor-ghost"
        :class="{
          'decor-sprite--wall': WALL_ZONES.has(Number(ghostPos.zoneId)),
          'decor-ghost--invalid': hoverCell && !hoverCell.valid,
        }"
        :style="ghostStyle(ghostPos)"
      >
        <img
          v-if="pendingItem.hasIcon && pendingItem.furnitureIcon && !failedIcons[`ghost-${pendingItem.furnitureCfgId}`]"
          :src="pendingItem.furnitureIcon"
          :alt="pendingItem.name"
          :style="ghostImgStyle(ghostPos, pendingItem)"
          draggable="false"
          @error="markIconFailed(`ghost-${pendingItem.furnitureCfgId}`)"
        >
        <span v-else class="decor-sprite__fallback">{{ (pendingItem.furnitureType || '家具').slice(0, 1) }}</span>
      </div>

      <div v-if="pendingItem" class="decor-stage__hint" :class="{ 'decor-stage__hint--error': pendingIsSkin && !skinTargets.length }">
        <template v-if="pendingIsSkin">
          <template v-if="pendingSkinSurface === 'wall' && skinTargets.length">
            点击高亮墙面，即可将整面墙换上「{{ pendingItem.name }}」皮肤
          </template>
          <template v-else-if="pendingSkinSurface === 'floor' && skinTargets.length">
            点击高亮地面，即可将整片地板换上「{{ pendingItem.name }}」皮肤
          </template>
          <template v-else-if="skinTargets.length">
            点击任意高亮家具，为全部 {{ skinTargets.length }} 件「{{ pendingItem.furnitureType || pendingItem.name }}」换上「{{ pendingItem.name }}」皮肤
          </template>
          <template v-else>
            店内还没有可换肤的「{{ pendingItem.furnitureType || pendingItem.name }}」，请先在建造页摆放对应家具
          </template>
        </template>
        <template v-else>
          放置「{{ pendingItem.name || pendingItem.furnitureType }}」（{{ itemFootprint(pendingItem).w }}×{{ itemFootprint(pendingItem).h }}格）：点击房间绿色区域确认
        </template>
        <button type="button" class="decor-stage__cancel" @click.stop="cancelPending">取消</button>
      </div>
      <div v-else-if="!placements.length" class="decor-stage__empty">房间内还没有家具，先从下方选择家具拖入房间</div>
    </div>

    <div v-if="selectedItem" class="decor-toolbar">
      <div class="decor-toolbar__name">
        <img
          v-if="selectedItem.hasIcon && resolveSpriteIcon(selectedItem, `sel-${selectedItem._key}`)"
          :src="resolveSpriteIcon(selectedItem, `sel-${selectedItem._key}`)"
          :alt="selectedItem.furnitureName"
          @error="handleSpriteIconError(selectedItem, `sel-${selectedItem._key}`)"
        >
        <div>
          <b>{{ selectedItem.furnitureName || selectedItem.furnitureType }}</b>
          <span>{{ zoneDisplayName(selectedItem.pos.zoneId) }} · 坐标 ({{ selectedItem.pos.x }}, {{ selectedItem.pos.y }}) · {{ itemFootprint(selectedItem).w }}×{{ itemFootprint(selectedItem).h }}格 · {{ directionLabel(selectedItem.pos.direction) }}</span>
        </div>
      </div>
      <div class="decor-toolbar__actions">
        <button
          type="button"
          class="decor-tool-btn"
          :disabled="!canRotateItem(selectedItem)"
          :title="canRotateItem(selectedItem) ? '切换家具朝向（也可双击家具旋转）' : '该设施朝向固定'"
          @click="rotateSelected"
        >
          旋转
        </button>
        <button
          type="button"
          class="decor-tool-btn decor-tool-btn--danger"
          :disabled="!canDragItem(selectedItem)"
          :title="canDragItem(selectedItem) ? '收回仓库' : '固定设施不可收纳'"
          @click="storeSelected"
        >
          收纳
        </button>
        <button type="button" class="decor-tool-btn" :disabled="!isItemDirty(selectedItem)" @click="resetSelected">还原</button>
      </div>
    </div>

    <div class="decor-editor__footer">
      <div v-if="previewSummary" class="decor-preview">
        <template v-if="previewSummary.decorChange">
          <b>评分 {{ previewSummary.decorChange.oldScore }} → {{ previewSummary.decorChange.newScore }}</b>
          <span v-if="previewSummary.decorChange.newDecorLevel !== previewSummary.decorChange.oldDecorLevel">
            · 装修等级 {{ previewSummary.decorChange.oldDecorLevel }} → {{ previewSummary.decorChange.newDecorLevel }}
          </span>
        </template>
        <span v-if="previewSummary.costs.length">
          消耗：{{ previewSummary.costs.map((c: any) => `${c.name} ×${c.amount}`).join('、') }}
        </span>
        <span v-else>本次摆放无需额外消耗</span>
      </div>
      <div v-else class="decor-editor__hint">
        {{ mode === 'skin'
          ? '选择下方皮肤后，点击房间内高亮的同款家具即可批量换肤；拖动可调整家具位置'
          : '拖动已摆放家具调整位置（自动吸附合法区域与占格）；双击家具可旋转朝向' }}
      </div>
      <div class="decor-editor__actions">
        <BaseButton size="sm" :loading="busy" :disabled="!dirty" @click="previewLayout">预览评分与消耗</BaseButton>
        <BaseButton size="sm" variant="primary" :loading="busy" :disabled="!dirty" @click="saveLayout">保存布局</BaseButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.decor-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.decor-editor__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.decor-editor__bar-left,
.decor-editor__bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.decor-editor__size {
  padding: 3px 9px;
  border-radius: 999px;
  background: #f1e6d4;
  color: #8a5b2c;
  font-size: 12px;
  font-weight: 600;
}
.decor-editor__meta,
.decor-editor__hint {
  color: var(--rest-muted, #8a725f);
  font-size: 12px;
}
.decor-editor__dirty {
  padding: 3px 9px;
  border-radius: 999px;
  background: #fff0d8;
  color: #b35d1f;
  font-size: 12px;
  font-weight: 600;
}

.decor-stage {
  position: relative;
  isolation: isolate;
  width: 100%;
  aspect-ratio: 1000 / 700;
  overflow: hidden;
  border: 1px solid rgba(111, 138, 99, 0.28);
  border-radius: 16px;
  background:
    radial-gradient(circle at 50% 30%, rgba(255, 250, 235, 0.9), rgba(243, 232, 207, 0.9));
  touch-action: none;
  user-select: none;
}
.decor-stage--placing {
  cursor: crosshair;
  border-color: #3f8f5b;
  box-shadow: 0 0 0 2px rgba(63, 143, 91, 0.18);
}
.decor-stage--skinning {
  cursor: pointer;
  border-color: #d98b3a;
  box-shadow: 0 0 0 2px rgba(217, 139, 58, 0.2);
}
.decor-stage__hint--error {
  background: rgba(140, 63, 40, 0.92);
}
.decor-stage__svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.decor-surface-hit {
  pointer-events: all;
  cursor: pointer;
}
.decor-stage__hint {
  position: absolute;
  left: 50%;
  top: 10px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 999px;
  background: rgba(43, 80, 51, 0.9);
  color: #fff;
  font-size: 12px;
  white-space: nowrap;
  z-index: 260;
}
.decor-stage__cancel {
  border: 0;
  border-radius: 999px;
  padding: 2px 8px;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
}
.decor-stage__empty {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  color: rgba(111, 93, 76, 0.72);
  font-size: 13px;
  pointer-events: none;
}

.decor-sprite {
  position: absolute;
  --anchor-y: -88%;
  transform: translate(-50%, var(--anchor-y));
  cursor: grab;
  touch-action: none;
  filter: drop-shadow(0 4px 4px rgba(79, 51, 22, 0.2));
  transition: filter 0.15s ease;
}
.decor-sprite--carpet {
  filter: none;
}
.decor-sprite--door {
  filter: drop-shadow(0 4px 6px rgba(68, 42, 18, 0.26));
}
.decor-sprite--locked {
  cursor: pointer;
}
.decor-sprite img {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: none;
  user-select: none;
}
.decor-sprite__fallback {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 12px;
  background: #fff3df;
  color: #b35d1f;
  font-size: 14px;
  font-weight: 700;
}
.decor-sprite:hover {
  filter: drop-shadow(0 0 6px rgba(63, 143, 91, 0.55));
}
.decor-sprite--selected {
  filter: drop-shadow(0 0 0.5px #2f8a52) drop-shadow(0 0 6px rgba(63, 143, 91, 0.78));
  z-index: 220 !important;
}
.decor-sprite--dirty {
  filter: drop-shadow(0 0 5px rgba(217, 121, 50, 0.65));
}
.decor-sprite--skin-target {
  cursor: pointer;
  filter: drop-shadow(0 0 3px #f2b352) drop-shadow(0 0 9px rgba(235, 137, 42, 0.9));
  animation: decor-skin-pulse 1.1s ease-in-out infinite alternate;
}
@keyframes decor-skin-pulse {
  from { transform: translate(-50%, var(--anchor-y)) scale(1); }
  to { transform: translate(-50%, var(--anchor-y)) scale(1.05); }
}
.decor-sprite--dragging {
  cursor: grabbing;
  opacity: 0.88;
  z-index: 240 !important;
}
.decor-sprite__badge {
  position: absolute;
  right: 2px;
  top: 2px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #3f8f5b;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
}
.decor-sprite__dir {
  position: absolute;
  left: 2px;
  top: 2px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #2f3b31;
  border: 1.5px solid #fff;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  pointer-events: none;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.25);
}
.decor-sprite__chair-dir {
  position: absolute;
  bottom: 8%;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: rgba(179, 93, 31, 0.9);
  border: 1.5px solid #fff7e8;
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  pointer-events: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.26);
}
.decor-sprite__chair-dir--br {
  right: 4%;
}
.decor-sprite__chair-dir--bl {
  left: 4%;
}
.decor-sprite__theme {
  position: absolute;
  left: 50%;
  bottom: -4px;
  transform: translateX(-50%);
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(179, 93, 31, 0.92);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  white-space: nowrap;
  pointer-events: none;
}
.decor-ghost {
  opacity: 0.68;
  pointer-events: none;
  z-index: 235 !important;
  filter: drop-shadow(0 0 6px rgba(63, 143, 91, 0.8));
}
.decor-ghost--invalid {
  filter: drop-shadow(0 0 6px rgba(216, 74, 58, 0.9));
}

.decor-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: 14px;
  background: #2f3b31;
  color: #fff;
  box-shadow: 0 10px 24px rgba(31, 44, 33, 0.22);
}
.decor-toolbar__name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.decor-toolbar__name img {
  width: 30px;
  height: 30px;
  object-fit: contain;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 3px;
}
.decor-toolbar__name div {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.decor-toolbar__name b {
  font-size: 13px;
}
.decor-toolbar__name span {
  color: rgba(255, 255, 255, 0.65);
  font-size: 11px;
}
.decor-toolbar__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.decor-tool-btn {
  border: 0;
  border-radius: 999px;
  padding: 5px 12px;
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.decor-tool-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.22);
}
.decor-tool-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.decor-tool-btn--danger {
  color: #ffb7a8;
}

.decor-editor__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.decor-preview {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-radius: 12px;
  background: #f8f2e6;
  color: #70563f;
  font-size: 12px;
}
.decor-preview b {
  color: #3f6f4f;
}
.decor-editor__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

@media (max-width: 640px) {
  .decor-editor__bar-right {
    width: 100%;
    justify-content: flex-end;
  }
  .decor-toolbar {
    padding: 8px 10px;
  }
  .decor-editor__actions {
    width: 100%;
  }
  .decor-editor__actions > * {
    flex: 1;
  }
}

/* 暗色模式：编辑器中的提示、标签与预览条跟随餐厅页主题变量。 */
.dark .decor-editor__size {
  background: var(--rest-track, #333c49);
  color: var(--rest-muted, #b4bdcb);
}
.dark .decor-editor__dirty {
  background: var(--rest-orange-soft, rgba(242, 166, 90, 0.16));
  color: var(--rest-accent-ink, #ffc07a);
}
.dark .decor-preview {
  background: var(--rest-soft, #232b36);
  color: var(--rest-muted, #b4bdcb);
}
.dark .decor-preview b { color: var(--rest-green, #6fd08c); }
.dark .decor-sprite__fallback {
  background: var(--rest-orange-soft, rgba(242, 166, 90, 0.16));
  color: var(--rest-accent-ink, #ffc07a);
}
.dark .decor-stage__empty { color: rgba(232, 236, 243, 0.62); }
</style>
