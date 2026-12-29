# 流水功能评估与优化计划

> 评估对象：`流水` 页面（货币 / 农作物 / 牧场 三个 tab）及其后端账本。
> 评估依据：代码走读 + 三个真实账号 `core/data/{currency-ledger,farm-ledger,ranch-ledger}` 2026-12-12 ~ 2026-12-28（17 天）全量只读统计 + 运行日志抽样。
> 结论先行：**功能框架完整（余额链不断、分页/汇总/筛选都有），但「归因口径」有三处硬伤让汇总数字不可信；其次才是交互与功能缺口。**

---

## 0. 现状一览

| 层 | 文件 | 规模 |
| --- | --- | --- |
| 存储 | `core/src/services/ledger-store.ts` | NDJSON 按天分片，30 天滚动，统一分页 |
| 货币流水 | `core/src/services/currency-ledger.ts`（539 行） | 4 币种；按余额观测记账；请求级归因 + 静态映射 |
| 农/牧场流水 | `core/src/services/operation-ledger.ts`（306 行） | 农场 5 种 op；牧场 20 种 action；统一「次数/经验/收入/支出」 |
| API | `core/src/controllers/admin/account-routes.ts` L646-683 | `GET /api/currency-ledger`、`GET /api/operation-ledger` |
| 前端 | `web/src/views/CurrencyLedger.vue`、`components/ledger/{Currency,Operation}LedgerPanel.vue`、`stores/{currency,operation}-ledger.ts`、`utils/operation-ledger-view.ts` | 三 tab；今日/3/7/30 天；货币筛选；动作 chip；连续同类合并；加载更多 |
| 已有文档 | `docs/currency-ledger-attribution-fix.md` | 上一轮「请求级显式归因」修复（12-20） |

数据量（30 天保留窗口内 17 天）：

| 账号 | 货币流水 | 农场流水 | 牧场流水 |
| --- | --- | --- | --- |
| 1（7.） | 5,243 条 | 3,324 条（sell 2,549） | 1,714 条（18 种动作） |
| 2（谕 Lv171） | 17,122 条 | 8,076 条（sell 7,645） | 2,136 条（19 种动作） |
| 3（谕 Lv64） | 3,770 条 | 8,736 条（plant 2,295 / buy_seed 2,107） | 2,276 条（20 种动作） |

---

## 1. 不足清单（带证据）

### P0 · 影响数字正确性

#### 1.1 「收获」在金币流水里是一类纯负数支出，实际是偷菜被护主犬看护扣的钱

| 账号 | gold「收获」行 | 金额合计 | 自家农场 harvest 次数 |
| --- | --- | --- | --- |
| 1 | 1,878 | −1,238,220 | 245 |
| 2 | 7,123 | −4,639,068 | 115 |
| 3 | 118 | −9,501 | 979 |

- 三账号的「收获」金币行 **100% 为负**（−16 ~ −2,270），而**收获本身不会扣金币**。
- 这些行 `method=PlantService.Harvest`，`candidates` 里 88%~93% 是 `VisitService.Enter/Leave`；acc1 有 1,878 行，其中 92.8% 挂着 `VisitService.Enter`。
- 机制：`core/src/services/friend/api.ts` L248-278 的 `stealHarvest()` **就是用 `gamepb.plantpb.PlantService.Harvest` 发偷取请求**（没有传 `ledgerAttribution`）；`core/src/services/pets.ts` L55 明确写着「作物被偷时，有 X% 概率触发看护，成功后扣除偷窃者一定金币」。日志里也能看到偷取成功后 1 秒内出现金币扣款行和出售到账行（如 acc1 12-12 05:02:07 gold −351 → 05:02:08 gold +117,880；acc2 12-12 01:37:28 −1,011 → 01:37:29 +244,558）。
- 后果：
  - 页面出现大量红色「收获 −1120」，语义完全错；
  - 汇总卡里「收获」成了支出大类，但金额只占报告的 0.01%~0.27%，属于又显眼又误导；
  - 偷菜的真实成本（罚款）被记到"收获"，无法回答「偷菜到底赚不赚」。
- 另：acc1 有 481/1,878、acc2 约 5,000 条 Harvest 负数在 2 秒窗口内**没有任何候选请求**（推送晚到或偷取动作与推送间隔大），这部分连 `candidates` 都是空，只能靠改写入侧解决。

#### 1.2 买种子的钱被记到「种植」而不是「商店购买」

- acc3：`PlantService.Plant` 金币支出 **1,865 条 / −3,437,424**，与农场流水 `buy_seed` 逐条同额同秒（**1,865 / 1,865 全部匹配**）；同账号另有 242 条 `ShopService.BuyGoods` 也匹配 `buy_seed`。
- 原因：`core/src/services/farm/planting.ts` L1226 `plantingDeps.buyGoods()` 发 `ShopService.BuyGoods`，**没有显式归因**；紧接着 L159 发 `PlantService.Plant`。推送到达时两条写请求都在途/刚完成，`pickAttribution()` 取「最新写请求」——通常选到 Plant。
- 后果：「种植」被统计成金币支出（acc3 有 1,865 条红色「种植 −1560」）；「商店购买」被低估；用户看不到买种子到底花了多少钱。
- 同一类问题也可能命中 `MallService.Purchase`、`ShopService.BuyGoods`（手动买种子/化肥等没有显式归因的调用点）。

#### 1.3 汇总卡把「登录校准」当作经营收支，净收益会被离线变化扭曲

| 账号 | 30 天金币净收益（页面显示） | 剔除 login_sync 后 | login_sync 金币明细 |
| --- | --- | --- | --- |
| 1 | +333,815,402 | +306,840,977 | +34.86M / −7.89M（10+/10−） |
| 2 | **−755,222,530** | **+363,282,085** | +95.24M / **−1,213,747,012**（28+/14−） |
| 3 | +4,072,098 | +7,229,802 | +0.93M / −4.09M（2+/6−） |

