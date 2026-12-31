<script setup lang="ts">
import { storeToRefs } from 'pinia'
import type { GameScene } from '@/stores/scene'
import { useSceneStore } from '@/stores/scene'

/**
 * 侧栏顶部的场景切换：农场 / 牧场。
 *
 * 农场（game_scene_id=1）和牧场（game_scene_id=2）是同一个账号下的两个场景，背包、商店、
 * 图鉴、好友在两边各有一套协议。切换改的是整个应用的浏览场景：侧栏这两个按钮、菜单、标题
 * 和页面内容一起换。
 *
 * 放在「概览」上方而不是顶栏：顶栏右侧已经是账号切换，侧栏才是整站的入口层，场景作为
 * 一级维度放在这里，账号之下、页面之上，层级不会和页签混在一起。
 *
 * 这里只登记浏览偏好，不发任何请求，也不能被当成服务端状态读。
 */
const sceneStore = useSceneStore()
const { scene } = storeToRefs(sceneStore)

const OPTIONS: Array<{ value: GameScene, label: string, icon: string, hint: string }> = [
  { value: 'farm', label: '农场', icon: 'i-carbon-sprout', hint: '浏览农场：地块、种植、农场好友与活动' },
  { value: 'ranch', label: '牧场', icon: 'i-carbon-wheat', hint: '浏览牧场：栏舍、设施、牧场好友与牧场活动' },
  { value: 'restaurant', label: '餐厅', icon: 'i-carbon-restaurant', hint: '浏览餐厅：经营、菜谱、仓库、员工与好友' },
]
</script>

<template>
  <div class="sidebar-scene" role="group" aria-label="切换游戏场景">
    <button
      v-for="option in OPTIONS"
      :key="option.value"
      type="button"
      class="sidebar-scene-item"
      :class="{ 'is-active': scene === option.value }"
      :aria-pressed="scene === option.value"
      :title="option.hint"
      @click="sceneStore.setScene(option.value)"
    >
      <span :class="option.icon" class="sidebar-scene-icon" aria-hidden="true" />
      <span class="sidebar-scene-label">{{ option.label }}</span>
    </button>
  </div>
</template>

<style scoped>
.sidebar-scene {
  display: grid;
  flex: none;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  margin: 0.625rem 0.625rem 0;
  padding: 3px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.sidebar-scene-item {
  display: inline-flex;
  min-width: 0;
  height: 2rem;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: 0.8125rem;
  font-weight: 500;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}

.sidebar-scene-item:hover {
  background: color-mix(in srgb, var(--surface-3) 70%, transparent);
  color: var(--text-1);
}

.sidebar-scene-item.is-active {
  background: var(--theme-primary);
  color: var(--on-primary);
  font-weight: 600;
  box-shadow: var(--shadow-1);
}

:global(.dark) .sidebar-scene-item.is-active {
  color: var(--on-primary);
}

.sidebar-scene-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--theme-primary) 60%, transparent);
  outline-offset: 1px;
}

.sidebar-scene-icon {
  flex: none;
  font-size: 0.9375rem;
}

/* 侧栏窄到 240px 时两个按钮仍要放得下，标签不许换行或挤出容器 */
.sidebar-scene-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
