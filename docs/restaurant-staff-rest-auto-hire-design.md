# 餐厅个人员工「工作/休息倒计时 + 自动雇佣替换」功能设计文档

> **文档状态**：设计定稿（含兜底策略修订，待实现）  
> **适用仓库**：`qq-farm-bot`（`core` 后端 + `web` 前端）  
> **阅读约定**：文中每节均显式区分 **「现有已实现」**、**「本次新增/修改」** 与 **「本次修订（兜底策略）」**；涉及协议未明确定义的语义统一标注 **「待协议确认」** 并附保守降级规则。

---

## 1. 目标与范围

### 1.1 核心目标
为餐厅中的「个人员工」建立端到端的 **工作/休息倒计时展示 + 到点自动雇佣替换 + 无特长兜底占位与即时替换 + 异常/无合适人选持久提示** 闭环：
1. **明确倒计时**：员工进入工作态或休息态时，前后端基于统一服务器时间基准展示清晰、无闪烁、带紧急态与过期兜底的倒计时；
2. **第一时间自动优先雇佣**：当在岗员工临近/到达到期时间，或高阶特长候选人结束工作/休息进入可雇佣态时，在允许雇佣替换的最早时间点，自动复核最新服务端状态并优先雇佣具备**高级特长（高 `grade` 与高净增益）**的可用替换员工；
3. **「本次修订（兜底策略）」无特长兜底占位 + 出现可替换者直接替换**：当存在空位且实在没有满足高级特长门槛的可雇佣好友或系统候选人时，允许先雇佣无特长候选人占位（优先无特长好友，其次无特长系统/机器人），避免岗位长期空转；占位期间持续监听高阶候选人，一旦出现符合条件的可替换人选，**无需等待占位员工到期**，在允许替换的第一时间直接解雇占位员工并雇佣新候选人；
4. **无合格人选时持久提示并说明原因**：无法完成自动雇佣/替换（或已降级为无特长占位等待替换）时，不静默失败、不反复刷屏，而是在前端保持展示当前状态与明确原因（原因码 + 可读文案），并在下一次状态变化或成功替换后自动更新或清除。

### 1.2 「个人员工」范围界定
结合 `core/src/proto/restaurantpb.proto` 与 `core/src/services/restaurant/state.ts`，本功能覆盖以下三类实体视图（本质上分别对应「已雇在岗」与「候选池/好友视角」）：

| 实体类别 | 协议/数据来源 | 来源标识 (`Profile.source`) | 纳入范围与职责 |
|---|---|---|---|
| **店内已雇员工** | `EmployerState.staffs`（`Staff`） | `1`=系统员工、`2`=好友员工、`3`=陌生人 | **纳入**：监控在岗到期倒计时（`Staff.end_at`），到期释放空位或临近到期准备补位/替换；**「本次修订（兜底策略）」**额外区分「无特长占位员工」与正式/核心员工，占位员工在卡片上显示「占位·等待替换」并允许被高阶候选人直接替换。 |
| **人才市场候选人** | `GetStaffCandidatesResponse.candidates`（`StaffCandidate`） | `1`=系统员工、`2`=好友候选、`3`=陌生人 | **纳入**：监控候选人「打工中（`state=2`）」与「休息中（`state=3`）」倒计时（`StaffCandidate.end_at`），到点触发复核 `state===1` 并自动雇佣/替换；前端「人才市场卡片」展示倒计时与状态。 |
| **好友个人员工** | `friends` 列表 + `candidates`/`employees` 关联（`state.ts` 挂载的 `friend.staffInfo`） | `2`=好友 | **纳入**：复用同一套倒计时与状态格式化规则，在前端「好友列表」展示 `friendStaffStatusPill`（本店打工中 / 打工中 / 休息中 / 可招聘）及剩余时间。 |

> **说明**：系统员工（`source=1`，无真人 `gid`，使用 `cfg_id` 标识）与好友/陌生人个人员工（`source=2/3`，使用 `gid`/`uid` 标识）在雇佣池中共存；本设计中“个人员工”既包含**真人好友/陌生人个人员工**，也兼容**系统候选/在岗员工**，但在无特长兜底排序（好友优先于系统）、占位员工识别与黑名单过滤（仅针对好友 `gid`）处按 `source` 区分处理。

### 1.3 工作态与休息态判定依据
- **店内已雇员工（`Staff`）**：
  - **在岗工作中**：存在于 `EmployerState.staffs` 且 `expireAtMs === 0`（长期雇佣）或 `expireAtMs > serverNowMs`；
  - **已到期（待结算/待离岗）**：存在于 `EmployerState.staffs` 且 `expireAtMs > 0 && expireAtMs <= serverNowMs`；
  - **注意（待协议确认 #1）**：`Staff` 消息仅含 `end_at(5)`（在岗到期时间），**无**“到期后休息时长/冷却结束时间”字段。员工到期下岗后是否立即进入休息态及休息时长，只能通过再次拉取 `GetStaffCandidatesResponse.candidates` 中的 `state` 与 `end_at` 观测。保守降级：服务端在岗到期触发唤醒后，必须重新拉取 `employOverview` 与 `candidates`，以最新返回为准。
- **人才市场候选人（`StaffCandidate`）与好友员工（`friend.staffInfo`）**：
  - `state === 1`：**可雇佣**（`hireable = true` 需同时满足 `source === 1 ? cfgId > 0 : Boolean(uid && uid !== '0')`）；
  - `state === 2`：**打工中（工作态）**，`end_at` 为本次打工结束时间；若 `employer_shop` 匹配当前账号店铺，则前端在好友页标注为「本店打工中」；
  - `state === 3`：**休息中（休息态/冷却态）**，`end_at` 为休息结束时间；
  - `state === 0` 或其他值：**未知状态**，按不可雇佣处理，不参与自动雇佣。

---

## 2. 状态模型与时间基准

### 2.1 状态枚举与字段映射

#### 现有已实现
- `core/src/proto/restaurantpb.proto`：
  - `Profile`：`gid(1)`, `name(2)`, `avatar_url(3)`, `avatar_id(4)`, `source(5)`（`1`=系统, `2`=好友, `3`=陌生人）, `character_id(6)`；
  - `Buff`：`type(1)`, `grade(2)`, `effect_value(3)`, `day_start(4)`, `name(5)`, `end_time(6)`, `cfg_id(7)`, `scope_kind(8)`, `scope_role(9)`；
  - `Staff`：`staff_id(1)`, `profile(2)`, `job(3)`（`1`=厨师, `2`=服务员, `3`=安保）, `buffs(4)`, `end_at(5)`, `can_change_job(6)`, `cfg_id(7)`, `trust_checks(8)`, `employment_id(9)`；
  - `StaffCandidate`：`target(1)`, `shop(2)`, `buffs(3)`, `state(4)`（`1`=可雇佣, `2`=打工中, `3`=休息中）, `end_at(5)`, `employer_shop(6)`, `hire_costs(7)`（`HireCostPreview { tier_id(1), wage(2), hire_sec(3) }`）, `working_job(8)`, `cfg_id(9)`；
  - `EmployerState`：`staffs(1)`, `max_staffs(2)`, `quotas(3)`（`StaffQuota { job(1), count(2), max(3) }`，`max===0` 表示该岗位无独立上限）。
- `core/src/services/restaurant/model.ts`：
  - `ROLE_NAMES = { 1: '厨师', 2: '服务员', 3: '安保' }`；
  - `STAFF_STATE_NAMES = { 0: '未知', 1: '可雇佣', 2: '工作中', 3: '冷却中' }`（注：与 `state.ts` 中的 `'打工中'`/`'休息中'` 术语不统一）；
  - `mapEmployee`：`expireAt = num(s.end_at)`，`expireAtMs = tsMs(s.end_at)`，`expired = expireAt > 0 && tsMs(expireAt) < Date.now()`（**现有缺陷：使用了本地 `Date.now()`**）；
  - `mapCandidate`：`state = num(c.state)`，`availableUntil = num(c.end_at)`，`availableUntilMs = tsMs(c.end_at)`，`hireable = state === 1 && (source === 1 ? cfgId > 0 : Boolean(uid && uid !== '0'))`。
- `core/src/services/restaurant/state.ts`：
  - `reconciledEmployees` 优先取 `employOverview.employer_state.staffs` 覆盖 `get.restaurant.staffs`，按 `employmentId`/`instanceId`/`uid`/`cfgId` 去重；
  - `readSnapshot('friends')` 为每位好友附加 `friend.staffInfo`（`state`, `stateLabel`, `canHire`, `isWorking`, `isResting`, `inMyShop`, `endAt`, `endAtMs`, `todayBuffs`, `options`）。

#### 本次新增/修改 & 「本次修订（兜底策略）」
1. **统一状态文案映射**（`core/src/services/restaurant/model.ts`）：
   - 将 `STAFF_STATE_NAMES` 统一为 `{ 0: '未知', 1: '可雇佣', 2: '打工中', 3: '休息中' }`，与 `state.ts` 和 `web/src/utils/restaurant-candidate-display.ts` 完全一致。
2. **「本次修订（兜底策略）」占位员工标识与持久化存储**：
   - 在 `restaurant-staff-${gid}.json`（现有价格/座位锁存储文件）中新增 `placeholders` 字段（Map）：
     - 键名规则（稳定标识优先顺序）：`emp:${employmentId}`（若 `employmentId` 非空）→ 否则 `staff:${staffId}` → 否则 `source=1 ? 'cfg:' + cfgId : 'uid:' + uid`；
     - 值结构：`{ key, employmentId, staffId, uid, cfgId, source, name, role, markedAtMs, expireAtMs, reason: 'no_buff_fallback' }`；
     - 自动清理：每次 `autoHire` 或 `readSnapshot` 同步时，移除已不在 `EmployerState.staffs` 中或已超过 `expireAtMs + 86400_000`（或 7 天）的过期条目。
   - **占位员工判定函数 `isPlaceholderEmployee(emp, placeholders)`**（不臆造协议字段，仅基于现有字段与本地记录）：
     - 命中本地 `placeholders` 记录（由系统自动兜底雇佣，且当前仍无有效高阶特长）→ `true`（`placeholderSource = 'auto_fallback'`）；
     - 兼容现有规则：`isRobotEmployee(emp) && (!Array.isArray(emp.buffs) || emp.buffs.length === 0)` → `true`（`placeholderSource = 'robot_no_buff'`）；
     - 其他在岗员工（包括用户手动雇佣的带特长好友或非占位正式员工）→ `false`。
   - `readSnapshot` 返回的每条 `employee` 对象附加字段：`isPlaceholder: boolean`、`placeholderReason?: 'no_buff_fallback' | 'robot_no_buff'`。
