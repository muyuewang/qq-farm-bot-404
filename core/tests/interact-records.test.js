// 覆盖 core/src/proto/interactpb.proto、core/src/services/interact-records.ts 和 core/src/services/interact.ts。
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');
const { unpackInteractRecords } = require('../dist/services/interact-records');

const root = new protobuf.Root().loadSync(
    path.join(__dirname, '../src/proto/interactpb.proto'), { keepCase: true },
);
const Reply = root.lookupType('gamepb.interactpb.InteractRecordsReply');
const decode = hex => unpackInteractRecords(Reply.decode(Buffer.from(hex, 'hex')));

test('1.19 的字段 2 按 GID 关联字段 3，同一访客的多次互动全部保留', () => {
    // 手工构造 protobuf 回包，事件分别为偷取、帮忙。资料顺序与事件顺序无关。
    const rows = decode(
        '120e080a100118072206120408111003' +
        '120c080b1002180722040a020805' +
        '1a09080912050809120142' +
        '1a0e0807120a08071201411a0155202a',
    );
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => [Number(r.visitor_gid), r.nick, r.avatar_url, r.level]),
        [[7, 'A', 'U', 42], [7, 'A', 'U', 42]]);
    assert.equal(Number(rows[0].server_time), 10);
    assert.equal(rows[0].crop_id, 17);
    assert.equal(Number(rows[0].crop_count), 3);
    assert.equal(rows[1].times, 5);
});

test('新版缺少访客资料也保留事件，只有资料时不凭空创建记录', () => {
    const [row] = decode('1206080a10031807');
    assert.equal(Number(row.visitor_gid), 7);
    assert.equal(row.action_type, 3);
    assert.equal(row.nick, undefined);
    assert.deepEqual(decode('1a09080912050809120142'), []);
    assert.deepEqual(decode(''), []);
});

test('保留字段 1 的旧版数据，两种格式并存时不重复展示', () => {
    const legacy = '0a09080a10011807220141';
    const [row] = decode(legacy);
    assert.equal(row.nick, 'A');
    assert.equal(Number(row.visitor_gid), 7);
    assert.equal(decode(legacy + '1206080a10011807').length, 1);
});

test('最近访客提供去重后的 QQ 好友 GID，缺少资料的事件仍参与同步', async (t) => {
    // 只使用合成数据，隔离网关与账号配置，避免写入本地好友缓存。
    function stub(path, exports) {
        const id = require.resolve(path);
        const original = require.cache[id];
        require.cache[id] = { id, loaded: true, exports };
        t.after(() => {
            if (original) require.cache[id] = original;
            else delete require.cache[id];
        });
    }

    const body = Buffer.from('1206080a100318071206080b100218071206080c10021808', 'hex');
    stub('../dist/utils/network', { sendMsgAsync: async () => ({ body }) });
    stub('../dist/utils/proto', { types: {
        InteractRecordsRequest: root.lookupType('gamepb.interactpb.InteractRecordsRequest'),
        InteractRecordsReply: Reply,
    } });
    let known = [9];
    stub('../dist/models/store', {
        getKnownFriendGids: () => known,
        getFriendBlacklist: () => [],
        applyConfigSnapshot: config => { known = config.knownFriendGids; },
    });
    const { syncKnownFriendGidsFromRecentVisitors } = require('../dist/services/friend/gid-manager');
    await syncKnownFriendGidsFromRecentVisitors(true);
    assert.deepEqual(known, [9, 8, 7]);
});
