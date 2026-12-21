const test = require('node:test');
const assert = require('node:assert/strict');

const { createQingMeiActivityService } = require('../dist/services/activity-center/qingmei');

function createRequestType() {
    return {
        create: value => value,
        encode: message => ({ finish: () => Buffer.from(JSON.stringify(message)) }),
    };
}

// 2026-12-19 只读取证确认：GetGroup(2026121700) 的 children 里，2026121701 下发
// qingmei_daily_seed（claimed / grant），2026121702 下发 qingmei_brew。
function groupReply(claimed) {
    return {
        group: {
            children: [
                {
                    activity: { activity_id: '2026121701', type: 4 },
                    qingmei_daily_seed: {
                        claimed,
                        grant: { grant_id: '5', item: { item_id: '20017', count: '24' } },
                    },
                },
                { activity: { activity_id: '2026121702', type: 12 }, qingmei_brew: {} },
            ],
        },
    };
}

// 用真实 proto 编码同一结构的脱敏固定 hex：日种子子节点挂在 field 103（ba06）。
const GROUP_REPLY_HEX = '0a3e0a0808e4d390c6071801121b0a0808e5d390c6071804ba060e0801120a08051a0608b19c01101812150a0808e6d390c607180ce20608180338904e50ed07';

function createHarness(overrides = {}) {
    const calls = [];
    let replyQueue = [];
    const types = {
        QueryActivityRequest: createRequestType(),
        GetGroupRequest: createRequestType(),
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
        GetGroupReply: {
            decode: () => replyQueue.shift() || {},
        },
    };
    const shareCalls = [];
    const deps = {
        types,
        sendMsgAsync: async (service, method, body, options) => {
            calls.push({ service, method, body: JSON.parse(body.toString('utf8')), options });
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
    h.pushReply(groupReply(true));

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
    assert.equal(h.calls[1].method, 'GetGroup');
    assert.deepEqual(h.calls[1].body, { group_id: '2026121700' });
    // 不再对日种子活动发未经证实的 Operate(type=7) 查询（它会回 1034004）。
    assert.equal(h.calls.some(call => call.body.activity_id === '2026121701' && call.body.operate_type === 7), false);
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

test('琼酿换万金 Operate 带显式归因：自动出售金豆豆与手工领种子来源前缀区分', async () => {
    const { runWithLedgerSource } = require('../dist/utils/request-context');
    const auto = createHarness();
    auto.pushReply({
        qingmei_settlement: {
            settlement_mode: 2,
            total_gold: '85',
            reward: { item_id: '1005', count: '85' },
        },
        rewards: [],
    });
    await runWithLedgerSource('琼酿换万金自动', () => auto.service.settleQingMeiBrew());
    assert.deepEqual(auto.calls[0].options.ledgerAttribution, {
        key: 'qingmei.auto.settle_brew',
        label: '琼酿换万金自动 已出售紫琼酿（金豆豆）',
        summary: '琼酿换万金自动 出售紫琼酿',
        method: 'ActivityService.Operate',
    });

    const manual = createHarness();
    manual.pushReply({
        data: {
            qingmei_daily_seed: {
                claimed: true,
                grant: { grant_id: '5', item: { item_id: '20017', count: '24' } },
            },
        },
        rewards: [{ item_id: '20017', count: '24' }],
    });
    await manual.service.claimQingMeiDailySeed();
    assert.deepEqual(manual.calls[0].options.ledgerAttribution, {
        key: 'qingmei.manual.claim_seed',
        label: '琼酿换万金 已领取黑布林种子',
        summary: '琼酿换万金 领取黑布林种子',
        method: 'ActivityService.Operate',
    });
});

test('未领取账号读取日种子活动回包，不被主活动 field_22 误导', async () => {
    const h = createHarness({ getUserState: () => ({ gid: '2002' }) });
    h.pushReply({
        data: {
            activity: { activity_id: '2026121702', field_21: '24', field_22: '1' },
            qingmei_brew: {},
        },
    });
    h.pushReply(groupReply(false));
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
    h.pushReply(groupReply(false));
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, true);
    assert.equal(next.actions.claimSeed.enabled, false);

    // 换账号仍然是独立状态，不会继承已领取。
    gid = '2002';
    h.pushReply({
        data: { activity: { activity_id: '2026121702', field_21: '24', field_22: '1' }, qingmei_brew: {} },
    });
    h.pushReply(groupReply(false));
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
    h.pushReply(groupReply(false));
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, true);
    assert.equal(next.actions.claimSeed.enabled, false);
});

test('GetGroup 读取失败时按未领取展示，不再回退到日种子活动的 Operate 查询', async () => {
    const calls = [];
    const h = createHarness({
        sendMsgAsync: async (service, method, body) => {
            calls.push({ service, method, body: JSON.parse(body.toString('utf8')) });
            if (method === 'GetGroup') throw new Error('网关请求失败');
            return { body: Buffer.from('{}') };
        },
    });
    h.pushReply({
        data: { activity: { activity_id: '2026121702', field_21: '24', field_22: '1' }, qingmei_brew: {} },
    });
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, false);
    assert.equal(next.actions.claimSeed.enabled, true);
    assert.deepEqual(calls.map(call => call.method), ['Operate', 'GetGroup']);
    assert.equal(calls.some(call => call.body.activity_id === '2026121701' && call.body.operate_type === 7), false);
});

test('GetGroup 回包缺少日种子子节点时按未领取展示', async () => {
    const h = createHarness();
    h.pushReply({
        data: { activity: { activity_id: '2026121702', field_21: '24', field_22: '1' }, qingmei_brew: {} },
    });
    h.pushReply({
        group: { children: [{ activity: { activity_id: '2026121702', type: 12 }, qingmei_brew: {} }] },
    });
    const next = await h.service.getCurrentQingMeiActivity();
    assert.equal(next.dailySeed.claimed, false);
    assert.equal(next.dailySeed.grantId, '5');
    assert.equal(next.dailySeed.reward.itemId, '20017');
    assert.equal(next.dailySeed.reward.count, '24');
    assert.equal(next.actions.claimSeed.enabled, true);
});

test('固定 hex 回归：GetGroupReply 子节点 field 103 下发已领取的日种子', () => {
    const path = require('node:path');
    const protobuf = require('protobufjs');
    const root = new protobuf.Root();
    root.loadSync(
        ['corepb.proto', 'autumn-activities.proto', 'milk-tea.proto', 'pet-diary.proto', 'activitypb.proto']
            .map(name => path.join(__dirname, '../src/proto', name)),
        { keepCase: true },
    );
    const GetGroupReply = root.lookupType('gamepb.activitypb.GetGroupReply');
    const decoded = GetGroupReply.toObject(
        GetGroupReply.decode(Buffer.from(GROUP_REPLY_HEX, 'hex')),
        { longs: String, bytes: String, defaults: false },
    );
    const daily = decoded.group.children.find(child => child.activity.activity_id === '2026121701');
    assert.equal(daily.activity.type, '4');
    assert.equal(daily.qingmei_daily_seed.claimed, true);
    assert.equal(daily.qingmei_daily_seed.grant.grant_id, '5');
    assert.equal(daily.qingmei_daily_seed.grant.item.item_id, '20017');
    assert.equal(daily.qingmei_daily_seed.grant.item.count, '24');
    assert.match(GROUP_REPLY_HEX, /ba060e/); // field 103, len 14
});