3. **新增自动雇佣状态与倒计时监听结构**（挂载于 `readSnapshot` 返回体）：
   - `serverNowMs: number`：生成快照时的服务器时间戳（`getServerTimeSec() * 1000`）；
   - `staffCountdownWatches: StaffCountdownWatch[]`：合并两类监听目标：
     - `kind: 'employee_expire'`（店内在岗员工到期监听，含占位员工：`employmentId`, `staffId`, `uid`, `name`, `role`, `endAtMs`, `maxGrade`, `isPlaceholder`）；
     - `kind: 'candidate_ready'`（高阶特长候选人打工/休息结束监听：`candidateKey`, `uid`, `cfgId`, `name`, `state`, `endAtMs`, `peakGrade`, `buffSummary`）。
   - `staffAutoStatus: StaffAutoStatus`（**「本次修订（兜底策略）」**新增 `placeholder_waiting` 状态与 `placeholderCount`）：
     ```ts
     interface StaffAutoStatus {
       status:
         | 'idle'
         | 'hired'
         | 'replaced'
         | 'placeholder_waiting'   // 新增：已雇佣无特长占位员工，持续监听可替换高阶人选
         | 'watching'
         | 'blocked'
         | 'unknown_outcome';
       reasonCode: StaffAutoReasonCode | '';   // 见第 7.2 节枚举
       reasonText: string;                     // 可读中文原因
       updatedAtMs: number;                    // 服务器时间戳
       nextWakeAtMs: number;                   // 下一次预定唤醒时间（服务器时间，0 表示无）
       placeholderCount: number;               // 当前在岗占位员工数量
       nextWatchTarget?: {
         kind: 'employee_expire' | 'candidate_ready';
         name: string;
         state: number;
         endAtMs: number;
         peakGrade: number;
       } | null;
       lastAction?: {
         action: 'hire' | 'hire_placeholder' | 'replace' | 'replace_placeholder';
         hiredName: string;
         role: number;
         buffSummary: string;
         wage: number;
         durationHours: number;
         replacedName?: string;
         atMs: number;
       } | null;
     }
     ```

### 2.2 服务器时间基准与时钟偏差处理
- **现有问题**：
  - `auto-staff.ts` 与 `budget.ts` 已使用 `getServerTimeSec() * 1000`；
  - `model.ts`（`mapEmployee`）使用本地 `Date.now()` 判定 `expired`；
  - `restaurant-automation.ts`（`scheduleStaffWake`）使用 `Math.max(Date.now() + 2_000, endAtMs + STAFF_WAKE_BUFFER_MS)`，将服务器时间 `endAtMs` 直接与本地 `Date.now()` 比较；
  - 前端 `Restaurant.vue` 直接使用 `nowMs = ref(Date.now())` 计算 `endMs - nowMs`。
- **本次统一规则**：
  1. **后端时间基准**：所有过期判断、倒计时比较、唤醒计算统一使用 `serverNowMs = getServerTimeSec() * 1000`（来自 `core/src/utils/utils`）。
  2. **唤醒调度转换**：`scheduleStaffWake(endAtMs)` 计算相对延迟：
     ```ts
     const serverNowMs = getServerTimeSec() * 1000;
     const delayMs = Math.max(2_000, (endAtMs + STAFF_WAKE_BUFFER_MS) - serverNowMs);
     const localWakeAtMs = Date.now() + delayMs;
     ```
     定时器触发基准统一转换为 `localWakeAtMs`，彻底消除宿主机时钟快/慢导致的提前空跑或延迟数分钟问题。
  3. **前端时钟偏差校准**：
     - 每次 `readSnapshot` 返回 `serverNowMs`，前端 store（`web/src/stores/restaurant.ts`）记录：
       `serverOffsetMs = snapshot.serverNowMs - Date.now()`（若接口未返回 `serverNowMs`，降级为 `0`）；
     - 前端展示统一使用 `effectiveNowMs = nowMs.value + serverOffsetMs`；
     - 防止系统休眠/改表导致偏移漂移：每次任意餐厅接口成功返回均覆盖更新 `serverOffsetMs`。
  4. **时间戳单位归一化（待协议确认 #5）**：沿用 `tsMs(v)` 规则：`v > 0 && v < 1e11` 视为秒（`* 1000`），否则视为毫秒；非法值（`NaN`、`<= 0`、`!Number.isFinite`）归一化为 `0`。

### 2.3 缺失 `end_at` / `availableUntil` 的处理规则

| 实体与状态 | `end_at` / `availableUntilMs` 缺失（`<= 0`）时的判定与行为 |
|---|---|
| 店内已雇员工（`Staff`） | 视为**长期雇佣/无固定到期时间**；`expired = false`；前端显示「长期雇佣」（若为占位员工则显示「占位·等待替换 · 长期」）；不注册到期唤醒监听。 |
| 候选人 `state === 1`（可雇佣） | 视为**长期可雇佣/无池到期倒计时**；前端仅展示「可雇佣」徽标，不展示倒计时。 |
| 候选人 `state === 2`（打工中） | 视为**打工中但结束时间未知**；前端展示「打工中（结束时间未知）」，不展示倒计时；**不注册精确定时唤醒**，仅依赖常规周期轮询（`restaurant-automation.ts` 主循环）复核。 |
| 候选人 `state === 3`（休息中） | 视为**休息中但恢复时间未知**；前端展示「休息中（恢复时间未知）」，不展示倒计时；不注册精确定时唤醒，仅依赖常规周期轮询复核。 |

### 2.4 状态流转图（含「本次修订（兜底策略）」占位态与直接替换流转）

```mermaid
stateDiagram-v2
    [*] --> OnDuty: "雇佣高阶/有效特长员工成功"
    [*] --> PlaceholderOnDuty: "空位无高阶人选·无特长兜底占位成功"

    OnDuty --> OnDutyUrgent: "0 < remainSec <= 600 (临近到期)"
    OnDutyUrgent --> ExpiredPending: "remainSec <= 0 (前端显示已到期/待刷新)"
    OnDuty --> ReplacedOut: "满员被更高阶候选人替换 (需开 auto_dismiss)"
    ExpiredPending --> RestingOrOffDuty: "服务端刷新移出 staffs"
    ReplacedOut --> RestingOrOffDuty: "离岗 (是否进休息态: 待协议确认)"

    PlaceholderOnDuty --> DirectReplace: "出现高阶 state=1 候选且预算充足 (无需等到期)"
    PlaceholderOnDuty --> PlaceholderOnDuty: "复核失败/预算不足 (保持占位继续监听)"
    PlaceholderOnDuty --> ExpiredPending: "未等到可替换者·占位自然到期"
    DirectReplace --> OnDuty: "解雇占位员工 + 雇佣高阶候选成功"
    DirectReplace --> BlockedPrompt: "解雇占位成功但雇佣新候选失败 (尝试补招并告警)"

    state "人才市场候选人状态 (StaffCandidate)" as Market {
        Working: "打工中 (state=2, end_at)"
        Resting: "休息中 (state=3, end_at)"
        ReadyPending: "倒计时归零·等待服务端刷新"
        Hireable: "可雇佣 (state=1)"

        Working --> ReadyPending: "serverNowMs >= end_at"
        Resting --> ReadyPending: "serverNowMs >= end_at"
        ReadyPending --> Resting: "复核 state=3 (打工结束转休息: 待协议确认)"
        ReadyPending --> Hireable: "复核 state=1 (确认可雇佣)"
    }

    RestingOrOffDuty --> Market
    Hireable --> Evaluating: "唤醒触发 autoHire"
    Evaluating --> OnDuty: "Tier 1/2 有效特长雇佣成功"
    Evaluating --> PlaceholderOnDuty: "Tier 3 无特长兜底占位成功 (仅空位)"
    Evaluating --> DirectReplace: "满员存在占位员工且出现高阶候选"
    Evaluating --> BlockedPrompt: "无可雇佣人选/禁用兜底/预算不足/满员不可换"
    Evaluating --> UnknownOutcome: "网络超时 outcomeUnknown=true"
    BlockedPrompt --> Evaluating: "下一次倒计时到期 / 常规轮询 / 配置变更"
    UnknownOutcome --> Evaluating: "下一次刷新对账核销"
```

---

## 3. 倒计时展示规则

### 3.1 展示位置与触发条件

| 页面位置 | 对应文件与现有实现 | 何时显示倒计时 | 本次新增/修改 & 「本次修订（兜底策略）」 |
|---|---|---|---|
| **店铺在岗员工卡片** | `web/src/views/Restaurant.vue`（约 L3694，`staffRemainingText`） | `employee.expireAtMs > 0` | 接入 `effectiveNowMs`（服务器时间校准）、支持 `>= 1天` 格式、增加临近到期紧急态（`<= 10分钟`）与过期兜底文案；**「本次修订（兜底策略）」**若 `employee.isPlaceholder === true`，在姓名旁展示琥珀/青色徽标 **「占位·等待替换」**，副文案展示 `占位剩余 {fmt}`（无 `expireAtMs` 时展示 `占位·等待替换`）。 |
| **人才市场候选人卡片** | `web/src/views/Restaurant.vue`（约 L3866–3886，`candidateCountdown`） | `state === 2`（打工中）、`state === 3`（休息中）、`state === 1 && availableUntilMs > 0` | 接入 `effectiveNowMs`、补齐 `>= 1天` 格式、补齐 `remainSec <= 0` 过期兜底文案、增加「已监听·到点自动雇佣/替换」标记。 |
| **好友列表员工状态胶囊** | `web/src/views/Restaurant.vue`（约 L4072–4076，`friendStaffStatusPill` / `friendStaffRemainingText`） | `isWorking` 或 `isResting` 且 `endAtMs > 0` | 复用统一格式化函数 `formatStaffCountdown`，接入 `effectiveNowMs` 与过期兜底文案。 |
| **餐厅工作页顶部「自动雇佣状态条」** | **本次新增**（位于 `Restaurant.vue` `section === 'work'` 顶部，紧邻员工/人才市场区） | 开启 `restaurant_auto_hire` 且存在 `staffAutoStatus`（`placeholder_waiting` / `watching` / `blocked` / `unknown_outcome`） | 展示当前占位待替换状态、下一监听倒计时目标或“无合格人选原因”持久提示条，带手动「立即刷新」按钮。 |

