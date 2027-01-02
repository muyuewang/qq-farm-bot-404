<script setup lang="ts">
import type { AccountToggleAction, AccountTransitionState } from '@/stores/account'
import AccountModal from '@/components/AccountModal.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { getPlatformClass, getPlatformLabel } from '@/stores/account'

const props = defineProps<{
  accounts: any[]
  accountsLoading: boolean
  currentAccountId: string | number | null | undefined
  accountTransitionStates?: Record<string, AccountTransitionState>
  accountCooldownUntil?: Record<string, number>
  userIsAdmin: boolean
  stoppedAccountsCount: number
  isAddAccountDisabled: boolean
  addAccountDisabledReason: string
  isAccountOpsDisabled: boolean
  showModal: boolean
  editingAccount: any
  showDeleteConfirm: boolean
  deleteLoading: boolean
  accountToDelete: any
  showClearStoppedConfirm: boolean
  clearStoppedLoading: boolean
  exportConfigLoading: boolean
}>()

const emit = defineEmits<{
  add: []
  clearStopped: []
  exportConfigs: []
  select: [account: any]
  toggle: [account: any, targetAction: AccountToggleAction]
  settings: [account: any]
  edit: [account: any]
  delete: [account: any]
  saved: []
  closeModal: []
  closeDeleteConfirm: []
  confirmDelete: []
  closeClearStoppedConfirm: []
  confirmClearStopped: []
}>()

function accountAvatar(acc: any) {
  const direct = String(acc?.avatar || acc?.avatarUrl || acc?.avatar_url || '').trim()
  if (direct)
    return direct
  const qq = String(acc?.uin || acc?.qq || '').trim()
  if (/^\d+$/.test(qq))
    return `https://q1.qlogo.cn/g?b=qq&nk=${qq}&s=100`
  return ''
}

function getTransitionState(acc: any): AccountTransitionState | null {
  const id = String(acc?.id ?? '')
  return props.accountTransitionStates?.[id] || null
}

function isCoolingDown(acc: any): boolean {
  const id = String(acc?.id ?? '')
  return Boolean(props.accountCooldownUntil?.[id])
}

function getAccountStatusMeta(acc: any) {
  const transition = getTransitionState(acc)
  if (transition === 'starting') {
    return { label: '启动中', dotClass: 'bg-amber-500 animate-pulse' }
  }
  if (transition === 'stopping') {
    return { label: '停止中', dotClass: 'bg-amber-500 animate-pulse' }
  }
  if (acc?.running) {
    return { label: '运行中', dotClass: 'bg-green-500' }
  }
  return { label: '已停止', dotClass: 'bg-gray-300' }
}

function getBoundMainAccountName(acc: any): string {
  if (!acc?.altWaitStealEnabled || !acc?.altBindMainAccountId)
    return ''
  const mainId = String(acc.altBindMainAccountId).trim()
  if (!mainId)
    return ''
  const main = (props.accounts || []).find(item => String(item?.id ?? '').trim() === mainId)
  return main ? String(main.name || main.nick || main.id) : mainId
}

