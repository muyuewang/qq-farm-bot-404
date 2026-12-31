import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const friendStoreSource = readFileSync(resolve(here, '../src/stores/friend.ts'), 'utf8')

function extractBuildPlantSummaryFromDetail() {
  const match = friendStoreSource.match(/function buildPlantSummaryFromDetail\(lands: any\[\], summary: any\) \{[\s\S]*?\n  \}/)
  assert.ok(match, 'web/src/stores/friend.ts 应包含 buildPlantSummaryFromDetail')
  const jsBody = match[0]
    .replace('function buildPlantSummaryFromDetail(lands: any[], summary: any)', 'function buildPlantSummaryFromDetail(lands, summary)')
    .replace('(predicate: (land: any) => boolean)', '(predicate)')
  // eslint-disable-next-line no-new-func
  return new Function(`${jsBody}; return buildPlantSummaryFromDetail;`)()
}

test('buildPlantSummaryFromDetail 优先采信后端 summary.stealable，避免展开土地把已过滤地块重新算成可偷', () => {
  const buildPlantSummaryFromDetail = extractBuildPlantSummaryFromDetail()
  const detailLands = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1,
    unlocked: true,
    occupiedByMaster: false,
    status: 'stealable',
    needWater: false,
    needWeed: false,
    needBug: false,
  }))
  const summary = {
    stealable: [],
    needWater: [1],
    needWeed: [],
    needBug: [2, 3],
  }

  const result = buildPlantSummaryFromDetail(detailLands, summary)
  assert.deepEqual(result, {
    stealNum: 0,
    dryNum: 1,
    weedNum: 0,
    insectNum: 2,
  })
})

test('buildPlantSummaryFromDetail 兜底按地块统计时跳过未解锁地块与多格副地 occupiedByMaster', () => {
  const buildPlantSummaryFromDetail = extractBuildPlantSummaryFromDetail()
  const detailLands = [
    { id: 1, unlocked: true, occupiedByMaster: false, status: 'stealable', needWater: true, needWeed: false, needBug: false },
    { id: 2, unlocked: true, occupiedByMaster: true, status: 'stealable', needWater: true, needWeed: true, needBug: true },
    { id: 3, unlocked: false, occupiedByMaster: false, status: 'stealable', needWater: true, needWeed: true, needBug: true },
  ]

  const result = buildPlantSummaryFromDetail(detailLands, null)
  assert.deepEqual(result, {
    stealNum: 1,
    dryNum: 1,
    weedNum: 0,
    insectNum: 0,
  })
})
