/**
 * Spine 3.8 Canvas 2D 运行时封装与共享坐标数学（零 Vue / Pinia / 业务依赖）。
 *
 * 坐标系说明：
 * - 官方 Spine 骨骼世界坐标为 Y 轴向上（原点在角色脚底地面基准，头顶位于 y > 0）。
 * - HTML5 Canvas 2D 坐标系为 Y 轴向下。
 * - 绘制时通过 `computeCharacterScreenTransform` / `applyCharacterCanvasTransform` 对 Y 轴取反，
 *   并将 `(bodyCenterX, 0)` 严格锚定到屏幕 `(anchorX, anchorY)`，头顶位于屏幕更小 y 值处（头在上脚在下）。
 * - 水平翻转统一以 `bodyCenterX` 为对称轴由绘制变换中的 `flipX` 控制（`skeleton.scaleX` 保持 1），
 *   确保左右翻转时人物重心不发生水平跳移。
 */

export type FacingDirection = 1 | 2 | 3 | 4

export interface DirectionAnimationMapping {
  animName: string
  animSuffix: 'F' | 'B'
  scaleX: 1 | -1
  flipX: boolean
}

export interface CharacterScreenTransform {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
  transformPoint: (skeletonX: number, skeletonY: number) => { x: number, y: number }
}

export interface SkeletonIdleBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
  boneHeight: number
  bodyCenterX: number
  topY: number
}

/** 官方人形角色相对墙面高度的目标视觉占比（墙高约 155px 时人物约 108px） */
export const CHAR_HEIGHT_TO_WALL_RATIO = 0.70

/** 默认安全角色白名单（不含已损毁的 flowerbasket_10001） */
export const DEFAULT_VALID_SPINE_ROLES: ReadonlySet<string> = new Set([
  'main_characterM',
  'main_characterF',
  'chefM_001',
  'chefM_002',
  'chef_onlywok',
  'waiterF_001',
  'waiterF_002',
  'guardM_001',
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
  'flowerbasket_20001',
  'flowerbasket_20002',
  'flowerbasket_effect',
])

const ROLE_GROUP_FALLBACK: Record<string, string> = {
  owner: 'main_characterM',
  learner: 'main_characterF',
  chef: 'chefM_001',
  waiter: 'waiterF_001',
  guard: 'guardM_001',
  customer: 'customerF_001',
  passerby: 'customerM_001',
  social: 'flowerbasket_20001',
}

/**
 * 严格对齐官方 `RSTStateActions.json` 的 4 方向等距朝向映射：
 * - 1 (右上 / 朝右后): *B, scaleX = +1 (flipX = false)
 * - 2 (右下 / 朝右前): *F, scaleX = -1 (flipX = true)
 * - 3 (左下 / 朝左前): *F, scaleX = +1 (flipX = false)
 * - 4 (左上 / 朝左后): *B, scaleX = -1 (flipX = true)
 */
export function resolveDirectionAnimation(
  actionPrefix: string,
  dir: FacingDirection,
): DirectionAnimationMapping {
  const isBack = dir === 1 || dir === 4
  const flipX = dir === 2 || dir === 4
  const animSuffix: 'F' | 'B' = isBack ? 'B' : 'F'
  const scaleX: 1 | -1 = flipX ? -1 : 1
  return {
    animName: `${actionPrefix}${animSuffix}`,
    animSuffix,
    scaleX,
    flipX,
  }
}

/**
 * 纯数学变换（无 DOM 依赖，便于单元测试验证头在上脚在下与翻转对称性）：
 * 将 Spine 骨骼局部点 (sx, sy) 映射到 Canvas 屏幕坐标 (screenX, screenY)，
 * 且保证骨骼 `(centerOffsetX, 0)` 精确落点在 `(anchorX, anchorY)`，
 * `flipX` 以 `centerOffsetX` 为对称轴翻转而不产生水平跳移。
 */
export function computeCharacterScreenTransform(
  anchorX: number,
  anchorY: number,
  scale: number,
  flipX: boolean,
  centerOffsetX = 0,
): CharacterScreenTransform {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const safeCenter = Number.isFinite(centerOffsetX) ? centerOffsetX : 0
  const a = flipX ? -safeScale : safeScale
  const b = 0
  const c = 0
  const d = -safeScale
  const e = anchorX - a * safeCenter
  const f = anchorY
  return {
    a,
    b,
    c,
    d,
    e,
    f,
    transformPoint(skeletonX: number, skeletonY: number) {
      return {
        x: a * skeletonX + c * skeletonY + e,
        y: b * skeletonX + d * skeletonY + f,
      }
    },
  }
}

