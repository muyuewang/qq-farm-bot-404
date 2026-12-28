# 宠物旅行 / 川蜀纪行 协议逐字段速查册

> 用途：把宠物旅行链路上**所有包**的请求、响应、字段含义、枚举值集中到一处，便于逐条核对。
> 配套：`docs/travel-protocols.md` 讲业务判据与踩坑史；本册只回答「这个字段/这个值是什么」。
> 来源：项目内 `core/src/proto/*.proto` + 服务端实现 `core/src/services/activity-center/travel.ts` + 2026-12-11/12 抓包实证。
>
> **证据等级**（下面每个字段都标）：
> - `实测` = 抓包里字段与值一一对上，或服务端代码明确写出
> - `推断` = 由配置表/前后报文差异推出，未单独验证
> - `未证实` = 只知字段号/值，语义未定，不要据此写业务判断
> - `未实测` = 项目里按同构假设实现，还没抓到过真实包

---

## 0. 涉及的服务包总览

| 包 / 服务 | 在旅行链路里的角色 | 方法数 |
| --- | --- | --- |
| `gatepb`（网关信封） | 所有 WS 帧的外壳，带 `error_code` | 3 类消息 |
| `gamepb.travelpb.TravelService` | 旅行主流程：状态/出发/邀请/结算/信件/日记/地图/购买 | 13 |
| `gamepb.dogpb.DogService` | 宠物犬信息、看护（DeployDog）、收回（WithdrawDog） | 8 |
| `gamepb.cardbookpb.CardBookService` | 明信片卡册、赠送索要额度、好友持卡、碎片解锁 | 6 |
| `gamepb.shoppb.ShopService` | 行囊食物购买（`BuyGoods`，旅行服务转发） | 1（本链路） |
| `gamepb.itempb.ItemService` | 背包 `Bag`，判定明信片收录、碎片余额、剩余行囊 | 1（本链路） |
| `gamepb.activitypb.ActivityService` | 川蜀纪行战令 `List` / `Operate` | 2（本链路） |

业务侧共用到 **27 个 RPC**（读 12 / 写 15），分区刷新接口只重读各自那一组。

---

## 1. 网关信封 `gatepb`（`game.proto`）

### 1.1 `Message` — 每一帧 WS 的结构

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `meta` | `Meta` | 元信息，见下 | 实测 |
| 2 | `body` | `bytes` | protobuf 请求/响应体 | 实测 |
| 3 | `token` | `string` | 登录令牌 | 实测 |

### 1.2 `Meta`

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `service_name` | `string` | 如 `gamepb.travelpb.TravelService` | 实测 |
| 2 | `method_name` | `string` | 如 `PlaceItem` | 实测 |
| 3 | `message_type` | `int32` | 见枚举 A1 | 实测 |
| 4 | `client_seq` | `int64` | 客户端请求序号 | 实测 |
| 5 | `server_seq` | `int64` | 服务端序号 | 实测 |
| 6 | `error_code` | `int64` | **0 = 成功**；业务拒绝/限流看这里 | 实测 |
| 7 | `error_message` | `string` | 错误文案，如「网络繁忙，请稍候再试。」 | 实测 |
| 8 | `metadata` | `map<string,bytes>` | 附加元数据 | 实测 |

> 关键：请求体是加密的（等长流密码，需先 `bindUser` 再 decrypt），回包 body 是明文 protobuf。
> `error_code=0` 就代表服务端受理并落账；本地解码失败**不能**当成业务失败。

---

## 2. `TravelService`（`travelpb.proto`）

### 2.0 方法总表

| 方法 | 请求 | 响应 | 读/写 | 实测情况 |
| --- | --- | --- | --- | --- |
| `GetTravelInfo` | 空 | `GetTravelInfoReply{1:TravelData}` | 读 | 实测 690~760B |
| `GetTravelRedDot` | 空 | `{1:bytes}` 空=无红点 | 读 | 实测 2B |
| `ClaimInitialItem` | 空 | `{1:TravelData}` | 写 | 实测 690B，幂等 |
| `GetMap` | 空 | `{1:repeated TravelVisited}` | 读 | 实测 22B（有到访城市时） |
| `GetDiaries` | `{1:0}` | `{1:[TravelDiary]}` | 读 | 实测 317B/条 |
| `ListSentInvites` | 空 | `{1:[TravelInvite],3:total}` | 读 | 实测 1082B |
| `ListReceivedInvites` | 空 | `{1:[TravelReceivedInvite],3:total}` | 读 | 实测 147B/条 |
| `PlaceItem` | `PlaceItemRequest` | `{1:TravelData}` | 写 | 实测 28B（同游 68B） |
| `SendInvite` | `{1:bytes(uid varint)}` | `{1:status,2:30,3:uuid}` | 写 | 实测 7B / 42B |
| ~~`AcceptInvite`~~ | — | — | — | **不存在**：2026-12-24 实网调用回 `code=1020002`（服务或方法不存在）；接受 = `PlaceItem` 带 `{4:companion_uid,5:1,6:invite_code}` |
| `ClaimLetter` | `{1:1}` | `{1:[Item]}` | 写 | 实测 2B / 7B |
| `ClaimSettle` | 空 | `{1:TravelData}` | 写 | 实测 798B |
| `BuyGoods` | `{1:goods_id,2:num}` | `travelpb.BuyGoodsReply{1:TravelData}` | 写 | 实测请求 6B；2026-12-24 回包 978B = `{1:TravelData}`（不再是 shoppb 结构） |

