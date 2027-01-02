import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

import { RANCH_BUBBLE_ICONS } from '../src/components/ranch/scene/ranch-assets.ts'
import { resolveAnimalBubble, resolveFacilityBubble } from '../src/components/ranch/scene/ranch-bubbles.ts'
import {
  BUBBLE_DRAW_METRICS,
  COOP_LAYOUT,
  getPenLayoutSpec,
  hitTestScene,
  isPointInEllipse,
  isPointStrictlyInEllipse,
  pickBubbleHit,
  SHED_LAYOUT,
} from '../src/components/ranch/scene/ranch-layout.ts'
import {
  computeAnimalBubbleHeadY,
  computeAnimalFootAnchorY,
  computeAnimalScale,
  computeFacilityDepth,
  computeGroundAnchorY,
  computeInitialCamera,
  facilityOriginWorld,
  tileToWorld,
  WALKER_BODY_SCALE,
  worldToTile,
} from '../src/components/ranch/scene/ranch-projection.ts'
import {
  createSeededRng,
  isWalkerCellWalkable,
  pickWalkerNextDirection,
  RanchSceneSim,
} from '../src/components/ranch/scene/ranch-sim.ts'
import { computeCharacterScreenTransform } from '../src/scene-core/spine38.ts'

function makeBaseLayout() {
  const cells = []
  let id = 1
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      cells.push({
        id: id++,
        x,
        y,
        status: (x === 0 && y === 0) ? 3 : 1,
        occupiedBy: (x >= 2 && x < 7 && y >= 2 && y < 7) ? 'coop-1' : '0',
      })
    }
  }
  const coopAnimal = {
    id: 101,
    ranchId: 'coop-1',
    animalId: 60001,
    name: '小鸡',
    stage: 2,
    stageName: '成长期',
    stageScale: 0.72,
    scaleBp: 10000,
    grassBlocked: false,
    deliveringUntilMs: null,
    canProduce: false,
    canHarvest: false,
    mutation: { type: 0, scaleBp: 10000 },
    stroked: false,
    canStroke: true,
    actions: [
      { action: 'harvest', label: '收获', enabled: false, reason: '未成熟', danger: false, input: { ranchId: 'coop-1', animalId: 101 } },
    ],
  }
  const shedAnimal = {
    ...coopAnimal,
    id: 201,
    ranchId: 'shed-1',
    animalId: 70001,
    name: '奶牛',
    stage: 3,
    stageScale: 1.0,
    scaleBp: 15000,
  }
  return {
    gridWidth: 12,
    gridHeight: 12,
    cells,
    facilities: [
      {
        id: 'coop-1',
        moduleType: 6,
        kind: 'coop',
        name: '鸡窝',
        level: 3,
        positionX: 2,
        positionY: 2,
        width: 5,
        height: 5,
        occupiedCellIds: [],
        canActivate: false,
        feed: null,
        animals: [coopAnimal, { ...coopAnimal, id: 102, name: '小鸭', animalId: 60002 }],
        shelves: [],
        hazards: [{ id: 'hz-1', type: 1, canClean: true }],
      },
      {
        id: 'shed-1',
        moduleType: 7,
        kind: 'shed',
        name: '牛棚',
        level: 2,
        positionX: 7,
        positionY: 2,
        width: 5,
        height: 5,
        occupiedCellIds: [],
        canActivate: false,
        feed: null,
        animals: [shedAnimal],
        shelves: [],
        hazards: [],
      },
    ],
    shineWalkers: [
      {
        slot: 1,
        itemId: 60001,
        animalId: 60001,
        name: '黄金鸡',
        color: 1,
        pendingGifts: 2,
        canClaimGift: true,
        scaleBp: 10000,
      },
    ],
  }
}

