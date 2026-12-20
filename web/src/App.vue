<script setup lang="ts">
import type { ThemeKey } from '@/styles/theme-presets'
import { onMounted } from 'vue'
import { RouterView } from 'vue-router'
import ToastContainer from '@/components/ToastContainer.vue'
import { useAppStore } from '@/stores/app'
import { isThemeKey } from '@/styles/theme-presets'

const appStore = useAppStore()

// 立即应用保存的主题（在组件挂载前）
const savedTheme = localStorage.getItem('ui_theme')
if (isThemeKey(savedTheme))
  appStore.applyTheme(savedTheme as ThemeKey)

onMounted(() => {
  appStore.fetchTheme()
})
</script>

<template>
  <div class="app-root h-full w-full overflow-hidden ui-fg-1">
    <RouterView />
    <ToastContainer />
  </div>
</template>

<style>
/*
 * 全局样式已迁到 styles/tokens.css（设计令牌 + 表面 + 页签 + 语义色）。
 * 这里只保留应用根节点的背景，避免壳层和登录页出现两套底色。
 */
body {
  margin: 0;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.app-root {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--app-bg);
}
</style>
