import type { RanchSceneFacility, RanchSceneLayout, RanchShineWalker } from '../../../utils/ranch.ts'
import type {
  RanchSceneMode,
  RanchSimAnimalState,
  RanchSimMosquitoState,
  RanchSimWalkerState,
  RanchWalkerStorage,
} from './types.ts'
import { resolveAnimalStageSuffix } from './ranch-assets.ts'
import { clampPointToWanderArea, getPenLayoutSpec, sampleWanderTarget } from './ranch-layout.ts'
import { tileToWorld } from './ranch-projection.ts'

export const WALKER_DIRS: ReadonlyArray<{ dx: number, dy: number }> = [
  { dx: 1, dy: 0 }, // 0: +col
  { dx: -1, dy: 0 }, // 1: -col (opposite of 0)
  { dx: 0, dy: 1 }, // 2: +row
  { dx: 0, dy: -1 }, // 3: -row (opposite of 2)
]

/** 确定性伪随机数生成器（Mulberry32），便于 Node 单测固定种子长时间模拟。 */
export function createSeededRng(seed = 20270102): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function stableHashInt(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * 判断闪耀动物是否可走到 (col, row) 格子：
 * 1. 0 <= col < gridWidth && 0 <= row < gridHeight
 * 2. 存在对应 cell 且 status === 1（已解锁）
 * 3. cell.occupiedBy 为 '0' 或空串
 * 4. 未被任何设施的 occupiedCellIds 或 [positionX, positionX+width) × [positionY, positionY+height) 矩形覆盖
 */
export function isWalkerCellWalkable(
  col: number,
  row: number,
  layout: RanchSceneLayout,
): boolean {
  if (!Number.isInteger(col) || !Number.isInteger(row))
    return false
  if (col < 0 || col >= layout.gridWidth || row < 0 || row >= layout.gridHeight)
    return false
  const cell = layout.cells.find(c => c.x === col && c.y === row)
  if (!cell || cell.status !== 1)
    return false
  if (cell.occupiedBy && cell.occupiedBy !== '0')
    return false
  for (const f of layout.facilities) {
    if (f.occupiedCellIds.includes(cell.id))
      return false
    const w = Math.max(0, f.width)
    const h = Math.max(0, f.height)
    if (w > 0 && h > 0 && col >= f.positionX && col < f.positionX + w && row >= f.positionY && row < f.positionY + h)
      return false
  }
  return true
}

/** 4 邻接格选向：优先排除 180° 立即掉头方向（`lastDir ^ 1`），仅死胡同才允许掉头。 */
export function pickWalkerNextDirection(
  col: number,
  row: number,
  lastDir: number,
  layout: RanchSceneLayout,
  rng: () => number,
): { dir: number, col: number, row: number } | null {
  const candidates: Array<{ dir: number, col: number, row: number }> = []
  for (let dir = 0; dir < WALKER_DIRS.length; dir++) {
    const d = WALKER_DIRS[dir]!
    const nc = col + d.dx
    const nr = row + d.dy
    if (isWalkerCellWalkable(nc, nr, layout)) {
      candidates.push({ dir, col: nc, row: nr })
    }
  }
  if (candidates.length === 0)
    return null
  const opposite = lastDir >= 0 ? (lastDir ^ 1) : -1
  const nonBacktrack = candidates.filter(c => c.dir !== opposite)
  const pool = nonBacktrack.length > 0 ? nonBacktrack : candidates
  const idx = Math.floor(rng() * pool.length) % pool.length
  return pool[idx] || null
}

function defaultBrowserStorage(): RanchWalkerStorage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  }
  catch {
    // ignore
  }
  return null
}

function computeAnimalAnimName(animal: RanchSimAnimalState): string {
  const suffix = resolveAnimalStageSuffix(animal.animal.stage)
  if (animal.animal.grassBlocked)
    return `hungry_${suffix}`
  if (animal.state === 'walk')
    return `walk_${suffix}`
  if (animal.state === 'idle_sp')
    return `idle_sp_${suffix}`
  return `idle_${suffix}`
}

