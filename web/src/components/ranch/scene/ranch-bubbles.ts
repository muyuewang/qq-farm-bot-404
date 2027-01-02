import type { RanchSceneAnimal, RanchSceneFacility } from '../../../utils/ranch'
import type { RanchBubbleSpec, RanchSceneMode } from './types'

export function formatShortCountdown(remainingSec: number): string {
  const sec = Math.max(0, Math.ceil(remainingSec))
  if (sec < 60)
    return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60)
    return rem > 0 ? `${min}m${rem}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h${remMin}m` : `${hr}h`
}

/**
 * 解析设施汇总气泡：
 * - 牧草机：耗尽(status=1) > 偏低(status=2)
 * - 研究所：canActivate → complete
 * - 窝/棚：GrassExhausted > GrassLow > CanHarvest > CanSteal > CanProduce > CanClean
 */
export function resolveFacilityBubble(
  facility: RanchSceneFacility,
  mode: RanchSceneMode,
  _nowMs: number,
): RanchBubbleSpec | null {
  if (facility.feed) {
    if (facility.feed.status === 1)
      return { icon: 'grass_exhausted' }
    if (facility.feed.status === 2)
      return { icon: 'grass_low' }
  }

  if (facility.kind === 'lab') {
    if (facility.canActivate)
      return { icon: 'complete' }
    return null
  }

  if (facility.kind === 'coop' || facility.kind === 'shed') {
    if (mode === 'self') {
      const canHarvest = facility.animals.some(a => a.canHarvest || a.actions.some(act => act.action === 'harvest' && act.enabled))
        || facility.shelves.some(s => s.canCollect)
      if (canHarvest)
        return { icon: 'harvest' }
    }

    if (mode === 'friend') {
      const canSteal = facility.shelves.some(s => s.canSteal)
      if (canSteal)
        return { icon: 'steal', command: { kind: 'friend-steal' } }
    }

    const canProduce = facility.animals.some(a => a.canProduce || a.actions.some(act => act.action === 'produce' && act.enabled))
    if (canProduce) {
      return mode === 'friend'
        ? { icon: 'deliver', command: { kind: 'friend-produce' } }
        : { icon: 'deliver' }
    }

    if (facility.hazards.length > 0) {
      return mode === 'friend'
        ? { icon: 'clear', command: { kind: 'friend-clean' } }
        : { icon: 'clear' }
    }
  }

  return null
}

/**
 * 解析单只动物气泡（仅在所属栏舍被聚焦时显示）：
 * 优先级：CanHarvest > Delivering > Hungry > CanDeliver > null
 */
export function resolveAnimalBubble(
  animal: RanchSceneAnimal,
  options: { focused: boolean, nowMs: number, grassPoolExhausted?: boolean },
): RanchBubbleSpec | null {
  if (!options.focused)
    return null

  const canHarvest = animal.canHarvest || animal.actions.some(act => act.action === 'harvest' && act.enabled)
  if (canHarvest)
    return { icon: 'harvest' }

  if (animal.deliveringUntilMs && animal.deliveringUntilMs > options.nowMs) {
    const remainingSec = Math.max(1, Math.ceil((animal.deliveringUntilMs - options.nowMs) / 1000))
    return {
      icon: 'delivering',
      hideBg: true,
      labelText: formatShortCountdown(remainingSec),
    }
  }

  if (animal.grassBlocked) {
    return { icon: 'hungry' }
  }

  const canProduce = animal.canProduce || animal.actions.some(act => act.action === 'produce' && act.enabled)
  if (canProduce)
    return { icon: 'deliver' }

  return null
}