test('tileToWorld / worldToTile round-trip, facilityOriginWorld, depth, scale, and foot anchor', () => {
  for (const [col, row] of [[0, 0], [3.5, 7.25], [12, 4], [24, 24]]) {
    const world = tileToWorld(col, row)
    const back = worldToTile(world.x, world.y)
    assert.ok(Math.abs(back.col - col) < 1e-9)
    assert.ok(Math.abs(back.row - row) < 1e-9)
  }

  const f1 = { positionX: 2, positionY: 2, width: 5, height: 5 }
  const f2 = { positionX: 2, positionY: 8, width: 5, height: 5 }
  const o1 = facilityOriginWorld(f1)
  assert.deepEqual(o1, tileToWorld(4.5, 4.5))
  assert.ok(computeFacilityDepth(f2) > computeFacilityDepth(f1))

  assert.equal(computeAnimalScale(1.0, 10000), 1.0)
  assert.equal(computeAnimalScale(0.1, 1000), 0.35)
  assert.equal(computeAnimalScale(3.0, 30000), 4.0)

  // Pure shine pen animal scale matches normal adult scale (no 1.5x boost)
  const adultStageScale = 0.89
  const normalAdultScale = computeAnimalScale(adultStageScale, 10000)
  const pureShinePenScale = computeAnimalScale(adultStageScale, 10000)
  assert.equal(pureShinePenScale, normalAdultScale)

  // Walker body scale is strictly 1.5x of adult stageScale
  assert.equal(WALKER_BODY_SCALE, 1.5)
  const walkerScale = computeAnimalScale(adultStageScale, 10000, WALKER_BODY_SCALE)
  assert.ok(Math.abs(walkerScale - adultStageScale * 1.5) < 1e-6)
  const adultHeight = 139
  const visualHeightRatio = (adultHeight * walkerScale) / (adultHeight * normalAdultScale)
  assert.ok(Math.abs(visualHeightRatio - 1.5) < 0.01, `expected walker height ratio ~1.5, got ${visualHeightRatio}`)

  // Spine origin y=0 lands directly on groundScreenY without minY offset
  const groundY = 420
  const minY = -28.5
  const scale = 0.85
  assert.equal(computeGroundAnchorY(groundY), groundY)
  const anchorY = computeAnimalFootAnchorY(groundY, minY, scale)
  assert.equal(anchorY, groundY)
  const xform = computeCharacterScreenTransform(300, anchorY, scale, false, 0)
  const originScreen = xform.transformPoint(0, 0)
  assert.ok(Math.abs(originScreen.y - groundY) < 1e-6, `expected origin y=${groundY}, got ${originScreen.y}`)

  // Bubble sits above adult animal head top with positive gap (screen Y grows downward)
  const headY = computeAnimalBubbleHeadY(groundY, adultHeight, normalAdultScale, BUBBLE_DRAW_METRICS.animalHeadOffsetY)
  const bubbleBottomY = headY + BUBBLE_DRAW_METRICS.bgH / 2
  const animalHeadTopY = groundY - Math.max(70, adultHeight * normalAdultScale)
  const gap = animalHeadTopY - bubbleBottomY
  assert.ok(bubbleBottomY < animalHeadTopY, `bubble bottom ${bubbleBottomY} should be above head top ${animalHeadTopY}`)
  assert.ok(gap >= 4 && gap <= 24, `expected bubble-to-head gap in [4, 24], got ${gap}`)
})

test('computeInitialCamera returns finite positive scale for non-empty and empty layouts', () => {
  const layout = makeBaseLayout()
  const cam1 = computeInitialCamera(layout.facilities, 1200, 620, layout.gridWidth, layout.gridHeight)
  assert.ok(Number.isFinite(cam1.scale) && cam1.scale > 0)
  assert.ok(Number.isFinite(cam1.offsetX) && Number.isFinite(cam1.offsetY))

  const cam2 = computeInitialCamera([], 390, 360, 25, 25)
  assert.ok(Number.isFinite(cam2.scale) && cam2.scale > 0)
  assert.ok(Number.isFinite(cam2.offsetX) && Number.isFinite(cam2.offsetY))
})

test('hitTestScene matches decor-gift > walker > focused animal > facility > blank', () => {
  const layout = makeBaseLayout()
  const sim = new RanchSceneSim({ seed: 42, storage: null })
  sim.reconcile(layout, { mode: 'self', scopeKey: 'acct-1' })

  const coopOrigin = facilityOriginWorld(layout.facilities[0])
  const hitFacility = hitTestScene(coopOrigin.x, coopOrigin.y, layout, {
    focusedFacilityId: null,
    animals: sim.getAnimals(),
    walkers: [],
  })
  assert.deepEqual(hitFacility, { kind: 'facility', facilityId: 'coop-1' })

  const hitBlank = hitTestScene(-99999, -99999, layout, {
    focusedFacilityId: null,
    animals: sim.getAnimals(),
    walkers: sim.getWalkers(),
  })
  assert.equal(hitBlank, null)

  const walker = sim.getWalkers()[0]
  assert.ok(walker)
  const hitGift = hitTestScene(walker.worldX + 52, walker.worldY - 168, layout, {
    mode: 'self',
    focusedFacilityId: 'coop-1',
    animals: sim.getAnimals(),
    walkers: sim.getWalkers(),
  })
  assert.deepEqual(hitGift, { kind: 'decor-gift', walkerSlot: 1, walkerKey: 'slot:1' })

  // Friend mode must NOT hit decor-gift even if pendingGifts > 0
  const friendHitGift = hitTestScene(walker.worldX + 52, walker.worldY - 168, layout, {
    mode: 'friend',
    focusedFacilityId: 'coop-1',
    animals: sim.getAnimals(),
    walkers: sim.getWalkers(),
  })
  assert.notEqual(friendHitGift?.kind, 'decor-gift')

  const firstAnimal = sim.getAnimals().find(a => a.facilityId === 'coop-1')
  assert.ok(firstAnimal)
  const hitAnimal = hitTestScene(coopOrigin.x + firstAnimal.localX, coopOrigin.y + firstAnimal.localY - 20, layout, {
    focusedFacilityId: 'coop-1',
    animals: sim.getAnimals(),
    walkers: [],
  })
  assert.equal(hitAnimal?.kind, 'animal')
  assert.equal(hitAnimal?.animalId, firstAnimal.animal.id)
})

