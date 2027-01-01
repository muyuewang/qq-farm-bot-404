export const STAGE_MIN_ZOOM = 0.85
export const STAGE_MAX_ZOOM = 2.4
export const STAGE_ZOOM_STEP = 0.2
export const DEFAULT_STAGE_PAN_PAD = 80

export interface StageViewport {
  zoom: number
  panX: number
  panY: number
}

export interface StageRectLike {
  left: number
  top: number
  width: number
  height: number
}

export type DecorQuickFilter = 'all' | 'owned' | 'goldOnly'

export interface DecorCatalogFilterOptions {
  tab?: 'build' | 'skin'
  category?: string
  query?: string
  quickFilter?: DecorQuickFilter
}

export interface DecorDraftChangeLike {
  add?: unknown[]
  added?: unknown[]
  update?: unknown[]
  updated?: unknown[]
  remove?: unknown[]
  removedInstanceIds?: unknown[]
}

export interface DecorDraftSummary {
  added: number
  updated: number
  removed: number
  total: number
}

export interface PendingQuotaInfo {
  limit: number
  placed: number
  remaining: number | null
}

function roundZoom(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function clampStageZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return roundZoom(Math.min(STAGE_MAX_ZOOM, Math.max(STAGE_MIN_ZOOM, zoom)))
}

export function clampStagePan(
  panX: number,
  panY: number,
  zoom: number,
  stageW: number,
  stageH: number,
  pad = DEFAULT_STAGE_PAN_PAD,
): { panX: number; panY: number } {
  const safeZoom = clampStageZoom(zoom)
  if (safeZoom <= 1) {
    return {
      panX: Math.round(((stageW * (1 - safeZoom)) / 2) * 100) / 100,
      panY: Math.round(((stageH * (1 - safeZoom)) / 2) * 100) / 100,
    }
  }
  const minPanX = stageW * (1 - safeZoom) - pad
  const maxPanX = pad
  const minPanY = stageH * (1 - safeZoom) - pad
  const maxPanY = pad
  const safeX = Number.isFinite(panX) ? panX : 0
  const safeY = Number.isFinite(panY) ? panY : 0
  return {
    panX: Math.round(Math.min(maxPanX, Math.max(minPanX, safeX)) * 100) / 100,
    panY: Math.round(Math.min(maxPanY, Math.max(minPanY, safeY)) * 100) / 100,
  }
}

export function zoomStageAtPoint(
  viewport: StageViewport,
  nextZoomRaw: number,
  anchorX: number,
  anchorY: number,
  stageW: number,
  stageH: number,
  pad = DEFAULT_STAGE_PAN_PAD,
): StageViewport {
  const currentZoom = clampStageZoom(viewport.zoom)
  const nextZoom = clampStageZoom(nextZoomRaw)
  if (Math.abs(nextZoom - currentZoom) < 1e-6) {
    const clamped = clampStagePan(viewport.panX, viewport.panY, currentZoom, stageW, stageH, pad)
    return { zoom: currentZoom, panX: clamped.panX, panY: clamped.panY }
  }
  const ratio = nextZoom / currentZoom
  const rawPanX = anchorX - (anchorX - viewport.panX) * ratio
  const rawPanY = anchorY - (anchorY - viewport.panY) * ratio
  const clamped = clampStagePan(rawPanX, rawPanY, nextZoom, stageW, stageH, pad)
  return {
    zoom: nextZoom,
    panX: clamped.panX,
    panY: clamped.panY,
  }
}

export function screenToStageCoords(
  clientX: number,
  clientY: number,
  rect: StageRectLike,
  viewport: StageViewport,
  stageW: number,
  stageH: number,
): { sx: number; sy: number } {
  const width = rect.width || 1
  const height = rect.height || 1
  const containerX = ((clientX - rect.left) / width) * stageW
  const containerY = ((clientY - rect.top) / height) * stageH
  const zoom = viewport.zoom || 1
  return {
    sx: (containerX - viewport.panX) / zoom,
    sy: (containerY - viewport.panY) / zoom,
  }
}

export interface DecorHistoryStack<T> {
  push: (snapshot: T) => void
  undo: (current: T) => T | null
  redo: (current: T) => T | null
  canUndo: () => boolean
  canRedo: () => boolean
  clear: () => void
  counts: () => { undo: number; redo: number }
}