> **没有 `RefuseInvite`**：游戏里收到同游邀请只有「不点」或「接受」，没有拒绝动作；
> 历史抓包从未出现该帧，项目已删除对应前后端分支。

### 2.1 `TravelData` — 全量旅行状态（`GetTravelInfo` / `PlaceItem` / `ClaimSettle` / `ClaimInitialItem` 共用）

顶层回包是 `{1:TravelData}`，下表是 `TravelData` 内部字段。

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `basic` | `TravelField1` | 游历等级与经验，见 2.1.1 | 实测 |
| 2 | `trip` | `TravelTrip` | 行程槽位与时间窗，见 2.1.2 | 实测 |
| 3 | `status` | `int64` | **行程序号 1..N，不是状态枚举**；领完结算归 0 | 实测 |
| 4 | `placement` | `TravelPlacement` | 本次投入的食物/玩具回显 | 实测 |
| 5 | `pending` | `TravelPending` | **归家待结算的明细**（事件位/奖励分组/到访城市），见 2.1.4 | 实测 |
| 6 | `settle` | `TravelSettle` | 游历结算单，见 2.1.3 | 实测 |
| 7 | `remaining` | `repeated Item` | 投入后剩余库存 | 实测 |
| 8 | `foods` | `repeated TravelFoodEntry` | 食物图鉴/持有表，10 条 | 实测 |
| 9 | `letters` | `repeated TravelLetter` | 宠物寄回的信 | 实测 |
| 10 | `starter` | `TravelStarter` | 初始行囊（见面礼），见 2.1.5；`pending=1` 表示还有待领 | 结构已对齐，值待实测 |
| 11 | `companions` | `repeated TravelCompanion` | **本次真实同行名单**，人数 = 列表长度 | 实测 |
| 12 | `invite_code` | `string` | 邀请码 uuid，= `SendInviteReply.invite_code` | 实测 |

> 「是否旅行中」看 `trip.dog_states[].state===2`；「结算待领」看 2.1.3 的判据；**不要用 `status` 判状态**。

#### 2.1.1 `TravelField1`（TravelData.1）游历等级

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `level` | `int64` | 游历等级，领结算涨经验后 1→2 | 实测 |
| 2 | `exp` | `int64` | 当前等级内经验（1→2 需 200，领 259 后为 59） | 实测 |

#### 2.1.2 `TravelTrip`（TravelData.2）行程

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `owned_dogs` | `repeated TravelDogSlot` | 已解锁宠物犬；此时 `slot.field_2` = **休息结束时间戳**（0=不在休息） | 实测 |
| 2 | `dog_states` | `repeated TravelDogSlot` | 每只狗状态；此时 `slot.field_2` = **state 枚举**（见枚举 B1） | 实测 |
| 3 | `field_3` | `int64` | `PlaceItem` 回包里写入出发时刻 | 实测 |
| 4 | `field_4` | `int64` | `PlaceItem` 回包里写入出发时刻（与 3 同值） | 实测 |
| 5 | `begin_time` | `int64` | 后续 `GetTravelInfo` 下发的权威出发时刻 | 实测 |
| 6 | `end_time` | `int64` | 预计归家时刻 | 实测 |

`TravelDogSlot`：`1=dog_id`，`2=state/休息结束时间戳`（**同一结构两个语义，看它在字段 1 还是字段 2**）。

> 未设置时间戳 = `18446744011573954816`（`2^64 - 62135596800`，DateTime.MinValue 折成 Unix 秒的回绕值），当 0 处理。
> 休息狗多数 `state` 仍是 0，只靠 `owned_dogs[].field_2 > now` 判休息；已过去的结束时间戳服务端不清零，不能当「正在休息」。

#### 2.1.3 `TravelSettle`（TravelData.6）游历结算单

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `field_1` | `bytes` | `0x65` = **已领取**硬标记；待领时缺失 | 实测 |
| 2 | `cities` | `repeated TravelSettleCity` | 结算城市记录，见下 | 实测 |
| 3 | `field_3` | `bytes` | 实测恒 `bytes(1):01` | 实测 |

`TravelSettleCity`：`1=city_id`、`2=end_time`（归家时刻）、`3/4=field`、`5=bytes`。

> **待领判据**：`field_1` 无 `0x65` 且 `status>0` 且没有狗在路上。待领时 `cities` 可能整段缺失。
> 兜底：`PlaceItem` 撞 `1049003` 就补发一次 `ClaimSettle` 再原样重发行囊。

#### 2.1.4 `TravelPending`（TravelData.5）归家待结算明细

这一段是**「这趟游历已经结束、但结算还没领」的唯一权威证据**。早前因为只按 `settle.cities` 判待领，一旦服务端把城市记录放到这里，就会漏判，`PlaceItem` 直接撞 `1049003 当前不能调整行囊`，出发循环卡死。

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 3 | `events` | `bytes` | 打包的 uint32（length-delimited varint 数组），事件位；实测如 `2a 03 a2 e1 67` | 实测 |
| 4 | `rewards` | `repeated TravelPendingReward` | 奖励分组，见下 | 实测 |
| 6 | `cities` | `bytes` | 打包的 uint32 = **本次到过的城市 id**，如 `f5 e0 f4 01` = 4010101（成都） | 实测 |
| 7 | `hidden` | `bytes` | 打包的 uint32，隐藏/未点亮位 | 实测 |

`TravelPendingReward`：`1=kind`、`2=repeated TravelPendingPart`；`TravelPendingPart`：`1=item:corepb.Item`。

