import type { AccountToggleAction } from '@/stores/account'
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useUserStore } from '@/stores/user'

type AlertType = 'primary' | 'danger'

export function useAccountSettings(showAlert: (message: string, type?: AlertType) => void) {
  const router = useRouter()
  const accountStore = useAccountStore()
  const userStore = useUserStore()
  const {
    accounts,
    loading: accountsLoading,
    currentAccountId,
    transitionStates: accountTransitionStates,
    cooldownUntil: accountCooldownUntil,
  } = storeToRefs(accountStore)

  const showModal = ref(false)
  const showDeleteConfirm = ref(false)
  const deleteLoading = ref(false)
  const editingAccount = ref<any>(null)
  const accountToDelete = ref<any>(null)
  const showClearStoppedConfirm = ref(false)
  const clearStoppedLoading = ref(false)
  const exportConfigLoading = ref(false)

  const userIsAdmin = computed(() => userStore.isAdmin)
  const isAccountOpsDisabled = computed(() => !userStore.isAdmin && userStore.isExpired)
  const quotaLimit = computed(() => {
    const limit = userStore.accountLimit
    if (limit === undefined || limit === null)
      return 3
    return limit
  })
  const isOverQuota = computed(() => {
    if (userStore.isAdmin)
      return false
    const limit = quotaLimit.value
    if (limit === -1)
      return false
    return accounts.value.length >= limit
  })
  const isAddAccountDisabled = computed(() => isAccountOpsDisabled.value || isOverQuota.value)
  const addAccountDisabledReason = computed(() => {
    if (isAccountOpsDisabled.value)
      return '账号已到期，无法添加账号'
    if (isOverQuota.value)
      return '已超过配额，无法添加账号'
    return ''
  })

  // 排除正在启动中的账号，避免「一键清理已停止账号」误删启动过渡态账号。
  const stoppedAccounts = computed(() =>
    (accounts.value || []).filter((acc: any) => {
      if (acc.running)
        return false
      return accountStore.getAccountTransitionState(acc.id) !== 'starting'
    }),
  )
  const stoppedAccountsCount = computed(() => stoppedAccounts.value.length)
  const currentAccountName = computed(() => {
    const acc = (accounts.value || []).find((item: any) => item.id === currentAccountId.value)
    return acc ? (acc.name || acc.nick || acc.id) : null
  })

  useIntervalFn(() => {
    accountStore.fetchAccounts()
  }, 3000)

  async function fetchAccounts() {
    await accountStore.fetchAccounts()
  }

  function selectFirstAccountIfNeeded() {
    if (!currentAccountId.value && accounts.value.length > 0 && accounts.value[0]) {
      accountStore.selectAccount(String(accounts.value[0].id))
    }
  }

  function openSettings(account: any) {
    accountStore.selectAccount(account.id)
    router.push('/settings')
  }

  function openAddModal() {
    editingAccount.value = null
    showModal.value = true
  }

  function openEditModal(account: any) {
    editingAccount.value = { ...account }
    showModal.value = true
  }

  function handleDelete(account: any) {
    if (!account?.id || accountStore.isAccountTransitioning(account.id))
      return
    accountToDelete.value = account
    showDeleteConfirm.value = true
  }

  async function confirmDelete() {
    if (accountToDelete.value) {
      try {
        deleteLoading.value = true
        await accountStore.deleteAccount(accountToDelete.value.id)
        accountToDelete.value = null
        showDeleteConfirm.value = false
      }
      finally {
        deleteLoading.value = false
      }
    }
  }

  async function toggleAccount(account: any, expectedAction?: AccountToggleAction) {
    if (!account || !account.id)
      return
    const accountId = String(account.id)
    if (accountStore.isAccountTransitioning(accountId) || accountStore.isAccountInCooldown(accountId))
      return

    const targetAction: AccountToggleAction = expectedAction || (account.running ? 'stop' : 'start')
    if (targetAction === 'start' && isAccountOpsDisabled.value)
      return

    try {
      await accountStore.toggleAccount(accountId, targetAction)
    }
    catch (error: any) {
      const fallback = targetAction === 'start' ? '启动账号失败，请稍后重试' : '停止账号失败，请稍后重试'
      const message = error?.response?.data?.error || error?.message || fallback
      showAlert(message, 'danger')
    }
  }

  // 上游不再有按账号批量刷新微信 Code 的端点，入口置灰，避免发出必然 404 的请求。
  function handleSaved() {
    accountStore.fetchAccounts()
  }

  function selectAccount(account: any) {
    if (!account || !account.id)
      return
    accountStore.selectAccount(String(account.id))
  }

  function openClearStoppedConfirm() {
    if (stoppedAccountsCount.value === 0) {
      showAlert('没有已停止的账号需要清理', 'primary')
      return
    }
    showClearStoppedConfirm.value = true
  }

  async function confirmClearStopped() {
    clearStoppedLoading.value = true
    try {
      const stoppedIds = stoppedAccounts.value.map((acc: any) => acc.id)
      let deletedCount = 0
      for (const id of stoppedIds) {
        try {
          await accountStore.deleteAccount(id)
          deletedCount++
        }
        catch (e) {
          console.error(`删除账号 ${id} 失败:`, e)
        }
      }
      showClearStoppedConfirm.value = false
      showAlert(`成功清理 ${deletedCount} 个已停止的账号`, 'primary')
      await accountStore.fetchAccounts()
    }
    finally {
      clearStoppedLoading.value = false
    }
  }

  function formatExportTimestamp(date = new Date()) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  }

  async function exportAccountConfigs() {
    if (exportConfigLoading.value || accounts.value.length === 0)
      return
    exportConfigLoading.value = true
    try {
      const { data } = await api.get('/api/accounts/config-export')
      if (!data?.ok || !data?.data)
        throw new Error(data?.error || '导出配置失败')
      const payload = data.data
      const jsonText = JSON.stringify(payload, null, 2)
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `qq-farm-account-configs-${formatExportTimestamp()}.json`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      const exportedCount = Array.isArray(payload.accounts) ? payload.accounts.length : 0
      showAlert(`已导出 ${exportedCount} 个账号的自动化配置备份`, 'primary')
    }
    catch (error: any) {
      showAlert(error?.response?.data?.error || error?.message || '导出配置失败，请稍后重试', 'danger')
    }
    finally {
      exportConfigLoading.value = false
    }
  }

  return {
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
    exportConfigLoading,
    stoppedAccountsCount,
    isAddAccountDisabled,
    addAccountDisabledReason,
    isAccountOpsDisabled,
    fetchAccounts,
    selectFirstAccountIfNeeded,
    openSettings,
    openAddModal,
    openEditModal,
    handleDelete,
    confirmDelete,
    toggleAccount,
    handleSaved,
    selectAccount,
    openClearStoppedConfirm,
    confirmClearStopped,
    exportAccountConfigs,
  }
}
