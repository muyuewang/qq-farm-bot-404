# 宠物旅行 / 川蜀纪行 协议清单

> 来源：`gate-obt.nqf.qq.com_2026_12_11_11_24_23.har`（420 帧 WebSocket，2026-12-11 11:24 抓取，QQ 端 `ver=1.18.1.14_20261210`）
> 解析方式：HAR → `gatepb.Message` → SEND 帧用项目自带 `cryptoWasm.decryptBuffer` 还原（`core/src/utils/crypto-wasm.ts`），RECV 帧本身明文
> 可信度标注：**实测** = 抓包里字段与值一一对上；**推断** = 由配置表/前后报文差异推出，未单独验证；**未知** = 只知字段号，语义未定

---

## 0. 链路

```
WS 帧 payload.buffer (base64)
  └─ gatepb.Message { meta{1:service_name, 2:method_name, 3:message_type, 4:client_seq, 5:server_seq, 6:error_code}, 2:body }
       ├─ message_type = 1 / 2  → 请求 / 回包
       ├─ 请求 body：cryptoWasm 等长流密码，长度不变；必须先 bindUser 再 decrypt
       └─ 回包 body：明文 protobuf
```

- 加解密与登录态绑定（`TsdkRuntime.bindUser(openId)`），脱离连接上下文单独解不出明文。
- 抓包里 `error_code` 全为 `0`；`ListReceivedInvites`、`GetMap`、`GetDiaries` 回包 `bodyLen=0` 都是**空列表**（这三者的回包本身就是 `repeated` 容器），不是失败。

---

## 1. TravelService 方法总览（9 个，抓包实见）

| method | 请求体 | 回包 | 语义 |
| --- | --- | --- | --- |
| `GetTravelInfo` | 空（0 字节） | `TravelInfo` 690–760B | 全量状态，最关键的读接口 |
| `GetTravelRedDot` | 空 | `{1: bytes}`（空=无红点） | 红点 |
| `ClaimInitialItem` | 空 | `TravelInfo` 690B | 领初始道具（已领过仍返回全量状态，幂等） |
| `GetMap` | 空 | `{1:repeated TravelVisited}`，空=还没点亮城市 | 游历地图：每个城市一行 `1=city_id、2=arrive_at、3=visits、4=恒1、5=packed card_ids` |
| `ListSentInvites` | 空 | `{1:[Invite…], 3:总数}` | 已发出的邀请（5 条） |
| `ListReceivedInvites` | 空 | 空 | 收到的邀请（本次为 0） |
| `GetDiaries` | `{1: 0}` | 空 | 游记/明信片，`1` 疑似城市或分类筛选，0=全部 |
| `PlaceItem` | 28B（见 §3） | `TravelInfo` 718B | **放食物+玩具出发**，唯一有参数的写接口 |
| `SendInvite` | 7B（见 §4） | `{1:1, 2:30, 3:"<uuid>"}` | 邀请好友同行，返回邀请码 |

> `travelpb` 在项目 `core/src/proto/` 里没有定义，本节字段号全部由 wire 反解得到。已在 `tools/analyze-har-ws.js` 里实现通用 wire 树 dump，可复现。

---

## 2. `TravelInfo` 结构（GetTravelInfo / PlaceItem / ClaimInitialItem 回包同一类型）

顶层只有一个包一层：`1: { … }`，下表是 `1` 内部的字段。

| 字段 | 类型 | 实测值 | 语义 |
| --- | --- | --- | --- |
| `1` | msg `{1: int}` | `{1: 1}` | **未知**，全场景恒为 1（旅行功能开关/版本号） |
| `2` | msg | 见下 | 当前狗与本次行程的时间窗口 |
| `3` | int | `1` → `2` → `4` / `5` | **行程序号（实测）**：第 N 趟=N，领完结算归 0。不是状态枚举，详见 §2.3 |
| `4` | msg `{1:item, 2:item}` | 出发前空，出发后回显 food/toy | 本次投入的食物 / 玩具 |
| `6` | bytes | 空 | 未知（疑似备注串） |
| `7` | repeated item | `[{8010011:2},{70110003:2}]` | 投入后**剩余库存**（推断：原 3 扣 1 剩 2） |
| `8` | repeated msg ×10 | 见 §2.2 | 食物图鉴 / 持有表，10 条对应 `TravelFood` 全部 10 条 |
| `10` | msg `{1,2}` | — | 未知 |
| `11` | msg `{4: 1}` | 仅 `SendInvite` 后出现 | 邀请相关计数（推断：已发条数） |
| `12` | string(uuid) | `cc29ddc1-1aa5-4d6e-976c-7222cd9c790d` | 邀请码，与 `SendInvite` 回包 `3` 一致（**实测**） |

