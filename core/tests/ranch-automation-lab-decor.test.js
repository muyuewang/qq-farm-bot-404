const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ranch-lab-auto-test-'));
process.env.FARM_DATA_DIR = tempDataDir;
process.env.FARM_ACCOUNT_ID = 'ranch-lab-auto-test';

function makeBook(options = {}) {
    return {
        complete: options.complete === true,
        completeAt: options.completeAt,
        targets: options.targets || [60005, 60005, 60005, 60004, 60004, 60002],
    };
}

function harness(options = {}) {
    const labAutoState = require('../dist/services/ranch/lab-auto-state');
    labAutoState.clearLabAutoState();
    const clock = { now: Date.parse('2026-12-27T00:00:00+08:00') };
    const auto = {
        ranch_enabled: true,
        ranch_own_enabled: true,
        ranch_lab_auto: true,
        ranch_lab_allow_coupon: true,
        ranch_lab_coupon_limit: 3,
        ranch_lab_plan: 'illustrated',
        ranch_lab_animals: [],
        ranch_lab_animal: 0,
        ranch_decor_place: true,
        ranch_decor_gift: true,
        ranch_check_minutes: 5,
        ...options.auto,
    };
    const book = options.rawBook || makeBook(options.book);
    const labState = {
        used: 0,
        freeTotal: 3,
        paidTotal: 3,
        active: options.labActive !== false,
        resetTimeMs: clock.now + 3_600_000,
        quoteCount: 0,
        denyQuotes: new Set(options.denyQuotes || []),
    };
    const logs = [];
    const quotes = [];
    const writes = [];
    let bookCalls = 0;
    let labCalls = 0;
    let selectCalls = 0;
    const decorState = {
        placed: [{ slot: 1, name: '火鸡', pendingGifts: 2, nextDropAtMs: 0 }],
        available: [{ uid: 10, tier: 1, score: 100 }, { uid: 11, tier: 3, score: 300 }],
        limit: 3,
    };
    const shineByAnimal = { 60002: 67002, 60003: 67003, 60004: 67004, 60005: 67005 };
    const stockItems = (options.stock?.items || []).map(item => ({ ...item }));
    const animals = [60002, 60003, 60004, 60005].map(id => ({
        id,
        shineItemId: shineByAnimal[id],
        available: true,
        requiredLevel: id === 60002 ? 3 : id === 60003 ? 9 : id === 60004 ? 11 : 14,
        layer: id === 60002 ? 1 : id === 60005 ? 3 : 2,
    }));
    const raw = { cells: { facilities: options.stock?.pens || [] }, bag: { physical_items: [] } };
    const syncStock = () => {
        raw.bag.physical_items = stockItems.map((item, index) => ({
            id: item.id, count: String(item.count ?? 0), uid: item.uid || String(index + 1), is_locked: item.locked === true,
        }));
    };
    syncStock();
    const filename = require.resolve('../dist/services/ranch/automation');
    const realRequire = createRequire(filename);
    const modules = {
        '../../models/store': { getAutomation: () => auto },
        './transport': { isUnlocked: () => true, inScene: fn => fn({}) },
        './state': {
            loadRaw: async () => raw,
            isPendingShed: () => false,
            snapshot: () => ({ facilities: [], serverTime: clock.now }),
            inventory: () => stockItems.map(item => ({ ...item })),
            balance: (bag, id) => {
                const entries = (bag?.physical_items || []).filter(item => Number(item.id) === Number(id));
                const total = entries.reduce((sum, item) => sum + BigInt(String(item.count ?? 0)), 0n);
                const locked = entries.filter(item => item.is_locked === true).reduce((sum, item) => sum + BigInt(String(item.count ?? 0)), 0n);
                return { resourceKey: `item:${id}`, state: 'known', total: total.toString(), locked: locked.toString() };
            },
        },
        './lab-auto-state': labAutoState,
        './lab': {
            labCatalogIds: () => [60002, 60003, 60004, 60005],
            getLabInfo: async () => {
                labCalls++;
                const freeUsed = Math.min(labState.freeTotal, labState.used);
                const paidUsed = Math.max(0, labState.used - labState.freeTotal);
                return {
                    active: labState.active,
                    remaining: labState.freeTotal + labState.paidTotal - labState.used,
                    freeTotal: labState.freeTotal,
                    freeUsed,
                    freeRemaining: labState.freeTotal - freeUsed,
                    paidTotal: labState.paidTotal,
                    paidUsed,
                    paidRemaining: labState.paidTotal - paidUsed,
                    resetTimeMs: labState.resetTimeMs,
                    animals,
                };
            },
            usableLabCount: (info, allowCoupon, couponLimit) => Math.max(0, Number(info.freeRemaining || 0))
                + (allowCoupon === true ? Math.max(0, Math.min(Number(info.paidRemaining || 0), Number(couponLimit ?? 3) - Number(info.paidUsed || 0))) : 0),
            isLabBookTargetComplete: (_auto, currentBook) => currentBook?.complete === true,
            selectLabAutoAnimal: (currentAuto, _animals, currentBook) => {
                selectCalls++;
                if (currentAuto.ranch_lab_plan === 'fixed') {
                    const id = Number(currentAuto.ranch_lab_animal) || 60005;
                    return { target: { id, shineItemId: shineByAnimal[id] }, reason: '' };
                }
                const id = Number(currentBook?.targets?.[labState.used]);
                return id ? { target: { id, shineItemId: shineByAnimal[id] }, reason: '' } : { target: null, reason: 'no target' };
            },
            describeLabAnimalNeed: () => ({ minTierName: '未收集', tierGap: 25, maxedColors: 0, colors: 5 }),
            rankLabAnimalIdsByBook: options.useRealRank
                ? realRequire('./lab').rankLabAnimalIdsByBook
                : (ids => (options.stock?.order || [...ids]).filter(id => ids.map(Number).includes(Number(id)))),
        },
        './book': {
            getGiantBookEntries: async () => [],
            getShinyBook: async () => {
                bookCalls++;
                if (options.bookError) throw options.bookError;
                return book;
            },
        },
        './decor': {
            getRanchDecorPanel: async () => ({
                limit: decorState.limit,
                placedCount: decorState.placed.length,
                placed: decorState.placed.map(entry => ({ ...entry })),
                available: decorState.available.map(entry => ({ ...entry })),
            }),
            sortPlaceCandidates: available => [...available].sort((a, b) => b.tier - a.tier || b.score - a.score),
        },
        './actions': {
            prepareAction: async (action, input) => {
                quotes.push({ action, input });
                if (action === 'research') {
                    labState.quoteCount++;
                    if (labState.denyQuotes.has(labState.quoteCount))
                        throw Object.assign(new Error('培育资源不足'), { code: 'INSUFFICIENT_BALANCE' });
                    return { expected: {}, label: `研究${input.animalId}`, costItems: [], rewards: [{ id: shineByAnimal[input.animalId], count: '1' }], skipped: false, count: 1 };
                }
                if (action === 'placeDecor')
                    return { expected: {}, label: `放置${input.uid}`, costItems: [], rewards: [], skipped: false, count: 1 };
                if (action === 'claimDecorReward')
                    return { expected: {}, label: `领取${input.slot}`, costItems: [], rewards: [{ id: 300001, count: '2' }], skipped: false, count: 1 };
                if (action === 'place')
                    return { expected: {}, label: `放养${input.itemId}`, costItems: [], rewards: [], skipped: false, count: input.count };
                if (action === 'claimIllustrated') {
                    if (options.claimBookOfferChanged?.has(input.kind)) {
                        options.claimBookOfferChanged.delete(input.kind);
                        throw Object.assign(new Error('图鉴报价变化'), { code: 'RANCH_OFFER_CHANGED' });
                    }
                    const claimable = options.claimableBooks ? options.claimableBooks.has(input.kind) : false;
                    return { expected: {}, label: `领取${input.kind}图鉴`, costItems: [], rewards: claimable ? [{ id: 1007, count: '10' }] : [], skipped: !claimable, count: claimable ? 1 : 0 };
                }
                return { expected: {}, label: action, costItems: [], rewards: [], skipped: true, count: 0 };
            },
            operate: async (action, input) => {
                writes.push({ action, ...input });
                if (action === 'research') {
                    labState.used++;
                    if (book.completeAt !== undefined && labState.used >= book.completeAt) book.complete = true;
                }
                if (action === 'placeDecor') {
                    const uid = Number(input.uid);
                    const picked = decorState.available.find(entry => entry.uid === uid);
                    decorState.available = decorState.available.filter(entry => entry.uid !== uid);
                    decorState.placed.push({ slot: decorState.placed.length + 1, name: '闪耀动物', uid, tier: picked?.tier, pendingGifts: 0 });
                }
                if (action === 'claimDecorReward') {
                    const entry = decorState.placed.find(row => row.slot === input.slot);
                    if (entry) entry.pendingGifts = 0;
                }
                if (action === 'place') {
                    const pen = raw.cells.facilities.find(facility => String(facility.instance_id) === String(input.ranchId));
                    if (pen) pen.ranch.animal_count += Number(input.count);
                    const item = stockItems.find(row => Number(row.id) === Number(input.itemId));
                    if (item) item.count = String(Math.max(0, Number(item.count) - Number(input.count)));
                    syncStock();
                }
                return { status: 'confirmed', costs: [], rewards: [], notice: '' };
            },
        },
        './context': { getAmbientSendContext: () => null, runWithSendContext: (_context, fn) => fn() },
        './daily': { markTasksChanged() {} },
        './friends': { getInteractionQuotaResetAt: () => 0 },
        '../../utils/utils': {
            log: (...args) => logs.push(args),
            getServerTimeSec: () => clock.now / 1000,
            randomDelay: async () => {},
            formatSystemDateTime24: () => '2026-12-27 01:00:00',
        },
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, process: { env: { FARM_ACCOUNT_ID: 'ranch-lab-auto-test' } },
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : [clock.now])); }
            static now() { return clock.now; }
        },
        Math, JSON, Number, String, Array, Object, Map, Set, Error, Promise,
        require: key => Object.hasOwn(modules, key) ? modules[key] : realRequire(key),
    }, { filename });
    return {
        clock, auto, book, labState, logs, quotes, writes, decorState, labAutoState, stockItems, routine: module.exports,
        counts: () => ({ bookCalls, labCalls, selectCalls }),
        researchIds: () => writes.filter(row => row.action === 'research').map(row => row.animalId),
    };
}

