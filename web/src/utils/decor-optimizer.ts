/**
 * 牧场装扮 · 闪耀动物光环搭配估算。
 *
 * 服务端只会回包「当前已放置」的真实光环加成；候选组合在放置前使用在线样本系数做估算排序，
 * 最终光环数值以放置后服务端回包为准。
 */

export interface DecorAuraColor {
  colorId: number
  key: 'gold' | 'purple' | 'blue' | 'white' | 'black'
  name: string
  attr: string
  /** 每千点成色值对应的估算加成 % */
  coef: number
}

export const DECOR_AURA_COLORS: DecorAuraColor[] = [
  { colorId: 1, key: 'gold', name: '黄金', attr: '金券加成', coef: 0.576 },
  { colorId: 2, key: 'purple', name: '紫晶', attr: '牧场经验加成', coef: 0.754 },
  { colorId: 3, key: 'blue', name: '蓝晶', attr: '生长时间缩减', coef: 0.754 },
  { colorId: 4, key: 'white', name: '白晶', attr: '产物数量', coef: 0.754 },
  { colorId: 5, key: 'black', name: '黑晶', attr: '变异概率', coef: 0.754 },
]

export interface DecorOptimizerEntry {
  uid?: string | number | null
  itemId?: number
  slot?: number | null
  name: string
  colorId: number
  tierName?: string
  score: number
  placed?: boolean
  canPlace?: boolean
  pendingGifts?: number
}

export interface DecorWeightPreset {
  name: string
  weights: Record<string, number>
}

export const DECOR_WEIGHT_PRESETS: DecorWeightPreset[] = [
  { name: '均衡', weights: { gold: 1, purple: 1, blue: 1, white: 1, black: 0 } },
  { name: '金券优先', weights: { gold: 3, purple: 0.5, blue: 0.5, white: 0.5, black: 0 } },
  { name: '经验冲级', weights: { gold: 0.3, purple: 3, blue: 1, white: 1, black: 0 } },
  { name: '产量效率', weights: { gold: 0.5, purple: 0.5, blue: 2, white: 3, black: 0 } },
  { name: '全属性', weights: { gold: 1, purple: 1, blue: 1, white: 1, black: 1 } },
]

export function decorAuraColor(colorId: number): DecorAuraColor | undefined {
  return DECOR_AURA_COLORS.find(c => Number(c.colorId) === Number(colorId))
}

function emptyBucket(): Record<string, number> {
  return Object.fromEntries(DECOR_AURA_COLORS.map(c => [c.key, 0]))
}

export interface DecorComboEvaluation {
  combo: DecorOptimizerEntry[]
  pct: Record<string, number>
  score: number
  sum: Record<string, number>
  count: Record<string, number>
}

export function evaluateDecorCombo(
  combo: DecorOptimizerEntry[],
  weights: Record<string, number>,
  flatMode = false,
): Omit<DecorComboEvaluation, 'combo'> {
  const sum = emptyBucket()
  const count = emptyBucket()
  for (const entry of combo) {
    const meta = decorAuraColor(entry.colorId)
    if (!meta)
      continue
    const score = Number(entry.score) || 0
    sum[meta.key] = (sum[meta.key] || 0) + score
    count[meta.key] = (count[meta.key] || 0) + 1
  }
  const pct: Record<string, number> = {}
  for (const color of DECOR_AURA_COLORS) {
    const bucketCount = count[color.key] || 0
    const bucketSum = sum[color.key] || 0
    pct[color.key] = flatMode
      ? bucketCount * color.coef
      : (bucketSum / 1000) * color.coef
  }
  const total = DECOR_AURA_COLORS.reduce(
    (acc, color) => acc + (pct[color.key] || 0) * (Number(weights[color.key]) || 0),
    0,
  )
  return { pct, score: total, sum, count }
}

function combinations<T>(pool: T[], size: number): T[][] {
  const result: T[][] = []
  const pick: T[] = []
  const walk = (start: number) => {
    if (pick.length === size) {
      result.push([...pick])
      return
    }
    for (let i = start; i < pool.length; i += 1) {
      const item = pool[i]
      if (item === undefined)
        continue
      pick.push(item)
      walk(i + 1)
      pick.pop()
    }
  }
  walk(0)
  return result
}

