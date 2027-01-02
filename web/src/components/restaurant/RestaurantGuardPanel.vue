<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import ConfirmModal from '@/components/ConfirmModal.vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseButton from '@/components/ui/BaseButton.vue'

interface Pending {
  id: string
  label: string
  message: string
  createdAt: number
  currency?: number
  amount?: number
}
interface Report {
  day: string
  spent: number
  vouchers: number
  diamonds: number
  runs: number
  lastRunAt: number
  lastMessage: string
  paused?: boolean
  pending: Pending[]
}
interface Preview {
  available: number
  estimatedCost: number
  notes: string[]
  items: { slotId: number, name: string, reason: string, count: number, cost: number }[]
}
type Action = 'report' | 'preview' | 'review'

const props = defineProps<{ accountId: string, connected: boolean, dirty: boolean, revision: number }>()
const report = ref<Report>()
const preview = ref<Preview>()
const pending = ref<Pending>()
const busy = ref<Action>()
const error = ref('')
let controller: AbortController | undefined

function fmt(n: number) {
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '--'
}

function reserved(item: Pending) {
  const names: Record<number, string> = { 1034: '美食金币', 1036: '厨神券', 1004: '钻石' }
  if (item.amount === undefined || !item.currency || !names[item.currency])
    return ''
  return item.amount > 0 ? `预留 ${fmt(item.amount)} ${names[item.currency]}` : '仅防重复提交，未预留金额'
}

function time(ms: number) {
  return ms > 0 ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '暂无记录'
}

function reset() {
  controller?.abort()
  busy.value = undefined
  pending.value = undefined
  preview.value = undefined
  report.value = undefined
  error.value = ''
}

async function request(action: Action) {
  const { accountId, connected, revision } = props
  if (!accountId || !connected || busy.value)
    return
  const id = pending.value?.id
  if (action === 'review' && (!id || !report.value?.pending.some(item => item.id === id)))
    return
  controller = new AbortController()
  const { signal } = controller
  const stale = () => signal.aborted || accountId !== props.accountId || revision !== props.revision || !props.connected
  const options = { signal, headers: { 'x-account-id': accountId }, skipErrorToast: true, timeout: 45000 }
  busy.value = action
  error.value = ''
  preview.value = undefined
  try {
    const { data } = action === 'review'
      ? await api.post('/api/restaurant/automation-review', { id }, options)
      : await api.get(`/api/restaurant/automation-${action}`, options)
    if (stale())
      return
    const value = data?.data
    if (!data?.ok || !Array.isArray(action === 'preview' ? value?.items : value?.pending))
      throw new Error(getApiErrorMessage(data, '餐厅策略返回数据不完整'))
    if (action === 'preview')
      preview.value = value
    else
      report.value = value
  }
  catch (cause) {
    if (stale())
      return
    if (action !== 'preview')
      report.value = undefined
    error.value = getApiErrorMessage(cause, '餐厅策略操作失败')
    if (action === 'review')
      error.value += '。解除结果未确认，请先刷新报告核对。'
  }
  finally {
    if (!signal.aborted) {
      busy.value = undefined
      pending.value = undefined
    }
  }
}

watch(() => [props.accountId, props.connected, props.revision], () => {
  reset()
  void request('report')
}, { immediate: true })
onBeforeUnmount(reset)
</script>