test.after(() => fs.rmSync(tempDataDir, { recursive: true, force: true }));

test('牧场自动化：按最新目标逐次培育，次数用完后暂停查询且不阻塞装扮任务', async () => {
    const h = harness();
    await h.routine.run();
    assert.deepEqual(h.researchIds(), [60005, 60005, 60005, 60004, 60004, 60002]);
    assert.equal(h.labState.used, 6);
    assert.equal(h.counts().labCalls, 7);
    assert.equal(h.counts().bookCalls, 1, '单轮多次培育复用首读闪耀图鉴，避免重复查询');
    assert.equal(h.counts().selectCalls, 6);
    assert.deepEqual(h.writes.filter(row => row.action === 'placeDecor').map(row => row.uid), [11, 10]);
    assert.deepEqual(h.writes.filter(row => row.action === 'claimDecorReward').map(row => row.slot), [1]);
    assert.ok(h.logs.some(args => String(args[1] || '').includes('自动培育：第 1 次选择')), '应输出选种日志');
    assert.ok(h.logs.some(args => String(args[1] || '').includes('自动培育进度：已培育')), '应输出培育进度日志');

    const paused = h.labAutoState.readLabAutoState();
    assert.equal(paused.status, 'exhausted');
    const resetAt = h.labState.resetTimeMs;
    assert.equal(paused.resetAtMs, resetAt);
    assert.ok(paused.pausedUntilMs >= resetAt + 60_000);
    assert.ok(paused.pausedUntilMs <= resetAt + 15 * 60_000);
    assert.ok(h.logs.some(args => String(args[1] || '').includes('自动培育已暂停查询') && String(args[1] || '').includes('本周松果 3/3、点券 3/3')), '暂停日志应包含本周次数');

    // 只剩培育任务时不再进入牧场巡查：doneToday=true，下一次唤醒就是重置时间+随机延迟。
    h.auto.ranch_decor_place = false;
    h.auto.ranch_decor_gift = false;
    const pausedState = h.routine.getRoutineState();
    assert.equal(pausedState.doneToday, true);
    assert.equal(pausedState.nextCheckAt, paused.pausedUntilMs);
    const before = h.counts();
    await h.routine.run();
    assert.deepEqual(h.counts(), before, '暂停期间不查询图鉴和培育所');

    h.clock.now = paused.pausedUntilMs;
    h.labState.used = 0;
    h.labState.resetTimeMs = h.clock.now + 3_600_000;
    assert.equal(h.routine.getRoutineState().doneToday, false, '到达暂停截止时间后恢复');
    await h.routine.run();
    assert.equal(h.researchIds().length, 12);
});

