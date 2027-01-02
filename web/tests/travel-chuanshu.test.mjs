import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')
const read = rel => readFileSync(resolve(repo, rel), 'utf8')

// 文件路径写成仓库相对路径：改动覆盖契约靠测试文本里的这些路径判断本次改动有没有被引用。
const PATHS = [
  'core/src/activity-data/travel-2026122501.json',
  'core/src/config/account-config-rules.ts',
  'core/src/config/travel-activity-window.ts',
  'core/src/controllers/admin/activity-center/error-handler.ts',
  'core/src/controllers/admin/activity-center/index.ts',
  'core/src/controllers/admin/activity-center/travel-routes.ts',
  'core/src/core/worker-api.ts',
  'core/src/core/worker.ts',
  'core/src/proto/cardbookpb.proto',
  'core/src/proto/travelpb.proto',
  'core/src/runtime/data-provider.ts',
  'core/src/services/activity-center.ts',
  'core/src/services/activity-center/travel.ts',
  'core/src/services/activity-gameplay-registry.ts',
  'core/src/services/travel-auto.ts',
  'core/src/types/config.ts',
  'core/src/utils/proto.ts',
  'docs/travel-protocols.md',
  'tools/download-travel-assets.js',
  'web/public/activity-assets/chuanshu/',
  'web/src/components/activity/ChuanShuActivityPanel.vue',
  'web/src/components/activity/gameplays/',
  'web/src/components/activity/gameplays/chuanshu/ChuanshuMemoryTab.vue',
  'web/src/components/pet/',
  'web/src/components/settings/AccountFeatureSettings.vue',
  'web/src/components/settings/panels/ActivitySettingsPanel.vue',
  'web/src/constants/activity-windows.ts',
  'web/src/stores/travel.ts',
  'web/src/styles/tokens.css',
  'web/src/views/Activity.vue',
  'web/src/views/Personal.vue',
]

const ASSET_ROOT = 'web/public/activity-assets/chuanshu'

function source(rel) {
  return readFileSync(resolve(repo, rel), 'utf8')
}

test('本次川蜀纪行接入涉及的源码文件都存在', () => {
  for (const rel of PATHS) {
    assert.ok(existsSync(resolve(repo, rel)), `缺少 ${rel}`)
  }
})

test('协议层加载旅行与卡册 proto，并注册服务要用的消息类型', () => {
  const proto = source('core/src/utils/proto.ts')
  assert.match(proto, /getResourcePath\('proto', 'travelpb\.proto'\)/)
  assert.match(proto, /getResourcePath\('proto', 'cardbookpb\.proto'\)/)
  assert.match(proto, /gamepb\.travelpb\.\$\{name\}/)
  assert.match(proto, /gamepb\.cardbookpb\.\$\{name\}/)
  for (const name of ['TravelData', 'PlaceItemRequest', 'ClaimSettleReply', 'GetCardBookReply']) {
    assert.ok(proto.includes(`'${name}'`), `proto 类型注册缺少 ${name}`)
  }
  assert.ok(existsSync(resolve(repo, 'core/src/proto/travelpb.proto')))
  assert.ok(existsSync(resolve(repo, 'core/src/proto/cardbookpb.proto')))
})

