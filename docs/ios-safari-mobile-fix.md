# iOS Safari 移动端适配与交互修复记录

记录 2026-12-19 在 iPhone Safari（局域网 HTTP，页面通过 `http://192.168.2.3:3008` 访问）上排查并修复的一组移动端问题，以及相应的实现约定和 NAS 部署说明。

## 问题与根因

| 现象 | 根因 | 修复 |
| --- | --- | --- |
| 顶部被状态栏/灵动岛盖住，侧栏和账号按钮点不到 | `viewport-fit=cover` 把页面顶进系统 UI；顶栏按布局视口定位，未避开状态栏安全区 | 保留 `viewport-fit=cover`，根容器用 `visualViewport` 对齐可见区域，顶栏改用 `--topbar-safe` 高度 |
| 整页可以被拖动，右侧/底部出现滚动条和偏移 | iOS Safari 的 `position: fixed` 对齐布局视口（比可视视口大），`100vh` 与 `100dvh` 混用；`html/body` 的 `overflow:hidden` 不足以锁住 document | `body` 固定视口并禁用 overscroll；根容器贴合 `visualViewport` 尺寸与偏移；内部滚动区 `overscroll-behavior: none` |
| 顶栏上方出现一大块白色空白 | 早期加的 iOS `max(env(safe-area-inset-top), 44px)` 兜底，在根容器已按 `visualViewport` 偏移后变成重复补偿 | 移除 44px 兜底，`--topbar-safe` 回归 `--topbar-h` |
| 下拉菜单点“添加账号/管理账号/选项”只收起无动作 | iOS 点击按钮不会让按钮获得焦点；菜单自动聚焦了首个按钮，点击其他项时触发 `focusout` 且 `relatedTarget` 为 `null`，旧判断在 `click` 派发前就移除了菜单 | `focusout` 在 `relatedTarget` 为空时不关闭菜单，菜单外点击继续由遮罩/document 点击负责 |

补充说明：

- 尝试过直接去掉 `viewport-fit=cover`，但这会让 `env(safe-area-inset-top)` 解析为 0，属于错误方向，已恢复。
- 浮层仍 Teleport 到 `body`，所以可视视口变量必须挂在 `html` 上（`.app-root` 上的变量对 Teleport 内容不可见）。

## 改动清单

### 视口与根布局

- `web/index.html`：viewport 改为 `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover`。保留 `viewport-fit=cover` 是 `env()` 有值的前提；禁用缩放避免横向拖动。
- `web/src/utils/visual-viewport.ts`（新增）：统一的视口工具。
  - `getViewportMetrics()`：读取 `visualViewport` 的 `width/height/top/left/bottom/right`，不支持时回退 `window.innerWidth/innerHeight`。
  - `toLayoutRect(rect)` / `toLayoutPoint(x, y)`：把可视视口坐标（`getBoundingClientRect`、`clientX/Y`）换算到 `position: fixed` 使用的布局视口坐标。
  - `watchViewport(callback)`：同时监听 `visualViewport` 的 `resize/scroll`、`window` 的 `resize/orientationchange`，返回取消函数。
- `web/src/App.vue`：`.app-root` 改为 `position: fixed; left: 0; top: 0; width/height: 100%`，去掉 `h-screen w-screen` 的 `100vh/100vw`；挂载时调用 `watchViewport(syncVisualViewport)`，把 `visualViewport` 的宽高和偏移写入 `.app-root` 的内联样式，并在 `html` 上设置 `--vv-top / --vv-left / --vv-width / --vv-height / --vv-bottom` 供 Teleport 浮层使用。
- `web/src/style.css`：`html, body` 固定 `100%` 宽高、`overflow: hidden`、`overscroll-behavior: none`；`body { position: fixed; inset: 0 }`，禁止整页拖动。
- `web/src/styles/tokens.css`：新增 `--topbar-safe: var(--topbar-h)`，注释说明根容器已按可视视口对齐，不再叠加固定安全区。
- `web/src/layouts/DefaultLayout.vue`：`.app-shell` 宽高改 `100%`；`.app-topbar` 高度用 `var(--topbar-safe)`、顶部 padding 为 `max(0px, calc(var(--topbar-safe) - var(--topbar-h)))`；`.app-scroll` 的 `overscroll-behavior` 由 `contain` 改为 `none`。

### 浮层与下拉

