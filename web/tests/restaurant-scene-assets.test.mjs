import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  applySpineSkinToSkeleton,
  isCompositeCharacterSkeleton,
  measureSkeletonIdleBounds,
  resolveCompositeSkinNames,
} from '../src/scene-core/spine38.ts'
import { spine } from '../src/vendor/spine3.8/spine38.esm.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ASSETS_ROOT = path.resolve(__dirname, '../public/restaurant-assets')
const SPINE_MANIFEST_PATH = path.join(ASSETS_ROOT, 'spine-manifest.json')
const SCENE_MANIFEST_PATH = path.join(ASSETS_ROOT, 'scene-manifest.json')

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath)
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  }
}

function createMockCanvasContext() {
  let drawImageCalls = 0
  const ctx = {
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
      if (img && rest.length >= 2) {
        drawImageCalls++
      }
    },
    getDrawImageCalls() {
      return drawImageCalls
    },
    resetDrawImageCalls() {
      drawImageCalls = 0
    },
  }
  return ctx
}

test('spine-manifest.json excludes broken flowerbasket_10001, contains 23 valid roles, and matches bytes + sha256', () => {
  assert.ok(fs.existsSync(SPINE_MANIFEST_PATH), 'spine-manifest.json should exist')
  const manifest = JSON.parse(fs.readFileSync(SPINE_MANIFEST_PATH, 'utf8'))
  assert.equal(manifest.roles.length, 23, 'should contain exactly 23 valid spine roles')

  const roleMap = new Map(manifest.roles.map(r => [r.role, r]))
  assert.ok(!roleMap.has('flowerbasket_10001'), 'broken flowerbasket_10001 must be removed from manifest')
  assert.ok(!fs.existsSync(path.join(ASSETS_ROOT, 'spines/flowerbasket_10001')), 'broken flowerbasket_10001 directory must be deleted')

  const requiredRoles = [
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
  ]

  for (const roleName of requiredRoles) {
    const entry = roleMap.get(roleName)
    assert.ok(entry, `required spine role missing: ${roleName}`)
    assert.equal(entry.spineVersion, '3.8.99', `${roleName} spineVersion should be 3.8.99`)
  }

  for (const entry of manifest.roles) {
    const filesToCheck = [
      entry.files.skel,
      entry.files.atlas,
      ...(entry.files.textures || []),
    ]
    for (const f of filesToCheck) {
      const abs = path.join(ASSETS_ROOT, f.path)
      assert.ok(fs.existsSync(abs), `missing asset file: ${f.path}`)
      const actual = sha256File(abs)
      assert.equal(actual.bytes, f.bytes, `bytes mismatch for ${f.path}`)
      assert.equal(actual.sha256, f.sha256, `sha256 mismatch for ${f.path}`)
    }
  }
})

test('headless Spine 3.8 render smoke test: all 23 manifest roles parse, measure bounds, and emit drawImage calls', () => {
  const manifest = JSON.parse(fs.readFileSync(SPINE_MANIFEST_PATH, 'utf8'))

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

  const humanRoleRe = /^(?:main_character|chefM_|waiterF_|guardM_|customer[FM]_)/

  for (const entry of manifest.roles) {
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
    const skeletonData = binary.readSkeletonData(skelBytes)

    const bounds = measureSkeletonIdleBounds(skeletonData, spine)
    assert.ok(Number.isFinite(bounds.boneHeight) && bounds.boneHeight >= 60, `${entry.role} invalid boneHeight: ${bounds.boneHeight}`)
    if (humanRoleRe.test(entry.role)) {
      assert.ok(
        bounds.boneHeight >= 240 && bounds.boneHeight <= 360,
        `${entry.role} human boneHeight out of expected range 240..360: ${bounds.boneHeight}`,
      )
    }

    const ctx = createMockCanvasContext()
    const renderer = new spine.canvas.SkeletonRenderer(ctx)
    renderer.triangleRendering = true

    for (const skinName of entry.skins) {
      const skeleton = new spine.Skeleton(skeletonData)
      skeleton.setSkinByName(skinName)
      skeleton.setToSetupPose()
      const stateData = new spine.AnimationStateData(skeletonData)
      const state = new spine.AnimationState(stateData)

      let skinTotalDraws = 0
      for (const animName of entry.animations) {
        ctx.resetDrawImageCalls()
        state.setAnimation(0, animName, true)
        state.update(0.15)
        state.apply(skeleton)
        skeleton.updateWorldTransform()
        renderer.draw(skeleton)
        skinTotalDraws += ctx.getDrawImageCalls()
      }
      assert.ok(skinTotalDraws > 0, `${entry.role} skin="${skinName}" emitted 0 drawImage calls across all animations`)
    }
  }
})

