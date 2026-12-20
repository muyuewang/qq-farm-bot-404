# 应用宝2扫码与自动续期：分支改动大纲

> 状态：阶段 1～6 已完成；应用宝2已接入并开放选择，默认渠道仍是旧“应用宝”。已在最新 `upstream/main` 基础上完成自动验收，并在授权环境确认真实扫码、凭据持久化与登录启动。
> 分支：`feat/appstore2-login`
> PR 基线：`upstream/main` `464ef0f3`（2026-12-20）
> 参考实现：`602832789/qq-farm-bot@3a25a4b2eb3aebeda093de13c44b9f352c92c39c`
> 编写日期：2026-12-20

## 一、目标与边界

在现有项目中新增一个可由用户主动选择的“应用宝2”扫码渠道，移植参考仓库的以下能力：

- 应用宝扫码注册连接贯穿整个授权流程，OAuth 回调只消费一次；
- 到期前只滚动 OAuth token，不提前换 `loginBuffer`、不申请游戏 Code、不重启 Worker；
- `loginBuffer` 和游戏 Code 按需获取，掉线重连优先使用已有 `loginBuffer`；
- 原生取码的会话复用、登录预算、HTTPDNS 兜底和协议错误分类；
- 滚动凭证先落盘再继续后续请求，账号级串行操作与明确失效后的停止重试。

### 1. 硬约束

1. 原有渠道 `appstore` 继续显示为“应用宝”，默认渠道保持为它，不自动迁移既有账号，也不改变既有账号的凭证。
2. 原应用宝的扫码注册方式、设备身份 Cookie、回调处理、原生取码、刷新时机、重试/续期调度、错误分类和默认行为保持不变。
3. 新功能全部收口到 `appstore2`：内部 ID 为 `appstore2`，界面显示名称为“应用宝2”。
4. 共享入口只允许新增“按 provider 分派”的可选分支。不能通过修改共享默认值、全局替换协议文件或拆分既有定时器来“顺带升级”旧应用宝。
5. 每个账号同一时间只有一个生效的微信凭据 provider。已有“应用宝”账号只有在该账号被用户明确使用“应用宝2”重新扫码时才会切换；没有自动迁移或双活。
6. 按第 1～6 步分阶段提交；每一步结束都应能独立通过类型检查、构建和对应测试。开发与自动测试期间“应用宝2”在渠道列表中保持不可选，真实扫码验收通过后开放。

### 2. 非目标

- 不借这次改动修复或重写旧应用宝，不改其他扫码渠道。
- 不照搬参考仓库的账号对象和 `wx-credential.ts` / `wx-keepalive.ts` 调度器：其字段和调度模型与本项目不同，直接运行会产生两套凭据来源和两套定时器。
- 不覆盖现有 `core/src/services/wx-login/native-protocol.ts`，不让旧渠道用上新协议实现。
- 不在本次改动中把“应用宝2”设为默认渠道，不新增设置页配置项，不改旧渠道的 `wxKickoutRelogin` 配置语义。
- 不在仓库、日志或测试夹具中写入真实 token、`loginBuffer`、设备身份或账号资源。

## 二、渠道与凭证约定

| 项目 | 原有渠道 | 新增渠道 |
| --- | --- | --- |
| 内部 ID | `appstore` | `appstore2` |
| 显示名称 | 应用宝 | **应用宝2** |
| 默认渠道 | 保持默认 | 不默认 |
| 宿主 AppID | `wxd44977328b36e647` | 沿用同一宿主 AppID |
| 凭据 provider | `appstore` | `appstore2` |
| 初始可用状态 | 保持现状（可用） | 完成前保持不可用，第 6 步验收后再开放 |

- 渠道顺序保持 `appstore` 在前，随后是 `appstore2`，再接现有其他渠道；`DEFAULT_CHANNEL` 继续是 `appstore`。前端本来就按后端返回的顺序展示渠道并默认选第一个可用项，因此不需要给“应用宝2”另做扫码弹窗。
- `WX_SCAN_CHANNEL=appstore2` 只作为开发或运维的显式 opt-in，在渠道可用后生效，不改变无环境变量时的默认值。
- 两种渠道都继续以 `openid` 作为微信身份，沿用当前 `platform + openid` 的账号判重。用“应用宝2”重扫已有账号时，会更新该账号在 `wx-credentials.json` 中对应记录的 provider；不会新建同身份账号，也不会保留旧 provider 的第二套 active 凭据。
- 凭据仍保存在现有 `wx-credentials.json`，文件结构、0600 权限和轮换/阻断机制不变，只把 `appstore2` 加入合法的 provider 集合。**`credential-store.ts` 当前会把未知 provider 归一为 `appstore`，必须在开放渠道前把 `appstore2` 加入运行时白名单，否则新凭据会被静默误记为旧应用宝。**
- 不新增账号持久化字段，不把新实现自己的内存会话或定时器状态写入账号。

