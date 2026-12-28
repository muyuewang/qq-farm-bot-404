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
    /**
     * 这笔动作能产生的余额变化方向：`out` 只可能扣款、`in` 只可能入账；不填表示两者都可能。
     * 用于避免「刚完成的显式归因」抢走其它在途请求的余额变化（例如偷取扣款只会是负数，
     * 不能用它解释随后出售带来的正数收入）。
     */
    direction?: 'in' | 'out';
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
    direction?: 'in' | 'out';
} {
    const source = getLedgerSource();
    const prefix = source || String(input.defaultSource || '').trim();
    const mode = source ? 'auto' : 'manual';
    const goods = input.goodsId == null ? '' : String(input.goodsId).trim();
    const key = `${input.domain}.${mode}.${input.action}${goods ? `:${goods}` : ''}`;
    const hint: { key: string; label: string; summary: string; method: string; direction?: 'in' | 'out' } = {
        key,
        label: `${prefix} ${input.detail}`,
        summary: `${prefix} ${input.summaryAction}`,
        method: input.method || 'ActivityService.Operate',
    };
    if (input.direction === 'in' || input.direction === 'out') hint.direction = input.direction;
    return hint;
}

module.exports = { buildLedgerAttribution };
