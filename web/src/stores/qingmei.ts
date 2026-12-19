/**
 * 琼酿换万金（活动组 2026121700 / 日种子 2026121701 / 主活动 2026121702）store。
 *
 * 接口来自 core/src/controllers/admin/activity-center/qingmei-routes.ts：
 * - GET  /api/activity-center/qingmei              活动快照（只读）
 * - POST /api/activity-center/qingmei/daily-seed/claim  领取每日黑布林种子
 * - POST /api/activity-center/qingmei/brew/start        投入黑布林开始酿造
 * - POST /api/activity-center/qingmei/brew/continue     继续酿造出下一轮报价
 * - POST /api/activity-center/qingmei/brew/settle       分享并按 1.5 倍出售
 *
 * 所有 int64 一律按字符串处理，只在渲染时转数字，避免精度丢失。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

export interface QingmeiAction {
  enabled: boolean
  available: boolean
}

export interface QingmeiItem {
  id: string
  name: string
  image: string
  count: string
}

export interface QingmeiIngredient extends QingmeiItem {
  uid: string
  key: string
  mutantTypes: string[]
  mutantTypeNames: string[]
  /** 琼酿活动内单个黑布林的折算金豆单价（1 或 2，来自后端变异效果估价）。 */
  qingmeiUnitGold: number
  /** 变异次数（官方选择界面金色徽标显示的数字）。 */
  qingmeiMutantCount: number
}

export interface QingmeiQuote {
  round: number
  unitPrice: string
  totalGold: string
  doubled: boolean
}

/** 特惠商城（slot 5）黑布林礼包实时目录项；kind=coupon 点券礼包（每日限购）/ diamond 钻石礼包（永久限购）。 */
export interface QingmeiMallOffer {
  goodsId: string
  kind: 'coupon' | 'diamond'
  name: string
  rewards: QingmeiItem[]
  price: {
    id: string
    name: string
    count: string
    balance: string | null
  }
  limit: {
    type: number
    typeName: string
    bought: number
    max: number
    remaining: number
  } | null
  purchasable: boolean
  purchaseStatus: string
  unavailableReason: string
  discountText: string
  isDiscounted: boolean
  discountEndTime: number
}

export interface QingmeiActivity {
  activityId: string
  dailyActivityId: string
  name: string
  startTime: string
  endTime: string
  rules: string
  ingredient: QingmeiItem
  ingredients: QingmeiIngredient[]
  balance: string | null
  balanceKnown: boolean
  baseGold: string
  basePrice: string
  rewardItem: QingmeiItem
  rewardBalance: string | null
  rewardBalanceKnown: boolean
  currentRound: number
  started: boolean
  maxRounds: number
  finished: boolean
  quotePrices: string[]
  quoteTotals: string[]
  /** 真实首轮报价倍率（quote_prices[0]/base_price）；未开始酿造时为 null。 */
  quoteRate: number | null
  quote: QingmeiQuote | null
  dailySeed: {
    claimed: boolean
    grantId: string
    reward: QingmeiItem
  }
  /** 特惠商城里奖励含黑布林种子的礼包（点券/钻石）；目录读取失败时为空数组 */
  mallOffers: QingmeiMallOffer[]
  mallError: string
  actions: {
    claimSeed: QingmeiAction
    start: QingmeiAction
    continue: QingmeiAction
    settle: QingmeiAction
  }
}

const ACTIVITY_API = '/api/activity-center/qingmei'

