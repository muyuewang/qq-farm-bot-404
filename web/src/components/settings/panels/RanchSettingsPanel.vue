<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import RanchCubPriority from '@/components/settings/RanchCubPriority.vue'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useRanchStore } from '@/stores/ranch'
import {
  isRanchActionActive,
  isRanchFeedStage,
  isRanchGroupOn,
  RANCH_AUTOMATION_DEFAULTS,
  RANCH_AUTOMATION_GROUPS,
  RANCH_AUTOMATION_LIMITS,
  RANCH_AUTOMATION_SWITCHES,
  RANCH_BAG_FALLBACK_OPTIONS,
  RANCH_FEED_STAGE_HINTS,
  RANCH_FEED_STAGE_OPTIONS,
  RANCH_GIANT_BOOK_FALLBACK_OPTIONS,
  RANCH_LAB_COUPON_LIMIT_MAX,
  RANCH_LAB_PLAN_OPTIONS,
  RANCH_STRATEGY_OPTIONS,
  ranchUsesPreferredAnimal,
  setRanchGroupEnabled,
} from '@/utils/ranch'

const props = defineProps<{
  currentAccountId: string | number | null | undefined
  saving: boolean
}>()

const emit = defineEmits<{
  save: [quiet?: boolean]
}>()

const automation = defineModel<any>('automation', { required: true })

const ranchStore = useRanchStore()
const ranchKeys = RANCH_AUTOMATION_SWITCHES.map(item => item.key)

function ensureRanchLegacyDefaults() {
  const auto = automation.value?.automation
  if (!auto)
    return
  // 老账号配置里可能没有牧草阈值字段，补默认值避免输入框空白、保存时被后端校验拒绝。
  if (typeof auto.ranch_grass_threshold_percent !== 'number')
    auto.ranch_grass_threshold_percent = RANCH_AUTOMATION_DEFAULTS.ranch_grass_threshold_percent
  // 罐头时机同样是后加的枚举字段，旧账号缺这两个键时补默认值，避免选择器空白。
  for (const stageKey of ['ranch_feed_normal_stage', 'ranch_feed_organic_stage'] as const) {
    if (!isRanchFeedStage(auto[stageKey]))
      auto[stageKey] = RANCH_AUTOMATION_DEFAULTS[stageKey]
  }
}

onMounted(() => {
  ensureRanchLegacyDefaults()
  // 动物清单是静态配置，只在第一次进入牧场场景时拉一次。
  if (ranchStore.animalOptions.length === 0)
    void ranchStore.fetchAutomationOptions()
})

watch(() => props.currentAccountId, () => {
  ensureRanchLegacyDefaults()
})

watch(() => automation.value?.automation, () => {
  ensureRanchLegacyDefaults()
})

const groupMeta: Record<'own' | 'friend' | 'reward', { icon: string, tone: 'lime' | 'sky' | 'amber' }> = {
  own: { icon: 'i-carbon-home', tone: 'lime' },
  friend: { icon: 'i-carbon-user-multiple', tone: 'sky' },
  reward: { icon: 'i-carbon-gift', tone: 'amber' },
}

const ranchSwitchGroups = computed(() => RANCH_AUTOMATION_GROUPS.map((group) => {
  const items = RANCH_AUTOMATION_SWITCHES.filter(item => item.group === group.key)
  return {
    ...group,
    ...groupMeta[group.key],
    items,
    // 三个分组都读各自独立持久化的总开关，不再由组内子项 all/every 推导。
    allOn: isRanchGroupOn(group.key, automation.value.automation),
    savedCount: items.filter(item => automation.value.automation[item.key] === true).length,
  }
}))

function ranchGroupBadge(group: { allOn: boolean, savedCount: number, items: any[] }) {
  if (group.allOn !== true)
    return `已暂停 · ${group.savedCount} 项`
  return group.savedCount > 0 ? `已开 ${group.savedCount}/${group.items.length} 项` : '未开启'
}

