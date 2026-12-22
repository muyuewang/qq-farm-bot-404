import type { SellConditionContext } from './sell-conditions';
import shopGoodsConfig from '../gameConfig/Goods.json';

export {};
/**
 * 游戏配置数据模块
 * 从 gameConfig 目录加载配置数据
 */

const fs = require('node:fs');
const path = require('node:path');
const { getResourcePath } = require('./runtime-paths');
const { isSellConditionSatisfied } = require('./sell-conditions');

// 无效植物维护入口（InvalidPlants.json）。TS 重构曾丢失这段过滤，
// 导致白萝卜种子 29999 又进入候选池、图鉴与收益排行。
let invalidPlantIds = new Set<number>();
let invalidSeedIds = new Set<number>();

function isInvalidPlant(plant: any): boolean {
    return invalidPlantIds.has(Number(plant && plant.id))
        || invalidSeedIds.has(Number(plant && plant.seed_id));
}

function isInvalidSeedId(seedId: number): boolean {
    return invalidSeedIds.has(Number(seedId));
}

function filterInvalidPlants(plants: any[]): any[] {
    return (Array.isArray(plants) ? plants : []).filter(plant => !isInvalidPlant(plant));
}

interface RoleLevelItem {
    level: number;
    exp: number;
}

interface PlantFruit {
    id: number;
    count: number;
}

interface PlantItem {
    id: number;
    name: string;
    asset_name?: string;
    planting_priority?: number;
    mutant_effect_plant: string | null;
    fruit: PlantFruit;
    seed_id: number | null;
    land_level_need: number;
    seasons: number;
    grow_phases: string;
    exp: number;
    special_fruit: string | null;
    size: number | null;
    offsetPosition: { x: number; y: number };
    mutantEffectScale: { x: number; y: number };
    harvestOffsetPosition: { x: number; y: number };
    harvestRandom: boolean | null;
    harvestAllSpineRes: string | null;
    harvestAllOffsetPosition: string | null;
    harvestAniName: string;
    all_state_spine: string | null;
    mature_effect: string;
    mature_effect_offset: { x: number; y: number };
    rare_plant_light_pos: string | null;
    exp_root: number;
    exp_alter: number;
    fruit_root: number;
    fruit_alter: number;
}

interface ItemInfo {
    id: number;
    type: number;
    name: string;
    interaction_type: string;
    sells: string | null;
    sell_cond: string | null;
    cond_sells: string | null;
    level: number | null;
    target_id: number;
    asset_name: string;
    icon_res: string;
    max_count: number;
    max_own: number;
    duration: any;
    can_use: number;
    desc: string;
    effectDesc: string;
    trait_id: number;
    layer: number;
    rarity: number;
    rarity_color: string | null;
    jumps: string;
    ware_scale: any;
    [key: string]: any;
}

interface SeedInfo {
    seedId: number;
    name: string;
    requiredLevel: number;
    price: number;
    image: string;
    seasons: number;
    exp: number;
    growPhases: string;
    growTime: number;
    size: number;
    harvestCount: number;
    rarity: number;
}

interface LandConfigItem {
    id: number;
    grid_x: number;
    grid_y: number;
    [key: string]: any;
}

interface MutantEffectItem {
    id: number;
    name?: string;
    effect_name?: string;
    icon?: string;
    description?: string;
    tips?: string;
    tag?: string;
    [key: string]: any;
}

interface MutantEffectDto {
    id: number;
    name: string;
    icon: string;
    description: string;
    tag: string;
    activityId: number;
}

interface IllustratedConfigItem {
    id: number;
    type: string;
    illustrated_type: string;
    param: number;
    show_guarantee: boolean | null;
    sort: number;
}

interface BuffConfigItem {
    id: number;
    source_type: string;
    source_param: number;
    attr_id: string;
    attr_value: number;
}

// ============ 等级经验表 ============
let roleLevelConfig: RoleLevelItem[] | null = null;
let levelExpTable: number[] | null = null;

// ============ 植物配置 ============
let plantConfig: PlantItem[] | null = null;
const plantMap = new Map<number, PlantItem>();
const seedToPlant = new Map<number, PlantItem>();
const fruitToPlant = new Map<number, PlantItem>();
let itemInfoConfig: ItemInfo[] | null = null;
const itemInfoMap = new Map<number, ItemInfo>();
const seedItemMap = new Map<number, ItemInfo>();
const shopGoodsMap = new Map(shopGoodsConfig.map(goods => [goods.id, goods]));
const itemImageIds = new Set<number>();
const iconImageIds = new Map<string, number>();
const assetImageIds = new Map<string, number>();
let landConfig: LandConfigItem[] | null = null;
const landConfigMap = new Map<number, LandConfigItem>();
const landCoordinateMap = new Map<string, LandConfigItem>();
let mutantEffectConfig: MutantEffectItem[] | null = null;
const mutantEffectMap = new Map<number, MutantEffectItem>();
let illustratedConfig: IllustratedConfigItem[] | null = null;
const illustratedItemMap = new Map<number, IllustratedConfigItem>();
let mutantIllustratedFruitIdsBySeed: Map<number, number[]> | null = null;
let buffConfig: BuffConfigItem[] | null = null;
const buffConfigMap = new Map<number, BuffConfigItem>();
// 作物生长阶段贴图：plant_images/manifest.json，键 Crop_<作物ID> → 阶段 1-6 贴图 URL。
const plantPhaseImageMap = new Map<number, Map<number, string>>();
// 黄金变种贴图单独存在 plant_images/gold/Crop_<基础编号>，不能与普通作物共用一张表。
const goldPlantPhaseImageMap = new Map<number, Map<number, string>>();

