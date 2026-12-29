<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import catalog from '@/data/restaurantCatalog.json'

const props = defineProps<{ disabled?: boolean }>()
const automation = defineModel<Record<string, any>>({ required: true })
const ranking = [
  { value: 'level', label: '最高等级' },
  { value: 'exp', label: '每份经验最高' },
  { value: 'profit', label: '每份利润最高' },
]
const strategies = [...ranking, { value: 'preferred', label: '指定菜品' }]
const fallback = [{ value: 'none', label: '保留当前槽位' }, ...ranking]
const replacementModes = [
  { value: 'wait', label: '库存优先 · 售完再换' },
  { value: 'immediate', label: '收益优先 · 尝试直接换菜' },
]
// 旧配置关闭库存优先时仍不会丢弃库存，不能把它当作新授权。
const immediate = computed(() => automation.value.restaurant_inventory_first === false
  && automation.value.restaurant_allow_stock_loss === true)
const confirming = ref(false)
const cannotChoose = computed(() => props.disabled || !automation.value.restaurant_auto_select_dish)
watch([automation, cannotChoose], () => {
  confirming.value = false
})

function chooseMode(mode: string | number | undefined) {
  if (cannotChoose.value)
    return
  if (mode === 'immediate' && !immediate.value) {
    confirming.value = true
  }
  else if (mode === 'wait') {
    confirming.value = false
    automation.value = { ...automation.value, restaurant_inventory_first: true, restaurant_allow_stock_loss: false }
  }
}

function confirmReplacement() {
  if (!confirming.value || cannotChoose.value)
    return
  confirming.value = false
  automation.value = { ...automation.value, restaurant_inventory_first: false, restaurant_allow_stock_loss: true }
}

function dishOptions(type: 'main' | 'side') {
  return [{ value: 0, label: '不调整' }, ...Object.entries(catalog.dishes)
    .filter(([, dish]) => dish.type === type)
    .map(([id, dish]) => ({ value: Number(id), label: `${dish.name} · Lv.${dish.level}` }))]
}
const mains = dishOptions('main')
const sides = dishOptions('side')
</script>

<template>
  <div class="mt-3 min-w-0 space-y-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <BaseSelect
        v-model="automation.restaurant_dish_strategy" label="选菜策略" :options="strategies"
        :disabled="disabled || !automation.restaurant_auto_select_dish"
      />
      <template v-if="automation.restaurant_dish_strategy === 'preferred'">
        <BaseSelect
          v-model="automation.restaurant_main_dish" label="指定主菜" :options="mains" filterable
          :disabled="disabled || !automation.restaurant_auto_select_dish"
        />
        <BaseSelect
          v-model="automation.restaurant_side_dish" label="指定配餐" :options="sides" filterable
          :disabled="disabled || !automation.restaurant_auto_select_dish"
        />
        <BaseSelect
          v-model="automation.restaurant_fallback_strategy" label="指定菜品不可用时" :options="fallback"
          :disabled="disabled || !automation.restaurant_auto_select_dish"
        />
      </template>
      <BaseInput
        id="restaurant-restock-threshold" v-model="automation.restaurant_restock_threshold"
        label="剩余库存不超过（%）时补货" type="number" :min="0" :max="100" :precision="0"
        :disabled="disabled || !automation.restaurant_auto_restock"
      />
      <BaseInput
        id="restaurant-restock-count" v-model="automation.restaurant_restock_count"
        label="每槽单次补货上限（份）" type="number" :min="0" :max="9999" :precision="0"
        :disabled="disabled || !automation.restaurant_auto_restock"
      />
    </div>
    <div class="border rounded-md p-3" style="border-color: var(--ui-border)">
      <BaseSelect
        :model-value="immediate ? 'immediate' : 'wait'" label="换菜时机" :options="replacementModes"
        :disabled="cannotChoose" @update:model-value="chooseMode"
      />
      <p v-if="immediate" class="mt-2 text-xs text-amber-700 leading-relaxed dark:text-amber-400">
        允许在库存未售完时直接换菜，剩余库存可能损失。若游戏拒绝换菜，将暂停该槽补货并等待售罄。
      </p>
      <p v-else class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
        选好新菜后，暂停该槽补货，等旧菜售完再换。其他槽位照常补货。
      </p>
      <p class="mt-2 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
        补货阈值只决定何时补货，不决定何时换菜。
      </p>
      <ConfirmModal
        :show="confirming" type="danger" title="允许未售完就换菜？"
        message="保存后，每次巡查选中新菜时都会尝试直接替换。旧菜剩余库存可能损失，且无法撤回。"
        confirm-text="允许损失库存" cancel-text="保持库存优先"
        @confirm="confirmReplacement" @cancel="confirming = false"
      />
    </div>
    <p class="text-xs text-gray-500 leading-relaxed dark:text-gray-400">
      主菜和配餐每轮各调整一个槽位，先用空槽，再选售价最低的槽位。只选已掌握且未上架的菜品。
      <span v-if="automation.restaurant_dish_strategy === 'preferred'">选「不调整」时，该类菜品不使用备选策略。</span>
      库存阈值填 0 表示仅售罄后补货，填 100 表示有缺口就补。单次上限填 0 表示在可用美食金币内补满。
    </p>
  </div>
</template>
