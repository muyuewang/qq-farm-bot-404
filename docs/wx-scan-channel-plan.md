# 微信扫码取码：应用宝 403 失效分析与多渠道集成方案

日期：2026-12-11。第一至七节为定位、方案与评估（决策依据）；第八节为实现落地与真实链路实测结果。四个新渠道均已接入并通过自动化测试，真实扫码端到端仍需人工验收。

## 一、结论

1. **403 出在“OAuth code 兑换”这一步，不是签名、UA、网络或本机环境问题。** 应用宝链路的 `pcyyb_oauth` 对任何 code（含伪造 code）都返回 `HTTP 403` + `{"code":-107,"msg":"RC_NO_AUTH_ERR"}`，换 UA、加 Referer、补全参数均无效。
2. **应用宝链路的后续环节仍然健康。** 用正确签名调用 `pcyyb_get_wx_login_buffer_auth`（假 openid）返回 `HTTP 200` + 业务 `-101 / 微信 40001 invalid credential`，说明网关、签名算法、接口本身都没被封，只是“扫码授权入口”被关掉。
3. **本项目的取码内核不需要重写。** `native-protocol.ts` 已经按 loginBuffer 的字段 3 取宿主 AppID 并使用它构造 `js-login`，与参考仓库 `buildJSAPIPlaintext` 的字段布局一致。换渠道 = 换“扫码 → loginBuffer”这一段，后面的 MMTLS 握手与取 code 直接复用。
4. **五个渠道的扫码入口当前全部可用**（都能生成二维码 UUID），差异只在 code 兑换与凭据续期方式。
5. 建议路线：**先接腾讯手游助手（改动最小、复用现有登录票据接口）恢复可用性 → 再接 QQ 浏览器（唯一有已验证原生续期的渠道）→ 雷电模拟器作应急 → 电脑管家视需要再做（成本最高）**。

## 二、403 的定位证据

本次在本机对线上接口做了只读探测（不带任何真实凭据）：

| 接口 | 请求 | HTTP | 业务码 | 说明 |
|---|---|---|---|---|
| `open.weixin.qq.com/connect/qrconnect`（应用宝 appid） | GET | 200 | — | 正常返回二维码 UUID |
| `yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth` | GET 无参数 | 200 | -109 `RC_PARAMS_INVALID` | handler 正常，参数校验生效 |
| 同上 | GET `login_type=WX&state=web`（无 code） | **403** | -107 `RC_NO_AUTH_ERR` | 只要进入授权分支就 403 |
| 同上 | GET 带 32 位伪造 code | **403** | -107 | 与 code 真伪无关 |
| 同上 | 换 UA（Chrome / 微信）、加 `Referer`、补 `fast_login`/`self_redirect` | **403** | -107 | 请求形态不影响结果 |
| `yybadaccess.3g.qq.com/syzslogin/syzs_oauth`（手游助手回调） | GET 同一伪造 code | 200 | -107 | 同网关不同 handler，未升级为 403 |
| `yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth` | POST 正确 MD5 签名 + 假 openid | 200 | -101 / 微信 40001 | **接口仍可用** |
| `yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_refresh_token_auth` | POST 正确签名 + 假 token | 200 | -109 | 接口仍可用 |
| `jprx.m.qq.com/data/3078/forward`（电脑管家换凭据） | POST 假 code | 200 | `retCode=2` | 接口仍可用 |
| `game-service.ldmnq.com/mini-game/wechat/login`（雷电换票据） | POST 假 code | 200 | `code=500 登录异常` | 接口仍可用 |
| `pbprxpc.qq.com`（QQ 浏览器 WXAuth） | POST 空包 | 400 | — | 接口在线 |

对应到项目代码，前端看到的错误来自 `core/src/services/wx-login/service.ts` 的 confirm 阶段：

