<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { getViewportMetrics, toLayoutRect, watchViewport as watchVisualViewport } from '@/utils/visual-viewport'

/**
 * 下拉选择。
 *
 * 列表层用 Teleport 挂到 body、position: fixed 定位，原因有两个：
 * 1. 调用方常把它放进 `overflow-hidden` 的弹窗卡片（如密友「修改称谓」）或可横向滚动的表格里，
 *    绝对定位的下拉层会被父级裁剪，底部选项看不到也点不到；
 * 2. 弹窗带 scale 过渡时，fixed 若留在原地会以被缩放的祖先为包含块而错位，挂到 body 可避开。
 *
 * 尺寸按视口剩余空间现算：上方放得下就向上展开，矮屏自动降高度，不再是固定 240px。
 * 滚轮做兜底处理（见 onWheel），键盘方向键 / Home / End / Enter / Esc 全程可用。
 */
const props = defineProps<{
  label?: string
  options?: { label: string, value: string | number, disabled?: boolean }[]
  disabled?: boolean
  placeholder?: string
  size?: 'sm' | 'md'
}>()

const emit = defineEmits<{
  (e: 'change', value: string | number): void
}>()

const model = defineModel<string | number>()

const selectId = useId()
const activeIndex = ref(-1)
const isOpen = ref(false)
const containerRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLElement | null>(null)
const listboxRef = ref<HTMLElement | null>(null)
const dropdownDirection = ref<'down' | 'up'>('down')
const dropdownStyle = ref<Record<string, string>>({})

const selectedLabel = computed(() => {
  const selected = props.options?.find(opt => opt.value === model.value)
  return selected ? selected.label : (props.placeholder || '请选择')
})

/** 下拉层最小宽度：触发器很窄时也要放得下最长选项。 */
const MIN_LISTBOX_WIDTH = 180
/** 下拉层理想高度；空间不足时按剩余空间收缩。 */
const PREFERRED_HEIGHT = 320
/** 与视口边缘、触发器之间的安全距离。 */
const VIEWPORT_MARGIN = 8
const TRIGGER_GAP = 6

