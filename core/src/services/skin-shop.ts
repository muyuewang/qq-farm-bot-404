/**
 * 场景装扮与宠物装扮商店。
 *
 * 数据来源：
 *   - gamepb.skinpb.SkinService.SkinsOwned     → 已拥有装扮（skin_id + slot_type）
 *   - gamepb.skinpb.SkinService.SkinsEquipped  → 各槽位当前装备
 *   - gamepb.skinpb.SkinService.Equip          → 装备/切换装扮（写操作）
 *   - gamepb.shoppb.ShopService.ShopInfo(3)    → 宠物商店商品（bought_num>0 表示已购）
 *   - gamepb.shoppb.ShopService.ShopInfo(4)    → 道具店，其中 type=18 为可购买的场景装扮
 *   - gamepb.shoppb.ShopService.BuyGoods       → 购买（写操作）
 *
 * 货币：回包只带 price 金额，币种由 Goods.json 的 price_id 决定：
 *   1001 金币 / 1002 点券 / 1004 钻石 / 1005 金豆豆。
 * 品质：ItemInfo.json 的 rarity(1-5) + rarity_color(十六进制)。
 * 只在 worker 线程调用（那里持有游戏连接）；主线程经 api_call 转发。
 */
export {};
const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { getItemById, getItemImageById, getShopGoodsById, getItemsByType } = require('../config/gameConfig');
const { toLong, toNum } = require('../utils/utils');
const { buildLedgerAttribution } = require('../utils/ledger-attribution');

const SHOP_SERVICE = 'gamepb.shoppb.ShopService';
const SKIN_SERVICE = 'gamepb.skinpb.SkinService';
const PET_SHOP_ID = 3;
const PROPS_SHOP_ID = 4;
/** 狗粮物品 ID，与 services/pets.ts 的 DOG_FOOD_DURATIONS 一一对应。 */
const DOG_FOOD_ITEM_IDS = new Set([90004, 90005, 90006]);
/** 狗粮若也在宠物店/道具店动态下发，作为商城清单的回退；只扫这两个已知存在的商店。 */
const DOG_FOOD_SHOP_IDS = [3, 4];
/** 背包中的场景装扮 type（ItemInfo.type） */
const DECOR_ITEM_TYPE = 18;
/** 宠物皮肤 / 犬只的 ItemInfo.type */
const PET_SKIN_ITEM_TYPE = 30;
const PET_DOG_ITEM_TYPE = 8;

function num(value: any): number {
    const parsed = Number(toNum(value));
    return Number.isFinite(parsed) ? parsed : 0;
}

const CURRENCY_META: Record<number, { name: string }> = {
    1001: { name: '金币' },
    1002: { name: '点券' },
    1004: { name: '钻石' },
    1005: { name: '金豆豆' },
    1007: { name: '牧场币' },
    1008: { name: '活动币' },
};

function currencyDto(priceId: number): any {
    const meta = CURRENCY_META[priceId] || { name: `货币 ${priceId}` };
    return {
        id: priceId,
        name: meta.name,
        image: priceId > 0 ? getItemImageById(priceId) : '',
    };
}

/** 币种取自 Goods.json 的 price_id：回包只带金额，不带币种。 */
function priceIdOf(goodsId: number): number {
    return num(getShopGoodsById(goodsId)?.price_id);
}

function rarityOf(itemId: number): { rarity: number; rarityColor: string } {
    const item = getItemById(itemId);
    const color = String(item?.rarity_color || '').trim();
    return {
        rarity: Math.max(0, num(item?.rarity)),
        rarityColor: /^[0-9a-fA-F]{6}$/.test(color) ? `#${color}` : '',
    };
}

/**
 * 从官方 desc 还原「来源 / 获取方式」。
 * 例：「【南瓜乐翻天】活动限定装扮…」→ source=南瓜乐翻天，acquire=活动限定。
 */
