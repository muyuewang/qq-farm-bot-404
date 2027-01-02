import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  computeDishPlacement,
  computeFitCameraTransform,
  computeTableDishAnchor,
  DISH_WIDTH_TO_TW,
} from '../src/components/restaurant/scene/dish-layout.ts'
import {
  computeDoorCutoutPolygon,
  computeRoomBounds,
  directionFromDelta,
  findGridPath,
  isOutsidePatrolRing,
  resolveAnimationForState,
  resolveSocialItemVisual,
  resolveTrashSpriteKey,
  RestaurantSceneSim,
} from '../src/components/restaurant/scene/restaurant-sim.ts'
import {
  computeSignNameLayout,
  computeSlantedSignTextLayout,
  estimateTextWidthPx,
  isSignFurniture,
  selectSignBoardRect,
  SIGN_BEIGE_TEXT_COLOR,
  SIGN_BLUE_TEXT_COLOR,
  SIGN_IMG_H,
  SIGN_IMG_W,
} from '../src/components/restaurant/scene/sign-name-layout.ts'
import {
  resolveActorLayerBand,
  SCENE_LAYER_BAND,
  sortSceneRenderItems,
  WORLD_SUB_ORDER,
} from '../src/scene-core/depth-sort.ts'
import {
  CHAR_HEIGHT_TO_WALL_RATIO,
  computeCharacterScaleForWall,
  computeCharacterScreenTransform,
  resolveDirectionAnimation,
  resolveSafeRoleAndSkin,
} from '../src/scene-core/spine38.ts'
import { projectIsoCell } from '../src/utils/restaurant-decor-skin.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function createSampleVisit(overrides = {}) {
  return {
    gid: '10086',
    hostType: 0,
    info: {
      name: '翠竹小馆',
      level: 12,
      characterId: 2,
    },
    cuisineId: 2,
    cuisineName: '川菜',
    decor: {
      score: 1850,
      level: 6,
    },
    expansion: { x: 2, y: 2, count: 2 },
    employees: [
      { id: 'e1', name: '张大厨', role: 1, roleName: '厨师', expired: false },
      { id: 'e2', name: '林小妹', role: 2, roleName: '服务员', expired: false },
      { id: 'e3', name: '王保安', role: 3, roleName: '安保', expired: false },
    ],
    slots: [
      { slotId: 1, active: true, dishId: 1001, dishName: '麻婆豆腐', dishIcon: '/restaurant-assets/dishes/1001.png', stock: 30, maxStock: 50 },
      { slotId: 2, active: true, dishId: 1002, dishName: '水煮鱼', dishIcon: '/restaurant-assets/dishes/1002.png', stock: 25, maxStock: 50 },
    ],
    layout: {
      layoutId: 1,
      placements: [
        { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 8, y: 2, direction: 1 } },
        { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 5, direction: 1 } },
        { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 11, y: 5, direction: 2 } },
        { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 9, direction: 1 } },
        { instanceId: 't4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 11, y: 9, direction: 1 } },
        { instanceId: 's1', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 6, direction: 1 } },
        { instanceId: 'c1', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 6, direction: 1 } },
        { instanceId: 'st1', baseId: 18070001, furnitureType: '学艺台', furnitureTypeCode: 7, pos: { zoneId: 107, x: 4, y: 3, direction: 1 } },
      ],
      covers: [],
    },
    learners: [
      { gid: '20001', name: '阿明', characterId: 1, source: 1 },
      { gid: '20002', name: '小红', characterId: 2, source: 1 },
    ],
    social: {
      canCleanTrash: true,
      trashes: [
        { trashId: 'tr_a', appearanceId: 1, placerGid: '30001' },
        { trashId: 'tr_b', appearanceId: 4, placerGid: '30002' },
        { trashId: 'tr_c', appearanceId: 99, placerGid: '30003' },
      ],
      socialItems: [
        { instanceId: 'fb_1', itemId: 6022, useConfigId: 20001, placerGid: '40001', placerAvatarUrl: '', x: 14, y: 8 },
        { instanceId: 'fb_2', itemId: 6021, useConfigId: 10001, placerGid: '40002', placerAvatarUrl: '', x: 13, y: 8 },
      ],
    },
    businessForecast: {
      coinPerHour: 1200,
      expPerHour: 300,
      ordersPerHour: 36,
      sellOutAtMs: Date.now() + 3600_000,
    },
    ...overrides,
  }
}

test('resolveDirectionAnimation matches official RSTStateActions.json (1=B/+, 2=F/-, 3=F/+, 4=B/-)', () => {
  assert.deepEqual(resolveDirectionAnimation('walk', 1), { animSuffix: 'B', animName: 'walkB', flipX: false, scaleX: 1 })
  assert.deepEqual(resolveDirectionAnimation('walk', 2), { animSuffix: 'F', animName: 'walkF', flipX: true, scaleX: -1 })
  assert.deepEqual(resolveDirectionAnimation('walk', 3), { animSuffix: 'F', animName: 'walkF', flipX: false, scaleX: 1 })
  assert.deepEqual(resolveDirectionAnimation('walk', 4), { animSuffix: 'B', animName: 'walkB', flipX: true, scaleX: -1 })

  // Isometric delta alignment: screenX = dx - dy, screenY = dx + dy
  assert.equal(directionFromDelta(0, -1), 1) // 右上
  assert.equal(directionFromDelta(1, 0), 2) // 右下
  assert.equal(directionFromDelta(0, 1), 3) // 左下
  assert.equal(directionFromDelta(-1, 0), 4) // 左上
})

