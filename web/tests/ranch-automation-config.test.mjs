import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import {
  isRanchActionActive,
  isRanchGroupOn,
  migrateRanchMasterFields,
  ranchUsesPreferredAnimal,
  setRanchGroupEnabled,
  RANCH_AUTOMATION_DEFAULTS,
  RANCH_AUTOMATION_GROUPS,
  RANCH_AUTOMATION_LIMITS,
  RANCH_AUTOMATION_SWITCHES,
  RANCH_BAG_FALLBACK_OPTIONS,
  RANCH_FRIEND_ACTION_KEYS,
  RANCH_GIANT_BOOK_FALLBACK_OPTIONS,
  RANCH_LAB_COUPON_LIMIT_MAX,
  RANCH_LAB_PLAN_OPTIONS,
  RANCH_OWN_ACTION_KEYS,
  RANCH_REWARD_ACTION_KEYS,
  RANCH_STRATEGY_OPTIONS,
} from '../src/utils/ranch.ts'

// 牧场自动化开关的真值来源是后端 core/src/config/ranch-automation.ts 与
// core/src/services/ranch/automation.ts。这里只做静态解析比对，不启动后端、不连真实服务端。

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8')
const configSource = read('../../core/src/config/ranch-automation.ts')
const serviceSource = read('../../core/src/services/ranch/automation.ts')
const settingsSource = read('../src/components/settings/AccountFeatureSettings.vue')
const ranchPanelSource = read('../src/components/settings/panels/RanchSettingsPanel.vue')
const automationComposable = read('../src/composables/settings/useAutomationSettings.ts')
const bulkSettingsSource = read('../src/utils/bulk-account-settings.mjs')

function parseScalar(raw) {
  const value = raw.replace(/\s+as\s+[\s\S]+$/, '').replace(/,$/, '').trim()
  if (value === 'true')
    return true
  if (value === 'false')
    return false
  // 幼崽优先顺序这类键的默认值是数组字面量，按数字数组解析，空数组同样合法。
  if (/^\[[\d\s,]*\]$/.test(value)) {
    const inner = value.slice(1, -1).trim()
    return inner ? inner.split(',').map(entry => Number(entry.trim())) : []
  }
  if (/^-?\d+(\.\d+)?$/.test(value))
    return Number(value)
  const quoted = value.match(/^'([^']*)'$/)
  if (quoted)
    return quoted[1]
  throw new Error(`无法解析后端默认值：${raw}`)
}

function parseBackendDefaults() {
  const block = configSource.match(/RANCH_AUTOMATION_DEFAULTS\s*=\s*\{([\s\S]*?)\n\}/)?.[1]
  assert.ok(block, '后端默认值结构变化，请同步 web/src/utils/ranch.ts')
  const result = {}
  for (const line of block.split('\n')) {
    const entry = line.match(/^\s*([A-Za-z0-9_]+):\s*(.+?),?\s*$/)
    if (entry)
      result[entry[1]] = parseScalar(entry[2])
  }
  return result
}

const backendDefaults = parseBackendDefaults()
const backendSwitchKeys = Object.keys(backendDefaults).filter(key => typeof backendDefaults[key] === 'boolean')
/**
 * 后端仍保留、但已不对应任何可切换动作的历史兼容键。
 * ranch_market_organic 是集市兑换的旧总开关，上游拆成便便/松果两个独立开关后它只用于迁移旧配置；
 * ranch_upgrade 是设施升级的旧总开关，拆成窝棚/牧草机后同理。
 * 保留在默认值里是为了让老账号的配置能继续被读到，前端不应再给它们开关卡片。
 */
