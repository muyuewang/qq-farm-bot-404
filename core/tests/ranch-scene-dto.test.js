const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SCENE_PATH = path.join(__dirname, '../dist/services/ranch/scene.js');
const SHINE_SERIES_JSON = require('../src/gameConfig/ranch/MCAnimalShineSeries.json');
const SHINE_ANIMAL_JSON = require('../src/gameConfig/ranch/MCAnimalShine.json');

function loadSceneModule() {
    const module = { exports: {} };
    const animalMap = new Map([
        [60001, { id: 60001, name: '鸡', stage_scale: '1:1;2:1;3:0.92;4:0.92;fuhua:0.92', product_item: { id: 2060001 }, max_produce_count: 2 }],
        [60002, { id: 60002, name: '鸭', stage_scale: '1:1;2:0.91;3:0.89;4:0.89;fuhua:0.89', product_item: { id: 2060002 }, max_produce_count: 3 }],
        [60003, { id: 60003, name: '鹅', stage_scale: '1:1;2:0.9;3:0.88;4:0.88', product_item: { id: 2060003 }, max_produce_count: 3 }],
        [60004, { id: 60004, name: '兔', stage_scale: '1:1;2:0.95;3:0.9;4:0.9', product_item: { id: 2060004 }, max_produce_count: 3 }],
        [60005, { id: 60005, name: '火鸡', stage_scale: '1:1;2:0.95;3:0.9;4:0.9', product_item: { id: 2060005 }, max_produce_count: 3 }],
    ]);
    const mutationMap = new Map([
        [60002, { giant_product_item: 2065002, giant_scale: 15000 }],
        [60003, { giant_product_item: 2065003, giant_scale: 15000 }],
    ]);
    const facilityMap = new Map([
        [1001001, { id: 1001001, name: '主城', module_type: 'MODULE_TYPE_MAIN_CITY' }],
        [6001001, { id: 6001001, name: '窝', module_type: 'MODULE_TYPE_RANCH_COOP' }],
        [6002001, { id: 6002001, name: '棚', module_type: 'MODULE_TYPE_RANCH_SHED' }],
        [7001001, { id: 7001001, name: '牧草机', module_type: 'MODULE_TYPE_FEED_MACHINE' }],
        [8001001, { id: 8001001, name: '动物研究所', module_type: 'MODULE_TYPE_RANCH_LAB' }],
        [11001001, { id: 11001001, name: '留言板', module_type: 'MODULE_TYPE_MESSAGE_BOARD' }],
    ]);
    const imports = {
        '../../gameConfig/ranch/MCAnimalShineSeries.json': SHINE_SERIES_JSON,
        '../../gameConfig/ranch/MCAnimalShine.json': SHINE_ANIMAL_JSON,
        './model': {
            animalMap,
            mutationMap,
            facilityMap,
            itemDto: item => ({ id: Number(item?.id) || 0, count: String(item?.count ?? '1'), image: `img:${item?.id}` }),
            quantity: value => String(value ?? '0'),
        },
        './state': {
            animalDto: animal => ({
                id: animal.animal_inst_id,
                ranchId: String(animal.ranch_inst_id ?? '0'),
                animalId: Number(animal.animal_id),
                slot: animal.slot_index ?? 0,
                name: `${Number(animal.mutation?.mutation_type) > 0 ? '巨大' : ''}${animalMap.get(Number(animal.animal_id))?.name || `动物${animal.animal_id}`}`,
                image: `img:${Number(animal.mutation?.mutation_type) > 0 ? 2065002 : 2060002}`,
                stage: animal.stage ?? 1,
                stageName: animal.can_harvest ? '可收获' : animal.can_deliver ? '可生产' : '生产期',
                nextAtMs: null,
                deliveringUntilMs: Number(animal.delivering_until_ms) || null,
                grassBlocked: !!animal.grass_blocked,
                produceCount: animal.produce_count ?? 0,
                maxProduceCount: 2,
                canProduce: !!animal.can_deliver,
                canHarvest: !!animal.can_harvest,
                canFeed: !!animal.can_feed,
                canRelease: !!animal.can_donate,
                limitedCanUsed: animal.limited_can_used === true,
                mutation: Number(animal.mutation?.mutation_type) > 0 ? {
                    type: Number(animal.mutation.mutation_type),
                    source: Number(animal.mutation.source) || 0,
                    weightX10: Number(animal.mutation.weight_display_x10) || 0,
                    finalWeightX10: Number(animal.mutation.weight_final_x10) || 0,
                    tier: Number(animal.mutation.tier) || 0,
                    canStroke: animal.mutation.strokable === true,
                } : null,
            }),
        },
    };
    vm.runInNewContext(fs.readFileSync(SCENE_PATH, 'utf8'), {
        exports: module.exports,
        module,
        BigInt,
        console,
        require: name => {
            assert.ok(name in imports, `未注入依赖: ${name}`);
            return imports[name];
        },
    });
    return module.exports;
}

