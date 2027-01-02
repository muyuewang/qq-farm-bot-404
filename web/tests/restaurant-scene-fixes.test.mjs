import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  resolveCountertopPart,
} from '../src/components/restaurant/scene/dish-layout.ts'
import {
  computeDoorCutoutPolygon,
  computeRoomBounds,
  RestaurantSceneSim,
  selectDoorFrameRect,
  shouldWheelZoom,
} from '../src/components/restaurant/scene/restaurant-sim.ts'
import { measureSkeletonIdleBounds } from '../src/scene-core/spine38.ts'
import {
  computeStreetBackgroundRect,
  OFFICIAL_WALL_HEIGHT_RATIO,
  projectIsoCell,
  resolveDecorRenderParts,
  STREET_BG_SHIFT_UP_Y_RATIO,
} from '../src/utils/restaurant-decor-skin.ts'
import { spine } from '../src/vendor/spine3.8/spine38.esm.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPINES_DIR = path.resolve(__dirname, '../public/restaurant-assets/spines')

function loadNodeSkeletonData(role) {
  const roleDir = path.join(SPINES_DIR, role)
  const atlasText = fs.readFileSync(path.join(roleDir, `${role}.atlas`), 'utf8')
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(roleDir, `${role}.skel`)))

  class DummyTexture extends spine.Texture {
    constructor() {
      super({ width: 512, height: 512 })
      this.width = 512
      this.height = 512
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

  const atlas = new spine.TextureAtlas(atlasText, () => new DummyTexture())
  const loader = new LenientAtlasAttachmentLoader(atlas)
  const binary = new spine.SkeletonBinary(loader)
  return binary.readSkeletonData(skelBytes)
}

function makeStandardVisit(overrides = {}) {
  return {
    gid: '40001',
    hostType: 0,
    info: { name: '食神小馆', level: 12, characterId: 1 },
    cuisineId: 1,
    cuisineName: '粤菜',
    decor: { score: 1800, level: 6 },
    expansion: { x: 2, y: 2, count: 2 },
    employees: [
      { id: 'c1', name: '王大厨', role: 1, roleName: '厨师', expired: false },
      { id: 'w1', name: '小李', role: 2, roleName: '服务员', expired: false },
    ],
    slots: [
      { slotId: 1, kind: 1, kindName: '主菜', active: true, dishId: 1901001, dishName: '白切鸡', dishIcon: '/restaurant-assets/dishes/1901001.png', stock: 80, maxStock: 80 },
      { slotId: 2, kind: 2, kindName: '配餐', active: true, dishId: 1900403, dishName: '柠檬茶', dishIcon: '/restaurant-assets/dishes/1900403.png', stock: 80, maxStock: 80 },
    ],
    layout: {
      layoutId: 1,
      placements: [
        { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 10, y: 2, direction: 1 } },
        { instanceId: 's1', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 6, direction: 1 } },
        { instanceId: 'c1', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 6, direction: 1 } },
        { instanceId: 'c2', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 8, direction: 1 } },
        { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 9, y: 5, direction: 1 } },
        { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 12, y: 5, direction: 2 } },
        { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 9, y: 9, direction: 3 } },
        { instanceId: 't4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 12, y: 9, direction: 4 } },
      ],
      covers: [],
    },
    learners: [],
    social: { canCleanTrash: false, trashes: [], socialItems: [] },
    ...overrides,
  }
}

