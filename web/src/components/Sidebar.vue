<script setup lang="ts">
import type { ThemeMode, ThemePresetKey } from '@/styles/theme-presets'
import { onClickOutside, useIntervalFn, useNow } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useRoute, useRouter } from 'vue-router'
import api from '@/api'
import SidebarSceneSwitch from '@/components/SidebarSceneSwitch.vue'
import UpdateModal from '@/components/UpdateModal.vue'
import { getSceneMenuItems, MENU_GROUPS } from '@/router/menu'
import { useAccountStore } from '@/stores/account'
import { useAppStore } from '@/stores/app'
import { SCENE_BRAND, useSceneStore } from '@/stores/scene'
import { useShopStore } from '@/stores/shop'
import { useStatusStore } from '@/stores/status'
import { useUpdateStore } from '@/stores/update'
import { useUserStore } from '@/stores/user'
import { THEME_MODE_OPTIONS } from '@/styles/theme-presets'

const accountStore = useAccountStore()
const statusStore = useStatusStore()
const appStore = useAppStore()
const userStore = useUserStore()
const shopStore = useShopStore()
const updateStore = useUpdateStore()
const sceneStore = useSceneStore()
const route = useRoute()
const router = useRouter()
const { currentAccount, currentAccountId } = storeToRefs(accountStore)
const { status, realtimeConnected } = storeToRefs(statusStore)
const { mysteryOffer, mysteryOfferAccountId } = storeToRefs(shopStore)
const { sidebarOpen } = storeToRefs(appStore)
const { scene } = storeToRefs(sceneStore)

const wsErrorNotifiedAt = ref<Record<string, number>>({})

const systemConnected = ref(true)
const serverUptimeBase = ref(0)
const lastPingTime = ref(Date.now())
// 运行时长只显示到秒，1s 刷新即可；默认的逐帧刷新会让整个侧栏每帧重渲染。
const now = useNow({ interval: 1000 })

async function checkConnection() {
  try {
    const res = await api.get('/api/ping')
    systemConnected.value = true
    if (res.data.ok && res.data.data) {
      if (res.data.data.uptime) {
        serverUptimeBase.value = res.data.data.uptime
        lastPingTime.value = Date.now()
      }
    }
    const accountRef = currentAccount.value?.id || currentAccount.value?.uin
    if (accountRef) {
      statusStore.connectRealtime(String(accountRef))
    }
  }
  catch {
    systemConnected.value = false
  }
}

async function refreshStatusFallback() {
  if (realtimeConnected.value)
    return

  const accountRef = currentAccount.value?.id || currentAccount.value?.uin
  if (accountRef) {
    await statusStore.fetchStatus(String(accountRef))
  }
}

const showThemePanel = ref(false)
const themePanelRef = ref<HTMLElement | null>(null)
const themeToggleRef = ref<HTMLElement | null>(null)

function handleThemeKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && showThemePanel.value) {
    showThemePanel.value = false
  }
}

onMounted(() => {
  accountStore.fetchAccounts()
  checkConnection()
  // 上游新版本只在装了宿主机更新器时才有值，未安装时这里读到的就是 null，界面不显示徽标。
  updateStore.fetchStatus()
  // 获取当前用户信息
  userStore.fetchUserInfo()
  window.addEventListener('keydown', handleThemeKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleThemeKeydown)
  statusStore.disconnectRealtime()
})

useIntervalFn(checkConnection, 30000)
useIntervalFn(() => {
  refreshStatusFallback()
  accountStore.fetchAccounts()
}, 10000)

watch(() => currentAccount.value?.id || currentAccount.value?.uin || '', () => {
  const accountRef = currentAccount.value?.id || currentAccount.value?.uin
  statusStore.connectRealtime(String(accountRef || ''))
  refreshStatusFallback()
}, { immediate: true })

watch(() => status.value?.wsError, (wsError: any) => {
  if (!wsError || Number(wsError.code) !== 400 || !currentAccount.value)
    return

  const errAt = Number(wsError.at) || 0
  const accId = String(currentAccount.value.id || currentAccount.value.uin || '')
  const lastNotified = wsErrorNotifiedAt.value[accId] || 0
  if (errAt <= lastNotified)
    return

  wsErrorNotifiedAt.value[accId] = errAt
  router.push('/settings')
}, { deep: true })

