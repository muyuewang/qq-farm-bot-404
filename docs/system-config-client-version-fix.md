# 系统配置客户端版本显示不一致与默认版本升级修复

## 问题现象

系统配置页面中：

- “默认版本”仍显示 QQ 的 `1.18.2.24_20261218`，而官方客户端已经更新到 `1.18.2.25`；
- 下方“客户端版本”输入框与默认版本对不上，且手动改成新版本后保存又会被改回旧值；
- 将平台切换为微信时，页面显示的默认版本和可编辑版本仍然是 QQ 的字段，而不是微信自己的 `wxClientVersion`。

## 根因

本次问题不是单一常量过期，而是默认版本、持久化迁移和前端字段绑定三处问题叠加。

### 1. QQ 默认版本常量没有跟上官方客户端

`core/src/config/config.ts` 中微信默认版本已在此前更新为 `1.18.2.25_20261218`，但 QQ 的 `DEFAULT_CLIENT_VERSION` 仍是 `1.18.2.24_20261218`。本机最新 QQ 官方小程序解包目录
`%APPDATA%\QQEX\miniapp\temps\miniapp_src\1112386029_3_9905aed7852e943510d7f121ec9ae3ec`
内的配置资源已确认：

- `config.version = 1.18.2.25`
- `proto = 20261218`
- 配套 QQ TSDK 为 `v3.9.0.1797585980`

因此 QQ 默认版本应为 `1.18.2.25_20261218`。

### 2. 旧配置里的上一版默认值被当成了自定义覆盖

`resolveClientVersion()` 原先只按“保存时间是否晚于当前默认版本的证据时间”判断是否保留已保存版本。旧 `store.json` 中残留的 `1.18.2.24_20261218` 如果保存时间较新（例如用户提前手动同步过官方版本，或旧版本保存配置时写入了当前时间），就会被视为用户主动填写的自定义版本，从而挡住新的内置默认值。升级后“默认版本”已经是新值，输入框仍显示旧值。

另外，`resolveClientVersionUpdatedAt()` 会把调用方回传的 `clientVersionUpdatedAt` 当作可信时间戳直接沿用；当调用方把当前配置整份回传时，即使版本已经改变，也会继续带着旧时间戳，影响后续迁移判断。

### 3. 后端保存时旧 `deviceInfo.clientVersion` 覆盖了顶层编辑值

前端保存系统配置时会提交整份 `localSystemConfig`，其中既包含顶层 `clientVersion`，也包含加载时得到的 `deviceInfo`（其 `clientVersion` 仍是旧值）。

`setSystemConfig()` 原先按 `deviceVersion || topVersion || current?.clientVersion` 取值，优先采用 `deviceInfo.clientVersion`。因此用户在输入框修改顶层版本后，保存请求仍被旧的 `deviceInfo.clientVersion` 覆盖，落盘和回填都会变回旧版本。

运行时 `updateRuntimeConfig()` 中 `deviceInfo` 分支同样在顶层 `clientVersion` 之后执行并覆盖它，存在相同问题。

### 4. 前端只绑定 QQ 版本字段

`web/src/components/admin/AdminSystemPanel.vue` 与 `web/src/composables/useAdminSystemConfig.ts` 只读写 `clientVersion`，并固定展示 `defaultSystemConfig.clientVersion`。后端已经按平台分别保存 `clientVersion`（QQ）与 `wxClientVersion`（微信），但前端：

- 默认版本始终显示 QQ 默认值；
- 输入框始终编辑 QQ 版本，切换到微信也不会切换到 `wxClientVersion`；
- 加载失败时的前端兜底值仍是硬编码的旧版本 `1.13.0.5_20260723`；
- `saved` 为空时没有回退到服务端返回的 `current/default`。

## 修复方案

### 默认版本与 TSDK 对齐

修改 `core/src/config/config.ts`：

- `DEFAULT_CLIENT_VERSION` 更新为 `1.18.2.25_20261218`；
- QQ 默认版本证据时间更新为 `1797602764387`（对应 2026-12-18 22:06:04 的新 QQ 包）；
- 增加历史内置默认版本列表 `LEGACY_DEFAULT_CLIENT_VERSIONS`：旧默认版本即使保存时间较新，也按“旧默认值”迁移到新默认版本；真正由用户填写的其它自定义版本仍按时间戳保留。

修改 `core/src/utils/tsdk-runtime.ts` 与 `core/src/utils/tsdk.wasm`：

