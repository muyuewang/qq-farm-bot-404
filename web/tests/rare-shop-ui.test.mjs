import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))

test('稀有商店沿用本项目组件体系，不使用参考仓库的 Naive 弹窗', () => {
    const panel = read('web/src/components/shop/RareShopPanel.vue')
    assert.ok(exists('web/src/components/shop/RareShopPanel.vue'))
    assert.match(panel, /BaseButton/)
    assert.match(panel, /PurchaseQuantityModal/)
    assert.match(panel, /ShopEmptyState/)
    assert.doesNotMatch(panel, /from 'naive-ui/)
    assert.doesNotMatch(panel, /NCard|NModal/)
});

test('看广告刷新可点击并带次数限制与加载反馈，不弹确认框', () => {
    const panel = read('web/src/components/shop/RareShopPanel.vue')
    assert.match(panel, /refreshByAd/)
    assert.match(panel, /refreshRareShop/)
    assert.match(panel, /:loading="rareRefreshing"/)
    assert.match(panel, /adRemaining <= 0/)
    assert.match(panel, /看广告刷新/)
    assert.doesNotMatch(panel, /看广告刷新暂不可用/)
    assert.doesNotMatch(panel, /ConfirmModal/)
    assert.doesNotMatch(panel, /confirmRefresh/)
});

test('商城页签接入稀有商店并复用现有工具栏', () => {
    const view = read('web/src/views/Shop.vue')
    assert.match(view, /import RareShopPanel/)
    assert.match(view, /tab === 'rare'/)
    assert.match(view, /<RareShopPanel \/>/)
    const toolbar = read('web/src/components/shop/ShopTabToolbar.vue')
    assert.match(toolbar, /'rare'/)
    assert.match(toolbar, /rare:/)
    assert.match(toolbar, /value: 'rare'/)
});

test('商城 store 的稀有接口带账号隔离、价格漂移复核与购买上限', () => {
    const store = read('web/src/stores/shop.ts')
    assert.match(store, /fetchRareShop/)
    assert.match(store, /\/api\/rare-shop/)
    assert.match(store, /\/api\/rare-shop\/refresh/)
    assert.match(store, /\/api\/rare-shop\/purchase/)
    assert.match(store, /expected:\s*\{[\s\S]*?itemId: slot\.reward\.id[\s\S]*?priceId: slot\.price\.id[\s\S]*?price: slot\.price\.count/)
    assert.match(store, /rarePurchasingIndex/)
});

test('当前账号设置页把稀有商店作为独立卡片，并渲染图鉴筛选、自动购买与货币开关', () => {
    const view = read('web/src/views/Settings.vue')
    assert.match(view, /import AccountFeatureSettings from '@\/components\/settings\/AccountFeatureSettings\.vue'/)
    assert.match(view, /<AccountFeatureSettings\b/)

    const panel = read('web/src/components/settings/AccountFeatureSettings.vue')
    const infoBlock = panel.match(/const moduleInfo:[\s\S]*?\n\}/)
    assert.ok(infoBlock, '应能定位 moduleInfo 中的独立卡片定义')
    assert.match(infoBlock[0], /rare_shop:\s*\{\s*title:\s*'稀有商店'/)
    const merchantIndex = infoBlock[0].indexOf('merchant:')
    const rareIndex = infoBlock[0].indexOf('rare_shop:')
    const activityIndex = infoBlock[0].indexOf('activity:')
    assert.ok(merchantIndex >= 0 && rareIndex > merchantIndex && rareIndex < activityIndex, '稀有商店卡片应排在神秘商人与日常与活动之间')

    const summaryBlock = panel.slice(panel.indexOf('function summaryTags('), panel.indexOf('function moduleEnabled('))
    assert.match(summaryBlock, /if \(key === 'rare_shop'\) \{[\s\S]*?rare_shop_allow_gold !== false && '金币'[\s\S]*?rare_shop_only_locked_mutant_illustrated === true && '仅未解锁超变图鉴'/)
    assert.doesNotMatch(summaryBlock, /rare_shop_purchase_notify|'消息推送'/)
    assert.doesNotMatch(panel, /rare_shop_allow_diamond/)
    assert.match(panel, /if \(key === 'rare_shop'\)\s*\n\s*return automation\.value\.automation\.rare_shop_auto_refresh === true/)
    assert.match(panel, /else if \(key === 'rare_shop'\) \{\s*\n\s*automation\.value\.automation\.rare_shop_auto_refresh = enabled\s*\n\s*\}/)

    const modalStart = panel.indexOf(`v-else-if="activeModule === 'rare_shop'"`)
    const modalEnd = panel.indexOf(`v-else-if="activeModule === 'ranch'"`, modalStart)
    assert.ok(modalStart >= 0 && modalEnd > modalStart, '应能定位独立的稀有商店配置弹窗')
    const modal = panel.slice(modalStart, modalEnd)
    for (const field of ['rare_shop_auto_refresh', 'rare_shop_only_locked_mutant_illustrated', 'rare_shop_allow_gold'])
        assert.ok(modal.includes(`v-model="automation.automation.${field}"`), `稀有商店弹窗应渲染 ${field} 开关`)
    assert.doesNotMatch(modal, /rare_shop_allow_diamond|label="钻石"/)
    assert.doesNotMatch(modal, /rare_shop_purchase_notify|消息推送|购买完成后是否推送通知/)
    assert.match(modal, /label="只购买未解锁超变图鉴的作物"/)

    const defaults = read('web/src/composables/settings/useAutomationSettings.ts')
    assert.match(defaults, /rare_shop_auto_refresh: false/)
    assert.match(defaults, /rare_shop_allow_gold: true/)
    assert.match(defaults, /rare_shop_only_locked_mutant_illustrated: false/)
    assert.match(defaults, /rare_shop_purchase_notify: false/)
    assert.doesNotMatch(defaults, /rare_shop_allow_diamond/)
    const settingStore = read('web/src/stores/setting.ts')
    assert.match(settingStore, /rare_shop_auto_refresh\?: boolean/)
    assert.match(settingStore, /rare_shop_only_locked_mutant_illustrated\?: boolean/)
    assert.doesNotMatch(settingStore, /rare_shop_allow_diamond/)

    const legacySettings = read('web/src/components/settings/AutomationSettingsTab.vue')
    assert.doesNotMatch(legacySettings, /rare_shop_allow_diamond|label="钻石"|允许使用钻石自动购买/)
    assert.match(legacySettings, /rare_shop_only_locked_mutant_illustrated/)
    assert.doesNotMatch(legacySettings, /rare_shop_purchase_notify|消息推送/)
    const pushSettings = read('web/src/components/settings/NotificationSettingsCard.vue')
    assert.match(pushSettings, /rareShopPurchase/)
    assert.match(pushSettings, /稀有商店购买/)
    assert.match(panel, /提醒已统一移到「设置 → 通知提醒」/)
});
