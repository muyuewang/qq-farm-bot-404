import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { shouldWheelZoom } from '../src/components/ranch/scene/ranch-projection.ts'
import { mapFriendRanch, mapRanchState } from '../src/utils/ranch.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(__dirname, '../src')

test('mapRanchState maps scene DTO (including stageScale, scaleBp, shineWalkers null vs array) and degrades legacy payloads', () => {
  const legacy = mapRanchState({
    serverTime: 1_700_000_000_000,
    facilities: [],
    items: [],
  })
  assert.equal(legacy.scene, null)

  const withNullWalkers = mapRanchState({
    serverTime: 1_700_000_000_000,
    facilities: [],
    items: [],
    scene: {
      gridWidth: 25,
      gridHeight: 25,
      cells: [{ id: 1, x: 0, y: 0, status: 1, occupiedBy: '0' }],
      facilities: [
        {
          id: 'coop-1',
          moduleType: 6,
          kind: 'coop',
          name: '鸡窝',
          level: 2,
          positionX: 2,
          positionY: 2,
          width: 5,
          height: 5,
          occupiedCellIds: [1],
          canActivate: false,
          feed: null,
          animals: [
            {
              id: 11,
              ranchId: 'coop-1',
              animalId: 60001,
              name: '小鸡',
              stage: 2,
              stageName: '成长期',
              stageScale: 0.72,
              scaleBp: 15000,
              grassBlocked: false,
              deliveringUntilMs: null,
              canProduce: true,
              canHarvest: false,
              mutation: { type: 1, scaleBp: 15000 },
              actions: [],
            },
          ],
          shelves: [],
          hazards: [],
        },
      ],
      shineWalkers: null,
    },
  })

  assert.ok(withNullWalkers.scene)
  assert.equal(withNullWalkers.scene.shineWalkers, null)
  const mappedAnimal = withNullWalkers.scene.facilities[0].animals[0]
  assert.equal(mappedAnimal.stageScale, 0.72)
  assert.equal(mappedAnimal.scaleBp, 15000)
  // Legacy payload without appearance degrades safely with default appearance
  assert.ok(mappedAnimal.appearance, 'legacy animal should receive safe default appearance')
  assert.equal(mappedAnimal.appearance.isGiant, true)
  assert.equal(mappedAnimal.appearance.isShine, false)
  assert.equal(mappedAnimal.appearance.variantSuffix, null)

  const withWalkers = mapRanchState({
    serverTime: 1_700_000_000_000,
    scene: {
      gridWidth: 25,
      gridHeight: 25,
      cells: [],
      facilities: [],
      shineWalkers: [
        { slot: 1, itemId: 60001, animalId: 60001, name: '黄金鸡', colorId: 1, tier: 4, pendingGifts: 1, nextDropAtMs: 0, dropIntervalMs: 3600000 },
      ],
    },
  })
  assert.equal(withWalkers.scene?.shineWalkers?.length, 1)
  assert.equal(withWalkers.scene?.shineWalkers?.[0].colorId, 1)
  assert.equal(withWalkers.scene?.shineWalkers?.[0].key, 'panel:1')
  assert.equal(withWalkers.scene?.shineWalkers?.[0].canClaimReward, true)
})

