const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ranch-lab-auto-pure-'));
process.env.FARM_DATA_DIR = tempDataDir;
process.env.FARM_ACCOUNT_ID = 'pure-lab-test';

const {
    RANCH_AUTOMATION_DEFAULTS,
    RANCH_LAB_PLANS,
    RANCH_LAB_COUPON_LIMIT_MAX,
    RANCH_LAB_ANIMAL_OPTIONS,
    RANCH_ANIMAL_OPTIONS,
    normalizeRanchSetting,
} = require('../dist/config/ranch-automation');
const { normalizeAccountConfig, DEFAULT_ACCOUNT_CONFIG } = require('../dist/config/account-config-rules');
const lab = require('../dist/services/ranch/lab');
const labAutoState = require('../dist/services/ranch/lab-auto-state');
const transport = require('../dist/services/ranch/transport');

const CATALOG = [60002, 60003, 60004, 60005];
const IDS = { duck: 60002, goose: 60003, rabbit: 60004, turkey: 60005 };

function makeBook(spec = {}) {
    return {
        animals: CATALOG.map(id => {
            const row = spec[id] || {};
            return {
                animalId: id,
                colors: [1, 2, 3, 4, 5].map(colorId => {
                    const index = colorId - 1;
                    const tier = row.tiers?.[index] ?? 0;
                    const count = row.counts?.[index] ?? (tier > 0 ? 1 : 0);
                    return {
                        colorId,
                        count,
                        collected: count > 0 || tier > 0,
                        tier,
                        score: row.scores?.[index] ?? 0,
                    };
                }),
            };
        }),
    };
}

const maxed = (tier = 5) => ({ tiers: [tier, tier, tier, tier, tier] });

function select(auto, level = 99, book = makeBook()) {
    return lab.selectLabAutoAnimal(auto, lab.labAnimals(undefined, level), book);
}

function rawWithLab() {
    return { cells: { facilities: [{ module_type: 10, facility_id: 8001001, state: 1 }] } };
}

function labReply(freeUsed, paidUsed) {
    return { info: [{ field_1: freeUsed, field_2: 3, field_3: paidUsed, field_4: 3, field_5: 30, reset_time_ms: 1797782400000 }] };
}

test.after(() => fs.rmSync(tempDataDir, { recursive: true, force: true }));

test('培育配置默认值、枚举/动物/点券上限校验与配置归一化', () => {
    assert.deepEqual([...RANCH_LAB_PLANS], ['illustrated', 'fixed']);
    assert.equal(RANCH_LAB_COUPON_LIMIT_MAX, 3);
    assert.deepEqual(RANCH_LAB_ANIMAL_OPTIONS.map(row => row.value), CATALOG);
    assert.deepEqual(RANCH_ANIMAL_OPTIONS.filter(row => row.shine).map(row => row.value), CATALOG);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_auto, false);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_allow_coupon, false);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_coupon_limit, 3);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_plan, 'illustrated');
    assert.deepEqual(RANCH_AUTOMATION_DEFAULTS.ranch_lab_animals, []);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_lab_animal, 0);
    assert.equal(RANCH_AUTOMATION_DEFAULTS.ranch_shine_stock, false);

    for (const plan of RANCH_LAB_PLANS) assert.equal(normalizeRanchSetting('ranch_lab_plan', plan), plan);
    assert.deepEqual(normalizeRanchSetting('ranch_lab_animals', [60005, 60002, 60005]), [60002, 60005]);
    assert.deepEqual(normalizeRanchSetting('ranch_lab_animals', []), []);
    assert.equal(normalizeRanchSetting('ranch_lab_animal', 60004), 60004);
    assert.equal(normalizeRanchSetting('ranch_lab_animal', 0), 0);
    for (const limit of [0, 1, 2, 3]) assert.equal(normalizeRanchSetting('ranch_lab_coupon_limit', limit), limit);
    for (const bad of ['balance', '', null, 1]) assert.throws(() => normalizeRanchSetting('ranch_lab_plan', bad), /自动培育方案/);
    for (const bad of [[60001], [99999], '60002', null]) assert.throws(() => normalizeRanchSetting('ranch_lab_animals', bad), /可培育的闪耀动物/);
    for (const bad of [60001, 99999, -1, 1.5, 'x']) assert.throws(() => normalizeRanchSetting('ranch_lab_animal', bad), /可培育的闪耀动物/);
    for (const bad of [-1, 4, 1.5, 'x']) assert.throws(() => normalizeRanchSetting('ranch_lab_coupon_limit', bad), /点券培育次数上限/);
    assert.equal(normalizeRanchSetting('ranch_lab_allow_coupon', true), true);

    const migrated = normalizeAccountConfig({ automation: { ranch_lab_auto: true, ranch_lab_animals: [60005] } }, DEFAULT_ACCOUNT_CONFIG, 'stored');
    assert.equal(migrated.automation.ranch_lab_auto, true, '旧配置已有自动培育开关继续保留');
    assert.equal(migrated.automation.ranch_lab_allow_coupon, false, '旧配置默认不允许点券');
    assert.equal(migrated.automation.ranch_lab_coupon_limit, 3);
    migrated.automation.ranch_lab_animals.push(60002);
    assert.deepEqual(DEFAULT_ACCOUNT_CONFIG.automation.ranch_lab_animals, [], '数组配置不能共享引用');
});

