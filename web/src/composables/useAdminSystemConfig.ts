import { ref } from 'vue'
import api from '@/api'

export interface SystemConfig {
  serverUrl: string
  clientVersion: string
  clientVersionUpdatedAt?: number
  wxClientVersion: string
  wxClientVersionUpdatedAt?: number
  platform: string
  os: string
  timeZone?: string
  deviceInfo?: {
    os: string
    clientVersion: string
    sysSoftware: string
    network: string
    memory: string
    deviceId: string
    userAgent: string
  }
}

interface UseAdminSystemConfigOptions {
  showAlert: (message: string, type?: 'primary' | 'danger') => void
}

const defaultSystemConfigValues: SystemConfig = {
  serverUrl: 'wss://gate-obt.nqf.qq.com/prod/ws',
  clientVersion: '1.18.2.25_20261218',
  wxClientVersion: '1.18.2.25_20261218',
  platform: 'qq',
  os: 'iOS',
}

export function useAdminSystemConfig(options: UseAdminSystemConfigOptions) {
  const systemConfigSaving = ref(false)
  const systemConfigLoading = ref(false)

  const localSystemConfig = ref<SystemConfig>({ ...defaultSystemConfigValues })
  const defaultSystemConfig = ref<SystemConfig>({ ...defaultSystemConfigValues })

  const platformOptions = [
    { label: 'QQ', value: 'qq' },
    { label: '微信', value: 'wx' },
  ]

  const osOptions = [
    { label: 'iOS', value: 'iOS' },
    { label: 'Android', value: 'Android' },
  ]

  async function loadSystemConfig() {
    systemConfigLoading.value = true
    try {
      const { data } = await api.get('/api/settings/system-config')
      if (data?.ok) {
        if (data.data.default)
          defaultSystemConfig.value = { ...defaultSystemConfig.value, ...data.data.default }
        if (data.data.saved)
          localSystemConfig.value = { ...localSystemConfig.value, ...data.data.saved }
        else if (data.data.current)
          localSystemConfig.value = { ...localSystemConfig.value, ...data.data.current }
        else if (data.data.default)
          localSystemConfig.value = { ...defaultSystemConfig.value }
      }
    }
    catch (e: any) {
      console.error('加载系统配置失败:', e)
    }
    finally {
      systemConfigLoading.value = false
    }
  }

  async function handleResetSystemConfig() {
    systemConfigSaving.value = true
    try {
      const { data } = await api.post('/api/settings/system-config/reset', {
        confirmed: true,
      })
      if (data?.ok) {
        localSystemConfig.value = { ...localSystemConfig.value, ...data.data.saved }
        options.showAlert('系统配置已重置为默认值', 'primary')
      }
      else {
        options.showAlert(data?.error || '重置失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(`重置失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      systemConfigSaving.value = false
    }
  }

  return {
    systemConfigSaving,
    localSystemConfig,
    defaultSystemConfig,
    platformOptions,
    osOptions,
    loadSystemConfig,
    handleResetSystemConfig,
  }
}
