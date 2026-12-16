import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const sidebar = readFileSync(resolve(here, '../src/components/Sidebar.vue'), 'utf8')

const UPSTREAM_REPO_URL = 'https://github.com/muyuewang/qq-farm-bot-404'

test('侧栏底部 GitHub 图标链接指向上游项目主页', () => {
  const link = sidebar.match(/<a\s[^>]*>[\s\S]*?i-carbon-logo-github[\s\S]*?<\/a>/)
  assert.ok(link, '侧栏 GitHub 图标链接不存在')
  assert.ok(
    link[0].includes(`href="${UPSTREAM_REPO_URL}"`),
    'GitHub 图标链接必须指向 muyuewang/qq-farm-bot-404',
  )
  assert.match(link[0], /target="_blank"/)
  assert.match(link[0], /rel="noopener noreferrer"/)
  assert.doesNotMatch(sidebar, /xxxscarlxrd404\/qq-farm-bot/)
})