```ts
const callback = await request(`${CALLBACK_URL}?${params}`, session.cookies);
if (callback.status < 200 || callback.status >= 400) throw new Error(`WeChat authorization callback failed (HTTP ${callback.status})`);
```

所以页面上的报错文本应当是 `WeChat authorization callback failed (HTTP 403)`。若实际提示不是这句（例如管理接口 403、反代 403），需要另看 `combined.log`，不在本结论范围内。

**为什么无法在本地修好**：该 403 是服务端对“未获授权”的统一映射，与请求头、签名、state、cookie 都无关。应用宝这条 OAuth 应用（`wxd44977328b36e647` → `pcyyb_oauth`）目前只在官方客户端内部可用，外部无法再用它换凭据。

## 三、四个渠道的技术对照

| | 应用宝（现状） | 腾讯电脑管家 | 腾讯手游助手 | 雷电模拟器 | QQ 浏览器 |
|---|---|---|---|---|---|
| OAuth AppID | `wxd44977328b36e647` | `wx5cd60c5d4817a188` | `wxef99873dbfab493c` | `wx56135c126042c9e7` | `wx0dbc1ae97f156c38` |
| redirect_uri | `yybadaccess…/pc_yyb/pcyyb_oauth` | `security.guanjia.qq.com/login` | `yybadaccess…/syzslogin/syzs_oauth` | `www.ldmnq.com/…/tencent-login.html` | `go.browser.qq.com/wx-login.html` |
| scope | 需 `snsapi_runtime_pcsdk` | 需 `snsapi_runtime_pcsdk` | 需 `snsapi_runtime_pcsdk` | 需 `snsapi_runtime_pcsdk` | **必须带 `snsapi_runtime_pcsdk`**，只给 `snsapi_login` 会导致换票 `10002` |
| code → 凭据 | GET 回调 → cookie 里 openid/accesstoken/refreshtoken | POST `jprx.m.qq.com/data/3078/forward` → accountId + loginkey | GET 回调 → JSON 或 cookie 里 openId/accessToken/refreshToken | **直接换 loginBuffer**，无中间凭据 | POST `pbprxpc.qq.com` 的 `WXAuth`（protobuf/WUP）→ openid/access/refresh/unionid |
| 拿 loginBuffer | POST `pcyyb_get_wx_login_buffer_auth`（MD5 签名） | **自建 ILink 原生传输**：指令 `20138` 打到 `conna.gj.qq.com` | POST `pcyyb_get_wx_login_buffer_auth`（与应用宝同一接口） | 换票据响应里的 `data` 字段就是 base64 loginBuffer | POST `kde.qq.com/…GetWxLoginBuffer` |
| 宿主 AppID（buffer 字段 3） | `wxd44977328b36e647` | `wx5cd60c5d4817a188` | `wxd44977328b36e647`（与应用宝相同） | `wx56135c126042c9e7` | `wx0dbc1ae97f156c38` |
| 续期能力 | refresh_token + check_login（2h 级） | `20042 RenewLoginkey`，上游下发约 59 天 | `/v3/syzs_refresh_token` + `/v3/syzs_check_login` | **无刷新接口，一次性** | 原生 `RefreshToken`，上游 expire 7200s |
| 参考仓库验证状态 | 已被上游收紧 | 双渠道实验室通过，但存在旧 key 取票据 `1/fail` 样本 | 换票、取码、密钥、手机号实测通过；有 `-109` 拒绝样本 | 首扫成功，10 分钟后 `-14 / -13`，明确标注“实验性” | v0.2.94 独立扫码全链路验收：换票、取码、重启重载均通过 |
| 接入本项目的难度 | — | **高**（第二套加密传输栈） | **低** | **最低** | 中（两个 HTTP 接口 + 一段 protobuf 编解码） |
| 主要风险 | 已失效 | 需核对 guid/设备绑定；老 key 会被拒 | 与应用宝同网关同宿主，风控可能同源 | 无自动连回，掉线要重扫 | scope 不全会静默降级；PBProxy 无公开文档 |

