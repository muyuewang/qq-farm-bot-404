<script setup lang="ts">
import type { OfflineConfig } from '@/stores/setting'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

defineProps<{
  saving?: boolean
}>()

const emit = defineEmits<{
  save: []
}>()

const config = defineModel<OfflineConfig>('config', { required: true })
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h4 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
          <div class="i-carbon-notification" />
          下线提醒
        </h4>
        <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
          账号下线时通过已配置的推送方式提醒；关闭提醒不会影响离线删除与被顶下线自动连回。
        </p>
      </div>
      <BaseSwitch
        :model-value="config.notificationTypes.offline !== false"
        label="开启下线提醒"
        @update:model-value="config.notificationTypes.offline = $event === true"
      />
    </div>

    <div class="space-y-3">
      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BaseInput
          v-model="config.title"
          label="下线通知标题"
          type="text"
          placeholder="留空默认：账号备注 + 已下线"
          autocomplete="off"
          :disabled="saving"
        />
        <BaseInput
          v-model.number="config.offlineDeleteSec"
          label="离线删除账号 (秒)"
          type="number"
          inputmode="numeric"
          min="0"
          placeholder="0 表示不删除"
          autocomplete="off"
          :disabled="saving"
        />
      </div>
      <BaseInput
        v-if="config.channel !== 'smtp'"
        v-model="config.msg"
        label="下线通知内容"
        type="text"
        placeholder="留空默认：下线时间 + 下线原因"
        autocomplete="off"
        :disabled="saving"
      />
      <BaseInput
        v-else
        v-model="config.emailContent"
        label="邮件通知内容"
        type="text"
        placeholder="留空默认：下线时间 + 下线原因"
        autocomplete="off"
        :disabled="saving"
      />
    </div>

    <div class="mt-4 flex justify-end border-t pt-3 dark:border-gray-700">
      <BaseButton size="sm" :loading="saving" @click="emit('save')">
        保存下线设置
      </BaseButton>
    </div>
  </div>
</template>