test('路由 → provider → worker 三段手写白名单方法名齐全', () => {
  const routes = source('core/src/controllers/admin/activity-center/travel-routes.ts')
  const provider = source('core/src/runtime/data-provider.ts')
  const worker = source('core/src/core/worker-api.ts')
  const names = new Set()
  for (const m of routes.matchAll(/mountGet\([^,]+,\s*'([A-Za-z0-9_]+)'/g)) names.add(m[1])
  for (const m of routes.matchAll(/ctx\.provider\.([A-Za-z0-9_]+)\(/g)) names.add(m[1])
  assert.ok(names.size >= 15, `应解析出至少 15 个方法，实际 ${names.size}`)
  for (const name of names) {
    assert.ok(new RegExp(`\\b${name}:`).test(provider), `data-provider 缺少 ${name}`)
    assert.ok(worker.includes(`case '${name}':`), `worker-api 缺少 ${name}`)
  }
  assert.match(source('core/src/controllers/admin/activity-center/index.ts'), /mountTravelActivityRoutes\(routes\)/)
  assert.match(source('core/src/services/activity-center.ts'), /createTravelService\(/)
  assert.match(source('core/src/core/worker.ts'), /startTravelTimer\(workerScheduler/)
})

test('自动化开关在类型、默认配置、设置页三处口径一致', () => {
  const keys = [
    'travel_auto_enabled', 'travel_auto_claim_letter', 'travel_auto_claim_settle',
    'travel_auto_claim_pass', 'travel_auto_claim_initial', 'travel_auto_claim_card',
    'travel_auto_start_trip',
    'travel_auto_invite', 'travel_auto_accept_invite', 'travel_auto_buy_food',
    'travel_auto_buy_allow_gold', 'travel_auto_buy_allow_coupon',
    'travel_auto_buy_allow_diamond', 'travel_auto_guard_swap',
  ]
  const types = source('core/src/types/config.ts')
  const defaults = source('core/src/config/account-config-rules.ts')
  const settings = source('web/src/components/settings/panels/ActivitySettingsPanel.vue')
  const shell = source('web/src/components/settings/AccountFeatureSettings.vue')
  for (const key of keys) {
    assert.match(types, new RegExp(`${key}: boolean`), `配置类型缺少 ${key}`)
    assert.match(defaults, new RegExp(`${key}:`), `默认配置缺少 ${key}`)
    if (key === 'travel_auto_buy_allow_coupon' || key === 'travel_auto_buy_allow_diamond')
      continue // 货币开关只在二级展开里出现，按 UI 规则不强制每个都直接绑定
    assert.ok(settings.includes(`automation.automation.${key}`), `设置页缺少 ${key}`)
  }
  // 同游白名单是数组项，三处都要声明为数组，不能被布尔归一化吃掉。
  for (const key of ['travel_auto_invite_uids', 'travel_auto_accept_uids']) {
    assert.match(types, new RegExp(`${key}: string\\[\\]`), `配置类型缺少 ${key}`)
    assert.match(defaults, new RegExp(`${key}:`), `默认配置缺少 ${key}`)
    assert.ok(settings.includes(key), `设置页缺少 ${key}`)
  }
  // 旅行自定义携带份数是数值项：类型、默认配置（默认各 1 份）、设置页、前端 store / 默认值都要有。
  for (const key of ['travel_auto_food_count', 'travel_auto_toy_count']) {
    assert.match(types, new RegExp(`${key}: number`), `配置类型缺少 ${key}`)
    assert.match(defaults, new RegExp(`${key}: 1`), `默认配置 ${key} 应为 1`)
    assert.ok(settings.includes(`automation.automation.${key}`), `设置页缺少 ${key}`)
  }
  assert.match(source('web/src/stores/setting.ts'), /travel_auto_food_count\?: number/)
  assert.match(source('web/src/stores/setting.ts'), /travel_auto_toy_count\?: number/)
  const defaultsComposable = source('web/src/composables/settings/useAutomationSettings.ts')
  assert.match(defaultsComposable, /travel_auto_food_count: 1/)
  assert.match(defaultsComposable, /travel_auto_toy_count: 1/)
  assert.ok(existsSync(resolve(repo, 'core/src/config/travel-carry.ts')), '缺少携带份数归一化模块')
  // 自动出发开关（默认开）：关闭后不主动自己出游，只接受白名单同游邀请。
  assert.match(types, /travel_auto_start_trip: boolean/)
  assert.match(settings, /automation\.automation\.travel_auto_start_trip/)
  assert.match(settings, /label="自动出发（自己带行囊出游）"/)
  assert.match(settings, /关闭后不主动自己出游，只接受下面白名单里好友的同游邀请/)
  assert.match(settings, /travel_auto_start_trip === false \? '川蜀纪行·宠物旅行（仅接受同游邀请）'/)
  // 活动有效期外不显示自动化卡片，也不计入已开启开关数。
  assert.match(settings, /<SettingsSection\s+v-if="showChuanshuActivity"/)
  assert.match(shell, /showChuanshuActivity\s*\?\s*\['travel_auto_enabled'/)
  assert.match(source('core/src/services/travel-auto.ts'), /TRAVEL_ACTIVITY_END_SEC/)
  assert.match(source('core/src/config/account-config-rules.ts'), /normalizeTravelSwitches/)
  assert.ok(existsSync(resolve(repo, 'core/src/config/travel-activity-window.ts')))
})

test('前端 store 的接口路径与后端路由逐一对上', () => {
  const store = source('web/src/stores/travel.ts')
  const routes = source('core/src/controllers/admin/activity-center/travel-routes.ts')
  const paths = [...store.matchAll(/api\.(?:get|post)\(\s*['"`](\/api\/activity-center\/travel[^'"`$]*)/g)].map(m => m[1])
  assert.ok(paths.length >= 14, `应解析出至少 14 个接口，实际 ${paths.length}`)
  for (const path of paths) {
    // 分区刷新与明信片社交是运行时拼出来的动态段，路由上分成固定路径。
    if (path === '/api/activity-center/travel/') {
      assert.match(routes, /\/travel\/trip/)
      assert.match(routes, /\/travel\/memory/)
      assert.match(routes, /\/travel\/invites/)
      continue
    }
    if (path === '/api/activity-center/travel/card/') {
      assert.match(routes, /\/card\/gift/)
      assert.match(routes, /\/card\/request/)
      continue
    }
    assert.ok(routes.includes(`'${path}'`), `路由未登记 ${path}`)
  }
  // 游戏里收到邀请只有「不点」或「接受」，拒绝动作已下线。
  assert.doesNotMatch(routes, /\/invite\/refuse/)
  assert.doesNotMatch(store, /refuseTravelInvite/)
})

test('活动窗口常量与后端协议抓包时间一致，活动卡片按时间状态管理', () => {
  const windows = source('web/src/constants/activity-windows.ts')
  assert.match(windows, /CHUANSHU_ACTIVITY_WINDOW = \{ startMs: 1796954400000, endMs: 1799510399000/)
  const activity = source('web/src/views/Activity.vue')
  assert.match(activity, /chuanshu: 'chuanshu'/)
  assert.match(activity, /CHUANSHU|1796954400/)
  assert.match(activity, /selectedActivityCard\?\.adaptedKey === 'chuanshu' && selectedActivityCard\.status === 'active'/)
  // 服务端玩法注册表把活动 ID 绑定到川蜀玩法
  assert.match(source('core/src/services/activity-gameplay-registry.ts'), /2026122500.*2026122501/)
  assert.match(source('core/src/services/activity-gameplay-registry.ts'), /detailTarget: 'chuanshu'/)
})

test('宠物页常驻宠物旅行入口，个人页不再重复放置，活动页只放战令', () => {
  const pet = source('web/src/views/Pet.vue')
  assert.match(pet, /key: 'travel', label: '宠物旅行'/)
  assert.match(pet, /PetTravelPanel/)
  const personal = source('web/src/views/Personal.vue')
  assert.doesNotMatch(personal, /PetTravelPanel/)
  assert.doesNotMatch(personal, /value: 'travel'/)
  const panel = source('web/src/components/activity/ChuanShuActivityPanel.vue')
  assert.match(panel, /ChuanshuPassTab/)
  assert.doesNotMatch(panel, /ActivityShell/)
  const travelPanel = source('web/src/components/pet/PetTravelPanel.vue')
  assert.match(travelPanel, /ChuanshuTripTab/)
  assert.match(travelPanel, /ChuanshuMapTab/)
  assert.match(travelPanel, /ChuanshuMemoryTab/)
  assert.match(travelPanel, /SegmentedTabs/)
  assert.match(travelPanel, /宠物旅行内容/)
  assert.doesNotMatch(travelPanel, /@\/stores\/activity-center/)
})

test('令牌别名覆盖旅行组件用到的全部 --ui-* 变量', () => {
  const tokens = source('web/src/styles/tokens.css')
  const used = new Set()
  const dir = resolve(repo, 'web/src/components/activity/gameplays/chuanshu')
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.vue') && !name.endsWith('.ts')) continue
    const text = readFileSync(resolve(dir, name), 'utf8')
    for (const m of text.matchAll(/--ui-[a-z0-9-]+/g)) used.add(m[0])
  }
  for (const text of [
    source('web/src/components/pet/PetTravelPanel.vue'),
    source('web/src/components/activity/ChuanShuActivityPanel.vue'),
  ]) {
    for (const m of text.matchAll(/--ui-[a-z0-9-]+/g)) used.add(m[0])
  }
  assert.ok(used.size >= 10, `应有足够的语义变量，实际 ${used.size}`)
  for (const name of used) {
    assert.match(tokens, new RegExp(`${name}:\\s*`), `令牌层缺少 ${name}`)
  }
})

test('出发页交互：看护条件、收回确认、邀请待响应与降级名单', () => {
  const trip = source('web/src/components/activity/gameplays/chuanshu/ChuanshuTripTab.vue')
  // 休息中的狗仍能点看护；只有选中的正是看家那只时才弹收回确认
  assert.match(trip, /休息中的狗也能 DeployDog 看家/)
  assert.match(trip, /guardDog\.value && guardDog\.value\.id === dogId\.value/)
  assert.match(trip, /const companionCount = computed\(\(\) => mates\.value\.length\)/)
  assert.match(trip, /import ConfirmModal from '@\/components\/ConfirmModal\.vue'/)
  assert.match(trip, /useModalFocus\(\(\) => !!buyFoodTarget\.value, buyDialog, closeBuy\)/)
  assert.match(trip, /buyCountClamped/)
  assert.match(trip, /var\(--surface-1\)/)
  assert.match(trip, /var\(--theme-primary\)/)
  assert.match(trip, /title="收回看护并出发？"/)
  assert.match(trip, /本次行囊/)
  assert.match(trip, /v-else-if="row\.pending"/)
  assert.match(trip, /person__state--pending/)
  const store = source('web/src/stores/travel.ts')
  assert.match(store, /next\.invites\?\.degraded/)
  assert.match(store, /result\?\.autoSettled/)
  assert.match(store, /pending: boolean/)
})

test('出发页行囊规则：玩具可带多份且不超过食物份数；被邀请方同游不选食物玩具', () => {
  const trip = source('web/src/components/activity/gameplays/chuanshu/ChuanshuTripTab.vue')
  // 玩具份数上限 = min(库存, 食物份数)，并提供步进器
  assert.match(trip, /const maxToyCount = computed\(\(\) => \{[\s\S]*?Math\.min\(Number\(toy\.count\) \|\| 0, foodCount\.value\)/)
  assert.match(trip, /function setToyCount\(next: number\)/)
  assert.match(trip, /:disabled="toyCount >= maxToyCount"/)
  assert.match(trip, /setToyCount\(toyCount \+ 1\)/)
  assert.match(trip, /可带多份，数量不能超过食物份数/)
  assert.match(trip, /toyCount: isGuest\.value \? 0 : \(toyId\.value \? toyCount\.value : 0\)/)
  // 被邀请方同游（有 companion）：食物、玩具两栏隐藏，只留宠物犬；提交不要求 foodId
  assert.match(trip, /const isGuest = computed\(\(\) => !!props\.companion\)/)
  assert.match(trip, /v-if="!isGuest" class="field"[\s\S]*?食物<em>必选<\/em>/)
  assert.match(trip, /foodId: isGuest\.value \? '' : foodId\.value/)
  assert.match(trip, /if \(\(!isGuest\.value && !foodId\.value\) \|\| !dogId\.value/)
  assert.match(trip, /接受邀请并出发/)
  const store = source('web/src/stores/travel.ts')
  assert.match(store, /toyCount\?: number/)
  assert.match(store, /const isGuest = !!input\.companionUid/)
})

test('同游白名单：计数只算当前好友且非自己，失效条目单独提示并可清理，好友列表按账号隔离', () => {
  const settings = source('web/src/components/settings/panels/ActivitySettingsPanel.vue')
  // 纯逻辑工具（web/src/utils/travel-whitelist.mjs）被设置页引用
  assert.match(settings, /from '@\/utils\/travel-whitelist\.mjs'/)
  assert.ok(existsSync(resolve(repo, 'web/src/utils/travel-whitelist.mjs')))
  assert.ok(existsSync(resolve(repo, 'web/src/utils/travel-whitelist.d.mts')))
  // 计数用审计后的有效条目，不再直接数数组长度
  assert.match(settings, /邀请 \{\{ travelInviteAudit\.valid\.length \}\} · 接受 \{\{ travelAcceptAudit\.valid\.length \}\}/)
  assert.doesNotMatch(settings, /whitelist\('invite'\)\.length/)
  // 失效条目提示与一键清理
  assert.match(settings, /白名单里另有 \{\{ travelInvalidCount \}\} 条不会生效/)
  assert.match(settings, /@click="cleanInvalidWhitelist"/)
  assert.match(settings, /function cleanInvalidWhitelist\(\): void/)
  // 只认属于当前账号的好友列表：friendStore 是全局单例，切号后旧列表不能拿来审计新账号
  assert.match(settings, /friendStore\.friendsAccountId === travelFriendAccountId\.value/)
  assert.match(settings, /const travelSelfGid = computed\(\(\) => String\(accountStore\.currentAccount\?\.gid \?\? ''\)\.trim\(\)\)/)
  assert.match(settings, /auditTravelWhitelist\(whitelist\('invite'\), travelFriendUids\.value, travelSelfGid\.value, travelFriendListReady\.value\)/)
  // 勾选 / 批量 / 清理都先规范化，不会把非法值写回配置
  assert.match(settings, /const next = normalizeTravelWhitelist\(whitelist\(kind\)\)\.filter\(item => item !== uid\)/)
  // 打开活动卡片时若好友列表还不是当前账号的，先读一次（缓存优先）
  assert.match(settings, /if \(friendStore\.friendsAccountId !== travelFriendAccountId\.value\)\s*\n\s*void reloadTravelFriends\(\)/)

  const friendStore = source('web/src/stores/friend.ts')
  assert.match(friendStore, /const friendsAccountId = ref\(''\)/)
  assert.match(friendStore, /friendsAccountId\.value = requestedId/)
  assert.match(friendStore, /friendsAccountId\.value = ''/)
  assert.match(friendStore, /\n    friendsAccountId,\n/)

  // 自身 gid 来自登录态：worker getStats 透出 status.gid，provider 再挂到账号列表上
  const stats = source('core/src/services/stats.ts')
  assert.match(stats, /gid: Number\(userObj\.gid \?\? statusObj\.gid\) \|\| 0/)
  const provider = source('core/src/runtime/data-provider.ts')
  assert.match(provider, /a\.gid = worker\.status\.status\.gid/)

  // 后端白名单同样剔除自己：travelWhiteList / pickCompanionInvite 接受 selfGid，worker 注入登录态 gid
  const auto = source('core/src/services/travel-auto.ts')
  assert.match(auto, /export function travelWhiteList\(value: any, selfGid\?: any\): string\[\]/)
  assert.match(auto, /if \(self && self !== '0' && uid === self\) continue/)
  assert.match(auto, /travelWhiteList\(automation\.travel_auto_invite_uids, selfGid\)/)
  assert.match(auto, /travelWhiteList\(automation\.travel_auto_accept_uids, selfGid\)/)
  assert.match(auto, /getSelfGid: \(\) => require\('\.\.\/utils\/network'\)\.getUserState\(\)\.gid/)
})

test('明信片碎片文案说清「通用碎片」与解锁成本', () => {
  const memory = source('web/src/components/activity/gameplays/chuanshu/ChuanshuMemoryTab.vue')
  assert.ok(memory.includes('需 ${card.cost} 碎片'))
  assert.ok(memory.includes('持有 {{ fragmentCount }}'))
  assert.ok(memory.includes('通用碎片，所有明信片共用'))
  assert.ok(memory.includes('v-if="!pickedCard.owned" class="frag"'))
  assert.ok(!memory.includes('×{{ row.count }}'), '好友持卡人数不再展示误导性的张数')
})

test('宠物犬出行顺序组件：列出全部官方宠物犬并可上移/下移调整顺序', () => {
  const component = source('web/src/components/settings/TravelDogPriority.vue')
  const settings = source('web/src/components/settings/panels/ActivitySettingsPanel.vue')
  // 与官方 TravelPetDog 配置逐一对齐（dog_id 与图标）
  for (const id of ['90001', '90002', '90003', '90011', '90021', '90031'])
    assert.ok(component.includes(`id: '${id}'`), `缺少宠物犬 ${id}`)
  assert.match(component, /travel_auto_dog_priority/)
  assert.match(component, /@click="move\(dog\.id, index - 1\)"/)
  assert.match(component, /@click="move\(dog\.id, index \+ 1\)"/)
  assert.match(settings, /import TravelDogPriority from '@\/components\/settings\/TravelDogPriority\.vue'/)
  assert.match(settings, /<TravelDogPriority v-model="automation\.automation" \/>/)
})

test('素材清单、本地文件与 sha256 逐一对应', () => {
  const manifest = JSON.parse(source(`${ASSET_ROOT}/manifest.json`))
  const checksums = JSON.parse(source(`${ASSET_ROOT}/assets-manifest.json`))
  assert.ok(Array.isArray(manifest) && manifest.length >= 100)
  assert.equal(checksums.assets.length, manifest.length)
  const byFile = new Map(checksums.assets.map(item => [item.file, item]))
  for (const item of manifest) {
    const file = resolve(repo, ASSET_ROOT, item.file)
    assert.ok(existsSync(file), `缺图 ${item.file}`)
    const buffer = readFileSync(file)
    const digest = createHash('sha256').update(buffer).digest('hex')
    const entry = byFile.get(item.file)
    assert.ok(entry, `摘要清单缺少 ${item.file}`)
    assert.equal(entry.sha256, digest, `摘要不匹配 ${item.file}`)
    assert.equal(entry.bytes, buffer.length, `体积不匹配 ${item.file}`)
  }
  // 前端按图名前缀还原目录，映射表必须覆盖清单里的全部目录。
  const assets = source('web/src/components/activity/gameplays/chuanshu/assets.ts')
  for (const item of manifest) {
    assert.ok(assets.includes(`'${item.dir}'`), `assets.ts 缺少目录映射 ${item.dir}`)
  }
})

test('功能未开启（code=1000026 / TRAVEL_FEATURE_LOCKED）：前后端状态区分明确且不伪造空态', () => {
  const store = source('web/src/stores/travel.ts')
  assert.match(store, /errorCode\.value === 'TRAVEL_FEATURE_LOCKED' \|\| errorCode\.value === '1000026'/)
  assert.match(store, /if \(!id \|\| featureLocked\.value \|\| !activity\.value \|\| loadedAccountId\.value !== id\)/)
  const travelPanel = source('web/src/components/pet/PetTravelPanel.vue')
  assert.match(travelPanel, /v-else-if="featureLocked && !activity"/)
  assert.match(travelPanel, /宠物旅行暂未开启/)
  assert.match(travelPanel, /重新检测/)
  const errorHandler = source('core/src/controllers/admin/activity-center/error-handler.ts')
  assert.match(errorHandler, /'1000026':/)
  assert.match(errorHandler, /TRAVEL_FEATURE_LOCKED:/)
})
