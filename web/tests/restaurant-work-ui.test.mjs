import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const restaurantViewPath = path.resolve(__dirname, '../src/views/Restaurant.vue')

function extractWorkSection(source) {
  const start = source.indexOf(`<template v-else-if="section === 'work'">`)
  assert.notEqual(start, -1, 'Restaurant.vue should contain work section template')
  const end = source.indexOf('<!-- 我的任务 -->', start)
  assert.notEqual(end, -1, 'work section should precede tasks section')
  return source.slice(start, end)
}

function extractTrustModal(source) {
  const start = source.indexOf('<!-- 互动（信任检查）面板 -->')
  assert.notEqual(start, -1, 'Restaurant.vue should contain trustCheck modal')
  const end = source.indexOf('<!-- 编辑餐厅名弹层 -->', start)
  assert.notEqual(end, -1, 'trustCheck modal should precede rename modal')
  return source.slice(start, end)
}

function extractDismissModal(source) {
  const start = source.indexOf('<!-- 解雇员工确认弹层')
  assert.notEqual(start, -1, 'Restaurant.vue should contain dismiss ConfirmModal')
  const end = source.indexOf('<!-- 互动（信任检查）面板 -->', start)
  assert.notEqual(end, -1, 'dismiss ConfirmModal should precede trustCheck modal')
  return source.slice(start, end)
}

test('work section preserves core modules and all interactive handlers', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)

  for (const label of ['店铺员工', '我的兼职', '人才市场', '雇佣记录']) {
    assert.match(workSection, new RegExp(label), `work section should keep ${label}`)
  }

  for (const symbol of [
    'rebalanceStaffJobs',
    'changeStaffJob',
    'previewDismissStaff',
    'hire(',
    'previewResign',
    'startTrustCheck',
    'candidateFilter',
    'filteredSortedCandidates',
    'candidateEval',
    'hireBlockReason',
  ]) {
    assert.ok(workSection.includes(symbol), `work section should preserve ${symbol}`)
  }
})

test('work section removes internal protocol copy', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)

  assert.doesNotMatch(workSection, /GetStaffCandidates/)
  assert.doesNotMatch(workSection, /官方\s*GetStaffCandidates/)
})

test('work candidate card renders hire block reason visibly in DOM', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)

  assert.match(
    workSection,
    /class="work-candidate-card__block"[^>]*>[\s\S]*?\{\{\s*hireBlockReason\(/,
    'candidate card should render hireBlockReason as visible DOM text',
  )
})

test('work section uses refactored workbench layout without bg-staff card skin and collapses records', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)

  assert.doesNotMatch(workSection, /rest-card--staff/)
  assert.doesNotMatch(workSection, /bg-staff\.png/)

  for (const cls of [
    'work-workbench',
    'work-primary-grid',
    'work-roster-card',
    'work-parttime-card',
    'work-candidate-grid',
    'work-candidate-card',
    'work-history',
  ]) {
    assert.ok(workSection.includes(cls), `work section should include refactored class ${cls}`)
  }

  const detailsTag = workSection.match(/<details[^>]*class="[^"]*work-history[^"]*"[^>]*>/)
  assert.ok(detailsTag, 'work section should wrap records in details.work-history')
  assert.doesNotMatch(detailsTag[0], /\sopen(?:[\s=>]|$)/)
  assert.match(source, /\.work-workbench\b/)
  assert.match(source, /\.work-candidate-card__block\b/)
})

test('trust check sender and receiver options use official two-choice semantics', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')

  const senderMatch = source.match(/const TRUST_SENDER_OPTIONS[^=]*=\s*\[([\s\S]*?)\]/)
  assert.ok(senderMatch, 'TRUST_SENDER_OPTIONS should be defined')
  assert.match(senderMatch[1], /label:\s*'认真工作',\s*value:\s*1/)
  assert.match(senderMatch[1], /label:\s*'划水摸鱼',\s*value:\s*2/)
  assert.doesNotMatch(senderMatch[1], /value:\s*3/)

  const receiverMatch = source.match(/const TRUST_RECEIVER_OPTIONS[^=]*=\s*\[([\s\S]*?)\]/)
  assert.ok(receiverMatch, 'TRUST_RECEIVER_OPTIONS should be defined')
  assert.match(receiverMatch[1], /label:\s*'信任该员工',\s*value:\s*1/)
  assert.match(receiverMatch[1], /label:\s*'检查该员工',\s*value:\s*2/)
  assert.doesNotMatch(receiverMatch[1], /value:\s*3/)
})

