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
- 抓包里 `error_code` 全为 `0`；`ListReceivedInvites`、`GetMap`、`GetDiaries` 回包 `bodyLen=0` 是**空列表**，不是失败。

---

## 1. TravelService 方法总览（9 个，抓包实见）

| method | 请求体 | 回包 | 语义 |
| --- | --- | --- | --- |
| `GetTravelInfo` | 空（0 字节） | `TravelInfo` 690–760B | 全量状态，最关键的读接口 |
| `GetTravelRedDot` | 空 | `{1: bytes}`（空=无红点） | 红点 |
| `ClaimInitialItem` | 空 | `TravelInfo` 690B | 领初始道具（已领过仍返回全量状态，幂等） |
| `GetMap` | 空 | 空 | 本次抓包无数据，疑似需城市/区域参数 |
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
| `3` | int | `0` → 出发后 `1` | 旅行状态：0=空闲，1=旅行中（推断） |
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
1: 1                          // 结果码（1 = 成功）
2: 30                         // 邀请有效期，疑似 30 分钟
3: "cc29ddc1-1aa5-4d6e-976c-7222cd9c790d"   // 邀请码，随后出现在 TravelInfo.12
```

`ListSentInvites` 回包（1082B）：

```
1: [ { 1: Friend{ 1:uid, 2:openid, 3:nickname, 4:avatar_url, 6:level,
                  13:[{1:item_id, 2:count, 4:?}], 19:时间戳, 25:?, 26:? },
       5: 1 | 6 } ]          // 5 = 邀请状态（1=待接受，6=已完成/已同行，推断）
3: 5                          // 总数
```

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
| **归家领取**（旅行结束后的结算） | 抓包全程未触发：狗在 11:24 出发，预计 15:12 归家，抓包只到 11:30 | 到点后续抓一次，或直接在 `TravelService` 上试探方法名 |
| `GetMap` 参数 | 空请求回空包 | 传 `TravelArea.area_id=1` / `TravelCity.city_id=4010101` 试 |
| `PlaceItem.4/5/6` | 本次恒 0/0/"" | 换目的地/换玩具再抓一次对比 |
| `TravelInfo.1 / 10 / 8.3` | 只知字段号 | 对照 `TravelLevel` / `TravelSkill` 表，换高级账号抓包 |

方法名探测思路：`network.sendMsgAsync(service, method, body)` 可发任意方法；对不存在的方法服务端会回非 0 `error_code` + `error_message`，用一批候选名（`ClaimTravelReward` / `SettleTravel` / `ClaimReward` / `FinishTravel` / `GetTravelResult` / `ClaimTravelResult` …）扫一次即可确定。注意这会用真实账号连线上服，需先停掉在跑的实例避免抢连接。

---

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
POST /api/activity-center/travel/invite/accept|refuse   # {uid}
POST /api/activity-center/travel/pass/claim   # operate_type 76
POST /api/activity-center/travel/initial/claim
```

**同游的接受 / 拒绝仍未验证**：抓包里没有收到过邀请，方法名 `AcceptInvite` / `RefuseInvite` 与参数 `{uid: varint}` 是按 `SendInvite` 同构假设写的，集中在 `travel.ts` 的 `INVITE_ACTIONS` 常量。收到一次真实邀请后抓包比对，只改这一处即可。失败时后端会把服务端 `code` 与 `error_message` 原样抛给前端，便于定位。

明信片的「已收录」没有独立接口，服务用背包（`ItemService.Bag`）里 `type=37` 的道具判定；卡片星级取 `ItemInfo.rarity`。

