import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = relative => readFileSync(resolve(here, relative), 'utf8')
const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadTsModule(relative, imports = {}) {
  const source = read(relative)
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  })
  const module = { exports: {} }
  const localRequire = (id) => {
    if (Object.hasOwn(imports, id))
      return imports[id]
    return require(id)
  }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(localRequire, module, module.exports)
  return module.exports
}

const presets = loadTsModule('../src/styles/theme-presets.ts')
const theme = loadTsModule('../src/utils/theme.ts', {
  '@/styles/theme-presets': presets,
})

const SOURCE = {
  'web/src/styles/theme-presets.ts': read('../src/styles/theme-presets.ts'),
  'web/src/utils/theme.ts': read('../src/utils/theme.ts'),
  'web/src/stores/app.ts': read('../src/stores/app.ts'),
  'web/src/main.ts': read('../src/main.ts'),
  'web/src/App.vue': read('../src/App.vue'),
  'web/src/styles/tokens.css': read('../src/styles/tokens.css'),
  'web/src/components/Sidebar.vue': read('../src/components/Sidebar.vue'),
  'web/src/components/ui/BaseButton.vue': read('../src/components/ui/BaseButton.vue'),
  'web/index.html': read('../index.html'),
  'web/public/manifest.webmanifest': read('../public/manifest.webmanifest'),
}

function createStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
  }
}

function createDocument() {
  const classes = new Set()
  const styles = new Map()
  const attrs = new Map()
  const meta = {
    setAttribute: (name, value) => attrs.set(name, value),
    getAttribute: name => attrs.get(name) ?? null,
  }
  const root = {
    classList: {
      toggle: (name, force) => {
        if (force)
          classes.add(name)
        else
          classes.delete(name)
        return classes.has(name)
      },
      contains: name => classes.has(name),
    },
    dataset: {},
    style: {
      colorScheme: '',
      setProperty: (name, value) => styles.set(name, value),
      getPropertyValue: name => styles.get(name) || '',
    },
  }
  return {
    documentElement: root,
    querySelector: selector => (selector === 'meta[name="theme-color"]' ? meta : null),
    classes,
    styles,
    attrs,
  }
}

function createMediaWindow(initialMatches) {
  const listeners = new Set()
  const media = {
    matches: initialMatches,
    addEventListener: (type, listener) => {
      if (type === 'change')
        listeners.add(listener)
    },
    removeEventListener: (type, listener) => {
      if (type === 'change')
        listeners.delete(listener)
    },
    dispatch: (matches) => {
      media.matches = matches
      for (const listener of [...listeners])
        listener({ matches })
    },
  }
  return {
    media,
    listeners,
    win: {
      matchMedia: query => (query === '(prefers-color-scheme: dark)' ? media : { matches: false }),
    },
  }
}

function assertPalette(palette, primary, secondary) {
  assert.ok(palette, '缺少主题色板')
  assert.equal(palette.primary, primary)
  assert.equal(palette.secondary, secondary)
  assert.equal(palette.gradient, `linear-gradient(135deg, ${primary} 0%, ${secondary} 100%)`)
}

test('主题模式默认跟随浏览器，旧 ui_theme 统一清理不再参与解析', () => {
  assert.equal(presets.DEFAULT_THEME_MODE, 'system')

  const storage = createStorage({ ui_theme: 'dark-purple' })
  assert.equal(theme.readStoredThemeMode(storage), 'system')
  assert.equal(storage.getItem('ui_theme'), null, '旧 ui_theme 应在读取时清理')

  storage.setItem('ui_theme_mode', 'dark')
  assert.equal(theme.readStoredThemeMode(storage), 'dark')
  storage.setItem('ui_theme_mode', 'bogus')
  assert.equal(theme.readStoredThemeMode(storage), 'system')
})

test('主题配色独立持久化，默认晴空蓝且非法值回退', () => {
  assert.equal(presets.DEFAULT_THEME_PRESET, 'sky-blue')

  const storage = createStorage()
  assert.equal(theme.readStoredThemePreset(storage), 'sky-blue')
  theme.writeStoredThemePreset('violet', storage)
  assert.equal(storage.getItem('ui_theme_preset'), 'violet')
  assert.equal(theme.readStoredThemePreset(storage), 'violet')

  storage.setItem('ui_theme_preset', 'bogus')
  assert.equal(theme.readStoredThemePreset(storage), 'sky-blue')

  const invalidStorage = createStorage()
  theme.writeStoredThemePreset('bogus', invalidStorage)
  assert.equal(invalidStorage.getItem('ui_theme_preset'), null)
})

