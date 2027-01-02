import type { AccountConfig, AutomationConfig, BagSeedFallbackStrategy, FertilizerLandType, IntervalConfig, PlantingStrategy, QuietHoursConfig } from '../../types/config';
import { normalizeAccountConfig as applyAccountRules } from '../../config/account-config-rules';
import { AccountConfigRepository } from './account-config-repository';

const sharedState = require('./shared-state');
const { assertEmailClaimHour } = require('../../utils/hour-of-day');
const { readKnownFriendGidsCache, writeKnownFriendGidsCache } = require('./gid-cache');

const {
    globalConfig,
    normalizeAccountConfig,
    cloneAccountConfig,
    normalizeFertilizerLandTypes,
    normalizeKnownFriendGids,
    normalizeKnownFriendGidSyncCooldownSec,
    normalizeFriendsListCacheTtlSec,
    normalizeEmailClaimHour,
    normalizeBagSeedPriority,
    normalizeBagSeedFallbackStrategy,
    normalizeAutoAcceptFriendMinLevel,
    normalizeAutoAcceptHarvestStealHarvest,
    normalizeAutoAcceptHarvestStealSteal,
    normalizeAltBindMainAccountId,
    normalizeAltWaitStealTimeoutMinutes,
} = sharedState;

function cloneBagSeedLandTypes(input: Record<string, FertilizerLandType[]> | undefined): Record<string, FertilizerLandType[]> {
    const cloned: Record<string, FertilizerLandType[]> = {};
    for (const [seedId, types] of Object.entries(input || {})) {
        cloned[seedId] = [...(types || [])];
    }
    return cloned;
}

const accountConfigs = new AccountConfigRepository({
    resolveId: accountId => sharedState.resolveAccountId(accountId),
    getAccounts: () => globalConfig.accountConfigs,
    getFallback: () => sharedState.accountFallbackConfig,
    setFallback(config) {
        sharedState.accountFallbackConfig = config;
        globalConfig.defaultAccountConfig = cloneAccountConfig(config);
    },
    openPersistence() {
        const { saveGlobalConfig } = require('./global-config');
        return {
            saveAccount: (id, config) => sharedState.configStorage.saveAccount(id, config),
            removeAccount: id => sharedState.configStorage.removeAccount(id),
            saveFallback: config => saveGlobalConfig({ defaultAccountConfig: config }),
        };
    },
});

function getAccountConfigSnapshot(accountId?: unknown): AccountConfig {
    return accountConfigs.read(accountId);
}

function setAccountConfigSnapshot(accountId: unknown, nextConfig: Partial<AccountConfig>, persist = true): AccountConfig {
    if (Object.hasOwn(nextConfig, 'emailClaimHour')) assertEmailClaimHour(nextConfig.emailClaimHour);
    return accountConfigs.save(accountId, nextConfig, persist);
}

function removeAccountConfig(accountId: unknown): void {
    accountConfigs.remove(accountId);
}

function ensureAccountConfig(accountId: unknown, options: { persist?: boolean } = {}): AccountConfig | null {
    return accountConfigs.ensure(accountId, options.persist !== false);
}

function getAutomation(accountId?: unknown): AutomationConfig {
    const automation = { ...getAccountConfigSnapshot(accountId).automation };
    automation.fertilizer_land_types = normalizeFertilizerLandTypes(automation.fertilizer_land_types);
    return automation;
}

