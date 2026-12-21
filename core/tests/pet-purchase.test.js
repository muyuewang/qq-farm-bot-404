const assert = require('node:assert/strict');
const test = require('node:test');

const PETS_MODULE = '../dist/services/pets';

function mock(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

const BASE_DOGS = [
    { id: 90001, name: '田园犬', owned: 0, field_6: 0, level: 100 },
    { id: 90002, name: '牧羊犬', owned: 1, field_6: 0, level: 100 },
    { id: 90003, name: '斑点狗', owned: 1, field_6: 0, level: 100 },
    { id: 90011, name: '柯基', owned: 0, field_6: 0, level: 100 },
    { id: 90021, name: '护主犬', owned: 0, field_6: 0, level: 100 },
    { id: 90031, name: '比熊犬', owned: 1, field_6: 0, level: 100 },
];

const BASE_SHOP_DOGS = [
    { id: 13, itemId: 90002, name: '牧羊犬', priceId: 1001, price: 500000, originalPrice: 0, currency: { id: 1001, name: '金币', image: '' }, unlocked: true, limitCount: 1, bought: 1, itemCount: 1 },
    { id: 14, itemId: 90003, name: '斑点狗', priceId: 1001, price: 1000000, originalPrice: 0, currency: { id: 1001, name: '金币', image: '' }, unlocked: true, limitCount: 1, bought: 1, itemCount: 1 },
    { id: 90011, itemId: 90011, name: '柯基', priceId: 1005, price: 4800, originalPrice: 0, currency: { id: 1005, name: '金豆豆', image: '' }, unlocked: true, limitCount: 1, bought: 0, itemCount: 1 },
    // 钻石宠物商品不属于本次金币 / 金豆豆范围，报价列表必须过滤掉。
    { id: 90031, itemId: 90031, name: '比熊犬', priceId: 1004, price: 200, originalPrice: 0, currency: { id: 1004, name: '钻石', image: '' }, unlocked: true, limitCount: 1, bought: 0, itemCount: 1 },
];

function harness(options = {}) {
    const state = {
        dogs: (options.dogs || BASE_DOGS).map(dog => ({ ...dog })),
        bagItems: (options.bagItems || [{ id: 1001, count: 600000 }, { id: 1005, count: 5000 }]).map(item => ({ ...item })),
        shopDogs: (options.shopDogs || BASE_SHOP_DOGS).map(dog => ({ ...dog })),
        bagFailure: options.bagFailure === true,
        buyCalls: [],
    };

    mock('../dist/services/dog-skill-gifts', {
        getDogInfo: async () => ({
            dogs: state.dogs.map(dog => ({ ...dog })),
            current_dog_id: 0,
            protect_time: 0,
            max_protect_time: 2592000,
        }),
    });
    mock('../dist/services/warehouse', {
        getBag: async () => {
            if (state.bagFailure) throw new Error('bag unavailable');
            return { item_bag: { items: state.bagItems.map(item => ({ ...item })) } };
        },
        getBagItems: reply => reply?.item_bag?.items || reply?.items || [],
    });
    mock('../dist/services/skin-shop', {
        getPetShop: async () => ({
            shopId: 3,
            goods: [],
            dogs: state.shopDogs.map(dog => ({ ...dog })),
            skins: [],
            foods: [],
            activityPets: [],
        }),
        buyShopGoods: async (shopId, goodsId, expectedPrice, count) => {
            state.buyCalls.push({ shopId, goodsId, expectedPrice, count });
            const goods = state.shopDogs.find(entry => Number(entry.id) === Number(goodsId));
            if (goods) {
                goods.bought = Number(goods.bought || 0) + 1;
                state.bagItems.push({ id: goods.itemId, count: 1, uid: 999 });
            }
            return {
                goodsId,
                count,
                getItems: [{ id: goods?.itemId || 0, count: 1, name: goods?.name || '', image: '' }],
                costItems: [],
            };
        },
    });
    delete require.cache[require.resolve(PETS_MODULE)];
    return { service: require(PETS_MODULE), state };
}

test('宠物商店报价只返回金币 / 金豆豆犬只，并带背包余额', async () => {
    const h = harness();
    const result = await h.service.getPetPurchaseOffers();

    assert.deepEqual(result.offers.map(offer => offer.dogId), [90002, 90003, 90011]);
    assert.equal(result.offers.find(offer => offer.dogId === 90011).goodsId, 90011);
    assert.equal(result.offers.find(offer => offer.dogId === 90011).price, 4800);
    assert.equal(result.offers.find(offer => offer.dogId === 90011).priceId, 1005);
    assert.deepEqual(
        result.currencies.map(currency => [currency.id, currency.balance, currency.balanceKnown]),
        [[1001, 600000, true], [1005, 5000, true]],
    );
});

test('读取背包失败时余额保持未知，不伪造为 0', async () => {
    const h = harness({ bagFailure: true });
    const result = await h.service.getPetPurchaseOffers();

    assert.deepEqual(
        result.currencies.map(currency => [currency.id, currency.balance, currency.balanceKnown]),
        [[1001, null, false], [1005, null, false]],
    );
});

test('购买宠物卡：价格与限购复核通过后调用 BuyGoods，并刷新为可激活状态', async () => {
    const h = harness();
    const result = await h.service.purchasePet(90011, 90011, 4800);

    assert.deepEqual(h.state.buyCalls, [{ shopId: 3, goodsId: 90011, expectedPrice: 4800, count: 1 }]);
    assert.equal(result.dogId, 90011);
    assert.equal(result.pet.owned, false);
    assert.equal(result.pet.activatable, true);
});

test('已拥有或背包已有宠物卡时拒绝重复购买，且不发送 BuyGoods', async () => {
    const owned = harness({
        dogs: BASE_DOGS.map(dog => dog.id === 90011 ? { ...dog, owned: 1 } : dog),
    });
    await assert.rejects(owned.service.purchasePet(90011, 90011, 4800), /已拥有该宠物/);
    assert.equal(owned.state.buyCalls.length, 0);

    const hasCard = harness({
        bagItems: [{ id: 1001, count: 600000 }, { id: 1005, count: 5000 }, { id: 90011, count: 1, uid: 99 }],
    });
    await assert.rejects(hasCard.service.purchasePet(90011, 90011, 4800), /背包中已有该宠物的卡片/);
    assert.equal(hasCard.state.buyCalls.length, 0);
});

test('商品不匹配、非金币金豆豆、未解锁、达限购或价格漂移都拒绝购买', async () => {
    const wrongDog = harness();
    await assert.rejects(wrongDog.service.purchasePet(90011, 13, 500000), /商品与宠物不匹配/);
    assert.equal(wrongDog.state.buyCalls.length, 0);

    const diamond = harness({
        shopDogs: BASE_SHOP_DOGS.map(dog => dog.id === 90011 ? { ...dog, priceId: 1004, currency: { id: 1004, name: '钻石', image: '' } } : dog),
    });
    await assert.rejects(diamond.service.purchasePet(90011, 90011, 4800), /不是金币或金豆豆商品/);

    const locked = harness({
        shopDogs: BASE_SHOP_DOGS.map(dog => dog.id === 90011 ? { ...dog, unlocked: false } : dog),
    });
    await assert.rejects(locked.service.purchasePet(90011, 90011, 4800), /尚未解锁/);

    const soldOut = harness({
        shopDogs: BASE_SHOP_DOGS.map(dog => dog.id === 90011 ? { ...dog, bought: 1 } : dog),
    });
    await assert.rejects(soldOut.service.purchasePet(90011, 90011, 4800), /已达到限购数量/);

    const priceChanged = harness();
    await assert.rejects(priceChanged.service.purchasePet(90011, 90011, 4700), /商品价格已变化/);
    assert.equal(priceChanged.state.buyCalls.length, 0);
});

test('宠物获取条件按官方 Goods 配置写为金币 / 金豆豆', async () => {
    const h = harness();
    const snapshot = await h.service.getPetInfo();
    assert.equal(snapshot.dogs.find(dog => dog.id === 90002).obtainCondition, '宠物商店购买：500000 金币');
    assert.equal(snapshot.dogs.find(dog => dog.id === 90003).obtainCondition, '宠物商店购买：1000000 金币');
    assert.equal(snapshot.dogs.find(dog => dog.id === 90011).obtainCondition, '宠物商店购买：4800 金豆豆');
});
