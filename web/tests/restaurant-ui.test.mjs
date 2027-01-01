import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))
const ASSET_ROOT = 'web/public/restaurant-assets/'
const CHANGED_SOURCES = [
  'core/src/config/account-config-rules.ts',
  'core/src/controllers/admin/commerce-routes.ts',
  'core/src/core/worker-api.ts',
  'core/src/core/worker.ts',
  'core/src/proto/activitypb.proto',
  'core/src/proto/careerpb.proto',
  'core/src/proto/corepb.proto',
  'core/src/proto/globalscenepb.proto',
  'core/src/proto/mallpb.proto',
  'core/src/proto/milk-tea.proto',
  'core/src/proto/restaurantpb.proto',
  'core/src/proto/taskpb.proto',
  'core/src/proto/visitpb.proto',
  'core/src/runtime/data-provider.ts',
  'core/src/runtime/worker-manager.ts',
  'core/src/services/career.ts',
  'core/src/services/task.ts',
  'core/src/services/restaurant-automation.ts',
  'core/src/types/config.ts',
  'core/src/utils/network.ts',
  'core/src/utils/proto.ts',
  'core/src/services/restaurant/actions.ts',
  'core/src/services/restaurant/catalog.ts',
  'core/src/services/restaurant/index.ts',
  'core/src/services/restaurant/model.ts',
  'core/src/services/restaurant/state.ts',
  'core/src/services/restaurant/transport.ts',
  'web/src/api/index.ts',
  'web/src/components/RestaurantTaskPanel.vue',
  'web/src/components/settings/RestaurantStrategyPanel.vue',
  'web/src/components/settings/SettingsSection.vue',
  'web/src/components/Sidebar.vue',
  'web/src/components/SidebarSceneSwitch.vue',
  'web/src/components/ui/SceneSwitch.vue',
  'web/src/layouts/DefaultLayout.vue',
  'web/src/router/menu.ts',
  'web/src/stores/scene.ts',
  'web/src/stores/restaurant.ts',
  'web/src/styles/tokens.css',
  'web/src/styles/overview.css',
  'web/src/views/Restaurant.vue',
  'web/src/data/restaurantCatalog.json',
]

test('餐厅改造涉及的前后端文件均存在', () => {
  for (const file of CHANGED_SOURCES)
    assert.ok(exists(file), `缺少文件 ${file}`)
})