### 2.1 字段 `2`（行程）

| 子字段 | 出发前(seq27) | 刚出发(seq138 回包) | 旅行中(seq142) |
| --- | --- | --- | --- |
| `1` | `{1:90031, 2:0}` | `{1:90031, 2:0}` | `{1:90031, 2:0}` |
| `2` | `{1:90031, 2:0}` | `{1:90031, 2:1}` | `{1:90031, 2:2}` |
| `3` | — | `1796959048` | — |
| `4` | — | `1796959048` | — |
| `5` | — | — | `1796959048` |
| `6` | — | — | `1796972728` |

- `1`/`2` 各是 `{dog_id, state}`：`1` 恒为 `90031` 且 `state=0`（上一条记录 / 当前出战狗），`2` 是本次行程，`state` 0→1→2 依次为 空闲/已出发/旅行中（**推断**）。
  注意 `1` 的第二个字段不是 state，而是**休息结束时间戳**，详见 §2.3。
- `3`/`4` 与 `5`/`6` 是两套时间：客户端回包当时写入 `start=end=出发时刻`，服务端在后续 `GetTravelInfo` 里给出权威的 `5=start, 6=end`。
- 本次行程时长 `1796972728 - 1796959048 = 13680s ≈ 228 分钟`（食物 `food_traveltime_min=10`，狗 `speed=500`，两者如何算出 228 分钟未解）。
- 未设置的时间戳表现为 `18446744011573954816`（= `2^64 - 62135596800`，即「DateTime.MinValue 折成 Unix 秒」的 uint64 回绕值），可直接当 0 处理。

### 2.2 字段 `8`（10 条食物）

| 子字段 | 值样例 | 语义 |
| --- | --- | --- |
| `1` | `30001, 30004, 30005, 30008, 30009, 30012, 30013, 30016, 30017, 30020` | 条目 id（每 2 条同档，间隔 3–4） |
| `3` | `10000` / `20` 交替 | 未知（疑似上限或权重） |
| `5` | `1` | 已解锁 |
| `6` | `8010011…8010054` | **食物 id，与 `TravelFood.food_id` 一一对应（实测）** |
| `7` | `1` | 未知 |
| `8.1` | `4` 恒定 | 未知 |
| `8.2` | `1, 1, 6, 6, 11, 11, 16, 16, 21, 21` | 每 2 条递增 5（推断：食物档位映射，对应 `food.level`） |
| `12`/`13` | `18446744011573954816` | 未设置时间（同 §2.1 说明） |
| `14` | `{1:"最低等级", 2:"30"}` | 解锁条件文案 + 数值（ASCII `"30"`） |

### 2.3 状态字段实证对照（2026-12-12 四账号实时核对）

这一节只回答「哪个字段能用来判断什么」，每条都标证据等级，避免再拿行程序号当状态枚举。

| 判断 | 字段 | 证据 | 备注 |
| --- | --- | --- | --- |
| 第几趟行程 | `TravelData.3` | **实测**：同一天四个号同时有 `4` 和 `5`，且都在旅行中 | 1..N 递增，领完结算归 0；**禁止** `status===1/2` 判状态 |
| 是否在旅行中 | `trip.2[].state === 2` | **实测**（三账号同帧） | 狗进旅行态是最硬的信号 |
| 行程时间窗 | `trip.5` / `trip.6` | **实测** | 刚出发回包 `5==6`，要等下一条 GetTravelInfo |
| 狗在休息 | `trip.1[].field_2 > now` | **实测** | 这是**休息结束时间戳**，不是 state；已过去的值服务端不清零，不能当「在休息」 |
| 狗状态枚举 | `trip.2[].state` | 0 / 2 / 3 **实测**，4 **未实测** | `3=休息中` 少见（多数休息狗 state 仍是 0，只有结束时间戳在未来） |
| 狗在守护 | `DogService.GetDogInfo.current_dog_id` | **实测** | 旅行协议不下发守护位；守护中的狗要先 `WithdrawDog` 才能出游 |
| 结算待领 | `settle.1`（0x65 已领）/ `status>0` 且无狗在路上 | **实测**（§6.1） | 待结算时 `settle.cities` 可能整段缺失 |
| 邀请待响应 | `TravelInvite.field_2 === 1` | **实测** | `field_5` 才是好友状态（1/3/4/6），`status` 是回包状态 |
| 明信片已收录 | 背包持有 `card_id`，或 `GetCardBook` 列表 | **实测** | 卡册为空时回包 0 字节 |
| 碎片数量 | 背包 `id=1010` 的 `count` | **实测** | 1010 是**余额型条目**（无 uid），不会出现在背包 UI 列表里，只在 `/api/bag` 的 `systemItems` 中 |
| 解锁成本 | `Card.unlock_fragment_cost` | **实测**（配置表） | 10 / 20 / 60，与碎片数量无关 |
| 好友持卡张数 | `GetFriendCardCounts.counts[].3` | **存疑** | 2026-12-12 实测：40 张卡全部返回同一批 23 人、每人恒为 `1`，服务端没按卡区分；数量不可用于展示 |

