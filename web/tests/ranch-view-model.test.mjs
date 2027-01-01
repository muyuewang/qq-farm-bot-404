import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import {
  activityStatus,
  affordability,
  batchTargets,
  buildRanchBody,
  buildRanchDirectBody,
  buildRanchExecuteBody,
  describeOperateResult,
  describeQuote,
  discountLabel,
  friendGrassLimit,
  friendGrassRoom,
  grassRoom,
  hazardSummaryText,
  isRanchDirectAction,
  isRanchFeedStage,
  isRanchUnlocked,
  mapRanchState,
  RANCH_ACTION_FIELDS,
  RANCH_ACTION_REQUIRED,
  RANCH_ACTIONS,
  RANCH_AUTOMATION_DEFAULTS,
  RANCH_FEED_STAGE_HINTS,
  RANCH_FEED_STAGE_LABELS,
  RANCH_FEED_STAGE_OPTIONS,
  RANCH_FEED_STAGES,
  RANCH_FIELD_LABELS,
  RANCH_VIEWS,
  ranchHazardLabel,
  taskRatio,
} from '../src/utils/ranch.ts'

const here = dirname(fileURLToPath(import.meta.url))

// 固定夹具：仿 core/src/services/ranch/state.ts 的 DTO 结构。
// int64（ranch_inst_id、instance_id、数量、桶秒数）是十进制字符串，
// int32（animal_inst_id、slot、stage、level）是数字，serverTime/nextAtMs 是毫秒。
// 不连真实服务端。

const SERVER_TIME = 1_780_000_000_000

const hen = {
  id: 5001,
  animalId: 5001,
  ranchId: '1:101',
  name: '金鸡',
  stage: 2,
  stageName: '成长期',
  nextAtMs: SERVER_TIME + 90_000,
  canProduce: false,
  canHarvest: true,
  canFeed: true,
  canRelease: true,
  limitedCanUsed: false,
  grassBlocked: false,
  produceCount: '3',
  maxProduceCount: 5,
}

const cow = {
  id: 5002,
  animalId: 5002,
  ranchId: '1:101',
  name: '松果牛',
  stage: 1,
  stageName: '幼崽期',
  nextAtMs: SERVER_TIME + 3_600_000,
  canProduce: true,
  canHarvest: false,
  canFeed: true,
  canRelease: false,
  limitedCanUsed: true,
  grassBlocked: true,
  produceCount: '0',
  maxProduceCount: 4,
}

function baseState(overrides = {}) {
  return {
    unlocked: true,
    sceneId: 2,
    serverTime: SERVER_TIME,
    level: 12,
    currentExp: '3500',
    neededExp: '7000',
    reason: '',
    currencies: [
      { id: 1007, count: '12000000000000000000', name: '金券', image: '', locked: '300' },
      { id: 1002, count: '50', name: '点券', image: '' },
    ],
    buckets: [
      { id: 7003, seconds: '3600' },
      { id: 7004, seconds: '0' },
    ],
    grass: '40',
    facilities: [
      {
        id: '1:101',
        facilityId: 101,
        name: '鸡窝',
        moduleType: 1,
        level: 3,
        active: true,
        state: 1,
        upgradeState: 0,
        upgradeEndTime: 0,
        capacity: 4,
        ranch: {
          count: 2,
          capacity: 4,
          animals: [hen, cow],
          shelves: [
            { slot: 0, remaining: '12', canCollect: true, canSteal: true, products: [{ id: 7101, count: '12', name: '金鸡蛋' }] },
            { slot: 1, remaining: '0', canCollect: false },
          ],
          hazards: [{ id: '9001', type: 1 }],
        },
        next: { level: 4, capacity: 5, durationSec: 600, requiredLevel: 15, costs: [{ id: 1007, count: '45000' }], available: true },
      },
      {
        id: '1:201',
        facilityId: 201,
        name: '牧草机',
        moduleType: 3,
        level: 2,
        active: true,
        state: 1,
        capacity: 100,
        feed: { count: '40', consumeRate: 1, remainingSec: '900', status: 1 },
      },
      {
        id: '1:202',
        facilityId: 202,
        name: '升级中的棚',
        moduleType: 2,
        level: 1,
        active: true,
        state: 1,
        capacity: 2,
        upgradeState: 2,
        upgradeEndTime: Math.floor(SERVER_TIME / 1000) + 120,
      },
    ],
    pendingOperations: [
      { id: 'op-1', target: 'ranch:buy:88001', label: '购买幼崽', message: '结果待核对', createdAt: SERVER_TIME, costs: [{ resourceKey: 'item:1007', amount: '45000', name: '牧场金币' }] },
    ],
    ...overrides,
  }
}

/** 栏舍异常物用具体名称展示，不再笼统叫“危险物”。 */
test('栏舍异常物按蚊子/便便汇总，未知类型有明确兜底文案且页面不出现“危险物”', () => {
  assert.equal(ranchHazardLabel(1), '蚊子')
  assert.equal(ranchHazardLabel(2), '便便')
  assert.equal(ranchHazardLabel(99), '待清理物')
  assert.equal(hazardSummaryText([{ type: 1 }, { type: 1 }, { type: 2 }]), '蚊子 2 · 便便 1')
  assert.equal(hazardSummaryText([{ type: 2 }]), '便便 1')
  assert.equal(hazardSummaryText([]), '')

  const state = mapRanchState(baseState())
  const coop = state.facilities.find(facility => facility.id === '1:101')
  assert.equal(coop.summary.hazardText, '蚊子 1')
  assert.equal(coop.ranch.hazards[0].label, '蚊子')

  const files = [
    'web/src/components/ranch/RanchAnimalsPanel.vue',
    'web/src/components/ranch/RanchFriendsPanel.vue',
    'web/src/utils/ranch.ts',
  ]
  for (const file of files) {
    const source = readFileSync(resolve(here, `../../${file}`), 'utf8')
    assert.doesNotMatch(source, /危险物/, `${file} 仍出现“危险物”笼统文案`)
  }
  assert.match(readFileSync(resolve(here, '../../web/src/components/ranch/RanchAnimalsPanel.vue'), 'utf8'), /cleanBreakdown/)
})

