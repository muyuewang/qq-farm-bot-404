const YISHU_SELL_AFTER_TIME_PATTERN = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/

/**
 * 归一化以薯换福自动出售时间。
 * 空串或无效值表示不限时间；合法时间会钳制到 00:00–23:59 并补齐两位数。
 */
function normalizeYishuSellAfterTime(input: unknown): string {
    const raw = String(input ?? '').trim()
    const match = YISHU_SELL_AFTER_TIME_PATTERN.exec(raw)
    if (!match) return ''

    const hour = Math.max(0, Math.min(23, Number(match[1])))
    const minute = Math.max(0, Math.min(59, Number(match[2])))
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

module.exports = { normalizeYishuSellAfterTime }
