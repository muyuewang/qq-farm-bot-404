import { storeToRefs } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

/** 钻石余额走充值接口，与农场概览、商城一样节流 30s。 */
const DIAMOND_TTL_MS = 30_000

// 节流记录放在模块级：餐厅侧栏每切一页都会重挂组件，实例内的记录会让节流失效。
let lastFetch = { accountId: '', at: 0, diamond: null as number | null }

/**
 * 钻石不在任何场景背包里，只能单独查 pay 服务。
 * 未读到或查询失败时保持 null（页面显示破折号），切换账号先清空，不把上个账号的余额留在新账号上。
 */
export function useDiamondBalance() {
  const { currentAccountId } = storeToRefs(useAccountStore())
  const diamond = ref<number | null>(null)
  let requestSeq = 0

  async function refresh(force = false) {
    const id = String(currentAccountId.value || '')
    if (!id)
      return
    if (!force && lastFetch.accountId === id && Date.now() - lastFetch.at < DIAMOND_TTL_MS)
      return
    const seq = ++requestSeq
    lastFetch = { accountId: id, at: Date.now(), diamond: lastFetch.accountId === id ? lastFetch.diamond : null }
    try {
      const { data } = await api.get('/api/diamond', {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (seq !== requestSeq || id !== String(currentAccountId.value || ''))
        return
      if (data?.ok && typeof data.data?.diamond === 'number') {
        diamond.value = data.data.diamond
        if (lastFetch.accountId === id)
          lastFetch.diamond = data.data.diamond
      }
    }
    catch {
      // 账号未运行时 worker 不可用：保留同账号上次已知值，下次刷新立即重试。
      if (seq === requestSeq && lastFetch.accountId === id)
        lastFetch.at = 0
    }
  }

  watch(currentAccountId, (id) => {
    // 同账号节流期内直接沿用上次的值，新挂载的组件不必等一次请求才显示。
    diamond.value = lastFetch.accountId === String(id || '') ? lastFetch.diamond : null
    void refresh()
  }, { immediate: true })

  return { diamond, refresh }
}
