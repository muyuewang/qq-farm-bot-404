// core/src/services/ranch/transport.ts
// core/src/services/ranch/actions.ts
// core/src/services/ranch/automation.ts
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const { canMap, itemMap } = require('../dist/services/ranch/model');

function loadCanAutomation({
    automation = { ranch_fill_cans: true, ranch_check_minutes: 5 },
    bagItems = [],
    bucketTotals = { 7003: 0, 7004: 0 },
    useCanHandler = async () => ({ status: 'ok' }),
    logs = [],
} = {}) {
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const settings = {
        ranch_enabled: true,
        ranch_own_enabled: true,
        ranch_friend_enabled: false,
        ranch_reward_enabled: false,
        ...automation,
    };
    const state = {
        bagItems: bagItems.map(item => ({ ...item })),
        bucketTotals: { ...bucketTotals },
    };
    const raw = {
        bag: {
            get physical_items() {
                return state.bagItems.map(item => ({
                    id: String(item.id),
                    uid: String(item.uid),
                    count: String(item.count),
                    is_locked: !!item.locked,
                }));
            },
        },
        cells: { facilities: [] },
    };
    mock('config/gameConfig', { getShopGoodsById: () => null });
    mock('models/store', {
        getAutomation: () => settings,
        getRanchFriendBlacklist: () => [],
    });
    mock('services/ranch/transport', { isUnlocked: () => true, inScene: async (work) => work({}) });
    mock('services/ranch/state', {
        loadRaw: async () => raw,
        loadBag: async () => raw.bag,
        snapshot: () => ({ facilities: [], serverTime: 1_800_000_000_000 }),
        inventory: () => state.bagItems
            .filter(item => Number(item.count) > 0)
            .map(item => ({
                id: item.id,
                uid: String(item.uid),
                count: String(item.count),
                can: true,
                locked: !!item.locked,
            })),
        catalog: async () => ({ goods: [] }),
        market: async () => ({ opened: false, present: false, periodDay: 1, roundIndex: 1, goods: [] }),
        readMarketRotation: async () => null,
        balance: (_bag, id) => {
            if (id === 7003 || id === 7004) return { total: String(state.bucketTotals[id] ?? 0), locked: '0' };
            const sum = state.bagItems
                .filter(item => item.id === id && !item.locked)
                .reduce((acc, item) => acc + Number(item.count), 0);
            return { total: String(sum), locked: '0' };
        },
        shedAwaitingActivation: () => null,
        isPendingShed: () => false,
    });
    mock('services/ranch/model', { cubMap: new Map(), canMap, itemMap, quantity: v => String(v) });
    const calls = [];
    mock('services/ranch/actions', {
        prepareAction: async (action, input) => ({
            label: '添加罐头',
            skipped: false,
            costItems: [],
            rewards: [],
            expected: { signature: `${action}:${input.uid}:${input.count}` },
        }),
        operate: async (action, input) => {
            calls.push({ action, input });
            return useCanHandler(input, state);
        },
    });
    mock('services/ranch/book', { getGiantBookEntries: async () => [] });
    mock('services/ranch/daily', {
        getTaskRoutineState: () => ({ doneToday: true, nextCheckAt: 0 }),
        getShareRoutineState: () => ({ doneToday: true, nextCheckAt: 0 }),
        getBenefitRoutineState: () => ({ doneToday: true, nextCheckAt: 0 }),
        claimTasks: async () => {},
        claimShare: async () => {},
        claimBenefit: async () => {},
        markTasksChanged: () => {},
    });
    mock('services/ranch/operation-state', { forCurrentAccount: () => ({ reserved: () => 0 }) });
    mock('services/ranch/context', { getAmbientSendContext: () => null, runWithSendContext: (_ctx, run) => run() });
    mock('services/friend/gid-manager', { postToMaster: () => true });
    mock('services/ranch/friend-roster', { getRanchFriendList: async () => [], refreshRanchFriendStatus: async () => [] });
    mock('services/ranch/friends', {
        getInteractionTimes: async () => ({}),
        getInteractionQuotaResetAt: () => 0,
        automateFriend: async () => ({ times: {}, results: [], yielded: false }),
    });
    mock('utils/utils', {
        getServerTimeSec: () => 1_800_000_000,
        log: (tag, message, meta) => logs.push({ tag, message, meta }),
        randomDelay: async () => {},
        formatSystemDateTime24: v => String(v),
    });
    const id = require.resolve('../dist/services/ranch/automation');
    delete require.cache[id];
    const mod = require(id);
    mod.resetSchedule();
    return { mod, calls, state, logs };
}