## 三、并存所需的隔离设计

当前实现中有几处是所有微信渠道共享的，单在渠道表里增加一项不够：

| 共享入口 | 旧 `appstore` 保持 | 新 `appstore2` 的做法 |
| --- | --- | --- |
| 扫码会话（`WxLoginService`） | 现有 `buildOAuth` → CookieJar/设备身份 → 轮询 → `probeCallback` → `exchange` | 新渠道提供独立的会话生命周期策略：注册 guid 并保持连接、轮询校验注册、单次 OAuth 回调、结束后释放；`destroy` 释放会话 |
| 初始换 Code（`WxLoginService.issueCode`） | 继续调用当前 `native-protocol.ts` | 调用 `appstore2` 自己的原生协议与取码入口 |
| 后台换 Code（`runtime-engine.ts` 注入的 `issueCode`） | 现有调用方式不变 | 按凭据 provider 分派到 `appstore2` 实现，并传 `accountId` 让登录预算生效 |
| 刷新（`WxLoginService.refreshLoginBuffer` / `ScanChannel.refresh`） | 继续走旧刷新路径 | 新渠道支持“只滚 token”和“滚 token + 新 loginBuffer”两种显式操作；旧方法语义不变 |
| 后台保活与掉线重连（`runtime/wx-kickout-recovery.ts`） | 保持到期前 35～45 分钟、固定 5/10/20 分钟重试和旧掉线策略 | 在入口处按 provider 分派到新策略：60 秒巡检、到期前 5 分钟只滚 token、动态退避与熔断；掉线优先用 buffer |
| 错误分类（`credential-errors.ts`） | 继续使用现有判定 | 新渠道使用独立的 `recovery-policy` 分类，不替换旧分类函数 |
| 凭证（`wx-credentials.json`） | provider 仍为 `appstore` | provider 为 `appstore2`；两者共用存储设施，不共用 provider 分支 |

设计原则：

- 新模块全部放在 `appstore2` 命名空间下；共享文件只加可选能力接口和显式的 provider 分派。
- 旧分支的函数体、常量和默认值不因新增渠道而调整。任何看似“统一一下”的重构如果会改动旧 `appstore` 的执行结果，都不在本次范围。
- 同一个账号只允许一个保活/重连调度所有者；新账号走新策略，旧账号走旧策略，所有入口都先用 provider 过滤。
- 参考仓库只有单一应用宝渠道，它的 `wx-login/service.ts`、`wx-credential.ts`、`wx-keepalive.ts` 不能整体接入；要保留其算法语义，接到本项目现有的渠道、凭证库和运行引擎上。

## 四、计划改动地图

以下为实现时预计新增或修改的边界；实现中若发现更小侵入的落点，应先更新本大纲。

### 新增文件

```text
core/src/services/wx-login/appstore2/
  qr-registration.ts        # guid 注册与长连接会话，显式 release
  native-protocol.ts        # 新渠道专用取码实现（会话复用/错误识别/账号预算入口）
  httpdns.ts                # 长短链候选、直连与 IP 兜底
  login-budget.ts           # 每账号完整握手滑动窗口预算
  session-cache.ts          # 仅内存的会话缓存，按摘要+AppID 索引
  recovery-policy.ts        # 新渠道错误分级、退避与失效判定（纯函数）
  keepalive-policy.ts       # 新渠道预检时间、退避、熔断等纯策略（可按实现合并）

core/src/services/wx-login/channels/appstore2.ts  # 渠道描述、扫码会话策略、刷新能力
core/tests/appstore2-*.test.js                    # 新渠道策略与隔离测试
```

### 最小修改的共享文件

- `core/src/services/wx-login/channels/types.ts`：`ChannelId` / `CHANNEL_IDS` 增加 `appstore2`；如需要，增加可选的渠道登录策略和刷新能力字段。旧渠道不需要实现这些可选字段。
- `core/src/services/wx-login/channels/registry.ts`：导入并注册新渠道，排到 `appstore` 后面；开发阶段把它列入不可用集合，`DEFAULT_CHANNEL` 保持 `appstore`。
- `core/src/services/wx-login/types.ts`：`WxCredentialProvider` 增加 `appstore2`。
- `core/src/services/wx-login/credential-store.ts`：`SUPPORTED_PROVIDERS` 增加 `appstore2`；不改变未知 provider 对其他值的处理规则。
- `core/src/services/wx-login/service.ts`：在 `createQrSession`、`poll`、`confirm`、`issueCode`、`destroy` 入口优先检查新渠道可选策略；新增仅新渠道使用的只滚 token 能力。旧渠道仍执行原代码路径。
- `core/src/runtime/runtime-engine.ts`：把后台换 Code 的注入函数改成按 provider 分派的适配器，使新渠道收到 `accountId`；旧渠道仍调用旧函数。
- `core/src/runtime/wx-kickout-recovery.ts`：在对外入口按凭据 provider 分派新策略；旧 `appstore` 的既有时序与刷新调用保持原样。绑定、启动前换码、手动重停、删除、关闭等生命周期入口都要覆盖到新分支。
- 已有渠道/凭证测试仅做必要的列表断言更新（多了 `appstore2` 一项），同时新增断言证明旧 `appstore` 的标签、默认性和路径未变。

