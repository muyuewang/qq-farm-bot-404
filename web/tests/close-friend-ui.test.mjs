import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))

test('密友面板沿用本项目组件与配色，不引入参考仓库的 Naive UI', () => {
    assert.ok(exists('web/src/components/friends/CloseFriendPanel.vue'))
    const panel = read('web/src/components/friends/CloseFriendPanel.vue')
    assert.match(panel, /BaseButton/)
    assert.match(panel, /BaseSelect/)
    assert.match(panel, /ConfirmModal/)
    assert.doesNotMatch(panel, /naive-ui/)
    assert.doesNotMatch(panel, /NModal|NButton|NSelect|NPopconfirm/)
    // 深色模式与项目灰阶体系
    assert.match(panel, /dark:bg-gray-800/)
    assert.match(panel, /dark:text-gray-100/)
})

test('密友页签挂进好友页，牧场场景不受影响', () => {
    const tabs = read('web/src/components/friends/FriendsTabs.vue')
    assert.match(tabs, /'friends' \| 'closefriends' \| 'blacklist' \| 'visitors'/)

    const view = read('web/src/views/Friends.vue')
    assert.match(view, /import CloseFriendPanel from '@\/components\/friends\/CloseFriendPanel.vue'/)
    assert.match(view, /\{ key: 'closefriends', label: '密友'/)
    assert.match(view, /activeTab === 'closefriends'/)
    assert.match(view, /<CloseFriendPanel \/>/)
})

test('密友 store 的读接口带账号隔离，写操作成功后强制刷新概览', () => {
    const store = read('web/src/stores/close-friend.ts')
    assert.match(store, /'\/api\/close-friend'/)
    assert.match(store, /'\/api\/close-friend\/options'/)
    for (const endpoint of ['/api/close-friend/apply', '/api/close-friend/accept', '/api/close-friend/reject', '/api/close-friend/dissolve', '/api/close-friend/remark']) {
        assert.ok(store.includes(endpoint), `缺少 ${endpoint}`)
    }
    assert.match(store, /x-account-id/)
    assert.match(store, /requestVersion/)
    assert.match(store, /await fetchOverview\(acc, true\)/)
})

test('亲密度进度以 intimacy + intimacyNext 为分母，不等于把较大值当分母', () => {
    const panel = read('web/src/components/friends/CloseFriendPanel.vue')
    assert.match(panel, /function intimacyTotal/)
    assert.match(panel, /return next > 0 \? intimacy \+ next : intimacy/)
    assert.match(panel, /Math\.round\(\(friend\.intimacy \/ total\) \* 100\)/)
})

test('关系类型与称谓来自服务端选项，称谓不接受自由输入', () => {
    const panel = read('web/src/components/friends/CloseFriendPanel.vue')
    assert.match(panel, /relationOptions = computed\(\(\) => \(options\.value\?\.relations/)
    assert.match(panel, /remarkOptionsOf/)
    assert.match(panel, /if \(!remarkOptionsOf\(relationType\)\.includes\(remark\)\)/)
    assert.match(panel, /请从服务端下发的称谓选项里选择/)
    assert.doesNotMatch(panel, /<input[^>]+v-model="remarkModal\.value"/)
})

test('未选账号、未运行、加载中、分区失败都有独立状态', () => {
    const panel = read('web/src/components/friends/CloseFriendPanel.vue')
    assert.match(panel, /请先选择账号/)
    assert.match(panel, /账号未运行/)
    assert.match(panel, /正在向游戏服务端拉取密友数据/)
    assert.match(panel, /overview\?\.friendsError/)
    assert.match(panel, /overview\?\.applicationsError/)
    assert.match(panel, /overview\?\.candidatesError/)
    assert.match(panel, /overview\?\.interactionsError/)
})
