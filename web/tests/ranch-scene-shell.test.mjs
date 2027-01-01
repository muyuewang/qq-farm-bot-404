import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { RANCH_VIEWS } from '../src/utils/ranch.ts'

const here = dirname(fileURLToPath(import.meta.url))
const read = rel => readFileSync(resolve(here, rel), 'utf8')

const host = read('../src/components/ranch/RanchSceneHost.vue')
const sceneStore = read('../src/stores/scene.ts')
const sceneSwitch = read('../src/components/ui/SceneSwitch.vue')
const menu = read('../src/router/menu.ts')
const layout = read('../src/layouts/DefaultLayout.vue')
const sidebar = read('../src/components/Sidebar.vue')
const personalPage = read('../src/views/Personal.vue')
const shopPage = read('../src/views/Shop.vue')
const illustratedPage = read('../src/views/Illustrated.vue')
const friendsPage = read('../src/views/Friends.vue')
const activityPage = read('../src/views/Activity.vue')
/** 概览分区不走 RanchSceneHost：它直接读 store 拿基础快照，页面归属在 Dashboard 的概览卡片里。 */
const overviewPanel = read('../src/components/ranch/RanchOverview.vue')
const dashboardPage = read('../src/views/Dashboard.vue')
const animalsPanel = read('../src/components/ranch/RanchAnimalsPanel.vue')
const ranchShopPanel = read('../src/components/ranch/RanchShopPanel.vue')
const ranchCansPanel = read('../src/components/ranch/RanchCansPanel.vue')
const ranchMarketPanel = read('../src/components/ranch/RanchMarketPanel.vue')
const shopToolbar = read('../src/components/shop/ShopTabToolbar.vue')
const mugePanel = read('../src/components/activity/MugeActivityPanel.vue')
const ranchActivitiesPanel = read('../src/components/ranch/RanchActivitiesPanel.vue')
const ranchIllustratedPanel = read('../src/components/ranch/RanchIllustratedPanel.vue')
const collectionsPanel = read('../src/components/illustrated/CollectionsPanel.vue')
const collectionItemCard = read('../src/components/illustrated/CollectionItemCard.vue')
const petPage = read('../src/views/Pet.vue')

const SCENE_PAGES = [
  ['Personal.vue', personalPage],
  ['Shop.vue', shopPage],
  ['Illustrated.vue', illustratedPage],
  ['Friends.vue', friendsPage],
  ['Activity.vue', activityPage],
]

/** Activity.vue 自己有一份农场活动轮询的可见性监听，不在这份清单里。 */
const NO_VISIBILITY_PAGES = SCENE_PAGES.slice(0, 4)

/** 从页面里把 `const NAME = ([...] as const)` 的分区清单取出来，避免测试和源码靠注释对齐。 */
function viewsIn(name, source) {
  const matched = source.match(new RegExp(`const ${name}[^=]*=\\s*\\(\\[([^\\]]*)\\] as const\\)`))
  assert.ok(matched, `页面里找不到 ${name} 分区清单`)
  return matched[1].split(',').map(item => item.trim().replace(/^'|'$/g, '')).filter(Boolean)
}

/** 单分区页面直接把分区名写在 <RanchSceneHost view="..."> 上，静态可查。 */
function hostView(name, source) {
  const matched = source.match(/<RanchSceneHost[^>]*?\sview="([^"]+)"/s)
  assert.ok(matched, `${name} 没有静态声明牧场分区`)
  return matched[1]
}

/** 概览分区不是页签，只能从它自己的取数调用里确认归属。 */
function requestedView(name, source) {
  const matched = source.match(/fetchView\([^,]+,\s*'([^']+)'/)
  assert.ok(matched, `${name} 没有静态声明请求的牧场分区`)
  return matched[1]
}

const placed = [
  ...viewsIn('RANCH_TABS', personalPage),
  ...viewsIn('RANCH_SHOP_VIEWS', shopPage),
  requestedView('RanchOverview.vue', overviewPanel),
  hostView('Illustrated.vue', illustratedPage),
  hostView('Friends.vue', friendsPage),
  hostView('Activity.vue', activityPage),
]

test('牧场每个分区都只有一个页面归属，既不重复也不遗漏', () => {
  assert.deepEqual([...placed].sort(), [...RANCH_VIEWS].sort())
  assert.equal(new Set(placed).size, placed.length)
})