- acc2 页面显示净收益 **负 7.55 亿**，实际经营是 **正 3.63 亿**——符号都反了。原因是离线期间（手机操作/其它端）的余额差一次性记成 `login_sync` 并原样进入 `income/expense/net`。
- 「服务端推送（无对应请求）」同理：acc1 10 条 −747,000、acc2 29 条 −599,570、acc3 12 条 −350,854，都是未归因项却计入收支。
- 汇总卡是页面最显眼的位置，用户第一眼就会被这个数字误导。

#### 1.4 仍残留「其他变动（未登记的请求）/（未匹配到对应请求）」与泛化文案

按 `readLedger(days=30)` 实际返回的 summary 分组：

| 原因 key | 页面文案 | acc1 | acc2 | acc3 |
| --- | --- | --- | --- | --- |
| `RanchLabService.ResearchAnimal` | 其他变动（未登记的请求） | 9 | 9 | 9 |
| `SolarTermsV2Service.AnswerSolarTerms` | 其他变动（未登记的请求） | 1 | 1 | 1 |
| `CardBookService.ClaimBookProgressReward` | 其他变动（未匹配到对应请求） | 1 | — | 1 |
| `ActivityService.Operate` | 活动操作（泛化） | 3 | 11 | 1 |
| `ShopService.BuyGoods` | 商店购买（泛化、无商品名） | 5 | 8 | 242 |
| `MallService.Purchase` | 商城购买（泛化、无商品名） | 5 | 16 | 6 |

- `RanchLabService`、`SolarTermsV2Service` 两个服务连 `SERVICE_LABELS` 都没有；`CardBookService.ClaimBookProgressReward` 是历史旧兜底，但 `friendlyReason()` 的重解析只覆盖 `TravelService.*`，所以读出来仍显示「未匹配到对应请求」。
- `ActivityService.Operate` 仍有未显式归因的调用点（每条都带金额但看不出在干什么）。

#### 1.5 候选（`candidates`）噪声：约 81%~88% 的流水行挂着无关的 `VisitService.Enter/Leave`

| 账号 | 有 candidates 的行 | 其中含 `VisitService.*`/`GlobalSceneService`/心跳 等噪声 |
| --- | --- | --- |
| 1 | 4,575 / 5,243 | 4,249（81.0%） |
| 2 | 15,216 / 17,122 | 14,969（87.4%） |

- 这些是 `VisitService.Enter/Leave`（巡查好友农场）、`GlobalSceneService.PlayerSceneLogin` 等「场景切换」方法——它们被登记进 `METHOD_LABELS` 当作写方法，于 `pickAttribution` 里进了 `recentWrites` 候选，又通过 `withCandidates()` 存进每条流水。
- 后果：hover「同时进行: VisitService.Enter, VisitService.Leave…」几乎都是噪声，排查价值≈0；还占存储（每行多 2~3 个字符串）。

#### 1.6 钻石流水全空

- acc1/2/3 的 `diamond` 流水 **0 条**。钻石只有收到 `RechargeInfoNotify` 推送或主动调 `getDiamondBalance()`（`pay.ts`）才记；实际运行中几乎没人调用，`balance_refresh` 归因 0 条命中。
- 页面没有「钻石为何为空」的任何解释，看起来像功能坏了。

---

### P1 · 可用性与功能缺口

#### 1.7 货币流水交互能力薄

| 能力 | 现状 |
| --- | --- |
| 搜索（商品名/原因/金额） | 无 |
| 按原因/分组筛选 | 无（只有 4 币种 + 全部） |
| 导出 CSV / JSON | 无 |
| 自定义日期区间 | 无（只有 今日 / 3 / 7 / 30 天） |
| 自动刷新 | 只靠 `visibilitychange` + 手动「刷新」 |
| 趋势图 / 按天汇总 | 无（列表是平铺，没有日期分组头） |
| 按日期跳转 | 无 |
| 汇总卡原因明细 | 只显示 `reasons.slice(0, 3)`；acc1 金币有 21 个原因分组、acc3 有 26 个，其余上不了卡片 |
| 精确数字 | 列表用 `formatWanAmount` 显示「34.86万 / 1.23亿」，看不到精确值（hover 只有 `balanceBefore → balanceAfter`，没有 `delta` 原值；summary 的整数没处看） |

#### 1.8 30 天数据下翻页很累

- 每页 100 条：acc2 30 天 17,122 条 = **172 次「加载更多」**；单日最多 1,482 条（15 页）。acc1 30 天 5,243 条 = 53 页。
- 每次 `fetchMore` 后端都 `readEntries` 全量解析 + 排序 + 过滤再切片（acc2 30 天全量约 55ms，尚可，但翻 172 页就是 172 次全量解析）。
- 游标是 `id` 精确匹配：跨零点或列表被清理时 `cursorInvalid` → 前端整表重拉回到第一页（丢弃已加载的 100n 条）。

#### 1.9 时间列用浏览器本地时区，账本按服务器时区切天

- `CurrencyLedgerPanel.formatTime`、`OperationLedgerPanel.clock` 用 `new Date(ts)` 的本地 `getHours()`；账本按 `CONFIG.timeZone`（默认 Asia/Shanghai）切天，`dayLabel` 用服务器日期串。
- 用户机器不在东八区时，会出现「今天 · 12-27」分组里显示 `12-26 16:xx` 的错位。

#### 1.10 农作物/牧场流水的数据不完整，做不了单位经济

- 农场 `sell`：**所有账号 0 条**带 `unitPrice`（acc1 0/2549、acc2 0/7645、acc3 0/1173）；只有 `goldEarned`。
- 农场 `harvest`：`fruitNum` 从未写入（acc3 0/979）；`exp` 有（来自配置值，不含土地加成）。
- 农场 `fertilize`：没有成本字段（用了多少化肥、折多少金币都没有）→ 汇总里「支出 = 买种子」而已。
- 牧场：`costs`/`rewards` 里混着非标准物品（编号 1008 松果、7002 便便、90000 数量的「普通罐头桶」等），标准指标只认 1007 金券与 1102 经验；有 2 / 29 / 7 条牧场记录既无 costs 也无 rewards。

