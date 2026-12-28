import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 密友「修改称谓」的选项有 8 个，弹窗卡片是 overflow-hidden：下拉层若留在卡片内会被裁掉底部，
// 鼠标既滚不到也点不到最后一个（老铁 / 狐朋狗友）。这里锁定「浮层挂到 body、按视口算尺寸、
// 滚轮与键盘都能走完整个列表」三件事，避免后续重构又把它塞回卡片里。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

const select = read('web/src/components/ui/BaseSelect.vue')

test('下拉层 Teleport 到 body，不再被弹窗的 overflow-hidden 裁掉', () => {
    assert.match(select, /<Teleport to="body">/)
    assert.match(select, /class="select-listbox glass-panel fixed z-\[\d+\][^"]*"/)
    // 扫码渠道下拉开在账号弹窗内部，层级必须高于弹窗遮罩；只写死某个数值会在
    // 弹窗层级调整后失去意义，所以直接和弹窗的 z-index 比大小。
    const dropdownZ = Number(select.match(/class="select-listbox glass-panel fixed z-\[(\d+)\]/)?.[1] || 0)
    const modalZ = Number(read('web/src/components/AccountModal.vue')
      .match(/class="fixed inset-0 z-\[(\d+)\]/)?.[1] || 0)
    assert.ok(dropdownZ > modalZ, `下拉层 z-index(${dropdownZ}) 必须高于账号弹窗(${modalZ})`)
    assert.doesNotMatch(select, /class="glass-panel absolute left-0 right-0/, '仍保留卡片内绝对定位的旧实现')
})

test('尺寸与方向按视口剩余空间现算，不再写死 240px', () => {
    assert.match(select, /const PREFERRED_HEIGHT = 320/)
    // iOS Safari 上 fixed 用布局视口，必须先把触发器换算成布局视口坐标再算剩余空间。
    assert.match(select, /const layoutRect = toLayoutRect\(rect\)/)
    assert.match(select, /const spaceBelow = viewportHeight - \(layoutRect\.bottom - m\.top\) - TRIGGER_GAP - VIEWPORT_MARGIN/)
    assert.match(select, /const spaceAbove = layoutRect\.top - m\.top - TRIGGER_GAP - VIEWPORT_MARGIN/)
    // 向上展开用 bottom 锚定，内容比 maxHeight 短时才不会和触发器之间留空档。
    assert.match(select, /bottom: `\$\{Math\.round\(m\.bottom - layoutRect\.top \+ TRIGGER_GAP\)\}px`/)
    assert.doesNotMatch(select, /dropdownMaxHeight\)px`/)
})

test('iOS 触控下拉：focusout 容忍空 relatedTarget，列表允许纵向滑动', () => {
    // iOS Safari 点击选项不会让选项获焦，blur 时 relatedTarget 为 null；
    // 若在此时关闭，列表会在 click 派发前被移除，表现为点选无反应。
    assert.match(select, /const next = event\.relatedTarget as Node \| null[\s\S]*?if \(!next\)\s*\n\s*return/)
    assert.doesNotMatch(select, /@pointerdown\.prevent/)
    assert.match(select, /\.select-listbox\s*\{[^}]*touch-action:\s*pan-y/)
    // scrollIntoView 在 iOS 上可能连带滚动可视视口，改为手动设置 scrollTop。
    assert.doesNotMatch(select, /\.scrollIntoView\(/)
    assert.match(select, /listbox\.scrollTop = /)
})

test('滚轮在浮层内自己算 scrollTop，滚到头再放行给页面', () => {
    assert.match(select, /function onWheel\(event: WheelEvent\)/)
    assert.match(select, /event\.preventDefault\(\)\s*\n\s*listbox\.scrollTop \+= delta/)
    assert.match(select, /@wheel="onWheel"/)
    assert.match(select, /overscroll-contain/)
})

test('键盘可走完整个列表：方向键移动、Enter 选中、Esc 关闭', () => {
    assert.match(select, /\['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '\]\.includes\(event\.key\)/)
    assert.match(select, /selectOption\(option\.value\)/)
    assert.match(select, /scrollActiveIntoView\(\)/)
    assert.match(select, /querySelector<HTMLElement>\(`\[data-index="\$\{activeIndex\.value\}"\]`\)/)
})

test('打开时先算位置再渲染，列表不会先闪在左上角', () => {
    const body = select.slice(select.indexOf('async function toggleDropdown'))
    const fn = body.slice(0, body.indexOf('\n}'))
    assert.ok(fn.indexOf('updateDropdownPlacement()') < fn.indexOf('isOpen.value = true'), '位置必须在打开前算好')
})