test('Fix 1: chef_onlywok loads cleanly, exposes makeF_hand, and aligns world bones with chefM_001 at t=0.35s', () => {
  const wokData = loadNodeSkeletonData('chef_onlywok')
  const chefData = loadNodeSkeletonData('chefM_001')

  const wokAnims = wokData.animations.map(a => a.name)
  assert.ok(wokAnims.includes('makeF_hand'), `expected chef_onlywok to include makeF_hand, got [${wokAnims.join(', ')}]`)

  const wokBounds = measureSkeletonIdleBounds(wokData, spine)
  assert.ok(wokBounds.boneHeight > 0, `expected positive boneHeight for chef_onlywok, got ${wokBounds.boneHeight}`)

  const chefSkel = new spine.Skeleton(chefData)
  chefSkel.setToSetupPose()
  const chefState = new spine.AnimationState(new spine.AnimationStateData(chefData))
  chefState.setAnimation(0, 'makeF', true)
  chefState.update(0.35)
  chefState.apply(chefSkel)
  chefSkel.updateWorldTransform()

  const wokSkel = new spine.Skeleton(wokData)
  wokSkel.setToSetupPose()
  const wokState = new spine.AnimationState(new spine.AnimationStateData(wokData))
  wokState.setAnimation(0, 'makeF_hand', true)
  wokState.update(0.35)
  wokState.apply(wokSkel)
  wokSkel.updateWorldTransform()

  for (const boneName of ['bone', 'huo', 'bone48', 'zm']) {
    const chefBone = chefSkel.findBone(boneName)
    const wokBone = wokSkel.findBone(boneName)
    assert.ok(chefBone, `chefM_001 missing bone "${boneName}"`)
    assert.ok(wokBone, `chef_onlywok missing bone "${boneName}"`)
    const dx = Math.abs(chefBone.worldX - wokBone.worldX)
    const dy = Math.abs(chefBone.worldY - wokBone.worldY)
    const tol = boneName === 'zm' ? 0.01 : 0.2
    assert.ok(
      dx < tol && dy < tol,
      `bone "${boneName}" misaligned at t=0.35s: chef=(${chefBone.worldX}, ${chefBone.worldY}), wok=(${wokBone.worldX}, ${wokBone.worldY})`,
    )
  }

  // Verify cooking chef in simulation uses front-facing direction (2 or 3) so makeF + makeF_hand synchronize
  const sim = new RestaurantSceneSim(makeStandardVisit())
  let sawCookingChef = false
  for (let i = 0; i < 120; i++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    for (const actor of snap.actors) {
      if (actor.kind === 'chef' && actor.state === 'cook') {
        sawCookingChef = true
        assert.ok(
          actor.facingDir === 2 || actor.facingDir === 3,
          `cooking chef should face front (2 or 3) for makeF + makeF_hand, got facingDir=${actor.facingDir}`,
        )
      }
    }
  }
  assert.ok(sawCookingChef, 'expected chef to enter cook state')
})

test('Fix 2: counter dishes flow end-to-end (counter -> waiter pickup & carry -> table) with capacity cap', () => {
  const sim = new RestaurantSceneSim(makeStandardVisit())

  let sawCounterPositive = false
  let sawCounterDecreased = false
  let sawCarryWithDishImg = false
  let prevCounterCount = 0
  let prevCounterIds = new Set()
  const prevWaiterState = new Map()

  // Track lifecycle per tableId: appearedOnCounter -> removedFromCounter -> appearedOnTable
  const tableAppearedOnCounter = new Set()
  const tableRemovedFromCounter = new Set()
  const tableServedAfterCounter = new Set()

  for (let frame = 0; frame < 1800; frame++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    const counterDishes = snap.counterDishes || []

    if (counterDishes.length > 0)
      sawCounterPositive = true
    if (sawCounterPositive && counterDishes.length < prevCounterCount)
      sawCounterDecreased = true

    // Per-counter cap: at most 1 main + 1 drink, no duplicate keys
    const perCounter = new Map()
    const currentCounterIds = new Set()
    const currentCounterTables = new Set()
    for (const cd of counterDishes) {
      assert.equal(currentCounterIds.has(cd.id), false, `duplicate counterDish id ${cd.id}`)
      currentCounterIds.add(cd.id)
      currentCounterTables.add(cd.tableId)
      tableAppearedOnCounter.add(cd.tableId)

      const bucket = perCounter.get(cd.counterFurnitureId) || { main: 0, drink: 0 }
      if (cd.kind === 'main')
        bucket.main += 1
      else if (cd.kind === 'drink')
        bucket.drink += 1
      else
        assert.fail(`unexpected counterDish kind: ${String(cd.kind)}`)
      assert.ok(bucket.main <= 1, `counter ${cd.counterFurnitureId} exceeded 1 main dish (${bucket.main})`)
      assert.ok(bucket.drink <= 1, `counter ${cd.counterFurnitureId} exceeded 1 drink (${bucket.drink})`)
      perCounter.set(cd.counterFurnitureId, bucket)
    }

    for (const tableId of tableAppearedOnCounter) {
      if (!currentCounterTables.has(tableId))
        tableRemovedFromCounter.add(tableId)
    }

    for (const td of snap.tableDishes) {
      if (tableRemovedFromCounter.has(td.tableId))
        tableServedAfterCounter.add(td.tableId)
    }

    // Check waiter never enters carry empty-handed
    const removedCount = [...prevCounterIds].filter(id => !currentCounterIds.has(id)).length
    for (const actor of snap.actors) {
      if (actor.kind !== 'waiter')
        continue
      const prev = prevWaiterState.get(actor.id)
      if (actor.state === 'carry') {
        assert.ok(
          typeof actor.carryDishImg === 'string' && actor.carryDishImg.length > 0,
          `waiter ${actor.id} in carry state must carry carryDishImg`,
        )
        sawCarryWithDishImg = true
        if (prev && prev !== 'carry') {
          assert.ok(
            removedCount > 0,
            `frame=${frame} waiter ${actor.id} entered carry without removing any dish from counterDishes`,
          )
        }
      }
      prevWaiterState.set(actor.id, actor.state)
    }

    prevCounterCount = counterDishes.length
    prevCounterIds = currentCounterIds
  }

  assert.ok(sawCounterPositive, 'expected counterDishes to become > 0 during simulation')
  assert.ok(sawCounterDecreased, 'expected counterDishes to decrease when picked up by waiter')
  assert.ok(sawCarryWithDishImg, 'expected waiter to enter carry state with carryDishImg')
  assert.ok(
    tableServedAfterCounter.size >= 1,
    'expected at least one table dish to flow counterDishes -> picked up -> tableDishes',
  )
})