#### 1.11 测试与契约缺口

- 前端：`web/tests` 只有 `operation-ledger-view.test.mjs`（纯函数），**没有任何测试覆盖 `CurrencyLedger.vue` / `CurrencyLedgerPanel.vue` / store**。
- 后端：`currency-ledger.test.js` / `operation-ledger.test.js` 覆盖了核心函数，但**没有 HTTP 路由参数（days/currency/limit/before 越界与非法值）测试**。
- 缺少一组「归因口径」的固定夹具回归（如：偷菜扣款必须不是「收获」、买种子必须是「商店购买」）。

---

### P2 · 偶发/长期

- **推送 2 秒窗口**：`RECENT_WINDOW_MS = 2000`，晚到的推送落为 `server_push`（acc2 有 29 条 −599,570）。`docs/currency-ledger-attribution-fix.md` §后续维护约定 5 已提到用 traceId + 两阶段补全，尚未实现。
- **`observeDelta` 静默丢弃**：进程重启后首次推送若只有 delta、本地还没有可信基线，会直接丢；直到下一次 `observeBalance` 把它并入 `login_sync`。
- **推送乱序**：`ItemNotify.count` 是总量，乱序到达的旧推送会被当成新余额产生反向 delta（现无序号/时间戳校验）。
- **巨额的「升级土地」缺明细**：acc1 −440,000,000（2 条）、acc2 −2,035,600,000（4 条）、acc3 −63,700,000（21 条），是真实大额支出，但文案只有「升级土地」，没有哪块地升到几级、单价多少。
- **文档未同步**：`docs/CHANGELOG.md`、`docs/currency-ledger-attribution-fix.md` 还没有记录本轮之后的发现。

---

## 2. 优化计划（按优先级分期）

> 原则：先改「写入时归因」（改一次，之后所有新数据都是对的），再改「读取时重解析」（把 30 天存量救回来）；UI 改动放最后。每期独立可验收、可回滚。

### 阶段 0 · 口径止血（P0，预计 1 个工作日）

| # | 任务 | 改动点 | 验收 |
| --- | --- | --- | --- |
| 0.1 | 偷取/帮收的 `Harvest` 显式归因 | `core/src/services/friend/api.ts`：`stealHarvest()` 的 `sendMsgAsync` 传 `ledgerAttribution: { key: 'steal.harvest', label: '偷取好友作物（被护主犬看护扣款）', summary: '偷取好友作物' }`；`helpHarvest()` 同法标 `help.harvest`（帮收不扣款，用于区分自家收获） | 新产生的偷菜扣款不再显示「收获」；`PlantService.Harvest` 只剩自家收获（不产生金币行） |
| 0.2 | 买种子显式归因 | `core/src/services/farm/api.ts` 的 `buyGoods(goodsId, num, price, ledgerAttribution?)` 透传；`planting.ts` L1226 调用处传 `{ key: 'farm.buy_seed:' + seedId, label: '购买种子「名」×N（金币 M）', summary: '购买种子' }`（`seedName`/`price` 调用点都有） | acc3 新产生的买种子支出记为「购买种子」；「种植」不再出现金币负数 |
| 0.3 | 候选去噪 | `currency-ledger.ts` 的 `withCandidates`/`pickAttribution`：把 `VisitService.Enter/Leave/EnterHomestead/LeaveHomestead`、`GlobalSceneService.*` 等「纯场景切换」排除出候选（它们不该被当写请求候选）；`candidates` 最多保留 2 个去重 | 新流水 hover 的「同时进行」不再出现 VisitService/GlobalScene；旧数据读取时也可过滤展示 |
| 0.4 | 汇总口径拆分（**已按用户补充调整**） | `readLedger()` 返回 `summary` 时把 `login_sync`、`server_push`、`balance_refresh` 单独成组（`unattributed`），经营口径另放 `operating`；**离线校准记录保留并照常入列表与明细**，只是不再混进经营净收益。页面 KPI 卡显示「经营净额（不含离线校准）」+「未归因（离线校准等）N 笔」一行小字；旧字段 `income/expense/net/count` 保留为全量口径兼容 | acc2 30 天：总净额约 −7.52 亿，经营净额 **+3.67 亿**，未归因 −11.19 亿（离线校准净 −11.19 亿 + 服务端推送），两桶相加 = 总净额（同一份数据回归） |
| 0.5 | 读取时重解析历史条目 | `friendlyReason()` 增加：① `reasonKey === 'PlantService.Harvest' && delta < 0` 且（`candidates` 含 `VisitService.*` 或 method 为 Harvest 但 2 秒窗口无自家收获上下文）→ 展示为「偷取好友作物（被护主犬看护扣款）」；② `PlantService.Plant && delta < 0` 且金额与同账号农场流水 15 秒内 `buy_seed.totalCost` 相同 → 「购买种子」；③ `CardBookService.*` 旧兜底也重解析；④ 新登记 `RanchLabService`、`SolarTermsV2Service` 服务名与对应方法文案 | 历史 30 天 acc1/2/3 的「收获/种植」支出消失；`readLedger` 回归测试断言旧数据标签 |
| 0.6 | 补齐剩余泛化/未登记文案 | `SERVICE_LABELS` 加 `RanchLabService: '牧场培育'`、`SolarTermsV2Service: '节气'`；`METHOD_LABELS` 加 `RanchLabService.ResearchAnimal`、`SolarTermsV2Service.AnswerSolarTerms`、`CardBookService.ClaimBookProgressReward`；`ActivityService.Operate` 剩余调用点逐个显式归因（先 grep 出无 `ledgerAttribution` 的 `Operate` 调用）；`ShopService.BuyGoods`/`MallService.Purchase` 在主要调用点带商品名 | `readLedger(days=30)` 不再出现「未登记的请求/未匹配到对应请求」；活动操作全部带具体动作 |
| 0.7 | 钻石：不做任何特殊处理（**按用户两次补充取消**） | 钻石功能用户从未使用、没有余额，是正常状态，不是故障。**不做**基线 RPC（不调 `getRechargeInfo`），**也不加**任何钻石专属空态文案/标记——钻石与其它币种完全一样：有记录走通用列表与汇总，没记录显示与其他币种相同的通用空态「暂无货币流水，运行后每笔金币、点券、钻石、金豆变化会自动记录。」已有的 `getDiamondBalance → observeBalance` 记账路径不动 | 代码里不存在 `diamond` 专属空态分支；三账号 `summary.diamond` 缺失不报错 |