test('RANCH_VIEWS、动作表与必填分支表一一对应，页面无法拼出后端不认识的动作', () => {
  assert.equal(RANCH_VIEWS.length, 14)
  const actions = [...RANCH_ACTIONS, 'acknowledge']
  assert.deepEqual([...actions].sort(), Object.keys(RANCH_ACTION_FIELDS).sort())
  assert.deepEqual([...actions].sort(), Object.keys(RANCH_ACTION_REQUIRED).sort())
  for (const action of actions) {
    for (const branch of RANCH_ACTION_REQUIRED[action]) {
      for (const key of branch)
        assert.ok(RANCH_ACTION_FIELDS[action].includes(key), `${action} 的必填字段 ${key} 必须在白名单里`)
    }
    // 缺字段名时错误提示会退化成英文键名，这里保证每个入参都有可读名称。
    for (const field of RANCH_ACTION_FIELDS[action])
      assert.ok(RANCH_FIELD_LABELS[field], `${action} 的字段 ${field} 缺少可读名称`)
  }
})

test('基础快照：int64 原样分组，桶与牧草进入资源条，未下发的段落保持 null', () => {
  const state = mapRanchState(baseState())
  assert.equal(state.unlocked, true)
  assert.equal(state.level, 12)
  assert.equal(state.progressPercent, 50)
  assert.deepEqual(state.resources.map(item => item.key), ['currency:1007', 'currency:1002', 'bucket:7003', 'bucket:7004', 'grass'])
  assert.equal(state.resources[0].value, '12,000,000,000,000,000,000')
  assert.equal(state.resources[0].locked, '300')
  assert.equal(state.resources[1].locked, null)
  assert.equal(state.resources[2].label, '普通罐头桶')
  assert.equal(state.resources[2].value, '1 小时')
  assert.equal(state.resources[3].label, '有机罐头桶')
  assert.equal(state.resources[3].seconds, '0')
  assert.equal(state.resources[4].value, '40')
  // 只请求 animals 时后端不会带其他段落，页面必须显示「未下发」而不是空列表。
  assert.equal(state.bag, null)
  assert.equal(state.shop, null)
  assert.equal(state.market, null)
  assert.equal(state.canShop, null)
  assert.equal(state.tasks, null)
  assert.equal(state.book, null)
  assert.equal(state.activities, null)
  assert.equal(state.friends, null)
  assert.equal(state.friendRanch, null)
  assert.equal(state.dailyShare, null)
  assert.deepEqual(state.pending[0].costs, [{ resourceKey: 'item:1007', amount: '45000', name: '牧场金币' }])
  assert.equal(state.pending[0].target, 'ranch:buy:88001')
})

test('待核对消耗名以后端下发为准，后端没给名字时留空交给页面兜底', () => {
  const state = mapRanchState(baseState({
    pendingOperations: [
      { id: 'op-2', target: 'ranch:clean', label: '清理牧场', message: '结果待核对', costs: [{ resourceKey: 'item:1002', amount: '10' }] },
    ],
  }))
  // 缺 name 不能写成猜测出来的物品名，页面会退回本页资源条或原始 resourceKey。
  assert.deepEqual(state.pending[0].costs, [{ resourceKey: 'item:1002', amount: '10', name: '' }])
})

test('显式空数组与未下发不同：后端确认「没有」时才渲染空态', () => {
  const state = mapRanchState(baseState({ bag: [], tasks: [] }))
  assert.deepEqual(state.bag, [])
  assert.deepEqual(state.tasks, [])
})

test('牧场背包闪耀动物保留色系、档位与成色值，并展示在物品卡片上', () => {
  const state = mapRanchState(baseState({
    bag: [
      {
        id: 69002, uid: '1234567', count: '1', name: '闪耀鸭', image: '', locked: true, lockable: true,
        tabId: 8, type: 106, sellPrices: [], canSell: false, canUse: false, can: null, animalId: null,
        giantCub: false, husbandryType: null, product: null,
        shine: { colorId: 4, colorName: '白晶', tier: 4, tierName: '璀璨', score: 8775 },
      },
      {
        id: 69003, uid: '7654321', count: '1', name: '普通产物', image: '', locked: false, lockable: false,
        tabId: 8, type: 106, sellPrices: [], canSell: false, canUse: false, can: null, animalId: null,
        giantCub: false, husbandryType: null, product: null, shine: null,
      },
    ],
  }))
  assert.deepEqual(state.bag[0].shine, { colorId: 4, colorName: '白晶', tier: 4, tierName: '璀璨', score: 8775 })
  assert.equal(state.bag[1].shine, null)

  const panel = readFileSync(resolve(here, '../../web/src/components/ranch/RanchBagPanel.vue'), 'utf8')
  assert.match(panel, /v-if="item\.shine"/, '背包卡片应仅对有闪耀信息的物品展示色系行')
  assert.match(panel, /shineColorClass\(Number\(item\.shine\.colorId\)\)/, '色系圆点应按 colorId 着色')
  assert.match(panel, /item\.shine\.colorName \}\}·\{\{ item\.shine\.tierName/, '卡片应显示白晶·璀璨格式')
  assert.match(panel, /成色值 \{\{ item\.shine\.score \}\}/, '卡片应显示成色值')
})