### 3.2 时间格式、取整与边界规则
统一抽离至 `web/src/utils/restaurant-candidate-display.ts` 的 `formatStaffCountdown(remainMs)`（替代分散的 `formatCandidateRemain` 与 `staffRemainingText` 拼装逻辑）：

1. **取整规则（向上取整，避免提前显示 0）**：
   - `remainSec = Math.ceil(remainMs / 1000)`；
   - 当 `remainMs <= 0` 时，`remainSec = 0`。
2. **分段格式规则**：
   - **`remainSec >= 86400`（≥ 1 天）**：`${d}天${h}小时`（例：`1天3小时`，当 `h === 0` 时显示 `1天0小时` 以保持宽度稳定）；
   - **`3600 <= remainSec < 86400`（≥ 1 小时且 < 1 天）**：`${h}小时${mm}分`（`mm` 两位补零，例：`2小时05分`）；
   - **`1 <= remainSec < 3600`（< 1 小时）**：`${mm}:${ss}`（两位补零，例：`09:42`、`00:01`）；
   - **`remainSec <= 0`（≤ 0）**：不显示 `00:00`，统一切换为第 3.3 节规定的**结束兜底文案**。
3. **边界值验证**：
   - `remainMs = 100`（0.1 秒）→ `remainSec = 1` → `00:01`；
   - `remainMs = 0` → `remainSec = 0` → 兜底文案；
   - `remainMs = 3599001`（3599.001 秒）→ `remainSec = 3600` → `1小时00分`；
   - `remainMs = 86399001` → `remainSec = 86400` → `1天0小时`。

### 3.3 结束前后文案、紧急态阈值与兜底显示

| 实体与状态 | 正常倒计时文案 | 紧急态阈值与样式 | 紧急态附加提示 | `remainSec <= 0`（已结束但服务端未刷新）兜底文案 |
|---|---|---|---|---|
| **店内正式在岗员工** (`Staff`, `!isPlaceholder`) | `在岗剩余 {fmt}` | `0 < remainSec <= 600`（10 分钟内，amber 琥珀色） | `即将到期` | `已到期·等待结算刷新`（触发前端防抖刷新） |
| **「本次修订（兜底策略）」店内占位员工** (`Staff`, `isPlaceholder`) | `占位剩余 {fmt}`（配「占位·等待替换」徽标） | `0 < remainSec <= 600`（10 分钟内，amber 琥珀色） | `占位即将到期` | `占位已到期·等待结算刷新` |
| **候选人 `state=3` 休息中** | `恢复倒计时 {fmt}` | `0 < remainSec <= 600`（10 分钟内，amber 琥珀色） | `快休息好了`（`> 3600s` 时保持现有 `累坏了，还在休息中`） | `休息已结束·即将可雇佣`（等待服务端刷新确认） |
| **候选人 `state=2` 打工中** | `下班倒计时 {fmt}` | `0 < remainSec <= 600`（10 分钟内，amber 琥珀色） | `即将下班` | `打工已结束·等待状态刷新` |
| **候选人 `state=1` 可雇佣且有 `end_at`** | `剩余 {fmt}` | `0 < remainSec <= 3600`（1 小时内，amber 琥珀色，沿用现有） | `候选即将结束` | `候选窗口已过·等待刷新` |
| **好友列表 `friendStaffStatusPill`** | `本店打工中·{岗位} · 剩余 {fmt}` / `打工中（{店名}）·{岗位} · 剩余 {fmt}` / `休息中 · 剩余 {fmt}` | `0 < remainSec <= 600`（amber 琥珀色） | 徽标高亮 | `打工已结束·待刷新` / `休息已结束·待刷新` |

> **修复现有缺陷**：现有 `candidateCountdown` 在 `remainSec <= 0` 时返回空字符串导致倒计时突然消失且状态仍停留在“休息中”。按上述兜底文案修改后，用户可明确感知“倒计时已走完、正在等待服务端刷新确认”。

### 3.4 刷新机制与时钟处理
- **本地 Tick**：保留 `Restaurant.vue` 现有 `1000ms` 的 `setInterval` 驱动 `nowMs.value = Date.now()`；仅在组件挂载时运行，`onUnmounted` 清理。
- **服务端同步频率**：
  - 常规可见态静默刷新：沿用现有 `45_000ms`（45 秒）`syncVisible` 轮询；
  - **到点主动刷新（本次新增）**：当当前页面存在任意在岗员工或候选人（`state=2/3`）的倒计时跨过 `0` 时，延迟 **`5_000ms`**（与后端 `STAFF_WAKE_BUFFER_MS` 对齐，避免抢在后端自动雇佣前拉到旧数据）触发一次静默 `load(accountId, currentView, { silent: true })`；若刷新后服务端仍未变更状态，则按 `15_000ms` 间隔最多追加 2 次，之后交由 45 秒常规轮询兜底（单页全局节流，防止多个倒计时同时归零引发并发请求风暴）。
  - **页面隐藏/可见行为**：
    - `document.hidden === true` 时暂停自动静默同步（沿用现有逻辑），不发起后台网络请求；
    - 切回可见（`visibilitychange` → `!document.hidden`）时，若距上次同步超过 `10_000ms` 或期间有倒计时已归零，立即执行一次静默同步并重新校准 `serverOffsetMs`。
  - **前端时钟不可信处理**：前端不信任本地绝对时间，仅将 `Date.now()` 用于两次接口调用之间的相对增量推进，绝对基准始终由后端 `serverNowMs` 计算的 `serverOffsetMs` 决定。

---

## 4. 触发雇佣的条件

### 4.1 倒计时结束判定与触发容差
- **现有已实现**：`restaurant-automation.ts` 中 `STAFF_WAKE_BUFFER_MS = 5_000`；`runRestaurantTick` 在 `staffDue` 到点时调用 `runRestaurantAutomation(undefined, { staffWakeOnly: true })` 仅执行 `autoHire`。
- **本次新增/修改 & 「本次修订（兜底策略）」**：
  1. **监听源扩展**（`auto-staff.ts`）：
     - 现有 `collectHighBuffCountdowns` 仅在 `allowFullDismiss || isRobotEmployee(emp)` 时监听候选人 `state=2/3` 且 `peakGrade >= minGrade`；
     - **本次新增 + 兜底修订**：同时监听两类时间点，取最早且 `> serverNowMs` 的作为 `nextStaffWakeAtMs`：
       - **源 A（候选人结束工作/休息）**：当存在空位、或开启 `restaurant_auto_dismiss`、**或存在任意在岗占位员工（含无特长好友占位与无特长机器人占位）且 `restaurant_auto_replace_placeholder !== false`** 时，监听 `candidates` 中 `state ∈ {2, 3}`、`availableUntilMs > serverNowMs`、非黑名单好友、且满足高级特长门槛（`peakGrade >= minGrade`）的候选人；若当前有空位且无可雇佣人选，也将最近一位即将结束工作/休息的可兜底候选人纳入监听；
       - **源 B（店内员工在岗到期）**：监听 `employees` 中所有 `expireAtMs > serverNowMs`（含占位员工自身的在岗到期），确保员工到期空出岗位的第一时间自动补招。
  2. **判定容差**：
     - 唤醒缓冲：`STAFF_WAKE_BUFFER_MS = 5_000ms`（在 `endAtMs + 5s` 唤醒，避开服务端整秒结算边界）；
     - 最小调度延迟：`MIN_STAFF_WAKE_DELAY_MS = 2_000ms`；
     - 过期判定容差：后端判定员工已到期采用 `expireAtMs > 0 && expireAtMs <= serverNowMs`（使用 `getServerTimeSec() * 1000`）。

### 4.2 必须满足的前置条件清单（按短路校验顺序）
**「本次修订（兜底策略）」**：空位场景下若无高阶特长候选人，**不再直接进入 `blocked`**，而是按第 5.2.1 节阶梯尝试无特长兜底占位；满员场景下若存在占位员工且 `restaurant_auto_replace_placeholder !== false`，即使 `restaurant_auto_dismiss === false` 也允许进入占位替换评估。

| 序号 | 检查项 | 复用/新增配置或字段 | 不满足时的行为与 `reasonCode` |
|---|---|---|---|
| 1 | 餐厅自动化总开关与自动雇佣开关 | `restaurant_auto_enabled === true && restaurant_auto_hire === true` | 直接退出，不写入阻塞提示（`status: 'idle'`） |
| 2 | 账号在线与免打扰静默窗口 | 账号在线；`restaurant_quiet_enabled` 未命中当前静默时段 | 静默跳过，不报错（离线时清零内存唤醒定时器，重连后首轮重新计算） |
| 3 | 允许雇佣的岗位集合非空 | `restaurant_hire_roles`（默认 `[1, 2, 3]`）非空 | `blocked` / `no_role_enabled` |
| 4 | 餐厅美食币余额与保留底线 | `foodCoin`（道具 `1034`）`> restaurant_coin_reserve`（默认 `10000`）；当日已花费 `< restaurant_coin_daily`（默认 `20000`） | 若当前存在占位员工：`placeholder_waiting` / `placeholder_replace_budget_insufficient`；否则 `blocked` / `budget_insufficient` |
| 5 | 雇佣次数上限 | `restaurant_hire_limit === 0` 或当日已自动雇佣次数 `< restaurant_hire_limit` | `blocked` / `daily_hire_limit_reached` |
| 6 | 人才市场可用性与候选人列表非空 | 拉取 `GetStaffCandidates` 成功且 `candidates.length > 0` | 接口失败：`blocked` / `market_unavailable`；列表为空：`blocked` / `no_candidates`（若已有占位员工则保持 `placeholder_waiting`） |
| 7 | 容量与替换能力 | 存在空位（`activeEmployees.length < maxStaffs` 且存在未满配额岗位），**或**存在在岗占位员工且 `restaurant_auto_replace_placeholder !== false`，**或**开启 `restaurant_auto_dismiss === true` | 满员、无占位可换且未开自动替换：`blocked` / `slots_full_dismiss_disabled`；有占位且有高阶候选但关闭了 `restaurant_auto_replace_placeholder`：`placeholder_waiting` / `placeholder_replace_disabled` |
| 8 | 候选人过滤（黑名单 / 同账号已雇 / 状态） | 排除 `restaurant_friend_blacklist` 中的好友 `gid`；排除已在 `activeEmployees` 中的同 `uid`/`cfgId` 员工；仅保留 `state === 1 && hireable === true` | 全部被黑名单过滤：`blocked` / `all_blacklisted`；全部在打工/休息中：若已有占位保持 `placeholder_waiting`，否则 `watching` / `all_candidates_busy_or_resting` |
| 9 | 分支策略与预算/特长评估 | **空位分支**：按第 5.2.1 节 Tier 1 → Tier 2 → Tier 3（无特长兜底）选人；<br>**满员分支**：按第 5.2.2 节评估占位替换（优先）或常规解雇替换，**严禁**为了无特长兜底解雇任何在岗员工 | 费用超出上限/余额：`budget_insufficient`（有占位则为 `placeholder_replace_budget_insufficient`）；无高阶人选且兜底已禁用（`restaurant_hire_allow_no_buff === false` 或 `restaurant_auto_hire_require_specialty === true`）：`blocked` / `no_qualified_specialty`；已执行无特长占位成功：`placeholder_waiting` / `placeholder_hired_waiting_replacement` |