阶段 0 测试：`core/tests/currency-ledger.test.js` 增用例（偷菜扣款不计入收获、买种子归因、汇总排除 login_sync、候选过滤 VisitService、历史重解析）；`core/tests/ledger-attribution.test.js` 增静态契约（friend/api.ts、farm/api.ts 的 `ledgerAttribution` 透传）。回归基线：现有 1217 个 core 测试 + 317 个 web 测试全绿。

### 阶段 1 · 页面可用性（P1，预计 1~1.5 天）

| # | 任务 | 改动点 | 验收 |
| --- | --- | --- | --- |
| 1.1 | 原因筛选 + 搜索 | 后端 `readLedger` 增 `reason`（前缀/精确匹配）与 `keyword`（对 reason/summaryLabel 模糊）+ 返回 `reasonOptions`；前端货币页加原因下拉/搜索框，URL 记忆 | 选「宠物旅行自动 购买"大鸡腿"」只显示相关行 |
| 1.2 | 导出 | 新 `GET /api/currency-ledger/export?days=&currency=&reason=`（CSV，UTF-8 BOM，字段：时间/币种/变动/变动后余额/原因/摘要/方法/候选/货币 id）；农场/牧场流水同理 | 30 天数据 1 秒内下载，Excel 可读 |
| 1.3 | 分页体验 | 页大小 100→200（后端上限 500 已支持）；`before` 游标失效时保留已加载条目并 toast「数据已刷新」而不是整表清空；列表按天插日期分隔头（与农场/牧场一致）；`dayCounts` 同口径 | acc2 30 天翻页次数 172→86；跨零点不再白屏 |
| 1.4 | 汇总卡展开 | `summaryCards` 的 `reasons.slice(0,3)` 变成可展开全部（或「+N 项」折叠）；KPI 加精确数字 title；`signed()` 对 0 显示 `0` 不上绿色 | acc1 金币 21 个原因分组全部可见 |
| 1.5 | 时区统一 | `formatTime`/`clock` 改用服务端下发的 `serverTimeZone`（或把 `today/startDate` 一并下发做本地化换算） | 把系统时区改成 UTC 后，分组与时间仍对齐 |
| 1.6 | 自动刷新 | 货币页在可见时 30s 轮询一次（复用 `visibilitychange` 暂停），农场/牧场页 60s；提供开关 | 自动化运行中页面 30 秒内看到新流水 |
| 1.7 | 空态与引导 | 仅保留两条通用空态：有筛选无结果「当前筛选条件下没有明细，试试清空原因或关键字。」；无记录用原通用引导文案。**不按币种特判**（钻石不单列说明）、不加 `degraded` 类提示 | 三账号任一币种无记录时显示同一句通用引导；有筛选时显示清空提示 |

### 阶段 2 · 单位经济与深度分析（P2，预计 2~3 天，可拆分）

| # | 任务 | 说明 | 验收 |
| --- | --- | --- | --- |
| 2.1 | 补全农场流水字段 | `recordSell` 写入每个 item 的 `unitPrice`（按出售时仓库价/回包折算）；`recordHarvest` 写 `fruitNum`（本次实际入库数量，可从背包差或 harvest 回包取）；`recordFertilize` 写化肥数量与折算金币 | 30 天后可算「某作物：种子成本＋化肥成本 → 收获数量 → 出售收入 → 净利/块/天」 |
| 2.2 | 牧场标准指标扩展 | 成本/收益统一拆成「金券 / 经验 / 其它物品（带名称与数量）」；`feed` 的罐头桶按剩余时长折算；「既无 costs 也无 rewards」的记录补上字段 | 牧场页每行可见「花什么、得什么」；汇总把物品项单列 |
| 2.3 | 趋势与对比 | 货币：按天收支柱状 + 累计净收益折线（近 7/30 天）；农场/牧场：按天的次数/收入/支出迷你图；点击柱回到对应日明细 | 页面能一眼看出「哪一天花钱最多」 |
| 2.4 | 归因两阶段补全 | 按 `docs/currency-ledger-attribution-fix.md` 约定：请求带 traceId，推送到达先记「待确认」，回包到达后用结果补全（或超时保留「未归因」）；扩展 `RECENT_WINDOW_MS` 或改为按 traceId 匹配 | 晚到 >2s 的推送不再落成「服务端推送」；`observeDelta` 基线未就绪时不再静默丢失 |
| 2.5 | 大额支出明细 | `PlantService.UpgradeLand` 归因带「地块#"n" 升至 LvM（金币 K）」；`UnlockLand` 同理 | 流水能读出每次升级哪块地花多少钱 |
| 2.6 | 前端测试补齐 | `web/tests/currency-ledger-view.test.mjs`（新）：筛选/分组/格式化纯逻辑；组件级静态契约；后端 HTTP 路由非法参数测试 | 新增 ≥10 个前端用例、≥4 个路由用例 |

### 明确不做 / 暂缓

- 不改账本存储格式（NDJSON 按天分片够用、可读、可回滚）；30 天滚动保留不动（要做更长保留另立项，涉及磁盘与隐私）。
- 不做账本跨设备同步、不做云端。
- 不改推送乱序处理（2.4 里一并评估，属高风险改动）。
- UI 视觉重做不在本期范围（保持现有卡片/列表风格，只加功能）。

