import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const read = rel => readFileSync(resolve(here, rel), 'utf8')

const SOURCE = {
  'web/src/views/Login.vue': read('../src/views/Login.vue'),
  'web/src/views/Settings.vue': read('../src/views/Settings.vue'),
  'web/src/components/settings/PasswordSettingsCard.vue': read('../src/components/settings/PasswordSettingsCard.vue'),
}

test('登录页不再放修改密码表单，避免未登录调用受保护接口', () => {
  const login = SOURCE['web/src/views/Login.vue']
  assert.doesNotMatch(login, /\/api\/user\/change-password/, '未登录状态不能调用修改密码接口')
  assert.doesNotMatch(login, /修改登录密码|保存新密码|修改密码/, '登录页不再展示修改密码入口')
  assert.match(login, /passwordChanged === '1'[\s\S]*密码已修改，请使用新密码重新登录/, '修改成功后回到登录页要提示用新密码登录')
})

test('首次登录需要改密时进入系统配置，而不是停留在登录页', () => {
  const login = SOURCE['web/src/views/Login.vue']
  assert.match(login, /mustChangePassword === true[\s\S]*?router\.replace\(\{\s*path:\s*'\/settings',\s*query:\s*\{\s*tab:\s*'system'\s*\}\s*\}\)/, '首登默认密码时应跳到设置的系统配置分区')
})

test('系统配置分区挂载修改登录密码卡片', () => {
  const settings = SOURCE['web/src/views/Settings.vue']
  assert.match(settings, /import PasswordSettingsCard from '@\/components\/settings\/PasswordSettingsCard\.vue'/)
  const systemBlock = settings.slice(settings.indexOf(`activeTab === 'system'`))
  assert.ok(systemBlock.indexOf('<AdminSystemPanel') >= 0)
  assert.ok(systemBlock.indexOf('<PasswordSettingsCard />') > systemBlock.indexOf('<AdminSystemPanel'))
})

test('修改密码卡片校验三次输入并通过已登录会话提交', () => {
  const card = SOURCE['web/src/components/settings/PasswordSettingsCard.vue']
  assert.match(card, /api\.post\('\/api\/user\/change-password',\s*\{\s*oldPassword:\s*currentPassword\.value,\s*newPassword:\s*newPassword\.value,/)
  assert.match(card, /label="当前密码"/)
  assert.match(card, /label="新密码"/)
  assert.match(card, /label="确认新密码"/)
  assert.match(card, /passwordMismatch[\s\S]*两次输入的密码不一致/)
  assert.match(card, /if \(!data\?\.ok\)[\s\S]*密码修改失败/)
  assert.match(card, /tokenRef\.value = ''[\s\S]*localStorage\.removeItem\('admin_token'\)[\s\S]*window\.location\.replace\('\/login\?passwordChanged=1'\)/, '修改成功后服务端会吊销全部 token，本地应清空凭证并回登录页')
  assert.doesNotMatch(card, /oldPassword:\s*''/, '不能把原密码写死')
})