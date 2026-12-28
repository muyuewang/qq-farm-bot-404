<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import type { GameScene } from '@/stores/scene'
import { useSceneStore } from '@/stores/scene'

/**
 * 全局场景开关。
 *
 * 农场（game_scene_id=1）和牧场（game_scene_id=2）是同一个账号下的两个场景，背包、商店、
 * 图鉴、好友在两边各有一套协议。这里切的是整个应用的浏览场景：菜单、标题和页面内容一起换，
 * 不在每个页面里各放一个开关——否则在商店切到牧场、到好友页看到的还是农场好友。
 * 后端没有可长期停留的场景，每次请求都要重新进场景再切回来，所以这里只登记浏览偏好，
 * 不发任何请求，也不能被当成服务端状态读。
 */
const sceneStore = useSceneStore()
const { scene } = storeToRefs(sceneStore)

const ORDER: GameScene[] = ['farm', 'ranch', 'restaurant']
const SCENE_LABELS: Record<GameScene, string> = {
  farm: '农场',
  ranch: '牧场',
  restaurant: '餐厅',
}
const SCENE_ICONS: Record<GameScene, string> = {
  farm: 'i-carbon-sprout',
  ranch: 'i-carbon-wheat',
  restaurant: 'i-carbon-restaurant',
}

const target = computed(() => {
  const index = ORDER.indexOf(scene.value)
  const next = ORDER[(index + 1) % ORDER.length] || 'farm'
  return {
    value: next,
    label: `去${SCENE_LABELS[next]}`,
    icon: SCENE_ICONS[next],
  }
})
</script>

<template>
  <button
    type="button"
    class="h-9 min-w-9 flex flex-none items-center justify-center gap-1.5 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] px-2 text-[0.8125rem] text-[var(--text-1)] font-medium transition-colors sm:px-3 hover:bg-[var(--surface-2)]"
    :aria-label="target.label"
    :title="target.label"
    @click="sceneStore.setScene(target.value)"
  >
    <div :class="target.icon" class="text-base" :style="{ color: 'var(--theme-primary)' }" />
    <span class="hidden sm:inline">{{ target.label }}</span>
  </button>
</template>
