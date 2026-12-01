<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import { getPlatformClass, getPlatformLabel, useAccountStore } from '@/stores/account'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'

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

function resultTone(result: GiftCodeResult): string {
  if (result.ok)
    return 'text-green-600 dark:text-green-400'
  if (result.outcomeUnknown)
    return 'text-amber-600 dark:text-amber-400'
  return 'text-red-600 dark:text-red-400'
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
  <section class="min-w-0 space-y-4 rounded-lg bg-white p-4 shadow-sm dark:bg-gray-800">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex items-start gap-3">
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 dark:bg-rose-900/25 dark:text-rose-400">
          <span class="i-carbon-gift text-xl" />
        </div>
        <div>
          <h3 class="text-base font-bold text-gray-900 dark:text-gray-100">
            口令码兑换
          </h3>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            向已选账号发送游戏内口令码，奖励由游戏服务端发放到背包或邮箱
          </p>
        </div>
      </div>
      <span class="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">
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

    <div class="rounded-lg border border-gray-200 p-3 dark:border-gray-700">
      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-gray-500 dark:text-gray-400">选择要兑换的账号</span>
        <div class="flex flex-wrap items-center gap-3 text-xs">
          <button type="button" class="text-[var(--theme-primary)] hover:underline disabled:opacity-40" :disabled="submitting || accountList.length === 0" @click="selectAll">
            全选
          </button>
          <button type="button" class="text-gray-600 hover:underline disabled:opacity-40 dark:text-gray-300" :disabled="submitting || !currentAccountId" @click="selectCurrent">
            仅当前账号
          </button>
          <button type="button" class="text-gray-500 hover:underline disabled:opacity-40 dark:text-gray-400" :disabled="submitting || selectedIds.length === 0" @click="clearSelection">
            清空
          </button>
        </div>
      </div>

      <div v-if="accountList.length === 0" class="py-2 text-xs text-gray-400">
        暂无账号，请先在设置中添加账号。
      </div>
      <div v-else class="flex flex-wrap gap-2">
        <button
          v-for="account in accountList"
          :key="String(account.id)"
          type="button"
          class="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors"
          :class="selectedSet.has(String(account.id))
            ? 'border-[var(--theme-primary)] bg-gray-50 text-[var(--theme-primary)] dark:bg-gray-700/40'
            : 'border-gray-200 text-gray-600 hover:border-gray-300 dark:border-gray-700 dark:text-gray-300'"
          :disabled="submitting"
          @click="toggle(String(account.id))"
        >
          <span v-if="platformOf(String(account.id))" class="rounded px-1.5 py-0.5 text-[10px] font-medium" :class="platformClassOf(String(account.id))">
            {{ platformOf(String(account.id)) }}
          </span>
          <span class="font-medium">{{ nameOf(String(account.id)) }}</span>
        </button>
      </div>
    </div>

    <p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
      同一口令码在同一账号通常只能使用一次；请求发出后如果没有收到回包，结果会标为「未知」，请先检查背包或邮箱，不要立即重复兑换。
    </p>

    <div v-if="summary" class="rounded-md bg-green-50 px-3 py-2 text-xs text-green-700 dark:bg-green-900/20 dark:text-green-300">
      {{ summary }}
    </div>
    <div v-if="error" class="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-300">
      {{ error }}
    </div>

    <div v-if="results.length" class="divide-y rounded-md border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
      <div v-for="result in results" :key="String(result.accountId)" class="flex items-start gap-2 px-3 py-2 text-xs">
        <span class="mt-0.5 shrink-0 font-medium text-gray-700 dark:text-gray-200">
          {{ platformOf(String(result.accountId)) }} {{ nameOf(String(result.accountId)) }}
        </span>
        <span class="min-w-0 flex-1 break-words" :class="resultTone(result)">
          {{ resultText(result) }}
        </span>
      </div>
    </div>
  </section>
</template>
