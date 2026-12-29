import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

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
  assert.match(menu, /path: 'restaurant'/)
  assert.match(menu, /scenes: \['restaurant'\]/)
  assert.match(menu, /import\('@\/views\/Restaurant\.vue'\)/)

  const sidebar = read('web/src/components/Sidebar.vue')
  assert.match(sidebar, /scene\.value === 'restaurant'/)
  assert.match(sidebar, /SCENE_BRAND\.restaurant/)

  const layout = read('web/src/layouts/DefaultLayout.vue')
  assert.match(layout, /router\.replace\('\/restaurant'\)/)
  assert.match(layout, /<MysteryMerchantBanner v-if="scene !== 'restaurant'"/)
})

test('餐厅页面沿用本地组件与分区页签，不引入 Naive UI 或农场实时日志', () => {
  const view = read('web/src/views/Restaurant.vue')
  assert.match(view, /import BaseButton from '@\/components\/ui\/BaseButton.vue'/)
  assert.match(view, /import EmptyState from '@\/components\/ui\/EmptyState.vue'/)
  assert.match(view, /import SegmentedTabs from '@\/components\/ui\/SegmentedTabs.vue'/)
  assert.match(view, /<SegmentedTabs v-model="sectionModel"/)
  assert.match(view, /section\.value = next/)
  assert.doesNotMatch(view, /naive-ui/)
  assert.doesNotMatch(view, /PageTabs|RunLogCard|<NButton|<NTab/)
  for (const section of ['overview', 'personal', 'decor', 'recipes', 'warehouse', 'mall', 'work', 'friends', 'myTasks', 'opening', 'battlePass', 'settings'])
    assert.match(view, new RegExp(`key: '${section}'`))
  assert.match(view, /import RestaurantTaskPanel from '@\/components\/RestaurantTaskPanel\.vue'/)
  assert.match(view, /import RestaurantStrategyPanel from '@\/components\/settings\/RestaurantStrategyPanel\.vue'/)
  assert.match(view, /template v-else-if="section === 'decor'"/)
  assert.match(view, /template v-else-if="section === 'myTasks'"/)
  assert.match(view, /template v-else-if="section === 'settings'"/)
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
  assert.doesNotMatch(overviewBlock, /claimOpeningAll|claimBattlePassAll/, '开业大吉与爆单计划不应再堆在概览里')
  assert.match(view, /template v-else-if="section === 'opening'"/)
  assert.match(view, /template v-else-if="section === 'battlePass'"/)
  assert.match(view, /class="slot-groups"/)
  assert.match(view, /class="currency-list"/)
  assert.match(view, /resolveRecipeSlotState/)
  assert.match(view, /recipe\.cardState\.kind === 'proficiency'/)
  assert.match(view, /\/restaurant-assets\/dishes\//)
  assert.match(view, /restaurant\.reset\(String\(currentAccountId\.value \|\| ''\)\)/)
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
  const strategyPanel = read('web/src/components/settings/RestaurantStrategyPanel.vue')
  assert.match(strategyPanel, /run-automation/)
  assert.match(strategyPanel, /restaurant_auto_study/)
  assert.match(strategyPanel, /restaurant_auto_mall_opening_share/)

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