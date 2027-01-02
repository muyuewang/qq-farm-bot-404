<script setup lang="ts">
import type { OfflineConfig } from '@/stores/setting'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import BaseTimePicker from '@/components/ui/BaseTimePicker.vue'

defineProps<{
  configured: boolean
  saving?: boolean
}>()

const emit = defineEmits<{
  save: []
  openOfflineSettings: []
}>()

const config = defineModel<OfflineConfig>('config', { required: true })

const FARM_SWITCHES = [
  { key: 'mysteryArrival', label: '商人到货', description: '神秘商人到货时提醒；未开启自动购买也会检查到货。' },
  { key: 'mysteryPurchase', label: '商人购买', description: '神秘商人自动购买成功后提醒，与到货提醒同次合并发送。' },
  { key: 'rareShopPurchase', label: '稀有商店购买', description: '稀有商店自动购买种子成功后提醒。' },
] as const

const RESTAURANT_SWITCHES = [
  { key: 'restaurant_staff_hired', label: '员工自动雇佣 / 替换', description: '自动雇佣成功、兜底占位或用高阶人选替换占位员工成功时提醒。' },
  { key: 'restaurant_staff_blocked', label: '员工雇佣异常 / 阻断', description: '预算不足、无合格高阶人选、解雇后补招失败或请求超时结果未知时提醒。' },
] as const

function setType(key: 'dailyReport' | 'activityEndReminder' | typeof FARM_SWITCHES[number]['key'] | typeof RESTAURANT_SWITCHES[number]['key'], value: boolean) {
  config.value.notificationTypes[key] = value
  emit('save')
}

