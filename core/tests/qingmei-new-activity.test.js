const test = require('node:test');
const assert = require('node:assert/strict');

const { createQingMeiActivityService } = require('../dist/services/activity-center/qingmei');

function createRequestType() {
    return {
        create: value => value,
        encode: message => ({ finish: () => Buffer.from(JSON.stringify(message)) }),
    };
}

function createHarness(overrides = {}) {
    const calls = [];
    let replyQueue = [];
    const types = {
        QueryActivityRequest: createRequestType(),
        ClaimQingMeiDailySeedRequest: createRequestType(),
        StartQingMeiBrewRequest: createRequestType(),
        ContinueQingMeiBrewRequest: createRequestType(),
        SettleQingMeiBrewRequest: createRequestType(),
        ActivityOperateReply: {
            decode: buffer => {
                const next = replyQueue.shift();
                if (next !== undefined) return next;
                return JSON.parse(buffer.toString('utf8'));
            },
        },
    };
    const shareCalls = [];
    const deps = {
        types,
        sendMsgAsync: async (service, method, body) => {
            calls.push({ service, method, body: JSON.parse(body.toString('utf8')) });
            return { body: Buffer.from('{}') };
        },
        GatewayError: class GatewayError extends Error {
            constructor(code, message) {
                super(message);
                this.code = code;
            }
        },
        getBag: async () => ({
            items: [
                { id: 40017, uid: '1227', count: 40, mutant_types: [] },
                { id: 1005, count: 85 },
            ],
        }),
        getBagItems: reply => reply.items || [],
        getMutantEffectsByIds: () => [],
        getActivityWindows: async () => [{ id: '2026121700', beginTime: 1, endTime: 9 }],
        getSystemDateKey: () => '2026-12-18',
        reportActivityShare: async (source, scene) => { shareCalls.push([source, scene]); },
        int64String: value => (value === undefined || value === null ? '0' : String(value)),
        int64Number: value => Number(value || 0),
        bytesToText: value => (typeof value === 'string' ? value : Buffer.from(value || []).toString('utf8')),
        itemDto: item => ({
            itemId: String(item?.item_id ?? item?.id ?? 0),
            count: String(item?.count ?? 0),
        }),
        textContent: value => (typeof value === 'string' ? value : ''),
        businessError: (code, message) => Object.assign(new Error(message), { code }),
        positiveDecimal: value => String(value),
        activityWindowIsActive: () => true,
        serializeMutation: operation => operation(),
        getActivityCenterSnapshot: async () => ({ ok: true }),
        ...overrides,
    };
    const service = createQingMeiActivityService(deps);
    return {
        service,
        calls,
        shareCalls,
        pushReply: reply => replyQueue.push(reply),
    };
}

test('琼酿换万金读取 2026121702 状态并识别已领取种子', async () => {
    const h = createHarness();
    h.pushReply({
        data: {
            activity: {
                activity_id: '2026121702',
                name: Buffer.from('琼酿换万金', 'utf8'),
                begin_time: '1797573600',
                end_time: '1798214399',
                field_21: '24',
                field_22: '1',
            },
            qingmei_brew: {
                base_gold: '40',
                current_round: '1',
                max_rounds: '3',
                quote_prices: ['11000'],
                quote_totals: ['44'],
                base_price: '10000',
                ingredient_item_ids: ['40017'],
                guaranteed_price: '15000',
                reward_item_id: '1005',
            },
        },
        qingmei_quote: { round: 1, unit_price: '11000', total_gold: '44' },
    });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121701', name: Buffer.from('琼酿换万金', 'utf8') },
            qingmei_daily_seed: {
                claimed: true,
                grant: { grant_id: '5', item: { item_id: '20017', count: '24' } },
            },
        },
    });

    const snapshot = await h.service.getCurrentQingMeiActivity();
    assert.equal(snapshot.activityId, '2026121702');
    assert.equal(snapshot.dailyActivityId, '2026121701');
    assert.equal(snapshot.name, '琼酿换万金');
    assert.equal(snapshot.ingredient.itemId, '40017');
    assert.equal(snapshot.rewardItem.itemId, '1005');
    assert.equal(snapshot.rewardBalance, '85');
    assert.equal(snapshot.rewardBalanceKnown, true);
    assert.equal(snapshot.dailySeed.claimed, true);
    assert.equal(snapshot.dailySeed.grantId, '5');
    assert.equal(snapshot.dailySeed.reward.itemId, '20017');
    assert.equal(snapshot.dailySeed.reward.count, '24');
    assert.equal(snapshot.actions.continue.enabled, true);
    assert.equal(h.calls[0].service, 'gamepb.activitypb.ActivityService');
    assert.deepEqual(h.calls[0].body, { activity_id: '2026121702', operate_type: 7 });
    assert.deepEqual(h.calls[1].body, { activity_id: '2026121701', operate_type: 7 });
});

