export type MysteryShopBuyType = 'seed' | 'fertilizer' | 'golden_bug'

export const MYSTERY_SHOP_BUY_TYPE_OPTIONS: Array<{
  value: MysteryShopBuyType
  label: string
  description: string
}> = [
  { value: 'seed', label: '种子', description: '按星级或指定种子购买' },
  { value: 'fertilizer', label: '化肥', description: '普通与有机化肥，不含礼包' },
  { value: 'golden_bug', label: '黄金虫', description: '仅黄金虫道具' },
]

export const MYSTERY_SHOP_SEED_TIER_OPTIONS = [
  { value: 4, label: '4星天工' },
  { value: 3, label: '3星珍品' },
  { value: 2, label: '2星稀有' },
] as const

export const DEFAULT_MYSTERY_SHOP_BUY_TYPES: MysteryShopBuyType[] = MYSTERY_SHOP_BUY_TYPE_OPTIONS.map(option => option.value)
export const DEFAULT_MYSTERY_SHOP_SEED_TIERS: number[] = [2, 3, 4]

const MYSTERY_SHOP_SEED_TIER_LABELS: Record<number, string> = {
  2: '稀有',
  3: '珍品',
  4: '天工',
}

export function mysteryShopSeedTierLabel(tier: number) {
  return MYSTERY_SHOP_SEED_TIER_LABELS[Number(tier)] || ''
}

export function mysteryShopSeedTierBadge(tier: number) {
  const label = mysteryShopSeedTierLabel(tier)
  return label ? `${Number(tier)}星${label}` : '其他'
}

export function normalizeMysteryShopBuyTypes(value: unknown) {
  if (!Array.isArray(value))
    return []
  const selected = new Set(value.map(String))
  return MYSTERY_SHOP_BUY_TYPE_OPTIONS.map(option => option.value).filter(type => selected.has(type))
}

export function normalizeMysteryShopSeedTiers(value: unknown) {
  if (!Array.isArray(value))
    return []
  const selected = new Set(value.map(Number))
  return MYSTERY_SHOP_SEED_TIER_OPTIONS.map(option => option.value).filter(tier => selected.has(tier)).sort((a, b) => a - b)
}

export function normalizeMysteryShopSeedIds(value: unknown) {
  if (!Array.isArray(value))
    return []
  return Array.from(new Set(value.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))).sort((a, b) => a - b)
}

export function mysteryShopSelectionSummary(automation: Record<string, any> | undefined) {
  const buyTypes = MYSTERY_SHOP_BUY_TYPE_OPTIONS
    .filter(option => Array.isArray(automation?.mystery_shop_buy_types) && automation.mystery_shop_buy_types.includes(option.value))
    .map(option => option.label)
  const seedRequirements: string[] = MYSTERY_SHOP_SEED_TIER_OPTIONS
    .filter(option => Array.isArray(automation?.mystery_shop_seed_tiers) && automation.mystery_shop_seed_tiers.map(Number).includes(option.value))
    .map(option => option.label)
  const seedIds = Array.isArray(automation?.mystery_shop_seed_ids) ? automation.mystery_shop_seed_ids : []
  if (seedIds.length > 0)
    seedRequirements.push(`指定种子 ${seedIds.length} 种`)
  const currencies = [
    automation?.mystery_shop_allow_gold === true && '金币',
    automation?.mystery_shop_allow_coupon === true && '点券',
    automation?.mystery_shop_allow_gold_bean === true && '金豆豆',
  ].filter((label): label is string => typeof label === 'string')
  return { buyTypes, seedRequirements, currencies }
}
