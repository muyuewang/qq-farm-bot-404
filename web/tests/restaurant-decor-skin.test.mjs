import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import {
  computeStreetBackgroundRect,
  getSkinCatalog,
  mapLocalCellToWorld,
  resolveDecorRenderParts,
  resolveDisplaySkinId,
  resolveFloorSurfaceSkin,
  resolveWallSurfaceSkin,
  STREET_BACKGROUND_SRC,
  STREET_BG_SHIFT_UP_Y_RATIO,
} from '../src/utils/restaurant-decor-skin.ts'
import {
  applyOfficialLayoutScheme,
  getOfficialLayoutSchemes,
} from '../src/utils/restaurant-layout-schemes.ts'

const MOCK_GRID = {
  cx: 500,
  cy: 390,
  tw: 32,
  th: 16,
  mid: 17,
}

test('全部 15 款 1801 桌椅皮肤在 4 个朝向（1/2/3/4）下均能渲染多部件并正确映射占格与层级', () => {
  const catalog = getSkinCatalog()
  const tableSkinIds = Object.keys(catalog.skins).filter(id => id.startsWith('1801'))
  assert.equal(tableSkinIds.length, 15)

  for (const skinId of tableSkinIds) {
    for (const dir of [1, 2, 3, 4]) {
      const sprite = resolveDecorRenderParts(
        { skinId: Number(skinId), baseId: 18010001 },
        { zoneId: 102, x: 8, y: 6, direction: dir },
        MOCK_GRID,
      )
      assert.ok(sprite, `1801 皮肤 ${skinId} dir=${dir} 解析失败`)
      assert.equal(sprite.skinId, skinId)
      assert.ok(sprite.parts.length >= 2, `1801 皮肤 ${skinId} dir=${dir} 应包含桌与椅部件`)
      assert.ok(sprite.boxWidth > 0 && sprite.boxHeight > 0)

      // 验证 back 层一定排在 front 层之前
      let seenFront = false
      for (const part of sprite.parts) {
        assert.ok(part.width > 0 && part.height > 0)
        assert.ok(part.src.startsWith(`/restaurant-assets/furniture-skins/${skinId}/`))
        if (part.layer === 'front') seenFront = true
        else assert.equal(seenFront, false, `${skinId} dir=${dir} 出现 front 后再绘制 back`)
      }

      const tablePart = sprite.parts.find(p => p.image.includes('table'))
      const chairParts = sprite.parts.filter(p => !p.image.includes('table'))
      assert.ok(tablePart, `${skinId} dir=${dir} 缺少桌面部件`)
      assert.ok(chairParts.length >= 1, `${skinId} dir=${dir} 缺少椅子部件`)

      if (dir === 2 || dir === 3) {
        assert.equal(tablePart.layer, 'front', `${skinId} dir=${dir} 后侧椅视角桌面应在 front 层`)
        assert.ok(chairParts.every(p => p.layer === 'back'), `${skinId} dir=${dir} 后侧椅应在 back 层`)
        assert.ok(sprite.parts.indexOf(tablePart) > sprite.parts.indexOf(chairParts[0]), `${skinId} dir=${dir} 桌面应绘制在后侧椅之后`)
      }
      else {
        assert.equal(tablePart.layer, 'back', `${skinId} dir=${dir} 前侧椅视角桌面应在 back 层`)
        const tableIdx = sprite.parts.indexOf(tablePart)
        assert.ok(chairParts.every(p => sprite.parts.indexOf(p) > tableIdx), `${skinId} dir=${dir} 前侧椅应绘制在桌面之后`)
        const backrest = chairParts.find(p => p.image.includes('backrest'))
        if (backrest) {
          assert.equal(backrest.layer, 'front', `${skinId} dir=${dir} 椅背部件应在 front 层`)
        }
      }

      // 校验 4 向桌/椅局部格 (0,0) 与 (0,1) 旋转到世界坐标的精确位置
      const expectedTableCell = mapLocalCellToWorld(8, 6, 1, 2, dir, 0, 0)
      const expectedChairCell = mapLocalCellToWorld(8, 6, 1, 2, dir, 0, 1)
      assert.deepEqual(tablePart.worldCell, expectedTableCell)
      assert.deepEqual(chairParts[0].worldCell, expectedChairCell)
    }
  }
})