---

## 3. `PlaceItem`（出发）

请求 28 字节（解密后）：

```
1: { 1: 8010011, 2: 1 }      // 食物 {food_id, count}   ← TravelFood.food_id
2: { 1: 70110003, 2: 1 }     // 玩具 {toy_id, count}    ← TravelToy.toy_id
3: 90031                     // 狗                 ← TravelDog.dog_id（90031 = speed 500 最高档）
4: 0                         // 未知
5: 0                         // 未知
6: ""                        // 未知（空串）
```

- 食物/玩具/狗三项都实测对上了配置表 id（`tools/json/allconfig/TravelFood.json`、`TravelToy.json`、`TravelDog.json`）。
- `4/5/6` 本次全为 0/空串，无法判定语义；`4` 可能是目的地区域（`TravelArea.area_id=1`），但抓包里是 0 而非 1，**未知**。
- 回包即全量 `TravelInfo`（§2），此时 `3` 变 1、`2.2.2` 变 1、`7` 变成扣减后的库存。

---

## 4. `SendInvite`（邀请同行）

请求 7 字节：`1: varint = 1007506548` → 好友 **uid**（与 `ListSentInvites` 回包 `1.1.1` 的 uid 同量级，实测）。

回包 42 字节：

```
1: 1                          // 不是「1=成功」的成败枚举：成功邀请还实测过 67、递增行程序号（见 reference B10）
2: 30                         // 邀请有效期，疑似 30 分钟
3: "cc29ddc1-1aa5-4d6e-976c-7222cd9c790d"   // 邀请码，随后出现在 TravelInfo.12
```

`ListSentInvites` 回包（1082B）：

```
1: [ { 1: Friend{ 1:uid, 2:openid, 3:nickname, 4:avatar_url, 6:level,
                  13:[{1:item_id, 2:count, 4:?}], 19:时间戳, 25:?, 26:? },
       2: 1,                  // 我已发出邀请、对方还没处理时出现（待响应标记）
       5: 1 | 3 | 4 | 6 } ]   // 5 = 好友状态（实测 1 可邀请 / 3 好友旅行中 / 4 疲劳中 / 6 已结伴）
3: 5                          // 总数
```

两条 2026-12-11/12 实测结论（别再用错字段）：

1. **待响应只看 `2`，不能看 `5`**：`SendInvite` 成功后 3 分钟，该好友这一行从 `{1,5}` 变成 `{1,2=1,5}`，`5` 仍是 1。
2. **`5=6` 只表示「已结为搭子（本活动内不可重复邀请）」，不代表本次行程正在同游**：三份抓包里 `5=6` 的好友与 `GetTravelInfo` 的同行名单（`TravelData.field 11`）**零交集**；实时数据也出现过 `field 11` 为空、好友仍标 6。是否真的同行只认 `field 11`。

---

## 5. 川蜀纪行（活动 `2026122501` / 组 `2026122500`，type 23）

`ActivityService.List` 回包里该活动的 `extra` 是 UI 描述 JSON（`uid: "TravelBattlPassUI"`），正文不在这里；游戏数据在 `ActivityData.growth_fund`（field **122**）。

### 5.1 领取成长基金档位（**实测**）

```
ActivityService.Operate
1: 2026122501      // activity_id
2: 76              // operate_type
```
无其他参数——一次领掉所有可领档位。回包 `OperateReply{1:activity_id, 2:operate_type, 3:ActivityData{1:activity, 122:growth_fund}}`，抓包里 tier1 的 `state` 由 `2` 变 `3`。

