<script setup lang="ts">
import { useStorage } from '@vueuse/core'
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAppStore } from '@/stores/app'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const tokenRef = useStorage('admin_token', '')

const username = ref('admin')
const password = ref('')
const submitting = ref(false)
const errorMessage = ref('')
// 后端在 423/429 时返回 remainingMs；用它把解锁倒计时显示出来，倒计时结束前禁止再次提交。
const blockedUntil = ref(0)
const now = ref(Date.now())
// 倒计时在组件建立时就开始跑，卸载时清掉，避免锁定状态下的剩余时间显示停在旧值。
const countdown = setInterval(() => now.value = Date.now(), 1000)

const brandTitle = computed(() => appStore.loginPageConfig.title || 'QQ农场智能助手')
const blockedRemaining = computed(() => Math.max(0, blockedUntil.value - now.value))
const blockedText = computed(() => {
  const seconds = Math.ceil(blockedRemaining.value / 1000)
  if (seconds <= 0)
    return ''
  if (seconds >= 60)
    return `${Math.ceil(seconds / 60)} 分钟`
  return `${seconds} 秒`
})
const canSubmit = computed(() => !submitting.value && blockedRemaining.value <= 0 && !!password.value)

const showPasswordForm = ref(false)
const newPassword = ref('')
const confirmPassword = ref('')
const changingPassword = ref(false)
const changeMessage = ref('')
const passwordMismatch = computed(() => !!confirmPassword.value && newPassword.value !== confirmPassword.value)
const canChangePassword = computed(() => !!newPassword.value && newPassword.value === confirmPassword.value && !changingPassword.value)

function failureMessage(error: any) {
  const payload = error?.response?.data
  const remainingMs = Number(payload?.remainingMs) || 0
  if (payload?.errorType === 'locked')
    return `连续登录失败次数过多，账号已锁定，请在 ${Math.max(1, Math.ceil(remainingMs / 60000))} 分钟后重试`
  if (payload?.errorType === 'rate_limit')
    return `登录尝试过于频繁，请在 ${Math.max(1, Math.ceil(remainingMs / 1000))} 秒后重试`
  return String(payload?.error || error?.message || '登录失败，请稍后重试')
}

async function submit() {
  if (!canSubmit.value)
    return
  submitting.value = true
  errorMessage.value = ''
  try {
    const { data } = await api.post('/api/login', { username: username.value.trim(), password: password.value }, { skipErrorToast: true } as any)
    if (!data?.ok || !data?.data?.token)
      throw Object.assign(new Error(String(data?.error || '登录失败')), { response: { data } })
    tokenRef.value = data.data.token
    showPasswordForm.value = data.data.mustChangePassword === true
    if (!showPasswordForm.value)
      await goHome()
  }
  catch (error: any) {
    const payload = error?.response?.data
    const remainingMs = Number(payload?.remainingMs) || 0
    if (payload?.errorType === 'locked' || payload?.errorType === 'rate_limit')
      blockedUntil.value = Date.now() + remainingMs
    errorMessage.value = failureMessage(error)
  }
  finally {
    submitting.value = false
  }
}

async function changePassword() {
  if (!canChangePassword.value)
    return
  changingPassword.value = true
  changeMessage.value = ''
  try {
    const { data } = await api.post('/api/user/change-password', { oldPassword: password.value, newPassword: newPassword.value }, { skipErrorToast: true } as any)
    if (!data?.ok)
      throw new Error(String(data?.error || '密码修改失败'))
    // 后端修改成功后会吊销全部 token，必须重新登录。
    tokenRef.value = ''
    password.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    showPasswordForm.value = false
    changeMessage.value = '密码已修改，请使用新密码重新登录'
  }
  catch (error: any) {
    changeMessage.value = String(error?.response?.data?.error || error?.message || '密码修改失败')
  }
  finally {
    changingPassword.value = false
  }
}

async function goHome() {
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/'
  await router.replace(redirect.startsWith('/') ? redirect : '/')
}

