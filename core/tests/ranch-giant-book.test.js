// 覆盖 core/src/services/ranch/giant-book-target.ts、core/src/services/ranch/book.ts 的官方判据与轻量图鉴读取。
// 策略规则与官方客户端证据见 docs/ranch-giant-book-automation.md。
const test = require('node:test');
const assert = require('node:assert/strict');

const { GIANT_SUPER_TIER, normalizeGiantBookState, isGiantSuperComplete, selectGiantBookTarget } = require('../dist/services/ranch/giant-book-target');

function loadBook({ reply, animals, mutations }) {
    const calls = [];
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    mock('services/ranch/transport', {
        rpc: async (route, input) => {
            calls.push({ route, input });
            return reply;
        },
        inScene: async work => work({}),
    });
    mock('services/ranch/model', {
        animalMap: new Map(animals),
        mutationMap: new Map(mutations),
        itemDto: item => ({ id: item.id, count: String(item.count ?? 0), name: '', image: '' }),
        quantity: value => value == null ? '0' : String(value),
        sumItems: items => items,
        signature: () => '',
        error: (code, message) => Object.assign(new Error(message), { code }),
    });
    const id = require.resolve('../dist/services/ranch/book');
    delete require.cache[id];
    return { book: require(id), calls };
}

test('巨大图鉴“巨无霸”只按官方客户端使用的 unlocked 与 tier 判定', () => {
    assert.equal(GIANT_SUPER_TIER, 4);
    assert.equal(isGiantSuperComplete(undefined), false);
    assert.equal(isGiantSuperComplete({ unlocked: false, tier: 4, tier_reached_mask: 8 }), false, '未解锁时不能被 tier 或 mask 误判');
    assert.equal(isGiantSuperComplete({ unlocked: true, tier: 1, tier_reached_mask: 0 }), false);
    assert.equal(isGiantSuperComplete({ unlocked: true, tier: 3, tier_reached_mask: 8 }), false, '官方页面只认当前展示档位');
    assert.equal(isGiantSuperComplete({ unlocked: true, tier: 4, tier_reached_mask: 0 }), true, 'tier=4 即使 mask 缺失也应完成');
    assert.deepEqual(normalizeGiantBookState({ unlocked: true, tier: 4 }), { unlocked: true, tier: 4, complete: true });
    assert.deepEqual(normalizeGiantBookState({ unlocked: false, tier: 4 }), { unlocked: false, tier: 0, complete: false });
});

test('巨大图鉴目标按官方 sort 推进，只返回当前可购买的金券同栏位幼崽', () => {
    const goods = [
        { id: '10004', available: true, price: { id: 1007, count: '2712' }, animal: { id: 60003, enable_flag: true, husbandry_type: '窝' } },
        { id: '10003', available: true, price: { id: 1007, count: '1080' }, animal: { id: 60002, enable_flag: true, husbandry_type: '窝' } },
        { id: '10009', available: true, price: { id: 1007, count: '10152' }, animal: { id: 70002, enable_flag: true, husbandry_type: '棚' } },
        { id: '10008', available: true, price: { id: 1007, count: '5640' }, animal: { id: 70001, enable_flag: true, husbandry_type: '棚' } },
        // 已售罄、非金券、配置禁用、类型不符的候选都必须排除。
        { id: '10005', available: false, price: { id: 1007, count: '4068' }, animal: { id: 60004, enable_flag: true, husbandry_type: '窝' } },
        { id: '10006', available: true, price: { id: 1001, count: '5640' }, animal: { id: 60005, enable_flag: true, husbandry_type: '窝' } },
        { id: '10007', available: true, price: { id: 1007, count: '6768' }, animal: { id: 60006, enable_flag: false, husbandry_type: '窝' } },
    ];
    const entries = [
        { animalId: 60003, fruitId: 2060003, sort: 1000003, complete: false },
        { animalId: 60002, fruitId: 2060002, sort: 1000002, complete: false },
        { animalId: 60004, fruitId: 2060004, sort: 1000004, complete: false },
        { animalId: 60005, fruitId: 2060005, sort: 1000005, complete: false },
        { animalId: 60006, fruitId: 2060006, sort: 1000006, complete: false },
        { animalId: 70001, fruitId: 2070001, sort: 1000007, complete: false },
        { animalId: 70002, fruitId: 2070002, sort: 1000008, complete: false },
    ];
    const coop = selectGiantBookTarget(entries, goods, 1);
    assert.equal(coop.entry.animalId, 60002, '优先官方巨大图鉴排序靠前的鸭，而不是商品数组里的鹅');
    assert.equal(coop.good.id, '10003');
    // 鸭当前不可购买时，不能卡在不可买目标上，应继续找下一个可买的未完成动物。
    const duckUnavailable = goods.map(good => good.id === '10003' ? { ...good, available: false } : good);
    assert.equal(selectGiantBookTarget(entries, duckUnavailable, 1).entry.animalId, 60003);
    // 把鸭标记完成后，应推进到鹅。
    const afterDuck = entries.map(entry => entry.animalId === 60002 ? { ...entry, complete: true } : entry);
    assert.equal(selectGiantBookTarget(afterDuck, goods, 1).entry.animalId, 60003);
    // 棚独立按自己的排序目标推进，不能被窝的排序或商品顺序干扰。
    assert.equal(selectGiantBookTarget(entries, goods, 2).entry.animalId, 70001);
    assert.equal(selectGiantBookTarget(entries.map(entry => ({ ...entry, complete: true })), goods, 1), null);
});

test('巨大图鉴轻量读取只调用一次 type=101 普通图鉴并归一化缺失 giant 为未完成', async () => {
    const animals = [
        [60002, { id: 60002, name: '鸭', product_item: { id: 2060002 } }],
        [60003, { id: 60003, name: '鹅', product_item: { id: 2060003 } }],
    ];
    const mutations = [[60002, { giant_product_item: 2065002 }], [60003, { giant_product_item: 2065003 }]];
    const { book, calls } = loadBook({
        animals,
        mutations,
        reply: {
            type: 101,
            list: [
                // 故意把鹅放前面，验证返回按 Illustrated.json.sort 排成鸭、鹅。
                { fruit_id: 2060003, giant: { unlocked: true, tier: 4, tier_reached_mask: 0 } },
                { fruit_id: 2060002 },
            ],
        },
    });
    const entries = await book.getGiantBookEntries();
    assert.deepEqual(calls, [{ route: 'book', input: { type: 101 } }], '自动点亮只读一次普通图鉴，不调用领奖或重量积分');
    assert.deepEqual(entries.map(entry => entry.animalId), [60002, 60003]);
    assert.deepEqual(entries.map(entry => entry.complete), [false, true], 'giant 子消息缺失按未点亮处理，tier=4 按官方判据完成');
    assert.equal(entries[0].giantTier, 0);
    assert.equal(entries[1].giantTier, 4);
});

test('巨大图鉴返回空列表时抛错，交由自动补栏跳过而不是回退购买', async () => {
    const { book } = loadBook({ animals: [], mutations: [], reply: { type: 101, list: [] } });
    await assert.rejects(() => book.getGiantBookEntries(), /牧场图鉴列表为空/);
});