test('mapFriendRanch maps scene DTO with stroked/canStroke and degrades when absent', () => {
  const legacy = mapFriendRanch({ gid: '100', level: 5, ranches: [] })
  assert.equal(legacy.scene, null)

  const mapped = mapFriendRanch({
    gid: '100',
    level: 8,
    ranches: [],
    scene: {
      gridWidth: 25,
      gridHeight: 25,
      cells: [],
      facilities: [
        {
          id: 'r-1',
          moduleType: 6,
          kind: 'coop',
          name: '好友鸡窝',
          level: 3,
          positionX: 4,
          positionY: 4,
          width: 5,
          height: 5,
          occupiedCellIds: [],
          canActivate: false,
          feed: null,
          animals: [
            {
              id: 55,
              ranchId: 'r-1',
              animalId: 60002,
              name: '小鸭',
              stage: 3,
              stageName: '成熟期',
              stageScale: 1,
              scaleBp: 10000,
              stroked: true,
              canStroke: false,
              actions: [],
            },
          ],
          shelves: [],
          hazards: [],
        },
      ],
      shineWalkers: null,
    },
  })

  assert.ok(mapped.scene)
  assert.equal(mapped.scene.shineWalkers, null)
  assert.equal(mapped.scene.facilities[0].animals[0].stroked, true)
  assert.equal(mapped.scene.facilities[0].animals[0].canStroke, false)

  const mappedWithFriendWalker = mapFriendRanch({
    gid: '101',
    level: 9,
    ranches: [],
    scene: {
      gridWidth: 25,
      gridHeight: 25,
      cells: [],
      facilities: [],
      shineWalkers: [
        {
          key: 'entity:9001',
          entityId: '9001',
          slot: 0,
          itemId: 26702,
          animalId: 60005,
          name: '闪耀火鸡',
          colorId: 4,
          colorName: '白晶',
          variantSuffix: 'white',
          tier: 4,
          tierName: '璀璨',
          score: 8800,
          stageScale: 0.9,
          canClaimReward: false,
          pendingGifts: 2,
        },
      ],
    },
  })
  const fw = mappedWithFriendWalker.scene?.shineWalkers?.[0]
  assert.ok(fw)
  assert.equal(fw.animalId, 60005)
  assert.equal(fw.colorId, 4)
  assert.equal(fw.variantSuffix, 'white')
  assert.equal(fw.stageScale, 0.9)
  assert.equal(fw.canClaimReward, false)
})

