<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'
import { computed, ref, useId, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useModalFocus } from '@/composables/useModalFocus'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import { useWxLoginStore } from '@/stores/wx-login'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits(['close', 'saved'])

const wxLoginStore = useWxLoginStore()
const accountStore = useAccountStore()
const toast = useToastStore()

const QR_AUTO_REFRESH_MS = 110_000

const accountName = ref('')
const checking = ref(false)

// 轮询检查登录状态
const { pause: stopCheck, resume: startCheck } = useIntervalFn(async () => {
  if (wxLoginStore.isLoading || checking.value)
    return
  if (shouldRefreshQr()) {
    await loadQRCode()
    return
  }
  if (wxLoginStore.status !== 'qr_ready' && wxLoginStore.status !== 'confirming') {
    return
  }

  checking.value = true
  try {
    const result = await wxLoginStore.checkLogin()

    if (result.success) {
      stopCheck()

      // 自动添加账号
      await handleAutoAddAccount()
    }
  }
  finally {
    checking.value = false
  }
}, 2000, { immediate: false })

function shouldRefreshQr() {
  return !!wxLoginStore.qrCreatedAt
    && (wxLoginStore.status === 'qr_ready' || wxLoginStore.status === 'confirming')
    && Date.now() - wxLoginStore.qrCreatedAt > QR_AUTO_REFRESH_MS
}

// 自动添加账号
async function handleAutoAddAccount() {
  try {
    const result = await wxLoginStore.getFarmCode()

    if (result.success && result.code) {
      const name = accountName.value.trim() || result.nickname || `微信账号${Date.now()}`

      const saved = await accountStore.addAccount({
        name,
        code: result.code,
        platform: 'wx',
        loginType: 'wx_qr',
        wxid: result.wxid || '',
      })
      if (saved?.wxAutoReconnectReady === false) {
        wxLoginStore.errorMessage = '自动连回凭据未保存，请重新扫码一次'
        wxLoginStore.statusMessage = '账号已添加，自动连回暂不可用'
        return
      }
      // 后端按 platform + 游戏身份判重：命中同一微信账号时更新凭据而不是新建，这里明确告知。
      if (saved?.relogin)
        toast.info('该微信已存在，已更新其登录凭据')
      else if (saved?.configRestored)
        toast.success(`已自动恢复此前归档的自动化配置（${saved.configRestoredBy === 'identity' ? '身份匹配' : '同名回退'}）`)
      emit('saved')
      close()
    }
  }
  catch (e) {
    console.error('自动添加账号失败:', e)
  }
}

// 获取二维码
async function loadQRCode() {
  stopCheck()
  wxLoginStore.resetState()
  const success = await wxLoginStore.getQRCode()
  if (success) {
    startCheck()
  }
}

// 关闭弹窗
function close() {
  stopCheck()
  wxLoginStore.resetState()
  accountName.value = ''
  emit('close')
}

// 二维码图片地址
const qrImageSrc = computed(() => {
  if (!wxLoginStore.qrCode)
    return ''
  if (wxLoginStore.qrCode.startsWith('data:'))
    return wxLoginStore.qrCode
  if (wxLoginStore.qrCode.startsWith('http'))
    return wxLoginStore.qrCode
  return `data:image/png;base64,${wxLoginStore.qrCode}`
})

// 状态样式
const statusClass = computed(() => {
  switch (wxLoginStore.status) {
    case 'success':
      return 'text-green-600'
    case 'error':
      return 'text-red-600'
    case 'qr_loading':
    case 'scanning':
      return 'text-blue-600'
    default:
      return 'text-gray-600'
  }
})

watch(() => props.show, (newVal) => {
  if (newVal) {
    void wxLoginStore.loadChannels()
    loadQRCode()
  }
  else {
    stopCheck()
  }
})

// 切换渠道后需要重新取二维码，旧二维码属于上一个渠道。
// 下拉框自带 model-value，这里只负责「切了就重新取码」，避免和 v-model 的写入互相打架。
const channelModel = computed({
  get: () => wxLoginStore.channel,
  set: (value: string | number) => {
    wxLoginStore.channel = String(value)
  },
})