`operate_type` 对照（来自同框架的奶茶活动 `core/src/services/milk-tea.ts`，两个活动共用同一套成长基金 selector）：

| operate_type | 动作 |
| --- | --- |
| `75` | 解锁进阶（消耗 `unlock_cost`，本次 360「钻石」`id=1004`）——沿用奶茶活动对照，川蜀纪行未实测 |
| `76` | 领取档位——**川蜀纪行实测** |

`tier.state`：`1`=未达成 / `2`=可领取 / `3`=已领取（**实测**，`2→3` 由 76 触发）。

### 5.2 未定的 101 操作

抓包里还有一条：

```
1: 2026122501
2: 101
202: { 1: { 1: 1, 2: 1 } }     // 疑似 {goods/tier, count}
```

回包 `error_code=0`，但 `growth_fund` 与上一条**逐字节相同**（diff 无差异），未产生 `rewards(104)`。`101` 在 `activitypb.proto` 里是 `exchange_shop_operate` 的 selector 号，而实际报文把参数放在 **202**（我们 proto 未定义），**语义未知**，暂不建议照抄。

### 5.3 档位数据（回包实测）

- 40 档，积分条件 `1000 × (tier_id - 1)`，Lv40 需 39000 分。
- 进阶解锁价：`{id:1004, count:360}`。
- 奖励 id 全部是现有 `ItemInfo`（`8010011` 食物、`70110004` 玩具、`209002`/`1005`/`80013`/`101620-101623` 等）。
- 活动时间：`begin=1796954400`（2026-12-11 17:00）— `end=1799510399`（2027-01-09 23:59），与 `extra.tips` 文案一致。

---

## 6. 还没拿到的

| 缺口 | 现状 | 下一步 |
| --- | --- | --- |
| **归家领取**（旅行结束后的结算） | 已实测（2026-12-12）：`ClaimSettle` 成功后 `TravelData.status` 由 N 归 0 | — |
| `GetMap` 回包 | 已实测（2026-12-13）：`0a14 08 f5e0f401 10 b8c1eed806 18 01 20 01 2a03 a2e167` = 成都（4010101）到访 1 次、1 张明信片 | — |
| `PlaceItem.4/5/6` | 本次恒 0/0/"" | 换目的地/换玩具再抓一次对比 |
| `TravelInfo.1 / 10 / 8.3` | 只知字段号 | 对照 `TravelLevel` / `TravelSkill` 表，换高级账号抓包 |
| `GetFriendCardCounts` 的 `count` | 已修正（2026-12-13）：`3` 是「可交易布尔」，`count` 在 `2`；40 张卡那批回包每行只有 `3=1`、没下发 `2`，所以「每人 1 张」是误读 | — |
| `dog_states.state=4`（疲劳中） | 只在好友侧枚举见过，自家狗未实测 | 等某只狗疲劳时抓一帧 |
| 邀请列表的网关限流 | 实测（2026-12-12）：刚发完邀请紧接着刷新，`ListSentInvites` 整段回 `code=1000032 网络繁忙，请稍候再试。`，隔 1~2 秒才恢复 | 已按 400ms/800ms 退避重试并给前端 `invites.degraded`，仍可能三次全失败（此时前端沿用上一次名单） |

### 6.1 结算待领判据（2026-12-12 修正）

`settle.cities` **不能**作为唯一判据。实测时服务端在「归家待结算」状态下可能整段不下发
`settle`（`status=4`、`settle` 为空、所有 `dog_states` 都不是 2、`trip.end_time=0`），
此时页面看不到领取按钮、直接点出发会被 `PlaceItem` 拒绝：`1049003 当前不能调整行囊`。

正确判据（按优先级）：

0. **`TravelData.pending`（字段 5）任一子字段非空 → 直接判待领**。这一段才是「归家待结算明细」的权威载体：`3=events`、`4=rewards[{1:kind,2:[{1:item}]}]`、`6=packed 到访城市`、`7=hidden`，实测 22B–799B。2026-12-13 复盘的那次「漏判」正是城市记录落在字段 5、而 `settle` 整段为空；
1. `settle.field_1` 含 `0x65` → 已领，排除；
2. `status <= 0` → 这一程已结算完，排除；
3. 仍有狗在路上（`dog_states` 有 `state=2`，或 `end_time > now`）→ 旅行中，排除；
4. `settle.cities` 非空 → 按 `city_id:end_time:field_3` 组成的 key 与已领集合比对；
5. 以上都不成立且 `status > 0` → **待领结算**。

