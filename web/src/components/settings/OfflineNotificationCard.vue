<script setup lang="ts">
import type { OfflineConfig } from '@/stores/setting'
import BaseInput from '@/components/ui/BaseInput.vue'

defineProps<{
  channel: string
  saving?: boolean
}>()

const config = defineModel<OfflineConfig>('config', { required: true })
</script>

<template>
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
      v-if="channel !== 'smtp'"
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
</template>