export class RanchSceneSim {
  private rng: () => number
  private storage: RanchWalkerStorage | null
  private layout: RanchSceneLayout | null = null
  private scopeKey = 'default'
  private serverTimeBaseMs = 0
  private serverReceivedLocalMs = 0
  private animals = new Map<string, RanchSimAnimalState>()
  private mosquitoes = new Map<string, RanchSimMosquitoState>()
  private walkers = new Map<string, RanchSimWalkerState>()

  constructor(options?: { seed?: number, storage?: RanchWalkerStorage | null }) {
    this.rng = createSeededRng(options?.seed ?? 20270102)
    this.storage = options && 'storage' in options ? (options.storage ?? null) : defaultBrowserStorage()
  }

  nowMs(): number {
    if (this.serverTimeBaseMs > 0 && this.serverReceivedLocalMs > 0) {
      return this.serverTimeBaseMs + Math.max(0, Date.now() - this.serverReceivedLocalMs)
    }
    return Date.now()
  }

  getLayout(): RanchSceneLayout | null {
    return this.layout
  }

  getAnimals(): RanchSimAnimalState[] {
    return [...this.animals.values()]
  }

  getMosquitoes(): RanchSimMosquitoState[] {
    return [...this.mosquitoes.values()]
  }

  getWalkers(): RanchSimWalkerState[] {
    return [...this.walkers.values()]
  }

  reset(): void {
    this.layout = null
    this.animals.clear()
    this.mosquitoes.clear()
    this.walkers.clear()
  }

