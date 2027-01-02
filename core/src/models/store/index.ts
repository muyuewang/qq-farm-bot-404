export {};
// 仅保留加载副作用：shared-state 在这里没有被直接引用，但它的初始化需先于下面的配置模块。
require('./shared-state');
const globalConfig = require('./global-config');
const accountConfig = require('./account-config');
const accountConfigArchive = require('./account-config-archive');
const accounts = require('./accounts');

module.exports = {
    // Account config
    getAccountConfigSnapshot: accountConfig.getAccountConfigSnapshot,
    setAccountConfigSnapshot: accountConfig.setAccountConfigSnapshot,
    getConfigSnapshot: accountConfig.getConfigSnapshot,
    applyConfigSnapshot: accountConfig.applyConfigSnapshot,
    getAutomation: accountConfig.getAutomation,
    setAutomation: accountConfig.setAutomation,
    isAutomationOn: accountConfig.isAutomationOn,
    getPreferredSeed: accountConfig.getPreferredSeed,
    getPlantingStrategy: accountConfig.getPlantingStrategy,
    getPrioritize2x2Crops: accountConfig.getPrioritize2x2Crops,
    getPrioritizeGrowthTasks: accountConfig.getPrioritizeGrowthTasks,
    getBagSeedPriority: accountConfig.getBagSeedPriority,
    syncBagSeedPriority: accountConfig.syncBagSeedPriority,
    getBagSeedMultiLandReservationEnabled: accountConfig.getBagSeedMultiLandReservationEnabled,
    getBagSeedLandTypes: accountConfig.getBagSeedLandTypes,
    getBagSeedFallbackStrategy: accountConfig.getBagSeedFallbackStrategy,
    getIntervals: accountConfig.getIntervals,
    getFriendQuietHours: accountConfig.getFriendQuietHours,
    getKnownFriendGids: accountConfig.getKnownFriendGids,
    setKnownFriendGids: accountConfig.setKnownFriendGids,
    getKnownFriendGidSyncCooldownSec: accountConfig.getKnownFriendGidSyncCooldownSec,
    setKnownFriendGidSyncCooldownSec: accountConfig.setKnownFriendGidSyncCooldownSec,
    getFriendsListCacheTtlSec: accountConfig.getFriendsListCacheTtlSec,
    setFriendsListCacheTtlSec: accountConfig.setFriendsListCacheTtlSec,
    getFriendBlacklist: accountConfig.getFriendBlacklist,
    setFriendBlacklist: accountConfig.setFriendBlacklist,
    addFriendToBlacklist: accountConfig.addFriendToBlacklist,
    // 牧场拜访黑名单与农场好友黑名单相互独立：牧场好友名单本身是单独同步的。
    getRanchFriendBlacklist: accountConfig.getRanchFriendBlacklist,
    setRanchFriendBlacklist: accountConfig.setRanchFriendBlacklist,
    addRanchFriendToBlacklist: accountConfig.addRanchFriendToBlacklist,
    getStealDelaySeconds: accountConfig.getStealDelaySeconds,
    getStealBlacklist: accountConfig.getStealBlacklist,
    setStealBlacklist: accountConfig.setStealBlacklist,
    getStealMatureDelayMinutes: accountConfig.getStealMatureDelayMinutes,
    getPlantOrderRandom: accountConfig.getPlantOrderRandom,
    getPlantDelaySeconds: accountConfig.getPlantDelaySeconds,
    getFertilizerBuyOrganicCount: accountConfig.getFertilizerBuyOrganicCount,
    getFertilizerBuyOrganicThresholdHours: accountConfig.getFertilizerBuyOrganicThresholdHours,
    getFertilizerBuyNormalCount: accountConfig.getFertilizerBuyNormalCount,
    getFertilizerBuyNormalThresholdHours: accountConfig.getFertilizerBuyNormalThresholdHours,
    getFertilizerBuyCheckIntervalMinutes: accountConfig.getFertilizerBuyCheckIntervalMinutes,
    getAutoAcceptFriendMinLevel: accountConfig.getAutoAcceptFriendMinLevel,
    getAutoAcceptRequireOwnLevel: accountConfig.getAutoAcceptRequireOwnLevel,
    getAutoAcceptHarvestStealEnabled: accountConfig.getAutoAcceptHarvestStealEnabled,
    getAutoAcceptHarvestStealHarvest: accountConfig.getAutoAcceptHarvestStealHarvest,
    getAutoAcceptHarvestStealSteal: accountConfig.getAutoAcceptHarvestStealSteal,
    getAltBindMainAccountId: accountConfig.getAltBindMainAccountId,
    isAltWaitStealEnabled: accountConfig.isAltWaitStealEnabled,
    getAltWaitStealTimeoutMinutes: accountConfig.getAltWaitStealTimeoutMinutes,
    getPlantBlacklist: accountConfig.getPlantBlacklist,
    setPlantBlacklist: accountConfig.setPlantBlacklist,
    getDefaultAccountConfig: accountConfig.getDefaultAccountConfig,

    // Global config
    getUI: globalConfig.getUI,
    setUITheme: globalConfig.setUITheme,
    getLoginSettings: globalConfig.getLoginSettings,
    setLoginSettings: globalConfig.setLoginSettings,
    getOfflineReminder: globalConfig.getOfflineReminder,
    setOfflineReminder: globalConfig.setOfflineReminder,

    // Account config archive
    ACCOUNT_CONFIG_ARCHIVE_TTL_MS: accountConfigArchive.ACCOUNT_CONFIG_ARCHIVE_TTL_MS,
    archiveAccountConfig: accountConfigArchive.archiveAccountConfig,
    restoreArchivedAccountConfig: accountConfigArchive.restoreArchivedAccountConfig,
    listArchivedAccountConfigs: accountConfigArchive.listArchivedAccountConfigs,
    pruneExpiredAccountConfigArchives: accountConfigArchive.pruneExpiredAccountConfigArchives,

    // Accounts
    getAccounts: accounts.getAccounts,
    addOrUpdateAccount: accounts.addOrUpdateAccount,
    deleteAccount: accounts.deleteAccount,

    // System config
    getSystemConfig: globalConfig.getSystemConfig,
    setSystemConfig: globalConfig.setSystemConfig,
};
