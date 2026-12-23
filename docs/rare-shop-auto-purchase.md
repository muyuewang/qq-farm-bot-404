# 稀有商店自动购买：设置入口与执行流程

本文说明当前实现的设置入口、自动购买顺序、金币约束、配置兼容与回归保护，适用读者为商城自动化、前端设置和后端维护者。文中的运行行为以 `core/src/services/rare-shop-auto.ts`、`core/src/core/worker.ts`、`core/src/services/commerce.ts` 和 `web/src/components/settings/AccountFeatureSettings.vue` 为准。

## 设置入口

入口位于 **设置 → 账号设置 → 稀有商店**。它是账号设置网格中的独立卡片，排在「神秘商人」和「日常与活动」之间；卡片标题为「稀有商店」，右上角总开关和点「配置」打开的弹窗读写同一批 `automation` 字段。

| 控件 | 配置字段 | 默认值 | 作用 |
| --- | --- | --- | --- |
| 卡片总开关 / 弹窗「自动刷新稀有商店并购买」 | `rare_shop_auto_refresh` | `false` | 唯一总开关，同时控制自动购买与看广告刷新 |
| 弹窗「只购买未解锁超变图鉴的作物」 | `rare_shop_only_locked_mutant_illustrated` | `false` | 仅自动购买至少还有一项超变图鉴未解锁的作物 |
| 弹窗「金币」 | `rare_shop_allow_gold` | `true` | 允许自动购买金币定价的货架；关闭后不会自动购买 |
| 弹窗「消息推送」 | `rare_shop_purchase_notify` | `false` | 购买完成后推送通知，内容为本次买到的稀有种子 |

说明：

- 当前没有单独的 `rare_shop_auto_buy` 字段；`rare_shop_auto_refresh` 不只是刷新开关，也是整个自动流程的总开关。
- `rare_shop_auto_refresh`、`rare_shop_only_locked_mutant_illustrated` 和 `rare_shop_purchase_notify` 必须严格等于 `true` 才生效；`rare_shop_allow_gold` 采用 `!== false` 判断，旧配置缺少该字段时按允许金币处理，前端默认值为 `true`。
- 「金币」只决定是否自动购买。总开关开启、金币关闭时，不会再自动购买，但仍会按货架轮次执行看广告刷新；要完全停止自动购买和刷新，应关闭卡片总开关。
- 卡片右下角摘要会展示「自动刷新并购买 / 未开启自动购买」、开启筛选时的「仅未解锁超变图鉴」、允许的币种（金币或未选货币），并在总开关与消息推送同时开启时显示「消息推送」。
- 「消息推送」复用既有字段 `rare_shop_purchase_notify`，不是另一个独立开关；关闭时自动购买仍会执行，只是不发送购买完成通知。

### 只购买未解锁超变图鉴的作物

`rare_shop_only_locked_mutant_illustrated` 默认 `false`。开启后只购买至少还有一项超变图鉴未解锁的作物：

- 通过 `GetIllustratedListV2(type = 2)` 读取超变图鉴列表，只取 `fruit_id → unlocked === true` 作为解锁状态，不读取普通作物图鉴或等级奖励。
- 种子到超变果实的映射由 `gameConfig.getMutantIllustratedFruitIdsBySeedId()` 提供：从 `Plant.mutant_effect_plant` 递归遍历目标植物，收集单变异与组合变异（如 `5_6`、`5_11`）的果实 ID，再以 `Illustrated.json` 的 `illustrated_type = 超变图鉴` 条目确认。
- 同一作物可能有多个超变图鉴条目（如黄金、活动、装扮果实及组合变异）；只要其中任一条目明确为未解锁（`unlocked === false`）就允许购买，全部已解锁则跳过。没有配置映射或响应中缺少映射条目的种子不会被当作「未解锁」购买。
- 一次检查只读取一次图鉴状态，刷新货架前后复用同一份结果。图鉴状态读取失败或列表为空时，本轮直接跳过，不购买也不看广告刷新，等待下一次检查。

### 已取消钻石自动购买

当前没有钻石购买开关，也不允许自动购买钻石定价的货架：

- `rare_shop_allow_diamond` 已从当前生效的前端设置组件、前端默认值、前端类型与 store、后端默认配置和 `AutomationConfig` 类型中移除。
- 后端 `isCurrencyAllowed()` 只对金币（物品 ID `1001`）判断 `rare_shop_allow_gold !== false`，其它币种全部返回 `false`，包括钻石（物品 ID `1004`）。
- 旧账号配置中即使残留 `rare_shop_allow_diamond: true`，也不会自动购买钻石定价货架。该字段不在由默认配置派生的自动化字段白名单中，保存时也不会被接受。
- 只取消自动购买选项，不影响手工操作。「商城 → 稀有商店」里的手工购买和「看广告刷新」按钮保持原有行为，钻石定价货架仍由用户自行决定是否手工购买。

## 自动执行流程

### 调度与入口