  /**
   * 增量协调快照：保留已有动物与闪耀散步动物的当前坐标与状态机，不闪烁不瞬移。
   */
  reconcile(
    layout: RanchSceneLayout | null,
    options?: { serverTimeMs?: number, mode?: RanchSceneMode, scopeKey?: string },
  ): void {
    if (options?.serverTimeMs && options.serverTimeMs > 0) {
      this.serverTimeBaseMs = options.serverTimeMs
      this.serverReceivedLocalMs = Date.now()
    }
    if (options?.scopeKey)
      this.scopeKey = options.scopeKey

    this.layout = layout
    if (!layout) {
      this.animals.clear()
      this.mosquitoes.clear()
      this.walkers.clear()
      return
    }

    const nextAnimalKeys = new Set<string>()
    const nextMosquitoKeys = new Set<string>()

    for (const facility of layout.facilities) {
      if (facility.kind !== 'coop' && facility.kind !== 'shed')
        continue
      const spec = getPenLayoutSpec(facility.kind, facility.width || 5)
      const existingNeighbors: Array<{ x: number, y: number }> = []

      for (const animal of facility.animals) {
        const key = `${facility.id}:${animal.id}`
        nextAnimalKeys.add(key)
        const existing = this.animals.get(key)
        if (existing) {
          existing.animal = animal
          const clamped = clampPointToWanderArea(existing.localX, existing.localY, spec)
          existing.localX = clamped.x
          existing.localY = clamped.y
          existing.animName = computeAnimalAnimName(existing)
          existingNeighbors.push({ x: existing.localX, y: existing.localY })
        }
        else {
          const spawn = sampleWanderTarget(spec, existingNeighbors, this.rng, 45)
          existingNeighbors.push(spawn)
          const item: RanchSimAnimalState = {
            key,
            facilityId: facility.id,
            animal,
            localX: spawn.x,
            localY: spawn.y,
            targetX: spawn.x,
            targetY: spawn.y,
            state: 'idle',
            stateTimer: 1.2 + this.rng() * 2.4,
            flipX: this.rng() < 0.5,
            speed: 38 + this.rng() * 18,
            animName: `idle_${resolveAnimalStageSuffix(animal.stage)}`,
          }
          item.animName = computeAnimalAnimName(item)
          this.animals.set(key, item)
        }
      }

      const mosquitoHazards = facility.hazards.filter(h => h.type === 1)
      mosquitoHazards.forEach((hazard, idx) => {
        const mKey = `${facility.id}:${hazard.id || idx}`
        nextMosquitoKeys.add(mKey)
        if (!this.mosquitoes.has(mKey)) {
          const phase = (stableHashInt(mKey) % 628) / 100
          const orbitScale = 0.65 + ((stableHashInt(`${mKey}:s`) % 40) / 100)
          const speed = (idx % 2 === 0 ? 1 : -1) * (0.65 + ((stableHashInt(`${mKey}:v`) % 35) / 100))
          const lx = spec.mosquitoOrbit.cx + Math.cos(phase) * spec.mosquitoOrbit.rx * orbitScale
          const ly = spec.mosquitoOrbit.cy + Math.sin(phase) * spec.mosquitoOrbit.ry * orbitScale
          this.mosquitoes.set(mKey, {
            id: mKey,
            facilityId: facility.id,
            phase,
            speed,
            orbitScale,
            localX: lx,
            localY: ly,
            flipX: speed < 0,
          })
        }
      })
    }

    for (const key of [...this.animals.keys()]) {
      if (!nextAnimalKeys.has(key))
        this.animals.delete(key)
    }
    for (const key of [...this.mosquitoes.keys()]) {
      if (!nextMosquitoKeys.has(key))
        this.mosquitoes.delete(key)
    }

    // 闪耀散步动物：自家与好友只要下发了 shineWalkers 数组就启用（好友由 ranch_decor 快照解析为只读）
    if (!Array.isArray(layout.shineWalkers)) {
      this.walkers.clear()
      return
    }

    const walkableCells = this.collectWalkableCells(layout)
    const nextWalkerKeys = new Set<string>()
    const usedCells = new Set<string>()
    for (const walker of layout.shineWalkers) {
      const key = walker.key || `slot:${walker.slot}`
      nextWalkerKeys.add(key)
      const existing = this.walkers.get(key)
      if (existing && isWalkerCellWalkable(existing.col, existing.row, layout)) {
        usedCells.add(`${existing.col},${existing.row}`)
      }
    }
    for (const walker of layout.shineWalkers) {
      const key = walker.key || `slot:${walker.slot}`
      const existing = this.walkers.get(key)
      if (existing) {
        existing.walker = walker
        if (!isWalkerCellWalkable(existing.col, existing.row, layout) && walkableCells.length > 0) {
          const fallback = this.pickFallbackWalkerCell(walker, walkableCells, usedCells)
          usedCells.add(`${fallback.col},${fallback.row}`)
          this.placeWalkerAtCell(existing, fallback.col, fallback.row)
        }
      }
      else {
        const initCell = this.resolveInitialWalkerCell(key, walker, layout, walkableCells, usedCells)
        usedCells.add(`${initCell.col},${initCell.row}`)
        const world = tileToWorld(initCell.col + 0.5, initCell.row + 0.5)
        this.walkers.set(key, {
          key,
          walker,
          col: initCell.col,
          row: initCell.row,
          fromCol: initCell.col,
          fromRow: initCell.row,
          toCol: initCell.col,
          toRow: initCell.row,
          moveProgress: 0,
          moveDuration: 2.2,
          waitTimer: 1.5 + this.rng() * 2.0,
          state: 'idle',
          lastDir: -1,
          worldX: world.x,
          worldY: world.y,
          flipX: false,
        })
      }
    }
    for (const key of [...this.walkers.keys()]) {
      if (!nextWalkerKeys.has(key))
        this.walkers.delete(key)
    }
  }

  private collectWalkableCells(layout: RanchSceneLayout): Array<{ col: number, row: number }> {
    const result: Array<{ col: number, row: number }> = []
    for (const cell of layout.cells) {
      if (isWalkerCellWalkable(cell.x, cell.y, layout)) {
        result.push({ col: cell.x, row: cell.y })
      }
    }
    return result
  }

