<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useSkinShopStore } from '@/stores/skin-shop'
import { useToastStore } from '@/stores/toast'
import { formatCurrencyAmountByLabel } from '@/utils/number-format'
import { groupSkinSlots } from '@/utils/skin-slot'

const props = defineProps<{ accountId: string }>()

const store = useSkinShopStore()
const toast = useToastStore()

/** 已拥有 / 可购买 / 活动获取 三块分区，默认看已拥有 */
const mode = ref<'owned' | 'shop' | 'activity'>('owned')

const owned = computed(() => store.decor?.owned ?? [])
/** 已拥有按槽位分组：owned 是「每件装扮一条」，slots 才是「每个槽位一组」。 */
const slotGroups = computed(() => groupSkinSlots(store.decor?.slots))
const shopDecor = computed(() => store.decor?.shopDecor ?? [])
const activityGroups = computed(() => {
  const groups = store.decor?.activityGroups ?? {}
  return Object.entries(groups).map(([label, items]) => ({ label, items }))
})
const equippedIds = computed(() => new Set((store.decor?.equipped ?? []).map(row => row.skinId)))

const MODES = [
  { key: 'owned' as const, label: '已拥有' },
  { key: 'shop' as const, label: '可购买' },
  { key: 'activity' as const, label: '活动获取' },
]

async function equip(skinId: number, slotType: number) {
  const result = await store.equip(props.accountId, skinId, slotType)
  if (result.ok)
    toast.success('已切换装扮')
  else if (result.error)
    toast.error(result.error)
}

async function buy(goods: any) {
  const result = await store.purchase(props.accountId, 4, goods)
  if (result.ok)
    toast.success(`已购买「${goods.name}」`)
  else if (result.error)
    toast.error(result.error)
}

function priceText(goods: any) {
  const name = goods.currency?.name || '货币'
  return `${formatCurrencyAmountByLabel(goods.price, name)} ${name}`
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="segmented">
        <button
          v-for="item in MODES"
          :key="item.key"
          type="button"
          class="segmented-item"
          :class="{ 'is-active': mode === item.key }"
          :aria-pressed="mode === item.key"
          @click="mode = item.key"
        >
          {{ item.label }}
        </button>
      </div>
      <div class="text-xs text-gray-500 dark:text-gray-400">
        已拥有 {{ owned.length }} 件 · 可购买 {{ shopDecor.length }} 件
      </div>
    </div>

    <div v-if="store.decorError" class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ store.decorError }}
    </div>

    <div v-if="store.decorLoading && !store.decor" class="py-10 text-center text-sm text-gray-500 dark:text-gray-400">
      正在读取装扮…
    </div>

    <!-- 已拥有：按槽位分组，点一下切换装备 -->
    <div v-else-if="mode === 'owned'" class="space-y-4">
      <div v-if="!slotGroups.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
        还没有已拥有的装扮，去「可购买」或活动里看看。
      </div>
      <template v-else>
        <section v-for="group in slotGroups" :key="group.slotType" class="space-y-2">
          <div class="flex items-center gap-2">
            <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">{{ group.label }}</h3>
            <span class="text-xs text-gray-500 dark:text-gray-400">{{ group.items.length }} 件</span>
          </div>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3">
            <article
              v-for="item in group.items"
              :key="item.skinId"
              class="ui-card-interactive flex min-w-0 flex-col overflow-hidden border rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]"
              :class="equippedIds.has(item.skinId)
                ? 'border-emerald-400 dark:border-emerald-500'
                : 'border-[var(--surface-border-strong)]'"
            >
              <div class="relative grid h-20 place-items-center border-b border-[var(--surface-border)] bg-[var(--surface-inset)]">
                <img v-if="item.image" :src="item.image" :alt="item.name" class="max-h-12 max-w-12 object-contain">
                <div v-else class="grid h-12 w-12 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
                  {{ String(item.name || '?').slice(0, 1) }}
                </div>
                <span v-if="equippedIds.has(item.skinId)" class="absolute right-0 top-0 rounded-bl-lg bg-emerald-500 px-2 py-0.5 text-[11px] text-white font-semibold">
                  使用中
                </span>
              </div>
              <div class="flex flex-1 flex-col p-2.5">
                <div class="line-clamp-2 text-center text-xs text-gray-900 font-semibold dark:text-gray-100">{{ item.name }}</div>
                <BaseButton
                  class="mt-2 w-full"
                  :variant="equippedIds.has(item.skinId) ? 'secondary' : 'primary'"
                  :disabled="equippedIds.has(item.skinId) || store.equipping === String(item.skinId)"
                  @click="equip(item.skinId, item.slotType)"
                >
                  {{ equippedIds.has(item.skinId) ? '已装备' : store.equipping === String(item.skinId) ? '切换中' : '装备' }}
                </BaseButton>
              </div>
            </article>
          </div>
        </section>
      </template>
    </div>

    <!-- 可购买：道具店里 type=18 的装扮 -->
    <div v-else-if="mode === 'shop'" class="space-y-3">
      <div v-if="!shopDecor.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
        道具店当前没有在售装扮。
      </div>
      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
        <article
          v-for="item in shopDecor"
          :key="item.goodsId"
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
            <p v-if="item.desc" class="line-clamp-2 mt-1 text-[12px] text-gray-500 leading-5 dark:text-gray-400">{{ item.desc }}</p>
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
    </div>

    <!-- 活动获取：只能从活动拿到，这里只做「差哪几件」的对照 -->
    <div v-else class="space-y-4">
      <div v-if="!activityGroups.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
        当前没有登记活动限时装扮。
      </div>
      <section v-for="group in activityGroups" :key="group.label" class="space-y-2">
        <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          {{ group.label }}
          <span class="ml-1 text-xs text-gray-500 font-normal dark:text-gray-400">{{ group.items.length }} 件</span>
        </h3>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3">
          <article
            v-for="item in group.items"
            :key="item.itemId"
            class="ui-card-interactive flex min-w-0 flex-col overflow-hidden border rounded-xl bg-[var(--surface-1)] shadow-[var(--shadow-1)]"
            :class="item.owned ? 'border-emerald-400 dark:border-emerald-600' : 'border-[var(--surface-border-strong)]'"
          >
            <div class="relative grid h-20 place-items-center border-b border-[var(--surface-border)] bg-[var(--surface-inset)]">
              <img v-if="item.image" :src="item.image" :alt="item.name" class="max-h-12 max-w-12 object-contain">
              <div v-else class="grid h-12 w-12 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
                {{ String(item.name || '?').slice(0, 1) }}
              </div>
              <span class="absolute left-0 top-0 rounded-br-lg px-2 py-0.5 text-[11px] font-semibold"
                :class="item.owned ? 'bg-emerald-500 text-white' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'"
              >
                {{ item.owned ? '已拥有' : item.acquire || '活动限定' }}
              </span>
            </div>
            <div class="p-2.5">
              <div class="line-clamp-2 text-center text-xs text-gray-900 font-semibold dark:text-gray-100">{{ item.name }}</div>
              <div v-if="item.acquire" class="mt-1 text-center text-[11px] text-gray-500 dark:text-gray-400">{{ item.acquire }}</div>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>
</template>