- 实现位于 `core/src/services/rare-shop-auto.ts`，调度接线位于 `core/src/core/worker.ts`。
- 登录就绪且总开关开启后会调用 `startRareShopTimer()` 注册 `rare_shop_interval`：检查间隔为 30 分钟（`RARE_SHOP_CHECK_INTERVAL_MS`），首次注册立即执行一次，相位偏移为 7 分钟（`RARE_SHOP_CHECK_PHASE_MS`）。登录就绪后的启动序列以及自动化配置保存都会重新挂载该定时器。
- 每次实际执行都会经过 `runExclusiveAutomationTask('rare_shop', runRareShopTick)` 串行队列，并由 `runRareShopTick()` 再次确认已登录、总开关为真。购买流水的来源前缀为「稀有商店自动」。
- 自动化配置保存后，如果本次变化涉及 `RARE_SHOP_AUTOMATION_KEYS`（`rare_shop_auto_refresh`、`rare_shop_allow_gold`、`rare_shop_only_locked_mutant_illustrated`、`rare_shop_purchase_notify`）中的字段，还会在 800ms 后通过 `rare_shop_after_save` 再触发一次立即检查（仍需已登录且总开关为真）。
- 定时检查不是等货架整点才执行；实际刷新发生在每个货架轮次的首次成功检查中，因此除了开启总开关后的立即执行，通常会在下一次 30 分钟检查时触发。

### 单次检查顺序

`checkRareShopTick()` 按以下顺序执行：

1. **读取当前货架。** 默认调用 `commerce.getRareShop()`，读取稀有商店（`shop_id = 8`）的货架、库存、单价、余额和 `nextRefreshTime`。读取失败只记录警告并结束本轮，不继续购买或刷新。
2. **确定货架轮次并载入状态。** 轮次键优先使用服务端 `nextRefreshTime`（秒或毫秒统一折算为秒），生成 `next:<秒>`；该字段缺失时退回自然日 `day:<日期>`。每个账号的状态保存在运行数据目录的 `rare-shop-state.json`（源码运行默认是 `core/data/rare-shop-state.json`，打包运行在可执行文件目录的 `data/`，可用 `FARM_DATA_DIR` 覆盖），包含 `date`、`cycleKey`、`refreshed`、`refreshedAt`、`bought`、`refreshFailures`、`nextRefreshAt`。轮次变化后旧轮次的已刷新、已购记录与失败计数不再生效。
3. **应用超变图鉴筛选（开关开启时）。** 通过 `illustrated.getMutantIllustratedStatuses()` 读取一次超变图鉴状态；读取失败或列表为空时记录警告并结束本轮，不购买也不刷新。候选种子必须至少有一个映射条目明确为未解锁，详见上一节。
4. **筛选当前货架的购买候选。** `decideRareShopTick()` 只保留同时满足以下条件的货架：`available === true`；`affordable === true`（余额已知且足够）；币种允许（当前只有金币）；通过超变图鉴筛选（若开启）；本账号本轮次尚未成功购买过的货架键。货架键由 `index:rewardId:unitPrice` 组成。
5. **先买当前货架。** `buySlots()` 逐格调用购买动作，每格购买数量取 `min(remaining, floor(balance / unitPrice), 999)`；成功后才把货架键加入 `state.bought`，某格失败只记录警告并继续处理其它格。默认购买函数为 `commerce.purchaseRareShop(index, count, { itemId, priceId, price })`。
6. **再看广告刷新。** 当前轮次尚未刷新且不在失败退避/停止状态时（`shouldRefresh` 为真），调用 `refresh()`；默认是 `commerce.refreshRareShop()`，其内部调用 `rareShopService.refreshWithAd()` 完成广告刷新并重新读取货架。成功后把 `state.refreshed` 置为 `true`、记录刷新时间、更新轮次键、清零失败计数，并清空旧货架的 `bought` 记录。
7. **购买新货架。** 只有刷新成功后才重新执行 `decideRareShopTick()`，对刷新后的货架再次逐格自动购买，并把新成功购买项并入本次结果；若开启了图鉴筛选，继续复用本次检查已读取的状态。先买后刷新是刻意顺序：官方提示未购买的货架会在刷新后被替换，先买当前货架可避免浪费本轮可买商品。
8. **处理刷新失败与释放结果。** 刷新抛出 `RARE_SHOP_AD_PERIOD_USED`（本周期广告次数已用完）、`RARE_SHOP_AD_UNAVAILABLE`（旧版本不可用）或 `RARE_SHOP_AD_NOT_COMPLETED`（`1044006` 广告未观看完成，自动化环境无法通过）时，会把本轮次标记为已处理，并输出一条 `info` 日志，不再每 30 分钟重复尝试；当前货架已经成功的购买保留，本轮不会购买新货架。其它未知临时失败会累计 `refreshFailures`：第 1 次退避 1 小时、第 2 次退避 4 小时，连续 3 次后停止本轮次自动刷新，日志带失败次数与下次重试时间，自动购买仍照常执行。只要已读完货架并进入本轮决策，即使刷新失败也会在结束前保存本轮状态。
9. **可选消息推送。** 存在成功购买项且 `rare_shop_purchase_notify === true` 时，返回标题「稀有商店已自动购买」的推送，内容为本次买到的种子名称与数量；`runRareShopTick()` 通过 `sendToMaster({ type: 'push_notify', ... })` 交给主进程发送。没有成功购买或未开启消息推送时不生成推送。

