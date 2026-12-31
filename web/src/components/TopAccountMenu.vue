<script setup lang="ts">
import type { Account } from '@/stores/account'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef } from 'vue'
import api from '@/api'
import AccountCareerModal from '@/components/AccountCareerModal.vue'
import AccountModal from '@/components/AccountModal.vue'
import RemarkModal from '@/components/RemarkModal.vue'
import { getPlatformClass, getPlatformLabel, useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'
import { getViewportMetrics, toLayoutRect, watchViewport } from '@/utils/visual-viewport'

const accountStore = useAccountStore()
const statusStore = useStatusStore()
const { accounts, currentAccount } = storeToRefs(accountStore)
const { currentStatusReady, status } = storeToRefs(statusStore)

const showAccountDropdown = ref(false)
const showAccountModal = ref(false)
const showRemarkModal = ref(false)
const showCareerModal = ref(false)
const careerLoading = ref(false)
const careerError = ref('')
const careerProfile = ref<Record<string, any>>({})
const accountToEdit = ref<any>(null)
const failedAvatars = ref(new Set<string>())

const dropdownId = useId()
const menuSurface = ref<HTMLElement | null>(null)
const triggerRef = useTemplateRef<HTMLElement>('trigger')
const dropdownPos = ref({ top: 0, left: 0, width: 320, maxHeight: 420 })

function onScroll() {
  if (showAccountDropdown.value) {
    updateDropdownPos()
  }
}

function onResize() {
  if (showAccountDropdown.value) {
    updateDropdownPos()
  }
}

let stopViewportWatch: (() => void) | null = null

onMounted(() => {
  stopViewportWatch = watchViewport(onResize)
  window.addEventListener('scroll', onScroll, true)
})

onBeforeUnmount(() => {
  stopViewportWatch?.()
  window.removeEventListener('scroll', onScroll, true)
})

const platform = computed(() => getPlatformLabel(currentAccount.value?.platform))

function cleanText(value: unknown) {
  return String(value || '').trim()
}

function liveAccountName() {
  if (!currentStatusReady.value)
    return ''
  const name = cleanText(status.value?.status?.name)
  return name && name !== '未登录' ? name : ''
}

function liveAccountAvatar() {
  if (!currentStatusReady.value)
    return ''
  return cleanText(
    status.value?.status?.avatar
    || status.value?.status?.avatarUrl
    || status.value?.status?.avatar_url,
  )
}

function accountDisplayName(acc?: Account | null) {
  if (!acc)
    return '选择账号'

  const liveName = currentAccount.value?.id === acc.id ? liveAccountName() : ''
  const nick = cleanText(liveName || acc.nick)
  const remark = cleanText(acc.name)
  if (nick && remark && nick !== remark)
    return `${nick} (${remark})`
  if (nick)
    return nick
  if (remark)
    return remark
  return cleanText(acc.uin || acc.qq || acc.id) || '选择账号'
}

function accountSubtitle(acc?: Account | null) {
  if (!acc)
    return ''
  return cleanText(acc.uin || acc.qq || acc.id)
}

function avatarSource(acc?: Account | null) {
  if (!acc)
    return ''
  const explicit = currentAccount.value?.id === acc.id
    ? cleanText(liveAccountAvatar() || acc.avatar)
    : cleanText(acc.avatar)
  if (explicit)
    return explicit
  const qq = cleanText(acc.uin || acc.qq)
  if (qq && /^\d+$/.test(qq))
    return `https://q1.qlogo.cn/g?b=qq&nk=${qq}&s=100`
  return ''
}

function avatarKey(acc?: Account | null) {
  return cleanText(acc?.id || acc?.uin || acc?.qq || acc?.wxid || '')
}

function shouldShowAvatar(acc?: Account | null) {
  const key = avatarKey(acc)
  return !!avatarSource(acc) && !!key && !failedAvatars.value.has(key)
}

function markAvatarFailed(acc?: Account | null) {
  const key = avatarKey(acc)
  if (!key)
    return
  const next = new Set(failedAvatars.value)
  next.add(key)
  failedAvatars.value = next
}

function avatarInitial(acc?: Account | null) {
  return accountDisplayName(acc).replace(/[()（）\s]/g, '').slice(0, 1) || '账'
}

async function loadCareer() {
  const accountId = cleanText(currentAccount.value?.id)
  if (!accountId)
    return
  careerLoading.value = true
  careerError.value = ''
  try {
    // 上游后端不再提供 /api/career，生涯汇总随 /api/lands 的 career 字段下发
    const { data } = await api.get('/api/lands', {
      headers: { 'x-account-id': accountId },
    })
    if (!data?.ok)
      throw new Error(data?.error || '生涯记录读取失败')
    const career = data?.data?.career
    if (!career || !Number(career.gid))
      throw new Error('当前账号暂无生涯记录')
    careerProfile.value = {
      gid: career.gid,
      name: career.name,
      level: career.level,
      totalHarvestCount: career.harvest,
      totalStealCount: career.steal,
    }
  }
  catch (error: any) {
    careerError.value = error?.response?.data?.error || error?.message || '生涯记录读取失败'
  }
  finally {
    careerLoading.value = false
  }
}

function openCareer() {
  if (!currentAccount.value)
    return
  closeDropdown()
  showCareerModal.value = true
  loadCareer()
}

const displayName = computed(() => accountDisplayName(currentAccount.value))
const currentAvatarSrc = computed(() => avatarSource(currentAccount.value))
const currentSubtitle = computed(() => accountSubtitle(currentAccount.value))

async function openDropdown() {
  updateDropdownPos()
  showAccountDropdown.value = true
  await nextTick()
  updateDropdownPos()
  menuSurface.value?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
}

function closeDropdown() {
  showAccountDropdown.value = false
  triggerRef.value?.focus({ preventScroll: true })
}

function toggleDropdown() {
  if (showAccountDropdown.value) {
    closeDropdown()
    return
  }
  openDropdown()
}

function updateDropdownPos() {
  const el = triggerRef.value
  if (!el)
    return

  const rect = toLayoutRect(el.getBoundingClientRect())
  const m = getViewportMetrics()
  const viewportGap = 8
  const width = Math.min(320, m.width - viewportGap * 2)
  const left = Math.min(
    Math.max(m.left + viewportGap, rect.right - width),
    m.right - width - viewportGap,
  )

  const top = Math.min(rect.bottom + viewportGap, Math.max(m.top + viewportGap, m.bottom - 160))
  dropdownPos.value = {
    top,
    maxHeight: Math.max(0, m.bottom - top - viewportGap),
    left,
    width,
  }
}

function onMenuFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  // iOS Safari 点击按钮不会让按钮获焦，blur 时 relatedTarget 为 null；
  // 此时若直接关闭，菜单会在 click 派发前被移除，表现为「下拉收起但无动作」。
  // 菜单外的点击由遮罩层关闭，这里只在焦点确实移到菜单外时关闭。
  if (!next)
    return
  if (!menuSurface.value?.contains(next) && !triggerRef.value?.contains(next))
    showAccountDropdown.value = false
}

