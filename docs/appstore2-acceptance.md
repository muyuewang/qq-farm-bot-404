# 应用宝2扫码与自动续期：阶段 6 验收与回滚手册

> 状态（2026-12-20）：应用宝2已实现并开放选择，默认渠道仍是旧应用宝。真实环境已确认扫码绑定、`provider=appstore2` 持久化、自动连回就绪与账号登录启动；自动测试覆盖令牌续期、掉线重连、明确吊销与生命周期清理。

## 一、当前开放状态与隔离边界

- 渠道注册表中 `UNAVAILABLE` 为 `['qbbrowser', 'pcmgr']`，`appstore2` 可选：`GET /api/wx-login/channels` 返回 `available: true`，可从 Web 面板选择“应用宝2”扫码；未知渠道仍由 `POST /api/wx-login/tasks` 返回 400。
- 默认渠道仍是 `appstore`（显示名“应用宝”）；旧应用宝的扫码、原生取码、刷新、35～45 分钟预检和掉线分支保持原实现。
- 前端无需改代码：下拉列表来自后端 `/api/wx-login/channels`；应用宝2开放后与“应用宝”一起可选，默认仍选中排在首个可用项的“应用宝”。
- 新渠道只对主动选择“应用宝2”的账号生效；已绑定账号的 `provider: 'appstore2'` 独立持久化，不会被静默归一成旧应用宝。
- 自动测试全部使用固定响应或假网络，不连接真实微信/应用宝或真实农场账号；真实验收只在用户明确授权的账号与环境中进行。

## 二、自动验收记录

以下为在 `upstream/main`（`464ef0f3`）之上的干净 PR 分支执行的离线检查，不含真实账号操作：

| 检查项 | 结果 |
| --- | --- |
| Core 类型检查 `tsc -p tsconfig.json --noEmit` | 通过 |
| Core 构建 `tsc -p tsconfig.json` | 通过 |
| Core 全量测试 `node --test 'tests/*.test.js'` | 1053/1053 通过 |
| 改动文件 ESLint 与自检工具 `node --check` | 通过 |
| Web 类型检查 `vue-tsc -b` | 通过 |
| Web 测试 `node --test 'tests/*.test.mjs'` | 248/248 通过 |
| Web 生产构建 `vite build` | 通过 |
| 旧渠道隔离静态契约 | 旧 `appstore` 仍为默认；旧 `native-protocol.ts`、旧 `appstore.ts` 不含 `appstore2` 实现引用 |
| 开放状态与 API 字段 | `/api/wx-login/channels` 返回应用宝2 `available:true` 且仅含渠道公开字段；未知渠道被 400 拒绝；测试不创建真实扫码任务 |
| 日志/错误脱敏静态与单测 | 权限令牌、登录缓冲、Bearer 值被脱敏；上游业务响应错误只保留数字码，不回显报文正文、Cookie、OAuth code 或注册对象 |
| 回滚数据边界 | `provider: 'appstore2'` 存读后仍为 `appstore2`，不会被静默归一成旧渠道；旧 `appstore` 记录保持原样 |

自动测试覆盖的核心边界：5 分钟到期窗口、只滚 token 不换 buffer/Code/不重启 Worker、动态退避与 3 次连续熔断/每日 8 次失败上限、明确吊销停止并提示重扫、持久化失败不误报成功、掉线 buffer 优先、被拒后的完整刷新顺序、singleflight/账号锁、既有 `wxKickoutRelogin` 延迟/每日上限、生命周期清理与句柄 `unref`。

## 三、真实环境验收与复验清单

### 准备