const uptime = computed(() => {
  const diff = Math.floor(serverUptimeBase.value + (now.value.getTime() - lastPingTime.value) / 1000)
  const h = Math.floor(diff / 3600)
  const m = Math.floor((diff % 3600) / 60)
  const s = diff % 60
  return `${h}h ${m}m ${s}s`
})

const connectionStatus = computed(() => {
  if (!systemConnected.value) {
    return {
      text: '系统离线',
      tone: 'danger',
      pulse: false,
    }
  }

  if (!currentAccount.value?.id) {
    return {
      text: '请添加账号',
      tone: 'idle',
      pulse: false,
    }
  }

  const isConnected = status.value?.connection?.connected
  if (isConnected) {
    return {
      text: '运行中',
      tone: 'success',
      pulse: true,
    }
  }

  return {
    text: '未连接',
    tone: 'idle',
    pulse: false,
  }
})

// 根据用户角色和当前浏览场景过滤导航菜单
const navItems = computed(() => {
  const isAdmin = userStore.isAdmin
  return getSceneMenuItems(scene.value)
    .filter(item => item.showInNav !== false && (!item.adminOnly || isAdmin))
    .map(item => ({
      path: `/${item.path}`,
      label: item.label,
      icon: item.icon,
      group: item.group,
    }))
})

/** 分组只是导航的信息层级，权限和场景过滤仍在 navItems 里完成，不在模板里再判一次。 */
const navGroups = computed(() => {
  const main = navItems.value.filter(item => !item.group)
  const groups = MENU_GROUPS.map(group => ({
    key: group.key as string,
    label: group.sceneLabels?.[scene.value] ?? group.label,
    items: navItems.value.filter(item => item.group === group.key),
  })).filter(group => group.items.length)
  return [{ key: 'main', label: '', items: main }, ...groups].filter(group => group.items.length)
})

// 牧场、餐厅场景没有可配置的品牌名，整站按场景换皮时固定用对应标题。
const brand = computed(() => {
  if (scene.value === 'ranch')
    return SCENE_BRAND.ranch
  if (scene.value === 'restaurant')
    return SCENE_BRAND.restaurant
  return { title: appStore.loginPageConfig.title || SCENE_BRAND.farm.title, subtitle: SCENE_BRAND.farm.subtitle }
})

const hasActiveMysteryOffer = computed(() => {
  const offer = mysteryOffer.value
  if (!currentAccountId.value || mysteryOfferAccountId.value !== String(currentAccountId.value))
    return false
  if (!offer?.active)
    return false
  const endTime = Number(offer.endTime || 0)
  const endMs = endTime > 10_000_000_000 ? endTime : endTime * 1000
  return !endMs || endMs > Date.now()
})

const version = __APP_VERSION__

function isActive(path: string) {
  return route.path === path
}

watch(
  () => route.path,
  () => {
    // Close sidebar on route change (mobile only)
    if (window.innerWidth < 1024)
      appStore.closeSidebar()
  },
)

const logoutLoading = ref(false)

onClickOutside(
  themePanelRef,
  () => {
    if (showThemePanel.value)
      showThemePanel.value = false
  },
  { ignore: [themeToggleRef] },
)

function selectThemeMode(mode: ThemeMode) {
  appStore.setThemeMode(mode)
}

function selectThemePreset(preset: ThemePresetKey) {
  appStore.setThemePreset(preset)
}

/** 退出登录：先让后端吊销 token，再清本地凭证并回到登录页。 */
async function handleLogout() {
  if (logoutLoading.value)
    return
  logoutLoading.value = true
  try {
    await userStore.logout()
    await router.push('/login')
  }
  finally {
    logoutLoading.value = false
  }
}
</script>