test('餐厅作为第三个全局场景接入侧栏、路由和顶栏兜底开关', () => {
  const scene = read('web/src/stores/scene.ts')
  assert.match(scene, /export type GameScene = 'farm' \| 'ranch' \| 'restaurant'/)
  assert.match(scene, /restaurant: \{ title: 'QQ餐厅智能助手'/)
  assert.match(scene, /saved === 'ranch' \|\| saved === 'restaurant' \? saved : 'farm'/)

  const sidebarSwitch = read('web/src/components/SidebarSceneSwitch.vue')
  assert.match(sidebarSwitch, /label: '餐厅'/)
  assert.match(sidebarSwitch, /repeat\(3, minmax\(0, 1fr\)\)/)

  const topSwitch = read('web/src/components/ui/SceneSwitch.vue')
  assert.match(topSwitch, /\['farm', 'ranch', 'restaurant'\]/)
  assert.match(topSwitch, /去\$\{SCENE_LABELS\[next\]\}/)

  const menu = read('web/src/router/menu.ts')
  assert.match(menu, /import\('@\/views\/Restaurant\.vue'\)/)

  const sidebar = read('web/src/components/Sidebar.vue')
  assert.match(sidebar, /scene\.value === 'restaurant'/)
  assert.match(sidebar, /SCENE_BRAND\.restaurant/)
  assert.match(sidebar, /group\.sceneLabels\?\.\[scene\.value\] \?\? group\.label/)

  const layout = read('web/src/layouts/DefaultLayout.vue')
  assert.match(layout, /<MysteryMerchantBanner v-if="scene !== 'restaurant'"/)
})

async function loadMenuConfig() {
  const { outputText } = ts.transpileModule(read('web/src/router/menu.ts'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`)
}

test('餐厅分区复用农场侧栏入口，URL 不再带 /restaurant 前缀', async () => {
  const { MENU_GROUPS, getSceneMenuItems, menuRoutes } = await loadMenuConfig()
  const farm = getSceneMenuItems('farm')
  const restaurant = getSceneMenuItems('restaurant')
  const sharedSections = [['', 'overview'], ['personal', 'personal'], ['friends', 'friends'], ['activity', 'activity'], ['shop', 'mall'], ['illustrated', 'recipes'], ['settings', undefined]]
  for (const [routePath, section] of sharedSections) {
    const item = farm.find(entry => entry.path === routePath)
    assert.ok(item, `缺少共用路径 /${routePath}`)
    assert.equal(restaurant.find(entry => entry.path === routePath), item, `餐厅未复用 /${routePath}`)
    assert.equal(item.sceneViews?.restaurant?.props?.page, section)
  }
  // 餐厅自动化开关收进「设置 → 账号设置」的餐厅卡片，侧栏不再单列策略入口。
  assert.ok(menuRoutes.every(item => item.path !== 'strategy'))
  assert.deepEqual(restaurant, farm.filter(item => !['pet', 'analytics'].includes(item.path)))

  const pathsInGroup = group => restaurant.filter(item => item.group === group).map(item => item.path)
  assert.equal(MENU_GROUPS[0].sceneLabels?.restaurant, '经营')
  assert.deepEqual(pathsInGroup(undefined), [''])
  assert.deepEqual(pathsInGroup('farm'), ['personal', 'friends', 'activity'])
  assert.deepEqual(pathsInGroup('asset'), ['shop', 'illustrated'])
  assert.deepEqual(pathsInGroup('data'), ['currency-ledger'])
  assert.deepEqual(pathsInGroup('system'), ['settings'])
  assert.equal(new Set(menuRoutes.map(item => item.path)).size, menuRoutes.length)
  assert.ok(menuRoutes.every(item => !/^restaurant(?:\/|$)/.test(item.path)))

  const router = read('web/src/router/index.ts')
  assert.match(router, /component: sceneRouteComponent\(route\)/)
  assert.match(router, /const variant = variants\[sceneStore\.scene\]/)
  const layout = read('web/src/layouts/DefaultLayout.vue')
  assert.match(layout, /getSceneMenuItems\(scene\.value\)/, '直达路由与侧栏必须使用相同的场景判定')
  assert.match(layout, /if \(availablePaths\.value\.has\(path\)\) \{\s*lastPathByScene\[currentScene\] = path\s*return/)
  assert.match(layout, /currentMenuItem\.value\?\.sceneViews\?\.\[scene\.value\]\?\.description/)
  assert.doesNotMatch(layout, /'\/restaurant'/)
})

test('餐厅页面沿用本地组件与分区页签，不引入 Naive UI 或农场实时日志', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /import BaseButton from '@\/components\/ui\/BaseButton.vue'/)
  assert.match(view, /import EmptyState from '@\/components\/ui\/EmptyState.vue'/)
  assert.match(view, /import SegmentedTabs from '@\/components\/ui\/SegmentedTabs.vue'/)
  // 侧栏只给大分区，个人与活动下的细分仍用页内分段页签。
  assert.match(view, /defineProps<\{ page: RestaurantPage \}>\(\)/)
  assert.match(view, /<SegmentedTabs v-if="subTabs\.length > 1" v-model="sectionModel"/)
  assert.match(view, /PAGE_SECTIONS: Record<RestaurantPage, RestaurantSection\[\]> = \{/)
  assert.match(view, /personal: \['personal', 'decor', 'warehouse', 'work', 'myTasks'\]/)
  assert.match(view, /activity: \['opening', 'battlePass'\]/)
  assert.match(view, /\[currentAccountId\.value, section\.value\]/, '切换分区时须读取对应餐厅数据')
  assert.doesNotMatch(view, /path: '\/restaurant/)
  assert.doesNotMatch(view, /naive-ui/)
  assert.doesNotMatch(view, /PageTabs|RunLogCard|<NButton|<NTab/)
  for (const section of ['overview', 'personal', 'decor', 'recipes', 'warehouse', 'mall', 'work', 'friends', 'myTasks', 'opening', 'battlePass'])
    assert.match(view, new RegExp(`key: '${section}'`))
  assert.match(view, /import RestaurantTaskPanel from '@\/components\/RestaurantTaskPanel\.vue'/)
  assert.doesNotMatch(view, /RestaurantStrategyPanel/, '餐厅策略只在账号设置里配置')
  assert.doesNotMatch(view, /key: 'settings'/)
  assert.match(view, /template v-else-if="section === 'decor'"/)
  assert.match(view, /template v-else-if="section === 'myTasks'"/)
  assert.match(view, /decorTab === 'skin'/)
  assert.match(view, /loadLiveCareer/)
  assert.match(view, /loadLiveBag/)
  assert.match(view, /openRenameDialog/)
  assert.match(view, /useWarehouseItem/)
  assert.match(view, /previewResign/)
  assert.match(view, /trustCheckStart|startTrustCheck/)
  assert.match(view, /api\.get\('\/api\/restaurant\/career'/)
  assert.match(view, /api\.get\('\/api\/restaurant\/bag'/)
  const overviewBlock = view.slice(view.indexOf('<!-- 概览 -->'), view.indexOf('<!-- 开业大吉 -->'))
  assert.match(overviewBlock, /偷师进行中/)
  assert.match(overviewBlock, /熟练度 \{\{ d\.pendingMastery(?:\s*\?\?\s*0)? \}\}/, '进行中的偷师应展示待结算的累计熟练度')
  assert.match(view, /\[1, 2\]\.includes\(Number\(d\.status\)\)/, '已完成待召回的偷师仍占用偷师位，必须继续展示')
  assert.match(view, /function dispatchStatusText[\s\S]*?return '已完成，待召回'/, '待召回状态应明确展示，不能显示成没有偷师')
  assert.equal(
    (view.match(/熟练度 \{\{ d\.pendingMastery(?:\s*\?\?\s*0)? \}\}\/\{\{ d\.targetMastery(?:\s*\?\?\s*0)? \}\}/g) || []).length,
    2,
    '概览与菜谱页的偷师横幅都应展示待结算的累计熟练度',
  )
  assert.doesNotMatch(view, /已获得熟练度 \{\{ d\.gainedMastery \}\}/, 'gained_proficiency 在召回结算前恒为 0，不能作为进行中进度')
  assert.doesNotMatch(overviewBlock, /claimOpeningAll|claimBattlePassAll/, '开业大吉与爆单计划不应再堆在概览里')
  assert.match(view, /template v-else-if="section === 'opening'"/)
  assert.match(view, /openingDayGroups/, '开业大吉任务需按天分组展示')
  assert.match(view, /class="opening-day__arrow"/, '每个天数分组需要可点击的小箭头')
  assert.match(view, /@click="toggleOpeningDay\(group\)"/)
  assert.match(view, /v-show="isOpeningDayExpanded\(group\)"/)
  assert.doesNotMatch(view, /第\{\{ task\.unlockDay \}\}天/, '天数标题应移到分组头，不再重复显示在每条任务上')
  assert.match(view, /template v-else-if="section === 'battlePass'"/)
  assert.match(view, /class="slot-groups"/)
  assert.match(view, /class="currency-list"/)
  assert.match(view, /resolveRecipeSlotState/)
  assert.match(view, /recipe\.cardState\.kind === 'proficiency'/)
  assert.match(view, /\/restaurant-assets\/dishes\//)
  assert.match(view, /restaurant\.reset\(String\(currentAccountId\.value \|\| ''\)\)/)
})

test('换菜时机默认直接换菜，界面说明全额返还且不再弹出库存损失确认', () => {
  const policy = read('web/src/components/restaurant/RestaurantDishPolicy.vue')
  assert.match(policy, /收益优先 · 尝试直接换菜/)
  assert.match(policy, /剩余库存会按美食金币全额返还，没有损失/)
  assert.doesNotMatch(policy, /ConfirmModal|可能损失|允许损失库存/)
  assert.match(policy, /restaurant_inventory_first: false, restaurant_allow_stock_loss: true/)
  assert.match(policy, /restaurant_inventory_first: true, restaurant_allow_stock_loss: false/)
})

test('餐厅 store 按账号隔离读取与操作，并走本地错误处理', () => {
  const store = read('web/src/stores/restaurant.ts')
  assert.match(store, /api\.get\('\/api\/restaurant'/)
  assert.match(store, /api\.post\(`\/api\/restaurant\/\$\{action\}`/)
  assert.match(store, /headers: \{ 'x-account-id': accountId \}/)
  assert.match(store, /timeout: 45000/)
  assert.match(store, /function getApiErrorMessage/)
  assert.match(store, /getApiErrorMessage\(cause, '餐厅数据读取失败'\)/)
  assert.match(store, /function reset\(accountId = ''\)/)
})

test('餐厅后端协议、场景登录、只读接口白名单和路由接线完整', () => {
  const commerceRoutes = read('core/src/controllers/admin/commerce-routes.ts')
  assert.match(commerceRoutes, /app\.get\('\/api\/restaurant'/)
  assert.match(commerceRoutes, /app\.post\('\/api\/restaurant\/:action'/)
  assert.match(commerceRoutes, /app\.get\('\/api\/restaurant\/career'/)
  assert.match(commerceRoutes, /app\.get\('\/api\/restaurant\/bag'/)
  assert.match(commerceRoutes, /app\.get\('\/api\/restaurant\/tasks'/)
  assert.match(commerceRoutes, /app\.post\('\/api\/restaurant\/run-automation'/)

  const workerApi = read('core/src/core/worker-api.ts')
  assert.match(workerApi, /'getRestaurantState'/)
  assert.match(workerApi, /case 'getRestaurantState'/)
  assert.match(workerApi, /case 'operateRestaurant'/)
  assert.match(workerApi, /getRestaurantCareer/)
  assert.match(workerApi, /getRestaurantBag/)
  assert.match(workerApi, /getRestaurantTasks/)
  assert.match(workerApi, /runRestaurantAutomation/)

  const provider = read('core/src/runtime/data-provider.ts')
  assert.match(provider, /getRestaurantState:/)
  assert.match(provider, /operateRestaurant:/)
  assert.match(provider, /getRestaurantCareer:/)
  assert.match(provider, /getRestaurantBag:/)
  assert.match(provider, /getRestaurantTasks:/)
  assert.match(provider, /runRestaurantAutomation:/)

  const workerManager = read('core/src/runtime/worker-manager.ts')
  assert.match(workerManager, /getRestaurantState: 45000/)
  assert.match(workerManager, /operateRestaurant: 45000/)
  assert.match(workerManager, /getRestaurantCareer: 45000/)
  assert.match(workerManager, /getRestaurantBag: 45000/)
  assert.match(workerManager, /getRestaurantTasks: 45000/)
  assert.match(workerManager, /runRestaurantAutomation: 120000/)

  const automation = read('core/src/services/restaurant-automation.ts')
  assert.match(automation, /startRestaurantTimer/)
  assert.match(automation, /runRestaurantClaimPass/)
  assert.match(automation, /scheduleRestaurantClaimPass/)

  const rules = read('core/src/config/account-config-rules.ts')
  assert.match(rules, /restaurant_auto_enabled: false/)
  assert.match(rules, /restaurant_auto_buy_takeout_voucher/)
  assert.match(rules, /restaurant_auto_buy_takeout_diamond/)

  const taskPanel = read('web/src/components/RestaurantTaskPanel.vue')
  assert.match(taskPanel, /\/api\/restaurant\/tasks/)
  assert.match(taskPanel, /claimDailyReward/)
  // 每日礼包、每日任务、成长任务在「个人 → 我的任务」同一页依次展示，不再分页签。
  assert.doesNotMatch(taskPanel, /SegmentedTabs|tabOptions|tab === /)
  assert.match(taskPanel, /成长任务与每日任务/)
  assert.match(taskPanel, /<h3>每日任务<\/h3>/)
  assert.match(taskPanel, /<h3>成长任务<\/h3>/)
  assert.match(taskPanel, /function claimAll\(\)/)
  assert.match(taskPanel, /一键领取/)
  assert.match(taskPanel, /BaseButton from '@\/components\/ui\/BaseButton\.vue'/)
  assert.doesNotMatch(taskPanel, /naive-ui/, '任务面板只使用本地基础组件')
  const overview = read('web/src/views/Restaurant.vue')
  const overviewBlock = overview.slice(overview.indexOf('<!-- 概览 -->'), overview.indexOf('<!-- 开业大吉 -->'))
  assert.doesNotMatch(overviewBlock, /成长任务|每日任务/, '概览不再重复展示任务列表')
  assert.doesNotMatch(overview, /tasksGrowth|tasksDaily/)
  const strategyPanel = read('web/src/components/settings/RestaurantStrategyPanel.vue')
  assert.match(strategyPanel, /run-automation/)
  assert.match(strategyPanel, /automation:\s*\{\s*\.\.\.automation\.value\s*\}/, '立即执行一轮自动化必须携带当前配置，避免空对象被判为 disabled')
  assert.match(strategyPanel, /set:\s*\(value\)\s*=>/, 'automation 须为可写 computed，避免子组件 v-model 赋值静默失败')
  assert.doesNotMatch(read('web/src/components/RestaurantTaskPanel.vue'), /i-carbon-progress\b/, '避免使用不存在的 carbon-progress 图标')
  const switchGroups = read('web/src/utils/restaurant-automation.ts')
  assert.match(switchGroups, /restaurant_auto_study/)
  assert.match(switchGroups, /restaurant_auto_study_fast/)
  assert.match(switchGroups, /优先主菜，主菜学完再看其他菜系最高等级；同等级优先普通好友/)
  assert.match(switchGroups, /restaurant_auto_gift_decor/)
  assert.match(switchGroups, /restaurant_auto_upgrade_facilities/)
  assert.match(strategyPanel, /restaurant_auto_study_fast/)
  assert.match(strategyPanel, /优先主菜，主菜学完再看其他菜系最高等级；同等级优先普通好友/)
  assert.match(strategyPanel, /restaurant_auto_gift_decor/)
  assert.match(strategyPanel, /restaurant_auto_upgrade_facilities/)
  assert.match(read('web/src/components/restaurant/RestaurantVisitPolicy.vue'), /restaurant_decor_gift_gids/)
  assert.match(read('web/src/utils/bulk-account-settings.mjs'), /restaurant_auto_study_fast/)
  assert.match(read('web/src/utils/bulk-account-settings.mjs'), /restaurant_auto_gift_decor/)
  assert.match(read('web/src/utils/bulk-account-settings.mjs'), /restaurant_auto_upgrade_facilities/)
  assert.match(switchGroups, /restaurant_auto_mall_opening_share/)
  // 面板只编辑账号设置传入的 automation，由卡片统一「保存并关闭」，不再自己读写配置，
  // 否则两份副本互相覆盖：先存餐厅、再存别的卡片时会把餐厅开关写回旧值。
  assert.match(strategyPanel, /defineModel<Record<string, any>>\(\{ required: true \}\)/)
  assert.doesNotMatch(strategyPanel, /saveSettings|fetchSettings|useSettingStore/)
  // 手工补货、清垃圾、领奖在餐厅页对应分区里，设置卡片只放自动化开关。
  assert.doesNotMatch(strategyPanel, /manualAction/)

  const feature = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.match(feature, /restaurant: \{ title: '餐厅'/)
  assert.match(feature, /<RestaurantStrategyPanel[^>]*v-model="automation\.automation"/)
  assert.match(feature, /key === 'restaurant'\)\s*return automation\.value\.automation\.restaurant_auto_enabled === true/)

  const network = read('core/src/utils/network.ts')
  assert.match(network, /globalSceneId === 3 \? scene\.restaurant_scene_ext_data/)

  const protoTs = read('core/src/utils/proto.ts')
  assert.match(protoTs, /'restaurantpb\.proto'/)
  assert.match(protoTs, /`Restaurant\$\{definition\.name\}`/)
  assert.match(protoTs, /GetMallProfilesRequest/)
  assert.match(protoTs, /RestaurantActivityOperateRequest/)

  for (const proto of ['restaurantpb.proto', 'corepb.proto', 'globalscenepb.proto', 'mallpb.proto', 'milk-tea.proto', 'activitypb.proto', 'careerpb.proto', 'taskpb.proto', 'visitpb.proto'])
    assert.ok(exists(`core/src/proto/${proto}`), `缺少协议文件 ${proto}`)
  assert.match(read('core/src/proto/restaurantpb.proto'), /message Restaurant \{/)
  assert.match(read('core/src/proto/restaurantpb.proto'), /message CreateRestaurantRequest/)
  assert.match(read('core/src/proto/corepb.proto'), /int64 tab_id = 12/)
  assert.match(read('core/src/proto/globalscenepb.proto'), /restaurant_scene_ext_data = 12/)
  assert.match(read('core/src/proto/mallpb.proto'), /rpc GetMallProfiles/)
  assert.match(read('core/src/proto/activitypb.proto'), /RestaurantActivityOperateRequest/)

  for (const file of ['actions.ts', 'catalog.ts', 'index.ts', 'model.ts', 'state.ts', 'transport.ts'])
    assert.ok(exists(`core/src/services/restaurant/${file}`), `缺少餐厅服务文件 ${file}`)
  assert.ok(exists('core/src/services/restaurant/'))
  assert.match(read('core/src/services/restaurant/transport.ts'), /restaurantpb\.RestaurantService/)
  assert.match(read('core/src/services/restaurant/transport.ts'), /inScene/)
  assert.match(read('core/src/services/restaurant/state.ts'), /global_scene_id: 3/)
})

test('餐厅静态目录、样式和素材目录已随前端交付', () => {
  const catalogPath = 'web/src/data/restaurantCatalog.json'
  assert.ok(exists(catalogPath))
  const catalog = JSON.parse(read(catalogPath))
  assert.ok(Object.keys(catalog.dishes || {}).length > 0)
  assert.ok(Object.keys(catalog.items || {}).length > 0)

  const overview = read('web/src/styles/overview.css')
  assert.match(overview, /\.ov-card/)
  const tokens = read('web/src/styles/tokens.css')
  assert.match(tokens, /--ui-blue: var\(--theme-primary\)/)
  assert.match(tokens, /--glass-highlight: rgba\(255, 255, 255, 0\.65\)/)

  assert.ok(exists(ASSET_ROOT), '缺少餐厅素材目录')
  assert.ok(exists('web/public/restaurant-assets/items/1004.png'), '缺少钻石货币图标')
  assert.ok(exists('web/public/restaurant-assets/items/390001.png'))
  assert.ok(exists('web/public/restaurant-assets/items/390004.png'))
  for (const n of [1, 2, 3, 4, 5, 6])
    assert.ok(exists(`web/public/restaurant-assets/avatars/npc-${n}.png`))
  assert.ok(exists('web/public/restaurant-assets/avatars/'))
  assert.ok(fs.readdirSync(path.join(ROOT, ASSET_ROOT, 'dishes')).length > 0)
  assert.ok(exists(`${ASSET_ROOT}meta.json`))
})
test('餐厅生涯的热销菜品按小图网格排布，不会每道菜原图独占一行', () => {
  const view = read('web/src/views/Restaurant.vue')
  const style = view.slice(view.indexOf('<style scoped>'))
  assert.match(view, /<div class="career-dish-grid">/)
  assert.match(style, /\.career-dish-grid \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(auto-fill, minmax\(/)
  assert.match(style, /\.career-dish img \{[^}]*width: 40px;[^}]*height: 40px;[^}]*object-fit: contain;/)
  assert.match(style, /\.career-dish__name \{[^}]*text-overflow: ellipsis;/, '长菜名截断，不撑高卡片')
})

test('餐厅页暗色模式为 --rest-* 卡片/文字/边框和 Hero 背景提供暗色覆盖', () => {
  const view = read('web/src/views/Restaurant.vue')
  const style = view.slice(view.indexOf('<style scoped>'))
  assert.match(style, /\.dark \.restaurant-page \{[\s\S]*--rest-card: #1c232e;/)
  assert.match(style, /\.dark \.restaurant-page \{[\s\S]*--rest-ink: #e8ecf3;/)
  assert.match(style, /\.dark \.restaurant-page \{[\s\S]*--rest-muted: #b4bdcb;/)
  assert.match(style, /\.dark \.restaurant-page \.rest-hero \{[\s\S]*background-image: linear-gradient/)
  assert.doesNotMatch(style, /color: var\(--rest-input\)/, '深色文字不能误用到浅色输入框变量')
  const decor = read('web/src/components/RestaurantDecorRoom.vue')
  assert.match(decor, /\.dark \.decor-preview \{/)
  assert.match(decor, /\.dark \.decor-editor__dirty \{/)
})

test('餐厅任务面板暗色模式覆盖标题区、分区、任务行、奖励胶囊与状态', () => {
  const panel = read('web/src/components/RestaurantTaskPanel.vue')
  const style = panel.slice(panel.indexOf('<style scoped>'))
  assert.match(style, /\.dark \.task-page \.task-hero \{[\s\S]*?linear-gradient/)
  assert.match(style, /\.dark \.task-page \.task-loading,\s*\.dark \.task-page \.task-empty \{/)
  assert.match(style, /\.dark \.task-page \.task-section--daily \{/)
  assert.match(style, /\.dark \.task-page \.task-section--growth \{/)
  assert.match(style, /\.dark \.task-page \.task-row--ready \{/)
  assert.match(style, /\.dark \.task-page \.task-row--done \{/)
  assert.match(style, /\.dark \.task-page \.task-row--locked \{[^}]*opacity: 1;/, '未解锁任务不应降低整行文字对比度')
  assert.match(style, /\.dark \.task-page \.task-progress__fill \{[^}]*var\(--rest-green\b/)
  assert.match(style, /\.dark \.task-page \.task-row--done \.task-progress__fill \{[^}]*var\(--rest-muted\b/)
  assert.match(style, /\.dark \.task-page \.task-reward__fallback \{[^}]*var\(--rest-track\b[^}]*var\(--rest-ink\b/, '无图标奖励的首字应使用暗色背景与亮色文字')
  assert.match(style, /\.dark \.task-page \.task-reward--gold \{/)
  assert.match(style, /\.dark \.task-page \.task-reward--pink \{/)
  assert.match(style, /\.dark \.task-page \.task-state--done \{/)
  assert.match(style, /\.dark \.task-page \.task-refresh b \{/)
})
test('餐厅好友访问范围组件独立读取 /api/restaurant/friends，不复用农场好友列表', () => {
  const visitPolicy = read('web/src/components/restaurant/RestaurantVisitPolicy.vue')
  assert.doesNotMatch(visitPolicy, /useFriendStore/)
  assert.doesNotMatch(visitPolicy, /api\.get\('\/api\/friends/)
  assert.match(visitPolicy, /useRestaurantStore/)
  assert.match(visitPolicy, /api\.get\('\/api\/restaurant\/friends'/)
  assert.match(visitPolicy, /watch\(\(\) => props\.accountId,[\s\S]*immediate: true/)

  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /位餐厅好友/)
  assert.match(view, /餐厅 Lv\./)
  assert.doesNotMatch(view, /位农场好友/)

  // 农场、牧场、餐厅三场景好友统一采用 FriendListToolbar + FriendRowCard，且仅在有可操作事件时允许点击对应操作按钮
// 组件来源：web/src/components/friends/FriendListToolbar.vue、web/src/components/friends/FriendRowCard.vue。
  const farmView = read('web/src/views/Friends.vue')
  const farmList = read('web/src/components/friends/FriendsFriendList.vue')
  const ranchPanel = read('web/src/components/ranch/RanchFriendsPanel.vue')
  for (const [label, src] of [['农场页', farmView], ['牧场好友', ranchPanel], ['餐厅页', view]]) {
    assert.match(src, /FriendListToolbar/, `${label}应使用统一好友工具栏`)
  }
  for (const [label, src] of [['农场好友列表', farmList], ['牧场好友', ranchPanel], ['餐厅好友', view]]) {
    assert.match(src, /FriendRowCard/, `${label}应使用统一好友行卡片`)
  }
  assert.match(farmList, /:disabled="plantCount\(friend, 'stealNum'\) <= 0"/, '农场偷取仅在有可偷作物时可点击')
  assert.match(farmList, /:disabled="plantCount\(friend, 'dryNum'\) <= 0"/, '农场浇水仅在有缺水地块时可点击')
  assert.match(farmList, /:disabled="plantCount\(friend, 'weedNum'\) <= 0"/, '农场除草仅在有杂草时可点击')
  assert.match(farmList, /:disabled="plantCount\(friend, 'insectNum'\) <= 0"/, '农场除虫仅在有害虫时可点击')
  assert.match(ranchPanel, /:disabled="ranchStore\.acting \|\| ranchStore\.quoting \|\| blacklistedSet\.has\(Number\(friend\.gid\)\) \|\| !friend\.stealLotCount"/, '牧场偷取仅在有可偷产物时可点击')
  assert.match(ranchPanel, /:disabled="ranchStore\.acting \|\| ranchStore\.quoting \|\| blacklistedSet\.has\(Number\(friend\.gid\)\) \|\| !friend\.canMidwife"/, '牧场帮生产仅在有可帮生产动物时可点击')
  assert.match(ranchPanel, /:disabled="ranchStore\.acting \|\| ranchStore\.quoting \|\| blacklistedSet\.has\(Number\(friend\.gid\)\) \|\| !friend\.helpCount"/, '牧场清理仅在有可清理异常物时可点击')
  assert.match(view, /:disabled="busy \|\| !friend\.canStudy \|\| hasActiveStudy"/, '餐厅偷师按钮仅在有可偷师菜谱且无进行中偷师时可点击')
  assert.match(view, /:disabled="busy \|\| !!friend\.hostType \|\| !friend\.canCleanTrash"/, '餐厅帮忙打扫仅在非机器人且有可清理垃圾时可点击')
  assert.doesNotMatch(view, /Number\(Boolean\(b\.canStudy\)\) - Number\(Boolean\(a\.canStudy\)\)/, '餐厅好友列表应保持返回默认顺序，不在操作后按事件重排')
  assert.match(view, /<ConfirmModal/, '餐厅确认弹窗应统一复用 ConfirmModal 风格')

  // 操作完成后立即清理对应可操作事件，按钮立即转不可点
  assert.match(read('web/src/stores/friend.ts'), /clearPlantOpEvent\(accountId, friendId, opType/, '农场操作后应立即清除对应事件')
  assert.match(read('web/src/stores/ranch.ts'), /clearFriendActionState\(action, input\)/, '牧场操作后应立即清除对应事件')
  assert.match(read('web/src/stores/restaurant.ts'), /canCleanTrash: false, trashCount: 0/, '餐厅打扫后应立即清除可打扫事件')
  assert.match(read('web/src/stores/restaurant.ts'), /canStudy: false/, '餐厅派遣偷师后应立即清除可偷师事件')
  assert.match(read('web/src/components/ConfirmModal.vue'), /styles\/confirm-dialog\.css/, 'ConfirmModal 应使用统一美化确认弹窗样式')
  assert.match(read('web/src/components/ranch/RanchQuoteDialog.vue'), /styles\/confirm-dialog\.css/, '牧场确认弹窗应与 ConfirmModal 共用同一套美化样式')
})

test('餐厅概览含等级与装修双进度条、美化后的 8 项生涯卡片、仓库补齐图标与装修换肤交互', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /ov-exp__bar--level/, '概览应展示餐厅等级进度条')
  assert.match(view, /ov-exp__bar--decor/, '概览应保留装修评分进度条')
  assert.match(view, /class="career-grid"/, '餐厅生涯 8 项应使用专属卡片网格')
  assert.equal((view.match(/class="career-stat /g) || []).length, 8, '餐厅生涯应展示 8 项美化统计卡片')
  assert.match(view, /item\.isSkin \? '换肤' : '摆放'/, '换肤栏按钮文案应为换肤')
  assert.match(view, /:layout-id="state\.layout\?\.layoutId \|\| 0"/, '装修编辑器应透传 layoutId')
  for (const icon of ['6021.png', '6022.png', '6023.png', '80042.png', '80043.png', '390002.png', '390003.png', '390005.png', '390006.png', '1060.svg', '1061.svg', '101408.svg', '101665.svg'])
    assert.ok(exists(`web/public/restaurant-assets/items/${icon}`), `缺少仓库道具图标 ${icon}`)
  for (const skin of ['180100010018.png', '180200010024.png', '180300010018.png', '180400010011.png', '180500010007.png', '180600010011.png', '180700010015.png', '181100010002.png'])
    assert.ok(exists(`web/public/restaurant-assets/furniture/${skin}`), `缺少官方皮肤原图 ${skin}`)
  assert.ok(exists('core/src/gameConfig/restaurant/RestaurantLevel.json'), '缺少官方餐厅等级经验表')
  const decorRoom = read('web/src/components/RestaurantDecorRoom.vue')
  assert.match(decorRoom, /decor-surface-wall/, '墙纸应沿左右墙面等距平铺，不再单块悬浮')
  assert.match(decorRoom, /decor-surface-floor/, '地板应沿地面菱形网格平铺')
  assert.match(decorRoom, /applyPendingSurfaceSkin/, '墙纸/地板换肤应支持点击整面墙或地面应用')
  assert.match(decorRoom, /isSpriteFlipped/, '窗户/墙饰与桌椅旋转应同步镜像翻转画面')
  assert.match(decorRoom, /allowedDirections/, '家具旋转应遵循官方 direction_mask 合法朝向')
  assert.match(decorRoom, /itemFootprint/, '装修房间应按官方占格宽高与朝向换算多格占地')
  assert.match(decorRoom, /computeSpriteMetrics/, '家具与门应按占格比例与墙高动态缩放定位')
  assert.match(decorRoom, /ZONE_RULES/, '拖拽与摆放应遵循官方区域范围避免越界报错')
  assert.match(decorRoom, /doorWelcomeBeams/, '大门应按 2×1 比例放大并带入口迎宾光效')
  assert.ok(exists('core/src/gameConfig/restaurant/RestaurantFurniture.json'), '缺少官方家具占格配置表')
  assert.match(view, /SKIN_TYPE_ORDER/, '换肤页应按设施部位（桌椅/灶台/地板/墙纸等）细分类目')
})

test('餐厅装修物品卡片显示剩余数量/装修评分，模式页签在房间下方且按钮位于卡片底部', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /<RestaurantDecorRoom[\s\S]*?\/>[\s\S]*?<div class="kind-switch decor-mode-switch"/, '建造/换肤页签应移动到房间编辑区下方')
  assert.match(view, /class="build-item__main"/, '物品卡片应使用左侧图片、右侧说明的横向结构')
  assert.match(view, /<div class="build-item__main">[\s\S]*?<BaseButton[^>]*class="build-item__action"/, '物品操作按钮应位于图片与说明下方')
  assert.match(view, /class="build-item__score"[\s\S]*?装修评分/, '物品卡片应展示装修评分')
  assert.match(view, /function buildItemStatus/, '卡片状态应统一由 buildItemStatus 生成')
  assert.match(view, /剩余:\$\{fmt\(remaining\)\}/, '可摆放家具应显示剩余:N')
  assert.match(view, /餐厅\$\{item\.unlockRestaurantLevel\}级解锁/, '未解锁家具应显示餐厅xx级解锁')
  assert.match(view, /装修\$\{item\.unlockDecorLevel\}级解锁/, '未解锁家具应显示装修xx级解锁')
  assert.match(view, /:disabled="!canChooseBuildItem\(item\)"/, '锁定或无库存且不可购买的家具应禁用摆放')
  assert.match(view, /item\.isSkin \? '换肤' : '摆放'/, '按钮文案保持换肤/摆放')
  assert.match(view, /<div class="filter-bar decor-filter-bar">/, '装修分类筛选应使用独立高对比容器')
  assert.match(view, /\.dark \.restaurant-page \.decor-mode-switch \.kind-btn \{[\s\S]*?color: var\(--text-1\)/, '夜间模式未选中页签应使用高对比亮色文字')
  assert.match(view, /\.dark \.restaurant-page \.decor-mode-switch \.kind-btn--active \{[\s\S]*?background: var\(--ui-primary\);[\s\S]*?color: var\(--on-primary\)/, '夜间模式选中页签应使用实心主题色与 on-primary 文字')
  assert.match(view, /\.dark \.restaurant-page \.decor-filter-bar \.filter-chip \{[\s\S]*?color: var\(--text-1\)/, '夜间模式未选中分类按钮应使用高对比亮色文字')
  assert.match(view, /\.dark \.restaurant-page \.decor-filter-bar \.filter-chip--active \{[\s\S]*?background: var\(--ui-primary\);[\s\S]*?color: var\(--on-primary\)/, '夜间模式选中分类按钮应使用实心主题色')
  assert.match(view, /\.dark \.restaurant-page \.build-item__action \{[\s\S]*?color: var\(--text-1\)/, '夜间模式物品操作按钮应提升对比度')
})

test('餐厅偷师横幅支持待缴学费展示与结清结算入口', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /function dispatchTuition/)
  assert.match(view, /待缴学费/)
  assert.match(view, /payStudyTuition/)
  assert.match(view, /缴学费结算/)
})

test('餐厅偷师进度卡同时展示菜品等级、菜系与偷师对象', () => {
  const view = read('web/src/views/Restaurant.vue')
  const blocks = [...view.matchAll(/<section v-if="activeDispatches\.length"[\s\S]*?<\/section>/g)]
  assert.equal(blocks.length, 2, '概览与菜谱页都应展示偷师进度卡')
  for (const [block] of blocks) {
    assert.match(block, /Lv\.\{\{ d\.dish\.level \|\| 1 \}\}/, '偷师进度卡应展示菜品等级')
    assert.match(block, /\{\{ d\.dish\.cuisineName \}\}/, '偷师进度卡应展示菜品菜系')
    assert.match(block, /\{\{ d\.hostName \}\}/, '展示菜系与等级不能挤掉偷师对象')
  }
})

test('餐厅手动查看和派遣偷师会透传机器人 hostType', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /function visitFriend[\s\S]*?friend\.hostType[\s\S]*?act\('visitFriend'/)
  assert.match(view, /function dispatchStudy[\s\S]*?hostType:\s*Number\(visit\.value\?\.hostType \|\| 0\)/)
})

test('好友餐厅列表把派驻记录里的 NPC 标为机器人且不提供打扫入口', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /v-if="friend\.hostType"[\s\S]*?机器人/)
  assert.match(view, /:disabled="busy \|\| !!friend\.hostType \|\| !friend\.canCleanTrash"/)
  assert.match(view, /机器人餐厅不支持打扫/)
})

test('餐厅概览当前订单支持三态展示、子因细化、最近离线结算摘要与绿色徽标暗色适配', () => {
  const view = read('web/src/views/Restaurant.vue')
  const store = read('web/src/stores/restaurant.ts')
  assert.match(store, /export interface RestaurantOfflineSettlement/)
  assert.match(store, /lastOfflineSettlement\?:\s*RestaurantOfflineSettlement \| null/)
  assert.match(view, /const orderDisplay = computed\(/)
  assert.match(view, /kpiValue:\s*'后台营业中'/)
  assert.match(view, /badgeClass:\s*'rest-tag--ok'/)
  assert.match(view, /后台正常营业中，暂无实时桌单/)
  assert.match(view, /kpiValue:\s*'未上架菜品'/)
  assert.match(view, /kpiValue:\s*'已售罄'/)
  assert.match(view, /kpiValue:\s*'暂无产出'/)
  assert.match(view, /当前未产生营业订单/)
  assert.match(view, /最近离线结算/)
  assert.match(view, /function formatOfflineDuration\(/)
  assert.match(view, /function formatSettlementClock\(/)
  assert.match(view, /\.rest-tag--ok \{ background: var\(--rest-ok-bg\); color: var\(--rest-green\); \}/)
  assert.match(view, /\.dark \.restaurant-page :is\(\.rest-tag--ok, \.rest-alert--ok, \.recipe-state-pill--full\)/)
})

test('三场景好友页支持无感刷新、陈旧事件无感重置按钮与统一确认弹窗样式', () => {
  const friendStore = read('web/src/stores/friend.ts')
  const ranchStore = read('web/src/stores/ranch.ts')
  const restStore = read('web/src/stores/restaurant.ts')
  const friendsView = read('web/src/views/Friends.vue')
  const ranchFriends = read('web/src/components/ranch/RanchFriendsPanel.vue')
  const ranchHost = read('web/src/components/ranch/RanchSceneHost.vue')
  const restView = read('web/src/views/Restaurant.vue')
  const confirmModal = read('web/src/components/ConfirmModal.vue')
  const ranchQuote = read('web/src/components/ranch/RanchQuoteDialog.vue')
  const confirmCss = read('web/src/styles/confirm-dialog.css')

  assert.match(friendStore, /options\?:\s*\{\s*silent\?:\s*boolean\s*\}/)
  assert.match(friendStore, /clearPlantOpEvent\(accountId, friendId, opType/)
  assert.match(friendStore, /STALE_PLANT_OP_GUARD_MS/)
  assert.match(friendStore, /reconcileFriendsPlantWithGuards/)
  assert.match(ranchStore, /options\?:\s*\{\s*silent\?:\s*boolean\s*\}/)
  assert.match(ranchStore, /clearFriendActionState\(/)
  assert.match(ranchStore, /STALE_RANCH_OP_GUARD_MS/)
  assert.match(restStore, /options\?:\s*\{\s*silent\?:\s*boolean\s*\}/)
  assert.match(restStore, /action === 'visitFriend' && result\.visit/)
  assert.match(friendsView, /useIntervalFn\(silentRefreshFarmFriends, 45_000\)/)
  assert.match(friendsView, /fetchFriends\(currentAccountId\.value, true, \{ silent: true \}\)/)
  assert.match(ranchFriends, /useIntervalFn\(silentRefreshRanchFriends, 45_000\)/)
  assert.match(ranchFriends, /fetchView\(accountId, 'friends', \{\}, \{ silent: true \}\)/)
  assert.match(ranchHost, /refresh\(props\.view, props\.params \?\? \{\}, \{ silent: true \}\)/)
  assert.match(restView, /restaurant\.load\(String\(currentAccountId\.value\), page, \{ silent: true \}\)/)
  assert.match(restView, /:expanded="expandedFriendGid === String\(friend\.gid\)"/)
  assert.match(restView, /class="visit-inline"/)
  assert.match(confirmModal, /unified-confirm-target/)
  assert.match(confirmModal, /unified-confirm-footer/)
  assert.match(confirmModal, /unified-confirm-close/)
  assert.match(confirmModal, /@\/styles\/confirm-dialog\.css/)
  assert.match(ranchQuote, /unified-confirm-target/)
  assert.match(ranchQuote, /unified-confirm-footer/)
  assert.match(ranchQuote, /unified-confirm-close/)
  assert.match(ranchQuote, /@\/styles\/confirm-dialog\.css/)
  assert.match(ranchQuote, /if \(result\.skipped\)\s+ranchStore\.clearFriendActionState/)
  assert.match(confirmCss, /\.unified-confirm-target/)
  assert.match(confirmCss, /\.unified-confirm-footer/)
})