export function createDecorHistory<T>(
  maxSize = 60,
  cloneFn: (value: T) => T = (value: T) => JSON.parse(JSON.stringify(value)),
): DecorHistoryStack<T> {
  const limit = Math.max(1, Math.floor(maxSize))
  let past: T[] = []
  let future: T[] = []

  return {
    push(snapshot: T) {
      past.push(cloneFn(snapshot))
      if (past.length > limit) {
        past = past.slice(past.length - limit)
      }
      future = []
    },
    undo(current: T): T | null {
      if (past.length === 0) return null
      const prev = past.pop()!
      future.push(cloneFn(current))
      if (future.length > limit) {
        future = future.slice(future.length - limit)
      }
      return cloneFn(prev)
    },
    redo(current: T): T | null {
      if (future.length === 0) return null
      const next = future.pop()!
      past.push(cloneFn(current))
      if (past.length > limit) {
        past = past.slice(past.length - limit)
      }
      return cloneFn(next)
    },
    canUndo() {
      return past.length > 0
    },
    canRedo() {
      return future.length > 0
    },
    clear() {
      past = []
      future = []
    },
    counts() {
      return { undo: past.length, redo: future.length }
    },
  }
}

export function isDiamondDecorItem(item: Record<string, any> | null | undefined): boolean {
  if (!item) return false
  const priceItemId = Number(item.priceItemId || item.currencyId || item.costItemId || 0)
  if (priceItemId === 1004) return true
  const currencyName = String(item.priceName || item.currencyName || item.costName || '')
  return /钻/.test(currencyName)
}

export function filterDecorCatalogItems<T extends Record<string, any>>(
  items: T[],
  options: DecorCatalogFilterOptions = {},
): T[] {
  const { tab, category = '全部', query = '', quickFilter = 'all' } = options
  const tokens = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  return (items || []).filter((item) => {
    if (tab === 'skin' && !item.isSkin) return false
    if (tab === 'build' && item.isSkin) return false

    if (category && category !== '全部') {
      const key = item.isSkin
        ? String(item.furnitureType || item.category || '其他')
        : String(item.category || '其他')
      if (key !== category) return false
    }

    if (quickFilter === 'owned' && Number(item.owned || 0) <= 0) return false
    if (quickFilter === 'goldOnly' && isDiamondDecorItem(item)) return false

    if (tokens.length > 0) {
      const haystack = [
        item.name,
        item.category,
        item.furnitureType,
        item.skinTheme,
        item.cfgId != null ? String(item.cfgId) : '',
        item.furnitureCfgId != null ? String(item.furnitureCfgId) : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      for (const token of tokens) {
        if (!haystack.includes(token)) return false
      }
    }

    return true
  })
}

export function summarizeDecorDraftChanges(
  change: DecorDraftChangeLike | null | undefined,
): DecorDraftSummary {
  const added = Array.isArray(change?.added)
    ? change!.added!.length
    : (Array.isArray(change?.add) ? change!.add!.length : 0)
  const updated = Array.isArray(change?.updated)
    ? change!.updated!.length
    : (Array.isArray(change?.update) ? change!.update!.length : 0)
  const removed = Array.isArray(change?.removedInstanceIds)
    ? change!.removedInstanceIds!.length
    : (Array.isArray(change?.remove) ? change!.remove!.length : 0)
  return {
    added,
    updated,
    removed,
    total: added + updated + removed,
  }
}

export function computePendingRemainingQuota(
  pendingItem: Record<string, any> | null | undefined,
  activeItems: Array<Record<string, any>>,
): PendingQuotaInfo {
  if (!pendingItem || pendingItem.isSkin) {
    return { limit: 0, placed: 0, remaining: null }
  }
  const limit = Number(pendingItem.limit || 0)
  const targetCfgId = Number(pendingItem.furnitureCfgId || pendingItem.cfgId || 0)
  const targetBaseId = Number(pendingItem.baseId || 0)
  const placed = (activeItems || []).filter((it) => {
    if (!it) return false
    if (targetBaseId > 0 && Number(it.baseId || 0) === targetBaseId) return true
    return targetCfgId > 0 && Number(it.furnitureCfgId || 0) === targetCfgId
  }).length
  if (limit <= 0) {
    return { limit: 0, placed, remaining: null }
  }
  return {
    limit,
    placed,
    remaining: Math.max(0, limit - placed),
  }
}