test('computeCharacterScreenTransform keeps head above foot and mirrors symmetrically around bodyCenterX', () => {
  const footY = 0
  const headY = 260
  const bodyCenterX = 14
  const scale = computeCharacterScaleForWall(155, 295, CHAR_HEIGHT_TO_WALL_RATIO)
  assert.ok(scale * 295 > 100 && scale * 295 < 115, `expected ~108.5px character height, got ${scale * 295}`)

  const tfNormal = computeCharacterScreenTransform(500, 400, scale, false, bodyCenterX)
  const tfFlipped = computeCharacterScreenTransform(500, 400, scale, true, bodyCenterX)

  // Anchoring (bodyCenterX, 0) -> (500, 400) with zero horizontal jump on flip
  assert.ok(Math.abs(tfNormal.transformPoint(bodyCenterX, footY).x - 500) < 1e-6)
  assert.ok(Math.abs(tfFlipped.transformPoint(bodyCenterX, footY).x - 500) < 1e-6)
  assert.equal(tfNormal.transformPoint(bodyCenterX, footY).y, 400)
  assert.equal(tfFlipped.transformPoint(bodyCenterX, footY).y, 400)

  // Head strictly above foot
  assert.ok(tfNormal.transformPoint(bodyCenterX, headY).y < 400)
  assert.ok(tfFlipped.transformPoint(bodyCenterX, headY).y < 400)

  // Symmetric horizontal mirroring around bodyCenterX
  const rightNormal = tfNormal.transformPoint(bodyCenterX + 30, 50).x
  const rightFlipped = tfFlipped.transformPoint(bodyCenterX + 30, 50).x
  assert.ok(Math.abs((rightNormal - 500) + (rightFlipped - 500)) < 1e-6)
})

test('resolveSafeRoleAndSkin blocks broken flowerbasket_10001, normalizes main character default -> clo01, and clamps NPC skins', () => {
  assert.equal(resolveSafeRoleAndSkin('flowerbasket_10001', 'default', 'social').role, 'flowerbasket_20001')
  assert.deepEqual(resolveSafeRoleAndSkin('chefM_001', 'clo01', 'chef'), { role: 'chefM_001', skin: 'default' })
  assert.deepEqual(resolveSafeRoleAndSkin('main_characterF', 'clo01', 'owner'), { role: 'main_characterF', skin: 'clo01' })
  assert.deepEqual(resolveSafeRoleAndSkin('main_characterM', 'default', 'owner'), { role: 'main_characterM', skin: 'clo01' })
  assert.deepEqual(resolveSafeRoleAndSkin('main_characterF', 'chef', 'learner'), { role: 'main_characterF', skin: 'chef' })
})

test('findGridPath navigates around furniture obstacles without cutting through them', () => {
  const obstacles = new Set(['6,5', '6,6', '6,7'])
  const bounds = { minX: 3, minY: 3, maxX: 14, maxY: 14 }
  const path = findGridPath(5, 6, 8, 6, obstacles, bounds)
  assert.ok(path.length >= 2)
  for (const wp of path) {
    assert.ok(!obstacles.has(`${Math.round(wp.x)},${Math.round(wp.y)}`), `waypoint (${wp.x},${wp.y}) hit obstacle`)
  }
  const last = path[path.length - 1]
  assert.equal(last.x, 8)
  assert.equal(last.y, 6)
})

test('sortSceneRenderItems interleaves furniture back -> character -> furniture front deterministically', () => {
  const items = [
    { id: 'front', layerBand: SCENE_LAYER_BAND.WORLD_SORTED, depth: 12, subOrder: WORLD_SUB_ORDER.FURNITURE_FRONT },
    { id: 'bubble', layerBand: SCENE_LAYER_BAND.BUBBLE, depth: 5, subOrder: 0 },
    { id: 'char_b', layerBand: SCENE_LAYER_BAND.WORLD_SORTED, depth: 12, subOrder: WORLD_SUB_ORDER.CHARACTER },
    { id: 'char_a', layerBand: SCENE_LAYER_BAND.WORLD_SORTED, depth: 12, subOrder: WORLD_SUB_ORDER.CHARACTER },
    { id: 'back', layerBand: SCENE_LAYER_BAND.WORLD_SORTED, depth: 12, subOrder: WORLD_SUB_ORDER.FURNITURE_BACK },
    { id: 'carpet', layerBand: SCENE_LAYER_BAND.CARPET_SHADOW, depth: 20, subOrder: 0 },
  ]
  const sorted = sortSceneRenderItems(items)
  assert.deepEqual(
    sorted.map(x => x.id),
    ['carpet', 'back', 'char_a', 'char_b', 'front', 'bubble'],
  )
})