补充两点：

- 手游助手是“Androws 重编译”产物，宿主身份与应用宝完全相同，所以登录票据接口、签名算法、后续取码链路都能原样复用，只有“凭据来源”和“刷新端点”不同。这也是它成为最快恢复路径的原因。
- 雷电的换票据响应直接就是 loginBuffer，没有 refresh token。参考仓库已确认它换不出长期凭据，`AutoAuth` 后续恢复也会被拒（`-14 / -13`）。它适合“临时救急”，不适合作为自动连回的基础。

## 四、集成设计

### 4.1 渠道抽象

现在 `WxLoginService` 把五个常量写死成应用宝语义，需要按渠道参数化。建议在 `core/src/services/wx-login/` 下新增 `channels/` 目录：

```
channels/
  types.ts        ScanChannel 接口 + 注册表
  appstore.ts     现有逻辑原样迁入（保留，用于诊断/以后恢复）
  gameassist.ts   回调 JSON/cookie 解析 + syzs 刷新
  qbbrowser.ts    PBProxy WXAuth + GetWxLoginBuffer + RefreshToken
  ldplayer.ts     单一 POST 换 buffer
  pcmgr/          原生传输（如需）
```

接口按“扫码 → 轮询 → 兑换”三段切，其中**轮询完全通用**（都是 `open.weixin.qq.com` 的 `long.open.weixin.qq.com/connect/l/qrconnect`，靠 uuid 与 cookie jar），不必每渠道实现：

```ts
interface ScanChannel {
  id: string;                    // appstore | gameassist | qbbrowser | ldplayer | pcmgr
  label: string;
  oauthAppId: string;
  buildOAuthUrl(): { url: string; state: string };
  // code → loginBuffer + 可持久化凭据（渠道各自实现）
  exchange(code: string, ctx: ExchangeContext): Promise<ChannelCredential>;
  // 有则实现；ldplayer 返回 unsupported
  refresh?(cred: ChannelCredential): Promise<ChannelCredential>;
}
```

`ChannelCredential` 在现有 `WxCredentialSnapshot` 基础上加 `provider` 与 `providerData`（pcmgr 的 `accountId/loginkey/guid`、qbbrowser 的 `unionid/guid/expire`、gameassist 的 `scope`），`loginBuffer` 与 `openid` 保持现有含义。

### 4.2 复用现有取码内核

`native-protocol.ts` 的 `manualRequest()` 已从 buffer 字段 3 取宿主 AppID 并写入 `jsPlain` 的字段 3，`jsPlain`、`envelope`、`type8`、PSK/0-RTT 逻辑与参考仓库 `ilink.go` / `shortlink.go` 的字段布局一致。因此：

- **不需要**为新渠道改协议层，只要把 `loginBuffer` 换成对应渠道产物。
- 需要做的只是“协议层拒绝时不要把渠道凭据当应用宝凭据去刷新”（见 4.3），以及把按渠道校验宿主 AppID（buffer 字段 3）的断言加到解析处，避免拿错渠道的 buffer 去登录。

### 4.3 刷新与自动连回

现有链路默认“refreshToken → `pcyyb_refresh_token_auth` → 新 loginBuffer”，必须按 provider 分派：

| provider | 刷新路径 |
|---|---|
| appstore / gameassist | 各自的 refresh 端点（gameassist 走 `/v3/syzs_refresh_token`，业务签名 `syzslogin`） |
| qbbrowser | `RefreshToken` 原生 RPC，成功后重新 `GetWxLoginBuffer` |
| ldplayer | 不支持；标记 `no-refresh`，掉线后**不排队重连**，只提示重新扫码 |
| pcmgr | `20042` 轮换 loginkey，再 `20138` 取新 buffer |

同时要改两处“有 refreshToken 才算就绪”的判断，否则雷电/管家账号会被误判：

