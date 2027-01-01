export {};

const model = require('./model');

const MIN_FLOOR_COORD = 3;
const FLOOR_BASE_ID = 18040001;
const MAX_LAYOUT_CHANGE_ITEMS = 80;
const GOURMET_COIN_ID = 1034;
const DIAMOND_ID = 1004;

const ZONE_RULES: Record<number, { name: string; types: number[]; dirMask: number }> = {
    101: { name: '厨房', types: [2, 4, 8, 9], dirMask: 15 },
    102: { name: '大厅', types: [1, 4, 8, 9], dirMask: 15 },
    103: { name: '出餐区', types: [3, 4], dirMask: 15 },
    105: { name: '东北墙', types: [5, 6, 10, 11], dirMask: 5 },
    106: { name: '西北墙', types: [5, 10, 11], dirMask: 10 },
    107: { name: '学艺区', types: [4, 7, 8], dirMask: 15 },
};

const ALLOWED_OVERLAP_TYPES: Record<number, number[]> = {
    1: [8],
    2: [8],
    5: [6, 10, 11],
    6: [5],
    7: [8],
    8: [1, 2, 7, 9],
    9: [8],
    10: [5],
    11: [5],
};

const TYPE_NAME_TO_CODE: Record<string, number> = {
    桌椅: 1,
    灶台: 2,
    出餐台: 3,
    地板: 4,
    墙纸: 5,
    门: 6,
    学艺台: 7,
    地毯: 8,
    摆件: 9,
    墙饰: 10,
    招牌: 11,
};

const WALL_TYPES = new Set([5, 6, 10, 11]);
const CORE_FACILITY_TYPE_ORDER = [2, 1, 3, 7];
const SKIN_TYPE_PRIORITY = [2, 1, 3, 7, 4, 5, 6, 11, 8, 9, 10];

export interface AutoDecorOptions {
    strategy?: 'minCostThreshold' | 'upgradeAll';
    onlyOwned?: boolean;
    budget?: number | null;
    allowDiamond?: boolean;
    targetLevelOverride?: number | null;
    excludeItemIds?: number[];
    excludeAllNewSkins?: boolean;
    maxExcludedDiamondSkinPrice?: number | null;
}

interface Pos {
    zoneId: number;
    x: number;
    y: number;
    direction: number;
}

interface NormalizedFurniture {
    instanceId: number;
    furnitureCfgId: number;
    itemId: number;
    baseId: number;
    skinId: number;
    name: string;
    furnitureName: string;
    furnitureType: string;
    furnitureTypeCode: number;
    furnitureCategory: string;
    furnitureIcon: string;
    fallbackIcon: string;
    iconFallback: boolean;
    skinTheme: string;
    hasIcon: boolean;
    gridWidth: number;
    gridHeight: number;
    defaultDirection: number;
    directionMask: number;
    canDrag: boolean;
    placeLayer: number;
    baseScore: number;
    skinBonus: number;
    totalScore: number;
    isOwnedInstance: boolean;
    isNewPurchase: boolean;
    price: number;
    origPos: Pos | null;
    pos: Pos;
}

interface CatalogSkin {
    skinId: number;
    baseId: number;
    name: string;
    skinBonus: number;
    price: number;
    owned: boolean;
    unlocked: boolean;
    unlockRestaurantLevel: number;
    unlockDecorLevel: number;
    currencyId: number;
    furnitureType: string;
    category: string;
    furnitureIcon: string;
    fallbackIcon: string;
    iconFallback: boolean;
    skinTheme: string;
    hasIcon: boolean;
}

interface CatalogFurniture {
    itemId: number;
    baseId: number;
    name: string;
    furnitureType: string;
    typeCode: number;
    category: string;
    furnitureIcon: string;
    fallbackIcon: string;
    iconFallback: boolean;
    skinTheme: string;
    hasIcon: boolean;
    gridWidth: number;
    gridHeight: number;
    defaultDirection: number;
    directionMask: number;
    canDrag: boolean;
    placeLayer: number;
    baseScore: number;
    price: number;
    currencyId: number;
    perGoodsCap: number;
    unlocked: boolean;
    unlockRestaurantLevel: number;
    unlockDecorLevel: number;
}

