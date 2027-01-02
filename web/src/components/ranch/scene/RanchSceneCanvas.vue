<script setup lang="ts">
import type { SpineActorInstance } from '../../../scene-core/spine38'
import type { RanchSceneAnimal, RanchSceneFacility, RanchSceneLayout, RanchShineWalker } from '../../../utils/ranch'
import type {
  RanchBubbleHitBox,
  RanchBubbleSpec,
  RanchCameraState,
  RanchSceneCommand,
  RanchSceneFriendSummary,
  RanchSceneMode,
  RanchSimAnimalState,
  RanchSimMosquitoState,
  RanchSimWalkerState,
} from './types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  createSpineActorInstance,
  createSpineCanvasRenderer,
  drawSpineActor,
  loadSpineAsset,
  setSpineActorAnimation,
  stepSpineActor,
} from '../../../scene-core/spine38'
import { formatQuantity, formatSeconds, hazardSummaryText } from '../../../utils/ranch'
import {
  getCachedRanchManifest,
  getManifestAdultBounds,
  getManifestBounds,
  isShineVariantRole,
  loadRanchManifest,
  RANCH_BUBBLE_ICONS,
  RANCH_FALLBACK_ANIMAL_ROLE,
  RANCH_GRASS_MACHINE_ROLE,
  RANCH_MOSQUITO_ROLE,
  RANCH_SPINES_BASE,
  RANCH_STATIC_SPRITES,
  resetRanchManifestCache,
  resolveSafeRanchAnimation,
  resolveSceneSpineRoleByAppearance,
  SHINE_COLOR_PALETTE,
  SHINE_TIER_NAMES,
} from './ranch-assets'
import { resolveAnimalBubble, resolveFacilityBubble } from './ranch-bubbles'
import {
  BUBBLE_DRAW_METRICS,
  BUILDING_SPRITE_OFFSETS,
  computeDungLocalPos,
  facilityFootprintDiamond,
  getPenLayoutSpec,
  hitTestScene,
  pickBubbleHit,
  sortPenFacilities,
} from './ranch-layout'
import {
  computeAnimalBubbleHeadY,
  computeAnimalScale,
  computeFacilityDepth,
  computeGroundAnchorY,
  computeInitialCamera,
  facilityOriginWorld,
  screenToWorld,
  shouldWheelZoom,
  tileToWorld,
  WALKER_BODY_SCALE,
} from './ranch-projection'
import {
  buildClaimDecorCommand,
  buildFriendCleanCommand,
  buildFriendMosquitoCommand,
  buildFriendProduceCommand,
  buildFriendStealCommand,
  buildFriendStrokeCommand,
  buildSelfAnimalCommand,
  canPutFriendMosquito,
  canStrokeFriendAnimal,
} from './ranch-scene-commands'
import { RanchSceneSim } from './ranch-sim'

const props = withDefaults(defineProps<{
  scene: RanchSceneLayout | null
  mode?: RanchSceneMode
  loading?: boolean
  acting?: boolean
  serverTime?: number
  scopeKey?: string
  selectedFacilityId?: string | null
  friendSummary?: RanchSceneFriendSummary | null
  friendName?: string
  compact?: boolean
}>(), {
  mode: 'self',
  loading: false,
  acting: false,
  serverTime: 0,
  scopeKey: 'self',
  selectedFacilityId: null,
  friendSummary: null,
  friendName: '',
  compact: false,
})

const emit = defineEmits<{
  (e: 'command', payload: RanchSceneCommand): void
  (e: 'refresh'): void
  (e: 'focusFacility', facilityId: string | null): void
}>()

const MOSQUITO_DRAW_SCALE = 0.28

// ---- 模块级静态图片共享缓存（不随单次重绘重复请求） ----
const imageCache = new Map<string, HTMLImageElement | 'loading' | 'error'>()

function requestImage(src: string, onChange?: () => void): HTMLImageElement | null {
  if (!src)
    return null
  const existing = imageCache.get(src)
  if (existing && existing !== 'loading' && existing !== 'error')
    return existing
  if (existing === 'loading' || existing === 'error')
    return null
  imageCache.set(src, 'loading')
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    imageCache.set(src, img)
    onChange?.()
  }
  img.onerror = () => {
    imageCache.set(src, 'error')
    onChange?.()
  }
  img.src = src
  return null
}

function clearFailedImages() {
  for (const [key, val] of [...imageCache.entries()]) {
    if (val === 'error')
      imageCache.delete(key)
  }
}

// ---- Canvas 与状态 ----
const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const canvasError = ref('')
const assetsLoading = ref(true)
const assetFailures = ref(0)
const nowTickMs = ref(Date.now())

const focusedFacilityId = ref<string | null>(props.selectedFacilityId)
const selectedAnimalKey = ref<string | null>(null)
const selectedWalkerKey = ref<string | null>(null)

const sim = new RanchSceneSim()
let camera: RanchCameraState = { scale: 0.45, offsetX: 400, offsetY: 280 }
let cameraInitialized = false
let viewportW = 800
let viewportH = 560

let ctx: CanvasRenderingContext2D | null = null
let spineRenderer: any = null
let rafId = 0
let lastFrameTs = 0
let isVisible = true
let isPageHidden = false
let generation = 0
let tickAccum = 0

const spineActorPool = new Map<string, SpineActorInstance>()
const poolRoleByKey = new Map<string, string>()
const desiredRoleByPoolKey = new Map<string, string>()
const spineLoadingKeys = new Set<string>()
const spineFailedKeys = new Set<string>()
let manifestRoleSet: Set<string> | null = null
let lastBubbleHitBoxes: RanchBubbleHitBox[] = []

// ---- 指针手势（拖拽平移 + 双指缩放） ----
const activePointers = new Map<number, { x: number, y: number }>()
let dragPointerId: number | null = null
let dragStartX = 0
let dragStartY = 0
let dragLastX = 0
let dragLastY = 0
let dragMoved = false
let pinchStartDist = 0
let pinchStartScale = 1
let pinchMidX = 0
let pinchMidY = 0

// ---- 计算属性：HUD 与右侧交互面板 ----
const penFacilities = computed(() =>
  sortPenFacilities((props.scene?.facilities || []).filter(f => f.kind === 'coop' || f.kind === 'shed')),
)
const coopCount = computed(() => penFacilities.value.filter(f => f.kind === 'coop').length)
const shedCount = computed(() => penFacilities.value.filter(f => f.kind === 'shed').length)
const totalAnimals = computed(() => penFacilities.value.reduce((sum, f) => sum + f.animals.length, 0))

const selfHarvestableCount = computed(() =>
  penFacilities.value.reduce((sum, f) =>
    sum + f.animals.filter(a => a.canHarvest || a.actions.some(act => act.action === 'harvest' && act.enabled)).length, 0),
)
const selfProducibleCount = computed(() =>
  penFacilities.value.reduce((sum, f) =>
    sum + f.animals.filter(a => a.canProduce || a.actions.some(act => act.action === 'produce' && act.enabled)).length, 0),
)
const selfHazardCount = computed(() =>
  penFacilities.value.reduce((sum, f) => sum + f.hazards.length, 0),
)
const friendStealableCount = computed(() => {
  if (!props.scene)
    return null
  return penFacilities.value.reduce((sum, f) => sum + f.shelves.filter(s => s.canSteal).length, 0)
})

const focusedFacility = computed<RanchSceneFacility | null>(() => {
  if (!focusedFacilityId.value || !props.scene)
    return null
  return props.scene.facilities.find(f => f.id === focusedFacilityId.value) || null
})

const selectedAnimal = computed<RanchSceneAnimal | null>(() => {
  if (!selectedAnimalKey.value || !props.scene)
    return null
  const [fid, aidStr] = selectedAnimalKey.value.split(':')
  const aid = Number(aidStr)
  const facility = props.scene.facilities.find(f => f.id === fid)
  return facility?.animals.find(a => a.id === aid) || null
})

const selectedWalker = computed<RanchShineWalker | null>(() => {
  if (!selectedWalkerKey.value || !props.scene?.shineWalkers)
    return null
  return props.scene.shineWalkers.find(w =>
    w.key === selectedWalkerKey.value || `slot:${w.slot}` === selectedWalkerKey.value,
  ) || null
})

const firstDisabledActionReason = computed(() => {
  if (!selectedAnimal.value)
    return ''
  const disabled = selectedAnimal.value.actions.find(a => !a.enabled && a.reason)
  return disabled?.reason || ''
})

function resetCamera() {
  camera = computeInitialCamera(
    props.scene?.facilities || [],
    viewportW,
    viewportH,
    props.scene?.gridWidth || 25,
    props.scene?.gridHeight || 25,
  )
  cameraInitialized = true
}

function zoomBy(factor: number, centerX = viewportW / 2, centerY = viewportH / 2) {
  const nextScale = Math.min(2.2, Math.max(0.14, camera.scale * factor))
  const worldBefore = screenToWorld(centerX, centerY, camera)
  camera = {
    scale: nextScale,
    offsetX: centerX - worldBefore.x * nextScale,
    offsetY: centerY - worldBefore.y * nextScale,
  }
}

function focusFacility(facilityId: string | null) {
  focusedFacilityId.value = facilityId
  selectedAnimalKey.value = null
  selectedWalkerKey.value = null
  if (facilityId && props.scene) {
    const target = props.scene.facilities.find(f => f.id === facilityId)
    if (target) {
      const origin = facilityOriginWorld(target)
      const targetScale = Math.max(camera.scale, Math.min(0.85, Math.min(viewportW, viewportH) / 720))
      camera = {
        scale: targetScale,
        offsetX: viewportW / 2 - origin.x * targetScale,
        offsetY: viewportH / 2 - (origin.y - 40) * targetScale,
      }
    }
  }
}

function clearFocus() {
  focusedFacilityId.value = null
  selectedAnimalKey.value = null
  selectedWalkerKey.value = null
}

function selectPenAnimal(facilityId: string, animal: RanchSceneAnimal) {
  focusedFacilityId.value = facilityId
  selectedAnimalKey.value = `${facilityId}:${animal.id}`
  selectedWalkerKey.value = null
}

function onSelfAnimalAction(animal: RanchSceneAnimal, entry: RanchSceneAnimal['actions'][number]) {
  if (props.acting)
    return
  const cmd = buildSelfAnimalCommand(animal, entry)
  if (cmd)
    emit('command', cmd)
}