test('牧场自动化：关闭点券只用松果三次即暂停，开启点券后取消暂停继续到全部六次', async () => {
    const h = harness({ auto: { ranch_lab_allow_coupon: false, ranch_decor_place: false, ranch_decor_gift: false } });
    await h.routine.run();
    assert.equal(h.researchIds().length, 3);
    assert.equal(h.labState.used, 3);
    const paused = h.labAutoState.readLabAutoState();
    assert.equal(paused.status, 'exhausted');
    assert.equal(h.routine.getRoutineState().doneToday, true);
    assert.equal(h.routine.getRoutineState().nextCheckAt, paused.pausedUntilMs);

    // 仍处于旧的暂停窗口内，仅改变点券开关（配置下发会 resetSchedule）：签名变化立即恢复。
    h.auto.ranch_lab_allow_coupon = true;
    h.routine.resetSchedule();
    assert.equal(h.routine.getRoutineState().doneToday, false);
    await h.routine.run();
    assert.equal(h.researchIds().length, 6);
    assert.equal(h.labState.used, 6);
    assert.equal(h.labAutoState.readLabAutoState().status, 'exhausted');
});

test('牧场自动化：点券上限只允许额外使用设定次数，用完后暂停', async () => {
    const h = harness({ auto: { ranch_lab_allow_coupon: true, ranch_lab_coupon_limit: 1, ranch_decor_place: false, ranch_decor_gift: false } });
    await h.routine.run();
    assert.equal(h.researchIds().length, 4, '3 次松果 + 1 次点券');
    assert.equal(h.labState.used, 4);
    const paused = h.labAutoState.readLabAutoState();
    assert.equal(paused.status, 'exhausted');
    assert.equal(h.routine.getRoutineState().doneToday, true);
    // 提高上限会改变签名并立即恢复评估，继续用完剩余点券次数。
    h.auto.ranch_lab_coupon_limit = 3;
    h.routine.resetSchedule();
    assert.equal(h.routine.getRoutineState().doneToday, false);
    await h.routine.run();
    assert.equal(h.researchIds().length, 6);
});

