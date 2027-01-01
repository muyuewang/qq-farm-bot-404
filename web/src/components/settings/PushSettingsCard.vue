<script setup lang="ts">
import type { OfflineConfig } from '@/stores/setting'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import OfflineNotificationCard from '@/components/settings/OfflineNotificationCard.vue'

defineProps<{
  saving?: boolean
}>()

const emit = defineEmits<{
  save: []
}>()

const config = defineModel<OfflineConfig>('config', { required: true })

const FARM_SWITCHES = [
  { key: 'mysteryArrival', label: '商人到货', description: '神秘商人到货时提醒；未开启自动购买也会检查到货。' },
  { key: 'mysteryPurchase', label: '商人购买', description: '神秘商人自动购买成功后提醒，与到货提醒同次合并发送。' },
  { key: 'rareShopPurchase', label: '稀有商店购买', description: '稀有商店自动购买种子成功后提醒。' },
] as const
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h4 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
          <div class="i-carbon-notification" />
          推送内容
        </h4>
        <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
          统一管理下线、农场、牧场、餐厅推送。
        </p>
      </div>
      <BaseButton size="sm" :loading="saving" @click="emit('save')">
        保存推送内容
      </BaseButton>
    </div>

    <div class="space-y-4">
      <section class="border border-gray-100 rounded-lg p-4 space-y-3 dark:border-gray-700">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h5 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              下线
            </h5>
            <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              下线提醒独立开关，默认开启；关闭推送后离线删除与被顶下线自动抢回仍会执行。
            </p>
          </div>
          <BaseSwitch
            v-model="config.notificationTypes.offline"
            label="下线提醒"
            :disabled="saving"
          />
        </div>
        <OfflineNotificationCard
          v-model:config="config"
          :channel="config.channel"
          :saving="saving"
        />
        <slot name="offline-extra" />
      </section>

      <section class="border border-gray-100 rounded-lg p-4 space-y-3 dark:border-gray-700">
        <div>
          <h5 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            农场
          </h5>
          <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
            以下细分提醒按各自开关发送。
          </p>
        </div>
        <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
          <div
            v-for="item in FARM_SWITCHES"
            :key="item.key"
            class="flex items-start justify-between gap-3 border border-gray-100 rounded-lg bg-gray-50/60 px-3 py-2.5 dark:border-gray-700 dark:bg-gray-900/25"
          >
            <div class="min-w-0">
              <div class="text-sm text-gray-800 font-medium dark:text-gray-100">
                {{ item.label }}
              </div>
              <p class="mt-1 text-xs text-gray-500 leading-4 dark:text-gray-400">
                {{ item.description }}
              </p>
            </div>
            <BaseSwitch
              v-model="config.notificationTypes[item.key]"
              :aria-label="item.label"
              :disabled="saving"
            />
          </div>
        </div>
      </section>

      <section class="border border-gray-100 rounded-lg p-4 dark:border-gray-700">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h5 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              牧场
            </h5>
            <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              预留分类，暂未开放细分提醒。
            </p>
          </div>
          <span class="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">
            预留
          </span>
        </div>
      </section>

      <section class="border border-gray-100 rounded-lg p-4 dark:border-gray-700">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h5 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              餐厅
            </h5>
            <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              预留分类，暂未开放细分提醒。
            </p>
          </div>
          <span class="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">
            预留
          </span>
        </div>
      </section>
    </div>
  </div>
</template>