  private walkerStorageKey(walkerKey: string): string {
    return `ranch-walker-pos:${this.scopeKey}:${walkerKey}`
  }

  private pickFallbackWalkerCell(
    walker: RanchShineWalker,
    walkableCells: ReadonlyArray<{ col: number, row: number }>,
    usedCells?: ReadonlySet<string>,
  ): { col: number, row: number } {
    if (walkableCells.length === 0)
      return { col: 0, row: 0 }
    const len = walkableCells.length
    const baseIdx = stableHashInt(`${this.scopeKey}:${walker.key || walker.slot}:${walker.itemId}`) % len
    if (usedCells && usedCells.size > 0) {
      for (let offset = 0; offset < len; offset++) {
        const candidate = walkableCells[(baseIdx + offset) % len]!
        if (!usedCells.has(`${candidate.col},${candidate.row}`))
          return candidate
      }
    }
    return walkableCells[baseIdx]!
  }

  private resolveInitialWalkerCell(
    walkerKey: string,
    walker: RanchShineWalker,
    layout: RanchSceneLayout,
    walkableCells: ReadonlyArray<{ col: number, row: number }>,
    usedCells?: ReadonlySet<string>,
  ): { col: number, row: number } {
    if (this.storage) {
      try {
        const saved = this.storage.getItem(this.walkerStorageKey(walkerKey))
        if (saved) {
          const parsed = JSON.parse(saved)
          const col = Number(parsed?.col)
          const row = Number(parsed?.row)
          if (isWalkerCellWalkable(col, row, layout) && (!usedCells || !usedCells.has(`${col},${row}`)))
            return { col, row }
        }
      }
      catch {
        // ignore storage errors
      }
    }
    return this.pickFallbackWalkerCell(walker, walkableCells, usedCells)
  }

  private persistWalkerCell(walkerKey: string, col: number, row: number): void {
    if (!this.storage)
      return
    try {
      this.storage.setItem(this.walkerStorageKey(walkerKey), JSON.stringify({ col, row }))
    }
    catch {
      // ignore storage errors
    }
  }

  private placeWalkerAtCell(w: RanchSimWalkerState, col: number, row: number): void {
    w.col = col
    w.row = row
    w.fromCol = col
    w.fromRow = row
    w.toCol = col
    w.toRow = row
    w.moveProgress = 0
    w.state = 'idle'
    w.waitTimer = 2.0
    const world = tileToWorld(col + 0.5, row + 0.5)
    w.worldX = world.x
    w.worldY = world.y
  }

