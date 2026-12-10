const test = require('node:test');
const assert = require('node:assert/strict');

const {
    planGoldenBugTargets,
} = require('../dist/services/friend/golden-bug');

const BASE = { inventoryCount: 10, keepCount: 0, roundLimit: 24 };

test('可用数量 = 背包 - 保留，保留数把道具锁在背包里', () => {
    const canPutBug = [1, 2, 3, 4, 5, 6, 7, 8];
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, keepCount: 0 }), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, keepCount: 6 }), [1, 2, 3, 4]);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, keepCount: 10 }), [], '全保留时一个都不放');
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, keepCount: 99 }), [], '保留数超过库存不能算成负数可放');
});

test('单轮上限与可放地块数取最小，不会越界放', () => {
    assert.deepEqual(
        planGoldenBugTargets({ ...BASE, canPutBug: [11, 12, 13, 14, 15], inventoryCount: 100, roundLimit: 2 }),
        [11, 12],
    );
    assert.deepEqual(
        planGoldenBugTargets({ ...BASE, canPutBug: [21, 22], inventoryCount: 100, roundLimit: 24 }),
        [21, 22],
        '地块比上限少时以地块数为准',
    );
    assert.deepEqual(
        planGoldenBugTargets({ ...BASE, canPutBug: [31, 32, 33], inventoryCount: 2, roundLimit: 24 }),
        [31, 32],
        '库存不足时以库存为准',
    );
});

test('库存未知或为空一律不放，不做猜测', () => {
    const canPutBug = [1, 2, 3];
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, inventoryCount: -1 }), [], '背包读取失败视为不可放');
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, inventoryCount: 0 }), []);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug: [] }), []);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, inventoryCount: Number.NaN }), []);
});

test('单轮上限非法时按 1 处理，不会因为 0 或负数把整轮锁死', () => {
    const canPutBug = [7, 8, 9];
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, roundLimit: 0 }), [7]);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, roundLimit: -5 }), [7]);
    assert.deepEqual(planGoldenBugTargets({ ...BASE, canPutBug, roundLimit: Number.NaN }), [7]);
});
