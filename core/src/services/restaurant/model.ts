import restaurantLevelRows from '../../gameConfig/restaurant/RestaurantLevel.json';
import restaurantFurnitureRows from '../../gameConfig/restaurant/RestaurantFurniture.json';

export {};

const fs = require('node:fs');
const path = require('node:path');
const catalog = require('./catalog');
const { getServerTimeSec } = require('../../utils/utils');

function currentServerMs(): number {
    const sec = typeof getServerTimeSec === 'function' ? Number(getServerTimeSec()) : 0;
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : Date.now();
}

function num(value: any): number {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'object') {
        if (typeof value.toNumber === 'function') {
            try { return value.toNumber(); } catch { /* fallthrough */ }
        }
        if (typeof value.toString === 'function') return Number(value.toString()) || 0;
    }
    return Number(value) || 0;
}

function str(value: any): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && typeof value.toString === 'function') return value.toString();
    return String(value);
}

function tsMs(value: any): number {
    const n = num(value);
    if (n <= 0) return 0;
    return n < 100000000000 ? n * 1000 : n;
}

/** protobufjs 会把 map<int64, ...> 的键解成 8 字节哈希字符串；按十进制家具类型读取。 */
function int64MapValue(map: any, key: any): number {
    if (!map || typeof map !== 'object') return 0;
    const target = String(key);
    for (const [rawKey, rawValue] of Object.entries(map)) {
        if (rawKey === target) return num(rawValue);
        if (rawKey.length !== 8) continue;
        try {
            if (require('protobufjs').util.longFromHash(rawKey, false).toString() === target) return num(rawValue);
        } catch { /* 非法或非 int64 键 */ }
    }
    return 0;
}

const CUISINE_NAMES: Record<number, string> = catalog.cuisines || {};
const DISHES: Record<string, any> = catalog.dishes || {};
const ITEMS: Record<string, any> = catalog.items || {};
const FURNITURE: Record<string, any> = catalog.furniture || {};
const ROLE_NAMES: Record<number, string> = { 1: '厨师', 2: '服务员', 3: '安保' };
const RECIPE_STATUS_NAMES: Record<number, string> = { 0: '未掌握', 1: '待研发', 2: '已掌握', 3: '等级不足', 4: '研发中' };
const SOURCE_NAMES: Record<number, string> = { 1: '系统员工', 2: '好友候选', 3: '陌生人' };
const STAFF_STATE_NAMES: Record<number, string> = { 0: '未知', 1: '可雇佣', 2: '打工中', 3: '休息中' };
const HIRE_STATE_NAMES: Record<number, string> = { 0: '未知', 1: '可求职' };
const STUDY_STATUS_NAMES: Record<number, string> = { 0: '未知', 1: '偷师中', 2: '已完成', 3: '已结算' };
const STUDY_END_NAMES: Record<number, string> = {
    0: '—', 1: '到期结束', 2: '熟练度已满', 3: '已召回', 4: '菜系变更', 5: '被请离',
    6: '已研发', 7: '已放弃',
};
const FURNITURE_TYPE_CODES: Record<string, number> = {
    '桌椅': 1, '灶台': 2, '出餐台': 3, '地板': 4, '墙纸': 5, '门': 6,
    '学艺台': 7, '地毯': 8, '摆件': 9, '墙饰': 10, '招牌': 11,
};
const ITEM_ICONS: Record<string, string> = {
    '1001': '/restaurant-assets/items/1001.png',
    '1004': '/restaurant-assets/items/1004.png',
    '1034': '/restaurant-assets/items/1034.png',
    '1035': '/restaurant-assets/items/1035.png',
    '1036': '/restaurant-assets/items/1036.png',
    '1060': '/restaurant-assets/items/1060.svg',
    '1061': '/restaurant-assets/items/1061.svg',
    '1104': '/restaurant-assets/items/1104.png',
    '6020': '/restaurant-assets/items/6020.png',
    '6021': '/restaurant-assets/items/6021.png',
    '6022': '/restaurant-assets/items/6022.png',
    '6023': '/restaurant-assets/items/6023.png',
    '80041': '/restaurant-assets/items/80041.png',
    '80042': '/restaurant-assets/items/80042.png',
    '80043': '/restaurant-assets/items/80043.png',
    '101408': '/restaurant-assets/items/101408.svg',
    '101409': '/restaurant-assets/items/101408.svg',
    '101410': '/restaurant-assets/items/101408.svg',
    '101665': '/restaurant-assets/items/101665.svg',
    '101666': '/restaurant-assets/items/101665.svg',
    '101667': '/restaurant-assets/items/101665.svg',
    '101670': '/restaurant-assets/items/101665.svg',
    '101671': '/restaurant-assets/items/101665.svg',
    '390001': '/restaurant-assets/items/390001.png',
    '390002': '/restaurant-assets/items/390002.png',
    '390003': '/restaurant-assets/items/390003.png',
    '390004': '/restaurant-assets/items/390004.png',
    '390005': '/restaurant-assets/items/390005.png',
    '390006': '/restaurant-assets/items/390006.png',
};

// 仓库中已落盘的 146 张独立皮肤 PNG（与 web/public/restaurant-assets/furniture-manifest.json 同步，启动时再扫描目录自动合并新图）。
const EXISTING_SKIN_ICONS = new Set<string>([
    '180100010001', '180100010002', '180100010003', '180100010004', '180100010005',
    '180100010009', '180100010010', '180100010011', '180100010012', '180100010013', '180100010014', '180100010015',
    '180100010016', '180100010017', '180100010018',
    '180200010001', '180200010002', '180200010003', '180200010004', '180200010005',
    '180200010011', '180200010016', '180200010017', '180200010018', '180200010019', '180200010020', '180200010021',
    '180200010022', '180200010023', '180200010024',
    '180300010001', '180300010009', '180300010010', '180300010011', '180300010012', '180300010013', '180300010014',
    '180300010015', '180300010016', '180300010017', '180300010018',
    '180400010001', '180400010002', '180400010003', '180400010004', '180400010005', '180400010006',
    '180400010009', '180400010010', '180400010011',
    '180500010001', '180500010005', '180500010006', '180500010007', '180500010008', '180500010009', '180500010010',
    '180500010011',
    '180600010001', '180600010002', '180600010003', '180600010004', '180600010005', '180600010006', '180600010007',
    '180600010008', '180600010009', '180600010010', '180600010011',
    '180700010001', '180700010006', '180700010007', '180700010008', '180700010009', '180700010010', '180700010011',
    '180700010012', '180700010013', '180700010014', '180700010015',
    '180800010001', '180800020001', '180800080001', '180800090001', '180800100001', '180800110001', '180800120001',
    '180800130001', '180800140001', '180800150001', '180800160001', '180800170001', '180800180001', '180800190001',
    '180800200001', '180800210001', '180800220001', '180800230001', '180800240001', '180800250001', '180800260001',
    '180800270001',
    '180900030001', '180900040001', '180900050001', '180900060001', '180900070001', '180900080001', '180900120001',
    '180900130001', '180900140001', '180900150001', '180900160001', '180900170001', '180900180001', '180900190001',
    '180900200001', '180900210001', '180900220001', '180900230001', '180900240001',
    '181000010001', '181000090001', '181000120001', '181000130001', '181000140001', '181000150001', '181000160001',
    '181000170001', '181000180001', '181000190001', '181000200001', '181000210001', '181000220001', '181000230001',
    '181000240001', '181000250001', '181000260001', '181000270001', '181000280001', '181000290001', '181000300001',
    '181000310001', '181000320001',
    '181100010001', '181100010002',
]);
try {
    const furnitureDir = path.resolve(__dirname, '../../../../web/public/restaurant-assets/furniture');
    if (fs.existsSync(furnitureDir)) {
        for (const file of fs.readdirSync(furnitureDir)) {
            const match = /^(\d+)\.(?:png|webp|svg)$/i.exec(file);
            if (match && match[1].length > 8) EXISTING_SKIN_ICONS.add(match[1]);
        }
    }
} catch { /* 打包或只读环境沿用内置清单 */ }

const SKIN_THEME_PREFIXES = ['面包', '兔子', '星月', '青瓷', '藤编', '青木红砖', '玻璃', '粉绿', '不锈钢', '白花', '南洋', '深蓝', '棕色', '灰绿', '苔雾绿', '奶杏', '深绿', '湖蓝'];

function detectSkinTheme(name: string): string {
    const text = str(name).trim();
    if (!text || text.startsWith('基础') || text.startsWith('简易')) return '';
    return SKIN_THEME_PREFIXES.find(prefix => text.startsWith(prefix)) || '';
}

const RESTAURANT_LEVEL_TABLE: Map<number, number> = (() => {
    const map = new Map<number, number>();
    const rows = Array.isArray(restaurantLevelRows) ? restaurantLevelRows : [];
    for (const row of rows) {
        const lv = num((row as any)?.level);
        const exp = num((row as any)?.exp);
        if (lv > 0 && Number.isFinite(exp) && exp >= 0) map.set(lv, exp);
    }
    return map;
})();

const DIRECTION_NAME_TO_CODE: Record<string, number> = {
    '右上': 1,
    '右下': 2,
    '左下': 3,
    '左上': 4,
};

const FURNITURE_SPEC_MAP: Map<string, {
    gridWidth: number;
    gridHeight: number;
    defaultDirection: number;
    defaultDirectionName: string;
    directionMask: number;
    canDrag: boolean;
    placeLayer: number;
    defaultSkins: string[];
}> = (() => {
    const map = new Map();
    const rows = Array.isArray(restaurantFurnitureRows) ? restaurantFurnitureRows : [];
    for (const row of rows as any[]) {
        const id = str(row?.id);
        if (!id) continue;
        const dirName = str(row?.default_direction) || '右上';
        const defaultDirection = DIRECTION_NAME_TO_CODE[dirName] || 1;
        const maskRaw = row?.direction_mask;
        const directionMask = maskRaw === null || maskRaw === undefined
            ? (1 << (defaultDirection - 1))
            : num(maskRaw);
        const defaultSkins = str(row?.default_skins)
            .split(';')
            .map(s => s.trim())
            .filter(Boolean);
        map.set(id, {
            gridWidth: Math.max(1, num(row?.grid_size?.width) || 1),
            gridHeight: Math.max(1, num(row?.grid_size?.height) || 1),
            defaultDirection,
            defaultDirectionName: dirName,
            directionMask: directionMask || (1 << (defaultDirection - 1)),
            canDrag: row?.canDrag !== false,
            placeLayer: num(row?.place_layer),
            defaultSkins,
        });
    }
    return map;
})();

