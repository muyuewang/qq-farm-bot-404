const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    buildSolarQuizView,
    normalizeSolarAnswerInput,
} = require('../dist/services/activity-center/solar-term-quiz');

// 节令答题每天只有一次机会、答错当天作废，所以页面拿到的必须是服务端同意的状态，
// 而且不能把题库答案（answerIndex）下发到前端。

const v2Event = {
    id: 405,
    name: '大雪',
    question: '大雪是二十四节气中的第几个？',
    options: ['A.第一个', 'B.第二个', 'C.第三个', 'D.最后一个'],
    answerIndex: 3,
    canAnswer: true,
    quizClaimed: false,
    quizWrongToday: false,
    wrongOptions: [],
};

test('答题视图只给题目与选项，不下发题库答案', () => {
    const view = buildSolarQuizView(v2Event);
    assert.deepEqual(Object.keys(view).sort(), [
        'answerable',
        'answered',
        'options',
        'question',
        'wrongOptions',
        'wrongToday',
    ]);
    assert.equal(view.question, v2Event.question);
    assert.deepEqual(view.options, v2Event.options);
    assert.equal(view.answerable, true);
    assert.equal(view.answered, false);
    assert.equal(view.wrongToday, false);
    assert.equal(Object.hasOwn(view, 'answerIndex'), false);
});

test('题目或选项缺失时不给答题视图，页面不出现空入口', () => {
    assert.equal(buildSolarQuizView(null), null);
    assert.equal(buildSolarQuizView({ ...v2Event, question: '  ' }), null);
    assert.equal(buildSolarQuizView({ ...v2Event, options: [] }), null);
    assert.equal(buildSolarQuizView({ ...v2Event, options: undefined }), null);
    // 选项里有空串时按「没这个选项」处理，避免出现点不动的空行。
    assert.equal(buildSolarQuizView({ ...v2Event, options: ['', '  '] }), null);
});

test('可答状态只认服务端布尔值，缺省即不可答', () => {
    assert.equal(buildSolarQuizView({ ...v2Event, canAnswer: undefined }).answerable, false);
    assert.equal(buildSolarQuizView({ ...v2Event, canAnswer: false }).answerable, false);
    // 已答与答错是两种不同的当日结论，都不能当成「还能答」。
    assert.deepEqual(
        pick(buildSolarQuizView({ ...v2Event, canAnswer: false, quizClaimed: true })),
        { answerable: false, answered: true, wrongToday: false },
    );
    assert.deepEqual(
        pick(buildSolarQuizView({ ...v2Event, canAnswer: false, quizWrongToday: true })),
        { answerable: false, answered: false, wrongToday: true },
    );
});

test('服务端标成错项的选项只保留合法下标，用于页面置灰', () => {
    const view = buildSolarQuizView({ ...v2Event, wrongOptions: [1, 3, 9, -1, '2', null] });
    assert.deepEqual(view.wrongOptions, [1, 3, 2]);
});

test('手工答题入参：节令号、选项下标、题目上下文缺一不可', () => {
    const ok = normalizeSolarAnswerInput({ termId: '405', optionIndex: 3, expectedQuestion: '题目' });
    assert.equal(ok.ok, true);
    assert.equal(ok.termId, 405);
    assert.equal(ok.optionIndex, 3);
    assert.equal(ok.expectedQuestion, '题目');

    assert.match(normalizeSolarAnswerInput({ termId: '0', optionIndex: 1, expectedQuestion: 'Q' }).reason, /节令编号/);
    assert.match(normalizeSolarAnswerInput({ termId: '405', optionIndex: -1, expectedQuestion: 'Q' }).reason, /有效答案/);
    assert.match(normalizeSolarAnswerInput({ termId: '405', optionIndex: 1.5, expectedQuestion: 'Q' }).reason, /有效答案/);
    assert.match(normalizeSolarAnswerInput({ termId: '405', optionIndex: 1, expectedQuestion: '' }).reason, /题目上下文/);
    // 前端把 null 当选项传过来时不能落成 0（否则等于默认选第一个）。
    assert.equal(normalizeSolarAnswerInput({ termId: '405', optionIndex: null, expectedQuestion: 'Q' }).ok, false);
    assert.equal(normalizeSolarAnswerInput(null).ok, false);
});

function pick(view) {
    return { answerable: view.answerable, answered: view.answered, wrongToday: view.wrongToday };
}

// 源码级契约：手工答题必须复用自动答题的同一条服务端动作，且路由、worker、provider 三处都接通。
test('手工答题接入同一套后端动作与校验，路径三处齐全', () => {
    const read = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');

    const stellar = read('core/src/services/activity-center/stellar.ts');
    assert.match(stellar, /async function answerSolarTerm\(/);
    assert.match(stellar, /operateSolarCalendar\('answer'/);
    assert.match(stellar, /buildSolarQuizView\(v2Event\)/);
    assert.match(stellar, /answerSolarTerm,/);
    assert.match(stellar, /quiz: quiz \|\| null/);

    const quizModule = read('core/src/services/activity-center/solar-term-quiz.ts');
    assert.match(quizModule, /export function buildSolarQuizView/);
    assert.match(quizModule, /export function normalizeSolarAnswerInput/);
    assert.match(quizModule, /function toOptionIndex/);

    const routes = read('core/src/controllers/admin/activity-center/stellar-routes.ts');
    assert.match(routes, /'\/api\/activity-center\/solar-terms\/:termId\/answer'/);
    assert.match(routes, /ctx\.provider\.answerSolarTerm\(accountId, termId, req\.body\?\.optionIndex, req\.body\?\.expectedQuestion\)/);

    const worker = read('core/src/core/worker-api.ts');
    assert.match(worker, /case 'answerSolarTerm':/);

    const provider = read('core/src/runtime/data-provider.ts');
    assert.match(provider, /answerSolarTerm: \(accountRef: string, termId: unknown, optionIndex: unknown, expectedQuestion: unknown\)/);

    const aggregate = read('core/src/services/activity-center.ts');
    assert.match(aggregate, /^\s+answerSolarTerm,$/m);
});
