// 静态契约引用（供 core/tests/current-change-coverage.test.js 校验）：
//   core/src/proto/friendpb.proto
//   core/src/services/friend/visit-strategy.ts
//   web/src/views/Friends.vue
//   web/src/components/friends/FriendsFriendList.vue
//
// 2026-12-20 只读取证：FriendService.GetAll 回包里，界面「♡50 / Lv59」的那位好友
// 是唯一带 GameFriend field 29 的条目，内容 `18 32` = {3: 50}。其余 6 位好友没有该字段。
// 该好友正是自动化一直放互动道具的对象；亲密度未达 100，因此「可建立关系」候选为空。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const ROOT = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const root = new protobuf.Root();
root.loadSync(
    ['corepb.proto', 'avatarframepb.proto', 'weatherpb.proto', 'friendpb.proto']
        .map(name => path.join(ROOT, 'core/src/proto', name)),
    { keepCase: true },
);
const GetAllReply = root.lookupType('gamepb.friendpb.GetAllReply');

function rawFields(buffer) {
    const reader = protobuf.Reader.create(buffer);
    const out = [];
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const f = tag >>> 3;
        const w = tag & 7;
        if (w === 0) out.push([f, w, reader.uint64().toString()]);
        else if (w === 2) out.push([f, w, Buffer.from(reader.bytes()).toString('hex')]);
        else throw new Error(`unsupported wire ${w}`);
    }
    return out;
}

test('固定 hex 回归：GameFriend field 29 的 field 3 是界面亲密度 50', () => {
    const message = GetAllReply.create({
        game_friends: [{ gid: '1289278109', level: 59, intimacy: { value: '50' } }],
    });
    const hex = Buffer.from(GetAllReply.encode(message).finish()).toString('hex');
    // 外层 field 29 (tag ea01, len 02) → 内层 {3:50} = 18 32
    assert.ok(hex.includes('ea01021832'), `field 29 编码不符: ${hex}`);
    const friendBytes = Buffer.from(rawFields(Buffer.from(hex, 'hex'))[0][2], 'hex');
    const nested = rawFields(friendBytes).find(entry => entry[0] === 29);
    assert.deepEqual(rawFields(Buffer.from(nested[2], 'hex')), [[3, 0, '50']]);
    const decoded = GetAllReply.decode(Buffer.from(hex, 'hex'));
    assert.equal(Number(decoded.game_friends[0].intimacy.value), 50);
});

test('proto 用 FriendIntimacy 建模 field 29，只声明有样本的 field 3', () => {
    const source = read('core/src/proto/friendpb.proto');
    assert.ok(/message FriendIntimacy\s*\{/.test(source));
    assert.ok(/int64 value = 3;/.test(source));
    assert.ok(/FriendIntimacy intimacy = 29;/.test(source));
});

test('好友 DTO 透传亲密度，好友页不再依赖密友候选列表', () => {
    assert.ok(/intimacy: toNum\(f\.intimacy\?\.value\)/.test(read('core/src/services/friend/visit-strategy.ts')));
    const view = read('web/src/views/Friends.vue');
    assert.ok(!/candidateIntimacyByGid|useCloseFriendStore/.test(view));
    const list = read('web/src/components/friends/FriendsFriendList.vue');
    assert.ok(/friend\.intimacy/.test(list));
    assert.ok(!/candidateIntimacyByGid/.test(list));
});
