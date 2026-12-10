import type { ActivityExchangeShopItem, HeluDrawReward } from '@/stores/activity'

export type ActivitySectionKey = 'qixi' | 'records' | 'shop' | 'journey' | 'notes'

/** 面板 → 父组件的手工答题提交参数，父组件据此调用后端同一个答题动作。 */
export interface SolarAnswerSubmitPayload {
  termId: number
  optionIndex: number
  expectedQuestion: string
}

/** 父组件答题请求的结果；面板只按 ok/correct 呈现，不自己推断成败。 */
export interface SolarAnswerResult {
  ok: boolean
  /** 服务端判定的对错；只在 ok 为 true 时有意义。 */
  correct?: boolean
  rewards?: HeluDrawReward[]
  error?: string
}

export interface ActivitySection {
  key: ActivitySectionKey
  label: string
  icon: string
  count?: number
}

export interface ExchangeState {
  canExchange: boolean
  label: string
}

export interface ActivityLabels {
  title: string
  currentAccount: string
  none: string
  needAccount: string
  refresh: string
  loading: string
  empty: string
  warningTitle: string
  heluTitle: string
  giftLotusTab: string
  shopTab: string
  journeyTab: string
  notesTab: string
  pool: string
  recent: string
  freeRemain: string
  paidRemain: string
  dailyUsed: string
  dailyRemain: string
  helu: string
  heluBalance: string
  exchangeGoods: string
  drawOne: string
  drawBatch: string
  drawDone: string
  batchDone: string
  drawFail: string
  exchangeDone: string
  exchangeFail: string
  canExchange: string
  unavailable: string
  owned: string
  noHelu: string
  unsupportedCurrency: string
  priceLabel: string
  stateLabel: string
  drawCostLabel: string
  freeDraw: string
  paidDraw: string
  recentCost: string
  rewardPoolCount: string
  exchangeCount: string
  typeFallback: string
  gold: string
  coupon: string
  activityCurrency: string
  defaultHeluTitle: string
  decorationLabel: string
  subActivityUnavailable: string
  activityStatus: string
}

export type ExchangeItem = ActivityExchangeShopItem
