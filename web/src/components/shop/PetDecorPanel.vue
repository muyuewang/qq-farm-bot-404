<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useSkinShopStore } from '@/stores/skin-shop'
import { useToastStore } from '@/stores/toast'
import { formatCurrencyAmountByLabel } from '@/utils/number-format'

const props = defineProps<{ accountId: string }>()

const store = useSkinShopStore()
const toast = useToastStore()

const skins = computed(() => store.petDecor?.skins ?? [])
const fashion = computed(() => store.petDecor?.fashion ?? [])

function priceText(goods: any) {
  const name = goods.currency?.name || '货币'
  return `${formatCurrencyAmountByLabel(goods.price, name)} ${name}`
}

async function buy(goods: any) {
  const shopId = Number(store.petDecor?.shopId || 3)
  const result = await store.purchase(props.accountId, shopId, goods)
  if (result.ok)
    toast.success(`已购买「${goods.name}」`)
  else if (result.error)
    toast.error(result.error)
}
</script>

<template>
  <div class="space-y-5">
    <div v-if="store.petError" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ store.petError }}
    </div>
    <div v-if="store.petLoading && !store.petDecor" class="py-10 text-center text-sm text-gray-500 dark:text-gray-400">
      正在读取宠物装扮…
    </div>

    <template v-else>
      <section class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">宠物商店时装</h3>
          <span class="text-xs text-gray-500 dark:text-gray-400">{{ skins.length }} 件</span>
        </div>
        <div v-if="!skins.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-8 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
          宠物商店当前没有在售时装。
        </div>
        <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
          <article
            v-for="item in skins"
            :key="item.id"
            class="ui-card-interactive flex min-w-0 flex-col overflow-hidden border border-[var(--surface-border-strong)] rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]"
          >
            <div class="relative grid h-24 place-items-center border-b border-[var(--surface-border)] bg-[var(--surface-inset)]">
              <img v-if="item.image" :src="item.image" :alt="item.name" class="max-h-14 max-w-14 object-contain">
              <div v-else class="grid h-14 w-14 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
                {{ String(item.name || '?').slice(0, 1) }}
              </div>
              <span v-if="!item.unlocked" class="absolute right-0 top-0 rounded-bl-lg bg-gray-500 px-2 py-0.5 text-[11px] text-white font-semibold">
                未解锁
              </span>
              <span v-else-if="item.owned" class="absolute right-0 top-0 rounded-bl-lg bg-emerald-500 px-2 py-0.5 text-[11px] text-white font-semibold">
                已拥有
              </span>
            </div>
            <div class="flex flex-1 flex-col p-3">
              <div class="line-clamp-2 text-center text-sm text-gray-900 font-semibold dark:text-gray-100">{{ item.name }}</div>
              <div class="mt-1 text-center text-xs text-amber-600 font-semibold dark:text-amber-400">{{ priceText(item) }}</div>
              <div v-if="item.originalPrice > item.price" class="text-center text-[12px] text-gray-400 line-through">
                {{ formatCurrencyAmountByLabel(item.originalPrice, item.currency?.name || '货币') }}
              </div>
              <div v-if="item.limitCount > 0" class="mt-1 text-center text-[11px] text-gray-500 dark:text-gray-400">
                限购 {{ item.limitCount }} · 已买 {{ item.bought }}
              </div>
              <BaseButton
                class="mt-auto w-full"
                variant="primary"
                :disabled="item.owned || !item.unlocked || store.buying === String(item.itemId)"
                @click="buy(item)"
              >
                {{ item.owned ? '已拥有' : !item.unlocked ? '未解锁' : store.buying === String(item.itemId) ? '购买中' : '购买' }}
              </BaseButton>
            </div>
          </article>
        </div>
      </section>

      <section class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">活动限时时装</h3>
          <span class="text-xs text-gray-500 dark:text-gray-400">{{ fashion.length }} 件</span>
        </div>
        <div v-if="!fashion.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-8 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
          当前没有登记活动限时时装。
        </div>
        <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3">
          <article
            v-for="item in fashion"
            :key="item.itemId"
            class="ui-card-interactive flex min-w-0 flex-col overflow-hidden border border-[var(--surface-border-strong)] rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]"
          >
            <div class="relative grid h-20 place-items-center border-b border-[var(--surface-border)] bg-[var(--surface-inset)]">
              <img v-if="item.image" :src="item.image" :alt="item.name" class="max-h-12 max-w-12 object-contain">
              <div v-else class="grid h-12 w-12 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
                {{ String(item.name || '?').slice(0, 1) }}
              </div>
              <span class="absolute left-0 top-0 rounded-br-lg bg-amber-100 px-2 py-0.5 text-[11px] text-amber-700 font-semibold dark:bg-amber-900/30 dark:text-amber-300">
                {{ item.acquire || '活动限定' }}
              </span>
            </div>
            <div class="p-2.5">
              <div class="line-clamp-2 text-center text-xs text-gray-900 font-semibold dark:text-gray-100">{{ item.name }}</div>
              <div v-if="item.source" class="mt-1 text-center text-[11px] text-gray-500 dark:text-gray-400">{{ item.source }}</div>
            </div>
          </article>
        </div>
      </section>
    </template>
  </div>
</template>