export {};
const { buildLedgerAttribution } = require('../../utils/ledger-attribution');

function createQingMeiActivityService(deps: any) {
    const {
        types,
        sendMsgAsync,
        GatewayError,
        getBag,
        getBagItems,
        getMutantEffectsByIds,
        getMutantEffectRaw,
        getActivityWindows,
        reportActivityShare,
        int64String,
        int64Number,
        bytesToText,
        itemDto,
        textContent,
        businessError,
        positiveDecimal,
        activityWindowIsActive,
        serializeMutation,
        getActivityCenterSnapshot,
        getSystemDateKey,
        getUserState,
    } = deps;
    /** 商城读取与购买走 commerce（可注入测试桩）；默认按需加载避免顶部循环引用。 */
    const getMallCatalog = deps.getMallCatalog || ((slotType: number, subSlotType: number) => require('../commerce').getMallCatalog(slotType, subSlotType));
    const purchaseMallProduct = deps.purchaseMallProduct || ((goodsId: unknown, count: unknown, slotType: unknown, expectedPrice: unknown) => (
        require('../commerce').purchaseMallProduct(goodsId, count, slotType, expectedPrice)
    ));

    // 琼酿换万金（2026-12-18 14:00 ~ 2026-12-25 24:00）：
    // 协议槽位沿用 QingMei 系列，活动 ID / 道具 / 分享参数以 2026-12-18 抓包为准。
    const QINGMEI_GROUP_ACTIVITY_ID = '2026121700';
    const QINGMEI_DAILY_ACTIVITY_ID = '2026121701';
    const QINGMEI_BREW_ACTIVITY_ID = '2026121702';
    const QINGMEI_SEED_ITEM_ID = 20017;
    const QINGMEI_ITEM_ID = 40017;
    const QINGMEI_REWARD_ITEM_ID = 1005;
    const QINGMEI_DAILY_GRANT_ID = 5;
    const QINGMEI_DAILY_SEED_COUNT = '24';
    /** 特惠商城（MallService slot 5）里的活动礼包识别：奖励含黑布林种子 20017。 */
    const QINGMEI_MALL_SLOT_TYPE = 5;
    const QINGMEI_MALL_COUPON_CURRENCY_ID = '1002';
    const QINGMEI_MALL_DIAMOND_CURRENCY_ID = '1004';
    const QUERY_QINGMEI_OPERATE_TYPE = 7;
    const CLAIM_QINGMEI_SEED_OPERATE_TYPE = 4;
    const START_QINGMEI_BREW_OPERATE_TYPE = 14;
    const CONTINUE_QINGMEI_BREW_OPERATE_TYPE = 15;
    const SELL_QINGMEI_BREW_OPERATE_TYPE = 16;
    const QINGMEI_SHARE_SOURCE = 32;
    const QINGMEI_SHARE_SCENE = 216;
    const QINGMEI_SHARED_SETTLEMENT_MODE = 2;
    const QINGMEI_DAILY_ALREADY_CLAIMED_CODE = 1034014;

    // 服务端 2026-12-18 抓包确认：领取成功/重复领取（1034014）都代表今日已领取，
    // 但部分账号再次查询日种子活动时 claimed 仍为 false。这里按账号 + 当天记住已领取，
    // 换号或跨天自动失效。
    const claimedSeedDays = new Map<string, string>();

    function seedClaimDayKey(): { key: string; day: string } {
        const day = typeof getSystemDateKey === 'function' ? String(getSystemDateKey() || '') : '';
        const gid = typeof getUserState === 'function' ? int64String(getUserState()?.gid) : '0';
        return { key: `${gid || '0'}:${day}`, day };
    }

    function markSeedClaimedToday(): void {
        const { key, day } = seedClaimDayKey();
        if (day) claimedSeedDays.set(key, day);
    }

    function isSeedClaimedToday(): boolean {
        const { key, day } = seedClaimDayKey();
        return !!day && claimedSeedDays.get(key) === day;
    }

    function markSnapshotSeedClaimed(snapshot: any): any {
        const qingMei = snapshot?.qingMei;
        if (!qingMei) return snapshot;
        return {
            ...snapshot,
            qingMei: {
                ...qingMei,
                dailySeed: { ...(qingMei.dailySeed || {}), claimed: true },
                actions: {
                    ...(qingMei.actions || {}),
                    claimSeed: { enabled: false, available: false, availabilityKnown: true },
                },
            },
        };
    }

    async function operateQingMei(requestType: any, payload: any, expectedErrorCodes: number[] = [], ledgerAttribution?: any): Promise<any> {
        const body = Buffer.from(requestType.encode(requestType.create(payload)).finish());
        const { body: replyBody } = await sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'Operate',
            body,
            { expectedErrorCodes, ...(ledgerAttribution ? { ledgerAttribution } : {}) },
        );
        return types.ActivityOperateReply.decode(replyBody);
    }

    async function queryQingMeiReply(): Promise<any> {
        return operateQingMei(types.QueryActivityRequest, {
            activity_id: QINGMEI_BREW_ACTIVITY_ID,
            operate_type: QUERY_QINGMEI_OPERATE_TYPE,
        });
    }

    // 每日种子领取状态挂在日种子活动 2026121701 的 qingmei_daily_seed.claimed，
    // 不能拿主活动 2026121702 的 activity.field_22 判断（该字段不是今日领取标记，
    // 会导致未领取账号也一直显示“已领取”、按钮不可点）。
    // 2026-12-19 在线账号只读取证：GetGroup(2026121700) 的 children 中 2026121701
    // 下发 qingmei_daily_seed（field 103），2026121702 下发 qingmei_brew；
    // 不再对日种子活动发未经证实的 Operate(type=7) 查询（服务端回 1034004 活动参数错误）。
    async function queryQingMeiGroupReply(): Promise<any> {
        const body = Buffer.from(types.GetGroupRequest.encode(types.GetGroupRequest.create({
            group_id: QINGMEI_GROUP_ACTIVITY_ID,
        })).finish());
        const { body: replyBody } = await sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'GetGroup',
            body,
        );
        return types.GetGroupReply.decode(replyBody);
    }

    function qingMeiDailySeedFromGroup(groupReply: any): any | null {
        const children = Array.isArray(groupReply?.group?.children) ? groupReply.group.children : [];
        const daily = children.find((child: any) => (
            int64String(child?.activity?.activity_id) === QINGMEI_DAILY_ACTIVITY_ID
        ));
        return daily?.qingmei_daily_seed || null;
    }

    function qingMeiIngredients(bagReply: any): any[] {
        return getBagItems(bagReply)
            .filter((item: any) => int64Number(item?.id) === QINGMEI_ITEM_ID && BigInt(int64String(item?.count)) > 0n)
            .map((item: any) => {
                const mutantTypes = (Array.isArray(item?.mutant_types) ? item.mutant_types : (Array.isArray(item?.mutantTypes) ? item.mutantTypes : []))
                    .map(int64String)
                    .filter((value: string) => value !== '0');
                const mutantEffects = getMutantEffectsByIds(mutantTypes);
                const uid = int64String(item?.uid);
                return {
                    ...itemDto(item),
                    uid,
                    mutantTypes,
                    mutantEffects,
                    mutantTypeNames: mutantEffects.map((effect: any) => effect.name),
                    qingMeiUnitGold: qingMeiUnitGold(mutantTypes),
                    qingMeiMutantCount: mutantTypes.length,
                    key: `${uid}:${mutantTypes.join(',')}`,
                };
            });
    }

    /**
     * 琼酿活动内每个黑布林的折算金豆单价（官方选择界面显示的个体单价徽标）。
     * 官方活动说明（2026-12-19 游戏内活动图）：黑布林只有 6 种变异且会叠加——
     *   售价变异（MutantEffect type3）：暗化×2、冰冻×3、比熊×4、闪电×4；
     *   数量变异（type2）：湿润×2、爱心×3、晶辉×4——数量变异在收获时已计入背包数量，
     *   不影响单价。单价 = 所有售价变异倍率相乘，无售价变异 = 1。
     * 官方实例自洽：50 个暗化黑布林 = 50×2 = 100 金豆（与活动图「实测」一致）。
     */
    function qingMeiUnitGold(mutantTypes: string[]): number {
        let unit = 1;
        for (const id of mutantTypes) {
            const raw = getMutantEffectRaw ? getMutantEffectRaw(id) : undefined;
            if (!raw) continue;
            const [effectType, effectValue] = String(raw?.actions || '').split(':').map(Number);
            if (effectType === 3 && Number.isFinite(effectValue) && effectValue > 0) {
                unit *= effectValue;
            }
        }
        return unit;
    }

    function bagItemBalance(bagReply: any, itemId: number): string {
        return getBagItems(bagReply)
            .filter((item: any) => int64Number(item?.id) === itemId && BigInt(int64String(item?.count)) > 0n)
            .reduce((sum: bigint, item: any) => sum + BigInt(int64String(item?.count)), 0n)
            .toString();
    }

    function qingMeiDto(reply: any, ingredients: any[] | null = null, rewardBalance: string | null = null, dailySeedOverride: any = null) {
        const activity = reply?.data?.activity;
        const brew = reply?.data?.qingmei_brew || {};
        const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote || null;
        const dailySeed = dailySeedOverride || reply?.data?.qingmei_daily_seed || null;
        const currentRound = int64Number(brew.current_round);
        const started = int64Number(brew.base_gold) > 0;
        const maxRounds = Math.max(1, int64Number(brew.max_rounds) || 3);
        const quotePrices = (Array.isArray(brew.quote_prices) ? brew.quote_prices : []).map(int64String);
        const quoteTotals = (Array.isArray(brew.quote_totals) ? brew.quote_totals : []).map(int64String);
        // 真实首轮倍率：服务端下发的 quote_prices[0] / base_price（2026-12-18 实测 11000/10000=1.1）。
        // 未开始酿造时 quote_prices 为空，前端估算只能退回固定 1.1 近似。
        const basePriceInternal = int64Number(brew.base_price);
        const quoteRate = quotePrices.length > 0 && basePriceInternal > 0
            ? Math.round((int64Number(quotePrices[0]) / basePriceInternal) * 1000) / 1000
            : null;
        const rules = textContent(activity?.extra);
        // 每日种子领取状态只认日种子活动 2026121701 的 qingmei_daily_seed.claimed，
        // 不再读取主活动 field_22，也不使用进程内日期缓存。
        const dailySeedClaimed = !!dailySeed?.claimed || isSeedClaimedToday();
        const rewardItemId = int64String(brew.reward_item_id) === '0' ? QINGMEI_REWARD_ITEM_ID : int64String(brew.reward_item_id);
        return {
            activityId: int64String(activity?.activity_id) === '0' ? QINGMEI_BREW_ACTIVITY_ID : int64String(activity?.activity_id),
            dailyActivityId: QINGMEI_DAILY_ACTIVITY_ID,
            name: bytesToText(activity?.name) || '琼酿换万金',
            startTime: int64String(activity?.begin_time),
            endTime: int64String(activity?.end_time),
            rules,
            ingredient: itemDto({ item_id: QINGMEI_ITEM_ID, count: ingredients?.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString() || '0' }),
            ingredients: ingredients || [],
            balance: ingredients === null ? null : ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString(),
            balanceKnown: ingredients !== null,
            baseGold: int64String(brew.base_gold),
            basePrice: int64String(brew.base_price),
            rewardItem: itemDto({ item_id: rewardItemId, count: '0' }),
            rewardBalance: rewardBalance === null ? null : rewardBalance,
            rewardBalanceKnown: rewardBalance !== null,
            currentRound,
            started,
            maxRounds,
            finished: !!brew.finished,
            quotePrices,
            quoteTotals,
            quoteRate,
            quote: quote ? {
                round: int64Number(quote.round),
                unitPrice: int64String(quote.unit_price),
                totalGold: int64String(quote.total_gold),
                doubled: !!quote.doubled,
            } : null,
            dailySeed: {
                claimed: dailySeedClaimed,
                grantId: dailySeed ? int64String(dailySeed?.grant?.grant_id) : String(QINGMEI_DAILY_GRANT_ID),
                reward: itemDto(dailySeed?.grant?.item || {
                    item_id: QINGMEI_SEED_ITEM_ID,
                    count: int64String(activity?.field_21) === '0' ? QINGMEI_DAILY_SEED_COUNT : int64String(activity?.field_21),
                }),
            },
            actions: {
                claimSeed: { enabled: !dailySeedClaimed, available: !dailySeedClaimed },
                start: { enabled: ingredients === null || ingredients.length > 0, available: ingredients === null || ingredients.length > 0 },
                continue: { enabled: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0, available: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0 },
                settle: { enabled: quoteTotals.length > 0 || !!brew.finished, available: quoteTotals.length > 0 || !!brew.finished },
            },
        };
    }

    function mallOfferLimitTypeName(limitType: number, hasLimit: boolean): string {
        if (!hasLimit) return '不限购';
        if (limitType === 1) return '每日限购';
        if (limitType === 2) return '每周限购';
        if (limitType === 3) return '每月限购';
        if (limitType === 4) return '永久限购';
        return '限购';
    }

    /**
     * 特惠商城（MallService slot 5）里奖励包含黑布林种子的礼包。
     * 官方没有固定 goodsId 配置，全部按实时目录的奖励物品 20017 + 币种识别
     * （1002 点券 / 1004 钻石），不写死商品 ID。
     */
    function mallOfferDto(goods: any): any {
        const price = goods?.price || {};
        const currencyId = int64String(price.id);
        const kind = currencyId === QINGMEI_MALL_COUPON_CURRENCY_ID ? 'coupon'
            : currencyId === QINGMEI_MALL_DIAMOND_CURRENCY_ID ? 'diamond' : '';
        const limit = goods?.limit || null;
        const limitType = limit ? int64Number(limit.type) : 0;
        return {
            goodsId: int64String(goods?.id),
            kind,
            name: String(goods?.name || ''),
            rewards: (Array.isArray(goods?.rewards) ? goods.rewards : []).map((item: any) => ({
                id: int64String(item.id),
                count: int64String(item.count),
                name: String(item.name || ''),
                image: String(item.image || ''),
                rarity: Number(item.rarity) || 0,
            })),
            price: {
                id: currencyId,
                name: String(price.name || ''),
                count: int64String(price.count),
                balance: price.balance === null || price.balance === undefined ? null : int64String(price.balance),
            },
            limit: limit ? {
                type: limitType,
                typeName: mallOfferLimitTypeName(limitType, true),
                bought: Math.max(0, int64Number(limit.bought)),
                max: Math.max(0, int64Number(limit.max)),
                remaining: Math.max(0, int64Number(limit.remaining)),
            } : null,
            purchasable: goods?.purchasable === true,
            purchaseStatus: String(goods?.purchaseStatus || ''),
            unavailableReason: String(goods?.unavailableReason || ''),
            discountText: String(goods?.discountText || ''),
            isDiscounted: goods?.isDiscounted === true,
            discountEndTime: Number(goods?.discountEndTime) || 0,
        };
    }

    async function getQingMeiMallOffers(): Promise<any[]> {
        const catalog = await getMallCatalog(QINGMEI_MALL_SLOT_TYPE, 0);
        const goods = Array.isArray(catalog?.goods) ? catalog.goods : [];
        return goods
            .filter((entry: any) => (Array.isArray(entry?.rewards) ? entry.rewards : [])
                .some((reward: any) => int64String(reward?.id) === String(QINGMEI_SEED_ITEM_ID)))
            .map((entry: any) => mallOfferDto(entry))
            .filter((offer: any) => offer.kind);
    }

    async function findActiveQingMeiWindow(): Promise<boolean> {
        const activityWindows = await getActivityWindows();
        return activityWindows.some((activity: any) => (
            [QINGMEI_DAILY_ACTIVITY_ID, QINGMEI_BREW_ACTIVITY_ID, QINGMEI_GROUP_ACTIVITY_ID].includes(String(activity?.id || ''))
            && activityWindowIsActive(activity)
        ));
    }

    async function getCurrentQingMeiActivity() {
        if (!(await findActiveQingMeiWindow())) return null;

        const reply = await queryQingMeiReply();
        let dailySeed = reply?.data?.qingmei_daily_seed || null;
        if (!dailySeed) {
            try {
                const groupReply = await queryQingMeiGroupReply();
                dailySeed = qingMeiDailySeedFromGroup(groupReply);
            } catch {
                // GetGroup 失败时按未领取展示；手动点击仍由服务端 1034014 兜底校验。
            }
        }
        let ingredients: any[] | null = null;
        let rewardBalance: string | null = null;
        try {
            const bagReply = await getBag();
            ingredients = qingMeiIngredients(bagReply);
            rewardBalance = bagItemBalance(bagReply, QINGMEI_REWARD_ITEM_ID);
        } catch {}
        let mallOffers: any[] = [];
        let mallError = '';
        try {
            mallOffers = await getQingMeiMallOffers();
        } catch (error: any) {
            mallError = String(error?.message || error || '');
        }
        return { ...qingMeiDto(reply, ingredients, rewardBalance, dailySeed), mallOffers, mallError };
    }

    /**
     * 手动/自动化购买特惠商城里的黑布林礼包：kind = coupon（点券礼包）| diamond（钻石礼包）。
     * 购买复用 commerce.purchaseMallProduct 的实时报价、余额与限购校验，不绕过任何拒绝逻辑。
     */
    async function purchaseQingMeiMallOffer(kindInput: unknown) {
        const kind = String(kindInput || '').trim();
        if (kind !== 'coupon' && kind !== 'diamond') {
            throw businessError('INVALID_QINGMEI_MALL_KIND', '特惠礼包类型无效');
        }
        return serializeMutation(async () => {
            if (!(await findActiveQingMeiWindow())) {
                throw businessError('QINGMEI_INACTIVE', '当前不在琼酿换万金活动期间');
            }
            const offers = await getQingMeiMallOffers();
            const offer = offers.find((row: any) => row.kind === kind);
            if (!offer) throw businessError('QINGMEI_MALL_OFFER_NOT_FOUND', '特惠商城中暂未找到对应的黑布林礼包');
            if (offer.limit && offer.limit.remaining <= 0) {
                throw businessError('QINGMEI_MALL_SOLD_OUT', offer.limit.type === 1 ? '今日礼包已达限购上限' : '礼包已达限购上限');
            }
            if (!offer.purchasable) {
                throw businessError('QINGMEI_MALL_UNAVAILABLE', offer.unavailableReason || '该礼包当前不可购买');
            }
            // 余额已知且不足时直接拒绝，不打无意义的购买请求；commerce.purchaseMallProduct 仍会再校验一次。
            const priceCount = Number(offer.price.count);
            const balance = offer.price.balance === null || offer.price.balance === undefined ? null : Number(offer.price.balance);
            if (!Number.isFinite(priceCount) || priceCount <= 0) {
                throw businessError('QINGMEI_MALL_PRICE_UNKNOWN', '礼包价格未确认，请刷新后重试');
            }
            if (balance !== null && Number.isFinite(balance) && balance < priceCount) {
                throw businessError('QINGMEI_MALL_INSUFFICIENT_BALANCE', `${offer.price.name || (kind === 'coupon' ? '点券' : '钻石')}余额不足，无法购买礼包`);
            }
            try {
                const result = await purchaseMallProduct(offer.goodsId, 1, QINGMEI_MALL_SLOT_TYPE, {
                    id: Number(offer.price.id),
                    count: Number(offer.price.count),
                    rewards: offer.rewards.map((reward: any) => ({ id: Number(reward.id), count: Number(reward.count) })),
                });
                const currencyName = offer.price.name || (kind === 'coupon' ? '点券' : '钻石');
                const rewardText = offer.rewards.map((reward: any) => `${reward.name || reward.id}×${reward.count}`).join('、');
                return {
                    ...result,
                    message: `已购买${offer.name}：消耗 ${offer.price.count} ${currencyName}，获得 ${rewardText}`,
                };
            } catch (error: any) {
                const code = String(error?.code || '');
                if (code === 'INSUFFICIENT_BALANCE') {
                    throw businessError('QINGMEI_MALL_INSUFFICIENT_BALANCE', `${offer.price.name || (kind === 'coupon' ? '点券' : '钻石')}余额不足，无法购买礼包`);
                }
                if (code === 'PURCHASE_LIMIT_EXCEEDED' || code === 'GOODS_SOLD_OUT') {
                    throw businessError('QINGMEI_MALL_SOLD_OUT', offer.limit?.type === 1 ? '今日礼包已达限购上限' : '礼包已达限购上限');
                }
                if (code === 'MALL_PRICE_CHANGED' || code === 'MALL_CONTENT_CHANGED' || code === 'MALL_BALANCE_UNAVAILABLE') {
                    throw businessError('QINGMEI_MALL_UPDATED', '礼包价格或内容已变化，请刷新后重试');
                }
                throw error;
            }
        });
    }

    async function claimQingMeiDailySeed() {
        return serializeMutation(async () => {
            let reply: any = null;
            let alreadyClaimed = false;
            try {
                reply = await operateQingMei(types.ClaimQingMeiDailySeedRequest, {
                    activity_id: QINGMEI_DAILY_ACTIVITY_ID,
                    operate_type: CLAIM_QINGMEI_SEED_OPERATE_TYPE,
                    params: { grant_id: QINGMEI_DAILY_GRANT_ID },
                }, [QINGMEI_DAILY_ALREADY_CLAIMED_CODE], buildLedgerAttribution({
                    domain: 'qingmei',
                    defaultSource: '琼酿换万金',
                    action: 'claim_seed',
                    detail: '已领取黑布林种子',
                    summaryAction: '领取黑布林种子',
                }));
            } catch (error: any) {
                if (!(error instanceof GatewayError) || error.code !== QINGMEI_DAILY_ALREADY_CLAIMED_CODE) {
                    throw error;
                }
                alreadyClaimed = true;
            }
            // 成功回包里 claimed=true，或服务端提示重复领取（1034014），都说明今天已经领过。
            markSeedClaimedToday();
            const snapshot = await getActivityCenterSnapshot();
            return {
                rewards: (Array.isArray(reply?.rewards) ? reply.rewards : []).map(itemDto),
                message: alreadyClaimed ? '今日黑布林种子已经领取，无需重复领取' : '黑布林种子领取成功',
                snapshot: markSnapshotSeedClaimed(snapshot),
            };
        });
    }

    async function startQingMeiBrew(input: unknown) {
        return serializeMutation(async () => {
            const bagReply = await getBag();
            const candidates = qingMeiIngredients(bagReply);
            let requested: any[];
            if (Array.isArray(input)) {
                requested = input;
            } else {
                const legacyCount = positiveDecimal(input, 'INVALID_QINGMEI_COUNT', 'count');
                const candidate = candidates.find((item: any) => BigInt(item.count) >= BigInt(legacyCount));
                requested = [{ uid: candidate?.uid, count: legacyCount }];
            }
            if (requested.length === 0) throw businessError('INVALID_QINGMEI_INGREDIENTS', '至少选择一组黑布林');
            const seenUids = new Set<string>();
            const ingredients = requested.map((entry: any) => {
                const uid = positiveDecimal(entry?.uid, 'INVALID_QINGMEI_UID', 'uid');
                const count = positiveDecimal(entry?.count, 'INVALID_QINGMEI_COUNT', 'count');
                if (seenUids.has(uid)) throw businessError('DUPLICATE_QINGMEI_UID', `黑布林 UID ${uid} 重复`);
                seenUids.add(uid);
                const candidate = candidates.find((item: any) => item.uid === uid);
                if (!candidate || BigInt(candidate.count) < BigInt(count)) {
                    throw businessError('INSUFFICIENT_QINGMEI', `黑布林 UID ${uid} 数量不足`);
                }
                return { uid, count };
            });
            const totalCount = ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString();
            const reply = await operateQingMei(types.StartQingMeiBrewRequest, {
                activity_id: QINGMEI_BREW_ACTIVITY_ID,
                operate_type: START_QINGMEI_BREW_OPERATE_TYPE,
                params: { ingredients },
            }, [], buildLedgerAttribution({
                domain: 'qingmei',
                defaultSource: '琼酿换万金',
                action: 'start_brew',
                detail: `已投入黑布林×${totalCount}开始酿造紫琼酿`,
                summaryAction: '开始酿造紫琼酿',
            }));
            return {
                activity: qingMeiDto(reply),
                message: `已投入 ${totalCount} 个黑布林开始酿造紫琼酿`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function continueQingMeiBrew() {
        return serializeMutation(async () => {
            const reply = await operateQingMei(types.ContinueQingMeiBrewRequest, {
                activity_id: QINGMEI_BREW_ACTIVITY_ID,
                operate_type: CONTINUE_QINGMEI_BREW_OPERATE_TYPE,
                params: {},
            });
            const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote;
            return {
                quote: quote ? {
                    round: int64Number(quote.round),
                    unitPrice: int64String(quote.unit_price),
                    totalGold: int64String(quote.total_gold),
                    doubled: !!quote.doubled,
                } : null,
                message: quote
                    ? `第 ${int64Number(quote.round)} 轮报价：${int64String(quote.total_gold)} 金豆豆${quote.doubled ? '（暴击）' : ''}`
                    : '酿造进度已更新',
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function settleQingMeiBrew() {
        return serializeMutation(async () => {
            await reportActivityShare(QINGMEI_SHARE_SOURCE, QINGMEI_SHARE_SCENE);
            const reply = await operateQingMei(types.SettleQingMeiBrewRequest, {
                activity_id: QINGMEI_BREW_ACTIVITY_ID,
                operate_type: SELL_QINGMEI_BREW_OPERATE_TYPE,
                params: { settlement_mode: QINGMEI_SHARED_SETTLEMENT_MODE },
            }, [], buildLedgerAttribution({
                domain: 'qingmei',
                defaultSource: '琼酿换万金',
                action: 'settle_brew',
                detail: '已出售紫琼酿（金豆豆）',
                summaryAction: '出售紫琼酿',
            }));
            const settlement = reply?.qingmei_settlement || null;
            const settlementReward = settlement?.reward ? [itemDto(settlement.reward)] : [];
            return {
                rewards: settlementReward.length > 0 ? settlementReward : (Array.isArray(reply.rewards) ? reply.rewards : []).map(itemDto),
                settlement: settlement ? {
                    mode: int64Number(settlement.settlement_mode),
                    totalGold: int64String(settlement.total_gold),
                } : { mode: QINGMEI_SHARED_SETTLEMENT_MODE, totalGold: '0' },
                message: settlement
                    ? `分享出售成功（1.5倍），获得 ${int64String(settlement.total_gold)} 金豆豆`
                    : '紫琼酿已按分享奖励出售（1.5倍）',
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    return {
        getCurrentQingMeiActivity,
        claimQingMeiDailySeed,
        purchaseQingMeiMallOffer,
        startQingMeiBrew,
        continueQingMeiBrew,
        settleQingMeiBrew,
    };
}

module.exports = { createQingMeiActivityService };