function resolveDefaultSkinId(baseId: any, level: number = 1): number {
    const key = str(baseId);
    if (!key) return 0;
    const spec = FURNITURE_SPEC_MAP.get(key);
    if (!spec || !spec.defaultSkins.length) return 0;
    const lv = Math.max(1, num(level) || 1);
    const idx = Math.min(spec.defaultSkins.length - 1, lv - 1);
    return num(spec.defaultSkins[idx]);
}

function computeRestaurantLevelProgress(level: number, totalExp: number): any {
    const lv = num(level);
    const exp = num(totalExp);
    const table = RESTAURANT_LEVEL_TABLE;
    if (!table.size || lv <= 0 || !table.has(lv)) {
        return {
            available: false,
            current: exp,
            needed: null,
            currentLevelExp: null,
            nextLevelExp: null,
            percent: null,
            maxLevel: false,
        };
    }
    const startExp = table.get(lv) || 0;
    const nextExp = table.get(lv + 1);
    if (nextExp === undefined || nextExp <= startExp) {
        return {
            available: true,
            current: Math.max(0, exp - startExp),
            needed: null,
            currentLevelExp: startExp,
            nextLevelExp: null,
            percent: 100,
            maxLevel: true,
        };
    }
    const needed = nextExp - startExp;
    const current = Math.max(0, Math.min(needed, exp - startExp));
    return {
        available: true,
        current,
        needed,
        currentLevelExp: startExp,
        nextLevelExp: nextExp,
        percent: Math.min(100, Math.max(0, Math.round(current / needed * 100))),
        maxLevel: false,
    };
}

function cuisineName(id: number): string {
    return CUISINE_NAMES[num(id)] || `菜系 ${id || '未选择'}`;
}
function dishInfo(id: number): any {
    const key = String(num(id));
    const meta = DISHES[key];
    if (!meta) {
        return {
            recipeId: num(id), name: num(id) ? `菜品 ${num(id)}` : '未上架',
            type: 'main', typeName: '主菜', cuisineId: 0, cuisineName: '—',
            level: 0, cond: '', price: 0, cost: 0, profit: 0, exp: 0, desc: '', ingredients: [],
            icon: `/restaurant-assets/dishes/${key}.png`, hasIcon: false,
        };
    }
    return {
        recipeId: num(id),
        name: meta.name,
        type: meta.type,
        typeName: meta.type === 'side' ? '配餐' : '主菜',
        cuisineId: num(meta.cuisineId),
        cuisineName: meta.cuisineId ? cuisineName(meta.cuisineId) : '通用配餐',
        level: num(meta.level),
        cond: meta.cond || '',
        price: num(meta.price),
        cost: num(meta.cost),
        profit: num(meta.profit),
        exp: num(meta.exp),
        desc: meta.desc || '',
        ingredients: Array.isArray(meta.ingredients) ? meta.ingredients : [],
        icon: `/restaurant-assets/dishes/${key}.png`,
        hasIcon: true,
    };
}
function dishName(id: number): string {
    const n = num(id);
    return n ? dishInfo(n).name : '未上架';
}
function itemName(id: number): string {
    const n = num(id);
    return ITEMS[String(n)]?.name || `道具 ${n}`;
}
function itemIcon(id: number): string {
    const n = num(id);
    if (!n) return '';
    const key = String(n);
    if (ITEM_ICONS[key]) return ITEM_ICONS[key];
    if (FURNITURE[key]) return furnitureInfo(key).icon;
    if (DISHES[key]) return `/restaurant-assets/dishes/${key}.png`;
    try {
        const gameConfig = require('../../config/gameConfig');
        if (typeof gameConfig.getItemImageById === 'function') {
            const img = str(gameConfig.getItemImageById(n));
            if (img) return img;
        }
    } catch { /* 单测或无 gameConfig 时跳过 */ }
    return '';
}
function furnitureInfo(id: any): any {
    const key = str(id);
    const meta = FURNITURE[key];
    if (!meta) {
        const spec = FURNITURE_SPEC_MAP.get(key);
        return {
            cfgId: key, baseId: key, name: '未知道具', type: '未知', typeCode: 0, category: '基础设施',
            score: 0, baseScore: 0, skinScore: 0, icon: `/restaurant-assets/furniture/${key}.png`, fallbackIcon: '', iconFallback: false, skinTheme: '', hasIcon: false,
            gridWidth: spec?.gridWidth || 1,
            gridHeight: spec?.gridHeight || 1,
            defaultDirection: spec?.defaultDirection || 1,
            defaultDirectionName: spec?.defaultDirectionName || '右上',
            directionMask: spec?.directionMask || 1,
            canDrag: spec ? spec.canDrag : true,
            placeLayer: spec?.placeLayer || 0,
        };
    }
    const baseId = str(meta.baseId) || key;
    const spec = FURNITURE_SPEC_MAP.get(baseId) || FURNITURE_SPEC_MAP.get(key);
    const name = str(ITEMS[key]?.name) || str(meta.type);
    const isSkinKey = key.length > 8 || Boolean(meta.skinId);
    const baseIcon = baseId ? `/restaurant-assets/furniture/${baseId}.png` : '';
    const hasDedicatedSkinIcon = !isSkinKey || EXISTING_SKIN_ICONS.has(key);
    const icon = hasDedicatedSkinIcon ? meta.icon : (baseIcon || meta.icon);
    const iconFallback = !hasDedicatedSkinIcon && Boolean(baseIcon);
    const baseScore = num(meta.score);
    const skinScore = num(meta.skinScore);
    return {
        cfgId: key,
        baseId,
        name,
        type: meta.type,
        typeCode: FURNITURE_TYPE_CODES[str(meta.type)] || 0,
        category: meta.category,
        score: baseScore + skinScore,
        baseScore,
        skinScore,
        icon,
        fallbackIcon: baseIcon,
        iconFallback,
        skinTheme: iconFallback ? detectSkinTheme(name) : '',
        hasIcon: Boolean(icon),
        gridWidth: spec?.gridWidth || 1,
        gridHeight: spec?.gridHeight || 1,
        defaultDirection: spec?.defaultDirection || 1,
        defaultDirectionName: spec?.defaultDirectionName || '右上',
        directionMask: spec?.directionMask || 1,
        canDrag: spec ? spec.canDrag : true,
        placeLayer: spec?.placeLayer || 0,
    };
}
function roleName(role: number): string {
    return ROLE_NAMES[num(role)] || `职位 ${num(role) || '未知'}`;
}
function recipeStatusName(status: number): string {
    return RECIPE_STATUS_NAMES[num(status)] || `状态 ${num(status) || '未知'}`;
}
function sourceName(type: number): string {
    return SOURCE_NAMES[num(type)] || `来源 ${num(type) || '未知'}`;
}
function staffStateName(state: number): string {
    return STAFF_STATE_NAMES[num(state)] || `状态 ${num(state) || '未知'}`;
}

// 官方 RSTRestaurantWaiter/Cook/Guard 配置里系统员工 avatar_id 为 101~117，
// avatar_url 为空；面板使用官方 NPC 卡通头像兜底，真实玩家仍优先走 avatar_url。
function npcAvatar(avatarId: number, cfgId: number = 0, name: string = ''): string {
    let seed = avatarId > 0 ? avatarId - 101 : Math.max(0, cfgId - 1);
    if (avatarId <= 0 && cfgId <= 1 && name) {
        seed = Array.from(name).reduce((sum, ch) => sum + ch.codePointAt(0)!, 0);
    }
    const index = ((seed % 6) + 6) % 6 + 1;
    return `/restaurant-assets/avatars/npc-${index}.png`;
}

function mapPerson(p: any): any {
    if (!p) return null;
    const avatarId = num(p.avatar_id);
    return {
        uid: str(p.gid),
        name: str(p.name),
        avatar: str(p.avatar_url),
        avatarId,
        npcAvatar: npcAvatar(avatarId),
        quality: 0,
        source: num(p.source),
        characterId: num(p.character_id),
    };
}

function mapBuff(b: any): any {
    if (!b) return null;
    return {
        type: num(b.type),
        grade: num(b.grade),
        effectValue: num(b.effect_value),
        dayStart: num(b.day_start),
        name: str(b.name) || `增益 #${num(b.type)}`,
        endTime: num(b.end_time),
        endTimeMs: tsMs(b.end_time),
        cfgId: num(b.cfg_id),
        scopeKind: num(b.scope_kind),
        scopeRole: num(b.scope_role),
    };
}
function mapBuffs(list: any): any[] {
    return (Array.isArray(list) ? list : []).map(mapBuff).filter(Boolean);
}

function mapEmployee(e: any): any {
    if (!e) return null;
    const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(e, key);
    if (!hasOwn('staff_id') && (hasOwn('employment_id') || hasOwn('shop') || hasOwn('expect_wage'))) return mapEmployment(e);
    const expireAt = num(e.end_at);
    const person = mapPerson(e.profile);
    if (person && !person.avatar && !person.avatarId) person.npcAvatar = npcAvatar(0, num(e.cfg_id), person.name);
    return {
        id: num(e.staff_id) || num(e.employment_id),
        person,
        name: person?.name || `员工 ${num(e.cfg_id) || num(e.staff_id) || ''}`.trim(),
        avatar: person?.avatar || person?.npcAvatar || '',
        role: num(e.job),
        roleName: roleName(e.job),
        expireAt,
        expireAtMs: tsMs(expireAt),
        expired: expireAt > 0 && tsMs(expireAt) < currentServerMs(),
        option: 0,
        staffCfgId: num(e.cfg_id),
        instanceId: str(e.staff_id),
        employmentId: str(e.employment_id),
        canChangeJob: e.can_change_job !== false,
        trustChecks: (e.trust_checks || []).map(mapTrustCheck).filter(Boolean),
        buffs: mapBuffs(e.buffs),
        quality: 0,
        sourceName: person ? sourceName(person.source) : '',
    };
}

