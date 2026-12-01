import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 口令 / 礼包码兑换接口。
 *
 * 游戏内入口是「设置 → 口令码兑换」，协议只有一发一收（见 services/giftcode.ts）：
 * 面板侧的价值是「一次输入，多个号一起兑」，所以这里的核心逻辑是批量调度，
 * 而不是单号兑换本身。
 *
 * 调度取舍：
 *   - 串行，号与号之间留 400ms 间隔。兑换是写操作，且服务端对同一码有频率/重复判定，
 *     并发打过去容易被判成异常请求，反而全失败。
 *   - 单号失败不影响后面的号，逐号收集结果返回；前端按号展示「成功/失败原因」。
 *   - 不在服务端做「同一码只兑一次」的本地去重——服务端才知道这码是不是本号领过，
 *     本地拦掉只会让用户以为功能坏了。
 */

const { createAuthRequired, getAccId, handleApiError } = require('./middleware');

const MAX_ACCOUNTS_PER_REQUEST = 20;
const ACCOUNT_GAP_MS = 400;

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeAccountIds(input: unknown, fallback: string): string[] {
    const list = Array.isArray(input) ? input : [];
    const ids = list.map(item => String(item ?? '').trim()).filter(Boolean);
    const unique = [...new Set(ids)];
    if (unique.length > 0) return unique;
    return fallback ? [fallback] : [];
}

function mountGiftCodeRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    /**
     * POST /api/giftcode/redeem
     * body: { code: string, accountIds?: string[] }
     * 不传 accountIds 时只兑换当前账号（沿用 x-account-id）。
     */
    app.post('/api/giftcode/redeem', authRequired, async (req: Request, res: Response) => {
        try {
            const code = String(req.body?.code ?? '').trim();
            if (!code) return res.status(400).json({ ok: false, error: '请输入口令码' });

            const accountIds = normalizeAccountIds(req.body?.accountIds, getAccId(ctx, req));
            if (accountIds.length === 0) return res.status(400).json({ ok: false, error: '请选择要兑换的账号' });
            if (accountIds.length > MAX_ACCOUNTS_PER_REQUEST) {
                return res.status(400).json({ ok: false, error: `一次最多兑换 ${MAX_ACCOUNTS_PER_REQUEST} 个账号` });
            }

            const results: any[] = [];
            for (let i = 0; i < accountIds.length; i += 1) {
                const accountId = accountIds[i];
                try {
                    const data = await ctx.provider.redeemGiftCode(accountId, code);
                    results.push({
                        accountId,
                        ok: true,
                        // 成功时 code 是「发出去的口令」；失败时 code 是错误标识，两者同名不同义，
                        // 面板只按 ok 分支取值，这里保持原字段以兼容旧前端。
                        code: data.code,
                        items: data.items || [],
                        message: data.message || '兑换成功',
                        bodyBytes: data.bodyBytes || 0,
                    });
                } catch (error: any) {
                    const message = String(error?.message || '兑换失败');
                    results.push({
                        accountId,
                        ok: false,
                        code: String(error?.code || ''),
                        serverCode: Number(error?.serverCode) || 0,
                        // 超时/中断：兑换可能已经生效，面板要提示去背包确认而不是诱导重试。
                        outcomeUnknown: Boolean(error?.outcomeUnknown),
                        // 网关错误 message 形如「xxx.RedeemGiftCode 错误: code=1048002 礼包码无效或不存在」，
                        // 面板只要后半句。
                        message: message.replace(/^[^\s]*错误:\s*code=\d+\s*/, '') || '兑换失败',
                    });
                }
                if (i < accountIds.length - 1) await sleep(ACCOUNT_GAP_MS);
            }

            const successCount = results.filter(item => item.ok).length;
            const unknownCount = results.filter(item => !item.ok && item.outcomeUnknown).length;
            res.json({
                ok: true,
                data: {
                    code,
                    total: results.length,
                    successCount,
                    failedCount: results.length - successCount,
                    unknownCount,
                    results,
                },
                message: successCount === results.length
                    ? `${successCount} 个账号兑换成功`
                    : `成功 ${successCount} 个，失败 ${results.length - successCount} 个${unknownCount ? `（其中 ${unknownCount} 个结果未知）` : ''}`,
            });
        } catch (error: any) {
            handleApiError(res, error);
        }
    });
}

module.exports = { mountGiftCodeRoutes };
