const assert = require('node:assert/strict');
const test = require('node:test');
const {
    createQingMeiAutomation,
    isQingMeiAutomationEnabled,
    QINGMEI_AUTOMATION_KEYS,
    QINGMEI_CHECK_INTERVAL_MS,
    QINGMEI_TASK_SPACER_MS,
} = require('../dist/services/qingmei-auto');
const {
    ALLOWED_AUTOMATION_KEYS,
    DEFAULT_ACCOUNT_CONFIG,
    normalizeAccountConfig,
} = require('../dist/config/account-config-rules');

const DAY_SEC = 24 * 3600;
const SERVER_TIME = 1797577200; // 2026-12-18 08:00 UTC

function activity(overrides = {}) {
    return {
        activityId: '2026121702',
        name: '琼酿换万金',
        currentRound: 0,
        started: false,
        maxRounds: 3,
        finished: false,
        ingredients: [],
        quotePrices: [],
        quoteTotals: [],
        quote: null,
        dailySeed: { claimed: false, grantId: 5, reward: { itemId: 20017, name: '黑布林种子', count: 24 } },
        rewardItem: { itemId: 1005, name: '金豆豆' },
        rewardBalance: '0',
        actions: {
            claimSeed: { enabled: true },
            start: { enabled: true },
            continue: { enabled: false },
            settle: { enabled: false },
        },
        ...overrides,
    };
}

function harness({ state, settleError } = {}) {
    const logs = [];
    const calls = [];
    let now = SERVER_TIME;
    let current = typeof state === 'function' ? state() : state;
    const automation = createQingMeiAutomation({
        getActivity: async () => (typeof current === 'function' ? current() : current),
        claimSeed: async () => {
            calls.push({ action: 'claim_seed' });
            current = activity({ ...current, dailySeed: { ...current.dailySeed, claimed: true } });
            return { rewards: [{ name: '黑布林种子', count: 24 }], snapshot: current };
        },
        startBrew: async (ingredients) => {
            calls.push({ action: 'start_brew', ingredients });
            current = activity({ ...current, started: true, currentRound: 0, ingredients: [] });
            return { activity: current, message: 'ok', snapshot: current };
        },
        continueBrew: async () => {
            calls.push({ action: 'continue_brew' });
            const nextRound = (Number(current.currentRound) || 0) + 1;
            current = activity({
                ...current,
                currentRound: nextRound,
                quote: { round: nextRound, total: '40' },
            });
            return { quote: { round: nextRound, total: '40' }, message: 'ok', snapshot: current };
        },
        settleBrew: async () => {
            calls.push({ action: 'settle_brew' });
            if (settleError) throw settleError;
            return {
                rewards: [{ name: '金豆豆', count: '85' }],
                settlement: { mode: 2, totalGold: '85' },
                message: 'ok',
                snapshot: activity({ ...current, started: false, currentRound: 0, finished: true }),
            };
        },
        getServerTimeSec: () => now,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    return {
        automation,
        logs,
        calls,
        actions: () => calls.map(c => c.action),
        skipLogs: () => logs.filter(l => l.meta?.result === 'skip'),
        errorLogs: () => logs.filter(l => l.meta?.result === 'error'),
        advanceDay: (days = 1) => { now += days * DAY_SEC; },
    };
}

test('琼酿换万金自动化开关默认开启，配置归一化与定时参数正确', () => {
    assert.deepEqual([...QINGMEI_AUTOMATION_KEYS], [
        'qingmei_auto_claim_seed',
        'qingmei_auto_brew_sell',
        'qingmei_auto_buy_coupon',
        'qingmei_auto_buy_diamond',
    ]);
    for (const key of QINGMEI_AUTOMATION_KEYS) {
        assert.equal(ALLOWED_AUTOMATION_KEYS.has(key), true, `${key} 应在白名单里`);
        // 领种子/酿造是免费收益，默认开；点券与钻石购买是付费动作，默认关。
        assert.equal(DEFAULT_ACCOUNT_CONFIG.automation[key], key !== 'qingmei_auto_buy_coupon' && key !== 'qingmei_auto_buy_diamond', `${key} 默认值不对`);
    }
    const saved = normalizeAccountConfig({
        automation: {
            qingmei_auto_claim_seed: false,
            qingmei_auto_brew_sell: 'yes',
            qingmei_auto_buy_coupon: true,
            qingmei_auto_buy_diamond: true,
        },
    }, { automation: DEFAULT_ACCOUNT_CONFIG.automation }).automation;
    assert.equal(saved.qingmei_auto_claim_seed, false);
    assert.equal(saved.qingmei_auto_brew_sell, true);
    assert.equal(saved.qingmei_auto_buy_coupon, true);
    assert.equal(saved.qingmei_auto_buy_diamond, true);
    assert.equal(QINGMEI_CHECK_INTERVAL_MS, 10 * 60 * 1000);
    assert.equal(isQingMeiAutomationEnabled({ qingmei_auto_claim_seed: true }), true);
    assert.equal(isQingMeiAutomationEnabled({ qingmei_auto_brew_sell: true }), true);
    assert.equal(isQingMeiAutomationEnabled({ qingmei_auto_buy_coupon: true }), true);
    assert.equal(isQingMeiAutomationEnabled({ qingmei_auto_buy_diamond: true }), true);
    assert.equal(isQingMeiAutomationEnabled({
        qingmei_auto_claim_seed: false,
        qingmei_auto_brew_sell: false,
        qingmei_auto_buy_coupon: false,
        qingmei_auto_buy_diamond: false,
    }), false);
});

test('两开关全关时只发查询，不领种子也不酿造', async () => {
    let reads = 0;
    const logs = [];
    const automation = createQingMeiAutomation({
        getActivity: async () => { reads++; return activity({ ingredients: [{ uid: '1', count: 40 }] }); },
        claimSeed: async () => { throw new Error('不应领取'); },
        startBrew: async () => { throw new Error('不应酿造'); },
        continueBrew: async () => { throw new Error('不应继续'); },
        settleBrew: async () => { throw new Error('不应出售'); },
        getServerTimeSec: () => SERVER_TIME,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false });
    await automation.runQingMeiAutomation({ claimSeed: false, brewSell: false });
    assert.equal(reads, 2);
    assert.equal(logs.length, 0);
});

test('未领取时领种子；有黑布林时全选投入并完成三轮酿造分享出售', async () => {
    const h = harness({
        state: activity({
            ingredients: [
                { uid: '1001', count: '40' },
                { uid: '1002', count: 0 },
                { uid: '1003', count: 5 },
            ],
        }),
    });
    await h.automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });

    assert.deepEqual(h.actions(), ['claim_seed', 'start_brew', 'continue_brew', 'continue_brew', 'continue_brew', 'settle_brew']);
    const start = h.calls.find(c => c.action === 'start_brew');
    assert.deepEqual(start.ingredients, [{ uid: '1001', count: 40 }, { uid: '1003', count: 5 }]);
    assert.equal(h.errorLogs().length, 0);
    const messages = h.logs.map(l => l.message);
    assert.ok(messages.some(m => m.includes('自动领取黑布林种子完成')));
    assert.ok(messages.some(m => m.includes('投入 45 个黑布林')));
    assert.ok(messages.some(m => m.includes('完成三轮酿造并分享出售，获得 85 金豆豆')));
    assert.ok(!messages.some(m => m.includes('保底')));
});

