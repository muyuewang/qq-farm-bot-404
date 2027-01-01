const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

test('mapTrustCheckResult 与 mapTrustCheck 保留顶层 result、outcomes[].result 和合法 0 值，缺少 result 返回 null', () => {
    const { mapTrustCheckResult, mapTrustCheck } = require('../dist/services/restaurant/model');

    assert.equal(mapTrustCheckResult(null), null);
    assert.equal(mapTrustCheckResult(undefined), null);
    assert.deepEqual(
        mapTrustCheckResult({ sender_win: 0, sender_lose: 0, receiver_win: 120, receiver_lose: 0 }),
        { senderWin: 0, senderLose: 0, receiverWin: 120, receiverLose: 0 },
    );

    const mapped = mapTrustCheck({
        check_id: '42',
        started_at: 1800000000,
        deadline_at: 1800003600,
        sender_option: 1,
        receiver_option: 0,
        next_action: 2,
        has_unread_result: false,
        cost_item: { id: 1034, count: 50 },
        result: { sender_win: 300, sender_lose: 0, receiver_win: 300, receiver_lose: 0 },
        outcomes: [
            {
                sender_option: 1,
                receiver_option: 1,
                result: { sender_win: 300, sender_lose: 0, receiver_win: 300, receiver_lose: 0 },
            },
            {
                sender_option: 2,
                receiver_option: 2,
                result: { sender_win: 0, sender_lose: 500, receiver_win: 500, receiver_lose: 0 },
            },
            {
                sender_option: 1,
                receiver_option: 2,
            },
        ],
    });

    assert.deepEqual(mapped.result, { senderWin: 300, senderLose: 0, receiverWin: 300, receiverLose: 0 });
    assert.equal(mapped.outcomes.length, 3);
    assert.deepEqual(mapped.outcomes[0].result, { senderWin: 300, senderLose: 0, receiverWin: 300, receiverLose: 0 });
    assert.deepEqual(mapped.outcomes[1].result, { senderWin: 0, senderLose: 500, receiverWin: 500, receiverLose: 0 });
    assert.equal(mapped.outcomes[2].result, null);
    assert.equal(mapped.costItem.itemId, 1034);
    assert.equal(mapped.costItem.amount, 50);

    const withoutResult = mapTrustCheck({
        check_id: '43',
        sender_option: 2,
        receiver_option: 0,
        outcomes: [],
    });
    assert.equal(withoutResult.result, null);
});

test('trustCheckStart 与 trustCheckDecide 返回可读文案，不再出现裸选项数字', async t => {
    const base = '../dist/services/';
    const transport = require(base + 'restaurant/transport');
    const handlers = {
        trustCheckStart: ({ option }) => ({
            trust_check: {
                check_id: '101',
                sender_option: option,
                receiver_option: 0,
                next_action: 2,
                outcomes: [
                    { sender_option: 1, receiver_option: 1, result: { sender_win: 200, sender_lose: 0, receiver_win: 200, receiver_lose: 0 } },
                ],
            },
        }),
        trustCheckDecide: ({ option }) => ({
            trust_check: {
                check_id: '101',
                sender_option: 1,
                receiver_option: option,
                next_action: 3,
                has_unread_result: true,
                result: { sender_win: 200, sender_lose: 0, receiver_win: 200, receiver_lose: 0 },
            },
        }),
    };
    const network = {
        networkEvents: new EventEmitter(),
        getWs: () => 'test',
        getUserState: () => ({ gid: '9001', globalSceneId: 3, unlockedSceneIds: [1, 3] }),
        loginGameScene: async () => {},
        async sendMsgAsync(service, method, body, hooks) {
            const route = Object.keys(transport.ROUTES).find(k => transport.ROUTES[k][1] === method && 'gamepb.' + transport.ROUTES[k][0] === service);
            hooks.beforeSend();
            hooks.onSent();
            return { body: handlers[route] ? await handlers[route](body) : {} };
        },
    };
    const types = new Proxy({}, { get: () => ({ encode: obj => ({ finish: () => obj }), fromObject: obj => obj, decode: x => x }) });
    const files = ['restaurant', 'restaurant/actions', 'restaurant/transport', 'restaurant/model'];
    const mocks = {
        '../utils/network': network,
        '../utils/proto': { types },
        '../utils/utils': { getServerTimeSec: () => 1800000000, log: () => {}, logWarn: () => {} },
    };
    for (const name of [...files, ...Object.keys(mocks)]) {
        const key = require.resolve(base + name);
        const old = require.cache[key];
        t.after(() => { if (old) require.cache[key] = old; else delete require.cache[key]; });
        delete require.cache[key];
        if (mocks[name]) require.cache[key] = { id: key, filename: key, loaded: true, exports: mocks[name] };
    }
    const { operateRestaurant } = require(base + 'restaurant');

    const started = await operateRestaurant('trustCheckStart', { employmentId: '88', option: 2 });
    assert.equal(started.notice, '已发起互动：划水摸鱼');
    assert.doesNotMatch(started.notice, /选项\s*[123]/);
    assert.equal(started.trustCheck.outcomes[0].result.senderWin, 200);

    const decided = await operateRestaurant('trustCheckDecide', { employmentId: '88', checkId: '101', option: 1 });
    assert.equal(decided.notice, '已回应互动：信任该员工');
    assert.doesNotMatch(decided.notice, /选项\s*[123]/);
    assert.equal(decided.trustCheck.result.senderWin, 200);
});
