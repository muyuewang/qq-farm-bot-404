<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

/** 餐厅装修可视化编辑器：等距房间 + 拖拽吸附网格，支持移动、旋转、收纳与新增摆放。 */
const props = defineProps<{
  placements: any[]
  owned: any[]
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
const CENTER_X = 500
const CENTER_Y = 390

interface GridMetrics { cols: number, rows: number, mid: number, tw: number, th: number, wallH: number }
const grid = computed<GridMetrics>(() => {
  const cols = Math.max(6, Math.min(28, Math.round(Number(props.expansion?.x) || 14)))
  const rows = Math.max(6, Math.min(28, Math.round(Number(props.expansion?.y) || 14)))
  const span = Math.max(1, Math.max(cols, rows) - 1)
  const tw = Math.min(34, 440 / span)
  const th = tw / 2
  const mid = (2 + cols + rows) / 2
  const wallH = Math.min(110, th * 6.3)
  return { cols, rows, mid, tw, th, wallH }
})

const FLOOR_ZONES = new Set([101, 102, 103, 107])
const WALL_ZONES = new Set([105, 106])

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
    hasIcon?: boolean
  } | null
  pos: { zoneId: number, x: number, y: number, direction: number }
}

const items = ref<LocalPlacement[]>([])
const selectedKey = ref('')
const failedIcons = ref<Record<string, boolean>>({})
const stageRef = ref<HTMLElement | null>(null)
const drag = ref<{ key: string, startX: number, startY: number, moved: boolean } | null>(null)
const hoverCell = ref<{ zoneId: number, x: number, y: number } | null>(null)
const ghostPos = ref<{ zoneId: number, x: number, y: number, direction: number } | null>(null)
let keySeq = 0
let baseSig = ''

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
  return `${props.expansion?.x || 14}x${props.expansion?.y || 14}:${JSON.stringify(placements)}`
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
const visibleItems = computed(() => items.value.filter(i => !i._removed))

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

function baseIdOf(item: any): number {
  const base = Number(item?.baseId || 0)
  if (base > 0) return base
  if (item?.isSkin) return 0
  return Number(item?.furnitureCfgId || item?.itemId || 0)
}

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
  return { added, updated, removedInstanceIds }
}

function proj(x: number, y: number) {
  const g = grid.value
  return {
    x: CENTER_X + (x - y) * g.tw,
    y: CENTER_Y + (x + y - g.mid) * g.th,
  }
}

function pointFromEvent(event: PointerEvent | MouseEvent) {
  const el = stageRef.value
  if (!el) return { fx: 0, fy: 0 }
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return { fx: 0, fy: 0 }
  const sx = (event.clientX - rect.left) / rect.width * STAGE_W
  const sy = (event.clientY - rect.top) / rect.height * STAGE_H
  const g = grid.value
  const a = (sx - CENTER_X) / g.tw
  const b = (sy - CENTER_Y) / g.th
  return {
    fx: (a + b + g.mid) / 2,
    fy: (b - a + g.mid) / 2,
  }
}

function inferZone(item: any): number {
  const category = String(item?.furnitureCategory || item?.category || '')
  const type = String(item?.furnitureType || '')
  if (category === '墙饰') return 106
  if (type.includes('灶台')) return 101
  if (type.includes('出餐台')) return 103
  if (type.includes('学艺台')) return 107
  if (type.includes('桌椅')) return 102
  return 102
}

