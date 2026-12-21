/**
 * 作物图鉴的分组与检索纯函数。
 *
 * 品质分组依据官方配置表 core/src/gameConfig/Illustrated.json 的 sort 字段：
 * sort 的万位段就是品质档（普通 sort=1xxxx、稀有 2xxxx、珍品 3xxxx、天工 4xxxx），
 * 已用 ItemInfo.rarity 交叉校验过 361 条全部一致（普通图鉴 155/35/39/6，
 * 超变图鉴 15/33/36/6）。
 *
 * 层级分组不用 sort 反推：sort 的百位十位只在前 30 层规整，第 30 层之后
 * 同段编码会跨层（sort=10331 是第 33 层、sort=10335 是第 34 层），
 * 反推不可靠。协议 IllustratedInfoV2.layer 本来就下发了层级，
 * 后端透传为 cropCategory，直接用它；缺失时归入「其他」，不猜数值。
 *
 * 本模块不引入 Vue / Pinia / @/api 运行时依赖，便于 web/tests 用 node --test 直接导入。
 */

export interface IllustratedItemLike {
  seedId: number
  name: string
  unlocked: boolean
  progress: number
  isNew?: boolean
  sort?: number
  /** 后端下发的 rewardCategory 对应协议里的 rarity 字段，部分条目为 0。 */
  rewardCategory?: number
  /** 后端下发的 cropCategory 对应协议里的 layer 字段。 */
  cropCategory?: number
}

/** 品质档与官方 ItemInfo.rarity_color 对齐：普通米色、稀有淡蓝、珍品淡紫、天工金。 */
export const ILLUSTRATED_RARITIES = [
  { key: 1, label: '普通', color: '#D2C5AC' },
  { key: 2, label: '稀有', color: '#A8C1F4' },
  { key: 3, label: '珍品', color: '#B09DED' },
  { key: 4, label: '天工', color: '#D1A21E' },
] as const

export type IllustratedRarityKey = typeof ILLUSTRATED_RARITIES[number]['key']

/** sort 万位段 → 品质档。超出 1–4 的（超变图鉴里的装扮/活动果实 sort<10000）归到 0「特殊」。 */
export function rarityFromSort(sort: number | undefined): number {
  const value = Number(sort)
  if (!Number.isFinite(value) || value <= 0)
    return 0
  const bucket = Math.floor(value / 10000)
  return bucket >= 1 && bucket <= 4 ? bucket : 0
}

/**
 * 品质优先时用后端 rarity，缺失或为 0 时回落到 sort 推导。
 * 协议里的 rarity 字段客户端没写满，部分条目会是 0，不能只信它。
 */
export function rarityOf(item: IllustratedItemLike): number {
  const fromDto = Number(item.rewardCategory)
  if (Number.isFinite(fromDto) && fromDto >= 1 && fromDto <= 4)
    return fromDto
  return rarityFromSort(item.sort)
}

/**
 * 种植层级。只认协议下发的 layer（后端透传为 cropCategory）；
 * 缺失时返回 0，调用方归入「其他」分组。
 */
export function layerOf(item: IllustratedItemLike): number {
  const fromDto = Number(item.cropCategory)
  if (Number.isFinite(fromDto) && fromDto > 0 && fromDto <= 99)
    return fromDto
  return 0
}

export interface IllustratedGroup {
  key: string
  title: string
  /** 组内条目数量。 */
  total: number
  /** 组内已收录数量。 */
  unlocked: number
  /** 品质色；按层级分组时为 null。 */
  color: string | null
  items: IllustratedItemLike[]
}

export type IllustratedGroupMode = 'rarity' | 'layer' | 'status'

const STATUS_GROUP = {
  unlocked: { key: 'unlocked', title: '已收录' },
  locked: { key: 'locked', title: '未收录' },
} as const

/**
 * 把条目按所选维度分组。组内保持传入顺序（后端已按 sort 排好序），
 * 组间按 key 升序，品质档按 1→4、层级按数字升序。
 */
export function groupIllustrated(items: IllustratedItemLike[], mode: IllustratedGroupMode): IllustratedGroup[] {
  const list = Array.isArray(items) ? items : []
  if (mode === 'status') {
    return [
      { ...STATUS_GROUP.unlocked, filter: (item: IllustratedItemLike) => item.unlocked },
      { ...STATUS_GROUP.locked, filter: (item: IllustratedItemLike) => !item.unlocked },
    ]
      .map((bucket) => {
        const bucketItems = list.filter(bucket.filter)
        return {
          key: bucket.key,
          title: bucket.title,
          color: bucket.key === 'unlocked' ? null : null,
          total: bucketItems.length,
          unlocked: bucketItems.filter(item => item.unlocked).length,
          items: bucketItems,
        }
      })
      .filter(group => group.total > 0)
  }

  if (mode === 'layer') {
    const layers = [...new Set(list.map(item => layerOf(item)).filter(layer => layer > 0))].sort((a, b) => a - b)
    const groups: IllustratedGroup[] = layers.map((layer) => {
      const layerItems = list.filter(item => layerOf(item) === layer)
      return {
        key: `layer-${layer}`,
        title: `第 ${layer} 层`,
        color: null,
        total: layerItems.length,
        unlocked: layerItems.filter(item => item.unlocked).length,
        items: layerItems,
      }
    })
    // 层级为 0 的条目（装扮/活动果实、稀有档没有 layer 的那批）单独成组，
    // 不能混进「第 0 层」这种看不懂的标题。
    const loose = list.filter(item => layerOf(item) <= 0)
    if (loose.length) {
      groups.push({
        key: 'layer-loose',
        title: '其他',
        color: null,
        total: loose.length,
        unlocked: loose.filter(item => item.unlocked).length,
        items: loose,
      })
    }
    return groups
  }

  const groups: IllustratedGroup[] = ILLUSTRATED_RARITIES.map((rarity) => {
    const rarityItems = list.filter(item => rarityOf(item) === rarity.key)
    return {
      key: `rarity-${rarity.key}`,
      title: rarity.label,
      color: rarity.color,
      total: rarityItems.length,
      unlocked: rarityItems.filter(item => item.unlocked).length,
      items: rarityItems,
    }
  }).filter(group => group.total > 0)

  // 品质为 0 的（后端没给 rarity、sort 也推不出档位）不能丢，放进「其他」。
  const loose = list.filter(item => rarityOf(item) <= 0)
  if (loose.length) {
    groups.push({
      key: 'rarity-loose',
      title: '其他',
      color: null,
      total: loose.length,
      unlocked: loose.filter(item => item.unlocked).length,
      items: loose,
    })
  }
  return groups
}

/** 按名称或编号检索。名称大小写不敏感，编号支持部分匹配。 */
export function searchIllustrated(items: IllustratedItemLike[], keyword: string): IllustratedItemLike[] {
  const query = String(keyword || '').trim().toLowerCase()
  if (!query)
    return Array.isArray(items) ? items : []
  return (items || []).filter((item) => {
    const name = String(item.name || '').toLowerCase()
    const id = String(item.seedId ?? '')
    return name.includes(query) || id.includes(query)
  })
}

/** 收录进度百分比，分母为条目总数。 */
export function illustratedCompletion(items: IllustratedItemLike[]): { unlocked: number, total: number, percent: number } {
  const list = Array.isArray(items) ? items : []
  const unlocked = list.filter(item => item.unlocked).length
  return {
    unlocked,
    total: list.length,
    percent: list.length ? Math.round((unlocked / list.length) * 100) : 0,
  }
}
