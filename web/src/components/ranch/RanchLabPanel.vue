<script setup lang="ts">
import type { RanchFacility, RanchRequest, RanchState } from '@/utils/ranch'
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

const props = defineProps<{ state: RanchState | null }>()
const emit = defineEmits<{ request: [payload: RanchRequest], refresh: [] }>()

const labFacility = computed<RanchFacility | null>(() => (props.state?.facilities || [])
  .find(facility => Number(facility.moduleType) === 10) || null)
const lab = computed(() => props.state?.lab || null)
const animals = computed(() => lab.value?.animals || [])
const labAuto = computed(() => lab.value?.auto || null)
const labAutoPlanText = computed(() => labAuto.value?.plan === 'fixed'
  ? '固定培育指定动物'
  : '补全极曜图鉴 · 已选动物五色全部达到极曜后休眠')
const labAutoNextText = computed(() => {
  const time = Number(labAuto.value?.pausedUntilMs) || 0
  return time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '—'
})

const resetText = computed(() => {
  const time = Number(lab.value?.resetTimeMs) || 0
  if (!time)
    return '—'
  return new Date(time).toLocaleString('zh-CN', { hour12: false })
})

function unlock() {
  if (!labFacility.value)
    return
  emit('request', {
    action: 'activateFacility',
    input: { facilityId: labFacility.value.id },
    title: `解锁${labFacility.value.name}`,
    note: '解锁本身不消耗资源，解锁后可查看培育次数与可培育动物。',
  })
}

