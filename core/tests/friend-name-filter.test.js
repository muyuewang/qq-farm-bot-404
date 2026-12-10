const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const { cacheFriendsListFromReply } = require('../dist/services/friend/visit-strategy');
const { getUserState } = require('../dist/utils/network');

// 微信侧没设昵称时游戏会自动把好友名写成「小小农夫」。之前好友列表按这个名字过滤，
// 结果是这类真实好友在面板里整批消失，也不会被安排偷菜/帮忙；牧场好友列表从来没有这条判断。
// 排除自己本来就靠 GID，昵称那一刀是多余的。

function withReply(friends, selfGid = 999) {
    const state = getUserState();
    const previous = state.gid;
    state.gid = selfGid;
    try {
        return cacheFriendsListFromReply({ game_friends: friends });
    } finally {
        state.gid = previous;
    }
}

test('昵称被游戏自动赋成「小小农夫」的好友要保留', () => {
    const list = withReply([
        { gid: 1, name: '小小农夫', remark: '' },
        { gid: 2, name: '小小农夫', remark: '' },
    ]);
    assert.deepEqual(list.map(item => item.gid), [1, 2]);
    assert.deepEqual(list.map(item => item.name), ['小小农夫', '小小农夫']);
});

test('备注是「小小农夫」的好友同样保留，不按备注过滤', () => {
    const list = withReply([{ gid: 3, name: '小明', remark: '小小农夫' }]);
    assert.deepEqual(list.map(item => item.gid), [3]);
    // 面板显示优先用备注，这里保持既有口径。
    assert.equal(list[0].name, '小小农夫');
});

test('自己仍然只按 GID 排除，不依赖昵称', () => {
    const list = withReply([
        { gid: 999, name: '我自己' },
        { gid: 4, name: '小小农夫', remark: '' },
    ]);
    assert.deepEqual(list.map(item => item.gid), [4]);
});

test('完全没有昵称的好友回退成 GID，不被当成无效条目丢掉', () => {
    const list = withReply([{ gid: 5, name: '', remark: '' }]);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'GID:5');
});

test('源码契约：好友列表不再按「小小农夫」过滤', () => {
    const sourcePath = 'core/src/services/friend/visit-strategy.ts';
    const source = fs.readFileSync(path.resolve(__dirname, '../..', sourcePath), 'utf8');
    assert.doesNotMatch(source, /!== ['"]小小农夫['"]/);
    assert.match(source, /\.filter\(\(f: any\) => toNum\(f\.gid\) !== state\.gid\)/);
});