function onChannelChange(value: string | number) {
  wxLoginStore.channel = String(value)
  if (props.show)
    void loadQRCode()
}

// 顺序完全按服务端注册表（可用渠道在前），失效渠道保留展示但不可选，便于解释 403 历史。
const channelOptions = computed(() => wxLoginStore.channels.map(item => ({
  label: item.available ? item.label : `${item.label}（已失效）`,
  value: item.id,
  disabled: !item.available,
})))

const channelHint = computed(() => {
  if (!wxLoginStore.activeChannelCanRefresh)
    return '该渠道为一次性票据，掉线后需要重新扫码'
  return ''
})
const modalSurface = ref<HTMLElement | null>(null)
const modalId = useId()
useModalFocus(() => props.show, modalSurface, close)
</script>

<template>
  <div v-if="show" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
    <div ref="modalSurface" role="dialog" aria-modal="true" :aria-labelledby="`${modalId}-title`" tabindex="-1" class="max-w-md w-full overflow-hidden border border-[var(--surface-border)] rounded-2xl bg-[var(--surface-1)] shadow-xl">
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-[var(--surface-border)] p-4">
        <h3 :id="`${modalId}-title`" class="text-base text-[var(--text-1)] font-semibold">
          微信扫码登录
        </h3>
        <BaseButton variant="ghost" aria-label="关闭弹窗" class="!p-1" @click="close">
          <div class="i-carbon-close text-xl text-[var(--text-2)]" />
        </BaseButton>
      </div>

      <!-- Login Content -->
      <div class="p-4 space-y-4">
        <!-- 账号名称输入 -->
        <BaseInput
          v-model="accountName"
          label="账号备注（可选）"
          placeholder="留空使用微信昵称"
        />

        <!-- 扫码渠道 -->
        <div class="space-y-2">
          <BaseSelect
            v-model="channelModel"
            label="扫码渠道"
            placeholder="请选择扫码渠道"
            :options="channelOptions"
            :disabled="wxLoginStore.isLoading"
            @change="onChannelChange"
          />
          <p v-if="channelHint" class="text-xs text-amber-600">
            {{ channelHint }}
          </p>
        </div>

        <!-- 二维码区域 -->
        <div class="flex flex-col items-center justify-center py-4 space-y-4">
          <div
            v-if="qrImageSrc"
            class="border rounded-lg p-2"
            :style="{ borderColor: 'color-mix(in srgb, var(--theme-text) 20%, transparent)', background: '#fff' }"
          >
            <img :src="qrImageSrc" alt="微信登录二维码" class="h-48 w-48">
          </div>
          <div
            v-else
            class="h-48 w-48 flex items-center justify-center rounded-lg"
            :style="{ background: 'color-mix(in srgb, var(--theme-bg) 90%, var(--theme-text))' }"
          >
            <div v-if="wxLoginStore.isLoading" i-svg-spinners-90-ring-with-bg class="text-3xl" :style="{ color: 'var(--theme-primary)' }" />
            <span v-else class="text-sm" :style="{ color: 'var(--theme-text)' }">点击获取二维码</span>
          </div>

          <!-- 状态信息 -->
          <p class="text-center text-sm" :class="statusClass">
            {{ wxLoginStore.statusMessage }}
          </p>

          <!-- 错误信息 -->
          <p v-if="wxLoginStore.errorMessage" class="text-center text-sm text-red-600">
            {{ wxLoginStore.errorMessage }}
          </p>

          <!-- 操作按钮 -->
          <div class="flex gap-2">
            <BaseButton
              variant="secondary"
              size="sm"
              :loading="wxLoginStore.isLoading"
              @click="loadQRCode"
            >
              刷新二维码
            </BaseButton>
          </div>
        </div>

        <!-- 说明文字 -->
        <div class="text-center text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
          使用微信扫描二维码登录，登录成功后将自动添加账号
        </div>
      </div>
    </div>
  </div>
</template>