- 使用**明确授权**的测试账号和测试环境，避免在正在挂机的主账号上首次验收；不要记录或粘贴 token、loginBuffer、OAuth code 或完整 Cookie 到验收报告。
- 如需留存回滚点，先停止服务并备份 `core/data/accounts.json` 与 `core/data/wx-credentials.json`（实际数据目录可由 `core/config/runtime-paths`/环境配置决定；文件含凭据，备份需保密）。
- 构建后端：在仓库根目录执行 `core` 的 TypeScript 构建（例如 `npm --prefix core run build` 或仓库既有构建流程）。不要只运行旧 `dist`。
- 自检工具只做真实扫码登录自检，不执行农场种植/交易等业务操作。用户可手动运行：

  ```bash
  node tools/wx-login-livecheck.cjs appstore2 150
  ```

  工具会打开本地二维码页面，只输出脱敏的渠道、guid/state 摘要、凭据存在性、昵称和注册连接状态；结束或异常退出时调用 `service.destroy` 释放注册长连接。真实验收也可以直接通过 Web 面板扫码页完成。

### 复验清单

每一项记录“通过/失败 + 时间 + 脱敏证据”；有任一项失败时按下方回滚步骤处理，修复后重跑全部相关项。

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| 1 | 打开扫码页查看渠道下拉 | 同时看到“应用宝”和“应用宝2”，默认仍为“应用宝”；旧应用宝扫码页面和流程无变化 |
| 2 | 选择“应用宝2”获取二维码；验证等待扫码、已扫码待确认、已授权、取消、二维码过期；取消/过期/关闭弹窗后再取码前等待超过任务 TTL 并尝试退出服务 | 各状态文案/流转正确；取消、过期、关闭弹窗、成功绑定及超时清理后注册长连接均释放，无残留连接或拖住进程退出的句柄 |
| 3 | 完成一次“应用宝2”扫码；检查 `wx-credentials.json` 中该测试账号记录，并再次用“应用宝2”确认 | 绑定后记录 `provider` 为 `appstore2`，保留 `providerData.guid`、宿主 AppID 与 token/buffer；同一微信身份重复确认不会新增重复账号，凭据交接成功且无敏感内容泄漏到前端响应/日志 |
| 4 | 保持新账号在线，等待 token 进入到期前约 5 分钟窗口，观察预检日志与账号状态 | 日志出现 `auto_code_preflight`；只发 token 刷新请求，没有新的 `loginBuffer` 获取请求、没有游戏 Code 请求、Worker 未重启；新 access/refresh token 与到期时间落盘，`loginBuffer` 保持旧值 |
| 5 | 做短时断网/请求失败、模拟进程重启、踢下线/`loginBuffer` 被业务拒绝、令牌明确失效（如 `-109`/`40188`）等场景（按测试环境可控方式） | 临时失败只按寿命退避、不误判失效；重启后恢复；掉线先用保存的 `loginBuffer` 换新 Code，被 `ManualAuth` 拒绝才滚动 token并换新 buffer，成功后再启动 Worker；明确吊销时阻断凭据、停止自动重试并提示重新扫码 |
| 6 | 用旧“应用宝”另登一个测试账号，观察其扫码、预检与掉线恢复 | 旧应用宝可正常使用，默认渠道仍是应用宝；日志/状态显示旧链路，不出现应用宝2预检或新原生协议调度 |
| 7 | 条件允许时让新旧账号连续在线观察至少数小时（含一次跨日） | 记录续期成功/失败、掉线重连次数、每日失败计数与连续失败熔断；不出现重复定时器、重复换码、长连接不释放、旧账号被新渠道影响或持久化写入失败被误报成功 |

### 人工验收记录模板

```text
验收人：
日期/时区：
环境（部署方式/分支提交）：
授权测试账号数量（不要填写 openid/token）：

[ ] 1 渠道展示与旧默认
[ ] 2 应用宝2 全状态与连接释放
[ ] 3 绑定 provider=appstore2 与重复确认
[ ] 4 5 分钟窗口只滚 token、不换 buffer/Code、不重启
[ ] 5 重启/网络失败/踢下线/明确吊销恢复
[ ] 6 旧应用宝回归
[ ] 7 连续观察（时长与次数）

结论：通过 / 未通过
脱敏证据与备注：
```

