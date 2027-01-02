import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import {
  candidateCountdown,
  formatCandidateRemain,
  formatEmployeeRemaining,
  formatFriendStaffStatusPill,
  formatStaffCountdown,
} from '../src/utils/restaurant-candidate-display.ts'

test('formatStaffCountdown formats days, zero-padded hours/minutes, mm:ss, and non-positive values', () => {
  assert.equal(formatStaffCountdown(0), '')
  assert.equal(formatStaffCountdown(-5000), '')
  assert.equal(formatStaffCountdown(Number.NaN), '')
  assert.equal(formatStaffCountdown(400), '00:01')
  assert.equal(formatStaffCountdown(59_000), '00:59')
  assert.equal(formatStaffCountdown(60_000), '01:00')
  assert.equal(formatStaffCountdown(3599_000), '59:59')
  assert.equal(formatStaffCountdown(3600_000), '1小时00分')
  assert.equal(formatStaffCountdown(3661_000), '1小时01分')
  assert.equal(formatStaffCountdown((2 * 3600 + 13 * 60 + 5) * 1000), '2小时13分')
  assert.equal(formatStaffCountdown((26 * 3600 + 10 * 60) * 1000), '1天2小时')
})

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
  assert.equal(normal.expired, false)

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

test('candidateCountdown maps working state with urgent (<=10m) and normal windows', () => {
  const now = 1_700_000_000_000
  const normal = candidateCountdown({
    state: 2,
    availableUntil: Math.floor(now / 1000) + 1200,
  }, now)
  assert.equal(normal.stateKey, 'working')
  assert.equal(normal.label, '打工中')
  assert.equal(normal.remainSec, 1200)
  assert.equal(normal.remainText, '20:00')
  assert.equal(normal.countdownLabel, '下班倒计时 20:00')
  assert.equal(normal.tone, 'blue')
  assert.equal(normal.urgent, false)

  const urgent = candidateCountdown({
    state: 2,
    availableUntil: Math.floor(now / 1000) + 185,
  }, now)
  assert.equal(urgent.remainSec, 185)
  assert.equal(urgent.remainText, '03:05')
  assert.equal(urgent.countdownLabel, '下班倒计时 03:05')
  assert.equal(urgent.tone, 'amber')
  assert.equal(urgent.urgent, true)
  assert.equal(urgent.hint, '即将下班')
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
  assert.equal(almostReady.urgent, true)
  assert.equal(almostReady.tone, 'amber')
})

test('candidateCountdown degrades gracefully on missing, expired, or unknown states', () => {
  const now = 1_700_000_000_000
  const noTs = candidateCountdown({ state: 2, availableUntilMs: 0 }, now)
  assert.equal(noTs.stateKey, 'working')
  assert.equal(noTs.label, '打工中')
  assert.equal(noTs.remainSec, 0)
  assert.equal(noTs.remainText, '')
  assert.equal(noTs.countdownLabel, '')
  assert.equal(noTs.expired, false)

  const expired = candidateCountdown({ state: 3, availableUntilMs: now - 5000 }, now)
  assert.equal(expired.stateKey, 'resting')
  assert.equal(expired.remainSec, 0)
  assert.equal(expired.expired, true)
  assert.equal(expired.countdownLabel, '休息已结束·即将可雇佣')
  assert.equal(expired.tone, 'amber')

  const unknown = candidateCountdown({ state: 99, stateName: '维护中' }, now)
  assert.equal(unknown.stateKey, 'unknown')
  assert.equal(unknown.label, '维护中')
  assert.equal(unknown.tone, 'muted')
})

test('formatEmployeeRemaining handles normal, placeholder, urgent, expired, and permanent employees', () => {
  const now = 1_700_000_000_000
  const active = formatEmployeeRemaining({ expireAtMs: now + 45 * 60 * 1000 }, now)
  assert.equal(active.text, '在岗剩余 45:00')
  assert.equal(active.urgent, false)
  assert.equal(active.expired, false)

  const placeholderUrgent = formatEmployeeRemaining({
    expireAtMs: now + 5 * 60 * 1000,
    isPlaceholder: true,
  }, now)
  assert.equal(placeholderUrgent.text, '占位剩余 05:00')
  assert.equal(placeholderUrgent.urgent, true)
  assert.equal(placeholderUrgent.isPlaceholder, true)

  const expired = formatEmployeeRemaining({ expireAtMs: now - 1000 }, now)
  assert.equal(expired.text, '已到期·等待结算刷新')
  assert.equal(expired.expired, true)
  assert.equal(expired.urgent, true)

  const permanentPlaceholder = formatEmployeeRemaining({ expireAtMs: 0, isPlaceholder: true }, now)
  assert.equal(permanentPlaceholder.text, '占位·等待替换')
})

test('formatFriendStaffStatusPill formats hireable, working, resting, and expired friend statuses', () => {
  const now = 1_700_000_000_000
  const hireable = formatFriendStaffStatusPill({ state: 1 }, now)
  assert.equal(hireable?.text, '可雇佣')
  assert.equal(hireable?.tone, 'green')

  const restingUrgent = formatFriendStaffStatusPill({ state: 3, availableUntilMs: now + 180_000 }, now)
  assert.equal(restingUrgent?.text, '休息中 · 03:00')
  assert.equal(restingUrgent?.tone, 'amber')
  assert.equal(restingUrgent?.urgent, true)

  const workingExpired = formatFriendStaffStatusPill({ state: 2, availableUntilMs: now - 2000 }, now)
  assert.equal(workingExpired?.text, '打工已结束·待刷新')
  assert.equal(workingExpired?.expired, true)
})
