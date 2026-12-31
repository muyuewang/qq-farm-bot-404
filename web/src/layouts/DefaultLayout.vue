<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import MysteryMerchantBanner from '@/components/shop/MysteryMerchantBanner.vue'
import Sidebar from '@/components/Sidebar.vue'
import TopAccountMenu from '@/components/TopAccountMenu.vue'
import SceneSwitch from '@/components/ui/SceneSwitch.vue'
import { getSceneMenuItems, menuRoutes } from '@/router/menu'
import { useAppStore } from '@/stores/app'
import { useSceneStore } from '@/stores/scene'

const appStore = useAppStore()
const sceneStore = useSceneStore()
const router = useRouter()
const { sidebarOpen } = storeToRefs(appStore)
const { scene } = storeToRefs(sceneStore)

// 顶栏标题直接来自菜单定义，页面内不再各写一份 h1，避免字号和位置每页都不一样。
const currentMenuItem = computed(() => {
  const path = router.currentRoute.value.path.replace(/^\/+/, '')
  return menuRoutes.find(item => item.path === path)
})
const pageTitle = computed(() => currentMenuItem.value?.label || '概览')
const pageDescription = computed(() => currentMenuItem.value?.sceneViews?.[scene.value]?.description
  ?? currentMenuItem.value?.description ?? '')

// 宠物、分析等只属于部分场景，切场景后停在原路由会看到与场景对不上的页面：
// 保留可用的当前路径，否则恢复该场景上次的页面，再回到共用概览。
const availablePaths = computed(() => new Set(
  getSceneMenuItems(scene.value).map(item => `/${item.path}`),
))

// 只在 watcher 内读写、不参与渲染，不需要响应式。
const lastPathByScene: Record<string, string> = {}

watch([() => router.currentRoute.value.path, scene] as const, ([path, currentScene]) => {
  if (availablePaths.value.has(path)) {
    lastPathByScene[currentScene] = path
    return
  }
  const remembered = lastPathByScene[currentScene]
  const target = remembered && availablePaths.value.has(remembered) ? remembered : '/'
  if (target !== path)
    router.replace(target)
}, { immediate: true })

onUnmounted(() => {
  // 清理逻辑
})
</script>

<template>
  <div class="app-shell">
    <!-- Mobile Sidebar Overlay -->
    <div
      v-if="sidebarOpen"
      class="fixed inset-0 z-40 bg-gray-950/50 transition-opacity lg:hidden"
      @click="appStore.closeSidebar"
    />

    <Sidebar />

    <div class="app-main">
      <header class="app-topbar">
        <button
          type="button"
          :aria-label="sidebarOpen ? '关闭导航' : '打开导航'"
          aria-controls="app-sidebar"
          :aria-expanded="sidebarOpen"
          class="app-icon-button lg:hidden"
          @click="appStore.toggleSidebar"
        >
          <div class="i-carbon-menu text-xl" />
        </button>

        <!-- 桌面端的品牌在侧栏，移动端抽屉收起时用一个最小化的角标保留身份 -->
        <img
          src="/icon.png"
          alt=""
          class="h-7 w-7 shrink-0 rounded-md object-cover lg:hidden"
        >

        <div class="app-topbar-title">
          <h1 class="t-page-title truncate">
            {{ pageTitle }}
          </h1>
          <p class="app-topbar-sub truncate">
            {{ pageDescription }}
          </p>
        </div>

        <div class="app-topbar-actions">
          <!-- 桌面端场景切换在侧栏顶部；抽屉收起时看不到侧栏，顶栏留一个紧凑开关 -->
          <SceneSwitch class="lg:hidden" />
          <TopAccountMenu />
        </div>
      </header>

      <!-- Main Content Area -->
      <div class="app-scroll custom-scrollbar">
        <main class="app-content">
          <MysteryMerchantBanner v-if="scene !== 'restaurant'" class="mb-4" />
          <RouterView v-slot="{ Component, route }">
            <!-- 切场景后的重定向完成前不渲染与场景不符的页面，避免它先发一轮请求。 -->
            <component :is="Component" v-if="availablePaths.has(route.path)" :key="route.path" />
          </RouterView>
        </main>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100%;
  width: 100%;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--app-bg);
}

.app-main {
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
}

.app-topbar {
  position: relative;
  z-index: 30;
  display: flex;
  height: var(--topbar-safe);
  flex: none;
  align-items: center;
  gap: 0.75rem;
  padding: max(0px, calc(var(--topbar-safe) - var(--topbar-h))) max(var(--shell-gutter), env(safe-area-inset-right, 0px)) 0 max(var(--shell-gutter), env(safe-area-inset-left, 0px));
  border-bottom: 1px solid var(--surface-border);
  background: color-mix(in srgb, var(--surface-1) 86%, transparent);
  backdrop-filter: blur(14px);
}

.app-icon-button {
  display: inline-flex;
  height: 2.5rem;
  width: 2.5rem;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  color: var(--text-2);
  transition: background-color 120ms ease, color 120ms ease;
}

.app-icon-button:hover {
  background: var(--surface-2);
  color: var(--text-1);
}

.app-topbar-title {
  min-width: 0;
  flex: 1;
}

.app-topbar-sub {
  margin-top: 1px;
  color: var(--text-3);
  font-size: var(--text-meta);
}

.app-topbar-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
}

.app-scroll {
  width: 100%;
  max-width: 100%;
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  /* 预留固定滚动条槽位，避免在「无滚动条」与「出现滚动条」之间切换时内容区发生 8px 横向抖动 */
  scrollbar-gutter: stable;
  /* overflow-y:auto 会让浏览器把 overflow-x 也算成 auto；内容一旦超宽就能横向拖动。
     显式关掉横向滚动，避免手机上误触左右滑。内部需要横滑的 tab 栏自己带 overflow-x:auto，不受影响。 */
  overflow-x: hidden;
  /* 禁止滚动链和橡皮筋，避免内部滚到底后把整个 document 拖走 */
  overscroll-behavior: none;
  -webkit-overflow-scrolling: touch;
}

.app-content {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  max-width: var(--content-max);
  margin: 0 auto;
  padding: 1.25rem max(var(--shell-gutter), env(safe-area-inset-right, 0px)) calc(1.5rem + env(safe-area-inset-bottom, 0px)) max(var(--shell-gutter), env(safe-area-inset-left, 0px));
}

.custom-scrollbar::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--text-3) 35%, transparent);
  border: 2px solid transparent;
  border-radius: var(--r-pill);
  background-clip: content-box;
}

.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--text-3) 55%, transparent);
}

@media (max-width: 640px) {
  .app-topbar-sub {
    display: none;
  }
  .app-topbar {
    gap: 0.5rem;
  }
}
</style>