- `credential-handoff.ts:68` `register()` 要求 `refreshToken` 非空才返回 true（前端据此显示“自动连回已启用”）。
- `credential-store.ts:199` `describe().credentialReady` 同样要求 `loginBuffer + refreshToken`。

建议把“可自动连回”改为按渠道能力判断，并把渠道状态在设置页展示出来，而不是统一显示“已就绪”。

### 4.4 前端

改动集中在 `WxLoginModal.vue` 与 `stores/wx-login.ts`：

1. 扫码弹窗加渠道选择（默认“自动”= 按服务端可用渠道顺序尝试），二维码上标明渠道。
2. 任务接口接受 `channel` 参数，`/api/wx-login/tasks` 返回实际渠道；`app_id` 校验逻辑保持不变（目标农场 AppID 不变）。
3. 失败文案区分阶段：`oauth_callback_failed` / `login_buffer_rejected` / `shortlink_rejected`，本次 403 就能直接显示“应用宝授权入口已关闭，请换渠道”。
4. 账号列表与设置页展示“扫码渠道”，并对无续期渠道（雷电）显示“掉线需重扫”。

### 4.5 兼容与迁移

- 现有 `wx-credentials.json` 记录没有 `provider` 字段，按 `appstore` 处理即可，不改历史记录。
- 已绑定的旧账号即使应用宝入口关闭，只要现有 `loginBuffer` 未过期仍能取 code；但一旦掉线就必须换渠道重扫。**上线前先备份 `data/wx-credentials.json`**。
- 账号判重仍按 `openid`。跨渠道的 `openid` 不同（不同宿主 AppID），同一微信号换渠道扫码会被当成新账号；参考仓库用 `unionid` 合并，本项目若要做合并，需要先确认目标渠道拿得到 unionid（应用宝/手游助手/QQ 浏览器有，雷电没有）。

## 五、分阶段计划

| 阶段 | 内容 | 估时 |
|---|---|---|
| P0 | 渠道抽象层（`ScanChannel` 注册表、任务路由带 channel、错误阶段化）+ 应用宝逻辑迁入 | 1 d |
| P1 | **腾讯手游助手**：OAuth URL、syzs 回调解析（JSON / cookie / HTML 三种形态）、复用 buffer 接口、syzs 刷新 | 1.5 d |
| P2 | **雷电模拟器**：换 buffer + 宿主 AppID 校验 + `no-refresh` 语义 | 0.5 d |
| P3 | **QQ 浏览器**：PBProxy protobuf 编解码、WXAuth、GetWxLoginBuffer、RefreshToken、unionid 存储 | 2 d |
| P4 | 前端渠道选择与状态展示 | 1 d |
| P5 | **电脑管家**：`conna.gj.qq.com` 原生传输（RSA 握手 + AES-GCM + `20138/20042`） | 4–6 d |
| — | 回归测试（协议编解码、凭据 CAS、渠道不串用、失败不污染其他渠道）与文档 | 1–2 d |

P0–P2 约 3 天可以做到“换渠道能扫码、能取码”；P3 再把长期续期补上；P5 只有在 P1–P3 都被上游收紧时才值得做。

验收标准（每渠道独立）：

1. 二维码可生成、可轮询、可取消、过期能自动刷新。
2. 真实扫码后能换到 loginBuffer，且 buffer 字段 3 等于该渠道宿主 AppID。
3. 用该 buffer 取到目标农场 AppID 的 32 位 code，并成功添加账号、启动 Worker。
4. 有刷新能力的渠道：模拟会话过期后能用保存的凭据换到新 code，不需要重扫。
5. 某渠道失败时不影响其他渠道，也不清空其他渠道的凭据。

## 六、风险与边界