test('牧场自动化：资源不足时只跳过当前培育，不阻塞同轮其他任务，下次巡查从已用次数继续', async () => {
    const h = harness({ denyQuotes: [4] });
    await h.routine.run();
    assert.equal(h.researchIds().length, 3);
    assert.equal(h.labState.used, 3);
    assert.deepEqual(h.writes.filter(row => row.action === 'placeDecor').map(row => row.uid), [11, 10]);
    assert.deepEqual(h.writes.filter(row => row.action === 'claimDecorReward').map(row => row.slot), [1]);
    assert.equal(h.labAutoState.readLabAutoState(), null, '余额不足不是次数用完，不写暂停状态');
    assert.ok(h.logs.some(args => String(args[1] || '').includes('暂未执行')));

    h.labState.denyQuotes.clear();
    h.clock.now += 10 * 60_000;
    assert.equal(h.routine.getRoutineState().doneToday, false);
    await h.routine.run();
    assert.equal(h.researchIds().length, 6);
    assert.equal(h.labState.used, 6);
    assert.equal(h.labAutoState.readLabAutoState().status, 'exhausted');
});

test('牧场自动化：目标完成后进入休眠并停止查询，其它牧场任务仍可运行，切换参与动物立即恢复', async () => {
    const h = harness({ book: { completeAt: 1 } });
    await h.routine.run();
    assert.deepEqual(h.researchIds(), [60005], '目标达成后不再继续使用剩余次数');
    assert.deepEqual(h.writes.filter(row => row.action === 'placeDecor').map(row => row.uid), [11, 10]);
    const state = h.labAutoState.readLabAutoState();
    assert.equal(state.status, 'goal_complete');
    assert.equal(state.pausedUntilMs, null);
    const before = h.counts();
    await h.routine.run();
    assert.deepEqual(h.counts(), before);
    assert.equal(h.counts().bookCalls, before.bookCalls, '目标已完成/休眠时即使因其它任务进入牧场，也不查询闪耀图鉴');
    assert.equal(h.counts().labCalls, before.labCalls, '目标已完成/休眠时也不查询培育所');

    h.auto.ranch_decor_place = false;
    h.auto.ranch_decor_gift = false;
    assert.equal(h.routine.getRoutineState().doneToday, true);
    assert.equal(h.routine.getRoutineState().nextCheckAt, Infinity);
    h.clock.now += 3 * 86_400_000;
    await h.routine.run();
    assert.equal(h.counts().bookCalls, before.bookCalls, '目标完成后跨天/周刷新也不再查询');

    // 切换参与动物：配置签名变化立即恢复；当前图鉴对新目标尚未完成。
    h.book.complete = false;
    delete h.book.completeAt;
    h.auto.ranch_lab_animals = [60002, 60003];
    h.routine.resetSchedule();
    assert.equal(h.routine.getRoutineState().doneToday, false);
    await h.routine.run();
    assert.equal(h.researchIds().length, 6, '用服务端已用次数继续，不重新从零开始，直到新目标或本周次数耗尽');
    assert.equal(h.labState.used, 6);
});