test('琼酿换万金领种子使用 2026121701 / grant_id=5，出售使用分享 32/216 与 1.5 倍模式', async () => {
    const h = createHarness();
    h.pushReply({
        data: {
            qingmei_daily_seed: {
                claimed: true,
                grant: { grant_id: '5', item: { item_id: '20017', count: '24' } },
            },
        },
        rewards: [{ item_id: '20017', count: '24' }],
    });
    const claim = await h.service.claimQingMeiDailySeed();
    assert.equal(claim.message, '黑布林种子领取成功');
    assert.equal(h.calls[0].body.activity_id, '2026121701');
    assert.equal(h.calls[0].body.operate_type, 4);
    assert.equal(h.calls[0].body.params.grant_id, 5);

    h.pushReply({
        qingmei_settlement: {
            settlement_mode: 2,
            total_gold: '85',
            reward: { item_id: '1005', count: '85' },
        },
        rewards: [],
    });
    const settled = await h.service.settleQingMeiBrew();
    assert.deepEqual(h.shareCalls[0], [32, 216]);
    assert.equal(h.calls[1].body.activity_id, '2026121702');
    assert.equal(h.calls[1].body.operate_type, 16);
    assert.equal(h.calls[1].body.params.settlement_mode, 2);
    assert.equal(settled.settlement.totalGold, '85');
    assert.equal(settled.rewards[0].itemId, '1005');
});

test('未领取账号读取日种子活动回包，不被主活动 field_22 误导', async () => {
    const h = createHarness({ getUserState: () => ({ gid: '2002' }) });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121702', field_21: '24', field_22: '1' },
            qingmei_brew: {},
        },
    });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121701' },
            qingmei_daily_seed: { claimed: false, grant: { grant_id: '5', item: { item_id: '20017', count: '24' } } },
        },
    });
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, false);
    assert.equal(next.actions.claimSeed.enabled, true);
});

test('领取成功后当日内按账号记住已领取，日种子查询回 false 也不重复显示领取', async () => {
    let gid = '1001';
    const h = createHarness({ getUserState: () => ({ gid }) });
    h.pushReply({
        data: {
            qingmei_daily_seed: {
                claimed: true,
                grant: { grant_id: '5', item: { item_id: '20017', count: '24' } },
            },
        },
        rewards: [{ item_id: '20017', count: '24' }],
    });
    await h.service.claimQingMeiDailySeed();

    h.pushReply({
        data: {
            activity: { activity_id: '2026121702', field_21: '24', field_22: '1' },
            qingmei_brew: {},
        },
    });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121701' },
            qingmei_daily_seed: { claimed: false, grant: { grant_id: '5', item: { item_id: '20017', count: '24' } } },
        },
    });
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, true);
    assert.equal(next.actions.claimSeed.enabled, false);

    // 换账号仍然是独立状态，不会继承已领取。
    gid = '2002';
    h.pushReply({
        data: { activity: { activity_id: '2026121702', field_21: '24', field_22: '1' }, qingmei_brew: {} },
    });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121701' },
            qingmei_daily_seed: { claimed: false, grant: { grant_id: '5', item: { item_id: '20017', count: '24' } } },
        },
    });
    const other = await h.service.getCurrentQingMeiActivity();
    assert.equal(other.dailySeed.claimed, false);
    assert.equal(other.actions.claimSeed.enabled, true);
});

test('服务端返回重复领取 1034014 时回包快照与后续查询都显示已领取', async () => {
    class TestGatewayError extends Error {
        constructor(message, code) {
            super(message);
            this.code = code;
        }
    }
    let threw = false;
    const h = createHarness({
        getUserState: () => ({ gid: '3003' }),
        GatewayError: TestGatewayError,
        sendMsgAsync: async () => {
            if (!threw) {
                threw = true;
                throw new TestGatewayError('already claimed', 1034014);
            }
            return { body: Buffer.from('{}') };
        },
        getActivityCenterSnapshot: async () => ({
            qingMei: {
                dailySeed: { claimed: false },
                actions: { claimSeed: { enabled: true, available: true } },
            },
        }),
    });
    const result = await h.service.claimQingMeiDailySeed();
    assert.equal(result.message, '今日黑布林种子已经领取，无需重复领取');
    assert.equal(result.snapshot.qingMei.dailySeed.claimed, true);
    assert.equal(result.snapshot.qingMei.actions.claimSeed.enabled, false);

    h.pushReply({
        data: { activity: { activity_id: '2026121702', field_21: '24', field_22: '1' }, qingmei_brew: {} },
    });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121701' },
            qingmei_daily_seed: { claimed: false, grant: { grant_id: '5', item: { item_id: '20017', count: '24' } } },
        },
    });
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, true);
    assert.equal(next.actions.claimSeed.enabled, false);
});
