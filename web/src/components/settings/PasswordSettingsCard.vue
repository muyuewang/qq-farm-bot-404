<script setup lang="ts">
import { useStorage } from '@vueuse/core'
import { computed, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'

const tokenRef = useStorage('admin_token', '')

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const saving = ref(false)
const errorMessage = ref('')

const passwordMismatch = computed(() => !!confirmPassword.value && newPassword.value !== confirmPassword.value)
const canSubmit = computed(() => !!currentPassword.value && !!newPassword.value && !!confirmPassword.value && !passwordMismatch.value && !saving.value)

async function submit() {
  if (!canSubmit.value)
    return
  saving.value = true
  errorMessage.value = ''
  try {
    const { data } = await api.post('/api/user/change-password', {
      oldPassword: currentPassword.value,
      newPassword: newPassword.value,
    }, { skipErrorToast: true } as any)
    if (!data?.ok)
      throw new Error(String(data?.error || '密码修改失败'))
    // 修改成功后服务端会吊销全部登录凭证，清理本地 token 并回到登录页。
    tokenRef.value = ''
    localStorage.removeItem('admin_token')
    window.location.replace('/login?passwordChanged=1')
  }
  catch (error: any) {
    const status = error?.response?.status
    if (status === 401)
      errorMessage.value = '登录已过期，请重新登录后再修改密码'
    else
      errorMessage.value = String(error?.response?.data?.error || error?.message || '密码修改失败，请稍后重试')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 shadow-[var(--shadow-1)]">
    <div class="mb-4">
      <h3 class="t-section-title flex items-center gap-2">
        <span class="i-carbon-password" aria-hidden="true" />
        修改登录密码
      </h3>
      <p class="mt-1 text-[var(--text-meta)] text-[var(--text-3)]">
        修改成功后所有已登录会话都会失效，需要用新密码重新登录。
      </p>
    </div>

    <form class="space-y-4" @submit.prevent="submit">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        <BaseInput
          v-model="currentPassword"
          type="password"
          label="当前密码"
          autocomplete="current-password"
          placeholder="请输入当前登录密码"
          :disabled="saving"
        />
        <BaseInput
          v-model="newPassword"
          type="password"
          label="新密码"
          autocomplete="new-password"
          placeholder="至少 6 位，包含两种字符类型"
          :disabled="saving"
        />
        <BaseInput
          v-model="confirmPassword"
          type="password"
          label="确认新密码"
          autocomplete="new-password"
          :error="passwordMismatch ? '两次输入的密码不一致' : ''"
          :disabled="saving"
        />
      </div>

      <p v-if="errorMessage" role="alert" class="rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-[0.8125rem] text-[var(--danger)]">
        {{ errorMessage }}
      </p>

      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-xs text-[var(--text-3)]">
          密码长度 6–128 位，需包含大写字母、小写字母、数字、特殊符号中的至少两种。
        </p>
        <BaseButton type="submit" size="sm" :loading="saving" :disabled="!canSubmit">
          保存新密码
        </BaseButton>
      </div>
    </form>
  </section>
</template>