/** 时机说明随选择变化：只给选项名，用户没法判断哪种更省罐头。 */
const feedStageHints = computed(() => {
  const hint = (value: unknown, fallback: 'longest' | 'near_harvest') =>
    (isRanchFeedStage(value) ? RANCH_FEED_STAGE_HINTS[value] : RANCH_FEED_STAGE_HINTS[fallback])
  return {
    normal: hint(automation.value.automation.ranch_feed_normal_stage, 'longest'),
    organic: hint(automation.value.automation.ranch_feed_organic_stage, 'near_harvest'),
  }
})

function setRanchEnabled(enabled: boolean) {
  // 牧场总开关只负责暂停/恢复：不修改任何分组或子项开关，关闭后配置原样保留。
  automation.value.automation.ranch_enabled = enabled
  emit('save', true)
}

function setRanchGroup(group: { key: 'own' | 'friend' | 'reward' }, enabled: boolean) {
  setRanchGroupEnabled(group.key, automation.value.automation, enabled)
  emit('save', true)
}

const ranchEnabledCount = computed(() =>
  ranchKeys.filter(key => isRanchActionActive(key, automation.value.automation)).length,
)

const ranchNeedsPreferred = computed(() => ranchUsesPreferredAnimal(
  automation.value.automation.ranch_strategy,
  automation.value.automation.ranch_bag_fallback,
  automation.value.automation.ranch_giant_book_fallback,
))

function ranchAnimalOptions(kind: string) {
  // 后端会拒绝窝/棚类型不匹配的动物，这里只列对应类型的可选项，避免必然失败的保存。
  return [
    { label: '不指定', value: 0 },
    ...ranchStore.animalOptions.filter(item => item.kind === kind).map(item => ({ label: item.label, value: item.value })),
  ]
}

const ranchCoopOptions = computed(() => ranchAnimalOptions('窝'))
const ranchShedOptions = computed(() => ranchAnimalOptions('棚'))
const ranchLabAnimalOptions = computed(() => ranchStore.animalOptions.filter(item => item.shine))
const ranchLabFixedOptions = computed(() => [
  { label: '请选择可培育的闪耀动物', value: 0 },
  ...ranchLabAnimalOptions.value.map(item => ({ label: item.label, value: item.value })),
])
const ranchLabToggleDisabled = computed(() =>
  props.saving || automation.value.automation.ranch_enabled !== true || automation.value.automation.ranch_own_enabled !== true,
)
const ranchLabControlsDisabled = computed(() =>
  ranchLabToggleDisabled.value || automation.value.automation.ranch_lab_auto !== true,
)
const ranchLabPlanHint = computed(() =>
  RANCH_LAB_PLAN_OPTIONS.find(item => item.value === automation.value.automation.ranch_lab_plan)?.desc
  || RANCH_LAB_PLAN_OPTIONS[0]?.desc
  || '',
)
const ranchLabSelectedIds = computed(() => {
  const saved = automation.value.automation.ranch_lab_animals
  const allIds = ranchLabAnimalOptions.value.map(item => item.value)
  return Array.isArray(saved) && saved.length ? saved.map(Number).filter(id => allIds.includes(id)) : allIds
})
const ranchLabNeedsAnimal = computed(() => automation.value.automation.ranch_lab_plan === 'fixed')

/** 补图鉴模式下至少保留一只参与动物；全选时规范化为空数组（后端语义：全部）。 */
function setRanchLabAnimal(id: number, enabled: boolean) {
  const allIds = ranchLabAnimalOptions.value.map(item => item.value)
  const next = new Set(ranchLabSelectedIds.value)
  if (enabled)
    next.add(id)
  else if (next.size > 1)
    next.delete(id)
  const selected = allIds.filter(value => next.has(value))
  automation.value.automation.ranch_lab_animals = selected.length === allIds.length ? [] : selected
}
</script>