test('牧场概览随主内容区滚动，卡片与背包保持整齐栅格', () => {
  const careerPanel = read('../src/components/ranch/RanchCareerPanel.vue')
  const feedMenu = read('../src/components/ranch/RanchFeedMenu.vue')
  const bagPanel = read('../src/components/ranch/RanchBagPanel.vue')
  assert.doesNotMatch(overviewPanel, /md:h-full/, '概览不能再把自己钉死在可视高度内')
  assert.match(overviewPanel, /grid items-start gap-4 lg:grid-cols-\[minmax\(0,3fr\)_minmax\(280px,1fr\)\]/)
  assert.match(careerPanel, /\.ranch-career__top \{[^}]*display:\s*flex;/, '牧场生涯顶部指标应使用单行紧凑横向排布')
  assert.match(careerPanel, /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(146px,\s*1fr\)\)/, '牧场生涯热门产物应自适应展示全部已产出种类，不再截断为 4 个')
  assert.doesNotMatch(careerPanel, /\.slice\(0,\s*4\)/, '牧场生涯热门产物不应写死截断为 4 个')
  assert.match(feedMenu, /lg:grid-cols-4/, '罐头喂养应压成紧凑的一两行')
  assert.match(bagPanel, /sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4/, '背包卡片必须用等宽栅格对齐')
})

test('工具栏页签统一成分段控件，不再用固定宽度和截断外壳', () => {
  // 换行、不收缩、不截断这三条现在由 tokens.css 的 .segmented / .segmented-item 保证，
  // 页面只负责套用同一套类名，不再各自拼一份衬壳。
  const tokens = read('../src/styles/tokens.css')
  assert.match(tokens, /\.segmented \{[^}]*flex-wrap: wrap/, '分段控件壳必须允许换行')
  assert.match(tokens, /\.segmented-item \{[^}]*flex: 0 0 auto/, '分段项必须自适应宽度')
  assert.match(tokens, /\.segmented-item \{[^}]*white-space: nowrap/, '分段项不能截断文字')
  for (const [name, source] of [
    ['Illustrated.vue', illustratedPage],
    ['ShopTabToolbar.vue', shopToolbar],
    ['MugeActivityPanel.vue', mugePanel],
  ]) {
    assert.doesNotMatch(source, /h-9 inline-flex[^\n]*overflow-hidden/, `${name} 页签壳仍会截断`)
    assert.doesNotMatch(source, /class="w-(24|28|32)"/, `${name} 仍有固定宽度按钮`)
    assert.ok(
      /class="segmented"/.test(source) || /<SegmentedTabs/.test(source),
      `${name} 未使用统一分段控件`,
    )
  }
})

test('牧场三个商品卡统一为等高栅格和贴底动作区', () => {
  for (const [name, source] of [
    ['RanchShopPanel.vue', ranchShopPanel],
    ['RanchCansPanel.vue', ranchCansPanel],
    ['RanchMarketPanel.vue', ranchMarketPanel],
  ]) {
    assert.match(source, /grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4/, `${name} 栅格未统一`)
    assert.match(source, /flex h-full flex-col border/, `${name} 卡片未等高`)
    assert.match(source, /min-h-5 flex-wrap content-start/, `${name} 标签行未定高`)
    assert.match(source, /mt-auto flex flex-wrap items-end gap-2 pt-3/, `${name} 动作区未贴底`)
  }
  assert.match(ranchMarketPanel, /mt-auto self-start/, '未归架商品的按钮也要贴底')
})

test('农场仪表盘与牧场概览一样不钉死视口高度', () => {
  assert.doesNotMatch(dashboardPage, /md:h-full/, '农场侧不能再把自己钉死在可视高度内')
  assert.doesNotMatch(dashboardPage, /min-h-\[168px\]/, '指标卡不再用固定大高度撑空')
  assert.match(dashboardPage, /grid items-start gap-5 lg:grid-cols-\[minmax\(0,3fr\)_minmax\(280px,1fr\)\]/)
  assert.match(dashboardPage, /max-h-\[360px\] min-h-\[180px\]/, '日志区用固定可视高度而不是随视口拉伸')
  assert.doesNotMatch(dashboardPage, /class="w-3[26]"/, '日志筛选不再用固定宽度')
})