test('neededExp 缺失或为 0 时不伪造进度百分比', () => {
  assert.equal(mapRanchState(baseState({ neededExp: null })).progressPercent, 0)
  assert.equal(mapRanchState(baseState({ neededExp: '0' })).progressPercent, 0)
  assert.equal(mapRanchState(baseState({ neededExp: '7000' })).neededExp, '7000')
})

test('动物动作只看后端布尔位：已用过普通罐头的动物走有机桶，桶为空时加速不可用', () => {
  const state = mapRanchState(baseState())
  const [henView, cowView] = state.facilities[0].ranch.animals
  assert.equal(henView.actions.find(item => item.action === 'feed').label, '普通罐头加速')
  assert.equal(henView.actions.find(item => item.action === 'feed').enabled, true)
  assert.equal(henView.actions.find(item => item.action === 'produce').reason, '当前阶段还不能生产')
  assert.equal(henView.actions.find(item => item.action === 'harvest').enabled, true)
  assert.equal(henView.actions.find(item => item.action === 'release').danger, true)
  assert.equal(henView.countdown, 90)

  assert.equal(cowView.bucketType, 1)
  const cowFeed = cowView.actions.find(item => item.action === 'feed')
  assert.equal(cowFeed.label, '有机罐头加速')
  assert.equal(cowFeed.enabled, false)
  assert.match(cowFeed.reason, /有机罐头桶为空/)
  assert.equal(cowView.actions.find(item => item.action === 'produce').reason, '缺少牧草，动物已停止产出')
  assert.equal(cowView.actions.find(item => item.action === 'release').enabled, false)
})

/** 只替换第一座栏舍里的动物列表，其余设施保持原样。 */
function withAnimals(animals) {
  const base = baseState()
  return baseState({
    facilities: [
      { ...base.facilities[0], ranch: { ...base.facilities[0].ranch, animals } },
      ...base.facilities.slice(1),
    ],
  })
}

test('空 mutation 对象不会渲染为巨大变异，只有 type > 0 才保留', () => {
  const view = mutation => mapRanchState(withAnimals([{ ...hen, mutation }])).facilities[0].ranch.animals[0]
  // protobuf 空子消息会解码成 {}，不能只判断对象是否存在。
  assert.equal(view({}).mutation, null)
  assert.equal(view({ type: 0, source: 0 }).mutation, null)
  assert.deepEqual(view({ type: 1, source: 2, weightX10: 1234 }).mutation, { type: 1, source: 2, weightX10: 1234 })
})

test('生产到货时间单独透传：deliveringUntilMs 与 nextAtMs 不是同一个时点', () => {
  // 未下发 delivering_until_ms 时为 null，页面就不会安排到货刷新。
  assert.equal(mapRanchState(baseState()).facilities[0].ranch.animals[0].deliveringUntilMs, null)
  // 0 与负数都不是有效时间点，按未下发处理。
  assert.equal(mapRanchState(withAnimals([{ ...hen, deliveringUntilMs: 0 }])).facilities[0].ranch.animals[0].deliveringUntilMs, null)
  assert.equal(mapRanchState(withAnimals([{ ...hen, deliveringUntilMs: -1 }])).facilities[0].ranch.animals[0].deliveringUntilMs, null)

  const deliveringAt = SERVER_TIME + 600_000
  const animal = mapRanchState(withAnimals([{ ...hen, deliveringUntilMs: deliveringAt }])).facilities[0].ranch.animals[0]
  assert.equal(animal.deliveringUntilMs, deliveringAt)
  // 两个时点各自独立：催产确认后 nextAtMs 可能已经推进，到货仍要等到 deliveringUntilMs。
  assert.equal(animal.nextAtMs, hen.nextAtMs)
})

test('设施视图区分栏舍、牧草机与升级中设施', () => {
  const [coop, grassMachine, upgrading] = mapRanchState(baseState()).facilities
  assert.equal(coop.isRanch, true)
  assert.equal(coop.isGrassMachine, false)
  assert.equal(coop.summary.animalText, '2 / 4')
  assert.equal(coop.summary.hazardCount, 1)
  assert.equal(coop.summary.shelfText, '1 个货架有产物')
  assert.equal(coop.next.available, true)
  assert.equal(coop.upgradeCountdown, null)
  assert.equal(grassMachine.isGrassMachine, true)
  assert.equal(grassMachine.feed.count, '40')
  assert.equal(grassRoom(grassMachine), 60n)
  assert.equal(grassRoom({ ...grassMachine, capacity: 100, feed: { ...grassMachine.feed, count: '100' } }), 0n)
  assert.equal(upgrading.upgradeState, 2)
  assert.equal(upgrading.ranch, null)
  assert.ok(upgrading.upgradeCountdown > 0)
})

test('一级棚可激活只看后端下发的 canActivate，页面不自行按等级或 state 推断', () => {
  // 后端 canActivateShed = level >= 21 && module_type === 7 && facility_id === 6002001 && state === 3，
  // 前端只透传这个布尔位，等级不足或 state 不是 3 时后端不会给 true。
  const pending = {
    id: '1:900',
    facilityId: 6002001,
    name: '一级棚',
    moduleType: 7,
    level: 1,
    active: false,
    state: 3,
    canActivate: true,
    capacity: 4,
  }
  const state = mapRanchState(baseState({ facilities: [pending] }))
  assert.equal(state.facilities[0].canActivate, true)
  assert.equal(state.facilities[0].active, false)
  // 未下发 canActivate 时一律按不可激活处理，避免老快照凭空长出解锁按钮。
  const legacy = mapRanchState(baseState({ facilities: [{ ...pending, canActivate: undefined }] }))
  assert.equal(legacy.facilities[0].canActivate, false)
  // 非布尔值同样不算已下发，挡住后端序列化成字符串的情况。
  const stringy = mapRanchState(baseState({ facilities: [{ ...pending, canActivate: 'true' }] }))
  assert.equal(stringy.facilities[0].canActivate, false)
  // 普通栏舍（module_type 1）不会是待激活棚。
  const coop = mapRanchState(baseState()).facilities[0]
  assert.equal(coop.canActivate, false)
})

