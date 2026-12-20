// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   web/src/views/Friends.vue
//   web/src/components/friends/FriendsFriendList.vue
//
// 亲密度来自 FriendService.GetAll 回包的 GameFriend.intimacy.value（field 29 / 内层 field 3），
// 经 /api/friends 的 DTO 透传；不再依赖 GetCloseFriendCandidates（只下发满 100 的候选）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('好友页只读好友列表 dto，不再拉密友候选概览', () => {
  const view = read('web/src/views/Friends.vue')
  assert.ok(!/useCloseFriendStore|candidateIntimacyByGid|fetchOverview/.test(view))
})

test('亲密度徽章位于等级/金币行，仅显示 dto 里有数值的好友', () => {
  const list = read('web/src/components/friends/FriendsFriendList.vue')
  assert.ok(!/candidateIntimacyByGid/.test(list))
  assert.ok(/friend\.intimacy > 0/.test(list))
  assert.ok(/♡ 亲密度 \{\{ friend\.intimacy \}\}/.test(list))
  assert.ok(/bg-pink-50/.test(list))
  const badges = list.indexOf('Lv.{{ getFriendLevel(friend) }}')
  const intimacy = list.indexOf('♡ 亲密度')
  assert.ok(badges > 0 && intimacy > badges, '亲密度应放在等级/金币徽章行')
  assert.ok(list.indexOf('金币 {{ formatFriendGold') < intimacy, '亲密度在金币徽章之后')
})
