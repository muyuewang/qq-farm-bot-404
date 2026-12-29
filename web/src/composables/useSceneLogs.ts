import type { RuntimeLogEntry } from '@/utils/runtime-log'
import { storeToRefs } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'
import { mergeSceneLogs, recentSceneLogs, runtimeLogBadge } from '@/utils/runtime-log'

export type SceneLogScene = 'restaurant' | 'ranch'

/**
 * 场景概览（餐厅、牧场）的日志卡片数据源。
 * 历史从服务端按场景单独留存的日志里取，不靠共用日志缓冲：那里只有最近几百条且几乎全是农场日志，
 * 低频的场景日志早被挤掉；结果放在组件本地，不覆盖农场页共用的 statusStore.logs。
 * 新日志靠实时推送合并进来；列表按时间升序，贴底时自动滚到最新一条。
 */
export function useSceneLogs(scene: SceneLogScene, limit: number, options: { enabled?: boolean } = {}) {
  // 页面不显示日志面板时（如餐厅非概览分区）不拉历史；手动 refresh 仍可用。
  const enabled = options.enabled !== false
  const { currentAccountId } = storeToRefs(useAccountStore())
  const { logs: statusLogs } = storeToRefs(useStatusStore())

  const fetched = ref<any[]>([])
  const loading = ref(false)
  // 响应式容器：面板未渲染（如切到别的 tab）时，下方贴底 watch 不再拉动日志计算。
  const container = shallowRef<HTMLElement | null>(null)
  let requestSeq = 0
  let inflightAccount = ''
  // 用户上翻查看旧日志时不抢滚动条；回到底部附近再恢复跟随。
  let stickToBottom = true

  async function refresh() {
    const id = String(currentAccountId.value || '')
    if (!id || (loading.value && inflightAccount === id))
      return
    const seq = ++requestSeq
    inflightAccount = id
    loading.value = true
    try {
      const { data } = await api.get('/api/logs', {
        headers: { 'x-account-id': id },
        params: { scene, limit },
        skipErrorToast: true,
      } as any)
      if (seq === requestSeq && id === String(currentAccountId.value || '') && data?.ok && Array.isArray(data.data))
        fetched.value = data.data
    }
    catch (error) {
      console.error(error)
    }
    finally {
      if (seq === requestSeq)
        loading.value = false
    }
  }

  // 历史只在拉取后变化，单独缓存，实时推送时不必重新归一化。
  const history = computed(() => recentSceneLogs(fetched.value, scene, limit))
  const live = computed(() => {
    const id = String(currentAccountId.value || '')
    return recentSceneLogs(statusLogs.value || [], scene, limit, (entry: any) => !entry?.accountId || String(entry.accountId) === id)
  })
  const logs = computed<RuntimeLogEntry[]>(() => mergeSceneLogs([history.value, live.value], limit))
  const entries = computed(() => logs.value.map(log => ({ log, badge: runtimeLogBadge(log) })))

  /** 模板里用函数 ref 绑定滚动容器：`:ref="bindContainer"`。 */
  function bindContainer(el: unknown) {
    container.value = el instanceof HTMLElement ? el : null
  }

  function onScroll() {
    const el = container.value
    if (el)
      stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }

  // flush: 'post' 时 DOM 已按新日志更新，可直接滚到底。
  watch(() => container.value ? logs.value[logs.value.length - 1]?.id : undefined, () => {
    const el = container.value
    if (el && stickToBottom)
      el.scrollTop = el.scrollHeight
  }, { flush: 'post' })

  watch(currentAccountId, () => {
    fetched.value = []
    stickToBottom = true
    if (enabled)
      void refresh()
  }, { immediate: true })

  return { entries, loading, refresh, bindContainer, onScroll }
}