test('一键操作只统计后端允许的目标，危险物按数量汇总', () => {
  const state = mapRanchState(baseState())
  assert.deepEqual(batchTargets(state, 'harvest'), { animals: 1, shelves: 1, hazards: 0, total: 2 })
  assert.deepEqual(batchTargets(state, 'produce'), { animals: 1, shelves: 0, hazards: 0, total: 1 })
  assert.deepEqual(batchTargets(state, 'clean'), { animals: 0, shelves: 0, hazards: 1, total: 1 })
  assert.deepEqual(batchTargets(null, 'harvest'), { animals: 0, shelves: 0, hazards: 0, total: 0 })
})

test('请求体只带白名单字段，必填分支不满足时不发起请求', () => {
  assert.deepEqual(
    buildRanchBody('buy', { goodsId: 7101, count: 2, shopId: 5, autoPlace: true, uid: 'should-drop' }),
    { ok: true, body: { goodsId: 7101, count: 2, shopId: 5, autoPlace: true } },
  )
  const missingShop = buildRanchBody('buy', { goodsId: 7101, count: 2 })
  assert.equal(missingShop.ok, false)
  assert.match(missingShop.error, /商店/)

  // feed 的两个分支：全部或指定目标。
  assert.deepEqual(buildRanchBody('feed', { all: true }), { ok: true, body: { all: true } })
  assert.equal(buildRanchBody('feed', { ranchId: '1:101', animalId: 5001, bucketType: 2 }).ok, true)
  assert.equal(buildRanchBody('feed', { animalId: 5001 }).ok, false)
  assert.equal(buildRanchBody('clean', {}).ok, true)

  // 空串与 null 不算已填，避免拿 undefined 去撞后端。
  assert.equal(buildRanchBody('steal', { hostGid: '' }).ok, false)
  assert.equal(buildRanchBody('stroke', { hostGid: '88', ranchId: null, animalId: 3 }).ok, false)

  // 放生必须逐只，后端没有 all 分支。
  const releaseAll = buildRanchBody('release', { all: true, ranchId: '1:101', animalId: 5001 })
  assert.equal(releaseAll.ok, false)
  assert.match(releaseAll.error, /一键放生/)
  assert.equal(buildRanchBody('unknownAction', {}).ok, false)
})

test('普通罐头阶段与喂养后催产随喂养请求下发，不再被白名单丢掉', () => {
  // 这两个字段曾是新增协议里的字段，白名单没跟上就会被静默过滤，用户选了也不生效。
  assert.deepEqual(
    buildRanchBody('feed', { all: true, bucketType: 2, normalStage: 'longest', produceAfterFeed: true }),
    { ok: true, body: { all: true, bucketType: 2, normalStage: 'longest', produceAfterFeed: true } },
  )
  // 有机罐头不筛阶段，只带桶类型也能正常通过。
  assert.deepEqual(
    buildRanchBody('feed', { all: true, bucketType: 1 }),
    { ok: true, body: { all: true, bucketType: 1 } },
  )
  // 直投路径同样保留这两个字段，且仍然不带 expected。
  assert.deepEqual(
    buildRanchDirectBody('feed', { all: true, bucketType: 2, normalStage: 'any', produceAfterFeed: true }),
    { ok: true, body: { all: true, bucketType: 2, normalStage: 'any', produceAfterFeed: true, direct: true } },
  )
  // 其它动作不认这两个字段，即便传了也不会被带出去。
  assert.deepEqual(buildRanchBody('produce', { all: true, normalStage: 'longest' }), { ok: true, body: { all: true } })
  // 每个入参都要有可读名称，否则错误提示会退化成英文键名。
  assert.ok(RANCH_FIELD_LABELS.normalStage)
  assert.ok(RANCH_FIELD_LABELS.produceAfterFeed)
})

test('一级棚解锁走报价确认而不是直投，缺少设施时直接拒绝', () => {
  // 解锁免费但会改动账号状态，不能借 direct 绕开确认。
  assert.equal(isRanchDirectAction('activateShed'), false)
  assert.equal(buildRanchDirectBody('activateShed', { facilityId: '1:900' }).ok, false)
  assert.deepEqual(buildRanchBody('activateShed', { facilityId: '1:900' }), { ok: true, body: { facilityId: '1:900' } })
  const missing = buildRanchBody('activateShed', {})
  assert.equal(missing.ok, false)
  assert.match(missing.error, /设施/)
})

test('两阶段协议：execute 必须回传报价签名，skipped 报价不发起写请求', () => {
  assert.equal(buildRanchExecuteBody('harvest', { all: true }).ok, false)
  assert.match(buildRanchExecuteBody('harvest', { all: true }).error, /报价/)

  const skipped = buildRanchExecuteBody('harvest', { all: true }, { skipped: true, message: '当前没有可收获的产物' })
  assert.equal(skipped.ok, false)
  assert.equal(skipped.skipped, true)
  assert.equal(skipped.error, '当前没有可收获的产物')

  assert.equal(buildRanchExecuteBody('harvest', { all: true }, { skipped: false, expected: {} }).ok, false)

  const body = buildRanchExecuteBody('sell', { uid: '9527', count: 3 }, { skipped: false, expected: { signature: 'sig-1' } })
  assert.deepEqual(body, { ok: true, body: { uid: '9527', count: 3, expected: { signature: 'sig-1' } } })
  // 入参与报价不一致时（缺必填），仍然拒绝，不会带着签名硬打。
  assert.equal(buildRanchExecuteBody('sell', { uid: '9527' }, { expected: { signature: 'sig-1' } }).ok, false)
})

