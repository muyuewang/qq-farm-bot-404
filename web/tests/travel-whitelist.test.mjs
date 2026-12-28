// 覆盖 web/src/utils/travel-whitelist.mjs：同游白名单的有效条目审计与清理。
import assert from 'node:assert/strict'
import test from 'node:test'
import { auditTravelWhitelist, cleanedTravelWhitelist, normalizeTravelWhitelist } from '../src/utils/travel-whitelist.mjs'

// 实网账号 yu（gid 1296431166）的配置与当前好友列表（7. / 小果 / 谕）
const SELF = '1296431166'
const FRIENDS = ['1004903392', '10001', '1003918116']
const STORED_INVITE = ['1000136309', '1000744991', '1217192699', '1296431166', '1004903392']
const STORED_ACCEPT = ['1296431166', '1004903392']

test('规范化：只认合法 uid、去重、保序；空 / 非数组一律 []（绝不当「全部好友」）', () => {
  assert.deepEqual(normalizeTravelWhitelist(['1004903392', ' 1004903392 ', '', 'abc', '0', '12', null, 1003918116]), ['1004903392', '1003918116'])
  assert.deepEqual(normalizeTravelWhitelist([]), [])
  assert.deepEqual(normalizeTravelWhitelist(undefined), [])
  assert.deepEqual(normalizeTravelWhitelist('1004903392'), [])
})

test('审计：计数只算当前好友且不是自己；自己与已不在好友列表的条目单独归类', () => {
  const invite = auditTravelWhitelist(STORED_INVITE, FRIENDS, SELF)
  assert.deepEqual(invite.valid, ['1004903392'], '只有 7. 既是好友又不是自己')
  assert.deepEqual(invite.self, ['1296431166'])
  assert.deepEqual(invite.nonFriends, ['1000136309', '1000744991', '1217192699'])
  assert.equal(invite.all.length, 5, '原始 5 条都还在数组里')
  assert.equal(invite.invalidCount, 4)

  const accept = auditTravelWhitelist(STORED_ACCEPT, FRIENDS, SELF)
  assert.deepEqual(accept.valid, ['1004903392'])
  assert.deepEqual(accept.self, ['1296431166'])
  assert.deepEqual(accept.nonFriends, [])
  assert.equal(accept.invalidCount, 1)
})

test('审计：好友列表还没读到时不把其余条目误报成「已不是好友」，只剔自己', () => {
  const notLoaded = auditTravelWhitelist(STORED_INVITE, [], SELF, false)
  assert.deepEqual(notLoaded.self, ['1296431166'])
  assert.deepEqual(notLoaded.nonFriends, [])
  assert.deepEqual(notLoaded.valid, ['1000136309', '1000744991', '1217192699', '1004903392'], '未加载好友列表时保留其余条目')
  // 读到了但确实是空好友列表：全部算非好友
  const emptyFriends = auditTravelWhitelist(STORED_INVITE, [], SELF, true)
  assert.deepEqual(emptyFriends.valid, [])
  assert.equal(emptyFriends.nonFriends.length, 4)
})

test('审计：读不到自己的 gid 时不做「剔除自己」判断', () => {
  const noSelf = auditTravelWhitelist(STORED_INVITE, FRIENDS, '')
  assert.deepEqual(noSelf.self, [])
  // 无法识别自己时不做「剔除自己」；不在好友列表里的条目仍按非好友归类
  assert.deepEqual(noSelf.valid, ['1004903392'])
  assert.deepEqual(noSelf.nonFriends, ['1000136309', '1000744991', '1217192699', '1296431166'])
  assert.equal(noSelf.invalidCount, 4)
})

test('清理：只保留当前好友且不是自己的条目，重复执行结果不变', () => {
  assert.deepEqual(cleanedTravelWhitelist(STORED_INVITE, FRIENDS, SELF), ['1004903392'])
  assert.deepEqual(cleanedTravelWhitelist(STORED_ACCEPT, FRIENDS, SELF), ['1004903392'])
  assert.deepEqual(cleanedTravelWhitelist([], FRIENDS, SELF), [])
  const cleaned = cleanedTravelWhitelist(STORED_INVITE, FRIENDS, SELF)
  assert.deepEqual(cleanedTravelWhitelist(cleaned, FRIENDS, SELF), cleaned, '幂等')
  assert.deepEqual(auditTravelWhitelist(cleaned, FRIENDS, SELF).invalidCount, 0)
})

test('审计按传入的好友列表计算：同一份白名单在另一账号的好友列表下结论不同', () => {
  const otherAccountFriends = ['1000136309', '1000744991', '1217192699']
  const asOther = auditTravelWhitelist(STORED_INVITE, otherAccountFriends, '1003918116')
  assert.deepEqual(asOther.valid, ['1000136309', '1000744991', '1217192699'], '另一账号的列表里是好友的条目，在它自己账号下才有效')
  assert.deepEqual(asOther.nonFriends, ['1296431166', '1004903392'])
})
