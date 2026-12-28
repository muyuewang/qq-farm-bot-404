<script setup lang="ts">
import { computed } from 'vue'
import { travelAsset } from '@/components/activity/gameplays/chuanshu/assets'
import BaseButton from '@/components/ui/BaseButton.vue'

/**
 * 宠物旅行 · 自动出行宠物犬优先顺序。
 *
 * 值是 TravelPetDog.dog_id 数组：越靠前越先被自动出游选中；未列入的狗保持
 * 默认规则（旅行加点从高到低，同分按 id 降序）。空数组即完全使用默认规则。
 * 这里的狗列表与官方 TravelPetDog 配置一致（core/src/activity-data/travel-2026122501.json）。
 */
const automation = defineModel<Record<string, any>>({ required: true })

interface TravelDogOption {
  id: string
  name: string
  speedBonus: number
  image: string
}

const DOGS: TravelDogOption[] = [
  { id: '90031', name: '比熊犬', speedBonus: 5, image: 'icon_petTravel_dog_5' },
  { id: '90021', name: '护主犬', speedBonus: 5, image: 'icon_petTravel_dog_4' },
  { id: '90011', name: '柯基', speedBonus: 2, image: 'icon_petTravel_dog_3' },
  { id: '90003', name: '斑点狗', speedBonus: 2, image: 'icon_petTravel_dog_2' },
  { id: '90002', name: '牧羊犬', speedBonus: 1, image: 'icon_petTravel_dog_1' },
  { id: '90001', name: '田园犬', speedBonus: 1, image: 'icon_petTravel_dog_0' },
]

const savedOrder = computed<string[]>(() => {
  const raw = automation.value?.travel_auto_dog_priority
  return Array.isArray(raw) ? raw.map(id => String(id)) : []
})

const isDefault = computed(() => savedOrder.value.length === 0)

/** 已配置的按配置顺序，未配置的按默认规则（加点降序、id 降序）排在后头。 */
const ordered = computed<TravelDogOption[]>(() => {
  const order = savedOrder.value
  const ranks = new Map(order.map((id, index) => [id, index]))
  return DOGS.slice().sort((a, b) =>
    (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length)
    || b.speedBonus - a.speedBonus
    || Number(b.id) - Number(a.id))
})

function move(id: string, target: number) {
  const list = ordered.value.map(dog => dog.id)
  const from = list.indexOf(id)
  if (from < 0 || target < 0 || target >= list.length || target === from)
    return
  list.splice(from, 1)
  list.splice(target, 0, id)
  automation.value = { ...automation.value, travel_auto_dog_priority: list }
}

function resetOrder() {
  automation.value = { ...automation.value, travel_auto_dog_priority: [] }
}
</script>

<template>
  <div class="dog-priority">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <h5 class="text-sm text-gray-800 font-semibold dark:text-gray-200">
          宠物犬出行顺序
        </h5>
        <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
          自动出行时从上到下优先选择可出游的宠物犬；未列入的狗按旅行加点从高到低。
        </p>
      </div>
      <BaseButton variant="secondary" size="sm" :disabled="isDefault" @click="resetOrder">
        恢复默认顺序
      </BaseButton>
    </div>

    <ol class="m-0 mt-2 list-none p-0 space-y-1.5" aria-label="宠物犬出行优先顺序">
      <li
        v-for="(dog, index) in ordered"
        :key="dog.id"
        class="dog-priority__item"
      >
        <span class="dog-priority__index" aria-hidden="true">{{ index + 1 }}</span>
        <img :src="travelAsset(dog.image)" :alt="dog.name" class="h-8 w-8 shrink-0 rounded object-contain">
        <div class="min-w-0 flex-1">
          <p class="text-sm text-gray-800 font-medium dark:text-gray-100">
            {{ dog.name }}
          </p>
          <p class="dog-priority__state">
            旅行加快 +{{ dog.speedBonus }}%
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <BaseButton
            variant="secondary"
            size="sm"
            :disabled="index === 0"
            :aria-label="`上移${dog.name}`"
            @click="move(dog.id, index - 1)"
          >
            上移
          </BaseButton>
          <BaseButton
            variant="secondary"
            size="sm"
            :disabled="index === ordered.length - 1"
            :aria-label="`下移${dog.name}`"
            @click="move(dog.id, index + 1)"
          >
            下移
          </BaseButton>
        </div>
      </li>
    </ol>

    <p class="dog-priority__state mt-2">
      {{ isDefault ? '当前为默认顺序（按旅行加点从高到低）' : '当前为自定义顺序，保存后下一次自动出行生效' }}
    </p>
  </div>
</template>

<style scoped>
.dog-priority {
  display: grid;
  gap: 8px;
  position: relative;
}

.dog-priority__item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--ui-border, rgb(229 231 235));
  border-radius: 10px;
  background: var(--ui-surface, #fff);
}

.dog-priority__index,
.dog-priority__state {
  color: var(--muted-text, var(--ui-muted, #6b7280));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
</style>