test('直投协议：喂养 / 催产 / 收获 / 清理 / 帮好友生产免报价，其余动作仍强制走报价', () => {
  // 免报价动作：带上 direct 标记，且不带 expected。
  for (const action of ['feed', 'produce', 'harvest', 'clean', 'produceFriend']) {
    assert.equal(isRanchDirectAction(action), true, `${action} 应走直投`)
  }
  assert.deepEqual(buildRanchDirectBody('harvest', { all: true }), { ok: true, body: { all: true, direct: true } })
  assert.deepEqual(buildRanchDirectBody('clean', {}), { ok: true, body: { direct: true } })
  assert.deepEqual(buildRanchDirectBody('feed', { all: true, bucketType: 2 }), { ok: true, body: { all: true, bucketType: 2, direct: true } })

  // 直投同样受白名单与必填约束，未知字段不会漏发。
  assert.equal(buildRanchDirectBody('produce', { ranchId: '1:101', animalId: 5001 }).ok, true)
  // 帮好友生产只带 hostGid，不能夹带自家动作才有的 ranchId/animalId。
  assert.deepEqual(buildRanchDirectBody('produceFriend', { hostGid: '88001', animalId: 5001 }), {
    ok: true, body: { hostGid: '88001', direct: true },
  })
  assert.equal(buildRanchDirectBody('produceFriend', {}).ok, false, '缺 hostGid 不能直发')
  assert.equal(buildRanchDirectBody('feed', { animalId: 5001 }).ok, false)

  // 交易类动作不能借 direct 绕开成本确认。
  for (const action of ['sell', 'buy', 'release', 'upgrade', 'useCan']) {
    assert.equal(isRanchDirectAction(action), false, `${action} 不应走直投`)
    assert.equal(buildRanchDirectBody(action, { uid: '9527', count: 1, all: true }).ok, false)
  }
})

test('写操作结果：未知状态不当成成功', () => {
  assert.deepEqual(
    describeOperateResult({ status: 'confirmed', notice: '收获完成', refreshRequired: true }),
    { status: 'confirmed', message: '收获完成', refreshRequired: true },
  )
  const skipped = describeOperateResult({ status: 'skipped' })
  assert.equal(skipped.status, 'skipped')
  assert.match(skipped.message, /已跳过/)
  assert.deepEqual(describeOperateResult({ status: 'weird' }), { status: 'unknown', message: '牧场返回了未知状态：weird', refreshRequired: true })
  const unknown = describeOperateResult({})
  assert.equal(unknown.status, 'unknown')
  assert.match(unknown.message, /勿重复提交/)
})

test('报价文案：skipped 用后端说明，正常报价汇总数量、消耗与预计获得', () => {
  assert.deepEqual(describeQuote(null), { summary: '', detail: [], skipped: true, count: 0 })
  assert.equal(describeQuote({ skipped: true, message: '背包没有可出售产物' }).summary, '背包没有可出售产物')
  const quote = describeQuote({ count: 2, costItems: [{ id: 1007, count: '45000', name: '金券' }], rewards: [{ id: 7101, count: '12', name: '金鸡蛋' }] })
  assert.equal(quote.skipped, false)
  assert.equal(quote.count, 2)
  assert.equal(quote.summary, '数量：2　·　消耗：金券 ×45,000　·　预计获得：金鸡蛋 ×12')
  assert.deepEqual(quote.detail.map(item => item.id), ['1007', '7101'])
})

test('余额未确认时不把「买不起」当成结论', () => {
  assert.equal(affordability('120', '100'), true)
  assert.equal(affordability('99', '100'), false)
  assert.equal(affordability(null, '100'), null)
  assert.equal(affordability('', '100'), null)
})

test('活动三态只用服务端毫秒时钟，起止时间都没下发时不猜', () => {
  const active = { startTime: SERVER_TIME - 1000, endTime: SERVER_TIME + 1000 }
  assert.equal(activityStatus(active, SERVER_TIME).state, 'active')
  assert.equal(activityStatus({ startTime: SERVER_TIME + 1000, endTime: SERVER_TIME + 9000 }, SERVER_TIME).state, 'upcoming')
  assert.equal(activityStatus({ startTime: SERVER_TIME - 9000, endTime: SERVER_TIME - 1000 }, SERVER_TIME).state, 'ended')
  assert.deepEqual(activityStatus({}, SERVER_TIME), { label: '时间未下发', state: 'unknown' })
  // 只下发开始时间且已过：没有结束时间证据时仍按进行中展示，但不显示结束时刻由页面负责。
  assert.equal(activityStatus({ startTime: SERVER_TIME - 1000, endTime: 0 }, SERVER_TIME).state, 'active')
  assert.equal(activityStatus(active, 0).state, 'unknown')
  assert.equal(activityStatus(active, null).state, 'unknown')
})

test('任务进度不伪造分母', () => {
  assert.deepEqual(taskRatio({ progress: '3', total: '0' }), { percent: 0, known: false, progress: '3', total: '0' })
  assert.deepEqual(taskRatio({ progress: '3', total: '10' }), { percent: 30, known: true, progress: '3', total: '10' })
  assert.equal(taskRatio({ progress: '20', total: '10' }).percent, 100)
})

test('好友名单的可帮生产与次数只取后端显式字段，缺字段时按 false/0 处理', () => {
  const state = mapRanchState(baseState({
    friends: [
      { gid: '88001', name: '小明', canSteal: true, canHelp: false, canMidwife: true, stealLotCount: 2, midwifeCount: 3, helpCount: 0 },
      { gid: '88002', name: '小红' },
    ],
  }))
  assert.deepEqual(state.friends.map(friend => [friend.canMidwife, friend.midwifeCount]), [[true, 3], [false, 0]])
  assert.equal(state.friends[0].canSteal, true)
  assert.equal(state.friends[1].helpCount, 0, '没下发的次数不能猜成可互动')
})

