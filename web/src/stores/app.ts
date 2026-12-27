import type { ResolvedTheme, ThemeMode, ThemePresetKey } from '@/styles/theme-presets'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PRESET,
  isThemeMode,
  isThemePresetKey,
  resolveThemePalette,
  resolveThemePreset,
  THEME_PRESET_KEYS,
  THEME_PRESETS,
} from '@/styles/theme-presets'
import {
  applyResolvedTheme,
  getSystemPrefersDark,
  readStoredThemeMode,
  readStoredThemePreset,
  resolveTheme,
  watchSystemTheme,
  writeStoredThemeMode,
  writeStoredThemePreset,
} from '@/utils/theme'

export interface LoginPageConfig {
  logoUrl: string
  title: string
  loginSubtitle: string
  registerSubtitle: string
  purchaseUrl: string
  qqGroupUrl: string
}

const defaultLoginPageConfig: LoginPageConfig = {
  logoUrl: '',
  title: 'QQ农场智能助手',
  loginSubtitle: '欢迎回来，开启智慧农耕之旅',
  registerSubtitle: '创建账号，开启智慧农耕之旅',
  purchaseUrl: '',
  qqGroupUrl: '',
}

export const useAppStore = defineStore('app', () => {
  const sidebarOpen = ref(false)
  const showThemePanel = ref(false)
  const loginPageConfig = ref<LoginPageConfig>({ ...defaultLoginPageConfig })

  const themeMode = ref<ThemeMode>(readStoredThemeMode())
  const themeKey = ref<ThemePresetKey>(readStoredThemePreset())
  const resolvedTheme = ref<ResolvedTheme>(resolveTheme(themeMode.value, getSystemPrefersDark()))
  const themePreset = computed(() => resolveThemePreset(themeKey.value))
  const themePalette = computed(() => resolveThemePalette(themeKey.value, resolvedTheme.value))
  const themeSwatches = computed(() => THEME_PRESET_KEYS.map(key => ({
    key,
    name: THEME_PRESETS[key].name,
    gradient: THEME_PRESETS[key][resolvedTheme.value].gradient,
  })))
  const isDark = computed(() => resolvedTheme.value === 'dark')

  let stopSystemWatch: (() => void) | null = null
  let visibilityBound = false

  function applyResolvedValue(resolved: ResolvedTheme) {
    resolvedTheme.value = resolved
    applyResolvedTheme(resolved, themeKey.value)
  }

  function refreshTheme() {
    applyResolvedValue(resolveTheme(themeMode.value, getSystemPrefersDark()))
  }

  function stopSystemListener() {
    stopSystemWatch?.()
    stopSystemWatch = null
  }

  function startSystemListener() {
    stopSystemListener()
    if (themeMode.value !== 'system')
      return
    stopSystemWatch = watchSystemTheme((prefersDark) => {
      if (themeMode.value === 'system')
        applyResolvedValue(resolveTheme('system', prefersDark))
    })
  }

  function handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible' && themeMode.value === 'system')
      refreshTheme()
  }

  function initTheme() {
    refreshTheme()
    startSystemListener()
    if (!visibilityBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
      visibilityBound = true
    }
  }

  function setThemeMode(mode: ThemeMode) {
    const next = isThemeMode(mode) ? mode : DEFAULT_THEME_MODE
    themeMode.value = next
    writeStoredThemeMode(next)
    refreshTheme()
    startSystemListener()
  }

  function setThemePreset(preset: ThemePresetKey) {
    const next = isThemePresetKey(preset) ? preset : DEFAULT_THEME_PRESET
    themeKey.value = next
    writeStoredThemePreset(next)
    applyResolvedTheme(resolvedTheme.value, next)
  }

  function toggleSidebar() {
    sidebarOpen.value = !sidebarOpen.value
  }

  function closeSidebar() {
    sidebarOpen.value = false
  }

  function openSidebar() {
    sidebarOpen.value = true
  }

  function toggleThemePanel() {
    showThemePanel.value = !showThemePanel.value
  }

  return {
    sidebarOpen,
    isDark,
    themeMode,
    themeKey,
    resolvedTheme,
    themePreset,
    themePalette,
    themeSwatches,
    showThemePanel,
    loginPageConfig,
    initTheme,
    setThemeMode,
    setThemePreset,
    toggleThemePanel,
    toggleSidebar,
    closeSidebar,
    openSidebar,
  }
})