test('work section and trust modal remove placeholder 1/2/3 labels and render semantic controls', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)
  const trustModal = extractTrustModal(source)

  assert.doesNotMatch(source, /互动方式\s*[123]/)
  assert.doesNotMatch(trustModal, /v-for="opt in \[1,\s*2,\s*3\]"/)
  assert.doesNotMatch(trustModal, /选择\s*\{\{\s*opt\s*\}\}/)
  assert.doesNotMatch(trustModal, /选择\s*[123]/)

  assert.match(workSection, /<SegmentedTabs[\s\S]*?:options="TRUST_SENDER_OPTIONS"/)
  assert.match(workSection, /发起互动/)

  assert.match(trustModal, /v-for="opt in TRUST_RECEIVER_OPTIONS"/)
  assert.match(trustModal, /trustSenderOptionLabel\(trustCheck\.senderOption\)/)
  assert.match(trustModal, /trustReceiverOptionLabel\(trustCheck\.receiverOption\)/)
  assert.match(trustModal, /trustNextActionLabel\(trustCheck\.nextAction\)/)
})

test('preview actions suppress premature notice while confirm actions keep normal toast', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')

  assert.match(source, /async function act\([\s\S]*?suppressNotice\?:\s*boolean/)
  assert.match(source, /if\s*\(result\.notice\s*&&\s*!options\.suppressNotice\)/)

  assert.match(
    source,
    /act\('previewDismissStaff',\s*\{\s*employmentId:\s*employee\.employmentId\s*\},\s*\{\s*suppressNotice:\s*true\s*\}\)/,
  )
  assert.match(
    source,
    /act\('previewResign',\s*\{\s*employmentId:\s*job\.employmentId\s*\},\s*\{\s*suppressNotice:\s*true\s*\}\)/,
  )

  const confirmDismissMatch = source.match(/async function confirmDismissStaff\(\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(confirmDismissMatch, 'confirmDismissStaff should exist')
  assert.match(confirmDismissMatch[1], /act\('dismissStaff'/)
  assert.doesNotMatch(confirmDismissMatch[1], /suppressNotice/)

  const confirmResignMatch = source.match(/async function confirmResign\(\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(confirmResignMatch, 'confirmResign should exist')
  assert.match(confirmResignMatch[1], /act\('resign'/)
  assert.doesNotMatch(confirmResignMatch[1], /suppressNotice/)
})

test('dismiss confirm modal clearly states preview has not been executed yet', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const dismissModal = extractDismissModal(source)

  assert.match(dismissModal, /尚未执行|尚未解雇/)
  assert.match(dismissModal, /确认解雇[^"]*后/)
})

test('work parttime section and trust modal render expected/settled sender rewards and cost without receiver fields', () => {
  const source = fs.readFileSync(restaurantViewPath, 'utf8')
  const workSection = extractWorkSection(source)
  const trustModal = extractTrustModal(source)

  assert.match(source, /from\s+'@\/utils\/restaurant-trust-check'/)
  assert.match(workSection, /work-trust-rewards--preview/)
  assert.match(workSection, /互动收益 · \{\{\s*selfJobTrustPreview\.label\s*\}\}/)
  assert.match(workSection, /selfJobTrustPreview/)
  assert.match(workSection, /selfJobTrustCost/)
  assert.match(workSection, /你收获 \{\{\s*fmt\(branch\.win\)\s*\}\} 金币/)
  assert.match(workSection, /你损失 \{\{\s*fmt\(branch\.lose\)\s*\}\} 金币/)
  assert.match(workSection, /你收获 0 金币/)
  assert.match(workSection, /startTrustCheck\(state\.employ\.selfJob\)/)
  assert.doesNotMatch(workSection, /receiverWin|receiverLose/)

  assert.match(trustModal, /activeTrustSettled/)
  assert.match(trustModal, /互动收益 · 已结算/)
  assert.match(trustModal, /互动收益 · 预期/)
  assert.match(trustModal, /activeTrustExpected/)
  assert.match(trustModal, /activeTrustCost/)
  assert.match(trustModal, /你收获 \+\{\{\s*fmt\(activeTrustSettled\.win\)\s*\}\} 金币/)
  assert.match(trustModal, /你损失 -\{\{\s*fmt\(activeTrustSettled\.lose\)\s*\}\} 金币/)
  assert.match(trustModal, /你收获 \{\{\s*fmt\(branch\.win\)\s*\}\} 金币/)
  assert.match(trustModal, /你损失 \{\{\s*fmt\(branch\.lose\)\s*\}\} 金币/)
  assert.match(trustModal, /你收获 0 金币/)
  assert.match(trustModal, /收益数据暂未下发/)
  assert.doesNotMatch(trustModal, /receiverWin|receiverLose/)

  assert.match(trustModal, /markTrustCheckViewed/)
  assert.match(trustModal, /decideTrustCheck\(opt\.value\)/)
})