---

## 3. 风险与回滚

| 风险 | 应对 |
| --- | --- |
| 读取时重解析把正常条目错判（如自家收获恰好也被标成 Harvest 负数） | 0.5 的规则只针对「金币且为负」的 Harvest；自家收获不产生金币行，理论上不会误伤；上线前对 acc1/2/3 的 30 天数据做「改前/改后」标签 diff，人工抽检 20 条 |
| 改 `buyGoods` 签名影响调用方 | 参数可选，缺省行为不变；先 grep 所有调用点（`planting.ts`、`mall.ts` 等） |
| 汇总口径拆分后前端/用户不习惯 | 默认显示「经营净收益」，离线校准/未归因以小字单列；保留原 `net` 字段兼容 |
| 阶段 0 改动与工作区未提交改动冲突 | 本轮只交付计划，未动代码；实施前先确认工作区状态、按文件逐个改 |

## 4. 一页总结

1. **先修三处口径硬伤**（约 1 天）：偷菜罚款不再记「收获」、买种子不再记「种植」、汇总排除「登录校准/未归因」。这三处直接影响页面最显眼的数字。
2. **再补交互能力**（约 1~1.5 天）：原因筛选、搜索、导出、分页体验、汇总卡展开、自动刷新、时区统一。
3. **最后做深度分析**（约 2~3 天）：农场/牧场流水补全字段，支持单位经济核算与趋势图；归因两阶段补全。

---

## 5. 实施记录（2026-12-28）

### 续作 · 2026-12-28 12:35（「继续按计划执行」）

按 §1 里列出的遗留清单补齐完成：

- **2.2 牧场标准指标扩展（完成）**：核心标准指标仍是「金券(1007)收入/支出 + 牧场经验(1102)」，其余物品（松果、便便、幼崽、罐头桶、罐头、化肥、点券奖励等）不再被埋没在明细里：
  - 后端 `operation-ledger.ts` 牧场 `summary.otherItems = { consumed[], gained[] }`，按物品 id 合并数量降序（范围 = 全部记录，同 summary 口径、不受 op 筛选与分页影响；农场没有该字段）；
  - 前端 `OperationLedgerPanel.vue` 牧场页新增「其它物品（金券、牧场经验以外）」卡片：获得（绿）/消耗（红）两列，各显示前 8 项，可「展开其余 N 项 ▾ / 收起 ▴」，每项悬停显示精确数量与物品 ID。实测 acc2 今日：获得 19 种 / 消耗 32 种（松果、梅花鹿崽、普通罐头桶…）。
  - 未做：罐头桶按剩余时长折算成等价物、把物品折成金券估值（没有官方定价，不臆造）。
- **2.3 趋势与对比（已撤销 · 用户 12:46 反馈「这个图删了吧 用处不大」）**：12:35 曾按计划实现并上线（货币 `readLedger.daily`、`queryLedger.daily`、`web/src/utils/ledger-trend.ts`、`web/src/components/ledger/LedgerTrendChart.vue`、两个面板的趋势卡、`web/tests/ledger-trend.test.mjs`），用户看过实际页面后认为用处不大，已**全部删除**：后端不再返回 `daily`（`currency-ledger.ts` 的 `buildCurrencyDaily/enumerateDays` 与 `operation-ledger.ts` 的 `DailyPoint`/daily 汇总一并移除）、前端两个面板与两个 store 的 `daily`/趋势卡/点柱定位/`#currency-day-*`/`#op-day-*` id 全部移除、三个趋势文件删除；`ledger-routes.test.js` 改为断言接口**不含** `daily`。其它功能（摘要、筛选、导出、牧场 otherItems、URL 记忆、自动刷新、fruitNum 等）不受影响。
- **2.1 余项（完成可做部分）**：
  - 逐地块 `fruitNum`：`land-analysis.ts` 在 `harvestableInfo` 补 `fruitNum`（配置 `fruit.count` 预计单块产量），`scheduler.ts` 两处 `recordHarvest` 透传；`operation-ledger.ts` 的 `extras` 新增 `harvestExpectedFruit`（预计产量合计）与 `fertilizeLands`，`harvestFruitCount` 仍以回包 `fruitGains` 实际入包为准（旧记录两者皆无时为 null）。只对新写入的记录生效。
  - 肥料金币成本：**仍不做**——官方 `ItemInfo` 里普通/有机化肥容器及化肥道具无金币售价/回收价字段，强行折算会编价格；流水已记录肥料名、次数、地块数、地块列表。
  - `farmExtrasText` 显示优先级未变（先实际入包数，再均价；预计产量字段已返回，待页面后续加展示）。
- **1.x 补齐（全部完成）**：
  - 1.1 URL 记忆：`CurrencyLedger.vue` 用 vue-router `route.query` 恢复与写回 `?tab=&days=&currency=&reason=&keyword=`（操作页 `tab=farm|ranch&days=&op=`），`router.replace` 不产生历史记录；刷新或分享链接后同名筛选保留。
  - 1.3 农/牧场页大小 100→200（`web/src/stores/operation-ledger.ts` `PAGE_SIZE = 200`），与货币一致。
  - 1.6 自动刷新分档：货币 30 秒、农/牧场 60 秒（`OPERATION_REFRESH_MS = 60000` 独立定时器，隐藏/正在加载/加载更多/导出中均跳过）；checkbox 关闭时两个定时器都清。
  - 货币日头「已加载 N 笔」保持（后端只对操作流水提供全量 dayCounts；货币按 loaded 计数已足够，不另增字段）。
