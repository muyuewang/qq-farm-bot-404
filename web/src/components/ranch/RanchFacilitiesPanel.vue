<script setup lang="ts">
import type { RanchFacility, RanchRequest, RanchState } from '@/utils/ranch'
import { computed, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { formatQuantity, formatSeconds, grassRoom, itemListLine } from '@/utils/ranch'

const props = defineProps<{ state: RanchState | null }>()

const emit = defineEmits<{ request: [payload: RanchRequest] }>()

const grassInputs = ref<Record<string, string>>({})

/** 沙漏（1006）剩余秒数；未下发时为 null，此时不显示加速入口。 */
const hourglass = computed(() => props.state?.hourglassSeconds ?? null)

function facilities() {
  return props.state?.facilities || []
}

function grassDefault(facility: RanchFacility) {
  const room = grassRoom(facility)
  return room > 0n ? String(room) : '0'
}

function grassCount(facility: RanchFacility) {
  return grassInputs.value[facility.id] ?? grassDefault(facility)
}

/** 模板里不写 BigInt 字面量，判空与上限都从这里出。 */
function roomText(facility: RanchFacility) {
  return grassRoom(facility).toString()
}

function canAddGrass(facility: RanchFacility) {
  return grassRoom(facility) > 0n
}

function requestGrass(facility: RanchFacility) {
  const count = Number(grassCount(facility))
  emit('request', {
    action: 'addGrass',
    input: { facilityId: facility.id, count: Number.isFinite(count) && count > 0 ? count : 0 },
    title: `补充牧草：${facility.name}`,
    note: '消耗背包里的牧草，容量不足或数量超限时服务端会直接拒绝。',
  })
}

function requestUpgrade(facility: RanchFacility) {
  emit('request', {
    action: 'upgrade',
    input: { facilityId: facility.id },
    title: `升级${facility.name}至 Lv.${facility.next?.level ?? '?'}`,
    note: `升级耗时 ${formatSeconds(facility.next?.durationSec ?? 0)}，完成后需再点「完成升级」领取。`,
  })
}

function requestComplete(facility: RanchFacility) {
  emit('request', {
    action: 'completeUpgrade',
    input: { facilityId: facility.id },
    title: `完成升级：${facility.name}`,
  })
}

/**
 * 沙漏加速：扣的是沙漏秒数，减的是升级剩余时间。
 *
 * 取「沙漏存量」与「升级剩余」的较小值：超过剩余时间的那部分服务端会拒绝或截断，
 * 让用户自己填一个更小的值没有意义。加速不走直投，仍要经过报价确认。
 */
function requestSpeedUp(facility: RanchFacility) {
  const remaining = facility.upgradeCountdown ?? 0
  const seconds = Math.min(hourglass.value ?? 0, remaining)
  if (seconds <= 0)
    return
  emit('request', {
    action: 'speedUpUpgrade',
    input: { facilityId: facility.id, seconds },
    title: `沙漏加速：${facility.name}`,
    note: `将消耗 ${formatSeconds(seconds)}沙漏，把升级剩余时间直接缩短同样时长。`,
  })
}

/**
 * 一级棚不是升级出来的：服务端下发 state=3 的实例，必须单独发激活请求。
 * 这一步免费但会改变账号状态，所以做成显式确认，不走自动流程。
 */
function requestActivate(facility: RanchFacility) {
  const isLab = Number(facility.moduleType) === 10
  emit('request', {
    action: isLab ? 'activateFacility' : 'activateShed',
    input: { facilityId: facility.id },
    title: `解锁${facility.name}`,
    note: isLab ? '解锁本身不消耗资源，解锁后可查看培育次数与可培育动物。' : '解锁本身不消耗资源，解锁后该棚才可放养动物、补充牧草与升级。',
  })
}

/** 后端判据：upgrade_state 为 2 视为完成待领取，其余值只有到点后才允许完成。 */
function completable(facility: RanchFacility) {
  if (!facility.upgradeState)
    return false
  return facility.upgradeState === 2 || facility.upgradeCountdown === 0
}

/**
 * 未激活设施的容量多半是 0、feed 也是 null，此时展示升级与投喂入口只会让人点了必失败。
 * 配置里查不到「几级解锁」的条件，所以不写死等级，只说明当前未开放。
 */
function lockedText(facility: RanchFacility) {
  return `该${facility.name}尚未开放（服务端状态码 ${facility.state}），开放后可补充牧草与升级。`
}

/** 待激活的一级棚单独说明，避免和「等级不足未开放」混为一谈。 */
function pendingText(facility: RanchFacility) {
  return Number(facility.moduleType) === 10
    ? `牧场已下发该${facility.name}，解锁后可查看培育信息。`
    : `牧场已下发该${facility.name}，解锁后即可放养动物。`
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!facilities().length" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
      暂未读取到牧场设施。
    </div>

    <div
      v-for="facility in facilities()"
      :key="facility.id"
      class="border border-gray-200 rounded-xl bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="text-sm font-semibold">{{ facility.name }}</span>
          <span class="rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Lv.{{ facility.level }}</span>
          <span v-if="!facility.active" class="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500 dark:bg-gray-900/40">状态码 {{ facility.state }}</span>
        </div>
        <div class="text-xs text-gray-500">
          容量 {{ formatQuantity(facility.capacity) }}
        </div>
      </div>

      <!-- 待解锁：一级棚由服务端下发后需要单独激活，给一个显式入口 -->
      <div
        v-if="!facility.active && facility.canActivate"
        class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
      >
        <span>{{ pendingText(facility) }}</span>
        <BaseButton variant="primary" size="sm" @click="requestActivate(facility)">
          解锁
        </BaseButton>
      </div>

      <!-- 未开放：只给状态说明，不渲染任何写操作入口 -->
      <p v-else-if="!facility.active" class="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500 leading-5 dark:bg-gray-900/40 dark:text-gray-400">
        {{ lockedText(facility) }}
      </p>

      <!-- 牧草机 -->
      <div v-if="facility.isGrassMachine && facility.active" class="mt-3 space-y-3">
        <div class="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
          <div class="rounded-lg bg-gray-50 px-2 py-2 dark:bg-gray-900/40">
            <p class="text-gray-500">
              机内牧草
            </p>
            <p class="mt-1 font-medium">
              {{ formatQuantity(facility.feed?.count) }} / {{ formatQuantity(facility.capacity) }}
            </p>
          </div>
          <div class="rounded-lg bg-gray-50 px-2 py-2 dark:bg-gray-900/40">
            <p class="text-gray-500">
              可继续装入
            </p>
            <p class="mt-1 font-medium">
              {{ formatQuantity(roomText(facility)) }}
            </p>
          </div>
          <div class="rounded-lg bg-gray-50 px-2 py-2 dark:bg-gray-900/40">
            <p class="text-gray-500">
              机内剩余时长
            </p>
            <p class="mt-1 font-medium">
              {{ formatSeconds(facility.feed?.remainingSec) }}
            </p>
          </div>
        </div>
        <p class="text-[12px] text-gray-500">
          消耗速率 {{ facility.feed?.consumeRate ?? '—' }}、投喂状态码 {{ facility.feed?.status ?? '—' }}：服务端未提供单位与取值释义，此处原样展示。
        </p>
        <div class="flex flex-wrap items-end gap-2">
          <BaseInput
            v-model="grassInputs[facility.id]"
            type="number"
            label="补充数量"
            class="w-32"
            :min="0"
            :max="roomText(facility)"
            :placeholder="grassDefault(facility)"
          />
          <BaseButton variant="primary" size="sm" :disabled="!canAddGrass(facility)" @click="requestGrass(facility)">
            补充牧草
          </BaseButton>
        </div>
      </div>

      <!-- 升级信息 -->
      <div v-if="facility.active && facility.next" class="mt-3 border-t border-gray-100 pt-3 dark:border-gray-700">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-gray-600 dark:text-gray-300">
            下一级 Lv.{{ facility.next.level }} · 容量 {{ facility.next.capacity }} · 耗时 {{ formatSeconds(facility.next.durationSec) }}
            <span v-if="facility.next.requiredLevel !== null"> · 需牧场等级 {{ facility.next.requiredLevel }}</span>
          </div>
          <BaseButton variant="secondary" size="sm" :disabled="!facility.next.available" :title="facility.next.available ? '' : '等级不足或正在升级'" @click="requestUpgrade(facility)">
            升级
          </BaseButton>
        </div>
        <p v-if="facility.next.costs.length" class="mt-1 text-[12px] text-gray-500">
          升级消耗：{{ itemListLine(facility.next.costs) }}
        </p>
        <p v-else-if="facility.next.available" class="mt-1 text-[12px] text-amber-600">
          后端未确认升级费用，报价阶段仍会给出实际消耗。
        </p>
      </div>

      <div v-if="facility.active && facility.upgradeState" class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
        <span>
          {{ completable(facility) ? '升级已完成，等待领取' : `升级中，约 ${formatSeconds(facility.upgradeCountdown)} 后完成` }}
          <span v-if="!completable(facility) && hourglass !== null"> · 沙漏 {{ formatSeconds(hourglass) }}</span>
        </span>
        <div class="flex flex-wrap items-center gap-2">
          <!-- 升级还在跑的时候才给加速；已经到点就直接完成，不必再花沙漏。 -->
          <BaseButton
            v-if="!completable(facility) && hourglass !== null"
            variant="secondary"
            size="sm"
            :disabled="hourglass <= 0"
            :title="hourglass > 0 ? '用沙漏缩短本次升级剩余时间' : '沙漏不足'"
            @click="requestSpeedUp(facility)"
          >
            沙漏加速
          </BaseButton>
          <BaseButton variant="primary" size="sm" :disabled="!completable(facility)" @click="requestComplete(facility)">
            完成升级
          </BaseButton>
        </div>
      </div>
    </div>
  </div>
</template>
