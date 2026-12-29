export interface TravelWhitelistAudit {
  /** 规范化后的全部条目（合法 uid、去重） */
  all: string[]
  /** 当前好友且不是自己：真正会生效的条目 */
  valid: string[]
  /** 自己的 gid（永远无效） */
  self: string[]
  /** 已不在当前好友列表里的 uid（不会命中任何邀请/接受） */
  nonFriends: string[]
  /** self.length + nonFriends.length */
  invalidCount: number
}

export function normalizeTravelWhitelist(value: unknown): string[]
export function auditTravelWhitelist(
  value: unknown,
  friendUids: Iterable<string | number>,
  selfGid?: string | number,
  friendsLoaded?: boolean,
): TravelWhitelistAudit
export function cleanedTravelWhitelist(
  value: unknown,
  friendUids: Iterable<string | number>,
  selfGid?: string | number,
): string[]
