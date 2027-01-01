export const SIGN_BASE_ID = 18110001
export const SIGN_TEXT_Y_RATIO = 0.48
export const SIGN_IMG_W = 230
export const SIGN_IMG_H = 191
export const SIGN_SAFE_CENTER_U = 115 / SIGN_IMG_W
export const SIGN_SAFE_CENTER_V = 103.5 / SIGN_IMG_H
export const SIGN_SAFE_SPAN_U = 166 / SIGN_IMG_W
export const SIGN_BASE_FONT_IMG_PX = 25
export const SIGN_BEIGE_TEXT_COLOR = '#5b3a1e'
export const SIGN_BLUE_TEXT_COLOR = '#17465c'

export interface SignNameRect {
  left: number
  top: number
  width: number
  height: number
}

export interface SignBoardPart extends SignNameRect {
  flipX?: boolean
  src?: string
  image?: string
}

export interface SignNameLayout {
  x: number
  y: number
  fontSize: number
  text: string
  maxWidth: number
  color: string
  strokeColor: string
  fontFamily: string
}

export interface SlantedSignTextLayout {
  cx: number
  cy: number
  skewY: number
  fontSize: number
  text: string
  maxWidth: number
  color: string
  fontFamily: string
}

const DEFAULT_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif'

export function isSignFurniture(item: any): boolean {
  const base = Number(item?.baseId || item?.baseCfgId || item?.furnitureBaseId || 0)
  const cfgId = Number(item?.furnitureCfgId || item?.itemId || 0)
  const typeCode = Number(item?.furnitureTypeCode || item?.typeCode || 0)
  const type = String(item?.furnitureType || '')
  return base === SIGN_BASE_ID
    || cfgId === SIGN_BASE_ID
    || typeCode === 11
    || type === '招牌'
    || type === '门牌'
}

export function estimateCharWidthUnits(ch: string): number {
  const code = ch.codePointAt(0) || 0
  if (code <= 0x7F)
    return 0.56
  return 1
}

export function estimateTextWidthPx(text: string, fontSize: number): number {
  let units = 0
  for (const ch of text) {
    units += estimateCharWidthUnits(ch)
  }
  return units * fontSize
}

export function selectSignBoardRect<T extends SignBoardPart>(parts: T[]): T | null {
  if (!Array.isArray(parts) || parts.length === 0)
    return null
  const validParts = parts.filter(p => p && p.width > 0 && p.height > 0)
  if (!validParts.length)
    return null
  const signPart = validParts.find((part) => {
    const asset = String(part.src || part.image || '')
    return asset.includes('sign_0010')
  })
  if (signPart)
    return signPart
  let best: T = validParts[0]!
  let bestArea = best.width * best.height
  for (let i = 1; i < validParts.length; i++) {
    const part = validParts[i]!
    const area = part.width * part.height
    if (area > bestArea) {
      bestArea = area
      best = part
    }
  }
  return best
}

function fitTextToMaxWidth(
  cleaned: string,
  maxWidth: number,
  maxFont: number,
  minFont: number,
): { text: string, fontSize: number } {
  let totalUnits = 0
  for (const ch of cleaned) {
    totalUnits += estimateCharWidthUnits(ch)
  }
  const idealFont = totalUnits > 0 ? maxWidth / totalUnits : maxFont
  const fontSize = Math.max(minFont, Math.min(maxFont, Math.floor(idealFont * 10) / 10))

  let text = cleaned
  if (estimateTextWidthPx(text, fontSize) > maxWidth) {
    const ellipsisUnits = 0.85
    const chars = Array.from(cleaned)
    let acc = 0
    let kept = ''
    for (const ch of chars) {
      const next = acc + estimateCharWidthUnits(ch)
      if ((next + ellipsisUnits) * fontSize > maxWidth)
        break
      acc = next
      kept += ch
    }
    text = kept ? `${kept}…` : `${chars[0] || ''}…`
  }

  return { text, fontSize }
}

/**
 * 等距平行四边形招牌仿射排版：文字竖直且基线沿招牌斜边倾斜，严格落在云朵下方、牌面边框之内。
 */
export function computeSlantedSignTextLayout(
  part: SignBoardPart,
  rawName: string,
  fontFamily = DEFAULT_FONT_FAMILY,
): SlantedSignTextLayout | null {
  const cleaned = String(rawName || '').trim()
  if (!cleaned || !part || part.width <= 0 || part.height <= 0)
    return null

  const scale = part.width / SIGN_IMG_W
  const maxWidth = SIGN_SAFE_SPAN_U * part.width
  const baseFont = Math.max(7, SIGN_BASE_FONT_IMG_PX * scale)
  const minFont = Math.max(7, Math.min(baseFont, 15 * scale))
  const { text, fontSize } = fitTextToMaxWidth(cleaned, maxWidth, baseFont, minFont)

  const assetKey = String(part.src || part.image || '')
  const color = assetKey.includes('181100010002')
    ? SIGN_BLUE_TEXT_COLOR
    : SIGN_BEIGE_TEXT_COLOR

  return {
    cx: part.left + part.width * SIGN_SAFE_CENTER_U,
    cy: part.top + part.height * SIGN_SAFE_CENTER_V,
    skewY: part.flipX ? 0.5 : -0.5,
    fontSize,
    text,
    maxWidth,
    color,
    fontFamily,
  }
}

/**
 * 水平牌匾排版（用于无招牌家具时店门门楣上方的水平木匾回退）。
 */
export function computeSignNameLayout(
  rect: SignNameRect,
  rawName: string,
  fontFamily = DEFAULT_FONT_FAMILY,
): SignNameLayout | null {
  const cleaned = String(rawName || '').trim()
  if (!cleaned || !rect || rect.width <= 0 || rect.height <= 0)
    return null

  const maxWidth = Math.max(12, rect.width * 0.86)
  const minFont = 9
  const maxFont = Math.max(minFont, Math.min(20, rect.width * 0.24, rect.height * 0.44))
  const { text, fontSize } = fitTextToMaxWidth(cleaned, maxWidth, maxFont, minFont)

  return {
    x: rect.left + rect.width * 0.5,
    y: rect.top + rect.height * SIGN_TEXT_Y_RATIO,
    fontSize,
    text,
    maxWidth,
    color: SIGN_BEIGE_TEXT_COLOR,
    strokeColor: 'rgba(255, 248, 232, 0.82)',
    fontFamily,
  }
}
