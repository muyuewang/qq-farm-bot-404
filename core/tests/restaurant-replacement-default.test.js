const test = require('node:test');
const assert = require('node:assert/strict');

test('换菜时机默认收益优先，并一次性迁移旧默认库存优先配置', () => {
    const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/config/account-config-rules');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_inventory_first, false);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_allow_stock_loss, true);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.restaurant_replacement_default_v2, true);

    const fresh = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.equal(fresh.automation.restaurant_inventory_first, false);
    assert.equal(fresh.automation.restaurant_allow_stock_loss, true);

    const legacyWait = normalizeAccountConfig({
        automation: { restaurant_inventory_first: true, restaurant_allow_stock_loss: false },
    }, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.equal(legacyWait.automation.restaurant_inventory_first, false, '旧默认应迁移为直接换菜');
    assert.equal(legacyWait.automation.restaurant_allow_stock_loss, true);
    assert.equal(legacyWait.automation.restaurant_replacement_default_v2, true);

    // 迁移后用户显式选择库存优先，后续读取不能再被迁移覆盖。
    const explicitWait = normalizeAccountConfig({
        automation: { ...legacyWait.automation, restaurant_inventory_first: true, restaurant_allow_stock_loss: false },
    }, legacyWait, 'stored');
    assert.equal(explicitWait.automation.restaurant_inventory_first, true);
    assert.equal(explicitWait.automation.restaurant_allow_stock_loss, false);

    const patchWait = normalizeAccountConfig({
        automation: { restaurant_inventory_first: true, restaurant_allow_stock_loss: false },
    }, DEFAULT_ACCOUNT_CONFIG, 'patch');
    assert.equal(patchWait.automation.restaurant_inventory_first, true, '单键补丁选择库存优先不应被迁移改写');
    assert.equal(patchWait.automation.restaurant_allow_stock_loss, false);
});

test('直接换菜规划与预览说明按全额返还金币展示，不再提示库存损失', async () => {
    const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/config/account-config-rules');
    const { previewKitchen } = require('../dist/services/restaurant/auto-dishes');
    const snapshot = {
        info: { level: 10 },
        slots: [{
            slotId: 1, active: true, kind: 1, dishId: 1901001, stock: 3, maxStock: 10,
            stockKnown: true, dishName: '酸辣土豆丝',
        }],
        recipes: [{ recipeId: 1901003, mastered: true }],
    };
    const guard = {
        availableCoins: async () => 1000,
        isSlotPending: () => false,
        mustSellOut: () => false,
    };
    const immediate = normalizeAccountConfig({}, DEFAULT_ACCOUNT_CONFIG, 'stored').automation;
    const preview = await previewKitchen(snapshot, {
        ...immediate, restaurant_auto_select_dish: true, restaurant_auto_restock: false,
    }, guard);
    assert.match(preview.items[0].reason, /返还旧菜 3 份金币/);
    assert.ok(preview.notes.some(note => note.includes('全额返还') && note.includes('没有损失')));

    const waiting = await previewKitchen(snapshot, {
        ...immediate, restaurant_auto_select_dish: true, restaurant_auto_restock: false,
        restaurant_inventory_first: true, restaurant_allow_stock_loss: false,
    }, guard);
    assert.match(waiting.items[0].reason, /暂停补货，售完后换为/);
    assert.ok(waiting.notes.some(note => note.includes('不覆盖未售完库存')));
});