/**
 * 根据墙面高度与骨骼真实 `boneHeight` 计算归一化绘制缩放比。
 */
export function computeCharacterScaleForWall(
  wallH: number,
  boneHeight: number,
  ratio = CHAR_HEIGHT_TO_WALL_RATIO,
): number {
  const safeWallH = Number.isFinite(wallH) && wallH > 0 ? wallH : 155
  const safeBoneH = Number.isFinite(boneHeight) && boneHeight >= 60 ? boneHeight : 295
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : CHAR_HEIGHT_TO_WALL_RATIO
  return (safeWallH * safeRatio) / safeBoneH
}

const COMPOSITE_CHARACTER_ROLES: ReadonlySet<string> = new Set([
  'main_characterM',
  'main_characterF',
])

const COMPOSITE_OVERLAY_SKINS: ReadonlySet<string> = new Set([
  'chef',
  'waiter',
  'guard',
  'clo00',
])

const compositeSkinCache = new WeakMap<object, Map<string, any>>()

function toSkinList(skinNames?: ReadonlySet<string> | readonly string[]): string[] {
  if (!skinNames)
    return []
  return skinNames instanceof Set ? [...skinNames] : [...skinNames]
}

/**
 * 判断骨骼是否为多皮肤叠加型主角（`main_characterM` / `main_characterF`，
 * 或皮肤列表同时包含基础服饰 `clo01` 与职业配饰 `chef`）。
 */
export function isCompositeCharacterSkeleton(
  role: string,
  skinNames?: ReadonlySet<string> | readonly string[],
): boolean {
  if (COMPOSITE_CHARACTER_ROLES.has(role))
    return true
  const list = toSkinList(skinNames)
  return list.includes('clo01') && list.includes('chef')
}

/**
 * 将角色皮肤名解析为需要按序叠加的 Spine 皮肤列表：
 * - 主角（`main_characterM` / `main_characterF`）永远以 `clo01` 作为完整身体/头发/裤装底座，
 *   严禁以裸 `default` 作为最终皮肤；职业/变体配饰叠加在 `clo01` 之上；
 * - 其余 NPC 骨骼保持单皮肤（默认 `default`）。
 */
export function resolveCompositeSkinNames(
  role: string,
  skinName?: string | null,
  availableSkinNames?: ReadonlySet<string> | readonly string[],
): string[] {
  const availList = toSkinList(availableSkinNames)
  const hasSkin = (name: string) => (availList.length === 0 ? true : availList.includes(name))
  const raw = String(skinName ?? '').trim()

  if (isCompositeCharacterSkeleton(role, availableSkinNames)) {
    let desired: string[]
    if (!raw || raw === 'default' || raw === 'clo01') {
      desired = ['clo01']
    }
    else if (COMPOSITE_OVERLAY_SKINS.has(raw)) {
      desired = ['clo01', raw]
    }
    else {
      desired = ['clo01']
    }
    const filtered = desired.filter(hasSkin)
    if (filtered.length > 0)
      return filtered
    if (hasSkin('clo01'))
      return ['clo01']
    if (hasSkin('default'))
      return ['default']
    return availList.length > 0 ? [availList[0]!] : ['clo01']
  }

  const target = raw || 'default'
  if (hasSkin(target))
    return [target]
  if (hasSkin('default'))
    return ['default']
  return availList.length > 0 ? [availList[0]!] : ['default']
}

/**
 * 将解析后的单皮肤或组合皮肤应用到 Spine `Skeleton`（按 `skeletonData` 缓存组合 `spine.Skin`，
 * 避免每帧重复 new Skin），并在切换后调用 `setSlotsToSetupPose()` 立即生效。
 */
