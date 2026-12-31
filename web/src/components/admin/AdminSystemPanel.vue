<script setup lang="ts">
import { computed } from 'vue'
import type { SystemConfig } from '@/composables/useAdminSystemConfig'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'

interface OptionItem {
  label: string
  value: string
}

const props = withDefaults(defineProps<{
  defaultSystemConfig: SystemConfig
  platformOptions: OptionItem[]
  osOptions: OptionItem[]
  systemConfigSaving: boolean
  showHeading?: boolean
  showSave?: boolean
}>(), {
  showHeading: true,
  showSave: true,
})

defineEmits<{
  resetSystem: []
  saveSystem: []
}>()

const localSystemConfig = defineModel<SystemConfig>('localSystemConfig', { required: true })

type VersionField = 'clientVersion' | 'wxClientVersion'

function isWechatPlatform(platform: unknown): boolean {
  return ['wx', 'wechat'].includes(String(platform || '').trim().toLowerCase())
}

const activeVersionField = computed<VersionField>(() =>
  isWechatPlatform(localSystemConfig.value.platform) ? 'wxClientVersion' : 'clientVersion')

// 平台切换时，“默认版本”和“客户端版本”必须同时切到该平台自己的字段，
// 不能把 QQ 的 clientVersion 当成微信版本显示或提交。
const activeClientVersion = computed({
  get: () => localSystemConfig.value[activeVersionField.value] || '',
  set: (value: string) => {
    localSystemConfig.value[activeVersionField.value] = value
    if (activeVersionField.value === 'clientVersion' && localSystemConfig.value.deviceInfo)
      localSystemConfig.value.deviceInfo.clientVersion = value
  },
})

const defaultClientVersion = computed(() => {
  const key = activeVersionField.value
  return props.defaultSystemConfig[key] || props.defaultSystemConfig.clientVersion || ''
})
</script>

<template>
  <div class="space-y-4">
    <h3 v-if="showHeading" class="text-lg text-gray-900 font-bold dark:text-gray-100">
      系统配置
    </h3>

    <div class="ui-subtle-panel px-4 py-3 text-sm text-[var(--text-2)]">
      修改后会直接影响全局连接参数与微信登录行为，保存前建议再次核对目标环境。
    </div>

    <div class="space-y-4">
      <div class="ui-card p-4">
        <h4 class="mb-3 flex items-center gap-2 text-base text-[var(--text-1)] font-bold">
          <div class="i-carbon-settings text-[var(--theme-primary)]" />
          系统配置
        </h4>

        <div class="mb-3 grid gap-3 md:grid-cols-3">
          <div class="ui-subtle-panel px-4 py-3 text-sm">
            <div class="text-xs text-[var(--text-3)]">
              当前平台
            </div>
            <div class="mt-1 text-[var(--text-1)] font-semibold">
              {{ platformOptions.find(option => option.value === localSystemConfig.platform)?.label || '未设置' }}
            </div>
          </div>
          <div class="ui-subtle-panel px-4 py-3 text-sm">
            <div class="text-xs text-[var(--text-3)]">
              当前系统
            </div>
            <div class="mt-1 text-[var(--text-1)] font-semibold">
              {{ localSystemConfig.os }}
            </div>
          </div>
          <div class="ui-subtle-panel px-4 py-3 text-sm">
            <div class="text-xs text-[var(--text-3)]">
              默认版本
            </div>
            <div class="mt-1 text-[var(--text-1)] font-semibold tabular-nums">
              {{ defaultClientVersion || '—' }}
            </div>
          </div>
        </div>

        <div class="mb-3 rounded-xl bg-[var(--surface-inset)] px-4 py-3 text-xs text-[var(--text-3)]">
          服务器地址与客户端版本通常需要成对调整，建议先在测试环境验证，再同步到生产使用。
        </div>

        <div class="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          保存后会立刻影响全局连接参数。若服务器地址、平台或系统版本不匹配，可能导致后续账号连接异常。
        </div>

        <div class="grid grid-cols-2 gap-3 text-sm">
          <BaseInput
            v-model="localSystemConfig.serverUrl"
            label="服务器地址"
            type="text"
            placeholder="wss://..."
            class="col-span-2"
          />
          <BaseInput
            v-model="activeClientVersion"
            label="客户端版本"
            type="text"
            :placeholder="defaultClientVersion || '版本号，如 1.18.3.29_20261223'"
            class="col-span-2"
          />
          <div class="flex flex-col gap-1.5">
            <label class="text-sm text-[var(--text-2)] font-medium">平台</label>
            <div class="flex gap-2">
              <button
                v-for="option in platformOptions"
                :key="option.value"
                class="rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
                :class="localSystemConfig.platform === option.value
                  ? 'text-[var(--on-primary)] shadow-sm'
                  : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
                :style="localSystemConfig.platform === option.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
                @click="localSystemConfig.platform = option.value"
              >
                {{ option.label }}
              </button>
            </div>
          </div>
          <div class="flex flex-col gap-1.5">
            <label class="text-sm text-[var(--text-2)] font-medium">系统</label>
            <div class="flex gap-2">
              <button
                v-for="option in osOptions"
                :key="option.value"
                class="rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
                :class="localSystemConfig.os === option.value
                  ? 'text-[var(--on-primary)] shadow-sm'
                  : 'bg-[var(--surface-inset)] text-[var(--text-2)] hover:text-[var(--text-1)]'"
                :style="localSystemConfig.os === option.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
                @click="localSystemConfig.os = option.value"
              >
                {{ option.label }}
              </button>
            </div>
          </div>
        </div>

        <div class="mt-3 flex justify-end gap-2">
          <BaseButton
            variant="secondary"
            size="sm"
            :loading="systemConfigSaving"
            @click="$emit('resetSystem')"
          >
            重置
          </BaseButton>
          <BaseButton
            v-if="showSave"
            variant="primary"
            size="sm"
            :loading="systemConfigSaving"
            @click="$emit('saveSystem')"
          >
            保存
          </BaseButton>
        </div>
      </div>
    </div>
  </div>
</template>