test('RestaurantSceneSim seeds immediate diners, avoids obstacles, cycles dining & waiter states over 120s', () => {
  const visit = createSampleVisit()
  const sim = new RestaurantSceneSim(visit)

  const initialSnap = sim.getSnapshot()
  assert.equal(initialSnap.bounds.doorWall, 'right')
  assert.equal(initialSnap.bounds.doorX, 8)
  assert.equal(initialSnap.bounds.doorY, 2.5)
  assert.equal(initialSnap.actors.filter(a => a.kind === 'learner').length, 2)
  assert.equal(initialSnap.trashes.length, 3)
  assert.equal(initialSnap.socialProps.length, 2)
  for (const sp of initialSnap.socialProps) {
    assert.notEqual(sp.spineRole, 'flowerbasket_10001')
  }

  // At t=0, >= 2 diners must already be seated or eating
  const initialSeatedOrEating = initialSnap.actors.filter(a => a.kind === 'customer' && (a.state === 'sit' || a.state === 'eat'))
  assert.ok(initialSeatedOrEating.length >= 2, `expected >= 2 initial seated/eating diners, got ${initialSeatedOrEating.length}`)

  // Trash positions are completely deterministic across reset
  const sim2 = new RestaurantSceneSim(visit)
  assert.deepEqual(
    sim2.getSnapshot().trashes.map(t => ({ id: t.trashId, x: t.x, y: t.y, k: t.trashSpriteKey })),
    initialSnap.trashes.map(t => ({ id: t.trashId, x: t.x, y: t.y, k: t.trashSpriteKey })),
  )

  const sitActors = new Set()
  const eatActors = new Set()
  const walkActors = new Set()
  const waiterStates = new Set()
  let maxBubbles = 0

  for (let i = 0; i < 1200; i++) {
    sim.step(0.1)
    if (i % 5 === 0) {
      const snap = sim.getSnapshot()
      maxBubbles = Math.max(maxBubbles, snap.bubbles.length)
      for (const a of snap.actors) {
        assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y), `actor ${a.id} has non-finite coords`)
        if (a.kind === 'customer') {
          if (a.state === 'sit')
            sitActors.add(a.id)
          if (a.state === 'eat')
            eatActors.add(a.id)
          if (a.state === 'walk')
            walkActors.add(a.id)
        }
        if (a.kind === 'waiter') {
          waiterStates.add(a.state)
        }
      }
    }
  }

  assert.ok(sitActors.size >= 5, `expected >= 5 customers to sit over 120s, got ${sitActors.size}`)
  assert.ok(eatActors.size >= 5, `expected >= 5 customers to eat over 120s, got ${eatActors.size}`)
  assert.ok(walkActors.size >= 5, `expected >= 5 customers to walk in/out over 120s, got ${walkActors.size}`)
  assert.ok(waiterStates.has('carry') && waiterStates.has('serve'), `waiter should carry & serve, saw: ${[...waiterStates].join(',')}`)
  assert.ok(maxBubbles <= 3, `concurrent bubbles should not exceed 3, got ${maxBubbles}`)

  // updateSnapshot for same gid preserves ongoing customers while updating trashes
  const beforeCustomers = sim.getSnapshot().actors.filter(a => a.kind === 'customer').map(a => a.id)
  sim.updateSnapshot(createSampleVisit({
    social: {
      canCleanTrash: false,
      trashes: [],
      socialItems: [],
    },
  }))
  const afterSnap = sim.getSnapshot()
  assert.equal(afterSnap.trashes.length, 0)
  assert.deepEqual(
    afterSnap.actors.filter(a => a.kind === 'customer').map(a => a.id),
    beforeCustomers,
  )

  // Helpers coverage
  assert.equal(resolveTrashSpriteKey(3, 'x').key, 'trash:3')
  assert.match(resolveTrashSpriteKey(99, 'abc').key, /^trash:[1-6]$/)
  assert.equal(resolveSocialItemVisual(6021, 10001).spineRole, 'flowerbasket_20001')
  assert.equal(resolveSocialItemVisual(6023, 20002).spineRole, 'flowerbasket_20002')
  assert.equal(resolveAnimationForState('guard', 'idle_sp', 3, ['idleF', 'idleF_sp01']).animName, 'idleF_sp01')
  assert.equal(resolveAnimationForState('customer', 'study', 3, ['idleF', 'walkF']).animName, 'idleF')
})

function isPointInPolygon(pt, polygon) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    const intersect = ((yi > pt.y) !== (yj > pt.y))
      && (pt.x < ((xj - xi) * (pt.y - yi)) / ((yj - yi) || 1e-9) + xi)
    if (intersect)
      inside = !inside
  }
  return inside
}

test('asymmetric layout marks all furniture cells, prevents walking clipping over 2400 frames, and aligns door cutout', () => {
  const visit = createSampleVisit({
    gid: '202605',
    expansion: { x: 2, y: 2, count: 2 },
    layout: {
      layoutId: 2,
      placements: [
        { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 10, y: 3, direction: 1 } },
        { instanceId: 'rug1', baseId: 18080001, furnitureType: '地毯', furnitureTypeCode: 8, pos: { zoneId: 102, x: 9, y: 7, direction: 1 } },
        { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, gridWidth: 1, gridHeight: 2, pos: { zoneId: 102, x: 9, y: 5, direction: 1 } },
        { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, gridWidth: 1, gridHeight: 2, pos: { zoneId: 102, x: 11, y: 8, direction: 2 } },
        { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, gridWidth: 1, gridHeight: 2, pos: { zoneId: 102, x: 8, y: 10, direction: 3 } },
        { instanceId: 't4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, gridWidth: 1, gridHeight: 2, pos: { zoneId: 102, x: 10, y: 12, direction: 4 } },
        { instanceId: 's1', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 6, direction: 1 } },
        { instanceId: 's2', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 9, direction: 1 } },
        { instanceId: 'c1', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 7, direction: 1 } },
      ],
      covers: [],
    },
  })

  const sim = new RestaurantSceneSim(visit)
  const obstacles = sim.getObstacles()
  const seatCells = sim.getSeatCells()
  assert.ok(obstacles.size >= 11, `expected >= 11 furniture obstacle cells, got ${obstacles.size}`)
  assert.equal(seatCells.size, 4)
  assert.equal(obstacles.has('9,7'), false, 'carpet must not block pathfinding')

  const nonSeatObstacles = new Set([...obstacles].filter(k => !seatCells.has(k)))
  assert.equal(nonSeatObstacles.size, 7)

  const bounds = sim.getSnapshot().bounds
  assert.equal(bounds.doorWall, 'right')
  assert.equal(bounds.doorX, 10)
  assert.equal(bounds.doorY, 2.5)
  assert.equal(bounds.doorInsideX, 10)
  assert.equal(bounds.doorInsideY, 3)

  // 验证右上墙与左上墙门洞中心均严格落于门洞挖空多边形内部
  const mockGrid = { cols: 16, rows: 16, mid: 19, cx: 500, cy: 400, tw: 32, th: 16, wallH: 132 }
  const rightDoorGeo = computeDoorCutoutPolygon(bounds, mockGrid, projectIsoCell)
  assert.ok(isPointInPolygon(rightDoorGeo.baseCenter, rightDoorGeo.polygon), 'right-wall door center must lie inside cutout polygon')

  const leftBounds = computeRoomBounds({
    expansion: { x: 2, y: 2 },
    layout: {
      placements: [
        { instanceId: 'doorL', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 106, x: 3, y: 9, direction: 1 } },
      ],
    },
  })
  assert.equal(leftBounds.doorWall, 'left')
  assert.equal(leftBounds.doorX, 2.5)
  assert.equal(leftBounds.doorY, 9)
  const leftDoorGeo = computeDoorCutoutPolygon(leftBounds, mockGrid, projectIsoCell)
  assert.ok(isPointInPolygon(leftDoorGeo.baseCenter, leftDoorGeo.polygon), 'left-wall door center must lie inside cutout polygon')

  let nonSeatViolations = 0
  let nonCustomerViolations = 0
  let doorwayPassCount = 0

  for (let frame = 0; frame < 2400; frame++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    for (const a of snap.actors) {
      if (a.kind === 'customer' && a.state === 'walk' && Math.hypot(a.x - bounds.doorX, a.y - bounds.doorY) < 0.35) {
        doorwayPassCount++
      }
      const isIndoor = a.x >= bounds.minX - 0.25 && a.x <= bounds.maxX + 0.25
        && a.y >= bounds.minY - 0.25 && a.y <= bounds.maxY + 0.25
      if (!isIndoor)
        continue
      const roundKey = `${Math.round(a.x)},${Math.round(a.y)}`
      const floorKey = `${Math.floor(a.x)},${Math.floor(a.y)}`
      if (a.kind !== 'customer') {
        if (obstacles.has(roundKey) || obstacles.has(floorKey))
          nonCustomerViolations++
      }
      if (a.state !== 'sit' && a.state !== 'eat') {
        if (nonSeatObstacles.has(roundKey) || nonSeatObstacles.has(floorKey))
          nonSeatViolations++
      }
    }
  }

  assert.equal(nonSeatViolations, 0, `expected 0 non-seat obstacle overlaps, got ${nonSeatViolations}`)
  assert.equal(nonCustomerViolations, 0, `expected 0 non-customer obstacle overlaps, got ${nonCustomerViolations}`)
  assert.ok(doorwayPassCount > 0, 'customers must pass directly through doorway center')
})

