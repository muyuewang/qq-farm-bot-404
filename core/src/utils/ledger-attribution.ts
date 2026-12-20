export {};

const { getLedgerSource } = require('./request-context');

export interface LedgerAttributionInput {
    /** 分组域，例如 qingmei / petdiary / qixi */
    domain: string;
    /** 手工操作的来源前缀；自动化入口会通过 runWithLedgerSource 覆盖 */
    defaultSource: string;
    action: string;
    /** 明细文案（不含来源前缀），例如「已购买『紫薇种子』×3（金币 120000）」 */
    detail: string;
    /** 汇总文案（动作+商品，不带单笔数量/价格） */
    summaryAction: string;
    method?: string;
    goodsId?: unknown;
}

/**
 * 业务动作显式归因：来源前缀取自 `runWithLedgerSource`（后台任务），
 * 没有来源上下文时按手工入口用 defaultSource；key 按「域.来源模式.动作[:商品]」，
 * 汇总按动作 + 商品分行。
 */
function buildLedgerAttribution(input: LedgerAttributionInput): {
    key: string;
    label: string;
    summary: string;
    method: string;
} {
    const source = getLedgerSource();
    const prefix = source || String(input.defaultSource || '').trim();
    const mode = source ? 'auto' : 'manual';
    const goods = input.goodsId == null ? '' : String(input.goodsId).trim();
    const key = `${input.domain}.${mode}.${input.action}${goods ? `:${goods}` : ''}`;
    return {
        key,
        label: `${prefix} ${input.detail}`,
        summary: `${prefix} ${input.summaryAction}`,
        method: input.method || 'ActivityService.Operate',
    };
}

module.exports = { buildLedgerAttribution };