### 4.3 候选人可雇佣状态复核（强约束）
> **核心原则：倒计时结束 ≠ 一定可雇佣。**

1. **待协议确认 #2**：`StaffCandidate.state === 2`（打工中）到达 `end_at` 后，服务端可能先将其切换为 `state === 3`（休息中）并分配新的 `end_at`，而不是直接变为 `state === 1`（可雇佣）。
2. **强制复核流程**：
   - 唤醒后**严禁**直接使用缓存快照或监听列表发起雇佣，必须先调用 `GetEmployOverview` + `GetStaffCandidates` 获取实时状态；
   - 确认目标候选人 `state === 1`、`hireable === true`、`hire_costs` 非空；
   - 复用现有 `verifyOffer`（空位雇佣）与 `verifyDismissStaff`（满员/占位替换，额外复核被解雇员工仍在岗、若需 `preMove` 则调岗员工 `can_change_job === true`、替换目标仍 `state === 1` 且 `wage`/`hire_sec` 一致）。
   - **「本次修订（兜底策略）」占位替换复核失败保护**：若准备替换占位员工时，`verifyDismissStaff` 发现目标高阶候选人已变为不可雇佣（`state !== 1`）或窗口已过，**立即中止本次替换、保持占位员工在岗不动**，写入 `status: 'placeholder_waiting'`、`reasonCode: 'replacement_candidate_unavailable'`，并继续监听下一高阶候选人。
3. **服务端延迟尚未刷新处理**：
   - 若因 `endAtMs` 到达触发了 `staffWakeOnly`，但拉取后目标候选人仍为 `state=2/3` 且 `endAtMs <= serverNowMs`（服务端结算滞后），**不视为失败**：
   - 启用**到点复核短重试**：分别在 `+10s`、`+25s`、`+60s`（最多 3 次）重新拉取复核；
   - 若 3 次后仍未变为 `state=1` 且 `endAtMs` 未更新，则停止短重试，写入 `staffAutoStatus`（`reasonCode: 'candidate_refresh_delayed'`），交由常规自动化主循环接管；若期间目标变为 `state=3` 且返回了新的 `endAtMs > serverNowMs`，则自动将新 `endAtMs` 写入监听并重新 `scheduleStaffWake`。

### 4.4 失败重试、退避、幂等与并发去重
- **并发互斥（现有已实现）**：沿用 `restaurant-automation.ts` 的 `runExclusiveAutomationTask('restaurant_automation', ...)` + `queued` 标志，确保 `staffWakeOnly` 与主循环不会并发执行。
- **座位防抖锁（现有已实现，本次沿用）**：`restaurant-staff-${gid}.json` 中的 `seat:${role}:${count}`（`SEAT_DEBOUNCE_MS = 60_000`），防止同一空位在 60 秒内重复雇佣。
- **同候选人短时幂等锁（本次新增）**：对单次尝试雇佣的候选人记录内存级 `inFlightTargetKey`（`uid` 或 `cfg:${cfgId}`），在本次 `autoHire` 结束前拒绝重复发起；若触发 `outcomeUnknown: true`，对该 `targetKey` 加 `180_000ms`（3 分钟）冷却，等待下一次刷新对账。
- **失败退避（现有已实现，本次细化）**：
  - 区分「业务无合格人选 / 兜底等待替换」与「RPC/网络异常」：
    - **业务无合格人选 / 占位等待替换**（如 `no_qualified_specialty`、`placeholder_hired_waiting_replacement`、`budget_insufficient`）：**不增加** `failureCount`，不触发指数退避，正常按下一监听倒计时或常规周期继续运行；
    - **RPC/网络异常**：沿用 `Math.min(1800000, 30000 * 2 ** Math.min(6, failureCount++))` 指数退避。
- **服务端时钟与本地时钟边界**：严禁在重试/冷却判断中混用 `Date.now()` 与服务端 `endAtMs`；所有与 `endAtMs` 的差值必须由 `getServerTimeSec() * 1000` 计算后再叠加到定时器相对延迟中。

---

## 5. 高级特长优先级判断

### 5.1 「高级特长」与「无特长」明确定义
结合 `core/src/proto/restaurantpb.proto` 中 `Buff { type, grade, effect_value, scope_kind, scope_role }` 与 `core/src/services/restaurant/auto-staff.ts` 中的 `evaluateBuffsForRole`：

1. **特长阶位（`grade`）分级**：
   - `grade = 0`：无有效特长（或普通白板员工）；
   - `grade = 1`：低阶特长；
   - `grade = 2`：中高级特长；
   - `grade >= 3`：高阶/顶级特长。
2. **「高级特长」门槛**：
   - 以账号配置 `restaurant_dismiss_min_grade`（现有配置，默认 `2`，可选 `2 | 3`）作为统一的**高级特长门槛 `minGrade`**；
   - 只有满足 **有效范围匹配**（`scope_kind` 为全局，或 `scope_role === 0` 或 `scope_role === targetRole`）且 `grade >= minGrade` 的特长，才认定为该岗位下的**高级特长**。
3. **「本次修订（兜底策略）」「无特长」明确定义**（与现有有效特长/净增益定义完全一致）：
   - 候选人在所有允许岗位下满足以下任一条件，即归类为**无特长（兜底级）**：
     - `buffs` 为空（`!Array.isArray(buffs) || buffs.length === 0`）；
     - 所有 `buff` 对当前允许岗位均无有效作用（`hasMatchingBuff === false`）；
     - 所有有效 `buff` 均已被当前在岗员工完全覆盖或阶位更低，导致对阵容的净增益 `gradeGain <= 0`。
4. **与现有在岗特长的重复/覆盖关系**（对齐现有 `evaluateBuffsForRole(buffs, role, activeByType)`）：
   - 设 `activeByType` 为当前在岗员工（替换场景下为**剔除被解雇员工后**的在岗员工）各 `buff.type` 的最高 `{ grade, effectValue }`；
   - 对候选人的每条对口有效特长 `b`：
     - **全新特长类型**（`!activeByType[b.type]`）：`gradeGain += b.grade`，`newTypeCount += 1`；
     - **高阶覆盖低阶**（`b.grade > cur.grade`）：`gradeGain += (b.grade - cur.grade)`；
     - **同阶数值升级**（`b.grade === cur.grade && b.effectValue > cur.effectValue`）：`gradeGain += 0.5`；
     - **完全重复或低阶被覆盖**（`b.grade < cur.grade` 或同阶数值不高于现有）：`gradeGain += 0`，记入 `backupGrade = Math.max(backupGrade, b.grade)`（仅作为替补参考，不产生净增益）。
   - `peakGrade`：候选人在目标岗位有效特长中的最高 `grade`；
   - `exactRoleMatch`：是否拥有 `scope_role === targetRole` 的岗位专属特长（优于通用特长，避免通用特长挤占专属位）。

### 5.2 完整排序/打分比较器

#### 5.2.1 空位雇佣：阶梯式选人模型与比较器（对齐并修订 `selectBestHirePlan`）
**「本次修订（兜底策略）」**：空位雇佣严格按以下**三阶梯**依次筛选，仅当高阶梯无任何满足预算与配额的方案时，才回落到下一阶梯：

1. **Tier 1（高阶有效特长，最高优先）**：
   - 准入条件：`state === 1 && hireable && gradeGain > 0 && peakGrade >= minGrade`；
   - 排序比较器（严格字典序，前者胜出）：
     1. `gradeGain` 降序（现有）
     2. `newTypeCount` 降序（现有）
     3. `peakGrade` 降序（现有）
     4. `exactRoleMatch` 优先（现有）
     5. `roleSpecialistCompetition` 升序（现有）
     6. `sourceRank`：**好友（`source=2`）优先于系统（`source=1`）再其次陌生人（`source=3`）**（**本次修订**：对齐用户“优先雇佣可用好友”诉求，替代原 `1 before 2`）
     7. `roleCount` 升序（优先补齐人数最少岗位，现有）
     8. `wage` 升序（现有）
     9. `durationSec` 降序（同费用时长越长越优，**本次新增**）
     10. `stableCandidateKey` 字典序升序（`source=1 ? 'cfg:' + cfgId : 'uid:' + uid`，**本次新增**）
2. **Tier 2（低阶有效特长，仅当 `restaurant_auto_hire_require_specialty === false`）**：
   - 准入条件：`state === 1 && hireable && gradeGain > 0 && peakGrade < minGrade`；
   - 排序比较器：完全复用 Tier 1 比较器；雇佣后视为正式低阶员工（不打 `placeholder` 标记，满员时按 `restaurant_auto_dismiss` 规则处理）。
