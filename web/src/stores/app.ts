import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import api from '@/api'
import { DEFAULT_THEME, isThemeKey, THEME_PRESETS } from '@/styles/theme-presets'
import type { ThemeKey, ThemePreset } from '@/styles/theme-presets'

const THEME_KEY = 'ui_theme'

/** 兼容旧引用：主题键的新名字在 styles/theme-presets.ts。 */
export type Theme = ThemeKey

export { DEFAULT_THEME }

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
  const currentTheme = ref<ThemeKey>(
    isThemeKey(localStorage.getItem(THEME_KEY)) ? localStorage.getItem(THEME_KEY) as ThemeKey : DEFAULT_THEME,
  )
  const showThemePanel = ref(false)
  const loginPageConfig = ref<LoginPageConfig>({ ...defaultLoginPageConfig })

  /** 主题预设只保留一份，表面色和文字色由 tokens.css 按明暗派生。 */
  const themes: Record<ThemeKey, ThemePreset> = THEME_PRESETS

  function toggleSidebar() {
    sidebarOpen.value = !sidebarOpen.value
  }

  function closeSidebar() {
    sidebarOpen.value = false
  }

  function openSidebar() {
    sidebarOpen.value = true
  }

  async function fetchTheme() {
    try {
      const res = await api.get('/api/settings')
      const theme = res.data?.data?.ui?.theme
      if (res.data.ok && isThemeKey(theme))
        applyTheme(theme)
    }
    catch {
      // 未登录时静默失败，使用本地缓存主题。
    }
  }

  function applyTheme(theme: ThemeKey) {
    if (!themes[theme])
      theme = DEFAULT_THEME

    const t = themes[theme]
    currentTheme.value = theme
    localStorage.setItem(THEME_KEY, theme)

    if (typeof document !== 'undefined' && document.documentElement) {
      // 只写强调色；表面色、文字色由 tokens.css 按 .dark 派生。
      document.documentElement.style.setProperty('--theme-primary', t.primary)
      document.documentElement.style.setProperty('--theme-secondary', t.secondary)
      document.documentElement.style.setProperty('--theme-gradient', t.gradient)
      document.documentElement.classList.toggle('dark', t.isDark)
    }
  }

  function toggleThemePanel() {
    showThemePanel.value = !showThemePanel.value
  }

  function toggleDark() {
    const current = currentTheme.value
    if (themes[current]?.isDark) {
      applyTheme('light-green')
    }
    else {
      applyTheme('light-pink')
    }
  }

  const isDark = computed(() => themes[currentTheme.value]?.isDark ?? false)

  watch(currentTheme, (val) => {
    applyTheme(val)
  })

  applyTheme(currentTheme.value)

  return {
    sidebarOpen,
    isDark,
    currentTheme,
    showThemePanel,
    loginPageConfig,
    themes,
    applyTheme,
    toggleThemePanel,
    toggleDark,
    toggleSidebar,
    closeSidebar,
    openSidebar,
    fetchTheme,
  }
})
