/**
 * 川蜀纪行素材路径。
 *
 * 素材来自 Cocos extraRes 的 petTravel* 图集，`tools/download-travel-assets.js`
 * 按 <图集>/<图名>.png 落在 `web/public/activity-assets/chuanshu/` 下。
 * 服务端与快照里只存图名（如 `img_petTrevelIcon_food6`），这里按前缀还原目录。
 */
const DIR_BY_PREFIX: Array<[string, string]> = [
  ['img_petTrevelIcon', 'petTravelIcon'],
  ['img_petTravelCard', 'petTravelCards'],
  ['icon_petTravel_dog', 'petTravelDogIcon'],
  // 卡牌碎片·川蜀（ItemInfo 1010）
  ['icon_petTravel_cardChip', 'icon'],
  // 文创藏品（ItemInfo type35 组 6，蜀不胜数）
  ['icon_collect_', 'collectIcon'],
  ['img_petTravelCityDetail', 'petTravelCityDetail'],
  ['img_petTravelLetter', 'petTravelLetter'],
  ['img_petTravelRecord', 'petTravelRecord'],
  ['img_petTravelMap', 'petTravelMap'],
]

export function travelAsset(name?: string): string {
  const key = String(name || '').trim()
  if (!key)
    return ''
  const dir = DIR_BY_PREFIX.find(([prefix]) => key.startsWith(prefix))?.[1] || 'petTravelIcon'
  return `${import.meta.env.BASE_URL}activity-assets/chuanshu/${dir}/${key}.png`
}

/** 未解锁/守护中的灰态：直接给素材加 CSS 滤镜，不额外下载灰图。 */
export const GRAY_FILTER = 'grayscale(1) saturate(0.32) opacity(0.62)'
