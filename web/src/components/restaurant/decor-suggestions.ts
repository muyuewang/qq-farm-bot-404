import catalog from '../../data/restaurantCatalog.json'

interface Furniture {
  baseId: number
  score: number
  skinScore?: number
  icon: string
  type: string
}
interface Offer {
  furnitureCfgId: number
  furnitureTypeCode: number
  owned: number
  limit: number
  price: number
  originalPrice?: number
  unlocked: boolean
  isSkin: boolean
  itemCount: number
  unlockRestaurantLevel?: number
  unlockDecorLevel?: number
}
export interface DecorSnapshot {
  exists: boolean
  info: { level: number }
  decor: { level: number, score: number, nextLevelScore: number }
  layout?: { layoutId?: number, placements: { instanceId: number }[] }
  build?: {
    owned: { instanceId: number, itemId: number, skinId: number }[]
    items: Offer[]
  }
  buildError?: string
  bag?: { bagType?: number, allItems: { itemId: number, count: number, realCount?: number }[] }
  bagError?: string
}

const furniture: Record<string, Furniture> = catalog.furniture
const items: Record<string, { name: string }> = catalog.items
const positive = (n: number) => Number.isSafeInteger(n) && n > 0

function candidate(itemId: number, cost: number, owned: boolean) {
  const meta = furniture[itemId]
  const gain = (meta?.score ?? 0) + (meta?.skinScore ?? 0)
  return { name: items[itemId]?.name || meta?.type || '', icon: meta?.icon, cost, gain, owned }
}

export function suggestDecor(data: DecorSnapshot, budget: number) {
  const { decor, build, layout } = data
  const gap = decor.nextLevelScore > decor.score ? decor.nextLevelScore - decor.score : null
  const money = data.bag?.allItems?.find(item => item.itemId === 1034)
  const coins = money?.realCount ?? money?.count ?? 0
  const bagValid = !data.bagError && (data.bag?.bagType === undefined || data.bag.bagType === 3)
  const available = bagValid && positive(coins) && positive(budget) ? Math.min(coins, budget) : 0
  const rows: ReturnType<typeof candidate>[] = []
  const plan = { rows, gap, available, gain: 0, cost: 0, unavailable: '' }
  if (data.buildError || !Array.isArray(build?.owned))
    return { ...plan, unavailable: '装修仓库读取失败，请稍后刷新建议。' }
  if (!Array.isArray(layout?.placements) || (!layout.placements.length && !positive(layout.layoutId ?? 0)))
    return { ...plan, unavailable: '未能确认当前布局，请先在装修页核对。' }
  if (!build.owned.length && !build.items?.length)
    return { ...plan, unavailable: '装修仓库中暂无可供推荐的家具。' }

  // A skin replaces the base appearance; its catalog entry already includes the base score.
  const placed = new Set(layout.placements.map(item => item.instanceId))
  const unused = []
  for (const item of build.owned) {
    if (!positive(item.instanceId) || placed.has(item.instanceId))
      continue
    placed.add(item.instanceId)
    const row = candidate(item.skinId || item.itemId, 0, true)
    if (positive(row.gain))
      unused.push(row)
  }
  const enough = () => rows.length >= 6 || (gap !== null && plan.gain >= gap)
  for (const row of unused.sort((a, b) => b.gain - a.gain)) {
    if (enough())
      break
    rows.push(row)
    plan.gain += row.gain
  }
  if (!available || enough() || !Array.isArray(build.items))
    return plan

  // The DTO omits promotion dates. Budget the higher listed price rather than assume a discount.
  const offers = build.items
    .filter(item => item.unlocked === true && item.isSkin === false && item.itemCount === 1
      && positive(item.price) && positive(item.furnitureTypeCode) && positive(item.limit)
      && Number.isSafeInteger(item.owned) && item.owned >= 0 && item.owned < item.limit
      && (item.unlockRestaurantLevel ?? 0) <= data.info.level && (item.unlockDecorLevel ?? 0) <= decor.level)
    .map(item => ({ item, row: candidate(item.furnitureCfgId, Math.max(item.price, item.originalPrice ?? 0), false) }))
    .filter(({ row }) => positive(row.gain) && positive(row.cost))
    .sort((a, b) => b.row.gain / b.row.cost - a.row.gain / a.row.cost || a.row.cost - b.row.cost)
  // Ownership and limits are shared across all SKUs in one furniture type.
  const counts = new Map<number, number>()
  const seen = new Set<number>()
  for (const { item, row } of offers) {
    if (enough())
      break
    const count = counts.get(item.furnitureTypeCode) ?? 0
    if (seen.has(item.furnitureCfgId) || count + item.owned >= item.limit || row.cost > available - plan.cost)
      continue
    seen.add(item.furnitureCfgId)
    counts.set(item.furnitureTypeCode, count + 1)
    rows.push(row)
    plan.gain += row.gain
    plan.cost += row.cost
  }
  return plan
}