function activityMetaOf(item: any): { source: string; acquire: string; activityOnly: boolean } {
    const desc = String(item?.desc || '');
    // 【装扮】【商店】等是操作提示而非活动名，跳过，取第一个真正的活动括号。
    const noise = new Set(['装扮', '商店', '功能', '活动', '商城']);
    let source = '';
    for (const match of desc.matchAll(/【([^】]{1,20})】/g)) {
        const word = match[1].trim();
        if (word && !noise.has(word)) {
            source = word;
            break;
        }
    }
    let acquire = '';
    if (/SVIP/.test(desc)) acquire = 'SVIP 特权';
    else if (/联动/.test(desc)) acquire = '联动限定';
    else if (/活动限定/.test(desc)) acquire = '活动限定';
    else if (/活动获得/.test(desc)) acquire = '活动获得';
    else if (/限时/.test(desc)) acquire = '限时获取';
    else if (/商城/.test(desc)) acquire = '商城售卖';
    else if (/活动/.test(desc)) acquire = '活动获取';
    const activityOnly = /SVIP|联动|活动限定|活动获得|限时|萌宠活动/.test(desc);
    return { source, acquire, activityOnly };
}

/**
 * 活动限时获取的场景装扮：ItemInfo type=18 里带活动 / 限定 / SVIP / 联动描述的全部装扮，
 * 按活动来源分组下发。这些装扮既不在 SkinsOwned 也不在道具店在售列表里，
 * 只看这两处会完全看不到。owned/equipped/onSale 在调用处补齐。
 */
function buildActivityDecor(ownedIds: Set<number>, equippedIds: Set<number>, onSaleIds: Set<number>): any[] {
    const list: any[] = [];
    for (const item of getItemsByType(DECOR_ITEM_TYPE) || []) {
        const itemId = num(item?.id);
        if (!itemId) continue;
        const meta = activityMetaOf(item);
        if (!meta.acquire && !meta.source) continue;
        list.push({
            itemId,
            skinId: itemId,
            name: item?.name || `装扮 ${itemId}`,
            image: getItemImageById(itemId),
            ...rarityOf(itemId),
            source: meta.source,
            acquire: meta.acquire,
            activityOnly: meta.activityOnly,
            owned: ownedIds.has(itemId),
            equipped: equippedIds.has(itemId),
            onSale: onSaleIds.has(itemId),
            desc: String(item?.desc || ''),
        });
    }
    // 已拥有 / 在售优先，再按稀有度和 id 排，保证顺序稳定
    list.sort((a, b) => {
        const rank = (a.owned || a.onSale ? 0 : 1) - (b.owned || b.onSale ? 0 : 1);
        return rank || b.rarity - a.rarity || a.itemId - b.itemId;
    });
    return list;
}

/** 活动限时获取的宠物：ItemInfo type=30 狗皮肤与 type=8 犬只里带活动 / 联动 / 限时描述的条目。 */
function buildActivityPets(onSaleItemIds: Set<number>): any[] {
    const list: any[] = [];
    for (const item of [...(getItemsByType(PET_SKIN_ITEM_TYPE) || []), ...(getItemsByType(PET_DOG_ITEM_TYPE) || [])]) {
        const itemId = num(item?.id);
        if (!itemId || onSaleItemIds.has(itemId)) continue;
        const meta = activityMetaOf(item);
        if (!meta.acquire && !meta.source) continue;
        list.push({
            itemId,
            kind: num(item?.type) === PET_DOG_ITEM_TYPE ? 'dog' : 'skin',
            name: item?.name || `宠物 ${itemId}`,
            image: getItemImageById(itemId),
            ...rarityOf(itemId),
            source: meta.source,
            acquire: meta.acquire,
            activityOnly: meta.activityOnly,
            desc: String(item?.desc || ''),
        });
    }
    list.sort((a, b) => b.rarity - a.rarity || a.itemId - b.itemId);
    return list;
}

function effectivePrice(goods: any): number {
    const discount = num(goods?.discount_price);
    const start = num(goods?.discount_start_time);
    const end = num(goods?.discount_end_time);
    return discount > 0 && start > 0 && end > 0 ? discount : num(goods?.price);
}

function encode(typeName: string, payload: any): Buffer {
    const type = types[typeName];
    if (!type) throw new Error(`协议类型缺失: ${typeName}`);
    return Buffer.from(type.encode(type.create(payload)).finish());
}