test('Fix 2 fallback: customers still reach eating without counter furniture or without waiters', () => {
  // Case A: No counter furniture
  const noCounterVisit = makeStandardVisit()
  noCounterVisit.layout.placements = noCounterVisit.layout.placements.filter(p => p.furnitureTypeCode !== 3)
  const simNoCounter = new RestaurantSceneSim(noCounterVisit)
  let eatingNoCounter = false
  for (let i = 0; i < 400; i++) {
    simNoCounter.step(0.05)
    const snap = simNoCounter.getSnapshot()
    if (snap.actors.some(a => a.kind === 'customer' && a.state === 'eat')) {
      eatingNoCounter = true
      break
    }
  }
  assert.ok(eatingNoCounter, 'customers should still reach eat state when layout has no counter furniture')

  // Case B: Explicit employees with chef only (no waiters)
  const noWaiterVisit = makeStandardVisit({
    employees: [
      { id: 'c1', name: '王大厨', role: 1, roleName: '厨师', expired: false },
    ],
  })
  const simNoWaiter = new RestaurantSceneSim(noWaiterVisit)
  let eatingNoWaiter = false
  for (let i = 0; i < 400; i++) {
    simNoWaiter.step(0.05)
    const snap = simNoWaiter.getSnapshot()
    if (snap.actors.some(a => a.kind === 'customer' && a.state === 'eat')) {
      eatingNoWaiter = true
      break
    }
  }
  assert.ok(eatingNoWaiter, 'customers should still reach eat state when there are no waiters')

  // resolveCountertopPart helper check
  const picked = resolveCountertopPart([
    { image: 'decor_01', layer: 'front', left: 0, top: 0, width: 220, height: 200 },
    { image: 'counter_0001', layer: 'back', left: 10, top: 12, width: 189, height: 175 },
  ])
  assert.ok(picked)
  assert.equal(picked.image, 'counter_0001')
  assert.equal(resolveCountertopPart([]), null)
})

test('Fix 3: owner stays strictly outside indoor floor on front-left and front-right lawn L-path over 3000 frames', () => {
  const sim = new RestaurantSceneSim(makeStandardVisit())
  const initSnap = sim.getSnapshot()
  const { minX, maxX, minY, maxY } = initSnap.bounds

  let visitedFrontLeft = false
  let visitedFrontRight = false

  for (let frame = 0; frame < 3000; frame++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    const owner = snap.actors.find(a => a.kind === 'owner')
    assert.ok(owner, `frame=${frame} owner actor missing`)

    const insideIndoor = owner.x >= minX && owner.x <= maxX && owner.y >= minY && owner.y <= maxY
    assert.equal(
      insideIndoor,
      false,
      `frame=${frame} owner entered indoor floor [${minX},${maxX}]x[${minY},${maxY}] at (${owner.x.toFixed(2)}, ${owner.y.toFixed(2)})`,
    )

    const inFrontLeftBand = owner.y >= maxY + 0.5 && owner.x >= minX && owner.x <= maxX + 1.6
    const inFrontRightBand = owner.x >= maxX + 0.5 && owner.y >= minY && owner.y <= maxY + 1.6
    assert.ok(
      inFrontLeftBand || inFrontRightBand,
      `frame=${frame} owner left outdoor front lawn L-band at (${owner.x.toFixed(2)}, ${owner.y.toFixed(2)})`,
    )

    if (owner.y >= maxY + 0.5 && owner.x <= maxX)
      visitedFrontLeft = true
    if (owner.x >= maxX + 0.5 && owner.y <= maxY)
      visitedFrontRight = true
  }

  assert.ok(visitedFrontLeft, 'owner should visit front-left lawn over 3000 frames')
  assert.ok(visitedFrontRight, 'owner should visit front-right lawn over 3000 frames')
})

