# 货币流水请求级显式归因与活动文案修复

## 背景与问题现象

货币流水页（金币、点券、钻石、金豆）此前在自动化操作后常显示成没有业务含义的兜底文案：

- 宠物旅行自动购买行囊食物后，金币流水只显示 **其他变动（未匹配到对应请求）**，而不是「宠物旅行自动 已购买『宠物香肠』×1（金币 10000）」；
- 宠物旅行自动领取来信奖励后，金豆流水同样显示兜底文案；
- 稀有商店自动购买稀有种子后，流水显示 **服务端推送（无对应请求）**，或在有其他写请求在途时被错记成别的请求；
- 神秘商人自动购买、各活动里的 `ActivityService.Operate` 写操作则显示「服务端推送」或泛化的「活动操作」。

问题不在自动化执行或日志记录：自动化日志已正确写出购买结果，服务端余额推送也确实到达了账本；问题出在**账本把一次余额变化归因到哪个业务动作**的链路。

## 根因分析

货币流水写入由服务端 `ItemNotify` / `BasicNotify` / `RechargeInfoNotify` 驱动：`core/src/utils/network.ts` 收到推送后调用 `currency-ledger.ts` 的 `observeBalance` / `observeDelta`，按「与上次已知余额的差值」记账。推送本身不带业务原因，原实现只能根据推送到达时正在等待回包的请求或 2 秒内刚完成的请求猜测原因，再用静态表翻译成中文。

这次定位出四类问题：

### 1. 服务名 / 方法名没有登记，命中了兜底表

宠物旅行实际发送的是 `gamepb.travelpb.TravelService.BuyGoods`、`TravelService.ClaimLetter` 等请求，`CardBookService.*` 也用于旅行明信片动作。原 `SERVICE_LABELS` 没有 `TravelService` / `CardBookService`，`METHOD_LABELS` 也没有这些方法，`describeMethod()` 只能返回兜底常量 `其他变动（未匹配到对应请求）`。

因此并非「没有匹配到请求」，恰恰是匹配到了请求，但静态归因表里没有给它中文文案。

### 2. 只读方法前缀把真实写操作过滤掉了

原 `READ_ONLY_METHOD` 用 `Refresh` 作为前缀：

```ts
const READ_ONLY_METHOD = /^(...|Refresh|...)/;
```

稀有商店购买发送的是 `ShopService.RefreshShopBuy`（见 `core/src/services/rare-shop.ts`），被误判为只读；`pickAttribution()` 的 `writesOf` 在调用 `describeMethod()` **之前**就用 `isNonMonetaryMethod()` 过滤，所以它根本进不了候选。

结果：

- 只有这笔购买在途或刚完成时，`pickAttribution()` 返回 `server_push` → 页面显示「服务端推送（无对应请求）」；
- 若当时还正好有另一笔未登记写请求在途，则会被归到那笔请求上，原因彻底记错。

仅往 `METHOD_LABELS` 补 `ShopService.RefreshShopBuy` 还不够：`describeMethod` 能查到标签，但 `pickAttribution` 的只读过滤仍会先把它丢掉。

### 3. 无回包请求没有进入归因追踪

神秘商人购买通过 `sendMsgNoReply(MYSTERY_SHOP_SERVICE, 'Buy', ...)` 发送，`expectReply: false`。原实现只在创建 `PendingRequest` 或收到成功回包时记录请求；无回包请求既不在途，也不在最近完成列表，推送到达时完全不知道它发生过。再加上 `MysteryShopService` 没登记，结果只能是「服务端推送」或被别请求顶替。

### 4. `ActivityService.Operate` 只能显示泛化文案

大量活动购买、领奖共用 `ActivityService.Operate`，请求靠 `operate_type` / `cmd` 等字段区分动作。`METHOD_LABELS` 只有一条 `ActivityService.Operate → 活动操作`，流水无法知道具体是领种子、出售紫琼酿、兑换商品还是刷新锦囊。

例如琼酿换万金结算会直接获得金豆豆（道具 `1005`），但流水只显示「活动操作」或（金豆从旅行来信等途径获得时）「其他变动」。

## 修复方案

采用「请求级显式归因 + 静态映射兜底 + 修正只读判定」：

### 1. 请求发出时携带显式归因

在 `core/src/utils/network.ts` 的发送选项增加可选 `ledgerAttribution`：

```ts
interface LedgerAttributionHint {
    key: string;       // 汇总分组键：动作/商品
    label: string;     // 单笔明细文案
    summary?: string;  // 汇总行组名（不带单笔数量/价格）
    method?: string;   // 真实请求方法，仅悬停排查展示
}
```