export function applySpineSkinToSkeleton(
  skeleton: any,
  spine: any,
  role: string,
  skinName?: string | null,
  availableSkinNames?: ReadonlySet<string> | readonly string[],
): { cacheKey: string, skinNames: string[] } {
  const skeletonData = skeleton?.data
  const avail = availableSkinNames ?? (Array.isArray(skeletonData?.skins)
    ? skeletonData.skins.map((s: any) => String(s?.name || ''))
    : undefined)
  const resolved = resolveCompositeSkinNames(role, skinName, avail)
  const cacheKey = resolved.join('+')

  if (resolved.length === 1) {
    const single = skeletonData?.findSkin?.(resolved[0])
    if (single) {
      skeleton.setSkin(single)
    }
  }
  else if (resolved.length > 1 && skeletonData) {
    let cacheForData = compositeSkinCache.get(skeletonData)
    if (!cacheForData) {
      cacheForData = new Map<string, any>()
      compositeSkinCache.set(skeletonData, cacheForData)
    }
    let combined = cacheForData.get(cacheKey)
    if (!combined) {
      combined = new spine.Skin(`combo:${cacheKey}`)
      for (const name of resolved) {
        const subSkin = skeletonData.findSkin?.(name)
        if (subSkin) {
          combined.addSkin(subSkin)
        }
      }
      cacheForData.set(cacheKey, combined)
    }
    skeleton.setSkin(combined)
  }

  skeleton?.setSlotsToSetupPose?.()
  return { cacheKey, skinNames: resolved }
}

/**
 * 白名单校验角色名与皮肤名：
 * - 拒绝损坏或未知骨骼（如 `flowerbasket_10001`），按角色组回退到有效角色；
 * - 主角骨骼规范化为 `clo01`（或有效配饰皮肤名），禁止返回裸 `default`；
 * - 确保 NPC 骨骼只使用其支持的皮肤（如 `default`），避免传入不存在皮肤导致附件清空。
 */
export function resolveSafeRoleAndSkin(
  candidateRole: string,
  candidateSkin: string,
  roleGroup: string,
  manifestRoles?: ReadonlySet<string> | readonly string[],
  manifestSkinsByRole?: ReadonlyMap<string, ReadonlySet<string> | readonly string[]> | Record<string, readonly string[]>,
): { role: string, skin: string } {
  const hasRole = (r: string) => {
    if (!r)
      return false
    if (manifestRoles) {
      return manifestRoles instanceof Set
        ? manifestRoles.has(r)
        : (manifestRoles as readonly string[]).includes(r)
    }
    return DEFAULT_VALID_SPINE_ROLES.has(r)
  }

  let role = hasRole(candidateRole) ? candidateRole : (ROLE_GROUP_FALLBACK[roleGroup] || 'customerF_001')
  if (!hasRole(role)) {
    if (manifestRoles) {
      const first = manifestRoles instanceof Set
        ? manifestRoles.values().next().value
        : (manifestRoles as readonly string[])[0]
      if (first)
        role = first
    }
    else {
      role = 'customerF_001'
    }
  }

  const manifestSkins = manifestSkinsByRole
    ? (manifestSkinsByRole instanceof Map
        ? manifestSkinsByRole.get(role)
        : (manifestSkinsByRole as Record<string, readonly string[]>)[role])
    : undefined
  const skinList = toSkinList(manifestSkins)

  let skin = String(candidateSkin || '').trim()
  if (isCompositeCharacterSkeleton(role, skinList)) {
    if (!skin || skin === 'default' || skin === 'clo01') {
      skin = 'clo01'
    }
    else if (!COMPOSITE_OVERLAY_SKINS.has(skin)) {
      skin = 'clo01'
    }
    if (skinList.length > 0 && !skinList.includes(skin)) {
      skin = skinList.includes('clo01') ? 'clo01' : (skinList.includes('default') ? 'default' : skinList[0]!)
    }
  }
  else if (skinList.length > 0) {
    if (!skin || !skinList.includes(skin)) {
      skin = skinList.includes('default') ? 'default' : skinList[0]!
    }
  }
  else {
    skin = 'default'
  }

  return { role, skin }
}

export function applyCharacterCanvasTransform(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  anchorY: number,
  scale: number,
  flipX: boolean,
  centerOffsetX = 0,
): void {
  const t = computeCharacterScreenTransform(anchorX, anchorY, scale, flipX, centerOffsetX)
  ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f)
}

export interface LoadedSpineAsset {
  role: string
  skeletonData: any
  animationNames: string[]
  skinNames: string[]
  boneHeight: number
  bodyCenterX: number
  approxHeadHeight: number
}

export interface SpineActorInstance {
  role: string
  spine: any
  skeleton: any
  state: any
  currentAnim: string
  currentSkin: string
  animationNames: Set<string>
  skinNames: Set<string>
  boneHeight: number
  bodyCenterX: number
  approxHeadHeight: number
}

