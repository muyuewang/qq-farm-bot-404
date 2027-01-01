import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

import {
  computeTableDishItemAnchor,
  DISH_FRAME_SIZE,
  MAIN_DISH_BOX_W,
  OFFICIAL_TABLE_SPRITE_W,
  resolveTabletopPart,
  SIDE_DRINK_BOX_W,
  TABLE_SURFACE_Y_RATIO,
} from '../src/components/restaurant/scene/dish-layout.ts'
import { RestaurantSceneSim } from '../src/components/restaurant/scene/restaurant-sim.ts'

test('resolveTabletopPart picks table_* regardless of layer and never picks chair/seat/backrest', () => {
  // dir=2/3: table_1111 is on layer='front', chair_0010 is on layer='back'
  const dir23Parts = [
    { image: 'chair_0010', layer: 'back', left: 10, top: 20, width: 160, height: 150 },
    { image: 'seat_1000', layer: 'back', left: 15, top: 30, width: 120, height: 110 },
    { image: 'table_1111', layer: 'front', left: 40, top: 50, width: 212, height: 183 },
    { image: 'backrest_1000', layer: 'front', left: 12, top: 15, width: 130, height: 120 },
  ]
  const pickedDir23 = resolveTabletopPart(dir23Parts)
  assert.ok(pickedDir23)
  assert.equal(pickedDir23.image, 'table_1111')

  // dir=1/4: table_1111 is on layer='back'
  const dir14Parts = [
    { image: 'table_1111', layer: 'back', left: 40, top: 50, width: 212, height: 183 },
    { image: 'chair_0010', layer: 'front', left: 10, top: 20, width: 240, height: 220 },
    { image: 'seat_1000', layer: 'front', left: 15, top: 30, width: 120, height: 110 },
    { image: 'backrest_1000', layer: 'front', left: 12, top: 15, width: 130, height: 120 },
  ]
  const pickedDir14 = resolveTabletopPart(dir14Parts)
  assert.ok(pickedDir14)
  assert.equal(pickedDir14.image, 'table_1111')

  // Without explicit table_* prefix, excludes chair/seat/backrest
  const fallbackParts = [
    { image: 'chair_0010', layer: 'back', left: 0, top: 0, width: 300, height: 300 },
    { image: 'seat_1000', layer: 'back', left: 0, top: 0, width: 280, height: 280 },
    { image: 'backrest_1000', layer: 'front', left: 0, top: 0, width: 260, height: 260 },
    { image: 'surface_0001', layer: 'front', left: 20, top: 20, width: 180, height: 140 },
  ]
  const pickedFallback = resolveTabletopPart(fallbackParts)
  assert.ok(pickedFallback)
  assert.equal(pickedFallback.image, 'surface_0001')
  assert.doesNotMatch(pickedFallback.image || '', /^(?:chair|seat|backrest)/i)

  assert.equal(resolveTabletopPart([]), null)
})