test('闪耀图鉴归一化与极曜目标判据：未收集按 0 档、只选已勾选动物', () => {
    const empty = lab.normalizeShineColors({});
    assert.equal(empty.length, 5);
    assert.ok(empty.every(color => color.collected === false && color.tier === 0 && color.score === 0));

    const book = makeBook({ 60002: maxed(5), 60003: maxed(4), 60004: maxed(5), 60005: maxed(5) });
    assert.equal(lab.isAnimalBookComplete(lab.bookColorsForAnimal(book, 60002)), true);
    assert.equal(lab.isAnimalBookComplete(lab.bookColorsForAnimal(book, 60003)), false);
    assert.equal(lab.isLabBookTargetComplete({ ranch_lab_animals: [] }, book, CATALOG), false, '有一只未极曜不能完成全部');
    assert.equal(lab.isLabBookTargetComplete({ ranch_lab_animals: [60002, 60004, 60005] }, book, CATALOG), true, '只看勾选动物');
    assert.equal(lab.isLabBookTargetComplete({ ranch_lab_animals: [60003] }, book, CATALOG), false);
    const missing = makeBook({});
    assert.equal(lab.isLabBookTargetComplete({ ranch_lab_animals: [60002] }, missing, CATALOG), false, '图鉴缺失不能当完成');
});

test('选种：优先最低成色最低、离极曜差距最大，同分先低品阶低费用，支持勾选子集', () => {
    const auto = { ranch_lab_plan: 'illustrated', ranch_lab_animals: [] };
    const emptyBook = makeBook();
    assert.equal(select(auto, 99, emptyBook).target.id, IDS.duck, '全未收集时先选低品阶低费用');

    const book = makeBook({
        60002: maxed(3),
        60003: maxed(2),
        60004: maxed(3),
        60005: maxed(3),
    });
    assert.equal(select(auto, 99, book).target.id, IDS.goose, '最低成色更低者优先');

    const gapBook = makeBook({
        60002: { tiers: [2, 2, 2, 2, 2] },
        60003: { tiers: [2, 2, 2, 2, 5] },
        60004: maxed(5),
        60005: maxed(5),
    });
    assert.equal(select(auto, 99, gapBook).target.id, IDS.duck, '最低成色相同则总差距大的优先');

    assert.equal(select({ ...auto, ranch_lab_animals: [60003] }, 99, gapBook).target.id, IDS.goose, '勾选子集只选已勾选动物');
    const locked = lab.selectLabAutoAnimal({ ...auto, ranch_lab_animals: [60005] }, lab.labAnimals(undefined, 10), makeBook());
    assert.equal(locked.target, null);
    assert.match(locked.reason, /未解锁/);
    assert.equal(lab.selectLabAutoAnimal({ ...auto, ranch_lab_animals: [60005] }, lab.labAnimals(undefined, 99), makeBook({ 60005: maxed(5) })).goalComplete, true);
    assert.equal(lab.selectLabAutoAnimal(auto, lab.labAnimals(undefined, 99), null).target, null, '图鉴尚未读取时不盲选');
});

