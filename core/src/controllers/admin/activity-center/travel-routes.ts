import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

/**
 * 川蜀纪行 · 宠物旅行（活动 2026122501）。
 * 字段与动作来源见 docs/travel-protocols.md。
 */
export function mountTravelActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/travel', 'getTravelActivity');
    // 分区刷新：只发当前 tab 用到的只读请求，避免每个小操作都把整块面板重读一遍。
    mountGet('/api/activity-center/travel/trip', 'getTravelTrip');
    mountGet('/api/activity-center/travel/memory', 'getTravelMemory');
    // 邀请动作后只刷邀请列表：全量面板会并发发 6 个只读请求，紧跟着读 ListSentInvites
    // 实测会撞网关 1000032 限流。这里只发两个串行列表请求。
    mountGet('/api/activity-center/travel/invites', 'getTravelInvites');
    mountGet('/api/activity-center/travel/map', 'getTravelMap');
    mountGet('/api/activity-center/travel/diaries', 'getTravelDiaries');
    mountGet('/api/activity-center/travel/pass', 'getTravelPass');
    // 领取成长基金档位（operate_type 76，一次领掉全部可领档）。
    app.post('/api/activity-center/travel/pass/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelPass(accountId)
    )));
    // 出发：foodId / toyId / dogId 缺省用配置默认值；foodCount 可多份（每份叠加时长），
    // toyCount 可多份但不能超过 foodCount。被邀请方同游（带 companionUid）不用选食物和玩具，
    // 行囊由邀请方提供；同游时再带 inviteCode + companionTripNumber（= 邀请里的 state，PlaceItem field 4/5/6）。
    // 手工入口不受自动化开关 travel_auto_start_trip 影响。
    app.post('/api/activity-center/travel/place', withAccount((accountId: string, req: Request) => (
        ctx.provider.placeTravelItem(accountId, {
            foodId: req.body?.foodId,
            foodCount: req.body?.foodCount,
            toyId: req.body?.toyId,
            toyCount: req.body?.toyCount,
            dogId: req.body?.dogId,
            companionUid: req.body?.companionUid,
            inviteCode: req.body?.inviteCode,
            companionTripNumber: req.body?.companionTripNumber,
        })
    )));
    // 邀请好友同游：uid 必填（好友 uid 数字串）。
    app.post('/api/activity-center/travel/invite/send', withAccount((accountId: string, req: Request) => (
        ctx.provider.sendTravelInvite(accountId, req.body?.uid)
    )));
    // 没有独立的「接受同游邀请」接口：TravelService.AcceptInvite 不存在（1020002）。
    // 接受 = 带着邀请人 uid + 邀请码走 /travel/place（PlaceItem field 4/5/6），由出发接口完成。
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
    // ——— 明信片社交（CardBookService）———
    // 收件箱：kind=1 好友赠卡、kind=2 好友求卡；只读。
    app.get('/api/activity-center/travel/card/inbox', withAccount((accountId: string) => (
        ctx.provider.getTravelCardInbox(accountId)
    )));
    // 赠送 / 索要：{uid, cardId}，各消耗一次今日赠送 / 索要额度。
    app.post('/api/activity-center/travel/card/gift', withAccount((accountId: string, req: Request) => (
        ctx.provider.giftTravelCard(accountId, req.body?.uid, req.body?.cardId)
    )));
    app.post('/api/activity-center/travel/card/request', withAccount((accountId: string, req: Request) => (
        ctx.provider.requestTravelCard(accountId, req.body?.uid, req.body?.cardId)
    )));
    // 收取赠卡 / 同意求卡 / 谢绝求卡：都带收件箱消息 id（message）。
    app.post('/api/activity-center/travel/card/claim', withAccount((accountId: string, req: Request) => (
        ctx.provider.claimTravelCardGift(accountId, req.body?.message)
    )));
    app.post('/api/activity-center/travel/card/agree', withAccount((accountId: string, req: Request) => (
        ctx.provider.agreeTravelCardRequest(accountId, req.body?.message)
    )));
    app.post('/api/activity-center/travel/card/decline', withAccount((accountId: string, req: Request) => (
        ctx.provider.declineTravelCardRequest(accountId, req.body?.message)
    )));
    // 把新收录的明信片标为已读：{ids: [cardId]}。
    app.post('/api/activity-center/travel/card/mark-read', withAccount((accountId: string, req: Request) => (
        ctx.provider.markTravelCardsRead(accountId, req.body?.ids)
    )));
    // 领取四川图鉴进度奖励：{target: 档位门槛(5/10/20/30/40)}。
    // CardBookService.ClaimBookProgressReward，回包 album.claimed 是权威已领列表。
    app.post('/api/activity-center/travel/card/progress/claim', withAccount((accountId: string, req: Request) => (
        ctx.provider.claimBookProgressReward(accountId, req.body?.target)
    )));
}