test('目录中全部 146 款皮肤（含 1802~1811 各品类）均可按声明朝向完整解析', () => {
  const catalog = getSkinCatalog()
  const entries = Object.entries(catalog.skins)
  assert.equal(entries.length, 146)

  for (const [skinId, spec] of entries) {
    for (const variant of spec.variants) {
      for (const dir of variant.dirs) {
        const sprite = resolveDecorRenderParts(
          { skinId: Number(skinId) },
          { zoneId: skinId.startsWith('1805') || skinId.startsWith('1806') || skinId.startsWith('1810') || skinId.startsWith('1811') ? 105 : 102, x: 8, y: 6, direction: dir },
          MOCK_GRID,
        )
        assert.ok(sprite, `皮肤 ${skinId} dir=${dir} 解析失败`)
        assert.ok(sprite.parts.length >= 1)
        assert.ok(sprite.boxWidth > 0 && sprite.boxHeight > 0)
      }
    }
  }

  // 门（1806）应包含门框/门体多部件
  const door = resolveDecorRenderParts(
    { skinId: 180600010001, baseId: 18060001 },
    { zoneId: 105, x: 8, y: 2, direction: 1 },
    MOCK_GRID,
  )
  assert.ok(door && door.parts.length >= 2)
  assert.ok(door.parts.some(p => p.image.includes('door')))

  // 地板与墙纸表面纹理
  const floor = resolveFloorSurfaceSkin('180400010001', MOCK_GRID)
  assert.ok(floor && floor.src === '/restaurant-assets/furniture-skins/180400010001/floor_0001.png')
  assert.ok(floor.width > 0 && floor.height > 0)

  const wallRight = resolveWallSurfaceSkin('180500010001', 'right', MOCK_GRID)
  const wallLeft = resolveWallSurfaceSkin('180500010001', 'left', MOCK_GRID)
  assert.ok(wallRight && wallRight.flipX === false && wallRight.src.endsWith('/wall_0101.png'))
  assert.ok(wallLeft && wallLeft.flipX === true && wallLeft.src.endsWith('/wall_0101.png'))
})

test('多等级默认皮肤解析（1801/1802 Lv.1~5）与未知皮肤安全兜底', () => {
  for (let lv = 1; lv <= 5; lv++) {
    assert.equal(resolveDisplaySkinId({ baseId: 18010001, skinId: 0, level: lv }), `18010001000${lv}`)
    assert.equal(resolveDisplaySkinId({ baseId: 18020001, skinId: 0, level: lv }), `18020001000${lv}`)
  }
  // 显式 skinId 优先于等级默认皮肤
  assert.equal(resolveDisplaySkinId({ baseId: 18010001, skinId: 180100010018, level: 5 }), '180100010018')
  // 未知皮肤安全返回空字符串 / null，不抛错
  assert.equal(resolveDisplaySkinId({ baseId: 99999999, skinId: 0, level: 1 }), '')
  assert.equal(resolveDecorRenderParts({ baseId: 99999999, skinId: 0 }, { zoneId: 102, x: 8, y: 6, direction: 1 }, MOCK_GRID), null)
})

test('computeStreetBackgroundRect 严格对齐官方地图配置并应用草坪边界上移补偿，12×12 / 15×15 / 21×21 顶角 (3,3) 比例恒定', () => {
  const expectedAnchorRatioY = 2024 / 5000 + STREET_BG_SHIFT_UP_Y_RATIO
  const grids = [
    { name: '12x12', cx: 500, cy: 422.7, tw: 30, th: 15, mid: 17 },
    { name: '15x15', cx: 500, cy: 420.4, tw: 28.67, th: 14.335, mid: 20 },
    { name: '21x21', cx: 500, cy: 406.6, tw: 20.48, th: 10.24, mid: 26 },
  ]
  for (const g of grids) {
    const rect = computeStreetBackgroundRect(g, 1000, 700)
    assert.equal(rect.src, STREET_BACKGROUND_SRC)
    assert.deepEqual(rect.anchorCell, [3, 3])
    assert.ok(rect.width > 0 && rect.height > 0, `${g.name} 尺寸应为正`)
    assert.ok(Math.abs(rect.width - rect.height) < 1e-6, `${g.name} 官方街景 5000×5000 应保持正方形比例`)
    assert.ok(Math.abs(rect.anchorRatioX - 0.5) < 1e-6, `${g.name} 水平锚点比例应为 0.5，实得 ${rect.anchorRatioX}`)
    assert.ok(Math.abs(rect.anchorRatioY - expectedAnchorRatioY) < 1e-6, `${g.name} 垂直锚点比例应为 ${expectedAnchorRatioY.toFixed(6)}，实得 ${rect.anchorRatioY}`)
    assert.ok(rect.top < 0 && rect.top + rect.height > 700, `${g.name} 街景纵向应铺满 700px 舞台高度`)
  }
})

