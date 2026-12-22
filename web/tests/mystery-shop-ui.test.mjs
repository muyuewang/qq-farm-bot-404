import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('当前账号设置页和旧自动控制弹窗共用神秘商人筛选组件', () => {
    const panel = read('web/src/components/settings/AccountFeatureSettings.vue')
    assert.match(panel, /import MysteryShopAutomationFields from '@\/components\/settings\/MysteryShopAutomationFields\.vue'/)
    const merchantModal = panel.slice(
        panel.indexOf(`v-else-if="activeModule === 'merchant'"`),
        panel.indexOf(`v-else-if="activeModule === 'rare_shop'"`, panel.indexOf(`v-else-if="activeModule === 'merchant'"`)),
    )
    assert.match(merchantModal, /<MysteryShopAutomationFields v-model="automation\.automation" \/>/)
    assert.doesNotMatch(merchantModal, /mystery_shop_allow_diamond/)

    const legacy = read('web/src/components/settings/AutomationSettingsTab.vue')
    assert.match(legacy, /import MysteryShopAutomationFields from '@\/components\/settings\/MysteryShopAutomationFields\.vue'/)
    assert.match(legacy, /<MysteryShopAutomationFields v-model="settings\.automation" \/>/)
    for (const field of ['mystery_shop_buy_types', 'mystery_shop_seed_tiers', 'mystery_shop_seed_ids'])
        assert.ok(legacy.includes(field), `旧组件类型应声明 ${field}`)
})

test('神秘商人筛选弹窗包含类型、星级、指定种子和三种货币，不提供钻石入口', () => {
    const fields = read('web/src/components/settings/MysteryShopAutomationFields.vue')
    const util = read('web/src/utils/mystery-shop.ts')
    for (const option of ['种子', '化肥', '黄金虫'])
        assert.ok(util.includes(`label: '${option}'`), `缺少购买类型 ${option}`)
    assert.match(fields, /MYSTERY_SHOP_BUY_TYPE_OPTIONS/)
    for (const field of ['mystery_shop_buy_types', 'mystery_shop_seed_tiers', 'mystery_shop_seed_ids', 'mystery_shop_allow_gold', 'mystery_shop_allow_coupon', 'mystery_shop_allow_gold_bean'])
        assert.ok(fields.includes(field), `筛选组件应使用 ${field}`)
    assert.match(fields, /v-model="automation\.mystery_shop_buy_types"/)
    assert.match(fields, /v-model="automation\.mystery_shop_seed_tiers"/)
    assert.match(fields, /v-model="automation\.mystery_shop_seed_ids"/)
    assert.match(fields, /v-if="seedBuySelected"/, '只有勾选种子才展开种子要求')
    assert.match(fields, /指定种子/)
    assert.match(fields, /当前没有勾选任何星级或具体种子，不会自动购买种子/)
    assert.match(fields, /\/api\/config\/seeds/)
    assert.match(fields, /mysteryShopSeedTierBadge/)
    assert.doesNotMatch(fields, /mystery_shop_allow_diamond/)
    assert.doesNotMatch(fields, /v-model="automation\.mystery_shop_allow_diamond"/)
})

test('神秘商人筛选项、默认值和摘要与固定业务口径一致', () => {
    const util = read('web/src/utils/mystery-shop.ts')
    for (const value of ['4星天工', '3星珍品', '2星稀有'])
        assert.ok(util.includes(value), `缺少星级选项 ${value}`)
    assert.match(util, /value: 'seed'.*?value: 'fertilizer'.*?value: 'golden_bug'/s)
    assert.match(util, /DEFAULT_MYSTERY_SHOP_BUY_TYPES: MysteryShopBuyType\[\] = MYSTERY_SHOP_BUY_TYPE_OPTIONS\.map/)
    assert.match(util, /DEFAULT_MYSTERY_SHOP_SEED_TIERS: number\[\] = \[2, 3, 4\]/)
    assert.doesNotMatch(util, /mystery_shop_allow_diamond/)

    const defaults = read('web/src/composables/settings/useAutomationSettings.ts')
    assert.match(defaults, /mystery_shop_buy_types: \[\.\.\.DEFAULT_MYSTERY_SHOP_BUY_TYPES\]/)
    assert.match(defaults, /mystery_shop_seed_tiers: \[\.\.\.DEFAULT_MYSTERY_SHOP_SEED_TIERS\]/)
    assert.match(defaults, /mystery_shop_seed_ids: \[\] as number\[\]/)
    assert.match(defaults, /normalizeMysteryShopBuyTypes/)
    assert.match(defaults, /normalizeMysteryShopSeedTiers/)
    assert.match(defaults, /normalizeMysteryShopSeedIds/)

    const store = read('web/src/stores/setting.ts')
    for (const field of ['mystery_shop_buy_types?', 'mystery_shop_seed_tiers?', 'mystery_shop_seed_ids?'])
        assert.ok(store.includes(field), `设置 store 类型缺少 ${field}`)
    assert.doesNotMatch(store, /mystery_shop_allow_diamond/)

    const panel = read('web/src/components/settings/AccountFeatureSettings.vue')
    assert.match(panel, /mysteryShopSelectionSummary\(automation\.value\.automation\)/)
    assert.match(panel, /未选类型/)
    assert.match(panel, /未选种子要求/)
    assert.match(panel, /未选货币/)
})

test('种子配置接口带 rarity，可选列表才有星级依据', () => {
    const config = read('core/src/config/gameConfig.ts')
    assert.match(config, /rarity: Math\.max\(0, Number\(seedItem\?\.rarity\) \|\| 0\)/)
    assert.match(config, /const seedItem = seedItemMap\.get\(p\.seed_id!\)/)
    const routes = read('core/src/controllers/admin/farm-routes.ts')
    assert.match(routes, /getAllSeeds\(\)[\s\S]*?return \{ \.\.\.s, priceId \}/)
})

test('神秘商人商品卡和 store 保留后端归一化的分类与星级', () => {
    const store = read('web/src/stores/shop.ts')
    assert.match(store, /itemCategory: string/)
    assert.match(store, /seedTier: number/)
    assert.match(store, /seedTierLabel: string/)
    assert.match(store, /itemCategory: String\(reward\.category \|\| 'unknown'\)/)
    assert.match(store, /seedTier: toNumber\(reward\.seedTier\)/)
    assert.match(store, /seedTierLabel: String\(reward\.seedTierLabel \|\| ''\)/)

    const card = read('web/src/components/shop/MysteryGoodsCard.vue')
    assert.match(card, /offer\.seedTierLabel/)
    assert.match(card, /4星天工|\{\{ offer\.seedTier \}\}星\{\{ offer\.seedTierLabel \}\}/)
    assert.match(card, /seedTierBadgeClass\(offer\.seedTier\)/)
})