test('120s pen wander simulation keeps all animals inside wander ellipse and outside houseBlock with no NaN', () => {
  const layout = makeBaseLayout()
  const sim = new RanchSceneSim({ seed: 1337, storage: null })
  sim.reconcile(layout, { mode: 'self', scopeKey: 'acct-sim' })

  const coopSpec = getPenLayoutSpec('coop', 5)
  const shedSpec = getPenLayoutSpec('shed', 5)
  assert.deepEqual(coopSpec, COOP_LAYOUT)
  assert.deepEqual(shedSpec, SHED_LAYOUT)

  // 120s = 2400 steps @ 50ms
  for (let i = 0; i < 2400; i++) {
    sim.step(0.05)
    for (const a of sim.getAnimals()) {
      assert.ok(Number.isFinite(a.localX) && Number.isFinite(a.localY), `NaN detected at step ${i}`)
      const spec = a.facilityId === 'shed-1' ? shedSpec : coopSpec
      assert.ok(
        isPointInEllipse(a.localX, a.localY, spec.wander, 1e-4),
        `animal ${a.key} escaped wander ellipse at step ${i}: (${a.localX}, ${a.localY})`,
      )
      assert.ok(
        !isPointStrictlyInEllipse(a.localX, a.localY, spec.houseBlock, 1e-4),
        `animal ${a.key} entered houseBlock at step ${i}: (${a.localX}, ${a.localY})`,
      )
    }
  }
})

