import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

function finishBody() {
  const source = read('web/src/components/settings/AccountFeatureSettings.vue')
  const match = source.match(/function finish\(\) \{([\s\S]*?)\n\}/)
  assert.ok(match, 'finish 函数应存在')
  return match[1]
}

test('没有活动模块时直接返回，不向 save 事件传 null', () => {
  const body = finishBody()
  assert.match(body, /if \(!activeModule\.value\)\s*return\s*\n/)
  assert.doesNotMatch(body, /return[ \t]+emit\('save'/)
})

test('保存按钮以当前模块发出 save 事件并关闭弹窗', () => {
  const body = finishBody()
  assert.match(body, /emit\('save', activeModule\.value, true\)/)
  assert.match(body, /editSnapshot\.value = null/)
  assert.match(body, /activeModule\.value = null/)
})
