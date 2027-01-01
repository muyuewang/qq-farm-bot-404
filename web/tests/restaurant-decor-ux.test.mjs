import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  clampStagePan,
  clampStageZoom,
  computePendingRemainingQuota,
  createDecorHistory,
  filterDecorCatalogItems,
  isDiamondDecorItem,
  screenToStageCoords,
  STAGE_MAX_ZOOM,
  STAGE_MIN_ZOOM,
  summarizeDecorDraftChanges,
  zoomStageAtPoint,
} from '../src/utils/restaurant-decor-ux.ts'

describe('restaurant-decor-ux viewport zoom & pan', () => {
  it('clamps zoom within supported bounds and handles invalid values', () => {
    assert.equal(clampStageZoom(0.2), STAGE_MIN_ZOOM)
    assert.equal(clampStageZoom(5), STAGE_MAX_ZOOM)
    assert.equal(clampStageZoom(1.4), 1.4)
    assert.equal(clampStageZoom(Number.NaN), 1)
  })

  it('centers viewport when zoom <= 1 and clamps pan bounds when zoomed in', () => {
    const centered = clampStagePan(200, -150, 0.85, 1000, 700)
    assert.equal(centered.panX, 75)
    assert.equal(centered.panY, 52.5)

    const clamped = clampStagePan(500, -2000, 2, 1000, 700, 80)
    assert.equal(clamped.panX, 80)
    assert.equal(clamped.panY, -780)
  })

  it('zooms around an anchor point and accurately inverts screen coordinates', () => {
    const start = { zoom: 1, panX: 0, panY: 0 }
    const zoomed = zoomStageAtPoint(start, 2, 500, 350, 1000, 700)
    assert.equal(zoomed.zoom, 2)
    assert.equal(zoomed.panX, -500)
    assert.equal(zoomed.panY, -350)

    const rect = { left: 100, top: 50, width: 1000, height: 700 }
    // Anchor at screen (600, 400) -> container (500, 350) -> stage (500, 350)
    const pt = screenToStageCoords(600, 400, rect, zoomed, 1000, 700)
    assert.equal(pt.sx, 500)
    assert.equal(pt.sy, 350)

    // Top-left of visible zoomed viewport -> stage (250, 175)
    const tl = screenToStageCoords(100, 50, rect, zoomed, 1000, 700)
    assert.equal(tl.sx, 250)
    assert.equal(tl.sy, 175)
  })
})

describe('restaurant-decor-ux undo/redo history', () => {
  it('supports push, undo, redo, branching clear, and deep cloning', () => {
    const history = createDecorHistory(3)
    const s0 = [{ id: 1, x: 3 }]
    const s1 = [{ id: 1, x: 4 }]
    const s2 = [{ id: 1, x: 5 }]

    assert.equal(history.canUndo(), false)
    assert.equal(history.canRedo(), false)

    history.push(s0)
    // Mutating original array should not mutate stored snapshot
    s0[0].x = 99
    history.push(s1)

    assert.deepEqual(history.counts(), { undo: 2, redo: 0 })

    const back1 = history.undo(s2)
    assert.deepEqual(back1, [{ id: 1, x: 4 }])
    assert.deepEqual(history.counts(), { undo: 1, redo: 1 })

    const back0 = history.undo(back1)
    assert.deepEqual(back0, [{ id: 1, x: 3 }])
    assert.deepEqual(history.counts(), { undo: 0, redo: 2 })
    assert.equal(history.undo(back0), null)

    const fwd1 = history.redo(back0)
    assert.deepEqual(fwd1, [{ id: 1, x: 4 }])

    // New edit clears redo branch
    history.push(fwd1)
    assert.equal(history.canRedo(), false)
    assert.deepEqual(history.counts(), { undo: 2, redo: 0 })

    // Capacity cap of 3
    history.push([{ id: 1, x: 6 }])
    history.push([{ id: 1, x: 7 }])
    assert.equal(history.counts().undo, 3)

    history.clear()
    assert.deepEqual(history.counts(), { undo: 0, redo: 0 })
  })
})

describe('restaurant-decor-ux catalog filter, summary & quota', () => {
  const sampleCatalog = [
    { cfgId: 101, furnitureCfgId: 18010001, name: '樱花餐桌', category: '基础设施', furnitureType: '桌椅', skinTheme: '樱花', owned: 2, isSkin: false, priceItemId: 1001, price: 500 },
    { cfgId: 102, furnitureCfgId: 18080001, name: '星空地毯', category: '地毯', furnitureType: '地毯', skinTheme: '星空', owned: 0, isSkin: false, priceItemId: 1004, price: 60 },
    { cfgId: 201, furnitureCfgId: 180100010005, name: '海洋桌椅皮肤', category: '基础设施', furnitureType: '桌椅', skinTheme: '海洋', owned: 1, isSkin: true, priceName: '美食金币', price: 1200 },
    { cfgId: 202, furnitureCfgId: 180500010008, name: '梦幻星河墙纸', category: '墙饰', furnitureType: '墙纸', skinTheme: '星河', owned: 0, isSkin: true, priceName: '钻石', price: 120 },
  ]

  it('detects diamond items by currency ID or name', () => {
    assert.equal(isDiamondDecorItem(sampleCatalog[0]), false)
    assert.equal(isDiamondDecorItem(sampleCatalog[1]), true)
    assert.equal(isDiamondDecorItem(sampleCatalog[2]), false)
    assert.equal(isDiamondDecorItem(sampleCatalog[3]), true)
  })

  it('filters by tab, category, quickFilter, and multi-token search query', () => {
    const ownedBuild = filterDecorCatalogItems(sampleCatalog, { tab: 'build', quickFilter: 'owned' })
    assert.deepEqual(ownedBuild.map(i => i.cfgId), [101])

    const goldOnlyAll = filterDecorCatalogItems(sampleCatalog, { quickFilter: 'goldOnly' })
    assert.deepEqual(goldOnlyAll.map(i => i.cfgId), [101, 201])

    const skinSearch = filterDecorCatalogItems(sampleCatalog, { tab: 'skin', category: '墙纸', query: '星河 202' })
    assert.deepEqual(skinSearch.map(i => i.cfgId), [202])
  })

  it('summarizes draft changes for both added/updated/removedInstanceIds and add/update/remove shapes', () => {
    assert.deepEqual(
      summarizeDecorDraftChanges({ added: [{}, {}], updated: [{}], removedInstanceIds: [11, 12, 13] }),
      { added: 2, updated: 1, removed: 3, total: 6 },
    )
    assert.deepEqual(
      summarizeDecorDraftChanges({ add: [{}], update: [{}, {}], remove: [] }),
      { added: 1, updated: 2, removed: 0, total: 3 },
    )
  })

  it('computes remaining placement quota for continuous placement', () => {
    const pending = { furnitureCfgId: 18010001, baseId: 18010001, limit: 4, isSkin: false }
    const active = [
      { furnitureCfgId: 18010001, baseId: 18010001 },
      { furnitureCfgId: 18010001, baseId: 18010001 },
      { furnitureCfgId: 18020001, baseId: 18020001 },
    ]
    assert.deepEqual(computePendingRemainingQuota(pending, active), { limit: 4, placed: 2, remaining: 2 })
    assert.deepEqual(computePendingRemainingQuota({ ...pending, limit: 0 }, active), { limit: 0, placed: 2, remaining: null })
    assert.deepEqual(computePendingRemainingQuota({ ...pending, isSkin: true }, active), { limit: 0, placed: 0, remaining: null })
  })
})
