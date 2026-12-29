import type { MenuItem } from './menu'
import { useStorage } from '@vueuse/core'
import NProgress from 'nprogress'
import { defineAsyncComponent, defineComponent, h } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { useSceneStore } from '@/stores/scene'
import { menuRoutes } from './menu'
import 'nprogress/nprogress.css'

NProgress.configure({ showSpinner: false })

const adminToken = useStorage('admin_token', '')

/**
 * 登记了 sceneViews 的路径由这层壳按当前场景选页面：餐厅场景不挂载农场页（也不跑它的初始化请求），
 * 农场/牧场也不下载餐厅页代码。没有场景差异的路径仍直接交给路由懒加载。
 */
function sceneRouteComponent(item: MenuItem) {
  if (!item.sceneViews)
    return item.component
  const fallback = defineAsyncComponent(item.component)
  const variants = Object.fromEntries(Object.entries(item.sceneViews).map(([scene, view]) => [
    scene,
    { component: defineAsyncComponent(view!.component), props: view!.props },
  ]))
  return defineComponent({
    name: `SceneRoute_${item.name}`,
    setup() {
      const sceneStore = useSceneStore()
      return () => {
        const variant = variants[sceneStore.scene]
        return variant ? h(variant.component, variant.props) : h(fallback)
      }
    },
  })
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: () => import('@/layouts/DefaultLayout.vue'),
      children: menuRoutes.map(route => ({
        path: route.path,
        name: route.name,
        component: sceneRouteComponent(route),
      })),
    },
    { path: '/login', name: 'login', component: () => import('@/views/Login.vue') },
    { path: '/admin', redirect: '/settings?tab=system' },
    { path: '/renewal', redirect: '/' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  NProgress.start()
  // 上游后端只签发 x-admin-token，没有免密入口；未登录时统一去登录页并记住来路。
  if (!adminToken.value && to.name !== 'login') {
    return { name: 'login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } }
  }
  if (adminToken.value && to.name === 'login')
    return { path: '/' }
  return true
})

const routeChunkRetryKey = 'route-chunk-retried'
const routeChunkLoadError = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i

router.afterEach((_to, _from, failure) => {
  NProgress.done()
  if (!failure) {
    try {
      window.sessionStorage.removeItem(routeChunkRetryKey)
    }
    catch {
      // 禁用会话存储时不会触发自动重载。
    }
  }
})

/** 发版后旧页面引用的分包已不存在时重载一次；返回是否已安排重载。 */
function reloadForStaleChunk(error: unknown, retryKey: string, targetPath?: string): boolean {
  if (!navigator.onLine || !routeChunkLoadError.test((error as any)?.message || ''))
    return false

  // 跨重载记录是否已重试；模块持续不可用时不循环刷新。
  try {
    if (window.sessionStorage.getItem(retryKey))
      return false
    window.sessionStorage.setItem(retryKey, '1')
  }
  catch {
    return false
  }

  const href = targetPath ? router.resolve(targetPath).href : ''
  const { pathname, search, hash } = window.location
  if (!href || href === `${pathname}${search}${hash}`)
    window.location.reload()
  else
    window.location.replace(href)
  return true
}

router.onError((error, to) => {
  NProgress.done()
  console.error(error)
  reloadForStaleChunk(error, routeChunkRetryKey, to.fullPath)
})

// 按场景选页面的壳和其它非路由懒加载不经过 router.onError，这里由 Vite 的预加载失败事件兜底。
// 这类加载发生在导航成功之后，afterEach 会清掉路由重试标记，所以单独记一个本会话不清除的标记，避免循环重载。
const asyncChunkRetryKey = 'async-chunk-retried'
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event: any) => {
    if (reloadForStaleChunk(event?.payload, asyncChunkRetryKey))
      event.preventDefault()
  })
}

export default router