### 前端与文档

- 前端不需要新增扫码弹窗或渠道硬编码：渠道列表由后端 `/api/wx-login/channels` 提供，`label` 直接显示。后端加入 `appstore2` 后，下拉会自动出现“应用宝2”。
- 实施完成、开放渠道时，再按仓库约定将本大纲或最终实现说明收录到 `docs/README.md`、根 `README.md` 的“项目文档”和变更记录；大纲阶段不提前改这些公共入口，避免与并行工作冲突。

## 五、分阶段实施（1～6）

### 阶段 0：分支与大纲（本次）

- [x] 建立并切换到 `feat/appstore2-login`，基线为 `e1faea42`。
- [x] 保存本大纲。
- [x] 不修改任何业务代码，不改变当前工作区里其他人的未提交内容。

### 阶段 1：纯策略模块与单测

目标：先把不接网络的规则和状态机做扎实，不改变运行时行为。

工作：

- 在 `appstore2/` 命名空间下按参考实现语义新增 `recovery-policy`、`login-budget`、`session-cache`、`httpdns`。
- 明确各常量和输入输出，沿用参考仓库已验证的边界：错误码归类（如 `-14` / `-10` / `-101` / `-109` / `42007` / `40030` / `40188`）、10 分钟 3 次的账号预算、20 分钟且最多 64 条的进程内会话缓存、DNS 缓存 10 分钟及候选兜底顺序。
- 将参考仓库相关单测按本项目测试风格重写为固定夹具测试，不访问真实网络。
- 如计划直接复制参考仓库代码，先确认根 `LICENSE` 的 PolyForm Noncommercial 1.0.0 与本次使用/分发方式的兼容性；否则按相同语义自行实现。

完成标准：

- 新模块只被新增单测引用，不进入生产调用链。
- 现有 `native-protocol.ts`、旧渠道、旧保活和旧测试行为未变。
- core 类型检查、构建与新增单测通过。

落地记录（2026-12-20）：

- 新增 `core/src/services/wx-login/appstore2/` 下的 `recovery-policy.ts`、`login-budget.ts`、`session-cache.ts`、`httpdns.ts`。
- 新增 `appstore2-recovery-policy`、`appstore2-login-budget`、`appstore2-session-cache`、`appstore2-httpdns` 四组单测，以及 `appstore2-policy-contracts.test.js` 静态隔离契约。
- 上述模块只依赖 Node 内置模块和全局 `fetch`/`AbortController`；没有修改旧应用宝、原生取码、凭证库、运行调度或前端代码，没有新增生产调用方。
- 实测：core 类型检查、构建、改动文件 ESLint 通过；新增 5 个测试文件共 28 项通过；旧全量回归在干净检出中复核。

### 阶段 2：新渠道专用原生取码

目标：在不触碰旧取码实现的前提下，为新渠道准备好可复用的原生协议实现。

工作：

- 新增 `appstore2/native-protocol.ts`，从参考实现移植会话建立、ManualAuth、`js-login`、短链早数据以及业务拒绝优先判定的语义。
- 提供仅新渠道使用的入口，支持传入 `accountId`：缓存命中走已有会话，不扣登录预算；完整握手前才占用该账号预算。
- 缓存键只保留 `loginBuffer` 摘要和 AppID；缓存仅内存、不落盘，业务拒绝不误判成需要重建会话。
- 接入阶段 1 的预算、会话缓存和 HTTPDNS，不替换现有 `core/src/services/wx-login/native-protocol.ts`。
- 为响应解析、业务拒绝、缓存命中/失效、预算耗尽等增加纯逻辑/桩网络测试。

完成标准：

- 旧文件哈希和旧调用路径不变；只有新渠道会引用新实现。
- 无真实账号依赖的测试全部通过；类型检查、构建通过。
- 尚未通过真实扫描验证前，不在界面开放渠道。

落地记录（2026-12-20）：

