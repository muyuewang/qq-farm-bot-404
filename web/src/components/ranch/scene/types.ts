import type {
  RanchAction,
  RanchSceneAnimal,
  RanchSceneFacility,
  RanchSceneLayout,
  RanchShineWalker,
} from '../../../utils/ranch'

export type RanchSceneMode = 'self' | 'friend'

export type RanchBubbleIconKey =
  | 'grass_exhausted'
  | 'grass_low'
  | 'harvest'
  | 'steal'
  | 'deliver'
  | 'delivering'
  | 'hungry'
  | 'clear'
  | 'complete'
  | 'collect'
  | 'breed'
  | 'order'
  | 'message'
  | 'clock'
  | 'production'

export interface RanchSceneFriendSummary {
  strokeRemaining: number | null
  mosquitoRemaining: number | null
  cleanableHazards: number
  canSteal: boolean
  canMidwife?: boolean
  mosquitoRoomByRanch?: Record<string, number>
}

export type RanchSceneCommand =
  | { kind: 'self-animal', ranchId: string, animalId: number, action: RanchAction, input: Record<string, any>, label: string, danger: boolean }
  | { kind: 'claim-decor', slot: number, name?: string }
  | { kind: 'friend-stroke', ranchId: string, animalId: number, animalName: string }
  | { kind: 'friend-steal' }
  | { kind: 'friend-clean' }
  | { kind: 'friend-produce' }
  | { kind: 'friend-mosquito', ranchId: string, ranchName: string }

export interface RanchBubbleSpec {
  icon: RanchBubbleIconKey
  hideBg?: boolean
  labelText?: string
  command?: RanchSceneCommand
}

export interface RanchCameraState {
  scale: number
  offsetX: number
  offsetY: number
}

export interface RanchSpineBounds {
  referenceAnim: string
  minX: number
  maxX: number
  minY: number
  maxY: number
  width: number
  height: number
  bodyCenterX: number
}

export interface RanchManifestSpineEntry {
  role: string
  skins: string[]
  animations: string[]
  bounds: RanchSpineBounds
  adultBounds?: RanchSpineBounds
  isShineVariant?: boolean
}

export interface RanchManifestData {
  version: number
  runtime: string
  tileSize: { width: number, height: number }
  spineCount: number
  spines: RanchManifestSpineEntry[]
  spriteCount: number
  sprites: Array<{ path: string, width?: number, height?: number }>
}

export interface RanchSimAnimalState {
  key: string
  facilityId: string
  animal: RanchSceneAnimal
  localX: number
  localY: number
  targetX: number
  targetY: number
  state: 'idle' | 'walk' | 'idle_sp'
  stateTimer: number
  flipX: boolean
  speed: number
  animName: string
}

export interface RanchSimMosquitoState {
  id: string
  facilityId: string
  phase: number
  speed: number
  orbitScale: number
  localX: number
  localY: number
  flipX: boolean
}

export interface RanchSimWalkerState {
  key: string
  walker: RanchShineWalker
  col: number
  row: number
  fromCol: number
  fromRow: number
  toCol: number
  toRow: number
  moveProgress: number
  moveDuration: number
  waitTimer: number
  state: 'idle' | 'walk'
  lastDir: number
  worldX: number
  worldY: number
  flipX: boolean
}

export interface RanchWalkerStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export interface RanchHitTarget {
  kind: 'decor-gift' | 'walker' | 'animal' | 'facility'
  facilityId?: string
  animalKey?: string
  animalId?: number
  walkerSlot?: number
  walkerKey?: string
}

export interface RanchBubbleHitBox {
  cx: number
  cy: number
  r: number
  rx?: number
  ry?: number
  kind: 'facility' | 'animal'
  facilityId: string
  animalKey?: string
  command?: RanchSceneCommand
}

export interface RanchSceneSnapshotRef {
  layout: RanchSceneLayout | null
  facilities: RanchSceneFacility[]
}