function onFriendStroke(facility: RanchSceneFacility, animal: RanchSceneAnimal) {
  if (props.acting)
    return
  const ranchId = facility.ranchInstId || facility.id
  const cmd = buildFriendStrokeCommand(ranchId, animal, props.friendSummary)
  if (cmd)
    emit('command', cmd)
}

function onFriendMosquito(facility: RanchSceneFacility) {
  if (props.acting)
    return
  const ranchId = facility.ranchInstId || facility.id
  const cmd = buildFriendMosquitoCommand(ranchId, facility.name, props.friendSummary)
  if (cmd)
    emit('command', cmd)
}

function onFriendSteal() {
  if (props.acting)
    return
  const cmd = buildFriendStealCommand(props.friendSummary)
  if (cmd)
    emit('command', cmd)
}

function onFriendClean() {
  if (props.acting)
    return
  const cmd = buildFriendCleanCommand(props.friendSummary)
  if (cmd)
    emit('command', cmd)
}

function onFriendProduce() {
  if (props.acting)
    return
  const cmd = buildFriendProduceCommand(props.friendSummary)
  if (cmd)
    emit('command', cmd)
}

function onClaimDecor(walker: RanchShineWalker) {
  if (props.acting || props.mode !== 'self' || walker.canClaimReward === false)
    return
  const cmd = buildClaimDecorCommand(walker)
  if (cmd)
    emit('command', cmd)
}

function scrollToFacilityCard(facilityId: string) {
  emit('focusFacility', facilityId)
}

// ---- 素材加载与重试 ----
function updateLoadingStatus() {
  const bg = imageCache.get(RANCH_STATIC_SPRITES.meadowBg)
  const coopGrass = imageCache.get(RANCH_STATIC_SPRITES.coopGrass)
  const bgPending = bg === 'loading' || bg === undefined
  const grassPending = coopGrass === 'loading'
  assetsLoading.value = bgPending || grassPending
  let fails = 0
  for (const val of imageCache.values()) {
    if (val === 'error')
      fails++
  }
  assetFailures.value = fails + spineFailedKeys.size
}

function preloadCoreSprites() {
  const core = [
    RANCH_STATIC_SPRITES.meadowBg,
    RANCH_STATIC_SPRITES.coopGrass,
    RANCH_STATIC_SPRITES.coopHouse,
    RANCH_STATIC_SPRITES.shedGrass,
    RANCH_STATIC_SPRITES.shedHouse,
    RANCH_STATIC_SPRITES.fenceBack,
    RANCH_STATIC_SPRITES.fenceFront,
    RANCH_STATIC_SPRITES.mainHouse,
    RANCH_STATIC_SPRITES.labBuilding,
    RANCH_STATIC_SPRITES.messageBoard,
    RANCH_STATIC_SPRITES.dung,
    RANCH_STATIC_SPRITES.bubbleBg,
    RANCH_STATIC_SPRITES.tileLocked,
  ]
  for (const src of core) {
    requestImage(src, updateLoadingStatus)
  }
  updateLoadingStatus()
}

async function ensureManifest() {
  const cached = getCachedRanchManifest()
  if (cached) {
    manifestRoleSet = new Set(cached.spines.map(s => s.role))
    return
  }
  try {
    const manifest = await loadRanchManifest()
    manifestRoleSet = new Set(manifest.spines.map(s => s.role))
  }
  catch {
    // manifest 失败不阻塞内置白名单静态渲染
  }
}

function retryLocalAssets() {
  clearFailedImages()
  spineFailedKeys.clear()
  resetRanchManifestCache()
  canvasError.value = ''
  preloadCoreSprites()
  void ensureManifest()
  if (!ctx)
    void initCanvasContext()
  updateLoadingStatus()
}

function ensureSpineActor(poolKey: string, role: string, initialAnim: string) {
  desiredRoleByPoolKey.set(poolKey, role)
  const existing = spineActorPool.get(poolKey)
  if (existing) {
    if (poolRoleByKey.get(poolKey) === role)
      return
    spineActorPool.delete(poolKey)
    poolRoleByKey.delete(poolKey)
  }
  const loadToken = `${poolKey}::${role}`
  if (spineLoadingKeys.has(loadToken) || spineFailedKeys.has(loadToken))
    return
  const myGen = generation
  spineLoadingKeys.add(loadToken)
  void (async () => {
    try {
      let asset
      try {
        asset = await loadSpineAsset(role, RANCH_SPINES_BASE)
      }
      catch {
        if (role !== RANCH_FALLBACK_ANIMAL_ROLE && role !== RANCH_MOSQUITO_ROLE && role !== RANCH_GRASS_MACHINE_ROLE) {
          asset = await loadSpineAsset(RANCH_FALLBACK_ANIMAL_ROLE, RANCH_SPINES_BASE)
        }
        else {
          throw new Error(`Spine load failed: ${role}`)
        }
      }
      if (myGen !== generation || desiredRoleByPoolKey.get(poolKey) !== role)
        return
      const anim = resolveSafeRanchAnimation(new Set(asset.animationNames), initialAnim, isShineVariantRole(role) ? 4 : 1)
      const actor = await createSpineActorInstance(asset, 'default', anim, true)
      if (myGen !== generation || desiredRoleByPoolKey.get(poolKey) !== role)
        return
      spineActorPool.set(poolKey, actor)
      poolRoleByKey.set(poolKey, role)
    }
    catch {
      if (myGen === generation && desiredRoleByPoolKey.get(poolKey) === role) {
        spineFailedKeys.add(loadToken)
        updateLoadingStatus()
      }
    }
    finally {
      spineLoadingKeys.delete(loadToken)
    }
  })()
}

// ---- Canvas 绘制辅助 ----
function drawSpriteCentered(
  c: CanvasRenderingContext2D,
  src: string,
  cx: number,
  cy: number,
  w: number,
  h: number,
): boolean {
  const img = requestImage(src, updateLoadingStatus)
  if (!img)
    return false
  c.drawImage(img, cx - w / 2, cy - h / 2, w, h)
  return true
}

function drawFallbackBuilding(c: CanvasRenderingContext2D, facility: RanchSceneFacility, ox: number, oy: number) {
  const pts = facilityFootprintDiamond(facility)
  c.save()
  c.beginPath()
  c.moveTo(pts[0]!.x, pts[0]!.y)
  for (let i = 1; i < pts.length; i++)
    c.lineTo(pts[i]!.x, pts[i]!.y)
  c.closePath()
  c.fillStyle = 'rgba(229, 237, 218, 0.85)'
  c.strokeStyle = 'rgba(90, 128, 72, 0.7)'
  c.lineWidth = 3
  c.fill()
  c.stroke()
  c.fillStyle = '#2d4723'
  c.font = 'bold 26px sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillText(facility.name, ox, oy)
  c.restore()
}

function drawBubble(
  c: CanvasRenderingContext2D,
  bubble: RanchBubbleSpec,
  wx: number,
  wy: number,
  timeSec: number,
  hitMeta?: { kind: 'facility' | 'animal', facilityId: string, animalKey?: string },
) {
  const bob = Math.sin(timeSec * 3.2) * 5
  const y = wy + bob
  const iconSrc = RANCH_BUBBLE_ICONS[bubble.icon]
  c.save()
  if (!bubble.hideBg) {
    drawSpriteCentered(c, RANCH_STATIC_SPRITES.bubbleBg, wx, y, BUBBLE_DRAW_METRICS.bgW, BUBBLE_DRAW_METRICS.bgH)
  }
  const iconSize = bubble.hideBg ? BUBBLE_DRAW_METRICS.hideBgIconSize : BUBBLE_DRAW_METRICS.iconSize
  const iconY = bubble.hideBg ? y : y + BUBBLE_DRAW_METRICS.iconOffsetY
  const drawn = drawSpriteCentered(c, iconSrc, wx, iconY, iconSize, iconSize)
  if (!drawn) {
    c.beginPath()
    c.arc(wx, y, BUBBLE_DRAW_METRICS.fallbackRadius, 0, Math.PI * 2)
    c.fillStyle = 'rgba(255,255,255,0.9)'
    c.fill()
  }
  if (bubble.labelText) {
    c.font = `bold ${BUBBLE_DRAW_METRICS.pillFontPx}px sans-serif`
    const textW = c.measureText(bubble.labelText).width
    const pillW = Math.max(58, textW + 20)
    const pillH = BUBBLE_DRAW_METRICS.pillHeight
    const py = y + BUBBLE_DRAW_METRICS.pillOffsetY
    c.fillStyle = 'rgba(24, 38, 22, 0.84)'
    c.beginPath()
    c.roundRect(wx - pillW / 2, py - pillH / 2, pillW, pillH, pillH / 2)
    c.fill()
    c.fillStyle = '#ffffff'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(bubble.labelText, wx, py + 0.5)
  }
  c.restore()

  if (hitMeta) {
    if (bubble.hideBg) {
      lastBubbleHitBoxes.push({
        cx: wx,
        cy: y + BUBBLE_DRAW_METRICS.hideBgHitOffsetY,
        r: BUBBLE_DRAW_METRICS.hideBgHitRadius,
        rx: BUBBLE_DRAW_METRICS.hideBgHitRx,
        ry: BUBBLE_DRAW_METRICS.hideBgHitRy,
        kind: hitMeta.kind,
        facilityId: hitMeta.facilityId,
        animalKey: hitMeta.animalKey,
        command: bubble.command,
      })
    }
    else {
      lastBubbleHitBoxes.push({
        cx: wx,
        cy: y,
        r: BUBBLE_DRAW_METRICS.hitRadius,
        kind: hitMeta.kind,
        facilityId: hitMeta.facilityId,
        animalKey: hitMeta.animalKey,
        command: bubble.command,
      })
    }
  }
}