test('官方 4 套格局方案在 12×12 与 21×21 房间套用时均不越界、不重叠、不增删且完整保留皮肤与等级', () => {
  const schemes = getOfficialLayoutSchemes()
  assert.equal(schemes.length, 4)
  assert.deepEqual(schemes.map(s => s.id), [1, 2, 3, 4])
  assert.deepEqual(schemes.map(s => s.shortName), ['单桌', '对桌', '双桌', '大桌'])
  for (const s of schemes) {
    assert.equal(s.slots.length, 40, `方案 ${s.name} 应含 40 个槽位`)
    assert.equal(s.slots.filter(slot => slot.typeCode === 1).length, 30)
    assert.equal(s.slots.filter(slot => slot.typeCode === 2).length, 8)
    assert.equal(s.slots.filter(slot => slot.typeCode === 10).length, 2)
  }

  const buildSampleRoom = (tableCount, stoveCount, wallDecorCount) => {
    const list = [
      { instanceId: 1, baseId: 18060001, furnitureTypeCode: 6, gridWidth: 2, gridHeight: 1, canDrag: false, skinId: 180600010011, level: 1, pos: { zoneId: 105, x: 8, y: 2, direction: 1 } },
      { instanceId: 2, baseId: 18070001, furnitureTypeCode: 7, gridWidth: 1, gridHeight: 1, canDrag: false, skinId: 180700010015, level: 1, pos: { zoneId: 107, x: 3, y: 3, direction: 1 } },
      { instanceId: 3, baseId: 18030001, furnitureTypeCode: 3, gridWidth: 1, gridHeight: 1, canDrag: false, skinId: 180300010018, level: 1, pos: { zoneId: 103, x: 6, y: 5, direction: 1 } },
      { instanceId: 4, baseId: 18080001, furnitureTypeCode: 8, gridWidth: 2, gridHeight: 1, canDrag: true, skinId: 180800010001, level: 1, pos: { zoneId: 102, x: 8, y: 8, direction: 4 } },
    ]
    let nextId = 100
    for (let i = 0; i < tableCount; i++) {
      list.push({
        instanceId: nextId++,
        baseId: 18010001,
        furnitureTypeCode: 1,
        gridWidth: 1,
        gridHeight: 2,
        canDrag: true,
        skinId: i % 2 === 0 ? 180100010018 : 0,
        displaySkinId: i % 2 === 0 ? 180100010018 : 180100010003,
        level: (i % 5) + 1,
        pos: { zoneId: 102, x: 7 + (i % 3) * 2, y: 3 + Math.floor(i / 3) * 2, direction: 2 },
      })
    }
    for (let i = 0; i < stoveCount; i++) {
      list.push({
        instanceId: nextId++,
        baseId: 18020001,
        furnitureTypeCode: 2,
        gridWidth: 1,
        gridHeight: 1,
        canDrag: true,
        skinId: 180200010024,
        displaySkinId: 180200010024,
        level: (i % 5) + 1,
        pos: { zoneId: 101, x: 3 + (i % 3), y: 5 + Math.floor(i / 3), direction: 1 },
      })
    }
    for (let i = 0; i < wallDecorCount; i++) {
      list.push({
        instanceId: nextId++,
        baseId: 18100014,
        furnitureTypeCode: 10,
        gridWidth: 1,
        gridHeight: 1,
        canDrag: true,
        skinId: 181000140001,
        displaySkinId: 181000140001,
        level: 1,
        pos: { zoneId: 105, x: 4 + i * 7, y: 2, direction: 1 },
      })
    }
    return list
  }

  const checkNoBoundsOrOverlapError = (placements, maxX, maxY, label) => {
    const footprint = (item) => {
      const dir = Number(item.pos.direction || 1)
      const w = Number(item.gridWidth || 1)
      const h = Number(item.gridHeight || 1)
      return (dir === 2 || dir === 4) ? { w: h, h: w } : { w, h }
    }
    const zoneLimit = (zoneId) => {
      if (zoneId === 101) return { minX: 3, maxX: 5, minY: 5, maxY }
      if (zoneId === 102) return { minX: 7, maxX, minY: 3, maxY }
      if (zoneId === 103) return { minX: 6, maxX: 6, minY: 3, maxY }
      if (zoneId === 105) return { minX: 3, maxX, minY: 2, maxY: 2 }
      if (zoneId === 106) return { minX: 2, maxX: 2, minY: 3, maxY }
      if (zoneId === 107) return { minX: 3, maxX: 5, minY: 3, maxY: 4 }
      return { minX: 3, maxX, minY: 3, maxY }
    }
    for (let i = 0; i < placements.length; i++) {
      const a = placements[i]
      const afp = footprint(a)
      const zb = zoneLimit(a.pos.zoneId)
      assert.ok(
        a.pos.x >= zb.minX && a.pos.y >= zb.minY && a.pos.x + afp.w - 1 <= zb.maxX && a.pos.y + afp.h - 1 <= zb.maxY,
        `${label} 家具 #${a.instanceId} 越界: zone=${a.pos.zoneId} (${a.pos.x},${a.pos.y}) ${afp.w}×${afp.h}`,
      )
      for (let j = i + 1; j < placements.length; j++) {
        const b = placements[j]
        // 地毯(type=8)允许与地面设施叠放
        if (a.furnitureTypeCode === 8 || b.furnitureTypeCode === 8) continue
        const bfp = footprint(b)
        const overlapX = a.pos.x < b.pos.x + bfp.w && a.pos.x + afp.w > b.pos.x
        const overlapY = a.pos.y < b.pos.y + bfp.h && a.pos.y + afp.h > b.pos.y
        assert.equal(
          overlapX && overlapY,
          false,
          `${label} 家具 #${a.instanceId} 与 #${b.instanceId} 重叠`,
        )
      }
    }
  }

  for (const room of [
    { name: '12x12', maxX: 14, maxY: 14, tables: 12, stoves: 6, walls: 2 },
    { name: '21x21', maxX: 23, maxY: 23, tables: 30, stoves: 8, walls: 2 },
  ]) {
    const sample = buildSampleRoom(room.tables, room.stoves, room.walls)
    for (const scheme of schemes) {
      const res = applyOfficialLayoutScheme(scheme.id, sample, { minX: 3, maxX: room.maxX, minY: 3, maxY: room.maxY })
      assert.equal(res.placements.length, sample.length, `${room.name} ${scheme.name} 不应增删家具`)
      assert.ok(res.matchedCount > 0, `${room.name} ${scheme.name} 应匹配至少 1 件可移动家具`)

      // 校验每件家具的 instanceId / skinId / displaySkinId / level 完整保留，且固定件位置不变
      for (let i = 0; i < sample.length; i++) {
        const orig = sample[i]
        const next = res.placements[i]
        assert.equal(next.instanceId, orig.instanceId)
        assert.equal(next.skinId, orig.skinId)
        assert.equal(next.displaySkinId, orig.displaySkinId)
        assert.equal(next.level, orig.level)
        if (!orig.canDrag) {
          assert.deepEqual(next.pos, orig.pos, `${room.name} ${scheme.name} 固定设施不应移动`)
        }
      }
      checkNoBoundsOrOverlapError(res.placements, room.maxX, room.maxY, `${room.name}/${scheme.name}`)
    }
  }
})

test('RestaurantDecorRoom.vue 为右墙门洞定义镂空遮罩且保留门上方连续墙头横梁契约', () => {
  const source = readFileSync(new URL('../src/components/RestaurantDecorRoom.vue', import.meta.url), 'utf8')
  assert.match(source, /const doorWallCutouts = computed\(/, '应定义 doorWallCutouts 计算属性')
  assert.ok(source.includes('const cutH = g.tw * 2.88'), 'doorWallCutouts 应使用 const cutH = g.tw * 2.88 收敛高度，保留门上方墙头横梁')
  assert.ok(source.includes('<mask id="decor-right-wall-cutout">'), '应声明 <mask id="decor-right-wall-cutout">')
  assert.match(
    source,
    /<g\s+class="decor-right-wall-group"[^>]*url\(#decor-right-wall-cutout\)/,
    'decor-right-wall-group 应绑定 url(#decor-right-wall-cutout)',
  )
  assert.equal(source.includes('doorWallColumns'), false, '不应再包含 doorWallColumns 跳过 wallTiles.right 的逻辑')
})