test('选种：固定培育模式只认可指定动物，不依赖闪耀图鉴', () => {
    const fixed = { ranch_lab_plan: 'fixed', ranch_lab_animal: 60004 };
    assert.equal(lab.selectLabAutoAnimal(fixed, lab.labAnimals(undefined, 99), null).target.id, 60004);
    assert.equal(lab.selectLabAutoAnimal({ ...fixed, ranch_lab_animal: 0 }, lab.labAnimals(undefined, 99), null).target, null);
    assert.match(lab.selectLabAutoAnimal({ ...fixed, ranch_lab_animal: 60004 }, lab.labAnimals(undefined, 5), null).reason, /未解锁/);
});

test('选种：收获结果未达极曜或档位较低时不会完成目标，下一轮仍继续培育该动物', () => {
    const auto = { ranch_lab_plan: 'illustrated', ranch_lab_animals: [60002] };
    const partial = makeBook({ 60002: { tiers: [5, 5, 5, 5, 4] } });
    assert.equal(lab.isLabBookTargetComplete(auto, partial, CATALOG), false, '四格极曜 + 一格璀璨不能算完成');
    assert.equal(select(auto, 99, partial).target.id, 60002, '仍有未极曜色系时继续选该动物');
    const low = makeBook({ 60002: { tiers: [5, 5, 5, 5, 1] } });
    assert.equal(lab.isLabBookTargetComplete(auto, low, CATALOG), false, '新结果档位更低时图鉴最高档位仍不足极曜');
    assert.equal(select(auto, 99, low).target.id, 60002);
    const complete = makeBook({ 60002: maxed(5) });
    assert.equal(lab.isLabBookTargetComplete(auto, complete, CATALOG), true);
    assert.equal(lab.selectLabAutoAnimal(auto, lab.labAnimals(undefined, 99), complete).goalComplete, true);
});

test('培育报价：点券开关与每周上限在报价层硬性拦截，手工培育保持原行为', async () => {
    const originalRpc = transport.rpc;
    const labPath = require.resolve('../dist/services/ranch/lab');
    const previousLabModule = require.cache[labPath];
    let reply = labReply(0, 0);
    transport.rpc = async route => {
        assert.equal(route, 'lab');
        return reply;
    };
    delete require.cache[labPath];
    const freshLab = require(labPath);
    try {
        // 松果次数未用完：关闭点券仍正常使用松果，并额外扣金券。
        const freePlan = await freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: false, couponLimit: 3 });
        assert.deepEqual(freePlan.costItems.map(item => Number(item.id)), [1008, 1007]);
        assert.equal(freePlan.marker.usesCoupon, false);

        // 松果用完：关闭点券时拒绝；打开后按点券报价。
        reply = labReply(3, 0);
        await assert.rejects(() => freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: false, couponLimit: 3 }), error => error.code === 'RANCH_STATE_CHANGED');
        const paidPlan = await freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: true, couponLimit: 1 });
        assert.deepEqual(paidPlan.costItems.map(item => Number(item.id)), [1002, 1007]);
        assert.equal(Number(paidPlan.costItems[0].count), 30);
        assert.equal(paidPlan.marker.usesCoupon, true);
        assert.equal(paidPlan.marker.paidUsed, 0);

        // 已达到每周点券上限：即使仍有点券次数也拒绝。
        reply = labReply(3, 1);
        await assert.rejects(() => freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: true, couponLimit: 1 }), error => error.code === 'RANCH_STATE_CHANGED');
        const allowed = await freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: true, couponLimit: 2 });
        assert.equal(allowed.marker.usesCoupon, true);

        // 上限 0 等于不用点券。
        await assert.rejects(() => freshLab.prepareResearch(rawWithLab(), 60002, { allowCoupon: true, couponLimit: 0 }), error => error.code === 'RANCH_STATE_CHANGED');

        // 手工培育不传 options：保持页面可见报价，可在松果用完后使用点券。
        reply = labReply(3, 0);
        const manual = await freshLab.prepareResearch(rawWithLab(), 60002);
        assert.deepEqual(manual.costItems.map(item => Number(item.id)), [1002, 1007]);
        assert.equal(manual.marker.usesCoupon, true);
    } finally {
        transport.rpc = originalRpc;
        delete require.cache[labPath];
        if (previousLabModule) require.cache[labPath] = previousLabModule;
    }
});

