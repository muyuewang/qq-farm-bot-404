export {};

const { getState } = require('./state');
const { operate, LABELS } = require('./actions');
const { isUnlocked, inScene } = require('./transport');

module.exports = { getRestaurantState: getState, operateRestaurant: operate, isRestaurantUnlocked: isUnlocked, inRestaurantScene: inScene, RESTAURANT_ACTIONS: LABELS };