该字段随请求全链路透传：

- `sendMsgAsync` 入队时把 `options.ledgerAttribution` 快照进 `QueuedRequest`；
- 真正派发时写进 `PendingRequest`，`currentLedgerAttribution()` 汇总在途请求时带上它；
- 成功回包后 `rememberCompletedRequest()` 把它带入 `recentCompletedRequests`；
- `sendMsgNoReply` 增加可选参数，发送成功后由 `rememberNoReplyRequest()` 记录带归因的时间戳，进入最近请求列表。

请求级快照很关键：归因必须属于**发出请求的那一刻**，不能等余额推送到达后再读取当前上下文（请求可能在队列里等待，期间自动化来源上下文已经变化）。

### 2. 归因优先级：显式优先，静态兜底

`core/src/services/currency-ledger.ts` 的 `pickAttribution()` 改为：

1. 在途请求中的显式归因（按发出时间取最新一条，其余列为 `candidates`）；
2. 2 秒内刚完成的显式归因；
3. 普通写请求推断（在途写请求优先于刚完成的写请求）；
4. `服务端推送（无对应请求）`。

显式归因命中后不再受 `isNonMonetaryMethod()` 方法名前缀过滤影响；`explicitAttributionOf()` 会校验 `key`/`label` 非空，并在调用方未提供 `method` 时用请求实际服务名和方法补齐。

### 3. 修正静态只读判定与兜底文案

- `READ_ONLY_METHOD` 去掉 `Refresh` 通配前缀；
- 真正只读的刷新方法逐个登记为非货币请求：`ShopService.RefreshShopInfo`、`QQVipService.RefreshVipInfo`；
- `isNonMonetaryMethod(methodName, serviceName?)` 先检查该 `Service.Method` 是否已登记在 `METHOD_LABELS`（写方法永远不再按前缀误杀），再检查显式只读刷新和其余只读前缀；
- 补齐 `SERVICE_LABELS`：`TravelService → 宠物旅行`、`CardBookService → 明信片`、`MysteryShopService → 神秘商人`；
- 补齐 `METHOD_LABELS`：
  - `ShopService.RefreshShopBuy → 稀有商店购买`；
  - `TravelService.BuyGoods → 购买行囊食物`、`ClaimLetter → 领取宠物来信`、`ClaimSettle → 领取游历结算`、`ClaimInitialItem → 领取出行初始道具`、`PlaceItem → 宠物出发`、`SendInvite → 邀请同游`；
  - `CardBookService.UnlockCardByFragment / ClaimCardGift / AgreeCardRequest / RejectCardRequest / ClearNewCards / ClaimBookProgressReward / GiftCard / RequestCard`；
  - `MysteryShopService.Buy → 神秘商人购买`；
  - `DogService.WithdrawDog → 收回看护犬`、`DogService.DeployDog → 派驻看护犬`；
- 连服务名都未登记的未知写方法，兜底文案由「其他变动（未匹配到对应请求）」改为「其他变动（未登记的请求）」，不再声称没匹配到请求。

### 4. 自动化来源上下文

`core/src/utils/request-context.ts` 增加基于 `AsyncLocalStorage` 的流水来源上下文：

```ts
runWithLedgerSource('宠物旅行自动', () => ...);
getLedgerSource(); // 无自动化上下文时返回 ''
```

- 自动化入口包一层 `runWithLedgerSource`，服务层拼文案时把来源作为前缀（自动为「宠物旅行自动」「稀有商店自动」「神秘商人自动」「琼酿换万金自动」等）；
- 手工入口（HTTP 路由 / worker-api）没有这层上下文，用服务默认前缀（「宠物旅行」「稀有商店」「神秘商人」及各活动中文名）；
- 新增公共归因构造 helper `core/src/utils/ledger-attribution.ts` 的 `buildLedgerAttribution()`，统一产出：

```ts
{
  key: `${domain}.${auto|manual}.${action}${goodsId ? ':' + goodsId : ''}`,
  label: `${prefix} ${detail}`,
  summary: `${prefix} ${summaryAction}`,
  method: options.method || 'ActivityService.Operate',
}
```

### 5. 各业务接入的文案与分组

#### 宠物旅行

`core/src/services/activity-center/travel.ts` 增加 `travelLedgerAttribution()`，并在以下请求发出时传入：行囊购买（`BuyGoods`）、领来信（`ClaimLetter`）、领游历结算（`ClaimSettle`）、领初始道具（`ClaimInitialItem`）、出发（`PlaceItem`）、邀请/接受同游、看护犬派驻/收回、明信片解锁/赠卡/收赠卡/同意求卡/谢绝求卡/标已读/领图鉴进度奖励、领取川蜀纪行战令（`ActivityService.Operate`）。

