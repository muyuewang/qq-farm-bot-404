const test = require('node:test');
const assert = require('node:assert/strict');

// 静态契约引用：core/src/services/ranch/friend-roster.ts、core/src/proto/friendpb.proto。
/**
 * 牧场好友名单的「牧场等级」字段与排序（2026-12-24）。
 *
 * 背景：好友每日抚摸次数有限，自动化原来按名单的昵称顺序轮询，导致低等级好友先被摸。
 * 改为从牧场等级最高的好友开始，而 GameFriend 回包里的牧场等级是 field 25
 * （实测与好友详情 EnterHomesteadReply.basic.big_farm_level 逐人一致）。
 * 这里用固定夹具把「proto 声明 → 名单带字段 → 刷新时回填」三段链路跑通，不连服务端。
 */
const HOST_GID = '1001';
const FRIEND_GID = 3003;

function loadRoster({ rows }) {
    const mock = (name, exports) => {
        const id = require.resolve(`../dist/${name}`);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const socket = {};
    const sent = [];
    mock('config/config', { CONFIG: { platform: 'wx' } });
    mock('models/store', { getKnownFriendGids: () => [], getFriendsListCacheTtlSec: () => 60 });
    mock('utils/network', { getWs: () => socket, getUserState: () => ({ gid: HOST_GID, globalSceneId: 2 }) });
    mock('utils/utils', {
        randomDelay: async () => {},
        // 真实 toNum 同时接受 protobuf Long 与 number，这里按同样语义实现。
        toNum: value => (value && typeof value === 'object' && typeof value.toNumber === 'function' ? value.toNumber() : Number(value) || 0),
    });
    mock('services/ranch/model', { error: (code, message) => Object.assign(new Error(message), { code }) });
    mock('services/friend/gid-manager', {
        extractReplyFriends: reply => reply.game_friends ?? [],
        fetchAllFriendsForScene: async () => ({ game_friends: rows }),
        fetchFriendsByGids: async () => [],
        QQ_FRIEND_LIST_BATCH_SIZE: 50,
    });
    const id = require.resolve('../dist/services/ranch/friend-roster');
    delete require.cache[id];
    return { roster: require(id), sent };
}

test('GameFriend proto 声明了牧场等级 field 25，并与好友详情的字段同名', () => {
    const protobuf = require('protobufjs');
    const path = require('node:path');
    const root = new protobuf.Root();
    root.loadSync(
        ['corepb.proto', 'avatarframepb.proto', 'weatherpb.proto', 'friendpb.proto']
            .map(name => path.join(__dirname, '../src/proto', name)),
        { keepCase: true },
    );
    const GameFriend = root.lookupType('gamepb.friendpb.GameFriend');
    const field = GameFriend.fields['big_farm_level'];
    assert.ok(field, 'GameFriend.big_farm_level 必须存在');
    assert.equal(field.id, 25);
    const reply = root.lookupType('gamepb.friendpb.GetAllReply');
    // 对手工拼的原始回包解码（不是用本地 schema 自编码自解码）：
    //   外层 field 1 (game_friends, length-delimited): tag 0x0A + 长度 6
    //   内层 field 1 (gid, int64)     : tag 0x08 + varint 3003 = 0xBB 0x17
    //   内层 field 25 (牧场等级, int64): tag (25<<3)|0 = 0xC8 0x01 + varint 69 = 0x45
    // 这条字节串正是线上 GetAll(global_scene_id=2) 回包里好友条目的形状。
    const raw = Buffer.concat([
        Buffer.from([0x0a, 0x06, 0x08, 0xbb, 0x17, 0xc8, 0x01, 0x45]),
    ]);
    const decoded = reply.decode(raw);
    assert.equal(decoded.game_friends[0].gid.toString(), '3003');
    assert.equal(Number(decoded.game_friends[0].big_farm_level), 69);
    // 再用 create/encode 往返验证：字段确实被当作已知字段，而不是被 protobufjs 丢弃。
    const encoded = reply.encode(reply.create({ game_friends: [{ gid: '3003', big_farm_level: '69' }] })).finish();
    const roundTrip = reply.decode(encoded);
    assert.equal(Number(roundTrip.game_friends[0].big_farm_level), 69);
    assert.equal(roundTrip.game_friends[0].gid.toString(), '3003');
});

test('好友名单带回牧场等级；没有 field 25 的老回包按 0 处理，不误判', async () => {
    const rows = [
        { gid: FRIEND_GID, name: '  ', remark: '备注名', avatar_url: '', big_farm_level: 55, big_farm_status: { can_steal: false, steal_lot_count: 0, can_help: true, help_count: 1, can_midwife: false, midwife_count: 0 } },
        { gid: 3004, name: '无等级', avatar_url: '', big_farm_status: { can_steal: false, steal_lot_count: 0, can_help: false, help_count: 0, can_midwife: false, midwife_count: 0 } },
        // 没有牧场状态的是纯农场好友，不得进入牧场名单。
        { gid: 3005, name: '纯农场好友', avatar_url: '', big_farm_level: 90 },
    ];
    const { roster } = loadRoster({ rows });
    const friends = await roster.getRanchFriendList();
    assert.deepEqual(friends.map(friend => friend.gid), [FRIEND_GID, 3004]);
    const first = friends.find(friend => friend.gid === FRIEND_GID);
    assert.equal(first.bigFarmLevel, 55, 'field 25 原样进入名单');
    assert.equal(first.name, '备注名', '昵称空时沿用原有的备注名兜底');
    assert.equal(first.canHelp, true, '牧场状态字段照旧回填');
    const second = friends.find(friend => friend.gid === 3004);
    assert.equal(second.bigFarmLevel, 0, '回包没带 field 25 时记 0，不冒充高等级');
});

test('刷新好友状态时顺带回填最新牧场等级，未带等级的回包不清掉已知等级', async () => {
    const rows = [{
        gid: FRIEND_GID, name: '好友丙', avatar_url: '', big_farm_level: 61,
        big_farm_status: { can_steal: true, steal_lot_count: 2, can_help: false, help_count: 0, can_midwife: false, midwife_count: 0 },
    }];
    const { roster } = loadRoster({ rows });
    const friends = await roster.getRanchFriendList();
    assert.equal(friends[0].bigFarmLevel, 61);
    // 模拟隔了一段时间：好友升级了，刷新时回包级别变成 62。
    rows[0] = { ...rows[0], big_farm_level: 62 };
    const queried = await roster.refreshRanchFriendStatus(friends, 0);
    assert.deepEqual(queried, [FRIEND_GID]);
    assert.equal(friends[0].bigFarmLevel, 62);
    // 回包没有等级字段时保留已有值。
    rows[0] = { ...rows[0], big_farm_level: undefined };
    await roster.refreshRanchFriendStatus(friends, 0);
    assert.equal(friends[0].bigFarmLevel, 62);
});