test('RestaurantSceneSim places multiple learners on distinct non-overlapping walkable cells with clo01 skin', () => {
  const learners = [
    { gid: '20001', name: '阿明', characterId: 1, source: 1 },
    { gid: '20002', name: '小红', characterId: 2, source: 1 },
    { gid: '20003', name: '大壮', characterId: 3, source: 1 },
    { gid: '20004', name: '小丽', characterId: 4, source: 1 },
  ]
  const sim = new RestaurantSceneSim(createSampleVisit({ learners }))
  const snap = sim.getSnapshot()
  const obstacles = sim.getObstacles()
  const ownerActor = snap.actors.find(a => a.kind === 'owner')
  assert.ok(ownerActor, 'owner actor should exist')
  assert.equal(ownerActor.skin, 'clo01', 'owner must use clo01 composite base skin')

  const learnerActors = snap.actors.filter(a => a.kind === 'learner')
  assert.equal(learnerActors.length, 4)
  const seenCells = new Set()
  for (const l of learnerActors) {
    assert.equal(l.skin, 'clo01', `learner ${l.id} must use clo01 skin`)
    assert.ok(Number.isInteger(l.x) && Number.isInteger(l.y), `learner ${l.id} should stand on integer cell (${l.x},${l.y})`)
    assert.ok(
      l.x >= snap.bounds.minX && l.x <= snap.bounds.maxX && l.y >= snap.bounds.minY && l.y <= snap.bounds.maxY,
      `learner ${l.id} out of room bounds`,
    )
    const key = `${l.x},${l.y}`
    assert.equal(obstacles.has(key), false, `learner ${l.id} stood on obstacle ${key}`)
    assert.equal(seenCells.has(key), false, `learners overlapped on cell ${key}`)
    seenCells.add(key)
  }
})

test('computeDishPlacement crops transparent margin proportionally and anchors dish bottom center onto table', () => {
  const bbox = { x: 49, y: 52, w: 50, h: 60 }
  const anchorX = 400
  const anchorY = 300
  const targetW = 26
  const rect = computeDishPlacement(bbox, anchorX, anchorY, targetW, 150, 150)

  const srcAspect = rect.sw / rect.sh
  const dstAspect = rect.dw / rect.dh
  assert.ok(Math.abs(dstAspect - srcAspect) < 0.02, `aspect ratio mismatch: dst=${dstAspect}, src=${srcAspect}`)

  const scaleX = rect.dw / rect.sw
  const scaleY = rect.dh / rect.sh
  const renderedCenterX = rect.dx + ((bbox.x + bbox.w / 2) - rect.sx) * scaleX
  const renderedBottomY = rect.dy + ((bbox.y + bbox.h) - rect.sy) * scaleY
  assert.ok(Math.abs(renderedCenterX - anchorX) < 1, `expected centerX=${anchorX}, got ${renderedCenterX}`)
  assert.ok(Math.abs(renderedBottomY - anchorY) < 1, `expected bottomY=${anchorY}, got ${renderedBottomY}`)

  const renderedVisibleW = bbox.w * scaleX
  const legacyVisibleW = 33 * (bbox.w / 150)
  assert.ok(renderedVisibleW >= legacyVisibleW * 2, `visible dish width ${renderedVisibleW} should be >= 2x legacy ${legacyVisibleW}`)
})

test('computeFitCameraTransform centers scene cleanly on both wide (1100x600) and narrow (360x480) canvases', () => {
  const box = { width: 880, height: 540, centerX: 500, centerY: 340 }
  for (const [viewW, viewH] of [[1100, 600], [360, 480]]) {
    const tf = computeFitCameraTransform(box, viewW, viewH)
    assert.ok(tf.scale > 0.25 && tf.scale < 2, `scale out of range for ${viewW}x${viewH}: ${tf.scale}`)
    const screenCenterX = box.centerX * tf.scale + tf.offsetX
    const screenCenterY = box.centerY * tf.scale + tf.offsetY
    assert.ok(Math.abs(screenCenterX - viewW / 2) < 1, `centerX drift on ${viewW}x${viewH}`)
    assert.ok(Math.abs(screenCenterY - viewH / 2) < 1, `centerY drift on ${viewW}x${viewH}`)
    if (viewW === 1100) {
      const heightRatio = (box.height * tf.scale) / viewH
      assert.ok(heightRatio >= 0.8 && heightRatio <= 0.9, `expected wide height fill 80%~90%, got ${(heightRatio * 100).toFixed(1)}%`)
    }
  }
})

