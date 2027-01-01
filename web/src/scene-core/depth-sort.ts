/**
 * 共享场景深度排序纯函数（零 Vue / Pinia / 业务依赖，供餐厅及后续农场/牧场复用）。
 *
 * 排序优先级：
 * 1. layerBand（背景 -> 地面 -> 墙面 -> 阴影地毯 -> 深度穿插层 -> 檐口门洞遮罩 -> 气泡）
 * 2. depth（等距坐标 fx + fy 或等效深度值，越大越靠前）
 * 3. subOrder（同深度穿插顺序：家具 back < 阴影/道具 < 角色 < 菜品 < 家具 front）
 * 4. id（字典序兜底，确保同深度物体帧间顺序完全确定不闪烁）
 */

export const SCENE_LAYER_BAND = {
  STREET_BG: 0,
  FLOOR: 10,
  STREET_BEHIND_WALL: 15,
  WALL: 20,
  CARPET_SHADOW: 30,
  WORLD_SORTED: 40,
  CEILING_OVERLAY: 50,
  BUBBLE: 60,
} as const

export type SceneLayerBand = (typeof SCENE_LAYER_BAND)[keyof typeof SCENE_LAYER_BAND]

/**
 * 判断角色应处于后墙外侧遮挡层（`STREET_BEHIND_WALL`）还是室内/前侧常规深度层（`WORLD_SORTED`）：
 * - 位于左后墙 (`x < minX - 1.2`) 或右后墙 (`y < minY - 1.2`) 外侧的角色排在 `WALL` 之下，
 *   自然被后墙遮挡下半身，绝不会贴在墙面立面上行走。
 */
export function resolveActorLayerBand(
  actor: { kind: string, x: number, y: number },
  bounds?: { minX: number, minY: number },
): SceneLayerBand {
  const minX = bounds?.minX ?? 3
  const minY = bounds?.minY ?? 3
  if (actor.y < minY - 1.2 || actor.x < minX - 1.2) {
    return SCENE_LAYER_BAND.STREET_BEHIND_WALL
  }
  return SCENE_LAYER_BAND.WORLD_SORTED
}

export const WORLD_SUB_ORDER = {
  FURNITURE_BACK: 10,
  GROUND_PROP: 20,
  CHARACTER: 30,
  DISH: 35,
  FOREGROUND_EFFECT: 40,
  FURNITURE_FRONT: 50,
} as const

export type WorldSubOrder = (typeof WORLD_SUB_ORDER)[keyof typeof WORLD_SUB_ORDER]

export interface SceneDepthItem {
  id: string
  layerBand: number
  depth: number
  subOrder: number
}

export function compareSceneDepthItems(a: SceneDepthItem, b: SceneDepthItem): number {
  if (a.layerBand !== b.layerBand)
    return a.layerBand - b.layerBand
  const depthDiff = a.depth - b.depth
  if (Math.abs(depthDiff) > 1e-6)
    return depthDiff
  if (a.subOrder !== b.subOrder)
    return a.subOrder - b.subOrder
  if (a.id === b.id)
    return 0
  return a.id < b.id ? -1 : 1
}

export function sortSceneRenderItems<T extends SceneDepthItem>(items: readonly T[]): T[] {
  return [...items].sort(compareSceneDepthItems)
}