领取成功后服务端把 `status` 归 0，是最直接的「已领」回执。

**出发侧兜底（2026-12-12）**：`1049003 当前不能调整行囊` 已实证等价于「上一趟结算没领」，
所以 `PlaceItem` 撞到这个码时不再依赖上面的判据，直接补发一次 `ClaimSettle`；
真领到了就原样重发同一份行囊（行囊 id/数量一字不改），回包里带 `autoSettled=true`，
前端提示改成「已自动领取上一趟游历结算」。若 `ClaimSettle` 回 `1049013 没有可领取的结算`，
说明行囊不是被结算锁着，不重发、按原始错误抛出。

### 6.2 行囊购买回包解码兜底（2026-12-13）

`TravelService.BuyGoods` 请求体 `{goods_id, num}` 已由抓包确认（`08 b1 ea 01 10 01`），
但线上出现过网关 `error_code=0`、按 `shoppb.BuyGoodsReply` 解码却抛
`index out of range: 777 + 10 > 777` 的回包；刷新后食物与货币都已到账。
所以「服务端已受理」只以网关错误码为准：回包解不开时按成功返回 `decodeFailed=true`，
获得的食物/消耗货币留空，由调用方刷新 `GetTravelInfo` 后的行囊库存兜底展示，
自动化也不会被本地解码异常打断。真正确切的回包结构仍需一次该帧的明文抓包。

### 6.3 邀请后只刷邀请列表（2026-12-13）

`ListSentInvites` 的 `1000032 网络繁忙` 不是邀请失败，而是我们自己的调用顺序触发的限流：
邀请成功后前端走全量 `getTravelActivity`，一次性并发发出 `GetTravelInfo` / `Bag` /
`GetDogInfo` / `GetDailyQuota` / `GetDiaries` / `GetCardBook` 六个只读请求，
紧接着才读 `ListSentInvites`，网关对同账号密集请求回 `1000032`；
`readInvites()` 的 400ms / 800ms 退避通常已重试成功，界面名单不会真丢。

现在新增 `GET /api/activity-center/travel/invites`（服务端只跑 `readInvites()` 的两份串行列表），
`SendInvite` 之后只刷邀请列表，不再重读整个面板；接受/拒绝会改变同游人数与邀请窗口，
改走下面的行程分区刷新。
同时把 `1000032` 列为网关预期错误码，逐次 warn 改为最终降级时汇总一条，避免日志误报。

### 6.4 操作后按 tab 分区刷新（2026-12-13）

全量 `getTravelActivity` 要读 `GetTravelInfo / Bag / GetDogInfo / GetDailyQuota /
GetDiaries / GetCardBook` 六个只读接口，再串行读两份邀请列表。任何小操作都走它，
既慢又容易撞 `1000032`。现在拆成：

| 操作 | 刷新接口 | 实际只读 RPC |
| --- | --- | --- |
| 出发、购食物、结算/信件领取、看护/收回、接受/拒绝邀请 | `GET /travel/trip` | `GetTravelInfo` + `GetDogInfo` + 两份邀请列表 |
| 明信片解锁 | `GET /travel/memory` | `GetTravelInfo` + `GetDailyQuota` + `GetDiaries` + `GetCardBook` |
| 成长基金领取 | `GET /travel/pass` | 战令接口 |
| 发送邀请 | `GET /travel/invites` | 两份邀请列表 |

服务端仍返回完整 DTO 骨架，前端按字段白名单合并，没读的分组保留上一次的值；
分区里的邀请列表降级时空名单也沿用旧数据。

方法名探测思路：`network.sendMsgAsync(service, method, body)` 可发任意方法；对不存在的方法服务端会回非 0 `error_code` + `error_message`，用一批候选名（`ClaimTravelReward` / `SettleTravel` / `ClaimReward` / `FinishTravel` / `GetTravelResult` / `ClaimTravelResult` …）扫一次即可确定。注意这会用真实账号连线上服，需先停掉在跑的实例避免抢连接。

---

### 6.5 自动领取初始道具（见面礼，2026-12-13）

游戏里「见面礼」就是 `ClaimInitialItem` 领的**出行初始道具**，不是同气连枝礼包（那是 `DogService.ClaimSkillGifts`）。协议特征：

