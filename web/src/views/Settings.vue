<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import api from '@/api'
import AdminSystemPanel from '@/components/admin/AdminSystemPanel.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import GiftCodeRedeemPanel from '@/components/GiftCodeRedeemPanel.vue'
import AccountFeatureSettings from '@/components/settings/AccountFeatureSettings.vue'
import AccountSettingsTab from '@/components/settings/AccountSettingsTab.vue'
import OfflineReminderCard from '@/components/settings/OfflineReminderCard.vue'
import PasswordSettingsCard from '@/components/settings/PasswordSettingsCard.vue'
import PushSettingsCard from '@/components/settings/PushSettingsCard.vue'
import WxKickoutReloginCard from '@/components/settings/WxKickoutReloginCard.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SegmentedTabs from '@/components/ui/SegmentedTabs.vue'
import { useAccountSettings } from '@/composables/settings/useAccountSettings'
import { useAutomationSettings } from '@/composables/settings/useAutomationSettings'
import { useStrategySettings } from '@/composables/settings/useStrategySettings'
import { useUserSettings } from '@/composables/settings/useUserSettings'
import { useWxKickoutRelogin } from '@/composables/settings/useWxKickoutRelogin'
import { useAdminSystemConfig } from '@/composables/useAdminSystemConfig'
import { useSettingStore } from '@/stores/setting'
import { saveBulkAccountSettings } from '@/utils/bulk-account-settings.mjs'

const settingStore = useSettingStore()
const route = useRoute()

type SettingsTabKey = 'account' | 'account-config' | 'giftcode' | 'notification' | 'system'

const SETTINGS_TAB_KEYS: SettingsTabKey[] = ['account', 'account-config', 'giftcode', 'notification', 'system']
const LEGACY_SETTINGS_TABS: Record<string, SettingsTabKey> = {
  strategy: 'account-config',
  automation: 'account-config',
  user: 'notification',
}

function getInitialSettingsTab(): SettingsTabKey {
  const requested = String(route.query.tab || '')
  if (LEGACY_SETTINGS_TABS[requested])
    return LEGACY_SETTINGS_TABS[requested]
  if (SETTINGS_TAB_KEYS.includes(requested as SettingsTabKey))
    return requested as SettingsTabKey
  const saved = localStorage.getItem('settings-active-tab')
  if (saved && LEGACY_SETTINGS_TABS[saved])
    return LEGACY_SETTINGS_TABS[saved]
  return SETTINGS_TAB_KEYS.includes(saved as SettingsTabKey)
    ? saved as SettingsTabKey
    : 'account'
}

const activeTab = ref<SettingsTabKey>(getInitialSettingsTab())

watch(activeTab, (newTab) => {
  localStorage.setItem('settings-active-tab', newTab)
})

const tabs = [
  { key: 'account', label: '账号管理', icon: 'i-carbon-user-settings' },
  { key: 'account-config', label: '账号设置', icon: 'i-carbon-settings-adjust' },
  // 口令兑换不属于任何游戏场景，也不属于单个账号的存档配置：一次可以只兑一个账号，
  // 也可以全选所有账号，所以从个人页挪到设置里单列一个分区。
  { key: 'giftcode', label: '口令兑换', icon: 'i-carbon-gift' },
  { key: 'notification', label: '推送提醒', icon: 'i-carbon-notification' },
  { key: 'system', label: '系统配置', icon: 'i-carbon-settings-services' },
] as const

const tabOptions = tabs.map(tab => ({ value: tab.key, label: tab.label, icon: tab.icon }))
const activeTabModel = computed({
  get: () => activeTab.value,
  set: (value: string | number) => {
    activeTab.value = value as SettingsTabKey
  },
})

const modalVisible = ref(false)
const modalConfig = ref({
  title: '',
  message: '',
  type: 'primary' as 'primary' | 'danger',
  isAlert: true,
})

function showAlert(message: string, type: 'primary' | 'danger' = 'primary') {
  modalConfig.value = {
    title: type === 'danger' ? '错误' : '提示',
    message,
    type,
    isAlert: true,
  }
  modalVisible.value = true
}

