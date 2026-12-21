import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  groupIllustrated,
  illustratedCompletion,
  layerOf,
  rarityFromSort,
  rarityOf,
  searchIllustrated,
} from '../src/utils/illustrated.ts'

const read = relative => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const CONFIG_ROOT = new URL('../../core/src/gameConfig/', import.meta.url)
const illustratedConfig = JSON.parse(readFileSync(new URL('Illustrated.json', CONFIG_ROOT), 'utf8'))
const itemInfo = JSON.parse(readFileSync(new URL('ItemInfo.json', CONFIG_ROOT), 'utf8'))
const itemMap = new Map(itemInfo.map(row => [String(row.id), row]))

const view = read('../src/views/Illustrated.vue')
const card = read('../src/components/illustrated/IllustratedItemCard.vue')

test('sort 高位就是品质档，与官方 ItemInfo.rarity 逐条一致', () => {
  // 普通图鉴：sort=1xxxx→普通、2xxxx→稀有、3xxxx→珍品、4xxxx→天工
  const buckets = new Map()
  for (const row of illustratedConfig.filter(entry => entry.illustrated_type === '普通图鉴')) {
    const rarity = itemMap.get(String(row.param))?.rarity
    const bucket = rarityFromSort(row.sort)
    assert.equal(bucket, rarity, `sort=${row.sort} param=${row.param} 推出的品质与 ItemInfo.rarity 不符`)
    buckets.set(bucket, (buckets.get(bucket) || 0) + 1)
  }
  // 235 条普通图鉴覆盖 4 个品质档
  assert.equal([...buckets.keys()].sort().join(','), '1,2,3,4')
  assert.equal([...buckets.values()].reduce((a, b) => a + b, 0), 235)
})

test('层级分组只认协议下发的 layer，不用 sort 反推', () => {
  // sort 的十位段在第 33→34 层之间断了一次：
  // 1–32 层按 layer*10+序号 编号（10011=第1层、10111=第11层），
  // 但从 10335 起变成连续编号，导致同段里第 33 层和第 34 层混在一起。
  // 按十位段反推会把 8 条条目分到错误层级，所以层级只认协议 layer。
  const crop = illustratedConfig.filter(entry => entry.illustrated_type === '普通图鉴')
  const layerBySort = new Map(crop.map(row => [row.sort, itemMap.get(String(row.param))?.layer]))
  const segments = new Map()
  for (const [sort, layer] of layerBySort) {
    if (!layer)
      continue
    const segment = Math.floor((sort % 100) / 10)
    if (!segments.has(segment))
      segments.set(segment, new Set())
    segments.get(segment).add(layer)
  }
  const ambiguous = [...segments.entries()].filter(([, layers]) => layers.size > 1)
  assert.ok(ambiguous.length > 0, '若 sort 段与层级严格一一对应，则反推才是安全的')

  // 具体反例：10331 是第 33 层、10335 是第 34 层，十位段相同
  assert.equal(layerBySort.get(10331), 33)
  assert.equal(layerBySort.get(10335), 34)
  assert.equal(Math.floor((10331 % 100) / 10), Math.floor((10335 % 100) / 10))

  // 层级的可靠来源是协议 layer（后端透传为 cropCategory）
  assert.equal(layerOf({ seedId: 1, name: 'a', unlocked: true, progress: 1, cropCategory: 34, sort: 10335 }), 34)
  // 没有 layer 时归 0，调用方放「其他」，不能猜
  assert.equal(layerOf({ seedId: 1, name: 'a', unlocked: true, progress: 1, sort: 10335 }), 0)
  assert.equal(layerOf({ seedId: 1, name: 'a', unlocked: true, progress: 1, cropCategory: 0, sort: 10011 }), 0)
})

test('超变图鉴的装扮与活动果实推不出品质档，归入其他而不是丢掉', () => {
  const loose = illustratedConfig.filter(entry => entry.illustrated_type === '超变图鉴' && rarityFromSort(entry.sort) === 0)
  assert.ok(loose.length > 0, '超变图鉴里应有 sort<10000 的装扮/活动果实')
  const groups = groupIllustrated(loose.map(entry => ({
    seedId: entry.param,
    name: 'x',
    unlocked: true,
    progress: 0,
    sort: entry.sort,
  })), 'rarity')
  assert.ok(groups.some(group => group.key === 'rarity-loose'), '品质分组的「其他」组必须接住这些条目')
  assert.equal(groups.reduce((sum, group) => sum + group.total, 0), loose.length)
})

test('rarityOf 优先信后端 rarity，缺失时回落到 sort', () => {
  assert.equal(rarityOf({ seedId: 1, name: 'a', unlocked: true, progress: 0, rewardCategory: 3, sort: 10011 }), 3)
  // 协议里 rarity 为 0 时不能用，必须回落到 sort
  assert.equal(rarityOf({ seedId: 1, name: 'a', unlocked: true, progress: 0, rewardCategory: 0, sort: 30001 }), 3)
  assert.equal(rarityOf({ seedId: 1, name: 'a', unlocked: true, progress: 0, sort: 20001 }), 2)
})

test('分组后条目不丢不重，组内顺序保持传入顺序', () => {
  const items = [
    { seedId: 1, name: '白萝卜', unlocked: true, progress: 10, sort: 10011 },
    { seedId: 2, name: '风信子', unlocked: true, progress: 10, sort: 20001 },
    { seedId: 3, name: '昙花', unlocked: false, progress: 0, sort: 30001 },
    { seedId: 4, name: '爱心果', unlocked: false, progress: 0, sort: 40001 },
  ]
  for (const mode of ['rarity', 'layer', 'status']) {
    const groups = groupIllustrated(items, mode)
    const flat = groups.flatMap(group => group.items)
    assert.equal(flat.length, items.length, `${mode} 分组丢条目`)
    assert.deepEqual(flat.map(item => item.seedId), items.map(item => item.seedId), `${mode} 分组打乱了顺序`)
    for (const group of groups) {
      assert.equal(group.total, group.items.length)
      assert.equal(group.unlocked, group.items.filter(item => item.unlocked).length)
    }
  }
})