test('computeTableDishItemAnchor matches official ClientRstDishPlate main and drink ratios without overlap', () => {
  assert.equal(OFFICIAL_TABLE_SPRITE_W, 212)
  assert.equal(MAIN_DISH_BOX_W, 110)
  assert.equal(SIDE_DRINK_BOX_W, 130)
  assert.equal(DISH_FRAME_SIZE, 150)
  assert.equal(TABLE_SURFACE_Y_RATIO, 0.29)

  const part = { left: 0, top: 0, width: 212, height: 183 }
  const mainBbox = { x: 27, y: 49, w: 98, h: 66 }
  const drinkBbox = { x: 51, y: 52, w: 48, h: 60 }

  const mainAnchor = computeTableDishItemAnchor('main', mainBbox, part)
  const drinkAnchor = computeTableDishItemAnchor('drink', drinkBbox, part)

  assert.ok(
    Math.abs(mainAnchor.targetContentWidthPx - 71.87) < 0.5,
    `expected main width ~71.87, got ${mainAnchor.targetContentWidthPx.toFixed(2)}`,
  )
  const mainRatio = mainAnchor.targetContentWidthPx / part.width
  assert.ok(mainRatio >= 0.32 && mainRatio <= 0.36, `expected main ratio in [0.32, 0.36], got ${mainRatio.toFixed(3)}`)

  assert.ok(
    Math.abs(drinkAnchor.targetContentWidthPx - 41.6) < 0.5,
    `expected drink width ~41.6, got ${drinkAnchor.targetContentWidthPx.toFixed(2)}`,
  )
  const drinkRatio = drinkAnchor.targetContentWidthPx / part.width
  assert.ok(drinkRatio >= 0.18 && drinkRatio <= 0.21, `expected drink ratio in [0.18, 0.21], got ${drinkRatio.toFixed(3)}`)

  const drinkToMain = drinkAnchor.targetContentWidthPx / mainAnchor.targetContentWidthPx
  assert.ok(drinkToMain >= 0.54 && drinkToMain <= 0.62, `expected drink ~58% of main, got ${(drinkToMain * 100).toFixed(1)}%`)

  // Horizontal intervals do not overlap and stay strictly within [part.left, part.left + part.width]
  const mainLeft = mainAnchor.anchorX - mainAnchor.targetContentWidthPx / 2
  const mainRight = mainAnchor.anchorX + mainAnchor.targetContentWidthPx / 2
  const drinkLeft = drinkAnchor.anchorX - drinkAnchor.targetContentWidthPx / 2
  const drinkRight = drinkAnchor.anchorX + drinkAnchor.targetContentWidthPx / 2

  assert.ok(mainLeft > part.left + 4, `main left ${mainLeft.toFixed(1)} too close to edge`)
  assert.ok(drinkRight < part.left + part.width - 4, `drink right ${drinkRight.toFixed(1)} too close to edge`)
  assert.ok(mainRight < drinkLeft, `main [${mainLeft.toFixed(1)}, ${mainRight.toFixed(1)}] overlaps drink [${drinkLeft.toFixed(1)}, ${drinkRight.toFixed(1)}]`)
})

test('RestaurantSceneSim splits kind=1 main dishes and kind=2 drinks on tables from initial frame', () => {
  const visit = {
    gid: '30001',
    hostType: 0,
    info: { name: '清风茶楼', level: 10, characterId: 1 },
    cuisineId: 1,
    cuisineName: '粤菜',
    decor: { score: 1500, level: 5 },
    expansion: { x: 2, y: 2, count: 2 },
    employees: [
      { id: 'e1', name: '陈大厨', role: 1, roleName: '厨师', expired: false },
      { id: 'e2', name: '小周', role: 2, roleName: '服务员', expired: false },
    ],
    slots: [
      { slotId: 1, kind: 1, kindName: '主菜', active: true, dishId: 1901001, dishName: '白切鸡', dishIcon: '/restaurant-assets/dishes/1901001.png', stock: 50, maxStock: 50 },
      { slotId: 2, kind: 2, kindName: '配餐', active: true, dishId: 1900403, dishName: '柠檬茶', dishIcon: '/restaurant-assets/dishes/1900403.png', stock: 50, maxStock: 50 },
    ],
    layout: {
      layoutId: 1,
      placements: [
        { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 10, y: 2, direction: 1 } },
        { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 5, direction: 1 } },
        { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 11, y: 5, direction: 2 } },
        { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 8, y: 9, direction: 3 } },
        { instanceId: 't4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 11, y: 9, direction: 4 } },
        { instanceId: 's1', baseId: 18020001, furnitureType: '灶台', furnitureTypeCode: 2, pos: { zoneId: 101, x: 4, y: 6, direction: 1 } },
        { instanceId: 'c1', baseId: 18030001, furnitureType: '出餐台', furnitureTypeCode: 3, pos: { zoneId: 103, x: 6, y: 6, direction: 1 } },
      ],
      covers: [],
    },
    learners: [],
    social: { canCleanTrash: false, trashes: [], socialItems: [] },
  }

  const sim = new RestaurantSceneSim(visit)
  const initialSnap = sim.getSnapshot()

  assert.ok(initialSnap.tableDishes.length >= 2, `expected initial table dishes (main + drink), got ${initialSnap.tableDishes.length}`)
  const initialMains = initialSnap.tableDishes.filter(d => d.kind === 'main')
  const initialDrinks = initialSnap.tableDishes.filter(d => d.kind === 'drink')
  assert.ok(initialMains.length >= 1, 'expected >= 1 main dish on initial frame')
  assert.ok(initialDrinks.length >= 1, 'expected >= 1 drink on initial frame')

  for (let i = 0; i < 400; i++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    for (const td of snap.tableDishes) {
      if (td.kind === 'main') {
        assert.equal(td.dishId, 1901001, `main dish slot must never get drink ID, got ${td.dishId}`)
      }
      else if (td.kind === 'drink') {
        assert.equal(td.dishId, 1900403, `drink slot must get drink ID 1900403, got ${td.dishId}`)
      }
      else {
        assert.fail(`unexpected tableDish kind: ${String(td.kind)}`)
      }
    }
  }
})