> 实测样本 22B–799B，`cities` 可能为空。**判据**：`pending` 任一字段非空即视为待结算，`settle.cities` 为空不能当作「没结算」。

#### 2.1.5 `TravelStarter`（TravelData.10）初始行囊（见面礼）

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `pending` | `int64` | **1 = 还有初始道具没领**；领完后该字段不再为 1 | 结构已对齐，值待实测 |
| 2 | `items` | `repeated corepb.Item` | 初始行囊内容 | 结构已对齐，值待实测 |

> 只有 `pending===1` 才算「可领」。字段整体缺失 = 服务端没下发该状态，此时不能自己判「已领」，要回落到本地存档的 `initialClaimState`。

#### 2.1.6 `TravelFoodEntry`（TravelData.8）食物图鉴条目（10 条）

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `entry_id` | `int64` | 30001/30004/…/30020，与 `shop.goods_id` 对应 | 实测 |
| 3 | `field_3` | `int64` | 10000 / 20 交替，疑似上限或权重 | 未证实 |
| 5 | `unlocked` | `int64` | 1 = 已解锁 | 实测 |
| 6 | `food_id` | `int64` | 8010011…8010054，与 `TravelFood.food_id` 一一对应 | 实测 |
| 7 | `field_7` | `int64` | 1 | 未证实 |
| 8 | `tier` | `TravelFoodTier` | `{1:4, 2:1,1,6,6,11,11,16,16,21,21}`，疑似档位映射 | 推断 |
| 12/13 | `field_12/13` | `int64` | 未设置时间回绕值 | 实测 |
| 14 | `condition` | `TravelFoodCondition` | `{1:"最低等级", 2:"30"}`，**2 是字符串** | 实测 |

#### 2.1.7 `TravelLetter`（TravelData.9）宠物寄回的信

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `state` | `int64` | 1 = 待领取（见枚举 B4） | 实测 |
| 2 | `letter_id` | `int64` | 信件 id | 实测 |
| 3 | `created_at` | `int64` | 生成时刻 | 实测 |
| 4 | `rewards` | `repeated Item` | 奖励，如 `{1005,20}` 金豆豆 | 实测 |
| 5 | `dog_id` | `int64` | 寄信的狗 | 实测 |
| 6 | `begin_time` | `int64` | 该趟出发时刻 | 实测 |

#### 2.1.8 `TravelPlacement`（TravelData.4）投入回显

`1=food:Item`、`2=toy:Item`（与 `PlaceItemRequest` 同构）。

#### 2.1.9 `TravelCompanion`（TravelData.11）同行好友

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `uid` | `int64` | 好友 uid | 实测 |
| 2 | `nickname` | `string` | 昵称 | 实测 |
| 3 | `avatar` | `string` | 头像 URL | 实测 |
| 4 | `flag` | `int64` | 实测 1 | 未证实 |

> **只认这个列表**判断本次是否同游。`ListSentInvites.state===6` 表示「已结为搭子」，与本次同行零交集。

### 2.2 读类方法

#### `GetTravelInfo` / `GetTravelRedDot` / `ClaimInitialItem`
- `GetTravelInfo`：空请求 → `{1:TravelData}`。
- `GetTravelRedDot`：空请求 → `{1:bytes}`，空 bytes = 无红点。
- `ClaimInitialItem`：空请求 → `{1:TravelData}`，重复调用幂等。

#### `GetDiaries` 游历日记 / 明信片文本
- 请求 `{1:0}`（0 = 全部）。
- 回包 `{1:repeated TravelDiary}`，无日记时 0 字节。

`TravelDiary` 字段：

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `state` | `int64` | 1 = 已查看（见枚举 B5） | 实测 |
| 2 | `created_at` | `int64` | 生成时刻 | 实测 |
| 3 | `content` | `string` | 富文本，仅 `<b>` 与 `<color=#rrggbb>` 两种标签 | 实测 |
| 4 | `city` | `string` | 城市名 | 实测 |
| 5 | `title` | `string` | 服务端未下发 | 实测 |
| 6 | `dog_name` | `string` | 狗名 | 实测 |
| 7 | `rewards` | `repeated Item` | 本次全部奖励（基础+随机+事件+剩余+信件） | 实测 |
| 8/16 | `field_8/16` | `int64` | = city_id | 实测 |
| 10 | `dog_id` | `int64` | 狗 id | 实测 |
| 11 | `companion_uid` | `bytes` | uid 的 varint 编码 | 实测 |
| 12 | `date_text` | `string` | 「2026年12月11日」 | 实测 |
| 13 | `weather` | `string` | 「晴」 | 实测 |
| 14 | `city_name` | `string` | 城市名 | 实测 |
| 18 | `companion_name` | `string` | 同游好友昵称，单人为空 | 实测 |

#### `ListSentInvites` 已发邀请
- 空请求 → `{1:repeated TravelInvite, 3:total}`。
- `TravelInvite`（**注意 pending 与 state 是两个不同维度**）：

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `friend` | `TravelFriend` | 好友信息，见下 | 实测 |
| 2 | `pending` | `int64` | 1 = **我已邀请、对方未处理**（见枚举 B2） | 实测 |
| 3 | `begin_time` | `int64` | 好友旅行开始时刻，仅 state=3 下发 | 实测 |
| 4 | `end_time` | `int64` | 好友预计归家时刻，仅 state=3 下发 | 实测 |
| 5 | `state` | `int64` | 好友状态（见枚举 B3） | 实测 |

