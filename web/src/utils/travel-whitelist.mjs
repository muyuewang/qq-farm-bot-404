/**
 * 同游白名单（宠物旅行）的前端纯逻辑：与后端 travelWhiteList 同一套 uid 规则。
 *
 * 白名单里存的 uid 是历史持久化的，不会随好友列表变化自动清理；
 * 界面上只能勾选「当前好友列表」里的人，所以必须把数组拆成：
 *   - valid：当前好友且不是自己 → 真正会生效的条目
 *   - self：自己的 gid → 不可能邀请/接受自己，永远无效
 *   - nonFriends：已不在好友列表里的 uid → 不会命中任何邀请/接受
 * 计数只报 valid，失效条目单独提示并允许一键清理。
 */

const UID_PATTERN = /^[1-9]\d{4,19}$/

/** 去空白、剔除非 uid、去重（保持原顺序）。空 / 非数组一律返回 []，绝不解释成「全部好友」。 */
export function normalizeTravelWhitelist(value) {
  if (!Array.isArray(value))
    return []
  const out = []
  for (const item of value) {
    const uid = String(item ?? '').trim()
    if (!UID_PATTERN.test(uid) || out.includes(uid))
      continue
    out.push(uid)
  }
  return out
}

/**
 * 审计一份白名单。
 * @param {unknown} value 配置里保存的 uid 数组
 * @param {Iterable<string|number>} friendUids 当前账号好友列表里的 gid（来自 /api/friends）
 * @param {string|number} selfGid 当前账号自己的 gid（可能为空：读不到时不做「剔除自己」判断）
 * @param {boolean} friendsLoaded 是否已经拿到当前账号的好友列表；
 *   false（还没读 / 列表为空）时无法判断谁是好友，只剔自己，不把其余条目误报成「已不是好友」。
 */
export function auditTravelWhitelist(value, friendUids, selfGid = '', friendsLoaded = true) {
  const all = normalizeTravelWhitelist(value)
  const friends = new Set()
  if (friendsLoaded) {
    for (const gid of friendUids || []) {
      const uid = String(gid ?? '').trim()
      if (UID_PATTERN.test(uid))
        friends.add(uid)
    }
  }
  const self = String(selfGid ?? '').trim()
  const selfEntries = []
  const nonFriends = []
  const valid = []
  for (const uid of all) {
    if (self && self !== '0' && uid === self) {
      selfEntries.push(uid)
      continue
    }
    if (friendsLoaded && !friends.has(uid)) {
      nonFriends.push(uid)
      continue
    }
    valid.push(uid)
  }
  return { all, valid, self: selfEntries, nonFriends, invalidCount: selfEntries.length + nonFriends.length }
}

/** 清理后的新数组：只保留当前好友且不是自己的条目。 */
export function cleanedTravelWhitelist(value, friendUids, selfGid = '') {
  return auditTravelWhitelist(value, friendUids, selfGid, true).valid
}