function getConfigSnapshot(accountId?: unknown): AccountConfig & { ui: typeof globalConfig.ui } {
    const cfg = getAccountConfigSnapshot(accountId);
    return {
        automation: { ...cfg.automation },
        plantingStrategy: cfg.plantingStrategy,
        prioritize2x2Crops: !!cfg.prioritize2x2Crops,
        prioritizeGrowthTasks: !!cfg.prioritizeGrowthTasks,
        preferredSeedId: cfg.preferredSeedId,
        intervals: { ...cfg.intervals },
        friendQuietHours: { ...cfg.friendQuietHours },
        knownFriendGids: [...(cfg.knownFriendGids || [])],
        knownFriendGidSyncCooldownSec: cfg.knownFriendGidSyncCooldownSec,
        friendsListCacheTtlSec: cfg.friendsListCacheTtlSec,
        friendBlacklist: [...(cfg.friendBlacklist || [])],
        ranchFriendBlacklist: [...(cfg.ranchFriendBlacklist || [])],
        plantBlacklist: [...(cfg.plantBlacklist || [])],
        stealBlacklist: [...(cfg.stealBlacklist || [])],
        stealDelaySeconds: Math.max(0, Math.min(300, Number(cfg.stealDelaySeconds) || 0)),
        stealMatureDelayMinutes: Math.max(0, Math.min(1440, Number(cfg.stealMatureDelayMinutes) || 0)),
        plantOrderRandom: !!cfg.plantOrderRandom,
        plantDelaySeconds: Math.max(0, Math.min(60, Number(cfg.plantDelaySeconds) || 0)),
        fertilizerBuyOrganicCount: Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyOrganicCount) || 0)),
        fertilizerBuyOrganicThresholdHours: Math.max(0, Math.min(990, Number(cfg.fertilizerBuyOrganicThresholdHours) || 0)),
        fertilizerBuyNormalCount: Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyNormalCount) || 0)),
        fertilizerBuyNormalThresholdHours: Math.max(0, Math.min(990, Number(cfg.fertilizerBuyNormalThresholdHours) || 0)),
        fertilizerBuyCheckIntervalMinutes: Math.max(1, Math.min(1440, Number(cfg.fertilizerBuyCheckIntervalMinutes) || 30)),
        emailClaimHour: normalizeEmailClaimHour(cfg.emailClaimHour, sharedState.DEFAULT_ACCOUNT_CONFIG.emailClaimHour),
        bagSeedPriority: [...(cfg.bagSeedPriority || [])],
        bagSeedKnownIds: [...(cfg.bagSeedKnownIds || [])],
        goldenBugKeepCount: Math.max(0, Number(cfg.goldenBugKeepCount) || 0),
        goldenBugRoundLimit: Math.max(1, Number(cfg.goldenBugRoundLimit) || 24),
        bagSeedMultiLandReservationEnabled: !!cfg.bagSeedMultiLandReservationEnabled,
        bagSeedLandTypes: cloneBagSeedLandTypes(cfg.bagSeedLandTypes),
        bagSeedFallbackStrategy: cfg.bagSeedFallbackStrategy,
        autoAcceptFriendMinLevel: cfg.autoAcceptFriendMinLevel,
        autoAcceptRequireOwnLevel: !!cfg.autoAcceptRequireOwnLevel,
        autoAcceptHarvestStealEnabled: !!cfg.autoAcceptHarvestStealEnabled,
        autoAcceptHarvestStealHarvest: cfg.autoAcceptHarvestStealHarvest,
        autoAcceptHarvestStealSteal: cfg.autoAcceptHarvestStealSteal,
        altBindMainAccountId: normalizeAltBindMainAccountId(cfg.altBindMainAccountId, ''),
        altWaitStealEnabled: normalizeAltBindMainAccountId(cfg.altBindMainAccountId, '') ? !!cfg.altWaitStealEnabled : false,
        altWaitStealTimeoutMinutes: normalizeAltWaitStealTimeoutMinutes(cfg.altWaitStealTimeoutMinutes),
        ui: { ...globalConfig.ui },
    } as any;
}

interface ApplyConfigSnapshotOptions {
    persist?: boolean;
    accountId?: unknown;
}

function applyConfigSnapshot(snapshot: Record<string, any> | undefined, options: ApplyConfigSnapshotOptions = {}): ReturnType<typeof getConfigSnapshot> {
    const cfg: Record<string, any> = snapshot || {};
    if (Object.hasOwn(cfg, 'emailClaimHour')) assertEmailClaimHour(cfg.emailClaimHour);
    const persist = options.persist !== false;
    const accountId = options.accountId;
    if (persist) require('./global-config');

    const current = getAccountConfigSnapshot(accountId);
    const next = applyAccountRules(cfg, current, 'patch');

    setAccountConfigSnapshot(accountId, next, persist);
    const theme = String(cfg.ui?.theme || '').toLowerCase();
    if ((theme === 'dark' || theme === 'light') && globalConfig.ui.theme !== theme) {
        if (persist) require('./global-config').setUITheme(theme);
        else globalConfig.ui.theme = theme;
    }
    if (cfg.knownFriendGids !== undefined && accountId) writeKnownFriendGidsCache(accountId, next.knownFriendGids);
    return getConfigSnapshot(accountId);
}

function setAutomation(key: string, value: unknown, accountId?: unknown): ReturnType<typeof applyConfigSnapshot> {
    return applyConfigSnapshot({ automation: { [key]: value } }, { accountId });
}

