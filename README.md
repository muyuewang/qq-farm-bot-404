# QQ 农场多账号挂机 + Web 面板

基于 Node.js 与 Vue 3 的 QQ 农场自动化工具，覆盖**农场、牧场、餐厅**三场景自动化与动态实景，提供多账号独立运行、大小号绑定联动、好友与密友互动、宠物旅行、图鉴与藏品、活动中心、商城、数据分析、多渠道推送提醒及现代 Web 控制面板。

当前项目版本为 `20261116`，QQ 与微信默认游戏协议版本均为 `1.19.0.2_20261228`，两端独立维护版本配置与 TSDK/WASM。

感谢近期提交 PR 的伙伴：[@jooeora](https://github.com/jooeora)、[@ZEEYOOJUU](https://github.com/ZEEYOOJUU)、[@shaopyu](https://github.com/shaopyu)、[@SkyeBeFreeman](https://github.com/SkyeBeFreeman)、[@xiaoyuup1](https://github.com/xiaoyuup1)。

> [!IMPORTANT]
> 首次启动会创建默认管理员 `admin` / `admin`，Web 面板默认端口为 `3007`。对外部署后请立即修改管理员密码，并避免将未加防护的管理端口直接暴露到公网。

## 项目截图

以下截图使用本地模拟数据渲染（不包含任何真实账号信息）：

| 农场总览（亮色模式） | 农场管理 |
| :---: | :---: |
| ![农场总览](docs/images/showcase/01-farm-overview.png) | ![农场管理](docs/images/showcase/02-farm-personal.png) |
| **牧场场景** | **餐厅场景** |
| ![牧场场景](docs/images/showcase/03-ranch-scene.png) | ![餐厅场景](docs/images/showcase/04-restaurant-scene.png) |
| **账号配置（大小号绑定）** | **多账号管理（暗黑模式）** |
| ![账号配置](docs/images/showcase/05-settings-account.png) | ![多账号管理](docs/images/showcase/06-settings-accounts-dark.png) |

## 功能概览

### 账号与登录

- **多账号独立运行**：游戏账号可无限添加并隔离运行，每个账号独立维护种植、好友、牧场、餐厅与执行间隔策略
- **多种登录方式**：支持抓包 Code 登录、微信扫码登录（应用宝 / 应用宝2，支持长凭据自动续期与被顶下线自动连回）及 QQ 扫码登录
- **配置归档与自动恢复**：删除或清理账号时支持配置归档，同游戏身份重新登录后可自动恢复历史配置
- **单管理员架构**：Web 面板仅保留单一超级管理员（`admin.json`），不提供注册、普通用户或多租户隔离

### 农场自动化

- **全流程巡田**：自动收获、种植、浇水、除草、除虫、铲除、土地升级、自动施肥、多季作物补肥、指定土地类型施肥与化肥自动购买
- **大小号绑定联动**：支持将多个小号绑定至指定大号；小号作物成熟时若大号在线则即刻通知优先偷取并放行收获，大号未启动或离线时按等待时长等待上线或超时自动放行（手动收获不受拦截）
- **进阶种植与施肥**：支持 2×2 作物优先、背包智能比较（`bag_smart`）、任务作物优先（`task_priority`）、临熟催熟施肥模式（`normal_ripen` / `organic_ripen`）、作物黑名单与一键务农操作
- **每日与图鉴领奖**：自动处理任务、免费礼包、分享/会员/月卡礼包以及普通与超变图鉴奖励

### 牧场自动化

- **栏舍与饲养**：支持栏舍管理、幼崽放养/收获、牧草机与牧草罐头自动补给、设施升级
- **闪耀培育与图鉴**：支持闪耀幼崽自动培育、全极曜图鉴追踪及普通/巨大图鉴自动领奖
- **好友牧场与实景**：支持好友牧场巡查（偷取产物、帮忙生产、清理、互动）及牧场动态实景画面展示

### 餐厅自动化

- **经营与订单**：支持菜谱研发与厨房选菜、外卖订单三态展示、最近离线结算摘要与库存低位自动补货
- **装修与设施**：支持官方多方向家具装修可视化编辑与保存预览，以及桌椅/灶台设施自动升级
- **员工与偷师**：支持在岗员工倒计时、特长品阶智能雇佣与占位替换、好友偷师/极速偷师及餐厅动态实景画面展示

### 好友与密友、宠物与旅行、图鉴与藏品、商店与活动

- **好友与密友**：好友单次访问合并完成帮忙/偷菜/捣乱、好友上场宠物按天缓存、好友/偷菜黑名单、安静时段与密友自动互动
- **宠物与旅行**：宠物看护自动喂食与狗粮购买；宠物旅行（川蜀纪行）自动出发、行囊配置、同游白名单邀请/接受、明信片与图鉴/藏品奖励领取
- **图鉴与藏品**：独立展示作物普通/超变图鉴、牧场普通/巨大图鉴、变异宝典与文创藏品，依据官方游戏配置精确区分分类与属性加成
- **商店与商城**：支持背包查看与批量出售、游戏商城限购与道具购买、神秘商人按类型/品阶/货币自动购买、稀有商店自动刷新与定向购买
- **活动中心与口令兑换**：按活动有效期统一管理并展示活动状态（进行中/已结束），支持千星游记、观星礼录、星砂商店、节令活动、鹊桥寄情、雨落成诗等玩法及口令码批量兑换

### Web 控制面板与设置体验

- **现代自研界面**：基于设计令牌系统构建，支持 8 套主题配色 × 亮色 / 暗色 / 跟随系统三态切换，PC 端固定侧栏、移动端响应式顶栏与底栏
- **设置页 5 分区**：统一划分为「账号管理」「账号设置」「通知与离线」「口令兑换」「系统设置」五大板块
- **高效配置导航**：账号设置顶部提供 6 场景吸顶导航、可折叠功能卡片及统一搜索与筛选；支持多账号配置对比与批量同步（大小号绑定关系独立保护不覆盖）
- **实例级多渠道推送提醒**：在「设置 → 通知与离线」配置推送方式（支持 SMTP、Webhook、钉钉、企业微信、Bark、Telegram、飞书、WxPusher 及 Gotify、Ntfy、PushMe、WPush、Opush、OpeniLink、Synology Chat、微加机器人、智能微秘书、Chronocat、企业微信应用消息、喵Push 等渠道）、下线提醒与通知提醒（全局运行日报、活动下线提醒及农场商人/稀有商店通知）；未配置推送渠道时默认设为「不推送」并静默跳过，避免误报错误日志
- **面板内更新**：支持检测上游新版本、侧栏徽标提示与一键更新回滚（需安装可选宿主机更新器，见 [docs/updater.md](docs/updater.md)）

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 后端 | Node.js 20、Express 4、Socket.IO 4、TypeScript 5.9 |
| 前端 | Vue 3.5、自研 UI 组件 + 设计令牌（8 套主题 × 亮/暗/跟随系统三态）、Vue Router 5、Pinia 3、Vite 7、UnoCSS 66 |
| 工程 | pnpm 10.30.2、ESLint 9、Docker Compose |
| 协议 | WebSocket、Protocol Buffers（protobufjs 8）、TSDK WASM |

## 快速开始

### 环境要求

| 运行方式 | 要求 |
| --- | --- |
| 源码运行 | Node.js 20.19+、pnpm 10+ |
| Docker | Docker 20+、Docker Compose 2+、Node 20.19.6（镜像内置） |
| 二进制发布版 | 无需安装 Node.js |

推荐通过 Corepack 启用项目指定版本的 pnpm：

```bash
corepack enable
pnpm --version
```

### 源码运行

Windows、Linux 和 macOS 均可使用以下方式：

```bash
git clone https://github.com/muyuewang/qq-farm-bot-404.git
cd qq-farm-bot-404
pnpm install
pnpm dev
```

`pnpm dev` 会先构建前端，再启动后端服务。启动后访问：

- 本机：`http://localhost:3007`
- 局域网：`http://<服务器 IP>:3007`

如需分别启动开发服务：

```bash
# 终端 1：Vite 前端开发服务
pnpm dev:web

# 终端 2：后端开发服务
pnpm dev:core
```

只运行 `pnpm dev:core` 并由后端托管页面时，应先执行一次 `pnpm build:web`。

### Linux 后台脚本

```bash
git clone https://github.com/muyuewang/qq-farm-bot-404.git
cd qq-farm-bot-404
corepack enable
bash ./start.sh

# 拉取代码后如需忽略缓存并完整重建
bash ./start.sh --rebuild

# 查看日志
tail -f app_dev.log

# 停止服务
bash ./stop.sh
```

`start.sh` 会在依赖缺失或依赖清单变化时执行 `pnpm install --frozen-lockfile`，并按文件更新时间分别判断 Web、Core 是否需要重建；源码和依赖均未变化时直接复用现有产物，`--rebuild` 可强制完整重建。脚本以生产模式后台运行 `node core/client.js`，日志写入 `app_dev.log`，进程号记录在 `app_dev.pid`。`stop.sh` 会校验 PID 对应的工作目录与启动命令后停止整个进程组。

前端类型检查已与生产构建拆分，单独检查请执行 `pnpm typecheck:web`。

### Docker Compose

```bash
git clone https://github.com/muyuewang/qq-farm-bot-404.git
cd qq-farm-bot-404
docker compose up -d --build

# 仅重启现有容器，不触发镜像构建
docker compose restart qq-farm-bot

# 查看状态和日志
docker compose ps
docker compose logs -f

# 检查 Compose 配置展开结果
docker compose config

# 停止并移除容器
docker compose down
```

默认访问 `http://<服务器 IP>:3007`。修改根目录 `.env` 中的 `PORT` 可调整宿主机映射端口：

```dotenv
PORT=3008
TZ=Asia/Shanghai
```

Docker 数据保存在 `qq-farm-data` 和 `qq-farm-logs` 命名卷中。执行 `docker compose down` 不会删除这些卷；除非明确要清空运行数据，否则不要使用 `docker compose down -v`。

网络受限时可在根目录 `.env` 中覆盖依赖源后重新构建：

```dotenv
NPM_REGISTRY=https://registry.npmmirror.com/
```

如需显式指定基础镜像或 pnpm 版本，也可配置 `NODE_IMAGE` 和 `PNPM_VERSION`；排查旧缓存问题时可执行 `docker compose build --pull --no-cache`。

### 面板内更新（可选）

`tools/updater` 提供宿主机侧更新器：定时检查上游新提交并推送通知，在面板侧栏显示「新版本」徽标，支持一键构建、重启、健康检查与失败回滚。详见 [docs/updater.md](docs/updater.md)。

### 二进制发布版

可从 [Releases](https://github.com/muyuewang/qq-farm-bot-404/releases) 下载对应平台文件，也可自行构建：

```bash
pnpm install
pnpm package:release
```

Windows x64、Linux x64、macOS Intel 和 macOS Apple Silicon 产物生成在 `core/dist/bin/`，运行后会在可执行文件同级创建 `data/` 目录。Linux/macOS 首次运行可能需要添加执行权限：

```bash
chmod +x ./qq-farm-bot
./qq-farm-bot
```

## 首次使用

1. 打开 Web 面板，使用 `admin` / `admin` 登录。
2. 进入「设置 → 系统设置」修改管理员密码。
3. 如需使用 QQ 扫码登录，先部署并启动 [qq-miniapp-auth](https://github.com/liyangpengs/qq-miniapp-auth) 服务，再在「设置 → 系统设置 → 登录设置」开启 QQ 扫码登录并填写 NapCat 接口地址和接口签名（与 `API_SIGNING_SECRET` 一致）。
4. 在「设置 → 账号管理」添加游戏账号，可使用抓包 Code、微信扫码（应用宝 / 应用宝2）或 QQ 扫码登录。
5. 在「设置 → 账号设置」配置农场、牧场、餐厅、好友等自动化策略，按需在「设置 → 通知与离线」配置推送方式、下线提醒与通知提醒。
6. 启动账号，在概览页确认连接状态、场景数据与实时日志。

> Code 具有时效性；登录失败时请先重新获取 Code 或重新扫码。微信扫码支持长凭据自动续期，QQ 扫码登录默认关闭且开启前必须同时配置接口地址与签名。

## 配置说明

### 环境变量

| 变量 | 默认值 | 适用范围 | 说明 |
| --- | --- | --- | --- |
| `ADMIN_PORT` | `3007` | 源码、二进制 | Web 面板监听端口；Compose 容器内固定为 `3007` |
| `PORT` | `3007` | Docker Compose | 宿主机映射端口，从根目录 `.env` 读取 |
| `TZ` | `Asia/Shanghai` | Docker Compose | 容器时区 |
| `NODE_ENV` | `production` | Docker | Compose 当前固定为生产环境 |
| `LOG_LEVEL` | `info` | 后端 | 服务端日志级别 |

管理员账号不通过环境变量初始化，首次运行自动创建 `admin` / `admin` 并落盘至数据目录 `admin.json`。

### 种植策略

| 策略值 | 面板名称 | 行为 |
| --- | --- | --- |
| `bag_smart` | 背包智能比较（活动>经验>金币） | 优先活动种子；其余背包种子经验/时 ≥ 商店最佳才先种，否则买商店最佳（同经验比金币） |
| `bag_priority` | 背包种子优先 | 先按优先级消耗背包种子，再用回退策略补种 |
| `task_priority` | 任务作物优先 | 优先种植成长任务所需作物，再按回退策略补种 |
| `level` | 最高等级作物 | 优先选择当前可种植的高等级作物 |
| `max_exp` | 最大经验/时 | 按单位时间经验选择（默认策略） |
| `max_fert_exp` | 最大普通肥经验/时 | 按普通肥条件下的单位时间经验选择 |
| `max_profit` | 最大净利润/时 | 按单位时间净利润选择 |
| `max_fert_profit` | 最大普通肥净利润/时 | 按普通肥条件下的单位时间净利润选择 |
| `preferred` | 优先种植种子（后端兼容） | 优先使用指定种子，不可用时自动回退 |

此外支持独立的「优先种植 2×2 作物」开关（`prioritize2x2Crops`），可与上述任意种植策略叠加生效。

### 施肥模式

| 模式值 | 面板名称 | 行为 |
| --- | --- | --- |
| `both` | 普通 + 有机 | 同时使用普通肥和有机肥 |
| `smart` | 普通 + 临熟有机催熟 | 播种施普通肥，临熟阶段按阈值智能施加有机肥并触发单次追收 |
| `normal` | 仅普通化肥 | 只使用普通化肥 |
| `organic` | 仅有机化肥 | 只使用有机化肥 |
| `normal_ripen` | 普通化肥催熟（只临熟） | 仅在临熟阶段使用普通化肥，播种与多季补肥不施肥 |
| `organic_ripen` | 有机化肥催熟（只临熟） | 仅在临熟阶段使用有机化肥，播种与多季补肥不施肥 |
| `none` | 不施肥 | 关闭自动施肥 |

`smart`、`normal_ripen`、`organic_ripen` 在临熟催熟后最多触发一次追收，避免形成循环请求。

### 图鉴配置

图鉴使用 `core/src/gameConfig/Illustrated.json` 和 `core/src/gameConfig/BuffCfg.json` 两份游戏配置：

| 配置 | 字段 | 说明 |
| --- | --- | --- |
| `Illustrated.json` | `param` | 与图鉴协议返回的果实 ID 对应 |
| `Illustrated.json` | `type` | 果实分类（普通果实、黄金果实、活动果实、装扮果实） |
| `Illustrated.json` | `illustrated_type` | 区分普通图鉴与超变图鉴 |
| `Illustrated.json` | `sort` | 图鉴中的展示顺序 |
| `BuffCfg.json` | `source_type` | 超变图鉴仅展示 `超变升级`，隐藏 `活动加成` |
| `BuffCfg.json` | `source_param` | 触发该属性加成的图鉴等级 |
| `BuffCfg.json` | `attr_id` | 属性加成名称 |
| `BuffCfg.json` | `attr_value` | 大于 `10` 为千分制概率，小于 `10` 为数量 |

## 数据与备份

| 运行方式 | 数据位置 |
| --- | --- |
| 源码运行 | `core/data/` |
| 二进制运行 | 可执行文件同级的 `data/` |
| Docker | `/app/core/data`，映射到 `qq-farm-data` 命名卷 |

管理员凭据、游戏账号、配置、活动状态、账本流水和日志均位于运行数据目录中。升级、迁移或重新部署前，建议先停止服务并完整备份数据目录或 Docker 命名卷。

推送提醒属于实例级配置：在「设置 → 通知与离线」配置推送方式、下线提醒与通知提醒（运行日报、活动下线提醒、商人/稀有商店通知）；未选择或未配置渠道时默认为「不推送（未配置）」并静默跳过。所有通知共用串行发送队列并带 4–6 秒随机抖动，防止同时触发渠道限流。

## 项目结构

```text
qq-farm-bot/
├── core/                  # Node.js 后端、账号 Worker 与协议实现
│   ├── src/
│   │   ├── controllers/   # Web API 与鉴权路由
│   │   ├── core/          # 单账号 Worker 与任务调度
│   │   ├── runtime/       # 多账号运行时、大小号协调器与状态同步
│   │   ├── services/      # 农场、牧场、餐厅、好友、图鉴、宠物旅行、活动、商城与登录服务
│   │   ├── proto/         # Protocol Buffers 定义
│   │   ├── gameConfig/    # 作物、牧场、餐厅、道具、图鉴与属性加成等游戏配置
│   │   └── models/        # 超级管理员、游戏账号与配置持久化
│   └── data/              # 源码模式运行数据
├── web/                   # Vue 3 Web 控制面板
│   ├── src/components/    # 农场、牧场、餐厅、图鉴、活动、设置与自研基础组件
│   ├── src/styles/        # 设计令牌（tokens.css）与主题样式
│   ├── src/stores/        # Pinia 状态管理
│   ├── src/views/         # 各功能页面
│   └── dist/              # 前端构建产物
├── docs/                  # 项目专题文档与变更记录
├── tools/                 # 配置下载、协议分析与宿主机更新器
├── docker-compose.yml
├── pnpm-workspace.yaml
└── package.json
```

## 开发命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 构建前端并启动后端开发服务 |
| `pnpm dev:web` | 启动 Vite 前端开发服务 |
| `pnpm dev:core` | 使用 `tsx` 启动后端 |
| `pnpm lint` | 检查并自动修复前后端代码风格 |
| `pnpm -C core typecheck` | 执行后端 TypeScript 类型检查 |
| `pnpm typecheck:web` | 执行前端 TypeScript 类型检查（不参与生产启动） |
| `pnpm -C core test` | 编译 Core 并运行后端单元测试 |
| `pnpm -C web test` | 运行前端单元测试 |
| `pnpm build:web` | 构建 Web 面板到 `web/dist/` |
| `pnpm -C web build:compressed` | 构建 Web 并额外生成预压缩 `.gz` 文件 |
| `pnpm -C web build:analyze` | 构建 Web 并生成 bundle 分析报告 |
| `pnpm build:core` | 编译后端 TypeScript |
| `pnpm build` | 依次构建前端和后端 |
| `pnpm package:release` | 构建四个平台的独立二进制文件 |

### 清理构建产物

```bash
# Linux/macOS（不可撤销：删除除 .git 外的全部文件，仅用于重新检出）
bash ./clean.sh

# Windows
clean-for-pack.bat

# Windows 保留 core/data 运行数据
clean-for-pack.bat --keep-data
```

### 抓包协议分析

```bash
# 解码指定抓包目录中的协议帧
pnpm -C core exec tsx ../tools/decode-latest-protocols.js <capture-dir>

# 检查抓包 RPC 与本地 Protobuf 定义的兼容性
pnpm -C core exec tsx ../tools/audit-capture-compatibility.js <capture-dir>
```

## 项目文档

专题说明与变更记录统一收录在 [`docs/`](docs/README.md)（完整更新日志见 [docs/CHANGELOG.md](docs/CHANGELOG.md)）：

- **运维与登录**
  - [面板内更新器（tools/updater）](docs/updater.md)
  - [微信连接与自动连回说明](docs/wechat-connection.md)
  - [应用宝2扫码与自动续期实现](docs/appstore2-implementation-outline.md)（[验收与回滚手册](docs/appstore2-acceptance.md)）
  - [扫码登录后启动窗口误报 500 修复](docs/login-startup-500-fix.md)
  - [配置存储、迁移与缓存](docs/config-storage.md)
  - [网络并发模型](docs/network-concurrency.md)
  - [TSDK Node.js 运行约定](docs/tsdk-runtime.md)
  - [工具脚本](docs/tools.md)
- **农场、牧场、餐厅与图鉴**
  - [图鉴、变异宝典与藏品](docs/collections-20261101.md)
  - [自动培育闪耀幼崽与全极曜图鉴方案](docs/ranch-lab-auto-plan.md)
  - [牧场巨大图鉴自动化](docs/ranch-giant-book-automation.md)
  - [好友牧场总开关持久化修复](docs/ranch-friend-master-persist-fix.md)
  - [餐厅员工休息与自动雇佣设计](docs/restaurant-staff-rest-auto-hire-design.md)
  - [宠物旅行协议说明](docs/travel-protocols.md)
  - [好友宠物缓存与每日同步](docs/friend-pet-cache.md)
  - [个人页宠物协议](docs/pet-protocols.md)
- **商城、活动与修复记录**
  - [稀有商店自动购买：设置入口与执行流程](docs/rare-shop-auto-purchase.md)
  - [神秘商人、游戏商城与购买协议](docs/shop-protocols.md)
  - [口令码兑换协议与实现](docs/giftcode-20261201.md)
  - [雨落成诗活动协议与实现](docs/weather-activity.md)
  - [货币流水请求级显式归因与活动文案修复](docs/currency-ledger-attribution-fix.md)
  - [系统配置客户端版本显示不一致与默认版本升级修复](docs/system-config-client-version-fix.md)
  - [iOS Safari 移动端适配与交互修复记录](docs/ios-safari-mobile-fix.md)
  - [2026-10-22 游戏版本与资源对齐](docs/game-update-20261022.md)

## 免责声明

使用、复制、修改或部署本项目前，请仔细阅读并充分理解以下条款：

1. **学习与研究用途**：本项目仅用于 Node.js、Vue 3、Protobuf 通信协议与自动化架构的学习、研究及个人技术交流，不针对任何特定主体提供生产级代管或运营承诺。
2. **禁止商业与违规用途**：严禁将本项目（含任何衍生或二次修改版本）用于商业盈利、付费代挂、租号服务、批量刷量或其他违反国家法律法规及公序良俗的用途。
3. **游戏条款与账号风险**：使用自动化工具可能违反目标游戏的服务协议、用户行为规范或触发风控检测机制，进而导致账号受限、收益异常、功能封禁甚至永久封号等后果。因使用本项目产生的一切风险与损失均由使用者自行承担，项目作者与贡献者不承担任何直接或连带责任。
4. **凭据与数据安全**：登录凭据、账号运行数据、流水记录与推送配置仅保存在使用者本地或自托管环境中，本项目不会主动向第三方上报个人凭据。请妥善保管管理员密码、`.env` 及 `core/data/` 数据目录，切勿将未加访问防护的服务端口直接暴露于公网，也勿向他人泄露敏感凭据。
5. **无担保与第三方风险**：本项目按“现状（AS IS）”提供，不作任何明示或暗示的适用性、稳定性、持续可用性或无缺陷担保。涉及外部依赖或第三方服务（包括但不限于第三方扫码认证服务、各推送通知渠道及网络代理）的可用性、隐私策略与合规性，由对应服务提供方及使用者自行评估并承担责任。
6. **版权与合规处理**：项目中提及的游戏名称、玩法术语、素材路径及通信结构等相关知识产权均归原权利方所有。如相关权利方认为本项目内容存在侵权、不当或需要调整之处，请通过仓库 Issue 或公开联系渠道告知，核实后将及时配合修改或下架处理。

<div align="center">
  <p>如果觉得项目有用，欢迎点一个 Star。</p>
</div>