test('牧场自动化：固定培育模式不读取闪耀图鉴，按指定动物持续培育', async () => {
    const h = harness({ auto: { ranch_lab_plan: 'fixed', ranch_lab_animal: 60004, ranch_decor_place: false, ranch_decor_gift: false } });
    await h.routine.run();
    assert.deepEqual(h.researchIds(), [60004, 60004, 60004, 60004, 60004, 60004]);
    assert.equal(h.counts().bookCalls, 0, '固定培育不依赖闪耀图鉴');
    assert.equal(h.labAutoState.readLabAutoState().status, 'exhausted');
});

test('牧场自动化：新功能开关关闭时不发起培育、放置和领取', async () => {
    const h = harness({ auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false } });
    await h.routine.run();
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.quotes, []);
});

function stockOptions(overrides = {}) {
    return {
        pens: [{ instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 3, animal_count: 1, animals: [], shelves: [] } }],
        items: [
            { id: 67002, count: '2', animalId: 60002, shineCub: true, husbandryType: '窝', locked: false },
            { id: 67005, count: '1', animalId: 60005, shineCub: true, husbandryType: '窝', locked: false },
        ],
        order: [60005, 60002],
        ...overrides,
    };
}

test('牧场自动化：自动放养闪耀幼崽按图鉴顺序占空栏位，不替换已有动物', async () => {
    const stock = stockOptions();
    const h = harness({
        auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: true },
        stock,
    });
    await h.routine.run();
    const places = h.writes.filter(row => row.action === 'place');
    assert.deepEqual(places.map(row => row.itemId), [67005, 67002], '先放图鉴排序靠前的闪耀幼崽');
    assert.deepEqual(places.map(row => row.count), [1, 1]);
    assert.equal(stock.pens[0].ranch.animal_count, 3, '只占原有空位，放满即停');
    assert.equal(h.stockItems.find(item => item.id === 67002).count, '1');
    assert.equal(h.stockItems.find(item => item.id === 67005).count, '0');
    assert.ok(h.logs.some(args => String(args[1] || '').includes('自动放养闪耀幼崽：按图鉴需求顺序放养')), '应输出自动放养日志');
});

test('牧场自动化：自动放养使用真实图鉴排序（传 animalId 而非 itemId），未极曜优先于已满五色极曜', async () => {
    const rawBook = {
        animals: [
            { animalId: 60002, colors: [1, 2, 3, 4, 5].map(colorId => ({ colorId, count: 1, collected: true, tier: 5, score: 100 })) },
            { animalId: 60005, colors: [1, 2, 3, 4, 5].map(colorId => ({ colorId, count: 0, collected: false, tier: 0, score: 0 })) },
        ],
    };
    const stock = stockOptions({
        pens: [{ instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 2, animal_count: 1, animals: [], shelves: [] } }],
        order: undefined,
    });
    const h = harness({
        auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: true },
        stock,
        rawBook,
        useRealRank: true,
    });
    await h.routine.run();
    const places = h.writes.filter(row => row.action === 'place');
    assert.deepEqual(places.map(row => row.itemId), [67005], '鸭已全极曜、火鸡未极曜时应优先放养火鸡闪耀幼崽 67005');
});

