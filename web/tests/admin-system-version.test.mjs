import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('系统配置按当前平台读写自己的客户端版本字段', () => {
  const panel = read('web/src/components/admin/AdminSystemPanel.vue')
  assert.match(panel, /type VersionField = 'clientVersion' \| 'wxClientVersion'/)
  assert.match(panel, /isWechatPlatform\(localSystemConfig\.value\.platform\) \? 'wxClientVersion' : 'clientVersion'/)
  assert.match(panel, /v-model="activeClientVersion"/)
  assert.match(panel, /\{\{ defaultClientVersion \|\| '—' \}\}/)
  assert.doesNotMatch(panel, /v-model="localSystemConfig\.clientVersion"/)
  assert.doesNotMatch(panel, /defaultSystemConfig\.clientVersion \}\}/)
})

test('系统配置加载与重置回填服务端返回值，不再硬编码旧默认版本', () => {
  const composable = read('web/src/composables/useAdminSystemConfig.ts')
  assert.match(composable, /wxClientVersion: string/)
  assert.match(composable, /clientVersion: '1\.18\.3\.29_20261223'/)
  assert.match(composable, /data\.data\.saved/)
  assert.match(composable, /data\.data\.current/)
  assert.doesNotMatch(composable, /1\.13\.0\.5_20260723/)
})