- **2.6 路由级单测（完成）**：新增 `core/tests/ledger-routes.test.js`（4 用例，不监听端口、不连服务端）：用 fake express app 收集 `mountAccountRoutes` 注册的 handler，直接调用——货币读取透传 reason/keyword 并返回 daily/today/timeZone、缺账号 400；货币导出返回 `text/csv; charset=utf-8` + 附件文件名 + BOM CSV 且 620 条跨多页全量导出、关键字无匹配只出表头；农/牧场导出 scene 校验与中文明细列、非法 scene 400；操作读取返回 daily 与牧场 otherItems、op 筛选联动。新文件自动进入 `current-change-coverage` 语料，core 全量 **1247/1247** 通过。
- **2.4 traceId 两阶段归因：仍暂缓（未做）**。原因不变：需要改请求/推送匹配机制与落盘格式，属于计划里明确标注「高风险、暂缓」的一项；当前早先的「方向过滤」已把最致命的一类错误（出售入账被归到收获/偷取）解决。

本轮测试（12:35 当时）：core `tsc` 通过 + 全量 1247/1247；web `vue-tsc -b` 通过 + 全量 328/328；`vite build` 通过；dev 于 12:34 重启（三账号登录成功、`GET /` 200、日志错误类 0）。真实数据只读验证：`readRanchLedger` 返回 otherItems；重启后 40 秒内自动巡检尚未产生新的收获记录，`fruitNum` 写入待下次收获后可在页面看到（逻辑与单测已覆盖）。**趋势图删除后**（12:46）重新跑 tsc/测试/构建与 dev 重启，见下方「撤销趋势图」记录。

**仍未做**：2.4 traceId 两阶段归因；罐头桶按时长折算；旧账历史大额误归因（不自动改写）；浏览器人工验收。

### 下午补丁 · 2026-12-28 12:00（复查时发现并修复的回归）

- **回归现象**：凌晨 02:41 重启后首轮回放发现，`farm.manual.harvest` / `steal.manual.harvest` 出现了**正数**金币行（如 acc1 `+3,412,800`、`+12,892,800`，acc1/acc2 各数笔 `+20万~29万`），对应时段的出售入账却少了。根因：凌晨版 `pickAttribution` 的优先级是「2 秒内最近完成的显式归因 > 在途普通写请求」，收获/偷取刚回包后紧接着 `ItemService.Sell` 在途时，出售的入账被刚完成的收获/偷取显式归因抢走，而收获本身不产生四币。
- **修复 1（写入时，方向过滤）**：`LedgerAttribution` / `LedgerAttributionHint` / `buildLedgerAttribution` 新增可选 `direction: 'in' | 'out' | 'none'`。网络层在推送到达时按 `delta` 正负（或 `count` 相对更新前余额）把方向传给 `pickAttribution(pending, recent, now, direction)`；`directionCompatible` 让方向不相容的显式归因不参与（只扣款的偷取/购买不能解释入账，只入账的领奖不能解释扣款）；`direction:'none'`（自家收获、帮收、商城免费礼包）既不作归因也不进候选。未声明方向的旧归因行为不变（兼容）。已声明：偷取=out、自家收获=none、帮收=none、升级/解锁土地=out、买种子三处=out、商城/道具/稀有/神秘/装扮购买=out、节气=in、牧场培育=out；雪乡围炉祈愿/兑换不限定（可能奖励四币）。
- **修复 2（读取时，凌晨错账救回）**：`friendlyReason` 新增 `saleProceeds`：带显式收获/偷取键的正数金币/金豆行，若候选里有 `ItemService.Sell` 或同账号农场流水 ±1.5s 内有金额吻合（金豆行只需邻近有 sell）的 `sell`，读成 `ItemService.Sell`「出售」并清除错位候选；无证据的正数保持原样；负数偷取扣款不受影响。**不改磁盘**。验证：凌晨时段 acc1 121 条 / acc2 461 条 / acc3 83 条中，带正数的 harvest 行修复后剩余 0 条。
- **修复后验证**：12:08 重启加载后新写入的流水：acc1 12:11 偷取 `-747` 后 4 秒出售 `+205,440` 与金豆 `+27` 正确归 `ItemService.Sell`；acc2 数笔偷取负数与出售正数各自正确；新写入的 harvest 类行全部为负数（偷取扣款）。日志 `TypeError / ReferenceError / SyntaxError / Cannot find module / unhandled` 为 0。
- **测试**：`currency-ledger.test.js` 新增 4 个用例（方向过滤、in 归因不抢扣款、direction:none 不进候选也不作原因、凌晨错账修复含无证据不猜与负数不受影响）；`ledger-attribution-write-sites.test.js` 新增方向声明静态契约；`mystery-shop-cache.test.js`、`rare-shop.test.js` 的 deepEqual 期望补 `direction:'out'`。core 全量 1242/1242 通过。
- **仍未处理**：凌晨时段还有个别被错记到其它键的正数行，如 acc2 `ItemService.Use +10,000`（同气连枝礼包被记成使用道具，属归因噪声，无把握自动改写）；旧账历史大额误记（见遗留）同样不自动改写。

> 按计划落地了阶段 0 全部、阶段 1 全部，以及阶段 2 的一部分（2.1 部分字段、2.5 升级明细、2.6 测试）。未做：2.2 牧场指标全量扩展（仅保留原有金券/经验口径）、2.3 趋势图、2.4 traceId 两阶段归因。未提交 git。

### 已落地