function drawShineAura(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  colorId: number,
  tier: number,
  timeSec: number,
  scale = 1.5,
) {
  const palette = SHINE_COLOR_PALETTE[colorId]
  const sizeRatio = Math.max(0.85, Math.min(1.6, scale / 1.3))
  const breathe = tier >= 4 ? (1 + Math.sin(timeSec * 2.8) * 0.08) : 1
  c.save()

  if (!palette) {
    // 未知色系时只画极淡中性光环，不伪造官方色系
    c.strokeStyle = 'rgba(255, 255, 255, 0.55)'
    c.lineWidth = 2
    c.beginPath()
    c.ellipse(x, y, 42 * sizeRatio, 19 * sizeRatio, 0, 0, Math.PI * 2)
    c.stroke()
    c.restore()
    return
  }

  // 外层柔和光晕
  const rx = 58 * sizeRatio * breathe
  const ry = 27 * sizeRatio * breathe
  const grad = c.createRadialGradient(x, y, 6, x, y, rx)
  grad.addColorStop(0, palette.glow)
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  c.fillStyle = grad
  c.beginPath()
  c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  c.fill()

  // 光环细圈（黑晶等浅草地对比度由官方深色描边保障）
  c.strokeStyle = palette.stroke
  c.lineWidth = (tier >= 4 ? 4.5 : 3.2)
  c.globalAlpha = 0.55
  c.beginPath()
  c.ellipse(x, y, 44 * sizeRatio * breathe, 20 * sizeRatio * breathe, 0, 0, Math.PI * 2)
  c.stroke()

  c.strokeStyle = palette.ring
  c.lineWidth = tier >= 4 ? 3.2 : 2.2
  c.globalAlpha = 0.9
  c.beginPath()
  c.ellipse(x, y, 44 * sizeRatio * breathe, 20 * sizeRatio * breathe, 0, 0, Math.PI * 2)
  c.stroke()

  // 环绕光珠
  const orbCount = tier >= 4 ? 8 : tier === 3 ? 4 : 0
  for (let i = 0; i < orbCount; i++) {
    const angle = timeSec * 1.3 + (i * Math.PI * 2) / orbCount
    const ox = x + Math.cos(angle) * 48 * sizeRatio * breathe
    const oy = y + Math.sin(angle) * 22 * sizeRatio * breathe
    c.fillStyle = palette.orb
    c.beginPath()
    c.arc(ox, oy, tier >= 4 ? 5 : 4, 0, Math.PI * 2)
    c.fill()
  }
  c.restore()
}

function resolvePenAnimalAnimName(simAnimal: RanchSimAnimalState, isVariant: boolean): string {
  if (!isVariant)
    return simAnimal.animName
  if (simAnimal.animal.grassBlocked)
    return 'hungry_4'
  if (simAnimal.state === 'walk')
    return 'walk_4'
  if (simAnimal.state === 'idle_sp')
    return 'idle_sp_4'
  return 'idle_4'
}

function drawAnimalEntity(
  c: CanvasRenderingContext2D,
  simAnimal: RanchSimAnimalState,
  originX: number,
  originY: number,
  dtSec: number,
  isSelected: boolean,
  isPenFocused: boolean,
  nowMs: number,
  timeSec: number,
) {
  const gx = originX + simAnimal.localX
  const gy = originY + simAnimal.localY
  const app = simAnimal.animal.appearance
  const role = resolveSceneSpineRoleByAppearance(simAnimal.animal.animalId, app?.variantSuffix, manifestRoleSet)
  const isVariant = isShineVariantRole(role)
  const poolKey = `animal:${simAnimal.key}`
  const baseStageScale = isVariant
    ? (app?.adultStageScale || simAnimal.animal.stageScale)
    : (app?.stageScale || simAnimal.animal.stageScale)
  const effectiveScaleBp = app?.isGiant ? (app.scaleBp || 10000) : 10000
  const scale = computeAnimalScale(baseStageScale, effectiveScaleBp)
  const desiredAnim = resolvePenAnimalAnimName(simAnimal, isVariant)

  // 柔和地面脚影
  c.save()
  c.fillStyle = 'rgba(28, 52, 22, 0.22)'
  c.beginPath()
  c.ellipse(gx, gy + 2, 28 * Math.min(1.6, scale), 12 * Math.min(1.6, scale), 0, 0, Math.PI * 2)
  c.fill()

  if (isSelected) {
    c.strokeStyle = '#fbbf24'
    c.lineWidth = 4
    c.beginPath()
    c.ellipse(gx, gy + 2, 36 * Math.min(1.6, scale), 16 * Math.min(1.6, scale), 0, 0, Math.PI * 2)
    c.stroke()
  }
  c.restore()

  // 若池中骨架角色与当前期望不一致，立即失效并加载新角色
  ensureSpineActor(poolKey, role, desiredAnim)
  const actor = spineActorPool.get(poolKey)
  let drewSpine = false
  if (actor && spineRenderer && poolRoleByKey.get(poolKey) === role) {
    try {
      const targetAnim = resolveSafeRanchAnimation(actor.animationNames, desiredAnim, isVariant ? 4 : simAnimal.animal.stage)
      if (targetAnim)
        setSpineActorAnimation(actor, targetAnim, true)
      stepSpineActor(actor, dtSec)
      const bounds = getManifestAdultBounds(actor.role)
      const anchorY = computeGroundAnchorY(gy)
      drawSpineActor(c, spineRenderer, actor, gx, anchorY, scale, simAnimal.flipX, bounds.bodyCenterX)
      drewSpine = true
    }
    catch {
      spineActorPool.delete(poolKey)
      poolRoleByKey.delete(poolKey)
      spineFailedKeys.add(`${poolKey}::${role}`)
    }
  }

  if (!drewSpine) {
    // 骨骼加载中或单实体异常时降级绘制动物物品图标精灵，不白屏不报错
    const iconImg = simAnimal.animal.image ? requestImage(simAnimal.animal.image) : null
    if (iconImg) {
      const sz = 64 * Math.min(1.5, scale)
      c.drawImage(iconImg, gx - sz / 2, gy - sz + 8, sz, sz)
    }
  }

  // 聚焦栏舍时渲染单只动物气泡（使用成年实测高度定位，避免遮挡动物脸部）
  const bubble = resolveAnimalBubble(simAnimal.animal, {
    focused: isPenFocused,
    nowMs,
  })
  if (bubble) {
    const adultBounds = getManifestAdultBounds(role)
    const headY = computeAnimalBubbleHeadY(gy, adultBounds.height, scale, BUBBLE_DRAW_METRICS.animalHeadOffsetY)
    drawBubble(c, bubble, gx, headY, timeSec, {
      kind: 'animal',
      facilityId: simAnimal.facilityId,
      animalKey: simAnimal.key,
    })
  }
}