典型文案：

| 动作 | 自动化（来源上下文） | 手工（无来源上下文） |
| --- | --- | --- |
| 购买行囊食物 | `宠物旅行自动 已购买「宠物香肠」×1（金币 10000）` | `宠物旅行 已购买「宠物香肠」×1（金币 10000）` |
| 领取宠物来信 | `宠物旅行自动 已领取宠物来信奖励` | `宠物旅行 已领取宠物来信奖励` |
| 领取游历结算 | `宠物旅行自动 已领取游历结算奖励` | `宠物旅行 已领取游历结算奖励` |
| 领取战令奖励 | `宠物旅行自动 已领取川蜀纪行战令奖励` | `宠物旅行 已领取川蜀纪行战令奖励` |

`core/src/services/travel-auto.ts` 的 `runTravelTick` 用 `runWithLedgerSource('宠物旅行自动', ...)` 包住整轮自动化。

购买文案中的单价/总价来自本地配置表：`count × catalog.foods[].shop.price`、币种取 `shop.currency`；实际扣款金额仍以账本条目的 `delta`（服务端余额推送）为准。

#### 稀有商店

- `core/src/services/rare-shop.ts` 的 `buySlot(index, count, expected, ledgerAttribution?)` 把归因透传给 `sendMsgAsync(SHOP_SERVICE, 'RefreshShopBuy', body, { ledgerAttribution })`；
- `core/src/services/commerce.ts` 的 `purchaseRareShop()` 在调用 `buySlot` 前，用实时货架 `slot.reward` / `slot.price` / `count` 构造：

```ts
{
  key: `rare_shop.${mode}.buy:${slot.reward.id}`,
  label: `${prefix} 已购买「${slot.reward.name}」×${count}（${slot.price.name} ${amount}）`,
  summary: `${prefix} 购买「${slot.reward.name}」`,
  method: 'ShopService.RefreshShopBuy',
}
```

- 自动购买：`稀有商店自动 已购买「紫薇种子」×3（金币 120000）`；手工：`稀有商店 已购买「勿忘我种子」×1（金币 20000）`。
- `core/src/core/worker.ts` 的 `runRareShopTick` 用 `runWithLedgerSource('稀有商店自动', ...)` 包住自动检查。

#### 神秘商人

- `core/src/services/mystery-shop.ts` 的 `buy(npcId, ledgerAttribution?)` 将归因传给 `sendMsgNoReply`；
- `commerce.ts` 的 `purchaseMysteryOffer()` 用 `offer.reward` / `offer.price` 构造 `mystery_shop.<mode>.buy:<rewardId>`、`神秘商人自动 已购买「…」×N（… M）` / `神秘商人 已购买「…」×N（… M）`；
- `worker.ts` 的 `runMysteryShopTick` 用 `runWithLedgerSource('神秘商人自动', ...)`。

无回包请求的成功发送会进入最近请求列表，推送在 2 秒窗口内到达即可命中显式归因。

#### `ActivityService.Operate` 全量接入

以下 12 个活动服务模块的所有 `Operate` 写请求都通过公共 `buildLedgerAttribution()` 显式标注（手工默认来源为活动中文名）：

| 模块 | 默认来源 | 覆盖动作（Operate 写） |
| --- | --- | --- |
| `activity-center/charity.ts` | 公益小红花 | 领小红花种子、捐赠爱心、领每日公益礼包、领进度奖励（按目标值分组） |
| `activity-center/pet-diary.ts` | 萌宠成长日记 | 投喂、寻宝、刷新锦囊（区分免费/点券）、兑换、夺宝、领种子礼包、领手记奖励、领比熊、开启宝藏、领补偿、更换锦囊、保存设置、标记已读等 |
| `activity-center/qingmei.ts` | 琼酿换万金 | 领黑布林种子、投入黑布林开始酿造、出售紫琼酿（金豆豆）（`continueQingmeiBrew` 仅报价，不产生余额变化，不标注） |
| `activity-center/qixi.ts` | 鹊桥寄情 | 领鹊桥阶段奖励、赠送鹊羽香囊 |
| `activity-center/stellar.ts` | 星砂兑换商店 / 观星礼录 | 星砂商店兑换（带商品名、数量、消耗币种和总价）、点亮今日星宿 |
| `activity-center/travel.ts` | 宠物旅行 | 领取川蜀纪行战令奖励 |
| `activity-center/yishuhuanfu.ts` | 以薯换福 | 领红薯种子、出售蜜薯（得福气币）、领收购提成、兑换商品（按商品分组）、分享店铺 |
| `autumn-activities.ts` | 秋祈良愿 | 每日祈愿（带方向名）、领取祈愿奖励（带预览奖励名/数量） |
| `milk-tea.ts` | 奶茶热销中（`state.title`） | 创建/改名店铺、雇佣、领取收益、加速营业、升级、制作、领工资、互动、雇佣设置、兑换（按商品分组）、解锁成长基金、领成长基金奖励 |
| `muge-activity.ts` | 牧歌初启 | 领全服/邀请/手册/任务/分享奖励、保存答案、提交测试 |
| `share-reward-activity.ts` | 实例标题（如快乐不独享） | 分享活动、领档位奖励、领今日快乐值；`logs` 查询为纯读不标注 |
| `weather-activity.ts` | 雨落成诗 | 兑换天气采集瓶（金豆豆，带商品名/币种/数量）、采集好友雷雨、推进气象研究节点 |