function decode(typeName: string, buffer: Buffer): any {
    const type = types[typeName];
    if (!type) throw new Error(`协议类型缺失: ${typeName}`);
    return type.toObject(type.decode(buffer), {
        longs: String, bytes: String, defaults: false, arrays: true, objects: true,
    });
}

/** 场景装扮：已拥有 + 各槽位已装备 + 道具店里可购买的装扮商品 + 活动限时获取清单。 */
async function getDecorState(): Promise<any> {
    const ownedReply = decode('SkinsOwnedReply', (await sendMsgAsync(SKIN_SERVICE, 'SkinsOwned', encode('SkinsOwnedRequest', {}))).body);
    let equippedReply: any = null;
    try {
        equippedReply = decode('SkinsEquippedReply', (await sendMsgAsync(SKIN_SERVICE, 'SkinsEquipped', encode('SkinsEquippedRequest', {}))).body);
    } catch {
        // 装备回包失败不影响已拥有列表
    }

    const owned = (ownedReply.skins || []).map((skin: any) => {
        const id = num(skin.skin_id);
        const item = getItemById(id);
        return {
            skinId: id,
            slotType: num(skin.slot_type),
            name: item?.name || `装扮 ${id}`,
            image: getItemImageById(id),
            ...rarityOf(id),
            isNew: !!skin.is_new,
        };
    });
    const equipped = new Map<number, number>();
    for (const skin of equippedReply?.skins || []) equipped.set(num(skin.slot_type), num(skin.skin_id));

    const slots: Record<string, any[]> = {};
    for (const decor of owned) {
        const key = String(decor.slotType);
        (slots[key] ||= []).push({ ...decor, equipped: equipped.get(decor.slotType) === decor.skinId });
    }

    // 道具店 (shop 4) 里 type=18 的装扮 = 可购买清单
    let shopDecor: any[] = [];
    const onSaleDecorIds = new Set<number>();
    const ownedIds = new Set<number>(owned.map((row: any) => row.skinId));
    try {
        const reply = decode('ShopInfoReply', (await sendMsgAsync(SHOP_SERVICE, 'ShopInfo', encode('ShopInfoRequest', { shop_id: toLong(PROPS_SHOP_ID) }))).body);
        shopDecor = (reply.goods_list || []).map((goods: any) => {
            const itemId = num(goods.item_id);
            const item = getItemById(itemId);
            if (!item || num(item.type) !== DECOR_ITEM_TYPE) return null;
            onSaleDecorIds.add(itemId);
            const priceId = priceIdOf(num(goods.id));
            const price = effectivePrice(goods);
            return {
                goodsId: num(goods.id),
                itemId,
                skinId: itemId,
                name: item.name,
                image: getItemImageById(itemId),
                ...rarityOf(itemId),
                priceId,
                currency: priceId ? currencyDto(priceId) : null,
                price,
                originalPrice: price < num(goods.price) ? num(goods.price) : 0,
                bought: num(goods.bought_num),
                owned: ownedIds.has(itemId) || num(goods.bought_num) > 0 || !!goods.owned,
                unlocked: !!goods.unlocked,
                limitCount: num(goods.limit_count),
                conds: (goods.show_conds || []).map((cond: any) => ({ type: String(cond.type || ''), params: String(cond.params || '') })),
            };
        }).filter(Boolean);
    } catch {
        // 道具店读取失败不影响已拥有装扮
    }

    const equippedIds = new Set<number>(Array.from(equipped.values()).map((value: any) => num(value)));
    const activityDecor = buildActivityDecor(ownedIds, equippedIds, onSaleDecorIds);
    const activityGroups: Record<string, any[]> = {};
    for (const decor of activityDecor) {
        const key = decor.source || decor.acquire || '其他';
        (activityGroups[key] ||= []).push(decor);
    }

    return {
        owned,
        equipped: Array.from(equipped.entries()).map(([slotType, skinId]) => ({ slotType, skinId })),
        slots,
        shopDecor,
        activityDecor,
        activityGroups,
    };
}

