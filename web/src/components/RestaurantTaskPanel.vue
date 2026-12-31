<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import api, { getApiErrorMessage } from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

/** 餐厅「任务」：官方 TaskService.TaskInfo(scene=3)，展示成长任务 / 每日任务列表并支持领取。 */
const emit = defineEmits<{ (e: 'changed'): void }>()
const toast = useToastStore()
const accountStore = useAccountStore()

const data = ref<any>(null)
const loading = ref(false)
const busyId = ref('')
const claimingAll = ref(false)
const error = ref('')
const nowMs = ref(Date.now())

const ITEM_META: Record<string, { name: string, icon: string, tone: string }> = {
  1001: { name: '金币', icon: '/restaurant-assets/items/1001.png', tone: 'gold' },
  1004: { name: '钻石', icon: '/restaurant-assets/items/1004.png', tone: 'blue' },
  1034: { name: '美食金币', icon: '/restaurant-assets/items/1034.png', tone: 'gold' },
  1035: { name: '时钟', icon: '/restaurant-assets/items/1035.png', tone: 'purple' },
  1036: { name: '厨神券', icon: '/restaurant-assets/items/1036.png', tone: 'green' },
  1060: { name: '爆单计划礼券', icon: '/restaurant-assets/items/1060.svg', tone: 'amber' },
  1061: { name: '爆单积分', icon: '/restaurant-assets/items/1061.svg', tone: 'sky' },
  1104: { name: '餐厅经验', icon: '/restaurant-assets/items/1104.png', tone: 'amber' },
  6001: { name: '餐厅经验', icon: '/restaurant-assets/items/1104.png', tone: 'amber' },
  6020: { name: '摸鱼牌', icon: '/restaurant-assets/items/6020.png', tone: 'pink' },
  6021: { name: '大麦', icon: '/restaurant-assets/items/6021.png', tone: 'amber' },
  6022: { name: '满堂红', icon: '/restaurant-assets/items/6022.png', tone: 'pink' },
  6023: { name: '彩蝶迎宾', icon: '/restaurant-assets/items/6023.png', tone: 'purple' },
  80041: { name: '小份外卖', icon: '/restaurant-assets/items/80041.png', tone: 'orange' },
  80042: { name: '中份外卖', icon: '/restaurant-assets/items/80042.png', tone: 'orange' },
  80043: { name: '大份外卖', icon: '/restaurant-assets/items/80043.png', tone: 'orange' },
  390001: { name: '餐厅垃圾', icon: '/restaurant-assets/items/390001.png', tone: 'pink' },
  390002: { name: '钱包', icon: '/restaurant-assets/items/390002.png', tone: 'amber' },
  390003: { name: '手机', icon: '/restaurant-assets/items/390003.png', tone: 'sky' },
  390004: { name: '名牌手表', icon: '/restaurant-assets/items/390004.png', tone: 'pink' },
  390005: { name: '大钻戒', icon: '/restaurant-assets/items/390005.png', tone: 'blue' },
  390006: { name: '头等彩票', icon: '/restaurant-assets/items/390006.png', tone: 'orange' },
}

const growthTasks = computed<any[]>(() => data.value?.growthTasks || [])
const dailyTasks = computed<any[]>(() => data.value?.dailyTasks || [])
const otherTasks = computed<any[]>(() => data.value?.otherTasks || [])
const actives = computed<any[]>(() => data.value?.actives || [])
const claimableTasks = computed<any[]>(() => [...growthTasks.value, ...dailyTasks.value, ...otherTasks.value].filter(t => t.canClaim))
const claimableActives = computed(() => {
  const list: Array<{ active: any, reward: any }> = []
  for (const active of actives.value) {
    for (const reward of active.rewards || []) {
      if (Number(reward.status) === 2) list.push({ active, reward })
    }
  }
  return list
})
const claimableTotal = computed(() => claimableTasks.value.length + claimableActives.value.length)

