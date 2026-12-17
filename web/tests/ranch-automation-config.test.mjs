import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import {
  isRanchActionActive,
  isRanchGroupOn,
  isRanchSwitchDefaultOn,
  ranchUsesPreferredAnimal,
  setRanchGroupEnabled,
  RANCH_AUTOMATION_DEFAULTS,
  RANCH_AUTOMATION_GROUPS,
  RANCH_AUTOMATION_LIMITS,
  RANCH_AUTOMATION_SWITCHES,
  RANCH_BAG_FALLBACK_OPTIONS,
  RANCH_FRIEND_ACTION_KEYS,
  RANCH_GIANT_BOOK_FALLBACK_OPTIONS,
  RANCH_STRATEGY_OPTIONS,
} from '../src/utils/ranch.ts'

// 牧场自动化开关的真值来源是后端 core/src/config/ranch-automation.ts 与
// core/src/services/ranch/automation.ts。这里只做静态解析比对，不启动后端、不连真实服务端。

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8')
const configSource = read('../../core/src/config/ranch-automation.ts')
const serviceSource = read('../../core/src/services/ranch/automation.ts')
const settingsSource = read('../src/components/settings/AccountFeatureSettings.vue')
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
 * ranch_market_organic 是集市兑换的旧总开关，上游拆成便便/松果两个独立开关后它只用于迁移旧配置，
 * 保留在默认值里是为了让老账号的配置能继续被读到，前端不应再给它一张开关卡片。
 */
const LEGACY_KEYS = ['ranch_market_organic']
// 好友牧场总开关是门控字段，不是可单独执行的自动动作；它有独立的总开关卡片，不进入动作清单。
const MASTER_KEYS = ['ranch_friend_enabled']
const actionSwitchKeys = backendSwitchKeys.filter(key => ![...LEGACY_KEYS, ...MASTER_KEYS].includes(key))

test('牧场设置卡使用存在的本地牧场图标资源', () => {
  const iconPath = '../public/game-config/module_icons/ranch.png'
  assert.ok(existsSync(new URL(iconPath, import.meta.url)), `${iconPath} 不存在`)
  assert.match(settingsSource, /ranch:\s*\{[^\n]*image:\s*'\/game-config\/module_icons\/ranch\.png'/)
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
})

test('卡片总开关只恢复后端默认里本就为 true 的动作', () => {
  // 兼容键不参与卡片总开关：它没有卡片，被算进 defaultOn 会让断言恒不等。
  const defaultOn = actionSwitchKeys.filter(key => backendDefaults[key] === true)
  assert.deepEqual(RANCH_AUTOMATION_SWITCHES.filter(item => isRanchSwitchDefaultOn(item.key)).map(item => item.key).sort(), [...defaultOn].sort())
  for (const key of backendSwitchKeys) {
    if (defaultOn.includes(key))
      continue
    assert.equal(isRanchSwitchDefaultOn(key), false, `${key} 不应被卡片总开关默认打开`)
  }
  // 非开关参数不属于动作，不能误判成默认开启。
  assert.equal(isRanchSwitchDefaultOn('ranch_check_minutes'), false)
  assert.equal(isRanchSwitchDefaultOn('not_a_ranch_key'), false)
})

test('分组覆盖全部开关且不重复，好友组与后端 FRIEND_CONTROLS 同一批开关', () => {
  const grouped = RANCH_AUTOMATION_GROUPS.flatMap(group => RANCH_AUTOMATION_SWITCHES.filter(item => item.group === group.key).map(item => item.key))
  assert.deepEqual(grouped.slice().sort(), RANCH_AUTOMATION_SWITCHES.map(item => item.key).sort())
  assert.equal(new Set(grouped).size, grouped.length)
  for (const group of RANCH_AUTOMATION_GROUPS) {
    assert.ok(RANCH_AUTOMATION_SWITCHES.some(item => item.group === group.key), `${group.key} 分组下没有任何开关`)
    assert.ok(group.title && group.detail, `${group.key} 分组缺少标题或说明`)
  }
  assert.equal(RANCH_AUTOMATION_GROUPS.find(group => group.key === 'friend')?.masterKey, 'ranch_friend_enabled')
  assert.deepEqual([...RANCH_FRIEND_ACTION_KEYS].sort(), RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'friend').map(item => item.key).sort())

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

test('策略选项与巡查区间边界取自后端校验规则', () => {
  const strategies = configSource.match(/export const RANCH_STRATEGIES = \[([^\]]*)\] as const/)
  const fallbacks = configSource.match(/export const RANCH_FALLBACK_STRATEGIES = \[([^\]]*)\] as const/)
  assert.ok(strategies && fallbacks, '后端策略白名单结构变化，请同步设置页选项')
  const values = match => [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1])
  assert.deepEqual(RANCH_STRATEGY_OPTIONS.map(item => item.value), values(strategies))
  assert.deepEqual(RANCH_BAG_FALLBACK_OPTIONS.map(item => item.value), values(fallbacks))
  assert.deepEqual(RANCH_GIANT_BOOK_FALLBACK_OPTIONS.map(item => item.value), values(fallbacks))
  assert.match(settingsSource, /ranch_strategy === 'giant_book'/)
  assert.match(settingsSource, /v-model="automation\.automation\.ranch_giant_book_fallback"/)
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
  assert.match(settingsSource, /RANCH_AUTOMATION_SWITCHES/)
  assert.match(settingsSource, /RANCH_AUTOMATION_GROUPS/)
  // 卡片关闭时必须清掉全部牧场动作，否则后端巡查仍会继续跑旧开关。
  assert.match(settingsSource, /ranchKeys\.forEach/)
  assert.match(settingsSource, /isRanchSwitchDefaultOn/)
  // 旧配置缺少好友牧场总开关时，前端同样按已有好友动作推导，不能合并默认值后误关。
  assert.match(automationComposable, /RANCH_FRIEND_ACTION_KEYS\.some\(key => savedAutomation\[key\] === true\)/)
})