| 项 | 状态 | 落点 |
| --- | --- | --- |
| 0.1 偷取/帮收/自家收获显式归因 | 完成 | `friend/api.ts`：偷取 `domain:'steal'`（label「偷取好友作物（被护主犬看护扣款）」）；帮收 `domain:'help'`；`farm/api.ts` 自家 `domain:'farm', action:'harvest'`。读取时 `steal.auto/manual.harvest`、`help.auto/manual.harvest` 归并到 `steal.harvest` / `help.harvest` 同一业务分组 |
| 0.2 买种子显式归因 | 完成 | `farm/api.ts` `buyGoods(goodsId, num, price, ledgerAttribution?)`；`planting.ts` 三处调用（`purchaseSeed`、成长任务买种子、`autoPlant`）都传 `domain:'farm', action:'buy_seed'`（带种子 id、名称、数量、金额）。首轮写入的显式 key 会走 `buildLedgerAttribution` 成为 `farm.auto/manual.buy_seed:<seedId>`，读取时折叠回 `farm.buy_seed:<seedId>`，与旧账重解析结果同组 |
| 0.2+ 其余写请求归因 | 完成 | 商城购买/自动买化肥/免费礼包（`commerce.ts`、`mall.ts`）；道具商店（`commerce.ts`）；装扮商店（`skin-shop.ts`）；雪乡围炉祈愿/兑换（`winter-wish.ts`）；节气答题/领奖/季度奖励（`solar-calendar.ts`）；牧场培育 `ResearchAnimal`（`ranch/actions.ts` + `ranch/transport.ts` 可选 attribution）；`UpgradeLand`/`UnlockLand` 带土地编号（`farm/api.ts`），`scheduler.ts` 升级时把升级前等级传入 →「土地#n 升级（LvX → LvX+1）」 |
| 0.3 候选去噪 | 完成 | `currency-ledger.ts` 新增 `SCENE_ONLY_METHODS`（VisitService.Enter/Leave/EnterHomestead/LeaveHomestead、GlobalSceneService.*）与 `isNonAttributableMethod`，`withCandidates`/`pickAttribution` 统一用它：场景切换既不能当候选也不能当主归因；候选按方法去重；只有场景切换在途时归 `server_push`。静态方法名映射（`isNonMonetaryMethod`/`describeMethod`）不动，旧条目仍可读 |
| 0.4 汇总拆分 | 完成 | `summarize()` 每个币种保留旧字段（全量），新增 `operating` 与 `unattributed` 两桶（各含 income/expense/net/count/reasons）；`readLedger` 返回 `reasonOptions`（含 `unattributed` 标记与历史合并项 `prefix:PlantService.Harvest`）；前端 `operatingOf`/`unattributedOf` 对旧接口兜底从 reasons 推算 |
| 0.5 历史重解析 | 完成 | `friendlyReason(entry, ctx)`：① 旧兜底「未匹配到对应请求 / 未登记的请求」且方法已登记为具体写操作 → 按新映射改写（未知服务/只读/翻译不变的不动）；② 金币负数且 `PlantService.Harvest` → `steal.harvest`「偷取好友作物（被护主犬看护扣款）」，正数/非金币保持「收获」；③ 金币负数且 `PlantService.Plant` → 用同账号农场流水按「同额（±2%）+ 20 秒内」匹配 `buy_seed`，命中才改「农场 购买种子「X」×N（金币 M）」；无匹配保持「种植」。只改读取展示，不改磁盘 |
| 0.6 文案补齐 | 完成 | `SERVICE_LABELS` 加 `RanchLabService:'牧场培育'`、`SolarTermsV2Service:'节令'`；`METHOD_LABELS` 加 `RanchLabService.ResearchAnimal`、`SolarTermsV2Service.AnswerSolarTerms/ClaimSolarTermsV2/ClaimSolarSeason` |
| 0.7 钻石 | 取消（不做） | 不新增 RPC，也不加任何钻石专属说明；空态与其它币种共用同一句通用引导 |
| 1.1 原因筛选 + 关键字 | 完成 | `readLedger` 新 query：`reason`（精确 reasonKey；`prefix:<key>` 前缀；`<业务键>:*`）、`keyword`（原因/汇总组/方法/归因键不区分大小写包含）；返回 `matched`、`reasonOptions`。**筛选只收窄明细，`summary` 仍是整个时间范围（币种筛选内）的全量**，面板显示「筛选后 N 笔（上方汇总仍为当前时间范围全量）」；关键字输入 300ms 防抖 |
| 1.2 CSV 导出 | 完成 | `core/src/services/ledger-export.ts`（纯函数，BOM、CRLF、公式前缀转义、服务端时区）；`GET /api/currency-ledger/export`（`days/currency/reason/keyword`）、`GET /api/operation-ledger/export?scene=farm|ranch&days=&op=`；挂在 `/api` 统一鉴权下，只读账本，按游标翻页最多 100 页 × 500 条；前端按钮在货币面板与农/牧场面板 |
| 1.3 分页与日头 | 完成 | 货币 `PAGE_SIZE 100→200`；`cursorInvalid` 保留已加载明细、提示「列表已刷新」并回首页重拉；`加载更多` 失败单独 `loadMoreError`，不替换已加载列表；`readLedger` 每条明细附服务端时区 `day`，面板按天成组、显示 `今天 / 昨天 / MM-DD` 与「已加载 N 笔」 |
| 1.4 汇总卡 | 完成 | 卡片展示**经营净额**（精确数字 title：收入/支出）与经营笔数；有未归因时小字「未归因（离线校准等）N 笔 ±X」；经营桶 reasons 先显示前 3，可「展开其余 N 项 ▾ / 收起 ▴」；`signedText(0)` 返回 `0` 不带颜色方向 |
| 1.5 时区 | 完成 | `readLedger` 返回 `timeZone`、`today`（`operation-ledger` 也补 `timeZone`）；前端新 `formatInTimeZone(ts, tz)` 用于货币与农/牧场时间；分组用服务端 `day`，不靠浏览器本地时间 |
| 1.6 自动刷新 | 完成 | `CurrencyLedger.vue`：页面可见时每 30 秒重拉当前 tab（加载中/加载更多/导出中不叠加；`document.hidden` 跳过），可勾选「自动刷新」关闭；`onUnmounted` 清理定时器 |
| 1.7 空态 | 完成 | 仅两条：有筛选无结果「当前筛选条件下没有明细，试试清空原因或关键字。」；其它保留原通用引导文案。钻石不单列说明 |
| 2.1 农场流水字段 | 部分完成 | 出售：`warehouse.ts` 按结算配置给每个果实写 `unitPrice`（只为参考，旁路失败不影响出售）；收获：`scheduler.ts` 从 `HarvestReply.items` 汇总果实写 `fruitGains`（type 6/17 或果实配置）；`operation-ledger.ts` 读取时附 `extras`：出售均价 `avgUnitPrice` + 件数、收获 `harvestFruitCount`、施肥次数。**未做**：`fruitNum` 逐地块、肥料金币折算（普通/有机化肥无金币定价配置，仅记次数与时长）；这些字段只对新写入的记录生效 |
| 2.2 牧场指标扩展 | 未做（超出本轮） | 牧场保持原金券/经验汇总与 costs/rewards 明细；CSV 已导出消耗/获得物品 |
| 2.3 趋势图 | 未做（超出本轮） | — |
| 2.4 traceId 两阶段归因 | 未做（高风险，超出本轮） | 仍为在途/2 秒窗口 |
| 2.5 大额升级明细 | 完成 | `UpgradeLand` / `UnlockLand` 显式归因；升级带 `LvX → LvX+1`。注意旧账存量的大额 `UpgradeLand` 行没有地块编号，只有新记录有 |
| 2.6 测试 | 完成 | core：`currency-ledger.test.js` +10 个用例（候选去噪、显式优先、文案、旧兜底重解析、收获负数→偷取、种植→买种子匹配、汇总拆分、筛选/关键字、prefix 合并、自动/手工同组）；新增 `ledger-export.test.js`（5）与 `ledger-attribution-write-sites.test.js`（6 静态契约）；web：新增 `currency-ledger-view.test.mjs`（10：时区、按天分组、两桶、格式、原因选项、store/面板静态契约）。HTTP 路由仅冒烟了「未带 token 401」，未写路由级单测 |