test('休眠状态：签名、随机延迟、重置时间/6小时兜底、按账号落盘与界面状态', () => {
    const base = { ...RANCH_AUTOMATION_DEFAULTS, ranch_lab_auto: true, ranch_own_enabled: true };
    const sig = labAutoState.getLabConfigSignature(base, CATALOG);
    assert.equal(sig, labAutoState.getLabConfigSignature({ ...base, ranch_check_minutes: 30 }, CATALOG), '无关巡查间隔不改变签名');
    assert.notEqual(sig, labAutoState.getLabConfigSignature({ ...base, ranch_lab_animals: [60002] }, CATALOG));
    assert.notEqual(sig, labAutoState.getLabConfigSignature({ ...base, ranch_lab_allow_coupon: true }, CATALOG));
    assert.notEqual(sig, labAutoState.getLabConfigSignature({ ...base, ranch_lab_coupon_limit: 1 }, CATALOG));
    assert.notEqual(sig, labAutoState.getLabConfigSignature({ ...base, ranch_lab_plan: 'fixed' }, CATALOG));
    assert.notEqual(sig, labAutoState.getLabConfigSignature({ ...base, ranch_lab_animal: 60005 }, CATALOG));
    assert.notEqual(sig, labAutoState.getLabConfigSignature(base, [...CATALOG, 60006]));

    assert.equal(labAutoState.randomLabJitterMs(() => 0), 60_000);
    assert.equal(labAutoState.randomLabJitterMs(() => 1), 15 * 60_000);
    const now = Date.parse('2026-12-27T00:00:00+08:00');
    const resetMs = now + 2 * 3_600_000;
    const exhausted = labAutoState.buildLabPauseState({ auto: base, catalogIds: CATALOG, status: 'exhausted', nowMs: now, serverNowMs: now, resetTimeMs: resetMs, jitterMs: 120_000 });
    assert.equal(exhausted.pausedUntilMs, resetMs + 120_000);
    assert.equal(exhausted.resetAtMs, resetMs);
    const missing = labAutoState.buildLabPauseState({ auto: base, catalogIds: CATALOG, status: 'exhausted', nowMs: now, serverNowMs: now, resetTimeMs: 0, jitterMs: 0 });
    assert.equal(missing.pausedUntilMs, now + 6 * 3_600_000);
    assert.equal(missing.resetAtMs, null);
    const goal = labAutoState.buildLabPauseState({ auto: base, catalogIds: CATALOG, status: 'goal_complete', nowMs: now });
    assert.equal(goal.pausedUntilMs, null);

    const file = labAutoState.getLabAutoStateFile();
    labAutoState.clearLabAutoState(file);
    labAutoState.writeLabAutoState(exhausted, file);
    assert.deepEqual(labAutoState.readLabAutoState(file), exhausted);
    const pause = labAutoState.getLabAutoPauseInfo(base, { nowMs: now, catalogIds: CATALOG, stateFile: file });
    assert.equal(pause.paused, true);
    assert.equal(pause.status, 'exhausted');
    assert.equal(labAutoState.getLabAutoPauseInfo(base, { nowMs: resetMs + 120_000, catalogIds: CATALOG, stateFile: file }).paused, false, '到点后恢复');
    assert.equal(labAutoState.getLabAutoPauseInfo({ ...base, ranch_own_enabled: false }, { nowMs: now, catalogIds: CATALOG, stateFile: file }).paused, false, '总开关关闭不算暂停待办');
    assert.equal(labAutoState.getLabAutoPauseInfo({ ...base, ranch_lab_allow_coupon: true }, { nowMs: now, catalogIds: CATALOG, stateFile: file }).paused, false, '配置签名变化立即失效');
    labAutoState.writeLabAutoState(goal, file);
    assert.equal(labAutoState.describeLabAutoState(base, { nowMs: now + 30 * 86_400_000, catalogIds: CATALOG, stateFile: file }).status, 'goal_complete');

    // 未激活冷却状态：非永久休眠，6 小时 + 随机延迟，支持到期恢复与配置变更失效。
    const inactive = labAutoState.buildLabPauseState({ auto: base, catalogIds: CATALOG, status: 'inactive', nowMs: now, jitterMs: 90_000 });
    assert.equal(inactive.status, 'inactive');
    assert.equal(inactive.pausedUntilMs, now + labAutoState.LAB_INACTIVE_RETRY_MS + 90_000);
    assert.equal(inactive.resetAtMs, null);
    labAutoState.writeLabAutoState(inactive, file);
    assert.deepEqual(labAutoState.readLabAutoState(file), inactive);
    const inactivePause = labAutoState.getLabAutoPauseInfo(base, { nowMs: now, catalogIds: CATALOG, stateFile: file });
    assert.equal(inactivePause.paused, true);
    assert.equal(inactivePause.status, 'inactive');
    assert.equal(labAutoState.describeLabAutoState(base, { nowMs: now, catalogIds: CATALOG, stateFile: file }).status, 'inactive');
    assert.equal(labAutoState.getLabAutoPauseInfo(base, { nowMs: inactive.pausedUntilMs, catalogIds: CATALOG, stateFile: file }).paused, false, '未激活冷却到期后恢复');
    assert.equal(labAutoState.getLabAutoPauseInfo({ ...base, ranch_lab_plan: 'fixed' }, { nowMs: now, catalogIds: CATALOG, stateFile: file }).paused, false, '修改配置后立即失效');

    labAutoState.clearLabAutoState(file);
    assert.equal(labAutoState.describeLabAutoState({ ...base, ranch_lab_allow_coupon: false }, { nowMs: now, catalogIds: CATALOG, stateFile: labAutoState.getLabAutoStateFile('another') }).status, 'active');
    assert.equal(labAutoState.describeLabAutoState({ ...base, ranch_own_enabled: false }, { nowMs: now, catalogIds: CATALOG }).status, 'disabled');
    assert.equal(labAutoState.describeLabAutoState({ ...base, ranch_lab_auto: false }, { nowMs: now, catalogIds: CATALOG }).status, 'off');
});

