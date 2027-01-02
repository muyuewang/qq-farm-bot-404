import type { RanchBubbleIconKey, RanchManifestData, RanchManifestSpineEntry, RanchSpineBounds } from './types'

export const RANCH_ASSETS_BASE = '/ranch-assets'
export const RANCH_SPINES_BASE = `${RANCH_ASSETS_BASE}/spines`
export const RANCH_MANIFEST_URL = `${RANCH_ASSETS_BASE}/manifest.json`

export const RANCH_STATIC_SPRITES = {
  meadowBg: `${RANCH_ASSETS_BASE}/scene/meadow-bg.png`,
  tileUnlocked: `${RANCH_ASSETS_BASE}/scene/tile-unlocked.png`,
  tileLocked: `${RANCH_ASSETS_BASE}/scene/tile-locked.png`,
  coopGrass: `${RANCH_ASSETS_BASE}/buildings/coop-grass.png`,
  coopHouse: `${RANCH_ASSETS_BASE}/buildings/coop-house.png`,
  shedGrass: `${RANCH_ASSETS_BASE}/buildings/shed-grass.png`,
  shedHouse: `${RANCH_ASSETS_BASE}/buildings/shed-house.png`,
  fenceBack: `${RANCH_ASSETS_BASE}/buildings/fence-back.png`,
  fenceFront: `${RANCH_ASSETS_BASE}/buildings/fence-front.png`,
  mainHouse: `${RANCH_ASSETS_BASE}/buildings/main-house.png`,
  labBuilding: `${RANCH_ASSETS_BASE}/buildings/lab-building.png`,
  messageBoard: `${RANCH_ASSETS_BASE}/buildings/message-board.png`,
  dung: `${RANCH_ASSETS_BASE}/hazards/dung.png`,
  bubbleBg: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_bg.png`,
} as const

export const RANCH_BUBBLE_ICONS: Record<RanchBubbleIconKey, string> = {
  grass_exhausted: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_grass_exhausted.png`,
  grass_low: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_grass_low.png`,
  harvest: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_harvest.png`,
  steal: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_steal.png`,
  deliver: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_deliver.png`,
  delivering: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_delivering.png`,
  hungry: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_hungry.png`,
  clear: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_clear.png`,
  complete: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_complete.png`,
  collect: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_collect.png`,
  breed: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_breed.png`,
  order: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_order.png`,
  message: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_message.png`,
  clock: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_clock.png`,
  production: `${RANCH_ASSETS_BASE}/bubbles/icon_bubble_production.png`,
}

export const VALID_ANIMAL_SPINE_IDS: ReadonlySet<number> = new Set([
  60001, 60002, 60003, 60004, 60005, 60006, 60007, 60008, 60009, 60010,
  60011, 60012, 60013, 60014, 60015, 60016, 60017, 60018, 60019, 60020,
  70001, 70002, 70003, 70004, 70005, 70006, 70007, 70008, 70009, 70010,
  70011, 70012, 70013, 70014, 70015, 70016,
])

export const COLORFUL_SKIN_ANIMAL_IDS: ReadonlySet<number> = new Set([
  60001, 60002, 60003, 60004, 70001, 70002, 70003, 70004,
])

export const RANCH_FALLBACK_ANIMAL_ROLE = 'ranch_sheep'
export const RANCH_MOSQUITO_ROLE = 'ranch_mosquito'
export const RANCH_GRASS_MACHINE_ROLE = 'chushi_grassmachine'

export const SHINE_VARIANT_ANIMAL_IDS: ReadonlySet<number> = new Set([
  60002, 60003, 60004, 60005,
])

export const SHINE_VARIANT_SUFFIXES: ReadonlySet<string> = new Set([
  'yellow',
  'purple',
  'blue',
  'white',
  'black',
])

export const SHINE_COLOR_SUFFIX: Record<number, string> = {
  1: 'yellow',
  2: 'purple',
  3: 'blue',
  4: 'white',
  5: 'black',
}

export const SHINE_TIER_NAMES: Record<number, string> = {
  1: '微光',
  2: '流光',
  3: '耀光',
  4: '璀璨',
  5: '极曜',
}

export const VALID_SHINE_VARIANT_ROLES: ReadonlySet<string> = new Set(
  [...SHINE_VARIANT_ANIMAL_IDS].flatMap(id => [...SHINE_VARIANT_SUFFIXES].map(suffix => `${id}_${suffix}`)),
)

export const SHINE_COLOR_PALETTE: Record<number, {
  ring: string
  glow: string
  orb: string
  stroke: string
  badgeBg: string
  badgeText: string
  label: string
}> = {
  1: { ring: '#FFC929', glow: 'rgba(255, 242, 178, 0.62)', orb: '#FFF2B2', stroke: '#CC7A00', badgeBg: 'rgba(255, 201, 41, 0.18)', badgeText: '#9A5B00', label: '黄金' },
  2: { ring: '#B46BFF', glow: 'rgba(235, 214, 255, 0.62)', orb: '#EBD6FF', stroke: '#6600CC', badgeBg: 'rgba(180, 107, 255, 0.18)', badgeText: '#6600CC', label: '紫晶' },
  3: { ring: '#47C2FF', glow: 'rgba(204, 239, 255, 0.62)', orb: '#CCEFFF', stroke: '#0066CC', badgeBg: 'rgba(71, 194, 255, 0.18)', badgeText: '#0055AA', label: '蓝晶' },
  4: { ring: '#FF6BBE', glow: 'rgba(255, 214, 236, 0.62)', orb: '#FFD6EC', stroke: '#CC0070', badgeBg: 'rgba(255, 107, 190, 0.18)', badgeText: '#A8005C', label: '白晶' },
  5: { ring: '#8C8C8C', glow: 'rgba(230, 230, 230, 0.62)', orb: '#E6E6E6', stroke: '#4D4D4D', badgeBg: 'rgba(140, 140, 140, 0.22)', badgeText: '#333333', label: '黑晶' },
}

export const DEFAULT_ANIMAL_BOUNDS: RanchSpineBounds = {
  referenceAnim: 'idle_1',
  minX: -45,
  maxX: 45,
  minY: -16,
  maxY: 84,
  width: 90,
  height: 100,
  bodyCenterX: 0,
}

export const DEFAULT_MOSQUITO_BOUNDS: RanchSpineBounds = {
  referenceAnim: 'loop',
  minX: -35,
  maxX: 83,
  minY: 64,
  maxY: 177,
  width: 118,
  height: 113,
  bodyCenterX: 23.8,
}

export const DEFAULT_GRASS_MACHINE_BOUNDS: RanchSpineBounds = {
  referenceAnim: 'idle_01',
  minX: -134.5,
  maxX: 142.1,
  minY: -79.95,
  maxY: 179.35,
  width: 276.6,
  height: 259.3,
  bodyCenterX: 3.78,
}

export function isShineVariantRole(role: string): boolean {
  return VALID_SHINE_VARIANT_ROLES.has(role) || /_(yellow|purple|blue|white|black)$/.test(role)
}

export function resolveAnimalSpineRole(
  animalId: number | null | undefined,
  manifestRoles?: ReadonlySet<string> | null,
): string {
  const id = Number(animalId) || 0
  const candidate = String(id)
  if (id > 0 && (manifestRoles ? manifestRoles.has(candidate) : VALID_ANIMAL_SPINE_IDS.has(id))) {
    return candidate
  }
  return RANCH_FALLBACK_ANIMAL_ROLE
}

export function resolveSceneSpineRoleByAppearance(
  animalId: number | null | undefined,
  variantSuffix: string | null | undefined,
  manifestRoles?: ReadonlySet<string> | null,
): string {
  const id = Number(animalId) || 0
  const suffix = typeof variantSuffix === 'string' ? variantSuffix.trim() : ''
  if (id > 0 && suffix && SHINE_VARIANT_SUFFIXES.has(suffix)) {
    const candidate = `${id}_${suffix}`
    if (manifestRoles ? manifestRoles.has(candidate) : VALID_SHINE_VARIANT_ROLES.has(candidate)) {
      return candidate
    }
  }
  return resolveAnimalSpineRole(id, manifestRoles)
}

export function resolveAnimalStageSuffix(stage: number): number {
  const n = Math.floor(Number(stage) || 1)
  if (n <= 1) return 1
  if (n >= 4) return 4
  return n
}

export function resolveSafeRanchAnimation(
  availableAnimations: ReadonlySet<string>,
  preferred: string,
  stage = 1,
): string {
  if (availableAnimations.has(preferred))
    return preferred
  const suffix = resolveAnimalStageSuffix(stage)
  const fallbacks = [
    `idle_${suffix}`,
    'idle_4',
    'idle_1',
    'loop',
    'idle_01',
  ]
  for (const name of fallbacks) {
    if (availableAnimations.has(name))
      return name
  }
  const first = availableAnimations.values().next().value
  return typeof first === 'string' ? first : ''
}

let manifestPromise: Promise<RanchManifestData> | null = null
let cachedManifest: RanchManifestData | null = null
let cachedSpineByRole = new Map<string, RanchManifestSpineEntry>()

export function getCachedRanchManifest(): RanchManifestData | null {
  return cachedManifest
}

export function getManifestSpineEntry(role: string): RanchManifestSpineEntry | null {
  return cachedSpineByRole.get(role) || null
}

export function getManifestBounds(role: string): RanchSpineBounds {
  const entry = cachedSpineByRole.get(role)
  if (entry?.bounds)
    return entry.bounds
  if (role === RANCH_MOSQUITO_ROLE)
    return DEFAULT_MOSQUITO_BOUNDS
  if (role === RANCH_GRASS_MACHINE_ROLE)
    return DEFAULT_GRASS_MACHINE_BOUNDS
  return DEFAULT_ANIMAL_BOUNDS
}

export function getManifestAdultBounds(role: string): RanchSpineBounds {
  const entry = cachedSpineByRole.get(role)
  if (entry?.adultBounds)
    return entry.adultBounds
  return getManifestBounds(role)
}

export function resetRanchManifestCache(): void {
  manifestPromise = null
  cachedManifest = null
  cachedSpineByRole = new Map()
}

export async function loadRanchManifest(): Promise<RanchManifestData> {
  if (cachedManifest)
    return cachedManifest
  if (!manifestPromise) {
    manifestPromise = fetch(RANCH_MANIFEST_URL)
      .then((res) => {
        if (!res.ok)
          throw new Error(`Failed to fetch ranch manifest: HTTP ${res.status}`)
        return res.json() as Promise<RanchManifestData>
      })
      .then((data) => {
        cachedManifest = data
        const map = new Map<string, RanchManifestSpineEntry>()
        for (const item of data.spines || []) {
          map.set(item.role, item)
        }
        cachedSpineByRole = map
        return data
      })
      .catch((err) => {
        manifestPromise = null
        throw err
      })
  }
  return manifestPromise
}
