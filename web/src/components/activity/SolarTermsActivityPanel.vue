<script setup lang="ts">
import type { ActivityLabels, SolarAnswerResult, SolarAnswerSubmitPayload } from './types'
import type { HeluSolarTerms } from '@/stores/activity'
import { storeToRefs } from 'pinia'
import { onMounted, onUnmounted, ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import { mapSolarTerms, toActivityReward } from '@/utils/activity-center'
import HeluSolarTermsPanel from './HeluSolarTermsPanel.vue'

defineProps<{ labels: ActivityLabels }>()
defineEmits<{ back: [] }>()
const { currentAccountId } = storeToRefs(useAccountStore())
const toast = useToastStore()
const solar = ref<HeluSolarTerms | null>(null)
const busy = ref(false)
const answering = ref(false)
const error = ref('')
let generation = 0
let disposed = false
let timer: ReturnType<typeof setInterval> | undefined
async function refresh() {
  if (disposed || busy.value || !currentAccountId.value)
    return
  const version = generation
  busy.value = true
  try {
    const { data } = await api.get('/api/activity-center/solar-terms')
    if (version !== generation)
      return
    if (!data?.ok)
      throw new Error(data?.error || '节令读取失败')
    solar.value = mapSolarTerms(data.data)
    error.value = ''
  }
  catch (e: any) {
    if (version === generation)
      error.value = e.response?.data?.error || e?.message || '节令读取失败'
  }
  finally {
    busy.value = false
    if (version !== generation && currentAccountId.value)
      refresh()
  }
}
async function claim(term: { id: number }) {
  if (disposed || busy.value || !currentAccountId.value)
    return
  if (!Number.isInteger(term.id) || term.id <= 0) {
    toast.error('节令编号无效，无法领取')
    return
  }
  const version = generation
  busy.value = true
  try {
    const { data } = await api.post(`/api/activity-center/solar-terms/${term.id}/claim`)
    if (version !== generation)
      return
    if (!data?.ok)
      throw new Error(data?.error || '领取失败')
    const mapped = mapSolarTerms(data.data?.snapshot?.solarTerms)
    if (mapped)
      solar.value = mapped
    toast.success('节令奖励领取完成')
  }
  catch (e: any) {
    if (version === generation)
      toast.error(e.response?.data?.error || e?.message)
  }
  finally {
    busy.value = false
    if (version !== generation && currentAccountId.value)
      refresh()
  }
}
/**
 * 手工答题：选项由用户在面板上自己选，后端用与自动答题相同的动作和前置校验提交。
 * 这里只负责发请求、把服务端刷新后的节令表写回，以及把对错结果交给面板呈现。
 */
async function answer(payload: SolarAnswerSubmitPayload): Promise<SolarAnswerResult> {
  if (disposed || !currentAccountId.value)
    return { ok: false, error: '请先选择账号' }
  if (answering.value)
    return { ok: false, error: '上一次答题还在处理中，请稍候' }
  const version = generation
  answering.value = true
  try {
    const { data } = await api.post(`/api/activity-center/solar-terms/${payload.termId}/answer`, {
      optionIndex: payload.optionIndex,
      expectedQuestion: payload.expectedQuestion,
    })
    if (version !== generation)
      return { ok: false, error: '账号已切换，请重新答题' }
    if (!data?.ok)
      throw new Error(data?.error || '答题失败')
    const mapped = mapSolarTerms(data.data?.solarTerms)
    if (mapped)
      solar.value = mapped
    const rewards = (Array.isArray(data.data?.rewards) ? data.data.rewards : [])
      .filter(Boolean)
      .map((item: any) => toActivityReward(item))
    return { ok: true, correct: data.data?.correct !== false, rewards }
  }
  catch (e: any) {
    return { ok: false, error: e.response?.data?.error || e?.message || '答题失败' }
  }
  finally {
    answering.value = false
    if (version !== generation && currentAccountId.value)
      refresh()
  }
}

function visibility() {
  if (document.visibilityState === 'visible')
    refresh()
}
watch(currentAccountId, async () => {
  generation++
  solar.value = null
  error.value = ''
  // An outstanding request refreshes the newly selected account after releasing its lock.
  await refresh()
})
onMounted(() => {
  refresh()
  timer = setInterval(() => {
    if (document.visibilityState === 'visible')
      refresh()
  }, 30_000)
  document.addEventListener('visibilitychange', visibility)
})
onUnmounted(() => {
  disposed = true
  generation++
  clearInterval(timer)
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center justify-between gap-3">
      <button @click="$emit('back')">
        ← 返回活动列表
      </button>
      <button :disabled="busy || !currentAccountId" @click="refresh">
        {{ busy ? '加载中…' : '刷新' }}
      </button>
    </div>
    <h2 class="text-xl font-semibold">
      节令小札
    </h2>
    <p v-if="!currentAccountId">
      请先选择账号
    </p>
    <p v-else-if="error" role="alert">
      {{ error }}
    </p>
    <p v-else-if="!solar">
      {{ busy ? '正在读取节令…' : '暂无节令数据' }}
    </p>
    <HeluSolarTermsPanel
      v-else
      :solar-terms="solar"
      :loading="busy"
      :labels="labels"
      :submit-answer="answer"
      @claim="claim"
    />
  </section>
</template>