- QQ TSDK 同步升级到 `v3.9.0.1797585980`（161,134 bytes，SHA-256 `f8c532f8a58ef6bd4db16de31d1713a5bdbc1df77bfe8f74465b392e6a61e0b3`）；
- 新增版本化归档 `core/src/utils/tsdk-v3.9.0.1797585980.wasm`，保留旧版 `tsdk-v3.9.0.1797539261.wasm` 以便回退；
- TSDK 结构对比显示 imports / exports / 数据段均兼容，QQ 宿主特征布局不变。

### 版本保存优先级与时间戳

修改 `core/src/models/store/global-config.ts`：

- `setSystemConfig()` 优先采用相对当前版本实际发生变化的那份版本（顶层或 `deviceInfo`），不再让未变化的旧 `deviceInfo` 覆盖编辑后的顶层版本；
- 保存结果仍同步写回 `deviceInfo.clientVersion`，兼容旧面板继续提交整份设备信息。

修改 `core/src/config/config.ts`：

- `resolveClientVersionUpdatedAt()` 在版本发生变化时不再沿用与当前值相同的旧时间戳，而是记录新的修改时间；重置到指定默认版本时仍可显式采用默认证据时间；
- `updateRuntimeConfig()` 中顶层 `clientVersion` 优先于旧 `deviceInfo.clientVersion`。

### 前端按平台读写版本字段

修改 `web/src/components/admin/AdminSystemPanel.vue`：

- 根据当前 `localSystemConfig.platform` 动态选择 `clientVersion`（QQ）或 `wxClientVersion`（微信）；
- “默认版本”展示区与“客户端版本”输入框都绑定到同一平台字段；
- 编辑 QQ 版本时同步 `deviceInfo.clientVersion`，提交时不再携带与顶层不一致的旧设备快照；
- 输入框占位符改用当前平台默认版本，不再写死历史版本号。

修改 `web/src/composables/useAdminSystemConfig.ts`：

- 前端 `SystemConfig` 类型补齐 `wxClientVersion`、`wxClientVersionUpdatedAt`、`clientVersionUpdatedAt`、`timeZone`、`deviceInfo`；
- 初始兜底版本更新为 `1.18.2.25_20261218`，移除 `1.13.0.5_20260723`；
- 加载时合并 `default` 与 `saved`；`saved` 为空时回退 `current`，再回退 `default`，避免首次加载显示前后端不一致的旧值。

## 回归测试

修改或新增：

- `core/tests/network-keepalive.test.js`：更新 QQ 默认版本与证据时间断言。
- `core/tests/platform-version-config.test.js`：
  - 旧内置默认 `1.18.2.24_20261218` 即使保存时间较新也会迁移到新默认；
  - 编辑顶层 `clientVersion` 不会被旧 `deviceInfo` 覆盖，且时间戳更新；
  - 编辑微信版本不会修改 QQ 版本及设备快照；
  - 更新 QQ TSDK 版本与 SHA-256 断言。
- `core/tests/new-content-89.test.js`：更新 QQ 客户端版本、TSDK 版本/哈希与新归档文件校验。
- `core/tests/tsdk-runtime.test.js`：更新 QQ TSDK 版本、内置 WASM 哈希和合成账号初始化凭据回归向量。
- `web/tests/admin-system-version.test.mjs`：静态契约断言系统配置按平台绑定字段，前端不再硬编码旧版本号，加载/重置使用服务端返回值。

## 验证记录

在 `main` 提交 `96aec14f` 的干净临时 worktree 中完成验证：

```text
Core 构建通过
Core 全量测试：947/947 通过
Web 类型检查（vue-tsc -b）通过
Web 生产构建通过
Web 全量测试：238/238 通过
```

TSDK 额外离线验证：

- 新 QQ WASM 初始化成功；
- `tsdk-transform-regression` 加解密往返一致；
- 合成账号 136 bytes 初始化凭据向量稳定复现，并已写入回归测试；
- 尚未用新抓包做在线握手比对，真实账号长期在线稳定性仍需实际环境验证。

## 部署与人工验收

本次改动已合入本地 `main`（未推送远端）。部署或重启主进程后，启动时 `shared-state` 会自动把旧 `store.json` 里的上一版默认值迁移为新默认值，无需手动修改配置文件。

建议人工核对：

1. 重启服务并刷新页面，进入“设置 → 系统配置”。
2. QQ 平台下“默认版本”和“客户端版本”均显示 `1.18.2.25_20261218`。
3. 切换平台为微信，默认版本和客户端版本均显示微信自己的 `1.18.2.25_20261218`，且不会改动 QQ 已保存的版本。
4. 手动填写一个自定义版本并保存，刷新后保持该自定义值；点击“重置”恢复为默认版本。
5. 真实账号登录后确认握手、登录和心跳正常；该部分需在实际环境验收，本次只做了离线与自动化测试。
