<script setup lang="ts">
import type { ActivityLabels, SolarAnswerResult, SolarAnswerSubmitPayload } from './types'
import type { HeluDrawReward, HeluSolarTerm, HeluSolarTerms } from '@/stores/activity'
import { computed, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

const props = defineProps<{
  solarTerms?: HeluSolarTerms | null
  loading?: boolean
  labels: ActivityLabels
  /** 答题提交：由父组件发请求并刷新数据，面板只管交互闭环与结果呈现。 */
  submitAnswer?: (payload: SolarAnswerSubmitPayload) => Promise<SolarAnswerResult>
}>()

defineEmits<{
  claim: [term: HeluSolarTerm]
}>()

const quizTermId = ref<number | null>(null)
const selectedIndex = ref(-1)
const submitting = ref(false)
const quizError = ref('')
const feedback = ref<{ termId: number, correct: boolean, rewards: HeluDrawReward[] } | null>(null)

const answerableCount = computed(() => props.solarTerms?.answerableCount
  ?? (props.solarTerms?.terms || []).filter(term => term.quiz?.answerable).length)

// 提交成功、切换到别的节令或外部轮询把「可答」状态刷新掉时，答题视图都要收回，
// 否则会留在一个已经不能提交的题目上。
watch(() => props.solarTerms?.terms, (terms) => {
  const id = quizTermId.value
  if (id === null)
    return
  const term = (terms || []).find(item => item.id === id)
  if (!term?.quiz?.answerable) {
    quizTermId.value = null
    selectedIndex.value = -1
  }
})

function formatTime(value?: number) {
  const raw = Number(value || 0)
  if (!raw)
    return '-'
  const date = new Date(raw > 1000000000000 ? raw : raw * 1000)
  if (Number.isNaN(date.getTime()))
    return '-'
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

function rewardName(item: HeluDrawReward) {
  return item.itemName || `物品${item.itemId || ''}`
}

function rewardCount(item: HeluDrawReward) {
  return item.itemCount || 1
}

function rewardSummary(items?: HeluDrawReward[]) {
  if (!items?.length)
    return '无'
  return items.map(item => `${rewardName(item)}x${rewardCount(item)}`).join(' / ')
}

function previewRewards(items?: HeluDrawReward[]) {
  return (items || []).slice(0, 3)
}

/** 题目的当日状态文案；没有题目或窗口没开时不占位。 */
function quizLabel(term: HeluSolarTerm) {
  const quiz = term.quiz
  if (!quiz)
    return ''
  if (quiz.answered)
    return '今日已答'
  if (quiz.wrongToday)
    return '今日答错'
  if (quiz.answerable)
    return '今日可答'
  return ''
}

function quizTone(term: HeluSolarTerm) {
  const quiz = term.quiz
  if (quiz?.answerable)
    return 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
  if (quiz?.wrongToday)
    return 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-300'
  return 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
}

function optionDisabled(term: HeluSolarTerm, index: number) {
  return term.quiz?.wrongOptions.includes(index) === true
}

function openQuiz(term: HeluSolarTerm) {
  if (!term.quiz?.answerable || submitting.value)
    return
  quizTermId.value = term.id
  selectedIndex.value = -1
  quizError.value = ''
  feedback.value = null
}

function closeQuiz() {
  if (submitting.value)
    return
  quizTermId.value = null
  selectedIndex.value = -1
  quizError.value = ''
}

async function submitQuiz(term: HeluSolarTerm) {
  const quiz = term.quiz
  const optionIndex = selectedIndex.value
  if (!quiz || !quiz.answerable || submitting.value)
    return
  if (optionIndex < 0 || optionIndex >= quiz.options.length) {
    quizError.value = '请先选择一个答案'
    return
  }
  if (!props.submitAnswer) {
    quizError.value = '答题通道未就绪，请刷新页面'
    return
  }
  quizError.value = ''
  submitting.value = true
  try {
    const result = await props.submitAnswer({
      termId: term.id,
      optionIndex,
      expectedQuestion: quiz.question,
    })
    if (!result?.ok) {
      quizError.value = result?.error || '提交失败，请稍后重试'
      return
    }
    feedback.value = {
      termId: term.id,
      correct: result.correct !== false,
      rewards: (result.rewards || []).filter(Boolean),
    }
    quizTermId.value = null
    selectedIndex.value = -1
  }
  catch (e: any) {
    quizError.value = e?.message || '提交失败，请稍后重试'
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <section class="rounded-lg bg-white shadow-sm dark:bg-gray-800">
    <div class="flex flex-col gap-3 border-b border-gray-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-gray-700">
      <div class="min-w-0 flex items-center gap-3">
        <div class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-300">
          <div class="i-carbon-notebook" />
        </div>
        <div class="min-w-0">
          <h2 class="truncate text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ labels.notesTab }}
          </h2>
          <div class="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
            {{ solarTerms?.currentTerm ? `当前节令：${solarTerms.currentTerm.title}` : solarTerms?.nextTerm ? `下一节令：${solarTerms.nextTerm.title}` : '当前暂无开放的节令' }}
          </div>
        </div>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
        <span class="rounded-lg bg-amber-50 px-2.5 py-1 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
          {{ answerableCount }} 题可答
        </span>
        <span class="rounded-lg bg-gray-50 px-2.5 py-1 dark:bg-gray-900/40">
          {{ solarTerms?.claimableCount || 0 }} 个可领
        </span>
        <span class="rounded-lg bg-gray-50 px-2.5 py-1 dark:bg-gray-900/40">
          {{ solarTerms?.terms?.length || 0 }} 个节令
        </span>
      </div>
    </div>

    <div
      v-if="!solarTerms?.terms?.length"
      class="m-4 rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40 dark:text-gray-400"
    >
      {{ labels.empty }}
    </div>

    <div v-else class="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
      <article
        v-for="term in solarTerms.terms"
        :key="term.id"
        class="min-h-[216px] min-w-0 flex flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900/20"
        :class="quizTermId === term.id ? 'border-amber-300 ring-1 ring-amber-200 dark:border-amber-500/50 dark:ring-amber-500/20' : ''"
      >
        <!-- 答题视图：题干 + 选项就地展开，不跳页面、不弹窗，移动端也不会被遮挡。 -->
        <div v-if="quizTermId === term.id && term.quiz" class="min-h-0 flex flex-1 flex-col p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
              {{ term.title }} · 答题
            </span>
            <button
              class="shrink-0 rounded-md px-1 py-0.5 text-[11px] text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-200"
              :disabled="submitting"
              @click="closeQuiz"
            >
              取消
            </button>
          </div>
          <p class="mt-2 text-[13px] text-gray-900 leading-6 font-medium dark:text-gray-100">
            {{ term.quiz.question }}
          </p>
          <div class="mt-2 space-y-1.5">
            <button
              v-for="(option, index) in term.quiz.options"
              :key="`${term.id}-option-${index}`"
              class="flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-[13px] transition-colors"
              :class="[
                selectedIndex === index
                  ? 'border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-500/70 dark:bg-amber-500/10 dark:text-amber-100'
                  : 'border-gray-200 bg-white text-gray-700 hover:border-amber-300 dark:border-gray-700 dark:bg-gray-900/20 dark:text-gray-200 dark:hover:border-amber-500/40',
                optionDisabled(term, index) || submitting ? 'cursor-not-allowed opacity-45' : '',
                optionDisabled(term, index) ? 'line-through' : '',
              ]"
              :disabled="submitting || optionDisabled(term, index)"
              @click="selectedIndex = index"
            >
              <span
                class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border text-[10px] font-semibold"
                :class="selectedIndex === index ? 'border-amber-500 bg-amber-500 text-white' : 'border-gray-300 text-gray-500 dark:border-gray-600 dark:text-gray-400'"
              >
                {{ String.fromCharCode(65 + index) }}
              </span>
              <span class="min-w-0 flex-1 break-words">{{ option }}</span>
            </button>
          </div>
          <p class="mt-2 text-[11px] text-gray-500 leading-4 dark:text-gray-400">
            每天只有一次机会，答错当天不能重答。
          </p>
          <div v-if="term.quiz.rewards.length" class="mt-1.5 flex items-center gap-1 text-[11px] text-gray-500 dark:text-gray-400">
            <span class="i-carbon-gift shrink-0" />
            <span class="min-w-0 break-words">题奖 {{ rewardSummary(term.quiz.rewards) }}</span>
          </div>
          <p v-if="quizError" class="mt-1.5 text-[11px] text-red-600 dark:text-red-400">
            {{ quizError }}
          </p>
          <div class="mt-auto flex gap-2 pt-3">
            <BaseButton variant="secondary" size="sm" class="w-16 shrink-0" :disabled="submitting" @click="closeQuiz">
              取消
            </BaseButton>
            <BaseButton
              variant="primary"
              size="sm"
              class="flex-1"
              :loading="submitting"
              :disabled="selectedIndex < 0"
              @click="submitQuiz(term)"
            >
              提交答案
            </BaseButton>
          </div>
        </div>

        <template v-else>
          <div class="relative grid h-24 place-items-center bg-gray-50 dark:bg-gray-900/40">
            <span
              class="absolute left-0 top-0 rounded-br-lg px-2 py-1 text-[11px] font-semibold"
              :class="term.claimable ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300' : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-300'"
            >
              {{ term.statusLabel }}
            </span>
            <img
              v-if="term.rewards?.[0]?.image"
              :src="term.rewards[0].image"
              :alt="rewardName(term.rewards[0])"
              class="max-h-16 max-w-16 object-contain"
            >
            <div v-else class="grid h-14 w-14 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
              {{ (term.title || `节令${term.id}`).slice(0, 1) }}
            </div>
          </div>

          <div class="min-h-[120px] flex flex-1 flex-col p-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                {{ term.title || `节令 ${term.id}` }}
              </div>
              <span
                v-if="quizLabel(term)"
                class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                :class="quizTone(term)"
              >
                {{ quizLabel(term) }}
              </span>
            </div>
            <div class="mt-1 text-[12px] text-gray-500 dark:text-gray-400">
              {{ formatTime(term.startTime) }} - {{ formatTime(term.endTime) }}
            </div>

            <div class="mt-2 flex -space-x-1">
              <span
                v-for="item in previewRewards(term.rewards)"
                :key="`${term.id}-${item.itemId}-${item.itemCount}`"
                class="grid h-6 w-6 place-items-center rounded-full bg-white ring-1 ring-gray-100 dark:bg-gray-800 dark:ring-gray-700"
              >
                <img
                  v-if="item.image"
                  :src="item.image"
                  :alt="rewardName(item)"
                  class="h-4 w-4 object-contain"
                >
                <span v-else class="text-[11px] text-gray-500">{{ rewardName(item).slice(0, 1) }}</span>
              </span>
            </div>

            <div class="line-clamp-2 mt-2 text-[12px] text-gray-500 leading-5 dark:text-gray-400">
              奖励: {{ rewardSummary(term.rewards) }}
            </div>

            <div class="mt-auto space-y-2 pt-2">
              <div
                v-if="feedback?.termId === term.id"
                class="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-4"
                :class="feedback.correct ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' : 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-300'"
              >
                <span :class="feedback.correct ? 'i-carbon-checkmark-filled' : 'i-carbon-close-filled'" class="mt-[1px] shrink-0" />
                <span class="min-w-0 flex-1 break-words">
                  {{ feedback.correct ? `回答正确${feedback.rewards.length ? `：${rewardSummary(feedback.rewards)}` : ''}` : '回答错误，今日机会已用完' }}
                </span>
                <button class="shrink-0 text-[11px] opacity-60 hover:opacity-100" @click="feedback = null">
                  关闭
                </button>
              </div>

              <div class="flex gap-2">
                <BaseButton
                  v-if="term.quiz?.answerable"
                  variant="secondary"
                  size="sm"
                  class="shrink-0"
                  :disabled="loading"
                  @click="openQuiz(term)"
                >
                  <span class="i-carbon-edit shrink-0" />
                  答题
                </BaseButton>
                <BaseButton
                  v-if="term.claimable"
                  variant="primary"
                  class="min-w-0 flex-1"
                  :loading="loading"
                  @click="$emit('claim', term)"
                >
                  领取奖励
                </BaseButton>
                <div
                  v-else
                  class="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-gray-100 px-3 py-2 text-center text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400"
                >
                  <span v-if="term.claimed" class="i-carbon-checkmark" />
                  <span class="truncate">{{ term.statusLabel || '不可领取' }}</span>
                </div>
              </div>
            </div>
          </div>
        </template>
      </article>
    </div>
  </section>
</template>
