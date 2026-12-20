<script setup lang="ts">
import type { RanchDecorEntry, RanchRequest, RanchState } from '@/utils/ranch'
import { computed, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { formatDateTime } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()
const emit = defineEmits<{ request: [payload: RanchRequest], refresh: [] }>()

const decor = computed(() => props.state?.decor ?? null)
const placed = computed(() => decor.value?.placed || [])
const available = computed(() => decor.value?.available || [])
const buffs = computed(() => decor.value?.buffs || [])
const expandedUid = ref<number | null>(null)

const updatedText = computed(() => {
  const time = Number(decor.value?.updatedAtMs) || 0
  if (!time)
    return '—'
  return new Date(time).toLocaleString('zh-CN', { hour12: false })
})

const colorClass = (colorId: number) => {
  switch (colorId) {
    case 1: return 'bg-amber-400'
    case 2: return 'bg-purple-500'
    case 3: return 'bg-sky-500'
    case 4: return 'bg-gray-200'
    case 5: return 'bg-gray-800'
    default: return 'bg-gray-400'
  }
}

function place(entry: RanchDecorEntry) {
  if (!entry.uid)
    return
  emit('request', {
    action: 'placeDecor',
    input: { uid: entry.uid },
    title: `放置${entry.name}`,
    note: `放置 ${entry.colorName}·${entry.tierName}（成色值 ${entry.score}）到装扮位，获得对应光环加成。`,
  })
}

function claimGift(entry: RanchDecorEntry) {
  if (!entry.slot || entry.pendingGifts <= 0)
    return
  emit('request', {
    action: 'claimDecorReward',
    input: { slot: entry.slot },
    title: `领取${entry.name}的闪耀礼包`,
    note: `领取当前装扮位（${entry.colorName}·${entry.tierName}）已掉落的闪耀礼包 ×${entry.pendingGifts}，奖励会进入背包。`,
  })
}

function recall(entry: RanchDecorEntry) {
  if (!entry.slot)
    return
  emit('request', {
    action: 'recallDecor',
    input: { slot: entry.slot },
    title: `收回${entry.name}`,
    note: `收回后该闪耀动物会回到装扮仓库并空出装扮位，之后可在下方重新放置；同色系光环档位变化以服务端报价为准。`,
    danger: true,
  })
}

function toggle(entry: RanchDecorEntry) {
  if (!entry.uid)
    return
  expandedUid.value = expandedUid.value === entry.uid ? null : entry.uid
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <span class="inline-grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-50 text-xl text-amber-600 dark:bg-amber-900/30 dark:text-amber-300">
          <span class="i-carbon-star" />
        </span>
        <div class="min-w-0">
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            闪耀动物装扮
          </div>
          <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            放置圈养后的闪耀成体，按色系获得牧场光环加成，最多同时生效 {{ decor?.limit ?? 3 }} 只。
          </div>
        </div>
      </div>
      <BaseButton variant="secondary" size="sm" @click="$emit('refresh')">
        刷新
      </BaseButton>
    </div>

    <div v-if="!decor" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      牧场装扮数据未下发，请点击刷新重新读取。
    </div>

    <template v-else>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            已放置装扮
          </div>
          <div class="mt-1 text-2xl text-gray-900 font-bold dark:text-gray-100">
            {{ placed.length }} / {{ decor.limit }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            待领取闪耀礼包
          </div>
          <div class="mt-1 text-2xl font-bold" :class="decor.pendingGifts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-gray-100'">
            {{ decor.pendingGifts }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            光环状态
          </div>
          <div class="mt-1 text-lg font-semibold" :class="decor.hasBuff ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-900 dark:text-gray-100'">
            {{ decor.hasBuff ? '光环生效中' : '暂无光环加成' }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            最近更新
          </div>
          <div class="mt-1 text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ updatedText }}
          </div>
        </div>
      </div>

      <section class="space-y-3">
        <div class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          五色系光环
        </div>
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="buff in buffs"
            :key="buff.colorId"
            class="rounded-lg border bg-white p-4 shadow-sm dark:bg-gray-800"
            :class="buff.count > 0 || buff.percent > 0 ? 'border-amber-200 dark:border-amber-800/60' : 'border-gray-200 dark:border-gray-700'"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <span class="h-2.5 w-2.5 shrink-0 rounded-full" :class="colorClass(buff.colorId)" />
                <span class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">{{ buff.colorName }} · {{ buff.buffName }}</span>
              </div>
              <span class="shrink-0 rounded bg-gray-50 px-1.5 py-0.5 text-[12px] text-gray-600 dark:bg-gray-900/40 dark:text-gray-300">
                {{ buff.percent }}%（{{ buff.count }} 只）
              </span>
            </div>
            <p class="mt-1.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
              {{ buff.desc }}
            </p>
          </article>
        </div>
      </section>

      <section class="space-y-3">
        <div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            当前装扮位
          </div>
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            已放置 {{ placed.length }} / {{ decor.limit }}
          </div>
        </div>
        <div v-if="placed.length === 0" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          还没有放置闪耀动物，从下方可放置列表选择一只。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="entry in placed"
            :key="`${entry.uid ?? entry.itemId}-${entry.slot}`"
            class="rounded-lg border border-emerald-200 bg-white p-3 shadow-sm dark:border-emerald-800/60 dark:bg-gray-800"
          >
            <div class="flex items-center gap-3">
              <img v-if="entry.image" :src="entry.image" :alt="entry.name" class="h-12 w-12 shrink-0 object-contain">
              <div v-else class="grid h-12 w-12 shrink-0 place-items-center rounded bg-gray-100 text-gray-400 dark:bg-gray-700">
                <span class="i-carbon-star" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ entry.name }}
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                  <span class="inline-flex items-center gap-1">
                    <span class="h-2 w-2 rounded-full" :class="colorClass(entry.colorId)" />
                    {{ entry.colorName }}·{{ entry.tierName }}
                  </span>
                  <span>成色值 {{ entry.score }}</span>
                </div>
              </div>
              <span class="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                位置 {{ entry.slot }}
              </span>
            </div>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2 dark:border-gray-700">
              <span class="text-xs" :class="entry.pendingGifts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'">
                <template v-if="entry.pendingGifts > 0">闪耀礼包 ×{{ entry.pendingGifts }} 待领取</template>
                <template v-else-if="entry.nextDropAtMs > 0">下次掉落：{{ formatDateTime(entry.nextDropAtMs) }}</template>
                <template v-else>已放置</template>
              </span>
              <div class="flex items-center gap-1.5">
                <BaseButton
                  v-if="entry.pendingGifts > 0"
                  variant="primary"
                  size="sm"
                  @click="claimGift(entry)"
                >
                  领取礼包
                </BaseButton>
                <BaseButton
                  variant="secondary"
                  size="sm"
                  @click="recall(entry)"
                >
                  收回
                </BaseButton>
              </div>
            </div>
          </article>
        </div>
      </section>

      <section class="space-y-3">
        <div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            可放置闪耀动物
          </div>
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ available.length }} 只
          </div>
        </div>
        <div v-if="available.length === 0" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          暂无可放置的闪耀成体，可在动物培育所培育闪耀幼崽并放养成熟。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="entry in available"
            :key="`${entry.uid ?? entry.itemId}`"
            class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
          >
            <div class="flex items-center gap-3">
              <img v-if="entry.image" :src="entry.image" :alt="entry.name" class="h-12 w-12 shrink-0 object-contain">
              <div v-else class="grid h-12 w-12 shrink-0 place-items-center rounded bg-gray-100 text-gray-400 dark:bg-gray-700">
                <span class="i-carbon-star" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                  {{ entry.name }}
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                  <span class="inline-flex items-center gap-1">
                    <span class="h-2 w-2 rounded-full" :class="colorClass(entry.colorId)" />
                    {{ entry.colorName }}·{{ entry.tierName }}
                  </span>
                  <span>成色值 {{ entry.score }}</span>
                </div>
              </div>
              <BaseButton
                variant="primary"
                size="sm"
                :disabled="placed.length >= decor.limit"
                @click="place(entry)"
              >
                放置
              </BaseButton>
            </div>
            <button
              type="button"
              class="mt-3 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
              @click="toggle(entry)"
            >
              <span class="i-carbon-information" />
              {{ expandedUid === entry.uid ? '收起详情' : '查看详情' }}
            </button>
            <div v-if="expandedUid === entry.uid" class="mt-2 space-y-1 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500 dark:bg-gray-900/40 dark:text-gray-400">
              <div>物品 ID：{{ entry.itemId }}<span v-if="entry.animalId"> · 动物 ID：{{ entry.animalId }}</span></div>
              <div v-if="entry.placedAtMs">获得时间：{{ new Date(entry.placedAtMs).toLocaleString('zh-CN', { hour12: false }) }}</div>
            </div>
          </article>
        </div>
      </section>

      <p v-if="placed.length >= decor.limit" class="text-xs text-amber-600 dark:text-amber-400">
        装扮位已满（{{ decor.limit }} 只）。可以收回已放置的闪耀动物后再放置新的闪耀成体。
      </p>
    </template>
  </div>
</template>