function runKitchenExclusionStressTest(label, placements, stoveCoords) {
  const visit = {
    gid: `kitchen_stress_${label}`,
    hostType: 0,
    info: { name: '灶台禁区测试馆', level: 15, characterId: 2 },
    cuisineId: 2,
    cuisineName: '川菜',
    decor: { score: 2000, level: 7 },
    expansion: { x: 3, y: 3, count: 3 },
    employees: [
      { id: 'c1', name: '厨师一', role: 1, roleName: '厨师', expired: false },
      { id: 'c2', name: '厨师二', role: 1, roleName: '厨师', expired: false },
      { id: 'w1', name: '服务员一', role: 2, roleName: '服务员', expired: false },
      { id: 'w2', name: '服务员二', role: 2, roleName: '服务员', expired: false },
    ],
    slots: [
      { slotId: 1, kind: 1, kindName: '主菜', active: true, dishId: 1901001, dishName: '麻婆豆腐', dishIcon: '/restaurant-assets/dishes/1901001.png', stock: 80, maxStock: 80 },
      { slotId: 2, kind: 2, kindName: '配餐', active: true, dishId: 1900403, dishName: '冰水', dishIcon: '/restaurant-assets/dishes/1900403.png', stock: 80, maxStock: 80 },
    ],
    layout: {
      layoutId: 10,
      placements,
      covers: [],
    },
    learners: [
      { gid: '80001', name: '学艺甲', characterId: 1, source: 1 },
    ],
    social: { canCleanTrash: false, trashes: [], socialItems: [] },
  }

  const sim = new RestaurantSceneSim(visit)
  const forbidden = sim.getNonChefForbiddenCells()
  const stoveCellSet = new Set(stoveCoords.map(([x, y]) => `${x},${y}`))

  assert.ok(forbidden.size >= stoveCellSet.size, `[${label}] nonChefForbiddenCells should cover all stoves and kitchen cells`)
  for (const key of stoveCellSet) {
    assert.ok(forbidden.has(key), `[${label}] stove cell ${key} must be in nonChefForbiddenCells`)
  }

  let sawWaiterPickupIdle = false
  let sawWaiterCarry = false
  for (let frame = 0; frame < 2400; frame++) {
    sim.step(0.05)
    const snap = sim.getSnapshot()
    for (const a of snap.actors) {
      if (a.kind !== 'waiter' && a.kind !== 'owner')
        continue
      const cell = `${Math.round(a.x)},${Math.round(a.y)}`
      assert.equal(
        forbidden.has(cell),
        false,
        `[${label}] frame=${frame} ${a.kind} (${a.id}, state=${a.state}) entered forbidden kitchen cell ${cell} at (${a.x.toFixed(2)}, ${a.y.toFixed(2)})`,
      )
      assert.equal(
        stoveCellSet.has(cell),
        false,
        `[${label}] frame=${frame} ${a.kind} (${a.id}, state=${a.state}) stepped on stove cell ${cell}`,
      )
      if (a.kind === 'waiter' && a.state === 'idle') {
        // 服务员在取餐（phase === 'pickup'）时快照 state 为 'idle'
        sawWaiterPickupIdle = true
        assert.equal(
          forbidden.has(cell),
          false,
          `[${label}] waiter pickup position ${cell} must be outside kitchen forbidden zone`,
        )
      }
      if (a.kind === 'waiter' && a.state === 'carry') {
        sawWaiterCarry = true
      }
    }
  }
  assert.ok(sawWaiterPickupIdle && sawWaiterCarry, `[${label}] expected waiter to pickup (idle) and carry dishes over 2400 frames`)
}