<template>
  <aside
    id="app-sidebar"
    class="app-sidebar"
    :class="sidebarOpen ? 'is-open' : ''"
  >
    <!-- Brand -->
    <div class="sidebar-brand">
      <div class="sidebar-mark">
        <img src="/icon.png" :alt="`${brand.title}图标`" class="h-full w-full object-cover">
      </div>
      <div class="min-w-0 flex-1">
        <div class="sidebar-brand-title truncate">
          {{ brand.title }}
        </div>
        <div class="sidebar-brand-sub truncate">
          {{ brand.subtitle }}
        </div>
      </div>
      <button
        aria-label="关闭导航"
        class="sidebar-icon-button lg:hidden"
        @click="appStore.closeSidebar"
      >
        <div class="i-carbon-close text-lg" />
      </button>
    </div>

    <!-- 场景切换：农场 / 牧场。放在「概览」之上，切换后整站菜单与标题一起换 -->
    <SidebarSceneSwitch />

    <!-- Navigation -->
    <nav class="sidebar-nav custom-scrollbar" aria-label="主导航">
      <div v-for="group in navGroups" :key="group.key" class="sidebar-group">
        <div v-if="group.label" class="sidebar-group-label">
          {{ group.label }}
        </div>
        <router-link
          v-for="item in group.items"
          :key="item.path"
          :to="item.path"
          class="sidebar-link"
          :class="{ 'is-active': isActive(item.path) }"
          :aria-current="isActive(item.path) ? 'page' : undefined"
        >
          <span class="sidebar-link-icon" :class="item.icon" />
          <span class="sidebar-link-label">{{ item.label }}</span>
          <span
            v-if="item.path === '/shop' && hasActiveMysteryOffer"
            class="sidebar-link-dot"
            title="神秘商人已出现"
          />
        </router-link>
      </div>
    </nav>

    <!-- Footer -->
    <div class="sidebar-footer">
      <div class="sidebar-status">
        <span class="sidebar-status-dot" :class="[`is-${connectionStatus.tone}`, { 'is-pulsing': connectionStatus.pulse }]" />
        <span class="sidebar-status-text">{{ connectionStatus.text }}</span>
        <span class="sidebar-status-uptime">{{ uptime }}</span>
      </div>

      <div class="sidebar-actions">
        <span class="sidebar-version">
          v{{ version }}
          <button
            v-if="updateStore.status?.hasUpdate || updateStore.status?.state === 'running'"
            type="button"
            class="sidebar-update-badge"
            :class="updateStore.status?.state === 'running' ? 'animate-pulse' : ''"
            :title="updateStore.status?.state === 'running' ? '正在更新' : `新版本 ${updateStore.status?.latestShort || ''}`"
            @click="updateStore.modalOpen = true"
          >
            {{ updateStore.status?.state === 'running' ? '更新中' : '新版本' }}
          </button>
        </span>

        <div class="sidebar-icon-group">
          <button
            ref="themeToggleRef"
            class="sidebar-icon-button"
            :class="{ 'is-active': showThemePanel }"
            title="主题设置"
            aria-label="主题设置"
            @click="showThemePanel = !showThemePanel"
          >
            <span class="i-carbon-color-palette" />
          </button>
          <a
            href="https://github.com/muyuewang/qq-farm-bot-404"
            target="_blank"
            rel="noopener noreferrer"
            class="sidebar-icon-button"
            title="打开 GitHub 项目主页"
            aria-label="打开 GitHub 项目主页"
          >
            <span class="i-carbon-logo-github" />
          </a>
          <button
            class="sidebar-icon-button"
            :disabled="logoutLoading"
            title="退出登录并返回登录页"
            aria-label="退出登录"
            @click="handleLogout"
          >
            <span v-if="logoutLoading" class="i-svg-spinners-90-ring-with-bg" />
            <span v-else class="i-carbon-logout" />
          </button>
        </div>
      </div>

      <!-- 主题选择弹出面板 -->
      <div v-show="showThemePanel" ref="themePanelRef" class="theme-popover glass-panel">
        <div class="theme-popover-title">
          外观
        </div>
        <div class="theme-mode-list" role="group" aria-label="外观模式">
          <button
            v-for="option in THEME_MODE_OPTIONS"
            :key="option.value"
            type="button"
            class="theme-mode-option"
            :class="{ 'is-active': appStore.themeMode === option.value }"
            :aria-pressed="appStore.themeMode === option.value"
            @click="selectThemeMode(option.value)"
          >
            <span class="theme-mode-icon" :class="option.icon" aria-hidden="true" />
            <span class="theme-mode-label">{{ option.label }}</span>
            <span v-if="appStore.themeMode === option.value" class="theme-mode-check i-carbon-checkmark" />
          </button>
        </div>
        <div class="theme-popover-title theme-preset-title">
          配色
        </div>
        <div class="theme-grid" role="group" aria-label="主题配色">
          <button
            v-for="swatch in appStore.themeSwatches"
            :key="swatch.key"
            type="button"
            class="theme-swatch"
            :class="{ 'is-active': appStore.themeKey === swatch.key }"
            :aria-pressed="appStore.themeKey === swatch.key"
            :title="swatch.name"
            :style="{ background: swatch.gradient }"
            @click="selectThemePreset(swatch.key)"
          >
            <span class="theme-swatch-name">{{ swatch.name }}</span>
            <span v-if="appStore.themeKey === swatch.key" class="theme-swatch-check i-carbon-checkmark" />
          </button>
        </div>
        <div class="theme-color-note">
          <span class="theme-color-dot" aria-hidden="true" />
          <span>{{ appStore.themePreset.name }} · {{ appStore.resolvedTheme === 'dark' ? '暗色' : '亮色' }}</span>
        </div>
      </div>
    </div>
  </aside>

  <UpdateModal />