3. **Tier 3（无特长兜底占位，仅当 `restaurant_auto_hire_require_specialty === false && restaurant_hire_allow_no_buff !== false` 且 Tier 1/2 均无可选方案）**：
   - 准入条件：`state === 1 && hireable && (buffs.length === 0 || !hasMatchingBuff || gradeGain <= 0)`，且**必须存在空位**（严禁满员时为无特长兜底解雇任何在岗员工）；
   - 雇佣时长档位：优先匹配 `restaurant_hire_hours_grade0`（默认 `6` 小时），避免长周期沉没成本；
   - **无特长兜底比较器（严格字典序，本次修订新增）**：
     1. `sourceRank`：**无特长好友（`source=2`）优先于无特长系统/机器人（`source=1`），再其次陌生人（`source=3`）**（优先好友可保留好友互动收益且便于续雇；当无任何可雇佣好友时自动降级到无特长系统/机器人）；
     2. `backupGrade` 降序（若同样 `gradeGain <= 0`，优先保留替补阶位更高者，防止现有同特长员工到期后出现真空）；
     3. `roleCount` 升序（优先填补当前人数最少的允许岗位）；
     4. `wage` 升序（兜底占位成本越低越优）；
     5. `durationSec` **升序**（同费用下选更短时长，降低被提前替换时的沉没成本）；
     6. `stableCandidateKey` 字典序升序（`source=1 ? 'cfg:' + cfgId : 'uid:' + uid`）。
   - **落盘标记**：Tier 3 雇佣成功后，立即将该员工写入 `restaurant-staff-${gid}.json` 的 `placeholders` 映射表，进入 `placeholder_waiting` 持续监听态。

#### 5.2.2 满员替换与占位即时替换比较器（对齐并修订 `selectBestDismissReplacePlan`）
**「本次修订（兜底策略）」**：将满员替换清晰拆分为 **「占位员工直接替换」** 与 **「正式员工常规替换」** 两档权限，彻底消除开关冲突：

1. **允许替换模式与开关语义**：
   - **占位员工直接替换**（`isPlaceholderEmployee(emp, placeholders) === true`，含系统招入的无特长好友占位与无特长机器人占位）：
     - 由账号级开关 **`restaurant_auto_replace_placeholder`（默认 `true`）** 控制，**不受 `restaurant_auto_dismiss === false` 阻断**；
     - 触发条件：新候选人必须满足 `state === 1 && hireable && gradeGain > 0 && peakGrade >= minGrade`（对于无特长机器人占位，兼容现有逻辑：允许任何 `hasMatchingBuff && gradeGain > 0` 的有效特长候选人替换，但高阶 `peakGrade >= minGrade` 绝对优先）；
     - 无需等待占位员工到期，满足条件即第一时间直接替换。
   - **正式员工常规替换**（`isPlaceholderEmployee === false`）：
     - 严格受 **`restaurant_auto_dismiss === true`（默认 `false`）** 控制；
     - 沿用现有 3 级解雇优先级评估。
2. **解雇优先级 `dismissPriority` 统一定义（升序，越低越先被替换）**：
   - `dismissPriority = 0`（**本次修订新增，最高优先被替换**）：**无特长占位员工**（`isPlaceholderEmployee === true`），受 `restaurant_auto_replace_placeholder !== false` 控制；
   - `dismissPriority = 1`（现有）：其他无有效特长员工（仅 `restaurant_auto_dismiss === true` 时启用）；
   - `dismissPriority = 2`（现有）：其所有特长在剔除自己并雇入新人后仍被其他在岗员工或新人**完全覆盖/升级**（净无损替换，仅 `restaurant_auto_dismiss === true` 时启用）；
   - `dismissPriority = 3`（现有）：在岗最高特长 `0 < dismissMaxGrade < minGrade` 且 `dismissMaxGrade < scoreVsCurrent.peakGrade`（低阶换高阶，仅 `restaurant_auto_dismiss === true` 时启用）。
3. **安全约束（硬性拦截，违反即拒绝替换）**：
   - **严禁无特长兜底触发解雇**：替换进来的新候选人必须具备正向净增益（`hire.gradeGain > 0`）；
   - **不得降级核心员工**：被解雇员工若非占位员工且 `dismissMaxGrade >= minGrade` 且不属于 `dismissPriority === 2`（完全覆盖），严禁解雇；
   - **预算必须充足**：雇佣费用 `wage <= availableBudget` 且 `wage <= restaurant_coin_limit`，否则严禁先解雇导致空岗；
   - **单轮上限**：沿用 `MAX_AUTO_DISMISS_PER_ROUND = 2`，防止单次异常批量清岗；
   - **跨岗调岗约束（`preMove`）**：当需腾挪岗位配额时，被调岗员工必须 `can_change_job === true` 且调岗后不降低其自身有效特长覆盖。
4. **替换方案比较器（严格字典序）**：
   1. `dismissPriority === 0` 优先（优先清理占位员工，**本次修订新增**）
   2. `hire.gradeGain` 降序（现有）
   3. `hire.peakGrade` 降序（现有）
   4. `dismissPriority` 升序（0 → 1 → 2 → 3，现有扩展）
   5. `dismissIsRobot` 优先（同为占位或同优先级时，优先替换机器人、保留好友，现有）
   6. `dismissMaxGrade` 升序（先换特长阶位更低的，现有）
   7. `dismissExpireAtMs` 升序（先换快到期的，现有；`0` 长期雇佣视为 `Infinity` 排最后）
   8. `hire.sourceRank`（好友 `2` > 系统 `1` > 陌生人 `3`，**本次修订**）
   9. `hire.wage` 升序（现有）
   10. `hire.durationSec` 降序（**本次新增**）
   11. `dismissStableKey + ':' + hireStableKey` 字典序升序（**本次新增，稳定 tie-breaker**）

---

## 6. 自动雇佣后的状态切换

### 6.1 事务执行顺序（请求前复核 → 执行 → 状态刷新）

```
[1] 实时拉取 GetEmployOverview + GetStaffCandidates（获取 serverNowMs）
 ↓
[2] 清理已离岗/过期的 placeholders 记录，评估最优方案：
    - 有空位：运行 selectBestHirePlan（Tier 1 → Tier 2 → Tier 3 兜底占位）
    - 已满员：运行 selectBestDismissReplacePlan（优先 dismissPriority=0 占位直接替换，再评估常规替换）
 ↓
[3] 请求前最终复核（verifyOffer / verifyDismissStaff / verifyStaffJobChange）
    - 复核候选人 state === 1 且 hire_costs 中的 wage & hire_sec 未变
    - 复核被解雇员工（含占位员工）仍在 staffs、调岗员工可调岗、余额足够
    - 若复核失败且为占位替换：保持占位不动，落盘 replacement_candidate_unavailable
 ↓
[4] 严格执行顺序：
    - 占位/满员替换分支：DismissStaff(confirmDismissStaff) → [如需] ChangeStaffJob(confirmStaffJobChange) → HireStaff(confirmHire)
    - 空位雇佣/兜底分支：HireStaff(confirmHire)
 ↓
[5] 成功后状态、placeholders 标记与缓存同步（见 6.2）
```

### 6.2 成功后各状态、缓存、锁与唤醒时间更新
1. **本地持久化缓存**（`restaurant-staff-${gid}.json`）：
   - 写入新座位防抖锁 `seat:${role}:${nextCount} = serverNowMs + SEAT_DEBOUNCE_MS`（沿用现有）；
   - 写入价格与工资确认记录 `price:...` / `wage:...`（7 天 TTL，复用 `recordManualHire` 同款结构）；
   - **「本次修订（兜底策略）」`placeholders` 维护**：
     - 若本次为 **Tier 3 无特长兜底雇佣**：将新员工写入 `placeholders[stableKey]`；
     - 若本次为 **占位员工替换成功**：立即从 `placeholders` 删除被解雇占位员工的记录；
   - 更新当日自动雇佣计数与美食币支出（复用 `budget.ts`）。
2. **内存快照与监听列表**：
   - 立即触发一次 `GetEmployOverview` + `GetStaffCandidates` 刷新，拿到新员工的 `employmentId` 与 `end_at`；
   - 从 `staffCountdownWatches` 移除本次已被雇佣的候选人，将新在岗员工的 `end_at` 加入 `employee_expire` 监听；
   - 若当前仍存在任意在岗占位员工（`placeholderCount > 0`），确保高阶候选人（`state=2/3` 且 `peakGrade >= minGrade`）继续保持在 `staffCountdownWatches` 中；
   - 重新计算 `nextStaffWakeAtMs = min(所有待监听的 employee_expire 与 candidate_ready 的 endAtMs)`，并调用 `scheduleStaffWake(nextStaffWakeAtMs)`。
3. **`staffAutoStatus` 更新**：
   - 空位正式雇佣（Tier 1/2）：`status = 'hired'`，清空 `reasonCode` / `reasonText`，填充 `lastAction`（`action: 'hire'`）；
   - **「本次修订（兜底策略）」空位无特长兜底雇佣（Tier 3）**：`status = 'placeholder_waiting'`，`reasonCode = 'placeholder_hired_waiting_replacement'`，填充 `lastAction`（`action: 'hire_placeholder'`）与 `nextWatchTarget`；
   - 满员/占位替换成功：`status = placeholderCount > 0 ? 'placeholder_waiting' : 'replaced'`，填充 `lastAction`（`action: 'replace_placeholder' | 'replace'`，含 `replacedName`）；若仍有其他占位员工待替换，继续保留监听提示。

### 6.3 部分成功 / 失败 / 结果未知（`outcomeUnknown`）处理

| 异常场景 | 处理策略 | `staffAutoStatus` 与提示 |
|---|---|---|
| **空位雇佣直接失败**（非 `outcomeUnknown`） | 不写入座位锁与 `placeholders`；若是候选人已被抢雇/状态变更，立即重拉 `candidates` 尝试次优方案（单轮最多回退 1 次，含回落到 Tier 3 兜底）；若是 RPC 错误则记录 `failureCount++` 进入指数退避。 | `status: 'blocked'` 或降级占位成功后转为 `placeholder_waiting` |
| **「本次修订（兜底策略）」占位替换前复核失败**（新候选人变为 `state !== 1` 或窗口已过） | **不执行解雇，保持占位员工在岗不动**；不递增 `failureCount`，继续监听下一高阶候选人。 | `status: 'placeholder_waiting'`，`reasonCode: 'replacement_candidate_unavailable'` |
| **满员/占位替换：解雇成功但后续雇佣失败** | **严禁重复解雇**；清除原被解雇员工的 `placeholders` 标记，立即尝试从当前剩余 `candidates` 中按空位阶梯（Tier 1 → Tier 2 → Tier 3 兜底）补招一名员工避免空岗；若无任何可雇佣人选，则保持空位并立即发出高优先级提示，同时对失败目标加 3 分钟冷却。 | 若补招成功按补招结果更新；若仍空岗则 `status: 'blocked'`，`reasonCode: 'replace_hire_failed_after_dismiss'` |
| **`outcomeUnknown: true`**（网络超时/服务端未确认回包，现有 `confirmHire` 已抛出） | 停止本轮所有后续雇佣/替换动作；对目标 `targetKey` 加 `180_000ms`（3 分钟）冷却；不扣减本地预算计数，等待下一次刷新以服务端 `EmployerState.staffs` 为准对账。 | `status: 'unknown_outcome'`，`reasonCode: 'outcome_unknown'`，提示「雇佣请求结果未知，将在下次刷新自动核对，请勿重复手动操作」 |

