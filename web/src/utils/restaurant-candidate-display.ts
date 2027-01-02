export type CandidateCountdownStateKey = 'hireable' | 'working' | 'resting' | 'unknown'
export type CandidateCountdownTone = 'green' | 'amber' | 'blue' | 'orange' | 'muted'

export interface CandidateCountdownInput {
  state?: number | null
  stateName?: string | null
  availableUntil?: number | null
  availableUntilMs?: number | null
}

export interface CandidateCountdownInfo {
  stateKey: CandidateCountdownStateKey
  label: string
  remainSec: number
  remainText: string
  countdownLabel: string
  hint: string
  tone: CandidateCountdownTone
  urgent: boolean
  expired: boolean
}

export interface EmployeeRemainingInput {
  expireAt?: number | null
  expireAtMs?: number | null
  expired?: boolean | null
  isPlaceholder?: boolean | null
}

export interface EmployeeRemainingInfo {
  text: string
  remainSec: number
  urgent: boolean
  expired: boolean
  isPlaceholder: boolean
}

export interface FriendStaffStatusInput {
  state?: number | null
  availableUntil?: number | null
  availableUntilMs?: number | null
}

export interface FriendStaffStatusPill {
  text: string
  tone: 'green' | 'blue' | 'amber' | 'orange' | 'muted'
  urgent: boolean
  expired: boolean
}

/**
 * 统一员工/候选人/好友打工倒计时格式化（输入毫秒，向上取整到秒）：
 * - >= 1 天：`X天Y小时`
 * - >= 1 小时：`X小时YY分`
 * - < 1 小时：`MM:SS`
 * - <= 0 或无效值：返回空字符串（由调用方渲染对应过期兜底文案）
 */
