import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  COLORFUL_SKIN_ANIMAL_IDS,
  isShineVariantRole,
  RANCH_BUBBLE_ICONS,
  RANCH_FALLBACK_ANIMAL_ROLE,
  RANCH_GRASS_MACHINE_ROLE,
  RANCH_MOSQUITO_ROLE,
  RANCH_STATIC_SPRITES,
  resolveAnimalSpineRole,
  resolveSafeRanchAnimation,
  resolveSceneSpineRoleByAppearance,
  SHINE_VARIANT_ANIMAL_IDS,
  SHINE_VARIANT_SUFFIXES,
  VALID_ANIMAL_SPINE_IDS,
  VALID_SHINE_VARIANT_ROLES,
} from '../src/components/ranch/scene/ranch-assets.ts'
import { spine } from '../src/vendor/spine3.8/spine38.esm.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_ROOT = path.resolve(__dirname, '../public')
const ASSETS_ROOT = path.join(PUBLIC_ROOT, 'ranch-assets')
const MANIFEST_PATH = path.join(ASSETS_ROOT, 'manifest.json')
const ANIMAL_CONFIG_PATH = path.resolve(__dirname, '../../core/src/gameConfig/ranch/MCAnimalConfig.json')

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath)
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  }
}

function createMockCanvasContext() {
  let drawImageCalls = 0
  return {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    clip() {},
    fill() {},
    stroke() {},
    translate() {},
    scale() {},
    rotate() {},
    transform() {},
    setTransform() {},
    drawImage(img, ...rest) {
      if (img && rest.length >= 2)
        drawImageCalls++
    },
    getDrawImageCalls() {
      return drawImageCalls
    },
    resetDrawImageCalls() {
      drawImageCalls = 0
    },
  }
}

test('ranch manifest.json contains 62 spines (36 base + 20 shine variants + 6 core), covers all MCAnimalConfig animals, and matches bytes + sha256', () => {
  const repoRoot = path.resolve(__dirname, '../..')
  for (const rel of [
    'web/public/ranch-assets/manifest.json',
    'web/public/ranch-assets/bubbles/',
    'web/public/ranch-assets/buildings/',
    'web/public/ranch-assets/hazards/',
    'web/public/ranch-assets/scene/',
    'web/public/ranch-assets/spines/',
  ]) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `missing asset path: ${rel}`)
  }
  assert.ok(fs.existsSync(MANIFEST_PATH), 'ranch-assets/manifest.json should exist')
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  assert.equal(manifest.version, 1)
  assert.equal(manifest.runtime, 'spine3.8')
  assert.equal(manifest.spineCount, 62)
  assert.equal(manifest.spines.length, 62)

  const spineMap = new Map(manifest.spines.map(entry => [entry.role, entry]))
  const animalConfig = JSON.parse(fs.readFileSync(ANIMAL_CONFIG_PATH, 'utf8'))
  const configIds = animalConfig.map(row => Number(row.id)).filter(id => id > 0)
  assert.equal(configIds.length, 36, 'MCAnimalConfig.json should define 36 animals')

  for (const id of configIds) {
    assert.ok(VALID_ANIMAL_SPINE_IDS.has(id), `VALID_ANIMAL_SPINE_IDS missing ${id}`)
    assert.ok(spineMap.has(String(id)), `manifest.json missing animal spine ${id}`)
  }

  for (const coreRole of [RANCH_FALLBACK_ANIMAL_ROLE, RANCH_MOSQUITO_ROLE, RANCH_GRASS_MACHINE_ROLE]) {
    assert.ok(spineMap.has(coreRole), `manifest.json missing core spine ${coreRole}`)
  }

  assert.equal(VALID_SHINE_VARIANT_ROLES.size, 20, 'should define 20 shine variant roles (4 animals x 5 suffixes)')
  for (const id of SHINE_VARIANT_ANIMAL_IDS) {
    for (const suffix of SHINE_VARIANT_SUFFIXES) {
      const variantRole = `${id}_${suffix}`
      const entry = spineMap.get(variantRole)
      assert.ok(entry, `manifest.json missing shine variant spine ${variantRole}`)
      assert.ok(entry.skins.includes('default'), `variant ${variantRole} should have default skin`)
      assert.ok(entry.animations.includes('idle_4'), `variant ${variantRole} should have idle_4 animation`)
      assert.ok(entry.animations.includes('walk_4'), `variant ${variantRole} should have walk_4 animation`)
    }
  }

  for (const entry of manifest.spines) {
    const filesToCheck = [
      entry.files.skel,
      entry.files.atlas,
      ...(entry.files.textures || []),
    ]
    for (const f of filesToCheck) {
      const abs = path.join(ASSETS_ROOT, f.path)
      assert.ok(fs.existsSync(abs), `missing spine asset file: ${f.path}`)
      const actual = sha256File(abs)
      assert.equal(actual.bytes, f.bytes, `bytes mismatch for ${f.path}`)
      assert.equal(actual.sha256, f.sha256, `sha256 mismatch for ${f.path}`)
    }
  }

  assert.equal(manifest.sprites.length, manifest.spriteCount)
  for (const item of manifest.sprites) {
    const abs = path.join(ASSETS_ROOT, item.path)
    assert.ok(fs.existsSync(abs), `missing sprite asset file: ${item.path}`)
    const actual = sha256File(abs)
    assert.equal(actual.bytes, item.bytes, `bytes mismatch for ${item.path}`)
    assert.equal(actual.sha256, item.sha256, `sha256 mismatch for ${item.path}`)
  }
})

