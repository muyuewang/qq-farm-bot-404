import test from 'node:test'
import assert from 'node:assert/strict'
import { groupOpeningTasksByDay } from '../src/utils/restaurant-opening.ts'

test('开业大吉任务按解锁天数分组并保持天数和任务顺序', () => {
  const groups = groupOpeningTasksByDay([
    { taskId: 12, unlockDay: 2, claimed: true },
    { taskId: 3, unlockDay: 1, claimed: true },
    { taskId: 1, unlockDay: 1, claimed: true },
    { taskId: 21, unlockDay: 2, claimed: false },
    { taskId: 30, unlockDay: 0, claimed: false },
  ])
  assert.deepEqual(groups.map(group => group.label), ['第1天', '第2天', '其他任务'])
  assert.deepEqual(groups[0].tasks.map(task => task.taskId), [1, 3])
  assert.deepEqual(groups[1].tasks.map(task => task.taskId), [12, 21])
  assert.equal(groups[0].complete, true)
  assert.equal(groups[0].claimedCount, 2)
  assert.equal(groups[1].complete, false, '同一天仍有未领取任务时该天不算完成')
  assert.equal(groups[1].claimedCount, 1)
  assert.equal(groups[2].day, 0)
})

test('开业大吉待领取任务计入可领数量但不把该天判为已完成', () => {
  const [group] = groupOpeningTasksByDay([
    { taskId: 1, unlockDay: 1, claimed: false, canClaim: true },
    { taskId: 2, unlockDay: 1, claimed: false, canClaim: false },
  ])
  assert.equal(group.complete, false)
  assert.equal(group.claimableCount, 1)
})

test('开业大吉空任务返回空分组', () => {
  assert.deepEqual(groupOpeningTasksByDay([]), [])
  assert.deepEqual(groupOpeningTasksByDay(null), [])
})