const LEGACY_KEYS = ['ranch_market_organic', 'ranch_upgrade']
// 牧场模块与三组分组总开关都是门控字段，不是可单独执行的自动动作；各自有独立总开关卡片，不进入动作清单。
const MASTER_KEYS = ['ranch_enabled', 'ranch_own_enabled', 'ranch_friend_enabled', 'ranch_reward_enabled']
// 培育子选项是布尔配置，但属于自动培育方案的从属配置，由方案区域单独渲染，不算独立自动动作。
const OPTION_KEYS = ['ranch_lab_allow_coupon']
const actionSwitchKeys = backendSwitchKeys.filter(key => ![...LEGACY_KEYS, ...MASTER_KEYS, ...OPTION_KEYS].includes(key))

test('账号设置全部场景导航使用统一的 Carbon 图标与独立图标容器', () => {
  const infoBlock = settingsSource.match(/const scenes: SceneMeta\[\] = \[[\s\S]*?\n\]/)
  assert.ok(infoBlock, '应能定位 scenes 定义')
  const iconMatches = [...infoBlock[0].matchAll(/icon:\s*'i-carbon-([a-z0-9-]+)'/g)]
  assert.equal(iconMatches.length, 6, '全部 6 个场景导航都应声明 i-carbon-* 图标')
  const carbonJson = JSON.parse(readFileSync(new URL('../node_modules/@iconify-json/carbon/icons.json', import.meta.url), 'utf8'))
  for (const [, name] of iconMatches)
    assert.ok(carbonJson.icons[name], `图标 i-carbon-${name} 在 @iconify-json/carbon 中不存在`)
  assert.match(settingsSource, /key: 'ranch',[^\n]*icon: 'i-carbon-wheat'/)
  assert.match(settingsSource, /key: 'shop',[^\n]*icon: 'i-carbon-store'/)
  assert.match(settingsSource, /key: 'restaurant',[^\n]*icon: 'i-carbon-restaurant'/)
  assert.match(settingsSource, /:class="sceneToneClass\[scene\.tone\]"[\s\S]*?<span class="text-lg" :class="scene\.icon"/)
  assert.match(settingsSource, /:class="sceneToneClass\[activeSceneMeta\.tone\]"[\s\S]*?<span class="text-xl" :class="activeSceneMeta\.icon"/)
})

test('牧场开关清单与后端默认值逐 key、逐值一致', () => {
  assert.deepEqual(RANCH_AUTOMATION_SWITCHES.map(item => item.key).sort(), [...actionSwitchKeys].sort())
  assert.deepEqual(Object.keys(RANCH_AUTOMATION_DEFAULTS).sort(), Object.keys(backendDefaults).sort())
  for (const [key, value] of Object.entries(backendDefaults))
    assert.deepEqual(RANCH_AUTOMATION_DEFAULTS[key], value, `${key} 的默认值与后端不一致`)
  // 历史兼容键必须留在默认值里（旧配置迁移要用），但不能出现在可切换清单里。
  for (const key of LEGACY_KEYS) {
    assert.ok(key in RANCH_AUTOMATION_DEFAULTS, `${key} 是旧配置兼容键，默认值里必须保留`)
    assert.ok(!RANCH_AUTOMATION_SWITCHES.some(item => item.key === key), `${key} 只做配置迁移，不应再出现在开关清单里`)
  }
  for (const key of MASTER_KEYS) {
    assert.ok(key in RANCH_AUTOMATION_DEFAULTS, `${key} 是独立总开关，默认值里必须保留`)
    assert.ok(!RANCH_AUTOMATION_SWITCHES.some(item => item.key === key), `${key} 不应被渲染成子动作卡片`)
  }
  for (const key of OPTION_KEYS) {
    assert.ok(key in RANCH_AUTOMATION_DEFAULTS, `${key} 是自动培育方案子选项，默认值里必须保留`)
    assert.ok(!RANCH_AUTOMATION_SWITCHES.some(item => item.key === key), `${key} 由自动培育方案区域渲染，不进入独立动作开关清单`)
  }
})

