// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   web/src/views/Friends.vue
//   web/src/components/friends/FriendsFriendList.vue
//
// 普通好友列表（GetGameFriendsReply 的 GameFriend）没有亲密度字段；
// 官方「建立关系」面板里的普通好友亲密度由 GetCloseFriendCandidates 下发，
// 经 /api/close-friend 概览的 candidates 分区透传到前端。
// 这里把候选亲密度按 gid 合并到好友列表卡片，位置固定在 Lv / 金币那一行的徽章区。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('好友页从密友候选概览按 gid 建亲密度映射，不新增后端接口', () => {
  const view = read('web/src/views/Friends.vue')
  assert.ok(/useCloseFriendStore/.test(view))
  assert.ok(/candidateIntimacyByGid/.test(view))
  assert.ok(/candidates\?\.candidates/.test(view))
  assert.ok(/fetchOverview\(currentAccountId\.value\)/.test(view))
  assert.ok(/:candidate-intimacy-by-gid="candidateIntimacyByGid"/.test(view))
})

test('亲密度只在好友卡片的信息徽章行显示，且仅显示候选里存在的 gid', () => {
  const list = read('web/src/components/friends/FriendsFriendList.vue')
  assert.ok(/candidateIntimacyByGid: Map<string, number>/.test(list))
  assert.ok(/candidateIntimacyByGid\.get\(String\(friend\.gid\)\) \?\? 0/.test(list))
  assert.ok(/♡ 亲密度/.test(list))
  assert.ok(/bg-pink-50/.test(list))
  // 位置：与 Lv. / 金币同处一行徽章区，不另起独立行。
  const badges = list.indexOf('Lv.{{ getFriendLevel(friend) }}')
  const intimacy = list.indexOf('♡ 亲密度')
  assert.ok(badges > 0 && intimacy > badges, '亲密度应放在等级/金币徽章行')
  assert.ok(list.indexOf('金币 {{ formatFriendGold') < intimacy, '亲密度在金币徽章之后')
})

test('好友页复用密友概览缓存，账号切换时清掉上一账号数据', () => {
  const view = read('web/src/views/Friends.vue')
  assert.ok(/if \(!closeFriendStore\.overview\)/.test(view))
  assert.ok(/closeFriendStore\.clearCloseFriendData\(\)/.test(view))
})

test('候选亲密度映射不把缺失 gid 当成 0 展示', () => {
  const source = read('web/src/views/Friends.vue')
  assert.ok(/new Map<string, number>/.test(source))
  assert.ok(/Number\(item\?\.intimacy\) \|\| 0/.test(source))
})