- 请求空 body；回包是完整 `TravelData`（690B+），**已领过仍返回全量状态，服务端幂等**，不存在「待领」状态字段。
- 页面端只有行程页在没有结算待领、也不在旅行计时中时，常驻一个次要按钮「领初始道具」，**不会主动弹窗或红点提示**，第一次玩容易错过。

自动化接线：设置项 `travel_auto_claim_initial`（默认开）→ 自动化第 0 步在领信之前调一次 `service.claimTravelInitialItem()`。因为是幂等且无待领判据，用进程级 `initialClaimState.done` 记住「本进程已成功领过」，成功一次后后续轮次不再发空请求；失败不置位，下一轮重试。单测覆盖「成功只领一次 / 失败重试 / 开关关闭不请求」。手工入口仍是行程页按钮 → `POST /travel/initial/claim`。

### 6.6 自动收取赠卡与同游白名单（2026-12-13）

**自动收取赠卡**（`travel_auto_claim_card`，默认开）。数据源是 `CardBookService.GetCardInbox`（空请求，回包 `{1:repeated CardInboxMessage{1:message,2:kind,…}}`）：

- 只自动收 `kind=1`（好友赠卡）。`kind=2` 是好友求卡，要玩家决定送不送，自动化一律不碰。
- 一件一收：`ClaimCardGift{message}` → 回包 `{card, rewards}`；重复卡由服务端折成碎片（道具 `1010`），`rewards` 里能直接看到，日志会写「重复卡已折成碎片」。
- 每轮最多收 5 件（`MAX_CARD_CLAIMS_PER_TICK`），收一件重读一次收件箱，收满留到下一轮。

**同游邀请 / 接受**（`travel_auto_invite`、`travel_auto_accept_invite`，默认**关**）。共用两份白名单 `travel_auto_invite_uids` / `travel_auto_accept_uids`（好友 uid，服务端归一时只保留 `^[1-9]\d{4,19}$`）：

- **空列表 = 谁都不处理**。绝不能实现成「空就发全部好友」——那是不可撤回的群发。
- **白名单是持久化的 uid 数组，不随好友列表变化自动清理**：历史配置里可能残留自己（自己的 gid 永远不可能邀请/接受自己）或早已不在好友列表的 uid。处理方式（2026-12-27）：
  - 后端 `travelWhiteList(value, selfGid)` / `pickCompanionInvite(received, allow, selfGid)` 剔除自己的 gid（`selfGid` 由 worker 注入的登录态 `getUserState().gid`，读不到时不做剔除）；剔除后为空仍按「谁都不处理」。
  - 设置页只渲染「当前账号的好友列表」（`friendStore.friendsAccountId` 必须等于当前账号，避免全局单例 store 拿别的账号的列表来勾选/审计），计数只报**当前好友且不是自己**的条目；其余条目在表头下方单独提示「白名单里另有 N 条不会生效：自己的 ID … / 已不在当前好友列表的 uid …」，并提供「清理无效条目」按钮（好友列表没读到时只剔自己、不按非好友清理）。审计逻辑在 `web/src/utils/travel-whitelist.mjs`。
  - 自己的 gid 来自登录态：`getStats` 的 `status.gid` → `data-provider.getAccounts` 把 `a.gid` 挂到账号列表 → 前端 `accountStore.currentAccount.gid`。