</template>

<style scoped>
.app-sidebar {
  position: fixed;
  top: var(--vv-top, 0px);
  left: var(--vv-left, 0px);
  bottom: auto;
  right: auto;
  z-index: 50;
  display: flex;
  height: var(--vv-height, 100vh);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  width: min(17rem, calc(100% - 3rem));
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  border-right: 1px solid var(--surface-border);
  background: var(--surface-1);
  transform: translateX(-100%);
  visibility: hidden;
  transition:
    transform 200ms ease,
    visibility 200ms ease;
}

.app-sidebar.is-open {
  transform: translateX(0);
  visibility: visible;
}

@media (min-width: 1024px) {
  .app-sidebar {
    position: static;
    width: var(--sidebar-w);
    flex: none;
    transform: none;
    visibility: visible;
  }
}

.sidebar-brand {
  display: flex;
  height: var(--topbar-h);
  flex: none;
  align-items: center;
  gap: 0.625rem;
  padding: 0 0.875rem;
  border-bottom: 1px solid var(--surface-border);
}

.sidebar-mark {
  display: flex;
  height: 2.125rem;
  width: 2.125rem;
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: var(--r-md);
  background: var(--theme-gradient);
  box-shadow: var(--shadow-1);
}

.sidebar-mark img {
  border-radius: inherit;
}

.sidebar-brand-title {
  color: var(--text-1);
  font-size: 1rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.sidebar-brand-sub {
  margin-top: 1px;
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  letter-spacing: 0.08em;
}

.sidebar-nav {
  min-height: 0;
  flex: 1;
  padding: 0.625rem 0.625rem 1rem;
  overflow-y: auto;
}

.sidebar-group + .sidebar-group {
  margin-top: 1.125rem;
}

.sidebar-group-label {
  padding: 0 0.625rem 0.375rem;
  color: var(--text-3);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.sidebar-link {
  position: relative;
  display: flex;
  height: 2.5rem;
  align-items: center;
  gap: 0.625rem;
  padding: 0 0.625rem;
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: 0.9375rem;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.sidebar-link:hover {
  background: var(--surface-2);
  color: var(--text-1);
}

.sidebar-link.is-active {
  background: color-mix(in srgb, var(--theme-primary) 11%, transparent);
  color: var(--theme-primary);
  font-weight: 600;
}

.sidebar-link.is-active::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  height: 1rem;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--theme-primary);
  transform: translateY(-50%);
}

.sidebar-link-icon {
  width: 1.125rem;
  flex: none;
  font-size: 1.125rem;
  text-align: center;
}

.sidebar-link-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-link-dot {
  height: 0.375rem;
  width: 0.375rem;
  flex: none;
  border-radius: var(--r-pill);
  background: var(--danger);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 16%, transparent);
}

.sidebar-footer {
  position: relative;
  flex: none;
  padding: 0.625rem;
  border-top: 1px solid var(--surface-border);
}