function mapEmployment(e: any): any {
    if (!e) return null;
    const person = mapPerson(e.profile);
    const startSec = num(e.start_at);
    const endSec = num(e.end_at);
    return {
        employmentId: str(e.employment_id),
        person,
        name: person?.name || '员工',
        avatar: person?.avatar || person?.npcAvatar || '',
        shop: mapRestaurantBrief(e.shop),
        shopName: str(e.shop?.name),
        role: num(e.job),
        job: num(e.job),
        jobName: roleName(e.job),
        roleName: roleName(e.job),
        buffs: mapBuffs(e.buffs),
        specialty: mapBuffs(e.buffs).map((b: any) => b.name).join('、'),
        startAt: startSec,
        endAt: endSec,
        dayStart: startSec,
        dayEnd: endSec,
        startMs: tsMs(startSec),
        endMs: tsMs(endSec),
        expectWage: num(e.expect_wage),
        actualWage: num(e.actual_wage),
        settledWage: num(e.settled_wage),
        status: num(e.status),
        workSec: num(e.work_sec),
        reason: num(e.reason),
        trustChecks: (e.trust_checks || []).map(mapTrustCheck).filter(Boolean),
    };
}

function mapDishSlot(s: any, kindHint: number, unlockLevel: number = 0): any {
    const kind = num(s.slot_type) || kindHint;
    const dishId = num(s.dish_id);
    const dish = dishId ? dishInfo(dishId) : null;
    return {
        slotId: num(s.slot_id),
        active: !!s.unlocked && num(s.capacity) > 0,
        unlocked: !!s.unlocked,
        unlockLevel,
        kind,
        kindName: kind === 1 ? '主菜' : '配餐',
        dishId,
        dishName: dish?.name || '未上架',
        dishLevel: dish?.level || 0,
        dishIcon: dish?.icon || '',
        stock: num(s.remaining),
        stockKnown: s.remaining != null && Number.isSafeInteger(Number(s.remaining)) && Number(s.remaining) >= 0,
        maxStock: num(s.capacity),
    };
}

const SLOT_UNLOCK_LEVELS: Record<number, number[]> = {
    1: [1, 10, 30],
    2: [1, 20, 40],
};

function mapSlots(slots: any): any[] {
    if (!slots) return [];
    return [
        ...(slots.main_slot || []).map((s: any, index: number) => mapDishSlot(s, 1, SLOT_UNLOCK_LEVELS[1][index] || 0)),
        ...(slots.side_slot || []).map((s: any, index: number) => mapDishSlot(s, 2, SLOT_UNLOCK_LEVELS[2][index] || 0)),
    ].sort((a: any, b: any) => a.slotId - b.slotId);
}

function mapOrder(o: any): any {
    const endMs = num(o.checkout_at_ms);
    const main = dishInfo(o.main_dish_id);
    const side = dishInfo(o.side_dish_id);
    return {
        orderId: num(o.order_id),
        tableId: num(o.place_id),
        placeId: num(o.place_id),
        clientOrderId: num(o.client_order_id),
        mainDishId: num(o.main_dish_id),
        mainDishName: main.name,
        mainDishLevel: main.level,
        mainDishIcon: main.icon,
        sideDishId: num(o.side_dish_id),
        sideDishName: side.name,
        sideDishLevel: side.level,
        sideDishIcon: side.icon,
        startMs: num(o.created_at_ms),
        endMs,
        remainingSec: endMs > 0 ? Math.max(0, Math.ceil((endMs - Date.now()) / 1000)) : 0,
        guestSeq: 0,
    };
}

function mapDecor(d: any): any {
    return {
        score: num(d?.total_score),
        secondaryScore: num(d?.furniture_score) + num(d?.skin_score),
        furnitureScore: num(d?.furniture_score),
        expansionScore: num(d?.expansion_score),
        skinScore: num(d?.skin_score),
        level: num(d?.decor_level),
        nextLevelScore: num(d?.next_decor_level_score),
        buffs: (d?.buffs || []).map((b: any) => ({ type: num(b.type), effectValue: num(b.effect_value) })),
    };
}

function mapStats(s: any): any {
    return {
        tenThousand: num(s?.field_2),
        total: num(s?.field_3),
        count: num(s?.field_4),
        updatedAt: num(s?.field_1),
    };
}

function mapRecipeProgress(rp: any): any {
    if (!rp) return null;
    const research = rp.research_progress;
    const trial = rp.trial_progress;
    const startMs = num(research?.start_at_ms);
    const durationMs = num(research?.duration_ms);
    const endMs = num(research?.end_at_ms);
    const status = num(rp.recipe_state);
    const dishId = num(rp.dish_id);
    const dish = dishInfo(dishId);
    const isSide = dish.type === 'side';
    const mastered = isSide ? status !== 3 : status === 2;
    return {
        recipeId: dishId,
        name: dish.name,
        type: dish.type,
        typeName: dish.typeName,
        cuisineId: dish.cuisineId,
        cuisineName: dish.cuisineName,
        level: dish.level,
        requirementLevel: dish.level,
        profit: dish.profit,
        exp: dish.exp,
        price: dish.price,
        cost: dish.cost,
        desc: dish.desc,
        ingredients: dish.ingredients,
        icon: dish.icon,
        status,
        statusName: isSide ? (status === 3 ? '等级不足' : '可上架') : recipeStatusName(status),
        isSide,
        hasRedDot: !!rp.has_red_dot,
        learnSource: num(rp.learn_source),
        proficiency: num(rp.proficiency),
        proficiencyMax: isSide ? 0 : 4,
        seen: !!rp.researchable_red_dot_viewed,
        researchStartMs: startMs,
        researchDurationMs: durationMs,
        researchEndMs: endMs,
        researchRemainingSec: status === 4 && endMs > 0 ? Math.max(0, Math.ceil((endMs - Date.now()) / 1000)) : 0,
        trialProgress: trial ? {
            failCount: num(trial.fail_count),
            canReveal: !!trial.can_reveal,
            ingredientIds: (trial.ingredient_ids || []).map(num),
        } : { failCount: 0, canReveal: false, ingredientIds: [] },
        canResearch: !isSide && status === 1,
        canTrial: !isSide && status === 1,
        mastered,
        notMastered: !isSide && status === 0,
        levelLocked: status === 3,
    };
}

function mapRecipeOverview(reply: any): any {
    const rawMap = reply?.recipes || {};
    const mapped = new Map<number, any>();
    const conflicts = new Set<number>();
    for (const key of Object.keys(rawMap)) {
        const value = rawMap[key];
        if (!value) continue;
        // protobufjs uses 8-byte strings for int64 map keys. An inherited zero is not an explicit ID.
        const id = /^[1-9]\d*$/.test(key) ? Number(key)
            : key.length === 8 ? Number(require('protobufjs').util.longFromHash(key, false).toString()) : NaN;
        if (!Number.isSafeInteger(id) || id <= 0 || mapped.has(id) ||
            (Object.hasOwn(value, 'dish_id') && num(value.dish_id) !== id)) {
            conflicts.add(id);
            conflicts.add(num(value.dish_id));
            continue;
        }
        const recipe = mapRecipeProgress({ ...value, dish_id: id });
        if (!Object.hasOwn(value, 'recipe_state') || !Number.isInteger(value.recipe_state))
            recipe.notMastered = false;
        mapped.set(id, recipe);
    }
    for (const id of conflicts) mapped.delete(id);
    const recipes = Array.from(mapped.values());
    return {
        cuisineId: num(reply?.cuisine_id),
        cuisineChangesUsed: num(reply?.cuisine_changes_used),
        settings: {
            restockThresholdPermyriad: num(reply?.settings?.restock_threshold_permyriad),
            lowStockThresholdPermyriad: num(reply?.settings?.low_stock_threshold_permyriad),
        },
        recipes,
    };
}

function mapLayout(layout: any): any {
    if (!layout) return { layoutId: 0, name: '', active: false, hasSavedLayout: false, lastSaveAt: 0, version: 0, placements: [], covers: [] };
    return {
        layoutId: num(layout.layout_id),
        name: str(layout.name),
        active: !!layout.active,
        hasSavedLayout: !!layout.has_saved_layout,
        lastSaveAt: num(layout.last_save_at),
        version: num(layout.version),
        expansionLevel: 0,
        updatedSec: num(layout.last_save_at),
        placements: (layout.furnitures || []).map((f: any) => {
            const itemId = num(f.item_id);
            const skinId = num(f.skin?.skin_id);
            const level = num(f.level);
            const displaySkinId = skinId || resolveDefaultSkinId(itemId, level);
            const baseFurniture = furnitureInfo(itemId);
            const furniture = furnitureInfo(displaySkinId || itemId);
            return {
                instanceId: num(f.instance_id),
                furnitureCfgId: itemId,
                itemId,
                baseId: baseFurniture.baseId,
                skinId,
                displaySkinId,
                level,
                pos: {
                    category: num(f.placement?.zone_id),
                    zoneId: num(f.placement?.zone_id),
                    subcategory: num(f.placement?.position_x),
                    x: num(f.placement?.position_x),
                    y: num(f.placement?.position_y),
                    direction: num(f.placement?.direction),
                },
                uniqueKey: str(f.instance_id),
                furnitureName: furniture.name,
                furnitureType: furniture.type,
                furnitureTypeCode: baseFurniture.typeCode || furniture.typeCode,
                furnitureCategory: furniture.category,
                furnitureIcon: furniture.icon,
                fallbackIcon: furniture.fallbackIcon,
                iconFallback: furniture.iconFallback,
                skinTheme: furniture.skinTheme,
                hasIcon: furniture.hasIcon,
                gridWidth: baseFurniture.gridWidth,
                gridHeight: baseFurniture.gridHeight,
                defaultDirection: baseFurniture.defaultDirection,
                defaultDirectionName: baseFurniture.defaultDirectionName,
                directionMask: baseFurniture.directionMask,
                canDrag: baseFurniture.canDrag,
                placeLayer: baseFurniture.placeLayer,
            };
        }),
        covers: (layout.covers || []).map((c: any) => {
            const cellIds = (c.cell_ids || []).map(num).filter((v: number) => v > 0);
            return {
                itemId: num(c.item_id),
                cellCount: cellIds.length,
                cellIds,
            };
        }),
    };
}

function mapExpansion(e: any): any {
    return { x: num(e?.x), y: num(e?.y), count: num(e?.count) };
}

function mapBusinessForecast(f: any): any {
    if (!f) return null;
    return {
        sellOutAtMs: num(f.sell_out_at_ms),
        coinPerHour: num(f.coin_per_hour),
        expPerHour: num(f.exp_per_hour),
        ordersPerHour: num(f.orders_per_hour),
    };
}