function isAutomationOn(key: string, accountId?: unknown): boolean {
    return !!(getAccountConfigSnapshot(accountId).automation as any)[key];
}

function getPreferredSeed(accountId?: unknown): number {
    return getAccountConfigSnapshot(accountId).preferredSeedId;
}

function getPlantingStrategy(accountId?: unknown): PlantingStrategy {
    return getAccountConfigSnapshot(accountId).plantingStrategy;
}

function getPrioritize2x2Crops(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).prioritize2x2Crops;
}

function getPrioritizeGrowthTasks(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).prioritizeGrowthTasks;
}

function getBagSeedPriority(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).bagSeedPriority || [])];
}

const { compareBagSeedGameOrder } = require('../../utils/bag-seed-order');

/**
 * 背包种子面板的数据同步：
 * 按"游戏内排序"返回当前 1×1 可种种子；把新出现的种子追加进优先级与 knownIds，
 * 变化时持久化（bagSeedPriority / bagSeedKnownIds）。与旧版 store.js 逻辑一致。
 */
function syncBagSeedPriority(accountId: unknown, bagSeeds: any[], options: { persist?: boolean } = {}) {
    const cfg = getAccountConfigSnapshot(accountId);
    const currentSeeds = (Array.isArray(bagSeeds) ? bagSeeds : [])
        .map((seed: any) => ({
            ...seed,
            seedId: Number(seed && seed.seedId) || 0,
            count: Number(seed && seed.count) || 0,
            requiredLevel: Number(seed && seed.requiredLevel) || 0,
            rarity: Number(seed && seed.rarity) || 0,
            plantExp: Number(seed && seed.plantExp) || 0,
            plantingPriority: Number(seed && seed.plantingPriority) || 0,
            plantSize: Number(seed && seed.plantSize) || 1,
        }))
        .filter((seed: any) => seed.seedId > 0 && seed.count > 0 && seed.plantSize === 1)
        .sort(compareBagSeedGameOrder);
    const currentIds = currentSeeds.map((seed: any) => seed.seedId);
    const priority = normalizeBagSeedPriority(cfg.bagSeedPriority);
    const knownIds = normalizeBagSeedPriority(cfg.bagSeedKnownIds);
    const nextPriority = [...priority, ...currentIds.filter((id: number) => !priority.includes(id))];

    const nextKnownIds = [...new Set([...knownIds, ...priority, ...currentIds])];
    const changed = JSON.stringify(nextPriority) !== JSON.stringify(priority)
        || JSON.stringify(nextKnownIds) !== JSON.stringify(knownIds);
    if (changed) {
        applyConfigSnapshot({
            bagSeedPriority: nextPriority,
            bagSeedKnownIds: nextKnownIds,
        }, {
            accountId,
            persist: options.persist !== false,
        });
    }

    return {
        seeds: currentSeeds,
        priority: nextPriority,
        knownIds: nextKnownIds,
        changed,
    };
}

function getBagSeedMultiLandReservationEnabled(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).bagSeedMultiLandReservationEnabled;
}

function getBagSeedLandTypes(accountId?: unknown): Record<string, FertilizerLandType[]> {
    return cloneBagSeedLandTypes(getAccountConfigSnapshot(accountId).bagSeedLandTypes);
}

function getBagSeedFallbackStrategy(accountId?: unknown): BagSeedFallbackStrategy {
    return normalizeBagSeedFallbackStrategy(getAccountConfigSnapshot(accountId).bagSeedFallbackStrategy);
}

function getIntervals(accountId?: unknown): IntervalConfig {
    return { ...getAccountConfigSnapshot(accountId).intervals };
}

function getFriendQuietHours(accountId?: unknown): QuietHoursConfig {
    return { ...getAccountConfigSnapshot(accountId).friendQuietHours };
}

function getKnownFriendGids(accountId?: unknown): number[] {
    const config = getAccountConfigSnapshot(accountId);
    const configGids = config.knownFriendGids || [];

    if (configGids.length > 0) {
        return [...configGids];
    }

    const cachedGids = readKnownFriendGidsCache(accountId);
    if (cachedGids && cachedGids.length > 0) {
        return [...cachedGids];
    }

    return [];
}

