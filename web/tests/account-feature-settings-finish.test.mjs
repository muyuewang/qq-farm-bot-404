import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('账号设置页不再使用 Teleport 弹窗，顶部操作条提供保存设置与一键保存到所有账号', () => {
  const source = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.doesNotMatch(source, /<Teleport\b/, '账号设置页应改为页内平铺，不再使用 Teleport 弹窗')
  assert.match(source, /function handleSave\(quiet = false\)\s*\{\s*\n\s*emit\('save', activeScene\.value, quiet\)\s*\n\}/)
  assert.match(source, /@click="handleSave\(false\)"/)
  assert.match(source, /@click="emit\('saveAll'\)"/)
  assert.match(source, /保存设置/)
  assert.match(source, /一键保存到所有账号/)
})

test('切换场景与保存动作始终携带有效的非空 SceneKey', () => {
  const source = read('web/src/components/settings/AccountFeatureSettings.vue')
  assert.match(source, /const activeScene = ref<SceneKey>\(getInitialScene\(\)\)/)
  assert.doesNotMatch(source, /ref<ModuleKey \| null>\(null\)/)
  assert.doesNotMatch(source, /return[ \t]+emit\('save'/)
})
