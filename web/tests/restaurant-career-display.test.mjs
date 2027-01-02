import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import {
  decorBuffDisplay,
  decorBuffLabel,
  tuitionPercent,
} from '../src/utils/restaurant-career-display.ts'

test('decorBuffLabel maps known types and falls back cleanly for unknown types', () => {
  assert.equal(decorBuffLabel({ type: 1, effectValue: 600 }), '金币加成 +600')
  assert.equal(decorBuffLabel({ type: 1, effectValue: 12500 }), '金币加成 +12,500')
  assert.equal(decorBuffLabel({ type: 2, effectValue: 180 }), '经验加成 +180')
  assert.equal(decorBuffLabel({ type: 5, effectValue: 40 }), '类型 5 +40')
  assert.equal(decorBuffLabel({ type: 1, effectValue: 0 }), '金币加成 +0')
  assert.equal(decorBuffLabel(null), '类型 0 +0')
})

test('decorBuffDisplay exposes tone and kind without mutating raw effectValue', () => {
  const coin = decorBuffDisplay({ type: 1, effectValue: 600 })
  assert.equal(coin.kind, 'coin')
  assert.equal(coin.tone, 'gold')
  assert.equal(coin.title, '金币加成')
  assert.equal(coin.valueText, '+600')

  const exp = decorBuffDisplay({ type: 2, effectValue: 320 })
  assert.equal(exp.kind, 'exp')
  assert.equal(exp.tone, 'teal')
  assert.equal(exp.title, '经验加成')
  assert.equal(exp.valueText, '+320')

  const other = decorBuffDisplay({ type: 9, effectValue: 15 })
  assert.equal(other.kind, 'other')
  assert.equal(other.tone, 'muted')
  assert.equal(other.title, '类型 9')
})

test('tuitionPercent computes clamped 0-100 percentage and handles invalid/zero cap safely', () => {
  assert.equal(tuitionPercent(0, 40000), 0)
  assert.equal(tuitionPercent(10000, 40000), 25)
  assert.equal(tuitionPercent(20000, 40000), 50)
  assert.equal(tuitionPercent(40000, 40000), 100)
  assert.equal(tuitionPercent(55000, 40000), 100)
  assert.equal(tuitionPercent(-100, 40000), 0)
  assert.equal(tuitionPercent(1000, 0), 0)
  assert.equal(tuitionPercent(1000, -50), 0)
  assert.equal(tuitionPercent(undefined, undefined), 0)
  assert.equal(tuitionPercent(Number.NaN, 40000), 0)
})