test('Fix 4: street background draws at 1:1 official computeStreetBackgroundRect scale and anchor without overscan', () => {
  const canvasSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/restaurant/scene/RestaurantSceneCanvas.vue'),
    'utf8',
  )
  assert.doesNotMatch(canvasSrc, /computeStaticStreetBackgroundRect|STREET_BG_STATIC_OVERSCAN/)
  assert.match(
    canvasSrc,
    /ctx\.drawImage\(\s*bgImg,\s*bgRect\.left,\s*bgRect\.top,\s*bgRect\.width,\s*bgRect\.height\s*\)/,
    'RestaurantSceneCanvas should draw bgImg directly at official bgRect coordinates',
  )

  const STAGE_W = 1000
  const STAGE_H = 700
  const minFloor = 3
  const officialTileW = 218

  for (const size of [14, 26]) {
    const cols = size
    const rows = size
    const sumSpan = (cols - minFloor + 1) + (rows - minFloor + 1)
    const tw = Math.min(46, 940 / sumSpan, 650 / (sumSpan / 2 + OFFICIAL_WALL_HEIGHT_RATIO))
    const th = tw / 2
    const wallH = OFFICIAL_WALL_HEIGHT_RATIO * tw
    const grid = {
      cols,
      rows,
      mid: (2 * minFloor + cols + rows) / 2,
      cx: STAGE_W / 2 - ((cols - rows) / 2) * tw,
      cy: STAGE_H / 2 + wallH / 2 + 4,
      tw,
      th,
      wallH,
    }
    const bgRect = computeStreetBackgroundRect(grid, STAGE_W, STAGE_H)
    const expectedScale = grid.tw / (officialTileW / 2)
    assert.ok(
      Math.abs(bgRect.scale - expectedScale) < 1e-6,
      `room ${size}x${size}: expected scale=${expectedScale}, got ${bgRect.scale}`,
    )
    assert.ok(
      Math.abs(bgRect.width - 5000 * expectedScale) < 1e-4 && Math.abs(bgRect.height - 5000 * expectedScale) < 1e-4,
      `room ${size}x${size}: background dimensions must be 1:1 official scale`,
    )

    const anchorRatioX = (bgRect.anchorScreenX - bgRect.left) / bgRect.width
    const anchorRatioY = (bgRect.anchorScreenY - bgRect.top) / bgRect.height
    assert.ok(
      Math.abs(anchorRatioX - 0.5) < 0.005,
      `room ${size}x${size}: expected anchorRatioX ≈ 0.5, got ${anchorRatioX}`,
    )
    assert.ok(
      anchorRatioY >= 0.39 && anchorRatioY <= 0.42,
      `room ${size}x${size}: expected anchorRatioY in [0.39, 0.42], got ${anchorRatioY}`,
    )
  }
})