function record(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
}
function list(value: unknown): Record<string, any>[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') as Record<string, any>[] : []
}
function text(...values: unknown[]): string {
  for (const value of values) {
    if (value === null || value === undefined) continue
    const s = String(value).trim()
    if (s) return s
  }
  return ''
}
function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}
function bool(...values: unknown[]): boolean {
  for (const value of values) {
    if (value === true || value === 1 || value === '1' || value === 'true') return true
    if (value === false || value === 0 || value === '0' || value === 'false') return false
  }
  return false
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(item => text(item)).filter(Boolean) : []
}
function normalizeItem(value: unknown): QingmeiItem {
  const item = record(value)
  return { id: text(item.id, item.itemId, item.item_id), name: text(item.name), image: text(item.image), count: text(item.count, '0') }
}
function normalizeAction(value: unknown): QingmeiAction {
  const action = record(value)
  return { enabled: bool(action.enabled), available: bool(action.available) }
}
function normalizeMallOffer(value: unknown): QingmeiMallOffer | null {
  const raw = record(value)
  const kind = text(raw.kind)
  if (kind !== 'coupon' && kind !== 'diamond')
    return null
  const price = record(raw.price)
  const limitRaw = raw.limit && typeof raw.limit === 'object' ? record(raw.limit) : null
  return {
    goodsId: text(raw.goodsId, raw.goods_id),
    kind,
    name: text(raw.name),
    rewards: list(raw.rewards).map(item => normalizeItem(item)),
    price: {
      id: text(price.id),
      name: text(price.name),
      count: text(price.count, '0'),
      balance: price.balance === null || price.balance === undefined ? null : text(price.balance),
    },
    limit: limitRaw
      ? {
          type: num(limitRaw.type),
          typeName: text(limitRaw.typeName),
          bought: num(limitRaw.bought),
          max: num(limitRaw.max),
          remaining: num(limitRaw.remaining),
        }
      : null,
    purchasable: bool(raw.purchasable),
    purchaseStatus: text(raw.purchaseStatus),
    unavailableReason: text(raw.unavailableReason),
    discountText: text(raw.discountText),
    isDiscounted: bool(raw.isDiscounted),
    discountEndTime: num(raw.discountEndTime),
  }
}
function normalizeActivity(value: unknown): QingmeiActivity | null {
  const raw = record(value)
  if (!Object.keys(raw).length) return null
  const dailySeed = record(raw.dailySeed)
  const actions = record(raw.actions)
  const quote = raw.quote && typeof raw.quote === 'object' ? record(raw.quote) : null
  return {
    activityId: text(raw.activityId, raw.activity_id),
    dailyActivityId: text(raw.dailyActivityId, raw.daily_activity_id),
    name: text(raw.name, '琼酿换万金'),
    startTime: text(raw.startTime, raw.start_time, '0'),
    endTime: text(raw.endTime, raw.end_time, '0'),
    rules: text(raw.rules),
    ingredient: normalizeItem(raw.ingredient),
    ingredients: list(raw.ingredients).map((item) => {
      const normalized = normalizeItem(item)
      const uid = text(item.uid)
      return {
        ...normalized,
        uid,
        key: text(item.key) || `${uid}:${strings(item.mutantTypes).join(',')}`,
        mutantTypes: strings(item.mutantTypes),
        mutantTypeNames: strings(item.mutantTypeNames),
        qingmeiUnitGold: Math.max(1, num(item.qingMeiUnitGold ?? item.qingmeiUnitGold) || 1),
        qingmeiMutantCount: num(item.qingMeiMutantCount ?? item.qingmeiMutantCount),
      }
    }),
    balance: raw.balance === null || raw.balance === undefined ? null : text(raw.balance),
    balanceKnown: bool(raw.balanceKnown),
    baseGold: text(raw.baseGold, raw.base_gold, '0'),
    basePrice: text(raw.basePrice, raw.base_price, '0'),
    rewardItem: normalizeItem(raw.rewardItem),
    rewardBalance: raw.rewardBalance === null || raw.rewardBalance === undefined ? null : text(raw.rewardBalance),
    rewardBalanceKnown: bool(raw.rewardBalanceKnown),
    currentRound: num(raw.currentRound),
    started: bool(raw.started),
    maxRounds: Math.max(1, num(raw.maxRounds) || 3),
    finished: bool(raw.finished),
    quotePrices: strings(raw.quotePrices),
    quoteTotals: strings(raw.quoteTotals),
    quoteRate: raw.quoteRate === null || raw.quoteRate === undefined ? null : num(raw.quoteRate),
    quote: quote ? {
      round: num(quote.round),
      unitPrice: text(quote.unitPrice, '0'),
      totalGold: text(quote.totalGold, '0'),
      doubled: bool(quote.doubled),
    } : null,
    dailySeed: {
      claimed: bool(dailySeed.claimed),
      grantId: text(dailySeed.grantId, '5'),
      reward: normalizeItem(dailySeed.reward),
    },
    mallOffers: list(raw.mallOffers).map(normalizeMallOffer).filter(Boolean) as QingmeiMallOffer[],
    mallError: text(raw.mallError),
    actions: {
      claimSeed: normalizeAction(actions.claimSeed),
      start: normalizeAction(actions.start),
      continue: normalizeAction(actions.continue),
      settle: normalizeAction(actions.settle),
    },
  }
}
function responsePayload(data: unknown): unknown {
  const value = record(data)
  return 'data' in value ? value.data : value
}
function errorMessage(error: any, fallback: string): string {
  return text(error?.response?.data?.error, error?.message) || fallback
}