`TravelFriend` 字段：`1=uid`、`2=openid`、`3=nickname`、`4=avatar`、`6=level`、`8=field_8(bytes)`、`10=field_10`、`13=gifts:repeated Item`、`14=field_14`、`19=invited_at`、`25/26=field`（后四者未证实）。

#### `ListReceivedInvites` 收到的邀请（**扁平结构**，与已发列表完全不同）
- 空请求 → `{1:repeated TravelReceivedInvite, 3:total}`。

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `state` | `int64` | **邀请方行程序号**（= 邀请方 `TravelData.status`，如实测 106），不是「1=待处理」枚举；`PlaceItem.companion_flag` 必须原样回填此值 | 实测（2026-12-27 实网 state=106，固定发 1 回 1049018） |
| 2 | `uid` | `int64` | 邀请人 uid | 实测 |
| 3 | `nickname` | `string` | 昵称 | 实测 |
| 4 | `avatar` | `string` | 头像 | 实测 |
| 5 | `duration_sec` | `int64` | 整段行程秒数（出发→归家） | 实测 |
| 6 | `field_6` | `int64` | 实测 51 | 未证实 |
| 7 | `duration_min` | `int64` | 与出发页「约 4 小时」一致 | 实测 |
| 8 | `field_8` | `int64` | 实测 1 | 未证实 |
| 9 | `invite_code` | `string` | 邀请码 uuid，= 发送方 `TravelData.12` | 实测 |

#### `GetMap` 游历地图
- 空请求；回包不是空的：2026-12-11 实测 22B `0a1408f5e0f40110b8c1eed806180120012a03a2e167`。
- `TravelVisited`：`1=city_id`（4010101=成都）、`2=首次到访时刻`、`3=到访次数`、`5=packed 卡牌 id`（`a2e167` → 1700002 一类；解包方式同 `TravelPending.cities`）。
- 地图「已发现」以这里为准；本地日记只读第一页，去过的老城市会漏 → 以前只靠日记会点不亮。
- 城市列表与坐标仍来自配置表 `cities`（11 条），协议只下发「去过哪些」。

### 2.3 写类方法

#### `PlaceItem` 出发（核心写请求）

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `food` | `Item` | `{id:food_id, count}`，取 `TravelFood.food_id`；`count` 为食物份数 1..`place_max`（实测 9）。**被邀请方同游时不发**（行囊由邀请方提供） | 实测 |
| 2 | `toy` | `Item` | `{id:toy_id, count}`，取 `TravelToy.toy_id`；`count` 为玩具份数 1..食物份数（不能超过食物数量），不投递就省略该子消息。**被邀请方同游时不发** | 实测（2026-12-27 游戏更新：玩具可带多份） |
| 3 | `dog_id` | `int64` | 出游狗 id，取 `TravelDog.dog_id` | 实测 |
| 4 | `companion_uid` | `int64` | 同游邀请人 uid；单人发 0 | 实测 |
| 5 | `companion_flag` | `int64` | 同游行程序号 = 收到的邀请里的 `state`（邀请方 `TravelData.status`，如实测 106）；单人发 0 | 实测（2026-12-27 实网 state=106） |
| 6 | `invite_code` | `string` | 同游邀请码 uuid；单人发空串 | 实测 |

- 旧抓包：单人 28B、同游 68B（当时食物/玩具都按 1 份带）。2026-12-27 起：单人可带多份食物与玩具；被邀请方同游只带狗 + field 4/5/6，不再带 `food` / `toy` 子消息。
- 回包 `{1:TravelData}`（718B），`trip.3/4` 写入出发时刻。
- **出发是否受理**：看 `trip.3/4/5/6` 任一 > 0，或 `dog_states` 有 `state=2`；不看 `status`。
- **同游是否确认**：同游出发时看回包 `data.companions`（`TravelData.field 11`）里是否出现邀请人 uid；服务层据此在返回值里附带 `companionConfirmed`（仅同游出发时存在）。回 `1049018` 视为邀请已失效，转 `TRAVEL_INVITE_EXPIRED` 并把该封邀请从收到的列表里过滤掉（同一 uid 换新 `invite_code` 后重新可见）。

#### `SendInvite`（`AcceptInvite` 不存在）

| 方向 | 字段 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 请求 | 1 `uid` | `bytes` | **不是 int64**：定长外置的 uid varint（7B 包里 `94cc8ae003` = uid 1006806548） | 实测 |
| 响应 | 1 `status` | `int64` | **不是成败枚举**：成功邀请实测出现过 1、67，以及 19..108 逐日递增的序号（与 `TravelData.status` 行程序号同量级）；是否成功要回读 `ListSentInvites` 看 `pending` / `state=6` 核实 | 实测(1、67)；序号语义推断 |
| 响应 | 2 `expire_minutes` | `int64` | 30（邀请有效期分钟） | 实测 |
| 响应 | 3 `invite_code` | `string` | 邀请码 uuid | 实测 |

