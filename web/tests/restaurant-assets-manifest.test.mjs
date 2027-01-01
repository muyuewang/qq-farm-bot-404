import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- This project uses the Node.js test runner.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ASSETS_DIR = path.join(ROOT, 'web/public/restaurant-assets')
const MANIFEST_PATH = path.join(ASSETS_DIR, 'furniture-manifest.json')
const CATALOG_PATH = path.join(ROOT, 'web/src/data/restaurantFurnitureSkinCatalog.json')

test('官方家具素材清单 360 个文件全部落盘且 sha256 与字节数完全一致', () => {
  assert.ok(fs.existsSync(MANIFEST_PATH), '缺少 furniture-manifest.json')
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  assert.equal(manifest.count, 360)
  assert.equal(Array.isArray(manifest.entries), true)
  assert.equal(manifest.entries.length, manifest.count)

  let skinCount = 0
  let iconCount = 0
  let sceneCount = 0
  for (const entry of manifest.entries) {
    const filePath = path.join(ASSETS_DIR, entry.path)
    assert.ok(fs.existsSync(filePath), `素材文件缺失: ${entry.path}`)
    const buf = fs.readFileSync(filePath)
    assert.equal(buf.length, entry.bytes, `素材字节数不匹配: ${entry.path}`)
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
    assert.equal(sha256, entry.sha256, `素材 sha256 不匹配: ${entry.path}`)
    if (entry.kind === 'skin') skinCount++
    if (entry.kind === 'icon') iconCount++
    if (entry.kind === 'scene') sceneCount++
  }
  assert.equal(skinCount, 213)
  assert.equal(iconCount, 146)
  assert.equal(sceneCount, 1)
  assert.ok(
    manifest.entries.some(entry => entry.kind === 'scene' && entry.path === 'ui/street-background.png'),
    '清单缺少街景背景 ui/street-background.png',
  )
})

test('restaurantFurnitureSkinCatalog.json 引用的全部部件贴图与皮肤图标均存在', () => {
  assert.ok(fs.existsSync(CATALOG_PATH), '缺少 restaurantFurnitureSkinCatalog.json')
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'))
  const skinIds = Object.keys(catalog.skins || {})
  assert.equal(skinIds.length, 146)

  for (const skinId of skinIds) {
    const iconPath = path.join(ASSETS_DIR, 'furniture', `${skinId}.png`)
    assert.ok(fs.existsSync(iconPath), `缺少皮肤列表图标: furniture/${skinId}.png`)

    const spec = catalog.skins[skinId]
    assert.ok(Array.isArray(spec.variants) && spec.variants.length > 0, `皮肤 ${skinId} 缺少 variants`)
    for (const variant of spec.variants) {
      const parts = [variant.body, ...(variant.parts || [])].filter(Boolean)
      assert.ok(parts.length > 0, `皮肤 ${skinId} 变体缺少任何部件`)
      for (const part of parts) {
        const texPath = path.join(ASSETS_DIR, 'furniture-skins', skinId, `${part.image}.png`)
        assert.ok(fs.existsSync(texPath), `缺少皮肤部件贴图: furniture-skins/${skinId}/${part.image}.png`)
      }
    }
  }
})