1. **这类渠道都是“借用第三方产品宿主身份”，随时可能被上游收紧**（应用宝这次就是先例）。长期看应至少保留两条可用渠道，并在 UI 上明确“当前渠道可用性”。
2. 不要把“二维码能生成”当作“渠道可用”。参考仓库多个文档都强调这一点：换票 `10002`、取码 `-14`、票据 `-12` 都是在更靠后的环节才暴露。
3. 手游助手与应用宝共用宿主 AppID 与 buffer 接口，风控策略可能同源；它对本次问题有效是“因为走了不同 OAuth 应用”，但不应视为长期稳定。
4. 雷电没有续期能力，且样本显示 10 分钟级别就可能 `-14`，只能作为应急。
5. 电脑管家的成本主要在第二套加密传输栈与设备/GUID 绑定，且参考仓库自身也有“同一 key 换票据 `1/fail`”的未解样本，不能承诺一次做完就长期可用。
6. 服务端出口 IP、代理与设备标识会影响上游判定。参考仓库为此做了“每账号稳定设备”和代理支持；本项目目前没有这一层，接多渠道时应把 `device`/`guid` 随凭据一起持久化，避免每次握手随机。
7. 上述渠道依赖官方客户端的私有协议，存在条款与风控风险，只在自有账号、自有环境内使用。

## 七、建议决策

- 若目标是**尽快恢复可用**：做 P0 + P1，用腾讯手游助手替换默认渠道，应当天到两天内恢复扫码取码。
- 若目标是**减少再次被迫改造**：在 P1 之后再补 P3（QQ 浏览器），它目前是唯一有“独立扫码 + 原生刷新 + 重启重载”完整真实验收记录的渠道。
- 应用宝渠道代码保留但默认关闭，等上游恢复或找到新的凭据入口；不要继续在 confirm 阶段重试，该 403 不会因重试或换 UA 改变。
- 备用方案（如不想写协议代码）：本项目支持“导入 `openid + access_token + refresh_token` 后直接换 buffer”。若能取得一份合法应用宝/管家凭据，可以先加一个手工导入入口（约半天）临时续命，但同样不能解决长期问题。

## 八、实现落地与实测结果

### 8.1 代码落点

新增 `core/src/services/wx-login/channels/`（渠道层，与既有 `wx-login` 服务解耦）：

| 文件 | 职责 |
|---|---|
| `pb.ts` | 极简 protobuf 编解码（varint / bytes / message），严格校验重复字段与截断 |
| `http.ts` | `CookieJar`（按 Domain 分组、父域匹配、解析 `getSetCookie`）、手动跟随重定向的 `httpRequest` |
| `types.ts` | `ScanChannel` 接口、`ChannelCredential`、`ChannelExchangeError`、`loginBufferHostAppId()` |
| `credentials.ts` | 应用宝/手游助手共用的 token 端点、MD5 签名、`requestTokenRefresh` |
| `appstore.ts` | 应用宝（原逻辑迁入，保留用于诊断与日后恢复） |
| `gameassist.ts` | 腾讯手游助手：数字 state、JSON / `document.cookie` / CookieJar 三形态回调解析、syzs 刷新 |
| `ldplayer.ts` | 雷电模拟器：单 POST 换 buffer，`canRefresh: false`，`expiresIn: 600` |
| `qbbrowser.ts` | QQ 浏览器：PBProxy `WXAuth` / `RefreshToken`，`kde.qq.com` 取 buffer |
| `pcmgr-transport.ts` | 电脑管家原生传输：RSA PKCS1v15 引导 + AES-GCM 信封，`callPcmgr()` |
| `pcmgr.ts` | 电脑管家业务：`jprx` 换 accountId/loginkey、`20138` 取 buffer、`20042` 轮换 key |
| `registry.ts` | 注册表 + `WX_SCAN_CHANNEL` 环境变量选择，默认 `gameassist` |

