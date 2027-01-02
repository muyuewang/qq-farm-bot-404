import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import {
  candidateCountdown,
  formatCandidateRemain,
} from '../src/utils/restaurant-candidate-display.ts'

test('formatCandidateRemain formats hours, mm:ss, and non-positive values cleanly', () => {
  assert.equal(formatCandidateRemain(0), '')
  assert.equal(formatCandidateRemain(-12), '')
  assert.equal(formatCandidateRemain(Number.NaN), '')
  assert.equal(formatCandidateRemain(Number.POSITIVE_INFINITY), '')
  assert.equal(formatCandidateRemain(0.4), '')
  assert.equal(formatCandidateRemain(5), '00:05')
  assert.equal(formatCandidateRemain(59), '00:59')
  assert.equal(formatCandidateRemain(60), '01:00')
  assert.equal(formatCandidateRemain(3599), '59:59')
  assert.equal(formatCandidateRemain(3600), '1小时0分')
  assert.equal(formatCandidateRemain(3661), '1小时1分')
  assert.equal(formatCandidateRemain(2 * 3600 + 13 * 60 + 45), '2小时13分')
})

test('candidateCountdown maps hireable state with normal and urgent (<1h) windows', () => {
  const now = 1_700_000_000_000
  const normal = candidateCountdown({
    state: 1,
    availableUntilMs: now + (2 * 3600 + 13 * 60 + 5) * 1000,
  }, now)
  assert.equal(normal.stateKey, 'hireable')
  assert.equal(normal.label, '可雇佣')
  assert.equal(normal.remainText, '2小时13分')
  assert.equal(normal.countdownLabel, '候选剩余 2小时13分')
  assert.equal(normal.tone, 'green')
  assert.equal(normal.urgent, false)

  const urgent = candidateCountdown({
    state: 1,
    availableUntilMs: now + 15 * 60 * 1000 + 9 * 1000,
  }, now)
  assert.equal(urgent.stateKey, 'hireable')
  assert.equal(urgent.remainText, '15:09')
  assert.equal(urgent.countdownLabel, '候选剩余 15:09')
  assert.equal(urgent.tone, 'amber')
  assert.equal(urgent.urgent, true)
  assert.ok(urgent.hint.length > 0)
})

test('candidateCountdown maps working state and supports second-level availableUntil fallback', () => {
  const now = 1_700_000_000_000
  const working = candidateCountdown({
    state: 2,
    availableUntil: Math.floor(now / 1000) + 185,
  }, now)
  assert.equal(working.stateKey, 'working')
  assert.equal(working.label, '打工中')
  assert.equal(working.remainSec, 185)
  assert.equal(working.remainText, '03:05')
  assert.equal(working.countdownLabel, '下班倒计时 03:05')
  assert.equal(working.tone, 'blue')
})

test('candidateCountdown maps resting state with long-rest and almost-ready hints', () => {
  const now = 1_700_000_000_000
  const longRest = candidateCountdown({
    state: 3,
    availableUntilMs: now + (1 * 3600 + 20 * 60) * 1000,
  }, now)
  assert.equal(longRest.stateKey, 'resting')
  assert.equal(longRest.label, '休息中')
  assert.equal(longRest.countdownLabel, '恢复倒计时 1小时20分')
  assert.equal(longRest.hint, '累坏了，还在休息中')
  assert.equal(longRest.tone, 'orange')

  const midRest = candidateCountdown({
    state: 3,
    availableUntilMs: now + 25 * 60 * 1000,
  }, now)
  assert.equal(midRest.countdownLabel, '恢复倒计时 25:00')
  assert.equal(midRest.hint, '')

  const almostReady = candidateCountdown({
    state: 3,
    availableUntilMs: now + 4 * 60 * 1000 + 30 * 1000,
  }, now)
  assert.equal(almostReady.countdownLabel, '恢复倒计时 04:30')
  assert.equal(almostReady.hint, '快休息好了')
})

test('candidateCountdown degrades gracefully on missing, expired, or unknown states', () => {
  const now = 1_700_000_000_000
  const noTs = candidateCountdown({ state: 2, availableUntilMs: 0 }, now)
  assert.equal(noTs.stateKey, 'working')
  assert.equal(noTs.label, '打工中')
  assert.equal(noTs.remainSec, 0)
  assert.equal(noTs.remainText, '')
  assert.equal(noTs.countdownLabel, '')

  const expired = candidateCountdown({ state: 3, availableUntilMs: now - 5000 }, now)
  assert.equal(expired.stateKey, 'resting')
  assert.equal(expired.remainSec, 0)
  assert.equal(expired.countdownLabel, '')
  assert.equal(expired.hint, '')

  const unknown = candidateCountdown({ state: 99, stateName: '维护中' }, now)
  assert.equal(unknown.stateKey, 'unknown')
  assert.equal(unknown.label, '维护中')
  assert.equal(unknown.tone, 'muted')
})