// 官方活动说明确认：变异 13 为鹊羽活动效果，收获时会额外获得鹊羽。
// 运行时 MutantEffect 暂未下发 tips/description，因此在展示 DTO 层补充说明。
const MUTANT_EFFECT_DESCRIPTION_FALLBACKS = new Map<number, string>([
    [13, '特殊活动变异，收获时可额外获得鹊羽。'],
]);

function getLandCoordinateKey(gridX: number, gridY: number): string {
    return `${gridX},${gridY}`;
}

/**
 * 加载配置文件
 */
function loadConfigs(): void {
    mutantIllustratedFruitIdsBySeed = null;
    const configDir = getResourcePath('gameConfig');

    // 加载等级经验配置
    try {
        const roleLevelPath = path.join(configDir, 'RoleLevel.json');
        if (fs.existsSync(roleLevelPath)) {
            roleLevelConfig = JSON.parse(fs.readFileSync(roleLevelPath, 'utf8'));
            levelExpTable = [];
            for (const item of roleLevelConfig!) {
                levelExpTable[item.level] = item.exp;
            }
            console.warn(`[配置] 已加载等级经验表 (${roleLevelConfig!.length} 级)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 RoleLevel.json 失败:', e.message);
    }

    // 加载无效植物清单（白萝卜 29999 等），在植物/物品/背包三处统一过滤
    try {
        const invalidPath = path.join(configDir, 'InvalidPlants.json');
        if (fs.existsSync(invalidPath)) {
            const invalid = JSON.parse(fs.readFileSync(invalidPath, 'utf8'));
            invalidPlantIds = new Set((invalid.plant_ids || []).map(Number));
            invalidSeedIds = new Set((invalid.seed_ids || []).map(Number));
        } else {
            invalidPlantIds = new Set();
            invalidSeedIds = new Set();
        }
    } catch (e: any) {
        invalidPlantIds = new Set();
        invalidSeedIds = new Set();
        console.warn('[配置] 加载 InvalidPlants.json 失败:', e.message);
    }

    // 加载植物配置
    try {
        const plantPath = path.join(configDir, 'Plant.json');
        if (fs.existsSync(plantPath)) {
            // 注意：plantMap 保留无效植物的完整资料，供地里已种下的作物解析生长阶段/季数，
            // 否则会被误判为「空地」而铲掉。过滤只发生在候选池与物品/背包入口（见下方各 getter）。
            plantConfig = JSON.parse(fs.readFileSync(plantPath, 'utf8')) as PlantItem[];
            plantMap.clear();
            seedToPlant.clear();
            fruitToPlant.clear();
            for (const plant of plantConfig!) {
                plantMap.set(plant.id, plant);
                if (plant.seed_id) {
                    seedToPlant.set(plant.seed_id, plant);
                }
                if (plant.fruit && plant.fruit.id) {
                    fruitToPlant.set(plant.fruit.id, plant);
                }
            }
            console.warn(`[配置] 已加载植物配置 (${plantConfig!.length} 种)`);
        }

        // 活动植物通常早于全量静态配置发布，用轻量增量表补齐植物/种子/果实三者关系。
        // 全量表已存在的 ID 不覆盖（同名不同 ID 时以全量表为准）。
        const eventPlantPath = path.join(configDir, 'EventPlants.json');
        if (fs.existsSync(eventPlantPath)) {
            const eventPlants = JSON.parse(fs.readFileSync(eventPlantPath, 'utf8'));
            let merged = 0;
            for (const entry of eventPlants) {
                if (isInvalidPlant(entry)) continue;
                const plantId = Number(entry.id) || 0;
                const seedId = Number(entry.seed_id) || 0;
                if (plantMap.has(plantId) || (seedId > 0 && seedToPlant.has(seedId))) continue;
                const fruitId = Number(entry.fruit_id) || 0;
                // 活动表条目字段不全，补齐 PlantItem 中必须有默认值的字段，
                // 避免图鉴/展示层读取 offsetPosition 等深层属性时报错。
                const plant: PlantItem = {
                    id: plantId,
                    name: String(entry.name || `植物${plantId}`),
                    seed_id: seedId || null,
                    fruit: { id: fruitId, count: Number(entry.fruit_count) || 0 },
                    asset_name: String(entry.asset_name || ''),
                    size: Math.max(1, Number(entry.size) || 1),
                    seasons: Number(entry.seasons) || 1,
                    grow_phases: String(entry.grow_phases || ''),
                    exp: Number(entry.exp) || 0,
                    mutant_effect_plant: entry.mutant_effect_plant || null,
                    land_level_need: Number(entry.level) || 1,
                    planting_priority: Math.max(0, Number(entry.planting_priority) || 0),
                    special_fruit: null,
                    offsetPosition: { x: 0, y: 0 },
                    mutantEffectScale: { x: 1, y: 1 },
                    harvestOffsetPosition: { x: 0, y: 0 },
                    harvestRandom: false,
                    harvestAllSpineRes: null,
                    harvestAllOffsetPosition: null,
                    harvestAniName: '',
                    all_state_spine: entry.all_state_spine || null,
                    mature_effect: '',
                    mature_effect_offset: { x: 0, y: 0 },
                    rare_plant_light_pos: null,
                    exp_root: 0,
                    exp_alter: 0,
                    fruit_root: 0,
                    fruit_alter: 0,
                } as PlantItem;
                plantMap.set(plantId, plant);
                if (seedId > 0) seedToPlant.set(seedId, plant);
                if (fruitId > 0) fruitToPlant.set(fruitId, plant);
                merged += 1;
            }
            plantConfig = Array.from(plantMap.values());
            if (merged > 0) console.warn(`[配置] 已合并活动植物配置 (${merged} 种新增)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 Plant.json / EventPlants.json 失败:', e.message);
    }

    // 加载物品配置（含种子/果实价格）
    try {
        const itemInfoPath = path.join(configDir, 'ItemInfo.json');
        if (fs.existsSync(itemInfoPath)) {
            itemInfoConfig = JSON.parse(fs.readFileSync(itemInfoPath, 'utf8'));
            itemInfoMap.clear();
            seedItemMap.clear();
            for (const item of itemInfoConfig!) {
                // 兼容处理：ItemInfo.json 中 trait_id 字段名带尾部空格
                const raw: any = item as any;
                if ('trait_id ' in raw && !('trait_id' in raw)) {
                    raw.trait_id = raw['trait_id '];
                    delete raw['trait_id '];
                }
                const id = Number(item && item.id) || 0;
                if (id <= 0 || isInvalidSeedId(id)) continue;
                itemInfoMap.set(id, item);
                if (Number(item.type) === 5) {
                    seedItemMap.set(id, item);
                }
            }
            console.warn(`[配置] 已加载物品配置 (${itemInfoConfig!.length} 项)`);
        }

        // 活动植物的种子/果实若官方 ItemInfo 尚未下发，按增量表补一份，
        // 避免背包里认得出作物但认不出物品。已有条目一律不覆盖。
        const eventPlantPath = path.join(configDir, 'EventPlants.json');
        if (fs.existsSync(eventPlantPath)) {
            const eventPlants = JSON.parse(fs.readFileSync(eventPlantPath, 'utf8'));
            for (const entry of eventPlants) {
                if (isInvalidPlant(entry)) continue;
                const seedId = Number(entry.seed_id) || 0;
                const plant = seedId > 0 ? seedToPlant.get(seedId) : undefined;
                const fruitId = Number(plant?.fruit?.id) || Number(entry.fruit_id) || 0;
                const name = plant?.name || String(entry.name || '');
                const assetName = plant?.asset_name || String(entry.asset_name || '');
                if (!name) continue;
                const baseItem = {
                    asset_name: assetName,
                    level: Number(entry.level) || Number(plant?.land_level_need) || 1,
                    rarity: Math.max(3, Number(entry.rarity) || 0),
                    rarity_color: entry.rarity_color || 'EEC55A',
                };
                if (seedId > 0 && !itemInfoMap.has(seedId)) {
                    const seedItem: ItemInfo = {
                        ...baseItem,
                        id: seedId,
                        type: 5,
                        name: `${name}种子`,
                        interaction_type: 'plant',
                        max_count: 9999,
                        max_own: 9999,
                        desc: `种植后，可以收获一定数量的${name}。`,
                        effectDesc: name,
                    } as ItemInfo;
                    itemInfoMap.set(seedId, seedItem);
                    seedItemMap.set(seedId, seedItem);
                }
                if (fruitId > 0 && !itemInfoMap.has(fruitId)) {
                    itemInfoMap.set(fruitId, {
                        ...baseItem,
                        id: fruitId,
                        type: 6,
                        name,
                        max_count: 99999,
                        max_own: 999990,
                    } as ItemInfo);
                }
            }
            itemInfoConfig = Array.from(itemInfoMap.values());
        }
    } catch (e: any) {
        console.warn('[配置] 加载 ItemInfo.json 失败:', e.message);
    }

    // 加载土地网格配置（多格作物布局）
    try {
        const landPath = path.join(configDir, 'Land.json');
        if (fs.existsSync(landPath)) {
            landConfig = JSON.parse(fs.readFileSync(landPath, 'utf8'));
            landConfigMap.clear();
            landCoordinateMap.clear();
            for (const land of landConfig!) {
                const id = Number(land && land.id) || 0;
                const gridX = Number(land && land.grid_x);
                const gridY = Number(land && land.grid_y);
                if (id <= 0 || !Number.isInteger(gridX) || !Number.isInteger(gridY)) continue;
                landConfigMap.set(id, land);
                landCoordinateMap.set(getLandCoordinateKey(gridX, gridY), land);
            }
            console.warn(`[配置] 已加载土地网格配置 (${landConfigMap.size} 块)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 Land.json 失败:', e.message);
    }

    try {
        const mutantPath = path.join(configDir, 'MutantEffect.json');
        if (fs.existsSync(mutantPath)) {
            mutantEffectConfig = JSON.parse(fs.readFileSync(mutantPath, 'utf8'));
            mutantEffectMap.clear();
            for (const mutant of mutantEffectConfig || []) {
                const mutantId = Number(mutant && mutant.id) || 0;
                if (mutantId <= 0) continue;
                mutantEffectMap.set(mutantId, mutant);
            }
            console.warn(`[配置] 已加载变异效果配置 (${mutantEffectMap.size} 种)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 MutantEffect.json 失败:', e.message);
    }

    try {
        const illustratedPath = path.join(configDir, 'Illustrated.json');
        if (fs.existsSync(illustratedPath)) {
            illustratedConfig = JSON.parse(fs.readFileSync(illustratedPath, 'utf8'));
            illustratedItemMap.clear();
            for (const entry of illustratedConfig || []) {
                const itemId = Number(entry && entry.param) || 0;
                if (itemId > 0) illustratedItemMap.set(itemId, entry);
            }
            console.warn(`[配置] 已加载图鉴配置 (${illustratedItemMap.size} 项)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 Illustrated.json 失败:', e.message);
    }

    try {
        const buffPath = path.join(configDir, 'BuffCfg.json');
        if (fs.existsSync(buffPath)) {
            buffConfig = JSON.parse(fs.readFileSync(buffPath, 'utf8'));
            buffConfigMap.clear();
            for (const entry of buffConfig || []) {
                const id = Number(entry && entry.id) || 0;
                if (id > 0) buffConfigMap.set(id, entry);
            }
            console.warn(`[配置] 已加载属性加成配置 (${buffConfigMap.size} 项)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 BuffCfg.json 失败:', e.message);
    }

    // 加载作物生长阶段贴图清单（官方客户端 Crop_* 阶段贴图，阶段 1-6）。
    try {
        const plantImageManifestPath = path.join(configDir, 'plant_images', 'manifest.json');
        if (fs.existsSync(plantImageManifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(plantImageManifestPath, 'utf8'));
            plantPhaseImageMap.clear();
            goldPlantPhaseImageMap.clear();
            for (const [key, phases] of Object.entries(manifest || {})) {
                const match = /^(gold\/)?Crop_(\d+)$/.exec(key);
                // 条目必须是 { 阶段: URL } 对象；数组会被 Object.entries 展开成
                // phase→phase+1 的裸数字 URL（如 "2"），前端请求 /2 被 SPA
                // fallback 兜底成 HTML 渲染成破图，因此直接跳过坏条目走占位图。
                if (!match || !phases || typeof phases !== 'object' || Array.isArray(phases)) continue;
                const plantId = Number(match[2]);
                if (plantId <= 0) continue;
                const phaseMap = new Map<number, string>();
                for (const [phaseKey, url] of Object.entries(phases as Record<string, string>)) {
                    const phase = Number(phaseKey);
                    if (!Number.isInteger(phase) || phase <= 0 || !String(url || '').trim()) continue;
                    phaseMap.set(phase, String(url).trim());
                }
                if (phaseMap.size === 0) continue;
                const target = match[1] ? goldPlantPhaseImageMap : plantPhaseImageMap;
                target.set(plantId, phaseMap);
            }
            console.warn(`[配置] 已加载作物阶段贴图 (${plantPhaseImageMap.size} 种，黄金 ${goldPlantPhaseImageMap.size} 种)`);
        }
    } catch (e: any) {
        console.warn('[配置] 加载 plant_images/manifest.json 失败:', e.message);
    }

    // 图片目录只在加载配置时扫描，避免列表请求为每个物品反复访问磁盘。
    itemImageIds.clear();
    iconImageIds.clear();
    assetImageIds.clear();
    try {
        const imageDir = path.join(configDir, 'seed_images_named', 'seed_images');
        for (const filename of fs.readdirSync(imageDir)) {
            if (/^[1-9]\d*\.png$/.test(filename)) itemImageIds.add(Number(filename.slice(0, -4)));
        }
        for (const item of itemInfoMap.values()) {
            if (!itemImageIds.has(item.id)) continue;
            const icon = getItemImageKey(item, 'icon_res');
            if (icon) iconImageIds.set(icon, item.id);
            // 无 icon_res 的图片由 asset_name 生成，才能作为同一物品模型的备用图。
            else {
                const asset = getItemImageKey(item, 'asset_name');
                if (asset) assetImageIds.set(asset, item.id);
            }
        }
    } catch (e: any) {
        console.warn('[配置] 加载物品图片目录失败:', e.message);
    }
}

function getItemImageKey(item: ItemInfo, field: 'icon_res' | 'asset_name'): string {
    const resource = String(item[field] || '').trim().replace(/\/spriteFrame$/, '');
    return resource ? `${String(item.bundle_name || '').trim()}:${resource}` : '';
}

// ============ 等级经验相关 ============

function getLevelExpTable(): number[] | null {
    return levelExpTable;
}

function getLevelExpProgress(level: number, totalExp: number): { current: number; needed: number } {
    if (!levelExpTable || level <= 0) return { current: 0, needed: 0 };

    const currentLevelStart = levelExpTable[level] || 0;
    const nextLevelStart = levelExpTable[level + 1] || (currentLevelStart + 100000);

    const currentExp = Math.max(0, totalExp - currentLevelStart);
    const neededExp = nextLevelStart - currentLevelStart;

    return { current: currentExp, needed: neededExp };
}

// ============ 植物配置相关 ============

function getPlantById(plantId: number): PlantItem | undefined {
    return plantMap.get(plantId);
}

function getPlantBySeedId(seedId: number): PlantItem | undefined {
    // 无效种子不能进入背包/种植候选，但 getPlantById 仍保留资料供地里已有作物解析。
    if (isInvalidSeedId(seedId)) return undefined;
    return seedToPlant.get(seedId);
}

function getPlantName(plantId: number): string {
    const plant = plantMap.get(plantId);
    return plant ? plant.name : `植物${plantId}`;
}

function getPlantNameBySeedId(seedId: number): string {
    const plant = getPlantBySeedId(seedId);
    return plant ? plant.name : `种子${seedId}`;
}

function getPlantGrowTime(plantId: number): number {
    const plant = plantMap.get(plantId);
    if (!plant || !plant.grow_phases) return 0;

    const phases = plant.grow_phases.split(';').filter(p => p);
    let totalSeconds = 0;
    for (const phase of phases) {
        const match = phase.match(/:(\d+)/);
        if (match) {
            totalSeconds += Number.parseInt(match[1]);
        }
    }
    return totalSeconds;
}

interface PlantGrowPhase {
    index: number;
    name: string;
    duration: number;
}

/**
 * 解析官方 Plant.grow_phases。官方客户端把每项转换成内部 phase_id；
 * 服务端响应的 phases 是从当前阶段开始的配置后缀。
 */
function getPlantGrowPhases(plantId: number): PlantGrowPhase[] {
    const plant = plantMap.get(Number(plantId) || 0);
    if (!plant || !plant.grow_phases) return [];

    return String(plant.grow_phases)
        .split(';')
        .filter(Boolean)
        .map((value: string, index: number) => {
            const separator = value.lastIndexOf(':');
            const name = separator >= 0 ? value.slice(0, separator) : value;
            const duration = separator >= 0 ? Number(value.slice(separator + 1)) || 0 : 0;
            return { index, name, duration };
        });
}

function formatGrowTime(seconds: number): string {
    if (seconds < 60) return `${seconds}秒`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟`;
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
}

function getPlantExp(plantId: number): number {
    const plant = plantMap.get(plantId);
    return plant ? (plant.exp || 0) : 0;
}

function getFruitName(fruitId: number): string {
    const plant = fruitToPlant.get(fruitId);
    return plant ? plant.name : `果实${fruitId}`;
}

function getPlantByFruitId(fruitId: number): PlantItem | undefined {
    return fruitToPlant.get(fruitId);
}

function getAllSeeds(): SeedInfo[] {
    return Array.from(seedToPlant.values()).filter(p => !isInvalidPlant(p)).map((p) => {
        const seedItem = seedItemMap.get(p.seed_id!);
        return {
            seedId: p.seed_id!,
            name: p.name,
            requiredLevel: seedItem ? (Number(seedItem.level) || 0) : (Number(p.land_level_need) || 0),
            price: getSeedPrice(p.seed_id!),
            image: getSeedImageBySeedId(p.seed_id!),
            seasons: Number(p.seasons) || 1,
            exp: Number(p.exp) || 0,
            growPhases: p.grow_phases || '',
            growTime: getPlantGrowTime(p.id),
            size: Number(p.size) || 0,
            harvestCount: Number(p.fruit.count) || 0,
            rarity: Math.max(0, Number(seedItem?.rarity) || 0),
        };
    });
}

function getMappedSeedImage(targetId: number): string {
    return getItemImageById(targetId);
}

function getSeedImageBySeedId(seedId: number): string {
    return getMappedSeedImage(seedId);
}

/**
 * 查询作物在指定生长阶段的官方贴图（plant_images/Crop_<编号>/<阶段>.png）。
 * manifest 键 Crop_<编号> 使用官方资源编号，普通作物的编号 = 协议作物ID - 1020000
 * （如 1020084→Crop_84、1029004→Crop_9004）；同时兼容直接以完整作物ID为键的清单。
 * 阶段取值 1-6（种子/发芽/小叶/大叶/开花/成熟）；缺失精确阶段时回退到
 * 不大于该阶段的最近贴图，避免个别作物缺少中间阶段时前端出现空图。
 * 枯死（7）与未知阶段（0）返回空串，由前端回退占位图标。
 */
function getPlantPhaseImage(plantId: number, phase: number): string {
    const id = Number(plantId) || 0;
    if (!Number.isSafeInteger(id) || id <= 0) return '';
    const target = Number(phase) || 0;
    if (!Number.isInteger(target) || target <= 0) return '';
    // 112xxxx 是黄金变种，贴图在 gold/Crop_<基础编号>；102xxxx 是普通作物，
    // 贴图键只保留后缀编号，因此两类都需要把候选编号降回后缀。
    const candidates = Array.from(new Set([
        id >= 1120000 ? id - 1120000 : 0,
        id >= 1020000 ? id - 1020000 : 0,
        id,
    ].filter(candidate => Number.isSafeInteger(candidate) && candidate > 0)));
    const sources = id >= 1120000
        ? [goldPlantPhaseImageMap, plantPhaseImageMap]
        : [plantPhaseImageMap];
    for (const source of sources) {
        for (const candidate of candidates) {
            const phaseMap = source.get(candidate);
            if (!phaseMap || phaseMap.size === 0) continue;
            const exact = phaseMap.get(Math.min(target, 6));
            if (exact) return exact;
            let fallback = '';
            let fallbackPhase = 0;
            let smallest = '';
            let smallestPhase = Number.MAX_SAFE_INTEGER;
            for (const [candidatePhase, url] of phaseMap) {
                if (candidatePhase <= target && candidatePhase > fallbackPhase) {
                    fallback = url;
                    fallbackPhase = candidatePhase;
                }
                if (candidatePhase < smallestPhase) {
                    smallest = url;
                    smallestPhase = candidatePhase;
                }
            }
            // 连最低阶段都比目标大（如只提取到阶段 2/3 而目标是种子阶段 1）时，
            // 回退到最小可用阶段，保证物品仍有官方贴图而非占位图。
            return fallback || smallest;
        }
    }
    return '';
}

function getItemImageById(itemId: number): string {
    const id = Number(itemId);
    if (!Number.isSafeInteger(id) || id <= 0) return '';

    let imageId = itemImageIds.has(id) ? id : 0;
    const item = itemInfoMap.get(id);
    if (!imageId && item) {
        // 复用配置明确指向的同一图标；解锁卡也可使用其对应作物的模型图。
        imageId = iconImageIds.get(getItemImageKey(item, 'icon_res'))
            || assetImageIds.get(getItemImageKey(item, 'asset_name')) || 0;
        if (!imageId) {
            // 物品图标文件缺失时，按 asset_name 的 Crop_<编号> 回退到该作物的官方
            // 阶段贴图（果实/变异果实用成熟阶段，种子用种子阶段）。编号即
            // plant_images/manifest.json 的资源键，目录缺失时返回空串走占位图。
            const cropMatch = /(?:^|\/)Crop_(\d+)$/.exec(getItemImageKey(item, 'asset_name').split(':').pop() || '');
            if (cropMatch) {
                const phase = Number(item.type) === 5 ? 1 : 6;
                const phaseImage = getPlantPhaseImage(Number(cropMatch[1]), phase);
                if (phaseImage) return phaseImage;
            }
        }
    }
    return imageId ? `/game-config/seed_images_named/seed_images/${imageId}.png` : '';
}

function getItemById(itemId: number): ItemInfo | undefined {
    return itemInfoMap.get(Number(itemId) || 0);
}

function getShopGoodsById(goodsId: number) {
    return shopGoodsMap.get(goodsId);
}

/**
 * 解析 sells 字段，格式为 "货币ID:价格" 或 "货币ID1:价格1;货币ID2:价格2"
 * 返回 [{ currencyId, price }, ...]
 */
function parseSells(sells: string | null | undefined): { currencyId: number; price: number }[] {
    if (!sells) return [];
    return sells.split(';').map(part => {
        const [cid, price] = part.split(':');
        return { currencyId: Number(cid) || 0, price: Number(price) || 0 };
    });
}

interface EffectiveSellInfo {
    sellable: boolean;
    status: 'available' | 'conditional' | 'unavailable';
    condition: string | null;
    sells: { currencyId: number; price: number }[];
}

/** Resolve prices whose normal or explicitly confirmed conditional sale is available. */
function getEffectiveSellInfo(
    itemOrId: ItemInfo | number | null | undefined,
    context?: SellConditionContext
): EffectiveSellInfo {
    const item: ItemInfo | undefined = typeof itemOrId === 'number'
        ? getItemById(itemOrId)
        : (itemOrId || undefined);
    if (!item) return { sellable: false, status: 'unavailable', condition: null, sells: [] };

    const normalSells = parseSells(item.sells).filter(sell => sell.currencyId > 0 && sell.price > 0);
    const condition = item.sell_cond ? String(item.sell_cond).trim() : '';
    const conditionalSells = parseSells(item.cond_sells).filter(sell => sell.currencyId > 0 && sell.price > 0);

    if (condition && conditionalSells.length > 0 && context
        && isSellConditionSatisfied(condition, context)) {
        return { sellable: true, status: 'available', condition, sells: conditionalSells };
    }
    if (normalSells.length > 0) {
        return { sellable: true, status: 'available', condition: condition || null, sells: normalSells };
    }
    if (condition && conditionalSells.length > 0) {
        return { sellable: false, status: 'conditional', condition, sells: [] };
    }
    return { sellable: false, status: 'unavailable', condition: condition || null, sells: [] };
}

function getSeedPrice(seedId: number): number {
    const item = seedItemMap.get(Number(seedId) || 0);
    if (!item) return 0;
    const sellsList = parseSells(item.sells);
    if (sellsList.length > 0) return sellsList[0].price;
    // 回退到 cond_sells（活动道具可能 sells 为 null）
    const condList = parseSells((item as any).cond_sells);
    return condList.length > 0 ? condList[0].price : 0;
}

function getFruitPrice(fruitId: number): number {
    const item = itemInfoMap.get(Number(fruitId) || 0);
    if (!item) return 0;
    const sellsList = parseSells(item.sells);
    if (sellsList.length > 0) return sellsList[0].price;
    const condList = parseSells(item.cond_sells);
    return condList.length > 0 ? condList[0].price : 0;
}

function getAllPlants(): PlantItem[] {
    return Array.from(plantMap.values()).filter(plant => !isInvalidPlant(plant));
}

function getAllFruits(): ItemInfo[] {
    return Array.from(itemInfoMap.values()).filter(item => Number(item.type) === 6);
}

function getAllItems(): ItemInfo[] {
    // 返回所有非种子(type=5)、非果实(type=6)的道具
    return Array.from(itemInfoMap.values()).filter(item => {
        const t = Number(item.type);
        return t !== 5 && t !== 6;
    });
}

function getItemsByType(type: number): ItemInfo[] {
    return Array.from(itemInfoMap.values()).filter(item => Number(item.type) === type);
}

function getItemInfoMap(): Map<number, ItemInfo> {
    return itemInfoMap;
}

function getPlantMap(): Map<number, PlantItem> {
    return plantMap;
}

function getLandConfigById(landId: number): LandConfigItem | undefined {
    return landConfigMap.get(Number(landId) || 0);
}

function getLandConfigByCoordinate(gridX: number, gridY: number): LandConfigItem | undefined {
    if (!Number.isInteger(gridX) || !Number.isInteger(gridY)) return undefined;
    return landCoordinateMap.get(getLandCoordinateKey(gridX, gridY));
}

function getAllLandConfigs(): LandConfigItem[] {
    return Array.from(landConfigMap.values());
}

function normalizeMutantIconName(value: unknown): string {
    const raw = String(value || '').trim().replace(/\/spriteFrame$/i, '');
    return raw.split('/').filter(Boolean).pop() || '';
}

function toMutantEffectDto(effect: MutantEffectItem | undefined, id: number): MutantEffectDto {
    const numericId = Number(id) || Number(effect?.id) || 0;
    if (!effect) {
        return {
            id: numericId,
            name: numericId > 0 ? `变异 #${numericId}` : '变异',
            icon: '',
            description: '',
            tag: '',
            activityId: 0,
        };
    }

    return {
        id: numericId,
        // 土地效果以官方运行时配置的 effect_name 为准；name 可能是“喜鹊事件”等内部事件名。
        name: String(effect.effect_name || effect.name || (numericId > 0 ? `变异 #${numericId}` : '变异')),
        icon: normalizeMutantIconName(effect.icon),
        description: String(
            effect.description
            || effect.tips
            || MUTANT_EFFECT_DESCRIPTION_FALLBACKS.get(numericId)
            || '',
        ),
        tag: String(effect.tag || ''),
        activityId: Number(effect.activity_id) || 0,
    };
}

function getMutantEffectById(mutantId: number | string): MutantEffectDto | undefined {
    const id = Number(mutantId) || 0;
    if (id <= 0) return undefined;
    const effect = mutantEffectMap.get(id);
    return effect ? toMutantEffectDto(effect, id) : undefined;
}

function getMutantEffectsByIds(ids: Array<number | string> | undefined | null): MutantEffectDto[] {
    if (!Array.isArray(ids)) return [];
    const seen = new Set<number>();
    const result: MutantEffectDto[] = [];
    for (const raw of ids) {
        const id = Number(raw) || 0;
        if (id <= 0 || seen.has(id)) continue;
        seen.add(id);
        result.push(toMutantEffectDto(mutantEffectMap.get(id), id));
    }
    return result;
}

/** 返回原始 MutantEffect 配置行（含 actions 等 DTO 未透出的字段），供活动估价等场景使用。 */
function getMutantEffectRaw(id: number | string): MutantEffectItem | undefined {
    const numeric = Number(id) || 0;
    return numeric > 0 ? mutantEffectMap.get(numeric) : undefined;
}

function getMutantTypeNames(ids: Array<number | string> | undefined | null): string[] {
    return getMutantEffectsByIds(ids).map(effect => effect.name);
}

function getIllustratedTypeByParam(param: number | string): string {
    const entry = illustratedItemMap.get(Number(param) || 0);
    return String(entry && entry.type || '');
}

function getIllustratedSortByParam(param: number | string): number {
    const entry = illustratedItemMap.get(Number(param) || 0);
    return Number(entry && entry.sort) || 0;
}

/**
 * 从种子出发沿 Plant.mutant_effect_plant 找到所有可到达的超变果实，
 * 返回这些果实在 Illustrated.json「超变图鉴」中的 param。
 * 单变异与组合变异（如 5_6、5_11）都沿目标植物链递归收集。
 */
function getMutantIllustratedFruitIdsBySeedId(seedId: number | string): number[] {
    const id = Number(seedId) || 0;
    if (id <= 0) return [];
    if (!mutantIllustratedFruitIdsBySeed) {
        const index = new Map<number, Set<number>>();
        for (const basePlant of plantMap.values()) {
            const baseSeedId = Number(basePlant.seed_id) || 0;
            if (baseSeedId <= 0) continue;
            const fruitIds = index.get(baseSeedId) || new Set<number>();
            const visited = new Set<number>();
            const stack = [basePlant];
            while (stack.length > 0) {
                const plant = stack.pop();
                if (!plant || visited.has(plant.id)) continue;
                visited.add(plant.id);
                const fruitId = Number(plant.fruit?.id) || 0;
                if (fruitId > 0) {
                    const illustrated = illustratedItemMap.get(fruitId);
                    if (illustrated?.illustrated_type === '超变图鉴') fruitIds.add(fruitId);
                }
                for (const entry of String(plant.mutant_effect_plant || '').split(';')) {
                    const targetId = Number(entry.split(':')[1]) || 0;
                    const target = targetId > 0 ? plantMap.get(targetId) : undefined;
                    if (target) stack.push(target);
                }
            }
            if (fruitIds.size > 0) index.set(baseSeedId, fruitIds);
        }
        mutantIllustratedFruitIdsBySeed = new Map(
            [...index.entries()].map(([seed, ids]) => [seed, [...ids].sort((a, b) => a - b)]),
        );
    }
    return [...(mutantIllustratedFruitIdsBySeed.get(id) || [])];
}

function illustratedBuffDto(entry: BuffConfigItem): any {
    const value = Number(entry.attr_value) || 0;
    return {
        id: Number(entry.id) || 0,
        level: Number(entry.source_param) || 0,
        name: String(entry.attr_id || ''),
        value,
        valueType: value > 10 ? 'probability' : 'quantity',
    };
}

function getIllustratedBuffsByLevel(level: number | string): any[] {
    const maxLevel = Math.max(0, Number(level) || 0);
    const latestByAttribute = new Map<string, any>();
    [...buffConfigMap.values()]
        .filter(entry => entry.source_type === '超变升级' && Number(entry.source_param) <= maxLevel)
        .sort((a, b) => Number(a.source_param) - Number(b.source_param))
        .forEach(entry => {
            const name = String(entry.attr_id || '');
            if (name) latestByAttribute.set(name, illustratedBuffDto(entry));
        });
    return [...latestByAttribute.values()].sort((a, b) => a.level - b.level);
}

function getIllustratedBuffs(): any[] {
    return [...buffConfigMap.values()]
        .filter(entry => entry.source_type === '超变升级')
        .sort((a, b) => Number(a.source_param) - Number(b.source_param))
        .map(illustratedBuffDto);
}

/**
 * 根据当前变异组合解析客户端应展示的植物 ID。
 * mutant_effect_plant 格式示例：5:1120112:1;5_6:1129001:1。
 * 多效果组合优先于单效果，避免黄金+活动变异退化成普通黄金作物。
 */
function getMutantDisplayPlantId(plantId: number | string, mutantIds: Array<number | string> | undefined | null): number {
    const numericPlantId = Number(plantId) || 0;
    if (!Array.isArray(mutantIds) || mutantIds.length === 0) return numericPlantId;
    const activeIds = new Set(mutantIds.map(id => Number(id) || 0).filter(id => id > 0));
    let currentPlantId = numericPlantId;
    const visited = new Set<number>([currentPlantId]);

    for (let depth = 0; depth < 4; depth += 1) {
        const plant = plantMap.get(currentPlantId);
        const mapping = String(plant && plant.mutant_effect_plant || '').trim();
        if (!mapping) break;
        let bestMatch: { effectCount: number; targetId: number } | null = null;
        for (const entry of mapping.split(';')) {
            const [effectKey, targetIdText] = entry.split(':');
            const effectIds = String(effectKey || '')
                .split('_')
                .map(id => Number(id) || 0)
                .filter(id => id > 0);
            const targetId = Number(targetIdText) || 0;
            if (!targetId || effectIds.length === 0 || !effectIds.every(id => activeIds.has(id))) continue;
            if (!bestMatch || effectIds.length > bestMatch.effectCount) {
                bestMatch = { effectCount: effectIds.length, targetId };
            }
        }
        if (!bestMatch || visited.has(bestMatch.targetId)) break;
        currentPlantId = bestMatch.targetId;
        visited.add(currentPlantId);
    }
    return currentPlantId;
}

// 启动时加载配置
loadConfigs();

module.exports = {
    loadConfigs,
    isInvalidPlant,
    isInvalidSeedId,
    filterInvalidPlants,
    getAllPlants,
    getAllSeeds,
    // 等级经验
    getLevelExpTable,
    getLevelExpProgress,
    // 植物配置
    getPlantById,
    getPlantBySeedId,
    getPlantName,
    getPlantNameBySeedId,
    getPlantGrowTime,
    getPlantGrowPhases,
    getPlantExp,
    formatGrowTime,
    // 果实配置
    getFruitName,
    getPlantByFruitId,
    getItemById,
    getShopGoodsById,
    getItemImageById,
    getSeedPrice,
    getFruitPrice,
    parseSells,
    getEffectiveSellInfo,
    getSeedImageBySeedId,
    getPlantPhaseImage,
    // 配置管理查询
    getAllFruits,
    getAllItems,
    getItemsByType,
    getItemInfoMap,
    getPlantMap,
    getLandConfigById,
    getLandConfigByCoordinate,
    getAllLandConfigs,
    getMutantEffectById,
    getMutantEffectsByIds,
    getMutantEffectRaw,
    getMutantTypeNames,
    getIllustratedTypeByParam,
    getIllustratedSortByParam,
    getMutantIllustratedFruitIdsBySeedId,
    getIllustratedBuffsByLevel,
    getIllustratedBuffs,
    getMutantDisplayPlantId,
};