### 已记录的真实环境结果

2026-12-20 在明确授权的测试环境完成了一次真实扫码验收：

- 账号日志出现 `更新账号` 与 `wx_credential_bound`，`wx-credentials.json` 中该账号仅保留一条 `provider: appstore2` 凭据，`bound=true`、`credentialReady=true`、`blocked=false`，包含有效格式的 `guid`、宿主 AppID、refresh/access token 与旧 loginBuffer。
- 自动连回状态为 `autoReconnect=true`，随后账号成功启动并登录，Gateway 心跳与自动化请求正常；容器健康检查通过。
- 日志中的 TSDK 宿主能力限制、已领取奖励和瞬时请求排队属于非阻断警告；重启前旧 Code 的 `ws_400` 在重新扫码后不再出现。
- 未记录或公开 token、loginBuffer、OAuth code、完整 Cookie 或管理凭据原文。

长周期续期、断网/踢下线/明确吊销等场景仍按上表的可控测试方式复验，并由自动测试锁定分支逻辑。

## 四、开放状态与发布检查

1. 当前 `core/src/services/wx-login/channels/registry.ts` 的 `UNAVAILABLE` 为 `['qbbrowser', 'pcmgr']`，`DEFAULT_CHANNEL` 仍为 `appstore`，渠道顺序不变。
2. 发布前重新执行 Core 类型检查/构建/全量测试、Web 类型检查/测试/生产构建，并确认公共响应与日志脱敏测试通过。
3. 新渠道只做显式选择；不自动迁移旧账号、不改变旧应用宝的协议、定时或默认行为。
4. 若发布后发现阻断问题，按下一节止血；验收通过与回滚记录随发布更新。

## 五、回滚步骤

1. **立即止血**：把 `'appstore2'` 放回 `UNAVAILABLE`，将渠道可用性相关测试改回不可用断言，重新构建部署。`GET /api/wx-login/channels` 随后返回 `available:false`，`POST /api/wx-login/tasks` 对应用宝2返回 400，前端置灰不可选择。
2. **旧账号不受影响**：未使用应用宝2重新扫码的账号仍是 `provider: 'appstore'`，默认渠道仍为旧“应用宝”，无需迁移或重扫；旧扫码/刷新/保活代码从未调用新协议。
3. **已绑定应用宝2的账号**：本地记录仍是 `provider: 'appstore2'`，不会被静默归一成旧渠道。软回滚只阻断新扫码；若需完整回到旧路径，应停止受影响账号并让用户改用旧“应用宝”重新扫码，使该微信身份重新绑定旧渠道凭据（旧记录 `provider` 会更新为 `appstore`，不保留第二套 active 凭据）。在完成重扫前，这些账号的现有凭据仍可能按应用宝2预检/连回策略运行，因此若怀疑新链路导致异常，应先停用这些账号的自动启动/运行并保留凭据备份。
4. **代码回退**：可回退本分支的开放提交；若整条新链路需要停用，再回退相关实现提交。回退前如已发生 token 轮换，只保留已落盘的新 token 记录并避免重复使用旧 refresh token。
5. **回滚后验证**：确认渠道列表只有旧渠道可选、默认应用宝、旧账号可正常扫码启动/续期；受影响账号用旧应用宝重新扫码后 `wx-credentials.json` 中 provider 回到 `appstore`，再恢复自动运行。

触发回滚的典型条件：应用宝2绑定后持续被网关拒绝且无有效续期、重复创建账号或凭据 provider 错误、旧渠道被新调度影响、Worker 反复重启/定时器重复、长连接无法释放或日志/API 泄漏凭据。

## 六、关联资料

- [分阶段实现大纲](appstore2-implementation-outline.md)
- [微信连接适配与掉线诊断](wechat-connection.md)
- [真实扫码自检工具](../tools/wx-login-livecheck.cjs)