function petGoodsDto(goods: any): any {
    const itemId = num(goods.item_id);
    const item = getItemById(itemId);
    const priceId = priceIdOf(num(goods.id));
    const price = effectivePrice(goods);
    const bought = num(goods.bought_num);
    return {
        id: num(goods.id),
        itemId,
        name: item?.name || `商品 ${itemId}`,
        image: getItemImageById(itemId),
        type: num(item?.type),
        ...rarityOf(itemId),
        priceId,
        currency: priceId ? currencyDto(priceId) : null,
        price,
        originalPrice: price < num(goods.price) ? num(goods.price) : 0,
        bought,
        owned: !!goods.owned || bought > 0,
        unlocked: !!goods.unlocked,
        limitCount: num(goods.limit_count),
        itemCount: num(goods.item_count),
    };
}

/** 宠物装扮：只返回在售时装（type=30）与活动限时宠物，不含犬只与食物。 */
async function getPetDecor(): Promise<any> {
    const reply = decode('ShopInfoReply', (await sendMsgAsync(SHOP_SERVICE, 'ShopInfo', encode('ShopInfoRequest', { shop_id: toLong(PET_SHOP_ID) }))).body);
    const goods = (reply.goods_list || []).map((entry: any) => petGoodsDto(entry));
    const skins = goods.filter((row: any) => row.type === PET_SKIN_ITEM_TYPE);
    const onSaleItemIds = new Set<number>(goods.map((row: any) => num(row.itemId)));
    const fashion = buildActivityPets(onSaleItemIds).filter((row: any) => row.kind === 'skin');
    return { shopId: PET_SHOP_ID, skins, fashion };
}

/** 宠物商店全量（犬只 / 时装 / 食物），供看护页与旅行页复用。 */
async function getPetShop(): Promise<any> {
    const reply = decode('ShopInfoReply', (await sendMsgAsync(SHOP_SERVICE, 'ShopInfo', encode('ShopInfoRequest', { shop_id: toLong(PET_SHOP_ID) }))).body);
    const goods = (reply.goods_list || []).map((entry: any) => petGoodsDto(entry));
    const onSaleItemIds = new Set<number>(goods.map((row: any) => num(row.itemId)));
    return {
        shopId: PET_SHOP_ID,
        goods,
        dogs: goods.filter((row: any) => row.type === PET_DOG_ITEM_TYPE),
        skins: goods.filter((row: any) => row.type === PET_SKIN_ITEM_TYPE),
        foods: goods.filter((row: any) => row.type === 9 || row.type === 38),
        activityPets: buildActivityPets(onSaleItemIds),
    };
}

/** 装备 / 切换场景装扮（写操作）。返回最新装备列表。 */
async function equipSkin(skinIdInput: unknown, slotTypeInput: unknown): Promise<any> {
    const skinId = num(skinIdInput);
    if (!skinId) throw new Error('缺少 skin_id');
    // 写前校验：确认该装扮确实已拥有，并用服务端给的槽位覆盖前端传值。
    const ownedReply = decode('SkinsOwnedReply', (await sendMsgAsync(SKIN_SERVICE, 'SkinsOwned', encode('SkinsOwnedRequest', {}))).body);
    const match = (ownedReply.skins || []).find((skin: any) => num(skin.skin_id) === skinId);
    if (!match) throw new Error('该装扮尚未拥有，无法装备');
    const slotType = num(match.slot_type) || num(slotTypeInput);
    if (!slotType) throw new Error('缺少 slot_type');
    await sendMsgAsync(SKIN_SERVICE, 'Equip', encode('EquipSkinRequest', { skin_id: toLong(skinId), slot_type: toLong(slotType) }));
    // EquipReply 的 skins 字段回包不稳定，写后主动读回 SkinsEquipped 保证状态准确。
    const fresh = decode('SkinsEquippedReply', (await sendMsgAsync(SKIN_SERVICE, 'SkinsEquipped', encode('SkinsEquippedRequest', {}))).body);
    return {
        equipped: (fresh.skins || []).map((skin: any) => ({ skinId: num(skin.skin_id), slotType: num(skin.slot_type) })),
    };
}

/**
 * 狗粮在售商品（自动化用，只读）。
 *
 * ShopInfo 回包只给金额，币种由官方 Goods 配置的 price_id 决定，所以这里把
 * currencyId 一并带出：调用方必须确认是 1001 金币才允许自动购买，
 * 静态表里查不到商品时 currencyId=0，一律不猜币种、不发写请求。
 */
