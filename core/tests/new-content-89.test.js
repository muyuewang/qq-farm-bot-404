'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
    getPlantBySeedId,
    getPlantByFruitId,
    getPlantGrowTime,
    getItemById,
    getIllustratedTypeByParam,
    getIllustratedSortByParam,
    getPlantPhaseImage,
    getSeedImageBySeedId,
} = require('../dist/config/gameConfig');
const { TSDK_BUILDS, TSDK_VERSION, TSDK_SHA256 } = require('../dist/utils/tsdk-runtime');

const ROOT = path.resolve(__dirname, '../..');
const readJson = relative => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const exists = relative => fs.existsSync(path.join(ROOT, relative));

// 逐字登记新增贴图，既作为资源契约，也让改动覆盖检查能定位到具体文件。
const CROP_533_FILES = [
    'core/src/gameConfig/plant_images/Crop_533/1.png',
    'core/src/gameConfig/plant_images/Crop_533/2.png',
    'core/src/gameConfig/plant_images/Crop_533/3.png',
    'core/src/gameConfig/plant_images/Crop_533/4.png',
    'core/src/gameConfig/plant_images/Crop_533/5.png',
    'core/src/gameConfig/plant_images/Crop_533/6.png',
];
const KING_CUBE_ICONS = [
    'core/src/gameConfig/seed_images_named/seed_images/1020533.png',
    'core/src/gameConfig/seed_images_named/seed_images/20533.png',
    'core/src/gameConfig/seed_images_named/seed_images/40533.png',
];

/**
 * 89 版客户端（2026-12-01）静态配置对齐的回归契约：
 * 新作物金魔方、红薯/金魔方图鉴、配套物品与阶段贴图、统一 TSDK 都要能在运行时被识别。
 */
test('金魔方作物可从种子与果实双向查到，成熟时间 12 小时', () => {
    const plant = getPlantBySeedId(20533);
    assert.ok(plant, '种子 20533 必须能查到金魔方');
    assert.equal(plant.id, 1020533);
    assert.equal(plant.name, '金魔方');
    assert.equal(plant.fruit.id, 40533);
    assert.equal(plant.fruit.count, 10);
    assert.equal(plant.seasons, 1);
    assert.equal(getPlantGrowTime(plant.id), 43200);

    const byFruit = getPlantByFruitId(40533);
    assert.ok(byFruit, '果实 40533 必须能反查到金魔方');
    assert.equal(byFruit.id, 1020533);
});

test('金魔方种子与果实沿用官方等级与售价', () => {
    const seed = getItemById(20533);
    assert.ok(seed);
    assert.equal(seed.name, '金魔方种子');
    assert.equal(seed.type, 5);
    assert.equal(seed.level, 41);
    assert.equal(seed.sells, '1001:2000');
    assert.equal(seed.asset_name, 'Crop_533');

    const fruit = getItemById(40533);
    assert.ok(fruit);
    assert.equal(fruit.name, '金魔方');
    assert.equal(fruit.type, 6);
    assert.equal(fruit.sells, '1005:6');
    assert.equal(fruit.level, 41);
});

test('图鉴补充红薯与金魔方条目，排序号与官方一致', () => {
    assert.equal(getIllustratedTypeByParam(40533), '普通果实');
    assert.equal(getIllustratedSortByParam(40533), 30040);
    assert.equal(getIllustratedTypeByParam(40307), '普通果实');
    assert.equal(getIllustratedSortByParam(40307), 20037);
});

test('金魔方阶段贴图与种子图标可解析到真实文件', () => {
    for (const phase of [1, 2, 3, 4, 5, 6]) {
        const url = getPlantPhaseImage(1020533, phase);
        assert.equal(url, `/game-config/plant_images/Crop_533/${phase}.png`);
    }
    for (const relative of CROP_533_FILES) {
        assert.ok(exists(relative), `${relative} 必须存在`);
    }
    const seedIcon = getSeedImageBySeedId(20533);
    assert.equal(seedIcon, '/game-config/seed_images_named/seed_images/20533.png');
});

test('图鉴与物品静态表收录新条目，且不覆盖既有条目', () => {
    const illustrated = readJson('core/src/gameConfig/Illustrated.json');
    const illustratedIds = new Set(illustrated.map(row => row.id));
    for (const id of [40307001, 1040307001, 4053301]) {
        assert.ok(illustratedIds.has(id), `图鉴 ${id} 必须已收录`);
    }
    const itemInfo = readJson('core/src/gameConfig/ItemInfo.json');
    const itemIds = new Set(itemInfo.map(row => row.id));
    for (const id of [2165, 101627, 20533, 40533, 204013]) {
        assert.ok(itemIds.has(id), `物品 ${id} 必须已收录`);
    }
    // 蜜薯条目以最新官方配置为准，保持活动归属与描述，不被旧占位条目覆盖。
    const sweetPotato = itemInfo.find(row => row.id === 1032);
    assert.ok(sweetPotato);
    assert.match(sweetPotato.desc, /蜜薯/);
    assert.equal(sweetPotato.activity_id, 2026110708);
});

