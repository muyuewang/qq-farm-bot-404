<script setup lang="ts">
import type { IllustratedItemLike } from '@/utils/illustrated'
import { computed } from 'vue'
import { formatGoldAmount } from '@/utils/number-format'

const props = defineProps<{
  item: IllustratedItemLike & {
    image?: string
    reward?: { name: string, count: number } | null
    shopSeed?: { price: number | null, soldOut: boolean, locked: boolean, unknownMeta?: boolean } | null
  }
  statusLabel: string
  progressHint: string
  unlockHint: string
}>()

/**
 * 商店价格行。协议没下发价格时只说「未上架」，不猜数值。
 * 有价格时把金币数放前面，卖家一眼能比价。
 */
const shopLine = computed(() => {
  const seed = props.item.shopSeed
  if (!seed)
    return ''
  if (seed.unknownMeta)
    return '种子商店价格未确认'
  if (seed.soldOut)
    return '种子商店已售罄'
  if (seed.locked)
    return '种子商店未解锁'
  return `种子商店 ${formatGoldAmount(seed.price || 0)} 金币`
})

/**
 * 「收录奖励」只在奖励行出现一次。旧卡片把这个值同时塞进 reward 行和
 * unlockHint 行，同一张卡上连着显示两遍「普通收藏点 x10」，这里去掉重复的一处。
 */
const rewardLine = computed(() => {
  const reward = props.item.reward
  return reward ? `${reward.name} x${reward.count}` : ''
})
</script>

<template>
  <article
    class="min-h-[184px] min-w-0 flex flex-col overflow-hidden border rounded-xl transition"
    :class="item.unlocked
      ? 'border-[var(--surface-border-strong)] bg-[var(--surface-1)] shadow-[var(--shadow-1)] hover:-translate-y-0.5 hover:border-[var(--theme-primary)] hover:shadow-[var(--shadow-2)]'
      : 'border-dashed border-gray-300 bg-[var(--surface-inset)] dark:border-gray-600'"
  >
    <!-- 图区：编号与状态角标压在图上，正文不再重复「已收录」 -->
    <div
      class="relative grid h-[72px] place-items-center border-b border-[var(--surface-border)]"
      :class="item.unlocked ? 'bg-[var(--surface-1)]' : 'bg-[color-mix(in_srgb,var(--surface-3)_55%,var(--surface-inset))]'"
    >
      <span class="absolute left-0 top-0 rounded-br-lg bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600 font-semibold dark:bg-gray-700 dark:text-gray-300">
        #{{ item.seedId }}
      </span>
      <span
        class="absolute right-0 top-0 rounded-bl-lg px-1.5 py-0.5 text-[11px] font-semibold"
        :class="item.unlocked
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300'
          : 'bg-gray-200/80 text-gray-500 dark:bg-gray-700 dark:text-gray-400'"
      >
        {{ statusLabel }}
      </span>
      <img
        v-if="item.image"
        :src="item.image"
        :alt="item.name"
        class="max-h-11 max-w-11 object-contain transition"
        :class="item.unlocked ? '' : 'opacity-35 grayscale'"
      >
      <div v-else class="grid h-11 w-11 place-items-center rounded-lg bg-white text-sm text-gray-500 font-semibold dark:bg-gray-800">
        {{ String(item.name || '?').slice(0, 1) }}
      </div>
      <!-- 未解锁压成灰度并加锁标；已收录但服务端标了新增时给 NEW 角标 -->
      <span
        v-if="!item.unlocked"
        class="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded-full bg-white/90 text-gray-500 shadow-sm dark:bg-gray-800/90 dark:text-gray-400"
      >
        <span class="i-carbon-locked text-[10px]" />
      </span>
      <span
        v-else-if="item.isNew"
        class="absolute bottom-1 right-1 rounded bg-blue-500 px-1 text-[10px] text-white font-semibold shadow-sm"
      >
        NEW
      </span>
    </div>

    <!-- 正文区：名称 + 进度 + 奖励 + 价格，一眼能判断要不要买 -->
    <div class="min-h-[110px] flex flex-1 flex-col p-2.5">
      <div
        class="line-clamp-1 text-center text-sm font-semibold"
        :class="item.unlocked ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'"
      >
        {{ item.name }}
      </div>

      <div class="mt-1 text-[11px] leading-4 space-y-0.5" :class="item.unlocked ? 'text-gray-500 dark:text-gray-400' : 'text-gray-400 dark:text-gray-500'">
        <div class="tabular truncate">
          收录进度 {{ item.progress }}
        </div>
        <div v-if="rewardLine" class="truncate">
          收录奖励 {{ rewardLine }}
        </div>
        <div v-if="shopLine" class="truncate" :class="item.unlocked ? 'text-amber-600 dark:text-amber-400' : ''">
          {{ shopLine }}
        </div>
      </div>

      <!-- 未收录时说明解锁条件；已收录时不再重复展示同一条收录奖励 -->
      <div class="mt-auto truncate text-[11px] text-gray-400 leading-4 dark:text-gray-500">
        {{ item.unlocked ? progressHint : unlockHint }}
      </div>
    </div>
  </article>
</template>
