import type { RestaurantPage } from '@/stores/restaurant'
import type { GameScene } from '@/stores/scene'

export type MenuGroup = 'farm' | 'asset' | 'data' | 'system'

export interface MenuItem {
  path: string
  name: string
  label: string
  /** 顶栏标题下方的说明，用来说明这一页解决什么问题。 */
  description: string
  icon: string
  component: () => Promise<any>
  adminOnly?: boolean
  showInNav?: boolean
  /** 该页面属于哪些浏览场景；必须显式登记，新增场景时不会被隐式默认值意外带上或漏掉。 */
  scenes: GameScene[]
  /** 侧栏分组；不填表示放在最上方的主入口区。 */
  group?: MenuGroup
  /** 同一路径在指定场景改渲染另一页面；路由只加载当前场景用得到的页面代码。 */
  sceneViews?: Partial<Record<GameScene, SceneView>>
}

export interface SceneView {
  component: () => Promise<any>
  props?: Record<string, unknown>
  /** 覆盖顶栏说明；不填沿用菜单项的 description。 */
  description?: string
}

export const MENU_GROUPS: Array<{ key: MenuGroup, label: string, sceneLabels?: Partial<Record<GameScene, string>> }> = [
  { key: 'farm', label: '农事', sceneLabels: { restaurant: '经营' } },
  { key: 'asset', label: '资产' },
  { key: 'data', label: '数据' },
  { key: 'system', label: '系统' },
]

const loadRestaurantPage = () => import('@/views/Restaurant.vue')

function restaurantView(page: RestaurantPage, description?: string): SceneView {
  return { component: loadRestaurantPage, props: { page }, description }
}

/** 概览、设置等与场景无关的页面，以及餐厅按分区复用的同名入口。 */
export const ALL_SCENES: GameScene[] = ['farm', 'ranch', 'restaurant']

/**
 * 农场和牧场是同一个账号下的两个游戏场景，背包、商店、图鉴、好友在两边各有一套协议。
 * 这里不再单列「牧场」入口：同一个子系统长两份页面会让人分不清当前在看哪一边，
 * 改由顶部栏的场景开关整体切换，菜单跟着换，页面内部再按场景渲染对应面板。
 */
export const menuRoutes: MenuItem[] = [
  {
    path: '',
    name: 'dashboard',
    label: '概览',
    scenes: ALL_SCENES,
    description: '账号运行状态、资产与实时日志',
    icon: 'i-carbon-chart-pie',
    component: () => import('@/views/Dashboard.vue'),
    sceneViews: { restaurant: restaurantView('overview', '餐厅经营状态、货币与日志') },
  },
  {
    path: 'personal',
    name: 'personal',
    label: '个人',
    description: '地块、背包与任务',
    icon: 'i-carbon-user',
    scenes: ALL_SCENES,
    component: () => import('@/views/Personal.vue'),
    group: 'farm',
    sceneViews: { restaurant: restaurantView('personal', '餐厅经营、装修、仓库、员工与任务') },
  },
  {
    path: 'friends',
    name: 'friends',
    label: '好友',
    description: '好友农场、互动记录与黑名单',
    icon: 'i-carbon-user-multiple',
    scenes: ALL_SCENES,
    component: () => import('@/views/Friends.vue'),
    group: 'farm',
    sceneViews: { restaurant: restaurantView('friends', '好友餐厅、垃圾清理与偷师') },
  },
  {
    path: 'pet',
    name: 'pet',
    label: '宠物',
    scenes: ['farm'],
    description: '守护伙伴与狗粮补给',
    icon: 'i-fas-paw',
    component: () => import('@/views/Pet.vue'),
    group: 'farm',
  },
  {
    path: 'activity',
    name: 'activity',
    label: '活动',
    description: '限时活动、进度与奖励',
    icon: 'i-carbon-gift',
    scenes: ALL_SCENES,
    component: () => import('@/views/Activity.vue'),
    group: 'farm',
    sceneViews: { restaurant: restaurantView('activity', '开业大吉与爆单计划') },
  },
  {
    path: 'shop',
    name: 'shop',
    label: '商城',
    description: '种子、道具与装扮',
    icon: 'i-carbon-shopping-cart',
    scenes: ALL_SCENES,
    component: () => import('@/views/Shop.vue'),
    group: 'asset',
    sceneViews: { restaurant: restaurantView('mall', '餐厅商城与限购') },
  },
  {
    path: 'illustrated',
    name: 'illustrated',
    label: '图鉴',
    description: '收录进度与藏品',
    icon: 'i-carbon-book',
    scenes: ALL_SCENES,
    component: () => import('@/views/Illustrated.vue'),
    group: 'asset',
    sceneViews: { restaurant: restaurantView('recipes', '菜谱收录、菜品槽位、研发与偷师') },
  },
  {
    path: 'analytics',
    name: 'analytics',
    label: '分析',
    scenes: ['farm'],
    description: '作物数据与种植策略',
    icon: 'i-carbon-analytics',
    component: () => import('@/views/Analytics.vue'),
    group: 'data',
  },
  {
    path: 'currency-ledger',
    name: 'currencyLedger',
    label: '流水',
    scenes: ['farm', 'ranch', 'restaurant'],
    description: '货币收支与经营记录',
    icon: 'i-carbon-receipt',
    component: () => import('@/views/CurrencyLedger.vue'),
    group: 'data',
  },
  {
    path: 'settings',
    name: 'Settings',
    label: '设置',
    description: '账号、自动化与系统配置',
    icon: 'i-carbon-settings',
    // 账号设置（含餐厅自动化卡片）与系统配置三个场景都要能进。
    scenes: ALL_SCENES,
    component: () => import('@/views/Settings.vue'),
    group: 'system',
  },
]

export function getSceneMenuItems(scene: GameScene) {
  return menuRoutes.filter(item => item.scenes.includes(scene))
}