- `web/src/components/TopAccountMenu.vue`：下拉定位改用 `toLayoutRect` + `getViewportMetrics`；监听 `watchViewport`；打开/关闭后的 `.focus()` 统一加 `preventScroll: true`；遮罩层用 `--vv-*` 变量覆盖当前可视视口；`onMenuFocusout` 在 `relatedTarget` 为 `null` 时直接返回。
- `web/src/components/ui/BaseSelect.vue`：定位计算统一到布局视口坐标；用 `visualViewport` 监听替代仅 `window.resize`；`scrollActiveIntoView` 改为手动设置 `listbox.scrollTop`（不再调用 `scrollIntoView`，避免连带滚动可视视口）；`onFocusout` 增加 `relatedTarget` 空值保护并把 Teleport 出去的 `listboxRef` 纳入判断；选项去掉 `@pointerdown.prevent`，列表加 `select-listbox` 样式 `touch-action: pan-y; -webkit-overflow-scrolling: touch`。
- `web/src/components/ToastContainer.vue`：顶部位置改为 `calc(var(--vv-top, 0px) + var(--topbar-safe, var(--topbar-h)) + 0.5rem)`，最大宽度改为 `calc(var(--vv-width, 100vw) - 1.5rem)`，不再使用写死的 `top-[4.75rem]`。
- `web/src/components/ConfirmModal.vue`：遮罩层用 `--vv-*` 变量定位；移动端底部弹层补 `padding-bottom: max(16px, env(safe-area-inset-bottom, 0px))`；补 `-webkit-backdrop-filter` 前缀。
- `web/src/components/Sidebar.vue`：侧栏改用 `--vv-top/left/height` 定位，底部补 `env(safe-area-inset-bottom)`。
- `web/src/composables/useModalFocus.ts`：弹窗内自动/回退聚焦全部改为 `focus({ preventScroll: true })`，避免键盘或焦点切换时页面跳动。

### 触摸交互

- `web/src/components/settings/BagSeedPriority.vue`：拖拽手柄从整张卡片改到排名 `#N` 的 `span`（`touch-none`），卡片恢复 `touch-pan-y` 可正常纵向滑动；卡片加 `data-seed-card` 供 `start()` 取整卡尺寸；拖拽预览坐标经 `toLayoutPoint` 换算到布局视口。
- `web/src/components/LandCard.vue`：地块悬浮气泡定位改用 `toLayoutRect` + `getViewportMetrics`，并监听 `watchViewport`。

## 实现约定（后续改动请遵守）

1. **保留 `viewport-fit=cover`**；不要用去掉该声明来修顶部遮挡，否则 `env()` 失效。
2. 可视视口值只从 `visual-viewport.ts` 取；Teleport 到 `body` 的 `position: fixed` 浮层要用布局视口坐标或 `--vv-*` CSS 变量，不要直接混用 `window.innerHeight` 与 `getBoundingClientRect()`。
3. 不要在顶栏/根容器重复叠加 `safe-area-inset-top`，根容器已经按 `visualViewport` 对齐。
4. `focusout` 里判断“是否点到外面”时要容忍 `relatedTarget === null`（iOS 点按钮不聚焦）；菜单外关闭交给遮罩层或 `document` 点击处理，键盘 Tab 另行判断。
5. 自动聚焦、弹窗聚焦统一用 `focus({ preventScroll: true })`。

## 验证

- 本地：`pnpm build`、`pnpm typecheck:web` 通过。
- iPhone Safari 真机验收（用户完成）：
  - 顶栏、侧栏按钮、账号按钮不再被状态栏遮挡且可点击；
  - 不再出现整页拖动/滚动条；
  - 顶栏上方空白高度正常；
  - 右上角账号下拉的“添加账号”“管理账号”可以正常打开/跳转。
- 自动化回归：更新 `web/tests/base-select-popover.test.mjs` 适配可视视口定位公式并补充触控约束；新增 `web/tests/ios-safari-viewport.test.mjs` 锁定视口/安全区/focusout 空值保护和种子拖拽手柄契约；`node --test web/tests/*.test.mjs` 全部通过。
- 真机交互与视觉验收由用户在 iPhone 上完成，结论如上。

## NAS 部署

- 访问地址：`http://192.168.2.3:3008`
- 部署目录：`/vol1/1000/docker/qq-farm-bot-404-releases/20261219-205000-2c103685`
- 容器名 `qq-farm-bot-404`，服务名 `qq-farm-bot`，镜像 `qq-farm-bot-404:2c103685-iosfocus2`，端口映射 `3008:3007`，数据卷 `qq-farm-404-data` / `qq-farm-404-logs`，与 3007 实例相互独立。
- 部署步骤：
  1. 在仓库根目录执行 `pnpm build`（前端与核心构建）和 `pnpm typecheck:web`（类型检查）。
  2. 将改动的 `web/` 源文件同步到 NAS 部署目录的 `web/` 下。
  3. 部署目录的 `core/Dockerfile` 第 1 行已按 NAS 镜像源兼容要求去掉 `# syntax=docker/dockerfile:1.7`（保留为说明注释）；供应商镜像参数使用 `docker.m.daocloud.io/library/node:20.19.6-alpine3.21`。
  4. 在部署目录执行 `docker compose build`、`docker compose up -d --force-recreate`。
- 验证：容器状态 `healthy`；`http://127.0.0.1:3008/api/game-version` 与原有 3007 实例均返回 HTTP 200，3007 服务不受影响。

## 已知遗留 / 待办

- 旧 iOS 版本兼容性（iOS < 15.4 / < 16）未处理：`Object.hasOwn`、`color-mix()`、`cqw`、`<dialog>.showModal()`、`dvh`、`backdrop-filter` 前缀、`datetime-local` 校验等。
- `web/src/components/activity/PetDiaryActivityPanel.vue` 的 `closeFriendPicker` 同样在 `focusout` 中处理 `relatedTarget`，在 iOS 上可能存在类似的点击被提前关闭风险，本轮未修改，后续可参考 `TopAccountMenu` 的处理方式复核。
- 文档创建时本次改动尚未提交 git；与 3008 部署对应的本地工作区基于上游提交 `2c103685`。