function research(animal: any) {
  emit('request', {
    action: 'research',
    input: { animalId: animal.id },
    title: `培育${animal.name}`,
    note: `获得${animal.shineName || '闪耀幼崽'} ×1，并消耗本次培育费用与一次本周培育次数。`,
  })
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <span class="inline-grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-emerald-50 text-xl text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">
          <span class="i-carbon-chemistry" />
        </span>
        <div class="min-w-0">
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ labFacility?.name || lab?.facilityName || '动物培育所' }}
          </div>
          <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            {{ labFacility?.description || lab?.description || '消耗松果等材料研究闪耀幼崽' }}
          </div>
        </div>
      </div>
      <BaseButton variant="secondary" size="sm" @click="$emit('refresh')">
        刷新
      </BaseButton>
    </div>

    <section
      v-if="labAuto?.configured"
      class="flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
      :class="labAuto.status === 'goal_complete'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/25 dark:text-emerald-300'
        : labAuto.status === 'waiting_reset' || labAuto.status === 'inactive'
          ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/25 dark:text-amber-300'
          : 'border-gray-200 bg-white text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200'"
    >
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2 font-medium">
          <span>自动培育：{{ labAuto.label }}</span>
          <span class="rounded-full bg-amber-100 px-2 py-0.5 text-[0.6875rem] text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">Beta · 仍需进一步测试</span>
        </div>
        <p v-if="labAuto.status === 'goal_complete'" class="mt-1 text-xs leading-5">
          目标已完成/休眠：已选闪耀动物五色全部极曜，已停止自动培育，也不再查询闪耀图鉴与培育所。切换方案、修改参与动物或点券设置后会重新评估。
        </p>
        <p v-else-if="labAuto.status === 'inactive'" class="mt-1 text-xs leading-5">
          动物培育所尚未解锁或激活（牧场 26 级开放），已暂停查询培育所与闪耀图鉴；下次检查 {{ labAutoNextText }}，激活培育所或修改配置后会自动恢复。
        </p>
        <p v-else-if="labAuto.status === 'waiting_reset'" class="mt-1 text-xs leading-5">
          次数已用完，已暂停查询培育所与闪耀图鉴；下次检查 {{ labAutoNextText }}（含每账号 1~15 分钟随机延迟）。
        </p>
        <p v-else class="mt-1 text-xs leading-5">
          {{ labAutoPlanText }} · {{ labAuto.allowCoupon ? `允许点券培育（每周最多 ${labAuto.couponLimit} 次）` : '仅使用松果培育' }}
        </p>
      </div>
    </section>

    <div v-if="!labFacility && !lab" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      尚未找到动物培育所，请在牧场中解锁后再查看。
    </div>

    <section
      v-else-if="labFacility && !labFacility.active"
      class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
    >
      <div class="min-w-0">
        <h3 class="text-base text-gray-900 font-semibold dark:text-gray-100">
          {{ labFacility.name }}
        </h3>
        <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {{ labFacility.description || '消耗松果等材料研究闪耀幼崽' }}
        </p>
        <p v-if="!labFacility.canActivate" class="mt-2 text-xs text-amber-600 dark:text-amber-400">
          当前状态暂不可解锁，请先在游戏内确认。
        </p>
      </div>
      <BaseButton variant="primary" :disabled="!labFacility.canActivate" @click="unlock">
        解锁{{ labFacility.name }}
      </BaseButton>
    </section>

    <template v-else>
      <div class="grid gap-3 sm:grid-cols-3">
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            剩余培育次数
          </div>
          <div class="mt-1 text-2xl text-gray-900 font-bold dark:text-gray-100">
            {{ lab?.remaining ?? 0 }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            松果 / 点券次数
          </div>
          <div class="mt-1 text-lg text-gray-900 font-semibold dark:text-gray-100">
            {{ lab?.freeRemaining ?? 0 }}/{{ lab?.freeTotal ?? 0 }} · {{ lab?.paidRemaining ?? 0 }}/{{ lab?.paidTotal ?? 0 }}
          </div>
          <div v-if="(lab?.paidRemaining ?? 0) > 0" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            点券单价 {{ lab?.paidPrice ?? 30 }}
          </div>
        </div>
        <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            培育次数重置时间
          </div>
          <div class="mt-1 text-lg text-gray-900 font-semibold dark:text-gray-100">
            {{ resetText }}
          </div>
        </div>
      </div>

      <section class="space-y-3">
        <div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            可培育动物
          </div>
          <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
            {{ animals.length }} 种闪耀幼崽
          </div>
        </div>
        <div v-if="animals.length === 0" class="border border-gray-200 rounded-lg border-dashed px-6 py-8 text-center text-sm text-gray-500 dark:border-gray-700">
          暂无可培育动物信息。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <article
            v-for="animal in animals"
            :key="animal.id"
            class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
          >
            <div class="flex items-center gap-3">
              <img v-if="animal.image" :src="animal.image" :alt="animal.shineName" class="h-14 w-14 shrink-0 object-contain">
              <div class="min-w-0">
                <h3 class="truncate text-base text-gray-900 font-semibold dark:text-gray-100">
                  {{ animal.name }}
                  <small v-if="animal.layer" class="ml-1 rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 font-normal dark:bg-emerald-900/30 dark:text-emerald-200">
                    {{ animal.layer }}品
                  </small>
                </h3>
                <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  {{ animal.shineName }}
                </div>
              </div>
            </div>
            <p class="mt-3 text-xs text-gray-500 leading-5 dark:text-gray-400">
              {{ animal.description }}
            </p>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-gray-700">
              <div v-if="animal.costItems?.length" class="flex min-w-0 flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <span v-for="cost in animal.costItems" :key="cost.id" class="inline-flex items-center gap-1">
                  <img v-if="cost.image" :src="cost.image" :alt="cost.name" class="h-5 w-5 object-contain">
                  {{ cost.name }} ×{{ cost.count }}
                </span>
              </div>
              <span v-else class="text-xs text-gray-500 dark:text-gray-400">本周次数已用完</span>
              <BaseButton
                variant="primary"
                size="sm"
                class="shrink-0"
                :disabled="(lab?.remaining ?? 0) <= 0 || !animal.costItems?.length"
                @click="research(animal)"
              >
                培育
              </BaseButton>
            </div>
          </article>
        </div>
      </section>

      <p class="text-xs text-gray-500 dark:text-gray-400">
        培育获得的闪耀幼崽会进入仓库；放养后成熟收获时触发闪耀变异，可在牧场「装扮」中放置获得光环加成。
      </p>
    </template>
  </div>
</template>