<template>
  <div class="space-y-4">
    <!-- 牧场总览 -->
    <SettingsSection
      id="ranch-overview"
      title="牧场自动化总开关"
      subtitle="管理栏舍养殖、牧草罐头、好友牧场、闪耀实验室与每日奖励"
      icon="i-carbon-wheat"
      tone="lime"
      always-visible
      :active="automation.automation.ranch_enabled === true"
      :badge="automation.automation.ranch_enabled === true ? `生效 ${ranchEnabledCount}/${ranchKeys.length} 项` : '已暂停'"
    >
      <template #extra>
        <BaseSwitch
          aria-label="牧场自动化"
          :model-value="automation.automation.ranch_enabled === true"
          :disabled="saving"
          @update:model-value="setRanchEnabled(!!$event)"
        />
      </template>

      <div
        v-if="automation.automation.ranch_enabled !== true"
        class="border border-amber-200 rounded-lg bg-amber-50/80 p-3 text-xs text-amber-700 leading-5 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300"
      >
        牧场总开关已暂停：下方分组与子项开关会保留原配置但暂不执行，重新打开牧场总开关即可恢复。
      </div>
      <p v-else class="text-xs text-gray-500 leading-5 dark:text-gray-400">
        总开关仅控制牧场模块是否执行，关闭后各分组与子项配置均原样保留。
      </p>
    </SettingsSection>

    <!-- 牧草与巡查节奏 -->
    <SettingsSection
      id="ranch-rhythm"
      title="巡查节奏与牧草"
      subtitle="配置牧场巡查周期、牧草自动补充阈值与罐头使用时机"
      icon="i-carbon-time"
      tone="green"
      collapsible
      default-collapsed
      always-visible
      :badge="`每 ${automation.automation.ranch_check_minutes ?? 10} 分钟`"
    >
      <div class="space-y-4">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseInput
            v-model.number="automation.automation.ranch_check_minutes"
            label="牧场巡查间隔（分钟）"
            type="number"
            :min="RANCH_AUTOMATION_LIMITS.checkMinutes.min"
            :max="RANCH_AUTOMATION_LIMITS.checkMinutes.max"
          />
          <BaseInput
            v-model.number="automation.automation.ranch_grass_threshold_percent"
            label="牧草余量不超过（%）时补充"
            type="number"
            :min="RANCH_AUTOMATION_LIMITS.grassThresholdPercent.min"
            :max="RANCH_AUTOMATION_LIMITS.grassThresholdPercent.max"
            :disabled="!automation.automation.ranch_grass"
          />
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          巡查间隔只接受 1–60 的整数分钟，动物成熟或设施升级更早完成时后台会提前唤醒。牧草阈值只接受 1–100 的整数百分比，需先开启「自动补充牧草」。
        </p>

        <div
          v-if="automation.automation.ranch_feed_normal === true || automation.automation.ranch_feed_organic === true"
          class="border-t border-gray-100 pt-3.5 space-y-3 dark:border-gray-700/70"
        >
          <div class="text-sm text-gray-700 font-medium dark:text-gray-300">
            罐头使用时机
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div v-if="automation.automation.ranch_feed_normal === true" class="space-y-1">
              <BaseSelect
                v-model="automation.automation.ranch_feed_normal_stage"
                label="普通罐头使用时机"
                :options="RANCH_FEED_STAGE_OPTIONS"
              />
              <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
                {{ feedStageHints.normal }}
              </p>
            </div>
            <div v-if="automation.automation.ranch_feed_organic === true" class="space-y-1">
              <BaseSelect
                v-model="automation.automation.ranch_feed_organic_stage"
                label="有机罐头使用时机"
                :options="RANCH_FEED_STAGE_OPTIONS"
              />
              <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
                {{ feedStageHints.organic }}
              </p>
            </div>
          </div>
          <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
            没有动物符合所选时机时整轮跳过并记录原因，不会退回到「随便喂一只」。
          </p>
        </div>
      </div>
    </SettingsSection>

    <!-- 三组动作开关：自家牧场 / 好友牧场 / 每日奖励 -->
    <SettingsSection
      v-for="group in ranchSwitchGroups"
      :id="`ranch-group-${group.key}`"
      :key="group.key"
      :title="group.title"
      :subtitle="group.detail"
      :icon="group.icon"
      :tone="group.tone"
      collapsible
      default-collapsed
      :active="automation.automation.ranch_enabled === true && group.allOn === true && group.savedCount > 0"
      :badge="ranchGroupBadge(group)"
    >
      <template #extra>
        <span
          v-if="group.allOn !== true"
          class="hidden rounded-full bg-amber-100 px-2.5 py-0.5 text-xs text-amber-700 sm:inline-block dark:bg-amber-900/40 dark:text-amber-300"
        >
          已暂停 · 保留 {{ group.savedCount }} 项配置
        </span>
        <BaseSwitch
          :aria-label="`${group.title}总开关`"
          :model-value="group.allOn"
          :disabled="saving || automation.automation.ranch_enabled !== true"
          @update:model-value="setRanchGroup(group, !!$event)"
        />
      </template>

      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-x-6 gap-y-0.5 divide-y divide-gray-100 md:grid-cols-2 md:divide-y-0 dark:divide-gray-700/60">
          <div
            v-for="setting in group.items"
            :key="setting.key"
            class="min-w-0 flex items-center justify-between gap-4 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35"
            :class="{ 'opacity-60': group.allOn !== true || automation.automation.ranch_enabled !== true }"
          >
            <div class="min-w-0">
              <div :id="`ranch-setting-${setting.key}`" class="text-sm text-gray-800 font-medium leading-5 dark:text-gray-200">
                {{ setting.label }}
              </div>
              <p class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
                {{ setting.desc }}
              </p>
            </div>
            <BaseSwitch
              v-model="automation.automation[setting.key]"
              class="shrink-0"
              :disabled="saving || group.allOn !== true || automation.automation.ranch_enabled !== true"
              :aria-labelledby="`ranch-setting-${setting.key}`"
            />
          </div>
        </div>

        <p v-if="group.allOn === true" class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          「{{ group.title }}」总开关只控制本组是否执行；单独关闭任意子项不会影响总开关，子项配置独立保存。
        </p>
        <p v-else class="text-xs text-amber-600 leading-5 dark:text-amber-400">
          「{{ group.title }}」总开关关闭时，下方子项保留已勾选配置但暂不执行；重新打开总开关即可恢复，单独关闭子项也不会自动关闭总开关。
        </p>
        <p v-if="group.key === 'friend'" class="text-xs text-amber-600 leading-5 dark:text-amber-400">
          好友动作会真实进入好友牧场并在对方牧场内操作，抚摸与放蚊子受每日次数限制；后台每轮巡查最多拜访三位好友。
          每日抚摸按好友牧场等级从高到低依次进行，前一位没有可抚摸的动物或次数用完后自动顺延到下一位，次日零点（北京时间）重新从最高等级的好友开始。
        </p>
      </div>
    </SettingsSection>

    <!-- 闪耀实验室：自动培育闪耀幼崽（均衡横向子区块，无大片空白） -->
    <SettingsSection
      id="ranch-lab"
      title="自动培育闪耀幼崽"
      subtitle="目标：把选中的动物五色都培育到极曜。色系和档位要成熟收获后才揭晓，结果是随机的"
      icon="i-carbon-chemistry"
      tone="violet"
      collapsible
      default-collapsed
      :active="automation.automation.ranch_enabled === true && automation.automation.ranch_own_enabled === true && automation.automation.ranch_lab_auto === true"
      :badge="automation.automation.ranch_lab_auto === true ? (automation.automation.ranch_enabled === true && automation.automation.ranch_own_enabled === true ? 'Beta · 已开启' : 'Beta · 已暂停') : 'Beta · 未开启'"
    >
      <template #extra>
        <BaseSwitch
          v-model="automation.automation.ranch_lab_auto"
          aria-label="自动培育闪耀幼崽"
          :disabled="ranchLabToggleDisabled"
        />
      </template>

      <div class="space-y-4">
        <div
          v-if="automation.automation.ranch_lab_auto !== true"
          class="border border-gray-200 rounded-lg bg-gray-50/80 px-3 py-2 text-xs text-gray-600 leading-5 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300"
        >
          当前未开启自动培育闪耀幼崽，打开右上角开关（或「自家牧场」中的同名开关）后生效。
        </div>
        <div class="border border-amber-200 rounded-lg bg-amber-50/80 px-3 py-2 text-xs text-amber-700 leading-5 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300">
          Beta 功能，仍需进一步测试。建议先观察几轮培育和放养结果，并确认松果、点券、金券消耗符合预期。
        </div>

        <!-- 子区块 1：培育方式区 -->
        <div class="border-t border-gray-100 pt-3.5 space-y-3.5 dark:border-gray-700/60">
          <div class="text-xs text-gray-600 font-semibold tracking-wide dark:text-gray-300">
            培育方式
          </div>

          <div
            class="grid grid-cols-1 gap-3"
            :class="ranchLabNeedsAnimal ? 'sm:grid-cols-2' : ''"
          >
            <div class="space-y-1">
              <BaseSelect
                v-model="automation.automation.ranch_lab_plan"
                label="怎么培育"
                :options="RANCH_LAB_PLAN_OPTIONS"
                :disabled="ranchLabControlsDisabled"
              />
              <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
                {{ ranchLabPlanHint }}
              </p>
            </div>

            <div v-if="ranchLabNeedsAnimal" class="space-y-1">
              <BaseSelect
                v-model="automation.automation.ranch_lab_animal"
                label="固定培育的动物"
                placeholder="请选择可培育的闪耀动物"
                :options="ranchLabFixedOptions"
                :disabled="ranchLabControlsDisabled"
              />
              <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
                一直培育这只，直到本周次数用完或材料不足；不看图鉴目标。未选择或尚未解锁时不培育。
              </p>
            </div>
          </div>

          <div v-if="automation.automation.ranch_lab_plan === 'illustrated'" class="border-t border-gray-100 pt-3 space-y-2 dark:border-gray-700/60">
            <div class="text-xs text-gray-700 font-medium dark:text-gray-300">
              培育哪些动物
            </div>
            <div v-if="ranchLabAnimalOptions.length" class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              <div
                v-for="animal in ranchLabAnimalOptions"
                :key="animal.value"
                class="min-w-0 flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35"
              >
                <div class="min-w-0">
                  <div class="truncate text-sm text-gray-800 font-medium dark:text-gray-200">
                    {{ animal.label }}
                  </div>
                  <div class="text-xs text-gray-500 dark:text-gray-400">
                    {{ ranchLabSelectedIds.includes(animal.value) ? '会培育' : '不培育' }}
                  </div>
                </div>
                <BaseSwitch
                  :model-value="ranchLabSelectedIds.includes(animal.value)"
                  class="shrink-0"
                  :disabled="ranchLabControlsDisabled || (ranchLabSelectedIds.includes(animal.value) && ranchLabSelectedIds.length <= 1)"
                  :aria-label="`是否培育：${animal.label}`"
                  @update:model-value="setRanchLabAnimal(animal.value, !!$event)"
                />
              </div>
            </div>
            <p v-else class="text-xs text-amber-600 leading-5 dark:text-amber-400">
              动物清单未加载成功，暂无法选择；请刷新或重新打开牧场设置。
            </p>
            <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
              至少留一只。全部勾选就是 4 只都培育；没解锁的会等解锁后再继续。勾选的动物五色都极曜后，自动培育才会停止。
            </p>
          </div>
        </div>

        <!-- 子区块 2：点券消耗区（独立铺满横条子区块） -->
        <div class="border-t border-gray-100 pt-3.5 space-y-3 dark:border-gray-700/60">
          <div class="flex flex-wrap items-start justify-between gap-4 rounded-lg px-2.5 py-2 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/35">
            <div class="min-w-0 flex-1">
              <div class="text-sm text-gray-800 font-medium leading-5 dark:text-gray-200">
                松果用完后允许用点券
              </div>
              <p class="mt-0.5 text-xs text-gray-500 leading-5 dark:text-gray-400">
                每周一、周五刷新。每次先用松果（1000 个）；松果次数用完后，打开这里才会用点券（30 点券）。每次培育还要扣金券，不花钻石。
              </p>
            </div>
            <BaseSwitch
              v-model="automation.automation.ranch_lab_allow_coupon"
              class="shrink-0"
              :disabled="ranchLabControlsDisabled"
              aria-label="松果用完后允许用点券"
            />
          </div>

          <div class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <BaseInput
              v-model.number="automation.automation.ranch_lab_coupon_limit"
              label="每周最多用点券几次"
              type="number"
              :min="0"
              :max="RANCH_LAB_COUPON_LIMIT_MAX"
              step="1"
              :disabled="ranchLabControlsDisabled || automation.automation.ranch_lab_allow_coupon !== true"
            />
            <p class="pb-1 text-xs text-gray-500 leading-5 dark:text-gray-400">
              填 0 等于不用点券；最多填 3。
            </p>
          </div>
        </div>

        <div class="border-t border-gray-100 pt-3 text-xs text-gray-500 leading-5 space-y-1 dark:border-gray-700/60 dark:text-gray-400">
          <p v-if="automation.automation.ranch_lab_plan === 'illustrated'">
            • 怎么选：每次培育后重新看图鉴，优先选离极曜最远的那只；一样远时先选便宜的。
          </p>
          <p>
            • 什么时候停：已选动物五色全极曜就停；次数用完就等下次刷新再继续；重启不会丢进度。改了方案、动物或点券设置会马上按新设置重新判断。
          </p>
          <p>
            • 怎么更新图鉴：闪耀幼崽要放养、成熟并收获后才会记录；建议同时开启「自动放养闪耀幼崽」和「自动收获」。
          </p>
          <p>
            • 和补栏的关系：开启自动放养后，闪耀幼崽先占空位，普通补栏（包括巨大图鉴）会让路；关闭时旧的「按背包库存」仍可能放养闪耀幼崽。
          </p>
        </div>
      </div>
    </SettingsSection>

    <!-- 补栏与商店策略 -->
    <SettingsSection
      v-if="automation.automation.ranch_buy === true"
      id="ranch-buy"
      title="补栏与商店策略"
      subtitle="仅在「自动购买幼崽」开启时参与选品；选定动物后先放养背包里的同种幼崽，缺额再在商店购买"
      icon="i-carbon-store"
      tone="amber"
      collapsible
      default-collapsed
      :active="automation.automation.ranch_enabled === true && automation.automation.ranch_own_enabled === true"
      :badge="automation.automation.ranch_enabled === true && automation.automation.ranch_own_enabled === true ? '生效中' : '已暂停'"
    >
      <div class="space-y-3">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseSelect v-model="automation.automation.ranch_strategy" label="养殖策略" :options="RANCH_STRATEGY_OPTIONS" />
          <BaseSelect v-if="automation.automation.ranch_strategy === 'bag_priority'" v-model="automation.automation.ranch_bag_fallback" label="背包缺货时回退" :options="RANCH_BAG_FALLBACK_OPTIONS" />
          <BaseSelect v-else-if="automation.automation.ranch_strategy === 'giant_book'" v-model="automation.automation.ranch_giant_book_fallback" label="没有可用目标时回退" :options="RANCH_GIANT_BOOK_FALLBACK_OPTIONS" />
        </div>
        <p v-if="automation.automation.ranch_strategy === 'giant_book'" class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          以巨大图鉴显示“巨无霸”为完成标志；窝、棚分别按图鉴顺序推进，只补空位、不替换已有动物。图鉴读取失败时本轮不执行自动补栏。
        </p>
        <div v-if="ranchNeedsPreferred" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <BaseSelect v-model="automation.automation.ranch_coop_animal" label="窝指定动物" :options="ranchCoopOptions" />
          <BaseSelect v-model="automation.automation.ranch_shed_animal" label="棚指定动物" :options="ranchShedOptions" />
        </div>
        <p v-if="ranchNeedsPreferred && ranchStore.animalOptions.length === 0" class="text-xs text-amber-600 leading-5 dark:text-amber-400">
          动物清单未加载成功，当前只能保留「不指定」；保存时后端仍会按官方配置校验窝与棚的适用范围。
        </p>
        <!-- 背包优先策略下放养顺序由这份清单决定；原先只在独立策略页提供，菜单合并后收敛到这里。 -->
        <div v-if="automation.automation.ranch_strategy === 'bag_priority'" class="border-t border-gray-100 pt-3 dark:border-gray-700/60">
          <RanchCubPriority
            v-model="automation.automation"
            :account-id="String(currentAccountId || '')"
          />
        </div>
        <p class="text-xs text-gray-500 leading-5 dark:text-gray-400">
          补栏、升级与购买牧草只花费金券；报价里出现其他消耗品时后端会跳过本次操作，不会产生钻石消费。
        </p>
      </div>
    </SettingsSection>
  </div>
</template>