const {
  systemConfigSaving,
  localSystemConfig,
  defaultSystemConfig,
  platformOptions,
  osOptions,
  loadSystemConfig,
  handleResetSystemConfig,
} = useAdminSystemConfig({ showAlert })

const {
  offlineSaving,
  offlineTesting,
  localOffline,
  channelOptions,
  currentChannelDocUrl,
  openChannelDocs,
  pushChannelConfigured,
  pushMethodCollapsed,
  resetPushMethodCollapseState,
  togglePushMethodCollapse,
  syncLocalOfflineSettings,
  handleSavePushChannel,
  handleSavePushContent,
  handleTestOffline,
} = useUserSettings(showAlert)

const {
  accounts,
  accountsLoading,
  currentAccountId,
  currentAccountName,
  accountTransitionStates,
  accountCooldownUntil,
  userIsAdmin,
  showModal,
  showDeleteConfirm,
  deleteLoading,
  editingAccount,
  accountToDelete,
  showClearStoppedConfirm,
  clearStoppedLoading,
  stoppedAccountsCount,
  isAddAccountDisabled,
  addAccountDisabledReason,
  isAccountOpsDisabled,
  fetchAccounts,
  selectFirstAccountIfNeeded,
  openAddModal,
  openEditModal,
  handleDelete,
  confirmDelete,
  toggleAccount,
  handleSaved,
  selectAccount,
  openClearStoppedConfirm,
  confirmClearStopped,
} = useAccountSettings(showAlert)

const {
  wxKickoutReloginConfig,
  wxKickoutReloginStatus,
  wxKickoutReloginError,
  wxKickoutReloginSaving,
  loadWxKickoutRelogin,
  saveWxKickoutRelogin,
} = useWxKickoutRelogin({ currentAccountId, showAlert })

const {
  localAutomationSettings,
  fertilizerLandTypeOptions,
  fertilizerOptions,
  syncLocalAutomationSettings,
} = useAutomationSettings({
  currentAccountId,
  showAlert,
})

const {
  settingsLoading,
  localStrategySettings,
  plantingStrategyOptions,
  bagFallbackStrategyOptions,
  strategyPreviewLabel,
  loadStrategyData,
  resetStrategyState,
} = useStrategySettings({
  currentAccountId,
  getAutomationSettings: () => localAutomationSettings.value,
  showAlert,
})

const accountSettingsSaving = ref(false)
const bulkAccountSettingsSaving = ref(false)
const systemSettingsSaving = ref(false)
const anySystemSaving = computed(() => systemSettingsSaving.value || systemConfigSaving.value)

function buildCurrentAccountConfig() {
  return {
    ...settingStore.settings,
    ...localStrategySettings.value,
    ...localAutomationSettings.value,
  }
}

async function saveCurrentAccountSettings(_module?: string, quiet = false) {
  if (!currentAccountId.value || accountSettingsSaving.value)
    return
  accountSettingsSaving.value = true
  try {
    const result = await settingStore.saveSettings(String(currentAccountId.value), buildCurrentAccountConfig())
    if (!result.ok) {
      // 202 未确认属于「已提交待生效」，用提示而非错误弹窗，避免误导用户以为保存失败。
      if ((result as any).unconfirmed) {
        showAlert(result.error || '配置已提交，等待后台确认后生效')
        return
      }
      throw new Error(result.error || '保存失败')
    }
    if (!quiet)
      showAlert('账号设置已保存')
  }
  catch (error: any) {
    showAlert(error.response?.data?.error || error.message || '账号设置保存失败', 'danger')
  }
  finally {
    accountSettingsSaving.value = false
  }
}