test('scene-manifest.json files exist, include official trash:1..6 and broom, and match bytes + sha256', () => {
  assert.ok(fs.existsSync(SCENE_MANIFEST_PATH), 'scene-manifest.json should exist')
  const manifest = JSON.parse(fs.readFileSync(SCENE_MANIFEST_PATH, 'utf8'))
  const entries = manifest.entries || manifest.items || []
  assert.ok(Array.isArray(entries) && entries.length >= 19, 'scene-manifest should list static scene + trash + broom entries')

  const entryByKey = new Map(entries.map(item => [item.key, item]))
  const officialAtlasUrl = ['https://cdn-resource.nqf.qq.com', 'release/remote/rstRes/native/16/163748ef2.72eba.png'].join('/')
  const expectedTrashDims = {
    1: { width: 40, height: 49 },
    2: { width: 46, height: 50 },
    3: { width: 49, height: 42 },
    4: { width: 39, height: 49 },
    5: { width: 43, height: 48 },
    6: { width: 57, height: 56 },
  }

  for (let i = 1; i <= 6; i++) {
    const entry = entryByKey.get(`trash:${i}`)
    assert.ok(entry, `scene-manifest missing trash:${i}`)
    assert.ok(!entry.generatedFallback, `trash:${i} must not be generatedFallback`)
    assert.equal(entry.sourceUrl, officialAtlasUrl, `trash:${i} sourceUrl must match official rubbish atlas`)
    assert.ok(typeof entry.packUrl === 'string' && entry.packUrl.endsWith('.json'), `trash:${i} should record packUrl`)
    assert.equal(entry.width, expectedTrashDims[i].width, `trash:${i} width mismatch`)
    assert.equal(entry.height, expectedTrashDims[i].height, `trash:${i} height mismatch`)
    assert.ok(entry.bytes > 2000, `trash:${i} bytes should exceed 2000 (got ${entry.bytes})`)
  }

  const broom = entryByKey.get('broom')
  assert.ok(broom, 'scene-manifest missing broom entry')
  assert.ok(!broom.generatedFallback, 'broom must not be generatedFallback')
  assert.equal(broom.sourceUrl, officialAtlasUrl, 'broom sourceUrl must match official rubbish atlas')
  assert.ok(typeof broom.packUrl === 'string' && broom.packUrl.endsWith('.json'), 'broom should record packUrl')
  assert.equal(broom.width, 67, 'broom width should be 67')
  assert.equal(broom.height, 152, 'broom height should be 152')
  assert.ok(broom.bytes > 2000, `broom bytes should exceed 2000 (got ${broom.bytes})`)

  for (const item of entries) {
    const abs = path.join(ASSETS_ROOT, item.path)
    assert.ok(fs.existsSync(abs), `missing scene file: ${item.path}`)
    const actual = sha256File(abs)
    assert.equal(actual.bytes, item.bytes, `bytes mismatch for ${item.path}`)
    assert.equal(actual.sha256, item.sha256, `sha256 mismatch for ${item.path}`)
  }
})

