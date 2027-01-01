<script setup lang="ts">
import type { PushMessageFormat } from '@/utils/push-channels'

defineProps<{
  format: PushMessageFormat
}>()

const previewTitle = '测试账号已下线'
const previewTime = '2027-01-01 16:20:33'
const previewReason = '被踢下线：登录态失效'
const previewFields = [
  { label: '下线时间', value: previewTime },
  { label: '下线原因', value: previewReason },
]
const previewParagraph = '建议尽快重新登录并检查网络'
const previewText = `下线时间：${previewTime}\n下线原因：${previewReason}\n${previewParagraph}`
</script>

<template>
  <section class="rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-900/40" aria-label="样式预览">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-gray-600 font-medium dark:text-gray-300">样式预览</span>
      <span class="text-[11px] text-gray-400">示例内容，仅用于查看排版</span>
    </div>

    <div v-if="format === 'text'" class="rounded-md border border-gray-200 bg-white px-3 py-2.5 text-[var(--text-1)] shadow-sm">
      <div class="text-sm font-semibold">
        {{ previewTitle }}
      </div>
      <div class="mt-1 whitespace-pre-wrap text-[13px] leading-6">
        {{ previewText }}
      </div>
    </div>

    <div v-else-if="format === 'markdown'" class="rounded-md border border-gray-200 bg-white px-3 py-2.5 text-[var(--text-1)] shadow-sm">
      <div class="text-base font-bold">
        {{ previewTitle }}
      </div>
      <div class="mt-1.5 space-y-1 text-[13px] leading-6">
        <p v-for="field in previewFields" :key="field.label" class="m-0">
          <strong>{{ field.label }}：</strong>{{ field.value }}
        </p>
        <p class="m-0">
          {{ previewParagraph }}
        </p>
      </div>
    </div>

    <div v-else-if="format === 'html'" class="rounded-md border border-gray-200 bg-white px-3 py-2.5 text-[var(--text-1)] shadow-sm">
      <div class="text-sm font-semibold">
        {{ previewTitle }}
      </div>
      <div class="mt-2 border-[#2563eb] border-l-4 rounded-[10px] bg-[#f8fafc] px-3 py-2.5 text-[#1e293b]">
        <p v-for="field in previewFields" :key="field.label" class="m-0 mb-1 text-[13px] leading-6">
          <strong>{{ field.label }}：</strong>{{ field.value }}
        </p>
        <p class="m-0 text-[13px] leading-6">
          {{ previewParagraph }}
        </p>
      </div>
    </div>

    <div v-else class="overflow-hidden rounded-xl bg-slate-900 text-white shadow-md">
      <div class="bg-gradient-to-r from-slate-800 to-emerald-900 px-3 py-2.5">
        <div class="flex items-center gap-1.5 text-[11px] text-slate-200">
          <span class="h-1.5 w-1.5 rounded-full bg-red-400" />
          已离线
        </div>
        <div class="mt-1 text-sm font-semibold">
          {{ previewTitle }}
        </div>
      </div>
      <div class="space-y-1.5 px-3 py-2.5 text-[13px] leading-6">
        <div v-for="field in previewFields" :key="field.label">
          <div class="text-[11px] text-slate-400">
            {{ field.label }}
          </div>
          <div class="text-amber-200 font-medium">
            {{ field.value }}
          </div>
        </div>
        <div class="text-slate-300">
          {{ previewParagraph }}
        </div>
      </div>
    </div>

    <p class="mt-2 text-[11px] text-gray-400">
      实际显示效果以各推送渠道客户端为准。
    </p>
  </section>
</template>
