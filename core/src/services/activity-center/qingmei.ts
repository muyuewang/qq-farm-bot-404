export {};

function createQingMeiActivityService(deps: any) {
    const {
        types,
        sendMsgAsync,
        GatewayError,
        getBag,
        getBagItems,
        getMutantEffectsByIds,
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

    async function operateQingMei(requestType: any, payload: any, expectedErrorCodes: number[] = []): Promise<any> {
        const body = Buffer.from(requestType.encode(requestType.create(payload)).finish());
        const { body: replyBody } = await sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'Operate',
            body,
            { expectedErrorCodes },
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
                    key: `${uid}:${mutantTypes.join(',')}`,
                };
            });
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

    async function getCurrentQingMeiActivity() {
        const activityWindows = await getActivityWindows();
        const qingMeiWindow = activityWindows.find((activity: any) => (
            [QINGMEI_DAILY_ACTIVITY_ID, QINGMEI_BREW_ACTIVITY_ID, QINGMEI_GROUP_ACTIVITY_ID].includes(String(activity?.id || ''))
            && activityWindowIsActive(activity)
        ));
        if (!qingMeiWindow) return null;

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
        return qingMeiDto(reply, ingredients, rewardBalance, dailySeed);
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
                }, [QINGMEI_DAILY_ALREADY_CLAIMED_CODE]);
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
            });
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
            });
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
        startQingMeiBrew,
        continueQingMeiBrew,
        settleQingMeiBrew,
    };
}

module.exports = { createQingMeiActivityService };