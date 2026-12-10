const test = require('node:test');
const assert = require('node:assert/strict');

const { pickSolarQuizTargets } = require('../dist/services/activity-center/solar-term-quiz');

// 节令答题每天一次、答错当天作废，所以「能不能答」必须是可逐条核对的显式条件。
test('题目、选项、答案都对得上才提交，答案索引跟着选项走', () => {
    const { targets, skipped } = pickSolarQuizTargets([{
        id: 405,
        name: '大雪',
        canAnswer: true,
        question: '大雪是二十四节气中的第几个？',
        options: ['A.第一个', 'B.第二个', 'C.第三个', 'D.最后一个'],
        answerIndex: 3,
        wrongOptions: [],
    }]);
    assert.deepEqual(skipped, []);
    assert.deepEqual(targets, [{
        id: 405,
        name: '大雪',
        question: '大雪是二十四节气中的第几个？',
        optionIndex: 3,
    }]);
});

test('今天已经答过或窗口没开时一个都不选', () => {
    const base = {
        id: 405,
        name: '大雪',
        question: '题目',
        options: ['A', 'B'],
        answerIndex: 0,
    };
    assert.deepEqual(pickSolarQuizTargets([{ ...base, canAnswer: false }]), { targets: [], skipped: [] });
    assert.deepEqual(pickSolarQuizTargets([{ ...base, canAnswer: undefined }]), { targets: [], skipped: [] });
    assert.deepEqual(pickSolarQuizTargets(null), { targets: [], skipped: [] });
});

test('题库缺题、缺答案、索引越界都只跳过，不猜', () => {
    const { targets, skipped } = pickSolarQuizTargets([
        { id: 406, name: '冬至', canAnswer: true, question: '', options: ['A'], answerIndex: 0 },
        { id: 407, name: '小寒', canAnswer: true, question: '有题没选项', options: [], answerIndex: 0 },
        { id: 408, name: '腊八', canAnswer: true, question: '有题没答案', options: ['A', 'B'], answerIndex: null },
        { id: 409, name: '大寒', canAnswer: true, question: '索引越界', options: ['A', 'B'], answerIndex: 2 },
        { id: 410, name: '索引为负', canAnswer: true, question: '越界', options: ['A'], answerIndex: -1 },
    ]);
    assert.deepEqual(targets, []);
    assert.deepEqual(skipped.map(item => item.id), ['406', '407', '408', '409', '410']);
    assert.match(skipped[0].reason, /缺少题目或选项/);
    assert.match(skipped[2].reason, /缺少可用答案/);
});

test('题库答案已被服务端标成错选项时跳过，不拿当天机会去试', () => {
    const { targets, skipped } = pickSolarQuizTargets([{
        id: 405,
        name: '大雪',
        canAnswer: true,
        question: '题目',
        options: ['A', 'B', 'C'],
        answerIndex: 1,
        wrongOptions: [1, 2],
    }]);
    assert.deepEqual(targets, []);
    assert.equal(skipped.length, 1);
    assert.match(skipped[0].reason, /错选项/);
});

test('多个节令同时开放时逐条独立判断', () => {
    const { targets, skipped } = pickSolarQuizTargets([
        { id: 405, name: '大雪', canAnswer: true, question: 'Q1', options: ['A', 'B'], answerIndex: 0, wrongOptions: [] },
        { id: 406, name: '冬至', canAnswer: false, question: 'Q2', options: ['A', 'B'], answerIndex: 1 },
        { id: 407, name: '小寒', canAnswer: true, question: 'Q3', options: ['A', 'B'], answerIndex: null },
    ]);
    assert.deepEqual(targets.map(item => item.id), [405]);
    assert.deepEqual(skipped.map(item => item.id), ['407']);
});
