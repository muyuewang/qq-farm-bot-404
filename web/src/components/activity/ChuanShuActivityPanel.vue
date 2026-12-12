<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref } from 'vue'
import { ChuanshuPassTab } from '@/components/activity/gameplays/chuanshu'
import { useAccountStore } from '@/stores/account'
import { useTravelStore } from '@/stores/travel'

/** 川蜀纪行活动页只保留战令；宠物旅行是长期玩法，放在「个人 → 宠物旅行」。 */
const emit = defineEmits<{ back: [] }>()

const accountStore = useAccountStore()
const travelStore = useTravelStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pass, passLoading, error, pending } = storeToRefs(travelStore)

const now = ref(Math.floor(Date.now() / 1000))

function accountId() {
  return String(currentAccountId.value || '')
}

const remainingText = computed(() => {
  const end = pass.value?.endTime ?? 0
  if (!end)
    return ''
  const left = end - now.value
  if (left <= 0)
    return '活动已结束'
  const days = Math.floor(left / 86400)
  const hours = Math.floor((left % 86400) / 3600)
  return days > 0 ? `剩余 ${days} 天 ${hours} 小时` : `剩余 ${hours} 小时`
})

const pendingMap = computed<Record<string, boolean>>(() => pending.value ?? {})

async function refresh() {
  const id = accountId()
  if (!id)
    return
  await travelStore.loadPass(id)
}

onMounted(() => {
  refresh()
  const timer = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000)
  }, 30000)
  window.addEventListener('beforeunload', () => clearInterval(timer), { once: true })
})

function claimPass() {
  travelStore.claimPass(accountId())
}
</script>

<template>
  <div class="chuanshu">
      <header class="chuanshu__head">
        <button type="button" class="chuanshu__back" aria-label="返回" @click="emit('back')">
          <span />
        </button>
        <div class="chuanshu__title">
          <h1>川蜀纪行</h1>
          <p>{{ remainingText || '川蜀纪行战令进行中' }}</p>
        </div>
        <button type="button" class="chuanshu__refresh" :disabled="passLoading" @click="refresh">
          {{ passLoading ? '刷新中…' : '刷新' }}
        </button>
      </header>

      <div v-if="!currentAccountId" class="chuanshu__state">
        请先选择账号
      </div>
      <div v-else-if="passLoading && !pass" class="chuanshu__state">
        正在读取川蜀纪行…
      </div>
      <div v-else-if="error && !pass" class="chuanshu__state chuanshu__state--error">
        <span>{{ error }}</span>
        <button type="button" @click="refresh">
          重试
        </button>
      </div>

      <main v-else class="chuanshu__body">
        <ChuanshuPassTab
          :pass="pass"
          :pending="pendingMap.claimPass"
          @claim="claimPass"
        />
      </main>
  </div>
</template>

<style scoped>
.chuanshu {
  display: flex;
  flex-direction: column;
  min-height: 420px;
  background: color-mix(in srgb, var(--ui-bg-soft) 62%, var(--ui-surface-solid));
}
.chuanshu__head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 18px 10px;
}
.chuanshu__back {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border: 1px solid var(--ui-border);
  border-radius: 9px;
  background: var(--ui-surface-solid);
  cursor: pointer;
}
.chuanshu__back span {
  width: 8px;
  height: 8px;
  margin-left: 3px;
  border-left: 1.6px solid var(--ui-ink);
  border-bottom: 1.6px solid var(--ui-ink);
  transform: rotate(45deg);
}
.chuanshu__back:hover {
  border-color: var(--ui-border-strong);
}
.chuanshu__title {
  flex: 1;
  min-width: 0;
}
.chuanshu__title h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--ui-ink);
}
.chuanshu__title p {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.chuanshu__refresh {
  padding: 6px 14px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--ui-muted);
  background: var(--ui-surface-solid);
  cursor: pointer;
}
.chuanshu__refresh:hover:not(:disabled) {
  color: var(--ui-ink);
  border-color: var(--ui-border-strong);
}
.chuanshu__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 20px;
}
.chuanshu__state {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--ui-muted);
}
.chuanshu__state--error {
  color: var(--ui-danger);
}
.chuanshu__state button {
  padding: 5px 14px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--ui-ink);
  background: var(--ui-surface-solid);
  cursor: pointer;
}
@media (max-width: 720px) {
  .chuanshu__head {
    padding: 12px 12px 8px;
  }
  .chuanshu__body {
    padding: 12px 12px 18px;
  }
}
</style>