test('core/src/services/ranch/scene.ts: grid_width/grid_height 缺省或为 0 时回退 25，cells 字段字符串化透传', () => {
    const { buildRanchSceneDto } = loadSceneModule();
    const dto = buildRanchSceneDto({
        grid_width: 0,
        grid_height: undefined,
        cells: [
            { cell_id: 10001n, grid_x: 3, grid_y: 4, status: 1, occupied_by: 9001n, region_id: 2, unlock_end_time: 12345 },
            { cell_id: 10002, grid_x: 5, grid_y: 6, status: 4, occupied_by: 0, region_id: 3, unlock_end_time: 0 },
        ],
        facilities: [],
    });
    assert.equal(dto.gridWidth, 25);
    assert.equal(dto.gridHeight, 25);
    assert.equal(dto.cells.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(dto.cells[0])), {
        id: '10001',
        x: 3,
        y: 4,
        status: 1,
        occupiedBy: '9001',
        regionId: 2,
        unlockEndTime: 12345,
    });
    assert.equal(dto.cells[1].occupiedBy, '0');
});

test('facilities 保留所有 moduleType 并准确映射 kind、坐标与 occupiedCellIds', () => {
    const { buildRanchSceneDto } = loadSceneModule();
    const dto = buildRanchSceneDto({
        grid_width: 25,
        grid_height: 25,
        cells: [],
        facilities: [
            { instance_id: 1, facility_id: 1001001, module_type: 1, position_x: 2, position_y: 2, width: 6, height: 6, rotation: 0, occupied_cell_ids: [11, 12], state: 1, level: 1 },
            { instance_id: 2, facility_id: 6001001, module_type: 6, position_x: 10, position_y: 8, width: 5, height: 5, rotation: 0, occupied_cell_ids: [21], state: 1, level: 2, capacity: 4 },
            { instance_id: 3, facility_id: 6002001, module_type: 7, position_x: 16, position_y: 8, width: 5, height: 5, rotation: 0, occupied_cell_ids: [31], state: 1, level: 1, capacity: 4 },
            { instance_id: 4, facility_id: 7001001, module_type: 8, position_x: 9, position_y: 2, width: 3, height: 3, rotation: 0, occupied_cell_ids: [], state: 1, level: 1, capacity: 1200, feed_machine: { feed_count: 800, remaining_secs: 3600, status: 3 } },
            { instance_id: 5, facility_id: 8001001, module_type: 10, position_x: 2, position_y: 12, width: 4, height: 4, rotation: 0, occupied_cell_ids: [], state: 3, level: 1 },
            { instance_id: 6, facility_id: 11001001, module_type: 11, position_x: 8, position_y: 5, width: 2, height: 2, rotation: 0, occupied_cell_ids: [], state: 1, level: 1 },
        ],
    }, {
        level: 25,
        canActivateFacility: f => f.module_type === 10 && f.state === 3,
    });
    assert.equal(dto.facilities.length, 6);
    assert.deepEqual(dto.facilities.map(f => f.kind), ['main', 'coop', 'shed', 'grassMachine', 'lab', 'board']);
    assert.equal(dto.facilities[0].positionX, 2);
    assert.deepEqual(dto.facilities[0].occupiedCellIds, ['11', '12']);
    assert.equal(dto.facilities[3].feed.count, '800');
    assert.equal(dto.facilities[3].feed.status, 3);
    assert.equal(dto.facilities[4].canActivate, true);
    assert.equal(dto.facilities[4].active, false);
});