test('牧场喂养控件与动物卡片按固定行高对齐', () => {
  const feedMenu = read('../src/components/ranch/RanchFeedMenu.vue')
  assert.match(feedMenu, /feed-control-grid/)
  assert.equal((feedMenu.match(/feed-control-cell(?:--hint)? min-w-0/g) || []).length, 3, '三组选择框共用同一套行高')
  assert.match(feedMenu, /grid-template-rows: 20px 38px;/)
  assert.doesNotMatch(feedMenu, /grid items-end/, '提示行数不能再把整组控件顶偏')
  assert.match(feedMenu, /<BaseSwitch v-model="produceAfterFeed" label="喂养后顺带催产"/, '开关保持默认尺寸，不套选择框外壳')
  assert.doesNotMatch(feedMenu, /switch-control-shell/, '不能再用外壳把开关撑大')
  assert.doesNotMatch(feedMenu, /\{\{ produceHint \}\}/, '开关下方不再留大块说明行')
  assert.match(animalsPanel, /flex h-full flex-col border/)
  assert.match(animalsPanel, /min-h-11 flex-wrap content-start/, '标签区必须预留两行，避免多一个标签就挤低按钮')
  assert.match(animalsPanel, /mt-auto flex flex-wrap gap-1\.5 pt-2/, '动作按钮必须贴卡片底部对齐')
  assert.match(animalsPanel, /v-if="animal\.mutation\?\.type > 0"/, '巨大变异必须按 mutation_type > 0 展示')
  assert.match(animalsPanel, /v-if="animal\.mutation\?\.type > 0"[\s\S]{0,320}src="\/ranch-assets\/mutation-big\.png"/, '只有真实变异动物才显示右上角官方图标')
  assert.match(animalsPanel, /absolute right-2 top-2 z-10 h-8 w-8/, '变异图标固定放在卡片右上角并保持协调尺寸')
  assert.match(animalsPanel, /border-2 border-white[^\n]*ring-1 ring-purple-400\/70/, '变异图标外圈需要清晰描边')
  assert.match(animalsPanel, /pr-8': animal\.mutation\?\.type > 0/, '变异图标出现时标题区要预留空间避免遮挡')
  assert.doesNotMatch(animalsPanel, /限有机罐头/, '不能把已用普通罐头显示成动物固定受限')
  assert.match(animalsPanel, /普通罐头已用/, '动物卡片应显示普通罐头已用状态')
  assert.match(feedMenu, /所选动物均已使用过普通罐头，请改用有机罐头/, '喂养菜单应说明普通罐头已用后的正确操作')
})

test('牧场变异图标使用官方 CDN 原图，来源与 sha256 清单一致', () => {
  const manifest = JSON.parse(read('../public/ranch-assets/sources.json'))
  const icon = manifest.find(entry => entry.file === 'mutation-big.png')
  assert.ok(icon, '变异图标需要登记来源清单')
  assert.equal(icon.path, 'gui/texture/mutant/icon/big/spriteFrame')
  assert.match(icon.url, /^https:\/\/cdn-resource\.nqf\.qq\.com\//)
  const bytes = readFileSync(resolve(here, '../public/ranch-assets', icon.file))
  assert.equal(bytes.length, icon.bytes)
  assert.equal(bytes.readUInt32BE(16), icon.width)
  assert.equal(bytes.readUInt32BE(20), icon.height)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), icon.sha256)
})

test('牧场活动与图鉴卡片统一为等宽栅格和贴底动作区', () => {
  for (const [name, source] of [
    ['RanchActivitiesPanel.vue', ranchActivitiesPanel],
    ['RanchIllustratedPanel.vue', ranchIllustratedPanel],
  ]) {
    assert.doesNotMatch(source, /auto-fill,minmax/, `${name} 仍用不定宽栅格留白`)
    assert.match(source, /grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4/, `${name} 栅格未统一`)
    assert.match(source, /flex h-full min-w-0 flex-col/, `${name} 卡片未等高`)
  }
  assert.match(ranchActivitiesPanel, /mt-auto w-full pt-2/, '活动页按钮未贴底')
  assert.equal((ranchIllustratedPanel.match(/mt-auto min-h-5 flex flex-wrap/g) || []).length, 2, '巨大与动物图鉴都要预留标签行')
  assert.doesNotMatch(ranchIllustratedPanel, /h-9 inline-flex[^\n]*overflow-hidden/, '图鉴页签仍会截断')
  assert.match(ranchIllustratedPanel, /class="segmented"/)
})