.sidebar-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.625rem;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  font-size: 0.8125rem;
}

.sidebar-status-dot {
  height: 0.4375rem;
  width: 0.4375rem;
  flex: none;
  border-radius: var(--r-pill);
}

.sidebar-status-dot.is-success {
  background: var(--success);
}

.sidebar-status-dot.is-danger {
  background: var(--danger);
}

.sidebar-status-dot.is-idle {
  background: var(--text-3);
}

.sidebar-status-dot.is-pulsing {
  animation: status-pulse 2s ease-in-out infinite;
}

@keyframes status-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--success) 45%, transparent);
  }
  50% {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--success) 0%, transparent);
  }
}

.sidebar-status-text {
  color: var(--text-1);
  font-weight: 500;
}

.sidebar-status-uptime {
  margin-left: auto;
  color: var(--text-3);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.sidebar-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
  padding: 0 0.25rem;
}

.sidebar-version {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 0.75rem;
}

.sidebar-update-badge {
  border-radius: var(--r-pill);
  padding: 0.0625rem 0.375rem;
  background: color-mix(in srgb, var(--theme-primary) 14%, transparent);
  color: var(--theme-primary);
  font-size: 0.625rem;
  font-weight: 600;
}

.sidebar-icon-group {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  margin-left: auto;
}

.sidebar-icon-button {
  display: inline-flex;
  height: 1.875rem;
  width: 1.875rem;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  color: var(--text-3);
  font-size: 1rem;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.sidebar-icon-button:hover,
.sidebar-icon-button.is-active {
  background: var(--surface-2);
  color: var(--text-1);
}

.sidebar-icon-button:disabled {
  opacity: 0.5;
}

.theme-popover {
  position: absolute;
  right: 0.625rem;
  bottom: calc(100% - 0.25rem);
  left: 0.625rem;
  z-index: 60;
  max-height: calc(var(--vv-height, 100vh) - 4.5rem);
  overflow-y: auto;
  padding: 0.625rem;
}

.theme-popover-title {
  margin-bottom: 0.5rem;
  padding: 0 0.25rem;
  color: var(--text-3);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.theme-preset-title {
  margin-top: 0.625rem;
}

.theme-mode-list {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.theme-mode-option {
  display: flex;
  height: 2.25rem;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.625rem;
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: 0.875rem;
  font-weight: 500;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.theme-mode-option:hover {
  background: var(--surface-2);
  color: var(--text-1);
}

.theme-mode-option.is-active {
  background: color-mix(in srgb, var(--theme-primary) 12%, transparent);
  color: var(--theme-primary);
  font-weight: 600;
}

.theme-mode-icon {
  flex: none;
  font-size: 1rem;
}

.theme-mode-label {
  flex: 1;
  text-align: left;
}

.theme-mode-check {
  flex: none;
  font-size: 0.875rem;
}

.theme-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.375rem;
}

.theme-swatch {
  position: relative;
  display: flex;
  height: 2.25rem;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  color: var(--on-primary);
  transition:
    transform 120ms ease,
    box-shadow 120ms ease;
}

.theme-swatch:hover {
  transform: translateY(-1px);
}

.theme-swatch.is-active {
  box-shadow:
    0 0 0 2px var(--surface-1),
    0 0 0 4px var(--theme-primary);
}

.theme-swatch-name {
  font-size: 0.8125rem;
  font-weight: 600;
}

.theme-swatch-check {
  position: absolute;
  top: 0.1875rem;
  right: 0.25rem;
  font-size: 0.75rem;
}

.theme-color-note {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin-top: 0.5rem;
  padding: 0.5rem 0.25rem 0;
  border-top: 1px solid var(--surface-border);
  color: var(--text-3);
  font-size: 0.75rem;
}

.theme-color-dot {
  height: 0.625rem;
  width: 0.625rem;
  flex: none;
  border-radius: var(--r-pill);
  background: var(--theme-gradient);
}

.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}

.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--text-3) 30%, transparent);
  border-radius: var(--r-pill);
}

.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--text-3) 50%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .sidebar-status-dot.is-pulsing {
    animation: none;
  }
}
</style>