test('Fix 5: chef snapshot exposes stove furniture coordinates (stoveX/stoveY) deeper than chef cell for wok foreground sorting', () => {
  const visit = makeStandardVisit()
  const stoveFurniture = visit.layout.placements.find(p => p.furnitureTypeCode === 2)
  assert.ok(stoveFurniture, 'standard visit must include stove furniture')

  const sim = new RestaurantSceneSim(visit)
  sim.step(0.05)
  const snap = sim.getSnapshot()
  const chefs = snap.actors.filter(a => a.kind === 'chef')
  assert.ok(chefs.length >= 1, 'expected at least one chef actor')

  for (const chef of chefs) {
    assert.equal(typeof chef.stoveX, 'number', 'chef actor must expose numeric stoveX')
    assert.equal(typeof chef.stoveY, 'number', 'chef actor must expose numeric stoveY')
    assert.equal(chef.stoveX, stoveFurniture.pos.x, `expected chef.stoveX=${stoveFurniture.pos.x}, got ${chef.stoveX}`)
    assert.equal(chef.stoveY, stoveFurniture.pos.y, `expected chef.stoveY=${stoveFurniture.pos.y}, got ${chef.stoveY}`)
    assert.ok(
      chef.stoveX + chef.stoveY > chef.x + chef.y,
      `expected stove depth (${chef.stoveX + chef.stoveY}) > chef depth (${chef.x + chef.y})`,
    )
  }

  const canvasSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/restaurant/scene/RestaurantSceneCanvas.vue'),
    'utf8',
  )
  assert.match(canvasSrc, /id:\s*`\$\{a\.id\}__wok`/, 'wok should be pushed as an independent render task')
  assert.match(canvasSrc, /depth:\s*stoveDepth\s*\+\s*0\.004/, 'wok task depth should sort right above stove furniture')
})

test('Fix 6: door cutout aligns with resolved door_frame_0001 rect on right wall (180600010011) and left wall', () => {
  const STAGE_W = 1000
  const STAGE_H = 700
  const minFloor = 3

  const makeGrid = (bounds) => {
    const cols = Math.max(10, Math.min(26, bounds.maxX))
    const rows = Math.max(10, Math.min(26, bounds.maxY))
    const sumSpan = (cols - minFloor + 1) + (rows - minFloor + 1)
    const tw = Math.min(46, 940 / sumSpan, 650 / (sumSpan / 2 + OFFICIAL_WALL_HEIGHT_RATIO))
    const th = tw / 2
    const wallH = OFFICIAL_WALL_HEIGHT_RATIO * tw
    return {
      cols,
      rows,
      mid: (2 * minFloor + cols + rows) / 2,
      cx: STAGE_W / 2 - ((cols - rows) / 2) * tw,
      cy: STAGE_H / 2 + wallH / 2 + 4,
      tw,
      th,
      wallH,
    }
  }

  const rightDoor = {
    instanceId: 'door_right_11',
    baseId: 18060001,
    skinId: 180600010011,
    furnitureType: '门',
    furnitureTypeCode: 6,
    pos: { zoneId: 105, x: 10, y: 2, direction: 1 },
  }
  const rightBounds = computeRoomBounds({ expansion: { x: 2, y: 2 }, layout: { placements: [rightDoor] } })
  const rightGrid = makeGrid(rightBounds)
  const rightSprite = resolveDecorRenderParts(rightDoor, rightDoor.pos, rightGrid, STAGE_W, STAGE_H)
  assert.ok(rightSprite, 'right door sprite should resolve')
  const rightFrame = selectDoorFrameRect(rightSprite.parts)
  assert.ok(rightFrame, 'right door_frame rect should be selected')

  const rightCutout = computeDoorCutoutPolygon(rightBounds, rightGrid, projectIsoCell, rightFrame)
  const rightXs = rightCutout.polygon.map(p => p.x)
  const rightMinX = Math.min(...rightXs)
  const rightMaxX = Math.max(...rightXs)
  const rightCenterX = (rightMinX + rightMaxX) / 2
  const rightFrameCenterX = rightFrame.left + rightFrame.width / 2

  assert.ok(
    rightMinX >= rightFrame.left && rightMaxX <= rightFrame.left + rightFrame.width,
    `right cutout x [${rightMinX.toFixed(2)}, ${rightMaxX.toFixed(2)}] must stay within door_frame [${rightFrame.left.toFixed(2)}, ${(rightFrame.left + rightFrame.width).toFixed(2)}]`,
  )
  assert.ok(
    Math.abs(rightCenterX - rightFrameCenterX) <= 2,
    `right cutout centerX ${rightCenterX.toFixed(2)} must be within 2px of door_frame centerX ${rightFrameCenterX.toFixed(2)}`,
  )

  const leftDoor = {
    instanceId: 'door_left_11',
    baseId: 18060001,
    skinId: 180600010011,
    furnitureType: '门',
    furnitureTypeCode: 6,
    pos: { zoneId: 106, x: 2, y: 9, direction: 1 },
  }
  const leftBounds = computeRoomBounds({ expansion: { x: 2, y: 2 }, layout: { placements: [leftDoor] } })
  assert.equal(leftBounds.doorWall, 'left')
  const leftGrid = makeGrid(leftBounds)
  const leftSprite = resolveDecorRenderParts(leftDoor, leftDoor.pos, leftGrid, STAGE_W, STAGE_H)
  assert.ok(leftSprite, 'left door sprite should resolve')
  const leftFrame = selectDoorFrameRect(leftSprite.parts)
  assert.ok(leftFrame, 'left door_frame rect should be selected')

  const leftCutout = computeDoorCutoutPolygon(leftBounds, leftGrid, projectIsoCell, leftFrame)
  const leftXs = leftCutout.polygon.map(p => p.x)
  const leftMinX = Math.min(...leftXs)
  const leftMaxX = Math.max(...leftXs)
  const leftCenterX = (leftMinX + leftMaxX) / 2
  const leftFrameCenterX = leftFrame.left + leftFrame.width / 2

  assert.ok(
    leftMinX >= leftFrame.left && leftMaxX <= leftFrame.left + leftFrame.width,
    `left cutout x [${leftMinX.toFixed(2)}, ${leftMaxX.toFixed(2)}] must stay within door_frame [${leftFrame.left.toFixed(2)}, ${(leftFrame.left + leftFrame.width).toFixed(2)}]`,
  )
  assert.ok(
    Math.abs(leftCenterX - leftFrameCenterX) <= 2,
    `left cutout centerX ${leftCenterX.toFixed(2)} must be within 2px of door_frame centerX ${leftFrameCenterX.toFixed(2)}`,
  )
})