function drawWalkerEntity(
  c: CanvasRenderingContext2D,
  w: RanchSimWalkerState,
  dtSec: number,
  timeSec: number,
  isSelected: boolean,
) {
  const gx = w.worldX
  const gy = w.worldY
  const role = resolveSceneSpineRoleByAppearance(w.walker.animalId, w.walker.variantSuffix, manifestRoleSet)
  const poolKey = `walker:${w.key}`
  const scale = computeAnimalScale(w.walker.stageScale || 1, 10000, WALKER_BODY_SCALE)
  const desiredAnim = w.state === 'walk' ? 'walk_4' : 'idle_4'

  drawShineAura(c, gx, gy + 4, w.walker.colorId, w.walker.tier, timeSec, scale)

  if (isSelected) {
    c.save()
    c.strokeStyle = '#f59e0b'
    c.lineWidth = 4
    c.beginPath()
    c.ellipse(gx, gy + 4, 56, 25, 0, 0, Math.PI * 2)
    c.stroke()
    c.restore()
  }

  ensureSpineActor(poolKey, role, desiredAnim)
  const actor = spineActorPool.get(poolKey)
  let drewSpine = false
  if (actor && spineRenderer && poolRoleByKey.get(poolKey) === role) {
    try {
      const safeAnim = resolveSafeRanchAnimation(actor.animationNames, desiredAnim, 4)
      if (safeAnim)
        setSpineActorAnimation(actor, safeAnim, true)
      stepSpineActor(actor, dtSec)
      const bounds = getManifestAdultBounds(actor.role)
      const anchorY = computeGroundAnchorY(gy)
      drawSpineActor(c, spineRenderer, actor, gx, anchorY, scale, w.flipX, bounds.bodyCenterX)
      drewSpine = true
    }
    catch {
      spineActorPool.delete(poolKey)
      poolRoleByKey.delete(poolKey)
      spineFailedKeys.add(`${poolKey}::${role}`)
    }
  }

  if (!drewSpine) {
    c.save()
    c.fillStyle = 'rgba(255, 243, 196, 0.9)'
    c.beginPath()
    c.arc(gx, gy - 48, 30, 0, Math.PI * 2)
    c.fill()
    c.fillStyle = '#5c3c00'
    c.font = 'bold 18px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(w.walker.name.slice(0, 2) || '闪耀', gx, gy - 48)
    c.restore()
  }

  // 待领闪耀礼包角标：仅自家且允许领奖的 walker 显示
  if (props.mode === 'self' && w.walker.canClaimReward !== false && w.walker.pendingGifts > 0) {
    const bx = gx + 52
    const by = gy - 168 + Math.sin(timeSec * 3.8) * 4
    c.save()
    c.fillStyle = '#f59e0b'
    c.strokeStyle = '#ffffff'
    c.lineWidth = 3
    c.beginPath()
    c.arc(bx, by, 24, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    c.fillStyle = '#ffffff'
    c.font = 'bold 20px sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(`礼${w.walker.pendingGifts}`, bx, by)
    c.restore()
  }
}

function drawPenFacility(
  c: CanvasRenderingContext2D,
  facility: RanchSceneFacility,
  penAnimals: RanchSimAnimalState[],
  penMosquitoes: RanchSimMosquitoState[],
  dtSec: number,
  nowMs: number,
  timeSec: number,
) {
  const origin = facilityOriginWorld(facility)
  const spec = getPenLayoutSpec(facility.kind === 'shed' ? 'shed' : 'coop', facility.width || 5)
  const isFocused = focusedFacilityId.value === facility.id

  const grassSrc = facility.kind === 'shed' ? RANCH_STATIC_SPRITES.shedGrass : RANCH_STATIC_SPRITES.coopGrass
  const houseSrc = facility.kind === 'shed' ? RANCH_STATIC_SPRITES.shedHouse : RANCH_STATIC_SPRITES.coopHouse

  // 1. 地面草皮
  const drewGrass = drawSpriteCentered(c, grassSrc, origin.x + spec.grass.cx, origin.y + spec.grass.cy, spec.grass.w, spec.grass.h)
  if (!drewGrass)
    drawFallbackBuilding(c, facility, origin.x, origin.y)

  // 聚焦高亮边框
  if (isFocused) {
    const pts = facilityFootprintDiamond(facility)
    c.save()
    c.beginPath()
    c.moveTo(pts[0]!.x, pts[0]!.y)
    for (let i = 1; i < pts.length; i++)
      c.lineTo(pts[i]!.x, pts[i]!.y)
    c.closePath()
    c.strokeStyle = 'rgba(251, 191, 36, 0.92)'
    c.lineWidth = 6
    c.stroke()
    c.restore()
  }

  // 2. 后栅栏
  drawSpriteCentered(c, RANCH_STATIC_SPRITES.fenceBack, origin.x + spec.fenceBack.cx, origin.y + spec.fenceBack.cy, spec.fenceBack.w, spec.fenceBack.h)

  // 3. 栏舍房屋
  drawSpriteCentered(c, houseSrc, origin.x + spec.house.cx, origin.y + spec.house.cy, spec.house.w, spec.house.h)

  // 4. 栏内便便（type === 2）
  const dungs = facility.hazards.filter(h => h.type === 2)
  dungs.forEach((hazard, idx) => {
    const pos = computeDungLocalPos(hazard.id || String(idx), idx, spec)
    drawSpriteCentered(c, RANCH_STATIC_SPRITES.dung, origin.x + pos.x, origin.y + pos.y, 44, 44)
  })

  // 5. 栏内动物（按 localY 升序绘制）
  const sortedAnimals = [...penAnimals].sort((a, b) => a.localY - b.localY)
  for (const animal of sortedAnimals) {
    drawAnimalEntity(
      c,
      animal,
      origin.x,
      origin.y,
      dtSec,
      selectedAnimalKey.value === animal.key,
      isFocused,
      nowMs,
      timeSec,
    )
  }

  // 6. 前栅栏（遮挡靠前动物脚部）
  drawSpriteCentered(c, RANCH_STATIC_SPRITES.fenceFront, origin.x + spec.fenceFront.cx, origin.y + spec.fenceFront.cy, spec.fenceFront.w, spec.fenceFront.h)

  // 7. 蚊子层（type === 1）
  for (const m of penMosquitoes) {
    const mx = origin.x + m.localX
    const my = origin.y + m.localY - 60
    const mKey = `mosquito:${m.id}`
    ensureSpineActor(mKey, RANCH_MOSQUITO_ROLE, 'loop')
    const actor = spineActorPool.get(mKey)
    let drewMosquito = false
    if (actor && spineRenderer && poolRoleByKey.get(mKey) === RANCH_MOSQUITO_ROLE) {
      try {
        setSpineActorAnimation(actor, 'loop', true)
        stepSpineActor(actor, dtSec)
        const bounds = getManifestBounds(RANCH_MOSQUITO_ROLE)
        const mScale = MOSQUITO_DRAW_SCALE
        const centerY = (bounds.minY + bounds.maxY) / 2
        const anchorY = my + centerY * mScale
        drawSpineActor(c, spineRenderer, actor, mx, anchorY, mScale, m.flipX, bounds.bodyCenterX)
        drewMosquito = true
      }
      catch {
        spineActorPool.delete(mKey)
        poolRoleByKey.delete(mKey)
        spineFailedKeys.add(`${mKey}::${RANCH_MOSQUITO_ROLE}`)
      }
    }
    if (!drewMosquito) {
      c.save()
      c.fillStyle = '#1f2937'
      c.beginPath()
      c.arc(mx, my, 6, 0, Math.PI * 2)
      c.fill()
      c.restore()
    }
  }

  // 8. 设施汇总气泡（未聚焦时显示，聚焦后隐藏让位于单只动物气泡）
  if (!isFocused) {
    const bubble = resolveFacilityBubble(facility, props.mode, nowMs)
    if (bubble) {
      drawBubble(c, bubble, origin.x + spec.bubbleAnchor.x, origin.y + spec.bubbleAnchor.y, timeSec, {
        kind: 'facility',
        facilityId: facility.id,
      })
    }
  }
}

function drawOtherFacility(
  c: CanvasRenderingContext2D,
  facility: RanchSceneFacility,
  dtSec: number,
  nowMs: number,
  timeSec: number,
) {
  const origin = facilityOriginWorld(facility)
  const isFocused = focusedFacilityId.value === facility.id

  if (isFocused) {
    const pts = facilityFootprintDiamond(facility)
    c.save()
    c.beginPath()
    c.moveTo(pts[0]!.x, pts[0]!.y)
    for (let i = 1; i < pts.length; i++)
      c.lineTo(pts[i]!.x, pts[i]!.y)
    c.closePath()
    c.strokeStyle = 'rgba(251, 191, 36, 0.9)'
    c.lineWidth = 5
    c.stroke()
    c.restore()
  }

  if (facility.kind === 'main') {
    const spec = BUILDING_SPRITE_OFFSETS.main
    if (!drawSpriteCentered(c, RANCH_STATIC_SPRITES.mainHouse, origin.x + spec.cx, origin.y + spec.cy, spec.w, spec.h))
      drawFallbackBuilding(c, facility, origin.x, origin.y)
    return
  }

  if (facility.kind === 'lab') {
    const spec = BUILDING_SPRITE_OFFSETS.lab
    if (!drawSpriteCentered(c, RANCH_STATIC_SPRITES.labBuilding, origin.x + spec.cx, origin.y + spec.cy, spec.w, spec.h))
      drawFallbackBuilding(c, facility, origin.x, origin.y)
    const bubble = resolveFacilityBubble(facility, props.mode, nowMs)
    if (bubble) {
      drawBubble(c, bubble, origin.x + spec.bubble.x, origin.y + spec.bubble.y, timeSec, {
        kind: 'facility',
        facilityId: facility.id,
      })
    }
    return
  }

  if (facility.kind === 'board') {
    const spec = BUILDING_SPRITE_OFFSETS.board
    if (!drawSpriteCentered(c, RANCH_STATIC_SPRITES.messageBoard, origin.x + spec.cx, origin.y + spec.cy, spec.w, spec.h))
      drawFallbackBuilding(c, facility, origin.x, origin.y)
    return
  }

  if (facility.kind === 'grassMachine') {
    const gKey = `grass:${facility.id}`
    const desiredAnim = facility.feed?.status === 3 ? 'work' : 'idle_01'
    ensureSpineActor(gKey, RANCH_GRASS_MACHINE_ROLE, desiredAnim)
    const actor = spineActorPool.get(gKey)
    let drewSpine = false
    if (actor && spineRenderer && poolRoleByKey.get(gKey) === RANCH_GRASS_MACHINE_ROLE) {
      try {
        const anim = resolveSafeRanchAnimation(actor.animationNames, desiredAnim, 1)
        if (anim)
          setSpineActorAnimation(actor, anim, true)
        stepSpineActor(actor, dtSec)
        const bounds = getManifestBounds(RANCH_GRASS_MACHINE_ROLE)
        const scale = 1.0
        const anchorY = computeGroundAnchorY(origin.y + 42)
        drawSpineActor(c, spineRenderer, actor, origin.x, anchorY, scale, false, bounds.bodyCenterX)
        drewSpine = true
      }
      catch {
        spineActorPool.delete(gKey)
        poolRoleByKey.delete(gKey)
        spineFailedKeys.add(`${gKey}::${RANCH_GRASS_MACHINE_ROLE}`)
      }
    }
    if (!drewSpine)
      drawFallbackBuilding(c, facility, origin.x, origin.y)

    const bubble = resolveFacilityBubble(facility, props.mode, nowMs)
    if (bubble) {
      drawBubble(c, bubble, origin.x + BUILDING_SPRITE_OFFSETS.grassMachine.bubble.x, origin.y + BUILDING_SPRITE_OFFSETS.grassMachine.bubble.y, timeSec, {
        kind: 'facility',
        facilityId: facility.id,
      })
    }
    return
  }

  drawFallbackBuilding(c, facility, origin.x, origin.y)
}

function renderFrame(ts: number) {
  if (!isVisible || isPageHidden || !ctx) {
    rafId = 0
    return
  }
  const dtSec = lastFrameTs > 0 ? Math.min(Math.max((ts - lastFrameTs) / 1000, 0), 0.1) : 0.016
  lastFrameTs = ts
  const timeSec = ts / 1000

  sim.step(dtSec)
  lastBubbleHitBoxes = []
  tickAccum += dtSec
  if (tickAccum >= 0.5) {
    tickAccum = 0
    nowTickMs.value = sim.nowMs()
  }

  const c = ctx
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  c.save()
  c.setTransform(dpr, 0, 0, dpr, 0, 0)

  // 协调草地底色
  const bgGrad = c.createLinearGradient(0, 0, 0, viewportH)
  bgGrad.addColorStop(0, '#9bd08a')
  bgGrad.addColorStop(1, '#82be71')
  c.fillStyle = bgGrad
  c.fillRect(0, 0, viewportW, viewportH)

  const layout = sim.getLayout()
  if (layout) {
    c.save()
    c.translate(camera.offsetX, camera.offsetY)
    c.scale(camera.scale, camera.scale)

    // 官方草地大背景与网格中心对齐
    const gridCenter = tileToWorld(layout.gridWidth / 2, layout.gridHeight / 2)
    const bgWidth = Math.max(layout.gridWidth, layout.gridHeight) * 256 * 1.08
    const bgHeight = bgWidth * (1076 / 1125)
    drawSpriteCentered(c, RANCH_STATIC_SPRITES.meadowBg, gridCenter.x, gridCenter.y, bgWidth, bgHeight)

    // 轻量未解锁地块提示
    if (layout.cells.length > 0) {
      c.save()
      c.fillStyle = 'rgba(26, 48, 22, 0.12)'
      for (const cell of layout.cells) {
        if (cell.status === 1)
          continue
        const p0 = tileToWorld(cell.x, cell.y)
        const p1 = tileToWorld(cell.x + 1, cell.y)
        const p2 = tileToWorld(cell.x + 1, cell.y + 1)
        const p3 = tileToWorld(cell.x, cell.y + 1)
        c.beginPath()
        c.moveTo(p0.x, p0.y)
        c.lineTo(p1.x, p1.y)
        c.lineTo(p2.x, p2.y)
        c.lineTo(p3.x, p3.y)
        c.closePath()
        c.fill()
      }
      c.restore()
    }

    const animals = sim.getAnimals()
    const mosquitoes = sim.getMosquitoes()
    const walkers = sim.getWalkers()
    const nowMs = sim.nowMs()

    const animalsByPen = new Map<string, RanchSimAnimalState[]>()
    for (const a of animals) {
      const arr = animalsByPen.get(a.facilityId) || []
      arr.push(a)
      animalsByPen.set(a.facilityId, arr)
    }
    const mosquitoesByPen = new Map<string, RanchSimMosquitoState[]>()
    for (const m of mosquitoes) {
      const arr = mosquitoesByPen.get(m.facilityId) || []
      arr.push(m)
      mosquitoesByPen.set(m.facilityId, arr)
    }

    // 设施与闪耀散步动物按等距世界 Y 交错深度排序
    type RenderItem =
      | { kind: 'facility', depth: number, facility: RanchSceneFacility }
      | { kind: 'walker', depth: number, walker: RanchSimWalkerState }

    const renderQueue: RenderItem[] = []
    for (const facility of layout.facilities) {
      renderQueue.push({
        kind: 'facility',
        depth: computeFacilityDepth(facility),
        facility,
      })
    }
    for (const walker of walkers) {
      renderQueue.push({
        kind: 'walker',
        depth: walker.worldY,
        walker,
      })
    }
    renderQueue.sort((a, b) => a.depth - b.depth)

    for (const item of renderQueue) {
      if (item.kind === 'walker') {
        drawWalkerEntity(c, item.walker, dtSec, timeSec, selectedWalkerKey.value === item.walker.key)
      }
      else if (item.facility.kind === 'coop' || item.facility.kind === 'shed') {
        drawPenFacility(
          c,
          item.facility,
          animalsByPen.get(item.facility.id) || [],
          mosquitoesByPen.get(item.facility.id) || [],
          dtSec,
          nowMs,
          timeSec,
        )
      }
      else {
        drawOtherFacility(c, item.facility, dtSec, nowMs, timeSec)
      }
    }

    c.restore()
  }

  c.restore()
  rafId = requestAnimationFrame(renderFrame)
}

function startLoop() {
  if (rafId || !isVisible || isPageHidden || !ctx)
    return
  lastFrameTs = 0
  rafId = requestAnimationFrame(renderFrame)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

// ---- 指针与滚轮交互 ----
function canvasLocalPoint(e: PointerEvent | WheelEvent) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect)
    return { x: 0, y: 0 }
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

function onPointerDown(e: PointerEvent) {
  const canvas = canvasRef.value
  if (!canvas)
    return
  try {
    canvas.setPointerCapture(e.pointerId)
  }
  catch {
    // ignore
  }
  const pt = canvasLocalPoint(e)
  activePointers.set(e.pointerId, pt)

  if (activePointers.size === 1) {
    dragPointerId = e.pointerId
    dragStartX = pt.x
    dragStartY = pt.y
    dragLastX = pt.x
    dragLastY = pt.y
    dragMoved = false
  }
  else if (activePointers.size === 2) {
    dragPointerId = null
    const pts = [...activePointers.values()]
    pinchStartDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y) || 1
    pinchStartScale = camera.scale
    pinchMidX = (pts[0]!.x + pts[1]!.x) / 2
    pinchMidY = (pts[0]!.y + pts[1]!.y) / 2
    dragMoved = true
  }
}

