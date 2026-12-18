<script setup lang="ts">
/**
 * 琼酿换万金面板：Activity.vue 统一入口下的活动详情页。
 * 沿用本项目 UnoCSS 原子类 + BaseButton/BaseInput + 主题渐变头图的 Panel 风格。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAccountStore } from '@/stores/account'
import { useQingmeiStore, type QingmeiIngredient } from '@/stores/qingmei'
import { useToastStore } from '@/stores/toast'

const emit = defineEmits<{ back: [] }>()

const accountStore = useAccountStore()
const toast = useToastStore()
const store = useQingmeiStore()
const accountId = computed(() => String(accountStore.currentAccount?.id ?? ''))
const activity = computed(() => store.state)

const selectedCounts = ref<Record<string, string>>({})
const busy = computed(() => !!store.pending || store.loading)
const ingredients = computed(() => activity.value?.ingredients || [])
const selectedTotal = computed(() => Object.values(selectedCounts.value).reduce((sum, value) => sum + (Number(value) || 0), 0))
const quotes = computed(() => (activity.value?.quoteTotals || []).map((total, index) => ({
  round: index + 1,
  unitPrice: activity.value?.quotePrices[index] || '0',
  total,
})))
const canStart = computed(() => !!activity.value?.actions.start.enabled && !activity.value?.started && selectedTotal.value > 0)
const canContinue = computed(() => !!activity.value?.actions.continue.enabled)
const canSettle = computed(() => !!activity.value?.actions.settle.enabled)

function fmt(value: string | number | null | undefined) {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '0'
}
function formatTime(value?: string) {
  const n = Number(value || 0)
  return n > 0 ? new Date(n * 1000).toLocaleString('zh-CN', { hour12: false }) : '—'
}
function toggleIngredient(item: QingmeiIngredient) {
  if (busy.value) return
  const next = { ...selectedCounts.value }
  if (next[item.uid]) delete next[item.uid]
  else next[item.uid] = item.count
  selectedCounts.value = next
}
function setCount(uid: string, value: unknown) {
  selectedCounts.value = { ...selectedCounts.value, [uid]: String(value ?? '') }
}
function resetSelection() {
  selectedCounts.value = {}
}
async function refresh() {
  if (!accountId.value || busy.value) return
  const ok = await store.load(accountId.value, true)
  if (!ok && store.error) toast.error(store.error)
}
async function claimSeed() {
  if (busy.value || !activity.value?.actions.claimSeed.enabled) return
  const result = await store.claimSeed(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '黑布林种子已领取' : '领取失败'))
}
async function startBrew() {
  if (!canStart.value || busy.value) return
  const list = Object.entries(selectedCounts.value)
    .filter(([, count]) => String(count).trim() !== '')
    .map(([uid, count]) => ({ uid, count: String(count).trim() }))
  if (!list.length) { toast.error('至少选择一组黑布林'); return }
  for (const item of list) {
    const source = ingredients.value.find(entry => entry.uid === item.uid)
    const number = Number(item.count)
    if (!Number.isInteger(number) || number <= 0) { toast.error('投入数量必须是正整数'); return }
    if (source && number > Number(source.count)) { toast.error('投入数量超过背包拥有数量'); return }
  }
  const result = await store.startBrew(list, accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已开始酿造' : '开始酿造失败'))
  if (result.ok) resetSelection()
}
async function continueBrew() {
  if (!canContinue.value || busy.value) return
  const result = await store.continueBrew(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已生成新报价' : '继续酿造失败'))
}
async function settleBrew() {
  if (!canSettle.value || busy.value) return
  const result = await store.settleBrew(accountId.value)
  toast[result.ok ? 'success' : 'error'](result.message || (result.ok ? '已出售' : '出售失败'))
}

watch(accountId, (id) => {
  resetSelection()
  if (id) void store.load(id)
  else store.clear()
}, { immediate: true })

let timer: ReturnType<typeof setInterval> | null = null
function visibilityChanged() {
  if (document.visibilityState === 'visible' && accountId.value) void store.load(accountId.value)
}
onMounted(() => {
  document.addEventListener('visibilitychange', visibilityChanged)
  timer = setInterval(() => {
    if (document.visibilityState === 'visible' && accountId.value) void store.load(accountId.value)
  }, 60_000)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', visibilityChanged)
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <button class="inline-flex items-center gap-1.5 text-sm text-gray-500 transition hover:text-gray-900 dark:hover:text-white" @click="emit('back')">
        <span class="i-carbon-arrow-left" />
        返回活动列表
      </button>
      <BaseButton variant="secondary" size="sm" :loading="store.loading" :disabled="busy" @click="refresh">
        刷新
      </BaseButton>
    </div>

    <section class="overflow-hidden rounded-lg bg-white shadow-sm dark:bg-gray-800">
      <div class="from-emerald-500 to-lime-500 bg-gradient-to-r px-5 py-4 text-white">
        <div class="flex items-center gap-3">
          <div class="i-carbon-fruit-bowl text-3xl" />
          <div>
            <h2 class="text-lg font-bold">
              {{ activity?.name || '琼酿换万金' }}
            </h2>
            <p class="mt-0.5 text-sm text-white/85">
              投入黑布林，逐轮查看报价，在合适的时机出售紫琼酿
            </p>
          </div>
        </div>
      </div>

      <div class="p-5">
        <div v-if="store.error" class="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
          {{ store.error }}
        </div>

        <div v-if="!activity" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/30 dark:text-gray-400">
          <span v-if="store.loading">正在加载琼酿换万金活动…</span>
          <span v-else>当前账号暂未发现琼酿换万金活动</span>
        </div>

        <template v-else>
          <div class="grid gap-4 lg:grid-cols-2">
            <div class="rounded-lg border border-emerald-100 bg-emerald-50/60 p-4 dark:border-emerald-900/40 dark:bg-emerald-900/10">
              <div class="flex items-center justify-between gap-2">
                <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
                  今日种子
                </div>
                <span v-if="activity.dailySeed.claimed" class="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-200">
                  今日已领取
                </span>
              </div>
              <div class="mt-3 flex items-center gap-3">
                <div class="grid h-16 w-16 shrink-0 place-items-center rounded-lg bg-white dark:bg-gray-800">
                  <img v-if="activity.dailySeed.reward.image" :src="activity.dailySeed.reward.image" alt="黑布林种子" class="h-14 w-14 object-contain">
                  <div v-else class="i-carbon-sprout text-3xl text-emerald-500" />
                </div>
                <div class="min-w-0">
                  <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
                    {{ activity.dailySeed.reward.name || '黑布林种子' }}
                    <span class="text-emerald-600 dark:text-emerald-300">× {{ fmt(activity.dailySeed.reward.count || '24') }}</span>
                  </div>
                  <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {{ formatTime(activity.startTime) }} — {{ formatTime(activity.endTime) }}
                  </div>
                </div>
              </div>
              <BaseButton
                class="mt-4 w-full"
                variant="primary"
                :loading="store.pending === 'claimSeed'"
                :disabled="busy || !activity.actions.claimSeed.enabled"
                @click="claimSeed"
              >
                {{ activity.dailySeed.claimed ? '种子已领取' : '领取今日黑布林种子' }}
              </BaseButton>
            </div>

            <div class="rounded-lg border border-gray-100 bg-gray-50/70 p-4 dark:border-gray-700 dark:bg-gray-900/25">
              <div class="flex items-center justify-between gap-2">
                <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
                  我的材料
                </div>
                <span class="text-xs text-gray-500 dark:text-gray-400">
                  {{ activity.rewardItem.name || '金豆豆' }}余额
                  <strong class="text-amber-600 dark:text-amber-300">{{ activity.rewardBalanceKnown ? fmt(activity.rewardBalance) : '--' }}</strong>
                </span>
              </div>
              <div class="mt-3 flex items-center gap-3">
                <div class="grid h-16 w-16 shrink-0 place-items-center rounded-lg bg-white dark:bg-gray-800">
                  <img v-if="activity.ingredient.image" :src="activity.ingredient.image" alt="黑布林" class="h-14 w-14 object-contain">
                  <div v-else class="i-carbon-fruit-bowl text-3xl text-lime-600 dark:text-lime-300" />
                </div>
                <div class="min-w-0">
                  <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
                    {{ activity.ingredient.name || '黑布林' }}
                    <span class="text-emerald-600 dark:text-emerald-300">× {{ activity.balanceKnown ? fmt(activity.balance) : '--' }}</span>
                  </div>
                  <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    当前酿造：{{ activity.currentRound ? `第 ${activity.currentRound}/${activity.maxRounds} 轮` : '尚未开始' }}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="mt-5 border-t border-gray-100 pt-5 dark:border-gray-700">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-base text-gray-900 font-semibold dark:text-gray-100">
                紫琼酿
              </h3>
              <div class="flex flex-wrap gap-2">
                <BaseButton v-if="activity.started && canContinue" variant="secondary" size="sm" :loading="store.pending === 'continue'" :disabled="busy" @click="continueBrew">
                  继续酿造
                </BaseButton>
                <BaseButton v-if="activity.started && canSettle" variant="primary" size="sm" :loading="store.pending === 'settle'" :disabled="busy" @click="settleBrew">
                  分享并出售（1.5 倍）
                </BaseButton>
              </div>
            </div>

            <div v-if="activity.quote" class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
              第 {{ activity.quote.round }} 轮报价：{{ fmt(activity.quote.totalGold) }} {{ activity.rewardItem.name || '金豆豆' }}
              <span v-if="activity.quote.doubled" class="ml-1 rounded bg-amber-200 px-1.5 py-0.5 text-xs text-amber-900">暴击</span>
            </div>

            <div v-if="!activity.started" class="mt-4 space-y-3">
              <div v-if="ingredients.length === 0" class="rounded-lg bg-gray-50 px-4 py-3 text-sm text-gray-500 dark:bg-gray-900/30 dark:text-gray-400">
                背包暂无可投入的黑布林
              </div>
              <div v-for="item in ingredients" :key="item.key" class="flex flex-wrap items-center gap-3 rounded-lg border border-gray-100 p-3 dark:border-gray-700">
                <label class="flex min-w-0 flex-1 items-center gap-3">
                  <input
                    type="checkbox"
                    class="h-4 w-4 accent-emerald-600"
                    :checked="!!selectedCounts[item.uid]"
                    :disabled="busy"
                    @change="toggleIngredient(item)"
                  >
                  <span class="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-gray-50 dark:bg-gray-900/40">
                    <img v-if="item.image" :src="item.image" alt="" class="h-9 w-9 object-contain">
                    <span v-else class="i-carbon-fruit-bowl text-2xl text-lime-600" />
                  </span>
                  <span class="min-w-0">
                    <span class="block truncate text-sm text-gray-900 font-medium dark:text-gray-100">
                      {{ item.name || '黑布林' }}
                      <span v-if="item.mutantTypeNames.length" class="ml-1 rounded bg-violet-100 px-1.5 py-0.5 text-xs text-violet-700 dark:bg-violet-900/30 dark:text-violet-200">
                        {{ item.mutantTypeNames.join('、') }}
                      </span>
                    </span>
                    <span class="block text-xs text-gray-500 dark:text-gray-400">
                      UID {{ item.uid }} · 拥有 {{ fmt(item.count) }}
                    </span>
                  </span>
                </label>
                <div v-if="selectedCounts[item.uid]" class="w-36">
                  <BaseInput
                    :model-value="selectedCounts[item.uid]"
                    type="number"
                    min="1"
                    :max="item.count"
                    label="投入数量"
                    @update:model-value="setCount(item.uid, $event)"
                  />
                </div>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-3">
                <span class="text-sm text-gray-500 dark:text-gray-400">
                  已选 {{ fmt(selectedTotal) }} 个
                </span>
                <BaseButton variant="primary" :loading="store.pending === 'start'" :disabled="busy || !canStart" @click="startBrew">
                  开始酿造
                </BaseButton>
              </div>
            </div>

            <div v-else-if="quotes.length" class="mt-4 overflow-hidden rounded-lg border border-gray-100 dark:border-gray-700">
              <table class="w-full text-sm">
                <thead class="bg-gray-50 text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
                  <tr>
                    <th class="px-3 py-2 text-left">轮次</th>
                    <th class="px-3 py-2 text-right">单价</th>
                    <th class="px-3 py-2 text-right">总报价</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="quote in quotes" :key="quote.round" class="border-t border-gray-100 dark:border-gray-700">
                    <td class="px-3 py-2">第 {{ quote.round }} 轮</td>
                    <td class="px-3 py-2 text-right">{{ fmt(quote.unitPrice) }}</td>
                    <td class="px-3 py-2 text-right font-medium">{{ fmt(quote.total) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <p v-if="activity.rules" class="mt-5 whitespace-pre-line text-xs text-gray-500 leading-5 dark:text-gray-400">
            {{ activity.rules }}
          </p>
        </template>
      </div>
    </section>
  </div>
</template>