/** 将当前账号设置依次保存到全部账号。 */
async function saveSettingsToAllAccounts() {
  if (bulkAccountSettingsSaving.value || accounts.value.length === 0)
    return
  bulkAccountSettingsSaving.value = true
  let succeeded = 0
  let pending = 0
  let stopped = 0
  const failed: string[] = []
  const notices: string[] = []
  // 读取本次表单编辑后的统一配置快照。
  const baseConfig = buildCurrentAccountConfig()
  try {
    for (const account of accounts.value) {
      const accountId = String(account.id)
      const accountName = String(account.name || account.nick || account.id)
      try {
        // 独立保存并回读核对该账号配置。
        const result = await saveBulkAccountSettings(api, accountId, baseConfig)
        succeeded++
        if (result.status === 'unconfirmed')
          pending++
        else if (result.status === 'stopped')
          stopped++
        if (result.warning)
          notices.push(`${accountName}：${result.warning}`)
      }
      catch (error: any) {
        failed.push(`${accountName}：${error.message || '处理失败'}`)
      }
    }
    const summary = `批量保存完成：配置核验成功 ${succeeded}/${accounts.value.length} 个账号，其中运行中待确认 ${pending} 个、停止状态下次启动生效 ${stopped} 个；已保留各账号好友自动化及未包含在本次范围内的设置${notices.length ? `；提示：${notices.join('；')}` : ''}${failed.length ? `；失败：${failed.join('；')}` : ''}`
    showAlert(summary, failed.length ? 'danger' : 'primary')
  }
  finally {
    bulkAccountSettingsSaving.value = false
  }
}

function openAccountSettings(account: any) {
  selectAccount(account)
  activeTab.value = 'account-config'
}

async function saveSystemSettings() {
  if (anySystemSaving.value)
    return
  systemSettingsSaving.value = true
  try {
    const { data } = await api.post('/api/settings/system-config', { ...localSystemConfig.value, confirmed: true })
    if (!data?.ok)
      throw new Error(data?.error || '系统配置保存失败')
    await loadSystemConfig()
    showAlert('系统配置已保存并生效')
  }
  catch (error: any) {
    showAlert(error.response?.data?.error || error.message || '系统配置保存失败', 'danger')
  }
  finally {
    systemSettingsSaving.value = false
  }
}

watch(currentAccountId, async () => {
  settingStore.clearSettingsState()
  resetStrategyState()
  resetPushMethodCollapseState()
  if (currentAccountId.value) {
    await loadStrategyData()
    syncLocalAutomationSettings()
    syncLocalOfflineSettings()
  }
})

onMounted(async () => {
  await loadSystemConfig()
  await fetchAccounts()
  selectFirstAccountIfNeeded()
  await loadWxKickoutRelogin()
  resetPushMethodCollapseState()
  if (currentAccountId.value) {
    await loadStrategyData()
    syncLocalAutomationSettings()
    syncLocalOfflineSettings()
  }
})
</script>

