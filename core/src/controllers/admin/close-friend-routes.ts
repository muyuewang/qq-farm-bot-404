import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

/**
 * 密友（CloseFriendService）路由。
 *
 * 读：每周亲密度额度、密友列表、申请列表、互动记录。
 * 写：申请 / 接受 / 拒绝 / 解除 / 改称谓 / 标记申请已读。
 * 写操作的请求体已用 TSDK 还原明文，字段见 proto 注释，均为「目标 gid（+ 关系类型/称谓）」。
 */

const { getAccId, handleApiError } = require('./middleware');
const { getCloseFriendOptions } = require('../../config/closeFriendOptions');

function mountCloseFriendRoutes(app: Application, ctx: AdminContext): void {
    // 关系类型与称谓选项：服务端没有下发列表的接口，统一由后端配置出，
    // 前端建关系 / 改称谓都从这里取，避免把文案写死在页面里。
    app.get('/api/close-friend/options', (_req: Request, res: Response) => {
        return res.json({ ok: true, data: getCloseFriendOptions() });
    });

    app.get('/api/close-friend', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        const force = req.query.refresh === 'true' || req.query.refresh === '1';
        try {
            const data = await ctx.provider.getCloseFriendOverview(id, force);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    // 发送建立关系申请；relationType 默认 3（兄弟，唯一有抓包实证的取值）。
    app.post('/api/close-friend/apply', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.applyCloseFriend(id, req.body?.gid, req.body?.relationType);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    app.post('/api/close-friend/accept', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.acceptCloseFriend(id, req.body?.gid);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    app.post('/api/close-friend/reject', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.rejectCloseFriend(id, req.body?.gid);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    app.post('/api/close-friend/dissolve', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.dissolveCloseFriend(id, req.body?.gid);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    app.post('/api/close-friend/remark', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.setCloseFriendRemark(id, req.body?.gid, req.body?.remark);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    // 领取互动记录里的密友奖励（htbag：{gid, eventType}，eventType 默认 1=等级提升）。
    app.post('/api/close-friend/claim-reward', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.claimCloseFriendReward(id, req.body?.gid, req.body?.eventType);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    // 把互动记录标记已读（抓包 {1: 1} = 页码）。
    app.post('/api/close-friend/interactions/viewed', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.markCloseFriendInteractionsViewed(id, req.body?.page);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });

    app.post('/api/close-friend/applications/viewed', async (req: Request, res: Response) => {
        const id = getAccId(ctx, req);
        if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });

        try {
            const data = await ctx.provider.markCloseFriendApplicationsViewed(id, req.body?.gids);
            return res.json({ ok: true, data });
        } catch (error: any) {
            return handleApiError(res, error);
        }
    });
}

module.exports = { mountCloseFriendRoutes };