let spineRuntimePromise: Promise<any> | null = null
const assetCache = new Map<string, LoadedSpineAsset>()
const inflightLoads = new Map<string, Promise<LoadedSpineAsset>>()

async function getSpineRuntime(): Promise<any> {
  if (!spineRuntimePromise) {
    spineRuntimePromise = import('../vendor/spine3.8/spine38.esm.js').then(mod => mod.spine)
  }
  return spineRuntimePromise
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Failed to load Spine texture: ${src}`))
    img.src = src
  })
}

function extractAtlasPageNames(atlasText: string): string[] {
  const pages: string[] = []
  const lines = atlasText.split(/\r\n|\r|\n/)
  let expectPage = true
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      expectPage = true
      continue
    }
    if (expectPage && !line.includes(':')) {
      pages.push(line)
      expectPage = false
    }
  }
  return pages
}

function estimateHeadHeightFallback(skeletonData: any): number {
  const bones = Array.isArray(skeletonData?.bones) ? skeletonData.bones : []
  let maxY = 0
  const worldY = new Map<string, number>()
  for (const b of bones) {
    const parentY = b.parent ? (worldY.get(b.parent.name) || 0) : 0
    const y = parentY + Number(b.y || 0)
    worldY.set(b.name, y)
    if (y > maxY)
      maxY = y
  }
  const dataH = Number(skeletonData?.height || 0)
  const est = Math.max(maxY * 1.15, dataH * 0.85, 220)
  return Math.min(Math.max(est, 120), 420)
}

/**
 * 采样骨骼在 `idleF` 第 0 帧（若无则取首个动画/setup pose）的真实附件世界顶点边界，
 * 过滤 0x0 占位空区域，返回 `boneHeight = maxY - minY` 与 `bodyCenterX = (minX + maxX) / 2`。
 */
export function measureSkeletonIdleBounds(skeletonData: any, spine: any): SkeletonIdleBounds {
  const fallbackH = estimateHeadHeightFallback(skeletonData)
  try {
    const skeleton = new spine.Skeleton(skeletonData)
    const skinNames = Array.isArray(skeletonData?.skins)
      ? skeletonData.skins.map((s: any) => String(s?.name || ''))
      : []
    applySpineSkinToSkeleton(skeleton, spine, '', 'default', skinNames)
    skeleton.setToSetupPose()

    const anims = Array.isArray(skeletonData?.animations) ? skeletonData.animations : []
    const idleAnim = anims.find((a: any) => a?.name === 'idleF')
      || anims.find((a: any) => a?.name === 'loop')
      || anims[0]
    if (idleAnim) {
      const stateData = new spine.AnimationStateData(skeletonData)
      const state = new spine.AnimationState(stateData)
      state.setAnimation(0, idleAnim.name, true)
      state.update(0)
      state.apply(skeleton)
    }
    skeleton.x = 0
    skeleton.y = 0
    skeleton.scaleX = 1
    skeleton.scaleY = 1
    skeleton.updateWorldTransform()

    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    const drawOrder = Array.isArray(skeleton.drawOrder) ? skeleton.drawOrder : []
    for (const slot of drawOrder) {
      const attachment = slot?.getAttachment?.()
      if (!attachment)
        continue
      const region = attachment.region
      if (!region || (Number(region.width || 0) <= 0 && Number(region.height || 0) <= 0))
        continue

      if (attachment instanceof spine.RegionAttachment) {
        const verts = new Float32Array(8)
        attachment.computeWorldVertices(slot.bone, verts, 0, 2)
        for (let i = 0; i < 8; i += 2) {
          const vx = verts[i]!
          const vy = verts[i + 1]!
          if (vx < minX)
            minX = vx
          if (vx > maxX)
            maxX = vx
          if (vy < minY)
            minY = vy
          if (vy > maxY)
            maxY = vy
        }
      }
      else if (attachment instanceof spine.MeshAttachment) {
        const len = Number(attachment.worldVerticesLength || 0)
        if (len >= 4) {
          const verts = new Float32Array(len)
          attachment.computeWorldVertices(slot, 0, len, verts, 0, 2)
          for (let i = 0; i < len; i += 2) {
            const vx = verts[i]!
            const vy = verts[i + 1]!
            if (vx < minX)
              minX = vx
            if (vx > maxX)
              maxX = vx
            if (vy < minY)
              minY = vy
            if (vy > maxY)
              maxY = vy
          }
        }
      }
    }

    if (Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY)) {
      const boneHeight = Math.max(60, maxY - minY)
      const bodyCenterX = (minX + maxX) / 2
      return {
        minX,
        maxX,
        minY,
        maxY,
        boneHeight,
        bodyCenterX,
        topY: maxY,
      }
    }
  }
  catch {
    // 回退到 setup pose 估算值
  }

  return {
    minX: -60,
    maxX: 60,
    minY: 0,
    maxY: fallbackH,
    boneHeight: fallbackH,
    bodyCenterX: 0,
    topY: fallbackH,
  }
}

/**
 * 浏览器端按角色名懒加载 Spine 3.8 骨骼与贴图（带并发请求去重与内存缓存）。
 */
export async function loadSpineAsset(
  role: string,
  baseUrl = '/restaurant-assets/spines',
): Promise<LoadedSpineAsset> {
  const cacheKey = `${baseUrl}/${role}`
  const cached = assetCache.get(cacheKey)
  if (cached)
    return cached

  const pending = inflightLoads.get(cacheKey)
  if (pending)
    return pending

  const task = (async (): Promise<LoadedSpineAsset> => {
    const spine = await getSpineRuntime()
    const roleDir = `${baseUrl}/${role}`
    const [atlasRes, skelRes] = await Promise.all([
      fetch(`${roleDir}/${role}.atlas`),
      fetch(`${roleDir}/${role}.skel`),
    ])
    if (!atlasRes.ok)
      throw new Error(`Failed to fetch atlas for ${role}: HTTP ${atlasRes.status}`)
    if (!skelRes.ok)
      throw new Error(`Failed to fetch skel for ${role}: HTTP ${skelRes.status}`)

    const [atlasText, skelArrayBuffer] = await Promise.all([
      atlasRes.text(),
      skelRes.arrayBuffer(),
    ])

    const pageNames = extractAtlasPageNames(atlasText)
    const imageMap = new Map<string, HTMLImageElement>()
    await Promise.all(
      pageNames.map(async (pageName) => {
        const img = await loadHtmlImage(`${roleDir}/${pageName}`)
        imageMap.set(pageName, img)
      }),
    )

    class HtmlImageTexture extends spine.Texture {
      width: number
      height: number
      constructor(image: HTMLImageElement) {
        super(image)
        this.width = image.naturalWidth || image.width || 1
        this.height = image.naturalHeight || image.height || 1
      }

      setFilters() {}
      setWraps() {}
      dispose() {}
    }

    // 兼容部分花篮骨骼引用的编辑器占位图（如 BG_03_3 / img_huabn_1_2），返回空纹理跳过绘制而不抛错
    class LenientAtlasAttachmentLoader extends spine.AtlasAttachmentLoader {
      _atlas: any
      constructor(atlas: any) {
        super(atlas)
        this._atlas = atlas
      }

      _makeEmptyRegion() {
        const r = new spine.TextureAtlasRegion()
        r.page = this._atlas.pages[0]
        r.texture = { getImage: () => null }
        r.renderObject = r
        r.width = 0
        r.height = 0
        r.originalWidth = 0
        r.originalHeight = 0
        return r
      }

      newRegionAttachment(skin: any, name: string, regionPath: string) {
        if (!this._atlas.findRegion(regionPath)) {
          const dummy = new spine.RegionAttachment(name)
          dummy.setRegion(this._makeEmptyRegion())
          return dummy
        }
        return super.newRegionAttachment(skin, name, regionPath)
      }

      newMeshAttachment(skin: any, name: string, regionPath: string) {
        if (!this._atlas.findRegion(regionPath)) {
          const dummy = new spine.MeshAttachment(name)
          dummy.region = this._makeEmptyRegion()
          return dummy
        }
        return super.newMeshAttachment(skin, name, regionPath)
      }
    }

    const atlas = new spine.TextureAtlas(atlasText, (pageName: string) => {
      const img = imageMap.get(pageName) || imageMap.values().next().value
      if (!img)
        throw new Error(`Missing texture image for page "${pageName}" of ${role}`)
      return new HtmlImageTexture(img)
    })
    const loader = new LenientAtlasAttachmentLoader(atlas)
    const binary = new spine.SkeletonBinary(loader)
    const skelBytes = new Uint8Array(skelArrayBuffer)
    const skeletonData = binary.readSkeletonData(skelBytes)
    const bounds = measureSkeletonIdleBounds(skeletonData, spine)

    const loaded: LoadedSpineAsset = {
      role,
      skeletonData,
      animationNames: skeletonData.animations.map((a: any) => String(a.name)),
      skinNames: skeletonData.skins.map((s: any) => String(s.name)),
      boneHeight: bounds.boneHeight,
      bodyCenterX: bounds.bodyCenterX,
      approxHeadHeight: Math.min(Math.max(bounds.topY > 60 ? bounds.topY : bounds.boneHeight, 120), 420),
    }
    assetCache.set(cacheKey, loaded)
    return loaded
  })()

  inflightLoads.set(cacheKey, task)
  try {
    return await task
  }
  finally {
    inflightLoads.delete(cacheKey)
  }
}

export async function createSpineActorInstance(
  asset: LoadedSpineAsset,
  initialSkin = 'default',
  initialAnim = '',
  loop = true,
): Promise<SpineActorInstance> {
  const spine = await getSpineRuntime()
  const skeleton = new spine.Skeleton(asset.skeletonData)
  const skinNames = new Set(asset.skinNames)
  const animationNames = new Set(asset.animationNames)

  const applied = applySpineSkinToSkeleton(skeleton, spine, asset.role, initialSkin, skinNames)
  skeleton.setToSetupPose()

  const stateData = new spine.AnimationStateData(asset.skeletonData)
  stateData.defaultMix = 0.16
  const state = new spine.AnimationState(stateData)

  const chosenAnim = (initialAnim && animationNames.has(initialAnim))
    ? initialAnim
    : (animationNames.has('idleF') ? 'idleF' : (asset.animationNames[0] || ''))
  if (chosenAnim) {
    state.setAnimation(0, chosenAnim, loop)
  }
  state.apply(skeleton)
  skeleton.updateWorldTransform()

  return {
    role: asset.role,
    spine,
    skeleton,
    state,
    currentAnim: chosenAnim,
    currentSkin: applied.cacheKey,
    animationNames,
    skinNames,
    boneHeight: asset.boneHeight,
    bodyCenterX: asset.bodyCenterX,
    approxHeadHeight: asset.approxHeadHeight,
  }
}

export function setSpineActorSkin(actor: SpineActorInstance, skinName: string): void {
  const resolved = resolveCompositeSkinNames(actor.role, skinName, actor.skinNames)
  const cacheKey = resolved.join('+')
  if (!cacheKey || actor.currentSkin === cacheKey)
    return
  const applied = applySpineSkinToSkeleton(actor.skeleton, actor.spine, actor.role, skinName, actor.skinNames)
  actor.currentSkin = applied.cacheKey
}

export function setSpineActorAnimation(
  actor: SpineActorInstance,
  preferredAnim: string,
  loop = true,
): void {
  let target = preferredAnim
  if (!actor.animationNames.has(target)) {
    if (actor.animationNames.has('idleF'))
      target = 'idleF'
    else if (actor.animationNames.has('loop'))
      target = 'loop'
    else
      target = [...actor.animationNames][0] || ''
  }
  if (!target || actor.currentAnim === target)
    return
  actor.state.setAnimation(0, target, loop)
  actor.currentAnim = target
}

export function stepSpineActor(actor: SpineActorInstance, dtSec: number): void {
  const clamped = Math.min(Math.max(dtSec, 0), 0.1)
  actor.state.update(clamped)
  actor.state.apply(actor.skeleton)
  actor.skeleton.x = 0
  actor.skeleton.y = 0
  actor.skeleton.scaleX = 1
  actor.skeleton.scaleY = 1
  actor.skeleton.updateWorldTransform()
}

export async function createSpineCanvasRenderer(ctx: CanvasRenderingContext2D): Promise<any> {
  const spine = await getSpineRuntime()
  const renderer = new spine.canvas.SkeletonRenderer(ctx)
  // 必须开启 triangleRendering，否则官方角色的 MeshAttachment 会被跳过导致缺衣少件
  renderer.triangleRendering = true
  return renderer
}

export function drawSpineActor(
  ctx: CanvasRenderingContext2D,
  renderer: any,
  actor: SpineActorInstance,
  anchorX: number,
  anchorY: number,
  scale: number,
  flipX: boolean,
  centerOffsetX?: number,
): void {
  const cx = centerOffsetX !== undefined ? centerOffsetX : (actor.bodyCenterX || 0)
  ctx.save()
  applyCharacterCanvasTransform(ctx, anchorX, anchorY, scale, flipX, cx)
  renderer.draw(actor.skeleton)
  ctx.restore()
}
