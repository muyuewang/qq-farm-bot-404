# 微信连接适配与掉线诊断

## 2026-12-15 应用宝 / 手游助手回调 403 `-107`：设备身份改为本机导入

上一版把 403 归因为“缺 guid 激活”，但实测随机 guid + 订阅网关注册仍会 `403 / -107 RC_NO_AUTH_ERR`。抓包复核后确认真正的前置条件：回调必须携带官方客户端在 `qrconnect` 之前就存在的整套 `qq.com` 设备 Cookie（`guid` / `yybClient-id` / `qimei36` / `_qimei_*` / `nutty_uuid` / `pgv_pvid` 等），且应用宝的 OAuth `state` 必须等于该 Cookie 的 `guid`。

- 新增 `channels/device-identity.ts`：从 `core/data/wx-device-identity.json` 读设备身份（`WX_DEVICE_IDENTITY_FILE` 可覆盖路径）；无文件时随机生成并落盘，同一安装复用同一身份。文件含指纹，已在 `.gitignore`（`core/data/`）里，不入库、不打印。
- 新增 `tools/wx-import-identity.cjs <har...>`：从用户自己抓的官方客户端 HAR 提取上述 Cookie 写入身份文件；仓库不内置任何真实指纹。
- 新增 `channels/callback-probe.ts`：回调按 `app-official → web-minimal → web-referer → app-official-follow → web-no-state` 多形态探测，每次尝试都从同一份会话身份 Cookie 出发；诊断日志只记 Cookie 名与响应片段，不记值。
- 抓包对齐的形态修正：完整 CEF UA（应用宝 `...YYBAppClient/5.10.8100.6910...`、手游助手 `...SYZSAppClient/6.10.7110.578...`）；二维码页 Referer 为宿主首页，回调/轮询 Referer 为微信授权页；回调不再发 `Ual-Access-*`；手游助手 `state` 改为 `(Math.random()*100).toFixed(14)`；轮询改 `lp.open.weixin.qq.com`，`last=404` 只在上一轮为「已扫未确认」时携带。
- `service.ts`：扫码会话注入设备 Cookie 并保存渠道请求头；`-107` 转成「设备身份未通过校验，先运行 `tools/wx-import-identity.cjs`」，其它回调失败补 HTTP 状态与缺失字段。
- 自检：`node tools/wx-login-livecheck.cjs appstore 150`（真实扫码，日志只打脱敏指纹）。

## 2026-12-12 应用宝扫码链路修复（重新启用为默认渠道）

此前 `pcyyb_oauth` 统一返回 `403 / -107`，被判定为授权入口关闭。逐项核对后确认 403 来自该 handler 的授权分支校验，缺任意一项即拒绝：

1. **guid 激活**：扫码前须连 `wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe`（wss 主机是 `yybadaccessuse`，比 HTTP 接口域 `yybadaccess.3g.qq.com` 多一个 `use`），发 WebSocket PING 控制帧（opcode `0x09`，负载 `{"guid":"<guid>","type":2}`）并等到 PONG（opcode `0x0a`）；guid 为 32 位小写十六进制。
2. **state 与 Cookie 一致**：`qrconnect` 与 `pcyyb_oauth` 的 `state` 必须等于请求携带的 `Cookie: guid`。
3. **客户端 UA**：`YYBAppClient/5.10.8200.6949`。
4. **Referer**：OAuth 回调需带 `Referer: https://open.weixin.qq.com/`。
5. **scope Cookie 引号**：回调 `Set-Cookie: scope="snsapi_login,…"` 外层带双引号，解析时先去掉。

实现落点：

- 新增 `channels/ws.ts`：极简原生 TLS WebSocket（握手 + 单帧 + 等应答即断开），只服务扫码会话激活。
- `channels/appstore.ts`：`newAppStoreGuid()` + `registerAppStoreGuid()`（测试可经 `guidRegistrar.current` 注入桩）；`buildOAuth` 改为异步，先注册 guid 再生成 OAuth 地址，`state` 即 guid；`exchange` 把 guid 写入会话 Cookie 并带桌面 UA 与微信 Referer，`providerData.guid` 随凭据留痕。
- `channels/types.ts`：`ScanChannel.buildOAuth` 允许返回 Promise；`service.ts` 用 `await` 取 spec，并把「未收到 PONG」「state 校验失败」转成可操作提示。
- `channels/http.ts`：`CookieJar.absorb` 对带双引号的 cookie 值先去引号再入库。
- `registry.ts`：应用宝移出停用集合并设为默认，下拉顺序改为「应用宝 → 腾讯手游助手 → 雷电模拟器 → QQ 浏览器 → 腾讯电脑管家」；QQ 浏览器与腾讯电脑管家维持停用。
- 渠道失败不再用「入口已关闭」的固定文案，改按阶段与错误形态给出提示。

