<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import { getPlatformClass, getPlatformLabel, useAccountStore } from '@/stores/account'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'

/**
 * 口令码兑换。
 *
 * 口令码是账号维度的动作，和当前浏览的是农场还是牧场无关，所以它不放在游戏场景页里，
 * 也不跟着个人页的「我的农场 / 我的背包 / 我的任务」走：放在设置里单列一个分区，
 * 一次只兑当前账号、只兑某几个账号、或者全选统一兑，都在同一处完成。
 */
interface GiftCodeResult {
  accountId: string
  ok: boolean
  outcomeUnknown?: boolean
  items?: Array<{ id?: number, count?: number, name?: string }>
  message?: string
}

const accountStore = useAccountStore()
const { accounts, currentAccountId } = storeToRefs(accountStore)

const code = ref('')
const selectedIds = ref<string[]>([])
const submitting = ref(false)
const results = ref<GiftCodeResult[]>([])
const summary = ref('')
const error = ref('')
// 用户手动改过选择后，切号不再覆盖选择。
const touched = ref(false)

const accountList = computed(() => accounts.value || [])
const selectedSet = computed(() => new Set(selectedIds.value.map(String)))
const allSelected = computed(() => accountList.value.length > 0 && selectedIds.value.length === accountList.value.length)

function accountOf(accountId: string) {
  return accountList.value.find(item => String(item.id) === String(accountId))
}

function nameOf(accountId: string) {
  const account = accountOf(accountId)
  return account?.name || account?.nick || String(accountId)
}

function platformOf(accountId: string) {
  return getPlatformLabel(accountOf(accountId)?.platform)
}

function platformClassOf(accountId: string) {
  return getPlatformClass(accountOf(accountId)?.platform)
}

function toggle(accountId: string) {
  touched.value = true
  const id = String(accountId)
  const index = selectedIds.value.indexOf(id)
  if (index >= 0)
    selectedIds.value.splice(index, 1)
  else
    selectedIds.value.push(id)
}

function selectAll() {
  touched.value = true
  selectedIds.value = accountList.value.map(account => String(account.id))
}

function selectCurrent() {
  touched.value = true
  const id = String(currentAccountId.value || '')
  selectedIds.value = id ? [id] : []
}

function clearSelection() {
  touched.value = true
  selectedIds.value = []
}