function num(v: any): number {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

function gcd(a: number, b: number): number {
    let x = Math.abs(Math.trunc(a));
    let y = Math.abs(Math.trunc(b));
    while (y) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x || 1;
}

function effectiveFootprint(w: number, h: number, dir: number): { w: number; h: number } {
    const width = Math.max(1, num(w) || 1);
    const height = Math.max(1, num(h) || 1);
    if (dir === 2 || dir === 4) return { w: height, h: width };
    return { w: width, h: height };
}

function canTypesOverlap(aType: number, bType: number): boolean {
    return Boolean(ALLOWED_OVERLAP_TYPES[aType]?.includes(bType) || ALLOWED_OVERLAP_TYPES[bType]?.includes(aType));
}

function zoneBounds(zoneId: number, cols: number, rows: number): { minX: number; maxX: number; minY: number; maxY: number } {
    switch (zoneId) {
    case 101:
        return { minX: 3, maxX: 5, minY: 5, maxY: rows };
    case 102:
        return { minX: 7, maxX: cols, minY: 3, maxY: rows };
    case 103:
        return { minX: 6, maxX: 6, minY: 3, maxY: rows };
    case 105:
        return { minX: 3, maxX: cols, minY: 2, maxY: 2 };
    case 106:
        return { minX: 2, maxX: 2, minY: 3, maxY: rows };
    case 107:
        return { minX: 3, maxX: 5, minY: 3, maxY: 4 };
    default:
        return { minX: 3, maxX: cols, minY: 3, maxY: rows };
    }
}

function allowedZonesForType(typeCode: number): number[] {
    const zones: number[] = [];
    for (const [idStr, rule] of Object.entries(ZONE_RULES)) {
        if (rule.types.includes(typeCode)) zones.push(Number(idStr));
    }
    const order = [102, 101, 107, 103, 105, 106];
    zones.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return zones;
}

function allowedDirsForItemInZone(directionMask: number, defaultDir: number, zoneId: number): number[] {
    const zoneMask = ZONE_RULES[zoneId]?.dirMask ?? 15;
    const itemMask = directionMask > 0 ? directionMask : (1 << ((defaultDir || 1) - 1));
    const combined = itemMask & zoneMask;
    const dirs: number[] = [];
    for (let d = 1; d <= 4; d++) {
        if (combined & (1 << (d - 1))) dirs.push(d);
    }
    if (dirs.length) return dirs;
    for (let d = 1; d <= 4; d++) {
        if (zoneMask & (1 << (d - 1))) dirs.push(d);
    }
    return dirs.length ? dirs : [defaultDir || 1];
}

function computeGridBounds(snapshot: any): { cols: number; rows: number } {
    const expX = Math.round(num(snapshot?.expansion?.x));
    const expY = Math.round(num(snapshot?.expansion?.y));
    let floorCount = 0;
    for (const cover of snapshot?.layout?.covers || []) {
        const idStr = String(cover?.itemId ?? cover?.item_id ?? '');
        if (idStr && !idStr.startsWith(String(FLOOR_BASE_ID))) continue;
        const cnt = num(cover?.cellCount)
            || (Array.isArray(cover?.cellIds) ? cover.cellIds.length : 0)
            || (Array.isArray(cover?.cell_ids) ? cover.cell_ids.length : 0);
        if (cnt > floorCount) floorCount = cnt;
    }

    let maxX: number;
    let maxY: number;
    if (expX > 0 && expX <= 10 && expY > 0 && expY <= 10) {
        maxX = 14 + expX;
        maxY = 14 + expY;
    } else if (expX >= 10 && expY >= 10) {
        if (floorCount > 0 && floorCount === expX * expY) {
            maxX = MIN_FLOOR_COORD + expX - 1;
            maxY = MIN_FLOOR_COORD + expY - 1;
        } else {
            maxX = expX;
            maxY = expY;
        }
    } else {
        maxX = 14;
        maxY = 14;
    }

    for (const p of snapshot?.layout?.placements || []) {
        const px = num(p?.pos?.x);
        const py = num(p?.pos?.y);
        const zoneId = num(p?.pos?.zoneId);
        const dir = num(p?.pos?.direction) || 1;
        const fp = effectiveFootprint(num(p?.gridWidth) || 1, num(p?.gridHeight) || 1, dir);
        if (zoneId !== 106 && px >= MIN_FLOOR_COORD) maxX = Math.max(maxX, px + fp.w - 1);
        if (zoneId !== 105 && py >= MIN_FLOOR_COORD) maxY = Math.max(maxY, py + fp.h - 1);
    }

    return {
        cols: Math.max(10, Math.min(26, maxX)),
        rows: Math.max(10, Math.min(26, maxY)),
    };
}

function inferTypeCode(item: any, info?: any): number {
    const direct = num(item?.furnitureTypeCode ?? item?.typeCode ?? info?.typeCode);
    if (direct > 0) return direct;
    const typeName = String(item?.furnitureType ?? info?.type ?? '');
    if (TYPE_NAME_TO_CODE[typeName]) return TYPE_NAME_TO_CODE[typeName];
    const cat = String(item?.furnitureCategory ?? item?.category ?? info?.category ?? '');
    if (TYPE_NAME_TO_CODE[cat]) return TYPE_NAME_TO_CODE[cat];
    return 0;
}

function resolveBaseScore(itemId: number, catalogMap: Map<number, any>, fallbackItem?: any): number {
    const explicit = num(fallbackItem?.baseScore);
    if (explicit > 0) return explicit;
    const cat = catalogMap.get(itemId);
    if (cat) {
        if (num(cat.baseScore) > 0) return num(cat.baseScore);
        if (!cat.isSkin && num(cat.score) > 0) return num(cat.score);
    }
    const info = model.furnitureInfo(itemId);
    if (num(info?.baseScore) > 0) return num(info.baseScore);
    if (num(info?.score) > 0) return num(info.score);
    if (!fallbackItem?.isSkin && num(fallbackItem?.score) > 0) return num(fallbackItem.score);
    return 0;
}

function resolveSkinBonus(skinId: number, baseScore: number, skinMap: Map<number, any>, fallbackSkin?: any): number {
    if (!skinId || skinId <= 0) return 0;
    const explicit = num(fallbackSkin?.skinScore ?? fallbackSkin?.skinBonus);
    if (explicit > 0) return explicit;
    const cat = skinMap.get(skinId);
    if (cat) {
        if (num(cat.skinScore) > 0) return num(cat.skinScore);
        if (num(cat.score) > 0) {
            const b = num(cat.baseScore);
            return b > 0 ? Math.max(0, num(cat.score) - b) : num(cat.score);
        }
    }
    const info = model.furnitureInfo(skinId);
    if (num(info?.skinScore) > 0) return num(info.skinScore);
    if (num(info?.score) > 0) {
        const b = num(info?.baseScore) || baseScore;
        return Math.max(0, num(info.score) - b);
    }
    return 0;
}

function resolveDecorLevels(snapshot: any): Array<{ level: number; requiredScore: number; buffs: any[] }> {
    const raw = Array.isArray(snapshot?.decorLevels) ? snapshot.decorLevels : [];
    const levels = raw
        .map((row: any) => ({
            level: num(row?.level),
            requiredScore: num(row?.requiredScore ?? row?.required_score),
            buffs: Array.isArray(row?.buffs) ? row.buffs : [],
        }))
        .filter((row: any) => row.level > 0)
        .sort((a: any, b: any) => a.level - b.level);
    if (levels.length) return levels;

    const curLevel = Math.max(1, num(snapshot?.decor?.level) || 1);
    const curScore = num(snapshot?.decor?.score);
    const nextScore = num(snapshot?.decor?.nextLevelScore);
    const fallback: Array<{ level: number; requiredScore: number; buffs: any[] }> = [
        { level: curLevel, requiredScore: Math.min(curScore, nextScore > 0 ? nextScore - 1 : curScore), buffs: [] },
    ];
    if (nextScore > 0) {
        fallback.push({ level: curLevel + 1, requiredScore: nextScore, buffs: [] });
    }
    return fallback;
}

function levelForScore(levels: Array<{ level: number; requiredScore: number }>, score: number, floorLevel: number): number {
    let lv = floorLevel;
    for (const row of levels) {
        if (score >= row.requiredScore && row.level > lv) {
            lv = row.level;
        }
    }
    return lv;
}

function resolveTypeLimits(snapshot: any, currentDecorLevel: number): Map<number, number> {
    const limits = new Map<number, number>();
    const table = Array.isArray(snapshot?.furnitureLimits) ? snapshot.furnitureLimits : [];
    let bestRow: any = null;
    for (const row of table) {
        const lv = num(row?.decorLevel ?? row?.level);
        if (lv <= currentDecorLevel && (!bestRow || lv > num(bestRow.decorLevel ?? bestRow.level))) {
            bestRow = row;
        }
    }
    if (!bestRow && table.length) {
        bestRow = [...table].sort((a: any, b: any) => num(a?.decorLevel ?? a?.level) - num(b?.decorLevel ?? b?.level))[0];
    }
    if (bestRow && Array.isArray(bestRow.limits)) {
        for (const entry of bestRow.limits) {
            const typeCode = num(entry?.type ?? entry?.category);
            const lim = num(entry?.limit ?? entry?.count);
            if (typeCode > 0 && lim > 0) limits.set(typeCode, lim);
        }
    }
    for (const item of snapshot?.build?.items || []) {
        if (item?.isSkin) continue;
        const tc = inferTypeCode(item);
        const lim = num(item?.typeLimit);
        if (tc > 0 && lim > 0 && !limits.has(tc)) {
            limits.set(tc, lim);
        }
    }
    return limits;
}

function resolveOwnedGold(snapshot: any): number | null {
    const allItems = snapshot?.bag?.allItems || snapshot?.bag?.virtualItems;
    if (!Array.isArray(allItems) || allItems.length === 0) return null;
    const coin = allItems.find((x: any) => num(x?.itemId ?? x?.id) === GOURMET_COIN_ID);
    if (!coin) return 0;
    return Math.max(0, Math.floor(num(coin.count ?? coin.realCount)));
}

function resolveBudget(snapshot: any, options: AutoDecorOptions): { budget: number; ownedGold: number | null; requestedBudget: number | null; budgetClamped: boolean } {
    const ownedGold = resolveOwnedGold(snapshot);
    if (options.onlyOwned) {
        return { budget: 0, ownedGold, requestedBudget: 0, budgetClamped: false };
    }
    if (options.budget !== undefined && options.budget !== null) {
        const requestedBudget = Math.max(0, Math.floor(num(options.budget)));
        if (ownedGold !== null && requestedBudget > ownedGold) {
            return { budget: ownedGold, ownedGold, requestedBudget, budgetClamped: true };
        }
        return { budget: requestedBudget, ownedGold, requestedBudget, budgetClamped: false };
    }
    return { budget: ownedGold ?? 0, ownedGold, requestedBudget: null, budgetClamped: false };
}

interface PlacedRect {
    typeCode: number;
    zoneId: number;
    x: number;
    y: number;
    w: number;
    h: number;
    direction: number;
}

function rectEdgeGap(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): { gapX: number; gapY: number } {
    const gapX = Math.max(0, Math.max(ax - (bx + bw), bx - (ax + aw)));
    const gapY = Math.max(0, Math.max(ay - (by + bh), by - (ay + ah)));
    return { gapX, gapY };
}

/** 4-Layer 空间排布器：严格遵守分区边界、朝向旋转与叠放白名单，并内置按家具类型的审美选位打分。 */
class SpatialGrid {
    readonly cols: number;
    readonly rows: number;
    private cells: Map<string, number[]> = new Map();
    private placedRects: PlacedRect[] = [];

    constructor(cols: number, rows: number) {
        this.cols = cols;
        this.rows = rows;
    }

    private key(x: number, y: number): string {
        return `${x},${y}`;
    }

    canPlace(typeCode: number, w: number, h: number, pos: Pos): boolean {
        const rule = ZONE_RULES[pos.zoneId];
        if (!rule || !rule.types.includes(typeCode)) return false;
        const fp = effectiveFootprint(w, h, pos.direction);
        const zb = zoneBounds(pos.zoneId, this.cols, this.rows);
        if (pos.x < zb.minX || pos.y < zb.minY || pos.x + fp.w - 1 > zb.maxX || pos.y + fp.h - 1 > zb.maxY) {
            return false;
        }
        for (let cx = pos.x; cx < pos.x + fp.w; cx++) {
            for (let cy = pos.y; cy < pos.y + fp.h; cy++) {
                const occupants = this.cells.get(this.key(cx, cy));
                if (!occupants) continue;
                for (const occType of occupants) {
                    if (!canTypesOverlap(typeCode, occType)) return false;
                }
            }
        }
        return true;
    }

    place(typeCode: number, w: number, h: number, pos: Pos): void {
        if (typeCode === 4 || typeCode === 5) return;
        const fp = effectiveFootprint(w, h, pos.direction);
        for (let cx = pos.x; cx < pos.x + fp.w; cx++) {
            for (let cy = pos.y; cy < pos.y + fp.h; cy++) {
                const k = this.key(cx, cy);
                const list = this.cells.get(k);
                if (list) list.push(typeCode);
                else this.cells.set(k, [typeCode]);
            }
        }
        this.placedRects.push({
            typeCode,
            zoneId: pos.zoneId,
            x: pos.x,
            y: pos.y,
            w: fp.w,
            h: fp.h,
            direction: pos.direction,
        });
    }

    private scoreSpot(tc: number, fp: { w: number; h: number }, pos: Pos, defaultDirection: number): number {
        const zb = zoneBounds(pos.zoneId, this.cols, this.rows);
        const x1 = pos.x;
        const y1 = pos.y;
        const x2 = pos.x + fp.w - 1;
        const y2 = pos.y + fp.h - 1;
        const dTop = y1 - zb.minY;
        const dBottom = zb.maxY - y2;
        const dLeft = x1 - zb.minX;
        const dRight = zb.maxX - x2;
        let score = pos.direction === defaultDirection ? 4 : 0;

        if (tc === 9) {
            // 摆件：优先大厅贴墙边与角落，远离中央过道，同类沿边整齐排列
            if (pos.zoneId === 102) {
                score += 18;
                if (dTop === 0) score += 45;
                if (dRight === 0) score += 45;
                if (dBottom === 0) score += 38;
                if (dLeft === 0) score += 26;
            } else {
                if (dLeft === 0) score += 32;
                if (dBottom === 0) score += 36;
                if (dRight === 0) score += 20;
                if (dTop === 0) score += 18;
            }
            const touchesHoriz = dTop === 0 || dBottom === 0;
            const touchesVert = dLeft === 0 || dRight === 0;
            if (touchesHoriz && touchesVert) score += 36;
            const minEdgeDist = Math.min(dTop, dBottom, dLeft, dRight);
            if (minEdgeDist > 0) {
                score -= 32 * Math.min(minEdgeDist, 4);
            }
            const midX = (zb.minX + zb.maxX) / 2;
            const midY = (zb.minY + zb.maxY) / 2;
            const halfW = Math.max(1, (zb.maxX - zb.minX) / 2);
            const halfH = Math.max(1, (zb.maxY - zb.minY) / 2);
            const cx = (x1 + x2) / 2;
            const cy = (y1 + y2) / 2;
            const distNorm = Math.hypot((cx - midX) / halfW, (cy - midY) / halfH);
            score += distNorm * 14;

            // 尽量不堵正门入口正下方
            if (pos.zoneId === 102 && dTop === 0) {
                for (const r of this.placedRects) {
                    if (r.typeCode === 6 && r.zoneId === 105 && x1 <= r.x + r.w - 1 && x2 >= r.x) {
                        score -= 22;
                    }
                }
            }
            // 同类贴边整齐排列加分；避免非贴边时插在桌椅中间
            let adjacentSameEdge = false;
            let adjacentChair = false;
            for (const r of this.placedRects) {
                if (r.zoneId !== pos.zoneId) continue;
                const { gapX, gapY } = rectEdgeGap(x1, y1, fp.w, fp.h, r.x, r.y, r.w, r.h);
                const touching = (gapX === 0 && gapY === 0);
                if (r.typeCode === 9 && touching && (r.x === x1 || r.y === y1)) {
                    adjacentSameEdge = true;
                }
                if (r.typeCode === 1 && touching) {
                    adjacentChair = true;
                }
            }
            if (adjacentSameEdge && minEdgeDist === 0) score += 16;
            if (adjacentChair && minEdgeDist > 0) score -= 18;
            return score;
        }

        if (tc === 1) {
            // 桌椅：在大厅优先与已有桌椅同行/同列对齐，宽裕时留 1 格过道，紧张时允许紧凑摆放
            const chairs = this.placedRects.filter(r => r.typeCode === 1 && r.zoneId === pos.zoneId);
            if (chairs.length === 0) {
                if (dLeft >= 1 && dTop >= 1) score += 18;
                score -= (Math.abs(x1 - (zb.minX + 1)) + Math.abs(y1 - (zb.minY + 1))) * 1.5;
                return score;
            }
            let alignedRow = false;
            let alignedCol = false;
            let idealAisle = false;
            let twoGapAisle = false;
            let touchingAny = false;
            let sameDir = false;
            for (const c of chairs) {
                if (c.y === y1) alignedRow = true;
                if (c.x === x1) alignedCol = true;
                if (c.direction === pos.direction) sameDir = true;
                const { gapX, gapY } = rectEdgeGap(x1, y1, fp.w, fp.h, c.x, c.y, c.w, c.h);
                if (gapX === 0 && gapY === 0) touchingAny = true;
                if ((c.x === x1 && gapY === 1) || (c.y === y1 && gapX === 1)) idealAisle = true;
                else if ((c.x === x1 && gapY === 2) || (c.y === y1 && gapX === 2)) twoGapAisle = true;
            }
            if (alignedRow) score += 26;
            if (alignedCol) score += 26;
            if (sameDir) score += 10;
            if (idealAisle && !touchingAny) score += 45;
            else if (twoGapAisle && !touchingAny) score += 16;
            if (touchingAny) score -= 24;
            return score;
        }

        if (tc === 2) {
            // 灶台：在厨房优先沿左墙 x=3 纵向整齐排成一列
            if (x1 === 3) score += 100;
            else if (x1 === 4) score += 20;
            const stoves = this.placedRects.filter(r => r.typeCode === 2 && r.zoneId === pos.zoneId);
            let sameCol = false;
            let adjacentVertical = false;
            let sameDir = false;
            for (const s of stoves) {
                if (s.x === x1) {
                    sameCol = true;
                    const { gapX, gapY } = rectEdgeGap(x1, y1, fp.w, fp.h, s.x, s.y, s.w, s.h);
                    if (gapX === 0 && gapY === 0) adjacentVertical = true;
                }
                if (s.direction === pos.direction) sameDir = true;
            }
            if (sameCol) score += 30;
            if (adjacentVertical) score += 24;
            if (sameDir) score += 10;
            score -= (y1 - zb.minY) * 1.5;
            return score;
        }

        if (tc === 8) {
            // 地毯：优先大厅核心桌椅下方或与已有地毯相邻成片、朝向统一
            if (pos.zoneId === 102) score += 28;
            else if (pos.zoneId === 101) score += 8;
            let chairCells = 0;
            for (let cx = x1; cx <= x2; cx++) {
                for (let cy = y1; cy <= y2; cy++) {
                    const occ = this.cells.get(this.key(cx, cy));
                    if (occ && occ.includes(1)) chairCells += 1;
                }
            }
            score += chairCells * 22;
            const carpets = this.placedRects.filter(r => r.typeCode === 8 && r.zoneId === pos.zoneId);
            let touchingCarpet = false;
            let alignedCarpet = false;
            let sameDir = false;
            for (const r of carpets) {
                const { gapX, gapY } = rectEdgeGap(x1, y1, fp.w, fp.h, r.x, r.y, r.w, r.h);
                if (gapX === 0 && gapY === 0) touchingCarpet = true;
                if (r.x === x1 || r.y === y1) alignedCarpet = true;
                if (r.direction === pos.direction) sameDir = true;
            }
            if (touchingCarpet) score += 36;
            if (alignedCarpet) score += 14;
            if (sameDir) score += 10;
            if (chairCells === 0 && carpets.length === 0) {
                const minEdgeDist = Math.min(dTop, dBottom, dLeft, dRight);
                if (minEdgeDist === 0) score += 12;
            }
            return score;
        }

        if (tc === 10 || tc === 11) {
            // 墙饰 / 招牌：东北墙优先（避开门位），保持均匀间距（优先留 1 格间隔），优先墙面中段/对称视觉区
            if (pos.zoneId === 105) score += 12;
            const isHorizontal = pos.zoneId === 105;
            const axisStart = isHorizontal ? x1 : y1;
            const axisEnd = isHorizontal ? x2 : y2;
            const axisMin = isHorizontal ? zb.minX : zb.minY;
            const axisMax = isHorizontal ? zb.maxX : zb.maxY;
            const wallMid = (axisMin + axisMax) / 2;
            const candMid = (axisStart + axisEnd) / 2;
            const halfSpan = Math.max(1, (axisMax - axisMin) / 2);
            score += 22 * (1 - Math.abs(candMid - wallMid) / halfSpan);
            if (axisStart === axisMin || axisEnd === axisMax) score -= 8;

            let minDecorGap = Infinity;
            let minDoorGap = Infinity;
            for (const r of this.placedRects) {
                if (r.zoneId !== pos.zoneId) continue;
                const rStart = isHorizontal ? r.x : r.y;
                const rEnd = isHorizontal ? r.x + r.w - 1 : r.y + r.h - 1;
                const gap = Math.max(0, Math.max(axisStart - rEnd - 1, rStart - axisEnd - 1));
                if (r.typeCode === 10 || r.typeCode === 11) {
                    if (gap < minDecorGap) minDecorGap = gap;
                } else if (r.typeCode === 6) {
                    if (gap < minDoorGap) minDoorGap = gap;
                }
            }
            if (minDecorGap !== Infinity) {
                if (minDecorGap === 0) score -= 38;
                else if (minDecorGap === 1) score += 42;
                else if (minDecorGap === 2) score += 30;
                else score += 16;
            }
            if (minDoorGap !== Infinity) {
                if (minDoorGap === 0) score -= 12;
                else if (minDoorGap === 1) score += 10;
            }
            return score;
        }

        return score;
    }

    findSpot(item: { furnitureTypeCode: number; gridWidth: number; gridHeight: number; defaultDirection: number; directionMask: number; origPos: Pos | null }): Pos | null {
        const tc = item.furnitureTypeCode;
        if (item.origPos && this.canPlace(tc, item.gridWidth, item.gridHeight, item.origPos)) {
            return { ...item.origPos };
        }
        const zones = allowedZonesForType(tc);
        let bestPos: Pos | null = null;
        let bestScore = -Infinity;
        for (const zoneId of zones) {
            const zb = zoneBounds(zoneId, this.cols, this.rows);
            const dirs = allowedDirsForItemInZone(item.directionMask, item.defaultDirection, zoneId);
            for (const dir of dirs) {
                const fp = effectiveFootprint(item.gridWidth, item.gridHeight, dir);
                if (zb.maxX - zb.minX + 1 < fp.w || zb.maxY - zb.minY + 1 < fp.h) continue;
                for (let y = zb.minY; y <= zb.maxY - fp.h + 1; y++) {
                    for (let x = zb.minX; x <= zb.maxX - fp.w + 1; x++) {
                        const pos: Pos = { zoneId, x, y, direction: dir };
                        if (!this.canPlace(tc, item.gridWidth, item.gridHeight, pos)) continue;
                        const s = this.scoreSpot(tc, fp, pos, item.defaultDirection);
                        if (s > bestScore) {
                            bestScore = s;
                            bestPos = pos;
                        }
                    }
                }
            }
        }
        return bestPos;
    }
}

/**
 * 增量式四层空间排布：
 * 1. 先原位锁定所有固定设施（canDrag === false）；
 * 2. 再原位锁定所有拟保留的当前在店家具（origPos !== null），零位移、不丢分、不浪费 80 件修改配额；
 * 3. 最后按「墙面层 -> 地毯层 -> 地面层」（同层高分优先、大占格优先）增量排布新购与仓库家具。
 */
function layoutPlacementsFourLayers(
    fixedItems: NormalizedFurniture[],
    movableItems: NormalizedFurniture[],
    cols: number,
    rows: number,
): { placed: NormalizedFurniture[]; unplaced: NormalizedFurniture[] } {
    const grid = new SpatialGrid(cols, rows);
    const placed: NormalizedFurniture[] = [];
    const unplaced: NormalizedFurniture[] = [];

    // 第 0 层：固定设施严格保留原位
    for (const item of fixedItems) {
        const pos = item.origPos ? { ...item.origPos } : { ...item.pos };
        grid.place(item.furnitureTypeCode, item.gridWidth, item.gridHeight, pos);
        placed.push({ ...item, pos });
    }

    // 第 1 层：已摆放在店内的可移动家具优先原位保留（服务端已确认其合法性）
    const existingMovable: NormalizedFurniture[] = [];
    const incomingMovable: NormalizedFurniture[] = [];
    for (const item of movableItems) {
        if (item.origPos) existingMovable.push(item);
        else incomingMovable.push(item);
    }

    // 已在店家具按原位先登记占位，避免后续新件抢占原位导致无谓挪动或丢件
    existingMovable.sort((a, b) => b.totalScore - a.totalScore || a.instanceId - b.instanceId);
    for (const item of existingMovable) {
        const pos = { ...item.origPos! };
        grid.place(item.furnitureTypeCode, item.gridWidth, item.gridHeight, pos);
        placed.push({ ...item, pos });
    }

    // 第 2~4 层：新购与仓库未摆放家具按 墙面 -> 地毯 -> 地面 分层增量寻找空位
    const wallLayer: NormalizedFurniture[] = [];
    const carpetLayer: NormalizedFurniture[] = [];
    const groundLayer: NormalizedFurniture[] = [];

    for (const item of incomingMovable) {
        const tc = item.furnitureTypeCode;
        if (WALL_TYPES.has(tc)) wallLayer.push(item);
        else if (tc === 8) carpetLayer.push(item);
        else groundLayer.push(item);
    }

    const layerSort = (a: NormalizedFurniture, b: NormalizedFurniture) => {
        const scoreDiff = b.totalScore - a.totalScore;
        if (scoreDiff !== 0) return scoreDiff;
        const areaDiff = (b.gridWidth * b.gridHeight) - (a.gridWidth * a.gridHeight);
        if (areaDiff !== 0) return areaDiff;
        return a.furnitureCfgId - b.furnitureCfgId;
    };

    wallLayer.sort((a, b) => {
        const wpA = a.furnitureTypeCode === 5 ? 0 : 1;
        const wpB = b.furnitureTypeCode === 5 ? 0 : 1;
        if (wpA !== wpB) return wpA - wpB;
        return layerSort(a, b);
    });
    carpetLayer.sort(layerSort);
    groundLayer.sort(layerSort);

    for (const layer of [wallLayer, carpetLayer, groundLayer]) {
        for (const item of layer) {
            const spot = grid.findSpot(item);
            if (!spot) {
                unplaced.push(item);
                continue;
            }
            grid.place(item.furnitureTypeCode, item.gridWidth, item.gridHeight, spot);
            placed.push({ ...item, pos: spot });
        }
    }

    return { placed, unplaced };
}

function posEqual(a: Pos | null, b: Pos | null): boolean {
    if (!a || !b) return false;
    return a.zoneId === b.zoneId && a.x === b.x && a.y === b.y && a.direction === b.direction;
}

function buildLayoutDiff(serverPlacements: any[], plannedPlacements: NormalizedFurniture[], layoutId: number) {
    const serverMap = new Map<number, any>();
    for (const p of serverPlacements || []) {
        const id = num(p?.instanceId);
        if (id > 0) serverMap.set(id, p);
    }

    const added: any[] = [];
    const updated: any[] = [];
    const removedInstanceIds: number[] = [];
    const aliveServer = new Set<number>();

    for (const item of plannedPlacements) {
        const id = num(item.instanceId);
        const pos = {
            zoneId: num(item.pos.zoneId),
            x: num(item.pos.x),
            y: num(item.pos.y),
            direction: num(item.pos.direction),
        };
        if (id > 0 && serverMap.has(id)) {
            aliveServer.add(id);
            const orig = serverMap.get(id);
            const origPos: Pos = {
                zoneId: num(orig?.pos?.zoneId ?? orig?.pos?.category),
                x: num(orig?.pos?.x ?? orig?.pos?.subcategory),
                y: num(orig?.pos?.y),
                direction: num(orig?.pos?.direction),
            };
            const origSkin = num(orig?.skinId);
            if (!posEqual(pos, origPos) || num(item.skinId) !== origSkin) {
                updated.push({
                    instanceId: id,
                    pos,
                    ...(num(item.skinId) > 0 ? { skinId: num(item.skinId) } : {}),
                });
            }
        } else {
            const entry: any = { pos };
            if (id > 0) entry.instanceId = id;
            else entry.furnitureCfgId = num(item.furnitureCfgId);
            if (num(item.skinId) > 0) entry.skinId = num(item.skinId);
            added.push(entry);
        }
    }

    for (const id of serverMap.keys()) {
        if (!aliveServer.has(id)) removedInstanceIds.push(id);
    }

    return {
        ...(layoutId > 0 ? { layoutId } : {}),
        added,
        updated,
        removedInstanceIds,
    };
}

function withinProtocolDiffCap(diff: { added: any[]; updated: any[]; removedInstanceIds: any[] }): boolean {
    return diff.added.length <= MAX_LAYOUT_CHANGE_ITEMS
        && diff.updated.length <= MAX_LAYOUT_CHANGE_ITEMS
        && diff.removedInstanceIds.length <= MAX_LAYOUT_CHANGE_ITEMS;
}

interface DpOption {
    gain: number;
    cost: number;
    ref: any;
}

/** 分组最小花费背包 DP：每组最多选 1 项，求达到至少 targetGain 所需的最小花费与精确选项。 */
function solveMinCostGroupedKnapsack(
    groups: DpOption[][],
    targetGain: number,
    budget: number,
): { feasible: boolean; cost: number; gain: number; chosen: DpOption[] } {
    if (targetGain <= 0) {
        return { feasible: true, cost: 0, gain: 0, chosen: [] };
    }
    const nonEmptyGroups = groups.filter(g => g.length > 0);
    if (!nonEmptyGroups.length) {
        return { feasible: false, cost: Infinity, gain: 0, chosen: [] };
    }

    let g = 0;
    for (const grp of nonEmptyGroups) {
        for (const opt of grp) {
            if (opt.gain > 0) g = g === 0 ? opt.gain : gcd(g, opt.gain);
        }
    }
    if (g <= 0) g = 1;
    let step = g;
    let scaledTarget = Math.ceil(targetGain / step);
    if (scaledTarget > 12000) {
        step = Math.ceil(targetGain / 10000);
        scaledTarget = Math.ceil(targetGain / step);
    }

    const INF = Number.MAX_SAFE_INTEGER;
    let dp = new Float64Array(scaledTarget + 1);
    dp.fill(INF);
    dp[0] = 0;

    const parentOpt: Int32Array[] = [];
    const parentPrev: Int32Array[] = [];

    for (let gi = 0; gi < nonEmptyGroups.length; gi++) {
        const grp = nonEmptyGroups[gi];
        const nextDp = new Float64Array(dp);
        const pOpt = new Int32Array(scaledTarget + 1);
        const pPrev = new Int32Array(scaledTarget + 1);
        pOpt.fill(-1);
        for (let s = 0; s <= scaledTarget; s++) pPrev[s] = s;

        for (let s = 0; s <= scaledTarget; s++) {
            const baseCost = dp[s];
            if (baseCost >= INF || baseCost > budget) continue;
            for (let oi = 0; oi < grp.length; oi++) {
                const opt = grp[oi];
                if (opt.gain <= 0) continue;
                const newCost = baseCost + opt.cost;
                if (newCost > budget) continue;
                const scaledGain = step === g
                    ? Math.round(opt.gain / step)
                    : Math.floor(opt.gain / step);
                if (scaledGain <= 0) continue;
                const ns = Math.min(scaledTarget, s + scaledGain);
                if (newCost < nextDp[ns]) {
                    nextDp[ns] = newCost;
                    pOpt[ns] = oi;
                    pPrev[ns] = s;
                }
            }
        }
        dp = nextDp;
        parentOpt.push(pOpt);
        parentPrev.push(pPrev);
    }

    if (dp[scaledTarget] >= INF || dp[scaledTarget] > budget) {
        return { feasible: false, cost: Infinity, gain: 0, chosen: [] };
    }

    const chosen: DpOption[] = [];
    let cur = scaledTarget;
    for (let gi = nonEmptyGroups.length - 1; gi >= 0; gi--) {
        const oi = parentOpt[gi][cur];
        const prev = parentPrev[gi][cur];
        if (oi >= 0) {
            chosen.push(nonEmptyGroups[gi][oi]);
        }
        cur = prev;
    }
    chosen.reverse();
    const actualGain = chosen.reduce((sum, x) => sum + x.gain, 0);
    const actualCost = chosen.reduce((sum, x) => sum + x.cost, 0);
    return { feasible: actualGain >= targetGain && actualCost <= budget, cost: actualCost, gain: actualGain, chosen };
}

/** 分组最大收益背包 DP：在无法升级时，严格在预算内最大化装修评分增量（同分优先更低花费）。 */
function solveMaxScoreGroupedKnapsack(
    groups: DpOption[][],
    budget: number,
): { cost: number; gain: number; chosen: DpOption[] } {
    if (budget <= 0) return { cost: 0, gain: 0, chosen: [] };
    const nonEmptyGroups = groups
        .map(g => g.filter(opt => opt.gain > 0 && opt.cost <= budget))
        .filter(g => g.length > 0);
    if (!nonEmptyGroups.length) return { cost: 0, gain: 0, chosen: [] };

    let g = 0;
    for (const grp of nonEmptyGroups) {
        for (const opt of grp) {
            if (opt.cost > 0) g = g === 0 ? opt.cost : gcd(g, opt.cost);
        }
    }
    if (g <= 0) g = 1;
    let step = g;
    let scaledBudget = Math.floor(budget / step);
    if (scaledBudget > 6000) {
        step = Math.ceil(budget / 5000);
        scaledBudget = Math.floor(budget / step);
    }

    let dp = new Float64Array(scaledBudget + 1);
    dp.fill(-1);
    dp[0] = 0;

    const parentOpt: Int32Array[] = [];
    const parentPrev: Int32Array[] = [];

    for (let gi = 0; gi < nonEmptyGroups.length; gi++) {
        const grp = nonEmptyGroups[gi];
        const nextDp = new Float64Array(dp);
        const pOpt = new Int32Array(scaledBudget + 1);
        const pPrev = new Int32Array(scaledBudget + 1);
        pOpt.fill(-1);
        for (let c = 0; c <= scaledBudget; c++) pPrev[c] = c;

        for (let c = 0; c <= scaledBudget; c++) {
            const baseGain = dp[c];
            if (baseGain < 0) continue;
            for (let oi = 0; oi < grp.length; oi++) {
                const opt = grp[oi];
                // 向上取整缩放花费，严格确保实际总花费不超过 budget
                const scaledCost = opt.cost <= 0 ? 0 : Math.ceil(opt.cost / step);
                const nc = c + scaledCost;
                if (nc > scaledBudget) continue;
                const newGain = baseGain + opt.gain;
                if (newGain > nextDp[nc]) {
                    nextDp[nc] = newGain;
                    pOpt[nc] = oi;
                    pPrev[nc] = c;
                }
            }
        }
        dp = nextDp;
        parentOpt.push(pOpt);
        parentPrev.push(pPrev);
    }

    // 找最大收益状态（同分优先最小花费）
    let bestC = 0;
    let bestGain = dp[0];
    for (let c = 1; c <= scaledBudget; c++) {
        if (dp[c] > bestGain) {
            bestGain = dp[c];
            bestC = c;
        }
    }

    let bestResult: { cost: number; gain: number; chosen: DpOption[] } = { cost: 0, gain: 0, chosen: [] };
    if (bestGain > 0) {
        const chosen: DpOption[] = [];
        let cur = bestC;
        for (let gi = nonEmptyGroups.length - 1; gi >= 0; gi--) {
            const oi = parentOpt[gi][cur];
            const prev = parentPrev[gi][cur];
            if (oi >= 0) {
                chosen.push(nonEmptyGroups[gi][oi]);
            }
            cur = prev;
        }
        chosen.reverse();
        bestResult = {
            cost: chosen.reduce((sum, x) => sum + x.cost, 0),
            gain: chosen.reduce((sum, x) => sum + x.gain, 0),
            chosen,
        };
    }

    // 离散化兜底：当大额预算缩放导致贴近预算上限的候选被向上取整过滤时，使用精确贪心与单件最大收益对比补齐
    if (step > g || bestResult.gain <= 0) {
        const runGreedy = (mode: 'ratio' | 'gain') => {
            const candidates: Array<{ gi: number; opt: DpOption }> = [];
            for (let gi = 0; gi < nonEmptyGroups.length; gi++) {
                for (const opt of nonEmptyGroups[gi]) {
                    candidates.push({ gi, opt });
                }
            }
            candidates.sort((a, b) => {
                if (mode === 'gain') {
                    return b.opt.gain - a.opt.gain || a.opt.cost - b.opt.cost;
                }
                const ra = a.opt.gain / Math.max(1, a.opt.cost);
                const rb = b.opt.gain / Math.max(1, b.opt.cost);
                return rb - ra || b.opt.gain - a.opt.gain || a.opt.cost - b.opt.cost;
            });
            const usedGroups = new Set<number>();
            const picked: DpOption[] = [];
            let spent = 0;
            let gained = 0;
            for (const entry of candidates) {
                if (usedGroups.has(entry.gi)) continue;
                if (spent + entry.opt.cost > budget) continue;
                usedGroups.add(entry.gi);
                picked.push(entry.opt);
                spent += entry.opt.cost;
                gained += entry.opt.gain;
            }
            return { cost: spent, gain: gained, chosen: picked };
        };
        for (const candResult of [runGreedy('ratio'), runGreedy('gain')]) {
            if (candResult.gain > bestResult.gain || (candResult.gain === bestResult.gain && candResult.gain > 0 && candResult.cost < bestResult.cost)) {
                bestResult = candResult;
            }
        }
    }

    return bestResult;
}

function applySkinMeta(item: NormalizedFurniture, skin: CatalogSkin | null): NormalizedFurniture {
    if (!skin || skin.skinId <= 0) {
        return {
            ...item,
            skinId: 0,
            skinBonus: 0,
            totalScore: item.baseScore,
        };
    }
    return {
        ...item,
        skinId: skin.skinId,
        skinBonus: skin.skinBonus,
        totalScore: item.baseScore + skin.skinBonus,
        furnitureName: skin.name || item.furnitureName,
        furnitureIcon: skin.furnitureIcon || item.furnitureIcon,
        fallbackIcon: skin.fallbackIcon || item.fallbackIcon,
        iconFallback: skin.iconFallback,
        skinTheme: skin.skinTheme || item.skinTheme,
        hasIcon: skin.hasIcon || item.hasIcon,
    };
}

function planOptimalDecorLayout(snapshot: any, rawOptions: AutoDecorOptions = {}): any {
    const options: AutoDecorOptions = {
        strategy: rawOptions?.strategy === 'upgradeAll' ? 'upgradeAll' : 'minCostThreshold',
        onlyOwned: Boolean(rawOptions?.onlyOwned),
        budget: rawOptions?.budget ?? null,
        allowDiamond: Boolean(rawOptions?.allowDiamond),
        targetLevelOverride: rawOptions?.targetLevelOverride ? num(rawOptions.targetLevelOverride) : null,
        excludeItemIds: Array.isArray(rawOptions?.excludeItemIds) ? rawOptions.excludeItemIds.map(num).filter(x => x > 0) : [],
        excludeAllNewSkins: Boolean(rawOptions?.excludeAllNewSkins),
        maxExcludedDiamondSkinPrice: rawOptions?.maxExcludedDiamondSkinPrice ? Math.max(0, num(rawOptions.maxExcludedDiamondSkinPrice)) : null,
    };
    const excludeSet = new Set<number>(options.excludeItemIds || []);
    const maxExcludedDiamondSkinPrice = options.maxExcludedDiamondSkinPrice && options.maxExcludedDiamondSkinPrice > 0
        ? options.maxExcludedDiamondSkinPrice
        : 0;

    const restLevel = Math.max(1, num(snapshot?.info?.level) || 1);
    const currentDecorLevel = Math.max(1, num(snapshot?.decor?.level) || 1);
    const hasServerScore = snapshot?.decor?.totalScore !== undefined || snapshot?.decor?.score !== undefined;
    const currentScore = num(snapshot?.decor?.totalScore ?? snapshot?.decor?.score);
    const layoutId = num(snapshot?.layout?.layoutId);
    const serverPlacements: any[] = Array.isArray(snapshot?.layout?.placements) ? snapshot.layout.placements : [];
    const buildOwned: any[] = Array.isArray(snapshot?.build?.owned) ? snapshot.build.owned : [];
    const buildItems: any[] = Array.isArray(snapshot?.build?.items) ? snapshot.build.items : [];
    const decorLevels = resolveDecorLevels(snapshot);
    const typeLimits = resolveTypeLimits(snapshot, currentDecorLevel);
    const { cols, rows } = computeGridBounds(snapshot);
    const { budget, ownedGold, requestedBudget, budgetClamped } = resolveBudget(snapshot, options);

    // 1. 建立目录索引（家具与皮肤）
    const furnitureCatalogMap = new Map<number, any>();
    const skinCatalogMap = new Map<number, any>();
    for (const item of buildItems) {
        const cfgId = num(item?.furnitureCfgId ?? item?.itemId);
        if (!cfgId) continue;
        if (item.isSkin) skinCatalogMap.set(cfgId, item);
        else furnitureCatalogMap.set(cfgId, item);
    }

    const ownedSkinIdSet = new Set<number>();
    for (const sid of snapshot?.build?.ownedSkinIds || []) {
        const n = num(sid);
        if (n > 0) ownedSkinIdSet.add(n);
    }
    for (const item of buildItems) {
        if (item?.isSkin && num(item?.owned) > 0) {
            const sid = num(item?.furnitureCfgId ?? item?.itemId);
            if (sid > 0) ownedSkinIdSet.add(sid);
        }
    }
    for (const p of [...serverPlacements, ...buildOwned]) {
        const sid = num(p?.skinId);
        if (sid > 0) ownedSkinIdSet.add(sid);
    }

    const skinsByBase = new Map<number, CatalogSkin[]>();
    const skinById = new Map<number, CatalogSkin>();

    const registerSkin = (skinId: number, raw?: any) => {
        if (skinId <= 0 || skinById.has(skinId)) return;
        const info = model.furnitureInfo(skinId);
        const baseId = num(raw?.baseId ?? info?.baseId);
        if (!baseId) return;
        const baseScore = resolveBaseScore(baseId, furnitureCatalogMap);
        const skinBonus = resolveSkinBonus(skinId, baseScore, skinCatalogMap, raw);
        const owned = ownedSkinIdSet.has(skinId) || num(raw?.owned) > 0;
        const unlockRestaurantLevel = num(raw?.unlockRestaurantLevel);
        const unlockDecorLevel = num(raw?.unlockDecorLevel);
        // 与前端 Restaurant.vue isBuildLocked 保持一致：proto3 GoodsInfo 省略 unlocked 时 model 会置为 false，
        // 实际可购买门槛仅由餐厅等级与装修等级决定。
        const unlocked = owned || (
            unlockRestaurantLevel <= restLevel
            && unlockDecorLevel <= currentDecorLevel
        );
        const currencyId = num(raw?.currencyId ?? raw?.costItemId ?? GOURMET_COIN_ID);
        const skin: CatalogSkin = {
            skinId,
            baseId,
            name: String(raw?.name ?? info?.name ?? `皮肤 ${skinId}`),
            skinBonus,
            price: owned ? 0 : Math.max(0, num(raw?.price)),
            owned,
            unlocked,
            unlockRestaurantLevel,
            unlockDecorLevel,
            currencyId,
            furnitureType: String(raw?.furnitureType ?? info?.type ?? ''),
            category: String(raw?.category ?? info?.category ?? ''),
            furnitureIcon: String(raw?.furnitureIcon ?? info?.icon ?? ''),
            fallbackIcon: String(raw?.fallbackIcon ?? info?.fallbackIcon ?? ''),
            iconFallback: Boolean(raw?.iconFallback ?? info?.iconFallback),
            skinTheme: String(raw?.skinTheme ?? info?.skinTheme ?? ''),
            hasIcon: Boolean(raw?.hasIcon ?? info?.hasIcon),
        };
        skinById.set(skinId, skin);
        const list = skinsByBase.get(baseId) || [];
        list.push(skin);
        skinsByBase.set(baseId, list);
    };

    for (const item of buildItems) {
        if (item?.isSkin) registerSkin(num(item?.furnitureCfgId ?? item?.itemId), item);
    }
    for (const sid of ownedSkinIdSet) {
        registerSkin(sid);
    }

    const bestOwnedSkinForBase = (baseId: number): CatalogSkin | null => {
        const list = (skinsByBase.get(baseId) || []).filter(s => s.owned);
        if (!list.length) return null;
        list.sort((a, b) => b.skinBonus - a.skinBonus || a.skinId - b.skinId);
        return list[0];
    };

    // 2. 建立当前在店原始快照（绝对零降分兜底锚点）与仓库未摆放实例
    // 官方图鉴规则：皮肤「获取即累加」；已拥有皮肤已计入 decor.skin_score，换穿已有皮肤 +0 分，
    // 仅本次新购的未拥有皮肤按唯一 skinId 全额累加 skinBonus。
    const computeLayoutBreakdown = (placements: Array<{ baseId: number; baseScore: number; skinId: number; skinBonus: number }>) => {
        let furnitureScore = 0;
        const newSkinIds = new Set<number>();
        let newSkinScore = 0;
        for (const p of placements) {
            furnitureScore += num(p.baseScore);
            const sid = num(p.skinId);
            if (sid > 0 && !ownedSkinIdSet.has(sid) && !newSkinIds.has(sid)) {
                newSkinIds.add(sid);
                const skinMeta = skinById.get(sid);
                newSkinScore += skinMeta ? num(skinMeta.skinBonus) : num(p.skinBonus);
            }
        }
        return { furnitureScore, newSkinScore, total: furnitureScore + newSkinScore };
    };

    const serverPlacementByInstance = new Map<number, any>();
    for (const p of serverPlacements) {
        const id = num(p?.instanceId);
        if (id > 0) serverPlacementByInstance.set(id, p);
    }

    const normalizeInstance = (raw: any, fromServerPlacement: boolean): NormalizedFurniture | null => {
        const instanceId = num(raw?.instanceId);
        const itemId = num(raw?.furnitureCfgId ?? raw?.itemId);
        if (instanceId <= 0 || itemId <= 0) return null;
        const info = model.furnitureInfo(itemId);
        const baseId = num(raw?.baseId ?? info?.baseId) || itemId;
        const typeCode = inferTypeCode(raw, info);
        const baseScore = resolveBaseScore(itemId, furnitureCatalogMap, raw);
        const curSkinId = num(raw?.skinId);
        const curSkinBonus = resolveSkinBonus(curSkinId, baseScore, skinCatalogMap);
        const origPos: Pos | null = fromServerPlacement && raw?.pos ? {
            zoneId: num(raw.pos.zoneId ?? raw.pos.category ?? 102),
            x: num(raw.pos.x ?? raw.pos.subcategory),
            y: num(raw.pos.y),
            direction: num(raw.pos.direction) || num(raw.defaultDirection ?? info?.defaultDirection) || 1,
        } : null;
        const canDrag = raw?.canDrag !== undefined ? Boolean(raw.canDrag) : (info?.canDrag !== false);

        return {
            instanceId,
            furnitureCfgId: itemId,
            itemId,
            baseId,
            skinId: curSkinId,
            name: String(raw?.furnitureName ?? raw?.name ?? info?.name ?? `家具 ${itemId}`),
            furnitureName: String(raw?.furnitureName ?? raw?.name ?? info?.name ?? `家具 ${itemId}`),
            furnitureType: String(raw?.furnitureType ?? info?.type ?? ''),
            furnitureTypeCode: typeCode,
            furnitureCategory: String(raw?.furnitureCategory ?? raw?.category ?? info?.category ?? '基础设施'),
            furnitureIcon: String(raw?.furnitureIcon ?? info?.icon ?? ''),
            fallbackIcon: String(raw?.fallbackIcon ?? info?.fallbackIcon ?? ''),
            iconFallback: Boolean(raw?.iconFallback ?? info?.iconFallback),
            skinTheme: String(raw?.skinTheme ?? info?.skinTheme ?? ''),
            hasIcon: Boolean(raw?.hasIcon ?? info?.hasIcon),
            gridWidth: Math.max(1, num(raw?.gridWidth ?? info?.gridWidth) || 1),
            gridHeight: Math.max(1, num(raw?.gridHeight ?? info?.gridHeight) || 1),
            defaultDirection: num(raw?.defaultDirection ?? info?.defaultDirection) || 1,
            directionMask: num(raw?.directionMask ?? info?.directionMask) || 15,
            canDrag,
            placeLayer: num(raw?.placeLayer ?? info?.placeLayer),
            baseScore,
            skinBonus: curSkinBonus,
            totalScore: baseScore,
            isOwnedInstance: true,
            isNewPurchase: false,
            price: 0,
            origPos,
            pos: origPos ? { ...origPos } : { zoneId: 102, x: 7, y: 3, direction: num(raw?.defaultDirection ?? info?.defaultDirection) || 1 },
        };
    };

    // 原始在店布局（0 变动兜底）
    const currentServerNormalized: NormalizedFurniture[] = [];
    for (const p of serverPlacements) {
        const inst = normalizeInstance(p, true);
        if (inst) currentServerNormalized.push(inst);
    }

    // 基准分严格以服务端真实 totalScore/score 为准，绝不被本地重算覆盖；
    // 任意候选方案均采用相对当前布局的增量法：currentScore + deltaFurnitureScore + deltaSkinScore
    const currentBreakdown = computeLayoutBreakdown(currentServerNormalized);
    const effectiveCurrentScore = hasServerScore
        ? currentScore
        : num(snapshot?.decor?.expansionScore) + currentBreakdown.total;
    const estimateScore = (placements: NormalizedFurniture[]): number => {
        const next = computeLayoutBreakdown(placements);
        const deltaFurnitureScore = next.furnitureScore - currentBreakdown.furnitureScore;
        const deltaSkinScore = next.newSkinScore;
        return Math.max(0, effectiveCurrentScore + deltaFurnitureScore + deltaSkinScore);
    };

    // 构造所有已拥有实例（在店优先，仓库未摆放其次；不给已有家具批量换穿已有皮肤，避免 0 加分却浪费 updated 配额）
    const placedOwnedNormalized: NormalizedFurniture[] = [];
    const seenOwnedIds = new Set<number>();
    for (const p of serverPlacements) {
        const inst = normalizeInstance(p, true);
        if (inst) {
            seenOwnedIds.add(inst.instanceId);
            placedOwnedNormalized.push(inst);
        }
    }
    const warehouseOwnedNormalized: NormalizedFurniture[] = [];
    for (const o of buildOwned) {
        const id = num(o?.instanceId);
        if (id > 0 && !seenOwnedIds.has(id)) {
            const inst = normalizeInstance(o, false);
            if (inst) {
                seenOwnedIds.add(id);
                warehouseOwnedNormalized.push(inst);
            }
        }
    }

    const fixedInstances = placedOwnedNormalized.filter(i => !i.canDrag && i.origPos !== null);
    const currentPlacedMovable = placedOwnedNormalized.filter(i => i.canDrag && i.furnitureTypeCode !== 4);

    // 整理可购买的新家具目录
    const purchasableFurniture: CatalogFurniture[] = [];
    for (const item of buildItems) {
        if (item?.isSkin) continue;
        const itemId = num(item?.furnitureCfgId ?? item?.itemId);
        if (!itemId || excludeSet.has(itemId)) continue;
        const info = model.furnitureInfo(itemId);
        const typeCode = inferTypeCode(item, info);
        if (!typeCode || typeCode === 4) continue;
        const canDrag = item?.canDrag !== undefined ? Boolean(item.canDrag) : (info?.canDrag !== false);
        if (!canDrag) continue;
        const unlockRestaurantLevel = num(item?.unlockRestaurantLevel);
        const unlockDecorLevel = num(item?.unlockDecorLevel);
        // 与前端 Restaurant.vue isBuildLocked 保持一致，不因 proto3 缺省 unlocked=false 过滤已达等级门槛的商品
        const unlocked = item?.unlocked === true
            || (unlockRestaurantLevel <= restLevel
                && unlockDecorLevel <= currentDecorLevel);
        if (!unlocked) continue;
        const currencyId = num(item?.currencyId ?? item?.costItemId ?? GOURMET_COIN_ID);
        if (currencyId === DIAMOND_ID && !options.allowDiamond) continue;
        const price = Math.max(0, num(item?.price));
        const baseScore = resolveBaseScore(itemId, furnitureCatalogMap, item);
        if (baseScore <= 0) continue;
        const boughtNum = num(item?.boughtNum);
        // goodsLimitCount 为官方 GoodsInfo.limit_count（0=单品不限购，仅受类型上限约束）；
        // 旧调用方未传 goodsLimitCount 时回退到 limit 字段以兼容单测。
        const hasExplicitGoodsLimit = item?.goodsLimitCount !== undefined && item?.goodsLimitCount !== null;
        const goodsLimit = hasExplicitGoodsLimit ? num(item.goodsLimitCount) : num(item?.limit);
        const perGoodsCap = goodsLimit > 0 ? Math.max(0, goodsLimit - boughtNum) : MAX_LAYOUT_CHANGE_ITEMS;
        if (perGoodsCap <= 0) continue;
        const baseId = num(item?.baseId ?? info?.baseId) || itemId;
        purchasableFurniture.push({
            itemId,
            baseId,
            name: String(item?.name ?? info?.name ?? `家具 ${itemId}`),
            furnitureType: String(item?.furnitureType ?? info?.type ?? ''),
            typeCode,
            category: String(item?.category ?? info?.category ?? '摆件'),
            furnitureIcon: String(item?.furnitureIcon ?? info?.icon ?? ''),
            fallbackIcon: String(item?.fallbackIcon ?? info?.fallbackIcon ?? ''),
            iconFallback: Boolean(item?.iconFallback ?? info?.iconFallback),
            skinTheme: String(item?.skinTheme ?? info?.skinTheme ?? ''),
            hasIcon: Boolean(item?.hasIcon ?? info?.hasIcon),
            gridWidth: Math.max(1, num(item?.gridWidth ?? info?.gridWidth) || 1),
            gridHeight: Math.max(1, num(item?.gridHeight ?? info?.gridHeight) || 1),
            defaultDirection: num(item?.defaultDirection ?? info?.defaultDirection) || 1,
            directionMask: num(item?.directionMask ?? info?.directionMask) || 15,
            canDrag: true,
            placeLayer: num(item?.placeLayer ?? info?.placeLayer),
            baseScore,
            price,
            currencyId,
            perGoodsCap,
            unlocked: true,
            unlockRestaurantLevel,
            unlockDecorLevel,
        });
    }

    // =========================================================================
    // 阶段 1：增量式 0 成本基线（保留当前高分在店家具 + 已有皮肤升级 + 仓库高分增补/替换）
    // =========================================================================
    const fixedCountByType = new Map<number, number>();
    for (const f of fixedInstances) {
        fixedCountByType.set(f.furnitureTypeCode, (fixedCountByType.get(f.furnitureTypeCode) || 0) + 1);
    }

    let baselineMovableWorking = [...currentPlacedMovable];
    const warehouseCandidates = warehouseOwnedNormalized
        .filter(i => i.canDrag && i.furnitureTypeCode !== 4 && i.totalScore > 0)
        .sort((a, b) => b.totalScore - a.totalScore || a.instanceId - b.instanceId);

    const countTypeInWorking = (tc: number) =>
        (fixedCountByType.get(tc) || 0) + baselineMovableWorking.filter(i => i.furnitureTypeCode === tc).length;

    let addedOwnedCount = 0;
    let removedOwnedCount = 0;

    for (const cand of warehouseCandidates) {
        if (addedOwnedCount >= MAX_LAYOUT_CHANGE_ITEMS) break;
        const tc = cand.furnitureTypeCode;
        const curCnt = countTypeInWorking(tc);
        const limit = typeLimits.has(tc) ? typeLimits.get(tc)! : Math.max(curCnt + 1, 1);

        if (curCnt < limit) {
            const trial = layoutPlacementsFourLayers(fixedInstances, [...baselineMovableWorking, cand], cols, rows);
            if (trial.unplaced.length === 0) {
                baselineMovableWorking = [...baselineMovableWorking, cand];
                addedOwnedCount += 1;
            }
        } else if (removedOwnedCount < MAX_LAYOUT_CHANGE_ITEMS) {
            // 同类已满时，仅当仓库家具分数严格高于当前在店同类最低分可移动件且能合法排布时才替换
            const sameTypeLowest = baselineMovableWorking
                .filter(i => i.furnitureTypeCode === tc)
                .sort((a, b) => a.totalScore - b.totalScore)[0];
            if (sameTypeLowest && cand.totalScore > sameTypeLowest.totalScore) {
                const swappedList = baselineMovableWorking.filter(i => i.instanceId !== sameTypeLowest.instanceId);
                swappedList.push(cand);
                const trial = layoutPlacementsFourLayers(fixedInstances, swappedList, cols, rows);
                if (trial.unplaced.length === 0) {
                    baselineMovableWorking = swappedList;
                    addedOwnedCount += 1;
                    if (serverPlacementByInstance.has(sameTypeLowest.instanceId)) {
                        removedOwnedCount += 1;
                    }
                }
            }
        }
    }

    let baselinePlaced = layoutPlacementsFourLayers(fixedInstances, baselineMovableWorking, cols, rows).placed;
    let baselineScore = estimateScore(baselinePlaced);
    const baselineDiffCheck = buildLayoutDiff(serverPlacements, baselinePlaced, layoutId);
    if (baselineScore < effectiveCurrentScore || !withinProtocolDiffCap(baselineDiffCheck)) {
        baselinePlaced = currentServerNormalized;
        baselineScore = effectiveCurrentScore;
    }
    const baselineChanged = baselineDiffCheck.added.length + baselineDiffCheck.updated.length + baselineDiffCheck.removedInstanceIds.length;
    const baselineLevel = baselineChanged === 0
        ? currentDecorLevel
        : levelForScore(decorLevels, baselineScore, currentDecorLevel);

    const baselineCountByBase = new Map<number, number>();
    for (const p of baselinePlaced) {
        baselineCountByBase.set(p.baseId, (baselineCountByBase.get(p.baseId) || 0) + 1);
    }

    const isBuyableSkin = (s: CatalogSkin): boolean => (
        !s.owned
        && s.unlocked
        && s.skinBonus > 0
        && !excludeSet.has(s.skinId)
        && (options.allowDiamond || (s.currencyId !== DIAMOND_ID && !(maxExcludedDiamondSkinPrice > 0 && s.price <= maxExcludedDiamondSkinPrice)))
    );

    let purchasableSkinCount = 0;
    if (!options.excludeAllNewSkins) {
        for (const [baseId, count] of baselineCountByBase.entries()) {
            if (count <= 0) continue;
            for (const s of skinsByBase.get(baseId) || []) {
                if (isBuyableSkin(s)) purchasableSkinCount += 1;
            }
        }
    }

    // 统一输出构造器（内置绝对零降分硬底线与可观测诊断字段）
    const finalizeResult = (
        chosenPlacements: NormalizedFurniture[],
        targetLevel: number,
        targetScore: number,
        purchasedItems: Array<{ kind: 'furniture' | 'skin'; itemId: number; name: string; count: number; unitPrice: number; totalPrice: number; scoreGain: number }>,
        notes: string[],
        zeroPurchaseReason = '',
    ) => {
        let safePlacements = chosenPlacements;
        let safePurchased = purchasedItems;
        let safeNotes = budgetClamped && requestedBudget !== null
            ? [`输入预算（${requestedBudget}）超过当前拥有餐厅金币，已自动调整为当前全部余额（${budget}）`, ...notes]
            : [...notes];
        let safeZeroReason = zeroPurchaseReason;
        let finalScore = estimateScore(safePlacements);
        let diff = buildLayoutDiff(serverPlacements, safePlacements, layoutId);

        if (finalScore < effectiveCurrentScore || !withinProtocolDiffCap(diff)) {
            safePlacements = currentServerNormalized;
            safePurchased = [];
            finalScore = effectiveCurrentScore;
            diff = buildLayoutDiff(serverPlacements, safePlacements, layoutId);
            safeNotes = ['当前布局已是本策略下的最高评分，已保留现有布局（评分不降）'];
            safeZeroReason = '候选方案未超过当前评分或超出单次 80 件变动上限，已保留现有布局';
        }

        const changedCount = diff.added.length + diff.updated.length + diff.removedInstanceIds.length;
        const finalLevel = changedCount === 0
            ? currentDecorLevel
            : levelForScore(decorLevels, finalScore, currentDecorLevel);
        const estimatedCost = safePurchased.reduce((sum, p) => sum + p.totalPrice, 0);
        const ownedReusedCount = safePlacements.filter(p => p.isOwnedInstance).length;
        const newFurnitureCount = safePlacements.filter(p => p.isNewPurchase).length;

        const draftPlacements = safePlacements.map(p => ({
            instanceId: p.instanceId,
            furnitureCfgId: p.furnitureCfgId,
            itemId: p.itemId,
            baseId: p.baseId,
            skinId: p.skinId,
            pos: { ...p.pos },
            furnitureName: p.furnitureName,
            furnitureType: p.furnitureType,
            furnitureTypeCode: p.furnitureTypeCode,
            furnitureCategory: p.furnitureCategory,
            furnitureIcon: p.furnitureIcon,
            fallbackIcon: p.fallbackIcon,
            iconFallback: p.iconFallback,
            skinTheme: p.skinTheme,
            hasIcon: p.hasIcon,
            gridWidth: p.gridWidth,
            gridHeight: p.gridHeight,
            defaultDirection: p.defaultDirection,
            directionMask: p.directionMask,
            canDrag: p.canDrag,
            placeLayer: p.placeLayer,
        }));

        return {
            strategy: options.onlyOwned ? 'onlyOwned' : (options.strategy || 'minCostThreshold'),
            currentLevel: currentDecorLevel,
            currentScore: effectiveCurrentScore,
            baselineLevel,
            baselineScore,
            targetLevel,
            targetScore,
            plannedLevel: finalLevel,
            plannedScore: finalScore,
            reachedTarget: finalScore >= targetScore,
            budget,
            ownedGold,
            requestedBudget,
            budgetClamped,
            estimatedCost,
            ownedReusedCount,
            newFurnitureCount,
            changedCount,
            purchasedItems: safePurchased,
            notes: safeNotes,
            diagnostics: {
                effectiveBudget: budget,
                purchasableFurnitureCount: purchasableFurniture.length,
                purchasableSkinCount,
                zeroPurchaseReason: safePurchased.length > 0 ? '' : safeZeroReason,
            },
            layoutChange: diff,
            draftPlacements,
            roomGrid: { cols, rows },
        };
    };

    // 若仅用已有物品或预算为 0，直接返回增量 0 成本最高分基线
    if (options.onlyOwned || budget <= 0) {
        const notes: string[] = [];
        const zeroReason = options.onlyOwned ? '已勾选仅使用已有物品（0花费）' : '当前可用预算为 0';
        if (baselineScore > effectiveCurrentScore) {
            notes.push(options.onlyOwned
                ? `已按「纯已有物品（0花费）」最大化评分（${effectiveCurrentScore} → ${baselineScore} 分）`
                : `当前可用预算为 0，已用已有物品与皮肤最大化评分（${effectiveCurrentScore} → ${baselineScore} 分）`);
        } else {
            notes.push(options.onlyOwned
                ? '已有物品与皮肤已达到 0 花费最高评分，已保留当前布局'
                : '当前可用预算为 0 且已有布局已是 0 花费最高评分，已保留当前布局');
        }
        const nextRow = decorLevels.find(r => r.level > currentDecorLevel);
        return finalizeResult(
            baselinePlaced,
            baselineLevel,
            nextRow?.requiredScore ?? baselineScore,
            [],
            notes,
            zeroReason,
        );
    }

    // =========================================================================
    // 阶段 2 & 3：构造分组候选 + 卡线升级（目标 > currentDecorLevel）或预算内最高评分兜底
    // =========================================================================
    const baselineFixedPlaced = baselinePlaced.filter(p => !p.canDrag);
    const baselineMovablePlaced = baselinePlaced.filter(p => p.canDrag);
    const baselineMovableByType = new Map<number, NormalizedFurniture[]>();
    for (const p of baselineMovablePlaced) {
        const list = baselineMovableByType.get(p.furnitureTypeCode) || [];
        list.push(p);
        baselineMovableByType.set(p.furnitureTypeCode, list);
    }

    const purchasableByType = new Map<number, CatalogFurniture[]>();
    for (const item of purchasableFurniture) {
        const list = purchasableByType.get(item.typeCode) || [];
        list.push(item);
        purchasableByType.set(item.typeCode, list);
    }

    // baselineCountByBase 已在阶段 1 结束时计算完成

    const baseDiff = buildLayoutDiff(serverPlacements, baselinePlaced, layoutId);
    const maxAddedAllowed = Math.max(0, MAX_LAYOUT_CHANGE_ITEMS - baseDiff.added.length);
    const maxUpdatedAllowed = Math.max(0, MAX_LAYOUT_CHANGE_ITEMS - baseDiff.updated.length);
    const maxRemovedAllowed = Math.max(0, MAX_LAYOUT_CHANGE_ITEMS - baseDiff.removedInstanceIds.length);

    const buildFurnitureGroupsForDp = (): DpOption[][] => {
        const groups: DpOption[][] = [];
        const allTypes = new Set<number>([...purchasableByType.keys()]);

        for (const typeCode of allTypes) {
            const cands = purchasableByType.get(typeCode) || [];
            if (!cands.length) continue;
            const fixedCnt = fixedCountByType.get(typeCode) || 0;
            const ownedPlaced = [...(baselineMovableByType.get(typeCode) || [])].sort((a, b) => a.totalScore - b.totalScore);
            // 无类型上限（如摆件/地毯/墙饰未配置 typeLimit）时，空槽数仅受单次 80 件协议新增上限、空间网格与预算约束
            const rawLimit = typeLimits.has(typeCode)
                ? typeLimits.get(typeCode)!
                : ownedPlaced.length + fixedCnt + maxAddedAllowed;
            const maxMovableSlots = Math.min(
                Math.max(0, rawLimit - fixedCnt),
                ownedPlaced.length + maxAddedAllowed,
            );
            const emptySlots = Math.max(0, maxMovableSlots - ownedPlaced.length);

            const slotBaselines: Array<{ replaced: NormalizedFurniture | null; baseVal: number }> = [];
            for (let i = 0; i < emptySlots; i++) {
                slotBaselines.push({ replaced: null, baseVal: 0 });
            }
            let replaceableCount = 0;
            for (const oldItem of ownedPlaced) {
                if (replaceableCount >= maxRemovedAllowed) break;
                slotBaselines.push({ replaced: oldItem, baseVal: oldItem.baseScore });
                replaceableCount += 1;
            }
            if (!slotBaselines.length) continue;

            const slotGroups: DpOption[][] = Array.from({ length: slotBaselines.length }, () => []);
            let offset = 0;
            for (const cand of cands) {
                const cap = Math.min(cand.perGoodsCap, slotBaselines.length);
                for (let k = 0; k < cap; k++) {
                    const slotIdx = (offset + k) % slotBaselines.length;
                    const slot = slotBaselines[slotIdx];
                    const candScore = cand.baseScore;
                    const gain = candScore - slot.baseVal;
                    if (gain <= 0) continue;
                    slotGroups[slotIdx].push({
                        gain,
                        cost: cand.price,
                        ref: {
                            kind: 'furniture',
                            typeCode,
                            cand,
                            bestSkin: null,
                            replaced: slot.replaced,
                            candScore,
                        },
                    });
                }
                offset = (offset + cap) % Math.max(1, slotBaselines.length);
            }
            for (const grp of slotGroups) {
                if (grp.length) groups.push(grp);
            }
        }
        return groups;
    };

    const buildSkinGroupsForDp = (): DpOption[][] => {
        const groups: DpOption[][] = [];
        // 皮肤购买组（官方图鉴获取即累加规则）：
        // 任意未拥有且 skinBonus > 0 的皮肤均全额加 +skin.skinBonus；
        // 有 M 件在场实例的品类单次 SaveLayout 最多可挂载 M 套不同新皮肤（每套只占 1 个实例的 updated 名额）。
        if (!options.excludeAllNewSkins && maxUpdatedAllowed > 0) {
            for (const [baseId, count] of baselineCountByBase.entries()) {
                if (count <= 0) continue;
                const buyableSkins = (skinsByBase.get(baseId) || [])
                    .filter(isBuyableSkin)
                    .sort((a, b) => (b.skinBonus / Math.max(1, b.price)) - (a.skinBonus / Math.max(1, a.price)) || b.skinBonus - a.skinBonus);
                if (!buyableSkins.length) continue;
                const numSkinSlots = Math.min(count, buyableSkins.length, maxUpdatedAllowed);
                const skinSlotGroups: DpOption[][] = Array.from({ length: numSkinSlots }, () => []);
                for (let i = 0; i < buyableSkins.length; i++) {
                    const skin = buyableSkins[i];
                    skinSlotGroups[i % numSkinSlots].push({
                        gain: skin.skinBonus,
                        cost: skin.price,
                        ref: {
                            kind: 'skin',
                            baseId,
                            skin,
                        },
                    });
                }
                for (const grp of skinSlotGroups) {
                    if (grp.length) groups.push(grp);
                }
            }
        }
        return groups;
    };

    const buildPurchasedSummary = (placedList: NormalizedFurniture[]) => {
        const purchaseSummaryMap = new Map<string, { kind: 'furniture' | 'skin'; itemId: number; name: string; count: number; unitPrice: number; totalPrice: number; scoreGain: number }>();
        for (const p of placedList) {
            if (!p.isNewPurchase) continue;
            const key = `f:${p.furnitureCfgId}`;
            const prev = purchaseSummaryMap.get(key);
            if (prev) {
                prev.count += 1;
                prev.totalPrice += p.price;
                prev.scoreGain += p.baseScore;
            } else {
                purchaseSummaryMap.set(key, {
                    kind: 'furniture',
                    itemId: p.furnitureCfgId,
                    name: p.name,
                    count: 1,
                    unitPrice: p.price,
                    totalPrice: p.price,
                    scoreGain: p.baseScore,
                });
            }
        }
        const seenNewSkinIds = new Set<number>();
        for (const p of placedList) {
            if (p.skinId > 0 && !ownedSkinIdSet.has(p.skinId) && !seenNewSkinIds.has(p.skinId)) {
                const skin = skinById.get(p.skinId);
                if (!skin) continue;
                seenNewSkinIds.add(p.skinId);
                purchaseSummaryMap.set(`s:${skin.skinId}`, {
                    kind: 'skin',
                    itemId: skin.skinId,
                    name: skin.name,
                    count: 1,
                    unitPrice: skin.price,
                    totalPrice: skin.price,
                    scoreGain: skin.skinBonus,
                });
            }
        }
        return Array.from(purchaseSummaryMap.values());
    };

    const makeNewFurnitureItem = (cand: CatalogFurniture, bestSkin: CatalogSkin | null): NormalizedFurniture => {
        const baseItem: NormalizedFurniture = {
            instanceId: 0,
            furnitureCfgId: cand.itemId,
            itemId: cand.itemId,
            baseId: cand.baseId,
            skinId: 0,
            name: cand.name,
            furnitureName: cand.name,
            furnitureType: cand.furnitureType,
            furnitureTypeCode: cand.typeCode,
            furnitureCategory: cand.category,
            furnitureIcon: cand.furnitureIcon,
            fallbackIcon: cand.fallbackIcon,
            iconFallback: cand.iconFallback,
            skinTheme: cand.skinTheme,
            hasIcon: cand.hasIcon,
            gridWidth: cand.gridWidth,
            gridHeight: cand.gridHeight,
            defaultDirection: cand.defaultDirection,
            directionMask: cand.directionMask,
            canDrag: true,
            placeLayer: cand.placeLayer,
            baseScore: cand.baseScore,
            skinBonus: 0,
            totalScore: cand.baseScore,
            isOwnedInstance: false,
            isNewPurchase: true,
            price: cand.price,
            origPos: null,
            pos: { zoneId: 102, x: 7, y: 3, direction: cand.defaultDirection },
        };
        return bestSkin ? applySkinMeta(baseItem, bestSkin) : baseItem;
    };

    const assignPurchasedSkinsOnce = (
        fixedList: NormalizedFurniture[],
        movableList: NormalizedFurniture[],
        skinsByBaseToBuy: Map<number, CatalogSkin[]>,
    ) => {
        const cursorByBase = new Map<number, number>();
        const applyOnce = (inst: NormalizedFurniture): NormalizedFurniture => {
            const list = skinsByBaseToBuy.get(inst.baseId);
            if (!list || !list.length) return inst;
            const idx = cursorByBase.get(inst.baseId) || 0;
            if (idx >= list.length) return inst;
            cursorByBase.set(inst.baseId, idx + 1);
            return applySkinMeta(inst, list[idx]);
        };
        return {
            nextFixed: fixedList.map(applyOnce),
            nextMovable: movableList.map(applyOnce),
        };
    };

    const materializeChosen = (chosen: DpOption[], requireExactScore?: number) => {
        const replacedInstanceIds = new Set<number>();
        const replacedByNewItem = new Map<NormalizedFurniture, NormalizedFurniture>();
        const newPurchasedFurniture: NormalizedFurniture[] = [];
        const purchasedSkinsByBase = new Map<number, CatalogSkin[]>();

        for (const opt of chosen) {
            if (opt.ref.kind === 'furniture') {
                const newItem = makeNewFurnitureItem(opt.ref.cand, null);
                if (opt.ref.replaced) {
                    replacedInstanceIds.add(opt.ref.replaced.instanceId);
                    replacedByNewItem.set(newItem, opt.ref.replaced);
                }
                newPurchasedFurniture.push(newItem);
            } else if (opt.ref.kind === 'skin') {
                const list = purchasedSkinsByBase.get(opt.ref.baseId) || [];
                if (!list.some(s => s.skinId === opt.ref.skin.skinId)) {
                    list.push(opt.ref.skin);
                    purchasedSkinsByBase.set(opt.ref.baseId, list);
                }
            }
        }

        const rawMovable = [
            ...baselineMovablePlaced.filter(p => !replacedInstanceIds.has(p.instanceId)),
            ...newPurchasedFurniture,
        ];
        const { nextFixed, nextMovable } = assignPurchasedSkinsOnce(baselineFixedPlaced, rawMovable, purchasedSkinsByBase);

        let placedResult = layoutPlacementsFourLayers(nextFixed, nextMovable, cols, rows);
        // 若某个「以新换旧」的新家具因空间放不下而落入 unplaced，恢复被它替换的原家具，防止无故降分
        if (placedResult.unplaced.length > 0 && replacedByNewItem.size > 0) {
            const restored: NormalizedFurniture[] = [];
            for (const unp of placedResult.unplaced) {
                const orig = replacedByNewItem.get(unp);
                if (orig) restored.push(orig);
            }
            if (restored.length > 0) {
                const survivedNew = placedResult.placed.filter(p => p.isNewPurchase);
                const rawSurvived = [
                    ...baselineMovablePlaced.filter(p => !replacedInstanceIds.has(p.instanceId)),
                    ...restored,
                    ...survivedNew,
                ];
                const reassigned = assignPurchasedSkinsOnce(baselineFixedPlaced, rawSurvived, purchasedSkinsByBase);
                placedResult = layoutPlacementsFourLayers(reassigned.nextFixed, reassigned.nextMovable, cols, rows);
            }
        }

        const placedScore = estimateScore(placedResult.placed);
        if (requireExactScore !== undefined && placedScore < requireExactScore) return null;

        const diff = buildLayoutDiff(serverPlacements, placedResult.placed, layoutId);
        if (!withinProtocolDiffCap(diff)) return null;

        const purchasedItems = buildPurchasedSummary(placedResult.placed);
        const totalCost = purchasedItems.reduce((s, x) => s + x.totalPrice, 0);
        if (totalCost > budget) return null;

        return {
            ok: true,
            placements: placedResult.placed,
            purchasedItems,
            unplacedCount: placedResult.unplaced.length,
            cost: totalCost,
            score: placedScore,
        };
    };

    /**
     * 空间感知的预算贪心填充器（严格先买皮肤，剩余预算再买摆件/地毯/墙饰）：
     * 1. 先用预算购买可购未拥有皮肤（每套新皮肤只挂到该品类的 1 个空闲实例上，省 updated 配额）；
     * 2. 再用剩余预算在真实 SpatialGrid 上逐件试摆可买摆件/地毯/墙饰，确保预算内能买且能摆下的最高分组合落盘。
     */
    const fillBudgetSpatially = (
        seedPlacements: NormalizedFurniture[],
        mode: 'ratio' | 'gain',
    ) => {
        const grid = new SpatialGrid(cols, rows);
        const currentPlaced: NormalizedFurniture[] = seedPlacements.map(p => ({ ...p, pos: { ...p.pos } }));
        for (const p of currentPlaced) {
            grid.place(p.furnitureTypeCode, p.gridWidth, p.gridHeight, p.pos);
        }
        const initialDiff = buildLayoutDiff(serverPlacements, currentPlaced, layoutId);
        let addedUsed = initialDiff.added.length;
        const typeCounts = new Map<number, number>();
        const goodsUsed = new Map<number, number>();
        for (const p of currentPlaced) {
            typeCounts.set(p.furnitureTypeCode, (typeCounts.get(p.furnitureTypeCode) || 0) + 1);
            if (p.isNewPurchase) {
                goodsUsed.set(p.furnitureCfgId, (goodsUsed.get(p.furnitureCfgId) || 0) + 1);
            }
        }
        let spent = buildPurchasedSummary(currentPlaced).reduce((s, x) => s + x.totalPrice, 0);
        let remainingBudget = Math.max(0, budget - spent);

        // 第一步：优先购买未拥有皮肤（不占地面空间，每套仅改 1 个空闲实例的 skinId）
        if (!options.excludeAllNewSkins && remainingBudget > 0) {
            const purchasedSkinIds = new Set<number>();
            const usedInstanceIndexes = new Set<number>();
            const presentBaseIds = new Set<number>();
            for (let i = 0; i < currentPlaced.length; i++) {
                const p = currentPlaced[i];
                presentBaseIds.add(p.baseId);
                if (p.skinId > 0 && !ownedSkinIdSet.has(p.skinId)) {
                    purchasedSkinIds.add(p.skinId);
                    usedInstanceIndexes.add(i);
                }
            }
            const skinOpts: Array<{ baseId: number; skin: CatalogSkin; gain: number }> = [];
            for (const baseId of presentBaseIds) {
                for (const skin of skinsByBase.get(baseId) || []) {
                    if (purchasedSkinIds.has(skin.skinId) || !isBuyableSkin(skin) || skin.price > remainingBudget) continue;
                    skinOpts.push({ baseId, skin, gain: skin.skinBonus });
                }
            }
            skinOpts.sort((a, b) => {
                if (mode === 'gain') {
                    return b.gain - a.gain || a.skin.price - b.skin.price;
                }
                return (b.gain / Math.max(1, b.skin.price)) - (a.gain / Math.max(1, a.skin.price)) || b.gain - a.gain;
            });
            for (const opt of skinOpts) {
                if (purchasedSkinIds.has(opt.skin.skinId) || opt.skin.price > remainingBudget) continue;
                const targetIdx = currentPlaced.findIndex((p, idx) => p.baseId === opt.baseId && !usedInstanceIndexes.has(idx));
                if (targetIdx < 0) continue;
                const prevItem = currentPlaced[targetIdx];
                currentPlaced[targetIdx] = applySkinMeta(prevItem, opt.skin);
                const trialDiff = buildLayoutDiff(serverPlacements, currentPlaced, layoutId);
                if (!withinProtocolDiffCap(trialDiff)) {
                    currentPlaced[targetIdx] = prevItem;
                    continue;
                }
                purchasedSkinIds.add(opt.skin.skinId);
                usedInstanceIndexes.add(targetIdx);
                spent += opt.skin.price;
                remainingBudget = Math.max(0, budget - spent);
            }
        }

        // 第二步：用剩余预算在真实 SpatialGrid 上试摆可买摆件/地毯/墙饰
        const furniturePool = [...purchasableFurniture].map(cand => ({
            cand,
            score: cand.baseScore,
        })).filter(x => x.score > 0 && x.cand.price <= remainingBudget);

        furniturePool.sort((a, b) => {
            if (mode === 'gain') {
                return b.score - a.score || a.cand.price - b.cand.price || (a.cand.gridWidth * a.cand.gridHeight) - (b.cand.gridWidth * b.cand.gridHeight);
            }
            const ra = a.score / Math.max(1, a.cand.price);
            const rb = b.score / Math.max(1, b.cand.price);
            return rb - ra || b.score - a.score || a.cand.price - b.cand.price;
        });

        let progressed = true;
        while (progressed && addedUsed < MAX_LAYOUT_CHANGE_ITEMS && remainingBudget > 0) {
            progressed = false;
            for (const entry of furniturePool) {
                if (addedUsed >= MAX_LAYOUT_CHANGE_ITEMS || remainingBudget <= 0) break;
                const { cand } = entry;
                if (cand.price > remainingBudget) continue;
                const usedCnt = goodsUsed.get(cand.itemId) || 0;
                if (usedCnt >= cand.perGoodsCap) continue;
                const curTypeCnt = typeCounts.get(cand.typeCode) || 0;
                if (typeLimits.has(cand.typeCode) && curTypeCnt >= typeLimits.get(cand.typeCode)!) continue;

                const draftItem = makeNewFurnitureItem(cand, null);
                const spot = grid.findSpot(draftItem);
                if (!spot) continue;

                grid.place(draftItem.furnitureTypeCode, draftItem.gridWidth, draftItem.gridHeight, spot);
                currentPlaced.push({ ...draftItem, pos: spot });
                typeCounts.set(cand.typeCode, curTypeCnt + 1);
                goodsUsed.set(cand.itemId, usedCnt + 1);
                addedUsed += 1;
                spent += cand.price;
                remainingBudget = Math.max(0, budget - spent);
                progressed = true;
                break;
            }
        }

        const diff = buildLayoutDiff(serverPlacements, currentPlaced, layoutId);
        if (!withinProtocolDiffCap(diff)) return null;
        const purchasedItems = buildPurchasedSummary(currentPlaced);
        const totalCost = purchasedItems.reduce((s, x) => s + x.totalPrice, 0);
        if (totalCost > budget) return null;
        const finalScore = estimateScore(currentPlaced);
        return {
            ok: true,
            placements: currentPlaced,
            purchasedItems,
            unplacedCount: 0,
            cost: totalCost,
            score: finalScore,
        };
    };

    if (options.strategy === 'upgradeAll') {
        const grid = new SpatialGrid(cols, rows);
        const currentPlaced: NormalizedFurniture[] = baselinePlaced.map(p => ({ ...p, pos: { ...p.pos } }));
        for (const p of currentPlaced) {
            grid.place(p.furnitureTypeCode, p.gridWidth, p.gridHeight, p.pos);
        }
        const initialDiff = buildLayoutDiff(serverPlacements, currentPlaced, layoutId);
        let addedUsed = initialDiff.added.length;
        const typeCounts = new Map<number, number>();
        const goodsUsed = new Map<number, number>();
        for (const p of currentPlaced) {
            typeCounts.set(p.furnitureTypeCode, (typeCounts.get(p.furnitureTypeCode) || 0) + 1);
            if (p.isNewPurchase) {
                goodsUsed.set(p.furnitureCfgId, (goodsUsed.get(p.furnitureCfgId) || 0) + 1);
            }
        }
        let spent = buildPurchasedSummary(currentPlaced).reduce((s, x) => s + x.totalPrice, 0);
        let remainingBudget = Math.max(0, budget - spent);

        const tryPlaceNewFurniture = (cand: CatalogFurniture): boolean => {
            if (addedUsed >= MAX_LAYOUT_CHANGE_ITEMS || cand.price > remainingBudget) return false;
            const usedCnt = goodsUsed.get(cand.itemId) || 0;
            if (usedCnt >= cand.perGoodsCap) return false;
            const curTypeCnt = typeCounts.get(cand.typeCode) || 0;
            if (typeLimits.has(cand.typeCode) && curTypeCnt >= typeLimits.get(cand.typeCode)!) return false;
            const draftItem = makeNewFurnitureItem(cand, null);
            const spot = grid.findSpot(draftItem);
            if (!spot) return false;
            const nextPlaced = [...currentPlaced, { ...draftItem, pos: spot }];
            const trialDiff = buildLayoutDiff(serverPlacements, nextPlaced, layoutId);
            if (!withinProtocolDiffCap(trialDiff)) return false;
            grid.place(draftItem.furnitureTypeCode, draftItem.gridWidth, draftItem.gridHeight, spot);
            currentPlaced.push({ ...draftItem, pos: spot });
            typeCounts.set(cand.typeCode, curTypeCnt + 1);
            goodsUsed.set(cand.itemId, usedCnt + 1);
            addedUsed += 1;
            spent += cand.price;
            remainingBudget = Math.max(0, budget - spent);
            return true;
        };

        // A. 优先购置并摆放核心功能设施（灶台 → 桌椅 → 出餐台 → 学艺台），直到达类型上限或预算耗尽
        for (const coreType of CORE_FACILITY_TYPE_ORDER) {
            const cands = purchasableFurniture
                .filter(c => c.typeCode === coreType)
                .sort((a, b) => b.baseScore - a.baseScore || a.price - b.price || a.itemId - b.itemId);
            if (!cands.length) continue;
            let progressed = true;
            while (progressed && addedUsed < MAX_LAYOUT_CHANGE_ITEMS && remainingBudget > 0) {
                progressed = false;
                for (const cand of cands) {
                    if (tryPlaceNewFurniture(cand)) {
                        progressed = true;
                        break;
                    }
                }
            }
        }

        // B. 优先为核心设施及基础设施升级高分美食金币皮肤（每套新皮肤绑定 1 个空闲实例）
        if (!options.excludeAllNewSkins && remainingBudget > 0) {
            const purchasedSkinIds = new Set<number>();
            const usedInstanceIndexes = new Set<number>();
            const baseTypeMap = new Map<number, number>();
            for (let i = 0; i < currentPlaced.length; i++) {
                const p = currentPlaced[i];
                if (!baseTypeMap.has(p.baseId)) baseTypeMap.set(p.baseId, p.furnitureTypeCode);
                if (p.skinId > 0 && !ownedSkinIdSet.has(p.skinId)) {
                    purchasedSkinIds.add(p.skinId);
                    usedInstanceIndexes.add(i);
                }
            }
            const skinRank = (tc: number) => {
                const idx = SKIN_TYPE_PRIORITY.indexOf(tc);
                return idx >= 0 ? idx : SKIN_TYPE_PRIORITY.length;
            };
            const skinOpts: Array<{ baseId: number; typeCode: number; skin: CatalogSkin }> = [];
            for (const [baseId, typeCode] of baseTypeMap.entries()) {
                for (const skin of skinsByBase.get(baseId) || []) {
                    if (purchasedSkinIds.has(skin.skinId) || !isBuyableSkin(skin) || skin.price > remainingBudget) continue;
                    skinOpts.push({ baseId, typeCode, skin });
                }
            }
            skinOpts.sort((a, b) =>
                skinRank(a.typeCode) - skinRank(b.typeCode)
                || b.skin.skinBonus - a.skin.skinBonus
                || a.skin.price - b.skin.price
                || a.skin.skinId - b.skin.skinId,
            );
            for (const opt of skinOpts) {
                if (purchasedSkinIds.has(opt.skin.skinId) || opt.skin.price > remainingBudget) continue;
                const targetIdx = currentPlaced.findIndex((p, idx) => p.baseId === opt.baseId && !usedInstanceIndexes.has(idx));
                if (targetIdx < 0) continue;
                const prevItem = currentPlaced[targetIdx];
                currentPlaced[targetIdx] = applySkinMeta(prevItem, opt.skin);
                const trialDiff = buildLayoutDiff(serverPlacements, currentPlaced, layoutId);
                if (!withinProtocolDiffCap(trialDiff)) {
                    currentPlaced[targetIdx] = prevItem;
                    continue;
                }
                purchasedSkinIds.add(opt.skin.skinId);
                usedInstanceIndexes.add(targetIdx);
                spent += opt.skin.price;
                remainingBudget = Math.max(0, budget - spent);
            }
        }

        // C. 剩余预算补齐其他已解锁可购家具（地毯/摆件/墙饰/招牌等，高分优先）
        const remainingFurniture = purchasableFurniture
            .filter(c => !CORE_FACILITY_TYPE_ORDER.includes(c.typeCode))
            .sort((a, b) => b.baseScore - a.baseScore || a.price - b.price || (a.gridWidth * a.gridHeight) - (b.gridWidth * b.gridHeight));
        let progressed = true;
        while (progressed && addedUsed < MAX_LAYOUT_CHANGE_ITEMS && remainingBudget > 0) {
            progressed = false;
            for (const cand of remainingFurniture) {
                if (tryPlaceNewFurniture(cand)) {
                    progressed = true;
                    break;
                }
            }
        }

        const purchasedItems = buildPurchasedSummary(currentPlaced);
        const finalScore = estimateScore(currentPlaced);
        const nextLevelRow = decorLevels.find(r => r.level > currentDecorLevel);
        const upgradeNotes: string[] = [];
        let zeroReason = '';
        if (purchasedItems.length > 0 || finalScore > effectiveCurrentScore) {
            const totalBought = purchasedItems.reduce((s, x) => s + x.count, 0);
            upgradeNotes.push(totalBought > 0
                ? `已按全量自动升级策略规划 ${totalBought} 项设施/皮肤升级（${effectiveCurrentScore} → ${finalScore} 分，预计花费 ${spent} 美食金币）`
                : `已使用仓库已有设施完成升级（${effectiveCurrentScore} → ${finalScore} 分，0 花费）`);
        } else {
            const allPrices: number[] = [];
            for (const c of purchasableFurniture) {
                const curTypeCnt = typeCounts.get(c.typeCode) || 0;
                if (!typeLimits.has(c.typeCode) || curTypeCnt < typeLimits.get(c.typeCode)!) {
                    allPrices.push(c.price);
                }
            }
            if (!options.excludeAllNewSkins) {
                for (const [baseId, count] of baselineCountByBase.entries()) {
                    if (count <= 0) continue;
                    for (const s of skinsByBase.get(baseId) || []) {
                        if (isBuyableSkin(s)) allPrices.push(s.price);
                    }
                }
            }
            if (allPrices.length === 0) {
                zeroReason = '所有已解锁设施与皮肤均已升满或达上限';
            } else {
                const minPrice = Math.min(...allPrices);
                zeroReason = budget < minPrice
                    ? `预算（${budget}）低于最便宜可升级项单价（${minPrice}）`
                    : '当前房间空间不足或已达单次变动上限';
            }
            upgradeNotes.push(`当前无可自动升级的设施或皮肤（${zeroReason}）`);
        }
        return finalizeResult(
            currentPlaced,
            nextLevelRow ? nextLevelRow.level : currentDecorLevel,
            nextLevelRow ? nextLevelRow.requiredScore : finalScore,
            purchasedItems,
            upgradeNotes,
            zeroReason,
        );
    }

    const skinGroups = buildSkinGroupsForDp();
    const furnitureGroups = buildFurnitureGroupsForDp();
    const groups = [...skinGroups, ...furnitureGroups];

    const pruneRedundantForTarget = (chosenList: DpOption[], targetScore: number): DpOption[] => {
        // 反向冗余裁剪：同等条件下优先保留皮肤、先裁剪摆件（同类按花费降序、增益升序裁剪）
        let activeChosen = [...chosenList];
        const calcTotalGain = (list: DpOption[]) => list.reduce((s, x) => s + x.gain, 0);
        const sortedForPrune = [...activeChosen].sort((a, b) => {
            const kindA = a.ref.kind === 'furniture' ? 0 : 1;
            const kindB = b.ref.kind === 'furniture' ? 0 : 1;
            return kindA - kindB || b.cost - a.cost || a.gain - b.gain;
        });
        for (const candidate of sortedForPrune) {
            const idx = activeChosen.indexOf(candidate);
            if (idx < 0) continue;
            const without = activeChosen.filter((_, i) => i !== idx);
            if (baselineScore + calcTotalGain(without) >= targetScore) {
                activeChosen = without;
            }
        }
        return activeChosen;
    };

    const tryBuildPlanForTarget = (targetScore: number) => {
        if (baselineScore >= targetScore) {
            return {
                ok: true,
                placements: baselinePlaced,
                purchasedItems: [] as any[],
                cost: 0,
                score: baselineScore,
            };
        }
        const neededDelta = targetScore - baselineScore;

        // 1) 优先尝试仅用可购皮肤卡线跨过目标门槛（最小花费不多买）
        if (skinGroups.length > 0) {
            const skinOnlySolved = solveMinCostGroupedKnapsack(skinGroups, neededDelta, budget);
            if (skinOnlySolved.feasible) {
                const pruned = pruneRedundantForTarget(skinOnlySolved.chosen, targetScore);
                const attempt = materializeChosen(pruned, targetScore);
                if (attempt && attempt.ok) return attempt;
            }

            // 2) 单靠皮肤仍有缺口时：优先用高性价比皮肤覆盖尽可能多的缺口，剩余缺口再由家具精准补齐
            const skinMaxPick = solveMaxScoreGroupedKnapsack(skinGroups, budget);
            if (skinMaxPick.chosen.length > 0 && skinMaxPick.gain < neededDelta) {
                const remDelta = neededDelta - skinMaxPick.gain;
                const remBudget = Math.max(0, budget - skinMaxPick.cost);
                const furnSolved = solveMinCostGroupedKnapsack(furnitureGroups, remDelta, remBudget);
                if (furnSolved.feasible) {
                    const combined = pruneRedundantForTarget([...skinMaxPick.chosen, ...furnSolved.chosen], targetScore);
                    const attempt = materializeChosen(combined, targetScore);
                    if (attempt && attempt.ok) return attempt;
                }
            }
        }

        // 3) 联合分组背包兜底（防止高价皮肤耗尽预算导致漏解，裁剪时仍优先保留皮肤、先裁摆件）
        const solved = solveMinCostGroupedKnapsack(groups, neededDelta, budget);
        if (!solved.feasible) return null;

        const pruned = pruneRedundantForTarget(solved.chosen, targetScore);
        return materializeChosen(pruned, targetScore);
    };

    // 卡线升级仅针对高于当前等级（level > currentDecorLevel）的目标
    const notes: string[] = [];
    let higherLevels = decorLevels.filter(r => r.level > currentDecorLevel);
    if (options.targetLevelOverride && options.targetLevelOverride > currentDecorLevel) {
        const overrideRow = decorLevels.find(r => r.level === options.targetLevelOverride);
        if (overrideRow) {
            higherLevels = decorLevels.filter(r => r.level > currentDecorLevel && r.level <= overrideRow.level);
        } else {
            notes.push(`未找到 Lv.${options.targetLevelOverride} 门槛配置，已自动按最高可达等级规划`);
        }
    }

    // 按等级降序尝试：首个合法解即为最高可达等级的卡线最少花费解
    higherLevels.sort((a, b) => b.level - a.level);
    for (const row of higherLevels) {
        const attempt = tryBuildPlanForTarget(row.requiredScore);
        if (attempt && attempt.ok) {
            if (options.targetLevelOverride && row.level < options.targetLevelOverride) {
                notes.push(`受预算或上限限制无法直达 Lv.${options.targetLevelOverride}，已自动降级为最高可达 Lv.${row.level}`);
            }
            if (attempt.cost === 0) {
                notes.push(`仅复用已有家具与皮肤即可达成 Lv.${row.level}（0 花费）`);
            } else {
                const totalBought = (attempt.purchasedItems as any[]).reduce((s: number, x: any) => s + Number(x.count || 0), 0);
                notes.push(`预算 ${budget} 金币：新购 ${totalBought} 件，卡线达成 Lv.${row.level}（门槛 ${row.requiredScore} 分），预计花费 ${attempt.cost} 美食金币`);
            }
            return finalizeResult(attempt.placements, row.level, row.requiredScore, attempt.purchasedItems, notes);
        }
    }

    // =========================================================================
    // 无法升到更高等级时的兜底：两阶段预算分配（先买皮肤，剩余预算再买摆件，绝不降分）
    // =========================================================================
    const nextLevelRow = decorLevels.find(r => r.level > currentDecorLevel);
    const skinMaxSolved = skinGroups.length > 0
        ? solveMaxScoreGroupedKnapsack(skinGroups, budget)
        : { cost: 0, gain: 0, chosen: [] as DpOption[] };
    const remainingBudgetAfterSkins = Math.max(0, budget - skinMaxSolved.cost);
    const furnMaxSolved = furnitureGroups.length > 0 && remainingBudgetAfterSkins > 0
        ? solveMaxScoreGroupedKnapsack(furnitureGroups, remainingBudgetAfterSkins)
        : { cost: 0, gain: 0, chosen: [] as DpOption[] };
    const twoPhaseChosen = [...skinMaxSolved.chosen, ...furnMaxSolved.chosen];
    let bestMaxAttempt: ReturnType<typeof materializeChosen> = null;

    if (twoPhaseChosen.length > 0) {
        let chosenForMax = [...twoPhaseChosen];
        let maxAttempt = materializeChosen(chosenForMax);
        if (!maxAttempt && chosenForMax.length > 1) {
            // 若超出协议改动上限需缩减时，优先保留皮肤、先缩减摆件
            chosenForMax.sort((a, b) => {
                const kindA = a.ref.kind === 'skin' ? 0 : 1;
                const kindB = b.ref.kind === 'skin' ? 0 : 1;
                return kindA - kindB
                    || (b.gain / Math.max(1, b.cost)) - (a.gain / Math.max(1, a.cost))
                    || b.gain - a.gain;
            });
            while (chosenForMax.length > 0 && !maxAttempt) {
                chosenForMax = chosenForMax.slice(0, Math.min(chosenForMax.length - 1, MAX_LAYOUT_CHANGE_ITEMS));
                maxAttempt = materializeChosen(chosenForMax);
            }
        }
        if (maxAttempt && maxAttempt.ok && maxAttempt.score > baselineScore && maxAttempt.score >= effectiveCurrentScore) {
            bestMaxAttempt = maxAttempt;
            // 若 DP 选中项中有部分家具因空间不足未能摆入且还有剩余预算，再用真实网格二次补齐能摆下的小件
            if (maxAttempt.unplacedCount > 0 && maxAttempt.cost < budget) {
                const toppedUp = fillBudgetSpatially(maxAttempt.placements, 'ratio');
                if (toppedUp && toppedUp.score > bestMaxAttempt.score) {
                    bestMaxAttempt = toppedUp;
                }
            }
        }
    }

    // 若两阶段背包因空间冲突或大占格物品落空，直接用真实网格贪心填充兜底（同样先买皮肤再买摆件）
    if (!bestMaxAttempt || bestMaxAttempt.score <= baselineScore) {
        for (const mode of ['ratio', 'gain'] as const) {
            const spatialAttempt = fillBudgetSpatially(baselinePlaced, mode);
            if (spatialAttempt && spatialAttempt.ok && spatialAttempt.score > baselineScore && spatialAttempt.score >= effectiveCurrentScore) {
                if (!bestMaxAttempt || spatialAttempt.score > bestMaxAttempt.score || (spatialAttempt.score === bestMaxAttempt.score && spatialAttempt.cost < bestMaxAttempt.cost)) {
                    bestMaxAttempt = spatialAttempt;
                }
            }
        }
    }

    if (bestMaxAttempt && bestMaxAttempt.ok && bestMaxAttempt.score > baselineScore && bestMaxAttempt.score >= effectiveCurrentScore) {
        const totalBought = bestMaxAttempt.purchasedItems.reduce((s, x) => s + x.count, 0);
        const targetTip = nextLevelRow
            ? `当前预算（${budget}）暂无法升至 Lv.${nextLevelRow.level}（需 ${nextLevelRow.requiredScore} 分）`
            : '已达当前已知最高装修等级';
        notes.push(`${targetTip}，已按预算内最高评分新购 ${totalBought} 件（${effectiveCurrentScore} → ${bestMaxAttempt.score} 分，预计花费 ${bestMaxAttempt.cost} 美食金币）`);
        return finalizeResult(
            bestMaxAttempt.placements,
            nextLevelRow ? nextLevelRow.level : currentDecorLevel,
            nextLevelRow ? nextLevelRow.requiredScore : bestMaxAttempt.score,
            bestMaxAttempt.purchasedItems,
            notes,
        );
    }

    // 明确诊断 0 购买的具体原因，便于用户与排查定位
    const zeroPurchaseReasons: string[] = [];
    const allBuyablePrices: number[] = [];
    for (const c of purchasableFurniture) allBuyablePrices.push(c.price);
    if (!options.excludeAllNewSkins) {
        for (const [baseId, count] of baselineCountByBase.entries()) {
            if (count <= 0) continue;
            for (const s of skinsByBase.get(baseId) || []) {
                if (isBuyableSkin(s)) {
                    allBuyablePrices.push(s.price);
                }
            }
        }
    }
    if (allBuyablePrices.length === 0) {
        zeroPurchaseReasons.push('商店暂无已解锁且可提分的家具/皮肤');
    } else {
        const minPrice = Math.min(...allBuyablePrices);
        if (budget < minPrice) {
            zeroPurchaseReasons.push(`预算（${budget}）低于最便宜可提分项单价（${minPrice}）`);
        } else if (maxAddedAllowed <= 0) {
            zeroPurchaseReasons.push(`已达单次 ${MAX_LAYOUT_CHANGE_ITEMS} 件协议改动上限`);
        } else if (groups.length === 0) {
            zeroPurchaseReasons.push('所有可购家具类型均已达摆放上限且无更高分替换项');
        } else {
            zeroPurchaseReasons.push('房间剩余空位不足，无法摆下预算内任何可购家具');
        }
    }
    const reasonText = zeroPurchaseReasons.join('；');

    if (nextLevelRow) {
        notes.push(baselineScore > effectiveCurrentScore
            ? `当前预算（${budget}）暂无法升至 Lv.${nextLevelRow.level}（需 ${nextLevelRow.requiredScore} 分），已用已有物品最大化评分（${effectiveCurrentScore} → ${baselineScore} 分）；未新购原因：${reasonText}`
            : `当前预算（${budget}）下未新增购买（原因：${reasonText}），已保留当前最高评分布局`);
    } else {
        notes.push(`已达当前已知最高装修等级，未新增购买（原因：${reasonText}），已保留最高评分布局`);
    }
    return finalizeResult(
        baselinePlaced,
        nextLevelRow ? nextLevelRow.level : baselineLevel,
        nextLevelRow ? nextLevelRow.requiredScore : baselineScore,
        [],
        notes,
        reasonText,
    );
}

module.exports = {
    planOptimalDecorLayout,
    ZONE_RULES,
    ALLOWED_OVERLAP_TYPES,
    computeGridBounds,
    effectiveFootprint,
    zoneBounds,
    canTypesOverlap,
    SpatialGrid,
};
