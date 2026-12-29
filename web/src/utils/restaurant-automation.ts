/** 餐厅自动化子开关的业务分组；设置面板渲染与账号设置卡片的生效计数共用。 */
export interface RestaurantSwitchGroup {
  id: string
  title: string
  subtitle: string
  icon: string
  tone: 'green' | 'amber' | 'blue' | 'violet' | 'sky' | 'rose'
  items: Array<[string, string]>
}

export const RESTAURANT_AUTOMATION_GROUPS: RestaurantSwitchGroup[] = [
  {
    id: 'restaurant-claim',
    title: '每日领取与商城福利',
    subtitle: '每日礼包、任务、活动奖励与商城免费福利',
    icon: 'i-carbon-gift',
    tone: 'green',
    items: [
      ['restaurant_auto_task', '自动领取每日礼包与任务 / 成长任务'],
      ['restaurant_auto_activity_claim', '自动领取餐厅活动已完成内容'],
      ['restaurant_auto_mall_daily_welfare', '自动领取商城每日福利'],
      ['restaurant_auto_mall_opening_share', '自动领取商城开业分享（需真实分享并被好友打开）'],
    ],
  },
  {
    id: 'restaurant-takeout',
    title: '外卖与道具',
    subtitle: '厨神券（点券）与钻石分开控制，避免误消耗充值货币',
    icon: 'i-carbon-shopping-bag',
    tone: 'amber',
    items: [
      ['restaurant_auto_use_items', '仓库有外卖道具时自动使用'],
      ['restaurant_auto_buy_takeout_voucher', '自动用厨神券（点券）购买小份外卖'],
      ['restaurant_auto_buy_takeout_diamond', '自动用钻石购买中份 / 大份外卖'],
    ],
  },
  {
    id: 'restaurant-kitchen',
    title: '菜品与厨房',
    subtitle: '菜谱研发、上菜选品与库存补货',
    icon: 'i-carbon-restaurant',
    tone: 'blue',
    items: [
      ['restaurant_auto_research_recipe', '菜谱自动试配与研发（仅限已核价）'],
      ['restaurant_auto_select_dish', '主菜 / 配餐自动选当前最高等级'],
      ['restaurant_auto_restock', '低库存自动补货'],
    ],
  },
  {
    id: 'restaurant-study',
    title: '偷师学习',
    subtitle: '仅在好友餐厅可进入且存在可偷菜谱时才派驻，不频繁触发',
    icon: 'i-carbon-education',
    tone: 'violet',
    items: [
      ['restaurant_auto_study', '偷师自动学习等级最高的菜品'],
      ['restaurant_auto_recall_study', '偷师学完自动召回（仅限已完成、未结算）'],
    ],
  },
  {
    id: 'restaurant-social',
    title: '巡查与清洁',
    subtitle: '好友餐厅巡查互动、自家垃圾与社交物品清理',
    icon: 'i-carbon-collaborate',
    tone: 'sky',
    items: [
      ['restaurant_auto_patrol', '启用餐厅自动巡查'],
      ['restaurant_auto_friend_clean', '巡查时帮好友清理垃圾'],
      ['restaurant_auto_place_items', '巡查时放置垃圾道具'],
      ['restaurant_auto_clean_social_items', '自动清理好友社交物品'],
      ['restaurant_auto_clean_trash', '自动打扫餐厅垃圾'],
    ],
  },
  {
    id: 'restaurant-staff',
    title: '员工管理',
    subtitle: '人才市场雇佣与雇佣奖励领取',
    icon: 'i-carbon-group',
    tone: 'rose',
    items: [
      ['restaurant_auto_hire', '空岗自动雇佣（每小时工资最低优先）'],
      ['restaurant_auto_claim_reward', '自动领取可结算工资'],
    ],
  },
]

export const RESTAURANT_AUTOMATION_SWITCH_KEYS = RESTAURANT_AUTOMATION_GROUPS.flatMap(group => group.items.map(([key]) => key))

// 与 core/src/config/restaurant-automation.ts 的默认值和 1–60 范围保持一致；越界钳制而非报错，与后端归一化相同。
export const RESTAURANT_CHECK_MINUTES_DEFAULT = 30

export function clampRestaurantCheckMinutes(value: unknown): number {
  const parsed = Math.floor(Number(value))
  return Number.isFinite(parsed) ? Math.max(1, Math.min(60, parsed)) : RESTAURANT_CHECK_MINUTES_DEFAULT
}

export const RESTAURANT_DEFAULTS = {
  restaurant_max_actions: 10,
  restaurant_max_seconds: 20,
  restaurant_restock_threshold: 30,
  restaurant_restock_target: 100,
  restaurant_coin_reserve: 10000,
  restaurant_coin_limit: 5000,
  restaurant_coin_daily: 20000,
  restaurant_voucher_daily: 0,
  restaurant_diamond_daily: 0,
  restaurant_voucher_reserve: 0,
  restaurant_diamond_reserve: 0,
}