export const useQingmeiStore = defineStore('qingmei', () => {
  const accountStore = useAccountStore()
  const state = ref<QingmeiActivity | null>(null)
  const loading = ref(false)
  const pending = ref('')
  const error = ref('')

  let accountId = ''
  let generation = 0
  function isCurrent(targetId: string, gen: number) {
    return gen === generation && accountId === targetId && String(accountStore.currentAccount?.id ?? '') === targetId
  }
  function headers(id: string) {
    return { 'x-account-id': id }
  }
  function clear() {
    generation++
    state.value = null
    error.value = ''
    pending.value = ''
  }

  async function load(id: string, force = false) {
    const targetId = String(id || '').trim()
    if (!targetId) return false
    if (targetId !== accountId) {
      clear()
      accountId = targetId
    }
    if (loading.value && !force) return false
    const gen = generation
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.get(ACTIVITY_API, { headers: headers(targetId), skipErrorToast: true } as any)
      if (!isCurrent(targetId, gen)) return false
      if (!data?.ok) {
        error.value = text(data?.error) || '琼酿换万金数据加载失败'
        return false
      }
      state.value = normalizeActivity(responsePayload(data.data))
      return true
    }
    catch (err: any) {
      if (isCurrent(targetId, gen)) error.value = errorMessage(err, '琼酿换万金数据加载失败')
      return false
    }
    finally {
      if (gen === generation) loading.value = false
    }
  }

  async function operate(action: string, path: string, body: Record<string, unknown>, id: string) {
    const targetId = String(id || '').trim()
    if (!targetId || pending.value || loading.value) return { ok: false, message: '' }
    pending.value = action
    error.value = ''
    try {
      const { data } = await api.post(`${ACTIVITY_API}/${path}`, body, { headers: headers(targetId), skipErrorToast: true } as any)
      if (!data?.ok) return { ok: false, message: text(data?.error) || '操作失败' }
      const result = record(responsePayload(data.data))
      await load(targetId, true)
      return { ok: true, message: text(result.message) || '操作成功', result }
    }
    catch (err: any) {
      const message = errorMessage(err, '操作失败')
      error.value = message
      return { ok: false, message }
    }
    finally {
      pending.value = ''
    }
  }

  async function claimSeed(id: string) {
    const result = await operate('claimSeed', 'daily-seed/claim', {}, id)
    // 服务端重复领取或查询回包延迟时，也立即把今日种子置为已领，避免页面继续显示可领取。
    if (result.ok && state.value) {
      state.value.dailySeed.claimed = true
      state.value.actions.claimSeed = { enabled: false, available: false }
    }
    return result
  }
  async function startBrew(ingredients: Array<{ uid: string, count: string }>, id: string) {
    return operate('start', 'brew/start', { ingredients }, id)
  }
  async function continueBrew(id: string) {
    return operate('continue', 'brew/continue', {}, id)
  }
  async function settleBrew(id: string) {
    return operate('settle', 'brew/settle', {}, id)
  }
  /** 购买特惠商城黑布林礼包：kind=coupon 点券礼包（每日限购）/ diamond 钻石礼包（永久限购）。 */
  async function purchaseMallOffer(kind: 'coupon' | 'diamond', id: string) {
    return operate(kind === 'coupon' ? 'buy_coupon' : 'buy_diamond', 'mall/purchase', { kind }, id)
  }

  return { state, loading, pending, error, load, claimSeed, startBrew, continueBrew, settleBrew, purchaseMallOffer, clear }
})
