/**
 * 场景装扮槽位。
 *
 * slot_type → 名称 / 展示顺序取自官方 mainscene/SkinTypeCfg.json：
 * 1 小屋、2 木牌、3 栅栏、4 盆栽、5 狗屋、6 仓库、7 街道、8 围栏、9 远山。
 * 之前客户端自行猜测名称，导致仓库装扮显示在「栅栏」下、盆栽显示在「仓库」下。
 */
export const SKIN_SLOT_LABELS: Record<number, string> = {
  1: '小屋',
  2: '木牌',
  3: '栅栏',
  4: '盆栽',
  5: '狗屋',
  6: '仓库',
  7: '街道',
  8: '围栏',
  9: '远山',
}

/** 官方 SkinTypeCfg.json 的 sort_order；未登记的槽位排在最后。 */
const SKIN_SLOT_SORT_ORDER: Record<number, number> = {
  1: 1,
  2: 2,
  3: 3,
  8: 4,
  4: 5,
  5: 6,
  6: 7,
  7: 8,
  9: 9,
}

export function skinSlotLabel(slotType: number) {
  return SKIN_SLOT_LABELS[slotType] || `槽位 ${slotType}`
}

export interface SkinSlotGroup<T> {
  slotType: number
  label: string
  items: T[]
}

/**
 * 已拥有装扮按槽位分组。
 *
 * 后端 decor.slots 已经是「槽位 → 该槽位全部装扮」的映射；这里每个槽位只取一次。
 * 不能再按 decor.owned（每件已拥有装扮一条）逐条渲染，否则同一槽位会被整组重复：
 * 例如拥有 12 件盆栽就会渲染 12 个「盆栽 12 件」区块、共 144 张卡片。
 */
export function groupSkinSlots<T>(slots: Record<string, T[]> | null | undefined): SkinSlotGroup<T>[] {
  return Object.entries(slots || {})
    .map(([key, items]) => ({ slotType: Number(key), items: Array.isArray(items) ? items : [] }))
    .filter(group => Number.isFinite(group.slotType) && group.items.length > 0)
    .sort((a, b) => (
      (SKIN_SLOT_SORT_ORDER[a.slotType] ?? Number.MAX_SAFE_INTEGER)
      - (SKIN_SLOT_SORT_ORDER[b.slotType] ?? Number.MAX_SAFE_INTEGER)
      || a.slotType - b.slotType
    ))
    .map(group => ({ ...group, label: skinSlotLabel(group.slotType) }))
}
