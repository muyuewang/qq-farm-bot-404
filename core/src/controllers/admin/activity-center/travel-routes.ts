import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

/**
 * 川蜀纪行 · 宠物旅行（活动 2026122501）。
 * 字段与动作来源见 docs/travel-protocols.md。
 */
export function mountTravelActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/travel', 'getTravelActivity');
    mountGet('/api/activity-center/travel/map', 'getTravelMap');
    mountGet('/api/activity-center/travel/diaries', 'getTravelDiaries');
    mountGet('/api/activity-center/travel/pass', 'getTravelPass');
    // 领取成长基金档位（operate_type 76，一次领掉全部可领档）。
    app.post('/api/activity-center/travel/pass/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelPass(accountId)
    )));
    // 出发：foodId / toyId / dogId 缺省用配置默认值，foodCount 可多份（每份叠加时长）。
    // 同游出发时再带 companionUid + inviteCode（抓包 field 4/5/6）。
    app.post('/api/activity-center/travel/place', withAccount((accountId: string, req: Request) => (
        ctx.provider.placeTravelItem(accountId, {
            foodId: req.body?.foodId,
            foodCount: req.body?.foodCount,
            toyId: req.body?.toyId,
            toyCount: req.body?.toyCount,
            dogId: req.body?.dogId,
            companionUid: req.body?.companionUid,
            inviteCode: req.body?.inviteCode,
        })
    )));
    // 邀请好友同游：uid 必填（好友 uid 数字串）。
    app.post('/api/activity-center/travel/invite/send', withAccount((accountId: string, req: Request) => (
        ctx.provider.sendTravelInvite(accountId, req.body?.uid)
    )));
    // 接受 / 拒绝同游邀请：方法名尚未经抓包证实，失败时错误信息会带服务端原文。
    app.post('/api/activity-center/travel/invite/accept', withAccount((accountId: string, req: Request) => (
        ctx.provider.acceptTravelInvite(accountId, req.body?.uid)
    )));
    app.post('/api/activity-center/travel/invite/refuse', withAccount((accountId: string, req: Request) => (
        ctx.provider.refuseTravelInvite(accountId, req.body?.uid)
    )));
    app.post('/api/activity-center/travel/initial/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelInitialItem(accountId)
    )));
    // 领取宠物寄回的信（TravelService.ClaimLetter，请求 {letter_state:1}），回包是奖励道具。
    app.post('/api/activity-center/travel/letter/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelLetter(accountId)
    )));
    // 领取游历结算 / 游历日记奖励（TravelService.ClaimSettle，空请求，回包全量 TravelData）。
    app.post('/api/activity-center/travel/settle/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelSettle(accountId)
    )));
    // 行囊食物购买（TravelService.BuyGoods）：{goods_id, num}，num 是份数。
    app.post('/api/activity-center/travel/food/buy', withAccount((accountId: string, req: Request) => (
        ctx.provider.buyTravelFood(accountId, req.body?.goodsId, req.body?.count)
    )));
    // 收回守护中的宠物犬（DogService.WithdrawDog，请求体为空），收回后才能出游。
    app.post('/api/activity-center/travel/dog/withdraw', withAccount((accountId: string) => (
        ctx.provider.withdrawTravelDog(accountId)
    )));
    // 启用看护（DogService.DeployDog，请求 {dog_id}）。守护与旅行只对同一只狗互斥：
    // 另一只狗在旅途中也能启用看护，所以这里不做旅行状态前置判断。
    app.post('/api/activity-center/travel/dog/deploy', withAccount((accountId: string, req: Request) => (
        ctx.provider.deployTravelDog(accountId, req.body?.dogId)
    )));
    // 用卡牌碎片解锁明信片（CardBookService.UnlockCardByFragment，请求 {card_id}）。
    // 碎片不足时服务端回 1000019「卡牌碎片·川蜀不足」，错误原文直接透给前端。
    app.post('/api/activity-center/travel/card/unlock', withAccount((accountId: string, req: Request) => (
        ctx.provider.unlockTravelCard(accountId, req.body?.cardId)
    )));
    // 好友持有该明信片的数量（索要面板列「谁有这张卡」，只读不消耗次数）。
    app.get('/api/activity-center/travel/card/holders', withAccount((accountId: string, req: Request) => (
        ctx.provider.getTravelCardHolders(accountId, req.query?.cardId)
    )));
}
