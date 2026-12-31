const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 覆盖本次改动文件：
// core/src/services/restaurant/auto-recipes.ts
// core/src/services/restaurant/auto-budget.ts
// web/src/views/Restaurant.vue

test('core/src/services/restaurant/auto-recipes.ts 遇到 1054209 自动递减试配食材数并在同轮解出启动研发', async t => {
    const recipesId = require.resolve('../dist/services/restaurant/auto-recipes');
    const oldRecipes = require.cache[recipesId];
    delete require.cache[recipesId];
    t.after(() => { if (oldRecipes) require.cache[recipesId] = oldRecipes; else delete require.cache[recipesId]; });
    const { autoResearchRecipes } = require('../dist/services/restaurant/auto-recipes');

    const trialsStore = new Map();
    const guard = {
        isPending: () => false,
        getTrials: id => trialsStore.get(id),
        saveTrials: (id, data) => trialsStore.set(id, JSON.parse(JSON.stringify(data))),
        perform: async (_q, run) => await run(),
    };
    const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const answer = new Set([8, 10]); // 2 种食材
    const sentTrials = [];
    const sentResearches = [];
    const operate = async (action, payload) => {
        if (action === 'trial') {
            sentTrials.push(payload.ingredientIds);
            if (payload.ingredientIds.length !== answer.size) {
                throw Object.assign(new Error('code=1054209 试配食材种类数错误、ID 无效或重复'), { code: 1054209 });
            }
            const slots = payload.ingredientIds.map(id => ({ ingredient_id: id, match: answer.has(id) }));
            const matched = slots.every(s => s.match);
            return {
                trialResult: {
                    recipeId: payload.recipeId,
                    matched,
                    slots,
                    researchCost: matched ? { id: 1034, count: 500 } : null,
                },
            };
        }
        if (action === 'research') {
            sentResearches.push(payload.recipeId);
            return { completed: 1 };
        }
        throw new Error('unexpected action ' + action);
    };
    const snapshot = {
        recipes: [{
            recipeId: 1901005,
            name: '虎皮青椒',
            level: 9,
            status: 1,
            canResearch: true,
            isSide: false,
            proficiency: 0,
            ingredients: pool,
            trialProgress: { failCount: 0, canReveal: false, ingredientIds: [] },
        }],
    };
    const res = await autoResearchRecipes(snapshot, { restaurant_auto_reveal_hint: false }, guard, operate);
    assert.equal(res.changed, true);
    assert.match(res.detail, /研发虎皮青椒\(Lv\.9\)/);
    assert.deepEqual(sentTrials[0], [1, 2, 3, 4], '先试 4 种触发 1054209');
    assert.deepEqual(sentTrials[1], [1, 2, 3], '自动降级试 3 种触发 1054209');
    assert.deepEqual(sentTrials[2], [1, 2], '自动降级试 2 种命中正确槽位数');
    assert.deepEqual(sentResearches, [1901005], '同轮解出 [8, 10] 并立即发起研发');
    assert.equal(trialsStore.get(1901005)?.requiredCount, 2, '持久化记住该菜品只需 2 种食材');
});

test('core/src/services/restaurant/auto-budget.ts 确认清空最后一条待核对记录后解除 paused 暂停状态', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-ack-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const pathsId = require.resolve('../dist/config/runtime-paths');
    const netId = require.resolve('../dist/utils/network');
    const utilsId = require.resolve('../dist/utils/utils');
    const budgetId = require.resolve('../dist/services/restaurant/auto-budget');
    const oldPaths = require.cache[pathsId];
    const oldNet = require.cache[netId];
    const oldUtils = require.cache[utilsId];
    const oldBudget = require.cache[budgetId];
    t.after(() => {
        for (const [id, mod] of [[pathsId, oldPaths], [netId, oldNet], [utilsId, oldUtils], [budgetId, oldBudget]]) {
            if (mod) require.cache[id] = mod; else delete require.cache[id];
        }
    });

    const day = '2026-12-30';
    fs.writeFileSync(path.join(dir, 'restaurant-auto-777.json'), JSON.stringify({
        day,
        spent: 100,
        vouchers: 0,
        diamonds: 0,
        voucherSpent: 0,
        diamondSpent: 0,
        runs: 1,
        lastRunAt: 0,
        lastMessage: '',
        paused: true,
        pending: [{ id: 'p-only', key: 'restock:1:1', label: '补货', amount: 100, currency: 1034, createdAt: 1, message: '待核对' }],
    }));
    require.cache[pathsId] = { id: pathsId, filename: pathsId, loaded: true, exports: { getDataFile: name => path.join(dir, name) } };
    require.cache[netId] = { id: netId, filename: netId, loaded: true, exports: { getUserState: () => ({ gid: '777' }) } };
    require.cache[utilsId] = { id: utilsId, filename: utilsId, loaded: true, exports: { getSystemDateKey: () => day, getServerTimeSec: () => 1800000000 } };
    delete require.cache[budgetId];

    const { makeGuard } = require('../dist/services/restaurant/auto-budget');
    const guard = makeGuard({}, null);
    assert.equal(guard.report().paused, true);
    const after = guard.acknowledge('p-only');
    assert.equal(after.pending.length, 0);
    assert.equal(after.paused, false, '待核对记录清空后应恢复允许付费操作');
});