test('牧场自动化：自动放养跳过已满栏舍类型继续放养有空位的另一类栏舍', async () => {
    const stock = stockOptions({
        pens: [
            { instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 2, animal_count: 2, animals: [], shelves: [] } },
            { instance_id: '2001', state: 1, module_type: 7, facility_id: 6002001, ranch: { husbandry_type: 2, capacity: 2, animal_count: 0, animals: [], shelves: [] } },
        ],
        items: [
            { id: 67002, count: '1', animalId: 60002, shineCub: true, husbandryType: '窝', locked: false },
            { id: 67004, count: '1', animalId: 60004, shineCub: true, husbandryType: '棚', locked: false },
        ],
        order: [60002, 60004],
    });
    const h = harness({
        auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: true },
        stock,
    });
    await h.routine.run();
    const places = h.writes.filter(row => row.action === 'place');
    assert.deepEqual(places.map(row => ({ ranchId: row.ranchId, itemId: row.itemId, count: row.count })), [{ ranchId: '2001', itemId: 67004, count: 1 }], '窝满时应跳过窝动物继续放养有空位的棚动物');
});

test('牧场自动化：闪耀图鉴异常时自动培育直接跳过不写休眠也不发培育，自动放养降级按品阶放养', async () => {
    const bookError = Object.assign(new Error('闪耀图鉴列表为空'), { code: 'RANCH_RESPONSE_MISMATCH' });
    const stock = stockOptions({
        pens: [{ instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 2, animal_count: 1, animals: [], shelves: [] } }],
        order: undefined,
    });
    const h = harness({
        auto: { ranch_lab_auto: true, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: true },
        stock,
        bookError,
        useRealRank: true,
    });
    await h.routine.run();
    assert.equal(h.researchIds().length, 0, '图鉴异常时不发培育写请求');
    assert.equal(h.labAutoState.readLabAutoState(), null, '图鉴异常时不写休眠状态');
    assert.equal(h.writes.filter(row => row.action === 'place').length, 1, '自动放养在图鉴异常时降级按品阶/等级继续放养');
});

test('牧场自动化：培育所未激活时写入 6h+随机延迟冷却并只记一次日志，激活通知或到期可恢复', async () => {
    const h = harness({
        auto: { ranch_lab_auto: true, ranch_decor_place: false, ranch_decor_gift: false },
        labActive: false,
    });
    await h.routine.run();
    assert.equal(h.researchIds().length, 0);
    assert.equal(h.counts().bookCalls, 0, '培育所未激活时不读取闪耀图鉴');
    const inactiveState = h.labAutoState.readLabAutoState();
    assert.equal(inactiveState.status, 'inactive');
    assert.ok(inactiveState.pausedUntilMs >= h.clock.now + h.labAutoState.LAB_INACTIVE_RETRY_MS + 60_000);
    assert.ok(inactiveState.pausedUntilMs <= h.clock.now + h.labAutoState.LAB_INACTIVE_RETRY_MS + 15 * 60_000);
    const inactiveLogs = h.logs.filter(args => args[2]?.event === 'ranch_lab_inactive');
    assert.equal(inactiveLogs.length, 1, '只记一次未激活日志');

    const routineState = h.routine.getRoutineState();
    assert.equal(routineState.doneToday, true);
    assert.equal(routineState.nextCheckAt, inactiveState.pausedUntilMs);
    const beforeCounts = h.counts();
    await h.routine.run();
    assert.deepEqual(h.counts(), beforeCounts, '冷却期内不再查询培育所');

    // 收到培育所激活通知后立即清除冷却并唤醒。
    assert.equal(h.routine.noteRanchFacilities([{ module_type: 10, facility_id: 8001001, state: 1 }]), true);
    assert.equal(h.labAutoState.readLabAutoState(), null);
    assert.equal(h.routine.getRoutineState().doneToday, false);
    h.labState.active = true;
    await h.routine.run();
    assert.equal(h.researchIds().length, 6, '激活后恢复正常自动培育');
});