onBeforeUnmount(() => clearInterval(countdown))
</script>

<template>
  <div class="login-root h-full w-full overflow-auto">
    <div class="login-halo" aria-hidden="true" />

    <div class="relative mx-auto max-w-sm min-h-full flex flex-col justify-center gap-7 px-5 py-10">
      <header class="flex flex-col items-center gap-3 text-center">
        <div class="login-mark">
          <img src="/icon.png" :alt="`${brandTitle}图标`" class="h-full w-full object-cover">
        </div>
        <div>
          <h1 class="text-[1.375rem] text-[var(--text-1)] font-semibold tracking-tight">
            {{ brandTitle }}
          </h1>
          <p class="mt-1.5 text-[var(--text-meta)] text-[var(--text-3)]">
            登录后管理农场账号与自动化任务
          </p>
        </div>
      </header>

      <section class="ui-card-elevated p-5 sm:p-6">
        <form class="flex flex-col gap-4" @submit.prevent="submit">
          <BaseInput
            v-model="username"
            label="用户名"
            autocomplete="username"
            placeholder="admin"
            :disabled="submitting"
          />
          <BaseInput
            v-model="password"
            type="password"
            label="密码"
            autocomplete="current-password"
            placeholder="请输入密码"
            :disabled="submitting"
          />

          <p v-if="errorMessage" role="alert" class="rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-[0.8125rem] text-[var(--danger)]">
            {{ errorMessage }}{{ blockedRemaining > 0 ? `（剩余 ${blockedText}）` : '' }}
          </p>
          <p v-else-if="changeMessage" class="rounded-lg bg-[color-mix(in_srgb,var(--success)_10%,transparent)] px-3 py-2 text-[0.8125rem] text-[var(--success)]">
            {{ changeMessage }}
          </p>

          <BaseButton type="submit" size="lg" :loading="submitting" :disabled="!canSubmit" block>
            登录
          </BaseButton>
          <button
            v-if="!showPasswordForm"
            type="button"
            class="text-[0.8125rem] text-[var(--theme-primary)] hover:underline"
            @click="showPasswordForm = true; changeMessage = ''"
          >
            修改密码
          </button>
        </form>

        <form v-if="showPasswordForm" class="mt-5 flex flex-col gap-4 border-t border-[var(--surface-border)] pt-5" @submit.prevent="changePassword">
          <p class="text-sm text-[var(--text-1)] font-medium">
            修改登录密码
          </p>
          <p v-if="!changeMessage" class="text-xs text-[var(--text-3)] -mt-2">
            首次登录默认仍是出厂密码，建议先修改；修改成功后需要用新密码重新登录。
          </p>
          <BaseInput
            v-model="newPassword"
            type="password"
            label="新密码"
            autocomplete="new-password"
            :disabled="changingPassword"
          />
          <BaseInput
            v-model="confirmPassword"
            type="password"
            label="确认新密码"
            autocomplete="new-password"
            :error="passwordMismatch ? '两次输入的密码不一致' : ''"
            :disabled="changingPassword"
          />
          <div class="flex gap-3">
            <BaseButton type="submit" variant="success" :loading="changingPassword" :disabled="!canChangePassword" class="flex-1">
              保存新密码
            </BaseButton>
            <BaseButton variant="ghost" type="button" :disabled="changingPassword" @click="showPasswordForm = false">
              收起
            </BaseButton>
          </div>
        </form>
      </section>

      <p class="text-center text-xs text-[var(--text-3)]">
        登录凭证只保存在本机浏览器
      </p>
    </div>
  </div>
</template>

<style scoped>
.login-root {
  position: relative;
  background: var(--app-bg);
}

.login-halo {
  position: fixed;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(60rem 32rem at 50% -12%, color-mix(in srgb, var(--theme-primary) 16%, transparent), transparent 70%);
}

.login-mark {
  display: flex;
  height: 3.5rem;
  width: 3.5rem;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 1rem;
  background: var(--theme-gradient);
  box-shadow: var(--shadow-2);
}
</style>