test('自家 facility.ranch 动物映射 stageScale、tier 封顶 scaleBp、grass、hazards、shelves', () => {
    const { buildRanchSceneDto } = loadSceneModule();
    const dto = buildRanchSceneDto({
        grid_width: 25,
        grid_height: 25,
        cells: [],
        facilities: [{
            instance_id: 101,
            facility_id: 6001001,
            module_type: 6,
            position_x: 10,
            position_y: 10,
            width: 5,
            height: 5,
            state: 1,
            level: 2,
            capacity: 4,
            ranch: {
                ranch_inst_id: 101,
                capacity: 4,
                animal_count: 2,
                grass: { amount: 500, empty_at_ms: 1900000000000 },
                hazards: [{ hazard_id: 901, hazard_type: 1 }, { hazard_id: 902, hazard_type: 2 }],
                shelves: [{ slot_index: 0, total_remain: 3, can_collect: true, can_steal: false }],
                animals: [
                    { ranch_inst_id: 101, animal_inst_id: 1, animal_id: 60001, stage: 3, can_deliver: true, mutation: { mutation_type: 0 } },
                    { ranch_inst_id: 101, animal_inst_id: 2, animal_id: 60002, stage: 4, can_harvest: true, mutation: { mutation_type: 1, tier: 3, scale_bp: 0 } },
                ],
            },
        }],
    });
    const coop = dto.facilities[0];
    assert.equal(coop.ranchInstId, '101');
    assert.deepEqual(JSON.parse(JSON.stringify(coop.grass)), { amount: '500', emptyAtMs: 1900000000000 });
    assert.equal(coop.hazards.length, 2);
    assert.equal(coop.shelves[0].canCollect, true);
    assert.equal(coop.animals[0].stageScale, 0.92);
    assert.equal(coop.animals[0].scaleBp, 10000);
    assert.equal(coop.animals[0].mutation, null);
    assert.equal(coop.animals[1].stageScale, 0.89);
    // tier 3 巨大上限封顶 14000
    assert.equal(coop.animals[1].scaleBp, 14000);
    assert.equal(coop.animals[1].mutation.scaleBp, 14000);
    assert.equal(coop.animals[1].name, '巨大鸭');
    assert.equal(coop.animals[1].image, 'img:2065002');
});

