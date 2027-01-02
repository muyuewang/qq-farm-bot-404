import type { OfflineConfig } from '@/stores/setting'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import api from '@/api'
import { useSettingStore } from '@/stores/setting'
import { isPushChannelConfigured, normalizePushFormat } from '@/utils/push-channels'

type AlertType = 'primary' | 'danger'

const CHANNEL_DOCS: Record<string, string> = {
  webhook: '',
  qmsg: 'https://qmsg.zendee.cn/',
  serverchan: 'https://sct.ftqq.com/',
  pushplus: 'https://www.pushplus.plus/',
  pushplushxtrip: 'https://pushplus.hxtrip.com/',
  dingtalk: 'https://open.dingtalk.com/document/group/custom-robot-access',
  wecom: 'https://guole.fun/posts/626/',
  wecombot: 'https://developer.work.weixin.qq.com/document/path/91770',
  bark: 'https://github.com/Finb/Bark',
  gocqhttp: 'https://docs.go-cqhttp.org/api/',
  onebot: 'https://docs.go-cqhttp.org/api/',
  atri: 'https://blog.tianli0.top/',
  pushdeer: 'https://www.pushdeer.com/',
  igot: 'https://push.hellyw.com/',
  telegram: 'https://core.telegram.org/bots',
  feishu: 'https://www.feishu.cn/hc/zh-CN/articles/360024984973',
  ifttt: 'https://ifttt.com/maker_webhooks',
  discord: 'https://discord.com/developers/docs/resources/webhook#execute-webhook',
  wxpusher: 'https://wxpusher.zjiecode.com/docs/#/',
  meow: 'https://api.chuckfang.com/',
  gotify: 'https://gotify.net/',
  ntfy: 'https://docs.ntfy.sh/',
  pushme: 'https://push.i-i.me/',
  wxpusherspt: 'https://wxpusher.zjiecode.com/docs/#/?id=spt',
  wpush: 'https://wpush.cn/docs',
  opush: 'https://opu.sh/docs',
  openilink: 'https://openilink.com/docs/hub/apps',
  synologychat: '',
  weplusbot: 'https://www.weplusbot.com/',
  aibotk: 'http://wechat.aibotk.com/docs/about',
  chronocat: 'https://chronocat.vercel.app/install/docker/official/',
  qywxam: 'https://developer.work.weixin.qq.com/document/path/90236',
  meowpush: 'https://docs.meowpush.com/zh/developer/connect/',
}

function createLocalOffline(): OfflineConfig {
  return {
    channel: 'none',
    pushFormat: 'text',
    reloginUrlMode: 'none',
    endpoint: '',
    token: '',
    secret: '',
    title: '',
    msg: '',
    offlineDeleteSec: 0,
    smtpHost: '',
    smtpPort: 465,
    smtpUser: '',
    smtpPass: '',
    senderName: '',
    recipientEmail: '',
    emailContent: '',
    notificationTypes: {
      offline: true,
      dailyReport: false,
      activityEndReminder: false,
      mysteryArrival: false,
      mysteryPurchase: false,
      rareShopPurchase: false,
    },
    notificationSettings: {
      dailyReportTime: '20:00',
      activityEndTime: '20:00',
      dailyReportIncludeRanch: true,
      dailyReportIncludeRestaurant: true,
    },
    params: {},
  }
}

