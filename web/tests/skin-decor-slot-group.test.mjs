import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SKIN_SLOT_LABELS, groupSkinSlots } from '../src/utils/skin-slot.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('已拥有装扮按槽位分组，不会因槽位内有多件装扮而重复整组', () => {
  const slots = {
    6: [{ skinId: 206006, slotType: 6 }, { skinId: 206012, slotType: 6 }],
    4: Array.from({ length: 12 }, (_, index) => ({ skinId: 204002 + index, slotType: 4 })),
  }

  const groups = groupSkinSlots(slots)

  assert.equal(groups.length, 2, '2 个槽位应只产生 2 个分组')
  assert.deepEqual(groups.map(group => group.slotType), [4, 6], '分组顺序按官方 SkinTypeCfg.sort_order')
  assert.equal(groups[0].label, '盆栽')
  assert.equal(groups[0].items.length, 12)
  assert.equal(groups[1].label, '仓库')
  assert.equal(groups[1].items.length, 2)
  assert.equal(groups.reduce((sum, group) => sum + group.items.length, 0), 14, '每件已拥有装扮只出现一次')
})

test('槽位名称与官方 SkinTypeCfg.json 一致，仓库是 6、盆栽是 4', () => {
  assert.deepEqual(SKIN_SLOT_LABELS, {
    1: '小屋',
    2: '木牌',
    3: '栅栏',
    4: '盆栽',
    5: '狗屋',
    6: '仓库',
    7: '街道',
    8: '围栏',
    9: '远山',
  })
})

test('场景装扮面板按槽位分组渲染，而不是按已拥有条目逐条渲染整组', () => {
  const panel = read('web/src/components/shop/SkinDecorPanel.vue')

  assert.match(panel, /const slotGroups = computed\(\(\) => groupSkinSlots\(store\.decor\?\.slots\)\)/)
  assert.match(panel, /v-for="group in slotGroups"/)
  assert.match(panel, /v-for="item in group\.items"/)
  assert.match(panel, /:key="group\.slotType"/)
  assert.match(panel, /\{\{ group\.label \}\}/)
  assert.match(panel, /\{\{ group\.items\.length \}\} 件/)
  assert.doesNotMatch(panel, /v-for="row in owned"/)
  assert.doesNotMatch(panel, /store\.decor\?\.slots\?\.\[String\(row\.slotType\)\]/)
})