> `AcceptInvite` **不是服务端方法**：2026-12-24 实网对 `TravelService.AcceptInvite` 发 `{uid: varint}`
> 回 `code=1020002 网络繁忙，请稍候再试`（该码按 `docs/tools` 的调试协议说明就是「服务或方法不存在」，
> 真正的限流是 1000032）。之前按 `SendInvite` 同构假设写的方法名没有生效过。
> 抓包实证：`travel2/h2-travel.txt` 里接受方（uid 1220537209）点接受后，真正让同游成立的是
> `PlaceItem` 68B 帧的 `{4:companion_uid=1220537209, 5:1, 6:invite_code=...}`，不是独立 AcceptInvite 帧。
> 收到邀请只有「不点」或带着邀请码出发，游戏没有拒绝按钮，故不提供 `RefuseInvite`。
> 因此「接受同游邀请」= 从 `ListReceivedInvites` 选中白名单邀请人的 uid + invite_code → 走 `placeItem`
> 带 `companionUid + inviteCode` 出发；自动化的 `travel_auto_accept_invite` 只负责挑选邀请并把这组参数交给出发步骤。

#### `ClaimLetter` 领信件奖励
- 请求 `{1:1}`（`letter_state=1`，标记位，与 `TravelLetter.letter_id` 无关）。
- 回包 `{1:repeated Item}`，实测 `{id:1005,count:20}`。

#### `ClaimSettle` 领游历结算
- 空请求 → `{1:TravelData}`（798B）。
- 领取后 `status` 归 0、`basic` 涨经验、狗状态归 0。
- `1049013 没有可领取的结算` 视作「已领过」，不算失败。

#### `BuyGoods` 买行囊食物（请求复用 `shoppb.BuyGoodsRequest`，回包是 `travelpb.BuyGoodsReply`）
- 请求 `{1:goods_id,2:num}`，实测 `08 b1 ea 01 10 01` = `{30001,1}`。
- **2026-12-24 实网抓包（`core/tests/fixtures/travel-buygoods-reply.json`）**：网关 `error_code=0` 的回包是
  978 字节，顶层 `0a be 07` = `{1: TravelData}`，与 `GetTravelInfo` / `PlaceItem` 同构：
  `basic{level,exp}`、`trip{owned_dogs,dog_states,begin/end}`、`remaining`（行囊库存：8010011=29、8010031=4、…）、
  `foods`、`settle`、`status` 等。**不是** `shoppb.BuyGoodsReply`（没有 `goods / get_items / cost_items`）。
  用 `shoppb.BuyGoodsReply` 解这份回包会在 `TravelData.basic` 之后的行程字段上抛 `invalid wire type 6/7`，
  这就是日志里「回包含未知字段/越界，按宽松解析返回」告警的根因；12-13 捕获的 2 字节 `42 0a` 是另一种残帧，
  按 shoppb 解才表现为越界。
- 修复：新增 `travelpb.BuyGoodsReply { TravelData data = 1 }`，`buyTravelFood` 改用它解码。
  回包里的 `remaining` 原样映射为 `inventory`；本次「获得 / 消耗」由已受理的请求 + 配置表给出
  （`gained = 食物 × 份数 × item_count`，`cost = 货币 × 份数 × 单价`）。仍以网关错误码为准：
  `error_code=0` 即已落账；遇到 `420a` 这类解不开/空的残帧时 `decodeFailed=false`、`synced=false`、
  `gained/cost/inventory` 为空，由调用方刷新 `GetTravelInfo` 的库存兜底，不当成购买失败。

---

## 3. `DogService`（`dogpb.proto`）

### 3.1 `GetDogInfo`
- 请求 `{}`（查自己）；查好友填 `1=host_gid`。

`GetDogInfoReply`：

| 字段 | 名 | 类型 | 含义 | 等级 |
| --- | --- | --- | --- | --- |
| 1 | `dogs` | `repeated DogInfo` | 狗列表，见下 | 实测 |
| 2 | `current_dog_id` | `int64` | **当前守护中的狗**；收回后该字段消失 | 实测 |
| 3 | `protect_time` | `int64` | 当前狗粮剩余秒数 | 实测 |
| 4 | `max_protect_time` | `int64` | 上限 2592000（30 天） | 实测 |
| 5 | `items` | `repeated DogItem` | 狗狗道具 | 实测 |
| 6 | `field_6` | `int64` | 未证实 | 未证实 |
| 7 | `pending_gift_count` | `int64` | 主人侧未拾取的同气连枝礼包数 | 实测 |
| 8 | `skill_usages` | `repeated DogSkillUsage` | 技能当日次数 | 实测 |

`DogInfo`：`1=id`、`2=name`、`3=price`、`4=status`（**所有图鉴项恒 1，不能判是否获得**）、`5=level`、`6=field_6`（背包有宠物卡=1，即可激活）、`7=owned`（**1=已获得可上场**）、`10=field_10`（疑似新获得未查看，未证实）。

`DogItem`：`1=id`、`2=duration`、`3=status`（**状态位不是库存**，库存读 ItemService.Bag）。
`DogSkillUsage`：`1=skill_id`、`2=used_count`、`3=daily_limit`、`4=dog_id`（技能 2001 = 同气连枝）。

### 3.2 看护与收回

| 方法 | 请求 | 响应 | 等级 |
| --- | --- | --- | --- |
| `DeployDog` | `{1:dog_id}`（如 `08 af bf 05` = 90031） | `{1:dog_id}` 同值 | 实测 |
| `WithdrawDog` | 空 | `{1:dog_id}` 刚收回的狗 | 实测 |

> **守护与旅行只对同一只狗互斥**：另一只狗在旅行时可给这只狗启用看护；休息中的狗也能看护。

### 3.3 其他宠物方法（同模块，非旅行链路核心）