function getToggleButtonMeta(acc: any) {
  const transition = getTransitionState(acc)
  const coolingDown = isCoolingDown(acc)
  if (transition === 'starting') {
    return {
      label: '启动中',
      iconClass: 'i-svg-spinners-90-ring-with-bg shrink-0',
      buttonClass: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300',
      disabled: true,
      title: '正在启动账号，请稍候',
      targetAction: 'start' as AccountToggleAction,
    }
  }
  if (transition === 'stopping') {
    return {
      label: '停止中',
      iconClass: 'i-svg-spinners-90-ring-with-bg shrink-0',
      buttonClass: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300',
      disabled: true,
      title: '正在停止账号，请稍候',
      targetAction: 'stop' as AccountToggleAction,
    }
  }
  if (acc?.running) {
    return {
      label: '停止',
      iconClass: 'i-carbon-stop-filled shrink-0',
      buttonClass: 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100 focus:ring-red-500 active:border-red-300 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400 dark:hover:bg-red-900/30 dark:focus:ring-red-500 dark:active:border-red-700',
      disabled: coolingDown,
      title: coolingDown ? '操作冷却中，请稍候' : '',
      targetAction: 'stop' as AccountToggleAction,
    }
  }
  const disabledByExpiry = props.isAccountOpsDisabled
  return {
    label: '启动',
    iconClass: 'i-carbon-play-filled shrink-0',
    buttonClass: 'border-green-200 bg-green-50 text-green-600 hover:bg-green-100 focus:ring-green-500 active:border-green-300 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400 dark:hover:bg-green-900/30 dark:focus:ring-green-500 dark:active:border-green-700',
    disabled: coolingDown || disabledByExpiry,
    title: disabledByExpiry ? '账号已到期，无法启动账号' : (coolingDown ? '操作冷却中，请稍候' : ''),
    targetAction: 'start' as AccountToggleAction,
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <h3 class="t-section-title">
        账号管理
      </h3>
      <div class="flex flex-wrap gap-2">
        <BaseButton
          variant="secondary"
          size="sm"
          :loading="exportConfigLoading"
          :disabled="accounts.length === 0"
          @click="emit('exportConfigs')"
        >
          <div class="i-carbon-download mr-2" />
          导出配置
        </BaseButton>
        <BaseButton
          v-if="userIsAdmin"
          variant="secondary"
          size="sm"
          :disabled="stoppedAccountsCount === 0"
          @click="emit('clearStopped')"
        >
          <div class="i-carbon-trash-can mr-2" />
          <span class="hidden sm:inline">一键清理</span>
          <span class="sm:hidden">清理</span>
          ({{ stoppedAccountsCount }})
        </BaseButton>
        <BaseButton
          variant="primary"
          size="sm"
          :disabled="isAddAccountDisabled"
          :title="addAccountDisabledReason"
          @click="emit('add')"
        >
          <div class="i-carbon-add mr-2" />
          添加账号
        </BaseButton>
      </div>
    </div>

    <div v-if="accountsLoading && accounts.length === 0" class="py-8 text-center text-gray-500">
      <div i-svg-spinners-90-ring-with-bg class="mb-2 inline-block text-2xl" />
      <div>加载中...</div>
    </div>

    <div v-else-if="accounts.length === 0" class="rounded-lg bg-white py-12 text-center shadow dark:bg-gray-800">
      <div i-carbon-user-avatar class="mb-4 inline-block text-4xl text-gray-400" />
      <p class="mb-4 text-gray-500">
        暂无账号
      </p>
      <BaseButton
        variant="text"
        size="sm"
        :disabled="isAddAccountDisabled"
        :title="addAccountDisabledReason"
        @click="emit('add')"
      >
        立即添加
      </BaseButton>
    </div>

    <div v-else class="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))]">
      <div
        v-for="acc in accounts"
        :key="acc.id"
        class="cursor-pointer border rounded-lg bg-white p-3 shadow transition-all duration-200 dark:bg-gray-800 sm:p-4"
        :class="String(currentAccountId) === String(acc.id)
          ? 'ring-2'
          : 'border-transparent'"
        :style="String(currentAccountId) === String(acc.id)
          ? { borderColor: 'var(--theme-primary)', backgroundColor: 'rgba(var(--theme-primary-rgb, 59, 130, 246), 0.1)' }
          : {}"
        @click="emit('select', acc)"
      >
        <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div class="min-w-0 flex flex-1 items-center gap-3">
            <div class="h-10 w-10 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 sm:h-12 sm:w-12 dark:bg-gray-700">
              <img v-if="accountAvatar(acc)" :src="accountAvatar(acc)" class="h-full w-full object-cover">
              <div v-else class="i-carbon-user text-xl text-gray-400 sm:text-2xl" />
            </div>
            <div class="min-w-0 flex-1">
              <h4 class="truncate text-base font-bold sm:text-lg">
                {{ acc.name || acc.nick || acc.id }}
              </h4>
              <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span
                  v-if="acc.platform"
                  class="rounded px-1.5 py-0.5 text-[11px] font-medium leading-tight"
                  :class="getPlatformClass(acc.platform)"
                >
                  {{ getPlatformLabel(acc.platform) }}
                </span>
                <span
                  v-if="getBoundMainAccountName(acc)"
                  class="max-w-full truncate rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium leading-tight text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
                  :title="`成熟后等待大号「${getBoundMainAccountName(acc)}」偷取后再自动收获`"
                >
                  已绑：{{ getBoundMainAccountName(acc) }}
                </span>
              </div>
            </div>
          </div>
          <div class="flex items-center justify-end gap-2 sm:flex-col sm:items-end">
            <span class="flex items-center gap-1 whitespace-nowrap text-xs text-gray-500 sm:hidden">
              <div class="h-2 w-2 rounded-full" :class="getAccountStatusMeta(acc).dotClass" />
              {{ getAccountStatusMeta(acc).label }}
            </span>
            <BaseButton
              variant="secondary"
              size="sm"
              class="min-w-[5.75rem] shrink-0 whitespace-nowrap border rounded-full shadow-sm transition-all duration-300 ease-in-out sm:w-24 active:scale-95"
              :class="getToggleButtonMeta(acc).buttonClass"
              :disabled="getToggleButtonMeta(acc).disabled"
              :title="getToggleButtonMeta(acc).title"
              :aria-busy="Boolean(getTransitionState(acc)) || undefined"
              @click.stop="emit('toggle', acc, getToggleButtonMeta(acc).targetAction)"
            >
              <div :class="getToggleButtonMeta(acc).iconClass" />
              <span>{{ getToggleButtonMeta(acc).label }}</span>
            </BaseButton>
          </div>
        </div>

        <div class="mt-3 flex items-center justify-between border-t border-gray-100 pt-3 sm:mt-4 dark:border-gray-700 sm:pt-4">
          <div class="hidden items-center gap-2 text-sm text-gray-500 sm:flex">
            <span class="flex items-center gap-1 whitespace-nowrap">
              <div class="h-2 w-2 rounded-full" :class="getAccountStatusMeta(acc).dotClass" />
              {{ getAccountStatusMeta(acc).label }}
            </span>
          </div>

          <div class="flex flex-1 justify-end gap-1 sm:flex-initial sm:gap-2">
            <BaseButton
              variant="ghost"
              class="group relative min-h-[36px] min-w-[36px] !p-2"
              aria-label="设置"
              title="设置"
              @click.stop="emit('settings', acc)"
            >
              <div i-carbon-settings />
              <span class="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-xs text-white opacity-0 shadow-lg transition-opacity duration-150 -translate-x-1/2 dark:bg-gray-100 dark:text-gray-900 group-focus-visible:opacity-100 group-hover:opacity-100">
                设置
              </span>
            </BaseButton>
            <BaseButton
              variant="ghost"
              class="group relative min-h-[36px] min-w-[36px] !p-2"
              aria-label="编辑"
              title="编辑"
              @click.stop="emit('edit', acc)"
            >
              <div i-carbon-edit />
              <span class="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-xs text-white opacity-0 shadow-lg transition-opacity duration-150 -translate-x-1/2 dark:bg-gray-100 dark:text-gray-900 group-focus-visible:opacity-100 group-hover:opacity-100">
                编辑
              </span>
            </BaseButton>
            <BaseButton
              variant="ghost"
              class="group relative min-h-[36px] min-w-[36px] text-red-500 !p-2 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300"
              aria-label="删除"
              :title="getTransitionState(acc) ? '账号状态切换中，请稍候' : '删除'"
              :disabled="Boolean(getTransitionState(acc))"
              @click.stop="emit('delete', acc)"
            >
              <div i-carbon-trash-can />
              <span class="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-xs text-white opacity-0 shadow-lg transition-opacity duration-150 -translate-x-1/2 dark:bg-gray-100 dark:text-gray-900 group-focus-visible:opacity-100 group-hover:opacity-100">
                删除
              </span>
            </BaseButton>
          </div>
        </div>
      </div>
    </div>

    <AccountModal
      :show="showModal"
      :edit-data="editingAccount"
      @close="emit('closeModal')"
      @saved="emit('saved')"
    />

    <ConfirmModal
      :show="showDeleteConfirm"
      :loading="deleteLoading"
      title="删除账号"
      :message="accountToDelete ? `确定要删除账号 ${accountToDelete.name || accountToDelete.id} 吗？登录凭据将被移除（不可恢复），该账号的自动化配置将自动归档保留 30 天，重新扫码同账号时自动恢复。` : ''"
      confirm-text="删除"
      type="danger"
      @close="!deleteLoading && emit('closeDeleteConfirm')"
      @cancel="!deleteLoading && emit('closeDeleteConfirm')"
      @confirm="emit('confirmDelete')"
    />

    <ConfirmModal
      :show="showClearStoppedConfirm"
      :loading="clearStoppedLoading"
      title="一键清理已停止账号"
      :message="`确定要清理 ${stoppedAccountsCount} 个已停止的账号吗？这些账号的登录凭据将被移除（不可恢复）；各账号的自动化配置将自动归档保留 30 天，重新扫码同账号时自动恢复。如需本地备份，可先点击「导出配置」。`"
      confirm-text="确认清理"
      type="danger"
      @close="!clearStoppedLoading && emit('closeClearStoppedConfirm')"
      @cancel="!clearStoppedLoading && emit('closeClearStoppedConfirm')"
      @confirm="emit('confirmClearStopped')"
    />
  </div>
</template>
