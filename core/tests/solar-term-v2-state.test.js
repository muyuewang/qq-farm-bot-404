// Issue #72 讨论里暴露的另一个问题：节令小札把「已在游戏里领过」的节令显示成「暂不可领取」。
// 旧接口 GetSolarTerms 的 status 只有 2=可领取 被确证，其余取值没有语义；现行客户端用的是 V2，
// 同一个节令 id 上带 window_status 与 direct_claimed。本测试覆盖两者的合并规则。
//
// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/services/activity-center/solar-term-state.ts
//   core/src/services/activity-center/stellar.ts
//   web/src/utils/activity-center.ts
//   web/src/stores/activity.ts
//   web/src/components/activity/HeluSolarTermsPanel.vue
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    buildSolarTermV2Index,
    applySolarTermV2State,
} = require('../dist/services/activity-center/solar-term-state');

function readSource(relativePath) {
    return fs.readFileSync(path.join(__dirname, '..', '..', relativePath), 'utf8');
}

function v1Term(overrides = {}) {
    return {
        id: '405',
        name: '大雪',
        statusCode: '1',
        canClaim: false,
        claimed: false,
        stateSource: 'protocol-v1',
        startTime: '1796601600',
        endTime: '1797206399',
        rewards: [],
        ...overrides,
    };
}

test('V2 说窗口开放且未领取时，V1 的 status 不再是否决项', () => {
    const index = buildSolarTermV2Index([{ id: 405, canClaim: true, directClaimed: false }]);
    const term = applySolarTermV2State(v1Term(), index);
    assert.equal(term.canClaim, true);
    assert.equal(term.claimed, false);
    assert.equal(term.stateSource, 'protocol-v2');
});

test('V2 的 direct_claimed 直接映射为已领取', () => {
    const index = buildSolarTermV2Index([{ id: 405, canClaim: false, directClaimed: true }]);
    const term = applySolarTermV2State(v1Term(), index);
    assert.equal(term.canClaim, false);
    assert.equal(term.claimed, true);
});

test('V1 的可领取结论在 V2 缺该节令时保持不变', () => {
    const index = buildSolarTermV2Index([{ id: 409, canClaim: true, directClaimed: false }]);
    const term = applySolarTermV2State(v1Term({ statusCode: '2', canClaim: true }), index);
    assert.equal(term.canClaim, true);
    assert.equal(term.claimed, false);
    assert.equal(term.stateSource, 'protocol-v1');
});

test('V2 查询失败（null）时不覆盖，也不补默认值', () => {
    const term = applySolarTermV2State(v1Term(), null);
    assert.equal(term.canClaim, false);
    assert.equal(term.claimed, false);
    assert.equal(term.stateSource, 'protocol-v1');
});

test('索引构建忽略非法 id，缺失 claimed 按未领取处理', () => {
    const index = buildSolarTermV2Index([
        null,
        { id: 0 },
        { id: 'abc' },
        { id: 403 },
        { id: '404', canClaim: true },
    ]);
    assert.equal(index.size, 2);
    assert.deepEqual(index.get(403), { canClaim: false, claimed: false });
    assert.deepEqual(index.get(404), { canClaim: true, claimed: false });
    assert.equal(buildSolarTermV2Index(undefined).size, 0);
});

test('stellar 用 V2 校准节令列表，并在领取前先挡「已领取」', () => {
    const stellar = readSource(path.join('core', 'src', 'services', 'activity-center', 'stellar.ts'));
    assert.match(stellar, /\.map\(\(term: any\) => applySolarTermV2State\(term, v2States\)\)/);
    assert.match(stellar, /if \(v2State\.claimed\) throw new Error\('该节令奖励已领取'\);/);
    // V1 说不清但 V2 说可领取时，领取走 V2 接口，不再一律拒绝。
    assert.match(stellar, /operateSolarCalendar\('claim', \{ id: Number\(termId\) \}\)/);
});

test('前端把 claimed 映射成「已领取」，且排在时间判断之后', () => {
    const util = readSource(path.join('web', 'src', 'utils', 'activity-center.ts'));
    assert.match(util, /claimed: term\.claimed === true/);
    const label = util.slice(util.indexOf('function solarStatusLabel'));
    const body = label.slice(0, label.indexOf('\n}'));
    assert.ok(body.indexOf("return '已结束'") < body.indexOf("return '已领取'"), '已结束应先于已领取');
    assert.ok(body.indexOf("return '已领取'") < body.indexOf("return '暂不可领取'"));
});