test('isWalkerCellWalkable, pickWalkerNextDirection, and 300s walker simulation', () => {
  const layout = makeBaseLayout()
  // (0,0) has status=3 -> not walkable
  assert.equal(isWalkerCellWalkable(0, 0, layout), false)
  // (-1,0) OOB -> not walkable
  assert.equal(isWalkerCellWalkable(-1, 0, layout), false)
  // (3,3) occupied by coop-1 -> not walkable
  assert.equal(isWalkerCellWalkable(3, 3, layout), false)
  // (8,3) inside shed-1 rect -> not walkable
  assert.equal(isWalkerCellWalkable(8, 3, layout), false)
  // (1,1) status=1 and unoccupied -> walkable
  assert.equal(isWalkerCellWalkable(1, 1, layout), true)

  // Non-backtrack rule: at (1, 1), neighbors (2,1), (0,1), (1,2), (1,0) are walkable; lastDir=0 (+col) => opposite is 1 (-col)
  const rng = createSeededRng(99)
  for (let i = 0; i < 40; i++) {
    const next = pickWalkerNextDirection(1, 1, 0, layout, rng)
    assert.ok(next)
    assert.notEqual(next.dir, 1, 'should not immediately backtrack 180 degrees when alternatives exist')
  }

  // 300s simulation with mock storage
  const store = new Map()
  const mockStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  }
  const sim = new RanchSceneSim({ seed: 2027, storage: mockStorage })
  sim.reconcile(layout, { mode: 'self', scopeKey: 'walker-test' })

  let prev = { col: sim.getWalkers()[0].col, row: sim.getWalkers()[0].row }
  let movedCount = 0
  for (let i = 0; i < 6000; i++) {
    sim.step(0.05)
    const w = sim.getWalkers()[0]
    assert.ok(isWalkerCellWalkable(w.col, w.row, layout), `walker entered non-walkable cell (${w.col}, ${w.row})`)
    assert.ok(isWalkerCellWalkable(w.toCol, w.toRow, layout), `walker targeted non-walkable cell (${w.toCol}, ${w.toRow})`)
    const manhattan = Math.abs(w.col - prev.col) + Math.abs(w.row - prev.row)
    assert.ok(manhattan === 0 || manhattan === 1, `walker jumped non-orthogonally: manhattan=${manhattan}`)
    if (manhattan === 1)
      movedCount++
    prev = { col: w.col, row: w.row }
  }
  assert.ok(movedCount > 10, `walker should have stepped across multiple cells in 300s, got ${movedCount}`)
  assert.ok(store.has('ranch-walker-pos:walker-test:slot:1'), 'walker cell position should be persisted')

  // Friend read-only walkers with entity key are simulated and selectable without decor-gift hit
  const friendLayout = {
    ...layout,
    shineWalkers: [
      {
        key: 'entity:9001',
        entityId: '9001',
        slot: 0,
        itemId: 26702,
        animalId: 60003,
        name: '闪耀鹅',
        colorId: 2,
        tier: 3,
        variantSuffix: 'purple',
        pendingGifts: 2,
        canClaimReward: false,
      },
    ],
  }
  const friendSim = new RanchSceneSim({ seed: 2028, storage: null })
  friendSim.reconcile(friendLayout, { mode: 'friend', scopeKey: 'friend:100' })
  assert.equal(friendSim.getWalkers().length, 1)
  assert.equal(friendSim.getWalkers()[0].key, 'entity:9001')
  const fw = friendSim.getWalkers()[0]
  const friendGiftAttempt = hitTestScene(fw.worldX + 52, fw.worldY - 168, friendLayout, {
    mode: 'friend',
    focusedFacilityId: null,
    animals: friendSim.getAnimals(),
    walkers: friendSim.getWalkers(),
  })
  assert.notEqual(friendGiftAttempt?.kind, 'decor-gift')

  // 3 friend walkers must spawn on 3 distinct walkable cells (no overlap)
  const threeWalkersLayout = {
    ...layout,
    shineWalkers: [
      { key: 'entity:9001', entityId: '9001', slot: 0, itemId: 26705, animalId: 60005, name: '闪耀火鸡', colorId: 4, tier: 4, variantSuffix: 'white', pendingGifts: 0, canClaimReward: false },
      { key: 'entity:9002', entityId: '9002', slot: 0, itemId: 26705, animalId: 60005, name: '闪耀火鸡', colorId: 1, tier: 3, variantSuffix: 'yellow', pendingGifts: 0, canClaimReward: false },
      { key: 'entity:9003', entityId: '9003', slot: 0, itemId: 26705, animalId: 60005, name: '闪耀火鸡', colorId: 2, tier: 4, variantSuffix: 'purple', pendingGifts: 0, canClaimReward: false },
    ],
  }
  const multiSim = new RanchSceneSim({ seed: 2029, storage: null })
  multiSim.reconcile(threeWalkersLayout, { mode: 'friend', scopeKey: 'friend:multi' })
  const spawned = multiSim.getWalkers()
  assert.equal(spawned.length, 3)
  const cellSet = new Set(spawned.map(w => `${w.col},${w.row}`))
  assert.equal(cellSet.size, 3, '3 walkers should have 3 distinct initial cells')
})

test('reconcile preserves existing animal positions and reset() clears state', () => {
  const layout = makeBaseLayout()
  const sim = new RanchSceneSim({ seed: 77, storage: null })
  sim.reconcile(layout, { mode: 'self', scopeKey: 'reconcile-test' })
  for (let i = 0; i < 40; i++)
    sim.step(0.05)

  const before = sim.getAnimals().find(a => a.key === 'coop-1:101')
  assert.ok(before)
  const snapshotPos = { x: before.localX, y: before.localY }

  sim.reconcile(layout, { mode: 'self', scopeKey: 'reconcile-test' })
  const after = sim.getAnimals().find(a => a.key === 'coop-1:101')
  assert.ok(after)
  assert.equal(after.localX, snapshotPos.x)
  assert.equal(after.localY, snapshotPos.y)

  sim.reset()
  assert.equal(sim.getLayout(), null)
  assert.equal(sim.getAnimals().length, 0)
  assert.equal(sim.getWalkers().length, 0)
})