| 方法 | 请求字段 | 响应字段 | 等级 |
| --- | --- | --- | --- |
| `ActivateDog` | `1=dog_id` | `1=DogInfo` | 实测 |
| `AddFood` | `1=item_id,2=count` | `1=protect_time` | 实测 |
| `ClaimSkillGifts` | 空 | `1=Item,3=claimed_count` | 实测 |
| `GetProtectLogs` | `1=field_1,2=count,3=field_3`（实发 0/100/0） | `1=logs,2=total` | 实测 |

`ProtectLogEntry`：`1=friend_gid`、`2=friend_name`、`3=friend_avatar`、`5=timestamp`、`6=stolen_count`（被扣数量）、`7=protected_gold`（守护所得金币）、`8=dog_id`、`9=dog_name`、`10=friend_role_id`、`12/13=field`、`14=display_items:repeated{1=item_id,2=count,4=field}`、`20=extra:bytes`。

---

## 4. `CardBookService`（`cardbookpb.proto`）明信片

| 方法 | 请求 | 响应 | 等级 |
| --- | --- | --- | --- |
| `GetCardBook` | `{1:book_id,2:0}`（实发 `08011000`） | `{1:repeated CardBookCard}`，0 张时 0 字节 | 实测 |
| `GetDailyQuota` | 空 | `{1:give_left,2:ask_left}`，实测 `{3,1}` | 实测 |
| `GetFriendCardCounts` | `{1:card_id}` | `{2:repeated FriendCardCount}`（**注意列表在字段 2**） | 实测 |
| `UnlockCardByFragment` | `{1:card_id}` | 空 + 可能 `err=1000019` | 实测 |
| `GetCardBookRedDot` | 空 | 空 | 实测 |
| `GetCardInbox` | 空 | `{1:repeated CardInboxMessage}`，无消息时 0 字节 | 实测 |
| `GiftCard` | `{1:请求串 uuid,2:uid,3:card_id}` | `{1:CardBookCard,2:gifts_left}` | 结构对齐，未实测 |
| `RequestCard` | 同上（`CardOrderRequest`） | `{1:ask_left}` | 结构对齐，未实测 |
| `ClaimCardGift` | `{1:收件箱 message}` | `{1:CardBookCard,2:repeated Item rewards}` | 结构对齐，未实测 |
| `AgreeCardRequest` | `{1:收件箱 message}` | `{1:CardBookCard,2:gifts_left}` | 结构对齐，未实测 |
| `RejectCardRequest` | `{1:收件箱 message}` | 空 | 结构对齐，未实测 |
| `ClearNewCards` | `{1:repeated card_id}` | `{1:repeated card_id}` | 结构对齐，未实测 |
| `ClaimBookProgressReward` | 固定 `08001001`（field1=0、field2=1） | `{1:repeated Item, 2:{1:book,2:claimed 序号列表}}` | 实测（2026-12-18 第二档抓包） |

`ClaimBookProgressReward` 是「四川图鉴进度」的领取：请求 4B 密文解密后固定为 `08001001`，
官方客户端在第 2 档（进度 12/40）点领取时发出的仍是同一字节，回包 `claimed=[1,2]`。
说明由服务端按账号当前可领进度逐档发放，客户端不传档位序号；若前面还有未领档位，
`travel.ts` 会重复固定请求直到目标档位出现在 `claimed` 中（无新增即停）。
回包 `album.claimed` 同样存序号；`GetCardBook` 不下发 `albums` 时，领取成功后由 `travel.ts`
在进程内记一份（`claimedLocal`）兜底。

`CardBookCard`：`1=card_id`（1700001=茶馆）、`2=count`、`3=fresh(1=新收录未查看)`、`4=field`（疑似获得时间戳）、`5=1`、`6/8=关联狗 id`（疑似）。
`FriendCardCount`：`1=uid`、**`2=count`（持有张数）**、`3=valid`（可交易布尔）、`4=unlocked`。
2026-12-11 那份 40B 回包每行只带 `3=1`（没下发 `2`），所以「四个好友各 1 张」是误读 `3` 造成的假象：`count` 解码为 0 时只能说明「这个人可赠送」，不能说持有几张。
`CardInboxMessage`：`1=message uuid`、`2=kind（1 好友赠卡 / 2 好友求卡）`、`3=uid`、`4=card_id`、`5=created`、`7=昵称`。

> 之前「`count` 恒为 1、40 张卡都是同一批人」的假象已解释：那个 1 是 `FriendCardCount.field 3`
> （可交易布尔），真正的持有张数在 **field 2**，多数账号不下发（= 0 张）。所以「好友持卡」列表只能当
> 「可能持有」参考，赠卡/求卡交给服务端校验。
> **回包本身没有昵称**：`/api/activity-center/travel/card/holders` 会在 DTO 上补一个 `name`
> （同游名单 / 同行好友 / 收件箱里见过的昵称优先，缺的 10 分钟内最多回退一次好友列表），
> 选人面板直接用；不要为了昵称再单独发一轮好友 RPC。
> 收件箱 `kind` 决定按钮：1 → 收取（`ClaimCardGift`，重复卡会折成碎片 `1010`）；2 → 同意（`AgreeCardRequest`）或谢绝（`RejectCardRequest`）。
> 明信片「已收录」没有独立接口：用背包持有 `card_id` 或 `GetCardBook` 列表判定。碎片余额 = 背包 `id=1010` 的 count（余额型条目，不进背包 UI）。

---

## 5. `ShopService.BuyGoods` / `ItemService.Bag`

`BuyGoodsRequest`：`1=goods_id`、`2=num`、`3=price`、`4=auto_add`（项目只发 1/2）。
`BuyGoodsReply`：`1=goods:GoodsInfo`、`2=get_items:repeated Item`、`3=cost_items:repeated Item`。