test('贴图清单与来源表登记了 Crop_533，且图标文件齐全', () => {
    const manifest = readJson('core/src/gameConfig/plant_images/manifest.json');
    assert.deepEqual(Object.keys(manifest.Crop_533), ['1', '2', '3', '4', '5', '6']);
    for (const phase of [1, 2, 3, 4, 5, 6]) {
        assert.equal(manifest.Crop_533[String(phase)], `/game-config/plant_images/Crop_533/${phase}.png`);
    }

    const sources = readJson('core/src/gameConfig/plant_images/milk-tea-phase-sources.json');
    const crop533 = sources.items.filter(item => item.asset === 'Crop_533');
    assert.equal(crop533.length, 6);
    for (const item of crop533) {
        assert.match(item.sourceUrl, /^https:\/\/cdn-resource\.nqf\.qq\.com\//);
        assert.match(item.sha256 || '', /^[0-9a-f]{64}$/);
    }

    for (const relative of KING_CUBE_ICONS) {
        assert.ok(exists(relative), `${relative} 必须存在`);
    }
});

test('新物品条目进入官方物品表', () => {
    const items = readJson('core/src/gameConfig/ItemInfo.json');
    const ids = new Set(items.map(item => item.id));
    for (const id of [2165, 101627, 20533, 40533, 204013]) {
        assert.ok(ids.has(id), `物品 ${id} 必须已收录`);
    }
    const frame = getItemById(2165);
    assert.equal(frame.name, '金魔方头像框');
    assert.equal(frame.rarity, 3);
    const gift = getItemById(101627);
    assert.equal(gift.name, '福气金豆礼包');
    assert.equal(gift.type, 11);
});

test('TSDK 双端独立构建不变，客户端版本随 1.19.0.2 保持对齐', () => {
    const runtimeSource = fs.readFileSync(path.join(ROOT, 'core/src/utils/tsdk-runtime.ts'), 'utf8');
    assert.match(runtimeSource, /'v3\.9\.0\.1798376485'/);
    assert.match(runtimeSource, /'v3\.9\.0\.1798375661'/);
    assert.equal(TSDK_VERSION, 'v3.9.0.1798376485');
    assert.equal(TSDK_BUILDS.qq.version, 'v3.9.0.1798376485');
    assert.equal(TSDK_BUILDS.wx.version, 'v3.9.0.1798375661');
    assert.equal(TSDK_BUILDS.qq.sha256, TSDK_SHA256);
    assert.notEqual(TSDK_BUILDS.qq.sha256, TSDK_BUILDS.wx.sha256);
    assert.notEqual(TSDK_BUILDS.qq.file, TSDK_BUILDS.wx.file);

    for (const [relative, expected] of [
        ['core/src/utils/tsdk.wasm', TSDK_SHA256],
        ['core/src/utils/tsdk-v3.9.0.1798376485.wasm', TSDK_SHA256],
        ['core/src/utils/tsdk-v3.9.0.1798110877.wasm', 'a7b1934b07b296304831e085470d7ee358a21b256d0331b727b15c468c025422'],
        ['core/src/utils/tsdk-v3.9.0.1797585980.wasm', 'f8c532f8a58ef6bd4db16de31d1713a5bdbc1df77bfe8f74465b392e6a61e0b3'],
        ['core/src/utils/tsdk-v3.9.0.1797539261.wasm', '788149d355a1e16252cc38e6f1cbad2af1a8b2ea56aa43288348d2138e66a60a'],
        ['core/src/utils/tsdk-wx.wasm', TSDK_BUILDS.wx.sha256],
        ['core/src/utils/tsdk-v3.9.0.1798375661.wasm', TSDK_BUILDS.wx.sha256],
        ['core/src/utils/tsdk-v3.9.0.1798110183.wasm', '1e4294c22c8944ac2adf245acfc73636caa36d4edf463b0f92def736989c4aa6'],
        ['core/src/utils/tsdk-v3.9.0.1797585237.wasm', '8d7225d9b66fdd46287ff033f21e07ce3f7c7b41b72c71d0c23321548e204d92'],
    ]) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, relative))).digest('hex');
        assert.equal(hash, expected, `${relative} 必须与常量一致`);
    }

    const configSource = fs.readFileSync(path.join(ROOT, 'core/src/config/config.ts'), 'utf8');
    assert.match(configSource, /DEFAULT_CLIENT_VERSION = '1\.19\.0\.2_20261228'/);
    assert.match(configSource, /DEFAULT_WX_CLIENT_VERSION = '1\.19\.0\.2_20261228'/);
});