- 新增 `core/src/services/wx-login/appstore2/native-protocol.ts`：独立实现 ManualAuth、`js-login` 短链取码、会话缓存与登录预算编排；导出 `getNativeWxLoginCode` 与可注入依赖的 `createNativeWxLoginGetter`，均只属于 `appstore2` 命名空间。
- 缓存命中时直接尝试短链，不扣预算、不建新会话；普通失败才失效缓存并进入预算与完整握手；`wx.login` / ManualAuth 业务拒绝不被当作会话损坏，也不被短链接入点重试吞掉。
- 保留旧 `core/src/services/wx-login/native-protocol.ts` 和旧渠道调用；未修改任何运行引擎、控制器、凭证库或前端文件，新入口没有生产调用方。
- 新增 `appstore2-native-protocol.test.js` 与 `appstore2-native-orchestration.test.js`，共 27 项离线测试；覆盖响应解析、业务拒绝优先、编码/GCM/LZ4/握手封装、ManualAuth 成功与拒绝、缓存命中/失效、预算耗尽、短链目标选择与错误传播。
- 实测新增及静态契约共 30 项通过；core 类型检查、构建和改动文件 ESLint 通过；旧全量回归在干净检出中复核。

### 阶段 3：注册“应用宝2”与新的扫码会话

目标：让用户可以选择“应用宝2”完成扫码并绑定独立的 `appstore2` 凭据。

工作：

- 新增 `appstore2/qr-registration.ts`，生成 32 位小写 hex guid，通过 `wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe` 注册；收到 PONG 后**保持连接直到授权回调结束或会话被释放**，不再沿用本项目旧应用宝收到 PONG 就断开的实现。
- 通过新渠道的会话策略调用参考仓库的二维码页/轮询/确认流程：guid 同时作 OAuth `state`、回调 `guid` Cookie 和 `Ual-Access-Guid`；轮询检查注册仍然存活；OAuth code 只确认一次，失败后不重放。
- 在创建失败、取消、过期、任务淘汰、重复确认、进程关闭等所有终止路径调用 `release()`；注意当前任务清理是按 API 请求触发的，需为长连接补齐按时间的清理，且不能拖住进程退出。
- 将参考仓库的确认结果映射为本项目现有 `ChannelCredential` / `WxCredentialSnapshot`，保留 `provider: 'appstore2'` 和宿主 AppID；不要把注册对象、Cookie 或临时 OAuth code 存进账号/凭据。
- 在渠道类型、运行时 provider 白名单与凭证库白名单中登记 `appstore2`；`label` 固定为“应用宝2”。先保留在不可用集合中。
- 给 `ScanChannel` / `WxLoginService` 增加可选的新渠道生命周期策略，入口显式分派；旧 `appstoreChannel` 对象与旧 `probeCallback` 流程保持不变。

完成标准：

- 新渠道扫码相关模拟单测覆盖：注册 PONG、连接关闭/错误/超时、未完成注册不能 poll/confirm、回调不重放、302/拒绝分支、`destroy` 释放注册。
- 历史旧应用宝的扫码测试保持通过，并新增断言：旧 `appstore` 的 label 仍为“应用宝”，`getChannel()` 默认仍返回它。
- 凭据库测试断言 `provider: 'appstore2'` 存读后不会变成 `appstore`。
- 新渠道仍不可选，直到阶段 4～5 完成并经过阶段 6。

落地记录（2026-12-20）：

- 新增 `appstore2/qr-registration.ts`（subscribe 长连接注册、PONG 后保持、幂等 release、底层连接与超时 unref）、`appstore2/qr-flow.ts`（建码、轮询、单次 OAuth 回调、UAL 签名换 loginBuffer、尽力昵称）、`appstore2/task-expiry.ts` 与 `channels/appstore2.ts`。
- `ScanChannel` 增加可选 `ChannelLoginStrategy`，`WxLoginService` 仅在 `channel.login` 存在时对 createQrSession / poll / confirm / issueCode 分派；同时支持注入渠道解析器供隔离测试。旧 `appstore` 对象、旧原生协议与后台保活文件未改。
- `appstore2` 显示名固定为“应用宝2”，排在旧“应用宝”之后，默认渠道仍是 `appstore`；注册到渠道与凭据库 provider 白名单，但仍在 `UNAVAILABLE` 中，阶段 4～5 完成前无法通过接口建码。
- 会话持有注册连接与短期 Cookie，OAuth code 在回调请求开始前清除；业务拒绝或网络失败不重放 code，回调后换 buffer 失败保留 Cookie 以便仅续接 buffer。确认成功后由服务写回现有 `WxLoginSession`/`WxCredentialSnapshot`，`provider` 保持 `appstore2`、`providerData.guid` 留存 guid，注册对象和 Cookie 不进入账号或凭据库；`destroy` 释放注册连接并清理。
- 扫码任务管理器为 `appstore2` 增加不阻塞进程退出的到期清理定时器，并在 destroy/取消/异常/淘汰路径清除；旧渠道任务无需该定时器。
- 新增 `appstore2-qr-registration.test.js`、`appstore2-qr-flow.test.js`、`appstore2-channel.test.js` 及 1 项并存静态契约，共 17 项新测试；覆盖注册 PONG/关闭/错误/超时/PING 失败、建码失败释放、轮询状态、302 直取凭据、回调不重放、换 buffer 续接、签名/重定向/跨站保护、渠道分派、凭据 provider 往返和定时器 unref。
- 实测：新增及旧应用宝相关 45 项通过；干净检出的 core 全量回归 1031 项通过；真实扫码仍待阶段 6 在用户授权环境中人工验收。

