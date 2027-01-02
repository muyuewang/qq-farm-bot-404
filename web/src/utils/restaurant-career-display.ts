export interface DecorBuffInput {
  type?: number | null
  effectValue?: number | null
}

export type DecorBuffTone = 'gold' | 'teal' | 'muted'
export type DecorBuffKind = 'coin' | 'exp' | 'other'

export interface DecorBuffDisplay {
  kind: DecorBuffKind
  title: string
  valueText: string
  label: string
  tone: DecorBuffTone
}

function formatNumber(n: unknown): string {
  const num = Number(n)
  if (!Number.isFinite(num))
    return '0'
  return Math.trunc(num).toLocaleString('en-US')
}

/**
 * 将装潢加成项解析为展示信息（标题、原始数值文本、色系与类型）。
 * - type === 1 → 金币加成
 * - type === 2 → 经验加成
 * - 其它类型 → 类型 ${type}
 */
export function decorBuffDisplay(buff: DecorBuffInput | null | undefined): DecorBuffDisplay {
  const type = Number(buff?.type ?? 0)
  const rawVal = Number(buff?.effectValue ?? 0)
  const safeVal = Number.isFinite(rawVal) ? rawVal : 0
  const valueText = safeVal >= 0 ? `+${formatNumber(safeVal)}` : formatNumber(safeVal)

  if (type === 1) {
    return {
      kind: 'coin',
      title: '金币加成',
      valueText,
      label: `金币加成 ${valueText}`,
      tone: 'gold',
    }
  }
  if (type === 2) {
    return {
      kind: 'exp',
      title: '经验加成',
      valueText,
      label: `经验加成 ${valueText}`,
      tone: 'teal',
    }
  }
  const title = `类型 ${Number.isFinite(type) ? type : 0}`
  return {
    kind: 'other',
    title,
    valueText,
    label: `${title} ${valueText}`,
    tone: 'muted',
  }
}

/**
 * 返回装潢加成的可读标签（如 `金币加成 +600`、`经验加成 +120`）。
 */
export function decorBuffLabel(buff: DecorBuffInput | null | undefined): string {
  return decorBuffDisplay(buff).label
}

/**
 * 计算今日偷师收益进度百分比，夹紧到 [0, 100]；cap <= 0 或无效值安全返回 0。
 */
export function tuitionPercent(earned: unknown, cap: unknown): number {
  const capNum = Number(cap)
  if (!Number.isFinite(capNum) || capNum <= 0)
    return 0
  const earnedNum = Number(earned)
  if (!Number.isFinite(earnedNum) || earnedNum <= 0)
    return 0
  return Math.min(100, Math.max(0, Math.round((earnedNum / capNum) * 100)))
}