## 2026-12-11 扫码渠道改为多渠道

- 应用宝 `pcyyb_oauth` 对任何 code 都返回 `HTTP 403 / -107`，扫码确认阶段必然失败；但 `pcyyb_get_wx_login_buffer_auth` 仍正常（正确签名 + 假 openid 返回 `-101 / 40001`），说明只是“扫码授权入口”被关，不是整条取码链路被封。
- `core/src/services/wx-login/channels/` 新增渠道层：`buildOAuth()` 生成扫码入口，`exchange()` 把 code 换成 `loginBuffer`，`refresh()` 滚动长凭据。二维码轮询、MMTLS 取码仍复用原实现（`native-protocol.ts` 已按 `loginBuffer` 字段 3 使用宿主 AppID）。
- 已接入五个渠道：应用宝（保留，默认标记不可用）、腾讯手游助手（默认）、QQ 浏览器、雷电模拟器、腾讯电脑管家。默认渠道可用环境变量 `WX_SCAN_CHANNEL` 覆盖，扫码弹窗也可手动切换。
- 2026-12-11 真实扫码验收：**腾讯手游助手、雷电模拟器可用**；应用宝 403、QQ 浏览器授权失败、电脑管家真实凭据链路失败。三者统一在 `registry.ts` 的 `UNAVAILABLE` 里标记，`GET /api/wx-login/channels` 返回 `available:false`，`POST /api/wx-login/tasks` 对失效渠道直接 400，避免绕过界面置灰取一个必然失败的二维码。下拉顺序：腾讯手游助手 → 雷电模拟器 → 应用宝 → QQ 浏览器 → 腾讯电脑管家。
- 凭据记录新增 `provider` / `hostAppId` / `providerData`（管家 `accountId/loginkey/clientGuid`、浏览器 `unionid` 等）。旧记录没有 `provider` 时按应用宝处理，不需要迁移。
- 自动连回按渠道能力分派：手游助手走 `/v3/syzs_refresh_token` + `check_login`，QQ 浏览器走 PBProxy `RefreshToken`，管家走 `20042` 轮换 `loginkey`；雷电没有刷新接口，`describe().autoReconnect` 为 false，被踢后只提示重新扫码，不排程重试。
- 雷电只签发票据、不回传微信身份，`openid` 由票据摘要派生（`ld:<16 hex>`），重扫会视为新账号；它也不参与自动连回。
- 扫码接口新增 `GET /api/wx-login/channels`；`POST /api/wx-login/tasks` 接受 `channel`，响应带 `channel` / `channel_label` / `can_refresh`。

## 2026-11-26 微信被踢自动连回

- 微信扫码确认后，后端把可续期的 `loginBuffer` / `refreshtoken` / `accesstoken` 写入 `data/wx-credentials.json`（文件 0600）；前端和 `accounts.json` 仍只接触一次性 Code。未绑定长凭据的旧账号仍按现有 Code 正常启动（含服务重启自动恢复与手动启动），只是自动连回不可用；重新扫码一次即可启用，凭据交接会校验 `refreshtoken`，缺它不会误报“已就绪”。
- 收到 `KickoutNotify` 或 WS 400 登录失效时先停止账号，再按 5 分钟 → 30 分钟 → 1 小时 → 3 小时递增退避排程；等待期只滚动长凭据，到点用新 `loginBuffer` 签发全新 Code、更新账号并启动 Worker，绝不重放旧 Code。自定义延迟、有效期和每日上限可在“设置 → 推送提醒 → 推送内容 → 下线”配置。
- 手动启停、删除账号、重新扫码、关闭开关都会取消排程；关闭开关还会取消已经发出请求的在途恢复，但不会停止长凭据保活，微信授权明确失效时阻断自动连回并要求重新扫码。普通 `ws_close` / `heartbeat_timeout` 仍按原策略停止，不触发自动连回，避免网络抖动导致反复顶号。
- 账号启停状态持久化到 `accounts.json` 的 `autoStart`。手动停止会关闭自动恢复；服务重启后按该状态自动启动。已绑定可复用凭据的微信账号在手动启动、重启和自动恢复前都会先用保存的长凭据换取全新 Code，不重放旧 Code；准备失败不会把账号误标记为自动启动。旧账号缺少该字段时默认视为未启用，与引入该字段前「重启不自动拉起账号」的行为一致；手动启动成功一次后才参与重启恢复。
- 恢复预算与失败计数只保存在内存，进程重启会清零；重新开启不会补回被取消的排程。systemd 部署应通过 unit 的 `ExecStartPre` 在启动前构建核心 TS，避免重启后加载旧的 `core/dist`；手动部署使用 `pnpm -C core test` 等先构建的入口。
- 恢复排程、成功、失败、熔断和凭据状态通过账号日志及 `/api/settings/wx-reconnect/status` 展示；响应和日志不包含 Code、Token 或 `loginBuffer` 原文。