### 阶段 4：拆分“只滚 token”与“换 loginBuffer”

目标：为后台预检提供只滚令牌的路径，同时保留显式手动/需要 Code 时的完整刷新路径。

工作：

- 在新渠道中实现两条显式能力：
  - `refreshTokensOnly`：调用应用宝滚动 token 接口，拿到新的 access/refresh token 与有效期，**不请求 `loginBuffer`、不申请游戏 Code、不触碰 Worker**。
  - 完整刷新：滚动 token 后获取新的 `loginBuffer`；换 `loginBuffer` 失败时按参考实现把已轮换的新 token 作为检查点交给调用方落盘。
- 在 `ScanChannel` 可选能力与 `WxLoginService` 增加只滚 token 的新方法；现有 `refreshLoginBuffer` 调用旧 `channel.refresh` 的语义不变。对旧 `appstore` 不暴露或绝不调用新路径。
- 保持“同一账号串行”的约定，续期前先读取最新凭据，成功轮换的 token 在后续取 buffer/code 的请求发出前已写入 `wx-credentials.json`。
- 兼容参考实现的刷新端点回退顺序和错误分类，但不要用其账号对象字段替代本项目 `WxCredentialRecord`。
- 参考仓库的 35～45 分钟旧预检不在本阶段修改；只添加新的能力边界与单测。

完成标准：

- 测试证明 `refreshTokensOnly` 不会调用 `loginBuffer` 或游戏取码，完整刷新失败时仍保留轮换后的 token。
- 旧 `appstore` 仍调用原 `refresh` 链，结果语义不变。
- 新 provider 存读、阻断指纹和重新绑定行为符合现有凭证库约定。

落地记录（2026-12-20）：

- `appstore2/qr-flow.ts` 新增独立 token 刷新：`refreshAppstore2OAuthToken` 使用 `refresh_token_auth`（`pc_yyb_auth` + 登录缓冲签名 key），仅当业务码为 `-109` 时回退 `check_login`（`pc_yyb` + 空签名 key）；非 2xx、非 `-109` 与解析失败不误换端点。请求体用 camelCase `userInfo/openId/refreshToken/accessToken/loginType` 并显式携带当前账号 Cookie，避免依赖扫码进程内存。
- 新增 `refreshAppstore2TokensOnly` / `refreshAppstore2Credential`：前者只替换 access/refresh token、有效期与观测时间，保留旧 `loginBuffer`，不发换 buffer 或游戏取码请求；完整刷新先换 token，等待 `onRotated` 落盘检查点后再取新 `loginBuffer`，失败时恢复/错误对象附已轮换 token。
- `ScanChannel` 增加可选 `refreshTokensOnly`，`appstore2` 渠道同时挂载新 `refresh` 与 `refreshTokensOnly`；旧 `appstore` 无 `refreshTokensOnly`，仍走原 `requestTokenRefresh` → `ctx.onRotated` 链。`WxLoginService` 新增 `refreshOAuthToken`，复用按 provider 分派、账号锁由上层串行调用、返回前等待 `onCredentialsRefreshed`，并保留取消检查；旧 `refreshLoginBuffer` 仍调用 `channel.refresh`，只向新渠道追加 `shouldContinue/now/timeoutMs` 上下文，旧渠道忽略。
- 新渠道刷新结果仍使用现有 `WxCredentialSnapshot` / `WxCredentialRecord` 字段，不引入参考仓库账号字段；凭据 provider `appstore2` 存读、阻止后轮换解除、重新扫码绑定和交接均沿用现有存储与指纹约定。
- 新增 `appstore2-refresh.test.js` 9 项测试：覆盖 -109 回退、camel/嵌套响应、非 -109/HTTP/JSON/缺失凭据错误、只滚 token 不回换 buffer、检查点先于 buffer 请求、buffer 失败保留已轮换 token、取消后不发 buffer 请求、直接渠道错误附 `rotated`、旧应用宝不暴露新能力与新 provider 指纹/重绑。
- 新增 1 项阶段 4 静态隔离契约，本阶段共 10 项新测试。阶段相关及旧凭据回归 34 项通过；干净检出全量回归 1041 项通过。后台预检/重连调度仍在阶段 5 接入。

### 阶段 5：应用宝2的预检、重连与调度接入

目标：让新渠道账号真正使用新保活策略，同时不改变旧账号的调度。

工作：

