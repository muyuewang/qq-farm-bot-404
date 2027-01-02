import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const source = fs.readFileSync(path.join(ROOT, 'web/src/components/settings/AccountFeatureSettings.vue'), 'utf8')

test('窄屏账号设置采用单列布局且导航与内容区均允许收缩，避免长文案撑出容器', () => {
  assert.match(source, /grid grid-cols-1 gap-4 lg:grid-cols-\[224px_minmax\(0,1fr\)\]/, '主布局应声明窄屏单列与桌面双栏')
  assert.match(source, /<nav[\s\S]*?min-w-0 flex gap-2 overflow-x-auto[\s\S]*?lg:flex-col/, '场景导航在窄屏横向滚动、桌面端左侧垂直排列')
  assert.match(source, /<div class="min-w-0 space-y-4">/, '内容区网格项必须声明 min-w-0 防止溢出')
})

test('顶部操作条支持窄屏换行，保存与批量保存按钮复用统一按钮组件', () => {
  const headerStart = source.indexOf('<!-- 顶部账号与保存操作条 -->')
  const headerEnd = source.indexOf('<!-- 主体：', headerStart)
  assert.ok(headerStart >= 0 && headerEnd > headerStart, '应能定位顶部操作条')
  const header = source.slice(headerStart, headerEnd)
  assert.match(header, /flex-wrap/, '顶部操作条在窄屏应允许换行避免挤压')
  assert.match(header, /<BaseButton/, '保存动作复用统一按钮组件')
  assert.match(header, /保存设置/)
  assert.match(header, /一键保存到所有账号/)
})
