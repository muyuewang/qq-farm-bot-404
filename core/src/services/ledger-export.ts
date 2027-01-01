export {};

/**
 * 流水 CSV 导出：把 readLedger / queryLedger 的结果转成带 UTF-8 BOM 的 CSV 文本。
 * 纯函数、不依赖 Express，便于单测；时区用服务端配置时区格式化（与账本切天一致）。
 */

const { formatDateKeyInTimeZone } = require('../utils/utils');
const { CONFIG } = require('../config/config');

function csvCell(value: unknown): string {
    const text = value === null || value === undefined ? '' : String(value);
    // 前导 = + @ 会被表格软件当公式执行，加单引号转义；含逗号/引号/换行时整体加引号
    const safe = /^[=+@]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function pad2(value: number): string {
    return String(value).padStart(2, '0');
}

/** 以指定 IANA 时区输出 `YYYY-MM-DD HH:mm:ss`。 */
function formatDateTime(ts: number, timeZone: string): string {
    const tz = String(timeZone || 'Asia/Shanghai');
    try {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        }).formatToParts(new Date(Number(ts) || 0));
        const map: Record<string, string> = {};
        for (const part of parts) if (part.type !== 'literal') map[part.type] = part.value;
        return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
    } catch {
        // 时区非法时退回到 dateKeyOf 的日期 + 本地时间，至少不丢行
        try { return `${formatDateKeyInTimeZone(Number(ts) || 0, CONFIG.timeZone)}`; } catch { return ''; }
    }
}

const CURRENCY_NAMES: Record<string, string> = {
    gold: '金币', coupon: '点券', diamond: '钻石', goldBean: '金豆',
    restaurantCoin: '美食金币', restaurantCoupon: '厨神券', restaurantClock: '时钟',
};

export interface CsvOptions {
    timeZone?: string;
    type?: string;
}

/** 货币流水 CSV。列：时间、币种、变动、变动前、变动后、原因、汇总组、方法、候选、归因分组（经营/未归因）。 */
function currencyLedgerCsv(data: any, options: CsvOptions = {}): string {
    const timeZone = options.timeZone || data?.timeZone || CONFIG.timeZone || 'Asia/Shanghai';
    const header = ['时间', '币种', '变动', '变动前余额', '变动后余额', '原因', '汇总组', '请求方法', '同时进行', '归因分组'];
    const lines = [header.join(',')];
    for (const entry of data?.entries || []) {
        const unattributed = entry.reasonKey === 'login_sync' || entry.reasonKey === 'server_push' || entry.reasonKey === 'balance_refresh';
        lines.push([
            formatDateTime(entry.ts, timeZone),
            CURRENCY_NAMES[entry.currency] || entry.currency,
            entry.delta,
            entry.balanceBefore,
            entry.balanceAfter,
            entry.reason,
            entry.summaryLabel || '',
            entry.method || '',
            (entry.candidates || []).join(' | '),
            unattributed ? '未归因' : '经营',
        ].map(csvCell).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** 农作物流水 / 牧场流水 CSV。列：时间、动作、明细、经验、收入、支出、原始标签。 */
function operationLedgerCsv(data: any, options: CsvOptions = {}): string {
    const timeZone = options.timeZone || CONFIG.timeZone || 'Asia/Shanghai';
    const summary = data?.summary || {};
    const expLabel = summary.expLabel || '经验';
    const currencyName = summary.currency?.name || (options.type === 'restaurant' ? '美食金币' : options.type === 'ranch' ? '金券' : '金币');
    const header = ['时间', '动作', '明细', expLabel, `${currencyName}收入`, `${currencyName}支出`, '标签'];
    const lines = [header.join(',')];
    for (const entry of data?.entries || []) {
        const metrics = entry.metrics || {};
        let detail = '';
        if (entry.op === 'sell') {
            detail = (entry.items || []).map((item: any) => `${item.name}×${item.count}${item.unitPrice ? `@${item.unitPrice}` : ''}`).join(' | ');
        } else if (entry.op === 'harvest') {
            const info = entry.harvestInfo || [];
            detail = info.length ? `${entry.harvestCount ?? info.length} 块：${[...new Set(info.map((h: any) => h.name))].join('、')}` : '';
        } else if (entry.op === 'buy_seed') {
            detail = `${entry.seedName || ''}×${entry.count ?? 0}${entry.unitPrice ? `@${entry.unitPrice}` : ''}（共 ${entry.totalCost ?? 0}）`;
        } else if (entry.op === 'plant') {
            detail = `${entry.seedName || ''} 种下 ${entry.landCount ?? 0} 块`;
        } else if (entry.op === 'fertilize') {
            const lands = entry.landCount ?? 0;
            const times = entry.times ?? lands;
            detail = times === lands ? `${entry.fertilizerName || ''} 施 ${lands} 块` : `${entry.fertilizerName || ''} 施 ${times} 次 · ${lands} 块`;
        } else {
            const costs = (entry.costs || []).map((item: any) => `${item.name}×${item.count}`).join('、');
            const rewards = (entry.rewards || []).map((item: any) => `${item.name}×${item.count}`).join('、');
            const itemsDetail = [costs ? `消耗 ${costs}` : '', rewards ? `获得 ${rewards}` : ''].filter(Boolean).join('；');
            detail = options.type === 'restaurant' && entry.notice ? entry.notice : itemsDetail;
        }
        lines.push([
            formatDateTime(entry.ts, timeZone),
            entry.actionLabel || entry.action || entry.op || '',
            detail,
            metrics.exp || 0,
            metrics.income || 0,
            metrics.expense || 0,
            entry.label || '',
        ].map(csvCell).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
}

module.exports = { currencyLedgerCsv, operationLedgerCsv, formatDateTime, csvCell };