- 新策略以参考实现为基线：每账号在运行时每分钟检查一次，对正在运行、具备 refresh token、未被标记失效的 `appstore2` 账号，在 token 剩余约 5 分钟时只滚 token（约 5 分钟是基于参考实现“官方约 4 分钟续期窗口”的工程经验，不是官方公开承诺，统一集中为常量）。
- 续期失败采用按剩余寿命的动态退避（参考为 30 秒～5 分钟、已过期 15 分钟）、每日失败上限 8 次和连续失败 3 次熔断；成功不占失败额度。明确吊销/scope 失效时停止自动重试并提示重新扫码；临时网络失败只退避。
- 掉线重连：在现有 `wxKickoutRelogin` 设置的开关/延迟/每日上限语义下，新渠道先使用保存的 `loginBuffer` 取新 Code（零 OAuth 调用）；被 `ManualAuth`/业务拒绝时才按需滚动 token 并重新取 buffer；成功后按现有方式启动 Worker。参考仓库独立的离线次数状态机不直接替换本项目设置口径。
- 在 `runtime/wx-kickout-recovery.ts` 最外层按 provider 分派：旧 `appstore` 继续现有 35～45 分钟预检、旧重试、旧刷新和旧错误判定；`appstore2` 走新策略。检查所有生命周期入口（启动重排、绑定、启动前取码、手动启停、删除、关闭）都按 provider 正确进入/退出，并保持每账号 singleflight / 账号锁。
- 保持现有设置界面和字段不变：预检常开、只滚 token；`wxKickoutRelogin` 仍控制自动重连总开关/延迟/每日上限。日志展示新渠道成功/失败状态，错误输出使用现有脱敏方式，不记录 token、buffer 或 code 原文。
- 不新增长驻的独立自动登录服务；新预检/重连只是现有运行时协调器下的按 provider 分派策略。停服时清理新定时器，不遗留会拖住退出的句柄。

完成标准：

- 新策略单测覆盖：5 分钟窗口、只滚 token 不换 buffer/Code/不重启、动态退避、每日/连续熔断、失效后停止、缓存或 token 保存失败不会误报成功、掉线 buffer 优先与被拒后的刷新、同账号并发只执行一次。
- 回归测试覆盖：`provider='appstore'` 继续走旧 35～45 分钟分支且不会进入新协议/新策略；`provider='appstore2'` 不会落入旧刷新路径；每个账号只有一组有效定时任务。
- 现有设置字段与 API 不变；旧核心/前端测试通过。

落地记录（2026-12-20）：

- 新增 `appstore2/keepalive-policy.ts` 纯策略：每分钟检查、5 分钟到期窗口、按剩余寿命动态退避（下限 30 秒/上限 5 分钟，已过期 15 分钟，未知 5 分钟）、UTC+8 自然日 8 次失败上限、连续 3 次熔断、错误分类与 `ManualAuth`/未返回 Code 的刷新判定；不访问网络、存储或运行时。
- `runtime/wx-kickout-recovery.ts` 在保活、自动连回、启动前换码、绑定、手动启停、删除、重排与停服入口按 `provider` 分派：应用宝2预检只调用 `refreshOAuthToken`，验证 token/到期/观测时间确实写入凭据缓存后才记成功并重置连续失败；保存或缓存校验失败只记失败；明确吊销/scope 失效会阻断凭据、清定时器并提示重新扫码。旧应用宝的 35～45 分钟提前量、固定重试、旧 `refreshForCode` 与旧错误分类保持原实现。
- 应用宝2预检定时器复用每账号唯一 `wx_keepalive_<id>` 槽位并 `unref`；账号锁串行化预检与完整刷新，启动前先读最新凭据；手动启动/停止、绑定重置、删除与 `shutdown` 会按新渠道语义进入/退出并取消在途结果重挂，`runtime-engine.ts` 暴露 `shutdown()` 清理恢复服务与 Worker。
- 掉线/启动前换码新增应用宝2分支：优先用最新保存的 `loginBuffer` 走新原生协议并传 `provider/accountId`；仅明确 `ManualAuth`/ticket 拒绝或未返回 Code 时调用完整刷新，token 检查点先落盘再取新 buffer，随后才取新 Code；成功沿用现有 `wxKickoutRelogin` 每日次数/连续失败/延迟设置与 Worker 启动路径，网络失败或应用侧拒绝不误触 OAuth。
- 新增 `appstore2-keepalive-policy.test.js`（7 项）、`appstore2-recovery.test.js`（16 项，含真实 `WxLoginService.refreshOAuthToken` 联动、持久化失败、熔断、重连、既有每日上限、生命周期、并发、句柄 unref 与停服清理）与 1 项阶段 5 静态契约，共 24 项新测试。阶段相关及旧恢复/启动/凭据回归全部通过；干净检出 core 全量回归 1065 项通过。渠道仍不可用，真实环境验收与开放留待阶段 6。

### 阶段 6：总体验收、开放渠道与回滚验证

目标：确认新旧两条链路独立可用，再允许真实用户选择“应用宝2”。

自动检查：