test('原 8 套主题（3 亮 5 暗）全部移植，并补齐亮/暗两套色板', () => {
  assert.equal(Object.keys(presets.THEME_PRESETS).length, 8)
  assert.deepEqual(
    presets.THEME_PRESET_KEYS.map(key => presets.THEME_PRESETS[key].name),
    ['晴空蓝', '清新绿', '樱花粉', '深海蓝', '紫罗兰', '青空青', '暖阳橙', '绯红夜'],
  )

  // 原亮色 3 套：亮色值保持不变
  assertPalette(presets.THEME_PRESETS['sky-blue'].light, '#2563eb', '#0ea5e9')
  assertPalette(presets.THEME_PRESETS['fresh-green'].light, '#16a34a', '#0d9488')
  assertPalette(presets.THEME_PRESETS['sakura-pink'].light, '#db2777', '#e11d48')

  // 原暗色 5 套：暗色值保持不变
  assertPalette(presets.THEME_PRESETS['deep-blue'].dark, '#60a5fa', '#22d3ee')
  assertPalette(presets.THEME_PRESETS.violet.dark, '#a78bfa', '#c084fc')
  assertPalette(presets.THEME_PRESETS['sky-teal'].dark, '#2dd4bf', '#22d3ee')
  assertPalette(presets.THEME_PRESETS['warm-orange'].dark, '#f59e0b', '#fb923c')
  assertPalette(presets.THEME_PRESETS['crimson-night'].dark, '#f43f5e', '#fb7185')

  // 每套主题在任意明暗模式下都有完整色板
  for (const preset of Object.values(presets.THEME_PRESETS)) {
    assertPalette(preset.light, preset.light.primary, preset.light.secondary)
    assertPalette(preset.dark, preset.dark.primary, preset.dark.secondary)
  }

  assert.equal(presets.resolveThemePalette('not-a-theme', 'light').primary, '#2563eb')
  assert.equal(presets.resolveThemePalette('deep-blue', 'dark').primary, '#60a5fa')
})

test('resolveTheme 支持亮色、暗色与跟随浏览器', () => {
  assert.equal(theme.resolveTheme('light', true), 'light')
  assert.equal(theme.resolveTheme('dark', false), 'dark')
  assert.equal(theme.resolveTheme('system', false), 'light')
  assert.equal(theme.resolveTheme('system', true), 'dark')
})

test('writeStoredThemeMode 只持久化合法的外观模式', () => {
  const storage = createStorage()
  theme.writeStoredThemeMode('dark', storage)
  assert.equal(storage.getItem('ui_theme_mode'), 'dark')

  theme.writeStoredThemeMode('invalid', storage)
  assert.equal(storage.getItem('ui_theme_mode'), 'dark')
})

test('applyResolvedTheme 切换 html.dark、color-scheme、主题色变量与 theme-color', () => {
  const doc = createDocument()

  theme.applyResolvedTheme('light', 'sky-blue', doc)
  assert.equal(doc.classes.has('dark'), false)
  assert.equal(doc.documentElement.dataset.theme, 'light')
  assert.equal(doc.documentElement.dataset.themePreset, 'sky-blue')
  assert.equal(doc.documentElement.style.colorScheme, 'light')
  assert.equal(doc.styles.get('--theme-primary'), '#2563eb')
  assert.equal(doc.styles.get('--theme-secondary'), '#0ea5e9')
  assert.equal(doc.styles.get('--theme-gradient'), presets.THEME_PRESETS['sky-blue'].light.gradient)
  assert.equal(doc.attrs.get('content'), '#f4f6f8')

  theme.applyResolvedTheme('dark', 'sky-blue', doc)
  assert.equal(doc.classes.has('dark'), true)
  assert.equal(doc.documentElement.dataset.theme, 'dark')
  assert.equal(doc.documentElement.style.colorScheme, 'dark')
  assert.equal(doc.styles.get('--theme-primary'), '#7dd3fc')
  assert.equal(doc.styles.get('--theme-secondary'), '#38bdf8')
  assert.equal(doc.styles.get('--theme-gradient'), presets.THEME_PRESETS['sky-blue'].dark.gradient)
  assert.equal(doc.attrs.get('content'), '#0b0e13')

  // 同一配色在明暗模式下取各自色板
  theme.applyResolvedTheme('light', 'deep-blue', doc)
  assert.equal(doc.styles.get('--theme-primary'), '#1d4ed8')
  assert.equal(doc.documentElement.dataset.themePreset, 'deep-blue')
  theme.applyResolvedTheme('dark', 'deep-blue', doc)
  assert.equal(doc.styles.get('--theme-primary'), '#60a5fa')

  // 非法配色回退默认晴空蓝
  theme.applyResolvedTheme('light', 'bogus', doc)
  assert.equal(doc.styles.get('--theme-primary'), '#2563eb')
  assert.equal(doc.documentElement.dataset.themePreset, 'sky-blue')
})

test('watchSystemTheme 监听 prefers-color-scheme 变化并可停止监听', () => {
  const { media, listeners, win } = createMediaWindow(false)
  const seen = []
  const stop = theme.watchSystemTheme(matches => seen.push(matches), win)

  media.dispatch(true)
  media.dispatch(false)
  assert.deepEqual(seen, [true, false])

  stop()
  assert.equal(listeners.size, 0)
  media.dispatch(true)
  assert.deepEqual(seen, [true, false])
})