function mapOfflineSettlement(raw: any): any {
    if (!raw || typeof raw !== 'object') return null;
    const offlineSeconds = num(raw.offline_seconds);
    const startedAtMs = num(raw.started_at_ms);
    const mainSoldCount = num(raw.main_sold_count);
    const sideSoldCount = num(raw.side_sold_count);
    const coin = num(raw.coin);
    const exp = num(raw.exp);
    if (offlineSeconds <= 0 && mainSoldCount <= 0 && sideSoldCount <= 0 && coin <= 0 && exp <= 0) {
        return null;
    }
    return {
        offlineSeconds,
        startedAtMs,
        mainSoldCount,
        sideSoldCount,
        coin,
        exp,
    };
}

function mapHireOption(o: any): any {
    const durationSec = num(o.hire_sec);
    return {
        optionId: num(o.tier_id),
        cost: num(o.wage),
        wage: num(o.wage),
        wagePresent: Object.hasOwn(o, 'wage') && /^\d+$/.test(String(o.wage)),
        durationSec,
        durationName: durationSec === 21600 ? '6 小时' : durationSec === 43200 ? '12 小时' : durationSec === 86400 ? '24 小时' : `${Math.round(durationSec / 3600)} 小时`,
    };
}

function mapRestaurantBrief(r: any): any {
    if (!r) return null;
    return {
        name: str(r.name),
        level: num(r.level),
        exp: num(r.exp),
        createdAtMs: tsMs(r.created_at),
        cuisineId: num(r.cuisine_id),
        characterId: num(r.character_id),
        buildLevel: num(r.build_level),
        decorLevel: num(r.build_level),
        decorScore: num(r.build_score),
        coin: num(r.coin),
    };
}

function mapCandidate(c: any): any {
    const person = mapPerson(c.target);
    if (person && !person.avatar && !person.avatarId) person.npcAvatar = npcAvatar(0, num(c.cfg_id), person.name);
    const state = num(c.state);
    const workingJob = num(c.working_job);
    const job = workingJob ? { role: workingJob, roleName: roleName(workingJob), specialty: mapBuffs(c.buffs).map((b: any) => b.name).join('、') } : null;
    const source = person?.source || (c.employer_shop || c.shop ? 2 : 1);
    const restaurant = mapRestaurantBrief(c.shop || c.employer_shop);
    const employerShop = mapRestaurantBrief(c.employer_shop);
    return {
        type: source,
        typeName: sourceName(source),
        staffCfgId: num(c.cfg_id),
        state,
        stateName: staffStateName(state),
        field8: state,
        availableUntil: num(c.end_at),
        availableUntilMs: tsMs(c.end_at),
        person,
        name: person?.name || (num(c.cfg_id) ? `员工 ${num(c.cfg_id)}` : '候选人'),
        avatar: person?.avatar || person?.npcAvatar || '',
        host: mapRestaurantBrief(c.shop),
        restaurant,
        employerShop,
        job,
        workingJob,
        buffs: mapBuffs(c.buffs),
        options: (c.hire_costs || []).map(mapHireOption),
        hireable: state === 1 && (source === 1 ? num(c.cfg_id) > 0 : Boolean(person?.uid && person.uid !== '0')),
    };
}

function mapItemChanges(list: any): any[] {
    if (!Array.isArray(list)) return [];
    return list.map((x: any) => {
        const id = num(x?.id ?? x?.item_id);
        const amount = num(x?.count ?? x?.amount);
        return { itemId: id, name: itemName(id), amount, amountText: String(amount), icon: itemIcon(id) };
    });
}

function mapFriends(): any[] {
    try {
        const list = require('../friend').getFriendsListCacheOnly();
        if (!Array.isArray(list)) return [];
        return list.map((f: any) => ({
            gid: String(f.gid || ''),
            name: str(f.name),
            avatarUrl: str(f.avatarUrl),
            level: num(f.level),
            closeFriendLevel: num(f.closeFriendLevel ?? f.closeFriend?.relationLevel),
        }));
    } catch {
        return [];
    }
}

function mapTask(entry: any, sourceGroup?: string): any {
    const taskId = num(entry?.id ?? entry?.task_id);
    const progress = num(entry?.progress);
    const target = num(entry?.total_progress ?? entry?.target);
    const isClaimed = !!entry?.is_claimed;
    const isUnlocked = !!entry?.is_unlocked;
    const params = Array.isArray(entry?.params) ? entry.params.map((value: any) => str(value)).filter(Boolean) : [];
    const idText = String(taskId);
    const groupName = sourceGroup === 'daily' || sourceGroup === '每日任务'
        ? '每日任务'
        : sourceGroup === 'growth' || sourceGroup === '成长任务'
            ? '成长任务'
            : idText.startsWith('6') ? '每日任务' : '成长任务';
    return {
        taskId,
        desc: str(entry?.desc),
        progress,
        target,
        totalProgress: target,
        params,
        isClaimed,
        isUnlocked,
        claimState: isClaimed ? 1 : 0,
        state: num(entry?.task_type),
        group: num(entry?.group),
        sort: 0,
        canClaim: isUnlocked && !isClaimed && target > 0 && progress >= target,
        completed: target > 0 && progress >= target,
        groupName,
        rewards: mapItemChanges(entry?.rewards || []),
        extraRewards: mapItemChanges(entry?.extra_rewards || []),
        shareMultiple: num(entry?.share_multiple),
    };
}

function mapTasks(root: any): any[] {
    const info = root?.task_info || root;
    if (!info) return [];
    const list: any[] = [];
    for (const entry of info.growth_tasks || []) list.push(mapTask(entry, '成长任务'));
    for (const entry of info.daily_tasks || []) list.push(mapTask(entry, '每日任务'));
    for (const entry of info.tasks || []) list.push(mapTask(entry));
    const tasks = list.filter((t: any) => /^[56]\d{5}$/.test(String(t.taskId)));
    const seen = new Set();
    return tasks.filter((t: any) => {
        if (seen.has(t.taskId)) return false;
        seen.add(t.taskId);
        return true;
    });
}

function mapBag(reply: any, bagType = 3, amounts?: Map<number, number>): any {
    const physical = Array.isArray(reply?.physical_items) ? reply.physical_items : [];
    const virtual = Array.isArray(reply?.virtual_items) ? reply.virtual_items : [];
    const mapItem = (x: any) => {
        const id = num(x.id ?? x.item_id);
        const meta = ITEMS[String(id)] || {};
        return {
            itemId: id,
            uid: str(x.uid),
            name: itemName(id),
            count: num(x.count),
            realCount: amounts && amounts.has(id) ? amounts.get(id) : num(x.count),
            locked: !!(x.locked || x.is_locked),
            desc: str(meta.desc),
            effectDesc: str(meta.effectDesc),
            canUse: num(meta.canUse) === 1,
            icon: itemIcon(id),
            tabId: num(x.tab_id),
        };
    };
    const physicalItems = physical.map(mapItem);
    const virtualItems = virtual.map(mapItem);
    const allItemsMap = new Map<number, any>();
    for (const item of [...physicalItems, ...virtualItems])
        allItemsMap.set(item.itemId, item);
    return {
        bagType: num(reply?.global_scene_id) || bagType,
        capacity: num(reply?.max_grid_num),
        usedSlots: num(reply?.curr_grid_num),
        items: physicalItems,
        virtualItems,
        allItems: Array.from(allItemsMap.values()),
    };
}

const MALL_SLOT_NAMES: Record<number, string> = {
    1: '礼包商店', 2: '月卡商店', 3: '充值商店', 4: 'QQ会员商城', 5: '限时商店',
    6: '牧场礼包商店', 7: '牧场限时商店', 8: '餐厅礼包商店', 9: '餐厅限时商店',
};
const MALL_RESTRICTION_NAMES: Record<number, string> = {
    1: '每日限购', 2: '每周限购', 3: '每月限购', 4: '永久限购',
};

function mallSceneSlotType(mallType: number): number {
    if (mallType === 8 || mallType === 9) return mallType;
    if (mallType === 1 || mallType === 6) return 8;
    if (mallType === 5 || mallType === 7) return 9;
    return 0;
}

function defaultRestaurantMallTabs(): any[] {
    return [
        { id: 8, mallType: 8, slotType: 8, name: MALL_SLOT_NAMES[8], order: 0 },
        { id: 9, mallType: 9, slotType: 9, name: MALL_SLOT_NAMES[9], order: 1 },
    ];
}

function mapMallProfiles(reply: any): any[] {
    const raw = Array.isArray(reply?.mall_profiles) ? reply.mall_profiles : [];
    const tabs: any[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < raw.length; i++) {
        const p = raw[i] || {};
        const mallType = num(p.mall_type);
        const slotType = mallSceneSlotType(mallType);
        if (!slotType || seen.has(slotType)) continue;
        seen.add(slotType);
        tabs.push({
            id: num(p.id),
            mallType,
            slotType,
            name: str(p.show_name) || MALL_SLOT_NAMES[slotType] || `商城 ${slotType}`,
            order: tabs.length,
        });
    }
    return tabs.length ? tabs : defaultRestaurantMallTabs();
}