其他要点：

- 纯读的 `Operate` 请求（如萌宠小铺目录查询 `operate(SHOP_ID, 7)`、记录/好友查询、星砂商店目录查询、以薯换福查价/记录/目录、快乐不独享 `logs`）**不挂显式归因**，避免把只读查询误当余额变动原因；
- 琼酿换万金的自动任务在 `core/src/core/worker.ts` 的 `runQingMeiTick` 中用 `runWithLedgerSource('琼酿换万金自动', ...)` 包裹；
- 以薯换福的福气币、奶茶券、星砂等不是账本四币；标注是为了在奖励/消耗恰好为金币、点券、钻石、金豆时也能定位业务动作，并非把活动币当四币；
- 本提交未改动 `MallService.Purchase` / `ShopService.BuyGoods` 等原有商城/商店路径的泛化文案，它们仍按既有映射显示「商城购买」「商店购买」等；本修复针对缺少映射导致归因为兜底，以及 `ActivityService.Operate` 的泛化文案。

### 6. 汇总按「动作 + 商品」分行

- `LedgerAttribution` 增加可选 `summary`，`observeBalance()` 写入流水时保存为 `LedgerEntry.summaryLabel`；
- `summarize()` 按 `reasonKey` 聚合时，优先用该条目的 `summaryLabel` 作为汇总行文案，只有没有 `summaryLabel` 的历史/普通条目才回退到 `reason`；
- 显式归因的 `key` 包含动作与商品 ID（如 `travel.auto.buy_food:8010011`、`rare_shop.auto.buy:21353`、`qingmei.manual.settle_brew`），因此不同食物的购买、不同商品的兑换会分开成行，同一动作同一商品的多笔记录聚合在一起；
- 示例：两笔购买宠物香肠的流水明细分别显示 `×1（金币 10000）`、`×2（金币 20000）`，汇总行显示组名 `宠物旅行自动 购买「宠物香肠」` 并合计次数与支出。

### 7. 历史流水兼容

`friendlyReason()` 在原有「裸英文方法名按新映射重解析」基础上增加一条：

- 旧条目 `reason` 等于旧兜底文案 `其他变动（未匹配到对应请求）` 且 `method` 为 `TravelService.*` 时，按新映射重解析为通用中文文案，例如：
  - `TravelService.BuyGoods` → `购买行囊食物`
  - `TravelService.ClaimLetter` → `领取宠物来信`
- 只对 TravelService 旧条目做这一步；其他服务的旧兜底保持原样，不做猜测；
- 旧条目没有商品名、数量、价格信息，所以只能恢复为通用文案，不能还原成「宠物香肠×1 金币 10000」；
- 旧版本稀有商店/神秘商人购买流水通常已存成 `server_push` 且没有 `method`，无法与真正的服务端推送区分，不做回填。

## 改动文件

### 核心归因与网络

- `core/src/services/currency-ledger.ts`：显式归因字段与优先级、只读判定修正、服务/方法映射补齐、未知兜底文案、`summaryLabel` 汇总、TravelService 旧条目重解析。
- `core/src/utils/network.ts`：`SendMsgOptions.ledgerAttribution`；入队/在途/最近完成/无回包请求透传与快照。
- `core/src/utils/request-context.ts`：`runWithLedgerSource` / `getLedgerSource`（AsyncLocalStorage）。
- `core/src/utils/ledger-attribution.ts`（新增）：公共归因构造 helper（动作+商品 key、自动/手工来源前缀、汇总文案）。

### 业务接入

