<script setup lang="ts">
import type { OfflineConfig } from '@/stores/setting'
import type { PushMessageFormat } from '@/utils/push-channels'
import { computed, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import PushFormatPreview from '@/components/settings/PushFormatPreview.vue'
import { getChannelFields, getChannelFormats, getPushFieldValue, normalizePushFormat, PUSH_FORMAT_LABELS, setPushFieldValue } from '@/utils/push-channels'

const props = defineProps<{
  channelOptions: { label: string, value: string | number }[]
  currentChannelDocUrl: string
  saving: boolean
  testing: boolean
  configured: boolean
  collapsed: boolean
  showSave?: boolean
}>()

const emit = defineEmits<{
  openDocs: []
  test: []
  save: []
  toggle: []
}>()

const config = defineModel<OfflineConfig>('config', { required: true })

const channelFields = computed(() => getChannelFields(config.value.channel))
const isNoneChannel = computed(() => String(config.value.channel || '').trim().toLowerCase() === 'none')
const channelLabel = computed(() => {
  const current = String(config.value.channel || '')
  return props.channelOptions.find(option => String(option.value) === current)?.label || current || '推送'
})
const bodyVisible = computed(() => !props.configured || !props.collapsed)
const availableFormats = computed(() => getChannelFormats(config.value.channel))
const currentFormat = computed(() => normalizePushFormat(config.value.channel, config.value.pushFormat))
const showFormatTestHint = computed(() => availableFormats.value.some(format => format === 'markdown' || format === 'html'))

watch(
  () => [config.value.channel, config.value.pushFormat] as const,
  () => {
    const normalized = normalizePushFormat(config.value.channel, config.value.pushFormat)
    if (config.value.pushFormat !== normalized)
      config.value.pushFormat = normalized
  },
  { immediate: true },
)

function selectFormat(format: PushMessageFormat) {
  if (props.saving)
    return
  if (!availableFormats.value.includes(format))
    return
  config.value.pushFormat = format
}
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex items-start justify-between gap-3">
      <button
        v-if="configured"
        type="button"
        class="min-w-0 flex items-start gap-2 text-left"
        :aria-expanded="!collapsed"
        @click="emit('toggle')"
      >
        <div class="i-carbon-notification shrink-0 text-xl text-gray-700 dark:text-gray-200" />
        <div class="min-w-0">
          <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
            {{ collapsed ? `已设置${channelLabel}推送` : '推送方式' }}
          </h4>
          <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
            {{ collapsed ? '点击展开修改推送方式' : '配置用于发送提醒的推送渠道，保存后自动折叠' }}
          </p>
        </div>
        <span
          class="i-carbon-chevron-down mt-0.5 shrink-0 text-gray-400 transition"
          :class="collapsed ? '' : 'rotate-180'"
        />
      </button>
      <div v-else class="flex items-start gap-2">
        <div class="i-carbon-notification shrink-0 text-xl text-gray-700 dark:text-gray-200" />
        <div>
          <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
            推送方式
          </h4>
          <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
            配置用于发送提醒的推送渠道；填写完整并保存后自动折叠。
          </p>
        </div>
      </div>
    </div>

    <div v-if="bodyVisible" class="space-y-3">
      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between">
            <span class="text-sm text-gray-700 font-medium dark:text-gray-300">推送渠道</span>
            <BaseButton
              variant="text"
              size="sm"
              :disabled="!currentChannelDocUrl"
              @click="emit('openDocs')"
            >
              官网
            </BaseButton>
          </div>
          <BaseSelect
            v-model="config.channel"
            :options="channelOptions"
            :disabled="saving"
          />
        </div>
        <div v-if="!isNoneChannel" class="flex flex-col gap-1.5">
          <span class="text-sm text-gray-700 font-medium dark:text-gray-300">消息格式</span>
          <div class="flex flex-wrap gap-2" role="group" aria-label="消息格式">
            <button
              v-for="format in availableFormats"
              :key="format"
              type="button"
              class="rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55"
              :class="currentFormat === format
                ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_12%,transparent)] text-[var(--theme-primary)]'
                : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-700'"
              :disabled="saving"
              :aria-pressed="currentFormat === format"
              @click="selectFormat(format)"
            >
              {{ PUSH_FORMAT_LABELS[format] }}
            </button>
          </div>
          <p v-if="showFormatTestHint" class="text-[11px] leading-4 text-amber-600 dark:text-amber-400">
            Markdown、HTML 仍在测试中，需实测是否稳定
          </p>
        </div>
      </div>

      <p
        v-if="isNoneChannel"
        class="rounded-md bg-gray-50 px-3 py-2.5 text-xs text-gray-500 dark:bg-gray-900/50 dark:text-gray-400"
      >
        当前未启用推送渠道，系统不会发送推送提醒
      </p>

      <template v-else>
      <template v-if="config.channel === 'smtp'">
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <BaseInput
            v-model="config.smtpHost"
            label="SMTP 服务器地址"
            type="text"
            placeholder="如 smtp.qq.com"
            :disabled="saving"
          />
          <BaseInput
            v-model.number="config.smtpPort"
            label="SMTP 端口"
            type="number"
            min="1"
            max="65535"
            placeholder="465"
            :disabled="saving"
          />
        </div>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <BaseInput
            v-model="config.smtpUser"
            label="邮箱账号"
            type="text"
            placeholder="发件人邮箱地址"
            :disabled="saving"
          />
          <BaseInput
            v-model="config.smtpPass"
            label="授权码"
            type="password"
            placeholder="SMTP 授权码"
            :disabled="saving"
          />
        </div>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <BaseInput
            v-model="config.recipientEmail"
            label="收件人邮箱"
            type="text"
            placeholder="接收通知的邮箱地址"
            :disabled="saving"
          />
          <BaseInput
            v-model="config.senderName"
            label="发件人名称"
            type="text"
            placeholder="发件人显示名称"
            :disabled="saving"
          />
        </div>
      </template>

      <template v-else-if="channelFields.length">
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <template v-for="field in channelFields" :key="field.path">
            <BaseSelect
              v-if="field.type === 'select'"
              :model-value="getPushFieldValue(config, field.path)"
              :label="field.label"
              :options="field.options || []"
              :disabled="saving"
              @update:model-value="setPushFieldValue(config, field.path, $event)"
            />
            <BaseInput
              v-else
              :model-value="getPushFieldValue(config, field.path)"
              :label="field.label"
              :type="field.type || 'text'"
              :placeholder="field.placeholder"
              :disabled="saving"
              :autocomplete="field.type === 'password' ? 'new-password' : 'off'"
              @update:model-value="setPushFieldValue(config, field.path, $event)"
            />
          </template>
        </div>
      </template>

      <template v-else>
        <BaseInput
          v-if="config.channel === 'webhook'"
          v-model="config.endpoint"
          label="接口地址"
          type="text"
          placeholder="Webhook 渠道填写接口地址"
          :disabled="saving"
        />
        <BaseInput
          v-model="config.token"
          label="Token"
          type="text"
          placeholder="接收端 token"
          :disabled="saving"
        />
      </template>

      <PushFormatPreview :format="currentFormat" />
      </template>
    </div>

    <div v-if="bodyVisible" class="mt-4 flex justify-end gap-2 border-t pt-3 dark:border-gray-700">
      <BaseButton
        variant="secondary"
        size="sm"
        :loading="testing"
        :disabled="saving || !configured"
        @click="emit('test')"
      >
        测试通知
      </BaseButton>
      <BaseButton
        v-if="showSave !== false"
        variant="primary"
        size="sm"
        :loading="saving"
        :disabled="testing || (!configured && !isNoneChannel)"
        @click="emit('save')"
      >
        保存推送方式
      </BaseButton>
    </div>
  </div>
</template>
