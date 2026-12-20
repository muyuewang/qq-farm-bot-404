const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const STATE_PATH = path.join(__dirname, '../dist/services/ranch/state.js');

/** 用固定依赖加载编译后的 state 模块，不进入真实牧场场景、不连接服务端。 */
function loadState() {
    const module = { exports: {} };
    const animalMap = new Map([
        [60002, { id: 60002, name: '鼹鼠', product_item: { id: 2060002 }, max_produce_count: 2 }],
    ]);
    const imports = {
        './friend-roster': { getRanchFriendList: async () => [] },
        './transport': { rpc: async () => ({}), inScene: work => work({}), isUnlocked: () => true },
        './model': {
            animalMap,
            mutationMap: new Map([[60002, { giant_product_item: 2065002 }]]),
            cubMap: new Map(),
            canMap: new Map(),
            facilityMap: new Map(),
            itemMap: new Map(),
            taskMap: new Map(),
            itemDto: item => ({ id: Number(item.id), count: String(item.count), name: `物品${item.id}`, image: `image:${item.id}` }),
            pendingOperationView: view => view,
            quantity: value => String(value ?? '0'),
            levelInfo: () => ({}),
            error: (code, message) => Object.assign(new Error(message), { code }),
        },
        '../../utils/utils': { getServerTimeSec: () => 1_800_000_000 },
        '../../utils/proto': { types: {} },
        '../../utils/network': { getUserState: () => ({ gid: 1 }) },
        '../career': { getCareerInfoOrNull: async () => null },
        '../automation-lock': { isAutomationTaskBusy: () => false },
    };
    vm.runInNewContext(fs.readFileSync(STATE_PATH, 'utf8'), {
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

function rawAnimal(overrides = {}) {
    return {
        ranch_inst_id: '101',
        animal_inst_id: 7,
        animal_id: 60002,
        slot_index: 0,
        stage: 4,
        produce_count: 2,
        can_harvest: false,
        can_deliver: false,
        can_feed: true,
        can_donate: true,
        limited_can_used: false,
        mutation: {},
        ...overrides,
    };
}

test('空的 mutation 子消息归一化为 null，普通动物不会显示巨大变异', () => {
    const { animalDto } = loadState();
    const dto = animalDto(rawAnimal({
        mutation: { mutation_type: 0, source: 0, weight_display_x10: 0, weight_final_x10: 0, tier: 0, strokable: false },
    }));
    assert.equal(dto.mutation, null);
    assert.equal(dto.name, '鼹鼠');
    assert.equal(dto.image, 'image:2060002');
});

test('mutation_type > 0 时才保留巨大变异详情并使用巨大产物图', () => {
    const { animalDto } = loadState();
    const dto = animalDto(rawAnimal({
        mutation: {
            mutation_type: 1,
            source: 2,
            weight_display_x10: 1234,
            weight_final_x10: 5678,
            tier: 3,
            strokable: true,
        },
    }));
    assert.equal(dto.name, '巨大鼹鼠');
    assert.equal(dto.image, 'image:2065002');
    assert.deepEqual(JSON.parse(JSON.stringify(dto.mutation)), {
        type: 1,
        source: 2,
        weightX10: 1234,
        finalWeightX10: 5678,
        tier: 3,
        canStroke: true,
    });
});

test('limited_can_used 透传为普通罐头已用布尔位，而不是对象或 undefined', () => {
    const { animalDto } = loadState();
    assert.equal(animalDto(rawAnimal({ limited_can_used: true })).limitedCanUsed, true);
    assert.equal(animalDto(rawAnimal({ limited_can_used: false })).limitedCanUsed, false);
    assert.equal(animalDto(rawAnimal({ limited_can_used: undefined })).limitedCanUsed, false);
});