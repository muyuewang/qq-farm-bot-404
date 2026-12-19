# 扫码登录后启动窗口误报 500 修复

## 问题现象

在 3008 实例扫码添加账号后，页面同时出现两条错误提示：

- `服务器错误 500 Internal Server Error`
- `应用错误: Request failed with status code 500`

账号实际已经添加成功并自动登录，稍后查看运行状态正常。报错只在扫码后的启动窗口出现，并非扫码失败、取 Code 失败或账号保存失败。

## 根因

扫码添加账号后，后端立即拉起账号 Worker 并返回成功，但 Worker 还需要约 0.8 秒加载配置、连接游戏并完成登录。在这段“已启动但未就绪”的窗口内，前端已经按新账号发起了需要 Worker 就绪的业务只读请求。

关键调用链：

1. `POST /api/accounts` 保存账号后调用 `startAccount()`；`core/src/runtime/data-provider.ts` 中的 `startAccount()` 在拉起 Worker 后立即返回，不等待登录完成。
2. 前端 `AccountModal` 保存完成后刷新账号列表，`currentAccountId` 切到新账号；截图背景中的“清理 (N)”对应「设置 → 账号管理」页面，`web/src/views/Settings.vue` 的 `watch(currentAccountId)` 随即执行 `loadStrategyData()`。
3. `web/src/composables/settings/useStrategySettings.ts` 的 `loadStrategyData()` 调用 `farmStore.fetchSeeds()`，请求 `GET /api/seeds`。
4. 路由进入 `ctx.provider.getSeeds()` → `callWorkerApi(accountId, 'getSeeds', true)` → `core/src/core/worker-api.ts` 的 `WorkerApiDispatcher.handle()`；此时 `isReady()` 为 `false`，抛出 `账号未连接`。
5. `core/src/controllers/admin/middleware.ts` 的 `handleApiError()` 原先只把 `账号未运行`、`API Timeout` 当作软错误，其余异常统一 `res.status(500)`，因此返回：

   ```json
   HTTP 500
   {"ok":false,"error":"账号未连接"}
   ```
6. `web/src/api/index.ts` 的 Axios 响应拦截器看到 5xx，弹出第一条提示“服务器错误 500 Internal Server Error”。
7. `web/src/stores/farm.ts` 的 `fetchSeeds()` 当时只有请求逻辑，没有 `catch`；Promise 拒绝从 `loadStrategyData()` 冒泡回 `Settings.vue` 的 async watcher，被 Vue 捕获后进入 `web/src/main.ts` 的 `app.config.errorHandler`，再弹出“应用错误: Request failed with status code 500”。

同一个启动窗口也会影响 Dashboard 农场面板：`FarmPanel.refresh()` 只要看到 `acc.running === true` 就请求土地和农田数据，而 `acc.running` 在 Worker 存在时就为真，早于游戏登录完成；因此 `GET /api/lands` 也会命中相同机制。

### 现场证据

- 3008 容器日志：23:36:35.662 开始启动新账号，23:36:36.467 登录成功，窗口约 0.8 秒。
- 账号记录和运行状态最终均正常，说明不是扫码或保存链路失败。
- 用编译后的 `WorkerApiDispatcher` + `handleApiError` 做最小复现：Worker `isReady()` 为 `false` 时返回 `{"ok":false,"error":"账号未连接"}`，经原 `handleApiError` 映射为 HTTP 500。
- 3008 部署目录中对应的前后端文件与本地排查时一致。

## 修复方案

### 后端：把账号未就绪识别为预期业务状态

修改 `core/src/controllers/admin/middleware.ts`：

- 将 `账号未运行`、`账号未连接`、`账号已离线`、`账号连接已断开`、`连接未打开`、`账号尚未登录` 统一归入软运行时错误。
- 支持带后缀的连接错误（如 `连接未打开: FarmService.GetAllLands`、`账号尚未登录: ...`）。
- `API Timeout`、`Request Timeout` 同样按软错误返回。
- 软错误返回 HTTP 200 和 `{ ok: false, error }`，由前端按业务失败处理，不再伪装成 500 Internal Server Error。
- 真正未知的异常仍返回 HTTP 500，不吞掉程序错误。

### 前端：避免临时读取失败冒泡成全局错误

修改 `web/src/stores/farm.ts`：

- `fetchSeeds()` 增加 `try/catch`，失败时记录控制台错误并保留已有种子列表，不向 watcher 抛出 Promise 拒绝。
- `fetchLands()` 同样增加 `catch`，启动窗口或临时失败时保留已有土地数据。
- 后端软错误生效后，启动窗口内的 `/api/seeds`、`/api/lands` 返回 `ok: false`，前端不再显示错误提示；连接稳定后的后续刷新会正常填入数据。

## 回归测试

- 新增 `core/tests/admin-api-error-handling.test.js`：断言未就绪/离线类错误全部返回 200 且 `ok === false`，真正的 `TypeError` 等未知异常仍返回 500。
- 新增 `web/tests/farm-store-startup.test.mjs`：模拟扫码后 Worker 尚未就绪时 `/api/seeds`、`/api/lands` 返回 500，断言 `fetchSeeds()` / `fetchLands()` 不会 reject；并验证连接就绪后种子与农田数据正常写入。
- 原有 `core/tests/worker-api-dispatcher.test.js` 继续校验未就绪 Worker 返回的错误形状。

## 验证记录

以下命令已在本地通过：

```bash
pnpm -C core build:ts
node --test core/tests/admin-api-error-handling.test.js core/tests/worker-api-dispatcher.test.js
node --test web/tests/farm-store-startup.test.mjs
pnpm -C web typecheck
pnpm -C web build
```

结果：Core 目标测试 9/9 通过，Web 新增回归测试 2/2 通过，Web 类型检查和生产构建通过。

## 部署与验收

本次改动已提交到本地 `main`，尚未重新部署 3008；3008 当前仍运行旧镜像。重新部署会重启容器并中断当前在线账号，微信登录 Code 为一次性凭据，更新后通常需要重新扫码，因此部署需另行确认。

部署后人工验收：

1. 打开「设置 → 账号管理」，用微信扫码添加账号。
2. 观察扫码成功后的启动阶段不再出现两条 500 提示；账号能正常自动启动并完成登录。
3. 重新进入账号设置或刷新页面，确认种子/策略预览与账号设置正常加载。
4. 在 Dashboard 农场面板重新登录一个账号，确认 `/api/seeds`、`/api/lands` 在启动窗口内不再返回 500；真实的其他服务端错误仍只给出一次正常错误提示。
