import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'

import {
  buildClaimDecorCommand,
  buildFriendCleanCommand,
  buildFriendMosquitoCommand,
  buildFriendProduceCommand,
  buildFriendStealCommand,
  buildFriendStrokeCommand,
  buildSelfAnimalCommand,
  commandToRanchActionPayload,
} from '../src/components/ranch/scene/ranch-scene-commands.ts'
import { buildRanchBody, buildRanchDirectBody } from '../src/utils/ranch.ts'

const sampleAnimal = {
  id: 101,
  ranchId: 'coop-1',
  animalId: 60001,
  name: '小鸡',
  stage: 3,
  stageName: '成熟期',
  stageScale: 1,
  scaleBp: 10000,
  grassBlocked: false,
  deliveringUntilMs: null,
  canProduce: true,
  canHarvest: true,
  mutation: { type: 0, scaleBp: 10000 },
  stroked: false,
  canStroke: true,
  actions: [],
}

test('command builders enforce enabled flags and friend quotas', () => {
  assert.equal(
    buildSelfAnimalCommand(sampleAnimal, {
      action: 'harvest',
      label: '收获',
      enabled: false,
      reason: '不可收获',
      danger: false,
      input: { ranchId: 'coop-1', animalId: 101 },
    }),
    null,
  )

  const selfHarvest = buildSelfAnimalCommand(sampleAnimal, {
    action: 'harvest',
    label: '收获',
    enabled: true,
    reason: '',
    danger: false,
    input: { ranchId: 'coop-1', animalId: 101 },
  })
  assert.equal(selfHarvest?.kind, 'self-animal')
  assert.equal(selfHarvest?.action, 'harvest')

  assert.equal(buildClaimDecorCommand({ slot: 1, itemId: 60001, animalId: 60001, name: '黄金鸡', color: 1, pendingGifts: 0, canClaimGift: false, scaleBp: 10000 }), null)
  assert.deepEqual(
    buildClaimDecorCommand({ slot: 2, itemId: 60001, animalId: 60001, name: '黄金鸡', color: 1, pendingGifts: 3, canClaimGift: true, scaleBp: 10000 }),
    { kind: 'claim-decor', slot: 2, name: '黄金鸡' },
  )

  const fullSummary = {
    strokeRemaining: 3,
    mosquitoRemaining: 2,
    cleanableHazards: 1,
    canSteal: true,
    canMidwife: true,
    mosquitoRoomByRanch: { 'coop-1': 2, 'shed-full': 0 },
  }

  assert.ok(buildFriendStrokeCommand('coop-1', sampleAnimal, fullSummary))
  assert.equal(buildFriendStrokeCommand('coop-1', { ...sampleAnimal, stroked: true }, fullSummary), null)
  assert.equal(buildFriendStrokeCommand('coop-1', sampleAnimal, { ...fullSummary, strokeRemaining: 0 }), null)

  assert.ok(buildFriendMosquitoCommand('coop-1', '鸡窝', fullSummary))
  assert.equal(buildFriendMosquitoCommand('shed-full', '牛棚', fullSummary), null)
  assert.equal(buildFriendMosquitoCommand('coop-1', '鸡窝', { ...fullSummary, mosquitoRemaining: 0 }), null)

  assert.deepEqual(buildFriendStealCommand(fullSummary), { kind: 'friend-steal' })
  assert.equal(buildFriendStealCommand({ ...fullSummary, canSteal: false }), null)

  assert.deepEqual(buildFriendCleanCommand(fullSummary), { kind: 'friend-clean' })
  assert.equal(buildFriendCleanCommand({ ...fullSummary, cleanableHazards: 0 }), null)

  assert.deepEqual(buildFriendProduceCommand(fullSummary), { kind: 'friend-produce' })
  assert.equal(buildFriendProduceCommand({ ...fullSummary, canMidwife: false }), null)
})

test('all RanchSceneCommands map to valid buildRanchBody / buildRanchDirectBody payloads without faking direct', () => {
  const cases = [
    {
      cmd: { kind: 'self-animal', ranchId: 'coop-1', animalId: 101, action: 'harvest', input: { ranchId: 'coop-1', animalId: 101 }, label: '收获', danger: false },
      expectDirect: true,
    },
    {
      cmd: { kind: 'self-animal', ranchId: 'coop-1', animalId: 101, action: 'release', input: { ranchId: 'coop-1', animalId: 101 }, label: '放生', danger: true },
      expectDirect: false,
    },
    {
      cmd: { kind: 'claim-decor', slot: 1, name: '黄金鸡' },
      expectDirect: false,
    },
    {
      cmd: { kind: 'friend-stroke', ranchId: 'coop-1', animalId: 101, animalName: '小鸡' },
      expectDirect: false,
    },
    {
      cmd: { kind: 'friend-steal' },
      expectDirect: false,
    },
    {
      cmd: { kind: 'friend-clean' },
      expectDirect: false,
    },
    {
      cmd: { kind: 'friend-produce' },
      expectDirect: true,
    },
    {
      cmd: { kind: 'friend-mosquito', ranchId: 'coop-1', ranchName: '鸡窝' },
      expectDirect: false,
    },
  ]

  for (const row of cases) {
    const mapped = commandToRanchActionPayload(row.cmd, '123456')
    assert.equal(mapped.direct, row.expectDirect, `direct mismatch for ${row.cmd.kind}/${mapped.action}`)

    const quoteBody = buildRanchBody(mapped.action, mapped.input)
    assert.equal(quoteBody.ok, true, `buildRanchBody failed for ${row.cmd.kind}/${mapped.action}: ${quoteBody.ok ? '' : quoteBody.error}`)

    const directBody = buildRanchDirectBody(mapped.action, mapped.input)
    if (row.expectDirect) {
      assert.equal(directBody.ok, true, `buildRanchDirectBody failed for ${mapped.action}`)
    }
    else {
      assert.equal(directBody.ok, false, `non-direct action ${mapped.action} must be rejected by buildRanchDirectBody`)
    }
  }
})
