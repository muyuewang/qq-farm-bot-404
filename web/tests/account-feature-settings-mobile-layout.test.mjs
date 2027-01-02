import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const source = fs.readFileSync(path.join(ROOT, 'web/src/components/settings/AccountFeatureSettings.vue'), 'utf8')

test('账号设置采用单栏宽敞布局（无冗余左侧目录）且导航与内容区均允许收缩，避免长文案撑出容器', () => {
  assert.doesNotMatch(source, /<aside\b/, '去掉折叠后冗余的左侧目录列')
  assert.match(source, /<nav[\s\S]*?aria-label="账号设置场景"[\s\S]*?min-w-0 flex flex-1 items-center gap-1 overflow-x-auto/, '顶部 6 场景导航在窄屏横向滚动不挤压')
  assert.match(source, /<div class="min-w-0 space-y-4">/, '内容区必须声明 min-w-0 防止溢出')
})

test('底部保存条支持窄屏换行，保存、批量保存与还原按钮复用统一按钮组件', () => {
  const footerStart = source.indexOf('<!-- 底部保存条')
  assert.ok(footerStart >= 0, '应能定位底部保存条')
  const footer = source.slice(footerStart)
  assert.match(footer, /flex-wrap/, '底部保存条在窄屏应允许换行避免挤压')
  assert.match(footer, /<BaseButton/, '保存动作复用统一按钮组件')
  assert.match(footer, /保存设置/)
  assert.match(footer, /一键保存到所有账号/)
  assert.match(footer, /还原更改/)
})
