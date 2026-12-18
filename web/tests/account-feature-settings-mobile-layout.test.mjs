import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const source = fs.readFileSync(path.join(ROOT, 'web/src/components/settings/AccountFeatureSettings.vue'), 'utf8')
const gridStart = source.indexOf('<div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">')
const cardMatch = source.match(/<article\s+v-for="\(\[key, info\]\) in visibleModules"[\s\S]*?>/)

test('窄屏账号设置卡片显式占满一列且允许收缩，避免列宽被长标签撑出容器', () => {
  assert.ok(gridStart >= 0, '模块卡片网格应显式声明窄屏单列')
  assert.ok(cardMatch, '应能找到模块卡片')
  assert.match(cardMatch[0], /\bmin-w-0\b/, '卡片作为网格项必须允许收缩到可用宽度')
})

test('模块卡片的配置按钮位于卡片自身的自适应底部行内，而不是随标签撑开的区域', () => {
  const footerStart = source.indexOf('<div class="mt-auto flex items-center justify-between pt-4">')
  const footerEnd = source.indexOf('</article>', footerStart)
  assert.ok(footerStart >= 0 && footerEnd > footerStart, '应能定位卡片底部行')
  const footer = source.slice(footerStart, footerEnd)
  assert.match(footer, /moduleStateLabel\(key as ModuleKey\)/, '底部行保留模块状态文案')
  assert.match(footer, /@click="openModule\(key as ModuleKey\)"/, '底部行保留配置按钮的入口')
  assert.match(footer, /<BaseButton/, '配置按钮复用统一按钮组件')
})