- 邀请：只在 `invites.inviteOpen === true`（出发后 `TravelBase.invite_minutes=60` 窗口内）时执行，读 `ListSentInvites` 后只挑 `state=1（可邀请）` 且 `pending !== true（没在等响应）` 的白名单好友，一轮最多 3 个（`MAX_INVITES_PER_TICK`）。名单读取失败或 `degraded=true`（网关 `1000032`）时**一律不发**，否则看不到 pending 就会重复邀请。
- 接受：读 `ListReceivedInvites`（扁平结构），只挑白名单命中、且邀请仍可接受的人；自己已有狗在旅行时不接受。游戏**没有**独立的 `AcceptInvite` 方法（2026-12-24 实网回 `1020002 服务或方法不存在`），接受 = 把那封邀请的 `uid + inviteCode + companionTripNumber(= state)` 交给出发步骤，走 `PlaceItem` 带 `{3: dog_id, 4: companion_uid, 5: companion_flag, 6: invite_code}` 结伴出发；**被邀请方不用选食物和玩具**（行囊由邀请方提供），请求里不发 `food` / `toy` 子消息，自动化也不为被邀请方购买或校验行囊库存。
- 单人出发：食物与玩具都可带多份（`foodCount` 1..`place_max`，实测 9；`toyCount` 可选，默认 1），**玩具数量不能超过食物数量**（`toyCount <= foodCount`，2026-12-27 游戏更新后的规则）。服务层 `normalizePlaceInput` 做校验，非法份数直接拒绝；前端 `ChuanshuTripTab.vue` 的玩具步进器上限 = `min(玩具库存, 食物份数)`。
  - 可接受的邀请须同时满足：`state` 为有效行程序号（`> 0` 的安全整数）、`inviteCode` 非空、`durationSec > 0 || durationMin > 0`。**`state` 不是「1=待处理」枚举，而是邀请方行程序号**（= 邀请方 `TravelData.status`，2026-12-27 实网收到 `state=106`，邀请方 `trip.status=106`）。`PlaceItem` 的 `companion_flag`（field 5）必须原样回填 `state`（`companionTripNumber`）：固定发 1 只对第 1 趟行程的邀请成立，其它行程服务端回 `1049018 当前邀请已失效`，邀请本身并没有过期。参考 `Phantom-MacArthur/qq-farm-bot-sl`（筛选 `number(row.state) > 0`、透传 `companionTripNumber: number(companion.state)`）。缺 `inviteCode` 时跳过接受、回退为普通出发；行程序号无效或时长为 0 的邀请直接忽略，不带同游参数硬发。手动入口（`ChuanshuTripTab.vue` 的「去准备」→ `join` → `PetTravelPanel.vue` → `stores/travel.ts` 的 `place`）同样透传 `companionTripNumber`。
  - `PlaceItem` 回 `1049018`（邀请已失效）时服务层转为 `TRAVEL_INVITE_EXPIRED` 并记下「邀请人 uid → 这份邀请码」，`readInvites` 随即把这封过期邀请从 `received` 里过滤掉，自动化不会每轮重试同一份死邀请；好友重新邀请会换新的 `invite_code`，届时自然恢复可见。单人不带同游参数时回 `1049018` 不当作邀请过期，原样抛出。
  - **接受是否成功以服务端回包为准**：`PlaceItem` 回包的 `companions` 里出现邀请人 uid 时，服务层在返回值里附带 `companionConfirmed: true`，自动化才 `summary.accepted++` 并写「已接受…并结伴出发」日志；回包没有该 uid（`companionConfirmed: false`）时只计 `summary.trip++`，日志明确写「宠物已出发，但服务端回包未确认与…同行」，前端 toast 也改成未确认提示。单人出发不带 `companionConfirmed` 字段。
  - 结伴出发后本轮不再发同游邀请。
- 顺序上「接受」必须排在「出发」之前、「邀请」排在「出发」之后：否则本轮刚自己出发，就把收到的邀请晾着、也拿不到刚开启的邀请窗口。

**自动出发开关 `travel_auto_start_trip`（默认开）**：总开关 `travel_auto_enabled` 只管整条流程是否排程；是否「自己带行囊出发」（单人 `PlaceItem`）由 `travel_auto_start_trip` 单独控制，设置页「自动出发（自己带行囊出游）」即此键。

- `false`（仅接受白名单同游邀请）：第 6 步不再自己出游——没有 `companionInvite` 时记 `auto-start-off` 跳过，`startTrip` 直接返回：不选狗、不收回守护狗、不买食物、不补看护位，`travel_auto_buy_food` / `travel_auto_guard_swap` / `travel_auto_dog_priority` 都不生效；领取类动作（初始道具、领信、结算、战令、赠卡、图鉴/藏品）照常执行。若第 5 步选中了白名单好友的邀请（`travel_auto_accept_invite=true` 且白名单非空、命中、自己不在旅行中），仍走同游分支带邀请码出发。
- `true` 或缺省（旧账号配置里没有该字段）：行为与之前一致，自动出发并在缺货时按货币开关买食物、出发后补看护位。
- 它不影响「接受邀请」的判定；但自己没出发就没有 60 分钟邀请窗口，`travel_auto_invite` 在本轮会因「当前没有宠物犬在旅行」跳过。
- 活动结束后由 `normalizeTravelSwitches` 一并归一化为 `false`，与其它旅行开关一致。

## 7. 复现命令