<template>
  <SettingsSection
    id="restaurant-guard"
    title="运行统计与异常核对"
    subtitle="按当前账号显示今日自动化记录。刷新报告不会进入餐厅。"
    icon="i-carbon-chart-line"
    tone="blue"
    collapsible
    default-collapsed
    always-visible
    :active="Boolean(report?.paused || report?.pending.length)"
    :badge="report ? (report.pending.length ? `今日 ${fmt(report.runs)} 次 · 待核对 ${report.pending.length}` : `今日 ${fmt(report.runs)} 次`) : undefined"
  >
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <BaseButton size="sm" variant="secondary" :loading="busy === 'report'" :disabled="!!busy || !connected || !accountId" @click="request('report')">
        刷新报告
      </BaseButton>
      <BaseButton size="sm" variant="secondary" :loading="busy === 'preview'" :disabled="!!busy || !connected || !accountId" @click="request('preview')">
        预览下轮补货
      </BaseButton>
      <span class="muted">
        {{ dirty ? '有未保存修改，预览仍按已保存策略计算。' : '预览只读取餐厅状态，不会换菜、补货或扣费。' }}
      </span>
    </div>
    <p v-if="!connected" class="muted mt-3 text-sm" role="status">
      账号离线，上线后可查看运行报告。
    </p>
    <p v-if="error" class="mt-3 break-words text-sm text-red-600 dark:text-red-400" role="alert">
      {{ error }}
    </p>
    <template v-if="report">
      <p v-if="report.paused" role="status" class="mt-3 text-sm text-amber-600 dark:text-amber-400">
        费用异常，今日自动付费已暂停。解除单条记录不会恢复今日额度。
      </p>
      <dl class="grid grid-cols-2 my-4 gap-3 lg:grid-cols-4">
        <div><dt>今日巡查</dt><dd>{{ fmt(report.runs) }} 次</dd></div>
        <div><dt>美食金币（含预留）</dt><dd>{{ fmt(report.spent) }}</dd></div>
        <div><dt>厨神券外卖（含预留）</dt><dd>{{ fmt(report.vouchers) }} 份</dd></div>
        <div><dt>钻石外卖（含预留）</dt><dd>{{ fmt(report.diamonds) }} 份</dd></div>
      </dl>
      <p class="muted text-xs">
        {{ report.day }} · 上次巡查：{{ time(report.lastRunAt) }}
      </p>
      <p v-if="report.lastMessage" class="mt-1 break-words text-sm">
        {{ report.lastMessage }}
      </p>
      <div v-if="report.pending.length" class="mt-4">
        <h5 class="text-sm font-semibold">
          待核对 {{ report.pending.length }} 项
        </h5>
        <div v-for="item in report.pending" :key="item.id" class="guard-row">
          <div class="min-w-0 flex-1 basis-48 break-words">
            <strong>{{ item.label }}</strong>
            <div v-if="reserved(item)" class="text-sm">
              {{ reserved(item) }}
            </div>
            <div class="muted text-xs">
              {{ time(item.createdAt) }} · {{ item.message }}
            </div>
          </div>
          <BaseButton size="sm" variant="secondary" :disabled="!!busy" @click="pending = item">
            核对结果
          </BaseButton>
        </div>
      </div>
    </template>
    <div v-if="preview" class="mt-4 text-sm" aria-live="polite">
      <h5 class="font-semibold">
        补货预览 · 已保存策略
      </h5>
      <p class="mt-1">
        可用美食金币 {{ fmt(preview.available) }} · 预计消耗 {{ fmt(preview.estimatedCost) }}
      </p>
      <div v-for="item in preview.items" :key="item.slotId" class="guard-row">
        <div class="min-w-0 flex-1 basis-48 break-words">
          <strong>{{ item.slotId }} 号槽 · {{ item.name }}</strong>
          <div class="muted text-xs">
            {{ item.reason }}
          </div>
        </div>
        <span>补 {{ fmt(item.count) }} 份 · {{ fmt(item.cost) }} 美食金币</span>
      </div>
      <p v-if="!preview.items.length" class="muted mt-2 text-xs">
        暂无可执行的菜品调整。
      </p>
      <p v-for="note in preview.notes" :key="note" class="muted mt-2 text-xs">
        {{ note }}
      </p>
    </div>
    <ConfirmModal
      :show="!!pending"
      title="已核对这项操作？"
      :message="`请先在游戏中核对「${pending?.label || ''}」的实际结果。${pending && reserved(pending) ? reserved(pending) + '。' : ''}确认仅解除这项操作的重复提交保护，不会退款、恢复今日额度或立即重试。下轮巡查可能再次执行。`"
      confirm-text="已核对，解除保护"
      cancel-text="暂不解除"
      :loading="busy === 'review'"
      @cancel="pending = undefined"
      @confirm="request('review')"
    />
  </SettingsSection>
</template>

<style scoped>
.muted,
dt {
  color: var(--ui-muted);
}
dt {
  font-size: 12px;
}
dd {
  margin: 4px 0 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.guard-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-top: 1px solid var(--ui-border);
  margin-top: 10px;
  padding-top: 10px;
  font-size: 14px;
}
</style>