test('Restaurant.vue aligns self scene with decor grid, renders 4 polished status cards, and places friend dishes above study candidates', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/views/Restaurant.vue'), 'utf8')
  const canvasSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/restaurant/scene/RestaurantSceneCanvas.vue'), 'utf8')
  assert.match(src, /import RestaurantSceneCanvas from '@\/components\/restaurant\/scene\/RestaurantSceneCanvas\.vue'/)
  assert.doesNotMatch(src, /friendVisitTab/)
  assert.doesNotMatch(src, /visit-inline__tabs/)
  assert.doesNotMatch(src, /self-scene-toolbar/)
  assert.match(src, /self-scene-layout/)
  assert.match(src, /self-scene-layout__panel/)
  assert.match(src, /selfSceneSummary/)
  assert.match(src, /selfSceneVisit/)
  assert.match(src, /mode="self"/)
  assert.match(src, /@media \(min-width: 1200px\)\s*\{\s*\.self-scene-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+clamp\(380px,\s*35%,\s*470px\)/)
  assert.match(src, /\.self-scene-stage-wrap :deep\(\.rst-scene-stage\)\s*\{[^}]*aspect-ratio:\s*1000 \/ 700/)
  assert.match(src, /self-career-block/)
  assert.match(src, /self-dish-panel/)
  const selfPanelStart = src.indexOf('class="self-scene-layout__panel"')
  assert.ok(selfPanelStart > 0)
  const careerInPanelIdx = src.indexOf('餐厅生涯', selfPanelStart)
  const dishesInPanelIdx = src.indexOf('class="self-dish-panel"', selfPanelStart)
  assert.ok(careerInPanelIdx > selfPanelStart, 'expected 餐厅生涯 inside self-scene-layout__panel')
  assert.ok(dishesInPanelIdx > careerInPanelIdx, 'expected self-dish-panel after 餐厅生涯 inside self-scene-layout__panel')
  assert.match(src, /visit-inline__layout/)
  assert.match(src, /visit-inline__detail/)
  assert.match(src, /\.visit-inline__layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/)
  const detailStart = src.indexOf('<div class="visit-inline__detail">')
  assert.ok(detailStart > 0)
  const dishesHeadingIdx = src.indexOf('<h4 class="rest-subtitle">在售菜品</h4>', detailStart)
  const studyHeadingIdx = src.indexOf('<h4 class="rest-subtitle">可偷师菜谱</h4>', detailStart)
  assert.ok(dishesHeadingIdx > detailStart, 'expected friend 在售菜品 section inside visit-inline__detail')
  assert.ok(studyHeadingIdx > dishesHeadingIdx, `expected 在售菜品 (${dishesHeadingIdx}) before 可偷师菜谱 (${studyHeadingIdx})`)
  assert.match(src, /@clean-trash="cleanFriend\(friend\)"/)
  assert.match(src, /dispatchStudy\(candidate,/)
  assert.match(src, /visit-study-\$\{friend\.gid\}/)
  assert.match(src, /focusFriendStudySection/)
  assert.match(canvasSrc, /\.rst-scene-stage--friend/)
  assert.match(canvasSrc, /computeDishPlacement/)
  assert.match(canvasSrc, /computeFitCameraTransform/)
  assert.match(canvasSrc, /computeTableDishItemAnchor/)
  assert.match(canvasSrc, /resolveTabletopPart/)
  assert.match(canvasSrc, /resolveActorLayerBand/)
})

test('passersby walk on official street behind back walls and layer band sorts behind WALL', () => {
  assert.ok(SCENE_LAYER_BAND.STREET_BEHIND_WALL < SCENE_LAYER_BAND.WALL)
  assert.ok(SCENE_LAYER_BAND.WALL < SCENE_LAYER_BAND.WORLD_SORTED)

  const visit = createSampleVisit()
  const sim = new RestaurantSceneSim(visit)
  const bounds = sim.getSnapshot().bounds

  assert.equal(
    resolveActorLayerBand({ kind: 'passerby', x: 10, y: -2.3 }, bounds),
    SCENE_LAYER_BAND.STREET_BEHIND_WALL,
  )
  assert.equal(
    resolveActorLayerBand({ kind: 'passerby', x: -2.3, y: 10 }, bounds),
    SCENE_LAYER_BAND.STREET_BEHIND_WALL,
  )
  assert.equal(
    resolveActorLayerBand({ kind: 'customer', x: 8, y: 5 }, bounds),
    SCENE_LAYER_BAND.WORLD_SORTED,
  )

  for (let i = 0; i < 1200; i++) {
    sim.step(0.1)
    const snap = sim.getSnapshot()
    const passersby = snap.actors.filter(a => a.kind === 'passerby')
    assert.ok(passersby.length >= 2)
    for (const p of passersby) {
      assert.ok(p.y >= -4 && p.y <= -1, `passerby ${p.id} y=${p.y} left official street [-4, -1]`)
      assert.equal(resolveActorLayerBand(p, snap.bounds), SCENE_LAYER_BAND.STREET_BEHIND_WALL)
    }
  }
})

test('guard patrols strictly on outdoor grass perimeter ring over 120s without entering indoors', () => {
  const visit = createSampleVisit()
  const sim = new RestaurantSceneSim(visit)

  let visitedFrontGrass = false
  for (let i = 0; i < 1200; i++) {
    sim.step(0.1)
    const snap = sim.getSnapshot()
    const guards = snap.actors.filter(a => a.kind === 'guard')
    assert.equal(guards.length, 1)
    for (const g of guards) {
      assert.ok(
        isOutsidePatrolRing(g.x, g.y, snap.bounds),
        `guard (${g.x.toFixed(2)}, ${g.y.toFixed(2)}) entered indoor room bounds`,
      )
      if (g.x > snap.bounds.maxX || g.y > snap.bounds.maxY)
        visitedFrontGrass = true
    }
  }
  assert.ok(visitedFrontGrass, 'guard should patrol outdoor front/side grass perimeter')
})

test('waiter avoids study corner pickup and never overlaps learners over 120s', () => {
  const visit = createSampleVisit({
    layout: {
      layoutId: 3,
      placements: [
        { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 8, y: 2, direction: 1 } },
        { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 5, direction: 1 } },
        { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 11, y: 5, direction: 2 } },
        { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 9, direction: 1 } },
        { instanceId: 's1', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 6, direction: 1 } },
        // 出餐台紧邻学艺角，验证服务员不会被引导到学艺角
        { instanceId: 'c_study', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 3, direction: 1 } },
        { instanceId: 'st1', baseId: 18070001, furnitureType: '学艺台', furnitureTypeCode: 7, pos: { zoneId: 107, x: 4, y: 3, direction: 1 } },
      ],
      covers: [],
    },
  })
  const sim = new RestaurantSceneSim(visit)

  let overlapFrames = 0
  let studyCornerWaiterFrames = 0

  for (let i = 0; i < 1200; i++) {
    sim.step(0.1)
    const snap = sim.getSnapshot()
    const waiters = snap.actors.filter(a => a.kind === 'waiter')
    const learners = snap.actors.filter(a => a.kind === 'learner')
    for (const w of waiters) {
      if (w.y <= snap.bounds.minY + 1 && w.x <= snap.bounds.minX + 2)
        studyCornerWaiterFrames++
      for (const l of learners) {
        if (Math.abs(w.x - l.x) < 0.35 && Math.abs(w.y - l.y) < 0.35)
          overlapFrames++
      }
    }
  }

  assert.equal(overlapFrames, 0, `expected 0 waiter-learner overlap frames, got ${overlapFrames}`)
  assert.equal(studyCornerWaiterFrames, 0, `waiter should not enter study corner, got ${studyCornerWaiterFrames} frames`)
})