test('闪耀图鉴结构校验：空列表、非数组列表或缺少可识别动物条目时抛出 RANCH_RESPONSE_MISMATCH', async () => {
    // 静态契约引用：覆盖 core/src/services/ranch/lab-auto-state.ts 与 core/src/services/ranch/book.ts
    assert.ok(fs.readFileSync(path.resolve(__dirname, '../src/services/ranch/lab-auto-state.ts'), 'utf8').includes('LAB_INACTIVE_RETRY_MS'));
    const originalRpc = transport.rpc;
    const bookPath = require.resolve('../dist/services/ranch/book');
    const previousBookModule = require.cache[bookPath];
    const duckFruitId = Number(require('../dist/services/ranch/model').animalMap.get(60002).product_item.id);
    let reply = { type: 102, list: [] };
    transport.rpc = async route => {
        assert.equal(route, 'book');
        return reply;
    };
    delete require.cache[bookPath];
    const freshBook = require(bookPath);
    try {
        reply = { type: 102, list: null };
        await assert.rejects(() => freshBook.getShinyBook(), err => err.code === 'RANCH_RESPONSE_MISMATCH');

        reply = { type: 102, list: [] };
        await assert.rejects(() => freshBook.getShinyBook(), err => err.code === 'RANCH_RESPONSE_MISMATCH');

        reply = { type: 102, list: [{ fruit_id: 999999, shine: { colors: [] } }] };
        await assert.rejects(() => freshBook.getShinyBook(), err => err.code === 'RANCH_RESPONSE_MISMATCH');

        reply = { type: 102, list: [{ fruit_id: duckFruitId, shine: { colors: [{ color: 1, count: 1, tier: 5, score: 100 }] } }] };
        const valid = await freshBook.getShinyBook();
        assert.ok(valid.animals.length >= 1);
        assert.ok(valid.animals.some(entry => entry.animalId === 60002));
    } finally {
        transport.rpc = originalRpc;
        delete require.cache[bookPath];
        if (previousBookModule) require.cache[bookPath] = previousBookModule;
    }
});