test('好友名单的牧场等级来自后端字段，缺省为 0 且不参与「可互动」判断', () => {
  const state = mapRanchState(baseState({
    friends: [
      { gid: '88001', name: '小明', bigFarmLevel: 69, canSteal: true },
      { gid: '88002', name: '小红', bigFarmLevel: '48' },
      { gid: '88003', name: '小刚' },
      { gid: '88004', name: '坏数据', bigFarmLevel: 'abc' },
    ],
  }))
  assert.deepEqual(state.friends.map(friend => friend.bigFarmLevel), [69, 48, 0, 0])
  assert.equal(state.friends[0].canSteal, true)
  // 等级只是排序展示信息：不具备偷取条件的好友不能因为等级高就被标成可互动。
  const source = readFileSync(resolve(here, '../../web/src/components/ranch/RanchFriendsPanel.vue'), 'utf8')
  assert.match(source, /friend\.bigFarmLevel > 0/)
  assert.match(source, /牧场 Lv\.\{\{ friend\.bigFarmLevel \}\}/)
})

test('好友栏舍的动物没有自家动作位', () => {
  const state = mapRanchState(baseState({
    friendRanch: {
      gid: '88001',
      name: '小明',
      level: 20,
      canSteal: true,
      stealableShelves: 2,
      cleanableHazards: 1,
      strokeRemaining: 3,
      mosquitoRemaining: 0,
      ranches: [{ id: '1:101', name: '鸡窝', mosquitoes: 1, mosquitoLimit: 3, mosquitoRoom: 2, animals: [hen], shelves: [{ slot: 0, remaining: '5', canSteal: true }] }],
    },
  }))
  assert.equal(state.friendRanch.gid, '88001')
  assert.equal(state.friendRanch.strokeRemaining, 3)
  assert.equal(state.friendRanch.mosquitoRemaining, 0)
  const animals = state.friendRanch.ranches[0].animals
  assert.equal(animals[0].isFriend, true)
  assert.deepEqual(animals[0].actions, [])
  assert.equal(state.friendRanch.ranches[0].shelves[0].canSteal, true)
})

test('好友牧草机：余量、库存上限都按字符串大数换算，缺字段时不猜可送数量', () => {
  // 上限取「背包可用」与「对方机器剩余」的较小值，两边都是十进制字符串。
  assert.equal(friendGrassRoom({ count: '90', capacity: '100' }), 10)
  assert.equal(friendGrassRoom({ count: '100', capacity: '100' }), 0, '装满时余量为 0，不能算出负数')
  assert.equal(friendGrassRoom(null), 0, '没有牧草机的对象不能当成可送')

  assert.equal(friendGrassLimit({ feedMachine: { count: '0', capacity: '100' }, grassAvailable: '35' }), 35)
  assert.equal(friendGrassLimit({ feedMachine: { count: '95', capacity: '100' }, grassAvailable: '35' }), 5)
  assert.equal(friendGrassLimit({ feedMachine: { count: '0', capacity: '100' }, grassAvailable: '0' }), 0)
  // 未下发 grassAvailable 时按 0 处理：宁可按钮禁用，也不能让用户提交一个后端必然拒绝的数量。
  assert.equal(friendGrassLimit({ feedMachine: { count: '0', capacity: '100' } }), 0)
  assert.equal(friendGrassLimit(null), 0)
})

test('好友赠送牧草带 hostGid 下发，自家补草仍然只有设施与数量', () => {
  assert.deepEqual(buildRanchBody('addGrass', { hostGid: '88001', facilityId: '1:9', count: 12 }), {
    ok: true,
    body: { hostGid: '88001', facilityId: '1:9', count: 12 },
  })
  assert.deepEqual(buildRanchBody('addGrass', { facilityId: '1:9', count: 5 }), {
    ok: true,
    body: { facilityId: '1:9', count: 5 },
  })
  // hostGid 是可选字段：空串不能当成「送给空好友」，直接丢弃即可。
  assert.deepEqual(buildRanchBody('addGrass', { hostGid: '', facilityId: '1:9', count: 5 }), {
    ok: true,
    body: { facilityId: '1:9', count: 5 },
  })
  assert.equal(buildRanchBody('addGrass', { hostGid: '88001', count: 5 }).ok, false)
})

test('好友详情带出牧草机与可送牧草，未下发时保持 null 而不是零值对象', () => {
  const withMachine = mapRanchState(baseState({
    friendRanch: {
      gid: '88001',
      name: '小明',
      level: 20,
      feedMachine: { id: '1:9', count: '40', capacity: '100' },
      grassAvailable: '25',
      ranches: [],
    },
  }))
  assert.deepEqual(withMachine.friendRanch.feedMachine, { id: '1:9', count: '40', capacity: '100' })
  assert.equal(withMachine.friendRanch.grassAvailable, '25')

  const withoutMachine = mapRanchState(baseState({
    friendRanch: { gid: '88002', name: '小红', level: 12, ranches: [] },
  }))
  assert.equal(withoutMachine.friendRanch.feedMachine, null, '对方没建牧草机时不能拼出零容量对象')
  assert.equal(withoutMachine.friendRanch.grassAvailable, '0')
})

test('未解锁的牧场只给出后端原因，不渲染零值快照', () => {
  assert.equal(isRanchUnlocked(baseState({ unlocked: false })), false)
  assert.equal(isRanchUnlocked(null), false)
  const state = mapRanchState(baseState({ unlocked: false, reason: '农场等级不足' }))
  assert.equal(state.unlocked, false)
  assert.equal(state.reason, '农场等级不足')
  assert.equal(mapRanchState(null), null)
})