test('computeTableDishAnchor places main dish on tabletop diamond center at official ClientRstDishPlate scale', () => {
  const part = { left: 120, top: 200, width: 212, height: 183 }
  const tw = 42
  const anchor = computeTableDishAnchor(part, tw)
  assert.ok(Math.abs(anchor.anchorX - (120 + 212 * 0.5)) < 2, `expected anchorX ~226, got ${anchor.anchorX}`)
  assert.ok(Math.abs(anchor.anchorY - (200 + 183 * 0.29)) < 2, `expected anchorY ~253.1, got ${anchor.anchorY}`)
  assert.ok(DISH_WIDTH_TO_TW > 0.3 && DISH_WIDTH_TO_TW < 0.4, `expected official main dish ratio ~0.34, got ${DISH_WIDTH_TO_TW}`)
  assert.ok(
    anchor.targetContentWidthPx >= 68 && anchor.targetContentWidthPx <= 76,
    `expected official main dish width ~71.9px on 212px table, got ${anchor.targetContentWidthPx.toFixed(1)}`,
  )
})

test('computeSignNameLayout centers shop name within signboard bounds and fits long names cleanly', () => {
  const rect = { left: 100, top: 50, width: 120, height: 40 }
  const longLayout = computeSignNameLayout(rect, '十里香特色湘菜馆小店')
  assert.ok(longLayout, 'expected layout for long shop name')
  assert.ok(Math.abs(longLayout.x - 160) < 2, `expected centered x ~160, got ${longLayout.x}`)
  assert.ok(longLayout.y > rect.top && longLayout.y < rect.top + rect.height, `expected y inside rect, got ${longLayout.y}`)
  const estW = estimateTextWidthPx(longLayout.text, longLayout.fontSize)
  assert.ok(estW <= rect.width * 0.9, `expected estimated width ${estW.toFixed(1)} <= ${(rect.width * 0.9).toFixed(1)}`)

  const shortLayout = computeSignNameLayout(rect, '湘味小馆')
  assert.ok(shortLayout, 'expected layout for short shop name')
  assert.equal(shortLayout.text, '湘味小馆')
  assert.ok(Math.abs(shortLayout.x - 160) < 2)
  assert.ok(shortLayout.y > rect.top && shortLayout.y < rect.top + rect.height)

  assert.equal(isSignFurniture({ baseId: 18110001 }), true)
  assert.equal(isSignFurniture({ furnitureTypeCode: 11 }), true)
  assert.equal(isSignFurniture({ furnitureType: '招牌' }), true)
  assert.equal(isSignFurniture({ furnitureType: '餐桌' }), false)

  const picked = selectSignBoardRect([
    { left: 10, top: 10, width: 20, height: 20, src: '/assets/other.png' },
    { left: 80, top: 40, width: 90, height: 75, src: '/restaurant-assets/furniture-skins/181100010001/sign_0010.png', flipX: true },
    { left: 100, top: 50, width: 120, height: 40, src: '/assets/frame.png' },
  ])
  assert.equal(picked?.flipX, true)
  assert.match(String(picked?.src), /sign_0010/)
})