const nextRefreshAt = computed(() => {
  if (Number(data.value?.nextRefreshAt) > 0) return Number(data.value.nextRefreshAt)
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0).getTime()
})
const remainingSec = computed(() => Math.max(0, Math.ceil((nextRefreshAt.value - nowMs.value) / 1000)))
const countdownText = computed(() => {
  const total = remainingSec.value
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':')
})

function rewardMeta(item: any) {
  const id = String(Number(item?.itemId ?? item?.id ?? 0))
  const meta = ITEM_META[id]
  return {
    id,
    name: meta?.name || item?.name || `道具 ${id}`,
    icon: meta?.icon || item?.icon || '',
    tone: meta?.tone || 'neutral',
  }
}
function rewardItems(task: any) {
  const items = [...(task?.rewards || []), ...(task?.activityRewards || [])]
  return items.filter((item: any) => Number(item?.amount ?? item?.count ?? 0) > 0)
}
function rewardAmount(item: any) {
  return Number(item?.amount ?? item?.count ?? 0)
}
function progressText(task: any) {
  const target = Number(task?.totalProgress ?? 0)
  if (target <= 0) return ''
  return `${Math.min(Number(task?.progress ?? 0), target)}/${target}`
}
function progressPercent(task: any) {
  const target = Number(task?.totalProgress ?? 0)
  if (target <= 0) return 0
  return Math.max(0, Math.min(100, Number(task?.progress ?? 0) / target * 100))
}
function isReady(task: any) {
  return !!task?.canClaim
}

async function request() {
  if (loading.value) return
  loading.value = true
  try {
    const res = await api.get('/api/restaurant/tasks')
    data.value = res.data?.data || null
    error.value = ''
  }
  catch (e: any) {
    error.value = getApiErrorMessage(e, '读取餐厅任务失败')
  }
  finally {
    loading.value = false
  }
}

async function reportClaimed(count: number, failed: string) {
  if (count > 0) {
    toast.success(count > 1 ? `已领取 ${count} 项奖励` : '任务奖励已领取')
  }
  else if (failed) {
    toast.error(failed)
  }
  await request()
  emit('changed')
}

async function claimTaskOne(task: any) {
  const key = `task-${task.id}`
  if (busyId.value || claimingAll.value) return
  busyId.value = key
  try {
    await api.post('/api/restaurant/claimTask', { taskId: Number(task.id) })
    await reportClaimed(1, '')
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '领取失败'))
  }
  finally {
    busyId.value = ''
  }
}

async function claimActiveOne(active: any, reward: any) {
  const key = `active-${active.type}-${reward.pointId}`
  if (busyId.value || claimingAll.value) return
  busyId.value = key
  try {
    await api.post('/api/restaurant/claimDailyReward', {
      type: Number(active.type),
      pointIds: [Number(reward.pointId)],
    })
    await reportClaimed(1, '')
  }
  catch (e: any) {
    toast.error(getApiErrorMessage(e, '领取失败'))
  }
  finally {
    busyId.value = ''
  }
}

async function claimAll() {
  if (claimingAll.value || !claimableTotal.value) return
  claimingAll.value = true
  let count = 0
  let firstError = ''
  try {
    for (const task of claimableTasks.value) {
      try {
        await api.post('/api/restaurant/claimTask', { taskId: Number(task.id) })
        count += 1
      }
      catch (e: any) {
        if (!firstError) firstError = getApiErrorMessage(e, '领取失败')
      }
    }
    for (const { active, reward } of claimableActives.value) {
      try {
        await api.post('/api/restaurant/claimDailyReward', {
          type: Number(active.type),
          pointIds: [Number(reward.pointId)],
        })
        count += 1
      }
      catch (e: any) {
        if (!firstError) firstError = getApiErrorMessage(e, '领取失败')
      }
    }
  }
  finally {
    claimingAll.value = false
    await reportClaimed(count, firstError)
  }
}

function taskStateLabel(task: any, kind: 'growth' | 'daily' | 'other') {
  if (task.isClaimed) return kind === 'daily' ? '已完成' : '已领取'
  if (!task.isUnlocked) return '未解锁'
  return '进行中'
}

