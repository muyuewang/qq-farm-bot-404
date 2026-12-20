const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createLoginBudget,
    loginBudget,
    DEFAULT_LOGIN_BUDGET,
    DEFAULT_LOGIN_WINDOW_MS,
    MAX_TRACKED_ACCOUNTS,
} = require('../dist/services/wx-login/appstore2/login-budget');

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

test('应用宝2登录预算：默认 10 分钟最多 3 次完整握手', () => {
    assert.equal(DEFAULT_LOGIN_BUDGET, 3);
    assert.equal(DEFAULT_LOGIN_WINDOW_MS, 10 * MINUTE);
    assert.equal(loginBudget.limit, DEFAULT_LOGIN_BUDGET);
    assert.equal(loginBudget.windowMs, DEFAULT_LOGIN_WINDOW_MS);

    const budget = createLoginBudget();
    assert.deepEqual(budget.take('a', NOW), { allowed: true, used: 1, retryAfterMs: 0 });
    assert.deepEqual(budget.take('a', NOW + MINUTE), { allowed: true, used: 2, retryAfterMs: 0 });
    assert.deepEqual(budget.take('a', NOW + 2 * MINUTE), { allowed: true, used: 3, retryAfterMs: 0 });
    assert.deepEqual(
        budget.take('a', NOW + 3 * MINUTE),
        { allowed: false, used: 3, retryAfterMs: 7 * MINUTE },
        '最早一次在 3 分钟后滑出 10 分钟窗口',
    );
});

test('应用宝2登录预算：滑动窗口在最早记录到期时恢复一次，不按自然整点清零', () => {
    const budget = createLoginBudget();
    budget.take('a', NOW);
    budget.take('a', NOW + MINUTE);
    budget.take('a', NOW + 2 * MINUTE);
    assert.equal(budget.take('a', NOW + 5 * MINUTE).allowed, false);
    assert.deepEqual(budget.take('a', NOW + 10 * MINUTE), { allowed: true, used: 3, retryAfterMs: 0 });
    assert.equal(budget.take('a', NOW + 10 * MINUTE + 1).allowed, false, '窗口内仍有三条记录');
    assert.equal(budget.peek('a', NOW + 10.5 * MINUTE).retryAfterMs, 30_000, '第二次占用的记录在 11 分钟时滑出');
    assert.deepEqual(budget.take('a', NOW + 11 * MINUTE), { allowed: true, used: 3, retryAfterMs: 0 });
});

test('应用宝2登录预算：账号间互不影响，peek 只看不占额度', () => {
    const budget = createLoginBudget();
    budget.take('a', NOW);
    budget.take('a', NOW);
    budget.take('a', NOW);
    assert.deepEqual(budget.peek('a', NOW), { allowed: false, used: 3, retryAfterMs: 10 * MINUTE });
    assert.deepEqual(budget.peek('a', NOW), { allowed: false, used: 3, retryAfterMs: 10 * MINUTE }, 'peek 不改变窗口');
    assert.deepEqual(budget.peek('b', NOW), { allowed: true, used: 0, retryAfterMs: 0 });
    assert.deepEqual(budget.take('b', NOW), { allowed: true, used: 1, retryAfterMs: 0 });
    assert.equal(budget.peek('a', NOW).used, 3, '其他账号的占用不影响本账号');
    assert.equal(budget.peek('b', NOW).used, 1);
});

test('应用宝2登录预算：limit 非正数时关闭限制，reset 清空所有窗口', () => {
    for (const limit of [0, -1]) {
        const unlimited = createLoginBudget(limit);
        for (let i = 0; i < 20; i++) {
            assert.deepEqual(unlimited.take('a', NOW + i), { allowed: true, used: 0, retryAfterMs: 0 });
        }
        assert.deepEqual(unlimited.peek('a', NOW), { allowed: true, used: 0, retryAfterMs: 0 });
    }

    const budget = createLoginBudget();
    budget.take('a', NOW);
    budget.take('b', NOW);
    budget.reset();
    assert.deepEqual(budget.peek('a', NOW), { allowed: true, used: 0, retryAfterMs: 0 });
    assert.deepEqual(budget.peek('b', NOW), { allowed: true, used: 0, retryAfterMs: 0 });
});

test('应用宝2登录预算：自定义窗口与独立实例', () => {
    const first = createLoginBudget(1, MINUTE);
    const second = createLoginBudget(1, MINUTE);
    assert.equal(first.take('a', NOW).allowed, true);
    assert.equal(first.take('a', NOW + 30_000).allowed, false);
    assert.equal(first.take('a', NOW + MINUTE).allowed, true, '窗口从记录时刻起算');
    assert.equal(second.take('a', NOW).allowed, true, '不同实例的状态互不共享');
    assert.equal(second.peek('a', NOW).used, 1);
});

test('应用宝2登录预算：账号追踪表达到上限后清空，不会无界增长', () => {
    const budget = createLoginBudget(3, 10 * MINUTE);
    for (let i = 0; i < MAX_TRACKED_ACCOUNTS; i++) {
        const result = budget.take(`acct-${i}`, NOW);
        assert.equal(result.used, 1);
    }
    assert.equal(budget.peek('acct-0', NOW).used, 1);
    assert.deepEqual(budget.take('overflow', NOW), { allowed: true, used: 1, retryAfterMs: 0 });
    assert.deepEqual(
        budget.peek('acct-0', NOW),
        { allowed: true, used: 0, retryAfterMs: 0 },
        '达到上限时整表清空后重新计数',
    );
});