test('web/src/views/Restaurant.vue 浅色模式不出现自引用 CSS 变量导致弹窗背景透明', () => {
    const vuePath = path.resolve(__dirname, '../../web/src/views/Restaurant.vue');
    const source = fs.readFileSync(vuePath, 'utf8');
    assert.doesNotMatch(source, /--rest-card\s*:\s*var\(--rest-card\)/, '--rest-card 不能自引用导致浅色背景退化为透明');
    assert.doesNotMatch(source, /--rest-orange-soft\s*:\s*var\(--rest-orange-soft\)/, '--rest-orange-soft 不能自引用');
    assert.match(source, /--rest-card\s*:\s*(#fffdf7|var\(--surface-[12]\))\s*;/);
    assert.match(source, /--rest-orange-soft\s*:\s*(#fff1dc|color-mix\([^;]+\))\s*;/);
});

test('core/src/services/restaurant/auto-recipes.ts 兼容 Long low/high 报价与 int64 ingredient_id 并在试配超 5 次后继续组合命中', async t => {
    const { autoResearchRecipes } = require('../dist/services/restaurant/auto-recipes');
    const trialsStore = new Map();
    // 模拟旧策略已经失败 6 次、命中了食材 2 但还未匹配成功的历史
    trialsStore.set(1903006, { failed: [[1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8]], matches: [], requiredCount: 2, lastTrialAt: 1 });
    const guard = {
        isPending: () => false,
        getTrials: id => trialsStore.get(id),
        saveTrials: (id, data) => trialsStore.set(id, JSON.parse(JSON.stringify(data))),
        perform: async (q, run) => {
            assert.equal(q.amount, 8800, 'Long low/high 报价应被解析为具体数字 8800');
            return await run();
        },
    };
    let triedBad = 0;
    const sentResearches = [];
    const operate = async (action, payload) => {
        if (action === 'trial') {
            const ids = payload.ingredientIds;
            const ans = new Set([2, 6]);
            const matched = ids.length === 2 && ids.every(x => ans.has(x));
            if (!matched) triedBad++;
            return {
                trialResult: {
                    recipeId: payload.recipeId,
                    matched,
                    slots: ids.map(id => ({ ingredient_id: { low: id, high: 0 }, match: ans.has(id) })),
                    researchCost: matched ? { mutant_types: [], id: { low: 1034, high: 0 }, count: { low: 8800, high: 0 } } : null,
                },
            };
        }
        if (action === 'research') {
            sentResearches.push(payload.recipeId);
            return { completed: 1, costs: [{ itemId: 1034, amount: 8800 }] };
        }
        throw new Error('unexpected action ' + action);
    };
    const snapshot = {
        recipes: [{
            recipeId: 1903006, name: '广式萝卜糕', level: 11, status: 1, canResearch: true, isSide: false, proficiency: 0,
            ingredients: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
            trialProgress: { failCount: 6, canReveal: false, ingredientIds: [3, 4] },
        }],
    };
    const res = await autoResearchRecipes(snapshot, { restaurant_auto_reveal_hint: false }, guard, operate);
    assert.equal(res.changed, true);
    assert.match(res.detail, /研发广式萝卜糕\(Lv\.11\)/);
    assert.ok(triedBad > 5, `历史失败已超 5 次仍应继续试配直到命中（本次额外失败 ${triedBad} 次）`);
    assert.deepEqual(sentResearches, [1903006]);
});