改造：`service.ts` 按渠道分派并在 confirm 阶段做阶段化错误文案；`types.ts` / `credential-store.ts` / `credential-handoff.ts` 增加 `provider`、`hostAppId`、`providerData` 与 `autoReconnect`；`wx-kickout-recovery.ts` 对无刷新渠道拒绝排程；`wx-login-routes.ts` 新增 `GET /api/wx-login/channels`，`POST /tasks` 接受 `channel`；前端 `WxLoginModal.vue` 增加渠道按钮组（失效渠道置灰）与一次性票据提示。

### 8.2 真实接口探测（伪造 code，不产生登录）

| 渠道 | 结果 | 判读 |
|---|---|---|
| gameassist | `oauth_callback: callback did not provide openid` | OAuth 回调页可达、解析路径正确，只差真 code |
| ldplayer | `login_buffer: code=500 登录异常` | 与手工探测一致，接口对假 code 的正常拒绝 |
| pcmgr | `oauth_callback: code=2` | `jprx` 正常受理请求形态 |
| qbbrowser | `WXAuth: code=40029`（微信 `invalid code`） | PBProxy 帧格式、servant、路由、body 字段全部正确 |
| appstore | 403 / `-107` | 上游已关闭，确认不可恢复 |

### 8.3 电脑管家传输的关键修正

首版 `pcmgr-transport.ts` 在 20138 上稳定报 `decrypt failed`：握手（395）能通，业务包发出后服务端回 56 字节空包。定位为 **GCM 认证标签位置错误** —— Go 的 `cipher.Seal` 输出“密文+tag”，而 Node 的 `createCipheriv(...).final()` 只返回密文，tag 需 `getAuthTag()` 单独取。原实现按 Go 语义从 `sealed` 尾部切 16 字节当 tag，导致实际发送的密文被截短 16 字节、tag 为空。改为单独写入 `getAuthTag()` 后，握手与业务包均正常收发，`20138` 返回 `{ret:2, msg:"fail"}`（假 loginKey 的预期拒绝），原生传输层已可用。

### 8.4 验证状态

- `core`：`npx tsc --noEmit` 通过；`node --test tests/*.test.js` 788/788 通过。
- `web`：`npx vue-tsc -b` 通过，`vite build` 通过。
- 交付边界（依 `AGENTS.md`）：自动化只覆盖类型检查、构建与单元/契约测试；真实扫码、桌面与移动端视觉交互由人工验收。

### 8.5 真实扫码结论（2026-12-11，用户实测）

| 渠道 | 实测结果 | 处理 |
|---|---|---|
| 腾讯手游助手 | **可用**：能出码、扫码确认、换到 loginBuffer 并取到 code、添加账号成功 | 保持默认渠道 |
| 雷电模拟器 | **可用**：能出码并换到 code | 保留，标注一次性票据 |
| 应用宝 | 403 / `-107` | `available: false` |
| QQ 浏览器 | 扫码确认后报“QQ 浏览器微信授权失败”，PBProxy 只返回到 `40029 invalid code` 之后的环节仍被拒 | `available: false` |
| 腾讯电脑管家 | 真实凭据链路失败 | `available: false` |

据此把失效集合收敛为 `appstore / qbbrowser / pcmgr` 三选，注册表新增 `isChannelAvailable()`：`GET /api/wx-login/channels` 用它标注 `available`，`POST /api/wx-login/tasks` 显式拒绝失效渠道，避免绕过前端置灰直接调接口。下拉顺序改为「腾讯手游助手 → 雷电模拟器 → 应用宝 → QQ 浏览器 → 腾讯电脑管家」，默认项为手游助手。

五个渠道的实现代码保留：后续若恢复可用，只需从 `registry.ts` 的 `UNAVAILABLE` 里移除对应 id。

### 8.6 应用宝 403 复核（2026-12-12）