export function useUserSettings(showAlert: (message: string, type?: AlertType) => void) {
  const settingStore = useSettingStore()
  const { settings } = storeToRefs(settingStore)

  const offlineSaving = ref(false)
  const offlineNotificationSaving = ref(false)
  const offlineTesting = ref(false)
  const notificationSaving = ref(false)
  const localOffline = ref<OfflineConfig>(createLocalOffline())
  const pushMethodCollapsed = ref(false)
  let hadConfigured = false
  let notificationSaveInFlight = false
  let notificationSavePending = false

  const channelOptions = [
    { label: '不推送（未配置）', value: 'none' },
    { label: 'SMTP 邮件', value: 'smtp' },
    { label: 'Webhook(自定义接口)', value: 'webhook' },
    { label: 'Qmsg 酱', value: 'qmsg' },
    { label: 'Server 酱', value: 'serverchan' },
    { label: 'Push Plus', value: 'pushplus' },
    { label: 'Push Plus Hxtrip', value: 'pushplushxtrip' },
    { label: '钉钉', value: 'dingtalk' },
    { label: '企业微信', value: 'wecom' },
    { label: 'Bark', value: 'bark' },
    { label: 'Go-cqhttp', value: 'gocqhttp' },
    { label: 'OneBot', value: 'onebot' },
    { label: 'Atri', value: 'atri' },
    { label: 'PushDeer', value: 'pushdeer' },
    { label: 'iGot', value: 'igot' },
    { label: 'Telegram', value: 'telegram' },
    { label: '飞书', value: 'feishu' },
    { label: 'IFTTT', value: 'ifttt' },
    { label: '企业微信群机器人', value: 'wecombot' },
    { label: 'WxPusher', value: 'wxpusher' },
    { label: 'MeoW', value: 'meow' },
    { label: 'Gotify', value: 'gotify' },
    { label: 'Ntfy', value: 'ntfy' },
    { label: 'PushMe', value: 'pushme' },
    { label: 'WxPusher 极简 (SPT)', value: 'wxpusherspt' },
    { label: 'WPush', value: 'wpush' },
    { label: 'Opush', value: 'opush' },
    { label: 'OpeniLink', value: 'openilink' },
    { label: 'Synology Chat', value: 'synologychat' },
    { label: '微加机器人', value: 'weplusbot' },
    { label: '智能微秘书', value: 'aibotk' },
    { label: 'Chronocat', value: 'chronocat' },
    { label: '企业微信应用消息', value: 'qywxam' },
    { label: '喵Push', value: 'meowpush' },
  ]

  const reloginUrlModeOptions = [
    { label: '不附带', value: 'none' },
    { label: 'QQ 直链', value: 'qq_link' },
    { label: '二维码链接', value: 'qr_link' },
  ]

  const pushChannelConfigured = computed(() => isPushChannelConfigured(localOffline.value))

  const currentChannelDocUrl = computed(() => {
    const key = String(localOffline.value.channel || '').trim().toLowerCase()
    return CHANNEL_DOCS[key] || ''
  })

  function openChannelDocs() {
    const url = currentChannelDocUrl.value
    if (!url)
      return
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  function resetPushMethodCollapseState() {
    hadConfigured = false
    pushMethodCollapsed.value = false
  }

  function syncLocalOfflineSettings() {
    if (!settings.value?.offlineReminder)
      return
    const incoming = JSON.parse(JSON.stringify(settings.value.offlineReminder))
    localOffline.value = {
      ...localOffline.value,
      ...incoming,
      notificationTypes: {
        ...localOffline.value.notificationTypes,
        ...(incoming.notificationTypes || {}),
      },
      notificationSettings: {
        ...localOffline.value.notificationSettings,
        ...(incoming.notificationSettings || {}),
      },
      params: {
        ...(incoming.params || {}),
      },
    }
    const configured = pushChannelConfigured.value
    if (!configured) {
      pushMethodCollapsed.value = false
      hadConfigured = false
    }
    else if (!hadConfigured) {
      pushMethodCollapsed.value = true
      hadConfigured = true
    }
  }

  watch(() => localOffline.value.channel, (channel) => {
    const nextFormat = normalizePushFormat(channel, localOffline.value.pushFormat)
    if (localOffline.value.pushFormat !== nextFormat)
      localOffline.value.pushFormat = nextFormat
  })

  watch(settings, () => {
    syncLocalOfflineSettings()
  }, { deep: true })

  function togglePushMethodCollapse() {
    if (!pushChannelConfigured.value)
      return
    pushMethodCollapsed.value = !pushMethodCollapsed.value
  }

  function buildPushChannelPayload() {
    const cfg = localOffline.value
    return {
      channel: cfg.channel,
      pushFormat: normalizePushFormat(cfg.channel, cfg.pushFormat),
      reloginUrlMode: cfg.reloginUrlMode,
      endpoint: cfg.endpoint,
      token: cfg.token,
      secret: cfg.secret,
      params: { ...(cfg.params || {}) },
      smtpHost: cfg.smtpHost,
      smtpPort: cfg.smtpPort,
      smtpUser: cfg.smtpUser,
      smtpPass: cfg.smtpPass,
      senderName: cfg.senderName,
      recipientEmail: cfg.recipientEmail,
    }
  }

  async function handleSavePushChannel() {
    const isNone = String(localOffline.value.channel || '').trim().toLowerCase() === 'none'
    if (!pushChannelConfigured.value && !isNone) {
      showAlert('请先填写完整的推送方式配置', 'danger')
      return
    }
    offlineSaving.value = true
    try {
      const res = await settingStore.saveOfflineConfig(buildPushChannelPayload())
      if (res.ok) {
        pushMethodCollapsed.value = !isNone
        hadConfigured = !isNone
        showAlert(isNone ? '已关闭推送渠道' : '推送方式已保存', 'primary')
      }
      else {
        showAlert(`保存失败: ${res.error || '未知错误'}`, 'danger')
      }
    }
    catch (e: any) {
      showAlert(`保存失败: ${e?.response?.data?.error || e?.message || '未知错误'}`, 'danger')
    }
    finally {
      offlineSaving.value = false
    }
  }

  async function handleSaveOfflineNotification() {
    if (offlineNotificationSaving.value)
      return
    offlineNotificationSaving.value = true
    try {
      const cfg = localOffline.value
      const res = await settingStore.saveOfflineConfig({
        notificationTypes: { offline: cfg.notificationTypes.offline !== false },
        title: cfg.title,
        msg: cfg.msg,
        emailContent: cfg.emailContent,
        offlineDeleteSec: cfg.offlineDeleteSec,
      })
      if (res.ok)
        showAlert('下线设置已保存', 'primary')
      else
        showAlert(`保存失败: ${res.error || '未知错误'}`, 'danger')
    }
    catch (e: any) {
      showAlert(`保存失败: ${e?.response?.data?.error || e?.message || '未知错误'}`, 'danger')
    }
    finally {
      offlineNotificationSaving.value = false
    }
  }

  async function handleSaveNotificationSettings(): Promise<void> {
    notificationSavePending = true
    if (notificationSaveInFlight)
      return
    notificationSaveInFlight = true
    notificationSaving.value = true
    try {
      while (notificationSavePending) {
        notificationSavePending = false
        const cfg = localOffline.value
        const { offline: _offline, ...types } = cfg.notificationTypes
        const res = await settingStore.saveOfflineConfig({
          notificationTypes: types,
          notificationSettings: { ...cfg.notificationSettings },
        })
        if (!res.ok) {
          showAlert(`保存失败: ${res.error || '未知错误'}`, 'danger')
          syncLocalOfflineSettings()
          break
        }
      }
    }
    catch (e: any) {
      showAlert(`保存失败: ${e?.response?.data?.error || e?.message || '未知错误'}`, 'danger')
      syncLocalOfflineSettings()
    }
    finally {
      notificationSaveInFlight = false
      notificationSaving.value = false
    }
  }

  async function handleTestOffline() {
    offlineTesting.value = true
    try {
      const { data } = await api.post('/api/settings/offline-reminder/test', localOffline.value)
      if (data?.ok) {
        const fallbackUsed = data?.data?.fallbackUsed === true
        showAlert(fallbackUsed ? '测试消息发送成功（目标格式失败，已回退纯文本）' : '测试消息发送成功', 'primary')
      }
      else {
        showAlert(`测试失败: ${data?.error || '未知错误'}`, 'danger')
      }
    }
    catch (e: any) {
      const msg = e?.response?.data?.error || e?.message || '请求失败'
      showAlert(`测试失败: ${msg}`, 'danger')
    }
    finally {
      offlineTesting.value = false
    }
  }

  return {
    offlineSaving,
    offlineNotificationSaving,
    offlineTesting,
    notificationSaving,
    localOffline,
    channelOptions,
    reloginUrlModeOptions,
    currentChannelDocUrl,
    openChannelDocs,
    pushChannelConfigured,
    pushMethodCollapsed,
    resetPushMethodCollapseState,
    togglePushMethodCollapse,
    syncLocalOfflineSettings,
    handleSavePushChannel,
    handleSaveOfflineNotification,
    handleSaveNotificationSettings,
    handleTestOffline,
  }
}
