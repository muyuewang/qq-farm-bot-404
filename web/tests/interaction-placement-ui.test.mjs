import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('互动道具面板支持在自己农场放置农场级道具，并按 targetKind 分流', () => {
    const panel = read('web/src/components/InteractionItemsPanel.vue')
    assert.match(panel, /useSelfFarmItem/)
    assert.match(panel, /confirm\.value\.mode === 'farm'/)
    assert.match(panel, /放置到我的农场/)
    assert.match(panel, /selectedItem\.targetKind === 'farm'/)
})

test('业务失败（successCount=0 / limitReached）不会被当成成功提示', () => {
    const panel = read('web/src/components/InteractionItemsPanel.vue')
    assert.match(panel, /const successCount = Number\(data\?\.successCount\) \|\| 0/)
    assert.match(panel, /if \(successCount > 0\)/)
    assert.match(panel, /toastStore\.error\(resultMessage\.value \|\| `\$\{item\.name\} 未能成功使用`\)/)
})

test('清理入口常驻，不依赖当前是否检测到道具', () => {
    const panel = read('web/src/components/InteractionItemsPanel.vue')
    assert.match(panel, /农场里暂无已放置的互动道具/)
    assert.match(panel, /清理互动道具（\$\{placedFarmItems\.length\}）/)
    assert.match(panel, /检查并清理/)
    assert.match(panel, /function cleanPlaced/)
    assert.match(panel, /\/api\/farm\/interaction-items\/clean-farm|cleanOwnFarmItems/)
})

test('放置前可勾选先清同类道具，避免撞同种同时在场上限', () => {
    const panel = read('web/src/components/InteractionItemsPanel.vue')
    assert.match(panel, /const cleanExisting = ref\(false\)/)
    assert.match(panel, /cleanExisting: cleanExisting\.value/)
    assert.match(panel, /放置前先清掉同类道具/)
})

test('互动 store 暴露 self 放置与清理接口，并回写最新库存', () => {
    const store = read('web/src/stores/interaction.ts')
    assert.match(store, /async function useSelfFarmItem/)
    assert.match(store, /async function cleanOwnFarmItems/)
    assert.match(store, /'\/api\/farm\/interaction-items\/use-farm'/)
    assert.match(store, /'\/api\/farm\/interaction-items\/clean-farm'/)
    assert.match(store, /selfItems\.value = pickItems\(\{ items: result\?\.items \}\)/)
})

test('农场 store 保存 socialEvents，供面板展示已放置道具与过期时间', () => {
    const store = read('web/src/stores/farm.ts')
    assert.match(store, /const socialEvents = ref<any\[\]>\(\[\]\)/)
    assert.match(store, /socialEvents\.value = Array\.isArray\(data\.data\.socialEvents\)/)
})

test('设置页提供「巡田时保留农场放置道具」开关，默认关闭', () => {
    const settings = read('web/src/components/settings/AutomationSettingsTab.vue')
    assert.match(settings, /skip_auto_social_cleanup/)
    assert.match(settings, /巡田时保留农场放置道具/)
    const types = read('web/src/stores/setting.ts')
    assert.match(types, /skip_auto_social_cleanup\?: boolean/)
})
