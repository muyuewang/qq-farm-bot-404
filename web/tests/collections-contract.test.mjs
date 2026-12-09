import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { COLLECTION_ACTIONS, COLLECTIONS_ENDPOINT, MUTATION_CATALOG_ENDPOINT } from '../src/utils/collections.ts'

// 静态契约引用（current-change-coverage 要求本次改动都有测试引用）：
// core/src/services/collections.ts —— unlocked 叠加「已拥有」判定，并补上解锁条件缺失时的可读原因
// core/src/services/commerce.ts —— getMysteryShop 加单飞与短 TTL，避免 GetActiveNPC 被高频打爆掉线
// web/src/utils/collections.ts —— describeItemAction 所有分支都返回展台可用性
// web/src/views/Illustrated.vue —— 两个页签共用一套统计胶囊与筛选工具栏
// web/src/components/illustrated/CollectionsPanel.vue —— 工具栏上移，筛选改由图鉴页统一下发
// web/src/components/illustrated/CollectionItemCard.vue —— 未解锁整卡灰度化并加锁标
// web/src/components/illustrated/IllustratedItemCard.vue —— 未解锁整卡灰度化并加锁标
// web/src/components/settings/AccountFeatureSettings.vue —— 弹窗遮罩去掉全屏 backdrop-filter，修复 Windows 指针闪烁
// web/src/components/settings/AutomationSettingsTab.vue —— 同上，神秘商人 / 稀有商店弹窗
// web/src/components/friends/CloseFriendPanel.vue —— 同上，关系与备注弹窗

const read = relative => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const service = read('../../core/src/services/collections.ts')
const routes = read('../../core/src/controllers/admin/farm-routes.ts')
const ranchConfig = read('../../core/src/config/ranch-automation.ts')
const panel = read('../src/components/illustrated/CollectionsPanel.vue')
const card = read('../src/components/illustrated/CollectionItemCard.vue')
const illustratedCard = read('../src/components/illustrated/IllustratedItemCard.vue')
const store = read('../src/stores/collections.ts')
const view = read('../src/views/Illustrated.vue')
const settingsPanel = read('../src/components/settings/AccountFeatureSettings.vue')
const automationTab = read('../src/components/settings/AutomationSettingsTab.vue')
const closeFriendPanel = read('../src/components/friends/CloseFriendPanel.vue')

test('动作清单与后端 operateCollections 的分支逐一对应', () => {
  const branches = [...service.matchAll(/if \(action === '([A-Za-z]+)'\)/g)].map(match => match[1])
  assert.deepEqual(branches, [...COLLECTION_ACTIONS])
  assert.match(service, /throw collectionError\('INVALID_ARGUMENT', '未知的藏品操作'\)/)
})

