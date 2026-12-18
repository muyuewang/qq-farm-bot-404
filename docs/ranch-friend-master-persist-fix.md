# 好友牧场总开关持久化修复

## 问题现象

在「设置 → 账号设置 → 牧场 → 好友牧场」打开「好友牧场」总开关，点击「保存并关闭」后刷新页面，再次打开牧场设置时总开关又变回关闭。

复现步骤：

1. 打开牧场设置，打开「好友牧场」总开关。
2. 点击「保存并关闭」。
3. 刷新原页面。
4. 重新打开牧场设置，确认总开关状态。

即使只切换总开关、没有修改任何好友子动作，也会稳定复现。

## 影响范围

- 字段：`ranch_friend_enabled`。
- 当前仓库的 `main` 与 `upstream/main` 均受影响。
- 该问题由独立持久化总开关的提交 `1efea998`（`fix(ranch): 独立持久化好友牧场总开关`）引入；该提交经 `24d4ea73` 合入上游主线。
- 旧配置读取时的迁移语义不变：缺少 `ranch_friend_enabled` 的老配置，仍按已有任一好友子动作开启推导总开关为开启。

## 根因分析

总开关本身已经进入默认配置、白名单和前端状态，问题出在保存时的逐键 patch 与迁移规则叠加：

1. 前端 `web/src/stores/setting.ts` 保存账号设置时，把整个 `automation` 对象 POST 到 `/api/automation`。
2. 后端 `core/src/controllers/admin/farm-routes.ts` 按 `Object.entries(req.body)` 遍历，每个字段单独调用一次 `setAutomation(id, key, value)`。
3. `core/src/models/store/account-config.ts` 将每个单键更新作为 patch 交给 `normalizeAccountConfig(input, current, 'patch')`。
4. 原实现中，`normalizeAccountConfig()` 对 `stored` 和 `patch` 都会调用 `migrateRanchFriendMasterAutomation()`。
5. `migrateRanchFriendMasterAutomation()` 在输入缺少 `ranch_friend_enabled` 时，会用当前输入中的好友动作重新推导总开关。

逐键保存时，`ranch_friend_enabled: true` 先被正确写入；随后到达的任意单键补丁（例如 `ranch_stroke: false`、`ranch_friend_steal: false`，甚至非好友字段）都不包含总开关字段。迁移函数把这次单键补丁误当成“完整旧配置”，因为该单键不是开启的好友动作，于是计算出 `ranch_friend_enabled: false`，并把已经持久化的 `true` 覆盖掉。

反方向也存在同样问题：明确关闭总开关后，如果后续单独提交一个开启的好友动作，旧实现可能把总开关重新推导为 `true`。

## 修复方案

在 `core/src/config/account-config-rules.ts` 中区分旧配置读取与部分更新：

```ts
const srcAutomation = migrateRanchMarketAutomation(src.automation);
const automationPatch = source === 'stored'
    ? migrateRanchFriendMasterAutomation(srcAutomation)
    : srcAutomation;
for (const [k, v] of Object.entries(automationPatch)) {
    // 按字段归一化并应用 patch
}
```

具体约束：

- `source === 'stored'`：读取旧存储配置时继续执行好友牧场总开关迁移，保证升级兼容。
- `source === 'patch'`：补丁未包含 `ranch_friend_enabled` 时保持当前值，不再根据单个好友动作重新推导总开关。
- 明确写入 `false` 的总开关不会被后续子动作更新重新打开；关闭总开关时子动作配置仍原样保留。
- 总开关只门控好友动作执行，不因单个子动作开关变化而反向变化。

## 回归测试

在 `core/tests/ranch-automation.test.js` 新增「好友牧场总开关在逐键补丁保存时不会被其它动作覆盖」：

- 按 `Object.entries(RANCH_AUTOMATION_DEFAULTS)` 的顺序逐键提交 patch，模拟 `/api/automation` 的真实保存链路。
- 断言 `ranch_friend_enabled` 写入后，后续所有单键补丁都不会把它覆盖为 `false`。
- 断言只打开总开关不会顺带打开任何好友子动作。
- 断言明确关闭总开关后单独更新好友子动作，总开关仍为 `false` 且子动作勾选保留。

自动验证结果：

- Core TypeScript 类型检查通过。
- `core/tests/ranch-automation.test.js`：25/25 通过。
- `core/tests/automation-switch-wiring.test.js`：6/6 通过。
- `core/tests/account-config-repository.test.js`：3/3 通过。
- `core/tests/illustrated-automation.test.js`：7/7 通过。
- 修复分支中的前端与 Core 类型检查、生产构建作为部署前检查执行。

## 人工验收步骤

部署到测试实例后按以下步骤验收：

1. 打开「设置 → 账号设置 → 牧场 → 好友牧场」，打开「好友牧场」总开关。
2. 点击「保存并关闭」。
3. 刷新页面，重新打开牧场设置，确认总开关仍为开启。
4. 仅关闭一个好友子动作并保存、刷新，确认总开关仍为开启，其他子动作勾选未被清空。
5. 关闭总开关并保存、刷新，确认总开关为关闭且原有子动作勾选仍保留；重新打开总开关后原勾选恢复。