  /** 推进一帧本地模拟（dtSec 自动夹紧在 [0, 0.1] 秒，防止切标签页回来瞬移）。 */
  step(rawDtSec: number): void {
    const dt = Number.isFinite(rawDtSec) ? Math.min(Math.max(rawDtSec, 0), 0.1) : 0
    if (dt <= 0 || !this.layout)
      return

    const facilityMap = new Map<string, RanchSceneFacility>()
    for (const f of this.layout.facilities) {
      facilityMap.set(f.id, f)
    }

    // 1. 栏舍动物游走
    const byPen = new Map<string, RanchSimAnimalState[]>()
    for (const a of this.animals.values()) {
      const list = byPen.get(a.facilityId) || []
      list.push(a)
      byPen.set(a.facilityId, list)
    }

    for (const [fid, list] of byPen.entries()) {
      const facility = facilityMap.get(fid)
      if (!facility || (facility.kind !== 'coop' && facility.kind !== 'shed'))
        continue
      const spec = getPenLayoutSpec(facility.kind, facility.width || 5)

      for (const a of list) {
        if (a.state === 'walk') {
          const dx = a.targetX - a.localX
          const dy = a.targetY - a.localY
          const dist = Math.hypot(dx, dy)
          const stepDist = a.speed * dt
          if (dist <= stepDist || dist < 1) {
            const clamped = clampPointToWanderArea(a.targetX, a.targetY, spec)
            a.localX = clamped.x
            a.localY = clamped.y
            a.state = this.rng() < 0.22 ? 'idle_sp' : 'idle'
            a.stateTimer = 2.0 + this.rng() * 2.5
          }
          else {
            const nextX = a.localX + (dx / dist) * stepDist
            const nextY = a.localY + (dy / dist) * stepDist
            const clamped = clampPointToWanderArea(nextX, nextY, spec)
            const actualDx = clamped.x - a.localX
            if (Math.abs(actualDx) > 0.05) {
              // 骨架默认脸朝右：dx > 0 -> flipX = false，dx < 0 -> flipX = true
              a.flipX = actualDx < 0
            }
            a.localX = clamped.x
            a.localY = clamped.y
          }
        }
        else {
          a.stateTimer -= dt
          if (a.stateTimer <= 0) {
            const neighbors = list.filter(other => other.key !== a.key).map(other => ({ x: other.localX, y: other.localY }))
            const target = sampleWanderTarget(spec, neighbors, this.rng, 45)
            a.targetX = target.x
            a.targetY = target.y
            const dx = target.x - a.localX
            if (Math.abs(dx) > 0.5)
              a.flipX = dx < 0
            a.state = 'walk'
            a.stateTimer = 0
          }
        }
        a.animName = computeAnimalAnimName(a)
      }
    }

    // 2. 蚊子轨道绕飞
    for (const m of this.mosquitoes.values()) {
      const facility = facilityMap.get(m.facilityId)
      if (!facility || (facility.kind !== 'coop' && facility.kind !== 'shed'))
        continue
      const spec = getPenLayoutSpec(facility.kind, facility.width || 5)
      const prevX = m.localX
      m.phase += m.speed * dt
      m.localX = spec.mosquitoOrbit.cx + Math.cos(m.phase) * spec.mosquitoOrbit.rx * m.orbitScale
      m.localY = spec.mosquitoOrbit.cy + Math.sin(m.phase) * spec.mosquitoOrbit.ry * m.orbitScale
      const dx = m.localX - prevX
      if (Math.abs(dx) > 0.02)
        m.flipX = dx < 0
    }

    // 3. 自家闪耀 walker 4 邻接格步进游走
    for (const w of this.walkers.values()) {
      if (w.state === 'walk') {
        w.moveProgress += dt / Math.max(0.5, w.moveDuration)
        const fromWorld = tileToWorld(w.fromCol + 0.5, w.fromRow + 0.5)
        const toWorld = tileToWorld(w.toCol + 0.5, w.toRow + 0.5)
        if (w.moveProgress >= 1) {
          w.col = w.toCol
          w.row = w.toRow
          w.fromCol = w.col
          w.fromRow = w.row
          w.moveProgress = 0
          w.state = 'idle'
          w.waitTimer = 2.0 + this.rng() * 2.0
          w.worldX = toWorld.x
          w.worldY = toWorld.y
          this.persistWalkerCell(w.key, w.col, w.row)
        }
        else {
          const t = w.moveProgress
          w.worldX = fromWorld.x + (toWorld.x - fromWorld.x) * t
          w.worldY = fromWorld.y + (toWorld.y - fromWorld.y) * t
        }
      }
      else {
        w.waitTimer -= dt
        if (w.waitTimer <= 0) {
          const next = pickWalkerNextDirection(w.col, w.row, w.lastDir, this.layout, this.rng)
          if (next) {
            const fromWorld = tileToWorld(w.col + 0.5, w.row + 0.5)
            const toWorld = tileToWorld(next.col + 0.5, next.row + 0.5)
            const dx = toWorld.x - fromWorld.x
            if (Math.abs(dx) > 0.1)
              w.flipX = dx < 0
            w.fromCol = w.col
            w.fromRow = w.row
            w.toCol = next.col
            w.toRow = next.row
            w.lastDir = next.dir
            w.moveProgress = 0
            w.moveDuration = 1.8 + this.rng() * 1.4
            w.state = 'walk'
          }
          else {
            w.waitTimer = 2.5
          }
        }
      }
    }
  }
}
