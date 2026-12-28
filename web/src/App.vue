<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterView } from 'vue-router'
import ToastContainer from '@/components/ToastContainer.vue'
import { watchViewport } from '@/utils/visual-viewport'

const rootEl = ref<HTMLElement | null>(null)
let stopViewportWatch: (() => void) | null = null

/*
 * iOS Safari 的 CSS 固定定位对齐的是布局视口，而不是用户真正看到的可视视口；
 * 布局视口偏大时用户就能把整页拖走（右侧/底部出现滚动条）。
 * 这里用 visualViewport 把根容器精确绑定到实际可见区域。
 */
function syncVisualViewport() {
  const el = rootEl.value
  const vv = window.visualViewport
  if (!vv)
    return
  // 浮层 Teleport 到 body，拿不到 .app-root 上的变量，必须挂在 html 上。
  const style = document.documentElement.style
  style.setProperty('--vv-top', `${vv.offsetTop}px`)
  style.setProperty('--vv-left', `${vv.offsetLeft}px`)
  style.setProperty('--vv-width', `${vv.width}px`)
  style.setProperty('--vv-height', `${vv.height}px`)
  style.setProperty('--vv-bottom', `${vv.offsetTop + vv.height}px`)
  if (!el)
    return
  el.style.width = `${vv.width}px`
  el.style.height = `${vv.height}px`
  el.style.left = `${vv.offsetLeft}px`
  el.style.top = `${vv.offsetTop}px`
}

onMounted(() => {
  stopViewportWatch = watchViewport(syncVisualViewport)
  syncVisualViewport()
})

onBeforeUnmount(() => {
  stopViewportWatch?.()
})
</script>

<template>
  <div ref="rootEl" class="app-root overflow-hidden ui-fg-1">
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
  /* 尺寸和位置由 visualViewport 同步，CSS 值仅作为不支持该 API 时的兜底。 */
  position: fixed;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  background: var(--app-bg);
}
</style>
