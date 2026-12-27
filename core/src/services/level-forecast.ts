export {};
const { getPlantById } = require('../config/gameConfig');
const { getServerTimeSec } = require('../utils/utils');

const SNAPSHOT_MAX_AGE_SEC = 180;
const HISTORY_MIN_SECONDS = 60;
const num = (value: any) => Number(value?.toString?.() ?? value) || 0;
const seconds = (value: any) => num(value) > 1e12 ? Math.floor(num(value) / 1000) : num(value);

function emptyTheoreticalRate(nowSec: number, reason: string) {
    return { available: false, source: 'unavailable', reason, generatedAt: nowSec * 1000, expPerHour: 0, grossGoldPerHour: 0, netProfitPerHour: 0,
        baseExpPerHour: 0, baseGrossGoldPerHour: 0, plantedCount: 0, growingCount: 0, readyCount: 0, readyExp: 0, byLandLevel: [], missingAnalyticsCount: 0, unknownBuffCount: 0 };
}

interface HarvestEvent { landId: number; at: number; exp: number }

// Count each planted footprint once. Only the current season has a server-supplied maturity time.
function buildHarvestEvents(lands: any[], nowSec: number, getPlant = getPlantById): HarvestEvent[] {
    const events: HarvestEvent[] = [];
    const seen = new Set<number>();
    const slaves = new Set<number>();
    for (const land of lands) for (const id of land.slave_land_ids || []) slaves.add(num(id));
    for (const land of lands) {
        const id = num(land.id); const master = num(land.master_land_id);
        if (!id || seen.has(id) || !land.unlocked || slaves.has(id) || (master && master !== id)) continue;
        seen.add(id);
        const plant = land.plant;
        if (!plant || !Array.isArray(plant.phases)) continue;
        const phases = plant.phases.filter((phase: any) => seconds(phase.begin_time) > 0);
        // The protocol sends a suffix beginning with the current phase; clocks do not advance that state.
        const current = plant.phases[0];
        if (current && (num(current.phase) === 7 || num(current.phase) === 0)) continue;
        const config = getPlant(num(plant.id));
        const configuredPhases = String(config?.grow_phases || '').split(';').filter(Boolean);
        const finalName = configuredPhases.at(-1)?.split(':')[0];
        const explicitMature = phases.find((phase: any) => [6, 19].includes(num(phase.phase)) || num(phase.phase_id) === 19);
        const finalPhase = phases.at(-1);
        const mature = explicitMature || (['成熟', '盛开'].includes(finalName)
            && plant.phases.length <= configuredPhases.length && num(finalPhase?.phase) === 2 ? finalPhase : null);
        if (!mature) continue;
        // Missing server bonus data is unknown, not a zero bonus guessed from the soil colour.
        if (!config || !land.buff || !Number.isFinite(Number(land.buff.plant_exp_bonus))) continue;
        const exp = Math.floor(num(config.exp) * (1 + Math.max(0, num(land.buff.plant_exp_bonus)) / 10000));
        if (exp <= 0) continue;
        events.push({ landId: id, at: Math.max(nowSec, seconds(mature.begin_time)), exp });
    }
    return events.sort((a, b) => a.at - b.at || a.landId - b.landId);
}