```bash
# 服务调用统计（按次数排序）
pnpm -C core exec tsx ../tools/analyze-har-ws.js <capture.har>

# 解密并 dump 某服务的请求 wire 树
pnpm -C core exec tsx ../tools/analyze-har-ws.js <capture.har> --filter Travel --dump --direction SEND

# 用项目 proto 解活动数据（川蜀纪行成长基金）
pnpm -C core exec tsx ../tools/dump-activity-json.js <capture.har> 2026122501 Operate

# 汇总已 dump 的 wire 树（top 字段 + 重复段逐条；样例留在 .workbuddy/tmp/travel-capture/）
node tools/summarize-travel-tree.js .workbuddy/tmp/travel-capture/travel-recv.txt PlaceItem
```

`tools/dump-activity-json.js` 对 `extra`/bytes 字段会尝试 UTF-8 还原，中文 tips 直接可读。

---

## 8. 落地实现（2026-12-11）

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 协议 | `core/src/proto/travelpb.proto` | 9 个方法 + 战令 `GrowthFundOperateRequest`，字段号按抓包，未知字段保留 `field_N` |
| 协议注册 | `core/src/utils/proto.ts` | `Travel*` 类型统一 `Travel` 前缀注册 |
| 服务 | `core/src/services/activity-center/travel.ts` | 读状态 / 出发 / 邀请 / 接受拒绝 / 领初始 / 战令读取与领取 |
| 路由 | `core/src/controllers/admin/activity-center/travel-routes.ts` | `/api/activity-center/travel*` |
| 注册 | `activity-center.ts`、`activity-gameplay-registry.ts` | `2026122500/2026122501 → chuanshu` |
| 数据 | `core/src/activity-data/travel-2026122501.json` | `node tools/build-travel-data.js` 生成（11 城 / 40 张明信片 / 10 食物 / 4 玩具 / 20 日记） |
| 前端 | `web/src/stores/travel.ts`、`views/activity-center/ChuanShuActivityPage.vue`、`components/activity/gameplays/chuanshu/*` | 四个 tab：宠物旅行 / 川蜀纪行 / 游历地图 / 旅行纪念 |
| 测试 | `core/tests/travel-protocol.test.js` + `fixtures/travel-capture.json` | 7 条用例，含「请求体与抓包逐字节一致」 |

接口一览：

```
GET  /api/activity-center/travel              # 汇总：行程 + 城市 + 图鉴 + 同游
GET  /api/activity-center/travel/map
GET  /api/activity-center/travel/diaries
GET  /api/activity-center/travel/pass         # 战令 40 档（growth_fund）
POST /api/activity-center/travel/place        # {foodId, toyId, dogId, foodCount?, toyCount?}
POST /api/activity-center/travel/invite/send  # {uid}
# 没有 /invite/accept：接受同游邀请 = POST /place 带 companionUid + inviteCode
# （游戏无「拒绝」，收到邀请只有不点或带着邀请码出发）
POST /api/activity-center/travel/pass/claim   # operate_type 76
POST /api/activity-center/travel/initial/claim
```

**同游接受已确认没有独立 RPC**：早先按 `SendInvite` 同构假设写的 `AcceptInvite({uid})` 在 2026-12-24 实网调用直接回 `code=1020002 网络繁忙，请稍候再试`（该码即「服务或方法不存在」，见 `core/src/services/debug-proto.ts` 顶部说明；真正的限流是 `1000032`）。2026-12-11 抓包早已证实，接受方真正让同游成立的动作是 `PlaceItem` 带 `{4:companion_uid, 5:1, 6:invite_code}`（68B）。因此已删除 `ACCEPT_INVITE_METHOD`、`acceptInvite()`、`POST /api/activity-center/travel/invite/accept` 以及 `acceptTravelInvite` 的 provider/worker 转发：自动化与手工页都改为「选中收到的邀请（uid + 邀请码）→ 走已有的出发接口 `/travel/place`（`companionUid` / `inviteCode`）」。游戏收到邀请只有「不点」或「接受」，**没有拒绝动作**，所以也不提供 `RefuseInvite`。

**行囊购买回包（2026-12-24）**：`TravelService.BuyGoods` 的回包实网是 `{1: TravelData}`（978B，与 `GetTravelInfo` 同构），不是 `shoppb.BuyGoodsReply`；已新增 `travelpb.BuyGoodsReply` 并在 `travel.ts` 切换，详见 `docs/travel-protocol-reference.md` 的 `BuyGoods` 小节。

明信片的「已收录」没有独立接口，服务用背包（`ItemService.Bag`）里 `type=37` 的道具判定；卡片星级取 `ItemInfo.rarity`。