test('waiter and owner stay out of kitchen/stove zone over 2400 frames in default and rotated layouts', () => {
  // 1. Default orientation: stoves x∈[3,5], y∈[5,12]; counters x=6, y∈[5,12]; tables x∈[8,16], y∈[4,14]; study (3,3)
  const defaultStoves = [
    [4, 5],
    [4, 7],
    [4, 9],
    [4, 11],
  ]
  const defaultPlacements = [
    { instanceId: 'door1', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 105, x: 11, y: 2, direction: 1 } },
    { instanceId: 'st1', baseId: 18070001, furnitureType: '学艺台', furnitureTypeCode: 7, pos: { zoneId: 107, x: 3, y: 3, direction: 1 } },
    ...defaultStoves.map(([x, y], i) => ({
      instanceId: `s_${i}`,
      baseId: 18020001,
      furnitureType: '灶台',
      furnitureTypeCode: 2,
      pos: { zoneId: 101, x, y, direction: 1 },
    })),
    ...[5, 7, 9, 11].map((y, i) => ({
      instanceId: `c_${i}`,
      baseId: 18030001,
      furnitureType: '出餐台',
      furnitureTypeCode: 3,
      pos: { zoneId: 103, x: 6, y, direction: 1 },
    })),
    { instanceId: 't1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 9, y: 5, direction: 1 } },
    { instanceId: 't2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 13, y: 5, direction: 2 } },
    { instanceId: 't3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 9, y: 10, direction: 3 } },
    { instanceId: 't4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 13, y: 10, direction: 4 } },
    { instanceId: 't5', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 15, y: 13, direction: 1 } },
  ]
  runKitchenExclusionStressTest('default', defaultPlacements, defaultStoves)

  // 2. Rotated orientation: stoves y∈[3,5]; counters y=6; tables y>=8
  const rotatedStoves = [
    [5, 4],
    [7, 4],
    [9, 4],
    [11, 4],
  ]
  const rotatedPlacements = [
    { instanceId: 'doorL', baseId: 18060001, furnitureType: '门', furnitureTypeCode: 6, pos: { zoneId: 106, x: 2, y: 11, direction: 1 } },
    { instanceId: 'stR', baseId: 18070001, furnitureType: '学艺台', furnitureTypeCode: 7, pos: { zoneId: 107, x: 3, y: 3, direction: 1 } },
    ...rotatedStoves.map(([x, y], i) => ({
      instanceId: `rs_${i}`,
      baseId: 18020001,
      furnitureType: '灶台',
      furnitureTypeCode: 2,
      pos: { zoneId: 101, x, y, direction: 2 },
    })),
    ...[5, 7, 9, 11].map((x, i) => ({
      instanceId: `rc_${i}`,
      baseId: 18030001,
      furnitureType: '出餐台',
      furnitureTypeCode: 3,
      pos: { zoneId: 103, x, y: 6, direction: 2 },
    })),
    { instanceId: 'rt1', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 5, y: 9, direction: 1 } },
    { instanceId: 'rt2', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 9, y: 9, direction: 2 } },
    { instanceId: 'rt3', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 5, y: 13, direction: 3 } },
    { instanceId: 'rt4', baseId: 18010001, furnitureType: '桌椅', furnitureTypeCode: 1, pos: { zoneId: 102, x: 10, y: 13, direction: 4 } },
  ]
  runKitchenExclusionStressTest('rotated', rotatedPlacements, rotatedStoves)
})