function selectAccount(acc: any) {
  accountStore.setCurrentAccount(acc)
  closeDropdown()
}

function openAddAccount() {
  accountToEdit.value = null
  showAccountModal.value = true
  closeDropdown()
}

function openRemarkModal(acc: any) {
  accountToEdit.value = acc
  showRemarkModal.value = true
  closeDropdown()
}

async function handleAccountSaved() {
  await accountStore.fetchAccounts()
  showAccountModal.value = false
  showRemarkModal.value = false
  accountToEdit.value = null
}
</script>

<template>
  <div class="relative">
    <button
      ref="trigger"
      type="button"
      :aria-expanded="showAccountDropdown"
      :aria-controls="dropdownId"
      aria-label="选择和管理账号"
      class="h-10 max-w-[min(46vw,260px)] flex items-center gap-2 rounded-lg border border-transparent px-1.5 text-left transition sm:px-2 hover:border-[var(--surface-border)] hover:bg-[var(--surface-2)]"
      @keydown.escape="closeDropdown"
      @click="toggleDropdown"
    >
      <div class="h-8 w-8 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--surface-2)] ring-1 ring-[var(--surface-border)] transition hover:ring-[var(--theme-primary)]">
        <img
          v-if="shouldShowAvatar(currentAccount)"
          :src="currentAvatarSrc"
          :alt="displayName"
          class="h-full w-full object-cover"
          @error="markAvatarFailed(currentAccount)"
        >
        <span v-else class="text-xs text-[var(--text-2)] font-semibold">
          {{ avatarInitial(currentAccount) }}
        </span>
      </div>
      <div class="min-w-0 flex flex-col">
        <span class="truncate text-sm text-[var(--text-1)] font-semibold">
          {{ displayName }}
        </span>
        <span class="mt-px flex items-center gap-1.5 text-xs text-[var(--text-3)]">
          <span
            v-if="platform"
            class="rounded px-1 py-px text-[0.625rem] font-medium leading-tight"
            :class="getPlatformClass(currentAccount?.platform)"
          >
            {{ platform }}
          </span>
          <span v-if="currentSubtitle" class="truncate">{{ currentSubtitle }}</span>
        </span>
      </div>
      <div
        class="i-carbon-chevron-down shrink-0 text-[var(--text-3)] transition-transform duration-200"
        :class="{ 'rotate-180': showAccountDropdown }"
      />
    </button>

    <Teleport to="body">
      <div
        v-if="showAccountDropdown"
        class="fixed z-[9998] bg-transparent"
        style="top: var(--vv-top, 0px); left: var(--vv-left, 0px); width: var(--vv-width, 100vw); height: var(--vv-height, 100vh)"
        @click="closeDropdown"
      />

      <div
        v-if="showAccountDropdown"
        :id="dropdownId"
        ref="menuSurface"
        role="region"
        aria-label="账号列表与管理"
        class="account-menu-surface fixed z-[9999] overflow-y-auto border border-[var(--surface-border-strong)] rounded-xl bg-[var(--surface-1)] py-1 shadow-[var(--shadow-3)]"
        :style="{ top: `${dropdownPos.top}px`, left: `${dropdownPos.left}px`, width: `${dropdownPos.width}px`, maxHeight: `${dropdownPos.maxHeight}px` }"
        @keydown.escape.stop.prevent="closeDropdown"
        @focusout="onMenuFocusout"
      >
        <div class="custom-scrollbar max-h-72 overflow-y-auto">
          <template v-if="accounts.length > 0">
            <div
              v-for="acc in accounts"
              :key="acc.id || acc.uin"
              class="w-full flex items-center gap-3 px-4 py-2 transition-colors hover:bg-[var(--surface-2)]"
              :style="{ backgroundColor: currentAccount?.id === acc.id ? 'color-mix(in srgb, var(--theme-primary) 10%, transparent)' : undefined }"
            >
              <button type="button" class="min-w-0 flex flex-1 items-center gap-3 text-left" :aria-label="`选择账号 ${accountDisplayName(acc)}`" :aria-pressed="currentAccount?.id === acc.id" @click="selectAccount(acc)">
                <div class="h-7 w-7 flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--surface-3)] ring-1 ring-[var(--surface-border)]">
                  <img
                    v-if="shouldShowAvatar(acc)"
                    :src="avatarSource(acc)"
                    :alt="accountDisplayName(acc)"
                    class="h-full w-full object-cover"
                    @error="markAvatarFailed(acc)"
                  >
                  <span v-else class="text-xs text-[var(--text-2)] font-semibold">
                    {{ avatarInitial(acc) }}
                  </span>
                </div>
                <div class="min-w-0 flex flex-1 flex-col items-start">
                  <span class="w-full truncate text-left text-sm text-[var(--text-1)] font-medium">
                    {{ accountDisplayName(acc) }}
                  </span>
                  <div class="flex items-center gap-1.5">
                    <span
                      v-if="getPlatformLabel(acc.platform)"
                      class="rounded px-1 py-0.2 text-xs font-medium leading-tight"
                      :class="getPlatformClass(acc.platform)"
                    >
                      {{ getPlatformLabel(acc.platform) }}
                    </span>
                    <span v-if="accountSubtitle(acc)" class="tabular text-xs text-[var(--text-3)]">{{ accountSubtitle(acc) }}</span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                :aria-label="`修改 ${accountDisplayName(acc)} 的备注`"
                class="rounded-full p-1 text-[var(--text-3)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--theme-primary)]"
                title="修改备注"
                @click.stop="openRemarkModal(acc)"
              >
                <div class="i-carbon-edit" />
              </button>
              <div v-if="currentAccount?.id === acc.id" class="i-carbon-checkmark shrink-0" :style="{ color: 'var(--theme-primary)' }" />
            </div>
          </template>
          <div v-else class="px-4 py-3 text-center text-sm text-[var(--text-3)]">
            暂无账号
          </div>
        </div>
        <button v-if="currentAccount" type="button" class="min-h-11 w-full flex items-center gap-2 px-4 py-2 text-sm text-[var(--text-1)] transition-colors hover:bg-[var(--surface-2)]" @click="openCareer">
          <span class="i-carbon-user-profile text-[var(--text-2)]" aria-hidden="true" />
          查看角色生涯
        </button>
        <div class="mt-1 border-t border-[var(--surface-border)] pt-1">
          <button
            class="w-full flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--surface-2)]"
            :style="{ color: 'var(--theme-primary)' }"
            @click="openAddAccount"
          >
            <div class="i-carbon-add" />
            <span>添加账号</span>
          </button>
          <router-link
            to="/settings"
            class="w-full flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--surface-2)]"
            :style="{ color: 'var(--theme-primary)' }"
            @click="closeDropdown"
          >
            <div class="i-carbon-add-alt" />
            <span>管理账号</span>
          </router-link>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <AccountModal
        :show="showAccountModal"
        :edit-data="accountToEdit"
        @close="showAccountModal = false; accountToEdit = null"
        @saved="handleAccountSaved"
      />

      <RemarkModal
        :show="showRemarkModal"
        :account="accountToEdit"
        @close="showRemarkModal = false"
        @saved="handleAccountSaved"
      />

      <AccountCareerModal
        :show="showCareerModal"
        :account="currentAccount"
        :profile="careerProfile"
        :loading="careerLoading"
        :error="careerError"
        @close="showCareerModal = false"
        @refresh="loadCareer"
      />
    </Teleport>
  </div>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.3);
  border-radius: 2px;
}
.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: rgba(156, 163, 175, 0.5);
}
</style>