`GoodsInfo` 关键字段：`1=id`（商品 id，=`TravelFoodEntry.entry_id`）、`3=price`、`4=limit_count`（0=不限）、`5=unlocked`、`6=item_id`、`7=item_count`、`8=conds:repeated Cond`、`11=discount_price`。

`BagRequest` → `BagReply{1:ItemBag}`；`ItemBag`：`1=items`、`2=capacity`、`3=used_slots`。
`corepb.Item`：`1=id`、`2=count`、`3=expire_time`、`6=uid`、`7=is_new`、`8=mutant_types`、`9=locked`、`10=source_info`、`100=show`。

---

## 6. `ActivityService` 川蜀纪行战令

- 活动 id `2026122501`，组 `2026122500`，type 23，活动窗 `1796954400 ~ 1799510399`。

### 6.1 `List`
- 请求 `{1:game_scene_id=1}` → `{1:repeated ActivityData,2:activity_windows}`。
- `ActivityData`：`1=activity:ActivityContent`、`2=children`、`122=growth_fund`。
- `ActivityContent`：`1=activity_id`、`2=group_id`、`3=type`、`4=name`、`5=extra`（UI 描述 JSON bytes）、`6=begin_time`、`7=end_time`、`24=settle_start_time`。

### 6.2 `Operate`
- 请求 `{1:activity_id,2:operate_type}`，无其他参数。
- 回包 `ActivityOperateReply`：`1=activity_id`、`2=operate_type`、`3=data:ActivityData`、`104=rewards`、`175=growth_fund_unlock`、`176=growth_fund_claim`。

### 6.3 战令结构（`milk-tea.proto` 同名类型）

`ActivityBodyGrowthFund`：`1=unlocked`、`2=unlock_cost:repeated Item`、`3=tiers:repeated GrowthFundTierView`。
`GrowthFundTierView`：`1=tier_id`、`2=conditions`、`3=reward:repeated Item`、`4=state`（见枚举 B8）。
`GrowthFundConditionView`：`1=type`、`2=current_value`、`3=target_value`、`4=reached`。

> 40 档，积分条件 `1000×(tier_id-1)`；进阶解锁价 `{id:1004,count:360}`。

---

## 7. 枚举与状态码总表（逐值释义）

### A. 网关 / 商店枚举

**A1 `gatepb.MessageType`**（`game.proto`）
| 值 | 名 | 含义 |
| --- | --- | --- |
| 0 | `None` | 无 |
| 1 | `Request` | 请求帧 |
| 2 | `Response` | 响应帧 |
| 3 | `Notify` | 服务端推送 |

**A2 `shoppb.ShopType`**（proto 明确定义）
| 值 | 名 | 含义 |
| --- | --- | --- |
| 0 | `SHOP_TYPE_UNKNOWN` | 未知 |
| 1 | `ITEM` | 道具商店 |
| 2 | `SEED` | 种子商店 |
| 3 | `PET` | 宠物商店 |
| 4 | `SKIN` | 装扮商店 |
| 5 | `CUB` | 幼崽商店 |
| 6 | `FEED` | 饲料商店 |
| 7 | `ROTATION_SHOP` | 轮换商店 |
| 8 | `TRAVEL_SHOP` | **旅行商店（行囊食物在此）** |

**A3 `shoppb.CondType`**（解锁条件类型）
| 值 | 名 | 含义 |
| --- | --- | --- |
| 0 | `COND_TYPE_UNKNOWN` | 未知 |
| 1 | `MIN_LEVEL` | 最低等级 |
| 2 | `UNLOCK_CARD` | 需要解锁卡 |
| 3 | `BIG_FARM_LV` | 大农场等级 |
| 4 | `MIN_TRAVEL_LEVEL` | 最低旅行等级 |

### B. 旅行状态位（proto 里是 int64，但值是枚举语义）

**B1 `TravelTrip.dog_states[].state`** — 狗的旅行状态
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 0 | 空闲 | 实测 |
| 2 | 旅行中（最硬的在途判据） | 实测 |
| 3 | 休息中（少见，多数休息狗仍是 0） | 实测 |
| 4 | 疲劳中 | **未实测**（好友侧枚举见过） |

**B2 `TravelInvite.pending`（field 2）** — 待响应标记
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 1 | 我已发邀请、对方未处理 | 实测 |
| 缺失 | 无待响应邀请 | 实测 |

**B3 `TravelInvite.state`（field 5）** — 好友状态
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 1 | 可邀请 | 实测 |
| 3 | 好友旅行中（此时才下发 field 3/4 时间窗） | 实测 |
| 4 | 好友疲劳中 | 实测 |
| 6 | 已结为搭子（本活动内不可重复邀请，**不等于本次同行**） | 实测 |

**B4 `TravelLetter.state`（field 1）**：1 = 待领取（实测）。
**B5 `TravelDiary.state`（field 1）**：1 = 已查看（实测）。
**B6 `TravelReceivedInvite.state`（field 1）**：**不是枚举，是邀请方行程序号**（= 邀请方 `TravelData.status`）。2026-12-27 实网：邀请方 `trip.status=106`，接收方收到的邀请 `state=106`。`PlaceItem` 的 `companion_flag`（field 5）必须回填这个值，固定发 1 只对第 1 趟行程的邀请成立，其它行程服务端回 `1049018 当前邀请已失效`（与邀请是否真过期无关）。参考 `Phantom-MacArthur/qq-farm-bot-sl`：筛选 `number(row.state) > 0`，`companionTripNumber: number(companion.state)` 透传。