function rewardText(items: GiftCodeResult['items']): string {
  if (!Array.isArray(items) || items.length === 0)
    return ''
  return items
    .map(item => `${item?.name || `物品#${item?.id ?? '?'}`} ×${item?.count ?? 0}`)
    .join('、')
}

function resultText(result: GiftCodeResult): string {
  if (result.ok)
    return rewardText(result.items) ? `兑换成功：${rewardText(result.items)}` : (result.message || '兑换成功')
  return result.message || '兑换失败'
}

/** 结果色只表达三种含义：成功、结果未知（可能已到账）、失败。 */
function resultTone(result: GiftCodeResult): string {
  if (result.ok)
    return 'is-ok'
  if (result.outcomeUnknown)
    return 'is-warn'
  return 'is-danger'
}

function errorMessage(reason: unknown): string {
  const raw = reason as any
  if (raw?.response?.data?.error || raw?.response?.data?.message)
    return String(raw.response.data.error || raw.response.data.message)
  return String(raw?.message || '兑换失败')
}

async function redeem() {
  const text = code.value.trim()
  if (!text) {
    error.value = '请输入口令码'
    return
  }
  if (selectedIds.value.length === 0) {
    error.value = '请至少选择一个账号'
    return
  }

  submitting.value = true
  error.value = ''
  summary.value = ''
  results.value = []
  try {
    const { data } = await api.post('/api/giftcode/redeem', {
      code: text,
      accountIds: selectedIds.value,
    }, { timeout: 60000 })
    if (data?.ok) {
      results.value = (data.data?.results || []) as GiftCodeResult[]
      summary.value = data.message || ''
    }
    else {
      error.value = errorMessage(data) || '兑换失败'
    }
  }
  catch (reason) {
    error.value = errorMessage(reason)
  }
  finally {
    submitting.value = false
  }
}

onMounted(() => {
  const id = String(currentAccountId.value || '')
  if (id)
    selectedIds.value = [id]
})

watch(currentAccountId, (id) => {
  if (touched.value || !id)
    return
  selectedIds.value = [String(id)]
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div class="min-w-0">
        <h3 class="t-section-title">
          口令码兑换
        </h3>
        <p class="mt-1 text-[var(--text-meta)] text-[var(--text-3)]">
          把同一个口令码发给你选中的账号，奖励由游戏服务端发放到背包或邮箱。
        </p>
      </div>
      <span class="gift-count" :class="{ 'is-all': allSelected }">
        已选 {{ selectedIds.length }} / {{ accountList.length }} 个账号
      </span>
    </div>

    <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
      <div class="min-w-0 flex-1">
        <BaseInput
          v-model="code"
          label="口令码 / 礼包码"
          placeholder="粘贴或输入游戏内发放的口令码"
          :disabled="submitting"
          @keyup.enter="redeem"
        />
      </div>
      <BaseButton
        variant="primary"
        size="sm"
        class="shrink-0"
        :loading="submitting"
        :disabled="submitting || selectedIds.length === 0"
        @click="redeem"
      >
        立即兑换
      </BaseButton>
    </div>

    <div class="ui-subtle-panel p-3">
      <div class="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span class="text-xs text-[var(--text-3)]">选择要兑换的账号</span>
        <div class="flex flex-wrap items-center gap-3">
          <button type="button" class="gift-link is-primary" :disabled="submitting || accountList.length === 0" @click="selectAll">
            全选
          </button>
          <button type="button" class="gift-link" :disabled="submitting || !currentAccountId" @click="selectCurrent">
            仅当前账号
          </button>
          <button type="button" class="gift-link is-muted" :disabled="submitting || selectedIds.length === 0" @click="clearSelection">
            清空
          </button>
        </div>
      </div>

      <p v-if="accountList.length === 0" class="py-1 text-xs text-[var(--text-3)]">
        暂无账号，请先在「账号管理」里添加账号。
      </p>
      <div v-else class="flex flex-wrap gap-2">
        <button
          v-for="account in accountList"
          :key="String(account.id)"
          type="button"
          class="gift-account"
          :class="{ 'is-active': selectedSet.has(String(account.id)) }"
          :aria-pressed="selectedSet.has(String(account.id))"
          :disabled="submitting"
          @click="toggle(String(account.id))"
        >
          <span v-if="platformOf(String(account.id))" class="rounded px-1.5 py-0.5 text-[11px] font-medium" :class="platformClassOf(String(account.id))">
            {{ platformOf(String(account.id)) }}
          </span>
          <span class="gift-account-name">{{ nameOf(String(account.id)) }}</span>
          <span
            v-if="selectedSet.has(String(account.id))"
            class="i-carbon-checkmark gift-account-check"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>

    <p class="text-xs leading-relaxed text-[var(--text-3)]">
      同一口令码在同一账号通常只能使用一次；请求发出后如果没有收到回包，结果会标为「未知」，请先检查背包或邮箱，不要立即重复兑换。
    </p>

    <div v-if="summary" class="gift-note is-ok">
      {{ summary }}
    </div>
    <div v-if="error" class="gift-note is-danger">
      {{ error }}
    </div>

    <div v-if="results.length" class="gift-results">
      <div v-for="result in results" :key="String(result.accountId)" class="gift-result">
        <span class="gift-result-account">
          <span v-if="platformOf(String(result.accountId))">{{ platformOf(String(result.accountId)) }}</span>
          {{ nameOf(String(result.accountId)) }}
        </span>
        <span class="gift-result-text" :class="resultTone(result)">
          {{ resultText(result) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gift-count {
  flex: none;
  padding: 0.1875rem 0.625rem;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-pill);
  background: var(--surface-2);
  color: var(--text-3);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gift-count.is-all {
  border-color: color-mix(in srgb, var(--theme-primary) 40%, transparent);
  background: color-mix(in srgb, var(--theme-primary) 12%, transparent);
  color: var(--theme-primary);
}

.gift-link {
  color: var(--text-2);
  font-size: 0.75rem;
  transition: color 120ms ease;
}

.gift-link:hover:not(:disabled) {
  color: var(--text-1);
  text-decoration: underline;
}

.gift-link.is-primary {
  color: var(--theme-primary);
}

.gift-link.is-muted {
  color: var(--text-3);
}

.gift-link:disabled {
  opacity: 0.4;
}

.gift-account {
  display: inline-flex;
  max-width: 100%;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-sm);
  background: var(--surface-1);
  color: var(--text-2);
  font-size: 0.75rem;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.gift-account:hover:not(:disabled) {
  border-color: var(--surface-border-strong);
  color: var(--text-1);
}

.gift-account.is-active {
  border-color: var(--theme-primary);
  background: color-mix(in srgb, var(--theme-primary) 10%, transparent);
  color: var(--theme-primary);
}

.gift-account:disabled {
  opacity: 0.55;
}

.gift-account-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gift-account-check {
  flex: none;
  font-size: 0.8125rem;
}

.gift-note {
  padding: 0.5rem 0.75rem;
  border-radius: var(--r-sm);
  font-size: var(--text-meta);
}

.gift-note.is-ok {
  background: color-mix(in srgb, var(--success) 12%, transparent);
  color: var(--success);
}

.gift-note.is-danger {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}

.gift-results {
  overflow: hidden;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-md);
}

.gift-result {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  font-size: var(--text-meta);
}

.gift-result + .gift-result {
  border-top: 1px solid var(--surface-border);
}

.gift-result-account {
  flex: none;
  color: var(--text-1);
  font-weight: 500;
}

.gift-result-text {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}

.gift-result-text.is-ok {
  color: var(--success);
}

.gift-result-text.is-warn {
  color: var(--warning);
}

.gift-result-text.is-danger {
  color: var(--danger);
}
</style>