test('RanchAnimalsPanel, RanchFriendsPanel, and RanchSceneCanvas satisfy mount, fallback, and scroll-guard invariants', () => {
  const repoRoot = path.resolve(__dirname, '../..')
  for (const rel of [
    'web/src/components/ranch/scene/',
    'web/src/components/ranch/RanchAnimalsPanel.vue',
    'web/src/components/ranch/RanchFriendsPanel.vue',
    'web/src/stores/ranch.ts',
    'web/src/utils/ranch.ts',
    'core/src/services/ranch/state.ts',
    'core/src/services/ranch/friends.ts',
  ]) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `expected source path to exist: ${rel}`)
  }
  const animalsPanel = fs.readFileSync(path.join(WEB_SRC, 'components/ranch/RanchAnimalsPanel.vue'), 'utf8')
  const friendsPanel = fs.readFileSync(path.join(WEB_SRC, 'components/ranch/RanchFriendsPanel.vue'), 'utf8')
  const sceneCanvas = fs.readFileSync(path.join(WEB_SRC, 'components/ranch/scene/RanchSceneCanvas.vue'), 'utf8')

  const canvasIdx = animalsPanel.indexOf('<RanchSceneCanvas')
  const feedMenuIdx = animalsPanel.indexOf('<RanchFeedMenu')
  assert.ok(canvasIdx > 0 && feedMenuIdx > 0 && canvasIdx < feedMenuIdx, 'RanchSceneCanvas must be mounted near top before RanchFeedMenu')
  assert.ok(!animalsPanel.includes('setInterval'), 'RanchAnimalsPanel must not use setInterval')
  assert.ok(animalsPanel.includes('claimDecorReward'), 'RanchAnimalsPanel must wire claimDecorReward')
  assert.ok(
    animalsPanel.includes('当前后端尚未下发牧场网格数据，重启后端后刷新即可查看牧场实景'),
    'RanchAnimalsPanel must show degraded fallback banner when state.scene is null',
  )

  assert.ok(friendsPanel.includes('<RanchSceneCanvas'), 'RanchFriendsPanel must mount RanchSceneCanvas')
  assert.ok(friendsPanel.includes('mode="friend"'), 'RanchFriendsPanel must pass mode="friend"')
  const friendCanvasBlock = friendsPanel.slice(friendsPanel.indexOf('<RanchSceneCanvas'), friendsPanel.indexOf('/>', friendsPanel.indexOf('<RanchSceneCanvas')))
  assert.ok(!/\bcompact\b/.test(friendCanvasBlock), 'RanchFriendsPanel should not pass compact to RanchSceneCanvas')
  assert.ok(friendsPanel.includes('重启后端后刷新可查看好友牧场实景'), 'RanchFriendsPanel must show friend degraded fallback copy')
  for (const handler of ['requestStroke', 'requestSteal', 'requestClean', 'requestProduce', 'requestMosquito']) {
    assert.ok(friendsPanel.includes(handler), `RanchFriendsPanel must delegate to ${handler}`)
  }

  assert.ok(sceneCanvas.includes('shouldWheelZoom'), 'RanchSceneCanvas must gate wheel zoom via shouldWheelZoom')
  assert.ok(!sceneCanvas.includes('useRanchStore'), 'RanchSceneCanvas must stay pure and not import useRanchStore')
  assert.ok(!sceneCanvas.includes("from '@/api'"), 'RanchSceneCanvas must stay pure and not import api/axios')
  assert.ok(!sceneCanvas.includes('setSpineActorSkin'), 'RanchSceneCanvas must not call setSpineActorSkin on walkers/animals')
  assert.ok(sceneCanvas.includes('@media (min-width: 1024px)'), 'RanchSceneCanvas must define desktop two-column grid breakpoint')
  assert.ok(!sceneCanvas.includes('.ranch-scene-root.is-compact'), 'RanchSceneCanvas must not force single-column via .ranch-scene-root.is-compact')
  const inspectorStyleMatch = sceneCanvas.match(/\.ranch-scene-inspector\s*\{[^}]*\}/)
  assert.ok(inspectorStyleMatch, 'expected .ranch-scene-inspector rule')
  assert.ok(!inspectorStyleMatch[0].includes('overflow-y: auto'), '.ranch-scene-inspector must not have inner vertical scrollbar')
  assert.ok(sceneCanvas.includes('栏舍列表') && sceneCanvas.includes('返回栏舍'), 'right inspector must have return-to-list and return-to-pen buttons')

  assert.equal(shouldWheelZoom({ ctrlKey: false, metaKey: false }), false)
  assert.equal(shouldWheelZoom({ ctrlKey: true, metaKey: false }), true)
  assert.equal(shouldWheelZoom({ ctrlKey: false, metaKey: true }), true)

  // Regression guard: internal focus/selection must not emit focusFacility (which scrolls page away);
  // only explicit scrollToFacilityCard emits focusFacility once.
  const extractFnBody = (src, name) => {
    const start = src.indexOf(`function ${name}(`)
    assert.ok(start >= 0, `expected function ${name} in RanchSceneCanvas.vue`)
    const braceStart = src.indexOf('{', start)
    let depth = 0
    for (let i = braceStart; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0)
          return src.slice(braceStart, i + 1)
      }
    }
    throw new Error(`unclosed function body for ${name}`)
  }

  for (const fnName of ['focusFacility', 'clearFocus', 'selectPenAnimal', 'onPointerUp']) {
    const body = extractFnBody(sceneCanvas, fnName)
    assert.ok(!body.includes("emit('focusFacility'"), `${fnName} must not emit focusFacility and pull page scroll`)
  }
  const scrollFnBody = extractFnBody(sceneCanvas, 'scrollToFacilityCard')
  assert.ok(scrollFnBody.includes("emit('focusFacility', facilityId)"), 'scrollToFacilityCard must emit focusFacility')
  assert.ok(!scrollFnBody.includes('scrollIntoView'), 'scrollToFacilityCard must not call scrollIntoView directly')

  // Bubble enlarged metrics, hit-box priority before hitTestScene/clearFocus, and mosquito scale guard
  assert.ok(sceneCanvas.includes('BUBBLE_DRAW_METRICS'), 'RanchSceneCanvas must use BUBBLE_DRAW_METRICS')
  assert.ok(sceneCanvas.includes('lastBubbleHitBoxes'), 'RanchSceneCanvas must track lastBubbleHitBoxes per frame')
  assert.ok(sceneCanvas.includes('MOSQUITO_DRAW_SCALE = 0.28'), 'RanchSceneCanvas must set MOSQUITO_DRAW_SCALE = 0.28')

  const pointerUpBody = extractFnBody(sceneCanvas, 'onPointerUp')
  const bubbleHitIdx = pointerUpBody.indexOf('pickBubbleHit(lastBubbleHitBoxes')
  const hitTestIdx = pointerUpBody.indexOf('hitTestScene(')
  const clearFocusIdx = pointerUpBody.indexOf('clearFocus()')
  assert.ok(bubbleHitIdx > 0 && hitTestIdx > bubbleHitIdx, 'onPointerUp must run pickBubbleHit before hitTestScene')
  assert.ok(clearFocusIdx > hitTestIdx, 'clearFocus must stay after hitTestScene and never run on bubble hit')
  const bubbleBranch = pointerUpBody.slice(bubbleHitIdx, hitTestIdx)
  assert.ok(bubbleBranch.includes('return'), 'bubble hit branch must return early without falling through to clearFocus')
})