function onPointerMove(e: PointerEvent) {
  if (!activePointers.has(e.pointerId))
    return
  const pt = canvasLocalPoint(e)
  activePointers.set(e.pointerId, pt)

  if (activePointers.size === 2) {
    const pts = [...activePointers.values()]
    const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)
    if (pinchStartDist > 0 && dist > 0) {
      const targetScale = Math.min(2.2, Math.max(0.14, pinchStartScale * (dist / pinchStartDist)))
      const worldBefore = screenToWorld(pinchMidX, pinchMidY, camera)
      camera = {
        scale: targetScale,
        offsetX: pinchMidX - worldBefore.x * targetScale,
        offsetY: pinchMidY - worldBefore.y * targetScale,
      }
    }
    return
  }

  if (dragPointerId === e.pointerId) {
    const dx = pt.x - dragLastX
    const dy = pt.y - dragLastY
    if (Math.hypot(pt.x - dragStartX, pt.y - dragStartY) > 6)
      dragMoved = true
    if (dragMoved) {
      camera = {
        ...camera,
        offsetX: camera.offsetX + dx,
        offsetY: camera.offsetY + dy,
      }
    }
    dragLastX = pt.x
    dragLastY = pt.y
  }
}

function onPointerUp(e: PointerEvent) {
  const pt = canvasLocalPoint(e)
  const wasClick = dragPointerId === e.pointerId && !dragMoved && activePointers.size === 1
  activePointers.delete(e.pointerId)
  if (dragPointerId === e.pointerId)
    dragPointerId = null

  if (wasClick) {
    const world = screenToWorld(pt.x, pt.y, camera)
    const bubbleHit = pickBubbleHit(lastBubbleHitBoxes, world.x, world.y)
    if (bubbleHit) {
      if (bubbleHit.command) {
        emit('command', bubbleHit.command)
      }
      else if (bubbleHit.kind === 'facility') {
        focusFacility(bubbleHit.facilityId)
      }
      else if (bubbleHit.kind === 'animal' && bubbleHit.animalKey) {
        focusedFacilityId.value = bubbleHit.facilityId
        selectedAnimalKey.value = bubbleHit.animalKey
        selectedWalkerKey.value = null
      }
      return
    }

    const hit = hitTestScene(world.x, world.y, sim.getLayout(), {
      focusedFacilityId: focusedFacilityId.value,
      animals: sim.getAnimals(),
      walkers: sim.getWalkers(),
      mode: props.mode,
    })
    if (!hit) {
      clearFocus()
    }
    else if (hit.kind === 'decor-gift' && props.mode === 'self') {
      const walker = props.scene?.shineWalkers?.find(w =>
        (hit.walkerKey && w.key === hit.walkerKey) || (hit.walkerSlot !== undefined && w.slot === hit.walkerSlot),
      )
      if (walker && walker.canClaimReward !== false)
        onClaimDecor(walker)
    }
    else if (hit.kind === 'walker') {
      selectedWalkerKey.value = hit.walkerKey || (hit.walkerSlot !== undefined ? `slot:${hit.walkerSlot}` : null)
      selectedAnimalKey.value = null
      focusedFacilityId.value = null
    }
    else if (hit.kind === 'animal' && hit.facilityId && hit.animalKey) {
      focusedFacilityId.value = hit.facilityId
      selectedAnimalKey.value = hit.animalKey
      selectedWalkerKey.value = null
    }
    else if (hit.kind === 'facility' && hit.facilityId) {
      focusFacility(hit.facilityId)
    }
  }
}

function onWheel(e: WheelEvent) {
  if (!shouldWheelZoom(e))
    return
  e.preventDefault()
  const pt = canvasLocalPoint(e)
  const factor = e.deltaY < 0 ? 1.12 : 0.89
  zoomBy(factor, pt.x, pt.y)
}

// ---- 初始化与监听 ----
function syncCanvasSize() {
  const stage = stageRef.value
  const canvas = canvasRef.value
  if (!stage || !canvas)
    return
  const rect = stage.getBoundingClientRect()
  const w = Math.max(240, Math.floor(rect.width))
  const h = Math.max(220, Math.floor(rect.height))
  if (w === viewportW && h === viewportH && canvas.width > 0)
    return
  viewportW = w
  viewportH = h
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.floor(w * dpr)
  canvas.height = Math.floor(h * dpr)
  if (!cameraInitialized && props.scene)
    resetCamera()
}

async function initCanvasContext() {
  const canvas = canvasRef.value
  if (!canvas)
    return
  const context = canvas.getContext('2d')
  if (!context) {
    canvasError.value = '当前浏览器无法创建 2D 画布上下文'
    return
  }
  ctx = context
  canvasError.value = ''
  try {
    spineRenderer = await createSpineCanvasRenderer(context)
  }
  catch {
    spineRenderer = null
  }
  syncCanvasSize()
  startLoop()
}

let resizeObserver: ResizeObserver | null = null
let intersectionObserver: IntersectionObserver | null = null

function onVisibilityChange() {
  isPageHidden = document.hidden
  if (isPageHidden)
    stopLoop()
  else
    startLoop()
}

watch(
  () => [props.scopeKey, props.mode],
  () => {
    generation++
    spineActorPool.clear()
    poolRoleByKey.clear()
    desiredRoleByPoolKey.clear()
    spineLoadingKeys.clear()
    spineFailedKeys.clear()
    sim.reset()
    focusedFacilityId.value = null
    selectedAnimalKey.value = null
    selectedWalkerKey.value = null
    cameraInitialized = false
    if (props.scene) {
      sim.reconcile(props.scene, {
        serverTimeMs: props.serverTime,
        mode: props.mode,
        scopeKey: props.scopeKey,
      })
      resetCamera()
    }
  },
)

watch(
  () => props.scene,
  (nextScene) => {
    sim.reconcile(nextScene, {
      serverTimeMs: props.serverTime,
      mode: props.mode,
      scopeKey: props.scopeKey,
    })
    if (nextScene && !cameraInitialized)
      resetCamera()
    if (focusedFacilityId.value && nextScene && !nextScene.facilities.some(f => f.id === focusedFacilityId.value)) {
      focusedFacilityId.value = null
      selectedAnimalKey.value = null
    }
  },
  { immediate: true },
)

watch(
  () => props.selectedFacilityId,
  (id) => {
    if (id !== undefined && id !== focusedFacilityId.value)
      focusedFacilityId.value = id
  },
)

onMounted(() => {
  preloadCoreSprites()
  void ensureManifest()
  void initCanvasContext()

  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(() => syncCanvasSize())
    resizeObserver.observe(stageRef.value)
  }
  if (typeof IntersectionObserver !== 'undefined' && stageRef.value) {
    intersectionObserver = new IntersectionObserver((entries) => {
      const entry = entries[0]
      isVisible = entry ? entry.isIntersecting : true
      if (isVisible)
        startLoop()
      else
        stopLoop()
    })
    intersectionObserver.observe(stageRef.value)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  generation++
  stopLoop()
  resizeObserver?.disconnect()
  intersectionObserver?.disconnect()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  spineActorPool.clear()
  poolRoleByKey.clear()
  desiredRoleByPoolKey.clear()
  spineLoadingKeys.clear()
  spineFailedKeys.clear()
  ctx = null
  spineRenderer = null
})

function animalCountdownText(animal: RanchSceneAnimal): string {
  const now = nowTickMs.value
  if (animal.deliveringUntilMs && animal.deliveringUntilMs > now) {
    return `上架倒计时 ${formatSeconds(Math.ceil((animal.deliveringUntilMs - now) / 1000))}`
  }
  if (animal.nextAtMs && animal.nextAtMs > now) {
    return `${formatSeconds(Math.ceil((animal.nextAtMs - now) / 1000))} 后变化`
  }
  return animal.stageName
}

function feedStatusText(status: number): string {
  if (status === 1) return '已耗尽'
  if (status === 2) return '偏低'
  if (status === 3) return '充足'
  return '未知'
}

function strokeCheck(animal: RanchSceneAnimal) {
  return canStrokeFriendAnimal(animal, props.friendSummary)
}

