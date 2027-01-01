export interface TrustCheckResult {
  senderWin: number
  senderLose: number
  receiverWin: number
  receiverLose: number
}

export interface TrustCheckOutcome {
  senderOption: number
  receiverOption: number
  result: TrustCheckResult | null
}

export interface TrustCheckCostItem {
  itemId: number
  name: string
  amount: number
  amountText?: string
  icon?: string
}

export interface TrustCheckView {
  checkId: string | number
  startedAt?: number
  deadlineAt?: number
  deadlineMs?: number
  senderOption: number
  receiverOption: number
  byTimeout?: boolean
  nextAction: number
  hasUnreadResult?: boolean
  result?: TrustCheckResult | null
  costItem?: TrustCheckCostItem | null
  outcomes?: TrustCheckOutcome[]
  employmentId?: string
  shopName?: string
}

export interface TrustCheckBranchPreview {
  receiverOption: 1 | 2
  label: string
  win: number
  lose: number
  missing: boolean
  text: string
}

export interface TrustCheckOptionPreview {
  senderOption: 1 | 2
  label: string
  hasData: boolean
  missingText: string
  branches: TrustCheckBranchPreview[]
}

export interface TrustCheckCostSummary {
  itemId: number
  name: string
  amount: number
  icon: string
  ownedCount: number | null
  text: string
}

export interface TrustCheckSettledSummary {
  settled: true
  win: number
  lose: number
  title: string
  text: string
}

const TRUST_SENDER_LABELS: Record<1 | 2, string> = {
  1: '认真工作',
  2: '划水摸鱼',
}

const TRUST_RECEIVER_BRANCH_LABELS: Record<1 | 2, string> = {
  1: '老板信任',
  2: '老板检查',
}

const TRUST_OUTCOME_TITLES: Record<string, string> = {
  '1:1': '双向奔赴',
  '1:2': '人间不值得',
  '2:1': '摸鱼成功',
  '2:2': '摸鱼被抓',
}

function safeNonNegative(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0)
    return 0
  return Math.floor(n)
}

/**
 * 官方 employeeTrustCheckView 选取规则：
 * 1. 第一个 Number(checkId) > 0 的项（进行中的互动）；
 * 2. 否则第一个 Number(checkId) === 0 && nextAction === 1 的项（未发起但已下发可发起视图）；
 * 3. 否则第一个 Number(checkId) === 0 && nextAction === 0 && outcomes.length > 0 的项。
 */
export function pickEmployeeTrustCheckView(list: unknown): TrustCheckView | null {
  if (!Array.isArray(list) || list.length === 0)
    return null
  const valid = list.filter((item): item is TrustCheckView => Boolean(item && typeof item === 'object'))
  if (!valid.length)
    return null

  const active = valid.find(item => Number(item.checkId) > 0)
  if (active)
    return active

  const startable = valid.find(item => Number(item.checkId) === 0 && Number(item.nextAction) === 1)
  if (startable)
    return startable

  const fallback = valid.find(item => (
    Number(item.checkId) === 0
    && Number(item.nextAction) === 0
    && Array.isArray(item.outcomes)
    && item.outcomes.length > 0
  ))
  return fallback || null
}

/** 按员工视角（senderWin / senderLose）格式化单条回应分支的预期收益。 */
export function formatEmployeeBranchReward(
  receiverOption: 1 | 2,
  result: TrustCheckResult | null | undefined,
): TrustCheckBranchPreview {
  const label = TRUST_RECEIVER_BRANCH_LABELS[receiverOption]
  if (!result || typeof result !== 'object') {
    return {
      receiverOption,
      label,
      win: 0,
      lose: 0,
      missing: true,
      text: `${label}：收益数据暂未下发`,
    }
  }
  const win = safeNonNegative(result.senderWin)
  const lose = safeNonNegative(result.senderLose)
  let text = `${label}：0 金币`
  if (win > 0 && lose > 0)
    text = `${label}：收获 ${win} / 损失 ${lose} 金币`
  else if (lose > 0)
    text = `${label}：损失 ${lose} 金币`
  else if (win > 0)
    text = `${label}：收获 ${win} 金币`

  return {
    receiverOption,
    label,
    win,
    lose,
    missing: false,
    text,
  }
}