test('分组覆盖全部开关且不重复，三组总开关与后端动作清单一致', () => {
  const grouped = RANCH_AUTOMATION_GROUPS.flatMap(group => RANCH_AUTOMATION_SWITCHES.filter(item => item.group === group.key).map(item => item.key))
  assert.deepEqual(grouped.slice().sort(), RANCH_AUTOMATION_SWITCHES.map(item => item.key).sort())
  assert.equal(new Set(grouped).size, grouped.length)
  for (const group of RANCH_AUTOMATION_GROUPS) {
    assert.ok(RANCH_AUTOMATION_SWITCHES.some(item => item.group === group.key), `${group.key} 分组下没有任何开关`)
    assert.ok(group.title && group.detail, `${group.key} 分组缺少标题或说明`)
  }
  assert.equal(RANCH_AUTOMATION_GROUPS.find(group => group.key === 'own')?.masterKey, 'ranch_own_enabled')
  assert.equal(RANCH_AUTOMATION_GROUPS.find(group => group.key === 'friend')?.masterKey, 'ranch_friend_enabled')
  assert.equal(RANCH_AUTOMATION_GROUPS.find(group => group.key === 'reward')?.masterKey, 'ranch_reward_enabled')
  assert.deepEqual([...RANCH_OWN_ACTION_KEYS].sort(), RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'own').map(item => item.key).sort())
  assert.deepEqual([...RANCH_FRIEND_ACTION_KEYS].sort(), RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'friend').map(item => item.key).sort())
  assert.deepEqual([...RANCH_REWARD_ACTION_KEYS].sort(), RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'reward').map(item => item.key).sort())

  const controls = serviceSource.match(/const FRIEND_CONTROLS[^=]*=\s*\{([^}]*)\}/)?.[1]
  assert.ok(controls, '后端好友互动开关表结构变化，请同步设置页分组')
  const friendKeys = [...controls.matchAll(/:\s*'([^']+)'/g)].map(match => match[1]).sort()
  const friendGroup = RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'friend').map(item => item.key).sort()
  assert.deepEqual(friendGroup, friendKeys)
})

test('每个开关都对应后端一个真实自动动作', () => {
  // 集市兑换的两个开关改由配置层的 RANCH_MARKET_SWITCH_BY_CURRENCY 按货币映射取用，
  // 巡查流程里不再出现字面量，所以两处都算「后端在用」。
  for (const item of RANCH_AUTOMATION_SWITCHES) {
    const used = serviceSource.includes(`'${item.key}'`) || configSource.includes(`'${item.key}'`)
    assert.ok(used, `${item.key} 在后端巡查流程里没有被使用`)
  }
})

test('设施升级拆成窝棚与牧草机两张开关卡片，旧总开关只用于迁移', () => {
  const housing = RANCH_AUTOMATION_SWITCHES.find(item => item.key === 'ranch_upgrade_housing')
  const grass = RANCH_AUTOMATION_SWITCHES.find(item => item.key === 'ranch_upgrade_grass_machine')
  assert.ok(housing && grass, '设置页应有两张独立的升级开关卡片')
  assert.match(housing.label, /窝棚/)
  assert.match(grass.label, /牧草机/)
  assert.equal(housing.group, 'own')
  assert.equal(grass.group, 'own')
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_upgrade_housing, false)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_upgrade_grass_machine, false)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_upgrade, false, '旧总开关仍保留在默认值里供迁移使用')
  for (const key of ['ranch_upgrade_housing', 'ranch_upgrade_grass_machine']) {
    assert.ok(RANCH_OWN_ACTION_KEYS.includes(key), `${key} 应受自家牧场总开关门控`)
    assert.ok(bulkSettingsSource.includes(`'${key}'`), `批量复制牧场设置缺少 ${key}`)
  }
  assert.ok(bulkSettingsSource.includes("'ranch_upgrade'"), '旧总开关继续随批量设置复制')
  assert.ok(!RANCH_AUTOMATION_SWITCHES.some(item => item.key === 'ranch_upgrade'), '旧总开关不应再渲染成动作卡片')
  assert.match(configSource, /migrateRanchUpgradeAutomation/, '后端应提供旧开关迁移')
  assert.match(configSource, /ranch_upgrade_housing/, '后端应按设施类型映射开关')
  assert.match(automationComposable, /migrateRanchUpgradeFields\(merged\)/, '前端读取旧配置时同样要迁移')
})