test('品质分组按档位升序，状态分组只出已收录/未收录两组', () => {
  const items = [
    { seedId: 1, name: 'a', unlocked: false, progress: 0, sort: 40001 },
    { seedId: 2, name: 'b', unlocked: true, progress: 1, sort: 10011 },
  ]
  const byRarity = groupIllustrated(items, 'rarity')
  assert.deepEqual(byRarity.map(group => group.key), ['rarity-1', 'rarity-4'])
  const byStatus = groupIllustrated(items, 'status')
  assert.deepEqual(byStatus.map(group => group.key), ['unlocked', 'locked'])
})

test('层级分组把推不出层级的条目放进「其他」，不混进「第 0 层」', () => {
  const items = [
    { seedId: 1, name: 'a', unlocked: true, progress: 1, cropCategory: 1 },
    { seedId: 2, name: 'b', unlocked: true, progress: 1, cropCategory: 0, sort: 20001 },
  ]
  const groups = groupIllustrated(items, 'layer')
  assert.deepEqual(groups.map(group => group.key), ['layer-1', 'layer-loose'])
  assert.ok(!groups.some(group => group.title.includes('第 0 层')))
})

test('检索命中名称与编号，编号支持部分匹配', () => {
  const items = [
    { seedId: 20002, name: '白萝卜', unlocked: true, progress: 1 },
    { seedId: 20003, name: '胡萝卜', unlocked: true, progress: 1 },
    { seedId: 41032, name: '琉璃宝荷', unlocked: false, progress: 0 },
  ]
  assert.equal(searchIllustrated(items, '萝卜').length, 2)
  assert.equal(searchIllustrated(items, '琉璃').length, 1)
  assert.equal(searchIllustrated(items, '2000').length, 2)
  assert.equal(searchIllustrated(items, '').length, 3)
  assert.equal(searchIllustrated(items, '  ').length, 3)
  assert.equal(searchIllustrated(items, '不存在').length, 0)
})

test('收录进度百分比按条目总数算', () => {
  const items = [
    { seedId: 1, name: 'a', unlocked: true, progress: 1 },
    { seedId: 2, name: 'b', unlocked: false, progress: 0 },
    { seedId: 3, name: 'c', unlocked: true, progress: 1 },
    { seedId: 4, name: 'd', unlocked: false, progress: 0 },
  ]
  assert.deepEqual(illustratedCompletion(items), { unlocked: 2, total: 4, percent: 50 })
  assert.deepEqual(illustratedCompletion([]), { unlocked: 0, total: 0, percent: 0 })
})

test('收录奖励只在卡片里出现一次，不再连着显示两遍', () => {
  // 旧实现把奖励同时塞进 reward 行和 unlockHint 行，同一张卡显示两遍「普通收藏点 x10」
  assert.doesNotMatch(view, /收录奖励 \$\{item\.reward\.name\}/, 'unlockHint 不应再拼收录奖励')
  assert.match(view, /return item\.reward \? '已获得收录奖励' : '已收录'/)
  // 卡片模板里奖励只有一行：去掉注释后数一次
  const template = card
    .slice(card.indexOf('<template>'))
    .replace(/<!--[\s\S]*?-->/g, '')
  assert.equal((template.match(/收录奖励/g) || []).length, 1, '卡片里「收录奖励」只能出现一次')
})

test('图鉴页接入搜索与分组，卡片改为紧凑布局', () => {
  assert.match(view, /import \{[\s\S]*groupIllustrated,[\s\S]*searchIllustrated,/)
  assert.match(view, /<BaseInput[\s\S]*v-model="searchKeyword"/)
  assert.match(view, /v-for="group in groupedItems"/)
  assert.match(view, /\{\{ group\.unlocked \}\}\/\{\{ group\.total \}\}/)
  // 卡片高度从 216px 降下来
  assert.doesNotMatch(card, /min-h-\[216px\]/)
  assert.match(card, /min-h-\[184px\]/)
  // 栅格沿用与藏品册一致的列宽，切换页签或分组时卡片不重排。
  // UnoCSS 按断点升序排列工具类，断言不能依赖书写顺序。
  assert.match(view, /grid grid-cols-2 gap-3 [\w: -]*grid-cols-6/)
})

test('搜索与分组只在图鉴页签出现，蓝晶藏品册不显示这两个控件', () => {
  // 工具栏是两本书共用的，但品质/层级只对图鉴有意义；
  // 藏品册自己按系列分组，多一个分组控件会让人以为能改系列的分组方式。
  const toolbar = view.slice(view.indexOf('class="flex shrink-0 flex-wrap items-center gap-2"'))
  assert.match(toolbar, /<BaseInput[\s\S]{0,120}v-if="!isCollections"[\s\S]{0,120}v-model="searchKeyword"/,
    '搜索框必须限定在图鉴页签')
  assert.match(toolbar, /<SegmentedTabs v-if="!isCollections" v-model="groupMode"/,
    '分组控件必须限定在图鉴页签')
  // 藏品册渲染走独立分支，不经过图鉴的过滤与分组
  assert.match(view, /<CollectionsPanel v-if="isCollections" :filter="activeFilter" \/>/)
  assert.match(view, /v-for="group in groupedItems"/, '图鉴分支按分组渲染')
})
