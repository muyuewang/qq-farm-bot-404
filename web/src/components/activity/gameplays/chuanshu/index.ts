export { default as ChuanshuMemoryTab } from './ChuanshuMemoryTab.vue'
export { default as ChuanshuMapTab } from './ChuanshuMapTab.vue'
export { default as ChuanshuPassTab } from './ChuanshuPassTab.vue'
export { default as ChuanshuTripTab } from './ChuanshuTripTab.vue'

/** 川蜀纪行的页签集合：活动页用战令，个人页用出发/地图/纪念。 */
export const chuanshuGameplay = {
  key: 'chuanshu',
  defaultTab: 'trip',
  tabs: ['trip', 'pass', 'map', 'memory'],
} as const