test('概览分区：生涯数据只取后端下发的累计值，产物数量保留 int64 原文', () => {
  const state = mapRanchState(baseState({
    career: {
      harvest: 128,
      mature: 41,
      steal: 7,
      products: [
        { id: 7101, count: '18446744073709551615', name: '金鸡蛋', image: '' },
        { id: 7102, count: '12', name: '牛奶', image: '' },
      ],
    },
  }))
  assert.equal(state.career.harvest, 128)
  assert.equal(state.career.mature, 41)
  assert.equal(state.career.steal, 7)
  // int64 上限必须原样保留，换算成 Number 会丢精度。
  assert.equal(state.career.products[0].count, '18446744073709551615')
  assert.equal(state.career.products[1].name, '牛奶')
  // 后端没带 career 段时保持 null，页面据此不渲染零值生涯。
  assert.equal(mapRanchState(baseState()).career, null)
})

test('礼包商城与罐头商城各读各的段落，互不兜底', () => {
  const goods = [{
    id: '9001',
    name: '沙漏礼包',
    rewards: [{ id: 1006, count: '3600', name: '沙漏', image: '' }],
    free: false,
    price: { id: 1002, count: '50', name: '点券', image: '', balance: '50' },
    remaining: 2,
    maxCount: 999,
    available: true,
  }]

  const mallOnly = mapRanchState(baseState({ mall: { slotType: 6, goods } }))
  assert.equal(mallOnly.mall.slotType, 6)
  assert.equal(mallOnly.mall.goods[0].rewards[0].id, '1006')
  // 余额挂在商品上（后端 price.balance），不在 price 物品里。
  assert.equal(mallOnly.mall.goods[0].balance, '50')
  assert.equal(mallOnly.mall.goods[0].remaining, 2)
  // 只读 mall 时不能顺手把 canShop 也填上，否则页面会拿错目录。
  assert.equal(mallOnly.canShop, null)

  const cansOnly = mapRanchState(baseState({ canShop: { slotType: 7, goods } }))
  assert.equal(cansOnly.canShop.slotType, 7)
  assert.equal(cansOnly.mall, null)
})

test('沙漏加速与道具锁定各自要求必填参数，缺项不发请求', () => {
  const speedUp = buildRanchBody('speedUpUpgrade', { facilityId: '1:101', seconds: 120 })
  assert.equal(speedUp.ok, true)
  assert.deepEqual(speedUp.body, { facilityId: '1:101', seconds: 120 })
  const noSeconds = buildRanchBody('speedUpUpgrade', { facilityId: '1:101' })
  assert.equal(noSeconds.ok, false)
  assert.match(noSeconds.error, /加速秒数/)

  const single = buildRanchBody('setItemLock', { uid: '88001', locked: true })
  assert.equal(single.ok, true)
  assert.deepEqual(single.body, { uid: '88001', locked: true })
  const batch = buildRanchBody('setItemLock', { itemUids: ['88001', '88002'], locked: false })
  assert.equal(batch.ok, true)
  assert.deepEqual(batch.body, { itemUids: ['88001', '88002'], locked: false })
  // 只有 locked 没有目标批次时必须拒绝，否则会变成一次无目标写入。
  assert.equal(buildRanchBody('setItemLock', { locked: true }).ok, false)
  assert.equal(buildRanchBody('setItemLock', { uid: '88001' }).ok, false)
})

test('礼包商城购买与罐头购买走同一套校验，但动作名不能混用', () => {
  const mall = buildRanchBody('buyMall', { goodsId: '9001', count: 1, slotType: 6 })
  assert.equal(mall.ok, true)
  assert.deepEqual(mall.body, { goodsId: '9001', count: 1, slotType: 6 })
  assert.equal(buildRanchBody('buyMall', { goodsId: '9001' }).ok, false)
  // buyCan 的入参形态一致，但动作名不同，不能互相顶替。
  assert.equal(buildRanchBody('buyCan', { goodsId: '9001', count: 1 }).ok, true)
})

test('罐头使用时机：四态常量完整，普通与有机各有一份默认值', () => {
  assert.deepEqual([...RANCH_FEED_STAGES], ['any', 'longest', 'to_production', 'near_harvest'])
  // 选项必须覆盖全部取值，否则设置页会漏掉后端认识的某个时机。
  assert.deepEqual([...RANCH_FEED_STAGE_OPTIONS.map(option => option.value)].sort(), [...RANCH_FEED_STAGES].sort())
  for (const option of RANCH_FEED_STAGE_OPTIONS) {
    assert.ok(option.label, `${option.value} 缺少选项名`)
    // 选中后要有一段说明，只给名字用户没法判断哪种更省罐头。
    assert.ok(RANCH_FEED_STAGE_LABELS[option.value])
    assert.ok(RANCH_FEED_STAGE_HINTS[option.value])
  }
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_feed_normal_stage, 'longest')
  // 有机罐头更贵，默认留到快收获时用，与后端默认一致。
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_feed_organic_stage, 'near_harvest')
  assert.equal(isRanchFeedStage('near_harvest'), true)
  for (const bad of ['', 'near_harvest ', 'to_production_x', null, 2])
    assert.equal(isRanchFeedStage(bad), false, `应拒绝 ${JSON.stringify(bad)}`)
})

