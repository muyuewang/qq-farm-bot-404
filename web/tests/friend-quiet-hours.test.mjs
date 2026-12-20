import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const source = fs.readFileSync(path.join(ROOT, 'web/src/components/settings/StrategyTimingPanel.vue'), 'utf8')

test('好友静默时段的时间输入宽度足够完整显示 HH:MM', () => {
  const inputs = [...source.matchAll(/<input[\s\S]*?type="time"[\s\S]*?>/g)].map(match => match[0])
  assert.equal(inputs.length, 2, '应包含开始与结束两个时间输入')
  for (const input of inputs) {
    assert.match(input, /\bw-\[7\.5rem\]/, '时间输入需明确宽度，避免 HH:MM 被原生控件裁切')
    assert.match(input, /\bmin-w-\[7\.5rem\]/, '时间输入需禁止 flex 压缩导致宽度变窄')
    assert.match(input, /\bshrink-0\b/, '时间输入不能随容器收缩')
  }
  assert.match(source, /aria-label="静默时段开始时间"/)
  assert.match(source, /aria-label="静默时段结束时间"/)
})