### 下单校验与流水

`commerce.purchaseRareShop()` 会在下单前重新读取实时货架并校验货架位、库存、限购数量和余额，再调用 `rareShopService.buySlot()` 发送 `ShopService.RefreshShopBuy`。成功购买会写入显式归因的货币流水，自动来源文案形如「稀有商店自动 已购买『紫薇种子』×3（金币 120000）」，手工来源为「稀有商店 …」。相关归因链路见 [货币流水请求级显式归因与活动文案修复](currency-ledger-attribution-fix.md)。

## 配置存储与兼容

- 默认配置在 `core/src/config/account-config-rules.ts`，后端类型在 `core/src/types/config.ts`，前端默认值在 `web/src/composables/settings/useAutomationSettings.ts`，前端类型在 `web/src/stores/setting.ts`。这些位置都只保留上表中的四个稀有商店自动购买字段。
- 账号设置通过现有多账号配置链路保存到各账号的 `automation`；账号配置的落盘位置、拆分与恢复见 [配置存储、迁移与缓存](config-storage.md)。
- 旧配置不需要手工迁移。`rare_shop_auto_refresh` 仍沿用来表示总开关；残留的 `rare_shop_allow_diamond` 不再被识别，后端仅按金币判断，因而不会出现「界面没有开关但后台仍自动花钻石」的情况。

> 注意：`docs/pr-shop-refresh-notifications.md` 是未合入分支的历史 PR 草案，其中 `rare_shop_auto_buy`、退役 `rare_shop_auto_refresh`、动态刷新排程等方案不在当前实现中。当前实现以本文为准：由 `rare_shop_auto_refresh` 总开关控制，后台按 30 分钟周期检查并在轮次内看广告刷新。

## 历史背景与回归保护

在恢复设置卡片之前，稀有商店自动购买的后端流程已经存在，但开关只写在旧版 `web/src/components/settings/AutomationSettingsTab.vue` 中；该组件没有被任何页面引用，而当前「设置 → 账号设置」实际渲染的是 `web/src/components/settings/AccountFeatureSettings.vue`，所以界面没有入口。现在已把「稀有商店」作为独立模块接入当前账号设置页，支持卡片总开关直接保存、卡片摘要以及弹窗内的四个开关。旧 `AutomationSettingsTab.vue` 仍保留但未挂载，钻石开关和文案也已同步清理；维护时不要把入口只加回旧组件。

| 回归范围 | 覆盖内容 |
| --- | --- |
| `web/tests/rare-shop-ui.test.mjs` | 当前 `Settings.vue` 引用 `AccountFeatureSettings.vue`；`rare_shop` 是独立卡片并排在「神秘商人」与「日常与活动」之间；弹窗渲染 `rare_shop_auto_refresh`、`rare_shop_only_locked_mutant_illustrated`、`rare_shop_allow_gold`、`rare_shop_purchase_notify` 四个开关，包含「只购买未解锁超变图鉴的作物」和「消息推送」；当前组件、默认值、store 与旧组件中不再存在 `rare_shop_allow_diamond` 或钻石购买开关文案 |
| `core/tests/rare-shop.test.js` | 候选筛选、先买当前货架与刷新后购买新货架的流程、每轮刷新一次与状态落盘、广告次数用完、不可用与广告未完成分支、未知错误退避与连续失败上限、金币自动购买、旧配置 `rare_shop_allow_diamond: true` 被忽略、超变图鉴种子映射与筛选、图鉴状态读取失败或为空时跳过、前后端接线引用 |
| `core/tests/illustrated-rewards.test.js` | `GetIllustratedListV2(type = 2)` 的读取与 `fruit_id → unlocked` 状态映射 |
| `core/tests/new-content-1204.test.js` | 后端默认自动化保守且只保留金币；默认对象不再包含 `rare_shop_allow_diamond`，新增超变图鉴筛选默认关闭 |

归档时的自动验证记录（2026-12-20 至 2026-12-21）：

| 检查 | 结果 |
| --- | --- |
| `pnpm -C web test`（含稀有商店 UI 契约） | 270/270 通过 |
| `pnpm -C web typecheck` | 通过 |
| `pnpm -C web build` | 通过 |
| `pnpm -C core build:ts` | 通过 |
| `node --test core/tests/rare-shop.test.js core/tests/illustrated-rewards.test.js core/tests/new-content-1204.test.js` | 26/26 通过 |
| `node --test core/tests/*.test.js` | 1097/1097 通过 |
| 合并到 `main` 后重跑相关 Web 与 Core 回归 | 26/26 通过；构建产物包含超变图鉴筛选与消息推送开关，不再包含 `rare_shop_allow_diamond` 或钻石自动购买文案 |

未进行真实账号、真实广告流程或浏览器桌面/移动端的人工验收。