function mapMallProduct(g: any, fallbackSlot: number = 0, balances: Map<number, number> | null = null): any {
    const productId = num(g?.goods_id ?? g?.id);
    const rewards = mapItemChanges(Array.isArray(g?.reward_items) ? g.reward_items : (Array.isArray(g?.items) ? g.items : []));
    const priceItem = g?.price || {};
    const currencyId = num(priceItem.id);
    const unitPrice = num(priceItem.count);
    const isFree = !!g?.is_free;
    const limitType = num(g?.purchase_limit?.limit_type ?? g?.restriction?.type);
    const limitCurrent = num(g?.purchase_limit?.bought_count ?? g?.restriction?.current_count);
    const limitMax = num(g?.purchase_limit?.limit_count ?? g?.restriction?.max_count);
    const remaining = limitType && limitMax > 0 ? Math.max(0, limitMax - limitCurrent) : null;
    const discountPrice = num(g?.discount_price);
    const discountStartMs = tsMs(g?.promotion_start_time ?? g?.discount_start_time);
    const discountEndMs = tsMs(g?.promotion_end_time ?? g?.discount_end_time);
    const saleEndMs = tsMs(g?.discount_end_time ?? g?.end_time);
    const now = Date.now();
    const hasDiscount = discountPrice > 0 && (discountEndMs > 0 || discountStartMs > 0) &&
        discountStartMs <= now && (!discountEndMs || now < discountEndMs);
    const priceCount = isFree ? 0 : (hasDiscount ? discountPrice : unitPrice);
    const shareRaw = g?.share || null;
    const share = shareRaw ? {
        shareId: num(shareRaw.share_id),
        freeCount: num(shareRaw.share_free_count),
        status: num(shareRaw.share_status),
        shareOnly: !!shareRaw.share_only,
        canReceive: num(shareRaw.share_status) === 2,
    } : null;
    const isOwned = !!g?.is_owned;
    const adOnly = !!g?.ad_only;
    const isAvailable = !!g?.is_available;
    const hasRestriction = limitType > 0 || limitMax > 0;
    let unavailableReason = '';
    if (remaining !== null && remaining <= 0) unavailableReason = '已达限购';
    else if (isOwned) unavailableReason = '已拥有';
    else if (share?.shareOnly && share.status !== 2) unavailableReason = '需先分享';
    else if (adOnly) unavailableReason = '需通过广告获取';
    else if (!isFree && balances && priceCount > 0) {
        // 货币余额取自仓库资产快照；面板的货币余额同源，仓库里没有该货币即视为余额为 0。
        const balance = num(balances.get(currencyId));
        if (balance < priceCount) unavailableReason = '余额不足';
    }
    // 不限购商品的 wire 会省略 field 8（is_available_purchase），解码默认 false 不能当作不可购买。
    if (!unavailableReason && !isAvailable && hasRestriction) unavailableReason = '暂不可购买';
    const canBuy = !unavailableReason && (isFree || priceCount >= 0);
    const discountText = str(g?.discount_text) || (hasDiscount && unitPrice > discountPrice && unitPrice > 0
        ? `${(discountPrice / unitPrice * 10).toFixed(1)}折` : '');
    const limitName = MALL_RESTRICTION_NAMES[limitType] || '';
    return {
        productId,
        id: productId,
        name: str(g?.name) || rewards.map((r: any) => r.name).join(' + ') || `商品 ${productId}`,
        // 商城 wire 中 field3 为 slot_type；旧 proto 把它命名成 goods_type，按当前请求的 slot 兜底最可靠。
        slotType: fallbackSlot || num(g?.slot_type) || num(g?.goods_type),
        // wire 中 field12 为 goods_type（旧 proto 名为 product_type）。
        goodsType: num(g?.product_type),
        rewards,
        price: {
            itemId: currencyId,
            name: itemName(currencyId),
            count: priceCount,
            unitPrice,
            originalPrice: unitPrice,
            icon: itemIcon(currencyId),
            isFree,
        },
        isFree,
        originalPrice: unitPrice,
        hasDiscount,
        discountText,
        discountPrice,
        discountStartMs,
        discountEndMs,
        saleEndMs,
        displayCountdown: !!g?.is_discounted || hasDiscount,
        limitType,
        limitName,
        limitCurrent,
        limitMax,
        remaining,
        restrictionText: limitType && limitMax > 0
            ? `${limitName || '限购'} ${limitCurrent}/${limitMax}`
            : (limitMax > 0 ? `${limitCurrent}/${limitMax}` : '不限购'),
        share,
        isOwned,
        adOnly,
        adId: num(g?.ad_id),
        pic: str(g?.pic),
        bgPic: str(g?.bg_pic),
        color: str(g?.color),
        available: canBuy,
        canBuy,
        unavailableReason,
        // 附加信息：当前货币余额与余额是否被仓库快照收录（不影响可购买判定）。
        balance: balances ? num(balances.get(currencyId)) : null,
        balanceKnown: !!balances && balances.has(currencyId),
    };
}

function mapMallList(reply: any, fallbackSlot: number = 0, balances: Map<number, number> | null = null): any {
    const raw = Array.isArray(reply?.goods_list) ? reply.goods_list : (Array.isArray(reply?.products) ? reply.products : []);
    const refreshSec = num(reply?.refresh_time ?? reply?.refresh_countdown);
    return {
        products: raw.map((g: any) => mapMallProduct(g, fallbackSlot, balances)).filter((p: any) => p.productId > 0),
        refreshSec,
        refreshAtMs: refreshSec > 0 ? Date.now() + (refreshSec + 2) * 1000 : 0,
    };
}

function mapStudyCandidate(c: any): any {
    const dishId = num(c.dish_id ?? c.recipe_id);
    const dish = dishInfo(dishId);
    const preview = c.preview || {};
    const tuition = preview.max_tuition ? mapItemChanges([preview.max_tuition])[0] : null;
    const planStudySec = num(preview.plan_study_sec);
    const expectedProficiency = num(preview.expected_proficiency);
    const proficiencyCap = num(c.proficiency_cap);
    return {
        recipeId: dishId,
        dishId,
        dish,
        level: dish.level,
        totalProficiency: num(c.total_proficiency),
        proficiencyCap,
        expectedProficiency,
        durationSec: planStudySec,
        rawDuration: planStudySec,
        mastery: proficiencyCap || expectedProficiency,
        cost: tuition,
        isMyCuisine: !!c.is_my_cuisine,
        savedCost: c.saved_cost ? mapItemChanges([c.saved_cost])[0] : null,
    };
}

function mapStudyDispatch(d: any, friends: any[] = []): any {
    const hostGid = str(d.host_gid);
    const host = friends.find((f: any) => String(f.gid) === hostGid);
    const dishId = num(d.dish_id);
    const dish = dishInfo(dishId);
    const elapsed = num(d.learned_sec);
    const duration = num(d.plan_study_sec);
    const status = num(d.state);
    const expected = num(d.expected_proficiency);
    const pending = num(d.pending_proficiency);
    const gained = num(d.gained_proficiency);
    return {
        dispatchId: Number.isSafeInteger(num(d.dispatch_id)) ? num(d.dispatch_id) : str(d.dispatch_id),
        status,
        statusName: STUDY_STATUS_NAMES[status] || `状态 ${status || '未知'}`,
        endReason: num(d.end_reason),
        endReasonName: STUDY_END_NAMES[num(d.end_reason)] || '',
        hostGid,
        hostName: host?.name || `好友 ${hostGid}`,
        hostType: num(d.host_type),
        recipeId: dishId,
        dish,
        startMs: num(d.start_at),
        elapsedSec: elapsed,
        durationSec: duration,
        remainingSec: status === 1 ? Math.max(0, duration - elapsed) : 0,
        masteryLevel: expected,
        gainedMastery: gained,
        pendingMastery: pending,
        expectedMastery: expected,
        targetMastery: expected || num(d.total_proficiency) || Math.max(1, num(d.expected_proficiency)),
        protectionEndAt: num(d.protection_end_at),
        recallReadyAt: num(d.recall_ready_at),
        tuition: d.tuition ? mapItemChanges([d.tuition])[0] : null,
        canRecall: status === 1,
        active: status === 1,
    };
}

function mapStudyCandidates(reply: any): any[] {
    return (reply?.candidates || []).map(mapStudyCandidate).filter((c: any) => c.recipeId > 0);
}

function mapHostLearners(reply: any): any[] {
    return (reply?.learners || []).map((entry: any) => {
        const l = entry?.learner || {};
        const person = mapPerson(l.profile);
        const dishId = num(l.dish_id);
        const dish = dishInfo(dishId);
        const tuition = entry?.payable_tuition ? mapItemChanges([entry.payable_tuition])[0] : null;
        return {
            gid: person?.uid || '',
            name: person?.name || '好友',
            avatar: person?.avatar || person?.npcAvatar || '',
            dishId,
            dishName: dish.name,
            dishLevel: dish.level,
            learnedSec: num(l.learned_sec),
            planStudySec: num(l.plan_study_sec),
            expectedProficiency: num(l.expected_proficiency),
            pendingProficiency: num(l.pending_proficiency),
            payableTuition: tuition,
            amount: tuition?.amount || 0,
            tuitionName: tuition?.name || '',
        };
    });
}

function mapHostTuition(reply: any): any {
    const earned = reply?.daily_tuition_earned ? mapItemChanges([reply.daily_tuition_earned])[0] : null;
    const cap = reply?.daily_tuition_cap ? mapItemChanges([reply.daily_tuition_cap])[0] : null;
    return { earned, cap };
}

function mapFurnitureItem(goods: any, reply: any, isSkin: boolean): any {
    const goodsId = num(goods?.id);
    const itemId = num(goods?.item_id);
    const furniture = furnitureInfo(itemId);
    const typeCode = furniture.typeCode;
    const limitMap = reply?.limit_by_furniture_type || {};
    const ownedMap = reply?.owned_by_furniture_type || {};
    const skinIds = (reply?.skin_ids || []).map(num);
    const conds = Array.isArray(goods?.conds) ? goods.conds : [];
    let unlockRestaurantLevel = 0;
    let unlockDecorLevel = 0;
    for (const cond of conds) {
        const t = num(cond?.type);
        const p = num(cond?.param);
        if (t === 7 && p > unlockRestaurantLevel) unlockRestaurantLevel = p;
        if (t === 8 && p > unlockDecorLevel) unlockDecorLevel = p;
    }
    const price = num(goods?.price);
    const discountPrice = num(goods?.discount_price);
    const typeLimit = int64MapValue(limitMap, typeCode);
    const typeOwned = int64MapValue(ownedMap, typeCode);
    const limit = isSkin ? (num(goods?.limit_count) || 1) : (typeLimit || num(goods?.limit_count));
    const owned = isSkin
        ? (skinIds.includes(itemId) || !!goods?.owned ? 1 : 0)
        : (typeOwned || (goods?.owned ? num(goods?.item_count) : 0));
    return {
        cfgId: goodsId,
        goodsId,
        price: discountPrice > 0 && discountPrice < price ? discountPrice : price,
        originalPrice: price,
        discountPrice,
        limit,
        goodsLimitCount: num(goods?.limit_count),
        typeLimit,
        owned,
        boughtNum: num(goods?.bought_num),
        itemCount: num(goods?.item_count),
        unlocked: !!goods?.unlocked || (isSkin && owned > 0),
        furnitureCfgId: itemId,
        baseId: furniture.baseId,
        category: furniture.category,
        name: furniture.name,
        score: furniture.score,
        baseScore: furniture.baseScore,
        skinScore: furniture.skinScore,
        furnitureType: furniture.type,
        furnitureTypeCode: typeCode,
        furnitureIcon: furniture.icon,
        fallbackIcon: furniture.fallbackIcon,
        iconFallback: furniture.iconFallback,
        skinTheme: furniture.skinTheme,
        hasIcon: furniture.hasIcon,
        gridWidth: furniture.gridWidth,
        gridHeight: furniture.gridHeight,
        defaultDirection: furniture.defaultDirection,
        defaultDirectionName: furniture.defaultDirectionName,
        directionMask: furniture.directionMask,
        canDrag: furniture.canDrag,
        placeLayer: furniture.placeLayer,
        isSkin,
        unlockDecorLevel,
        unlockRestaurantLevel,
        conds: conds.map((c: any) => ({ type: num(c.type), param: num(c.param) })),
    };
}