function mosquitoCheck(facility: RanchSceneFacility) {
  const ranchId = facility.ranchInstId || facility.id
  return canPutFriendMosquito(ranchId, props.friendSummary)
}

function penOccupancyPercent(facility: RanchSceneFacility): number {
  if (!facility.capacity || facility.capacity <= 0)
    return 0
  return Math.min(100, Math.round((facility.animalCount / facility.capacity) * 100))
}

function penHarvestCount(facility: RanchSceneFacility): number {
  return facility.animals.filter(a => a.canHarvest || a.actions.some(act => act.action === 'harvest' && act.enabled)).length
}

function penGrassBlockedCount(facility: RanchSceneFacility): number {
  return facility.animals.filter(a => a.grassBlocked).length
}

function animalProducePercent(animal: RanchSceneAnimal): number {
  const max = animal.maxProduceCount
  if (!max || max <= 0)
    return 0
  const cur = Number(animal.produceCount) || 0
  return Math.min(100, Math.max(0, Math.round((cur / max) * 100)))
}

function actionIconClass(action: string): string {
  if (action === 'harvest') return 'i-carbon-shopping-bag'
  if (action === 'produce') return 'i-carbon-crop-growth'
  if (action === 'feed') return 'i-carbon-wheat'
  if (action === 'release') return 'i-carbon-close'
  return 'i-carbon-sprout'
}

function shineBadgeStyle(colorId: number) {
  const palette = SHINE_COLOR_PALETTE[colorId]
  if (!palette)
    return {}
  return {
    backgroundColor: palette.badgeBg,
    color: palette.badgeText,
  }
}

function shineColorLabel(colorId: number, fallbackName?: string): string {
  if (fallbackName)
    return fallbackName
  return SHINE_COLOR_PALETTE[colorId]?.label || ''
}

function shineTierLabel(tier: number, fallbackName?: string): string {
  if (fallbackName)
    return fallbackName
  return SHINE_TIER_NAMES[tier] || ''
}
</script>