function calculateLevelForecast(options: {
    lands?: any[]; nowSec: number; remainingExp: number; historyRate: number;
    connected?: boolean; autoHarvest?: boolean; quiet?: boolean; getPlant?: (id: number) => any;
}) {
    const { nowSec } = options;
    const remainingExp = Math.max(0, num(options.remainingExp));
    const base = { generatedAt: nowSec * 1000, remainingExp, scheduledExp: 0, plotCount: 0, readyExp: 0,
        estimatedAt: null as number | null, source: 'unavailable', automatic: !!options.autoHarvest && !options.quiet };
    if (!options.connected || remainingExp <= 0) return base;
    const events = buildHarvestEvents(options.lands || [], nowSec, options.getPlant);
    base.scheduledExp = events.reduce((sum, event) => sum + event.exp, 0);
    base.plotCount = events.length;
    base.readyExp = events.filter(event => event.at <= nowSec).reduce((sum, event) => sum + event.exp, 0);
    let total = 0;
    for (const event of events) {
        total += event.exp;
        if (total >= remainingExp) return { ...base, source: event.at <= nowSec ? 'ready' : 'planted', estimatedAt: event.at * 1000 };
    }
    // Do not count the same past farm harvest rate alongside scheduled harvests.
    // Extend the remaining gap only after the last known harvest, as a separate historical estimate.
    const rate = Math.max(0, num(options.historyRate));
    if (rate <= 0 || !base.automatic) return base;
    const startAt = events.length ? events[events.length - 1].at : nowSec;
    const estimatedAt = (startAt + Math.ceil((remainingExp - total) / rate * 3600)) * 1000;
    return { ...base, source: events.length ? 'mixed' : 'history', estimatedAt };
}

let revision = 0;
let snapshot: { lands: any[]; gid: number; exp: number; at: number } | null = null;
let rankingsCache: { at: number; rows: any[] } = { at: 0, rows: [] };

function getValidSnapshot(user: any, nowSec: number) {
    const valid = snapshot && snapshot.gid === num(user.gid) && snapshot.exp === num(user.exp)
        && nowSec >= snapshot.at && nowSec - snapshot.at <= SNAPSHOT_MAX_AGE_SEC;
    return valid ? snapshot : null;
}

function getCachedRankings(): any[] {
    const now = Date.now();
    if (!rankingsCache.rows.length || now - rankingsCache.at > 60000) {
        try {
            const { getPlantRankings } = require('./analytics');
            rankingsCache = { at: now, rows: getPlantRankings('exp') };
        } catch {
            // 分析表暂不可用时保留上一份缓存；没有缓存则返回空，由调用方标记 unavailable。
        }
    }
    return rankingsCache.rows;
}

/**
 * 理论农场时均：按当前在种作物 + 服务端 landBuff 计算，不依赖本次运行的收获时点。
 * 经验/时 = 分析基础经验/时 × (1 + 经验加成) ÷ (1 - 生长缩减)
 * 毛金币/时 = 分析基础毛金币/时 × (1 + 产量加成) ÷ (1 - 生长缩减)
 * 净收益/时 = (单次总收入 × (1 + 产量加成) - 种子成本) ÷ (基础生长时间 ÷ (1 - 生长缩减)) × 3600
 * 可收获作物不计入持续时均，单独累计 readyExp；不含变异/图鉴/收藏/化肥等额外加成。
 */
