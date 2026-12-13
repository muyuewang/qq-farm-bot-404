# 变异作物动画层

列表视图与场景视图共用的变异特效实现说明，用于后续新增变异或复用到其他页面。

## 组件位置

```
web/src/components/MutantAnimationOverlay.vue
```

配套判定与拼图规则最初写在 `web/src/components/LandCard.vue`（场景视图）。本组件把那套
特效独立出来，供 `FarmLandList.vue`（土地详情卡片视图）复用。

## 用法

组件只负责叠加特效，作物图通过默认插槽传入，尺寸由调用方用 class 控制：

```vue
<script setup lang="ts">
import MutantAnimationOverlay from '@/components/MutantAnimationOverlay.vue'
</script>

<template>
  <MutantAnimationOverlay :effects="land.mutantEffects" class="h-12 w-12">
    <img :src="land.plantImage" class="h-full w-full object-contain" alt="">
  </MutantAnimationOverlay>
</template>
```

| 参数 | 类型 | 说明 |
|---|---|---|
| `effects` | `any[]` | 后端 `land.mutantEffects`，元素含 `id / name / icon / tag` |
| 默认插槽 | — | 作物图片节点，必填 |

根节点是 `position: relative` 的 flex 容器，插槽内容自动居中，`max-width/height` 限制在容器内。

## 判定规则

后端 `mutantEffects` 只有 `icon`（Cocos 资源名去掉路径），**没有图片 URL**。判定统一走
`id` 或 `icon` 任一命中：

```ts
function has(id: number, icon: string) {
  return effects.some(effect =>
    Number(effect?.id) === id ||
    String(effect?.icon || '').toLowerCase() === icon
  )
}
```

| 变异 | id | icon | 动画层 | 状态 |
|---|---|---|---|---|
| 冰冻 | 1 | `frozen` | 6 个 `✦` 闪烁 + 作物冷色发光 | ✅ |
| 爱心 | 2 | `love` | 5 颗 `♥` 上浮 + 作物粉红光晕 | ✅ |
| 暗化 | 3 | `dark` | 中心紫雾 + 3 层错峰烟团 + 3 个粒子 + 作物暗紫脉动 | ✅ |
| 湿润 | 4 | `moist` | 4 滴水珠下落 | ✅ |
| 黄金 | 5 | `golden` | 光晕脉动 + 6 颗环绕星点 + 作物金色发光 | ✅ |
| 闪电 | 12 | `lightning` | 4 帧官方闪电图循环 | ✅ |
| 晶辉 | 14 | `crystal` | `OfficialCrystalMutation`（官方 spine 帧） | ✅ |
| 比熊 | 15 | `bichon` | `OfficialBichonMutation` | ✅ |
| 哈哈 / 塔塔 / 荷华 / 月华 / 绵绵 / 蝶梦 / 喜鹊 / 乐园 / 奶茶 / 藏品 | 6–11、13、16–18 | — | 无专属动画，只显示文字标签 | — |

> 用 `id` 判断是为兼容旧数据（早期没有 `icon` 字段）；`icon` 判断用于官方改 id 的情况。

## 节奏

官方五种变异（`anim_dark / anim_gold / anim_heart / anim_ice / anim_water`）都是
30 帧 × 0.1s = **3 秒循环**的 SpriteFrame 动画。本地近似实现统一按 3 秒主循环：

| 层 | 周期 |
|---|---|
| 整图滤镜（黄金 / 冰冻 / 暗化） | 3s |
| 中心雾团 / 光晕 | 3s |
| 暗化烟团（三层错峰） | 3s，延迟 0 / -1s / -2s |
| 爱心上浮 | 3s |
| 水滴下落 | 2.4s（3s 太慢，视觉上会断） |
| 星点闪烁 / 冰晶闪烁 | 1.8s / 1.9s（点缀，不与主循环同步） |

## 资源路径

全部走 `/game-config/` 静态目录（`core/src/gameConfig`，由后端 `app.use('/game-config', ...)` 提供）。

| 用途 | 路径 |
|---|---|
| 变异图标（列表标签） | `/game-config/seed_images_named/mutant/<icon>.png` |
| 闪电图标特例 | `/activity/rain-poem/lightning-sense.png?v=2` |
| 暗化烟雾 | `/game-config/effect_images/mutant/dark-smoke.png` |
| 暗化粒子 | `/game-config/effect_images/mutant/dark-particle.png` |
| 闪电帧（4 张） | `/game-config/effect_images/rain-poem/lightning-0{0..3}.png` |
| 晶辉星点 | `/game-config/effect_images/mutant/jinghui/star.png` |

`icon` 为空的变异（如喜鹊）不会有图标，列表只显示名称。

## 样式约定

- 所有类名前缀 `mv-`，关键帧前缀 `mv-`，与 `LandCard` 的 `land-*` 完全隔离，互不覆盖
- 层级：光晕 `z-index: 0` → 作物 `2` → 特效层 `3` → 闪电 `4`
- 尺寸按列表卡片（48–80px）缩放：星点 3px、冰晶 6px、爱心 8px、水滴 2×4px、闪电 140%
- 颜色/滤镜与场景视图同源，仅位移距离按比例收窄（如爱心上升 16px、水滴下落 28px）
- `@media (prefers-reduced-motion: reduce)` 下停止动画，但**保留静态形态**：
  整图滤镜（黄金/冰冻/暗化）+ 少量静止粒子，避免变异在视觉上直接消失；闪电固定第 1 帧

## 新增一种变异动画

1. 在 `MutantEffect.json` 确认 `id` 与 `icon`
2. `MutantAnimationOverlay.vue` 加一行判定：
   ```ts
   const paradise = computed(() => has(16, 'leyuan'))
   ```
3. 模板加层级（放在插槽之后，`class="mv-layer"`），样式用 `mv-` 前缀 + `@keyframes mv-xxx`
4. 如果是整图滤镜效果（如发光），用 `.mv-xxx :deep(img) { animation/filter }` 的写法
5. 在 `web/tests/farm-land-list.test.mjs` 的「列表视图的变异作物复用场景动画层」用例里补断

## 已知约束

- **场景视图未改造**：`LandCard.vue` 仍是自己的内联实现（`land-card-image-*` + `land-*-mutation-layer`）。
  两处判定规则一致、视觉一致，但修改特效时需要**同步改两个文件**，否则会漂移。
  后续如果要收敛，可把 `LandCard` 的图片容器也包进本组件，删掉 `land-*` 那套样式。
- 动画层只处理视觉，不参与任何业务判断；地块状态（生长/成熟/枯萎）仍以 `land.status` 为准。
- `crystal` / `bichon` 复用官方组件，内部用 SVG + CSS 动画，暂停逻辑跟着各自的
  `prefers-reduced-motion` 处理。

## 测试覆盖

`web/tests/farm-land-list.test.mjs` → `列表视图的变异作物复用场景动画层`：

- `FarmLandList.vue` 必须导入并通过 `:effects="mutants(land)"` 使用该组件
- 组件必须含 `has(5,'golden')` / `has(1,'frozen')` / `has(4,'moist')` / `has(12,'lightning')`
- 必须引用 `OfficialCrystalMutation`
- 必须存在 `@keyframes mv-golden-glow`、`@keyframes mv-drop-fall` 与 `prefers-reduced-motion` 分支