function mapCatalogBaseItem(itemId: number, reply: any): any {
    const furniture = furnitureInfo(itemId);
    const typeCode = furniture.typeCode;
    const typeLimit = int64MapValue(reply?.limit_by_furniture_type, typeCode);
    const typeOwned = int64MapValue(reply?.owned_by_furniture_type, typeCode);
    return {
        cfgId: 0,
        goodsId: 0,
        price: 0,
        originalPrice: 0,
        discountPrice: 0,
        limit: typeLimit,
        goodsLimitCount: 0,
        typeLimit,
        owned: typeOwned,
        boughtNum: 0,
        itemCount: 0,
        unlocked: typeOwned > 0,
        furnitureCfgId: itemId,
        baseId: furniture.baseId,
        category: furniture.category,
        name: furniture.name,
        score: furniture.score,
        baseScore: furniture.baseScore,
        skinScore: furniture.skinScore,
        furnitureType: furniture.type,
        furnitureTypeCode: typeCode,
        furnitureIcon: furniture.icon,
        fallbackIcon: furniture.fallbackIcon,
        iconFallback: furniture.iconFallback,
        skinTheme: furniture.skinTheme,
        hasIcon: furniture.hasIcon,
        gridWidth: furniture.gridWidth,
        gridHeight: furniture.gridHeight,
        defaultDirection: furniture.defaultDirection,
        defaultDirectionName: furniture.defaultDirectionName,
        directionMask: furniture.directionMask,
        canDrag: furniture.canDrag,
        placeLayer: furniture.placeLayer,
        isSkin: false,
        unlockDecorLevel: 0,
        unlockRestaurantLevel: 0,
        conds: [],
    };
}

function applyFurnitureAvailability(items: any[], reply: any, layoutPlacements: any[]): void {
    const placedInstanceIds = new Set<number>();
    const placedByType = new Map<number, number>();
    for (const p of layoutPlacements || []) {
        const instanceId = num(p?.instanceId ?? p?.instance_id ?? p?.uniqueKey);
        if (instanceId > 0) placedInstanceIds.add(instanceId);
        const rawTypeCode = num(p?.furnitureTypeCode);
        const typeCode = rawTypeCode || furnitureInfo(p?.skinId || p?.furnitureCfgId || p?.itemId).typeCode;
        if (typeCode > 0) placedByType.set(typeCode, (placedByType.get(typeCode) || 0) + 1);
    }

    const baseOwned = new Map<number, number>();
    const baseRemaining = new Map<number, number>();
    for (const f of reply?.furnitures || []) {
        const baseId = num(furnitureInfo(num(f?.skin?.skin_id) || num(f?.item_id)).baseId);
        if (!baseId) continue;
        baseOwned.set(baseId, (baseOwned.get(baseId) || 0) + 1);
        const instanceId = num(f?.instance_id);
        if (!(instanceId > 0 && placedInstanceIds.has(instanceId)))
            baseRemaining.set(baseId, (baseRemaining.get(baseId) || 0) + 1);
    }

    const baseItemCountByType = new Map<number, number>();
    for (const key of Object.keys(FURNITURE)) {
        if (FURNITURE[key]?.skinId) continue;
        const code = FURNITURE_TYPE_CODES[str(FURNITURE[key]?.type)] || 0;
        if (code > 0) baseItemCountByType.set(code, (baseItemCountByType.get(code) || 0) + 1);
    }

    for (const item of items) {
        if (item.isSkin) {
            item.ownedCount = item.owned > 0 ? 1 : 0;
            item.remaining = item.ownedCount;
            item.placedCount = 0;
            continue;
        }
        const baseId = num(item.baseId) || num(item.furnitureCfgId);
        let ownedCount = baseOwned.get(baseId) || 0;
        let remaining = baseRemaining.get(baseId) || 0;
        const typeCode = num(item.furnitureTypeCode);
        // 部分固定基础设施（墙纸/地板/门等）未必出现在 furnitures 实例列表中，按类型总数兜底。
        if (!ownedCount && item.owned > 0 && baseItemCountByType.get(typeCode) === 1) {
            ownedCount = num(item.owned);
            remaining = Math.max(0, ownedCount - (placedByType.get(typeCode) || 0));
        }
        item.ownedCount = ownedCount;
        item.remaining = Math.max(0, remaining);
        item.placedCount = Math.max(0, ownedCount - item.remaining);
    }
}