test('种子已领且背包无黑布林时只按天记跳过，不发写请求', async () => {
    const h = harness({
        state: activity({ dailySeed: { claimed: true, grantId: 5, reward: {} }, ingredients: [] }),
    });
    await h.automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });
    await h.automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });
    assert.equal(h.calls.length, 0);
    assert.equal(h.skipLogs().filter(l => l.meta?.action === 'claim_seed').length, 1);
    assert.equal(h.skipLogs().filter(l => l.meta?.action === 'brew_sell').length, 1);

    h.advanceDay(1);
    await h.automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });
    assert.equal(h.skipLogs().filter(l => l.meta?.action === 'claim_seed').length, 2);
    assert.equal(h.skipLogs().filter(l => l.meta?.action === 'brew_sell').length, 2);
});

test('上次酿造中途中断时从当前轮次续做并结算', async () => {
    const h = harness({
        state: activity({
            started: true,
            currentRound: 2,
            dailySeed: { claimed: true, grantId: 5, reward: {} },
            actions: { claimSeed: { enabled: false }, start: { enabled: false }, continue: { enabled: true }, settle: { enabled: true } },
        }),
    });
    await h.automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });
    assert.deepEqual(h.actions(), ['continue_brew', 'settle_brew']);
    assert.equal(h.errorLogs().length, 0);
});

test('种子领取遇到服务端已领错误码记一次跳过，不影响后续酿造', async () => {
    const logs = [];
    const calls = [];
    const automation = createQingMeiAutomation({
        getActivity: async () => activity({ ingredients: [{ uid: '7', count: 3 }] }),
        claimSeed: async () => {
            calls.push('claim');
            throw Object.assign(new Error('今日已领取'), { code: 1034014 });
        },
        startBrew: async () => {
            calls.push('start');
            return { activity: activity({ started: true, currentRound: 0 }) };
        },
        continueBrew: async () => {
            calls.push('continue');
            const round = calls.filter(c => c === 'continue').length;
            return { quote: { round } };
        },
        settleBrew: async () => {
            calls.push('settle');
            return { rewards: [{ name: '金豆豆', count: 12 }], settlement: { mode: 2, totalGold: '12' } };
        },
        getServerTimeSec: () => SERVER_TIME,
        log: (module, message, meta) => logs.push({ module, message, meta }),
        sleep: async () => {},
    });
    await automation.runQingMeiAutomation({ claimSeed: true, brewSell: true });
    assert.deepEqual(calls, ['claim', 'start', 'continue', 'continue', 'continue', 'settle']);
    assert.equal(logs.filter(l => l.meta?.action === 'claim_seed' && l.meta?.result === 'skip').length, 1);
    assert.equal(logs.filter(l => l.meta?.result === 'error').length, 0);
});

test('写操作失败即中止本轮，不盲目重试，并记错误日志', async () => {
    const h = harness({ state: activity({ ingredients: [{ uid: '8', count: 10 }] }), settleError: new Error('服务端拒绝') });
    await h.automation.runQingMeiAutomation({ claimSeed: false, brewSell: true });
    assert.deepEqual(h.actions(), ['start_brew', 'continue_brew', 'continue_brew', 'continue_brew', 'settle_brew']);
    assert.equal(h.errorLogs().length, 1);
    assert.ok(h.errorLogs()[0].message.includes('酿造出售失败'));
    assert.ok(QINGMEI_TASK_SPACER_MS > 0);
});