test('Issue #179: 静态配置核实 7003 普通罐头容器与 7004 有机罐头容器上限均为 3599999 秒，且 actions.ts 透传 expectedErrorCodes [1003002]', () => {
    assert.equal(itemMap.get(7003)?.max_count, 3599999);
    assert.equal(itemMap.get(7004)?.max_count, 3599999);
    assert.equal(canMap.get(80021)?.feed_type, '无机罐头');
    assert.equal(canMap.get(80021)?.speed_up_secs, 3600);
    assert.equal(canMap.get(80031)?.feed_type, '有机罐头');
    assert.equal(canMap.get(80031)?.speed_up_secs, 3600);
    const actionsSource = fs.readFileSync(path.join(ROOT, 'core/src/services/ranch/actions.ts'), 'utf8');
    assert.match(actionsSource, /action === 'useCan' \? \{ expectedErrorCodes: \[1003002\] \} : undefined/);
});

test('Issue #179: 普通罐头桶已近上限（999小时）时预检直接跳过 6 堆罐头，0 次 RPC，且跨轮冷却期只输出 1 条友好日志', async () => {
    const prevAccount = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = 'acc-precheck';
    try {
        const logs = [];
        // 41d 15h = 999h = 3,596,400s，距 3,599,999s 仅剩 3,599s，连 1 小时罐头（3,600s）也装不下
        const bagItems = [
            { id: 80021, uid: 'u1', count: 5 },
            { id: 80021, uid: 'u2', count: 3 },
            { id: 80022, uid: 'u3', count: 2 },
            { id: 80022, uid: 'u4', count: 1 },
            { id: 80023, uid: 'u5', count: 4 },
            { id: 80024, uid: 'u6', count: 2 },
        ];
        const { mod, calls } = loadCanAutomation({
            bagItems,
            bucketTotals: { 7003: 3_596_400, 7004: 0 },
            logs,
        });
        await mod.run({ farmDeadline: () => Infinity });
        assert.equal(calls.length, 0, '预检命中容量不足时不应发任何 useCan RPC');
        const infoLogs = logs.filter(entry => entry.meta?.event === 'ranch_useCan');
        assert.equal(infoLogs.length, 1, '整个冷却窗口内只应输出 1 条友好信息日志');
        assert.match(infoLogs[0].message, /普通罐头桶已达上限.*暂停自动补充 45 分钟/);

        // 下一轮巡查（仍在冷却窗口内、桶余量未降）：0 次 RPC，且不重复刷日志
        await mod.run({ farmDeadline: () => Infinity });
        assert.equal(calls.length, 0);
        assert.equal(logs.filter(entry => entry.meta?.event === 'ranch_useCan').length, 1, '冷却期内不重复输出日志');
    } finally {
        if (prevAccount === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccount;
    }
});

test('Issue #179: 桶内剩余空间部分充足时按剩余空间截断使用数量，跳过装不下的大罐头', async () => {
    const prevAccount = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = 'acc-partial';
    try {
        // 剩余空间 = 3,599,999 - 3,592,000 = 7,999s：4小时(14,400s)装不下，1小时(3,600s)最多装 2 瓶
        const bagItems = [
            { id: 80022, uid: 'big-4h', count: 3 },
            { id: 80021, uid: 'small-1h', count: 5 },
        ];
        const { mod, calls } = loadCanAutomation({
            bagItems,
            bucketTotals: { 7003: 3_592_000, 7004: 0 },
            useCanHandler: async (input, state) => {
                const entry = state.bagItems.find(row => String(row.uid) === String(input.uid));
                entry.count -= input.count;
                state.bucketTotals[7003] += input.count * 3600;
                return { status: 'confirmed' };
            },
        });
        await mod.run({ farmDeadline: () => Infinity });
        assert.deepEqual(
            calls.map(c => ({ uid: c.input.uid, count: c.input.count })),
            [{ uid: 'small-1h', count: 2 }],
            '应跳过装不下的 4h 罐头，且将 1h 罐头数量截断为 2',
        );
    } finally {
        if (prevAccount === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccount;
    }
});

test('Issue #179: 运行时收到 1003002 后同轮短路剩余堆、跨轮冷却，且不影响 7004 有机罐头正常填充', async () => {
    const prevAccount = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = 'acc-runtime-1003002';
    try {
        const logs = [];
        const bagItems = [
            { id: 80021, uid: 'norm-1', count: 1 },
            { id: 80021, uid: 'norm-2', count: 1 },
            { id: 80021, uid: 'norm-3', count: 1 },
            { id: 80021, uid: 'norm-4', count: 1 },
            { id: 80021, uid: 'norm-5', count: 1 },
            { id: 80021, uid: 'norm-6', count: 1 },
            { id: 80031, uid: 'org-1', count: 2 },
        ];
        const { mod, calls } = loadCanAutomation({
            bagItems,
            // 故意设为 3,500,000s 绕过预检，专门验证运行时 1003002 兜底短路与容器隔离
            bucketTotals: { 7003: 3_500_000, 7004: 0 },
            logs,
            useCanHandler: async (input, state) => {
                if (String(input.uid).startsWith('norm-')) {
                    throw Object.assign(new Error('gamepb.itempb.ItemService.Use 错误: code=1003002 无机罐头容器已达到上限'), {
                        name: 'GatewayError',
                        code: 1003002,
                        errorMessage: '无机罐头容器已达到上限',
                    });
                }
                const entry = state.bagItems.find(row => String(row.uid) === String(input.uid));
                entry.count -= input.count;
                state.bucketTotals[7004] += input.count * 3600;
                return { status: 'confirmed' };
            },
        });
        await mod.run({ farmDeadline: () => Infinity });
        assert.deepEqual(
            calls.map(c => c.input.uid),
            ['norm-1', 'org-1'],
            '普通罐头首堆触发 1003002 后应立即短路剩余 5 堆，但有机罐头（7004）必须照常执行',
        );
        const skippedLogs = logs.filter(entry => entry.meta?.event === 'ranch_useCan' && entry.meta?.result === 'skipped');
        assert.equal(skippedLogs.length, 1, '运行时 1003002 也只输出 1 条友好去重日志');
        assert.doesNotMatch(skippedLogs[0].message, /暂未执行/);

        // 下一轮巡查：普通罐头仍在冷却中，0 次普通罐头 RPC
        calls.length = 0;
        await mod.run({ farmDeadline: () => Infinity });
        assert.deepEqual(calls, [], '跨轮冷却期内不应再请求普通罐头');
    } finally {
        if (prevAccount === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccount;
    }
});

test('Issue #179: 喂养消耗导致桶时长下降、切换账号或 resetSchedule 时自动解除冷却', async () => {
    const prevAccount = process.env.FARM_ACCOUNT_ID;
    process.env.FARM_ACCOUNT_ID = 'acc-reset-a';
    try {
        const bagItems = [{ id: 80021, uid: 'u1', count: 5 }];
        const { mod, calls, state } = loadCanAutomation({
            bagItems,
            bucketTotals: { 7003: 3_596_400, 7004: 0 },
            useCanHandler: async (input, s) => {
                const entry = s.bagItems.find(row => String(row.uid) === String(input.uid));
                entry.count -= input.count;
                s.bucketTotals[7003] += input.count * 3600;
                return { status: 'confirmed' };
            },
        });
        await mod.run({ farmDeadline: () => Infinity });
        assert.equal(calls.length, 0, '满桶首轮跳过并进入冷却');

        // 账号 B 独立隔离，不受账号 A 冷却影响（且给足空间）
        process.env.FARM_ACCOUNT_ID = 'acc-reset-b';
        state.bucketTotals[7003] = 3_590_000; // 剩 9,999s -> 可放 2 瓶
        await mod.run({ farmDeadline: () => Infinity });
        assert.equal(calls.length, 1, '不同账号应独立冷却');
        assert.equal(calls[0].input.count, 2);

        // 切回账号 A，但模拟喂养消耗使桶时长从 3,596,400s 降到 3,590,000s -> 立刻解除冷却并恢复补充
        process.env.FARM_ACCOUNT_ID = 'acc-reset-a';
        calls.length = 0;
        state.bucketTotals[7003] = 3_590_000;
        await mod.run({ farmDeadline: () => Infinity });
        assert.equal(calls.length, 1, '喂养消耗使桶内时长低于满桶水位时应立即解除冷却');
        assert.equal(calls[0].input.count, 2);
    } finally {
        if (prevAccount === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = prevAccount;
    }
});