function updateDropdownPlacement() {
  const trigger = triggerRef.value
  if (!trigger)
    return

  const rect = trigger.getBoundingClientRect()
  const layoutRect = toLayoutRect(rect)
  const m = getViewportMetrics()
  const viewportHeight = m.height
  const viewportWidth = m.width
  const spaceBelow = viewportHeight - (layoutRect.bottom - m.top) - TRIGGER_GAP - VIEWPORT_MARGIN
  const spaceAbove = layoutRect.top - m.top - TRIGGER_GAP - VIEWPORT_MARGIN
  // 下方空间不足以放下「一屏能读的 6 行」且上方更宽裕时才向上展开，避免频繁上下跳。
  const shouldOpenUp = spaceBelow < 240 && spaceAbove > spaceBelow
  const availableHeight = shouldOpenUp ? spaceAbove : spaceBelow
  const maxHeight = Math.max(120, Math.min(PREFERRED_HEIGHT, Math.floor(availableHeight)))
  const width = Math.min(Math.max(rect.width, MIN_LISTBOX_WIDTH), viewportWidth - VIEWPORT_MARGIN * 2)
  const left = Math.min(
    Math.max(m.left + VIEWPORT_MARGIN, layoutRect.left),
    m.right - width - VIEWPORT_MARGIN,
  )

  dropdownDirection.value = shouldOpenUp ? 'up' : 'down'
  // 向上展开用 bottom 锚定：内容比 maxHeight 短时仍紧贴触发器，不会留一条空档。
  dropdownStyle.value = shouldOpenUp
    ? {
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(m.bottom - layoutRect.top + TRIGGER_GAP)}px`,
        width: `${Math.round(width)}px`,
        maxHeight: `${maxHeight}px`,
      }
    : {
        left: `${Math.round(left)}px`,
        top: `${Math.round(layoutRect.bottom + TRIGGER_GAP)}px`,
        width: `${Math.round(width)}px`,
        maxHeight: `${maxHeight}px`,
      }
}

function scrollActiveIntoView() {
  const listbox = listboxRef.value
  if (!listbox || activeIndex.value < 0)
    return
  // 不用 scrollIntoView：iOS 上它可能连带滚动可视视口，让整页跳动。
  const option = listbox.querySelector<HTMLElement>(`[data-index="${activeIndex.value}"]`)
  if (!option)
    return
  const top = option.offsetTop
  const bottom = top + option.offsetHeight
  if (top < listbox.scrollTop)
    listbox.scrollTop = top
  else if (bottom > listbox.scrollTop + listbox.clientHeight)
    listbox.scrollTop = bottom - listbox.clientHeight
}

async function toggleDropdown() {
  if (props.disabled)
    return
  if (isOpen.value) {
    isOpen.value = false
    return
  }
  // 先算位置再开：列表层首帧就带着 left/top 渲染，不会先闪在左上角再跳过去。
  updateDropdownPlacement()
  isOpen.value = true
  await nextTick()
  updateDropdownPlacement()
  activeIndex.value = props.options?.findIndex(opt => opt.value === model.value && !opt.disabled) ?? -1
  if (activeIndex.value < 0)
    activeIndex.value = props.options?.findIndex(opt => !opt.disabled) ?? -1
  await nextTick()
  scrollActiveIntoView()
}

function selectOption(value: string | number) {
  model.value = value
  isOpen.value = false
  emit('change', value)
  triggerRef.value?.focus()
}

async function onKeydown(event: KeyboardEvent) {
  if (props.disabled)
    return
  if (event.key === 'Tab') {
    isOpen.value = false
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    isOpen.value = false
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key))
    return
  event.preventDefault()
  if (!isOpen.value) {
    await toggleDropdown()
    if (!['Home', 'End'].includes(event.key))
      return
  }
  const enabled = (props.options || []).map((opt, index) => opt.disabled ? -1 : index).filter(index => index >= 0)
  if (!enabled.length)
    return
  const current = enabled.indexOf(activeIndex.value)
  if (event.key === 'Home') {
    activeIndex.value = enabled[0]!
  }
  else if (event.key === 'End') {
    activeIndex.value = enabled[enabled.length - 1]!
  }
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    activeIndex.value = enabled[(current + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]!
  }
  else {
    const option = props.options?.[activeIndex.value]
    if (option && !option.disabled)
      selectOption(option.value)
  }
  await nextTick()
  scrollActiveIntoView()
}

/**
 * 滚轮兜底：列表层是 fixed 浮层，个别环境（嵌在带 transform 的弹窗、或被父级捕获滚动）里
 * 浏览器不会把它当成滚动容器。这里自己算一次 scrollTop，到头则放行让页面继续滚，避免「滚不动」。
 */
function onWheel(event: WheelEvent) {
  const listbox = listboxRef.value
  if (!listbox)
    return
  const delta = event.deltaY
  if (!delta)
    return
  const atTop = listbox.scrollTop <= 0
  const atBottom = Math.ceil(listbox.scrollTop + listbox.clientHeight) >= listbox.scrollHeight - 1
  if ((delta < 0 && atTop) || (delta > 0 && atBottom))
    return
  event.preventDefault()
  listbox.scrollTop += delta
}

watch(() => props.options, () => {
  if (isOpen.value && (!props.options?.[activeIndex.value] || props.options[activeIndex.value]?.disabled))
    activeIndex.value = props.options?.findIndex(opt => !opt.disabled) ?? -1
}, { deep: true })

watch(() => props.disabled, (disabled) => {
  if (disabled)
    isOpen.value = false
})

function onFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  // iOS Safari 点击选项不会获焦（relatedTarget 为 null），直接关会在 click 前撤掉列表；
  // 外部点击由 document 的 closeDropdown 关闭，Tab 已在 onKeydown 中单独处理。
  if (!next)
    return
  if (!containerRef.value?.contains(next) && !listboxRef.value?.contains(next))
    isOpen.value = false
}

function closeDropdown(e: MouseEvent) {
  const target = e.target as Node
  if (listboxRef.value?.contains(target))
    return
  if (containerRef.value && !containerRef.value.contains(target)) {
    isOpen.value = false
  }
}

function handleViewportChange(event?: Event) {
  if (!isOpen.value)
    return
  // 列表层自身的滚动会冒到这里（capture 监听），别把它当成页面滚动去重算位置。
  if (event && listboxRef.value?.contains(event.target as Node))
    return
  updateDropdownPlacement()
}

let stopVisualViewportWatch: (() => void) | null = null

onMounted(() => {
  document.addEventListener('click', closeDropdown)
  document.addEventListener('scroll', handleViewportChange, true)
  window.addEventListener('resize', handleViewportChange)
  stopVisualViewportWatch = watchVisualViewport(() => handleViewportChange())
})

onUnmounted(() => {
  document.removeEventListener('click', closeDropdown)
  document.removeEventListener('scroll', handleViewportChange, true)
  window.removeEventListener('resize', handleViewportChange)
  stopVisualViewportWatch?.()
})
</script>

<template>
  <div ref="containerRef" class="flex flex-col gap-1.5" @focusout="onFocusout">
    <label v-if="label" :id="`${selectId}-label`" :for="selectId" class="text-sm text-[var(--text-1)] font-medium">
      {{ label }}
    </label>
    <div class="relative">
      <!-- Trigger -->
      <button
        :id="selectId"
        ref="triggerRef"
        type="button"
        role="combobox"
        :disabled="disabled"
        :aria-expanded="isOpen"
        aria-haspopup="listbox"
        :aria-controls="`${selectId}-listbox`"
        :aria-labelledby="label ? `${selectId}-label` : undefined"
        :aria-label="!label ? placeholder || '请选择' : undefined"
        :aria-activedescendant="isOpen && activeIndex >= 0 ? `${selectId}-option-${activeIndex}` : undefined"
        class="base-select-trigger w-full flex cursor-pointer items-center justify-between gap-1.5 border border-[var(--surface-border)] rounded-lg bg-[var(--surface-1)] text-[var(--text-1)] outline-none transition-colors duration-150"
        :class="[
          size === 'sm' ? 'base-select-trigger--sm h-[34px] min-h-[34px] px-2.5 py-1 text-xs' : 'px-3 py-2 text-sm',
          {
            'bg-[var(--surface-2)] text-[var(--text-3)] cursor-not-allowed': disabled,
            'is-open': isOpen,
          },
        ]"
        @keydown="onKeydown"
        @click="toggleDropdown"
      >
        <span class="truncate">{{ selectedLabel }}</span>
        <div
          class="i-carbon-chevron-down shrink-0 text-[var(--text-3)] transition-transform duration-200"
          :class="[size === 'sm' ? 'text-sm' : 'text-lg', { 'rotate-180': isOpen }]"
        />
      </button>

      <!-- Dropdown Menu：挂到 body，避免被弹窗卡片的 overflow-hidden 裁掉 -->
      <Teleport to="body">
        <Transition name="select-popover">
          <div
            v-if="isOpen"
            :id="`${selectId}-listbox`"
            ref="listboxRef"
            role="listbox"
            :aria-label="label || placeholder || '请选择'"
            class="select-listbox glass-panel fixed z-[10100] overflow-y-auto overscroll-contain rounded-lg py-1"
            :style="[dropdownStyle, { transformOrigin: dropdownDirection === 'up' ? 'bottom center' : 'top center' }]"
            @wheel="onWheel"
          >
            <template v-if="options?.length">
              <div
                v-for="(opt, index) in options"
                :id="`${selectId}-option-${index}`"
                :key="opt.value"
                :data-index="index"
                role="option"
                :aria-selected="model === opt.value"
                :aria-disabled="!!opt.disabled"
                class="cursor-pointer px-3 py-2 text-sm transition-colors hover:bg-[var(--surface-2)]"
                :class="{
                  'text-primary font-medium': model === opt.value,
                  'is-active': activeIndex === index,
                  'text-[var(--text-3)] cursor-not-allowed hover:bg-transparent': opt.disabled,
                  'text-[var(--text-1)]': model !== opt.value && !opt.disabled,
                }"
                @mouseenter="!opt.disabled && (activeIndex = index)"
                @click="!opt.disabled && selectOption(opt.value)"
              >
                <slot name="option" :option="opt" :selected="model === opt.value">
                  {{ opt.label }}
                </slot>
              </div>
            </template>
            <div v-else class="px-3 py-2 text-center text-sm text-[var(--text-3)]">
              暂无选项
            </div>
          </div>
        </Transition>
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
.select-listbox {
  /* 触屏上允许原生纵向滑动选项列表，pointerdown 不再 preventDefault 阻断手势 */
  touch-action: pan-y;
  -webkit-overflow-scrolling: touch;
}

.select-popover-enter-active,
.select-popover-leave-active {
  transition:
    transform 100ms ease-out,
    opacity 100ms ease-out;
}
.select-popover-enter-from,
.select-popover-leave-to {
  opacity: 0;
  transform: scale(0.98);
}

.base-select-trigger {
  background: var(--input-bg);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.base-select-trigger:focus-visible,
.base-select-trigger.is-open {
  outline: none;
  border-color: var(--theme-primary);
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--theme-primary) 24%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.32);
}

.is-active {
  outline: none;
  background: color-mix(in srgb, var(--theme-primary) 10%, var(--surface-2));
}

.text-primary {
  background: color-mix(in srgb, var(--theme-primary) 10%, transparent);
  color: var(--theme-primary);
}

.text-primary.is-active {
  outline: none;
  background: color-mix(in srgb, var(--theme-primary) 16%, var(--surface-2));
  color: var(--theme-primary);
}
</style>