<template>
  <div class="space-y-4">
    <SegmentedTabs
      v-model="activeTabModel"
      :options="tabOptions"
      aria-label="设置分区"
    />

    <div class="ui-card overflow-hidden">
      <div class="p-4 sm:p-5">
        <!-- 账号管理 -->
        <AccountSettingsTab
          v-if="activeTab === 'account'"
          :accounts="accounts"
          :accounts-loading="accountsLoading"
          :current-account-id="currentAccountId"
          :account-transition-states="accountTransitionStates"
          :account-cooldown-until="accountCooldownUntil"
          :user-is-admin="userIsAdmin"
          :stopped-accounts-count="stoppedAccountsCount"
          :is-add-account-disabled="isAddAccountDisabled"
          :add-account-disabled-reason="addAccountDisabledReason"
          :is-account-ops-disabled="isAccountOpsDisabled"
          :show-modal="showModal"
          :editing-account="editingAccount"
          :show-delete-confirm="showDeleteConfirm"
          :delete-loading="deleteLoading"
          :account-to-delete="accountToDelete"
          :show-clear-stopped-confirm="showClearStoppedConfirm"
          :clear-stopped-loading="clearStoppedLoading"
          @add="openAddModal"
          @clear-stopped="openClearStoppedConfirm"
          @select="selectAccount"
          @toggle="toggleAccount"
          @settings="openAccountSettings"
          @edit="openEditModal"
          @delete="handleDelete"
          @saved="handleSaved"
          @close-modal="showModal = false"
          @close-delete-confirm="showDeleteConfirm = false"
          @confirm-delete="confirmDelete"
          @close-clear-stopped-confirm="showClearStoppedConfirm = false"
          @confirm-clear-stopped="confirmClearStopped"
        />

        <AccountFeatureSettings
          v-else-if="activeTab === 'account-config'"
          v-model:strategy="localStrategySettings"
          v-model:automation="localAutomationSettings"
          :current-account-name="currentAccountName"
          :current-account-id="currentAccountId"
          :loading="settingsLoading"
          :saving="accountSettingsSaving"
          :planting-strategy-options="plantingStrategyOptions"
          :bag-fallback-strategy-options="bagFallbackStrategyOptions"
          :strategy-preview-label="strategyPreviewLabel"
          :fertilizer-land-type-options="fertilizerLandTypeOptions"
          :fertilizer-options="fertilizerOptions"
          @save="saveCurrentAccountSettings"
        />
        <div v-if="activeTab === 'account-config'" class="mt-4 flex justify-end">
          <BaseButton
            variant="secondary"
            size="sm"
            :loading="bulkAccountSettingsSaving"
            :disabled="accountSettingsSaving || accounts.length === 0"
            @click="saveSettingsToAllAccounts"
          >
            一键保存到所有账号
          </BaseButton>
        </div>

        <GiftCodeRedeemPanel v-else-if="activeTab === 'giftcode'" />

        <div v-else-if="activeTab === 'notification'" class="space-y-4">
          <div>
            <h3 class="t-section-title">
              推送提醒
            </h3>
            <p class="mt-1 text-[var(--text-meta)] text-[var(--text-3)]">
              先配置推送方式，保存后再设置推送内容；推送开关对当前实例内所有账号生效。
            </p>
          </div>
          <OfflineReminderCard
            v-model:config="localOffline"
            :channel-options="channelOptions"
            :current-channel-doc-url="currentChannelDocUrl"
            :saving="offlineSaving"
            :testing="offlineTesting"
            :configured="pushChannelConfigured"
            :collapsed="pushMethodCollapsed"
            @open-docs="openChannelDocs"
            @test="handleTestOffline"
            @save="handleSavePushChannel"
            @toggle="togglePushMethodCollapse"
          />

          <div
            v-if="!pushChannelConfigured"
            class="border border-gray-200 rounded-lg bg-white p-4 opacity-70 dark:border-gray-700 dark:bg-gray-800"
          >
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <div class="i-carbon-locked text-gray-400" />
                <div>
                  <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                    推送内容
                  </h4>
                  <p class="mt-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
                    请先完成推送方式设置并保存，保存后自动展开。
                  </p>
                </div>
              </div>
              <span class="i-carbon-chevron-down text-gray-300" />
            </div>
          </div>
          <PushSettingsCard
            v-else
            v-model:config="localOffline"
            :saving="offlineSaving"
            @save="handleSavePushContent"
          >
            <template #offline-extra>
              <WxKickoutReloginCard
                v-model:config="wxKickoutReloginConfig"
                :status="wxKickoutReloginStatus"
                :error="wxKickoutReloginError"
                :saving="wxKickoutReloginSaving"
                @save="saveWxKickoutRelogin"
              />
            </template>
          </PushSettingsCard>
        </div>

        <div v-else-if="activeTab === 'system'" class="space-y-5">
          <div class="sticky top-0 z-10 flex items-center justify-between border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 shadow-[var(--shadow-1)]">
            <div>
              <h3 class="t-section-title">
                系统配置
              </h3>
              <p class="mt-1 text-[var(--text-meta)] text-[var(--text-3)]">
                统一管理全局连接参数。
              </p>
            </div>
            <BaseButton size="sm" :loading="anySystemSaving" @click="saveSystemSettings">
              保存系统配置
            </BaseButton>
          </div>

          <AdminSystemPanel
            v-model:local-system-config="localSystemConfig"
            :show-heading="false"
            :show-save="false"
            :default-system-config="defaultSystemConfig"
            :platform-options="platformOptions"
            :os-options="osOptions"
            :system-config-saving="systemConfigSaving"
            @reset-system="handleResetSystemConfig"
          />

          <PasswordSettingsCard />
        </div>
      </div>
    </div>

    <ConfirmModal
      :show="modalVisible"
      :title="modalConfig.title"
      :message="modalConfig.message"
      :type="modalConfig.type"
      :is-alert="modalConfig.isAlert"
      confirm-text="知道了"
      @confirm="modalVisible = false"
      @close="modalVisible = false"
      @cancel="modalVisible = false"
    />
  </div>
</template>