- `core/src/services/activity-center/travel.ts`、`core/src/services/travel-auto.ts`
- `core/src/services/rare-shop.ts`、`core/src/services/commerce.ts`
- `core/src/services/mystery-shop.ts`
- `core/src/services/activity-center/charity.ts`、`pet-diary.ts`、`qingmei.ts`、`qixi.ts`、`stellar.ts`、`yishuhuanfu.ts`
- `core/src/services/autumn-activities.ts`、`milk-tea.ts`、`muge-activity.ts`、`share-reward-activity.ts`、`weather-activity.ts`
- `core/src/core/worker.ts`：旅行、稀有商店、神秘商人、琼酿换万金自动任务的流水来源上下文。

### 测试

- `core/tests/currency-ledger.test.js`：只读判定、`RefreshShopBuy`、显式归因优先级/过期、无回包最近显式归因、动作+商品汇总与 `summaryLabel`、TravelService 历史条目重解析。
- `core/tests/ledger-attribution.test.js`（新增）：归因 helper、异步来源上下文、network 透传契约、各类活动模块接入静态检查。
- `core/tests/travel-protocol.test.js`：宠物旅行行囊购买手工/自动文案、宠物来信金豆动作文案。
- `core/tests/rare-shop.test.js`：真实 `RefreshShopBuy` 请求的自动/手工文案与商品分组键。
- `core/tests/mystery-shop-cache.test.js`：无回包神秘商人购买自动/手工文案。
- `core/tests/qingmei-new-activity.test.js`：琼酿换万金 Operate 自动出售金豆豆、手工领种子文案。

## 验证记录

在 `main` 合入本修复（提交 `c6a5abf1`）后的干净临时 worktree 中执行：

```text
core 类型检查（tsc --noEmit -p tsconfig.json）：通过
core 构建（tsc）：通过
core 全量测试（node --test）：944 tests / 944 pass / 0 fail，退出码 0
```

相关定向测试结果：

```text
currency-ledger.test.js：24 通过
travel-protocol / rare-shop / mystery-shop-cache：73 通过
活动服务测试（charity/pet-diary/qingmei/qixi/stellar/yishu/autumn/milk-tea/muge/share-reward/weather）：155 通过
ledger-attribution / qingmei-auto / qingmei-new-activity：20 通过
```

说明：归档时主工作目录仍可能有其他并行任务的未提交改动；上述全量结果来自干净的 `main` 提交 worktree，未受其他工作区改动影响。真实账号下的余额变化展示需在运行中的实例上人工观察确认（本次只做了固定夹具与自动化测试）。

## 后续维护约定

1. **新增会直接或间接收支金币/点券/钻石/金豆的写接口时，在发请求处显式传 `ledgerAttribution`**：
   - 归因在请求发出时确定并快照，不要等推送到达后再从环境上下文反推；
   - 需要 `label`（单笔明细，含来源、动作、商品、数量、金额/币种）、`summary`（汇总组名，不带单笔数量/价格）、`key`（含动作与商品 ID 的稳定键）和 `method`（真实 RPC 方法，便于悬停排查）。
2. **自动化入口用 `runWithLedgerSource('<活动或模块>自动', fn)` 包住本轮任务**；手工入口不要设置来源，服务层默认文案自动落为手工前缀。
3. **纯读请求、报价查询、记录查询、心跳不要挂显式归因**；`ActivityService.Operate` 这类混合读写入口必须按具体动作区分。
4. **不要再添加 `Refresh*` / `Request*` / `Set*` 之类通配只读前缀**。新只读方法请加入精确的非货币名单（`NON_MONETARY_REFRESH_METHODS` 或明确的只读判定），写方法登记到 `METHOD_LABELS`；`isNonMonetaryMethod` 会优先认写方法。
5. **显式文案里的金额/奖励名是发请求前本地已知的预期值**（配置价、货架价、活动预览）；真正入账金额以服务端 `delta` 为准。若未来需要「回包确认后的精确奖励明细」（例如领信具体获得多少金豆），再引入 traceId + 业务事件的两阶段补全，不要把本地预期写成已确认事实。
6. **汇总依赖 `key` 的稳定性**：同一动作 + 同一商品应复用同一个 key；`summary` 只写组名。新的旧数据兼容解析只针对明确知道结构的旧文案，不要对未知旧兜底做猜测回填。

## 提交记录

- 修复提交：`c6a5abf1`（`fix(ledger): 货币流水按请求显式归因并补齐活动文案`）
- 原始分支：`fix/ledger-request-attribution`，已通过 fast-forward 合入本地 `main`
- 归因分析时确认的远端/历史参照：无（本修复为本地主线提交，未推送远端）