- core 类型检查、构建、全部既有单测和新增单测；
- 前端类型检查/生产构建（如共享类型或测试需要改动则执行）；
- grep/测试确认旧 `native-protocol.ts`、旧 `appstoreChannel` 的关键路径未引用任何 `appstore2` 实现，`DEFAULT_CHANNEL` 仍为 `appstore`；
- 静态检查日志和 API 响应不暴露 token/loginBuffer/OAuth code/注册对象。

人工真实环境验收（仅在用户明确授权的测试账号/环境中进行，不由自动测试或普通联调擅自执行）：

1. 打开扫码页，渠道下拉同时有“应用宝”和“应用宝2”，默认仍是“应用宝”；旧应用宝扫码路径没有变化。
2. 选择“应用宝2”，依次验证等待扫码、已扫码待确认、已授权、取消、二维码过期；取消/过期/关闭弹窗后注册长连接确实释放。
3. 扫码成功并绑定后，`wx-credentials.json` 中该账号 provider 为 `appstore2`；再次用“应用宝2”确认不会重复创建账号。
4. 在续期窗口前保持账号运行，观察只滚 token：没有新的 `loginBuffer` 请求、没有换游戏 Code、Worker 未重启；新 token 已落盘。
5. 模拟进程重启、短时网络失败、登录态被踢、`loginBuffer` 被拒等场景：能按预期恢复；令牌明确失效时停止自动重试并提示重新扫码。
6. 用旧“应用宝”重新登录另一个测试账号，确认旧渠道仍能正常使用且不会进入新调度。
7. 如环境允许，做至少一轮连续在线观察，记录续期成功/失败、重连次数、是否出现重复定时器或长连接不释放；未发现回归后再把 `appstore2` 从不可用集合移除并开放。

回滚：

- 渠道开放前，任何问题都只需丢弃新渠道代码或继续保持不可用，旧 `appstore` 不受影响。
- 已开放后若新链路异常，可将 `appstore2` 重新标记为不可用并回退提交；已用“应用宝2”绑定过的账号需用户改用旧“应用宝”重新扫码，才能完整回到旧路径；没有重扫过的旧账号无需迁移。

阶段 6 验收与收尾记录（2026-12-20）：

- 新增 [阶段 6 验收与回滚手册](appstore2-acceptance.md)：记录开放状态、自动验收结果、7 项真实环境复验清单与记录模板，以及开放后的止血和受影响账号重扫边界。
- `tools/wx-login-livecheck.cjs` 自检工具支持 `appstore2` 参数，正确输出新渠道 `provider`、脱敏后的 openid/昵称/凭据存在性、`registration.active` 状态；正常结束、失败或退出时调用 `service.destroy(session)` 释放注册长连接，不访问真实账号或农场业务。
- 新增 `core/tests/appstore2-release-gate.test.js` 6 项：渠道开放状态与默认性、渠道 API 列表仅含公开字段且未知渠道 400 拒绝、公共响应与错误文案无凭据/会话/注册对象、错误脱敏、回滚时 `provider=appstore2` 不被静默归一且旧应用宝不受影响、验收/回滚资料与自检工具契约。
- 验收通过后从 `UNAVAILABLE` 移除 `appstore2`，并更新渠道相关测试与开放说明；`DEFAULT_CHANNEL` 仍为 `appstore`，旧应用宝的协议、刷新、保活和掉线分支未改。回滚时把它放回 `UNAVAILABLE` 即可阻断新扫码。
- 在最新 `upstream/main` 的干净 PR 分支上实测：Core 类型检查/构建、全量测试 **1053/1053** 通过；Web 类型检查、测试 **248/248** 与生产构建通过；构建产物被 gitignore 忽略。公共文档入口与 `docs/CHANGELOG.md` 已同步收录。
- 真实环境已确认授权账号选择“应用宝2”扫码成功，账号日志出现 `更新账号` 与 `wx_credential_bound`，凭据以 `provider: appstore2` 持久化且自动连回就绪，随后账号切换使用新凭据并成功登录，Gateway 心跳稳定。

## 六、测试矩阵

| 范围 | 关键断言 |
| --- | --- |
| 旧渠道回归 | `appstore` 仍是“应用宝”和默认；旧扫码/取码/刷新/保活分支不被新渠道调用或改动 |
| 纯策略 | 错误码分类、退避边界、预算滑动窗口、缓存 TTL/淘汰、DNS 候选兜底 |
| 扫码会话 | 注册后的 PONG/断开/超时、轮询前活性校验、单次回调防重放、所有终止路径释放注册连接 |
| 原生取码 | 响应业务拒绝优先、缓存命中不占预算、预算耗尽不发请求、会话失效可回退重建 |
| 凭据刷新 | 只滚 token 不换 buffer/Code；轮换成功但后续失败仍保存新 token；`provider='appstore2'` 不被归一为 `appstore` |
| 保活/重连 | 到期前 5 分钟只滚 token；动态退避与熔断；失效停止；掉线 buffer 优先；单账号 singleflight；无重复定时器 |
| 人工验收 | 新渠道全状态扫码与绑定、续期、重启/掉线恢复、明确失效提示、旧渠道人工回归 |