test('主题配置包含 8 套配色、3 种外观模式，默认晴空蓝与跟随浏览器', () => {
  const source = SOURCE['web/src/styles/theme-presets.ts']
  assert.match(source, /DEFAULT_THEME_MODE:\s*ThemeMode\s*=\s*'system'/)
  assert.match(source, /DEFAULT_THEME_PRESET:\s*ThemePresetKey\s*=\s*'sky-blue'/)
  assert.match(source, /value:\s*'system',\s*label:\s*'跟随浏览器'/)
  assert.match(source, /value:\s*'light',\s*label:\s*'亮色'/)
  assert.match(source, /value:\s*'dark',\s*label:\s*'暗色'/)
  for (const name of ['晴空蓝', '清新绿', '樱花粉', '深海蓝', '紫罗兰', '青空青', '暖阳橙', '绯红夜'])
    assert.ok(source.includes(`name: '${name}'`), `缺少主题 ${name}`)
})

test('store 不再读取服务端主题，支持系统监听与独立配色持久化', () => {
  const store = SOURCE['web/src/stores/app.ts']
  assert.match(store, /readStoredThemeMode/)
  assert.match(store, /writeStoredThemeMode/)
  assert.match(store, /readStoredThemePreset/)
  assert.match(store, /writeStoredThemePreset/)
  assert.match(store, /watchSystemTheme/)
  assert.match(store, /function initTheme\(\)/)
  assert.match(store, /function setThemeMode\(/)
  assert.match(store, /function setThemePreset\(/)
  assert.match(store, /themeSwatches/)
  assert.doesNotMatch(store, /fetchTheme|\/api\/settings|toggleDark|currentTheme/)
})

test('入口只初始化一次主题，App.vue 不再重复应用或读取服务端主题', () => {
  const main = SOURCE['web/src/main.ts']
  assert.match(main, /appStore\.initTheme\(\)/)
  assert.doesNotMatch(main, /fetchTheme|localStorage|THEME_PRESETS/)
  assert.ok(main.indexOf('appStore.initTheme()') < main.indexOf(`app.mount('#app')`))

  const app = SOURCE['web/src/App.vue']
  assert.doesNotMatch(app, /useAppStore|fetchTheme|ui_theme|isThemeKey/)
})

test('侧栏提供外观三态与 8 套主题配色选择，并展示当前解析结果', () => {
  const sidebar = SOURCE['web/src/components/Sidebar.vue']
  assert.match(sidebar, /THEME_MODE_OPTIONS/)
  assert.match(sidebar, /role="group" aria-label="外观模式"/)
  assert.match(sidebar, /:aria-pressed="appStore\.themeMode === option\.value"/)
  assert.match(sidebar, /@click="selectThemeMode\(option\.value\)"/)
  assert.match(sidebar, /role="group" aria-label="主题配色"/)
  assert.match(sidebar, /v-for="swatch in appStore\.themeSwatches"/)
  assert.match(sidebar, /:aria-pressed="appStore\.themeKey === swatch\.key"/)
  assert.match(sidebar, /@click="selectThemePreset\(swatch\.key\)"/)
  assert.match(sidebar, /appStore\.themePreset\.name/)
  assert.match(sidebar, /appStore\.resolvedTheme === 'dark' \? '暗色' : '亮色'/)
  assert.doesNotMatch(sidebar, /appStore\.themes|appStore\.currentTheme/)
})

test('首屏脚本与设计令牌兜底和晴空蓝保持一致，manifest 不再使用旧绿色', () => {
  const html = SOURCE['web/index.html']
  assert.match(html, /name="theme-color" content="#f4f6f8"/)
  assert.match(html, /localStorage\.getItem\('ui_theme_mode'\)/)
  assert.match(html, /localStorage\.removeItem\('ui_theme'\)/)
  assert.match(html, /prefers-color-scheme: dark/)
  assert.doesNotMatch(html, /#438d63/)
  assert.ok(html.indexOf(`localStorage.getItem('ui_theme_mode')`) < html.indexOf(`<script type="module" src="/src/main.ts">`))

  const manifest = SOURCE['web/public/manifest.webmanifest']
  assert.match(manifest, /"background_color": "#f4f6f8"/)
  assert.match(manifest, /"theme_color": "#2563eb"/)
  assert.doesNotMatch(manifest, /#49ba8a|#438d63/)

  const tokens = SOURCE['web/src/styles/tokens.css']
  assert.match(tokens, /color-scheme:\s*light/)
  assert.match(tokens, /\.dark\s*\{[\s\S]*color-scheme:\s*dark/)
  assert.match(tokens, /--theme-primary:\s*#7dd3fc/)
  assert.match(tokens, /--theme-secondary:\s*#38bdf8/)
  assert.match(tokens, /--on-primary:\s*#ffffff/)
  assert.match(tokens, /--on-primary:\s*#0b0e13/)
  assert.match(tokens, /\.btn-primary\s*\{[\s\S]*color:\s*var\(--on-primary\)/)
  const baseButton = SOURCE['web/src/components/ui/BaseButton.vue']
  assert.match(baseButton, /case 'primary':\s*return 'text-\[var\(--on-primary\)\]/, '主按钮文字应跟随 --on-primary，避免暗色主题下浅色底配白字')
})