export function entryKey(entry: DecorOptimizerEntry): string {
  if (entry.uid !== undefined && entry.uid !== null && String(entry.uid) !== '' && String(entry.uid) !== '0')
    return `uid:${String(entry.uid)}`
  if (entry.slot !== undefined && entry.slot !== null && Number(entry.slot) > 0)
    return `slot:${Number(entry.slot)}`
  return `item:${Number(entry.itemId) || 0}:${entry.name}:${entry.colorId}:${entry.score}`
}

export function comboSignature(combo: DecorOptimizerEntry[]): string {
  return combo.map(entryKey).sort().join('|')
}

export interface DecorRankOptions {
  flatMode?: boolean
  slots?: number
  topN?: number
}

export function rankDecorCombos(
  pool: DecorOptimizerEntry[],
  weights: Record<string, number>,
  options: DecorRankOptions = {},
): DecorComboEvaluation[] {
  const slots = Math.max(1, Math.min(pool.length, Math.floor(Number(options.slots) || 3)))
  if (pool.length === 0)
    return []
  // 若候选过多，按每色成色分保留前 slots+1 只，防止组合数爆炸
  let trimmed = pool
  if (pool.length > 18) {
    const byColor = new Map<number, DecorOptimizerEntry[]>()
    for (const item of pool) {
      const list = byColor.get(item.colorId) || []
      list.push(item)
      byColor.set(item.colorId, list)
    }
    const kept: DecorOptimizerEntry[] = []
    for (const list of byColor.values()) {
      list.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
      kept.push(...list.slice(0, slots + 1))
    }
    trimmed = kept
  }
  const combos = combinations(trimmed, slots).map(combo => ({
    combo,
    ...evaluateDecorCombo(combo, weights, !!options.flatMode),
  }))
  combos.sort((a, b) => (b.score - a.score) || comboSignature(a.combo).localeCompare(comboSignature(b.combo)))
  return options.topN && options.topN > 0 ? combos.slice(0, options.topN) : combos
}

export function currentDecorRank(
  placed: DecorOptimizerEntry[],
  pool: DecorOptimizerEntry[],
  weights: Record<string, number>,
  options: DecorRankOptions = {},
): { rank: number | null, total: number, current: DecorComboEvaluation | null } {
  const all = rankDecorCombos(pool, weights, { ...options, topN: 0 })
  if (placed.length === 0)
    return { rank: null, total: all.length, current: null }
  const evalCurrent: DecorComboEvaluation = {
    combo: placed,
    ...evaluateDecorCombo(placed, weights, !!options.flatMode),
  }
  const sig = comboSignature(placed)
  const idx = all.findIndex(item => comboSignature(item.combo) === sig)
  return { rank: idx >= 0 ? idx + 1 : null, total: all.length, current: evalCurrent }
}

export function planDecorReplacement(
  placed: DecorOptimizerEntry[],
  target: DecorOptimizerEntry[],
): { toRecall: DecorOptimizerEntry[], toPlace: DecorOptimizerEntry[], blockedByGifts: DecorOptimizerEntry[] } {
  const targetKeys = new Set(target.map(entryKey))
  const placedKeys = new Set(placed.map(entryKey))
  const toRecall = placed.filter(item => !targetKeys.has(entryKey(item)))
  const toPlace = target.filter(item => !placedKeys.has(entryKey(item)))
  const blockedByGifts = toRecall.filter(item => Number(item.pendingGifts || 0) > 0)
  return { toRecall, toPlace, blockedByGifts }
}

export function decorEntryLabel(entry: DecorOptimizerEntry): string {
  const meta = decorAuraColor(entry.colorId)
  const colorName = meta?.name || '未知'
  const tier = entry.tierName || ''
  const tierPart = tier ? `·${tier}` : ''
  return `${entry.name}·${colorName}${tierPart}(${Number(entry.score) || 0})`
}

export function formatDecorPct(value: number): string {
  const n = Number(value) || 0
  if (n <= 0)
    return '0%'
  return `+${n.toFixed(2)}%`
}

export function formatDecorScore(value: number): string {
  return (Number(value) || 0).toFixed(2)
}