**B7 `TravelData.status`（field 3）— 不是枚举，是序号**
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 0 | 当前无行程 / 本趟已结算 | 实测 |
| 1..N | 第 N 趟行程，逐次递增；在途中也保持 N | 实测 |

**B8 `GrowthFundTierView.state`** — 战令档位状态
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 1 | 未达成 | 实测 |
| 2 | 可领取 | 实测 |
| 3 | 已领取 | 实测 |

**B9 `ActivityService.Operate` 的 `operate_type`**
| 值 | 含义 | 等级 |
| --- | --- | --- |
| 75 | 解锁进阶成长基金（消耗 360 钻石） | 推断（奶茶活动对照） |
| 76 | 领取成长基金档位（一次领全部可领档） | 实测 |
| 101 | 参数结构和回包都未解出 | 未证实 |

**B10 `SendInviteReply.status`（field 1）**：**不是「1=成功」的成败枚举**。成功邀请的运行日志里既有 `status=1`（首趟抓包），也有 `status=67`（2026-12-21）、`undefined`，以及 `19…69、88、95–108` 逐日递增的序号（2026-12-16 → 12-27，大小/增长速度与 `TravelData.status` 行程序号一致）。`status≠1` 不能判死：回读 `ListSentInvites` 用 `pending` / `state===6` 核实；名单核实本身被网关 `1000032` 限流时，返回 `unverified:true` 待下轮名单确认，不报「邀请未被服务端接受」。

**B11 `TravelSettle.field_1`**：`0x65` = 已领取（实测）；缺失 = 未领取。

**B12 `DogInfo` 状态位（易混淆）**
| 字段 | 值 | 含义 | 等级 |
| --- | --- | --- | --- |
| `status`(4) | 1 | 所有图鉴项恒 1，**不能判是否获得** | 实测 |
| `owned`(7) | 1 | 已获得、可上场；缺失=未获得/未激活 | 实测 |
| `field_6`(6) | 1 | 背包有宠物卡、可激活；**不代表已获得** | 实测 |
| `field_10`(10) | 1 | 疑似新获得未查看 | 未证实 |
| `DogItem.status`(3) | 1 | 状态位，**不是库存** | 实测 |

### C. 网关错误码（本链路相关）

| 码 | 文案 | 含义 / 处理 | 等级 |
| --- | --- | --- | --- |
| 0 | — | 成功，服务端已落账 | 实测 |
| 1000032 | 网络繁忙，请稍候再试。 | 网关限流；邀请列表按 400/800ms 退避重试，最终失败沿用旧名单 | 实测 |
| 1000019 | 卡牌碎片·川蜀不足 | `UnlockCardByFragment` 碎片不足；**该码在其他模块复用**（化肥容器不足等），看 `error_message` 区分 | 实测 |
| 1049003 | 当前不能调整行囊 | 上趟结算未领 → 补发 `ClaimSettle` 后原样重发 `PlaceItem` | 实测 |
| 1049013 | 没有可领取的结算 | 这份结算已领过，视作 alreadyClaimed，不再重试 | 实测 |

---

## 8. 未证实 / 待抓包清单

| 项 | 现状 | 建议 |
| --- | --- | --- |
| `TravelData.field_10`（初始行囊待领位）、食物 `field_3/7`、`TravelFriend.field_25/26` | 结构已对齐，未见过非空值 | 用没领过见面礼的新号抓一帧 |
| `GetMap` 已解（空请求 → `TravelVisited` 列表）；`TravelVisited.field_4` 恒 1 语义不明 | 已实测 22B | 换多城市账号抓帧对比 field 4 |
| `PlaceItem.field_4/5/6` | 单人恒 0/0/"" | 同游已确认；换目的地/玩具再抓对比 |
| ~~`AcceptInvite`~~ | 2026-12-24 实网确认不存在（1020002）；接受 = `PlaceItem` 带 `{4,5,6}` | 已改为 `placeItem(companionUid, inviteCode)`，旧的 invite/accept 接口已下线 |
| `BuyGoods` 回包 | 2026-12-24 实网 978B = `{1:TravelData}`，已新增 `travelpb.BuyGoodsReply` | 已按 TravelData 解出 remaining/foods；历史 `420a` 残帧仍走宽松解析 |
| `dog_states.state=4` | 只在好友侧枚举见过 | 等自家狗疲劳时抓帧 |
| 明信片赠卡 / 求卡 / 收赠卡 / 同意 / 谢绝 / 标已读 | 报文结构已对齐客户端，未逐帧实测 | 游戏内操作一次抓帧，核对请求与回包 |
| `SendInviteReply.status` 各取值的精确语义（行程序号 vs 其它） | 已确认非成败枚举；成功样本含 1、67、递增序号 | 失败样本（名单里确实没有 pending）时抓包对照 |
| `Operate(101)` | 参数在 202、回包无差异 | 暂不照抄 |

---

## 9. 复现命令

```bash
# 按服务统计调用次数
pnpm -C core exec tsx ../tools/analyze-har-ws.js <capture.har>

# 解密并 dump 某服务的请求 wire 树
pnpm -C core exec tsx ../tools/analyze-har-ws.js <capture.har> --filter Travel --dump --direction SEND

# 汇总已 dump 的 wire 树
node tools/summarize-travel-tree.js .workbuddy/tmp/travel-capture/travel-recv.txt PlaceItem
```