function isWallItem(item: any) {
  if (item?._origPos && WALL_ZONES.has(Number(item._origPos.zoneId))) return true
  if (WALL_ZONES.has(Number(item?.pos?.zoneId))) return true
  return String(item?.furnitureCategory || item?.category || '') === '墙饰'
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function resolveCell(event: PointerEvent | MouseEvent, item: any) {
  const g = grid.value
  const { fx, fy } = pointFromEvent(event)
  if (isWallItem(item)) {
    const curZone = Number(item?.pos?.zoneId || item?._origPos?.zoneId || 106)
    const preferTopWall = curZone === 105
    const wantTopWall = preferTopWall
      ? Math.abs(fy - 2) <= Math.abs(fx - 2) + 0.8
      : Math.abs(fy - 2) < Math.abs(fx - 2) - 0.8
    if (wantTopWall)
      return { zoneId: 105, x: clamp(Math.round(fx), 3, g.cols), y: 2 }
    return { zoneId: 106, x: 2, y: clamp(Math.round(fy), 3, g.rows) }
  }
  const curZone = Number(item?.pos?.zoneId || 0)
  return {
    zoneId: FLOOR_ZONES.has(curZone) ? curZone : inferZone(item),
    x: clamp(Math.round(fx), 3, g.cols),
    y: clamp(Math.round(fy), 3, g.rows),
  }
}

function diamondPoints(x: number, y: number, inset = 0) {
  const g = grid.value
  const p = proj(x, y)
  const tw = g.tw - inset
  const th = g.th - inset / 2
  return `${p.x},${p.y - th} ${p.x + tw},${p.y} ${p.x},${p.y + th} ${p.x - tw},${p.y}`
}

const floorCells = computed(() => {
  const g = grid.value
  const cells: Array<{ x: number, y: number, points: string, shade: boolean }> = []
  for (let y = 3; y <= g.rows; y++) {
    for (let x = 3; x <= g.cols; x++) {
      cells.push({ x, y, points: diamondPoints(x, y), shade: (x + y) % 2 === 0 })
    }
  }
  return cells
})

const walls = computed(() => {
  const g = grid.value
  const start = proj(3, 3)
  const startPoint = { x: start.x, y: start.y - g.th }
  const endRight = proj(g.cols, 3)
  const endLeft = proj(3, g.rows)
  const rightEnd = { x: endRight.x + g.tw, y: endRight.y }
  const leftEnd = { x: endLeft.x - g.tw, y: endLeft.y }
  return {
    right: `${startPoint.x},${startPoint.y - g.wallH} ${rightEnd.x},${rightEnd.y - g.wallH} ${rightEnd.x},${rightEnd.y} ${startPoint.x},${startPoint.y}`,
    left: `${startPoint.x},${startPoint.y - g.wallH} ${leftEnd.x},${leftEnd.y - g.wallH} ${leftEnd.x},${leftEnd.y} ${startPoint.x},${startPoint.y}`,
  }
})

function spriteStyle(item: any) {
  const pos = item?.pos || {}
  const g = grid.value
  const p = proj(Number(pos.x || 3), Number(pos.y || 3))
  const wall = isWallItem(item)
  const top = wall ? p.y - g.wallH * 0.42 : p.y
  return {
    left: `${p.x / STAGE_W * 100}%`,
    top: `${top / STAGE_H * 100}%`,
    zIndex: wall ? 6 : Math.round((Number(pos.x || 0) + Number(pos.y || 0)) * 10 + 10),
  }
}

function ghostStyle(pos: any) {
  const g = grid.value
  const p = proj(Number(pos.x || 3), Number(pos.y || 3))
  const wall = WALL_ZONES.has(Number(pos.zoneId))
  const top = wall ? p.y - g.wallH * 0.42 : p.y
  return {
    left: `${p.x / STAGE_W * 100}%`,
    top: `${top / STAGE_H * 100}%`,
  }
}

function pendingAsItem() {
  const item = props.pendingItem
  if (!item) return null
  const zoneId = inferZone(item)
  return {
    furnitureCfgId: item.furnitureCfgId,
    furnitureType: item.furnitureType,
    furnitureCategory: item.category,
    furnitureName: item.name,
    furnitureIcon: item.furnitureIcon,
    hasIcon: item.hasIcon,
    pos: { zoneId, x: 0, y: 0, direction: zoneId === 106 ? 2 : 1 },
  }
}

function markIconFailed(key: string) {
  failedIcons.value = { ...failedIcons.value, [key]: true }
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
  drag.value = { key: item._key, startX: event.clientX, startY: event.clientY, moved: false }
  hoverCell.value = { zoneId: Number(item.pos.zoneId), x: Number(item.pos.x), y: Number(item.pos.y) }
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
    item.hasIcon = pending.hasIcon !== false && !!pending.furnitureIcon
    failedIcons.value = {
      ...failedIcons.value,
      [`i-${item._key}`]: false,
      [`sel-${item._key}`]: false,
    }
  }
  selectedKey.value = target._key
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
  item.pos = { ...item.pos, ...cell }
  hoverCell.value = { ...cell }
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
  ghostPos.value = { ...cell, direction: Number(pending.pos.direction) }
  hoverCell.value = { zoneId: cell.zoneId, x: cell.x, y: cell.y }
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
  if (!pending || props.busy) return
  const dummy = pendingAsItem()
  if (!dummy) return
  const cell = resolveCell(event, dummy)
  const revived = items.value.find(i => i._removed && Number(i.furnitureCfgId) === Number(pending.furnitureCfgId))
  if (revived) {
    revived._removed = false
    revived.pos = { ...revived.pos, zoneId: cell.zoneId, x: cell.x, y: cell.y, direction: cell.zoneId === 106 ? 2 : 1 }
    selectedKey.value = revived._key
    ghostPos.value = null
    hoverCell.value = null
    emit('clear-pending')
    notifyDirty()
    return
  }
  const owned = findUnplacedOwned(pending)
  const newItem: LocalPlacement = {
    instanceId: owned ? Number(owned.instanceId) : 0,
    furnitureCfgId: Number(pending.furnitureCfgId),
    itemId: Number(pending.furnitureCfgId),
    skinId: Number(owned?.skinId || 0),
    level: Number(owned?.level || 1),
    furnitureName: pending.name || pending.furnitureType || '家具',
    furnitureType: pending.furnitureType,
    furnitureCategory: pending.category || pending.furnitureCategory,
    furnitureIcon: pending.furnitureIcon,
    hasIcon: pending.hasIcon,
    pos: {
      zoneId: cell.zoneId,
      x: cell.x,
      y: cell.y,
      direction: cell.zoneId === 106 ? 2 : 1,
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
  if (!item) return
  const cur = Number(item.pos?.direction || 1)
  item.pos = { ...item.pos, direction: cur >= 4 ? 1 : cur + 1 }
  notifyDirty()
}

function storeSelected() {
  const item = selectedItem.value
  if (!item) return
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
    item.hasIcon = item._origPos.hasIcon !== false && !!item.furnitureIcon
    failedIcons.value = {
      ...failedIcons.value,
      [`i-${item._key}`]: false,
      [`sel-${item._key}`]: false,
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
  const count = props.placements?.length || 0
  if (!count) return
  if (typeof window !== 'undefined' && !window.confirm(`确定将店内 ${count} 件家具收回仓库吗？点击保存后生效。`))
    return
  for (const item of items.value) {
    if (item._isNew)
      item._removed = true
    else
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
  emit('save', buildChange())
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
</script>

<template>
  <div class="decor-editor">
    <div class="decor-editor__bar">
      <div class="decor-editor__bar-left">
        <span class="decor-editor__size">场地 {{ grid.cols }} × {{ grid.rows }}</span>
        <span class="decor-editor__meta">店内 {{ placements.length }} 件</span>
        <span v-if="dirty" class="decor-editor__dirty">待保存 {{ dirtyCount }} 处修改</span>
        <span v-else class="decor-editor__meta">拖动家具到目标格即可调整位置</span>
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
      <svg class="decor-stage__svg" viewBox="0 0 1000 700" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs>
          <linearGradient id="decor-wall-left" x1="0" y1="0" x2="0.2" y2="1">
            <stop offset="0" stop-color="#b8c9a5" />
            <stop offset="1" stop-color="#8fa77f" />
          </linearGradient>
          <linearGradient id="decor-wall-right" x1="0" y1="0" x2="0.2" y2="1">
            <stop offset="0" stop-color="#9fb68d" />
            <stop offset="1" stop-color="#7d986f" />
          </linearGradient>
          <linearGradient id="decor-floor" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#fbf0d6" />
            <stop offset="1" stop-color="#f0dcb3" />
          </linearGradient>
        </defs>
        <polygon :points="walls.left" fill="url(#decor-wall-left)" stroke="#6f8a63" stroke-width="3" />
        <polygon :points="walls.right" fill="url(#decor-wall-right)" stroke="#6f8a63" stroke-width="3" />
        <polygon
          v-for="cell in floorCells"
          :key="`${cell.x}:${cell.y}`"
          :points="cell.points"
          :fill="cell.shade ? '#f8e8c6' : '#f3dfb6'"
          stroke="rgba(137, 95, 55, 0.22)"
          stroke-width="1"
        />
        <polygon
          v-if="hoverCell"
          :points="diamondPoints(hoverCell.x, hoverCell.y, -1)"
          fill="rgba(63, 143, 91, 0.24)"
          stroke="#3f8f5b"
          stroke-width="2.5"
        />
      </svg>

      <div
        v-for="item in visibleItems"
        :key="item._key"
        class="decor-sprite"
        :class="{
          'decor-sprite--wall': isWallItem(item),
          'decor-sprite--selected': selectedKey === item._key,
          'decor-sprite--dirty': isItemDirty(item),
          'decor-sprite--dragging': drag?.key === item._key,
          'decor-sprite--skin-target': matchesPendingSkin(item),
        }"
        :style="spriteStyle(item)"
        :title="`${item.furnitureName || item.furnitureType || '家具'} · (${item.pos.x}, ${item.pos.y}) · 朝向 ${item.pos.direction}`"
        @pointerdown="onItemPointerDown($event, item)"
        @click="onItemClick($event, item)"
      >
        <img
          v-if="item.hasIcon && item.furnitureIcon && !failedIcons[`i-${item._key}`]"
          :src="item.furnitureIcon"
          :alt="item.furnitureName || item.furnitureType"
          draggable="false"
          @error="markIconFailed(`i-${item._key}`)"
        >
        <span v-else class="decor-sprite__fallback">{{ (item.furnitureType || '家具').slice(0, 1) }}</span>
        <span v-if="selectedKey === item._key && item._isNew" class="decor-sprite__badge">新</span>
      </div>

      <div
        v-if="ghostPos && pendingItem"
        class="decor-sprite decor-ghost"
        :class="{ 'decor-sprite--wall': WALL_ZONES.has(Number(ghostPos.zoneId)) }"
        :style="ghostStyle(ghostPos)"
      >
        <img
          v-if="pendingItem.hasIcon && pendingItem.furnitureIcon && !failedIcons[`ghost-${pendingItem.furnitureCfgId}`]"
          :src="pendingItem.furnitureIcon"
          :alt="pendingItem.name"
          draggable="false"
          @error="markIconFailed(`ghost-${pendingItem.furnitureCfgId}`)"
        >
        <span v-else class="decor-sprite__fallback">{{ (pendingItem.furnitureType || '家具').slice(0, 1) }}</span>
      </div>

      <div v-if="pendingItem" class="decor-stage__hint" :class="{ 'decor-stage__hint--error': pendingIsSkin && !skinTargets.length }">
        <template v-if="pendingIsSkin">
          <template v-if="skinTargets.length">
            点击任意高亮家具，为全部 {{ skinTargets.length }} 件「{{ pendingItem.furnitureType || pendingItem.name }}」换上「{{ pendingItem.name }}」皮肤
          </template>
          <template v-else>
            店内还没有可换肤的「{{ pendingItem.furnitureType || pendingItem.name }}」，请先在建造页摆放对应家具
          </template>
        </template>
        <template v-else>
          放置「{{ pendingItem.name || pendingItem.furnitureType }}」：点击房间位置确认
        </template>
        <button type="button" class="decor-stage__cancel" @click.stop="cancelPending">取消</button>
      </div>
      <div v-else-if="!placements.length" class="decor-stage__empty">房间内还没有家具，先从下方选择家具拖入房间</div>
    </div>

    <div v-if="selectedItem" class="decor-toolbar">
      <div class="decor-toolbar__name">
        <img
          v-if="selectedItem.hasIcon && selectedItem.furnitureIcon && !failedIcons[`sel-${selectedItem._key}`]"
          :src="selectedItem.furnitureIcon"
          :alt="selectedItem.furnitureName"
          @error="markIconFailed(`sel-${selectedItem._key}`)"
        >
        <div>
          <b>{{ selectedItem.furnitureName || selectedItem.furnitureType }}</b>
          <span>区域 {{ selectedItem.pos.zoneId }} · 坐标 ({{ selectedItem.pos.x }}, {{ selectedItem.pos.y }}) · 朝向 {{ selectedItem.pos.direction }}</span>
        </div>
      </div>
      <div class="decor-toolbar__actions">
        <button type="button" class="decor-tool-btn" @click="rotateSelected">旋转</button>
        <button type="button" class="decor-tool-btn decor-tool-btn--danger" @click="storeSelected">收纳</button>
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
          : '拖动已摆放家具调整位置；点击下方家具后点击房间即可新增摆放' }}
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
  z-index: 200;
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
  transform: translate(-50%, -72%);
  width: 6%;
  min-width: 34px;
  max-width: 74px;
  cursor: grab;
  touch-action: none;
  filter: drop-shadow(0 4px 4px rgba(79, 51, 22, 0.22));
  transition: filter 0.15s ease;
}
.decor-sprite--wall {
  width: 4.2%;
  min-width: 26px;
  max-width: 52px;
  transform: translate(-50%, -50%);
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
  filter: drop-shadow(0 0 6px rgba(63, 143, 91, 0.5));
  z-index: 150 !important;
}
.decor-sprite--selected {
  filter: drop-shadow(0 0 0.5px #2f8a52) drop-shadow(0 0 6px rgba(63, 143, 91, 0.75));
  z-index: 160 !important;
}
.decor-sprite--selected::after {
  content: '';
  position: absolute;
  inset: -5px -4px -2px;
  border: 2px solid #3f8f5b;
  border-radius: 12px;
  pointer-events: none;
}
.decor-sprite--dirty {
  filter: drop-shadow(0 0 5px rgba(217, 121, 50, 0.65));
}
.decor-sprite--skin-target {
  cursor: pointer;
  filter: drop-shadow(0 0 3px #f2b352) drop-shadow(0 0 9px rgba(235, 137, 42, 0.9));
  animation: decor-skin-pulse 1.1s ease-in-out infinite alternate;
}
.decor-sprite--skin-target::before {
  content: '';
  position: absolute;
  inset: -6px -4px -3px;
  border: 2px dashed #e4973b;
  border-radius: 12px;
  pointer-events: none;
}
@keyframes decor-skin-pulse {
  from { transform: translate(-50%, -72%) scale(1); }
  to { transform: translate(-50%, -72%) scale(1.06); }
}
.decor-sprite--dragging {
  cursor: grabbing;
  opacity: 0.86;
  z-index: 190 !important;
}
.decor-sprite__badge {
  position: absolute;
  right: -8px;
  top: -8px;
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
.decor-ghost {
  opacity: 0.65;
  pointer-events: none;
  z-index: 180 !important;
  filter: drop-shadow(0 0 6px rgba(63, 143, 91, 0.8));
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