### 6.4 前端页面同步机制
- **现有局限**：`Restaurant.vue` 仅 `overview` 视图通过 `createRestaurantOverviewLogSync({ debounceMs: 1200 })` 监听运行日志触发静默刷新，`work` 和 `friends` 视图未接入，导致后端自动雇佣后前端最多延迟 45 秒才看到新员工。
- **本次新增/修改**：
  1. 将日志同步监听器扩展至 `section === 'work'` 与 `section === 'friends'`：当后端运行日志包含餐厅员工自动雇佣/占位/替换事件标记（如 `[餐厅员工]`）时，防抖 `1200ms` 自动触发当前视图的静默 `load(accountId, currentView, { silent: true })`；
  2. 叠加第 3.4 节的「倒计时归零 +5s 主动刷新」与「页面切回可见刷新」，确保用户在页面停留时 ≤ 6 秒内看到状态切换结果。

---

## 7. 通知与提示逻辑

### 7.1 成功通知内容
- **复用/新增通知类型**：在 `core/src/config/notification-types.ts` 的 `NOTIFICATION_TYPE_GROUPS.restaurant`（目前为空数组 `[]`）中新增 2 项全局通知开关（默认 `false`，与现有通知风格一致）：
  - `restaurant_staff_hired`：自动雇佣 / 兜底占位 / 自动替换员工成功通知；
  - `restaurant_staff_blocked`：自动雇佣因无合格人选/异常受阻通知（低频去重）。
- **成功通知模板（固定字段，无省略）**：
  - **空位正式雇佣成功（Tier 1/2）**：
    - 标题：`餐厅自动雇佣成功`
    - 正文：`已为【{岗位}】雇佣 {员工名}（{特长摘要，如 3阶上菜速度+15%}），雇佣时长 {时长} 小时，花费 {费用} 美食币。`
  - **「本次修订（兜底策略）」无特长兜底占位成功（Tier 3）**：
    - 标题：`餐厅兜底占位雇佣`
    - 正文：`当前暂无满足高级特长（≥{minGrade}阶）的可雇佣人选，已先为【{岗位}】雇佣无特长员工 {员工名}（{好友/系统}）占位，雇佣时长 {时长} 小时，花费 {费用} 美食币；后续出现可替换的高阶人选时将自动替换。`
  - **「本次修订（兜底策略）」自动替换占位员工成功**：
    - 标题：`餐厅自动替换占位员工成功`
    - 正文：`已用【{岗位}】{新员工名}（{新特长摘要}，{时长} 小时，{费用} 美食币）直接替换占位员工 {被替换员工名}。`
  - **满员常规替换成功**：
    - 标题：`餐厅自动替换员工成功`
    - 正文：`已将【{原岗位}】{被替换员工名}（{原特长摘要}）替换为【{岗位}】{新员工名}（{新特长摘要}），雇佣时长 {时长} 小时，花费 {费用} 美食币。`

### 7.2 无符合条件人选及占位等待时「保持提示并说明原因」的分类与文案
后端将最近一次评估的 `staffAutoStatus` 随 `readSnapshot` 返回，前端在「餐厅 → 工作」页顶部**持久展示**状态条，直到条件恢复或成功替换后自动消除。

| `reasonCode` | 触发场景 | 前端持久提示文案（直接可展示） | 是否推送外部通知 |
|---|---|---|---|
| `placeholder_hired_waiting_replacement` *(本次修订)* | 无合格高阶人选，已雇佣无特长员工占位，正在持续监听高阶候选人 | 当前暂无合格高阶人选，已由无特长员工【{placeholderName}】占位；正在持续监听高阶候选人{，预计【{watchName}】将于 {倒计时} 后可复核}，出现可替换人选将直接替换。 | 首次兜底成功按 `restaurant_staff_hired` 推送（30 分钟同类去重）；后续持续监听状态不重复推送 |
| `replacement_candidate_unavailable` *(本次修订)* | 占位期间检测到高阶候选人，但复核时已变为不可雇佣或窗口已过 | 目标高阶候选人【{name}】复核时已不可雇佣，已保持占位员工【{placeholderName}】在岗并继续监听下一位。 | 否（仅页内持久提示） |
| `placeholder_replace_disabled` *(本次修订)* | 存在占位员工与可替换高阶候选人，但关闭了 `restaurant_auto_replace_placeholder` | 当前存在可替换的高阶候选人【{name}】，但未开启「自动替换占位员工」，已保持占位。 | 否（页内提示 + 快捷跳转策略设置） |
| `placeholder_replace_budget_insufficient` *(本次修订)* | 存在占位员工与可替换高阶候选人，但美食币预算不足 | 发现可替换的高阶候选人【{name}】（需 {wage} 美食币），但当前预算不足，已保持占位暂缓替换。 | 可选（受 `restaurant_staff_blocked` 控制，6 小时去重） |
| `no_candidates` | 人才市场返回空列表 | 当前人才市场暂无候选人，已保持监听，将在下次刷新自动重试。 | 否（仅页内持久提示） |
| `all_candidates_busy_or_resting` | 所有候选人均处于打工中(`state=2`)或休息中(`state=3`) | 当前所有候选人均在打工或休息中，预计最近一位【{name}】将于 {倒计时} 后结束，届时将自动复核并雇佣。 | 否（仅页内持久提示） |
| `no_qualified_specialty` | 有 `state=1` 候选人，但特长不满足门槛且用户禁用了无特长兜底（`restaurant_hire_allow_no_buff=false` 或 `restaurant_auto_hire_require_specialty=true`） | 当前可雇佣候选人均未达到高级特长要求（≥{minGrade}阶且产生净增益），且已关闭无特长兜底，已暂缓雇佣，等待高阶候选人刷新或结束休息。 | 可选（受 `restaurant_staff_blocked` 控制，6 小时去重） |
| `budget_insufficient` | 美食币不足以保留底线、超出单次上限或超出每日限额 | 美食币预算不足（当前 {coin}，保留底线 {reserve}，单次上限 {limit}，今日剩余额度 {dailyLeft}），已暂缓自动雇佣。 | 可选（6 小时去重） |
| `slots_full_dismiss_disabled` | 岗位已满、无占位员工可换且未开启自动解雇替换 | 餐厅员工岗位已满（{active}/{max}），且未开启「满员自动替换」，已暂缓自动雇佣。 | 否（页内提示 + 快捷跳转策略设置） |
| `all_blacklisted` | 可雇佣候选人全部在好友黑名单中 | 当前可雇佣好友均在黑名单中，已跳过自动雇佣。 | 否 |
| `daily_hire_limit_reached` | 达到 `restaurant_hire_limit` 当日上限 | 已达到今日自动雇佣次数上限（{used}/{limit}），明日 0 点自动恢复。 | 否 |
| `market_unavailable` | 拉取人才市场 RPC 失败 | 获取人才市场数据失败，已进入自动重试退避，请稍后刷新查看。 | 否 |
| `candidate_refresh_delayed` | 倒计时结束复核 3 次后服务端仍未变为 `state=1` | 候选人【{name}】倒计时已结束，但服务端状态尚未刷新，将在常规巡检中继续复核。 | 否 |
| `replace_hire_failed_after_dismiss` | 满员/占位替换时解雇成功但雇佣失败且补招失败 | 已解雇 {dismissedName}，但雇佣 {targetName} 失败（{err}），当前空出岗位，已等待下次刷新补招。 | **是**（只要开启 `restaurant_staff_blocked`，立即推送，10 分钟去重） |
| `outcome_unknown` | `confirmHire` 返回结果未知 | 自动雇佣 {targetName} 请求超时、结果未知，已暂停该目标 3 分钟并在下次刷新自动核对。 | **是**（立即推送，10 分钟去重） |

### 7.3 去重、更新频率与监听提示清除规则
1. **日志与外部通知去重**：
   - 沿用并升级 `restaurant-automation.ts` 中的 `lastHireSkipMsg` 为结构化去重键 `lastBlockedSignature = `${reasonCode}:${targetKey}:${minGrade}``；
   - 相同签名在内存周期内不重复写 INFO 日志；
   - **「本次修订（兜底策略）」通知冷却**：
     - 兜底占位通知按 `placeholder_hired:${role}:${targetKey}` 去重，且同一账号 `30 分钟` 内同类兜底占位通知最多推送 1 次；
     - 正式/占位替换成功通知每次真实替换均推送 1 次（天然受替换动作频次约束）；
     - 阻塞类外部通知按上表冷却窗口（6 小时 / 10 分钟）去重，严禁刷屏。
2. **监听中倒计时提示**：
   - **不发送**外部推送通知（避免倒计时监听本身造成噪音）；
   - 仅在前端工作页顶部状态条与对应候选人/员工卡片上展示「已加入自动雇佣监听 · 预计 {倒计时} 后复核」。
3. **提示清除时机**：
   - 发生以下任一事件时，自动清除 `blocked` / `watching` / `placeholder_waiting` 提示：
     1. 自动雇佣或替换成功，且店内已无待替换的占位员工（切换为 `hired`/`replaced` 简短成功条，前端展示 5 分钟或至下次操作后折叠为 `idle`）；
     2. 用户手动完成雇佣/替换并刷新快照后，不再存在空位与占位员工；
     3. 用户关闭 `restaurant_auto_hire` 或 `restaurant_auto_enabled`（立即置为 `idle`）；
     4. 账号切换或下线时，前端按 `accountId` 隔离展示，不串号。

---

## 8. 配置项