function calculateTheoreticalFarmRates(lands: any[], rankings: any[], nowSec: number) {
    if (!Array.isArray(lands) || !lands.length) return emptyTheoreticalRate(nowSec, 'no_lands');
    const rankById = new Map<number, any>();
    for (const row of rankings || []) {
        const id = num(row?.id);
        if (id > 0) rankById.set(id, row);
    }
    if (!rankById.size) return emptyTheoreticalRate(nowSec, 'analytics_unavailable');
    const readyIds = new Set<number>();
    for (const event of buildHarvestEvents(lands, nowSec)) {
        if (event.at <= nowSec) readyIds.add(event.landId);
    }
    const slaves = new Set<number>();
    for (const land of lands) for (const id of land?.slave_land_ids || []) slaves.add(num(id));
    const seen = new Set<number>();
    let plantedCount = 0, growingCount = 0, readyCount = 0, readyExp = 0, missingAnalyticsCount = 0, unknownBuffCount = 0;
    let expPerHour = 0, grossGoldPerHour = 0, netProfitPerHour = 0, baseExpPerHour = 0, baseGrossGoldPerHour = 0;
    const byLevel = new Map<number, any>();
    for (const land of lands) {
        const id = num(land?.id); const master = num(land?.master_land_id);
        if (!id || seen.has(id) || !land?.unlocked || slaves.has(id) || (master && master !== id)) continue;
        seen.add(id);
        const plant = land.plant;
        if (!plant || !num(plant.id)) continue;
        const buff = land.buff;
        if (!buff || !Number.isFinite(Number(buff.plant_yield_bonus)) || !Number.isFinite(Number(buff.planting_time_reduction)) || !Number.isFinite(Number(buff.plant_exp_bonus))) {
            unknownBuffCount++;
            continue;
        }
        const row = rankById.get(num(plant.id));
        if (!row) {
            missingAnalyticsCount++;
            continue;
        }
        const y = Math.max(0, num(buff.plant_yield_bonus)) / 10000;
        const t = Math.max(0, num(buff.planting_time_reduction)) / 10000;
        const e = Math.max(0, num(buff.plant_exp_bonus)) / 10000;
        const tf = Math.max(0.01, 1 - t);
        const baseExp = num(row.expPerHour); const baseGold = num(row.goldPerHour);
        const income = num(row.income); const seed = num(row.seedPrice); const grow = num(row.growTime);
        const expRate = baseExp * (1 + e) / tf;
        const goldRate = baseGold * (1 + y) / tf;
        const profitRate = grow > 0 ? ((income * (1 + y) - seed) / (grow * tf) * 3600) : 0;
        plantedCount++;
        if (readyIds.has(id)) {
            readyCount++;
            readyExp += grow > 0 ? baseExp * grow / 3600 * (1 + e) : 0;
        } else {
            growingCount++;
            expPerHour += expRate; grossGoldPerHour += goldRate; netProfitPerHour += profitRate;
            baseExpPerHour += baseExp; baseGrossGoldPerHour += baseGold;
            const lv = num(land.level);
            const b = byLevel.get(lv) || { level: lv, count: 0, expPerHour: 0, grossGoldPerHour: 0, netProfitPerHour: 0 };
            b.count++; b.expPerHour += expRate; b.grossGoldPerHour += goldRate; b.netProfitPerHour += profitRate;
            byLevel.set(lv, b);
        }
    }
    return { available: true, source: 'planted_land_buff', generatedAt: nowSec * 1000, expPerHour, grossGoldPerHour, netProfitPerHour,
        baseExpPerHour, baseGrossGoldPerHour, plantedCount, growingCount, readyCount, readyExp,
        byLandLevel: [...byLevel.values()].sort((a, b) => a.level - b.level), missingAnalyticsCount, unknownBuffCount };
}

function getTheoreticalFarmRate(user: any, nowSec: number = getServerTimeSec()) {
    const snap = getValidSnapshot(user, nowSec);
    if (!snap) return emptyTheoreticalRate(nowSec, 'no_land_snapshot');
    const rankings = getCachedRankings();
    if (!rankings.length) return emptyTheoreticalRate(nowSec, 'analytics_unavailable');
    return calculateTheoreticalFarmRates(snap.lands, rankings, nowSec);
}
function invalidateLandForecast() { snapshot = null; revision++; }
function getLandForecastRevision() { return revision; }
function rememberLandForecast(lands: any[], user: any, expectedRevision: number) {
    if (revision !== expectedRevision || !Array.isArray(lands)) return;
    snapshot = { lands, gid: num(user.gid), exp: num(user.exp), at: getServerTimeSec() };
}
function getLevelForecast(user: any, progress: any, stats: any, automation: any, quiet: boolean) {
    const nowSec = getServerTimeSec();
    const valid = getValidSnapshot(user, nowSec);
    const sessionSeconds = Math.max(0, num(stats.sessionElapsedSeconds));
    return calculateLevelForecast({ lands: valid ? valid.lands : [], nowSec,
        remainingExp: progress ? num(progress.needed) - num(progress.current) : 0,
        historyRate: sessionSeconds >= HISTORY_MIN_SECONDS ? Math.max(0, num(stats.sessionExpGained)) / sessionSeconds * 3600 : 0,
        connected: !!stats.connection?.connected, autoHarvest: !!automation?.farm, quiet });
}

module.exports = { buildHarvestEvents, calculateLevelForecast, calculateTheoreticalFarmRates, getTheoreticalFarmRate, invalidateLandForecast, getLandForecastRevision, rememberLandForecast, getLevelForecast };
