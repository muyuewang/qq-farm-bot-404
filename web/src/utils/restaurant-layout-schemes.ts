import rawSchemes from '../data/restaurantLayoutSchemes.json' with { type: 'json' }

export interface OfficialLayoutSlot {
  typeCode: number
  zoneId: number
  x: number
  y: number
  direction: number
}

export interface OfficialLayoutScheme {
  id: number
  name: string
  shortName: string
  mapId: number
  slots: OfficialLayoutSlot[]
}

export interface RoomBounds {
  minX?: number
  maxX: number
  minY?: number
  maxY: number
}

export interface LayoutItemLike {
  [key: string]: any
  instanceId?: number
  furnitureCfgId?: number
  itemId?: number
  baseId?: number
  skinId?: number
  displaySkinId?: number
  level?: number
  furnitureTypeCode?: number
  typeCode?: number
  furnitureType?: string
  furnitureCategory?: string
  category?: string
  gridWidth?: number
  gridHeight?: number
  defaultDirection?: number
  canDrag?: boolean
  _key?: string
  _removed?: boolean
  pos: { zoneId: number, x: number, y: number, direction: number }
}

export interface ApplySchemeResult<T extends LayoutItemLike = LayoutItemLike> {
  schemeId: number
  schemeName: string
  movedCount: number
  matchedCount: number
  skippedCount: number
  placements: T[]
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

const FALLBACK_FOOTPRINTS: Record<number, { w: number, h: number }> = {
  1: { w: 1, h: 2 },
  2: { w: 1, h: 1 },
  3: { w: 1, h: 1 },
  4: { w: 1, h: 1 },
  5: { w: 1, h: 1 },
  6: { w: 2, h: 1 },
  7: { w: 1, h: 1 },
  8: { w: 2, h: 1 },
  9: { w: 1, h: 1 },
  10: { w: 1, h: 1 },
  11: { w: 2, h: 1 },
}

const ZONE_ALLOWED_TYPES: Record<number, number[]> = {
  101: [2, 4, 8, 9],
  102: [1, 4, 8, 9],
  103: [3, 4],
  105: [5, 6, 10, 11],
  106: [5, 10, 11],
  107: [4, 7, 8],
}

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

function inferSlotZone(typeCode: number, x: number, y: number): number {
  if (typeCode === 1) return 102
  if (typeCode === 2) return 101
  if (typeCode === 3) return 103
  if (typeCode === 7) return 107
  if (typeCode === 6 || typeCode === 10 || typeCode === 11) {
    if (y === 2) return 105
    if (x === 2) return 106
    return 105
  }
  return 102
}

function parseLayoutString(layout: string): OfficialLayoutSlot[] {
  const slots: OfficialLayoutSlot[] = []
  for (const token of String(layout || '').split(';')) {
    const trimmed = token.trim()
    if (!trimmed) continue
    const parts = trimmed.split(':').map(n => Number(n))
    if (parts.length < 4 || parts.some(n => !Number.isFinite(n))) continue
    const [typeCode, x, y, direction] = parts as [number, number, number, number]
    slots.push({
      typeCode,
      zoneId: inferSlotZone(typeCode, x, y),
      x,
      y,
      direction,
    })
  }
  return slots
}

const PARSED_SCHEMES: OfficialLayoutScheme[] = (rawSchemes as Array<{
  id: number
  name: string
  mapId?: number
  layout: string
}>).map(entry => ({
  id: Number(entry.id),
  name: String(entry.name || `格局 #${entry.id}`),
  shortName: String(entry.name || `格局${entry.id}`).replace(/布局$/, ''),
  mapId: Number(entry.mapId || 1002),
  slots: parseLayoutString(entry.layout),
}))

export function getOfficialLayoutSchemes(): OfficialLayoutScheme[] {
  return PARSED_SCHEMES
}

export function getOfficialLayoutSchemeById(schemeId: number): OfficialLayoutScheme | null {
  return PARSED_SCHEMES.find(s => s.id === Number(schemeId)) || null
}

function itemTypeCode(item: LayoutItemLike): number {
  const direct = Number(item.furnitureTypeCode || item.typeCode || 0)
  if (direct > 0) return direct
  const base = Number(item.baseId || item.furnitureCfgId || item.itemId || 0)
  if (base >= 18010000 && base < 18120000) {
    return Math.floor((base - 18000000) / 10000)
  }
  const typeName = String(item.furnitureType || item.furnitureCategory || item.category || '')
  return TYPE_NAME_TO_CODE[typeName] || 9
}

function itemFootprint(item: LayoutItemLike, direction: number): { w: number, h: number } {
  const tc = itemTypeCode(item)
  const fallback = FALLBACK_FOOTPRINTS[tc] || { w: 1, h: 1 }
  const w = Math.max(1, Number(item.gridWidth || fallback.w))
  const h = Math.max(1, Number(item.gridHeight || fallback.h))
  if (direction === 2 || direction === 4) return { w: h, h: w }
  return { w, h }
}

function isMovableItem(item: LayoutItemLike): boolean {
  if (item._removed) return false
  const tc = itemTypeCode(item)
  if (tc === 3 || tc === 4 || tc === 5 || tc === 6 || tc === 7) return false
  if (item.canDrag !== undefined) return Boolean(item.canDrag)
  return true
}

function zoneBoundsFor(zoneId: number, roomBounds: RoomBounds) {
  const minX = Number(roomBounds.minX ?? 3)
  const minY = Number(roomBounds.minY ?? 3)
  const maxX = Number(roomBounds.maxX)
  const maxY = Number(roomBounds.maxY)
  switch (zoneId) {
    case 101:
      return { minX, maxX: Math.min(5, maxX), minY: Math.max(5, minY), maxY }
    case 102:
      return { minX: Math.max(7, minX), maxX, minY, maxY }
    case 103:
      return { minX: 6, maxX: 6, minY, maxY }
    case 105:
      return { minX, maxX, minY: 2, maxY: 2 }
    case 106:
      return { minX: 2, maxX: 2, minY, maxY }
    case 107:
      return { minX, maxX: Math.min(5, maxX), minY, maxY: Math.min(4, maxY) }
    default:
      return { minX, maxX, minY, maxY }
  }
}

function canOverlap(typeA: number, typeB: number): boolean {
  return Boolean(ALLOWED_OVERLAP_TYPES[typeA]?.includes(typeB) || ALLOWED_OVERLAP_TYPES[typeB]?.includes(typeA))
}

function isPositionFree(
  item: LayoutItemLike,
  pos: { zoneId: number, x: number, y: number, direction: number },
  roomBounds: RoomBounds,
  occupiedItems: LayoutItemLike[],
  customValidator?: (item: LayoutItemLike, pos: { zoneId: number, x: number, y: number, direction: number }, occupied: LayoutItemLike[]) => boolean,
): boolean {
  const tc = itemTypeCode(item)
  const allowedTypes = ZONE_ALLOWED_TYPES[pos.zoneId]
  if (!allowedTypes || !allowedTypes.includes(tc)) return false
  const fp = itemFootprint(item, pos.direction)
  const zb = zoneBoundsFor(pos.zoneId, roomBounds)
  if (pos.x < zb.minX || pos.y < zb.minY || pos.x + fp.w - 1 > zb.maxX || pos.y + fp.h - 1 > zb.maxY) {
    return false
  }
  for (const other of occupiedItems) {
    if (other._removed) continue
    const otherTc = itemTypeCode(other)
    if (otherTc === 4 || otherTc === 5) continue
    if (canOverlap(tc, otherTc)) continue
    const ofp = itemFootprint(other, Number(other.pos?.direction || 1))
    const ox = Number(other.pos?.x || 0)
    const oy = Number(other.pos?.y || 0)
    const overlapX = pos.x < ox + ofp.w && pos.x + fp.w > ox
    const overlapY = pos.y < oy + ofp.h && pos.y + fp.h > oy
    if (overlapX && overlapY) return false
  }
  if (customValidator && !customValidator(item, pos, occupiedItems)) {
    return false
  }
  return true
}

function findNearestFreePos(
  item: LayoutItemLike,
  roomBounds: RoomBounds,
  occupiedItems: LayoutItemLike[],
  customValidator?: (item: LayoutItemLike, pos: { zoneId: number, x: number, y: number, direction: number }, occupied: LayoutItemLike[]) => boolean,
): { zoneId: number, x: number, y: number, direction: number } | null {
  const tc = itemTypeCode(item)
  const zoneId = Number(item.pos?.zoneId || inferSlotZone(tc, Number(item.pos?.x || 3), Number(item.pos?.y || 3)))
  const origX = Number(item.pos?.x || 3)
  const origY = Number(item.pos?.y || 3)
  const origDir = Number(item.pos?.direction || 1)
  const zb = zoneBoundsFor(zoneId, roomBounds)
  const candidateDirs = tc === 1 ? [origDir, 2, 4, 1, 3] : [origDir]
  const seenDirs = [...new Set(candidateDirs)]

  let best: { pos: { zoneId: number, x: number, y: number, direction: number }, dist: number } | null = null
  for (const dir of seenDirs) {
    const fp = itemFootprint(item, dir)
    for (let y = zb.minY; y <= zb.maxY - fp.h + 1; y++) {
      for (let x = zb.minX; x <= zb.maxX - fp.w + 1; x++) {
        const candidate = { zoneId, x, y, direction: dir }
        if (!isPositionFree(item, candidate, roomBounds, occupiedItems, customValidator)) continue
        const dist = Math.hypot(x - origX, y - origY) + (dir === origDir ? 0 : 0.25)
        if (!best || dist < best.dist) {
          best = { pos: candidate, dist }
        }
      }
    }
  }
  return best?.pos || null
}

/**
 * 将官方格局模板套用到当前在店家具草稿：
 * - 不新增、不购买、不删除任何家具；
 * - 完整保留每件家具原有的 skinId / displaySkinId / level / instanceId；
 * - 仅移动落入当前已扩建房间边界且无碰撞冲突的同类可移动家具；
 * - 模板合法槽位少于现有同类家具时，多余家具优先保持原位，若被新摆件占用则安全避让到同区域最近空位。
 */
export function applyOfficialLayoutScheme<T extends LayoutItemLike>(
  schemeId: number,
  items: T[],
  roomBounds: RoomBounds,
  isPlacementValid?: (item: LayoutItemLike, pos: { zoneId: number, x: number, y: number, direction: number }, occupied: LayoutItemLike[]) => boolean,
): ApplySchemeResult<T> {
  const scheme = getOfficialLayoutSchemeById(schemeId)
  const cloned = items.map(item => ({
    ...item,
    pos: {
      zoneId: Number(item.pos?.zoneId ?? 102),
      x: Number(item.pos?.x ?? 0),
      y: Number(item.pos?.y ?? 0),
      direction: Number(item.pos?.direction ?? 1),
    },
  })) as T[]

  if (!scheme) {
    return {
      schemeId,
      schemeName: '',
      movedCount: 0,
      matchedCount: 0,
      skippedCount: 0,
      placements: cloned,
    }
  }

  const slotsByType = new Map<number, OfficialLayoutSlot[]>()
  for (const slot of scheme.slots) {
    const list = slotsByType.get(slot.typeCode) || []
    list.push(slot)
    slotsByType.set(slot.typeCode, list)
  }

  // 先按固定件与未参与本次套用的家具建立基础碰撞占用集
  const participatingIndices = new Set<number>()
  const movableByType = new Map<number, number[]>()

  cloned.forEach((item, index) => {
    const tc = itemTypeCode(item)
    if (!isMovableItem(item) || !slotsByType.has(tc)) return
    participatingIndices.add(index)
    const list = movableByType.get(tc) || []
    list.push(index)
    movableByType.set(tc, list)
  })

  const occupied: LayoutItemLike[] = []
  cloned.forEach((item, index) => {
    if (!item._removed && !participatingIndices.has(index)) {
      occupied.push(item)
    }
  })

  let matchedCount = 0
  let movedCount = 0
  let skippedCount = 0
  const surplusIndices: number[] = []

  // 按固定优先级顺序（灶台 -> 桌椅 -> 墙饰 -> 其他）分配模板合法槽位
  const typeOrder = [2, 1, 10, ...[...slotsByType.keys()].filter(t => ![2, 1, 10].includes(t))]

  for (const tc of typeOrder) {
    const indices = movableByType.get(tc)
    const slots = slotsByType.get(tc)
    if (!indices?.length || !slots?.length) continue

    // 确定性排序，避免重复点击抖动
    indices.sort((a, b) => {
      const ia = cloned[a]!
      const ib = cloned[b]!
      const idA = Number(ia.instanceId || 0)
      const idB = Number(ib.instanceId || 0)
      if (idA !== idB) return idA - idB
      return (ia.pos.y - ib.pos.y) || (ia.pos.x - ib.pos.x)
    })

    let slotCursor = 0
    for (const idx of indices) {
      const item = cloned[idx]!
      const orig = items[idx]!.pos
      let assigned = false

      while (slotCursor < slots.length) {
        const slot = slots[slotCursor++]!
        const targetPos = {
          zoneId: slot.zoneId,
          x: slot.x,
          y: slot.y,
          direction: slot.direction,
        }
        if (isPositionFree(item, targetPos, roomBounds, occupied, isPlacementValid)) {
          item.pos = targetPos
          occupied.push(item)
          matchedCount++
          if (
            targetPos.zoneId !== Number(orig.zoneId)
            || targetPos.x !== Number(orig.x)
            || targetPos.y !== Number(orig.y)
            || targetPos.direction !== Number(orig.direction)
          ) {
            movedCount++
          }
          assigned = true
          break
        }
      }

      if (!assigned) {
        surplusIndices.push(idx)
      }
    }
  }

  // 处理超出模板可用槽位数的多余同类家具：优先保留原位，若与新槽位冲突则安全避让到最近空位
  for (const idx of surplusIndices) {
    const item = cloned[idx]!
    const orig = items[idx]!.pos
    skippedCount++
    if (isPositionFree(item, item.pos, roomBounds, occupied, isPlacementValid)) {
      occupied.push(item)
      continue
    }
    const safePos = findNearestFreePos(item, roomBounds, occupied, isPlacementValid)
    if (safePos) {
      item.pos = safePos
      if (
        safePos.zoneId !== Number(orig.zoneId)
        || safePos.x !== Number(orig.x)
        || safePos.y !== Number(orig.y)
        || safePos.direction !== Number(orig.direction)
      ) {
        movedCount++
      }
    }
    occupied.push(item)
  }

  return {
    schemeId: scheme.id,
    schemeName: scheme.name,
    movedCount,
    matchedCount,
    skippedCount,
    placements: cloned,
  }
}
