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
    subtitle: '仓库道具自动使用；摆花类装饰与外卖道具分开控制',
    icon: 'i-carbon-shopping-bag',
    tone: 'amber',
    items: [
      ['restaurant_auto_use_items', '仓库有外卖道具时自动使用'],
      ['restaurant_auto_use_decor', '仓库有餐厅装饰道具时自动摆放到自家餐厅（大麦 / 满堂红 / 彩蝶迎宾）'],
      ['restaurant_auto_gift_decor', '自动将餐厅鲜花送给指定好友（大麦 / 满堂红 / 彩蝶迎宾，在下方选定目标）'],
    ],
  },
  {
    id: 'restaurant-mall-gift',
    title: '礼包商店 · 自动购买',
    subtitle: '厨神券与钻石分别授权，份数按天累计，不随每轮巡查重置',
    icon: 'i-carbon-gift',
    tone: 'green',
    items: [
      ['restaurant_auto_buy_takeout_voucher', '自动用厨神券购买小份外卖'],
      ['restaurant_auto_buy_takeout_diamond', '自动用钻石购买小份 / 中份 / 大份外卖'],
    ],
  },
  {
    id: 'restaurant-mall-limited',
    title: '限时商店 · 自动购买',
    subtitle: '限时商店的厨神券只能买到大麦，按每日限购买满；钻石买包装外卖',
    icon: 'i-carbon-time',
    tone: 'violet',
    items: [
      ['restaurant_auto_buy_takeout_limited_voucher', '自动用厨神券购买大麦（按每日限购买满）'],
      ['restaurant_auto_buy_takeout_limited_diamond', '自动用钻石购买包装外卖'],
    ],
  },
  {
    id: 'restaurant-kitchen',
    title: '菜品与厨房',
    subtitle: '菜谱研发、上菜选品与库存补货',
    icon: 'i-carbon-restaurant',
    tone: 'blue',
    items: [
      ['restaurant_auto_research_recipe', '菜谱自动试配与研发'],
      ['restaurant_auto_reveal_hint', '允许花金币查看配方提示'],
      ['restaurant_auto_select_dish', '自动上架及更换菜品'],
      ['restaurant_auto_restock', '低库存自动补货'],
    ],
  },
  {
    id: 'restaurant-facility',
    title: '基础设施升级',
    subtitle: '餐厅等级与美食金币足够时，自动将桌椅与灶台从 1 级升至 5 级，加快用餐与做菜；不改动装修布局、不买摆件/地毯/皮肤，仅用美食金币、不花钻石',
    icon: 'i-carbon-paint-brush',
    tone: 'amber',
    items: [
      ['restaurant_auto_upgrade_facilities', '自动升级桌椅与灶台等级（等级与美食金币足够时自动将桌椅/灶台从 1 级升至 5 级，加快用餐与做菜；不改动装修布局、不买摆件/地毯/皮肤，仅用美食金币）'],
    ],
  },
  {
    id: 'restaurant-study',
    title: '偷师学习',
    subtitle: '默认每 30 分钟最多尝试一次派遣；开启极速偷师后学完准点续偷。学费和访问名单在「巡查与清洁」中设置。',
    icon: 'i-carbon-education',
    tone: 'violet',
    items: [
      ['restaurant_auto_study', '自动偷师'],
      ['restaurant_auto_recall_study', '偷师学完自动召回（仅限已完成、未结算）'],
      ['restaurant_auto_study_fast', '极速偷师（优先主菜，主菜学完再看其他菜系最高等级；同等级优先普通好友；学完约 5 秒续偷）'],
    ],
  },
  {
    id: 'restaurant-social',
    title: '巡查与清洁',
    subtitle: '拜访和派遣共用好友名单，黑名单优先。白名单为空时不访问好友。',
    icon: 'i-carbon-user-avatar',
    tone: 'sky',
    items: [
      ['restaurant_auto_patrol', '轮流拜访白名单好友'],
      ['restaurant_auto_mooch', '帮好友清理垃圾'],
      ['restaurant_auto_mooch_dish', '自动去好友餐厅蹭饭（白名单全部，遇保安不跳过）'],
      ['restaurant_auto_place_items', '允许在好友餐厅放置垃圾'],
      ['restaurant_auto_clean_social_items', '清理自家餐厅的社交物品'],
      ['restaurant_auto_clean_trash', '自动打扫餐厅垃圾'],
    ],
  },
  {
    id: 'restaurant-staff',
    title: '员工管理',
    subtitle: '支持系统员工与好友候选自动招聘、无特长占位自动替换、按特长品阶匹配班次、按灶台配比调岗及到点精确唤醒复核。',
    icon: 'i-carbon-user-multiple',
    tone: 'rose',
    items: [
      ['restaurant_auto_hire', '自动招聘员工（优先招满人数）'],
      ['restaurant_hire_allow_no_buff', '无高阶人选时先雇无特长员工占位'],
      ['restaurant_auto_replace_placeholder', '出现高阶人选时直接替换占位员工'],
      ['restaurant_auto_hire_require_specialty', '仅雇佣高级特长（禁用无特长占位）'],
      ['restaurant_staff_wake_enabled', '到点精确唤醒复核'],
      ['restaurant_hire_duration_by_grade', '按特长等级自动匹配班次时长'],
      ['restaurant_auto_dismiss', '发现优质特长自动裁员替换'],
      ['restaurant_auto_claim_reward', '领取已结束的兼职工资'],
    ],
  },
]

export const RESTAURANT_AUTOMATION_SWITCH_KEYS = RESTAURANT_AUTOMATION_GROUPS.flatMap(group => group.items.map(([key]) => key))

export const RESTAURANT_CHECK_MINUTES_DEFAULT = 30

export function clampRestaurantCheckMinutes(value: unknown): number {
  const parsed = Math.floor(Number(value))
  return Number.isFinite(parsed) ? Math.max(1, Math.min(60, parsed)) : RESTAURANT_CHECK_MINUTES_DEFAULT
}
