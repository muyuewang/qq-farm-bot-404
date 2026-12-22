<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import {
  DEFAULT_MYSTERY_SHOP_BUY_TYPES,
  DEFAULT_MYSTERY_SHOP_SEED_TIERS,
  MYSTERY_SHOP_BUY_TYPE_OPTIONS,
  MYSTERY_SHOP_SEED_TIER_OPTIONS,
  mysteryShopSeedTierBadge,
  mysteryShopSeedTierLabel,
} from '@/utils/mystery-shop'

interface MysterySeedOption {
  seedId: number
  name: string
  rarity: number
  image: string
}

const automation = defineModel<Record<string, any>>({ required: true })

const mysterySeedCatalog = ref<MysterySeedOption[]>([])
const mysterySeedLoading = ref(false)
const mysterySeedLoaded = ref(false)
const mysterySeedError = ref('')
const mysterySeedSearch = ref('')
const showSpecificSeeds = ref(false)

const selectedBuyTypes = computed<string[]>(() => Array.isArray(automation.value?.mystery_shop_buy_types)
  ? automation.value.mystery_shop_buy_types
  : [])
const seedBuySelected = computed(() => selectedBuyTypes.value.includes('seed'))
const selectedSeedTiers = computed<number[]>(() => Array.isArray(automation.value?.mystery_shop_seed_tiers)
  ? automation.value.mystery_shop_seed_tiers.map(Number)
  : [])
const selectedSeedIds = computed<number[]>(() => Array.isArray(automation.value?.mystery_shop_seed_ids)
  ? automation.value.mystery_shop_seed_ids.map(Number)
  : [])
const hasSeedRequirement = computed(() => selectedSeedTiers.value.length > 0 || selectedSeedIds.value.length > 0)

const selectedSeedChips = computed(() => selectedSeedIds.value.map((seedId) => {
  const found = mysterySeedCatalog.value.find(seed => seed.seedId === seedId)
  return {
    seedId,
    label: found ? seedDisplayName(found.name) : `种子 #${seedId}`,
    badge: found ? mysteryShopSeedTierBadge(found.rarity) : '其他',
  }
}))

const filteredMysterySeeds = computed(() => {
  const query = mysterySeedSearch.value.trim().toLowerCase()
  if (!query)
    return mysterySeedCatalog.value
  return mysterySeedCatalog.value.filter((seed) => {
    const text = `${seedDisplayName(seed.name)} ${mysteryShopSeedTierBadge(seed.rarity)}`.toLowerCase()
    return text.includes(query)
  })
})

function seedDisplayName(name: string) {
  return name.endsWith('种子') ? name : `${name}种子`
}

function ensureArrays() {
  if (!automation.value)
    return
  if (!Array.isArray(automation.value.mystery_shop_buy_types))
    automation.value.mystery_shop_buy_types = [...DEFAULT_MYSTERY_SHOP_BUY_TYPES]
  if (!Array.isArray(automation.value.mystery_shop_seed_tiers))
    automation.value.mystery_shop_seed_tiers = [...DEFAULT_MYSTERY_SHOP_SEED_TIERS]
  if (!Array.isArray(automation.value.mystery_shop_seed_ids))
    automation.value.mystery_shop_seed_ids = []
}