function setSetting(key: 'dailyReportTime' | 'activityEndTime' | 'dailyReportIncludeRanch' | 'dailyReportIncludeRestaurant', value: string | boolean) {
  ;(config.value.notificationSettings as any)[key] = value
  emit('save')
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 class="t-section-title">
          通知提醒
        </h3>
        <p class="mt-1 text-[var(--text-3)] text-[var(--text-meta)]">
          统一管理运行日报、活动下线与农场通知；对当前实例内所有账号生效，修改即时保存。
        </p>
      </div>
      <span class="text-xs" :class="saving ? 'text-[var(--text-3)]' : 'text-emerald-600 dark:text-emerald-400'">
        {{ saving ? '保存中…' : '更改已自动保存' }}
      </span>
    </div>

    <div
      v-if="!configured"
      class="flex flex-wrap items-center justify-between gap-3 border border-amber-200 rounded-lg bg-amber-50/80 px-4 py-3 text-xs text-amber-700 leading-5 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300"
    >
      <div class="flex items-center gap-2">
        <div class="i-carbon-warning" />
        <span>尚未配置推送方式，通知不会发送。请先到「离线设置」配置并保存推送方式。</span>
      </div>
      <BaseButton variant="secondary" size="sm" @click="emit('openOfflineSettings')">
        去配置推送方式
      </BaseButton>
    </div>

    <section class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-4">
      <div>
        <h4 class="text-sm text-[var(--text-1)] font-semibold">
          全局
        </h4>
        <p class="mt-1 text-xs text-[var(--text-3)] leading-5">
          面向整个实例的汇总与活动提醒，同一账号或同一活动只提醒一次。
        </p>
      </div>

      <div class="border border-[var(--surface-border)] rounded-lg p-3 space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="text-sm text-[var(--text-1)] font-medium">
              运行日报
            </div>
            <p class="mt-1 text-xs text-[var(--text-3)] leading-4">
              按设定时间汇总当天各账号运行数据；错过时间当天补发一次，每天每账号最多一条。
            </p>
          </div>
          <BaseSwitch
            :model-value="config.notificationTypes.dailyReport === true"
            aria-label="运行日报"
            @update:model-value="setType('dailyReport', $event === true)"
          />
        </div>
        <div v-if="config.notificationTypes.dailyReport" class="flex flex-wrap items-start gap-4 border-t pt-3 dark:border-gray-700">
          <BaseTimePicker
            label="每日发送时间"
            :model-value="config.notificationSettings.dailyReportTime"
            @update:model-value="setSetting('dailyReportTime', $event)"
          />
          <div class="flex flex-wrap items-center gap-4 pt-5">
            <BaseSwitch
              :model-value="config.notificationSettings.dailyReportIncludeRanch !== false"
              label="包含牧场"
              @update:model-value="setSetting('dailyReportIncludeRanch', $event === true)"
            />
            <BaseSwitch
              :model-value="config.notificationSettings.dailyReportIncludeRestaurant !== false"
              label="包含餐厅"
              @update:model-value="setSetting('dailyReportIncludeRestaurant', $event === true)"
            />
          </div>
        </div>
      </div>

      <div class="border border-[var(--surface-border)] rounded-lg p-3 space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="text-sm text-[var(--text-1)] font-medium">
              活动下线提醒
            </div>
            <p class="mt-1 text-xs text-[var(--text-3)] leading-4">
              已适配活动进行中才提醒：雪乡围炉、川蜀纪行、节令小札、开业大吉、爆单计划。最后一天按设定时间提醒，若晚于结束前 30 分钟则改为结束前 30 分钟；错过且活动未结束时补发一次，同一活动全实例只提醒一次。
            </p>
          </div>
          <BaseSwitch
            :model-value="config.notificationTypes.activityEndReminder === true"
            aria-label="活动下线提醒"
            @update:model-value="setType('activityEndReminder', $event === true)"
          />
        </div>
        <div v-if="config.notificationTypes.activityEndReminder" class="border-t pt-3 dark:border-gray-700">
          <BaseTimePicker
            label="活动最后一天提醒时间"
            :model-value="config.notificationSettings.activityEndTime"
            @update:model-value="setSetting('activityEndTime', $event)"
          />
        </div>
      </div>
    </section>

    <section class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
      <div>
        <h4 class="text-sm text-[var(--text-1)] font-semibold">
          农场
        </h4>
        <p class="mt-1 text-xs text-[var(--text-3)] leading-5">
          以下细分提醒按各自开关发送。
        </p>
      </div>
      <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
        <div
          v-for="item in FARM_SWITCHES"
          :key="item.key"
          class="flex items-start justify-between gap-3 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 py-2.5"
        >
          <div class="min-w-0">
            <div class="text-sm text-[var(--text-1)] font-medium">
              {{ item.label }}
            </div>
            <p class="mt-1 text-xs text-[var(--text-3)] leading-4">
              {{ item.description }}
            </p>
          </div>
          <BaseSwitch
            :model-value="config.notificationTypes[item.key] === true"
            :aria-label="item.label"
            @update:model-value="setType(item.key, $event === true)"
          />
        </div>
      </div>
    </section>

    <section class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h4 class="text-sm text-[var(--text-1)] font-semibold">
            牧场
          </h4>
          <p class="mt-1 text-xs text-[var(--text-3)] leading-5">
            预留分类，暂未开放细分提醒。
          </p>
        </div>
        <span class="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs text-[var(--text-3)]">
          预留
        </span>
      </div>
    </section>

    <section class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
      <div>
        <h4 class="text-sm text-[var(--text-1)] font-semibold">
          餐厅
        </h4>
        <p class="mt-1 text-xs text-[var(--text-3)] leading-5">
          员工自动雇佣、占位替换与异常阻断提醒；常规倒计时等待不发推送。
        </p>
      </div>
      <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
        <div
          v-for="item in RESTAURANT_SWITCHES"
          :key="item.key"
          class="flex items-start justify-between gap-3 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-2)] px-3 py-2.5"
        >
          <div class="min-w-0">
            <div class="text-sm text-[var(--text-1)] font-medium">
              {{ item.label }}
            </div>
            <p class="mt-1 text-xs text-[var(--text-3)] leading-4">
              {{ item.description }}
            </p>
          </div>
          <BaseSwitch
            :model-value="config.notificationTypes[item.key] === true"
            :aria-label="item.label"
            @update:model-value="setType(item.key, $event === true)"
          />
        </div>
      </div>
    </section>
  </div>
</template>
