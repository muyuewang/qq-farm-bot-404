/** 钻石不进任何场景背包，余额要单独向 pay 服务查。 */
export const RESTAURANT_DIAMOND_ITEM_ID = 1004

/**
 * 餐厅货币条的数量。bag 为 null 表示背包没读到，背包货币为 null（显示破折号）；
 * 钻石取 diamond（null 表示未读到），不从背包里找，否则永远是 0。
 */
export function resolveRestaurantCurrencyCounts<T extends { id: number }>(defs: ReadonlyArray<T>, bag: any, diamond: number | null): Array<T & { count: number | null }> {
  const owned: any[] = bag ? (bag.allItems || bag.virtualItems || bag.items || []) : []
  return defs.map((def) => {
    if (def.id === RESTAURANT_DIAMOND_ITEM_ID)
      return { ...def, count: diamond }
    if (!bag)
      return { ...def, count: null }
    const found = owned.find((entry: any) => Number(entry.itemId ?? entry.id) === def.id)
    return { ...def, count: Number(found?.count || 0) }
  })
}
