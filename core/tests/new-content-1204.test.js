const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..', '..');
const config = require('../dist/config/gameConfig');
const { DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');

const NEW_PLANTS = [
    [1020441, '红豆', 20441, 40441],
    [1021159, '花椒', 21159, 41159],
    [1021394, '绿萼梅', 21394, 41394],
    [1021467, '腊梅花', 21467, 41467],
    [1022990, '儿菜', 22990, 42990],
    [1026024, '木芙蓉', 26024, 46024],
    [1026086, '鹤望兰', 26086, 46086],
    [1029007, '珙桐', 29007, 49007],
    [1029010, '蒙顶山茶', 29010, 49010],
    [1029011, '川芎', 29011, 49011],
];
const GOLD_PLANTS = [
    [1120441, '黄金·红豆', 1040441, 441],
    [1121159, '黄金·花椒', 1041159, 1159],
    [1121394, '黄金·绿萼梅', 1041394, 1394],
    [1121467, '黄金·腊梅花', 1041467, 1467],
    [1122990, '黄金·儿菜', 1042990, 2990],
    [1126024, '黄金·木芙蓉', 1046024, 6024],
    [1126086, '黄金·鹤望兰', 1046086, 6086],
    [1129007, '黄金·珙桐', 1049007, 9007],
    [1129010, '黄金·蒙顶山茶', 1049010, 9010],
    [1129011, '黄金·川芎', 1049011, 9011],
];

function readJson(relative) {
    return JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
}

function exists(relative) {
    return fs.existsSync(path.join(ROOT, relative));
}

test('12/04 新增 10 个作物与 10 个黄金变种全部可查询', () => {
    for (const [plantId, name, seedId, fruitId] of NEW_PLANTS) {
        const plant = config.getPlantById(plantId);
        assert.ok(plant, `缺少作物 ${plantId}`);
        assert.equal(plant.name, name);
        assert.equal(plant.seed_id, seedId);
        assert.equal(plant.fruit.id, fruitId);
        assert.equal(plant.fruit.count, 48);
        assert.equal(config.getPlantBySeedId(seedId).id, plantId);
    }
    for (const [plantId, name, fruitId] of GOLD_PLANTS) {
        const plant = config.getPlantById(plantId);
        assert.ok(plant, `缺少黄金变种 ${plantId}`);
        assert.equal(plant.name, name);
        assert.equal(plant.seed_id, null);
        assert.equal(plant.fruit.id, fruitId);
        assert.equal(plant.fruit.count, 10);
        assert.equal(config.getPlantByFruitId(fruitId).id, plantId);
    }
});

test('新作物的种子与果实图标、阶段贴图文件齐全', () => {
    for (const [, , seedId, fruitId] of NEW_PLANTS) {
        for (const itemId of [seedId, fruitId]) {
            const icon = config.getSeedImageBySeedId(itemId);
            assert.equal(icon, `/game-config/seed_images_named/seed_images/${itemId}.png`);
            assert.ok(exists(`core/src/gameConfig/seed_images_named/seed_images/${itemId}.png`), `缺少图标 ${itemId}`);
        }
    }
    for (const [plantId, , , suffix] of GOLD_PLANTS) {
        const phase = config.getPlantPhaseImage(plantId, 1);
        assert.equal(phase, `/game-config/plant_images/gold/Crop_${suffix}/1.png`);
        for (let index = 1; index <= 6; index += 1) {
            assert.ok(exists(`core/src/gameConfig/plant_images/gold/Crop_${suffix}/${index}.png`), `缺少黄金阶段图 ${suffix}/${index}`);
        }
    }
    for (const [, , , suffix] of NEW_PLANTS.map(([id, name, seed, fruit]) => [id, name, seed, String(id - 1020000)])) {
        for (let index = 1; index <= 6; index += 1) {
            assert.ok(exists(`core/src/gameConfig/plant_images/Crop_${suffix}/${index}.png`), `缺少阶段图 ${suffix}/${index}`);
        }
    }
});

test('新物品、图鉴与商店商品已增量合入', () => {
    for (const itemId of [40441, 1040441, 2166, 6011]) {
        assert.ok(config.getItemById(itemId), `缺少物品 ${itemId}`);
    }
    for (const param of [40441, 1040441]) {
        assert.equal(config.getIllustratedTypeByParam(param), param >= 1000000 ? '黄金果实' : '普通果实');
        assert.ok(config.getIllustratedSortByParam(param) > 0);
    }
    const goods = readJson('core/src/gameConfig/Goods.json');
    for (const goodsId of [30001, 30004, 30020]) {
        assert.ok(goods.some(row => row.id === goodsId), `缺少商品 ${goodsId}`);
    }
    const manifest = readJson('core/src/gameConfig/plant_images/manifest.json');
    assert.ok(manifest.Crop_441);
    assert.ok(manifest['gold/Crop_441']);
});

test('黄金变种贴图由独立 gold 表解析，不会回退空白', () => {
    const source = fs.readFileSync(path.join(ROOT, 'core/src/config/gameConfig.ts'), 'utf8');
    assert.match(source, /goldPlantPhaseImageMap/);
    assert.match(source, /Crop_/);
    assert.match(source, /id >= 1120000/);
});

test('稀有商店自动化默认保守：默认关闭，仅允许金币', () => {
    const automation = DEFAULT_ACCOUNT_CONFIG.automation;
    assert.equal(automation.rare_shop_auto_refresh, false);
    assert.equal(automation.rare_shop_allow_gold, true);
    assert.equal(Object.hasOwn(automation, 'rare_shop_allow_diamond'), false);
    assert.equal(automation.rare_shop_only_locked_mutant_illustrated, false);
    assert.equal(automation.rare_shop_purchase_notify, false);
});
