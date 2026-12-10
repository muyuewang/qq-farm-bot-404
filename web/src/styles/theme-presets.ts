/**
 * 主题唯一来源。
 *
 * 首屏（main.ts）和运行时（stores/app.ts）都从这里读，避免两处各存一份数值导致
 * 首屏先渲染一套、挂载后又覆盖成另一套。
 *
 * 主题只决定强调色和明暗标记。表面色、边框、文字色由 tokens.css 按明暗统一派生，
 * 换主题只换强调色，不会把整页染成粉色或绿色。
 */

export type ThemeKey =
  | 'light-blue'
  | 'light-green'
  | 'light-pink'
  | 'dark-blue'
  | 'dark-purple'
  | 'dark-teal'
  | 'dark-orange'
  | 'dark-red'

export interface ThemePreset {
  name: string
  isDark: boolean
  primary: string
  secondary: string
  gradient: string
  icon: string
}

/** 新用户默认主题。首屏与 store 必须引用同一常量。 */
export const DEFAULT_THEME: ThemeKey = 'light-blue'

export const THEME_PRESETS: Record<ThemeKey, ThemePreset> = {
  'light-blue': {
    name: '晴空蓝',
    isDark: false,
    primary: '#2563eb',
    secondary: '#0ea5e9',
    gradient: 'linear-gradient(135deg, #2563eb 0%, #0ea5e9 100%)',
    icon: 'i-carbon-sun',
  },
  'light-green': {
    name: '清新绿',
    isDark: false,
    primary: '#16a34a',
    secondary: '#0d9488',
    gradient: 'linear-gradient(135deg, #16a34a 0%, #0d9488 100%)',
    icon: 'i-fas-leaf',
  },
  'light-pink': {
    name: '樱花粉',
    isDark: false,
    primary: '#db2777',
    secondary: '#e11d48',
    gradient: 'linear-gradient(135deg, #db2777 0%, #e11d48 100%)',
    icon: 'i-carbon-favorite',
  },
  'dark-blue': {
    name: '深海蓝',
    isDark: true,
    primary: '#60a5fa',
    secondary: '#22d3ee',
    gradient: 'linear-gradient(135deg, #60a5fa 0%, #22d3ee 100%)',
    icon: 'i-carbon-moon',
  },
  'dark-purple': {
    name: '紫罗兰',
    isDark: true,
    primary: '#a78bfa',
    secondary: '#c084fc',
    gradient: 'linear-gradient(135deg, #a78bfa 0%, #c084fc 100%)',
    icon: 'i-fas-crown',
  },
  'dark-teal': {
    name: '青空青',
    isDark: true,
    primary: '#2dd4bf',
    secondary: '#22d3ee',
    gradient: 'linear-gradient(135deg, #2dd4bf 0%, #22d3ee 100%)',
    icon: 'i-carbon-tree',
  },
  'dark-orange': {
    name: '暖阳橙',
    isDark: true,
    primary: '#f59e0b',
    secondary: '#fb923c',
    gradient: 'linear-gradient(135deg, #f59e0b 0%, #fb923c 100%)',
    icon: 'i-carbon-sun',
  },
  'dark-red': {
    name: '绯红夜',
    isDark: true,
    primary: '#f43f5e',
    secondary: '#fb7185',
    gradient: 'linear-gradient(135deg, #f43f5e 0%, #fb7185 100%)',
    icon: 'i-carbon-close-filled',
  },
}

export function isThemeKey(value: unknown): value is ThemeKey {
  return typeof value === 'string' && value in THEME_PRESETS
}
