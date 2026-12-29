<script setup lang="ts">
import type { DecorSnapshot } from './decor-suggestions'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { suggestDecor } from './decor-suggestions'

const props = defineProps<{ accountId: string, connected: boolean, budget: number }>()
const snapshot = shallowRef<DecorSnapshot>()
const loading = ref(false)
const error = ref('')
let request: AbortController | undefined
const plan = computed(() => snapshot.value && suggestDecor(snapshot.value, props.budget))
const fmt = (n: number) => n.toLocaleString('zh-CN')

function reset() {
  request?.abort()
  snapshot.value = undefined
  loading.value = false
  error.value = ''
}

async function generate() {
  if (!props.accountId || !props.connected || loading.value)
    return
  reset()
  const accountId = props.accountId
  request = new AbortController()
  const { signal } = request
  loading.value = true
  try {
    const options = {
      params: { view: 'decor' },
      headers: { 'x-account-id': accountId },
      signal,
      timeout: 45000,
      skipErrorToast: true,
    }
    const { data } = await api.get('/api/restaurant', options)
    if (signal.aborted || accountId !== props.accountId || !props.connected)
      return
    if (!data?.ok || !data.data)
      throw new Error(getApiErrorMessage(data, '装修数据读取失败'))
    const result: DecorSnapshot = data.data
    if (!result.exists)
      throw new Error('请先在餐厅概览开张，再生成装修建议。')
    if (!result.info || !Number.isFinite(result.decor?.score))
      throw new Error('未能读取当前装修评分，请稍后重试。')
    snapshot.value = result
  }
  catch (cause) {
    if (!signal.aborted)
      error.value = getApiErrorMessage(cause, '装修数据读取失败')
  }
  finally {
    if (!signal.aborted)
      loading.value = false
  }
}

watch(() => [props.accountId, props.connected], reset)
onBeforeUnmount(reset)
</script>

<template>
  <div class="mt-3 min-w-0 text-sm">
    <div class="flex flex-wrap items-center gap-2">
      <BaseButton variant="secondary" size="sm" :loading="loading" :disabled="!connected || !accountId" @click="generate">
        {{ snapshot ? '刷新建议' : '生成装修建议' }}
      </BaseButton>
      <BaseButton variant="text" size="sm" to="/restaurant/decor">
        前往装修页
        <span class="i-carbon-arrow-right ml-1" aria-hidden="true" />
      </BaseButton>
      <span v-if="!connected" class="text-xs text-gray-500 dark:text-gray-400">账号上线后可读取装修仓库</span>
    </div>
    <p v-if="error" class="mt-2 text-red-600 dark:text-red-400" role="alert">
      {{ error }}
    </p>
    <div v-if="snapshot && plan" class="mt-3" aria-live="polite">
      <dl class="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div>
          <dt>当前评分</dt>
          <dd>{{ fmt(snapshot.decor.score) }}</dd>
        </div>
        <div>
          <dt>距下一级</dt>
          <dd>{{ plan.gap === null ? '暂无数据' : `${fmt(plan.gap)} 分` }}</dd>
        </div>
        <div>
          <dt>预计增加</dt>
          <dd class="text-green-700 dark:text-green-400">
            +{{ fmt(plan.gain) }} 分
          </dd>
        </div>
        <div>
          <dt>预计标价合计</dt>
          <dd>{{ fmt(plan.cost) }}</dd>
        </div>
      </dl>
      <ol v-if="plan.rows.length" class="grid grid-cols-1 mt-3 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        <li v-for="(row, index) in plan.rows" :key="index">
          <img :src="row.icon" alt="" class="h-10 w-10 shrink-0 object-contain">
          <div class="min-w-0 flex-1 break-words">
            <span>{{ row.name }}</span>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              {{ row.owned ? '已拥有 · 未摆放' : `参考价 ${fmt(row.cost)}` }}
            </p>
          </div>
          <strong class="text-green-700 dark:text-green-400">+{{ fmt(row.gain) }}</strong>
        </li>
      </ol>
      <div class="mt-3 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
        <p v-if="plan.unavailable">
          {{ plan.unavailable }}
        </p>
        <p v-else-if="!plan.rows.length">
          {{ budget > 0 ? '没有符合现有库存、解锁条件和预算的家具。' : '暂无可以推荐的闲置家具。' }}
        </p>
        <p v-if="!plan.unavailable && budget > 0 && !plan.available">
          美食金币不足或余额未知，仅推荐已有家具。
        </p>
        <p v-if="plan.rows.length">
          优先使用闲置家具，再按每单位标价的得分排列，最多推荐 6 件。按原价估算，不计临时折扣。实际摆放、评分、币种和费用以装修预览为准，不会自动购买或保存。
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
dt {
  font-size: 12px;
  color: var(--ui-muted);
}
dd {
  margin: 3px 0 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
ol {
  list-style: none;
  padding: 0;
}
li {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}
</style>