test('牧场自动化：自动领取图鉴奖励包含闪耀图鉴，报价变化时只重排闪耀图鉴', async () => {
    const claimableBooks = new Set(['normal', 'shiny']);
    const claimBookOfferChanged = new Set(['shiny']);
    const h = harness({
        auto: {
            ranch_lab_auto: false,
            ranch_decor_place: false,
            ranch_decor_gift: false,
            ranch_reward_enabled: true,
            ranch_illustrated: true,
        },
        claimableBooks,
        claimBookOfferChanged,
    });
    await h.routine.run();
    const quotedKinds = h.quotes.filter(q => q.action === 'claimIllustrated').map(q => q.input.kind);
    assert.deepEqual(quotedKinds, ['normal', 'giant', 'shiny'], '定时核对应覆盖普通、巨大与闪耀三种图鉴');
    assert.deepEqual(h.writes.filter(w => w.action === 'claimIllustrated').map(w => w.kind), ['normal'], '闪耀首次报价变化被跳过，普通图鉴正常领取');

    // 闪耀图鉴报价变化后仍保留待补领标记，下次进入直接重试闪耀图鉴。
    h.clock.now += 30_000;
    await h.routine.run();
    assert.deepEqual(h.writes.filter(w => w.action === 'claimIllustrated').map(w => w.kind), ['normal', 'shiny'], '下一轮应自动重试并完成闪耀图鉴领取');

    // noteBookReward('shiny', true) 可直接触发补领。
    assert.equal(h.routine.noteBookReward('shiny', true), true);
    h.clock.now += 30_000;
    await h.routine.run();
    assert.deepEqual(h.writes.filter(w => w.action === 'claimIllustrated').map(w => w.kind), ['normal', 'shiny', 'shiny']);
});

test('牧场自动化：闪耀幼崽放养只使用空位，没有空位或未开启开关时不动作', async () => {
    const full = stockOptions({ pens: [{ instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 1, animal_count: 1, animals: [], shelves: [] } }] });
    const hFull = harness({ auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: true }, stock: full });
    await hFull.routine.run();
    assert.equal(hFull.writes.filter(row => row.action === 'place').length, 0, '没有空位时不放养');
    assert.equal(hFull.quotes.filter(row => row.action === 'place').length, 0, '不发起放养报价');
    assert.ok(hFull.logs.some(args => String(args[1] || '').includes('栏舍没有空位')), '应提示栏舍没有空位');

    const off = stockOptions();
    const hOff = harness({ auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_shine_stock: false }, stock: off });
    await hOff.routine.run();
    assert.equal(hOff.writes.filter(row => row.action === 'place').length, 0, '开关关闭时不放养');
});

test('牧场自动化：自动放养与普通补栏分工，开启时闪耀幼崽优先且补栏不重复处理，关闭时沿用旧背包优先', async () => {
    const mixed = () => stockOptions({
        pens: [{ instance_id: '1001', state: 1, module_type: 6, facility_id: 60001, ranch: { husbandry_type: 1, capacity: 2, animal_count: 0, animals: [], shelves: [] } }],
        items: [
            { id: 67002, count: '1', animalId: 60002, shineCub: true, husbandryType: '窝', locked: false },
            { id: 60002, count: '1', animalId: 60002, shineCub: false, husbandryType: '窝', locked: false },
        ],
        order: [60002],
    });
    const on = mixed();
    const hOn = harness({
        auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_buy: true, ranch_strategy: 'bag_priority', ranch_shine_stock: true },
        stock: on,
    });
    await hOn.routine.run();
    assert.deepEqual(hOn.writes.filter(row => row.action === 'place').map(row => row.itemId), [67002, 60002], '闪耀幼崽先由图鉴阶段放养，普通幼崽再由背包补栏放养，不重复处理闪耀幼崽');
    assert.equal(on.pens[0].ranch.animal_count, 2);

    const off = mixed();
    const hOff = harness({
        auto: { ranch_lab_auto: false, ranch_decor_place: false, ranch_decor_gift: false, ranch_buy: true, ranch_strategy: 'bag_priority', ranch_shine_stock: false },
        stock: off,
    });
    await hOff.routine.run();
    assert.deepEqual(hOff.writes.filter(row => row.action === 'place').map(row => row.itemId), [60002, 67002], '关闭专用开关时沿用旧的按背包库存放养顺序');
    assert.equal(off.pens[0].ranch.animal_count, 2);
});