真实网络/真实账号验收结果不写入自动单测，按验收与回滚手册中的复验清单单独记录。

## 七、主要风险与应对

1. **协议可用性不确定**：参考仓库的记录包含历史真实扫码成功，但微信/应用宝网关属于内部逆向协议，可能已变化。保持旧渠道默认可用；`appstore2` 只在真实扫码验收通过后开放，避免默认暴露未验证链路。
2. **误触旧应用宝**：共享文件中的“统一升级”最易破坏并存约束。新模块全部命名空间隔离，入口只做 provider 分派，并用旧链路回归测试锁住默认/时序/刷新路径。
3. **滚动凭证丢失**：refresh token 刷新即作废旧值；新 token 落盘必须先于后续网络请求，所有入口共享账号串行，不能并发手动续期/预检/重连。
4. **一次性 Code 重放**：OAuth code 和游戏登录 Code 都不能按“网络超时后再试一次”的方式处理；回调不重放，旧 Code 相同不得启动 Worker。
5. **WS 长连接泄漏**：新注册连接不再在 PONG 后关闭，必须覆盖任务过期、手动取消、失败、成功、淘汰和进程关闭的释放，避免拖住进程或占用连接。
6. **provider 被归一为旧渠道**：类型联合、运行时 ID 集合、`SUPPORTED_PROVIDERS`、渠道注册表和凭证存读测试要同步加入 `appstore2`；缺少任一处都可能悄悄走旧路径。
7. **参考代码与本项目模型不兼容**：只移植算法与协议；不引用参考仓库的账号 schema、`wx-credential`、`wx-keepalive` 作为运行入口。直接复制源码前确认参考仓库 PolyForm Noncommercial 许可边界。
8. **量化估算**：净开发、适配和离线测试约 5～9 人日；真实扫码、续期/重连与持续观察另约 2～4 人日；不含后续腾讯协议变动维护。耗时是估算，需以实测为准。

## 八、进度记录

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| 0 分支与大纲 | 已完成 | 本文档 |
| 1 纯策略模块与单测 | 已完成 | 4 个纯策略模块、5 个测试文件共 28 项；未接入生产 |
| 2 新渠道专用原生取码 | 已完成 | `appstore2/native-protocol.ts` 与 27 项离线测试；无生产调用方 |
| 3 应用宝2渠道与扫码会话 | 已完成 | 长连接注册、单次回调、任务释放与 provider 接入；验收通过后开放选择 |
| 4 只滚 token / 完整刷新拆分 | 已完成 | 两套刷新能力与检查点落盘；预检/重连由阶段 5 接入 |
| 5 新预检、重连与调度接入 | 已完成 | 新策略只分派 `appstore2`；旧应用宝路径不变 |
| 6 验收、开放与回滚验证 | 已完成 | 自动验收、真实环境扫码确认、开放选择、回滚手册与公共文档收尾完成 |

## 九、参考依据

参考仓库（只读分析，提交 `3a25a4b2eb3aebeda093de13c44b9f352c92c39c`）：

- [wx-login/service.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/service.ts)：扫码注册、OAuth 回调、只滚 token 与完整刷新。
- [wx-login/qr-registration.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/qr-registration.ts)：guid 注册长连接。
- [wx-login/native-protocol.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/native-protocol.ts)：原生取码、会话复用和预算入口。
- [wx-login/recovery-policy.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/recovery-policy.ts)、[login-budget.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/login-budget.ts)、[session-cache.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/session-cache.ts)、[httpdns.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-login/httpdns.ts)：规则与网络接入点。
- [wx-keepalive.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-keepalive.ts)、[wx-credential.ts](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/core/src/services/wx-credential.ts)：预检/重连/刷新策略的参考，不直接接入其账号调度。
- [docs/CHANGELOG.md](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/docs/CHANGELOG.md)：v3.23.0 保活方案、v3.58.0 登录方案及历史验证记录。
- [LICENSE](https://github.com/602832789/qq-farm-bot/blob/3a25a4b2eb3aebeda093de13c44b9f352c92c39c/LICENSE)：PolyForm Noncommercial 1.0.0。

本项目现有入口：

- `core/src/services/wx-login/channels/registry.ts`、`appstore.ts`、`types.ts`；
- `core/src/services/wx-login/service.ts`、`native-protocol.ts`、`credential-store.ts`、`credential-errors.ts`；
- `core/src/runtime/runtime-engine.ts`、`wx-kickout-recovery.ts`；
- `web/src/stores/wx-login.ts`、`web/src/components/AccountModal.vue`。
