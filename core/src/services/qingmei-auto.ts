export {};

// 琼酿换万金自动任务：
// - 每天领取一次黑布林种子（日种子活动 2026121701，已领取标记以服务端 qingmei_daily_seed.claimed 为准）
// - 可选：购买特惠商城（slot 5）里的黑布林礼包——点券礼包为每日限购（1002），钻石礼包为永久限购（1004）；
//   两者都涉及付费货币，默认关闭，且只按 kind 识别、价格/限购/余额全部以后端实时校验为准
// - 背包有黑布林（40017）时，自动全选投入开始酿造，逐轮继续到第 3 轮，再分享并按 1.5 倍出售
// 写操作全部走 activity-center 的串行 mutation，本文件只在每步之间留间隔，失败后不盲目重试。
const QINGMEI_AUTOMATION_KEYS = [
    'qingmei_auto_claim_seed',
    'qingmei_auto_brew_sell',
    'qingmei_auto_buy_coupon',
    'qingmei_auto_buy_diamond',
] as const;

const QINGMEI_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const QINGMEI_TASK_SPACER_MS = 800;

function isQingMeiAutomationEnabled(automation: any = {}): boolean {
    return QINGMEI_AUTOMATION_KEYS.some(key => automation[key] === true);
}

function createQingMeiAutomation(deps: {
    getActivity: () => Promise<any>;
    claimSeed: () => Promise<any>;
    purchaseMallOffer?: (kind: 'coupon' | 'diamond') => Promise<any>;
    startBrew: (ingredients: Array<{ uid: string, count: number }>) => Promise<any>;
    continueBrew: () => Promise<any>;
    settleBrew: () => Promise<any>;
    getServerTimeSec: () => number;
    log: (module: string, message: string, meta?: any) => void;
    sleep?: (ms: number) => Promise<void>;
}) {
    const {
        getActivity,
        claimSeed,
        startBrew,
        continueBrew,
        settleBrew,
        getServerTimeSec,
        log,
    } = deps;
    const sleep = deps.sleep || ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
    const skipLoggedOn = new Map<string, string>();
    /** 购买失败后记住当天不再重试（按 action），避免每 10 分钟重复下单同一失败礼包。 */
    const buyFailedOn = new Map<string, string>();

    function todayKey(): string {
        return new Date((getServerTimeSec() + 8 * 3600) * 1000).toISOString().slice(0, 10);
    }

    function skip(action: string, text: string): void {
        const key = `${todayKey()}:${action}`;
        if (skipLoggedOn.get(action) === key) return;
        skipLoggedOn.set(action, key);
        log('活动', `琼酿换万金自动跳过 ${action}: ${text}`, { module: 'activity', event: '琼酿换万金自动', result: 'skip', action });
    }

    function rewardText(result: any): string {
        const gold = result?.settlement?.totalGold;
        if (gold && String(gold) !== '0') return `，获得 ${gold} 金豆豆`;
        const rewards = Array.isArray(result?.rewards) ? result.rewards : [];
        if (rewards.length) {
            return `，获得 ${rewards.map((item: any) => `${item?.name || item?.itemId || ''}x${item?.count || 0}`).join('、')}`;
        }
        return '';
    }

    async function finishBrew(state: any): Promise<void> {
        let round = Number(state?.currentRound) || 0;
        const maxRounds = Math.max(1, Number(state?.maxRounds) || 3);
        let safety = maxRounds + 2;
        while (round < maxRounds && safety-- > 0) {
            await sleep(QINGMEI_TASK_SPACER_MS);
            const result = await continueBrew();
            const quote = result?.quote;
            const quoteRound = Number(quote?.round);
            round = Number.isFinite(quoteRound) && quoteRound > 0 ? quoteRound : round + 1;
        }
        const canSettle = round >= maxRounds || state?.actions?.settle?.enabled === true;
        if (!canSettle) throw new Error('三轮酿造后仍不可结算');
        await sleep(QINGMEI_TASK_SPACER_MS);
        const result = await settleBrew();
        log('活动', `琼酿换万金自动完成三轮酿造并分享出售${rewardText(result)}`, {
            module: 'activity',
            event: '琼酿换万金自动',
            result: 'success',
            action: 'brew_sell',
        });
    }

    /**
     * 特惠商城黑布林礼包（点券礼包：每日限购；钻石礼包：永久限购）。
     * 购买前先在活动快照里按 kind 找到实时目录的限购/余额状态，已售罄、不可购或余额
     * 已知不足直接跳过不发请求；真正下单由后端 commerce.purchaseMallProduct 再校验一次。
     * 单轮每种礼包最多买 1 份；失败或跳过原因按天去重日志、当日不再重试。
     */
    async function buyMallOffers(activity: any, want: { coupon: boolean, diamond: boolean }): Promise<void> {
        const kinds: Array<'coupon' | 'diamond'> = ['coupon', 'diamond'];
        // 点券礼包每日限购先买；钻石礼包永久限购后买。
        for (const kind of kinds) {
            if (!want[kind]) continue;
            const action = kind === 'coupon' ? 'buy_coupon' : 'buy_diamond';
            const currencyName = kind === 'coupon' ? '点券' : '钻石';
            if (buyFailedOn.get(action) === todayKey()) continue;
            const offers = Array.isArray(activity?.mallOffers) ? activity.mallOffers : [];
            const offer = offers.find((row: any) => row?.kind === kind);
            if (!offer) {
                skip(action, `特惠商城暂未找到黑布林${kind === 'coupon' ? '点券' : '钻石'}礼包`);
                continue;
            }
            const limit = offer.limit || null;
            if (limit && Number(limit.remaining) <= 0) {
                skip(action, `${offer.name || '黑布林礼包'}已达${limit.typeName || '限购'}上限`);
                continue;
            }
            if (offer.purchasable !== true) {
                skip(action, offer.unavailableReason || `${offer.name || '黑布林礼包'}当前不可购买`);
                continue;
            }
            const priceCount = Math.trunc(Number(offer.price?.count) || 0);
            const balance = offer.price?.balance === null || offer.price?.balance === undefined
                ? null : Number(offer.price.balance);
            if (!Number.isFinite(priceCount) || priceCount <= 0) {
                skip(action, `${offer.name || '黑布林礼包'}价格未确认`);
                continue;
            }
            if (balance !== null && Number.isFinite(balance) && balance < priceCount) {
                skip(action, `${currencyName}余额不足（需要 ${priceCount}，当前 ${balance}）`);
                continue;
            }
            if (typeof deps.purchaseMallOffer !== 'function') {
                skip(action, '未接入特惠商城购买通道');
                continue;
            }
            try {
                const result = await deps.purchaseMallOffer(kind);
                const rewards = (offer.rewards || []).map((item: any) => `${item.name || item.id}×${item.count}`).join('、');
                log('活动', `琼酿换万金自动购买${offer.name || '黑布林礼包'}完成：消耗 ${priceCount} ${currencyName}${rewards ? `，获得 ${rewards}` : ''}`, {
                    module: 'activity',
                    event: '琼酿换万金自动',
                    result: 'success',
                    action,
                    goodsId: offer.goodsId,
                });
                if (result?.message) {
                    log('活动', `琼酿换万金自动购买${offer.name || '黑布林礼包'}：${result.message}`, {
                        module: 'activity',
                        event: '琼酿换万金自动',
                        result: 'info',
                        action,
                    });
                }
            } catch (e: any) {
                log('活动', `琼酿换万金自动购买${offer.name || '黑布林礼包'}失败: ${e?.message || e}`, {
                    module: 'activity',
                    event: '琼酿换万金自动',
                    result: 'error',
                    action,
                    goodsId: offer.goodsId,
                });
                // 失败当日不再重试同一礼包，避免每 10 分钟重复刷错误日志。
                buyFailedOn.set(action, todayKey());
            }
        }
    }

    async function runQingMeiAutomation(flags: {
        claimSeed: boolean,
        brewSell: boolean,
        buyCoupon?: boolean,
        buyDiamond?: boolean,
    }): Promise<void> {
        let activity: any = null;
        try {
            activity = await getActivity();
        } catch (e: any) {
            log('活动', `琼酿换万金自动读取状态失败: ${e.message}`, {
                module: 'activity',
                event: '琼酿换万金自动',
                result: 'error',
                action: 'query',
            });
            return;
        }
        if (!activity) {
            skip('activity', '当前没有进行中的琼酿换万金活动');
            return;
        }

        if (flags.claimSeed) {
            if (activity.dailySeed?.claimed) {
                skip('claim_seed', '今日黑布林种子已领取');
            } else {
                try {
                    const result = await claimSeed();
                    log('活动', `琼酿换万金自动领取黑布林种子完成${rewardText(result)}`, {
                        module: 'activity',
                        event: '琼酿换万金自动',
                        result: 'success',
                        action: 'claim_seed',
                    });
                } catch (e: any) {
                    const message = String(e?.message || e || '未知错误');
                    if (e?.code === 1034014) {
                        skip('claim_seed', '今日黑布林种子已领取');
                    } else {
                        log('活动', `琼酿换万金自动领取黑布林种子失败: ${message}`, {
                            module: 'activity',
                            event: '琼酿换万金自动',
                            result: 'error',
                            action: 'claim_seed',
                        });
                    }
                }
            }
        }

        const buyCoupon = flags.buyCoupon === true;
        const buyDiamond = flags.buyDiamond === true;
        if (buyCoupon || buyDiamond) {
            await buyMallOffers(activity, { coupon: buyCoupon, diamond: buyDiamond });
        }

        if (!flags.brewSell) return;

        try {
            if (activity.started) {
                await finishBrew(activity);
                return;
            }
            const ingredients = (Array.isArray(activity.ingredients) ? activity.ingredients : [])
                .map((item: any) => ({ uid: String(item?.uid ?? ''), count: Math.trunc(Number(item?.count) || 0) }))
                .filter((item: any) => item.uid && item.count > 0);
            if (ingredients.length === 0) {
                skip('brew_sell', '背包里暂时没有黑布林，等待收获后自动酿造');
                return;
            }
            if (activity.actions?.start && activity.actions.start.enabled === false) {
                skip('brew_sell', '当前状态暂不可开始酿造');
                return;
            }
            await sleep(QINGMEI_TASK_SPACER_MS);
            const started = await startBrew(ingredients);
            const total = ingredients.reduce((sum: number, item: any) => sum + item.count, 0);
            log('活动', `琼酿换万金自动开始酿造：投入 ${total} 个黑布林`, {
                module: 'activity',
                event: '琼酿换万金自动',
                result: 'success',
                action: 'brew_start',
            });
            const nextState = started?.activity;
            if (!nextState) throw new Error('开始酿造回包缺少活动状态');
            await finishBrew(nextState);
        } catch (e: any) {
            log('活动', `琼酿换万金自动酿造出售失败: ${e?.message || e}`, {
                module: 'activity',
                event: '琼酿换万金自动',
                result: 'error',
                action: 'brew_sell',
            });
        }
    }

    return { runQingMeiAutomation };
}

module.exports = {
    createQingMeiAutomation,
    isQingMeiAutomationEnabled,
    QINGMEI_AUTOMATION_KEYS,
    QINGMEI_CHECK_INTERVAL_MS,
    QINGMEI_TASK_SPACER_MS,
};