### 实数据回归（改后只读 `readLedger`，`now=2026-12-28 02:50 CST`，30 天，金币）

| 账号 | 总净额（旧 `net`） | 经营净额 | 未归因净额 / 笔数 | 说明 |
| --- | --- | --- | --- | --- |
| acc1 | +334,268,755 | +308,041,330 | +26,227,425 / 30 | 偷取扣款 1,882 笔 −1,240,661 从「收获」移出；`farm.buy_seed:*` 14+ 组独立 |
| acc2 | −753,810,128 | +365,294,057 | −1,119,104,185 / 71 | 偷取扣款 7,130 笔 −4,642,648；正数 Plant 55 笔仍为「种植」；未归因含 login_sync +95,242,397/−1,213,747,012 与 server_push |
| acc3 | +4,349,490 | +7,858,048 | −3,508,558 / 20 | 偷取扣款 118 笔 −9,501；`farm.buy_seed:*` 含 1,869 笔旧账重解析 |

> 数字与 2026-12-28 凌晨重启后实时写入的数据略有出入（新流水持续写入），以页面实时为准。已验证重启后真实新写入的一条：`steal.manual.harvest` −1,180「好友农场 偷取好友作物（被护主犬看护扣款）」`method=PlantService.Harvest`。

### 已知遗留 / 未验证

- 旧账里有极少数「大额正数被记成访问/铲除」的行（acc2 约 4 条：如 `VisitService.Enter +17,011,360`、`RemovePlant +784,000`、`VisitService.Leave +20,000/−71`），属于历史误归因，**本轮规则不敢自动改写**（无可靠匹配条件）；新写入不会再产生（场景切换已排除出写请求）。它们目前在经营口径里，会让 acc2 经营收入偏高约 1,782 万。
- 旧账 `PlantService.Plant` 负数全部成功匹配（1,869/1,869）依赖农场流水保留 30 天；超期清理后旧账匹配不到会回落「种植」。
- 前端未做浏览器人工验收；已通过 `vue-tsc -b`、`vite build`、web 单测 320→（本轮后）全部通过。
- 农场/牧场流水页大小仍为 100，未改（计划只主推货币页 200）。

---

## 6. 撤销记录 · 2026-12-28 12:46（用户反馈：趋势图用处不大，删掉）

- 用户看过页面后的原话：「这个图删了吧 用处不大」。当即**全部移除**，不保留后端字段与前端死代码：
  - 后端：currency-ledger.ts 删除 uildCurrencyDaily / enumerateDays / CurrencyDailyPoint 及 eadLedger 的 daily 返回（顺带移除因此不再使用的 ormatDateKeyInTimeZone 导入）；operation-ledger.ts 删除 DailyPoint 接口与 queryLedger 的 daily 汇总（「其它物品 otherItems」保留）。实测 eadLedger / eadFarmLedger / eadRanchLedger 返回键均已无 daily，牧场仍有 summary.otherItems。
  - 前端：删除 web/src/components/ledger/LedgerTrendChart.vue、web/src/utils/ledger-trend.ts、web/tests/ledger-trend.test.mjs；CurrencyLedgerPanel.vue 与 OperationLedgerPanel.vue 去掉趋势卡、<LedgerTrendChart>、selectedTrendDay/onSelectTrendDay/	rendSummary/	rendPoints 及 #currency-day-* / #op-day-* 锚点 id；两个 store 去掉 daily 及其类型导入。
  - 测试：core/tests/ledger-routes.test.js 两条改为断言接口**不再含** daily（并保留对经营汇总 operating / 牧场 otherItems / dayCounts 筛选联动的断言）。
  - 文档：本文件 §5「续作」中的 2.3 条改为「已撤销」；计划表条目本身保留作历史。
- **保留不受影响**：汇总卡（经营/未归因两桶）、原因筛选与关键字、CSV 导出、按天分组与今天/昨天标签、自动刷新（货币 30s / 农·牧场 60s）、URL 记忆、牧场其它物品汇总、逐地块 ruitNum、operate 路由级单测（现在共 4 条仍全过）。
- **验证**：core 	sc 通过、全量 **1247/1247**；web ue-tsc -b 通过、全量 **320/320**（删除趋势测试 8 条后回到 320）、ite build 通过；dev 12:49 重启（三账号登录成功、GET / 200、日志错误类 0）。页面已无趋势图，待用户刷新查看。