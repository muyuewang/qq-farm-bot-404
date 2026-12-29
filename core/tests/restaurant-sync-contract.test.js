const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('餐厅策略、自动预算/菜品/研发/社交/员工与可视化装修面板的静态契约', () => {
    const backendFiles = [
        'core/src/config/restaurant-policy.ts',
        'core/src/services/restaurant/auto-budget.ts',
        'core/src/services/restaurant/auto-dishes.ts',
        'core/src/services/restaurant/auto-recipes.ts',
        'core/src/services/restaurant/auto-social.ts',
        'core/src/services/restaurant/auto-staff.ts',
    ];
    for (const file of backendFiles) {
        assert.ok(fs.existsSync(path.join(ROOT, file)), `缺少 ${file}`);
        assert.ok(read(file).trim().length > 0, `${file} 不能为空`);
    }
    assert.match(read('core/src/services/restaurant/auto-budget.ts'), /automationReport/);
    assert.match(read('core/src/services/restaurant/auto-social.ts'), /restaurant_friend_gids/);
    assert.match(read('core/src/services/restaurant/auto-social.ts'), /1000020/);

    const webFiles = [
        'web/src/components/RestaurantDecorRoom.vue',
        'web/src/components/restaurant/',
        'web/src/components/restaurant/DecorSuggestions.vue',
        'web/src/components/restaurant/RestaurantDishPolicy.vue',
        'web/src/components/restaurant/RestaurantGuardPanel.vue',
        'web/src/components/restaurant/RestaurantVisitPolicy.vue',
        'web/src/components/restaurant/decor-suggestions.ts',
    ];
    for (const file of webFiles) {
        assert.ok(fs.existsSync(path.join(ROOT, file)), `缺少 ${file}`);
    }
    const decorRoom = read('web/src/components/RestaurantDecorRoom.vue');
    assert.match(decorRoom, /BaseButton/);
    assert.doesNotMatch(decorRoom, /naive-ui|NButton/);
    assert.match(decorRoom, /'build'/);
    assert.match(decorRoom, /'skin'/);
    const visitPolicy = read('web/src/components/restaurant/RestaurantVisitPolicy.vue');
    assert.doesNotMatch(visitPolicy, /naive-ui|NSelect/);
    assert.match(visitPolicy, /restaurant_friend_gids/);
    assert.match(visitPolicy, /restaurant_quiet_enabled/);
});