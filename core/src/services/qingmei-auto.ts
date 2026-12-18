export {};

// 琼酿换万金自动任务：
// - 每天领取一次黑布林种子（日种子活动 2026121701，已领取标记以服务端 qingmei_daily_seed.claimed 为准）
// - 背包有黑布林（40017）时，自动全选投入开始酿造，逐轮继续到第 3 轮，再分享并按 1.5 倍出售
// 写操作全部走 activity-center 的串行 mutation，本文件只在每步之间留间隔，失败后不盲目重试。
const QINGMEI_AUTOMATION_KEYS = [
    'qingmei_auto_claim_seed',
    'qingmei_auto_brew_sell',
] as const;

const QINGMEI_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const QINGMEI_TASK_SPACER_MS = 800;

function isQingMeiAutomationEnabled(automation: any = {}): boolean {
    return QINGMEI_AUTOMATION_KEYS.some(key => automation[key] === true);
}

function createQingMeiAutomation(deps: {
    getActivity: () => Promise<any>;
    claimSeed: () => Promise<any>;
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

    async function runQingMeiAutomation(flags: { claimSeed: boolean, brewSell: boolean }): Promise<void> {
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