test('策略选项与巡查区间边界取自后端校验规则', () => {
  const strategies = configSource.match(/export const RANCH_STRATEGIES = \[([^\]]*)\] as const/)
  const fallbacks = configSource.match(/export const RANCH_FALLBACK_STRATEGIES = \[([^\]]*)\] as const/)
  assert.ok(strategies && fallbacks, '后端策略白名单结构变化，请同步设置页选项')
  const values = match => [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1])
  assert.deepEqual(RANCH_STRATEGY_OPTIONS.map(item => item.value), values(strategies))
  assert.deepEqual(RANCH_BAG_FALLBACK_OPTIONS.map(item => item.value), values(fallbacks))
  assert.deepEqual(RANCH_GIANT_BOOK_FALLBACK_OPTIONS.map(item => item.value), values(fallbacks))
  assert.match(ranchPanelSource, /ranch_strategy === 'giant_book'/)
  assert.match(ranchPanelSource, /v-model="automation\.automation\.ranch_giant_book_fallback"/)
  assert.match(bulkSettingsSource, /'ranch_giant_book_fallback'/, '批量复制牧场设置时应包含巨大图鉴回退字段')

  const range = configSource.match(/number\s*<\s*(\d+)\s*\|\|\s*number\s*>\s*(\d+)/)
  assert.ok(range, '后端巡查间隔校验结构变化，请同步设置页边界')
  assert.deepEqual(RANCH_AUTOMATION_LIMITS.checkMinutes, { min: Number(range[1]), max: Number(range[2]) })
})

test('窝与棚的指定动物按后端 kind 判定，仅 preferred 路径真正生效', () => {
  const kinds = configSource.match(/key === 'ranch_coop_animal'\s*\?\s*'([^']+)'\s*:\s*'([^']+)'/)
  assert.ok(kinds, '后端窝/棚类型判定结构变化，请同步设置页选项过滤')
  const animals = JSON.parse(read('../../core/src/gameConfig/ranch/MCAnimalConfig.json'))
  const animalKinds = [...new Set(animals.map(animal => animal.husbandry_type))].sort()
  assert.deepEqual(animalKinds, [kinds[2], kinds[1]].sort())

  assert.equal(ranchUsesPreferredAnimal('preferred', 'level'), true)
  assert.equal(ranchUsesPreferredAnimal('bag_priority', 'preferred'), true)
  assert.equal(ranchUsesPreferredAnimal('bag_priority', 'level'), false)
  assert.equal(ranchUsesPreferredAnimal('level', 'preferred'), false)
  assert.equal(ranchUsesPreferredAnimal('giant_book', 'level', 'preferred'), true)
  assert.equal(ranchUsesPreferredAnimal('giant_book', 'preferred', 'level'), false)
  assert.equal(ranchUsesPreferredAnimal(undefined, undefined), false)
})

test('设置页与默认值来自同一份清单，避免新增开关漏挂卡片', () => {
  assert.match(automationComposable, /\.\.\.RANCH_AUTOMATION_DEFAULTS/)
  assert.match(ranchPanelSource, /RANCH_AUTOMATION_SWITCHES/)
  assert.match(ranchPanelSource, /RANCH_AUTOMATION_GROUPS/)
  // 面板总开关只切换牧场总开关，不再清空子项或恢复默认动作。
  assert.match(ranchPanelSource, /automation\.value\.automation\.ranch_enabled = enabled/)
  assert.doesNotMatch(ranchPanelSource, /ranchKeys\.forEach|isRanchSwitchDefaultOn/)
  // 旧配置缺少牧场总开关/分组总开关时，前端同样按已有动作推导，不能合并默认值后误关。
  assert.match(automationComposable, /migrateRanchMasterFields\(merged\)/)
})