<template>
  <div class="ranch-scene-root" :class="{ 'is-compact': compact }">
    <!-- 左侧（桌面）/ 上方（移动端）实景画布舞台 -->
    <div ref="stageRef" class="ranch-scene-stage" :class="{ 'is-compact': compact }">
      <canvas
        v-if="!canvasError"
        ref="canvasRef"
        class="ranch-scene-canvas"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @wheel="onWheel"
      />

      <div v-else class="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-gray-600 dark:text-gray-300">
        <span class="i-carbon-warning-alt h-6 w-6 text-amber-500" />
        <p>{{ canvasError }}</p>
        <button
          type="button"
          class="rounded-xl border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-medium text-gray-700 shadow-sm transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
          @click="retryLocalAssets"
        >
          重试画面
        </button>
      </div>

      <!-- 左上角玻璃拟态统计胶囊 -->
      <div class="pointer-events-none absolute left-3 top-3 flex max-w-[60%] flex-wrap items-center gap-1.5">
        <span class="ranch-hud-pill">
          窝 {{ coopCount }} · 棚 {{ shedCount }} · 动物 {{ totalAnimals }}
        </span>
        <span v-if="focusedFacility" class="ranch-hud-pill ranch-hud-pill--focus">
          已聚焦：{{ focusedFacility.name }}
        </span>
        <span v-if="loading" class="ranch-hud-pill ranch-hud-pill--sync">
          同步中…
        </span>
      </div>

      <!-- 右上角缩放与复位控制 -->
      <div class="absolute right-3 top-3 flex items-center gap-1.5">
        <button
          type="button"
          class="ranch-hud-btn"
          title="放大（也可按住 Ctrl/Cmd 滚动）"
          aria-label="放大"
          @click="zoomBy(1.18)"
        >
          +
        </button>
        <button
          type="button"
          class="ranch-hud-btn"
          title="缩小（也可按住 Ctrl/Cmd 滚动）"
          aria-label="缩小"
          @click="zoomBy(0.84)"
        >
          −
        </button>
        <button
          type="button"
          class="ranch-hud-btn px-2.5 text-[11px]"
          title="复位视图并取消聚焦"
          @click="clearFocus(); resetCamera()"
        >
          复位
        </button>
        <button
          v-if="assetFailures > 0"
          type="button"
          class="ranch-hud-btn ranch-hud-btn--warn px-2.5 text-[11px]"
          title="重新加载本地画面素材"
          @click="retryLocalAssets"
        >
          重试素材
        </button>
      </div>

      <!-- 首次素材加载轻提示 -->
      <div
        v-if="assetsLoading && !canvasError"
        class="pointer-events-none absolute bottom-3 left-3 ranch-hud-pill"
      >
        正在加载牧场画面素材…
      </div>

      <!-- 无栏舍轻提示 -->
      <div
        v-else-if="scene && !penFacilities.length"
        class="pointer-events-none absolute bottom-3 left-3 ranch-hud-pill"
      >
        当前暂无已建造的窝或棚
      </div>
    </div>

    <!-- 右侧（桌面）/ 下方（移动端）交互面板（自然高度、无内部滚动条） -->
    <div class="ranch-scene-inspector">
      <!-- 状态 3：单只动物详情与动作 -->
      <div v-if="selectedAnimal && focusedFacility" class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="ranch-back-btn"
            @click="selectedAnimalKey = null"
          >
            <span class="i-carbon-chevron-left h-3.5 w-3.5" />
            <span>返回栏舍</span>
          </button>
          <span class="truncate text-xs font-medium text-gray-500 dark:text-gray-400">
            {{ focusedFacility.name }}
          </span>
        </div>

        <div class="ranch-profile-card">
          <div class="ranch-avatar-box">
            <img v-if="selectedAnimal.image" :src="selectedAnimal.image" :alt="selectedAnimal.name" class="h-11 w-11 object-contain">
            <span v-else class="i-carbon-sprout h-7 w-7 text-emerald-500" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
              {{ selectedAnimal.name }}
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-1">
              <span
                v-if="selectedAnimal.appearance?.isGiant"
                class="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-medium text-purple-700 dark:bg-purple-950/60 dark:text-purple-300"
              >
                巨大
              </span>
              <span
                v-if="selectedAnimal.appearance?.isShine"
                class="rounded-full px-2 py-0.5 text-[11px] font-medium"
                :class="selectedAnimal.appearance.colorId > 0 ? '' : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200'"
                :style="selectedAnimal.appearance.colorId > 0 ? shineBadgeStyle(selectedAnimal.appearance.colorId) : {}"
              >
                闪耀<template v-if="shineColorLabel(selectedAnimal.appearance.colorId, selectedAnimal.appearance.colorName)">·{{ shineColorLabel(selectedAnimal.appearance.colorId, selectedAnimal.appearance.colorName) }}</template>
                <template v-if="shineTierLabel(selectedAnimal.appearance.tier, selectedAnimal.appearance.tierName)"> · {{ shineTierLabel(selectedAnimal.appearance.tier, selectedAnimal.appearance.tierName) }}</template>
              </span>
              <span
                v-if="selectedAnimal.grassBlocked"
                class="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
              >
                缺草
              </span>
              <span
                v-if="selectedAnimal.deliveringUntilMs && selectedAnimal.deliveringUntilMs > nowTickMs"
                class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300"
              >
                上架中
              </span>
            </div>
          </div>
        </div>

        <!-- 成长与产物小卡 -->
        <div class="ranch-sub-card space-y-2">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400">
              <span class="i-carbon-hourglass h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              状态
            </span>
            <span class="font-medium text-gray-800 dark:text-gray-100">{{ animalCountdownText(selectedAnimal) }}</span>
          </div>
          <div class="space-y-1">
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400">
                <span class="i-carbon-box h-3.5 w-3.5 text-amber-500" />
                产物进度
              </span>
              <span class="font-medium text-gray-800 dark:text-gray-100">
                {{ selectedAnimal.produceCount }}{{ selectedAnimal.maxProduceCount ? ` / ${selectedAnimal.maxProduceCount}` : '' }}
              </span>
            </div>
            <div v-if="selectedAnimal.maxProduceCount" class="ranch-track">
              <div class="ranch-track__fill ranch-track__fill--amber" :style="{ width: `${animalProducePercent(selectedAnimal)}%` }" />
            </div>
          </div>
        </div>

        <!-- 自家：2 列动作按钮网格 -->
        <div v-if="mode === 'self'" class="space-y-1.5">
          <div class="grid grid-cols-2 gap-2">
            <button
              v-for="entry in selectedAnimal.actions"
              :key="entry.action"
              type="button"
              class="ranch-action-btn"
              :class="entry.danger ? 'ranch-action-btn--danger' : 'ranch-action-btn--default'"
              :disabled="!entry.enabled || acting"
              :title="entry.reason || entry.label"
              @click="onSelfAnimalAction(selectedAnimal, entry)"
            >
              <span :class="actionIconClass(entry.action)" class="h-4 w-4 shrink-0" />
              <span class="truncate">{{ entry.label }}</span>
            </button>
          </div>
          <p v-if="firstDisabledActionReason" class="text-[11px] text-gray-400 dark:text-gray-500">
            {{ firstDisabledActionReason }}
          </p>
        </div>

        <!-- 好友：抚摸主按钮 -->
        <div v-else class="space-y-1.5">
          <button
            type="button"
            class="ranch-stroke-btn"
            :disabled="!strokeCheck(selectedAnimal).allowed || acting"
            :title="strokeCheck(selectedAnimal).reason || '抚摸动物'"
            @click="onFriendStroke(focusedFacility, selectedAnimal)"
          >
            <span class="i-carbon-favorite h-4 w-4" />
            <span>{{ selectedAnimal.stroked ? '今日已抚摸' : '抚摸动物' }}</span>
          </button>
          <p class="text-center text-[11px] text-gray-500 dark:text-gray-400">
            今日抚摸剩余 {{ friendSummary?.strokeRemaining ?? '未下发' }} 次
          </p>
        </div>
      </div>

      <!-- 状态 4：散步闪耀动物详情 -->
      <div v-else-if="selectedWalker" class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-800 dark:text-gray-100">
            <span class="ranch-badge-icon ranch-badge-icon--amber">
              <span class="i-carbon-star h-3.5 w-3.5" />
            </span>
            <span>闪耀漫步</span>
          </div>
          <button
            type="button"
            class="ranch-icon-close"
            title="关闭"
            aria-label="关闭"
            @click="clearFocus"
          >
            <span class="i-carbon-close h-4 w-4" />
          </button>
        </div>

        <div class="ranch-profile-card">
          <div class="ranch-avatar-box">
            <img v-if="selectedWalker.image" :src="selectedWalker.image" :alt="selectedWalker.name" class="h-11 w-11 object-contain">
            <span
              v-else
              class="h-8 w-8 rounded-full shadow-inner"
              :style="{ backgroundColor: (SHINE_COLOR_PALETTE[selectedWalker.colorId] || SHINE_COLOR_PALETTE[1])!.ring }"
            />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
              {{ selectedWalker.name }}
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-1">
              <span
                v-if="shineColorLabel(selectedWalker.colorId, selectedWalker.colorName)"
                class="rounded-full px-2 py-0.5 text-[11px] font-medium"
                :style="shineBadgeStyle(selectedWalker.colorId)"
              >
                {{ shineColorLabel(selectedWalker.colorId, selectedWalker.colorName) }}
              </span>
              <span
                v-if="shineTierLabel(selectedWalker.tier, selectedWalker.tierName)"
                class="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
              >
                {{ shineTierLabel(selectedWalker.tier, selectedWalker.tierName) }}
              </span>
              <span
                v-if="selectedWalker.score > 0"
                class="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-gray-800 dark:text-gray-300"
              >
                成色 {{ selectedWalker.score }}
              </span>
            </div>
          </div>
        </div>

        <div v-if="mode === 'self' && selectedWalker.canClaimReward !== false" class="space-y-2">
          <button
            type="button"
            class="ranch-claim-btn"
            :disabled="selectedWalker.pendingGifts <= 0 || acting"
            @click="onClaimDecor(selectedWalker)"
          >
            <span class="i-carbon-gift h-4 w-4" />
            <span>领取闪耀礼包（{{ selectedWalker.pendingGifts }}）</span>
          </button>
        </div>
        <div
          v-else
          class="rounded-xl bg-gray-50 px-3 py-2 text-center text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400"
        >
          好友装扮展示 · 仅浏览
        </div>
      </div>

      <!-- 状态 2：聚焦设施/栏舍详情与栏舍内互动 -->
      <div v-else-if="focusedFacility" class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="ranch-back-btn"
            @click="clearFocus"
          >
            <span class="i-carbon-chevron-left h-3.5 w-3.5" />
            <span>栏舍列表</span>
          </button>
          <div class="flex items-center gap-1">
            <button
              v-if="mode === 'self' && (focusedFacility.kind === 'coop' || focusedFacility.kind === 'shed')"
              type="button"
              class="rounded-lg px-2 py-1 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
              @click="scrollToFacilityCard(focusedFacility.id)"
            >
              查看栏舍
            </button>
            <button
              type="button"
              class="ranch-icon-close"
              title="取消聚焦"
              aria-label="取消聚焦"
              @click="clearFocus"
            >
              <span class="i-carbon-close h-4 w-4" />
            </button>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <span
            class="ranch-badge-icon"
            :class="focusedFacility.kind === 'shed' ? 'ranch-badge-icon--emerald' : 'ranch-badge-icon--amber'"
          >
            <span :class="focusedFacility.kind === 'shed' ? 'i-carbon-building' : 'i-carbon-home'" class="h-4 w-4" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{{ focusedFacility.name }}</span>
              <span v-if="focusedFacility.level > 0" class="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                Lv.{{ focusedFacility.level }}
              </span>
            </div>
          </div>
        </div>

        <!-- 紧凑 3 列指标行 -->
        <div v-if="focusedFacility.kind === 'coop' || focusedFacility.kind === 'shed'" class="grid grid-cols-3 gap-2">
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">动物</span>
            <span class="ranch-kpi-tile__val">{{ focusedFacility.animalCount }}/{{ focusedFacility.capacity }}</span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">异常</span>
            <span class="ranch-kpi-tile__val" :class="focusedFacility.hazards.length ? 'text-amber-600 dark:text-amber-400' : ''">
              {{ focusedFacility.hazards.length }}
            </span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">{{ focusedFacility.grass ? '牧草' : '缺草' }}</span>
            <span class="ranch-kpi-tile__val" :class="penGrassBlockedCount(focusedFacility) ? 'text-amber-600 dark:text-amber-400' : ''">
              {{ focusedFacility.grass ? formatQuantity(focusedFacility.grass.amount) : penGrassBlockedCount(focusedFacility) }}
            </span>
          </div>
        </div>
        <div v-else-if="focusedFacility.kind === 'grassMachine' && focusedFacility.feed" class="ranch-sub-card text-xs text-gray-600 dark:text-gray-300">
          牧草 {{ formatQuantity(focusedFacility.feed.count) }} / {{ formatQuantity(String(focusedFacility.feed.capacity)) }} · {{ feedStatusText(focusedFacility.feed.status) }}
        </div>
        <div v-else class="ranch-sub-card text-xs text-gray-600 dark:text-gray-300">
          {{ focusedFacility.active ? '已激活' : focusedFacility.canActivate ? '可激活' : '未激活' }}
        </div>

        <p v-if="focusedFacility.hazards.length" class="text-[11px] text-amber-700 dark:text-amber-300">
          {{ hazardSummaryText(focusedFacility.hazards) }}
        </p>

        <!-- 好友模式：2×2 栏舍互动按钮组 -->
        <div v-if="mode === 'friend' && (focusedFacility.kind === 'coop' || focusedFacility.kind === 'shed')" class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="ranch-friend-btn ranch-friend-btn--amber"
            :disabled="!friendSummary?.canSteal || acting"
            :title="friendSummary?.canSteal ? '偷取好友产物' : '当前没有可偷产物'"
            @click="onFriendSteal"
          >
            <span class="i-carbon-shopping-bag h-4 w-4 shrink-0" />
            <span>偷取产物</span>
          </button>
          <button
            type="button"
            class="ranch-friend-btn ranch-friend-btn--sky"
            :disabled="friendSummary?.canMidwife === false || acting"
            :title="friendSummary?.canMidwife === false ? '当前没有可帮生产的动物' : '帮好友生产'"
            @click="onFriendProduce"
          >
            <span class="i-carbon-crop-growth h-4 w-4 shrink-0" />
            <span>帮忙生产</span>
          </button>
          <button
            type="button"
            class="ranch-friend-btn ranch-friend-btn--emerald"
            :disabled="!(friendSummary && friendSummary.cleanableHazards > 0) || acting"
            :title="friendSummary && friendSummary.cleanableHazards > 0 ? '一键清理异常物' : '当前没有可清理异常物'"
            @click="onFriendClean"
          >
            <span class="i-carbon-clean h-4 w-4 shrink-0" />
            <span>一键清理</span>
          </button>
          <button
            type="button"
            class="ranch-friend-btn ranch-friend-btn--danger"
            :disabled="!mosquitoCheck(focusedFacility).allowed || acting"
            :title="mosquitoCheck(focusedFacility).reason || '向该栏舍放蚊子'"
            @click="onFriendMosquito(focusedFacility)"
          >
            <span class="i-carbon-warning-alt h-4 w-4 shrink-0" />
            <span>放蚊子</span>
          </button>
        </div>

        <!-- 栏内动物紧凑列表 -->
        <div v-if="focusedFacility.kind === 'coop' || focusedFacility.kind === 'shed'" class="space-y-1.5">
          <div class="text-[11px] font-medium text-gray-500 dark:text-gray-400">
            栏内动物（{{ focusedFacility.animals.length }}）
          </div>
          <div v-if="focusedFacility.animals.length" class="space-y-1.5">
            <button
              v-for="animal in focusedFacility.animals"
              :key="animal.id"
              type="button"
              class="ranch-row-card"
              @click="selectPenAnimal(focusedFacility.id, animal)"
            >
              <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gray-100/80 dark:bg-gray-800">
                <img v-if="animal.image" :src="animal.image" :alt="animal.name" class="h-6 w-6 object-contain">
                <span v-else class="i-carbon-sprout h-4 w-4 text-emerald-500" />
              </div>
              <div class="min-w-0 flex-1 text-left">
                <div class="truncate text-xs font-medium text-gray-800 dark:text-gray-100">
                  {{ animal.name }}
                </div>
                <div class="truncate text-[11px] text-gray-500 dark:text-gray-400">
                  {{ animal.stageName }}
                </div>
              </div>
              <span
                v-if="animal.canHarvest"
                class="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              >
                可收获
              </span>
              <span
                v-else-if="animal.grassBlocked"
                class="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
              >
                缺草
              </span>
              <span
                v-else-if="animal.deliveringUntilMs && animal.deliveringUntilMs > nowTickMs"
                class="shrink-0 rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300"
              >
                上架中
              </span>
              <span class="i-carbon-chevron-right h-3.5 w-3.5 shrink-0 text-gray-400" />
            </button>
          </div>
          <div v-else class="rounded-xl bg-gray-50 px-3 py-3 text-center text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
            该栏舍暂无动物
          </div>
        </div>
      </div>

      <!-- 状态 1：默认「栏舍总览与选择」 -->
      <div v-else class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="ranch-badge-icon ranch-badge-icon--emerald">
              <span class="i-carbon-inventory-management h-3.5 w-3.5" />
            </span>
            <span class="text-xs font-semibold text-gray-800 dark:text-gray-100">
              {{ mode === 'friend' && friendName ? `${friendName}的栏舍` : '栏舍总览' }}
            </span>
          </div>
          <span class="text-[11px] text-gray-400 dark:text-gray-500">
            共 {{ penFacilities.length }} 座
          </span>
        </div>

        <!-- 紧凑 3 列指标宫格 -->
        <div v-if="mode === 'self'" class="grid grid-cols-3 gap-2">
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">可收获</span>
            <span class="ranch-kpi-tile__val" :class="selfHarvestableCount > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''">
              {{ selfHarvestableCount }}
            </span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">待催产</span>
            <span class="ranch-kpi-tile__val" :class="selfProducibleCount > 0 ? 'text-sky-600 dark:text-sky-400' : ''">
              {{ selfProducibleCount }}
            </span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">待清理</span>
            <span class="ranch-kpi-tile__val" :class="selfHazardCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''">
              {{ selfHazardCount }}
            </span>
          </div>
        </div>
        <div v-else class="grid grid-cols-3 gap-2">
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">可偷货架</span>
            <span class="ranch-kpi-tile__val" :class="(friendStealableCount || 0) > 0 ? 'text-amber-600 dark:text-amber-400' : ''">
              {{ friendStealableCount ?? '—' }}
            </span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">可抚摸</span>
            <span class="ranch-kpi-tile__val" :class="(friendSummary?.strokeRemaining || 0) > 0 ? 'text-pink-600 dark:text-pink-400' : ''">
              {{ friendSummary?.strokeRemaining ?? '—' }}
            </span>
          </div>
          <div class="ranch-kpi-tile">
            <span class="ranch-kpi-tile__label">可清理</span>
            <span class="ranch-kpi-tile__val" :class="(friendSummary?.cleanableHazards || 0) > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''">
              {{ friendSummary?.cleanableHazards ?? '—' }}
            </span>
          </div>
        </div>

        <!-- 栏舍卡片列表（窝在前、棚在后） -->
        <div v-if="penFacilities.length" class="space-y-2">
          <button
            v-for="facility in penFacilities"
            :key="facility.id"
            type="button"
            class="ranch-pen-card"
            @click="focusFacility(facility.id)"
          >
            <span
              class="ranch-badge-icon shrink-0"
              :class="facility.kind === 'shed' ? 'ranch-badge-icon--emerald' : 'ranch-badge-icon--amber'"
            >
              <span :class="facility.kind === 'shed' ? 'i-carbon-building' : 'i-carbon-home'" class="h-4 w-4" />
            </span>
            <div class="min-w-0 flex-1 text-left">
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span class="truncate text-xs font-semibold text-gray-800 dark:text-gray-100">{{ facility.name }}</span>
                  <span v-if="facility.level > 0" class="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                    Lv.{{ facility.level }}
                  </span>
                </div>
                <span class="shrink-0 text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  {{ facility.animalCount }}/{{ facility.capacity }}
                </span>
              </div>
              <div class="ranch-track mt-1.5">
                <div
                  class="ranch-track__fill"
                  :class="facility.kind === 'shed' ? 'ranch-track__fill--emerald' : 'ranch-track__fill--amber'"
                  :style="{ width: `${penOccupancyPercent(facility)}%` }"
                />
              </div>
              <div
                v-if="penHarvestCount(facility) > 0 || facility.hazards.length > 0 || penGrassBlockedCount(facility) > 0"
                class="mt-1.5 flex flex-wrap gap-1"
              >
                <span
                  v-if="penHarvestCount(facility) > 0"
                  class="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                >
                  可收获 {{ penHarvestCount(facility) }}
                </span>
                <span
                  v-if="facility.hazards.length > 0"
                  class="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                >
                  异常 {{ facility.hazards.length }}
                </span>
                <span
                  v-if="penGrassBlockedCount(facility) > 0"
                  class="rounded-full bg-orange-50 px-1.5 py-0.5 text-[10px] font-medium text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
                >
                  缺草 {{ penGrassBlockedCount(facility) }}
                </span>
              </div>
            </div>
            <span class="i-carbon-chevron-right h-4 w-4 shrink-0 text-gray-400" />
          </button>
        </div>
        <div v-else class="rounded-xl bg-gray-50 px-3 py-4 text-center text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
          当前暂无窝或棚，可在设施区建造或激活。
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ranch-scene-root {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

@media (min-width: 1024px) {
  .ranch-scene-root {
    grid-template-columns: minmax(0, 1fr) minmax(310px, 356px);
    gap: 16px;
  }
}

.ranch-scene-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  min-height: 260px;
  max-height: 620px;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid rgba(111, 138, 99, 0.28);
  box-shadow: 0 8px 24px rgba(32, 62, 26, 0.08);
  background: #8cc57b;
  touch-action: none;
  user-select: none;
}