沿用现有 `core/src/config/account-config-rules.ts` 与 `core/src/config/restaurant-automation.ts` 的 `restaurant_*` 命名规范，复用现有配置，新增 3 个账号级开关与 2 个全局通知开关：

| 配置键 | 类型 | 默认值 | 级别 / 存储位置 | 现有/新增 | 用途说明 |
|---|---|---|---|---|---|
| `restaurant_auto_enabled` | `boolean` | `false` | 账号级 (`automation`) | 现有复用 | 餐厅自动化总开关 |
| `restaurant_auto_hire` | `boolean` | `false` | 账号级 (`automation`) | 现有复用 | 自动雇佣开关 |
| `restaurant_hire_roles` | `number[]` | `[1, 2, 3]` | 账号级 (`automation`) | 现有复用 | 允许自动雇佣的岗位（1厨师/2服务员/3安保） |
| `restaurant_hire_hours` | `6 \| 12 \| 24` | `6` | 账号级 (`automation`) | 现有复用 | 默认雇佣时长 |
| `restaurant_hire_duration_by_grade` | `boolean` | `true` | 账号级 (`automation`) | 现有复用 | 是否按特长阶位动态选时长（0/1/2/3阶对应 `6/6/12/24` 小时；无特长兜底使用 `grade0` 默认 6 小时） |
| `restaurant_hire_limit` | `number` | `0` | 账号级 (`automation`) | 现有复用 | 每日自动雇佣次数上限（0=不限） |
| `restaurant_coin_limit` | `number` | `5000` | 账号级 (`automation`) | 现有复用 | 单次雇佣美食币上限 |
| `restaurant_coin_daily` | `number` | `20000` | 账号级 (`automation`) | 现有复用 | 每日美食币总预算 |
| `restaurant_coin_reserve` | `number` | `10000` | 账号级 (`automation`) | 现有复用 | 美食币最低保留余额 |
| `restaurant_hire_allow_no_buff` | `boolean` | `true` | 账号级 (`automation`) | 现有复用 *(本次修订明确兜底语义)* | 空位无高阶/有效特长候选人时，允许先雇佣无特长员工占位（优先好友，其次系统/机器人）；关闭后不再兜底占位 |
| `restaurant_auto_replace_placeholder` | `boolean` | `true` | 账号级 (`automation`) | **本次修订（兜底策略）新增** | 出现可雇佣高阶特长候选人时，自动解雇系统招入的无特长占位员工并直接替换；**独立于 `restaurant_auto_dismiss`**（仅需开启 `restaurant_auto_enabled` + `restaurant_auto_hire` 即可生效） |
| `restaurant_auto_dismiss` | `boolean` | `false` | 账号级 (`automation`) | 现有复用 | 满员时是否允许自动解雇**非占位的低阶/冗余正式员工**替换为高阶候选人 |
| `restaurant_dismiss_min_grade` | `2 \| 3` | `2` | 账号级 (`automation`) | 现有复用 | **高级特长门槛 `minGrade`**（同时用于 Tier 1 高阶判定、占位替换门槛、常规满员替换门槛与高阶监听门槛） |
| `restaurant_friend_blacklist` | `string[]` | `[]` | 账号级 (`automation`) | 现有复用 | 禁止雇佣的好友 `gid` 列表 |
| `restaurant_quiet_enabled` / `start` / `end` | `boolean` / `string` | `false` / `'23:00'` / `'07:00'` | 账号级 (`automation`) | 现有复用 | 夜间静默窗口 |
| `restaurant_auto_hire_require_specialty` | `boolean` | `false` | 账号级 (`automation`) | **本次新增** | 为 `true` 时，空位也**严格仅雇佣**满足 `peakGrade >= minGrade` 的高阶候选人，**覆盖禁用**无特长兜底；为 `false` 时按三阶梯允许兜底 |
| `restaurant_staff_wake_enabled` | `boolean` | `true` | 账号级 (`automation`) | **本次新增** | 是否启用员工到期/候选人休息结束的精确到点唤醒（关闭时仅随常规周期巡检） |
| `restaurant_staff_hired` | `boolean` | `false` | 全局级 (`notification-types.ts` → `restaurant` 组) | **本次新增** | 自动雇佣 / 兜底占位 / 自动替换成功通知开关 |
| `restaurant_staff_blocked` | `boolean` | `false` | 全局级 (`notification-types.ts` → `restaurant` 组) | **本次新增** | 自动雇佣受阻/异常通知开关（带去重冷却） |

> **设置页位置与联动规则**（`web/src/components/settings/RestaurantStrategyPanel.vue`）：
> - 在「自动雇佣策略」分组下依次展示：`restaurant_hire_allow_no_buff`（文案升级为「无高阶人选时先雇无特长员工占位」）、`restaurant_auto_replace_placeholder`（「出现高阶人选时直接替换占位员工」）、`restaurant_auto_hire_require_specialty`（「仅雇佣高级特长（禁用无特长占位）」）、`restaurant_staff_wake_enabled`（「到点精确唤醒复核」）；
> - 当用户开启 `restaurant_auto_hire_require_specialty` 时，前端联动置灰 `restaurant_hire_allow_no_buff` 并提示「已开启仅雇高阶特长，无特长占位已停用」。

---

## 9. 边界与测试清单

### 9.1 核心边界场景矩阵

| 编号 | 边界场景 | 预期行为 |
|---|---|---|
| B1 | **倒计时刚好 0 / 刚过 0**（`remainMs = 100, 0, -5000`） | `100ms` 显示 `00:01`；`0` 与 `-5000ms` 显示兜底文案（如「休息已结束·即将可雇佣」），不显示 `00:00` 或负数。 |
| B2 | **倒计时 ≥ 1 天 / 跨小时边界**（`86400s`, `3600s`, `3599s`, `600s`） | 依次输出 `1天0小时`、`1小时00分`、`59:59`、`10:00`（`<= 600s` 进入紧急态）。 |
| B3 | **服务端结算延迟**（到点后拉取仍为 `state=3` 且 `end_at <= serverNowMs`） | 触发 `+10s / +25s / +60s` 最多 3 次短重试；若中途转为新 `end_at` 则重算唤醒；3 次仍未刷新则落盘 `candidate_refresh_delayed`。 |
| B4 | **打工结束转休息（待协议确认 #2）** | `state=2` 到点后复核返回 `state=3` 与新 `end_at`，不发起雇佣，直接更新监听目标与 `nextStaffWakeAtMs`。 |
| B5 | **宿主机/浏览器时钟偏差**（本地时钟比服务器快/慢 5 分钟） | 后端 `mapEmployee.expired` 与 `scheduleStaffWake` 基于 `getServerTimeSec()` 精确运行；前端基于 `serverOffsetMs` 展示与服务器一致的剩余时间。 |
| B6 | **无候选人 / 全部休息中** | 返回 `no_candidates` 或 `all_candidates_busy_or_resting`，不增加 `failureCount`，前端持久提示并显示最近一位恢复倒计时。 |
| B7 | **「本次修订」空位无高阶人选 → 无特长兜底占位** | Tier 1/2 无可用方案且 `restaurant_hire_allow_no_buff !== false && !restaurant_auto_hire_require_specialty` 时，自动雇佣无特长候选人占位，写入 `placeholders` 标记，状态切为 `placeholder_waiting`。 |
| B8 | **「本次修订」无特长兜底顺序（好友 vs 系统/机器人）** | 同时存在无特长好友与无特长系统候选时优先雇佣无特长好友；当没有可雇佣好友时自动降级雇佣无特长系统/机器人；同源按费用升序、时长升序、稳定 key 排序。 |
| B9 | **「本次修订」满员时绝不为了无特长兜底解雇任何员工** | 岗位已满且仅有无特长候选人时，不触发任何解雇动作。 |
| B10 | **「本次修订」占位后出现高阶候选人 → 直接替换（不受 `restaurant_auto_dismiss=false` 阻断）** | 占位员工未到期，高阶候选人进入 `state=1` 且预算充足、`restaurant_auto_replace_placeholder=true` 时，立即解雇占位员工并雇佣高阶候选人，清除 `placeholders` 标记。 |
| B11 | **「本次修订」占位替换前复核失败 / 预算不足 → 保持占位** | 目标高阶候选人复核时变为 `state !== 1` 或预算不足时，**绝不先解雇占位员工**，保持占位并落盘 `replacement_candidate_unavailable` 或 `placeholder_replace_budget_insufficient`。 |
| B12 | **「本次修订」占位员工自然到期仍未等到高阶人选** | 占位员工到期腾出空位，按 `employee_expire` 唤醒后重新走 Tier 1 → Tier 2 → Tier 3 选人；若仍无高阶人选则继续兜底占位。 |
| B13 | **「本次修订」开关关闭行为** | `restaurant_hire_allow_no_buff=false` 或 `restaurant_auto_hire_require_specialty=true` 时空位不兜底（落盘 `no_qualified_specialty`）；`restaurant_auto_replace_placeholder=false` 时不自动替换占位员工（落盘 `placeholder_replace_disabled`）。 |
| B14 | **满员常规替换保护核心员工 & 解雇成功但雇佣失败** | 绝不解雇未被覆盖的高阶核心员工；解雇成功但雇佣失败时不重复解雇，尝试次优/兜底补招，失败则落盘 `replace_hire_failed_after_dismiss` 并推送通知。 |
| B15 | **账号离线 / 切换账号 / 重复触发幂等 / 协议字段缺失** | 离线清空内存定时器；切号重置 `serverOffsetMs` 与 `staffAutoStatus`；60s 座位锁 + `inFlightTargetKey` 防重复；`end_at=0`/`hire_costs=[]` 安全降级不崩溃。 |

### 9.2 建议单元测试文件与用例映射（对齐现有测试框架）