/** 按 senderOption（1=认真工作 / 2=划水摸鱼）组装员工视角两条分支的预期收益。 */
export function getEmployeeTrustOptionPreview(
  view: TrustCheckView | null | undefined,
  senderOption: number,
): TrustCheckOptionPreview {
  const option: 1 | 2 = Number(senderOption) === 2 ? 2 : 1
  const label = TRUST_SENDER_LABELS[option]
  const outcomes = Array.isArray(view?.outcomes) ? view.outcomes : []
  const trustOutcome = outcomes.find(o => Number(o?.senderOption) === option && Number(o?.receiverOption) === 1)
  const checkOutcome = outcomes.find(o => Number(o?.senderOption) === option && Number(o?.receiverOption) === 2)

  const trustBranch = formatEmployeeBranchReward(1, trustOutcome?.result ?? null)
  const checkBranch = formatEmployeeBranchReward(2, checkOutcome?.result ?? null)
  const hasData = !trustBranch.missing || !checkBranch.missing

  return {
    senderOption: option,
    label,
    hasData,
    missingText: '收益数据暂未下发',
    branches: hasData ? [trustBranch, checkBranch] : [],
  }
}

/** 一次性组装「认真工作」「划水摸鱼」两个选项的预期收益预览。 */
export function getEmployeeTrustPreviewList(view: TrustCheckView | null | undefined): TrustCheckOptionPreview[] {
  return [
    getEmployeeTrustOptionPreview(view, 1),
    getEmployeeTrustOptionPreview(view, 2),
  ]
}

function findBagItemOwnedCount(bag: any, itemId: number): number | null {
  if (!bag || typeof bag !== 'object' || itemId <= 0)
    return null
  const pools = [bag.allItems, bag.items, bag.virtualItems]
  for (const pool of pools) {
    if (!Array.isArray(pool))
      continue
    const found = pool.find((entry: any) => Number(entry?.itemId ?? entry?.id) === itemId)
    if (found) {
      const raw = Number(found.realCount ?? found.count)
      if (Number.isFinite(raw) && raw >= 0)
        return Math.floor(raw)
    }
  }
  return null
}

/** 提取互动消耗道具及（可选的）当前拥有量；无消耗时返回 null。 */
export function getTrustCheckCostSummary(
  view: TrustCheckView | null | undefined,
  bag?: any,
): TrustCheckCostSummary | null {
  const cost = view?.costItem
  if (!cost || typeof cost !== 'object')
    return null
  const amount = safeNonNegative(cost.amount)
  if (amount <= 0)
    return null
  const itemId = safeNonNegative(cost.itemId)
  const name = String(cost.name || '').trim() || (itemId > 0 ? `道具 ${itemId}` : '道具')
  const icon = String(cost.icon || '').trim()
  const ownedCount = findBagItemOwnedCount(bag, itemId)
  const ownedSuffix = ownedCount !== null ? `（拥有 ${ownedCount}）` : ''
  return {
    itemId,
    name,
    amount,
    icon,
    ownedCount,
    text: `消耗：${name} ×${amount}${ownedSuffix}`,
  }
}

/**
 * 解析已结算互动的实际金币收益（员工视角）；
 * 未结算或仅存在默认全 0 空对象时返回 null，避免误把未结算当成 0 金币结算结果。
 */
export function getTrustCheckSettledSummary(
  tc: TrustCheckView | null | undefined,
): TrustCheckSettledSummary | null {
  if (!tc || !tc.result || typeof tc.result !== 'object')
    return null
  const win = safeNonNegative(tc.result.senderWin)
  const lose = safeNonNegative(tc.result.senderLose)
  const isSettled = (
    Number(tc.nextAction) === 3
    || Boolean(tc.hasUnreadResult)
    || Number(tc.receiverOption) > 0
    || win > 0
    || lose > 0
  )
  if (!isSettled)
    return null

  const title = TRUST_OUTCOME_TITLES[`${Number(tc.senderOption)}:${Number(tc.receiverOption)}`] || ''
  let text = '本次收益：0 金币'
  if (win > 0 && lose > 0)
    text = `本次收益：+${win} / -${lose} 金币`
  else if (lose > 0)
    text = `本次收益：-${lose} 金币`
  else if (win > 0)
    text = `本次收益：+${win} 金币`

  return {
    settled: true,
    win,
    lose,
    title,
    text,
  }
}