test('main_characterM & main_characterF composite skins render full body/hair/legs and cache combined skins', () => {
  assert.equal(isCompositeCharacterSkeleton('main_characterM'), true)
  assert.equal(isCompositeCharacterSkeleton('main_characterF'), true)
  assert.equal(isCompositeCharacterSkeleton('chefM_001', ['default']), false)

  assert.deepEqual(resolveCompositeSkinNames('main_characterM', ''), ['clo01'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterM', 'default'), ['clo01'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterM', 'clo01'), ['clo01'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterM', 'chef'), ['clo01', 'chef'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterF', 'waiter'), ['clo01', 'waiter'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterF', 'guard'), ['clo01', 'guard'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterF', 'clo00'), ['clo01', 'clo00'])
  assert.deepEqual(resolveCompositeSkinNames('main_characterM', 'unknown_skin'), ['clo01'])
  assert.deepEqual(resolveCompositeSkinNames('chefM_001', 'default', ['default']), ['default'])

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

  const expectedCounts = {
    main_characterM: { clo01: 29, chef: 31, waiter: 30, guard: 30 },
    main_characterF: { clo01: 32, chef: 34, waiter: 33, guard: 33 },
  }

  for (const role of ['main_characterM', 'main_characterF']) {
    const roleDir = path.join(ASSETS_ROOT, 'spines', role)
    const atlasText = fs.readFileSync(path.join(roleDir, `${role}.atlas`), 'utf8')
    const atlas = new spine.TextureAtlas(atlasText, () => new MockTexture(512, 512))
    const loader = new spine.AtlasAttachmentLoader(atlas)
    const binary = new spine.SkeletonBinary(loader)
    const skelBuf = fs.readFileSync(path.join(roleDir, `${role}.skel`))
    const skelBytes = new Uint8Array(skelBuf.length)
    skelBytes.set(skelBuf)
    const skeletonData = binary.readSkeletonData(skelBytes)

    // 裸 default 仅 15 槽位，缺身体与头发
    const bareSkel = new spine.Skeleton(skeletonData)
    bareSkel.setSkinByName('default')
    bareSkel.setToSetupPose()
    const bareActiveSlots = bareSkel.slots.filter(s => Boolean(s.getAttachment()))
    assert.equal(bareActiveSlots.length, 15, `${role} bare default should have 15 active slots`)

    const bareCtx = createMockCanvasContext()
    const bareRenderer = new spine.canvas.SkeletonRenderer(bareCtx)
    bareRenderer.triangleRendering = true
    bareSkel.updateWorldTransform()
    bareRenderer.draw(bareSkel)
    const bareDraws = bareCtx.getDrawImageCalls()

    // 验证传入 default 也会自动映射到完整 clo01
    const defaultMappedSkel = new spine.Skeleton(skeletonData)
    const mappedRes = applySpineSkinToSkeleton(defaultMappedSkel, spine, role, 'default')
    assert.deepEqual(mappedRes.skinNames, ['clo01'])
    assert.equal(
      defaultMappedSkel.slots.filter(s => Boolean(s.getAttachment())).length,
      expectedCounts[role].clo01,
      `${role} default should resolve to full clo01 slots`,
    )

    for (const outfit of ['clo01', 'chef', 'waiter', 'guard']) {
      const skel = new spine.Skeleton(skeletonData)
      const applied = applySpineSkinToSkeleton(skel, spine, role, outfit)
      const activeSlots = skel.slots.filter(s => Boolean(s.getAttachment()))
      assert.equal(
        activeSlots.length,
        expectedCounts[role][outfit],
        `${role} outfit="${outfit}" active slot count mismatch`,
      )

      const names = activeSlots.map(s => String(s.data.name).toLowerCase())
      assert.ok(names.some(n => n.includes('body')), `${role} ${outfit} missing body slot`)
      assert.ok(names.some(n => n.includes('head')), `${role} ${outfit} missing head slot`)
      assert.ok(names.some(n => n.includes('hair')), `${role} ${outfit} missing hair slot`)
      assert.ok(
        names.some(n => n.includes('thigh') || n.includes('calf') || n.includes('foot')),
        `${role} ${outfit} missing legs/foot slot`,
      )

      if (outfit === 'chef') {
        const firstSkinObj = skel.skin
        applySpineSkinToSkeleton(skel, spine, role, 'chef')
        assert.equal(skel.skin, firstSkinObj, `${role} combo skin should be cached per skeletonData`)
        assert.deepEqual(applied.skinNames, ['clo01', 'chef'])

        const ctx = createMockCanvasContext()
        const renderer = new spine.canvas.SkeletonRenderer(ctx)
        renderer.triangleRendering = true
        skel.updateWorldTransform()
        renderer.draw(skel)
        assert.ok(
          ctx.getDrawImageCalls() > bareDraws,
          `${role} composite chef draws (${ctx.getDrawImageCalls()}) should exceed bare default (${bareDraws})`,
        )
      }
    }
  }
})