test('藏品栅格与宠物页不再钉死视口高度', () => {
  assert.doesNotMatch(collectionsPanel, /h-9 inline-flex[^\n]*overflow-hidden/)
  // 筛选工具栏随统一头部移到图鉴页，两本书共用同一个分段控件组件
  assert.match(illustratedPage, /<SegmentedTabs/, '藏品筛选页签未复用统一分段控件')
  assert.match(collectionsPanel, /grid mt-3 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6/, '藏品栅格必须与图鉴页列数一致')
  // 图鉴页栅格与藏品册一致：比断点集合而不是书写顺序
  // （UnoCSS 按断点升序排列工具类，两个文件的书写顺序不一定相同）
  const illustratedGrid = illustratedPage.match(/<div class="grid grid-cols-2 gap-3[^"]*"/)
  assert.ok(illustratedGrid, '图鉴页卡片栅格缺失')
  const illustratedColumns = [...illustratedGrid[0].matchAll(/grid-cols-(\d)/g)].map(match => match[1]).sort()
  const collectionColumns = [...collectionsPanel.match(/grid mt-3 grid-cols-2 gap-3[^"]*"/)[0].matchAll(/grid-cols-(\d)/g)].map(match => match[1]).sort()
  assert.deepEqual(illustratedColumns, collectionColumns, '图鉴页栅格必须与藏品册列数一致')
  assert.match(collectionItemCard, /h-full min-h-\[228px\]/, '藏品卡片未撑满栅格')
  assert.doesNotMatch(petPage, /lg:h-full|lg:flex-1|lg:overflow-hidden/, '宠物页仍把自己钉死在视口高度')
  assert.match(petPage, /max-h-\[420px\]/, '宠物与狗粮列表应有固定可视高度')
  assert.match(petPage, /max-h-\[520px\]/, '守护记录应有固定可视高度')
  assert.match(petPage, /mt-auto h-8 w-full/, '宠物卡片按钮未贴底')
})

test('场景是全局状态，菜单和页面一起切', () => {
  assert.match(sceneStore, /defineStore\('scene'/)
  assert.match(sceneStore, /saved === 'ranch' \|\| saved === 'restaurant' \? saved : 'farm'/)
  assert.match(sceneStore, /function setScene\(value: GameScene\)/)
  assert.doesNotMatch(sceneStore, /api\.|\$fetch|axios/, '场景只是浏览偏好，不该发请求')

  // 场景开关读全局 store，页面不再各带一份 v-model 段控件。
  assert.match(sceneSwitch, /useSceneStore\(\)/)
  assert.match(sceneSwitch, /sceneStore\.setScene\(target\.value\)/)
  assert.doesNotMatch(sceneSwitch, /modelValue/)
  assert.doesNotMatch(sceneSwitch, /api\.|\$fetch|axios/)

  // 主入口是侧栏顶部那两个按钮；顶栏只在抽屉收起（移动端）留一个紧凑兜底开关。
  assert.match(sidebar, /<SidebarSceneSwitch \/>/)
  assert.match(layout, /<SceneSwitch class="lg:hidden" \/>/)

  // 换场景时整站换皮：品牌在侧栏，顶栏跟着菜单换成当前页标题。
  assert.match(layout, /menuRoutes\.find/, '顶栏标题应来自菜单定义')
  assert.match(sidebar, /SCENE_BRAND/)

  for (const [name, source] of SCENE_PAGES) {
    assert.doesNotMatch(source, /SceneSwitch/, `${name} 不该再自带一个场景切换段`)
    assert.doesNotMatch(source, /ref<'farm' \| 'ranch'>/, `${name} 不该自己存场景`)
    assert.match(source, /useSceneStore\(\)/, `${name} 没有读全局场景`)
  }
})

test('牧场不再单列菜单入口，只有农场有的页面在牧场场景里隐藏', () => {
  assert.doesNotMatch(menu, /views\/Ranch\.vue/, '牧场内容应分散到各场景页，不该再有独立入口')
  assert.doesNotMatch(menu, /name: 'ranch'/)
  // 宠物和分析只有农场一套，切到牧场后菜单里留着它们只会显示对不上的农场数据。
  assert.match(menu, /label: '宠物',[\s\S]{0,120}scenes: \['farm'\]/)
  assert.match(menu, /label: '分析',[\s\S]{0,120}scenes: \['farm'\]/)
  assert.match(sidebar, /getSceneMenuItems\(scene\.value\)/)
  // 停在农场专属页时切场景要跟着菜单走，否则用户看到的是与场景对不上的页面。
  assert.match(layout, /availablePaths[\s\S]{0,600}router\.replace\(target\)/)
  assert.match(layout, /const target = remembered && availablePaths\.value\.has\(remembered\) \? remembered : '\/'/)
  assert.match(layout, /lastPathByScene/, '切回场景要回到离开时的页面，而不是每次兜底')
})

test('牧场协议只收在场景壳里，页面不各自复制门控与两阶段提交', () => {
  for (const [name, source] of SCENE_PAGES) {
    assert.match(source, /<RanchSceneHost\b/, `${name} 没有牧场场景分支`)
    assert.doesNotMatch(source, /RanchQuoteDialog/, `${name} 不该自己挂报价弹窗`)
    assert.doesNotMatch(source, /useRanchStore|acknowledge\(/, `${name} 不该自己管牧场读取与待核对账本`)
  }
  // 活动页的可见性监听只服务于农场活动轮询，牧场侧的可见性刷新必须留在场景壳里。
  for (const [name, source] of NO_VISIBILITY_PAGES)
    assert.doesNotMatch(source, /visibilitychange/, `${name} 不该自己管牧场读取`)
  assert.match(host, /import RanchQuoteDialog from/)
  assert.match(host, /document\.addEventListener\('visibilitychange'/)
  assert.match(host, /ranchStore\.acknowledge\(/)
})

test('场景壳按页面要求的分区读取，参数变化才强制重新进场景', () => {
  // 挂载时沿用上一页残留的 activeView 会读到错误分区。
  assert.match(host, /onMounted\(\(\) => \{[\s\S]{0,160}?refresh\(props\.view\)/)
  assert.match(host, /paramsKey = computed\(\(\) => JSON\.stringify\(props\.params \?\? \{\}\)\)/)
  assert.match(host, /if \(previous\[1\] === key\)\s*switchView\(view, params\)/)
  assert.match(host, /else\s*refresh\(view, params\)/)
})

test('停在牧场场景时不重复拉取没有消费方的农场快照', () => {
  for (const [name, source] of [
    ['Illustrated.vue', illustratedPage],
    ['Friends.vue', friendsPage],
    ['Shop.vue', shopPage],
    ['Activity.vue', activityPage],
  ]) {
    assert.match(source, /scene\.value === 'ranch'\)\n\s*return/, `${name} 没有按全局场景跳过农场读取`)
    assert.match(source, /watch\(scene,/, `${name} 切回农场场景后没有重新读取`)
  }
})

test('牧场生涯已迁至个人→我的牧场，且写操作回包不丢失生涯状态', () => {
  const ranchStore = read('../src/stores/ranch.ts')
  assert.doesNotMatch(overviewPanel, /RanchCareerPanel/, '牧场概览不应再渲染牧场生涯')
  assert.match(animalsPanel, /import RanchCareerPanel from '@\/components\/ranch\/RanchCareerPanel\.vue'/)
  assert.match(
    animalsPanel,
    /<template>\s*<div class="space-y-3">\s*<RanchCareerPanel v-if="state\?\.career" :career="state\.career" \/>/,
    '牧场生涯应紧贴在「我的牧场」顶部卡片下方渲染',
  )
  assert.match(ranchStore, /career:\s*snapshot\.career \?\? state\.value\?\.career \?\? null/, 'animals 视图写操作回包需保留现有 career')
})

test('餐厅概览偷师中已拆为待处理上方的独立卡片', () => {
  const restaurantView = read('../src/views/Restaurant.vue')
  assert.doesNotMatch(restaurantView, /study-banner--embedded/, '不应残留嵌入式偷师卡片样式')
  assert.match(
    restaurantView,
    /<div class="overview-ops__side">[\s\S]{0,160}<section v-if="activeDispatches\.length" class="rest-card study-banner">[\s\S]*?<\/section>\s*(?:<!--[^>]*-->\s*)?<section class="rest-card ov-todo-card">/,
    '偷师中应作为独立 rest-card 卡片渲染在待处理卡片上方',
  )
})

test('餐厅研发横幅与偷师横幅使用统一的卡片布局', () => {
  const restaurantView = read('../src/views/Restaurant.vue')
  const sections = restaurantView.match(/<section v-if="researchingRecipes\.length"[\s\S]*?<\/section>/g) || []
  assert.equal(sections.length, 2, '概览页与菜谱页各应有一个研发横幅')
  for (const section of sections) {
    assert.match(section, /class="study-banner__meta"[\s\S]*?recipe-level-chip[\s\S]*?study-banner__cuisine/, '研发横幅应与偷师横幅一样展示等级与菜系行')
    assert.match(section, /recipe-level-chip">Lv\.\{\{ recipe\.level \|\| 1 \}\}/, '等级应使用统一的等级 chip')
    assert.doesNotMatch(section, /study-banner__host/, '研发横幅不应再占用菜名后的店主 pill')
    assert.doesNotMatch(section, /· \{\{ recipe\.cuisineName \}\}/, '等级与菜系不应合并进一个 pill')
  }
  assert.match(restaurantView, /\.study-banner__actions \{[\s\S]{0,300}?min-width:/, '操作区应有稳定宽度以对齐两种卡片的进度条')
})