async function loadMysterySeedCatalog() {
  if (mysterySeedLoading.value || mysterySeedLoaded.value)
    return
  mysterySeedLoading.value = true
  mysterySeedError.value = ''
  try {
    const { data } = await api.get('/api/config/seeds')
    if (!data?.ok)
      throw new Error(data?.error || '读取种子配置失败')
    mysterySeedCatalog.value = (Array.isArray(data.data) ? data.data : [])
      .map((entry: any): MysterySeedOption => ({
        seedId: Number(entry?.seedId) || 0,
        name: String(entry?.name || ''),
        rarity: Number(entry?.rarity) || 0,
        image: typeof entry?.image === 'string' ? entry.image : '',
      }))
      .filter((seed: MysterySeedOption) => seed.seedId > 0 && seed.name)
      .sort((a: MysterySeedOption, b: MysterySeedOption) => b.rarity - a.rarity || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    mysterySeedLoaded.value = true
  }
  catch (error: any) {
    mysterySeedError.value = error?.response?.data?.error || error?.message || '读取种子配置失败'
  }
  finally {
    mysterySeedLoading.value = false
  }
}

function setSpecificSeedsEnabled(enabled: boolean) {
  showSpecificSeeds.value = enabled
  if (!enabled)
    automation.value.mystery_shop_seed_ids = []
}

function onSpecificSeedsChange(event: Event) {
  setSpecificSeedsEnabled((event.target as HTMLInputElement).checked)
}

function removeSpecificSeed(seedId: number) {
  automation.value.mystery_shop_seed_ids = selectedSeedIds.value.filter(id => id !== seedId)
  if (selectedSeedIds.value.length === 0)
    showSpecificSeeds.value = false
}

function retryMysterySeedCatalog() {
  mysterySeedLoaded.value = false
  void loadMysterySeedCatalog()
}

watch(automation, (next) => {
  ensureArrays()
  showSpecificSeeds.value = Array.isArray(next?.mystery_shop_seed_ids) && next.mystery_shop_seed_ids.length > 0
}, { immediate: true })

onMounted(() => {
  void loadMysterySeedCatalog()
})
</script>

<template>
  <div class="space-y-4">
    <section class="border border-gray-100 rounded-lg p-4 space-y-3 dark:border-gray-700">
      <div>
        <div class="mb-2 text-sm text-gray-700 font-medium dark:text-gray-300">
          允许购买的商品类型
        </div>
        <div class="grid gap-2 sm:grid-cols-3">
          <label
            v-for="option in MYSTERY_SHOP_BUY_TYPE_OPTIONS"
            :key="option.value"
            class="flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 px-3 py-2.5 dark:border-gray-700"
            :class="selectedBuyTypes.includes(option.value) ? 'bg-blue-50/70 dark:bg-blue-950/20' : 'bg-white dark:bg-gray-800'"
          >
            <input
              v-model="automation.mystery_shop_buy_types"
              :value="option.value"
              type="checkbox"
              class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--theme-primary)]"
            >
            <span class="min-w-0">
              <span class="block text-sm text-gray-800 font-medium dark:text-gray-100">{{ option.label }}</span>
              <span class="mt-0.5 block text-xs text-gray-500 leading-4 dark:text-gray-400">{{ option.description }}</span>
            </span>
          </label>
        </div>
        <p class="mt-2 text-xs text-gray-500 leading-5 dark:text-gray-400">
          只有商品属于已勾选类型才会自动购买；全部不选时不会自动购买。
        </p>
      </div>
    </section>

    <section
      v-if="seedBuySelected"
      class="border border-gray-100 rounded-lg p-4 space-y-3 dark:border-gray-700"
    >
      <div>
        <div class="mb-2 text-sm text-gray-700 font-medium dark:text-gray-300">
          种子购买要求（可多选）
        </div>
        <div class="grid gap-2 sm:grid-cols-2">
          <label
            v-for="option in MYSTERY_SHOP_SEED_TIER_OPTIONS"
            :key="option.value"
            class="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-800 dark:border-gray-700 dark:text-gray-100"
          >
            <input
              v-model="automation.mystery_shop_seed_tiers"
              :value="option.value"
              type="checkbox"
              class="h-4 w-4 shrink-0 accent-[var(--theme-primary)]"
            >
            {{ option.label }}
          </label>
          <label class="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-800 dark:border-gray-700 dark:text-gray-100">
            <input
              :checked="showSpecificSeeds"
              type="checkbox"
              class="h-4 w-4 shrink-0 accent-[var(--theme-primary)]"
              @change="onSpecificSeedsChange"
            >
            指定种子
          </label>
        </div>
        <p class="mt-2 text-xs text-gray-500 leading-5 dark:text-gray-400">
          种子商品命中任一已勾选星级或指定种子即可自动购买；星级与指定种子取并集。
        </p>
      </div>

      <p
        v-if="!hasSeedRequirement"
        class="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700 leading-5 dark:bg-amber-950/20 dark:text-amber-300"
      >
        当前没有勾选任何星级或具体种子，不会自动购买种子。
      </p>

      <div v-if="showSpecificSeeds" class="border-t border-gray-100 pt-3 space-y-2 dark:border-gray-700">
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="mysterySeedSearch"
            type="search"
            placeholder="搜索种子名称或星级"
            class="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-700 outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
          >
          <span class="text-xs text-gray-500 dark:text-gray-400">已选 {{ selectedSeedIds.length }} 种</span>
        </div>

        <div v-if="selectedSeedChips.length" class="flex flex-wrap gap-1.5">
          <span
            v-for="seed in selectedSeedChips"
            :key="seed.seedId"
            class="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-700 dark:bg-blue-950/30 dark:text-blue-300"
          >
            <span>{{ seed.badge }} · {{ seed.label }}</span>
            <button
              type="button"
              class="text-blue-400 hover:text-blue-700 dark:hover:text-blue-200"
              :aria-label="`移除${seed.label}`"
              @click="removeSpecificSeed(seed.seedId)"
            >
              ×
            </button>
          </span>
        </div>

        <div v-if="mysterySeedLoading" class="py-3 text-center text-xs text-gray-500">
          正在读取种子配置…
        </div>
        <div v-else-if="mysterySeedError" class="flex items-center justify-between gap-3 rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-950/20 dark:text-red-300">
          <span>{{ mysterySeedError }}</span>
          <button type="button" class="shrink-0 underline" @click="retryMysterySeedCatalog">重试</button>
        </div>
        <div v-else class="grid max-h-56 gap-1 overflow-y-auto pr-1 sm:grid-cols-2">
          <label
            v-for="seed in filteredMysterySeeds"
            :key="seed.seedId"
            class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-700/50"
          >
            <input
              v-model="automation.mystery_shop_seed_ids"
              :value="seed.seedId"
              type="checkbox"
              class="h-3.5 w-3.5 shrink-0 accent-[var(--theme-primary)]"
            >
            <span class="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500 dark:bg-gray-700 dark:text-gray-300">
              {{ mysteryShopSeedTierLabel(seed.rarity) ? mysteryShopSeedTierBadge(seed.rarity) : '其他' }}
            </span>
            <span class="truncate">{{ seedDisplayName(seed.name) }}</span>
          </label>
          <p v-if="filteredMysterySeeds.length === 0" class="col-span-full py-3 text-center text-xs text-gray-500">
            没有匹配的种子
          </p>
        </div>
      </div>
    </section>

    <section class="border border-gray-100 rounded-lg p-4 space-y-3 dark:border-gray-700">
      <div>
        <div class="mb-2 text-sm text-gray-700 font-medium dark:text-gray-300">
          允许使用的货币
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <BaseSwitch v-model="automation.mystery_shop_allow_gold" label="金币" />
          <BaseSwitch v-model="automation.mystery_shop_allow_coupon" label="点券" />
          <BaseSwitch v-model="automation.mystery_shop_allow_gold_bean" label="金豆豆" />
        </div>
        <p class="mt-3 text-xs text-gray-500 leading-5 dark:text-gray-400">
          只使用商品实际报价的已勾选货币，不会自动使用钻石。命中购买类型、种子要求和货币后，余额不足时每个商人每次到访最多提醒一次；余额未确认时只记录日志。
        </p>
      </div>
    </section>
  </div>
</template>