export function formatStaffCountdown(remainMs: number): string {
  if (!Number.isFinite(remainMs) || remainMs <= 0)
    return ''
  const totalSec = Math.ceil(remainMs / 1000)
  if (totalSec <= 0)
    return ''
  if (totalSec >= 86400) {
    const days = Math.floor(totalSec / 86400)
    const hours = Math.floor((totalSec % 86400) / 3600)
    return `${days}天${hours}小时`
  }
  if (totalSec >= 3600) {
    const hours = Math.floor(totalSec / 3600)
    const minutes = Math.floor((totalSec % 3600) / 60)
    return `${hours}小时${String(minutes).padStart(2, '0')}分`
  }
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * 兼容旧调用的秒级候选人倒计时格式化：
 * - >= 1 小时：`X小时Y分`
 * - < 1 小时：`MM:SS`
 * - <= 0 或无效值：返回空字符串
 */
export function formatCandidateRemain(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0)
    return ''
  const total = Math.floor(sec)
  if (total <= 0)
    return ''
  if (total >= 3600) {
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    return `${h}小时${m}分`
  }
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * 计算人才市场候选人的实时状态与倒计时展示信息。
 * state: 1=可雇佣，2=打工中，3=休息中。
 */
export function candidateCountdown(
  candidate: CandidateCountdownInput | null | undefined,
  nowMs: number,
): CandidateCountdownInfo {
  const state = Number(candidate?.state || 0)
  const rawMs = Number(candidate?.availableUntilMs || 0)
  const rawSec = Number(candidate?.availableUntil || 0)
  const endMs = rawMs > 0 ? rawMs : (rawSec > 0 ? rawSec * 1000 : 0)
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now()
  const remainMs = endMs > 0 ? Math.max(0, endMs - safeNow) : 0
  const remainSec = remainMs > 0 ? Math.ceil(remainMs / 1000) : 0
  const remainText = formatStaffCountdown(remainMs)
  const expired = endMs > 0 && remainMs <= 0

  if (state === 1) {
    const urgent = remainSec > 0 && remainSec < 3600
    return {
      stateKey: 'hireable',
      label: '可雇佣',
      remainSec,
      remainText,
      countdownLabel: remainText
        ? `候选剩余 ${remainText}`
        : (expired ? '候选窗口已过·等待刷新' : ''),
      hint: urgent ? '候选即将结束' : '',
      tone: urgent || expired ? 'amber' : 'green',
      urgent,
      expired,
    }
  }

  if (state === 2) {
    const urgent = remainSec > 0 && remainSec <= 600
    return {
      stateKey: 'working',
      label: '打工中',
      remainSec,
      remainText,
      countdownLabel: remainText
        ? `下班倒计时 ${remainText}`
        : (expired ? '打工已结束·等待状态刷新' : ''),
      hint: urgent ? '即将下班' : '',
      tone: urgent || expired ? 'amber' : 'blue',
      urgent,
      expired,
    }
  }

  if (state === 3) {
    const urgent = remainSec > 0 && remainSec <= 600
    let hint = ''
    if (remainSec > 3600)
      hint = '累坏了，还在休息中'
    else if (urgent)
      hint = '快休息好了'
    return {
      stateKey: 'resting',
      label: '休息中',
      remainSec,
      remainText,
      countdownLabel: remainText
        ? `恢复倒计时 ${remainText}`
        : (expired ? '休息已结束·即将可雇佣' : ''),
      hint,
      tone: urgent || expired ? 'amber' : 'orange',
      urgent,
      expired,
    }
  }

  return {
    stateKey: 'unknown',
    label: String(candidate?.stateName || '暂不可雇佣'),
    remainSec,
    remainText,
    countdownLabel: '',
    hint: '',
    tone: 'muted',
    urgent: false,
    expired: false,
  }
}

/**
 * 计算在岗员工剩余雇佣时间与临期/占位展示文案。
 */
export function formatEmployeeRemaining(
  employee: EmployeeRemainingInput | null | undefined,
  nowMs: number,
): EmployeeRemainingInfo {
  const isPlaceholder = employee?.isPlaceholder === true
  const rawMs = Number(employee?.expireAtMs || 0)
  const rawSec = Number(employee?.expireAt || 0)
  const endMs = rawMs > 0 ? rawMs : (rawSec > 0 ? rawSec * 1000 : 0)
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now()
  if (endMs <= 0) {
    return {
      text: isPlaceholder ? '占位·等待替换' : '长期雇佣',
      remainSec: 0,
      urgent: false,
      expired: employee?.expired === true,
      isPlaceholder,
    }
  }
  const remainMs = endMs - safeNow
  if (remainMs <= 0 || employee?.expired === true) {
    return {
      text: isPlaceholder ? '占位已到期·等待结算刷新' : '已到期·等待结算刷新',
      remainSec: 0,
      urgent: true,
      expired: true,
      isPlaceholder,
    }
  }
  const remainSec = Math.ceil(remainMs / 1000)
  const fmt = formatStaffCountdown(remainMs)
  const urgent = remainSec <= 600
  return {
    text: isPlaceholder ? `占位剩余 ${fmt}` : `在岗剩余 ${fmt}`,
    remainSec,
    urgent,
    expired: false,
    isPlaceholder,
  }
}

/**
 * 计算好友列表中的兼职/休息状态胶囊与倒计时文案。
 */
export function formatFriendStaffStatusPill(
  info: FriendStaffStatusInput | null | undefined,
  nowMs: number,
): FriendStaffStatusPill | null {
  if (!info)
    return null
  const state = Number(info.state || 0)
  const rawMs = Number(info.availableUntilMs || 0)
  const rawSec = Number(info.availableUntil || 0)
  const endMs = rawMs > 0 ? rawMs : (rawSec > 0 ? rawSec * 1000 : 0)
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now()
  const remainMs = endMs > 0 ? Math.max(0, endMs - safeNow) : 0
  const remainSec = remainMs > 0 ? Math.ceil(remainMs / 1000) : 0
  const fmt = formatStaffCountdown(remainMs)
  const expired = endMs > 0 && remainMs <= 0
  const urgent = remainSec > 0 && remainSec <= 600

  if (state === 1) {
    return { text: '可雇佣', tone: 'green', urgent: false, expired: false }
  }
  if (state === 2) {
    return {
      text: fmt ? `打工中 · ${fmt}` : (expired ? '打工已结束·待刷新' : '打工中'),
      tone: urgent || expired ? 'amber' : 'blue',
      urgent,
      expired,
    }
  }
  if (state === 3) {
    return {
      text: fmt ? `休息中 · ${fmt}` : (expired ? '休息已结束·待刷新' : '休息中'),
      tone: urgent || expired ? 'amber' : 'orange',
      urgent,
      expired,
    }
  }
  return null
}