function mapBuildInventory(reply: any, layoutPlacements: any[] = []): any {
    const items: any[] = [];
    for (const goods of reply?.furniture_goods || []) {
        const mapped = mapFurnitureItem(goods, reply, false);
        if (mapped.furnitureCfgId > 0) items.push(mapped);
    }
    const seenSkins = new Set<number>();
    for (const goods of reply?.skin_goods || []) {
        const mapped = mapFurnitureItem(goods, reply, true);
        if (mapped.furnitureCfgId > 0) {
            seenSkins.add(mapped.furnitureCfgId);
            items.push(mapped);
        }
    }
    // 玩家已拥有（含默认基础皮肤、活动/爆单计划赠送的主题皮肤）但未出现在 skin_goods 商店列表的皮肤，
    // 同样需要出现在「换肤」目录中，否则装修面板里看不到已有皮肤。
    const ownedSkinIds = new Set<number>();
    for (const rawId of reply?.skin_ids || []) {
        const skinId = num(rawId);
        if (skinId > 0) ownedSkinIds.add(skinId);
    }
    for (const f of reply?.furnitures || []) {
        const skinId = num(f?.skin?.skin_id);
        if (skinId > 0) ownedSkinIds.add(skinId);
    }
    for (const skinId of ownedSkinIds) {
        if (seenSkins.has(skinId)) continue;
        seenSkins.add(skinId);
        const furniture = furnitureInfo(skinId);
        items.push({
            cfgId: skinId,
            goodsId: 0,
            price: 0,
            originalPrice: 0,
            discountPrice: 0,
            limit: 1,
            owned: 1,
            boughtNum: 0,
            itemCount: 1,
            unlocked: true,
            furnitureCfgId: skinId,
            baseId: furniture.baseId,
            category: furniture.category,
            name: furniture.name,
            score: furniture.score,
            baseScore: furniture.baseScore,
            skinScore: furniture.skinScore,
            furnitureType: furniture.type,
            furnitureTypeCode: furniture.typeCode,
            furnitureIcon: furniture.icon,
            fallbackIcon: furniture.fallbackIcon,
            iconFallback: furniture.iconFallback,
            skinTheme: furniture.skinTheme,
            hasIcon: furniture.hasIcon,
            gridWidth: furniture.gridWidth,
            gridHeight: furniture.gridHeight,
            defaultDirection: furniture.defaultDirection,
            defaultDirectionName: furniture.defaultDirectionName,
            directionMask: furniture.directionMask,
            canDrag: furniture.canDrag,
            placeLayer: furniture.placeLayer,
            isSkin: true,
            unlockDecorLevel: 0,
            unlockRestaurantLevel: 0,
            conds: [],
        });
    }
    // 家具商品表只含商店出售项；桌椅、灶台等固定基础设施需要从本地家具目录补齐。
    const representedBaseIds = new Set<number>();
    for (const item of items) {
        if (!item.isSkin) representedBaseIds.add(num(item.baseId) || num(item.furnitureCfgId));
    }
    const baseOwnedIds = new Set<number>();
    for (const f of reply?.furnitures || []) {
        const baseId = num(furnitureInfo(num(f?.skin?.skin_id) || num(f?.item_id)).baseId);
        if (baseId) baseOwnedIds.add(baseId);
    }
    for (const key of Object.keys(FURNITURE)) {
        const meta = FURNITURE[key];
        if (!meta || meta.skinId) continue;
        const baseId = num(key);
        if (!baseId || representedBaseIds.has(baseId)) continue;
        if (str(meta.category) !== '基础设施' && !baseOwnedIds.has(baseId)) continue;
        const added = mapCatalogBaseItem(baseId, reply);
        if (added.furnitureCfgId > 0) {
            items.push(added);
            representedBaseIds.add(baseId);
        }
    }
    const seen = new Set();
    const deduped = items.filter((x: any) => {
        const key = `${x.isSkin ? 's' : 'f'}:${x.cfgId}:${x.furnitureCfgId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    applyFurnitureAvailability(deduped, reply, layoutPlacements);
    const categories = ['全部', '基础设施', '摆件', '墙饰', '地毯'];
    for (const item of deduped) {
        if (item.category && !categories.includes(item.category)) categories.push(item.category);
    }
    return {
        owned: (reply?.furnitures || []).map((f: any) => {
            const itemId = num(f.item_id);
            const skinId = num(f.skin?.skin_id);
            const level = num(f.level);
            const displaySkinId = skinId || resolveDefaultSkinId(itemId, level);
            return {
                instanceId: num(f.instance_id),
                furnitureCfgId: itemId,
                itemId,
                skinId,
                displaySkinId,
                level,
                ...furnitureInfo(displaySkinId || itemId),
            };
        }),
        ownedSkinIds: Array.from(ownedSkinIds),
        items: deduped,
        categories,
    };
}

function mapFurnitureLimits(reply: any): any[] {
    return (reply?.limits || []).map((entry: any) => ({
        decorLevel: num(entry?.level),
        limits: (entry?.limit || []).map((x: any) => ({ category: num(x.type), type: num(x.type), limit: num(x.count) })),
    }));
}

function mapDecorRewards(reply: any): Array<{ level: number; requiredScore: number; buffs: Array<{ type: number; effectValue: number }> }> {
    return (reply?.levels || [])
        .map((entry: any) => ({
            level: num(entry?.level),
            requiredScore: num(entry?.required_score),
            buffs: (entry?.buffs || []).map((b: any) => ({ type: num(b?.type), effectValue: num(b?.effect_value) })),
        }))
        .filter((row: any) => row.level > 0)
        .sort((a: any, b: any) => a.level - b.level);
}

function mapDecorChange(preview: any): any {
    if (!preview) return null;
    return {
        oldScore: num(preview.before_total),
        newScore: num(preview.after_total),
        oldDecorLevel: num(preview.before_build_level),
        newDecorLevel: num(preview.after_build_level),
        beforeBuffs: (preview.before_buffs || []).map((b: any) => ({ type: num(b.type), effectValue: num(b.effect_value) })),
        afterBuffs: (preview.after_buffs || []).map((b: any) => ({ type: num(b.type), effectValue: num(b.effect_value) })),
    };
}

function mapLayoutPreview(reply: any): any {
    const costs = mapItemChanges(reply?.costs || []);
    return {
        placements: (reply?.change?.added || []).map((p: any) => {
            const itemId = num(p.item_id);
            const skinId = num(p.skin?.skin_id);
            const level = num(p.level);
            const displaySkinId = skinId || resolveDefaultSkinId(itemId, level);
            const info = furnitureInfo(displaySkinId || itemId);
            return {
                instanceId: num(p.instance_id),
                furnitureCfgId: itemId,
                skinId,
                displaySkinId,
                level,
                pos: {
                    zoneId: num(p.placement?.zone_id),
                    x: num(p.placement?.position_x),
                    y: num(p.placement?.position_y),
                    direction: num(p.placement?.direction),
                },
                ...info,
            };
        }),
        costs,
        cost: costs[0] || null,
        decorChange: mapDecorChange(reply?.score_preview),
    };
}

function mapTrash(t: any): any {
    const itemId = num(t?.item?.id);
    return {
        trashId: num(t?.trash_id),
        placerGid: str(t?.placer_gid),
        appearanceId: num(t?.appearance_id),
        itemId,
        itemName: itemId ? itemName(itemId) : '',
        itemCount: num(t?.item?.count),
    };
}

function mapSocial(s: any): any {
    if (!s) return { trashes: [], socialItems: [], canCleanTrash: false, moochStatus: null };
    return {
        moochStatus: s.mooch_status ? {
            enabled: !!s.mooch_status.enabled,
            canMooch: !!s.mooch_status.can_mooch,
            nextMoochAtMs: num(s.mooch_status.next_mooch_at_ms),
            blockReason: num(s.mooch_status.block_reason),
            stageId: num(s.mooch_status.stage_id),
        } : null,
        trashes: (s.trashes || []).map(mapTrash),
        socialItems: (s.social_items || []).map((x: any) => ({
            instanceId: num(x.instance_id),
            itemId: num(x.item_id),
            placerGid: str(x.placer_gid),
            expiresAt: num(x.expires_at),
            useConfigId: num(x.use_config_id),
            x: num(x.x),
            y: num(x.y),
            placerAvatarUrl: str(x.placer_avatar_url),
        })),
        canCleanTrash: !!s.can_clean_trash,
    };
}

function mapLearners(list: any): any[] {
    return (list || []).map((l: any) => {
        const person = mapPerson(l.profile);
        const dishId = num(l.dish_id);
        const dish = dishInfo(dishId);
        return {
            gid: person?.uid || '',
            name: person?.name || '好友',
            avatar: person?.avatar || person?.npcAvatar || '',
            characterId: person?.characterId || num(l.profile?.character_id),
            source: person?.source ?? num(l.profile?.source),
            dispatchId: num(l.dispatch_id),
            dishId,
            dishName: dish.name,
            dishLevel: dish.level,
            learnedSec: num(l.learned_sec),
            planStudySec: num(l.plan_study_sec),
            protectionEndAt: num(l.protection_end_at),
            exposeThreshold: num(l.expose_threshold),
            exposerGids: (Array.isArray(l.exposer_gids) ? l.exposer_gids : []).map(str).filter(Boolean),
            expectedProficiency: num(l.expected_proficiency),
            pendingProficiency: num(l.pending_proficiency),
            canExpose: !!l.can_expose,
        };
    });
}

function mapRestaurant(raw: any): any {
    const profile = raw?.profile || {};
    const level = num(profile.level);
    const exp = num(profile.exp);
    return {
        status: num(raw?.status),
        info: {
            name: str(profile.name),
            level,
            exp,
            levelProgress: computeRestaurantLevelProgress(level, exp),
            createdAtMs: tsMs(profile.created_at),
            avatar: num(profile.character_id),
            characterId: num(profile.character_id),
        },
        cuisineId: 0,
        cuisineName: '',
        decor: mapDecor(raw?.score),
        stats: { tenThousand: 0, total: 0, count: 0, updatedAt: 0 },
        layout: mapLayout(raw?.layout),
        expansion: mapExpansion(raw?.expansion),
        employees: (raw?.staffs || []).map(mapEmployee).filter(Boolean),
        slots: mapSlots(raw?.dish_slots),
        orders: (raw?.open_orders || []).map(mapOrder),
        offlineSettlement: mapOfflineSettlement(raw?.offline_settlement),
        businessForecast: mapBusinessForecast(raw?.business_forecast),
        learners: mapLearners(raw?.learners),
        social: mapSocial(raw?.social),
    };
}

function mapVisitor(view: any): any {
    const brief = view?.brief;
    const score = view?.score;
    return {
        info: {
            name: str(brief?.name),
            level: num(brief?.level),
            exp: num(brief?.exp),
            createdAtMs: tsMs(brief?.created_at),
            avatar: num(brief?.character_id),
            characterId: num(brief?.character_id),
            buildLevel: num(brief?.build_level),
            buildScore: num(brief?.build_score),
            coin: num(brief?.coin),
        },
        cuisineId: num(brief?.cuisine_id),
        cuisineName: cuisineName(num(brief?.cuisine_id)),
        decor: {
            score: num(score?.total_score || brief?.build_score),
            level: num(score?.decor_level || brief?.build_level),
            nextLevelScore: 0,
            buffs: (score?.buffs || []).map((b: any) => ({ type: num(b.type), effectValue: num(b.effect_value) })),
        },
        employees: (view?.staffs || []).map(mapEmployee).filter(Boolean),
        slots: mapSlots(view?.dish_slots),
        layout: mapLayout(view?.layout),
        expansion: mapExpansion(view?.expansion),
        learners: mapLearners(view?.learners),
        social: mapSocial(view?.social),
        businessForecast: mapBusinessForecast(view?.business_forecast),
        studyCandidates: [],
    };
}

function mapTrustCheckResult(result: any): any {
    if (!result || typeof result !== 'object') return null;
    return {
        senderWin: num(result.sender_win),
        senderLose: num(result.sender_lose),
        receiverWin: num(result.receiver_win),
        receiverLose: num(result.receiver_lose),
    };
}

function mapTrustCheck(c: any): any {
    if (!c) return null;
    return {
        checkId: str(c.check_id),
        startedAt: num(c.started_at),
        deadlineAt: num(c.deadline_at),
        deadlineMs: tsMs(c.deadline_at),
        senderOption: num(c.sender_option),
        receiverOption: num(c.receiver_option),
        byTimeout: !!c.by_timeout,
        nextAction: num(c.next_action),
        hasUnreadResult: !!c.has_unread_result,
        costItem: c.cost_item ? mapItemChanges([c.cost_item])[0] : null,
        result: mapTrustCheckResult(c.result),
        outcomes: (c.outcomes || []).map((o: any) => ({
            senderOption: num(o.sender_option),
            receiverOption: num(o.receiver_option),
            result: mapTrustCheckResult(o.result),
        })),
    };
}

function mapEmploymentRecords(reply: any): any[] {
    return (reply?.records || []).map((r: any) => {
        const person = mapPerson(r.profile);
        return {
            employmentId: str(r.employment_id),
            person,
            name: person?.name || '员工',
            avatar: person?.avatar || person?.npcAvatar || '',
            role: num(r.job),
            job: num(r.job),
            roleName: roleName(r.job),
            startAt: num(r.start_at),
            endAt: num(r.end_at),
            startMs: tsMs(r.start_at),
            endMs: tsMs(r.end_at),
            workSec: num(r.work_sec),
            reason: num(r.reason),
            baseWage: num(r.base_wage),
            employeeBase: num(r.employee_base),
            employeePenalty: num(r.employee_penalty),
            employeeFinal: num(r.employee_final),
            employerRefund: num(r.employer_refund),
            trustChecks: (r.trust_checks || []).map(mapTrustCheck).filter(Boolean),
            claimableRewards: mapItemChanges(r.claimable_rewards || []),
            claimedAt: num(r.claimed_at),
        };
    });
}

function flattenActivities(reply: any): any[] {
    const result: any[] = [];
    const walk = (entries: any[]) => {
        for (const entry of entries || []) {
            if (!entry) continue;
            result.push(entry);
            if (Array.isArray(entry.children)) walk(entry.children);
        }
    };
    walk(reply?.activities || []);
    return result;
}

function mapOpeningActivity(reply: any): any {
    const entry = flattenActivities(reply).find((e: any) => e?.task && (Array.isArray(e.task.tasks) || Array.isArray(e.task.tiers)));
    if (!entry) return null;
    const head = entry.activity || {};
    const body = entry.task || {};
    const tasks = (body.tasks || []).map((t: any) => {
        const status = num(t.status);
        return {
            taskId: num(t.task_id),
            progress: num(t.progress),
            target: num(t.target),
            status,
            desc: str(t.desc),
            unlockDay: num(t.unlock_day),
            rewards: mapItemChanges(t.reward || []),
            canClaim: status === 2,
            claimed: status === 3,
            locked: status === 4,
        };
    }).sort((a: any, b: any) => a.unlockDay - b.unlockDay || a.taskId - b.taskId);
    const tiers = (body.tiers || []).map((t: any) => {
        const status = num(t.status);
        return {
            tierId: num(t.tier_id),
            threshold: num(t.threshold),
            status,
            rewards: mapItemChanges(t.reward || []),
            canClaim: status === 2,
            claimed: status === 3,
            locked: status === 1,
        };
    }).sort((a: any, b: any) => a.threshold - b.threshold || a.tierId - b.tierId);
    const days = Array.from(new Set<number>(tasks.map((t: any) => Number(t.unlockDay || 0)))).sort((a, b) => a - b);
    const beginSec = num(head.begin_time);
    const endSec = num(head.end_time);
    return {
        activityId: num(head.activity_id),
        title: str(head.name) || '开业大吉',
        beginSec,
        endSec,
        beginMs: tsMs(beginSec),
        endMs: tsMs(endSec),
        tierPoints: num(body.tier_points),
        tasks,
        tiers,
        days,
        claimableTaskCount: tasks.filter((t: any) => t.canClaim).length,
        claimableTierCount: tiers.filter((t: any) => t.canClaim).length,
    };
}

function mapBattlePassActivity(reply: any): any {
    const entry = flattenActivities(reply).find((e: any) => e?.growth_fund && (num(e.growth_fund.score) > 0 || num(e.growth_fund.level) > 0 || (e.growth_fund.tiers || []).length || (e.growth_fund.groups || []).length));
    if (!entry) return null;
    const head = entry.activity || {};
    const fund = entry.growth_fund || {};
    const fundUnlocked = !!fund.unlocked;
    const groupUnlockedById = new Map<number, boolean>();
    const groups = (fund.groups || []).map((g: any) => {
        const groupId = num(g.group_id);
        const unlocked = !!g.unlocked;
        if (groupId > 0) groupUnlockedById.set(groupId, unlocked);
        return {
            groupId,
            unlocked,
            level: num(g.level),
            hasClaimable: !!g.has_claimable_reward,
            tiers: (g.tiers || [])
                .map((t: any) => mapGrowthTrackTier(t, { groupId, groupUnlocked: unlocked, fundUnlocked }))
                .sort((a: any, b: any) => a.tierId - b.tierId),
        };
    });
    const trackTiers = groups.flatMap((g: any) => g.tiers);
    // 官方客户端按 group 展示双轨：group 1（免费档）的 tiers 决定等级列表，免费/进阶奖励分别取两组档位的 reward(3)。
    // 顶层 legacy tiers 只在服务端没有返回 groups 档位时兜底，不能覆盖 groups 中以 reward 承载的轨道奖励。
    const legacyTiers = (Array.isArray(fund.tiers) ? fund.tiers : []).map((t: any) => {
        const gid = num(t.group_id);
        return mapGrowthTier(t, {
            groupId: gid,
            groupUnlocked: groupUnlockedById.has(gid) ? groupUnlockedById.get(gid) : undefined,
            fundUnlocked,
        });
    }).sort((a: any, b: any) => a.groupId - b.groupId || a.tierId - b.tierId);
    const tiers = trackTiers.length
        ? mergeGrowthTrackTiers(trackTiers)
        : legacyTiers;
    const claimableTierIds = Array.from(new Set(tiers.filter((t: any) => t.canClaim).map((t: any) => t.tierId)));
    const beginSec = num(head.begin_time);
    const endSec = num(head.end_time);
    const scoreItemId = num(fund.score_item_id);
    const freeGroup = groups.find((g: any) => g.groupId === 1) || groups[0];
    const paidUnlocked = groups.some((g: any) => g.groupId !== 1 && g.groupId !== 0 && g.unlocked);
    return {
        activityId: num(head.activity_id),
        title: str(head.name) || '爆单计划',
        beginSec,
        endSec,
        beginMs: tsMs(beginSec),
        endMs: tsMs(endSec),
        unlocked: fundUnlocked || paidUnlocked,
        level: freeGroup?.level || num(fund.level) || groups.find((g: any) => g.level > 0)?.level || 0,
        score: num(fund.score),
        passType: num(fund.pass_type),
        expPerDiamond: num(fund.exp_per_diamond),
        scoreItemId,
        scoreItemName: scoreItemId ? itemName(scoreItemId) : '',
        scoreItemIcon: scoreItemId ? itemIcon(scoreItemId) : '',
        unlockCost: mapItemChanges(fund.unlock_cost || []),
        groups,
        tiers,
        claimableTierIds,
        claimableCount: claimableTierIds.length,
    };
}

function mapGrowthTier(t: any, context?: { groupId?: number; groupUnlocked?: boolean; fundUnlocked?: boolean }): any {
    const groupId = num(t.group_id) || num(context?.groupId);
    const reached = !!t.reached || num(t.state) === 2 && !t.free_claimed && !t.paid_claimed;
    const freeClaimed = !!t.free_claimed;
    const paidClaimed = !!t.paid_claimed;
    const freeRewards = mapItemChanges(t.free_reward || []);
    const paidRewards = mapItemChanges(t.reward || []);
// 付费进阶轨道未解锁（groupUnlocked === false）或免费档已领且付费未解锁时，
    // 服务端会返回 state=2、reached=true、claimable=false；不得误判为可领，避免反复空领。
    const groupLocked = context?.groupUnlocked === false;
    const claimedAllAvailable = freeClaimed && (paidClaimed || context?.fundUnlocked === false);
    const canClaim = !!t.claimable || (!groupLocked && !claimedAllAvailable && num(t.state) === 2 && reached);
    const conditions = (t.conditions || []).map((c: any) => ({
        type: str(c.type), current: num(c.current_value), target: num(c.target_value), reached: !!c.reached,
    }));
    return {
        tierId: num(t.tier_id),
        groupId,
        state: num(t.state),
        reached,
        freeClaimed,
        paidClaimed,
        freeRewards,
        paidRewards,
        reward: paidRewards,
        claimable: canClaim,
        canClaim,
        freeCanClaim: canClaim && freeRewards.length > 0,
        paidCanClaim: canClaim && paidRewards.length > 0,
        // 服务端原样标记，与上面带兜底推断的 reached/canClaim 区分，用于诊断空领。
        serverClaimable: !!t.claimable,
        serverReached: !!t.reached,
        conditions,
        threshold: conditions[0]?.target || 0,
    };
}

function mapGrowthTrackTier(t: any, context: { groupId: number; groupUnlocked?: boolean; fundUnlocked?: boolean }): any {
    const groupId = num(t.group_id) || num(context.groupId);
    const freeTrack = groupId === 1 || groupId === 0;
    const state = num(t.state);
    const reached = !!t.reached || state === 2;
    const freeClaimed = !!t.free_claimed;
    const paidClaimed = !!t.paid_claimed;
    const rewardField = mapItemChanges(t.reward || []);
    const freeRewardField = mapItemChanges(t.free_reward || []);
    // 官方双轨页面：group 1/2 的档位都以 reward(3) 作为该轨道自己的奖励；
    // 免费轨道只在 reward 为空时兼容旧字段 free_reward(5)。
    const rewards = rewardField.length ? rewardField : freeTrack ? freeRewardField : [];
    // 官方组内档位以 paid_claimed 表示该轨道是否已领；免费轨道同时兼容 free_claimed。
    const claimed = freeTrack ? freeClaimed || paidClaimed : paidClaimed;
    const groupLocked = !freeTrack && (context.groupUnlocked === false || context.fundUnlocked === false);
    const canClaim = !groupLocked && reached && rewards.length > 0 && !claimed;
    const conditions = (t.conditions || []).map((c: any) => ({
        type: str(c.type), current: num(c.current_value), target: num(c.target_value), reached: !!c.reached,
    }));
    return {
        tierId: num(t.tier_id),
        groupId,
        track: freeTrack ? 'free' : 'paid',
        state,
        reached,
        freeClaimed,
        paidClaimed,
        claimed,
        reward: rewards,
        freeReward: freeRewardField,
        freeRewards: freeTrack ? rewards : [],
        paidRewards: freeTrack ? [] : rewards,
        claimable: canClaim,
        canClaim,
        freeCanClaim: freeTrack && canClaim,
        paidCanClaim: !freeTrack && canClaim,
        serverClaimable: !!t.claimable,
        serverReached: !!t.reached,
        conditions,
        threshold: conditions[0]?.target || 0,
    };
}

function mergeGrowthTrackTiers(entries: any[]): any[] {
    const lanes = new Map<number, { free?: any; paid?: any }>();
    for (const entry of entries) {
        const tierId = num(entry.tierId);
        if (!tierId) continue;
        const pair: { free?: any; paid?: any } = lanes.get(tierId) || {};
        if (entry.track === 'paid') {
            if (!pair.paid) pair.paid = entry;
        } else if (!pair.free) {
            pair.free = entry;
        }
        lanes.set(tierId, pair);
    }
    return Array.from(lanes.entries()).map(([tierId, pair]) => {
        const free = pair.free;
        const paid = pair.paid;
        const ref = free || paid;
        const freeCanClaim = !!free?.canClaim;
        const paidCanClaim = !!paid?.canClaim;
        return {
            tierId,
            groupId: free?.groupId ?? paid?.groupId ?? 0,
            state: ref?.state ?? 0,
            reached: !!ref?.reached,
            freeClaimed: !!free?.claimed,
            paidClaimed: !!paid?.claimed,
            freeRewards: free?.reward || [],
            paidRewards: paid?.reward || [],
            freeCanClaim,
            paidCanClaim,
            claimable: freeCanClaim || paidCanClaim,
            canClaim: freeCanClaim || paidCanClaim,
            serverClaimable: !!(free?.serverClaimable || paid?.serverClaimable),
            serverReached: !!(free?.serverReached || paid?.serverReached),
            conditions: ref?.conditions || [],
            threshold: ref?.threshold || 0,
        };
    }).sort((a: any, b: any) => a.tierId - b.tierId);
}

function mapRestaurantActivities(reply: any): any {
    return {
        opening: mapOpeningActivity(reply),
        battlePass: mapBattlePassActivity(reply),
    };
}

module.exports = {
    num, str, tsMs, cuisineName, dishInfo, dishName, itemName, itemIcon, furnitureInfo, resolveDefaultSkinId, roleName, recipeStatusName,
    sourceName, staffStateName, mapPerson, mapBuff, mapBuffs, mapEmployee, mapEmployment, mapSlots, mapDishSlot,
    mapOrder, mapDecor, mapStats, mapRecipeProgress, mapRecipeOverview, mapLayout, mapExpansion, mapBusinessForecast, mapOfflineSettlement,
    mapHireOption, mapRestaurantBrief, mapCandidate, mapItemChanges, mapFriends, mapTask, mapTasks, mapBag,
    mapStudyCandidate, mapStudyCandidates, mapStudyDispatch, mapHostLearners, mapHostTuition,
    mapFurnitureItem, mapBuildInventory, mapFurnitureLimits, mapDecorRewards, mapDecorChange, mapLayoutPreview, mapTrash, mapSocial,
    mapLearners, mapVisitor, mapRestaurant, mapEmploymentRecords, mapTrustCheckResult, mapTrustCheck,
    MALL_SLOT_NAMES, defaultRestaurantMallTabs, mapMallProfiles, mapMallProduct, mapMallList,
    mapRestaurantActivities, mapOpeningActivity, mapBattlePassActivity,
};