test('computeSlantedSignTextLayout maps all text corners strictly inside sign_0010 safe board region for both flipX directions', () => {
  const scale = 0.62
  const width = SIGN_IMG_W * scale
  const height = SIGN_IMG_H * scale
  const names = ['湘味', '超级无敌好吃的小饭馆旗舰店']

  for (const flipX of [false, true]) {
    const part = {
      left: 180,
      top: 90,
      width,
      height,
      flipX,
      src: '/restaurant-assets/furniture-skins/181100010001/sign_0010.png',
    }
    for (const name of names) {
      const layout = computeSlantedSignTextLayout(part, name)
      assert.ok(layout, `expected layout for "${name}" flipX=${flipX}`)
      assert.equal(layout.skewY, flipX ? 0.5 : -0.5)
      assert.equal(layout.color, SIGN_BEIGE_TEXT_COLOR)
      assert.ok(
        estimateTextWidthPx(layout.text, layout.fontSize) <= layout.maxWidth + 1e-6,
        `text width should not exceed maxWidth for "${name}"`,
      )
      if (name.length > 10)
        assert.ok(layout.text.endsWith('…'), `expected ellipsis for long name "${name}", got "${layout.text}"`)

      const halfW = layout.maxWidth / 2
      const halfH = layout.fontSize * 0.55
      const corners = [
        [-halfW, -halfH],
        [halfW, -halfH],
        [-halfW, halfH],
        [halfW, halfH],
      ]
      for (const [lx, ly] of corners) {
        const sx = layout.cx + lx
        const sy = layout.cy + layout.skewY * lx + ly
        const u = (sx - part.left) / part.width
        const v = (sy - part.top) / part.height
        const xImg = (flipX ? (1 - u) : u) * SIGN_IMG_W
        const yImg = v * SIGN_IMG_H
        const t = yImg + 0.5 * xImg
        assert.ok(
          t >= 139 && t <= 182,
          `corner (${lx.toFixed(1)},${ly.toFixed(1)}) flipX=${flipX} mapped to t=${t.toFixed(2)} outside [139, 182]`,
        )
        assert.ok(
          xImg >= 20 && xImg <= 210,
          `corner (${lx.toFixed(1)},${ly.toFixed(1)}) flipX=${flipX} mapped to xImg=${xImg.toFixed(2)} outside [20, 210]`,
        )
      }
    }
  }

  const blueLayout = computeSlantedSignTextLayout(
    { left: 0, top: 0, width, height, flipX: false, src: '/restaurant-assets/furniture-skins/181100010002/sign_0010.png' },
    '海风小馆',
  )
  assert.equal(blueLayout?.color, SIGN_BLUE_TEXT_COLOR)

  const fallbackLayout = computeSignNameLayout({ left: 100, top: 50, width: 120, height: 22 }, '海风小馆')
  assert.ok(fallbackLayout && !('skewY' in fallbackLayout))
})

test('RestaurantSceneCanvas renders slanted shop name on signboard, horizontal lintel fallback, and never draws overhead label on owner', () => {
  const canvasSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/restaurant/scene/RestaurantSceneCanvas.vue'), 'utf8')
  assert.doesNotMatch(canvasSrc, /a\.kind === 'owner' \|\| a\.kind === 'learner'/)
  assert.match(canvasSrc, /if \(a\.kind === 'learner' && a\.name\)/)
  assert.match(canvasSrc, /computeSlantedSignTextLayout/)
  assert.match(canvasSrc, /ctx\.transform\(1,\s*signLayout\.skewY,\s*0,\s*1,\s*0,\s*0\)/)
  assert.match(canvasSrc, /computeSignNameLayout/)
  assert.match(canvasSrc, /isSignFurniture/)
  assert.match(canvasSrc, /shop_sign_lintel_fallback/)
})

test('staff counts strictly follow explicit employees (0/expired) and fallback only when employees/staffs are omitted', () => {
  // 显式空数组：0 厨师 / 0 服务员 / 0 保安
  const emptySim = new RestaurantSceneSim(createSampleVisit({ employees: [] }))
  const emptySnap = emptySim.getSnapshot()
  assert.equal(emptySnap.actors.filter(a => a.kind === 'chef').length, 0)
  assert.equal(emptySnap.actors.filter(a => a.kind === 'waiter').length, 0)
  assert.equal(emptySnap.actors.filter(a => a.kind === 'guard').length, 0)

  // 过期员工不计入在职人数
  const expiredSim = new RestaurantSceneSim(createSampleVisit({
    employees: [
      { id: 'c1', name: '在职厨师', role: 1, roleName: '厨师', expired: false },
      { id: 'c2', name: '过期厨师', role: 1, roleName: '厨师', expired: true },
      { id: 'w1', name: '过期服务员', role: 2, roleName: '服务员', expired: true },
      { id: 'g1', name: '在职保安', role: 3, roleName: '保安', expired: false },
      { id: 'g2', name: '过期保安', role: 3, roleName: '安保', expired: true },
    ],
  }))
  const expiredSnap = expiredSim.getSnapshot()
  assert.equal(expiredSnap.actors.filter(a => a.kind === 'chef').length, 1)
  assert.equal(expiredSnap.actors.filter(a => a.kind === 'waiter').length, 0)
  assert.equal(expiredSnap.actors.filter(a => a.kind === 'guard').length, 1)

  // 未提供 employees 与 staffs 字段：兜底 1 厨师 + 1 服务员 + 0 保安
  const omittedVisit = createSampleVisit()
  delete omittedVisit.employees
  const fallbackSim = new RestaurantSceneSim(omittedVisit)
  const fallbackSnap = fallbackSim.getSnapshot()
  assert.equal(fallbackSnap.actors.filter(a => a.kind === 'chef').length, 1)
  assert.equal(fallbackSnap.actors.filter(a => a.kind === 'waiter').length, 1)
  assert.equal(fallbackSnap.actors.filter(a => a.kind === 'guard').length, 0)
})