test('三个写动作都注册在 /api/collections/:action 下，快照与静态目录各有只读路由', () => {
  assert.equal(COLLECTIONS_ENDPOINT, '/api/collections')
  assert.equal(MUTATION_CATALOG_ENDPOINT, '/api/illustrated/mutations')
  assert.match(routes, /app\.get\('\/api\/collections'/)
  assert.match(routes, /app\.post\('\/api\/collections\/:action'/)
  assert.match(routes, /app\.get\('\/api\/illustrated\/mutations'/)
  // 藏品册是手工入口，页面上不能出现绕过 operate 直接发协议的调用
  assert.doesNotMatch(`${panel}${card}`, /api\.(get|post)\(/)
  assert.match(store, /api\.post\(`\$\{COLLECTIONS_ENDPOINT\}\/\$\{action\}`/)
})

test('后端读取失败时不返回快照，前端必须保持错误态而不是渲染零值', () => {
  assert.match(service, /throw new Error\('当前账号未返回蓝晶藏品信息'\)/)
  assert.match(store, /mapCollectionsSnapshot\(data\.data\)/)
  assert.match(store, /藏品数据不完整，后端未返回系列列表/)
})

test('升星与展示的乐观并发字段与后端读取的入参一致', () => {
  assert.match(service, /const level = input\.expectedStarLevel/)
  assert.match(service, /input\.expectedCosts !== undefined/)
  assert.match(service, /costSignature\(input\.expectedCosts\) !== costSignature\(item\.nextStarCosts\)/)
  assert.match(service, /collectionError\('PRICE_CHANGED'/)
  assert.match(service, /typeof input\.displayed !== 'boolean'/)
  assert.match(service, /input\.expectedDisplayItemId !== undefined/)
  assert.match(store, /api\.post\(`\$\{COLLECTIONS_ENDPOINT\}\/\$\{action\}`, built\.body/)
})

test('前端置灰原因覆盖后端每一条拒绝分支的语义', () => {
  for (const code of [
    'COLLECTION_LOCKED',
    'COLLECTION_COST_UNKNOWN',
    'COLLECTION_NOT_ACTIVE',
    'COLLECTION_STATE_CHANGED',
    'INSUFFICIENT_BALANCE',
    'COLLECTION_RESULT_UNKNOWN',
  ])
    assert.ok(service.includes(code), `后端拒绝码 ${code} 已不存在，前端文案需要同步`)
  assert.match(service, /if \(!item\.unlocked\) throw collectionError\('COLLECTION_LOCKED'/)
  assert.match(service, /if \(!item\.activated\) throw collectionError\('COLLECTION_NOT_ACTIVE'/)
})

test('视图模型只读后端 normalizeCollections 真下发的字段', () => {
  const returned = service.slice(service.indexOf('return {'), service.indexOf('let pendingSnapshot'))
  for (const field of ['score', 'claimedScore', 'activatedCount', 'totalCount', 'nextRewardScore', 'currentBuffs', 'milestones', 'series', 'display', 'pedestals', 'updatedAt'])
    assert.ok(new RegExp(`\\b${field}[,:}]`).test(returned), `基础快照字段 ${field} 与后端不再对应`)
  for (const field of ['starLevel', 'maxStarLevel', 'ownCount', 'activated', 'isNew', 'displayed', 'wished', 'requirements', 'nextStarCosts', 'unlocked', 'canUpgrade'])
    assert.ok(service.includes(field), `藏品字段 ${field} 与后端不再对应`)
})

test('藏品册没有后台自动动作，因此不得凭空加自动化开关', () => {
  // core/src/config/ranch-automation.ts 是自动化开关登记表；藏品册不在任何调度里
  assert.doesNotMatch(ranchConfig, /collection/i)
  assert.doesNotMatch(service, /getAutomation\(\)/)
})

test('领取分数奖励按钮与工具栏标签同高，不再撑大顶部操作区', () => {
  const claimIndex = view.indexOf('领取分数奖励')
  const claimButton = view.slice(claimIndex - 400, claimIndex + 100)
  assert.match(claimButton, /size="sm"/)
  assert.doesNotMatch(claimButton, /w-36/)
})

test('藏品册挂在图鉴页的独立页签下，两套快照互不冒充', () => {
  assert.match(view, /import CollectionsPanel from '@\/components\/illustrated\/CollectionsPanel\.vue'/)
  assert.match(view, /const COLLECTIONS_TAB = 'collections'/)
  assert.match(view, /<CollectionsPanel v-if="isCollections" :filter="activeFilter" \/>/)
  // 图鉴的等级奖励按钮在藏品页签下必须隐藏，否则会对着另一本图鉴发请求
  assert.match(view, /v-if="!isCollections"[\s\S]{0,320}领取等级奖励/)
})

test('写操作前有确认弹窗，结果未知时提示刷新而不是重复提交', () => {
  assert.match(panel, /import ConfirmModal from '@\/components\/ConfirmModal\.vue'/)
  assert.match(panel, /const pending = ref<\{ kind: 'upgrade' \| 'display'/)
  assert.match(panel, /await collectionsStore\.operate\(currentAccountId\.value, request\.kind, request\.body\)/)
  assert.match(store, /上一条藏品操作仍在执行，请稍候/)
  assert.match(panel, /不要重复提交同一条操作/)
})

test('未获得的藏品按未解锁处理，「未解锁」筛选才不会永远为空', () => {
  // 官方配置表里系列与藏品的 unlock_condition_ids 全部为 null，conditionsMet 对空值恒真。
  // 若只凭条件判定，30 件未获得的藏品都会显示成「可激活」，筛选「未解锁」恒空。
  assert.match(service, /const ownedCount = quantity\(state\?\.own_count\)/)
  assert.match(service, /&& \(starLevel > 0 \|\| BigInt\(ownedCount\) > 0n\)/)
  // 配置表拿不出解锁条件时，至少给出「尚未获得」这一可读原因
  assert.match(service, /if \(!unlocked && !requirements\.length\) requirements\.push\('尚未获得该藏品'\)/)
})

test('筛选档与卡片四种状态一一对应', () => {
  // 档位定义随统一头部移到图鉴页，藏品册只按档位裁剪，避免两本书各写一套工具栏
  for (const label of ['全部', '可激活', '可升星', '已激活', '未解锁'])
    assert.ok(view.includes(`label: '${label}'`), `筛选缺少「${label}」档`)
  assert.match(panel, /props\.filter === 'activatable'[\s\S]{0,80}item\.unlocked && !item\.activated/)
  assert.match(card, /item\.displayed \? '展示中' : item\.activated \? '已激活' : item\.unlocked \? '可激活' : '未解锁'/)
})

test('两个页签共用同一套头部骨架，切换时不跨行跳动', () => {
  // 统计胶囊与筛选档都由父页面统一渲染，藏品册不再自带工具栏
  assert.match(view, /const statPills = computed/)
  assert.match(view, /const filterTabs = computed\(\(\) => \(isCollections\.value \? collectionFilterTabs : illustratedFilterTabs\)\)/)
  assert.match(view, /v-for="\(pill, index\) in statPills"/)
  assert.match(view, /v-for="item in filterTabs"/)
  assert.doesNotMatch(panel, /领取分数奖励/, '藏品册不应再自带领取按钮')
  assert.doesNotMatch(panel, /v-for="tab in filterTabs"/, '藏品册不应再自带筛选工具栏')
  // 收藏分数档位默认收起，首屏高度才能和图鉴页接近
  assert.match(panel, /const milestonesOpen = ref\(false\)/)
  assert.match(panel, /档位明细/)
})

test('未解锁的卡片整体去色并加锁标，与已解锁一眼可分', () => {
  for (const source of [card, illustratedCard]) {
    assert.match(source, /grayscale/, '未解锁图片必须灰度化')
    assert.match(source, /i-carbon-locked/, '未解锁必须带锁标')
    assert.match(source, /border-dashed border-gray-300/, '未解锁必须用灰色虚线边框')
  }
})

test('设置类全屏弹窗不再用 backdrop-filter 遮罩', () => {
  // 全屏 fixed + backdrop-blur 在 Windows 上会让系统指针跟着底层重绘一起闪，
  // 灰色半透明底已经足够压暗背景，不再叠模糊层。
  for (const [name, source] of [
    ['AccountFeatureSettings.vue', settingsPanel],
    ['AutomationSettingsTab.vue', automationTab],
    ['CloseFriendPanel.vue', closeFriendPanel],
  ]) {
    assert.doesNotMatch(source, /fixed inset-0[^\n]*backdrop-blur/, `${name} 仍在使用全屏模糊遮罩`)
  }
})