test('牧场模块与三组分组总开关独立于子动作：关闭保留配置，子动作不影响总开关', () => {
  const state = {
    ranch_enabled: true,
    ranch_own_enabled: true,
    ranch_friend_enabled: true,
    ranch_reward_enabled: true,
    ranch_stroke: true,
    ranch_friend_steal: true,
    ranch_friend_produce: true,
    ranch_friend_clean: true,
    ranch_friend_mosquito: true,
    ranch_harvest: true,
    ranch_task: true,
  }
  assert.equal(isRanchGroupOn('friend', state), true)

  // 复现用户反馈：只关闭「自动偷取好友产物」，其他动作仍在，总开关必须保持开启。
  state.ranch_friend_steal = false
  state.ranch_harvest = false
  state.ranch_task = false
  assert.equal(isRanchGroupOn('friend', state), true, '总开关不能被单个子动作的 every 结果推导为关闭')
  assert.equal(isRanchGroupOn('own', state), true, '关闭自家子项不得关闭自家总开关')
  assert.equal(isRanchGroupOn('reward', state), true, '关闭奖励子项不得关闭奖励总开关')
  assert.equal(isRanchActionActive('ranch_friend_steal', state), false)
  assert.equal(isRanchActionActive('ranch_friend_produce', state), true)
  assert.equal(isRanchActionActive('ranch_harvest', state), false)
  assert.equal(isRanchActionActive('ranch_task', state), false)

  // 关闭总开关只门控动作，不清空子动作；重新打开后原有勾选直接恢复。
  setRanchGroupEnabled('friend', state, false)
  assert.equal(state.ranch_friend_enabled, false)
  assert.equal(state.ranch_stroke, true)
  assert.equal(state.ranch_friend_produce, true)
  assert.equal(state.ranch_friend_clean, true)
  assert.equal(state.ranch_friend_mosquito, true)
  assert.equal(isRanchGroupOn('friend', state), false)
  assert.equal(isRanchActionActive('ranch_friend_produce', state), false, '总开关关闭时子动作不算生效')

  setRanchGroupEnabled('friend', state, true)
  assert.equal(state.ranch_friend_enabled, true)
  assert.equal(isRanchGroupOn('friend', state), true)
  assert.equal(isRanchActionActive('ranch_friend_produce', state), true)
  assert.equal(isRanchActionActive('ranch_friend_steal', state), false, '重新打开总开关不会恢复已关闭的偷取动作')

  // 自家牧场与每日奖励：切换总开关不批量改写任何子项，其他分组互不影响。
  const own = { ranch_enabled: true, ranch_own_enabled: false, ranch_reward_enabled: true, ranch_harvest: true, ranch_produce: false, ranch_task: true }
  setRanchGroupEnabled('own', own, true)
  assert.equal(own.ranch_own_enabled, true)
  assert.equal(own.ranch_harvest, true)
  assert.equal(own.ranch_produce, false, '打开总开关不能把关闭的子项也打开')
  assert.equal(isRanchActionActive('ranch_harvest', own), true)
  setRanchGroupEnabled('own', own, false)
  assert.equal(own.ranch_own_enabled, false)
  assert.equal(own.ranch_harvest, true, '关闭总开关保留子项勾选')
  assert.equal(own.ranch_reward_enabled, true, '自家总开关不得改写奖励组')
  assert.equal(isRanchActionActive('ranch_harvest', own), false)

  setRanchGroupEnabled('reward', own, false)
  assert.equal(own.ranch_reward_enabled, false)
  assert.equal(own.ranch_task, true, '关闭奖励总开关保留子项勾选')
  assert.equal(isRanchActionActive('ranch_task', own), false)
  own.ranch_enabled = false
  own.ranch_own_enabled = true
  assert.equal(isRanchActionActive('ranch_harvest', own), false, '牧场模块总开关关闭时各组动作都不生效')

  // 旧配置缺少新总开关时按同组子动作推导，明确关闭值不被覆盖。
  const legacy = { ranch_harvest: true, ranch_task: true }
  migrateRanchMasterFields(legacy)
  assert.equal(legacy.ranch_enabled, true)
  assert.equal(legacy.ranch_own_enabled, true)
  assert.equal(legacy.ranch_friend_enabled, false)
  assert.equal(legacy.ranch_reward_enabled, true)
  const explicit = { ranch_enabled: false, ranch_own_enabled: false, ranch_reward_enabled: false, ranch_harvest: true, ranch_task: true }
  migrateRanchMasterFields(explicit)
  assert.deepEqual([explicit.ranch_enabled, explicit.ranch_own_enabled, explicit.ranch_reward_enabled], [false, false, false])
})