## 2026-11-02 双端分别更新

QQ 抓包确认 `1.16.1.6_20261028`、TSDK `v3.9.0.1793452320`。微信启动后下载第 78 版官方包，配置资源明确为 `version=1.16.1.6`、`proto=20261028`，微信 WeChatAppEx 小程序界面也显示 `1.16.1.6`；微信默认版本单独更新为 `1.16.1.6_20261028`。

微信 TSDK 更新为 `v3.9.0.1793451777`，WASM 161,112 bytes，SHA-256 `0b7e8717f8c8c0f5c61da0c67e169b3f4df9d07f9d37a95a4af3e392db82900f`。二进制来自第 78 版微信包，与 QQ 分开维护；导入、导出兼容，独立运行时初始化及多种长度合成请求体加解密往返通过。

当前提供的协议会话仍只有 QQ 连接，未捕获此次微信的 PlayerLogin / Heartbeat；界面版本与官方包校验不能代替微信在线初始化凭据及真实网关协议的逐字节比对。已保留这个验证边界，不修改宿主自检结果或 ACEVM 的未支持状态。

## 2026-11-01 游戏与 SDK 复核

QQ、微信的官方 PlayerLogin 和 Heartbeat 均为 `1.16.0.5_20261028`。微信第 77 版官方包使用独立 TSDK `v3.9.0.1793442738`、161,072 bytes 的 `tsdk-wx.wasm`，SHA-256 为 `3d564429885ecb2a73f13860c12eb91f17802f49335cbc2aed9cd01c26257a1c`；QQ 使用 `v3.9.0.1793443245`，两端构建分别更新。