function setKnownFriendGids(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    const normalizedGids = normalizeKnownFriendGids(list, next.knownFriendGids);
    next.knownFriendGids = normalizedGids;
    setAccountConfigSnapshot(accountId, next);

    writeKnownFriendGidsCache(accountId, normalizedGids);

    return [...normalizedGids];
}

function getKnownFriendGidSyncCooldownSec(accountId?: unknown): number {
    return normalizeKnownFriendGidSyncCooldownSec(getAccountConfigSnapshot(accountId).knownFriendGidSyncCooldownSec);
}

function setKnownFriendGidSyncCooldownSec(accountId: unknown, sec: unknown): number {
    const current = getAccountConfigSnapshot(accountId);
    const normalized = normalizeKnownFriendGidSyncCooldownSec(sec, current.knownFriendGidSyncCooldownSec);
    const next = normalizeAccountConfig({
        ...current,
        knownFriendGidSyncCooldownSec: normalized,
    }, sharedState.accountFallbackConfig);
    setAccountConfigSnapshot(accountId, next, true);
    return next.knownFriendGidSyncCooldownSec;
}

function getFriendsListCacheTtlSec(accountId?: unknown): number {
    return normalizeFriendsListCacheTtlSec(getAccountConfigSnapshot(accountId).friendsListCacheTtlSec);
}

function setFriendsListCacheTtlSec(accountId: unknown, sec: unknown): number {
    const current = getAccountConfigSnapshot(accountId);
    const normalized = normalizeFriendsListCacheTtlSec(sec, current.friendsListCacheTtlSec);
    const next = normalizeAccountConfig({
        ...current,
        friendsListCacheTtlSec: normalized,
    }, sharedState.accountFallbackConfig);
    setAccountConfigSnapshot(accountId, next, true);
    return next.friendsListCacheTtlSec;
}

function getFriendBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).friendBlacklist || [])];
}

function setFriendBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.friendBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.friendBlacklist];
}

function addFriendToBlacklist(accountId: unknown, gid: unknown): boolean {
    const gidNum = Number(gid);
    if (!gidNum || gidNum <= 0) return false;
    const current = getFriendBlacklist(accountId);
    if (current.includes(gidNum)) return false;
    const newList = [...current, gidNum];
    setFriendBlacklist(accountId, newList);
    return true;
}

function getStealDelaySeconds(accountId?: unknown): number {
    return Math.max(0, Math.min(300, Number(getAccountConfigSnapshot(accountId).stealDelaySeconds) || 0));
}

function getStealBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).stealBlacklist || [])];
}

function setStealBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    // 与 cloneAccountConfig 的归一规则一致：去重 + 过滤非正数（normalizeKnownFriendGids 的循环写法）。
    next.stealBlacklist = normalizeKnownFriendGids(Array.isArray(list) ? list : [], []);
    setAccountConfigSnapshot(accountId, next);
    return [...next.stealBlacklist];
}

function getStealMatureDelayMinutes(accountId?: unknown): number {
    return Math.max(0, Math.min(1440, Number(getAccountConfigSnapshot(accountId).stealMatureDelayMinutes) || 0));
}

function getRanchFriendBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).ranchFriendBlacklist || [])];
}

function setRanchFriendBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.ranchFriendBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.ranchFriendBlacklist];
}

function addRanchFriendToBlacklist(accountId: unknown, gid: unknown): boolean {
    const gidNum = Number(gid);
    if (!gidNum || gidNum <= 0) return false;
    const current = getRanchFriendBlacklist(accountId);
    if (current.includes(gidNum)) return false;
    setRanchFriendBlacklist(accountId, [...current, gidNum]);
    return true;
}

function getPlantOrderRandom(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).plantOrderRandom;
}

function getPlantDelaySeconds(accountId?: unknown): number {
    return Math.max(0, Math.min(60, Number(getAccountConfigSnapshot(accountId).plantDelaySeconds) || 0));
}

function getFertilizerBuyOrganicCount(accountId?: unknown): number {
    return Math.max(0, Math.min(10000, Number(getAccountConfigSnapshot(accountId).fertilizerBuyOrganicCount) || 0));
}

function getFertilizerBuyOrganicThresholdHours(accountId?: unknown): number {
    return Math.max(0, Math.min(990, Number(getAccountConfigSnapshot(accountId).fertilizerBuyOrganicThresholdHours) || 0));
}

function getFertilizerBuyNormalCount(accountId?: unknown): number {
    return Math.max(0, Math.min(10000, Number(getAccountConfigSnapshot(accountId).fertilizerBuyNormalCount) || 0));
}