let ticker: ReturnType<typeof setInterval> | null = null
let autoRefreshedFor = 0
watch(remainingSec, (sec) => {
  if (sec !== 0 || !data.value) return
  const target = nextRefreshAt.value
  if (autoRefreshedFor === target) return
  autoRefreshedFor = target
  void request()
})
watch(() => accountStore.currentAccountId, () => {
  data.value = null
  error.value = ''
  autoRefreshedFor = 0
  void request()
})

onMounted(() => {
  ticker = setInterval(() => { nowMs.value = Date.now() }, 1000)
  void request()
})
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
})
</script>

<template>
  <div class="task-page">
    <section class="task-hero">
      <div class="task-hero__main">
        <div class="task-hero__kicker">
          <span class="i-carbon-task" />
          <span>餐厅任务</span>
        </div>
        <div class="task-hero__title-row">
          <h2 class="task-hero__title">成长任务与每日任务</h2>
          <span v-if="claimableTotal" class="task-hero__badge">可领取 {{ claimableTotal }} 项</span>
        </div>
        <div class="task-hero__sub">每日任务每天 00:00 刷新，成长任务完成后可领取奖励</div>
      </div>
      <div class="task-hero__actions">
        <BaseButton variant="ghost" size="sm" title="刷新任务" aria-label="刷新任务" :loading="loading" @click="request">
          <span class="i-carbon-renew" />
        </BaseButton>
        <BaseButton
          v-if="claimableTotal"
          size="sm"
          variant="primary"
          :loading="claimingAll"
          @click="claimAll"
        >
          <span class="i-carbon-gift mr-1 inline-block" />一键领取
        </BaseButton>
      </div>
    </section>

    <div v-if="error" class="task-error">
      <span>{{ error }}</span>
      <BaseButton size="sm" variant="secondary" :loading="loading" @click="request">重试</BaseButton>
    </div>
    <div v-else-if="loading && !data" class="task-loading">正在读取成长任务与每日任务…</div>

    <template v-else-if="data">
      <!-- 每日任务 -->
      <section class="task-section task-section--daily">
        <div class="task-section__head">
          <div class="task-section__heading">
            <span class="task-section__icon task-section__icon--daily"><span class="i-carbon-calendar" /></span>
            <div>
              <h3>每日任务</h3>
              <p>每天 00:00 刷新，完成后记得领取奖励</p>
            </div>
          </div>
          <span class="task-section__count">{{ dailyTasks.filter(t => t.isClaimed).length }}/{{ dailyTasks.length }} 已完成</span>
        </div>
        <div v-if="!dailyTasks.length" class="task-empty">今日暂无每日任务</div>
        <div v-else class="task-list">
          <div
            v-for="task in dailyTasks"
            :key="task.id"
            class="task-row"
            :class="{ 'task-row--ready': isReady(task), 'task-row--done': task.isClaimed, 'task-row--locked': !task.isUnlocked }"
          >
            <span class="task-row__state-icon" :class="{ 'is-ready': isReady(task) }">
              <span :class="task.isClaimed ? 'i-carbon-checkmark-filled' : isReady(task) ? 'i-carbon-gift' : task.isUnlocked ? 'i-carbon-in-progress' : 'i-carbon-locked'" />
            </span>
            <div class="task-row__main">
              <div class="task-row__title-line">
                <b class="task-row__title">{{ task.desc || `任务 ${task.id}` }}</b>
                <span v-if="progressText(task)" class="task-progress-text">（{{ progressText(task) }}）</span>
              </div>
              <div v-if="Number(task.totalProgress) > 0" class="task-progress">
                <div class="task-progress__fill" :style="{ width: `${progressPercent(task)}%` }" />
              </div>
              <div class="task-rewards">
                <span
                  v-for="r in rewardItems(task)"
                  :key="`d-${task.id}:${r.itemId ?? r.id}`"
                  class="task-reward"
                  :class="`task-reward--${rewardMeta(r).tone}`"
                  :title="`${rewardMeta(r).name} ×${rewardAmount(r)}`"
                >
                  <img v-if="rewardMeta(r).icon" :src="rewardMeta(r).icon" :alt="rewardMeta(r).name">
                  <span v-else class="task-reward__fallback">{{ rewardMeta(r).name.slice(0, 1) }}</span>
                  <b>{{ rewardAmount(r) }}</b>
                </span>
              </div>
            </div>
            <div class="task-row__action">
              <BaseButton
                v-if="isReady(task)"
                size="sm"
                variant="primary"
                :loading="claimingAll || busyId === `task-${task.id}`"
                @click="claimTaskOne(task)"
              >领取</BaseButton>
              <span v-else class="task-state" :class="{ 'task-state--done': task.isClaimed }">
                {{ taskStateLabel(task, 'daily') }}
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- 成长任务 -->
      <section class="task-section task-section--growth">
        <div class="task-section__head">
          <div class="task-section__heading">
            <span class="task-section__icon task-section__icon--growth"><span class="i-carbon-growth" /></span>
            <div>
              <h3>成长任务</h3>
              <p>餐厅经营过程中逐步达成，奖励可随时领取</p>
            </div>
          </div>
          <span class="task-section__count">{{ growthTasks.filter(t => t.isClaimed).length }}/{{ growthTasks.length }} 已领取</span>
        </div>
        <div v-if="!growthTasks.length" class="task-empty">暂无成长任务</div>
        <div v-else class="task-list">
          <div
            v-for="task in growthTasks"
            :key="task.id"
            class="task-row"
            :class="{ 'task-row--ready': isReady(task), 'task-row--done': task.isClaimed, 'task-row--locked': !task.isUnlocked }"
          >
            <span class="task-row__state-icon" :class="{ 'is-ready': isReady(task) }">
              <span :class="task.isClaimed ? 'i-carbon-checkmark-filled' : isReady(task) ? 'i-carbon-gift' : task.isUnlocked ? 'i-carbon-in-progress' : 'i-carbon-locked'" />
            </span>
            <div class="task-row__main">
              <div class="task-row__title-line">
                <b class="task-row__title">{{ task.desc || `任务 ${task.id}` }}</b>
                <span v-if="progressText(task)" class="task-progress-text">（{{ progressText(task) }}）</span>
              </div>
              <div v-if="Number(task.totalProgress) > 0" class="task-progress">
                <div class="task-progress__fill" :style="{ width: `${progressPercent(task)}%` }" />
              </div>
              <div class="task-rewards">
                <span
                  v-for="r in rewardItems(task)"
                  :key="`g-${task.id}:${r.itemId ?? r.id}`"
                  class="task-reward"
                  :class="`task-reward--${rewardMeta(r).tone}`"
                  :title="`${rewardMeta(r).name} ×${rewardAmount(r)}`"
                >
                  <img v-if="rewardMeta(r).icon" :src="rewardMeta(r).icon" :alt="rewardMeta(r).name">
                  <span v-else class="task-reward__fallback">{{ rewardMeta(r).name.slice(0, 1) }}</span>
                  <b>{{ rewardAmount(r) }}</b>
                </span>
              </div>
            </div>
            <div class="task-row__action">
              <BaseButton
                v-if="isReady(task)"
                size="sm"
                variant="primary"
                :loading="claimingAll || busyId === `task-${task.id}`"
                @click="claimTaskOne(task)"
              >领取</BaseButton>
              <span v-else class="task-state" :class="{ 'task-state--done': task.isClaimed }">
                {{ taskStateLabel(task, 'growth') }}
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- 其他任务（如后续接口新增分类） -->
      <section v-if="otherTasks.length" class="task-section">
        <div class="task-section__head">
          <div class="task-section__heading">
            <span class="task-section__icon"><span class="i-carbon-task" /></span>
            <div>
              <h3>其他任务</h3>
            </div>
          </div>
        </div>
        <div class="task-list">
          <div
            v-for="task in otherTasks"
            :key="task.id"
            class="task-row"
            :class="{ 'task-row--ready': isReady(task), 'task-row--done': task.isClaimed }"
          >
            <div class="task-row__main">
              <div class="task-row__title-line">
                <b class="task-row__title">{{ task.desc || `任务 ${task.id}` }}</b>
                <span v-if="progressText(task)" class="task-progress-text">（{{ progressText(task) }}）</span>
              </div>
              <div class="task-rewards">
                <span
                  v-for="r in rewardItems(task)"
                  :key="`o-${task.id}:${r.itemId ?? r.id}`"
                  class="task-reward"
                  :class="`task-reward--${rewardMeta(r).tone}`"
                  :title="`${rewardMeta(r).name} ×${rewardAmount(r)}`"
                >
                  <img v-if="rewardMeta(r).icon" :src="rewardMeta(r).icon" :alt="rewardMeta(r).name">
                  <span v-else class="task-reward__fallback">{{ rewardMeta(r).name.slice(0, 1) }}</span>
                  <b>{{ rewardAmount(r) }}</b>
                </span>
              </div>
            </div>
            <div class="task-row__action">
              <BaseButton
                v-if="isReady(task)"
                size="sm"
                variant="primary"
                :loading="claimingAll || busyId === `task-${task.id}`"
                @click="claimTaskOne(task)"
              >领取</BaseButton>
              <span v-else class="task-state" :class="{ 'task-state--done': task.isClaimed }">
                {{ taskStateLabel(task, 'other') }}
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- 每日活跃度礼包（接口返回时展示） -->
      <section v-if="actives.length" class="task-section">
        <div class="task-section__head">
          <div class="task-section__heading">
            <span class="task-section__icon task-section__icon--daily"><span class="i-carbon-gift" /></span>
            <div>
              <h3>每日活跃度礼包</h3>
              <p>当前活跃度 {{ actives.map(a => a.progress).join(' / ') }}</p>
            </div>
          </div>
        </div>
        <div class="task-list">
          <template v-for="(active, ai) in actives" :key="ai">
            <div
              v-for="reward in (active.rewards || [])"
              :key="`${ai}-${reward.pointId}`"
              class="task-row"
              :class="{ 'task-row--ready': Number(reward.status) === 2, 'task-row--done': Number(reward.status) === 1 }"
            >
              <div class="task-row__main">
                <div class="task-row__title-line">
                  <b class="task-row__title">活跃度 {{ reward.needProgress }} 礼包</b>
                </div>
                <div class="task-rewards">
                  <span
                    v-for="r in (reward.rewards || [])"
                    :key="`a-${ai}-${reward.pointId}-${r.itemId ?? r.id}`"
                    class="task-reward"
                    :class="`task-reward--${rewardMeta(r).tone}`"
                    :title="`${rewardMeta(r).name} ×${rewardAmount(r)}`"
                  >
                    <img v-if="rewardMeta(r).icon" :src="rewardMeta(r).icon" :alt="rewardMeta(r).name">
                    <span v-else class="task-reward__fallback">{{ rewardMeta(r).name.slice(0, 1) }}</span>
                    <b>{{ rewardAmount(r) }}</b>
                  </span>
                </div>
              </div>
              <div class="task-row__action">
                <BaseButton
                  v-if="Number(reward.status) === 2"
                  size="sm"
                  variant="primary"
                  :loading="claimingAll || busyId === `active-${active.type}-${reward.pointId}`"
                  @click="claimActiveOne(active, reward)"
                >领取</BaseButton>
                <span v-else class="task-state" :class="{ 'task-state--done': Number(reward.status) === 1 }">
                  {{ Number(reward.status) === 1 ? '已领取' : `需 ${reward.needProgress} 活跃度` }}
                </span>
              </div>
            </div>
          </template>
        </div>
      </section>

      <div class="task-refresh">
        <span class="task-refresh__clock"><span class="i-carbon-time" /></span>
        <span>剩余刷新时间：</span>
        <b>{{ countdownText }}</b>
      </div>
    </template>
  </div>
