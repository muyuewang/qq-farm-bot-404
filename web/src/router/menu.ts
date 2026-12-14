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
  /** 该页面属于哪些浏览场景；不填表示两个场景都显示（概览、设置这类与场景无关的页面）。 */
  scenes?: GameScene[]
  /** 侧栏分组；不填表示放在最上方的主入口区。 */
  group?: MenuGroup
}

export const MENU_GROUPS: Array<{ key: MenuGroup, label: string }> = [
  { key: 'farm', label: '农事' },
  { key: 'asset', label: '资产' },
  { key: 'data', label: '数据' },
  { key: 'system', label: '系统' },
]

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
    description: '账号运行状态、资产与实时日志',
    icon: 'i-carbon-chart-pie',
    component: () => import('@/views/Dashboard.vue'),
  },
  {
    path: 'personal',
    name: 'personal',
    label: '个人',
    description: '地块、背包与任务',
    icon: 'i-carbon-user',
    component: () => import('@/views/Personal.vue'),
    group: 'farm',
  },
  {
    path: 'friends',
    name: 'friends',
    label: '好友',
    description: '好友农场、互动记录与黑名单',
    icon: 'i-carbon-user-multiple',
    component: () => import('@/views/Friends.vue'),
    group: 'farm',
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
    component: () => import('@/views/Activity.vue'),
    group: 'farm',
  },
  {
    path: 'shop',
    name: 'shop',
    label: '商城',
    description: '种子、道具与装扮',
    icon: 'i-carbon-shopping-cart',
    component: () => import('@/views/Shop.vue'),
    group: 'asset',
  },
  {
    path: 'illustrated',
    name: 'illustrated',
    label: '图鉴',
    description: '收录进度与藏品',
    icon: 'i-carbon-book',
    component: () => import('@/views/Illustrated.vue'),
    group: 'asset',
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
    description: '货币收支与产出记录',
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
    component: () => import('@/views/Settings.vue'),
    group: 'system',
  },
  {
    path: 'admin',
    name: 'admin',
    label: '后台',
    description: '卡密、用户与登录日志管理',
    icon: 'i-carbon-settings-adjust',
    component: () => import('@/views/AdminPanel.vue'),
    adminOnly: true,
    group: 'system',
  },
]