.ranch-scene-stage.is-compact {
  aspect-ratio: 16 / 11;
  max-height: 540px;
}

@media (max-width: 639px) {
  .ranch-scene-stage {
    aspect-ratio: 4 / 3;
    min-height: 230px;
  }
}

.ranch-scene-canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
}

.ranch-scene-canvas:active {
  cursor: grabbing;
}

.ranch-hud-pill {
  border-radius: 9999px;
  background: rgba(15, 23, 18, 0.56);
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 500;
  color: #ffffff;
  backdrop-filter: blur(6px);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
}

.ranch-hud-pill--focus {
  background: rgba(245, 158, 11, 0.92);
}

.ranch-hud-pill--sync {
  background: rgba(5, 150, 105, 0.88);
}

.ranch-hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  height: 32px;
  border-radius: 10px;
  background: rgba(15, 23, 18, 0.58);
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
  backdrop-filter: blur(6px);
  transition: background-color 0.15s ease, transform 0.1s ease;
}

.ranch-hud-btn:hover {
  background: rgba(15, 23, 18, 0.8);
}

.ranch-hud-btn--warn {
  background: rgba(217, 119, 6, 0.92);
}

.ranch-scene-inspector {
  border-radius: 16px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.26));
  background: var(--surface-1, #ffffff);
  padding: 14px;
  overflow: visible;
}

:global(.dark) .ranch-scene-inspector {
  background: var(--surface-1, rgba(31, 41, 55, 0.92));
}

.ranch-badge-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
}

.ranch-badge-icon--emerald {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.ranch-badge-icon--amber {
  background: rgba(245, 158, 11, 0.16);
  color: #d97706;
}

.ranch-kpi-tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-radius: 12px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.2));
  background: var(--surface-2, rgba(248, 250, 252, 0.8));
  padding: 8px 10px;
}

.ranch-kpi-tile__label {
  font-size: 11px;
  color: var(--text-3, #6b7280);
}

.ranch-kpi-tile__val {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-1, #111827);
  line-height: 1.2;
}

.ranch-pen-card {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
  border-radius: 12px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.22));
  background: var(--surface-2, rgba(248, 250, 252, 0.65));
  padding: 10px;
  transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.ranch-pen-card:hover {
  border-color: rgba(16, 185, 129, 0.55);
  box-shadow: 0 3px 10px rgba(16, 185, 129, 0.08);
}

.ranch-row-card {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  border-radius: 11px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.2));
  background: var(--surface-2, rgba(248, 250, 252, 0.65));
  padding: 7px 10px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.ranch-row-card:hover {
  border-color: rgba(16, 185, 129, 0.55);
}

.ranch-track {
  height: 6px;
  width: 100%;
  overflow: hidden;
  border-radius: 9999px;
  background: rgba(148, 163, 184, 0.2);
}

.ranch-track__fill {
  height: 100%;
  border-radius: 9999px;
  transition: width 0.25s ease;
}

.ranch-track__fill--emerald {
  background: linear-gradient(90deg, #34d399, #059669);
}

.ranch-track__fill--amber {
  background: linear-gradient(90deg, #fbbf24, #d97706);
}

.ranch-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 8px;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-2, #4b5563);
  transition: background-color 0.15s ease, color 0.15s ease;
}

.ranch-back-btn:hover {
  background: rgba(148, 163, 184, 0.14);
  color: var(--text-1, #111827);
}

.ranch-icon-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: var(--text-3, #6b7280);
  transition: background-color 0.15s ease, color 0.15s ease;
}

.ranch-icon-close:hover {
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-1, #111827);
}

.ranch-profile-card {
  display: flex;
  align-items: center;
  gap: 12px;
  border-radius: 14px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.2));
  background: var(--surface-2, rgba(248, 250, 252, 0.72));
  padding: 10px 12px;
}

.ranch-avatar-box {
  display: flex;
  height: 56px;
  width: 56px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(236, 253, 245, 0.9), rgba(254, 243, 199, 0.65));
  border: 1px solid rgba(16, 185, 129, 0.16);
}

.ranch-sub-card {
  border-radius: 12px;
  border: 1px solid var(--surface-border, rgba(148, 163, 184, 0.2));
  background: var(--surface-2, rgba(248, 250, 252, 0.65));
  padding: 10px 12px;
}

.ranch-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 11px;
  border: 1px solid transparent;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}

.ranch-action-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.ranch-action-btn--default {
  border-color: var(--surface-border, rgba(148, 163, 184, 0.28));
  background: var(--surface-1, #ffffff);
  color: var(--text-1, #1f2937);
}

.ranch-action-btn--default:hover:not(:disabled) {
  border-color: rgba(16, 185, 129, 0.55);
  background: rgba(16, 185, 129, 0.06);
}

.ranch-action-btn--danger {
  border-color: rgba(239, 68, 68, 0.35);
  background: rgba(254, 242, 242, 0.7);
  color: #dc2626;
}

.ranch-action-btn--danger:hover:not(:disabled) {
  background: rgba(254, 226, 226, 0.9);
}

.ranch-stroke-btn {
  display: inline-flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 12px;
  background: linear-gradient(135deg, #f472b6, #ec4899);
  padding: 10px 14px;
  font-size: 13px;
  font-weight: 600;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(236, 72, 153, 0.22);
  transition: opacity 0.15s ease, filter 0.15s ease;
}

.ranch-stroke-btn:hover:not(:disabled) {
  filter: brightness(1.04);
}

.ranch-stroke-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
  box-shadow: none;
}

.ranch-claim-btn {
  display: inline-flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 12px;
  background: linear-gradient(135deg, #f59e0b, #d97706);
  padding: 10px 14px;
  font-size: 13px;
  font-weight: 600;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(217, 119, 6, 0.24);
  transition: opacity 0.15s ease, filter 0.15s ease;
}

.ranch-claim-btn:hover:not(:disabled) {
  filter: brightness(1.05);
}

.ranch-claim-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
  box-shadow: none;
}

.ranch-friend-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 11px;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  transition: background-color 0.15s ease, opacity 0.15s ease;
}

.ranch-friend-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.ranch-friend-btn--amber {
  background: rgba(254, 243, 199, 0.9);
  color: #92400e;
}

.ranch-friend-btn--amber:hover:not(:disabled) {
  background: rgba(253, 230, 138, 0.95);
}

.ranch-friend-btn--sky {
  background: rgba(224, 242, 254, 0.9);
  color: #0369a1;
}

.ranch-friend-btn--sky:hover:not(:disabled) {
  background: rgba(186, 230, 253, 0.95);
}

.ranch-friend-btn--emerald {
  background: rgba(209, 250, 229, 0.9);
  color: #047857;
}

.ranch-friend-btn--emerald:hover:not(:disabled) {
  background: rgba(167, 243, 208, 0.95);
}

.ranch-friend-btn--danger {
  border: 1px solid rgba(248, 113, 113, 0.45);
  background: rgba(254, 242, 242, 0.75);
  color: #dc2626;
}

.ranch-friend-btn--danger:hover:not(:disabled) {
  background: rgba(254, 226, 226, 0.95);
}
</style>