test('all RANCH_STATIC_SPRITES and RANCH_BUBBLE_ICONS exist on disk under web/public', () => {
  for (const [key, urlPath] of Object.entries(RANCH_STATIC_SPRITES)) {
    const abs = path.join(PUBLIC_ROOT, urlPath.replace(/^\//, ''))
    assert.ok(fs.existsSync(abs), `missing RANCH_STATIC_SPRITES.${key}: ${urlPath}`)
  }
  for (const [key, urlPath] of Object.entries(RANCH_BUBBLE_ICONS)) {
    const abs = path.join(PUBLIC_ROOT, urlPath.replace(/^\//, ''))
    assert.ok(fs.existsSync(abs), `missing RANCH_BUBBLE_ICONS.${key}: ${urlPath}`)
  }
})

test('asset role/animation/appearance fallback helpers degrade safely', () => {
  assert.equal(resolveAnimalSpineRole(60001), '60001')
  assert.equal(resolveAnimalSpineRole(999999), RANCH_FALLBACK_ANIMAL_ROLE)
  assert.equal(resolveAnimalSpineRole(null), RANCH_FALLBACK_ANIMAL_ROLE)

  const anims = new Set(['idle_1', 'walk_1', 'hungry_1'])
  assert.equal(resolveSafeRanchAnimation(anims, 'walk_1', 1), 'walk_1')
  assert.equal(resolveSafeRanchAnimation(anims, 'idle_sp_3', 3), 'idle_1')

  assert.equal(resolveSceneSpineRoleByAppearance(60002, 'yellow'), '60002_yellow')
  assert.equal(resolveSceneSpineRoleByAppearance(60004, 'white'), '60004_white')
  assert.equal(resolveSceneSpineRoleByAppearance(60002, 'pink'), '60002')
  assert.equal(resolveSceneSpineRoleByAppearance(60001, 'yellow'), '60001')
  assert.equal(resolveSceneSpineRoleByAppearance(null, 'yellow'), RANCH_FALLBACK_ANIMAL_ROLE)
  assert.equal(resolveSceneSpineRoleByAppearance(60002, 'yellow', new Set(['60002'])), '60002')
  assert.equal(resolveSceneSpineRoleByAppearance(60002, 'yellow', new Set(['60002', '60002_yellow'])), '60002_yellow')
  assert.equal(isShineVariantRole('60002_yellow'), true)
  assert.equal(isShineVariantRole('60002'), false)
})

test('headless Spine 3.8 smoke render: all 36 animal roles + sheep/mosquito/grassmachine render with drawImage > 0', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  const spineMap = new Map(manifest.spines.map(entry => [entry.role, entry]))

  class MockTexture extends spine.Texture {
    constructor(width, height) {
      super({ width, height, naturalWidth: width, naturalHeight: height })
      this.width = width
      this.height = height
    }

    setFilters() {}
    setWraps() {}
    dispose() {}
  }

  class LenientAtlasAttachmentLoader extends spine.AtlasAttachmentLoader {
    constructor(atlas) {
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

    newRegionAttachment(skin, name, regionPath) {
      if (!this._atlas.findRegion(regionPath)) {
        const dummy = new spine.RegionAttachment(name)
        dummy.setRegion(this._makeEmptyRegion())
        return dummy
      }
      return super.newRegionAttachment(skin, name, regionPath)
    }

    newMeshAttachment(skin, name, regionPath) {
      if (!this._atlas.findRegion(regionPath)) {
        const dummy = new spine.MeshAttachment(name)
        dummy.region = this._makeEmptyRegion()
        return dummy
      }
      return super.newMeshAttachment(skin, name, regionPath)
    }
  }

  function loadRole(role) {
    const entry = spineMap.get(role)
    assert.ok(entry, `missing manifest entry for ${role}`)
    const skelPath = path.join(ASSETS_ROOT, entry.files.skel.path)
    const atlasPath = path.join(ASSETS_ROOT, entry.files.atlas.path)
    const texInfo = entry.files.textures?.[0] || { width: 512, height: 512 }
    const atlasText = fs.readFileSync(atlasPath, 'utf8')
    const atlas = new spine.TextureAtlas(atlasText, () => new MockTexture(texInfo.width || 512, texInfo.height || 512))
    const loader = new LenientAtlasAttachmentLoader(atlas)
    const binary = new spine.SkeletonBinary(loader)
    const skelBuf = fs.readFileSync(skelPath)
    const skelBytes = new Uint8Array(skelBuf.length)
    skelBytes.set(skelBuf)
    return { entry, skeletonData: binary.readSkeletonData(skelBytes) }
  }

  function renderCheck(role, skinName, animName) {
    const { skeletonData } = loadRole(role)
    const ctx = createMockCanvasContext()
    const renderer = new spine.canvas.SkeletonRenderer(ctx)
    renderer.triangleRendering = true
    const skeleton = new spine.Skeleton(skeletonData)
    skeleton.setSkinByName(skinName)
    skeleton.setToSetupPose()
    const state = new spine.AnimationState(new spine.AnimationStateData(skeletonData))
    state.setAnimation(0, animName, true)
    state.update(0.15)
    state.apply(skeleton)
    skeleton.updateWorldTransform()
    renderer.draw(skeleton)
    assert.ok(ctx.getDrawImageCalls() > 0, `${role} (${skinName}/${animName}) emitted 0 drawImage calls`)
  }

  for (const id of VALID_ANIMAL_SPINE_IDS) {
    const role = String(id)
    const entry = spineMap.get(role)
    const avail = new Set(entry.animations)
    for (const anim of ['idle_1', 'walk_1', 'hungry_1']) {
      const safeAnim = resolveSafeRanchAnimation(avail, anim, 1)
      renderCheck(role, 'default', safeAnim)
    }
    if (COLORFUL_SKIN_ANIMAL_IDS.has(id)) {
      assert.ok(entry.skins.includes('gold'), `colorful animal ${role} should have gold skin`)
      renderCheck(role, 'gold', resolveSafeRanchAnimation(avail, 'idle_1', 1))
    }
  }

  for (const variantRole of VALID_SHINE_VARIANT_ROLES) {
    renderCheck(variantRole, 'default', 'idle_4')
    renderCheck(variantRole, 'default', 'walk_4')
  }

  renderCheck(RANCH_FALLBACK_ANIMAL_ROLE, 'default', 'idle_1')
  renderCheck(RANCH_MOSQUITO_ROLE, 'default', 'loop')
  renderCheck(RANCH_GRASS_MACHINE_ROLE, 'default', 'idle_01')
})