test('resolveAnimalAppearance 正确区分纯闪耀、双变异与 source_cub_id 兜底', () => {
    const { buildRanchSceneDto } = loadSceneModule();
    const dto = buildRanchSceneDto({
        grid_width: 25,
        grid_height: 25,
        cells: [],
        facilities: [{
            instance_id: 301,
            facility_id: 6001001,
            module_type: 6,
            position_x: 2,
            position_y: 2,
            width: 5,
            height: 5,
            state: 1,
            ranch: {
                ranch_inst_id: 301,
                animals: [
                    // 1. 纯闪耀（mutation_type=2, colorId=4 白晶 -> white），不能误判巨大也不能放大 1.5 倍
                    {
                        ranch_inst_id: 301,
                        animal_inst_id: 1,
                        animal_id: 60004,
                        stage: 3,
                        mutation: {
                            mutation_type: 2,
                            extra_mutations: [{ mutation_type: 2, shine: { series_id: 4, point: 8800, tier: 4 } }],
                        },
                    },
                    // 2. 主巨大（tier=2, scale_bp=20000 -> 封顶 13000）+ extra 闪耀（colorId=2 紫晶 -> purple, tier=3）
                    {
                        ranch_inst_id: 301,
                        animal_inst_id: 2,
                        animal_id: 60002,
                        stage: 4,
                        mutation: {
                            mutation_type: 1,
                            tier: 2,
                            scale_bp: 20000,
                            extra_mutations: [{ mutation_type: 2, shine: { series_id: 2, point: 6600, tier: 3 } }],
                        },
                    },
                    // 3. source_cub_id 命中闪耀幼崽但无 shine.series_id：isShine=true, colorId=0, variantSuffix=null
                    {
                        ranch_inst_id: 301,
                        animal_inst_id: 3,
                        animal_id: 60004,
                        stage: 2,
                        source_cub_id: 67004,
                        mutation: { mutation_type: 0 },
                    },
                ],
            },
        }],
    });
    const [pureShine, dual, cubFallback] = dto.facilities[0].animals;

    assert.equal(pureShine.appearance.isShine, true);
    assert.equal(pureShine.appearance.isGiant, false);
    assert.equal(pureShine.appearance.scaleBp, 10000);
    assert.equal(pureShine.scaleBp, 10000);
    assert.equal(pureShine.appearance.colorId, 4);
    assert.equal(pureShine.appearance.colorName, '白晶');
    assert.equal(pureShine.appearance.variantSuffix, 'white');
    assert.equal(pureShine.appearance.tier, 4);
    assert.equal(pureShine.appearance.tierName, '璀璨');
    assert.equal(pureShine.name, '闪耀兔');
    assert.equal(pureShine.image, 'img:2060004');

    assert.equal(dual.appearance.isGiant, true);
    assert.equal(dual.appearance.isShine, true);
    assert.equal(dual.appearance.scaleBp, 13000);
    assert.equal(dual.scaleBp, 13000);
    assert.equal(dual.appearance.colorId, 2);
    assert.equal(dual.appearance.variantSuffix, 'purple');
    assert.equal(dual.appearance.tier, 3);
    assert.equal(dual.appearance.tierName, '耀光');
    assert.equal(dual.name, '巨大闪耀鸭');
    assert.equal(dual.image, 'img:2065002');

    assert.equal(cubFallback.appearance.isShine, true);
    assert.equal(cubFallback.appearance.isGiant, false);
    assert.equal(cubFallback.appearance.colorId, 0);
    assert.equal(cubFallback.appearance.variantSuffix, null);
    assert.equal(cubFallback.scaleBp, 10000);
});

test('好友 ranches 与 ranch_decor 快照 walker 解析：is_placed 过滤、src_animal_id 提取、canClaimReward=false', () => {
    const { buildRanchSceneDto, normalizeShineWalkers } = loadSceneModule();
    const animalExtras = new Map([
        ['201:11', { stroked: false, canStroke: true }],
    ]);
    const dto = buildRanchSceneDto({
        grid_width: 25,
        grid_height: 25,
        cells: [],
        facilities: [
            { instance_id: 201, facility_id: 6001001, module_type: 6, position_x: 5, position_y: 5, width: 5, height: 5, state: 1, ranch: { ranch_inst_id: 201, animals: [], hazards: [], shelves: [] } },
            { instance_id: 202, facility_id: 6002001, module_type: 7, position_x: 12, position_y: 5, width: 5, height: 5, state: 1, ranch: { ranch_inst_id: 202, animals: [], hazards: [], shelves: [] } },
        ],
    }, {
        ranches: [{
            ranch_inst_id: 201,
            capacity: 5,
            animal_count: 1,
            animals: [{ ranch_inst_id: 201, animal_inst_id: 11, animal_id: 60002, stage: 4, mutation: { mutation_type: 1, scale_bp: 16200, strokable: true } }],
            hazards: [{ hazard_id: 501, hazard_type: 1 }],
            shelves: [{ slot_index: 1, total_remain: 2, can_collect: false, can_steal: true }],
        }],
        eligibleSteal: [{ ranchId: '201', slot: 1 }],
        animalExtras,
        ranchDecorSnapshot: {
            slot_limit: 3,
            decors: [
                { kind: 1, is_placed: false, entity_id: '9000', item_id: '26702', roaming_animal: { item: { id: '26702', item_detail: { ranch_product: { src_animal_id: 60002 } } } } },
                {
                    kind: 1,
                    is_placed: true,
                    entity_id: '9001',
                    item_id: '26703',
                    reward: { pending_count: 2, interval_ms: 14400000 },
                    roaming_animal: {
                        item: {
                            id: '26703',
                            count: '1',
                            item_detail: {
                                ranch_product: {
                                    src_animal_id: 60003,
                                    mutations: [{ mutation_type: 2, shine: { series_id: 2, point: 6000, tier: 3 } }],
                                },
                            },
                        },
                    },
                },
            ],
        },
    });
    assert.equal(dto.facilities[0].animals.length, 1);
    // 无 tier 时按默认 15000 上限封顶
    assert.equal(dto.facilities[0].animals[0].scaleBp, 15000);
    assert.equal(dto.facilities[0].animals[0].canStroke, true);
    assert.equal(dto.facilities[0].animals[0].stroked, false);
    assert.equal(dto.facilities[0].shelves[0].canSteal, true);
    assert.equal(dto.facilities[1].animals.length, 0);

    assert.equal(dto.shineWalkers.length, 1);
    assert.equal(dto.shineWalkers[0].key, 'entity:9001');
    assert.equal(dto.shineWalkers[0].animalId, 60003);
    assert.equal(dto.shineWalkers[0].colorId, 2);
    assert.equal(dto.shineWalkers[0].variantSuffix, 'purple');
    assert.equal(dto.shineWalkers[0].tier, 3);
    assert.equal(dto.shineWalkers[0].canClaimReward, false);
    assert.equal(dto.shineWalkers[0].stageScale, 0.88);

    const panelWalkers = normalizeShineWalkers([{ slot: 1, itemId: 26702, animalId: 60002, name: '黄金鸭', colorId: 1, tier: 4, score: 9100, pendingGifts: 1 }], 'panel');
    assert.equal(panelWalkers[0].key, 'panel:1');
    assert.equal(panelWalkers[0].canClaimReward, true);
    assert.equal(panelWalkers[0].variantSuffix, 'yellow');
    assert.equal(panelWalkers[0].colorName, '黄金');
    assert.equal(panelWalkers[0].stageScale, 0.89);
});

