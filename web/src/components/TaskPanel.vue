<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, watch } from 'vue'
import DailyOverview from '@/components/DailyOverview.vue'
import { useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'

const statusStore = useStatusStore()
const accountStore = useAccountStore()
const { status, dailyGifts, realtimeConnected, currentStatusReady } = storeToRefs(statusStore)
const { currentAccountId, currentAccount } = storeToRefs(accountStore)

const growth = computed(() => dailyGifts.value?.growth || null)

async function refresh() {
  if (currentAccountId.value) {
    const acc = currentAccount.value
    if (!acc)
      return

    if (!realtimeConnected.value) {
      await statusStore.fetchStatus(currentAccountId.value)
    }
    if (acc.running) {
      statusStore.fetchDailyGifts(currentAccountId.value)
    }
  }
}

watch(currentAccountId, (newId, oldId) => {
  if (oldId !== undefined && newId !== oldId)
    statusStore.clearAccountScopedData()
  refresh()
}, { immediate: true })

watch(() => currentAccount.value?.running, () => {
  refresh()
})

function formatTaskProgress(task: any) {
  if (!task)
    return '未开始'
  const rawCurrent = task.progress ?? task.current
  const rawTarget = task.totalProgress ?? task.target

  const current = Number.isFinite(rawCurrent)
    ? rawCurrent
    : (rawCurrent ? Number(rawCurrent) || 0 : 0)

  const target = Number.isFinite(rawTarget)
    ? rawTarget
    : (rawTarget ? Number(rawTarget) || 0 : 0)

  if (!current && !target)
    return '未开始'

  if (target && current >= target)
    return '已完成'

  return `进度：${current}/${target}`
}
</script>

<template>
  <div class="space-y-6">
    <!-- Daily Overview (Daily Gifts & Tasks) -->
    <DailyOverview :daily-gifts="dailyGifts" />

    <!-- Growth Task -->
    <div class="flex flex-col ui-card p-4">
      <div class="ui-card-head mb-3">
        <h3 class="ui-card-title">
          <span class="i-carbon-growth text-[var(--theme-primary)]" />
          <span>成长任务</span>
        </h3>
        <span
          v-if="growth"
          class="ui-pill tabular-nums"
          :class="growth.doneToday ? 'ui-pill--success' : 'ui-pill--primary'"
        >
          {{ growth.doneToday ? '今日已完成' : `${growth.completedCount}/${growth.totalCount}` }}
        </span>
      </div>

      <div
        v-if="!currentAccountId"
        class="ui-subtle-panel flex flex-col items-center justify-center gap-3 py-8 text-center text-[var(--text-3)]"
      >
        <div class="i-carbon-user-offline text-3xl text-[var(--text-3)]" />
        <div>
          <div class="text-sm text-[var(--text-2)] font-medium">
            未登录账号
          </div>
          <div class="mt-1 text-xs text-[var(--text-3)]">
            请先添加农场账号
          </div>
        </div>
      </div>
      <div
        v-else-if="growth && growth.tasks && growth.tasks.length"
        class="space-y-2"
      >
        <div
          v-for="(task, idx) in growth.tasks"
          :key="idx"
          class="flex items-center justify-between gap-3 rounded-lg bg-[var(--surface-inset)] px-3 py-2 text-sm"
        >
          <span class="text-[var(--text-1)]">{{ task.desc || task.name }}</span>
          <span class="shrink-0 text-xs text-[var(--text-3)] tabular-nums">{{ formatTaskProgress(task) }}</span>
        </div>
      </div>
      <div
        v-else-if="currentStatusReady && !status?.connection?.connected"
        class="ui-subtle-panel flex flex-col items-center justify-center gap-3 py-8 text-center"
      >
        <div class="i-carbon-connection-signal-off text-3xl text-[var(--text-3)]" />
        <div>
          <div class="text-sm text-[var(--text-2)] font-medium">
            账号未登录
          </div>
          <div class="mt-1 text-xs text-[var(--text-3)]">
            请先运行账号或检查网络连接
          </div>
        </div>
      </div>
      <div v-else class="py-4 text-center text-sm text-[var(--text-3)]">
        暂无任务详情
      </div>
    </div>
  </div>
</template>
