import type { RanchAction, RanchAnimalAction, RanchSceneAnimal, RanchShineWalker } from '../../../utils/ranch.ts'
import type { RanchSceneCommand, RanchSceneFriendSummary } from './types.ts'
import { isRanchDirectAction } from '../../../utils/ranch.ts'

export function buildSelfAnimalCommand(
  animal: RanchSceneAnimal,
  entry: RanchAnimalAction,
): RanchSceneCommand | null {
  if (!entry.enabled)
    return null
  return {
    kind: 'self-animal',
    ranchId: animal.ranchId,
    animalId: animal.id,
    action: entry.action,
    input: { ...entry.input },
    label: entry.label,
    danger: entry.danger,
  }
}

export function buildClaimDecorCommand(walker: RanchShineWalker): RanchSceneCommand | null {
  if (!walker || walker.slot < 1 || walker.pendingGifts <= 0)
    return null
  return {
    kind: 'claim-decor',
    slot: walker.slot,
    name: walker.name,
  }
}

export function canStrokeFriendAnimal(
  animal: RanchSceneAnimal,
  summary?: RanchSceneFriendSummary | null,
): { allowed: boolean, reason: string } {
  if (animal.stroked)
    return { allowed: false, reason: '今日已抚摸' }
  if (!animal.canStroke)
    return { allowed: false, reason: '当前不可抚摸' }
  if (summary && summary.strokeRemaining === 0)
    return { allowed: false, reason: '今日抚摸次数已用完' }
  return { allowed: true, reason: '' }
}

export function buildFriendStrokeCommand(
  ranchId: string,
  animal: RanchSceneAnimal,
  summary?: RanchSceneFriendSummary | null,
): RanchSceneCommand | null {
  const check = canStrokeFriendAnimal(animal, summary)
  if (!check.allowed || !ranchId)
    return null
  return {
    kind: 'friend-stroke',
    ranchId,
    animalId: animal.id,
    animalName: animal.name,
  }
}

export function canPutFriendMosquito(
  ranchId: string,
  summary?: RanchSceneFriendSummary | null,
): { allowed: boolean, reason: string } {
  if (summary && summary.mosquitoRemaining === 0)
    return { allowed: false, reason: '今日放蚊次数已用完' }
  const room = summary?.mosquitoRoomByRanch?.[ranchId]
  if (room !== undefined && room <= 0)
    return { allowed: false, reason: '该栏舍蚊子已满' }
  return { allowed: true, reason: '' }
}

export function buildFriendMosquitoCommand(
  ranchId: string,
  ranchName: string,
  summary?: RanchSceneFriendSummary | null,
): RanchSceneCommand | null {
  const check = canPutFriendMosquito(ranchId, summary)
  if (!check.allowed || !ranchId)
    return null
  return {
    kind: 'friend-mosquito',
    ranchId,
    ranchName,
  }
}

export function buildFriendStealCommand(summary?: RanchSceneFriendSummary | null): RanchSceneCommand | null {
  if (!summary?.canSteal)
    return null
  return { kind: 'friend-steal' }
}

export function buildFriendCleanCommand(summary?: RanchSceneFriendSummary | null): RanchSceneCommand | null {
  if (!summary || summary.cleanableHazards <= 0)
    return null
  return { kind: 'friend-clean' }
}

export function buildFriendProduceCommand(summary?: RanchSceneFriendSummary | null): RanchSceneCommand | null {
  if (summary && summary.canMidwife === false)
    return null
  return { kind: 'friend-produce' }
}

/**
 * 将场景命令映射为后端标准动作与入参，用于单测直接用 `buildRanchBody` / `buildRanchDirectBody` 核验。
 * 非 direct 白名单动作严格走 quote → execute（`direct: false`），绝不伪造直投。
 */
export function commandToRanchActionPayload(
  command: RanchSceneCommand,
  hostGid?: string,
): { action: RanchAction, input: Record<string, any>, direct: boolean } {
  switch (command.kind) {
    case 'self-animal':
      return {
        action: command.action,
        input: { ...command.input },
        direct: isRanchDirectAction(command.action),
      }
    case 'claim-decor':
      return {
        action: 'claimDecorReward',
        input: { slot: command.slot },
        direct: false,
      }
    case 'friend-stroke':
      return {
        action: 'stroke',
        input: { hostGid: hostGid || '', ranchId: command.ranchId, animalId: command.animalId },
        direct: false,
      }
    case 'friend-steal':
      return {
        action: 'steal',
        input: { hostGid: hostGid || '' },
        direct: false,
      }
    case 'friend-clean':
      return {
        action: 'cleanFriend',
        input: { hostGid: hostGid || '' },
        direct: false,
      }
    case 'friend-produce':
      return {
        action: 'produceFriend',
        input: { hostGid: hostGid || '' },
        direct: true,
      }
    case 'friend-mosquito':
      return {
        action: 'putMosquito',
        input: { hostGid: hostGid || '', ranchId: command.ranchId },
        direct: false,
      }
  }
}