上节的 403 来自授权分支的校验缺口，不是入口关闭：补齐 guid 注册（`wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe` 的 PING/PONG）、state 与 `Cookie: guid` 一致、桌面客户端 UA、微信 Referer 以及带引号 cookie 的解析后，应用宝恢复可用并设为默认渠道，下拉顺序改为「应用宝 → 腾讯手游助手 → 雷电模拟器 → QQ 浏览器 → 腾讯电脑管家」。QQ 浏览器与腾讯电脑管家仍停用。实现细节见 [微信连接适配与掉线诊断](wechat-connection.md)。

### 8.7 回调 403 `-107` 的正解：带官方客户端设备身份（2026-12-15）

上节“注册 guid 就能过”的结论只对了一部分。抓包复核显示，`pcyyb_oauth` / `syzs_oauth` 回调除了微信 code 之外，还必须携带官方客户端在打开 `qrconnect` **之前**就已经存在的整套 `qq.com` Cookie：

| Cookie | 作用 |
|---|---|
| `guid` | 设备 guid，且必须与 OAuth `state` 完全一致（应用宝 `state` 就是它） |
| `yybClient-id` | 客户端实例 ID（应用宝与手游助手各自一个） |
| `qimei36` / `_qimei_uuid42` / `_qimei_fingerprint` / `_qimei_h38` | 设备指纹族 |
| `nutty_uuid` / `pgv_pvid` | 手游助手附带的设备实例标识 |
| `appid` / `androws_version` / `login_method` 等 | 客户端形态声明 |

缺这套身份、或 `state` 与 Cookie `guid` 对不上，同一 code 都会被判 `403 / -107 RC_NO_AUTH_ERR`；随机生成的 guid 同样通不过（订阅网关注册只解决会话激活，不签发设备身份）。因此本轮把身份来源改为**本机导入**：

- `core/src/services/wx-login/channels/device-identity.ts`：读取 `core/data/wx-device-identity.json`；没有文件时随机生成一份并落盘，保证同一安装始终复用同一身份。可用 `WX_DEVICE_IDENTITY_FILE` 指定路径。该文件含设备指纹，已在 `.gitignore` 里（`core/data/`），**不入库、不打印**。
- `tools/wx-import-identity.cjs <har...>`：从用户自己抓的官方客户端 HAR 里提取上述 Cookie 写入身份文件；仓库不内置任何人的真实指纹。
- `core/src/services/wx-login/channels/callback-probe.ts`：回调按 `app-official → web-minimal → web-referer → app-official-follow → web-no-state` 多形态探测，每形态都从同一份会话身份 Cookie 出发；诊断日志只记 Cookie **名字**与响应片段，不记值。

同轮其它与抓包对齐的细节：

1. 官方 UA 是完整 CEF 串（`... CefView/1.0 (Windows; en-us) YYBAppClient/5.10.8100.6910 Safari/537.36`；手游助手 `SYZSAppClient/6.10.7110.578`），不是短标识。
2. 二维码页 Referer 为宿主首页（`https://pc.yyb.qq.com/` / `https://pc.syzs.qq.com/`），回调与轮询 Referer 为 `https://open.weixin.qq.com/`。
3. 回调请求不再发 `Ual-Access-*` 请求头，身份完全由设备 Cookie 承担。
4. 轮询域名改为 `lp.open.weixin.qq.com`（`long.*` 在部分网络不可达）；`last=404` 只在上一次轮询为「已扫未确认」时携带，408 等待态不带。
5. 手游助手 `state` 需为官方形状的数字浮点串 `(Math.random()*100).toFixed(14)`，整数形态已不被接受。
6. 拿到 code 时只打脱敏指纹（`长度:前3***后3`）；`-107` 的中文提示会直接告诉用户去跑 `tools/wx-import-identity.cjs`。

自检方式（真实扫码，日志已脱敏）：`node tools/wx-login-livecheck.cjs appstore 150`。

若某台机器没有导入过身份，扫码会走到随机身份并被判 `-107`——这是设计上的安全默认：不用别人的指纹，也不把指纹写进仓库。

