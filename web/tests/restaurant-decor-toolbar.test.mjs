import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const decorRoomPath = path.resolve(__dirname, '../src/components/RestaurantDecorRoom.vue')

test('RestaurantDecorRoom.vue floats decor-toolbar inside decor-stage (outside viewport) with click/pointer guards', () => {
  const src = fs.readFileSync(decorRoomPath, 'utf8')

  const stageOpenIdx = src.indexOf('class="decor-stage"')
  const viewportOpenIdx = src.indexOf('class="decor-stage__viewport"')
  const hintIdx = src.indexOf('<div v-if="pendingItem" class="decor-stage__hint"')
  const emptyIdx = src.indexOf('<div v-else-if="!placements.length" class="decor-stage__empty">')
  const toolbarMatch = src.match(/<div\s[^>]*v-if="selectedItem"[^>]*class="decor-toolbar"[^>]*>/)
  const footerIdx = src.indexOf('<div class="decor-editor__footer">')

  assert.ok(stageOpenIdx > 0, 'expected .decor-stage container')
  assert.ok(viewportOpenIdx > stageOpenIdx, 'expected .decor-stage__viewport inside .decor-stage')
  assert.ok(hintIdx > viewportOpenIdx, 'expected .decor-stage__hint after viewport closes')
  assert.ok(emptyIdx > hintIdx, 'expected .decor-stage__empty after hint')
  assert.ok(toolbarMatch && toolbarMatch.index !== undefined, 'expected v-if="selectedItem" .decor-toolbar')
  assert.ok(footerIdx > 0, 'expected .decor-editor__footer')

  const toolbarIdx = toolbarMatch.index
  assert.ok(toolbarIdx > emptyIdx, `expected .decor-toolbar (${toolbarIdx}) after .decor-stage__empty (${emptyIdx}) inside .decor-stage`)
  assert.ok(toolbarIdx < footerIdx, `expected .decor-toolbar (${toolbarIdx}) before .decor-editor__footer (${footerIdx})`)

  // Verify the stage closes AFTER the toolbar (not before it)
  const betweenEmptyAndToolbar = src.slice(emptyIdx, toolbarIdx)
  assert.doesNotMatch(betweenEmptyAndToolbar, /<\/div>\s+<\/div>/, '.decor-stage must not close before .decor-toolbar')

  // Verify event bubbling guards on .decor-toolbar root
  const toolbarTag = toolbarMatch[0]
  assert.match(toolbarTag, /@click\.stop/, 'expected @click.stop on .decor-toolbar')
  assert.match(toolbarTag, /@pointerdown\.stop/, 'expected @pointerdown.stop on .decor-toolbar')

  // Verify absolute floating CSS inside .decor-stage
  assert.match(src, /\.decor-toolbar\s*\{[^}]*position:\s*absolute\s*;/, 'expected position: absolute on .decor-toolbar')

  // Verify furniture elements carry data-placement-key and onStageClick guards against clearing selectedKey on furniture click
  assert.match(src, /:data-placement-key="item\._key"/, 'expected :data-placement-key on furniture sprite')
  assert.match(
    src,
    /function onStageClick\([\s\S]*?closest\?\.\('\[data-placement-key\]'\)[\s\S]*?selectedKey\.value = ''/,
    'expected onStageClick to guard against clearing selectedKey when clicking a furniture item',
  )
})
