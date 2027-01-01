type Scope = 'bag' | 'poll' | 'full'
// false 表示本轮未能读取，不再继续请求后续服务。
type Read = (accountId: string) => Promise<void | boolean>

// 连接建立、操作变化和定时器共用一轮读取。较大的范围只补尚未执行的步骤，不重复拉背包。
export function createDashboardRefresh(options: {
  activeAccount: () => string
  paused: () => boolean
  bag: Read
  diamond: Read
  illustrated: Read
}) {
  let disposed = false
  let pendingBookFor = ''
  let current: { account: string, scope: Scope, promise: Promise<void> } | undefined

  function cancel() {
    current = undefined
  }

  function dispose() {
    disposed = true
    cancel()
  }

  function refresh(scope: Scope) {
    if (disposed)
      return Promise.resolve()
    const account = options.activeAccount()
    if (!account)
      return Promise.resolve()

    // 首屏在背包或余额步骤让路时，下一次正常轮询补查图鉴，不在操作推送中追赶。
    if (scope === 'full' && (current?.account !== account || current.scope !== 'full'))
      pendingBookFor = account
    if (options.paused())
      return Promise.resolve()

    if (current?.account === account) {
      if (scope === 'full' || (scope === 'poll' && current.scope === 'bag'))
        current.scope = scope
      return current.promise
    }

    const round = { account, scope, promise: Promise.resolve() }
    current = round
    const active = () => current === round && options.activeAccount() === account && !options.paused()
    round.promise = Promise.resolve().then(async () => {
      if (!active() || await options.bag(account) === false)
        return
      if (!active() || round.scope === 'bag' || await options.diamond(account) === false)
        return
      if (active() && pendingBookFor === account) {
        pendingBookFor = ''
        await options.illustrated(account)
      }
    }).finally(() => {
      if (current === round)
        current = undefined
    })
    return round.promise
  }

  return { refresh, cancel, dispose }
}
