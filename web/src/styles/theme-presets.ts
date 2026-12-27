/**
 * 主题模式与全部配色的唯一来源。
 *
 * 明暗只由外观模式决定：system 跟随浏览器 prefers-color-scheme，light / dark 为手动覆盖。
 * 原版的 8 套主题分为 3 套亮色（晴空蓝、清新绿、樱花粉）和 5 套暗色（深海蓝、紫罗兰、
 * 青空青、暖阳橙、绯红夜）；这里保留每套原主题在其原始明暗下的色值，并补齐另一明暗的
 * 对应色板，使任意配色都能在 system / light / dark 下使用。表面色、边框、文字色由
 * tokens.css 按 html.dark 统一派生。首屏预置脚本（index.html）与 tokens.css 的默认
 * 晴空蓝兜底值需与此处保持一致。
 */

export type ThemeMode = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export type ThemePresetKey
  = | 'sky-blue'
    | 'fresh-green'
    | 'sakura-pink'
    | 'deep-blue'
    | 'violet'
    | 'sky-teal'
    | 'warm-orange'
    | 'crimson-night'

export interface ThemePalette {
  primary: string
  secondary: string
  gradient: string
}

export interface ThemePreset {
  name: string
  light: ThemePalette
  dark: ThemePalette
}

export interface ThemeModeOption {
  value: ThemeMode
  label: string
  icon: string
}

function palette(primary: string, secondary: string): ThemePalette {
  return {
    primary,
    secondary,
    gradient: `linear-gradient(135deg, ${primary} 0%, ${secondary} 100%)`,
  }
}

/** 新用户以及旧版主题迁移后统一默认跟随浏览器。 */
export const DEFAULT_THEME_MODE: ThemeMode = 'system'

/** 默认配色：晴空蓝。 */
export const DEFAULT_THEME_PRESET: ThemePresetKey = 'sky-blue'

export const THEME_MODE_OPTIONS: ThemeModeOption[] = [
  { value: 'system', label: '跟随浏览器', icon: 'i-carbon-laptop' },
  { value: 'light', label: '亮色', icon: 'i-carbon-sun' },
  { value: 'dark', label: '暗色', icon: 'i-carbon-moon' },
]

export const THEME_PRESET_KEYS: ThemePresetKey[] = [
  'sky-blue',
  'fresh-green',
  'sakura-pink',
  'deep-blue',
  'violet',
  'sky-teal',
  'warm-orange',
  'crimson-night',
]

export const THEME_PRESETS: Record<ThemePresetKey, ThemePreset> = {
  // 原亮色主题：晴空蓝
  'sky-blue': {
    name: '晴空蓝',
    light: palette('#2563eb', '#0ea5e9'),
    dark: palette('#7dd3fc', '#38bdf8'),
  },
  // 原亮色主题：清新绿
  'fresh-green': {
    name: '清新绿',
    light: palette('#16a34a', '#0d9488'),
    dark: palette('#4ade80', '#2dd4bf'),
  },
  // 原亮色主题：樱花粉
  'sakura-pink': {
    name: '樱花粉',
    light: palette('#db2777', '#e11d48'),
    dark: palette('#f472b6', '#fb7185'),
  },
  // 原暗色主题：深海蓝
  'deep-blue': {
    name: '深海蓝',
    light: palette('#1d4ed8', '#0369a1'),
    dark: palette('#60a5fa', '#22d3ee'),
  },
  // 原暗色主题：紫罗兰
  'violet': {
    name: '紫罗兰',
    light: palette('#7c3aed', '#9333ea'),
    dark: palette('#a78bfa', '#c084fc'),
  },
  // 原暗色主题：青空青
  'sky-teal': {
    name: '青空青',
    light: palette('#0d9488', '#0891b2'),
    dark: palette('#2dd4bf', '#22d3ee'),
  },
  // 原暗色主题：暖阳橙
  'warm-orange': {
    name: '暖阳橙',
    light: palette('#c2410c', '#ea580c'),
    dark: palette('#f59e0b', '#fb923c'),
  },
  // 原暗色主题：绯红夜
  'crimson-night': {
    name: '绯红夜',
    light: palette('#e11d48', '#f43f5e'),
    dark: palette('#f43f5e', '#fb7185'),
  },
}

/** 浏览器地址栏 / 状态栏使用的 theme-color，不随强调色变化。 */
export const THEME_CHROME_COLORS: Record<ResolvedTheme, string> = {
  light: '#f4f6f8',
  dark: '#0b0e13',
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function isThemePresetKey(value: unknown): value is ThemePresetKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(THEME_PRESETS, value)
}

export function resolveThemePreset(key: unknown): ThemePreset {
  return isThemePresetKey(key) ? THEME_PRESETS[key] : THEME_PRESETS[DEFAULT_THEME_PRESET]
}

export function resolveThemePalette(key: unknown, resolved: ResolvedTheme): ThemePalette {
  return resolveThemePreset(key)[resolved]
}
