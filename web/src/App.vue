<script setup lang="ts">
import { RouterView } from 'vue-router'
import ToastContainer from '@/components/ToastContainer.vue'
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