test('喂养请求按桶类型带不同的时机字段，未登记字段仍被丢弃', () => {
  assert.deepEqual(
    buildRanchBody('feed', { all: true, bucketType: 2, normalStage: 'to_production' }),
    { ok: true, body: { all: true, bucketType: 2, normalStage: 'to_production' } },
  )
  assert.deepEqual(
    buildRanchBody('feed', { all: true, bucketType: 1, organicStage: 'near_harvest' }),
    { ok: true, body: { all: true, bucketType: 1, organicStage: 'near_harvest' } },
  )
  assert.deepEqual(
    buildRanchBody('feed', { all: true, bucketType: 1, organicStage: 'any', unknownStage: 'x' }).body,
    { all: true, bucketType: 1, organicStage: 'any' },
  )
  // 两个时机字段都要有可读名称，否则确认弹窗里会出现原始键名。
  assert.ok(RANCH_FIELD_LABELS.normalStage)
  assert.ok(RANCH_FIELD_LABELS.organicStage)
})

test('牧场装扮面板提供闪耀礼包领取与收回入口，报价弹窗展示服务端提示', () => {
  const decor = readFileSync(resolve(here, '../../web/src/components/ranch/RanchDecorPanel.vue'), 'utf8')
  assert.match(decor, /claimDecorReward/)
  assert.match(decor, /recallDecor/)
  assert.match(decor, /entry\.pendingGifts/)
  assert.match(decor, /领取礼包/)
  assert.match(decor, /收回/)
  const dialog = readFileSync(resolve(here, '../../web/src/components/ranch/RanchQuoteDialog.vue'), 'utf8')
  assert.match(dialog, /handle\?\.quote\?\.message/)
})

test('仓鼠集市折扣：松果换化肥按原价与折后价算几折，未打折的商品不标折扣', () => {
  // 截图实测的原价：松果 750 / 2850 / 5400 换 1/4/8 小时有机化肥；便便 3 / 12、金券 750 / 40000 都不打折。
  // mapMarketState 读 state.market.goods（后端 market() DTO）。
  const state = mapRanchState(baseState({
    market: {
      opened: true,
      present: true,
      periodDay: '1',
      roundIndex: '1',
      shelves: [
        { id: 1, name: '便便特惠', sort: 1 },
        { id: 3, name: '农场精选', sort: 3 },
        { id: 4, name: '农场好物', sort: 4 },
      ],
      goods: [
        // 农场精选 · 松果换 4 小时：原价 2850，折后 750（服务端下发了更低的 discount_price）
        { id: '9003', shelfId: 3, slot: 0, reward: { id: 80012, name: '有机化肥(4小时)', count: '1' }, price: { id: 1008, count: '750', name: '松果' }, balance: '100000', remaining: 2, requiredLevel: 5, available: true, discounted: true, originalPrice: { id: 1008, count: '2850', name: '松果' }, discountEndTime: 0 },
        // 便便特惠 · 4 小时：服务端没打折，不打折标记也不应出现
        { id: '9001', shelfId: 1, slot: 0, reward: { id: 80012, name: '有机化肥(4小时)', count: '1' }, price: { id: 7002, count: '12', name: '便便' }, balance: '100', remaining: 1, requiredLevel: 5, available: true, discounted: false, originalPrice: { id: 7002, count: '12', name: '便便' }, discountEndTime: 0 },
        // 旧后端：完全没有折扣字段
        { id: '9002', shelfId: 1, slot: 1, reward: { id: 80011, name: '有机化肥(1小时)', count: '1' }, price: { id: 7002, count: '3', name: '便便' }, balance: '100', remaining: 1, requiredLevel: 5, available: true },
        // 农场好物 · 金券：不打折
        { id: '9004', shelfId: 4, slot: 0, reward: { id: 1007, count: '40000', name: '金券' }, price: { id: 1008, count: '80', name: '松果' }, balance: '100000', remaining: 0, requiredLevel: 5, available: false, discounted: false, originalPrice: { id: 1008, count: '80', name: '松果' }, discountEndTime: 0 },
      ],
    },
  }))
  const [p1, p2, p3, p4] = state.market.goods
  // 4 小时：2850 → 750 是 2.6 折（750/2850×10=2.63）
  assert.equal(p1.discounted, true)
  assert.equal(p1.price.count, '750')
  assert.equal(p1.originalPrice.count, '2850')
  assert.equal(p1.discountText, '2.6折')
  // 不打折的：价格就是原价，没有折扣文案、不划原价
  assert.equal(p2.discounted, false)
  assert.equal(p2.price.count, '12')
  assert.equal(p2.originalPrice, null)
  assert.equal(p2.discountText, '')
  assert.equal(p3.discounted, false)
  assert.equal(p3.price.count, '3')
  assert.equal(p3.originalPrice, null)
  assert.equal(p3.discounted, false, '金券商品不打折')
  assert.equal(p4.originalPrice, null)
})

test('discountLabel：几折只由原价与折后价算出，边界不伪造折扣', () => {
  // 实测三档：2850→750 等
  assert.equal(discountLabel('2850', '750'), '2.6折')
  assert.equal(discountLabel('5400', '2700'), '5折')
  assert.equal(discountLabel('750', '600'), '8折')
  assert.equal(discountLabel('5400', '3900'), '7.2折')
  // 便宜到四舍五入后不足 0.1 折的极端值：不硬凑成「0.1折」，返回空串（界面不标折扣徽标，但价格仍按折后价）
  assert.equal(discountLabel('10000', '1'), '')
  // 相等 / 折后更贵 / 非法值：返回空串，不标折扣
  assert.equal(discountLabel('750', '750'), '')
  assert.equal(discountLabel('750', '800'), '')
  assert.equal(discountLabel('0', '1'), '')
  assert.equal(discountLabel('abc', '1'), '')
  assert.equal(discountLabel('750', '0'), '')
  // 前端只在 discounted 为真且算得出折扣文案时才显示划线价与折扣徽标
  const market = readFileSync(resolve(here, '../../web/src/components/ranch/RanchMarketPanel.vue'), 'utf8')
  assert.match(market, /good\.discounted && good\.originalPrice/)
  assert.match(market, /good\.discountText/)
  assert.match(market, /line-through/)
})
