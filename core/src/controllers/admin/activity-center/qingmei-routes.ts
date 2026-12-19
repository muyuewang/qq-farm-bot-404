import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

export function mountQingMeiActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/qingmei', 'getCurrentQingMeiActivity');
    app.post('/api/activity-center/qingmei/daily-seed/claim', withAccount(accountId => ctx.provider.claimQingMeiDailySeed(accountId)));
    // 特惠商城（slot 5）黑布林礼包购买：kind = coupon（点券礼包，每日限购）| diamond（钻石礼包，永久限购）。
    // 走后端实时报价、余额与限购校验，不绕过 commerce.purchaseMallProduct 的拒绝逻辑。
    app.post('/api/activity-center/qingmei/mall/purchase', withAccount((accountId, req: Request) => ctx.provider.purchaseQingMeiMallOffer(accountId, req.body?.kind)));
    app.post('/api/activity-center/qingmei/brew/start', withAccount((accountId, req: Request) => ctx.provider.startQingMeiBrew(accountId, req.body?.ingredients ?? req.body?.count)));
    app.post('/api/activity-center/qingmei/brew/continue', withAccount(accountId => ctx.provider.continueQingMeiBrew(accountId)));
    app.post('/api/activity-center/qingmei/brew/settle', withAccount(accountId => ctx.provider.settleQingMeiBrew(accountId)));
}