test('2 chefs + 3 waiters + 3 guards spawn exact counts, avoid overlap, guards stay outdoors, waiters carry & serve', () => {
  const sim = new RestaurantSceneSim(createSampleVisit({
    employees: [
      { id: 'c1', name: '厨师1', role: 1, roleName: '厨师', expired: false },
      { id: 'c2', name: '厨师2', role: 1, roleName: '厨师', expired: false },
      { id: 'w1', name: '服务员1', role: 2, roleName: '服务员', expired: false },
      { id: 'w2', name: '服务员2', role: 2, roleName: '服务员', expired: false },
      { id: 'w3', name: '服务员3', role: 2, roleName: '服务员', expired: false },
      { id: 'g1', name: '保安1', role: 3, roleName: '安保', expired: false },
      { id: 'g2', name: '保安2', role: 3, roleName: '安保', expired: false },
      { id: 'g3', name: '保安3', role: 3, roleName: '安保', expired: false },
    ],
  }))

  const initial = sim.getSnapshot()
  const initChefs = initial.actors.filter(a => a.kind === 'chef')
  const initWaiters = initial.actors.filter(a => a.kind === 'waiter')
  const initGuards = initial.actors.filter(a => a.kind === 'guard')
  assert.equal(initChefs.length, 2)
  assert.equal(initWaiters.length, 3)
  assert.equal(initGuards.length, 3)

  // 初始室内员工（厨师 + 服务员 + 偷师者）无同格重叠
  const indoorStaffCells = new Set()
  for (const a of initial.actors.filter(x => x.kind === 'chef' || x.kind === 'waiter' || x.kind === 'learner')) {
    const key = `${Math.round(a.x)},${Math.round(a.y)}`
    assert.ok(!indoorStaffCells.has(key), `duplicate initial cell ${key} for ${a.id}`)
    indoorStaffCells.add(key)
  }

  // 初始保安位置互不重合
  for (let i = 0; i < initGuards.length; i++) {
    for (let j = i + 1; j < initGuards.length; j++) {
      const dist = Math.hypot(initGuards[i].x - initGuards[j].x, initGuards[i].y - initGuards[j].y)
      assert.ok(dist > 0.5, `guards ${initGuards[i].id} & ${initGuards[j].id} overlapped at spawn (dist=${dist})`)
    }
  }

  const waiterStates = new Set()
  for (let step = 0; step < 600; step++) {
    sim.step(0.15)
    const snap = sim.getSnapshot()
    const chefs = snap.actors.filter(a => a.kind === 'chef')
    const waiters = snap.actors.filter(a => a.kind === 'waiter')
    const guards = snap.actors.filter(a => a.kind === 'guard')
    assert.equal(chefs.length, 2)
    assert.equal(waiters.length, 3)
    assert.equal(guards.length, 3)
    for (const w of waiters)
      waiterStates.add(w.state)
    for (const g of guards) {
      assert.ok(
        isOutsidePatrolRing(g.x, g.y, snap.bounds),
        `guard ${g.id} (${g.x.toFixed(2)}, ${g.y.toFixed(2)}) entered indoor bounds`,
      )
    }
  }
  assert.ok(waiterStates.has('carry') && waiterStates.has('serve'), `waiters should carry & serve, saw: ${[...waiterStates].join(',')}`)
})

test('staff overflow beyond facility count (4 chefs on 1 stove, 5 waiters on 1 counter, 10 guards) spawns all without overlap', () => {
  const sim = new RestaurantSceneSim(createSampleVisit({
    employees: [
      ...Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, name: `厨师${i + 1}`, role: 1, roleName: '厨师', expired: false })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, name: `服务员${i + 1}`, role: 2, roleName: '服务员', expired: false })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `g${i}`, name: `保安${i + 1}`, role: 3, roleName: '保安', expired: false })),
    ],
  }))

  const snap = sim.getSnapshot()
  const chefs = snap.actors.filter(a => a.kind === 'chef')
  const waiters = snap.actors.filter(a => a.kind === 'waiter')
  const guards = snap.actors.filter(a => a.kind === 'guard')
  assert.equal(chefs.length, 4)
  assert.equal(waiters.length, 5)
  assert.equal(guards.length, 10)

  // 4 名厨师全部站位互不重叠，仅 1 名在灶台 cook、3 名溢出待命 idle，且均保持正面朝向
  const chefCells = new Set(chefs.map(c => `${Math.round(c.x)},${Math.round(c.y)}`))
  assert.equal(chefCells.size, 4, 'all 4 chefs should occupy distinct cells')
  assert.equal(chefs.filter(c => c.state === 'cook').length, 1, 'only 1 chef should cook on the single stove')
  assert.equal(chefs.filter(c => c.state === 'idle').length, 3, '3 overflow chefs should stay idle without overlapping wok')
  for (const c of chefs)
    assert.ok(c.facingDir === 2 || c.facingDir === 3, `chef ${c.id} should keep front-facing dir, got ${c.facingDir}`)

  // 5 名服务员初始站位互不重叠，且不与厨师重叠
  const waiterCells = new Set(waiters.map(w => `${Math.round(w.x)},${Math.round(w.y)}`))
  assert.equal(waiterCells.size, 5, 'all 5 waiters should occupy distinct initial cells')
  for (const cell of waiterCells)
    assert.ok(!chefCells.has(cell), `waiter initial cell ${cell} overlapped with chef`)

  // 10 名保安沿外环等距分布、互不重合，连续运行 40s 均留在室外
  for (let i = 0; i < guards.length; i++) {
    for (let j = i + 1; j < guards.length; j++) {
      const dist = Math.hypot(guards[i].x - guards[j].x, guards[i].y - guards[j].y)
      assert.ok(dist > 0.5, `overflow guards ${guards[i].id} & ${guards[j].id} overlapped (dist=${dist})`)
    }
  }
  for (let step = 0; step < 200; step++) {
    sim.step(0.2)
    const cur = sim.getSnapshot()
    for (const g of cur.actors.filter(a => a.kind === 'guard')) {
      assert.ok(
        isOutsidePatrolRing(g.x, g.y, cur.bounds),
        `overflow guard ${g.id} (${g.x.toFixed(2)}, ${g.y.toFixed(2)}) entered indoor bounds`,
      )
    }
  }
})