test('shineWalkers 区分 null 与空数组，缺省 homesteadCells 字段不抛错', () => {
    const { buildRanchSceneDto } = loadSceneModule();
    const dtoNull = buildRanchSceneDto({}, {});
    assert.equal(dtoNull.shineWalkers, null);
    assert.deepEqual(JSON.parse(JSON.stringify(dtoNull.cells)), []);
    assert.deepEqual(JSON.parse(JSON.stringify(dtoNull.facilities)), []);

    const dtoEmpty = buildRanchSceneDto(undefined, { shineWalkers: [] });
    assert.deepEqual(JSON.parse(JSON.stringify(dtoEmpty.shineWalkers)), []);
});

test('proto 字节往返：corepb.proto / animalpb.proto / ranchpb.proto 新增与修正字段无错位', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    for (const rel of [
        'core/src/proto/corepb.proto',
        'core/src/proto/animalpb.proto',
        'core/src/proto/ranchpb.proto',
        'core/src/gameConfig/ranch/MCAnimalShineSeries.json',
        'core/src/gameConfig/ranch/MCAnimalShine.json',
    ]) {
        assert.ok(fs.existsSync(path.join(repoRoot, rel)), `expected file: ${rel}`);
    }
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const root = types.RanchSceneData.root;

    // 1. corepb.RanchMutationPayload: shine 在 field 10，source 在 field 2
    const MutPayload = root.lookupType('corepb.RanchMutationPayload');
    const mutBytes = MutPayload.encode(MutPayload.fromObject({
        mutation_type: 2,
        source: 7,
        became_at_ms: 123456,
        shine: { series_id: 4, point: 8800, tier: 4, aura_attr_id: 2004, aura_bonus_bp: 100 },
    })).finish();
    const mutDec = MutPayload.toObject(MutPayload.decode(mutBytes));
    assert.equal(mutDec.mutation_type, 2);
    assert.equal(mutDec.source, 7);
    assert.equal(mutDec.shine.series_id, 4);
    assert.equal(mutDec.shine.point, 8800);
    assert.equal(mutDec.shine.tier, 4);

    // 2. animalpb.AnimalDetail + AnimalMutationView.extra_mutations
    const AnimalDetail = root.lookupType('gamepb.animalpb.AnimalDetail');
    const animalBytes = AnimalDetail.encode(AnimalDetail.fromObject({
        animal_id: 60002,
        is_dynamic_rare: true,
        source_cub_id: 67003,
        mutation: {
            mutation_type: 1,
            scale_bp: 16000,
            extra_mutations: [{
                mutation_type: 2,
                source: 0,
                became_at_ms: 1,
                shine: { series_id: 3, point: 5000, tier: 3 },
            }],
        },
    })).finish();
    const animalDec = AnimalDetail.toObject(AnimalDetail.decode(animalBytes));
    assert.equal(Number(animalDec.source_cub_id), 67003);
    assert.equal(animalDec.is_dynamic_rare, true);
    assert.equal(animalDec.mutation.extra_mutations[0].shine.series_id, 3);
    assert.equal(animalDec.mutation.extra_mutations[0].shine.point, 5000);

    // 3. EnterHomesteadReply 与 SceneData 嵌套 ranch_decor（官方 DecorItem 结构）全链路字节往返 + parseRanchDecorSnapshotWalkers
    const { parseRanchDecorSnapshotWalkers } = loadSceneModule();
    const sampleDecor = {
        slot_limit: 5,
        decors: [
            {
                kind: 1,
                is_placed: true,
                entity_id: '9001',
                item_uid: '55',
                item_id: '26702',
                reward: { pending_count: 2, max_count: 2, interval_ms: 14400000 },
                roaming_animal: {
                    item: {
                        id: '26702',
                        count: '1',
                        detail: {
                            animals: [
                                { item_id: '26702', animal_id: 60005, shine: { flag: 1, color: { color: 4, score: 8800, tier: 4 } } },
                            ],
                        },
                    },
                },
            },
            { kind: 1, is_placed: false, entity_id: '0', item_id: '26702' },
        ],
    };

    const enterBytes = types.RanchEnterHomesteadReply.encode(types.RanchEnterHomesteadReply.fromObject({
        ranch_decor: sampleDecor,
    })).finish();
    const enterDec = types.RanchEnterHomesteadReply.toObject(types.RanchEnterHomesteadReply.decode(enterBytes));
    const enterWalkers = parseRanchDecorSnapshotWalkers(enterDec.ranch_decor);
    assert.equal(enterWalkers.length, 1);
    assert.equal(enterWalkers[0].animalId, 60005);
    assert.equal(enterWalkers[0].colorId, 4);
    assert.equal(enterWalkers[0].colorName, '白晶');
    assert.equal(enterWalkers[0].variantSuffix, 'white');
    assert.equal(enterWalkers[0].tier, 4);
    assert.equal(enterWalkers[0].tierName, '璀璨');
    assert.equal(enterWalkers[0].score, 8800);
    assert.equal(enterWalkers[0].canClaimReward, false);
    assert.equal(enterWalkers[0].key, 'entity:9001');

    // 额外校验 60002 + color 1 -> variantSuffix='yellow' & stageScale=0.89
    const duckBytes = types.RanchSceneData.encode(types.RanchSceneData.fromObject({
        ranch_decor: {
            slot_limit: 5,
            decors: [{
                kind: 1,
                is_placed: true,
                entity_id: '9002',
                item_id: '26701',
                roaming_animal: {
                    item: {
                        id: '26701',
                        count: '1',
                        detail: {
                            animals: [
                                { item_id: '26701', animal_id: 60002, shine: { flag: 1, color: { color: 1, score: 9200, tier: 5 } } },
                            ],
                        },
                    },
                },
            }],
        },
    })).finish();
    const duckDec = types.RanchSceneData.toObject(types.RanchSceneData.decode(duckBytes));
    const duckWalkers = parseRanchDecorSnapshotWalkers(duckDec.ranch_decor);
    assert.equal(duckWalkers.length, 1);
    assert.equal(duckWalkers[0].animalId, 60002);
    assert.equal(duckWalkers[0].colorId, 1);
    assert.equal(duckWalkers[0].variantSuffix, 'yellow');
    assert.equal(duckWalkers[0].stageScale, 0.89);
    assert.equal(duckWalkers[0].canClaimReward, false);
});