async function getDogFoodShop(): Promise<any[]> {
    for (const shopId of DOG_FOOD_SHOP_IDS) {
        let reply: any;
        try {
            reply = decode('ShopInfoReply', (await sendMsgAsync(SHOP_SERVICE, 'ShopInfo', encode('ShopInfoRequest', { shop_id: toLong(shopId) }))).body);
        } catch { continue; }
        const offers: any[] = [];
        for (const g of (reply.goods_list || [])) {
            const itemId = num(g.item_id);
            if (!DOG_FOOD_ITEM_IDS.has(itemId)) continue;
            const discountActive = num(g.discount_price) > 0 && num(g.discount_start_time) > 0 && num(g.discount_end_time) > 0;
            offers.push({
                shopId,
                goodsId: num(g.id),
                itemId,
                itemCount: Math.max(1, num(g.item_count)),
                currencyId: priceIdOf(num(g.id)),
                price: discountActive ? num(g.discount_price) : num(g.price),
                unlocked: !!g.unlocked,
                limitCount: num(g.limit_count),
                bought: num(g.bought_num),
            });
        }
        if (offers.length) return offers;
    }
    return [];
}

/** 购买商品（写操作）。写前重新读商店，复核商品、价格与限购，防前端篡改。 */
async function buyShopGoods(shopIdInput: unknown, goodsIdInput: unknown, expectedPriceInput: unknown, countInput: unknown): Promise<any> {
    const shopId = num(shopIdInput);
    const goodsId = num(goodsIdInput);
    const expectedPrice = num(expectedPriceInput);
    const count = Math.max(1, num(countInput) || 1);
    if (!shopId || !goodsId) throw new Error('缺少 shop_id 或 goods_id');
    const reply = decode('ShopInfoReply', (await sendMsgAsync(SHOP_SERVICE, 'ShopInfo', encode('ShopInfoRequest', { shop_id: toLong(shopId) }))).body);
    const goods = (reply.goods_list || []).find((entry: any) => num(entry.id) === goodsId);
    if (!goods) throw new Error('商品已不在商店中，请刷新');
    if (!goods.unlocked) throw new Error('商品尚未解锁');
    const currentPrice = effectivePrice(goods);
    if (expectedPrice !== currentPrice) throw new Error('商品价格已变化，请刷新后重试');
    const limit = num(goods.limit_count);
    const bought = num(goods.bought_num);
    if (limit > 0 && bought + count > limit) throw new Error('超过限购数量');
    // 流水显式归因：装扮商店（宠物装扮/道具店装扮）带商品名、币种与金额；币种同样由 Goods.price_id 决定。
    const itemId = num(goods.item_id);
    const itemName = getItemById(itemId)?.name || `商品 #${goodsId}`;
    const currencyName = currencyDto(priceIdOf(goodsId)).name || '货币';
    const attribution = buildLedgerAttribution({
        domain: 'skin_shop',
        defaultSource: '装扮商店',
        action: 'buy',
        goodsId: itemId || goodsId,
        detail: `已购买「${itemName}」×${count}（${currencyName} ${currentPrice * count}）`,
        summaryAction: `购买「${itemName}」`,
        method: 'ShopService.BuyGoods',
        direction: 'out',
    });
    const buyReply = decode('BuyGoodsReply', (await sendMsgAsync(SHOP_SERVICE, 'BuyGoods', encode('BuyGoodsRequest', {
        goods_id: toLong(goodsId), num: toLong(count), price: toLong(currentPrice), auto_add: true,
    }), { ledgerAttribution: attribution })).body);
    return {
        goodsId,
        count,
        getItems: (buyReply.get_items || []).map((item: any) => {
            const id = num(item.id);
            return { id, count: num(item.count), name: getItemById(id)?.name || `物品 ${id}`, image: getItemImageById(id) };
        }),
        costItems: (buyReply.cost_items || []).map((item: any) => {
            const id = num(item.id);
            return { id, count: num(item.count), name: id ? currencyDto(id).name : `物品 ${id}` };
        }),
    };
}

module.exports = { getDecorState, getPetDecor, getPetShop, getDogFoodShop, equipSkin, buyShopGoods };