test('Fix 7: 14x14 street background shifts upward so back-wall baseline lands 6~10px inside grass below curb', () => {
  const STAGE_W = 1000
  const STAGE_H = 700
  const minFloor = 3
  const cols = 16
  const rows = 16
  const sumSpan = (cols - minFloor + 1) + (rows - minFloor + 1)
  const tw = Math.min(46, 940 / sumSpan, 650 / (sumSpan / 2 + OFFICIAL_WALL_HEIGHT_RATIO))
  const th = tw / 2
  const wallH = OFFICIAL_WALL_HEIGHT_RATIO * tw
  const grid = {
    cols,
    rows,
    mid: (2 * minFloor + cols + rows) / 2,
    cx: STAGE_W / 2,
    cy: STAGE_H / 2 + wallH / 2 + 4,
    tw,
    th,
    wallH,
  }
  assert.ok(STREET_BG_SHIFT_UP_Y_RATIO >= 0.012 && STREET_BG_SHIFT_UP_Y_RATIO <= 0.016)
  const bgRect = computeStreetBackgroundRect(grid, STAGE_W, STAGE_H)
  const startCell = projectIsoCell(minFloor, minFloor, grid)
  const backCornerY = startCell.y - grid.th
  const backCornerImgY = ((backCornerY - bgRect.top) / bgRect.height) * 1024
  const grassEdgeImgY = 410
  const marginBelowGrassPx = backCornerImgY - grassEdgeImgY
  assert.ok(
    marginBelowGrassPx >= 6 && marginBelowGrassPx <= 10,
    `expected back-wall baseline 6~10px below grass edge (410), got imgY=${backCornerImgY.toFixed(2)} (margin=${marginBelowGrassPx.toFixed(2)}px)`,
  )
})

test('Fix 8: wheel zoom requires Ctrl/Meta key and never intercepts plain page scroll', () => {
  assert.equal(shouldWheelZoom({ ctrlKey: false, metaKey: false }), false)
  assert.equal(shouldWheelZoom({ ctrlKey: true, metaKey: false }), true)
  assert.equal(shouldWheelZoom({ ctrlKey: false, metaKey: true }), true)
  assert.equal(shouldWheelZoom({ ctrlKey: true, metaKey: true }), true)
  assert.equal(shouldWheelZoom(null), false)

  const canvasSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/restaurant/scene/RestaurantSceneCanvas.vue'),
    'utf8',
  )
  assert.match(
    canvasSrc,
    /function onWheel\(event: WheelEvent\)\s*\{\s*if \(!shouldWheelZoom\(event\)\)\s*return\s*event\.preventDefault\(\)/,
    'onWheel must guard event.preventDefault() behind shouldWheelZoom(event)',
  )
})
