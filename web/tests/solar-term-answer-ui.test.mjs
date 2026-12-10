import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mapSolarTerms } from '../src/utils/activity-center.ts'

// 节令自行答题：后端把 V2 日历里「今天能不能答」原样下发，页面只负责展示题目和提交选项。
// 夹具用后端 solarTermDto 的真实字段名，不连服务端。

const termDto = {
  id: '405',
  name: '大雪',
  statusCode: '1',
  canClaim: false,
  claimed: false,
  startTime: '1795000000',
  endTime: '1796000000',
  rewards: [{ id: '301001', count: '10', name: '雪花', image: '/activity/solar/snow.png' }],
  quiz: {
    question: '大雪是二十四节气中的第几个？',
    options: ['第一个', '第二个', '第三个', '最后一个'],
    answerable: true,
    answered: false,
    wrongToday: false,
    wrongOptions: [],
  },
  quizRewards: [{ id: '301002', count: '1', name: '题奖', image: '' }],
}

test('节令答题：题目与选项按后端下发映射，题奖单独保留', () => {
  const view = mapSolarTerms({ serverTime: '1795500000', currentTermId: '405', terms: [termDto] })
  const term = view.terms[0]
  assert.equal(term.quiz.question, '大雪是二十四节气中的第几个？')
  assert.deepEqual(term.quiz.options, ['第一个', '第二个', '第三个', '最后一个'])
  assert.equal(term.quiz.answerable, true)
  assert.equal(term.quiz.answered, false)
  assert.equal(term.quiz.wrongToday, false)
  assert.deepEqual(term.quiz.wrongOptions, [])
  assert.equal(term.quiz.rewards[0].itemName, '题奖')
  assert.equal(view.answerableCount, 1)
})

test('节令答题：不可答/已答/答错都不会被算成可答', () => {
  const view = mapSolarTerms({
    serverTime: '1795500000',
    terms: [
      { ...termDto, id: '406', quiz: { ...termDto.quiz, answerable: false, answered: true } },
      { ...termDto, id: '407', quiz: { ...termDto.quiz, answerable: false, wrongToday: true } },
    ],
  })
  assert.equal(view.answerableCount, 0)
  assert.equal(view.terms[0].quiz.answered, true)
  assert.equal(view.terms[1].quiz.wrongToday, true)
})

test('节令答题：缺题或缺选项时不给 quiz，页面不出现空答题入口', () => {
  const view = mapSolarTerms({
    serverTime: '1795500000',
    terms: [
      { ...termDto, id: '408', quiz: { ...termDto.quiz, question: '' } },
      { ...termDto, id: '409', quiz: { ...termDto.quiz, options: [] } },
      { ...termDto, id: '410', quiz: null },
    ],
  })
  assert.equal(view.terms[0].quiz, null)
  assert.equal(view.terms[1].quiz, null)
  assert.equal(view.terms[2].quiz, null)
  assert.equal(view.answerableCount, 0)
})

test('节令答题：服务端标错的选项只保留合法下标', () => {
  const view = mapSolarTerms({
    serverTime: '1795500000',
    terms: [{ ...termDto, quiz: { ...termDto.quiz, wrongOptions: [1, 9, -1, '2'] } }],
  })
  assert.deepEqual(view.terms[0].quiz.wrongOptions, [1, 2])
})

test('节令答题 UI 契约：面板就地展开选项，提交走父组件的同一动作', () => {
  const read = file => readFileSync(resolve(import.meta.dirname, '../..', file), 'utf8')

  const panel = read('web/src/components/activity/HeluSolarTermsPanel.vue')
  assert.match(panel, /submitAnswer\?: \(payload: SolarAnswerSubmitPayload\) => Promise<SolarAnswerResult>/)
  assert.match(panel, /v-for="\(option, index\) in term\.quiz\.options"/)
  assert.match(panel, /optionDisabled\(term, index\)/)
  assert.match(panel, /每天只有一次机会，答错当天不能重答/)
  assert.match(panel, /term\.quiz\?\.answerable/)
  assert.match(panel, /feedback\.correct/)

  const page = read('web/src/components/activity/SolarTermsActivityPanel.vue')
  assert.match(page, /\/api\/activity-center\/solar-terms\/\$\{payload\.termId\}\/answer/)
  assert.match(page, /expectedQuestion: payload\.expectedQuestion/)
  assert.match(page, /:submit-answer="answer"/)

  // 类型与 DTO 是契约的一部分：字段改名时这两处必须同步。
  assert.match(read('web/src/components/activity/types.ts'), /export interface SolarAnswerSubmitPayload/)
  assert.match(read('web/src/stores/activity.ts'), /export interface HeluSolarQuiz/)
  assert.match(read('web/src/utils/activity-center.ts'), /function toSolarQuiz/)

  // 活动页的星垂野页签也用同一个面板，必须一并接上答题通道，否则那里会出现点不动的入口。
  const activityView = read('web/src/views/Activity.vue')
  assert.match(activityView, /:submit-answer="answerSolar"/)
  assert.match(activityView, /activityStore\.answerHeluSolar\(currentAccountId\.value, payload\)/)

  const store = read('web/src/stores/activity.ts')
  assert.match(store, /async function answerHeluSolar\(accountId: string, payload: \{ termId: number, optionIndex: number, expectedQuestion: string \}\)/)
  assert.match(store, /solarAnswerLoading\.value = true/)
})
