import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const source = fs.readFileSync(new URL('../src/components/RestaurantDecorRoom.vue', import.meta.url), 'utf8')

test('carpet click-through and placing pointer lock prevent carpets from blocking furniture edits', () => {
  assert.match(source, /const editCarpets = ref\(false\)/)
  assert.match(source, /'decor-stage--lock-carpets': !editCarpets && !pendingIsSkin/)
  assert.match(source, /\.decor-stage--placing \.decor-sprite\s*\{\s*pointer-events:\s*none;/)
  assert.match(source, /\.decor-stage--lock-carpets \.decor-sprite--carpet\s*\{\s*pointer-events:\s*none !important;/)
  assert.match(source, /\.decor-sprite--carpet\.decor-sprite--selected\s*\{\s*z-index:\s*12 !important;/)
  assert.match(source, /if \(!pendingIsSkin\.value && !editCarpets\.value && isCarpetItem\(item\)\) return/)
})

test('furniture level and theme labels default to hidden unless selected or toggled on', () => {
  assert.match(source, /const showLabels = ref\(false\)/)
  assert.match(source, /Number\(item\.level \|\| 1\) > 1 && \(showLabels \|\| selectedKey === item\._key\)/)
  assert.match(source, /item\.iconFallback && item\.skinTheme && \(showLabels \|\| selectedKey === item\._key\)/)
})

test('invalid placement click is rejected and invalid drag drop reverts to origPos', () => {
  assert.match(source, /origPos:\s*\{[\s\S]*zoneId:\s*Number\(item\.pos\.zoneId\)/)
  assert.match(source, /if \(item && !isPlacementValid\(item, item\.pos, item\._key\)\)\s*\{\s*item\.pos = \{ \.\.\.item\.pos, \.\.\.currentDrag\.origPos \}/)
  assert.match(source, /if \(!isPlacementValid\(dummy, cell\)\)\s*\{[\s\S]*valid:\s*false/)
  assert.match(source, /无法继续放置/)
})