微信宿主 App ID、debug=`2` 和固定表核对一致；同组合成输入下的 119 字节初始化凭据与官方 JS 完全一致。同一实际设备输入下仍有 1 字节差异，保留现有宿主能力缺失状态及 ACEVM 失败返回值，不修改自检结果。协议往返、共享配置和验证边界见 [本次更新记录](collections-20261101.md#微信独立复核)。


## 2026-10-22 版本与资源更新

官方 QQ 与微信的握手、登录及心跳均核对为 `1.15.1.4_20261001`；两端仍独立维护默认值、更新时间、自定义配置和连接快照。

微信采用独立 TSDK `v3.9.0.1792565883`，WASM 大小 161,135 bytes，SHA-256 为 `9c8b1ca061d8e122dd902ff651755d9d2f2006fdf5483765bffd9b9c10aee6ad`。QQ 同步到 `v3.9.0.1792566360`，不共用微信 WASM。

微信设备平台文本按官方格式转成小写，调试枚举仍为 `2`。环境探测接口及 ACEVM 尚未在 Node.js 中完整实现，缺失能力不会报告为通过。资源更新不能据此视为掉线问题已解决。

构建哈希、配置变化与边界详见 [游戏版本与资源对齐](game-update-20261022.md)。以下为历史连接与诊断记录。


## 2026-10-20 微信 1.15 复核

Windows 微信实机的 `platform=wx` 握手、PlayerLoginRequest、HeartbeatRequest 均为 `1.15.0.2_20261001`。微信已采用 `PlayerLogin → PlayerSceneLogin(global_scene_id=1)`；确认农场场景回包完整后才启动自动化。1.14 等历史版本仍使用旧 Login。

QQ 与微信现在分别保存版本：原 `clientVersion` / `clientVersionUpdatedAt` 仅用于 QQ，新增 `wxClientVersion` / `wxClientVersionUpdatedAt` 用于微信。两者目前恰好同为 `1.15.0.2_20261001`，独立维护默认值、更新时间和自定义覆盖。旧配置迁移时不会把 QQ 自定义值复制给微信；旧面板未提交微信字段时保留已保存的微信值。

系统设置提供两个版本输入框。每个账号按自身平台启动 Worker，并独立选择 App ID、设备字段、登录渠道和 WASM；系统的默认平台不会覆盖已登记账号的平台。配置快照传递两个版本及设备设置。连接创建时固定本次版本，握手、登录及心跳复用该值；保存或重置连接设置不再重启在线账号，新的连接参数在取得新 Code 登录时生效。

微信 TSDK 独立更新为 `v3.9.0.1792070005`，大小 161,133 bytes，SHA-256 为 `1a9416db8b328e8957a079c583ffc5fc7e48d6af8c45aa40d9969dd68157beca`。来源为本次微信缓存包内的 `tsdk/tsdk.wasm`，不是 QQ 的 `v3.9.0.1792070537`。磁盘资源加载后记录实际 WASM 路径及 SHA-256，便于核对 Docker、编译版和 pkg 是否加载正确资源。

约 4 分钟官方样本内，Heartbeat 9/9、AntiData 19/19，其中 1 次 AntiData 非空，无 Kickout 或非零网关错误码。新微信 WASM 初始化及 48 条非空请求体解密后重新加密的字节比较通过。样本只用于协议与资源核对，不是机器人长时间在线保证。

微信渠道仍为 `other`，QQ 为 `other-qq`。新登录体包含 `share_key=""`、`game_scene_id=1`；历史 Login 的字段存在性保持原样。微信本次入口 scene_id 为 1005，但它随入口变化，单独 Code 没有启动上下文时继续省略。不得套用 QQ 的 1234567，也不得硬编码某台设备的内存和标识。

微信官方宿主从微信 API 获取 `model;platform;system;brand;`、`wx.env.USER_DATA_PATH` 和 enableDebug；Node 宿主仍有设备、目录等替代实现，本次不冒充已获得这些实际值，不改用 QQ 固定参数。非空 AntiData 在新 WASM 的离线回放仍触发未实现的 ACEVM 调用；返回 0 表示任务执行失败。仅升级版本、登录流程和 WASM 不代表补齐 ACEVM 或修复所有掉线原因。

QQ/微信网络层的心跳无入站时长、请求等待与会话时长使用单调时钟，避免系统校时误判；WebSocket 握手增加 20 秒超时。心跳频率、连续失败阈值和一次性 Code 不重放规则保持不变。

## 2026-09-25 历史样本

Windows 微信真实样本（2026-09-25）确认：客户端为 `1.14.2.13_20260922`，TSDK 为 `v3.9.0.1790237209`，登录渠道为 `other`。约 12 分钟内有 28 组心跳与 43 组 AntiData 往返，没有 Kickout；这不是超过三小时的稳定性结论。

## 平台适配

- 账号为 wx/wechat 时，握手、登录和 Heartbeat 统一选择独立的微信版本；QQ 使用自己的版本。两端各自的自定义覆盖不互相影响，QQ 完整初始化凭据向量保持不变。
- 微信 Login 使用渠道 `other`，从设备配置读取 network、memory 和 device_id。没有小游戏启动上下文时省略 scene_id，不套用本次样本的入口值。
- 微信独立加载 `core/src/utils/tsdk-wx.wasm`，QQ 继续加载 `tsdk.wasm`。两者分别校验 SHA-256，容器与 pkg 资源清单均包含微信 WASM。
- 微信当前 WASM SHA-256 见本页 2026-10-20 复核；QQ 当前构建与校验值见 [TSDK 运行约定](tsdk-runtime.md)。
- ACE 请求按运行实例隔离：停止后到达的旧响应不再进入新实例，也不重置新实例的请求状态。5 秒处理周期、25 秒心跳及各分支调度策略保持原有设计。

## 已知能力边界

QQ 和微信官方包均包含 ACEVM，已捕获的两端动态任务内容相同。真实服务端非空 AntiData 在旧、新 WASM 离线回放时，均触发 `imports.a.e`。正式 Node 宿主仍未执行该任务；返回值 `0` 表示执行失败，不是空 AntiData 回复，也不代表检查通过。升级 WASM 不等于补齐 ACEVM，不能据此宣称微信掉线已修复。

诊断仅记录触发次数、时间和最后一次任务原始字节的 SHA-256；读取上限为 64 KiB。超限、无终止符或无效指针会标记读取失败并清空旧哈希，不影响原有返回状态。任务原文、登录凭据和原始回包不进入诊断日志。哈希相同仅用于识别相同输入，不代表已执行或服务端认可。

官方版本中的 UserCryptoManager 尚未启用；debug 值 2 对应 enableDebug=false。没有证据支持随意修改它们。微信实际设备宿主信息尚未完整验证，不能套用 QQ 的固定宿主参数。

## 定位实际退出

断开与 Kickout 日志在清空队列、销毁 WASM 前保存 diagnostics；主动停止也记录一次 `connection_summary`，通过 source 和 intentionalClose 区分结束原因：

- platform、clientVersion、connectionAgeMs，以及从登录初始化完成起计算的 onlineAgeMs；
- heartbeat.attempts/replies/failures 为本次会话累计结果，attempts 包含排队和发送失败，不等于线上帧数；尚未开始心跳时为 null，旧连接的迟到结果不会计入新连接；
- lastInboundAgeMs、lastHeartbeatAgeMs、heartbeatMissCount；
- pendingRequests、queuedRequests 与请求积压；
- ace 的请求/回复/非空回复/失败次数及最近收发、处理时间；lastFailureStage 区分 collect、encode、request、decode、feed；
- ace.taskFailures、lastTaskFailureAt 和 lastFailedTask 记录本地 TSDK 调用失败；lastProcessFailureAt 仅指处理回包失败，心跳 tick、速度检测和状态上报失败不会覆盖它；尚未在线时 ace 为 null，避免沿用上一会话计数；
- tsdk 的版本、就绪状态、unsupportedAceVmCalls、lastUnsupportedAceVmAt，以及 lastUnsupportedAceVmTaskHash、lastUnsupportedAceVmTaskBytes 和 lastUnsupportedAceVmTaskReadFailed。

踢出数字使用 reasonCode，连接关闭码使用 disconnectCode；仅明确列出的整数诊断码通过日志脱敏，登录 Code、Token 和字符串形式的敏感字段仍会隐藏。普通空 AntiData 回复也计入成功往返，不能当作未收到响应。

每次会话首次解码有效 AntiData 回复（含空 result）记录 `antidata_roundtrip`；首次成功回灌非空 result 另记 `antidata_received`。收到回复、完成回灌和执行 ACEVM 是不同阶段，不能互相替代。replies 统计请求返回次数，解码失败也保留该计数，并通过 lastFailureStage 标识。

## 2026-09-25 单账号长测

master 在独立本地入口中连续在线 3 小时 59 分 59.715 秒（约 4 小时），按计划结束；Heartbeat 与 AntiData 各 575 次请求、575 次回复，无掉线或重连。测试只运行登录、用户设置、心跳和 TSDK，不包含农场、好友或活动自动化。

该入口加载了实验 ACEVM 执行器，但全程非空 AntiData 回复和 ACEVM 执行次数均为 0。因此，本轮未覆盖动态任务，不能把稳定在线归因于执行器，也不能证明此前不到三小时掉线的问题彻底修复。实验执行器和原始采样材料未并入正式代码。

## 后续复现

复现时关闭同账号官方农场与其他机器人实例，用新 Code 登录。先关闭业务自动操作、保留正常心跳和 TSDK，至少测试 4 小时，再逐项恢复业务。保留退出前 10–15 分钟到之后 1 分钟的 combined.log、构建版本、登录方式、设备配置及容器/进程重启情况。不要同时登录官方端干扰踢出原因。

官方微信在本机绕过系统代理。采样需确认真正记录了 platform=wx 的握手与双向消息，不能只看 Helper 处于监听状态。结束采样应恢复临时代理并记录人为停止时间。原始抓包、日志和分析数据库留在本地 output/，不提交公开仓库。

## 仓库中的验证材料

保留可重复执行的协议、会话隔离、诊断脱敏与打包清单回归测试。微信测试使用合成输入，不包含登录 Code、OpenID 或原始 AntiData 样本；真实回包验证仅在本地执行。

历史寻宝测试中的好友 GID 与包含账号前缀的记录 ID 已替换为合成标识，重新编码 Protobuf 后继续验证完整结构。生成的运行日志/性能分析产物不作为源代码提交，也不进入容器构建上下文。