test('牧场设置页总开关接入：三组统一读独立字段，暂停时禁用子项但保留显示', () => {
  assert.match(ranchPanelSource, /isRanchGroupOn\(group\.key, automation\.value\.automation\)/)
  assert.match(ranchPanelSource, /setRanchGroupEnabled\(group\.key, automation\.value\.automation, enabled\)/)
  assert.match(ranchPanelSource, /:aria-label="`\$\{group\.title\}总开关`"/)
  assert.match(ranchPanelSource, /group\.allOn !== true \|\| automation\.automation\.ranch_enabled !== true/)
  assert.match(ranchPanelSource, /已暂停 · 保留 \{\{ group\.savedCount \}\} 项配置/)
  assert.match(ranchPanelSource, /牧场总开关已暂停/)
  assert.doesNotMatch(ranchPanelSource, /automation\.value\.automation\.ranch_friend_enabled = false/)
})

test('自动培育方案与全极曜目标选项与后端枚举、默认值、界面说明及批量复制一致', () => {
  const list = name => {
    const matched = configSource.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const`))
    assert.ok(matched, `后端缺少 ${name}`)
    return [...matched[1].matchAll(/'([^']+)'/g)].map(item => item[1])
  }
  assert.deepEqual(RANCH_LAB_PLAN_OPTIONS.map(item => item.value), list('RANCH_LAB_PLANS'))
  assert.equal(RANCH_LAB_COUPON_LIMIT_MAX, 3)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_auto, false)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_allow_coupon, false)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_coupon_limit, 3)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_plan, 'illustrated')
  assert.deepEqual(RANCH_AUTOMATION_DEFAULTS.ranch_lab_animals, [])
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_animal, 0)
  assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_shine_stock, false)
  assert.match(ranchPanelSource, /v-model="automation\.automation\.ranch_lab_allow_coupon"/)
  assert.match(ranchPanelSource, /v-model="automation\.automation\.ranch_lab_plan"/)
  assert.match(ranchPanelSource, /v-model\.number="automation\.automation\.ranch_lab_coupon_limit"/)
  assert.match(ranchPanelSource, /v-model="automation\.automation\.ranch_lab_animal"/)
  assert.match(ranchPanelSource, /setRanchLabAnimal\(animal\.value/)
  assert.match(ranchPanelSource, /勾选的动物五色都极曜后，自动培育才会停止/)
  assert.match(ranchPanelSource, /改了方案、动物或点券设置会马上按新设置重新判断/)
  assert.match(ranchPanelSource, /Beta 功能，仍需进一步测试/)
  for (const key of ['ranch_lab_allow_coupon', 'ranch_lab_coupon_limit', 'ranch_lab_plan', 'ranch_lab_animals', 'ranch_lab_animal', 'ranch_shine_stock'])
    assert.ok(bulkSettingsSource.includes(`'${key}'`), `批量复制牧场设置缺少 ${key}`)
  const book = read('../src/stores/ranch.ts')
  assert.match(book, /shine: row\.shine === true/)
  const panel = read('../src/components/ranch/RanchLabPanel.vue')
  assert.match(panel, /目标已完成\/休眠/)
  assert.match(panel, /labAuto\?\.configured/)
})
