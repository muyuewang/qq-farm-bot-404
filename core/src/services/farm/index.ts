export {};
/**
 * 农场模块 - barrel re-export
 */

const api = require('./api');
const landAnalysis = require('./land-analysis');
const planting = require('./planting');
const scheduler = require('./scheduler');
const altHarvestWait = require('./alt-harvest-wait');

module.exports = {
    // 从 api.js
    checkFarm: scheduler.checkFarm,
    startFarmCheckLoop: scheduler.startFarmCheckLoop,
    stopFarmCheckLoop: scheduler.stopFarmCheckLoop,
    refreshFarmCheckLoop: scheduler.refreshFarmCheckLoop,
    startFertilizerBuyCheckTimer: scheduler.startFertilizerBuyCheckTimer,
    checkFertilizerBuyOnce: scheduler.checkFertilizerBuyOnce,
    getCurrentPhase: landAnalysis.getCurrentPhase,
    buildLandDetail: landAnalysis.buildLandDetail,
    getPlantStatusFlags: landAnalysis.getPlantStatusFlags,
    getPlantMutantConfigIds: landAnalysis.getPlantMutantConfigIds,
    getPlantInteractionEffects: landAnalysis.getPlantInteractionEffects,
    setOperationLimitsCallback: api.setOperationLimitsCallback,
    getAllLands: api.getAllLands,
    getLandsDetail: planting.getLandsDetail,
    getAvailableSeeds: planting.getAvailableSeeds,
    purchaseSeed: planting.purchaseSeed,
    runFarmOperation: scheduler.runFarmOperation,
    runFertilizerByConfig: planting.runFertilizerByConfig,
    fertilizeOwnLand: planting.fertilizeOwnLand,
    fertilizeAllOwnLands: require('./fertilize-all').fertilizeAllOwnLands,
    buildLandMap: landAnalysis.buildLandMap,
    buildSlaveToMasterMap: landAnalysis.buildSlaveToMasterMap,
    getDisplayLandContext: landAnalysis.getDisplayLandContext,
    isOccupiedSlaveLand: landAnalysis.isOccupiedSlaveLand,
    markAltHarvestReleased: altHarvestWait.markAltHarvestReleased,
    clearAltHarvestWait: altHarvestWait.clearAltHarvestWait,
};