test('好友牧场总开关独立于子动作：关闭偷取不影响总开关，关闭总开关保留子动作勾选', () => {
  const state = {
    ranch_friend_enabled: true,
    ranch_stroke: true,
    ranch_friend_steal: true,
    ranch_friend_produce: true,
    ranch_friend_clean: true,
    ranch_friend_mosquito: true,
  }
  assert.equal(isRanchGroupOn('friend', state), true)

  // 复现用户反馈：只关闭「自动偷取好友产物」，其他动作仍在，好友牧场总开关必须保持开启。
  state.ranch_friend_steal = false
  assert.equal(isRanchGroupOn('friend', state), true, '总开关不能被单个子动作的 every 结果推导为关闭')
  assert.equal(isRanchActionActive('ranch_friend_steal', state), false)
  assert.equal(isRanchActionActive('ranch_stroke', state), true)
  assert.equal(isRanchActionActive('ranch_friend_produce', state), true)
  assert.equal(isRanchActionActive('ranch_friend_clean', state), true)
  assert.equal(isRanchActionActive('ranch_friend_mosquito', state), true)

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
  assert.equal(state.ranch_friend_produce, true)
  assert.equal(isRanchGroupOn('friend', state), true)
  assert.equal(isRanchActionActive('ranch_friend_produce', state), true)
  assert.equal(isRanchActionActive('ranch_friend_steal', state), false, '重新打开总开关不会恢复已关闭的偷取动作')

  // 其他分组仍保持原有的一键全选/全不选行为。
  const own = { ranch_harvest: true, ranch_produce: false }
  const ownKeys = RANCH_AUTOMATION_SWITCHES.filter(item => item.group === 'own').map(item => item.key)
  assert.equal(isRanchGroupOn('own', own), false)
  setRanchGroupEnabled('own', own, true)
  assert.deepEqual(ownKeys.filter(key => own[key] === true), ownKeys)
  setRanchGroupEnabled('own', own, false)
  assert.deepEqual(ownKeys.filter(key => own[key] === true), [])
  assert.equal(own.ranch_friend_enabled, undefined, '自家牧场批量开关不得改写好友牧场总开关')
})

test('好友牧场总开关接入设置页：分组开关读独立字段，子动作受总开关禁用', () => {
  assert.match(settingsSource, /isRanchGroupOn\(group\.key, automation\.value\.automation\)/)
  assert.match(settingsSource, /setRanchGroupEnabled\(group\.key, automation\.value\.automation, enabled\)/)
  assert.match(settingsSource, /group\.masterKey \? `\$\{group\.title\}总开关`/)
  assert.match(settingsSource, /group\.masterKey && group\.allOn !== true/)
  assert.match(settingsSource, /automation\.value\.automation\.ranch_friend_enabled = false/)
})