</template>

<style scoped>
.task-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: var(--rest-ink, #3d2a1b);
}

.task-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 18px 20px;
  border: 1px solid var(--rest-line, rgba(119, 82, 45, 0.12));
  border-radius: 18px;
  background:
    radial-gradient(circle at 88% 18%, rgba(255, 224, 165, 0.55), transparent 42%),
    linear-gradient(120deg, rgba(255, 252, 243, 0.98), rgba(255, 243, 221, 0.95));
  box-shadow: 0 10px 26px rgba(96, 64, 34, 0.07);
}
.task-hero__kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--rest-muted, #8a725f);
  font-size: 12px;
  letter-spacing: 0.08em;
}
.task-hero__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.task-hero__title {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
}
.task-hero__badge {
  padding: 2px 9px;
  border-radius: 999px;
  background: #e9f8ee;
  color: #237a47;
  font-size: 12px;
  font-weight: 600;
}
.task-hero__sub {
  margin-top: 4px;
  color: var(--rest-muted, #8a725f);
  font-size: 13px;
}
.task-hero__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.task-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-radius: 14px;
  background: #fff4f1;
  color: #9c2f1f;
  font-size: 13px;
}
.task-loading,
.task-empty {
  padding: 26px 12px;
  border: 1px dashed var(--rest-line, rgba(119, 82, 45, 0.16));
  border-radius: 16px;
  background: rgba(255, 253, 247, 0.7);
  color: var(--rest-muted, #8a725f);
  text-align: center;
  font-size: 13px;
}

.task-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--rest-line, rgba(119, 82, 45, 0.12));
  border-radius: 18px;
  background: var(--rest-card, #fffdf7);
  box-shadow: 0 10px 26px rgba(96, 64, 34, 0.06);
}
.task-section--daily {
  background:
    linear-gradient(180deg, rgba(255, 250, 238, 0.95), rgba(255, 253, 247, 0.98));
}
.task-section--growth {
  background:
    linear-gradient(180deg, rgba(245, 252, 246, 0.92), rgba(255, 253, 247, 0.98));
}
.task-section__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.task-section__heading {
  display: flex;
  align-items: center;
  gap: 10px;
}
.task-section__heading h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}
.task-section__heading p {
  margin: 2px 0 0;
  color: var(--rest-muted, #8a725f);
  font-size: 12px;
}
.task-section__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 12px;
  background: #fff2d9;
  color: #c46b1f;
  font-size: 18px;
}
.task-section__icon--daily {
  background: #e8f5ff;
  color: #2473b8;
}
.task-section__icon--growth {
  background: #e7f8ec;
  color: #237a47;
}
.task-section__count {
  padding: 3px 10px;
  border-radius: 999px;
  background: #f5efe4;
  color: var(--rest-muted, #8a725f);
  font-size: 12px;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.task-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid rgba(119, 82, 45, 0.09);
  border-radius: 14px;
  background: #fbf7ef;
  transition: border-color 0.18s ease, background 0.18s ease, box-shadow 0.18s ease;
}
.task-row:hover {
  border-color: rgba(217, 121, 50, 0.3);
  box-shadow: 0 4px 14px rgba(96, 64, 34, 0.06);
}
.task-row--ready {
  border-color: rgba(63, 143, 91, 0.4);
  background: linear-gradient(100deg, #fffdf6, #f2fbf4);
}
.task-row--done {
  background: #f8f5ef;
}
.task-row--done .task-row__title {
  color: #9a8877;
  font-weight: 500;
}
.task-row--locked {
  opacity: 0.72;
}
.task-row__state-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  border-radius: 12px;
  background: #fff7e8;
  color: #d08a42;
  font-size: 17px;
}
.task-row__state-icon.is-ready {
  background: #dff6e5;
  color: #237a47;
}
.task-row--done .task-row__state-icon {
  background: #ece6db;
  color: #9a8877;
}
.task-row__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.task-row__title-line {
  display: flex;
  align-items: baseline;
  gap: 2px;
  flex-wrap: wrap;
}
.task-row__title {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.45;
  word-break: break-word;
}
.task-progress-text {
  color: var(--rest-muted, #8a725f);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.task-progress {
  height: 6px;
  max-width: 360px;
  border-radius: 999px;
  background: rgba(119, 82, 45, 0.1);
  overflow: hidden;
}
.task-progress__fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #77bf8d, #3f8f5b);
  transition: width 0.25s ease;
}
.task-row--done .task-progress__fill {
  background: #c4b7a5;
}
.task-rewards {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.task-reward {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px 2px 5px;
  border-radius: 999px;
  border: 1px solid rgba(119, 82, 45, 0.1);
  background: #fff;
  color: #4b3626;
  font-size: 12px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.task-reward img {
  width: 20px;
  height: 20px;
  object-fit: contain;
}
.task-reward__fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #4a91d3;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}
.task-reward--gold { border-color: rgba(211, 160, 54, 0.28); background: #fffaf0; }
.task-reward--green { border-color: rgba(63, 143, 91, 0.28); background: #f5fbf6; }
.task-reward--blue { border-color: rgba(74, 145, 211, 0.28); background: #f4f9ff; }
.task-reward--sky { border-color: rgba(74, 145, 211, 0.28); background: #f4f9ff; }
.task-reward--purple { border-color: rgba(140, 104, 196, 0.26); background: #faf6ff; }
.task-reward--amber { border-color: rgba(214, 139, 47, 0.28); background: #fff8ee; }
.task-reward--orange { border-color: rgba(220, 108, 40, 0.28); background: #fff6ef; }
.task-reward--pink { border-color: rgba(203, 108, 152, 0.26); background: #fff5f9; }

.task-row__action {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 76px;
}
.task-state {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border-radius: 999px;
  background: #f1ece3;
  color: var(--rest-muted, #8a725f);
  font-size: 12px;
  white-space: nowrap;
}
.task-state--done {
  background: #e9e4dc;
  color: #8b7c6c;
}

.task-refresh {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 12px 2px;
  color: var(--rest-muted, #8a725f);
  font-size: 13px;
}
.task-refresh b {
  color: #5c4330;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.task-refresh__clock {
  display: inline-flex;
  font-size: 15px;
}

@media (max-width: 640px) {
  .task-hero {
    padding: 14px;
  }
  .task-row {
    align-items: flex-start;
    flex-wrap: wrap;
    padding: 12px;
  }
  .task-row__main {
    flex-basis: calc(100% - 50px);
  }
  .task-row__action {
    width: 100%;
    padding-left: 46px;
  }
}

/* 暗色模式：任务面板的背景、徽标、奖励与状态全部改为跟随餐厅页 --rest-* 语义变量，
   避免浅色内置背景与暗色主题继承来的浅色文字叠加造成不可读。 */
.dark .task-page .task-hero {
  background:
    radial-gradient(circle at 88% 18%, rgba(242, 166, 90, 0.16), transparent 42%),
    linear-gradient(120deg, var(--rest-card, #1c232e), var(--rest-card-soft, #222a36));
  box-shadow: var(--ui-shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.28));
}
.dark .task-page .task-hero__badge {
  background: var(--rest-ok-bg, rgba(74, 222, 128, 0.13));
  color: var(--rest-green, #6fd08c);
}
.dark .task-page .task-error {
  background: var(--rest-warn-bg, rgba(248, 113, 113, 0.15));
  color: var(--rest-danger-ink, #ff9b94);
}
.dark .task-page .task-loading,
.dark .task-page .task-empty {
  background: var(--rest-soft, #232b36);
  border-color: var(--rest-line, rgba(255, 255, 255, 0.09));
}
.dark .task-page .task-section {
  background: var(--rest-card, #1c232e);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.3);
}
.dark .task-page .task-section--daily {
  background: linear-gradient(180deg, var(--rest-card-soft, #222a36), var(--rest-card, #1c232e));
}
.dark .task-page .task-section--growth {
  background: linear-gradient(180deg, var(--rest-card, #1c232e), var(--rest-card-soft, #222a36));
}
.dark .task-page .task-section__icon {
  background: var(--rest-orange-soft, rgba(242, 166, 90, 0.16));
  color: var(--rest-accent-ink, #ffc07a);
}
.dark .task-page .task-section__icon--daily {
  background: var(--ui-primary-soft, rgba(125, 211, 252, 0.12));
  color: var(--ui-primary, #7dd3fc);
}
.dark .task-page .task-section__icon--growth {
  background: var(--rest-ok-bg, rgba(74, 222, 128, 0.13));
  color: var(--rest-green, #6fd08c);
}
.dark .task-page .task-section__count {
  background: var(--rest-soft, #232b36);
  color: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-row {
  background: var(--rest-soft, #232b36);
  border-color: var(--rest-line, rgba(255, 255, 255, 0.09));
  color: var(--rest-ink, #e8ecf3);
}
.dark .task-page .task-row:hover {
  border-color: rgba(242, 166, 90, 0.35);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
}
.dark .task-page .task-row--ready {
  border-color: rgba(111, 208, 140, 0.4);
  background: linear-gradient(100deg, var(--rest-card-soft, #222a36), color-mix(in srgb, #4ade80 10%, var(--rest-card-soft, #222a36)));
}
.dark .task-page .task-row--done {
  background: color-mix(in srgb, var(--rest-card, #1c232e) 70%, var(--rest-soft, #232b36));
}
.dark .task-page .task-row--locked {
  opacity: 1;
}
.dark .task-page .task-row--locked .task-row__title,
.dark .task-page .task-row--done .task-row__title {
  color: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-row__state-icon {
  background: var(--rest-orange-soft, rgba(242, 166, 90, 0.16));
  color: var(--rest-accent-ink, #ffc07a);
}
.dark .task-page .task-row__state-icon.is-ready {
  background: var(--rest-ok-bg, rgba(74, 222, 128, 0.13));
  color: var(--rest-green, #6fd08c);
}
.dark .task-page .task-row--locked .task-row__state-icon,
.dark .task-page .task-row--done .task-row__state-icon {
  background: var(--rest-track, #333c49);
  color: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-progress {
  background: var(--rest-track, #333c49);
}
.dark .task-page .task-progress__fill {
  background: var(--rest-green, #6fd08c);
}
.dark .task-page .task-row--done .task-progress__fill {
  background: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-reward {
  background: var(--rest-input, #1a202a);
  border-color: var(--rest-line, rgba(255, 255, 255, 0.09));
  color: var(--rest-ink, #e8ecf3);
}
.dark .task-page .task-reward__fallback {
  background: var(--rest-track, #333c49);
  color: var(--rest-ink, #e8ecf3);
}
.dark .task-page .task-reward--gold {
  border-color: rgba(251, 191, 36, 0.32);
  background: rgba(251, 191, 36, 0.1);
}
.dark .task-page .task-reward--green {
  border-color: rgba(111, 208, 140, 0.32);
  background: rgba(111, 208, 140, 0.1);
}
.dark .task-page .task-reward--blue,
.dark .task-page .task-reward--sky {
  border-color: rgba(96, 165, 250, 0.32);
  background: rgba(96, 165, 250, 0.1);
}
.dark .task-page .task-reward--purple {
  border-color: rgba(167, 139, 250, 0.32);
  background: rgba(167, 139, 250, 0.1);
}
.dark .task-page .task-reward--amber {
  border-color: rgba(251, 191, 36, 0.32);
  background: rgba(251, 191, 36, 0.1);
}
.dark .task-page .task-reward--orange {
  border-color: rgba(251, 146, 60, 0.32);
  background: rgba(251, 146, 60, 0.1);
}
.dark .task-page .task-reward--pink {
  border-color: rgba(244, 114, 182, 0.32);
  background: rgba(244, 114, 182, 0.1);
}
.dark .task-page .task-state {
  background: var(--rest-track, #333c49);
  color: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-state--done {
  background: var(--rest-soft, #232b36);
  color: var(--rest-muted, #b4bdcb);
}
.dark .task-page .task-refresh b {
  color: var(--rest-ink, #e8ecf3);
}
</style>