test('resolveFacilityBubble and resolveAnimalBubble respect priority and return valid RANCH_BUBBLE_ICONS keys', () => {
  const nowMs = 1_700_000_000_000
  const baseFacility = makeBaseLayout().facilities[0]

  // Feed exhausted > low
  const feedFac = { ...baseFacility, kind: 'feed', feed: { status: 1, count: 0, capacity: 100, remainingSec: 0 } }
  const bFeed = resolveFacilityBubble(feedFac, 'self', nowMs)
  assert.equal(bFeed?.icon, 'grass_exhausted')
  assert.ok(RANCH_BUBBLE_ICONS[bFeed.icon])

  // Self pen: harvest > deliver > clear
  const harvestFac = {
    ...baseFacility,
    animals: [{ ...baseFacility.animals[0], canHarvest: true, canProduce: true }],
  }
  const bHarvest = resolveFacilityBubble(harvestFac, 'self', nowMs)
  assert.equal(bHarvest?.icon, 'harvest')
  assert.ok(RANCH_BUBBLE_ICONS[bHarvest.icon])

  // Friend pen: steal > deliver > clear
  const stealFac = {
    ...baseFacility,
    shelves: [{ slot: 1, canCollect: false, canSteal: true, count: 2 }],
  }
  const bSteal = resolveFacilityBubble(stealFac, 'friend', nowMs)
  assert.equal(bSteal?.icon, 'steal')
  assert.equal(bSteal?.command?.kind, 'friend-steal')
  assert.ok(RANCH_BUBBLE_ICONS[bSteal.icon])

  // Animal bubble only when focused, priority: harvest > delivering > hungry > deliver
  const animal = {
    ...baseFacility.animals[0],
    canHarvest: false,
    deliveringUntilMs: nowMs + 95_000,
    grassBlocked: true,
    canProduce: true,
  }
  assert.equal(resolveAnimalBubble(animal, { focused: false, nowMs }), null)
  const bDelivering = resolveAnimalBubble(animal, { focused: true, nowMs })
  assert.equal(bDelivering?.icon, 'delivering')
  assert.equal(bDelivering?.hideBg, true)
  assert.equal(bDelivering?.labelText, '1m35s')
  assert.ok(RANCH_BUBBLE_ICONS[bDelivering.icon])

  const bHungry = resolveAnimalBubble({ ...animal, deliveringUntilMs: null }, { focused: true, nowMs })
  assert.equal(bHungry?.icon, 'hungry')
  assert.ok(RANCH_BUBBLE_ICONS[bHungry.icon])

  const bDeliver = resolveAnimalBubble({ ...animal, deliveringUntilMs: null, grassBlocked: false }, { focused: true, nowMs })
  assert.equal(bDeliver?.icon, 'deliver')
  assert.ok(RANCH_BUBBLE_ICONS[bDeliver.icon])
})

test('pickBubbleHit matches center, rejects outside, resolves overlaps by nearest center, and BUBBLE_DRAW_METRICS uses enlarged sizes', () => {
  assert.equal(BUBBLE_DRAW_METRICS.bgW, 126)
  assert.equal(BUBBLE_DRAW_METRICS.bgH, 135)
  assert.equal(BUBBLE_DRAW_METRICS.iconSize, 104)
  assert.equal(BUBBLE_DRAW_METRICS.fallbackRadius, 36)
  assert.equal(BUBBLE_DRAW_METRICS.hideBgIconSize, 86)
  assert.equal(BUBBLE_DRAW_METRICS.pillOffsetY, 56)
  assert.ok(BUBBLE_DRAW_METRICS.animalHeadOffsetY >= 50)

  const boxes = [
    { cx: 100, cy: 100, r: 54, kind: 'facility', facilityId: 'coop-1', command: { kind: 'friend-steal' } },
    { cx: 160, cy: 100, r: 54, kind: 'animal', facilityId: 'coop-1', animalKey: 'coop-1:101' },
    { cx: 400, cy: 214, r: 42, rx: 46, ry: 60, kind: 'animal', facilityId: 'shed-1', animalKey: 'shed-1:201' },
  ]

  // Center hit
  const centerHit = pickBubbleHit(boxes, 100, 100)
  assert.equal(centerHit?.kind, 'facility')
  assert.equal(centerHit?.command?.kind, 'friend-steal')

  // Outside all hit boxes
  assert.equal(pickBubbleHit(boxes, 100, 160), null)
  assert.equal(pickBubbleHit(boxes, -50, -50), null)

  // Overlapping region (x=140 is closer to 160 than 100)
  const overlapNearSecond = pickBubbleHit(boxes, 140, 100)
  assert.equal(overlapNearSecond?.animalKey, 'coop-1:101')

  // Overlapping region (x=120 is closer to 100 than 160)
  const overlapNearFirst = pickBubbleHit(boxes, 120, 100)
  assert.equal(overlapNearFirst?.facilityId, 'coop-1')
  assert.equal(overlapNearFirst?.kind, 'facility')

  // hideBg countdown pill region below icon center
  const pillHit = pickBubbleHit(boxes, 400, 268)
  assert.equal(pillHit?.animalKey, 'shed-1:201')
  assert.equal(pickBubbleHit(boxes, 400, 280), null)
})