仓库现有测试均采用 Node.js 原生 `node:test` + `assert/strict`：
- **后端单测**：`core/tests/restaurant-staff-rest-auto-hire.test.js`（参考现有 `core/tests/restaurant-staff-strategy.test.js`）
  1. `test('mapEmployee uses server time rather than local Date.now for expired flag')`
  2. `test('scheduleStaffWake computes relative delay from serverNowMs under clock skew')`
  3. `test('collectStaffCountdownWatches merges employee_expire and high-grade candidate_ready including placeholder employees')`
  4. `test('selectBestHirePlan prefers high-grade friend then falls back to no-buff friend over robot when slot is open')` *(本次修订)*
  5. `test('selectBestHirePlan applies deterministic tie-breaker on wage, durationSec, and stableCandidateKey')`
  6. `test('selectBestHirePlan skips no-buff fallback when restaurant_hire_allow_no_buff is false or require_specialty is true')` *(本次修订)*
  7. `test('selectBestDismissReplacePlan never dismisses any employee for a no-buff candidate')` *(本次修订)*
  8. `test('selectBestDismissReplacePlan replaces placeholder employee immediately even when restaurant_auto_dismiss is false')` *(本次修订)*
  9. `test('selectBestDismissReplacePlan respects restaurant_auto_replace_placeholder=false and protects core staff')` *(本次修订)*
  10. `test('autoHire keeps placeholder intact when replacement candidate fails state===1 re-verify or budget is insufficient')` *(本次修订)*
  11. `test('autoHire handles state=2->3 transition and schedules short retries (10s/25s/60s) on server refresh delay')`
  12. `test('autoHire handles placeholder expiry without replacement and re-evaluates tiered hiring')` *(本次修订)*
  13. `test('autoHire handles dismiss-succeeded-but-hire-failed and outcomeUnknown without duplicate dismiss')`
  14. `test('autoHire does not increment backoff failureCount on business skip or placeholder_waiting')`
- **前端单测**：`web/tests/restaurant-work-candidate-countdown.test.mjs`（直接扩充现有文件）
  1. `test('formatStaffCountdown formats >=1d, >=1h, <1h, and boundary values with ceil rounding')`
  2. `test('candidateCountdown returns expired fallback text when remainSec <= 0 instead of empty string')`
  3. `test('staffRemainingText handles serverOffsetMs calibration, urgent <=600s state, placeholder badge text, and missing endAt')` *(本次修订)*
  4. `test('friendStaffStatusPill formats working/resting countdown and expired fallback consistently')`

---

## 10. 与现有代码的差异清单

按文件列出实现本设计（含兜底策略）所需的精确改动点，便于后续开发直接对照落地：

| 文件路径 | 类型 | 具体修改/新增的函数或位置 |
|---|---|---|
| `core/src/services/restaurant/model.ts` | 修改 | 1. 统一 `STAFF_STATE_NAMES` 文案为 `打工中`/`休息中`；<br>2. 修改 `mapEmployee` 的 `expired` 计算，改为使用 `getServerTimeSec() * 1000` 替代 `Date.now()`。 |
| `core/src/services/restaurant/auto-staff.ts` | 修改 + 新增 | 1. **占位存储与判定（本次修订）**：在 `restaurant-staff-${gid}.json` 读写逻辑中新增 `placeholders` 映射与 `isPlaceholderEmployee(emp, placeholders)`、`prunePlaceholders(gid, activeEmployees)`；<br>2. **监听扩展**：改造 `collectHighBuffCountdowns`（新增 `collectStaffCountdownWatches`），合并 `employee_expire` 与高阶 `candidate_ready`，并在存在任意占位员工（不限于 `isRobotEmployee`）且 `restaurant_auto_replace_placeholder !== false` 时保持高阶监听；<br>3. **`selectBestHirePlan`（本次修订）**：实现 Tier 1（高阶特长）→ Tier 2（低阶有效特长）→ Tier 3（无特长兜底占位：好友优先于机器人、费用/时长升序、稳定 key）三阶梯选人，返回 `tier` / `isPlaceholderPlan` 标记；支持 `restaurant_auto_hire_require_specialty`；<br>4. **`selectBestDismissReplacePlan`（本次修订）**：新增 `dismissPriority = 0`（占位员工直接替换，受 `restaurant_auto_replace_placeholder` 控制、不受 `restaurant_auto_dismiss=false` 阻断），严格拦截无特长候选触发解雇，补齐稳定 tie-breaker；<br>5. **`autoHire`**：新增 `getStaffAutoStatus(gid)` / `setStaffAutoStatus(gid, status)`；补齐 15 类 `reasonCode`、到点复核短重试（10s/25s/60s）、`inFlightTargetKey` 幂等锁、占位替换复核失败保持占位、兜底写入/替换清除 `placeholders`、解雇后雇佣失败补招兜底。 |
| `core/src/services/restaurant-automation.ts` | 修改 | 1. 修改 `scheduleStaffWake(endAtMs)`：使用 `getServerTimeSec() * 1000` 计算相对延迟再转换为本地定时器时间；<br>2. 区分业务跳过/`placeholder_waiting` 与 RPC 失败，非 RPC 异常不递增 `failureCount`；<br>3. 接入 `restaurant_staff_hired`（含兜底占位与替换占位模板 + 30 分钟去重）与 `restaurant_staff_blocked` 通知派发；<br>4. 账号离线/停止任务时清理唤醒定时器与内存状态。 |
| `core/src/services/restaurant/state.ts` | 修改 | 在 `readSnapshot`（至少 `'work'`、`'friends'`、`'overview'` 视图）中：为每条 `employee` 附加 `isPlaceholder` / `placeholderReason`，并在返回体新增 `serverNowMs`、`staffCountdownWatches` 与 `staffAutoStatus`。 |
| `core/src/config/account-config-rules.ts` & `core/src/config/restaurant-automation.ts` | 修改 | 新增账号级配置 `restaurant_auto_replace_placeholder`（默认 `true`）、`restaurant_auto_hire_require_specialty`（默认 `false`）与 `restaurant_staff_wake_enabled`（默认 `true`）及其校验规则。 |
| `core/src/config/notification-types.ts` | 修改 | 在 `DEFAULT_NOTIFICATION_TYPES` 与 `NOTIFICATION_TYPE_GROUPS.restaurant` 中新增 `restaurant_staff_hired`、`restaurant_staff_blocked`（均默认 `false`）。 |
| `web/src/utils/restaurant-candidate-display.ts` | 修改 + 新增 | 1. 新增统一格式化函数 `formatStaffCountdown(remainMs)`（支持 `>=1天`、`>=1小时`、`<1小时`、`<=0`）；<br>2. 修改 `candidateCountdown`：支持 `effectiveNowMs`、补齐 `<=0` 兜底文案与 `<=600s` 紧急态；<br>3. 新增 `formatEmployeeRemaining(employee, effectiveNowMs)`（支持正式员工与 `isPlaceholder` 占位员工文案）。 |
| `web/src/stores/restaurant.ts` | 修改 | 维护按账号隔离的 `serverOffsetMs`（每次 `mergeRestaurantSnapshot` 用 `snapshot.serverNowMs - Date.now()` 校准），透传 `staffCountdownWatches` 与 `staffAutoStatus`。 |
| `web/src/views/Restaurant.vue` | 修改 | 1. `staffRemainingText`、`candidateCountdown`、`friendStaffRemainingText` 统一传入 `nowMs + serverOffsetMs`；<br>2. 在店铺员工卡片对 `employee.isPlaceholder` 展示「占位·等待替换」徽标与剩余占位时间；<br>3. 在 `section === 'work'` 顶部新增「自动雇佣状态条」（展示 `placeholder_waiting` / `blocked` / `watching` 持久提示与下一监听倒计时）；<br>4. 新增倒计时归零 `+5s` 防抖静默刷新；<br>5. 将 `createRestaurantOverviewLogSync` 扩展覆盖 `work` 与 `friends` 视图。 |
| `web/src/components/settings/RestaurantStrategyPanel.vue` | 修改 | 更新 `restaurant_hire_allow_no_buff` 文案，新增 `restaurant_auto_replace_placeholder`、`restaurant_auto_hire_require_specialty`（带置灰联动提示）与 `restaurant_staff_wake_enabled` 开关控件。 |
| `core/tests/restaurant-staff-rest-auto-hire.test.js` & `web/tests/restaurant-work-candidate-countdown.test.mjs` | 新增 / 修改 | 按第 9.2 节清单补齐后端阶梯选人/占位替换/时钟偏差单测与前端倒计时格式/占位文案单测。 |

---

## 附录：待协议确认事项汇总

| 编号 | 待确认事项 | 保守降级规则 |
|---|---|---|
| 待协议确认 #1 | `Staff` 协议无到期后休息时长字段，员工下岗后是否必定进入休息态以及休息时长未知 | 到期后一律重新拉取 `GetEmployOverview` + `GetStaffCandidates`，以服务端实时返回的 `candidates[].state` 与 `end_at` 为准 |
| 待协议确认 #2 | `StaffCandidate.state=2`（打工中）到达 `end_at` 后，是否先转为 `state=3`（休息中）再转为 `state=1`（可雇佣） | 倒计时结束必须先复核 `state === 1` 才允许雇佣；若复核为 `state=3` 则自动续订新 `end_at` 监听 |
| 待协议确认 #3 | `StaffCandidate.state=1` 且 `end_at > 0` 时，`end_at` 表示候选池刷新窗口还是每日重置时间 | 前端按「候选即将结束」提示，归零后触发静默刷新，不据此做不可逆操作 |
| 待协议确认 #4 | `StaffCandidate.hire_costs` 在 `state=2/3` 时可能为空，且无显式货币 ID 字段 | 仅在 `state=1` 且 `hire_costs` 非空时评估价格；默认按美食币（`FOOD_COIN = 1034`）结算并依赖 `verifyOffer` 复核 |
| 待协议确认 #5 | `Staff.end_at` 与 `StaffCandidate.end_at` 的时间戳精度（秒 vs 毫秒） | 沿用 `tsMs()`：`< 1e11` 按秒乘以 `1000`，否则按毫秒 |
| 待协议确认 #6 | 已到期 `Staff` 是否在 `EmployerState.staffs` 中滞留直到结算/刷新，或由服务端即时移除 | 后端 `autoHire` 在拉取实时快照后仍以 `EmployerState.staffs` + `quotas` 为准；前端在 `remainSec <= 0` 时展示「已到期·等待结算刷新」并触发防抖刷新 |
| 待协议确认 #7 *(本次修订新增)* | 刚雇佣的无特长占位员工在立即调用 `DismissStaff` 解雇时，服务端是否存在最短在岗时长限制、解雇冷却或额外违约金 | 替换前依赖 `verifyDismissStaff` 实时校验；若服务端因冷却/最短在岗限制拒绝解雇，保持占位员工在岗不动，不递增严重错误退避，记录冷却并在下一轮重试；占位雇佣优先选择最短时长（6 小时）降低沉没成本 |
