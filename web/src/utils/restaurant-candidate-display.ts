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
}

/**
 * 候选人倒计时格式化：
 * - >= 1 小时：`X小时Y分`
 * - < 1 小时：`MM:SS`（便于每秒跳动）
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
  const remainSec = endMs > 0 ? Math.max(0, Math.floor((endMs - safeNow) / 1000)) : 0
  const remainText = formatCandidateRemain(remainSec)

  if (state === 1) {
    const urgent = remainSec > 0 && remainSec < 3600
    return {
      stateKey: 'hireable',
      label: '可雇佣',
      remainSec,
      remainText,
      countdownLabel: remainText ? `候选剩余 ${remainText}` : '',
      hint: urgent ? '候选即将结束' : '',
      tone: urgent ? 'amber' : 'green',
      urgent,
    }
  }

  if (state === 2) {
    return {
      stateKey: 'working',
      label: '打工中',
      remainSec,
      remainText,
      countdownLabel: remainText ? `下班倒计时 ${remainText}` : '',
      hint: '',
      tone: 'blue',
      urgent: false,
    }
  }

  if (state === 3) {
    let hint = ''
    if (remainSec > 3600)
      hint = '累坏了，还在休息中'
    else if (remainSec > 0 && remainSec < 600)
      hint = '快休息好了'
    return {
      stateKey: 'resting',
      label: '休息中',
      remainSec,
      remainText,
      countdownLabel: remainText ? `恢复倒计时 ${remainText}` : '',
      hint,
      tone: 'orange',
      urgent: false,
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
  }
}