function getFertilizerBuyNormalThresholdHours(accountId?: unknown): number {
    return Math.max(0, Math.min(990, Number(getAccountConfigSnapshot(accountId).fertilizerBuyNormalThresholdHours) || 0));
}

function getFertilizerBuyCheckIntervalMinutes(accountId?: unknown): number {
    return Math.max(1, Math.min(1440, Number(getAccountConfigSnapshot(accountId).fertilizerBuyCheckIntervalMinutes) || 30));
}

function getAutoAcceptFriendMinLevel(accountId?: unknown): number {
    return normalizeAutoAcceptFriendMinLevel(getAccountConfigSnapshot(accountId).autoAcceptFriendMinLevel);
}

function getAutoAcceptRequireOwnLevel(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).autoAcceptRequireOwnLevel;
}

function getAutoAcceptHarvestStealEnabled(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).autoAcceptHarvestStealEnabled;
}

function getAutoAcceptHarvestStealHarvest(accountId?: unknown): number {
    return normalizeAutoAcceptHarvestStealHarvest(getAccountConfigSnapshot(accountId).autoAcceptHarvestStealHarvest);
}

function getAutoAcceptHarvestStealSteal(accountId?: unknown): number {
    return normalizeAutoAcceptHarvestStealSteal(getAccountConfigSnapshot(accountId).autoAcceptHarvestStealSteal);
}

function getAltBindMainAccountId(accountId?: unknown): string {
    return normalizeAltBindMainAccountId(getAccountConfigSnapshot(accountId).altBindMainAccountId, '');
}

function isAltWaitStealEnabled(accountId?: unknown): boolean {
    const cfg = getAccountConfigSnapshot(accountId);
    return !!(normalizeAltBindMainAccountId(cfg.altBindMainAccountId, '') && cfg.altWaitStealEnabled);
}

function getAltWaitStealTimeoutMinutes(accountId?: unknown): number {
    return normalizeAltWaitStealTimeoutMinutes(getAccountConfigSnapshot(accountId).altWaitStealTimeoutMinutes);
}

function getPlantBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).plantBlacklist || [])];
}

function setPlantBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.plantBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.plantBlacklist];
}

function getDefaultAccountConfig(): AccountConfig {
    return cloneAccountConfig(sharedState.DEFAULT_ACCOUNT_CONFIG);
}

module.exports = {
    getAccountConfigSnapshot,
    setAccountConfigSnapshot,
    removeAccountConfig,
    ensureAccountConfig,
    getConfigSnapshot,
    applyConfigSnapshot,
    getAutomation,
    setAutomation,
    isAutomationOn,
    getPreferredSeed,
    getPlantingStrategy,
    getPrioritize2x2Crops,
    getPrioritizeGrowthTasks,
    getBagSeedPriority,
    syncBagSeedPriority,
    getBagSeedMultiLandReservationEnabled,
    getBagSeedLandTypes,
    getBagSeedFallbackStrategy,
    getIntervals,
    getFriendQuietHours,
    getKnownFriendGids,
    setKnownFriendGids,
    getKnownFriendGidSyncCooldownSec,
    setKnownFriendGidSyncCooldownSec,
    getFriendsListCacheTtlSec,
    setFriendsListCacheTtlSec,
    getFriendBlacklist,
    setFriendBlacklist,
    addFriendToBlacklist,
    getRanchFriendBlacklist,
    setRanchFriendBlacklist,
    addRanchFriendToBlacklist,
    getStealDelaySeconds,
    getStealBlacklist,
    setStealBlacklist,
    getStealMatureDelayMinutes,
    getPlantOrderRandom,
    getPlantDelaySeconds,
    getFertilizerBuyOrganicCount,
    getFertilizerBuyOrganicThresholdHours,
    getFertilizerBuyNormalCount,
    getFertilizerBuyNormalThresholdHours,
    getFertilizerBuyCheckIntervalMinutes,
    getAutoAcceptFriendMinLevel,
    getAutoAcceptRequireOwnLevel,
    getAutoAcceptHarvestStealEnabled,
    getAutoAcceptHarvestStealHarvest,
    getAutoAcceptHarvestStealSteal,
    getAltBindMainAccountId,
    isAltWaitStealEnabled,
    getAltWaitStealTimeoutMinutes,
    getPlantBlacklist,
    setPlantBlacklist,
    getDefaultAccountConfig,
};
