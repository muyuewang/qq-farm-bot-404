const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const hex = (value) => Buffer.from(String(value || ''), 'hex');

/**
 * 明信片卡册（CardBookService）协议回归。
 *
 * 字节全部来自 2026-12-11 的两份抓包（「明信片索要和解锁2.har」与「图标解锁.har」）：
 *   GetDailyQuota        空 -> 08031001（{1:3, 2:1}）
 *   GetFriendCardCounts  回包 40B，4 个好友只带可交易位
 *   UnlockCardByFragment 请求解密后 4B = {1:card_id}，回包 err=1000019
 * 注意 SEND body 在抓包里是密文（e9d25b81），所以请求侧只能断言长度与 round-trip，
 * 不能用抓包 hex 直接比对。
 */
async function loadTypes() {
    const root = new protobuf.Root();
    await root.load([path.join(__dirname, '../src/proto/cardbookpb.proto')], { keepCase: true });
    return {
        bookRequest: root.lookupType('gamepb.cardbookpb.GetCardBookRequest'),
        bookReply: root.lookupType('gamepb.cardbookpb.GetCardBookReply'),
        quotaReply: root.lookupType('gamepb.cardbookpb.GetDailyQuotaReply'),
        holdersRequest: root.lookupType('gamepb.cardbookpb.GetFriendCardCountsRequest'),
        holdersReply: root.lookupType('gamepb.cardbookpb.GetFriendCardCountsReply'),
        unlockRequest: root.lookupType('gamepb.cardbookpb.UnlockCardByFragmentRequest'),
    };
}

test('GetDailyQuota 回包 08031001 = {giveLeft:3, askLeft:1}', async () => {
    const types = await loadTypes();
    const reply = types.quotaReply.decode(hex('08031001'));
    assert.equal(Number(reply.give_left), 3);
    assert.equal(Number(reply.ask_left), 1);
    // 与界面「今日还可赠送 3 · 索要 1」一致
    assert.equal(
        types.quotaReply.encode(types.quotaReply.fromObject({ give_left: 3, ask_left: 1 })).finish().toString('hex'),
        '08031001',
    );
});

test('GetCardBook 请求 08011000 = {1:book_id=1, 2:0}', async () => {
    const types = await loadTypes();
    const request = hex('08011000');
    assert.equal(request.length, 4);
    assert.equal(Number(types.bookRequest.decode(request).book_id), 1);
    assert.equal(Number(types.bookRequest.decode(request).field_2), 0);
});

test('GetCardBook 回包（图标解锁.har 原始 24B）解析出已收录的「茶馆」', async () => {
    const types = await loadTypes();
    const reply = types.bookReply.decode(hex('0a1608a1e167100120b69defd80628013093bf0540afbf05'));
    assert.equal(reply.cards.length, 1);
    assert.equal(String(reply.cards[0].card_id), '1700001'); // 茶馆
    assert.equal(Number(reply.cards[0].count), 1);
    assert.equal(Number(reply.cards[0].field_4), 1796984502);
    assert.equal(Number(reply.cards[0].field_6), 90003);
    assert.equal(Number(reply.cards[0].field_8), 90031);
    // 卡册为空时回包 0B，解析结果同样是空列表
    assert.equal(types.bookReply.decode(hex('')).cards.length, 0);
});

test('UnlockCardByFragment / GetFriendCardCounts 请求都是 {1:card_id}，4 字节', async () => {
    const types = await loadTypes();
    // 1700002 = 变脸、1700006 = 面摊：抓包里三次请求的 bodyLen 都是 4
    for (const cardId of [1700002, 1700006]) {
        const unlock = types.unlockRequest.encode(types.unlockRequest.fromObject({ card_id: cardId })).finish();
        assert.equal(unlock.length, 4);
        assert.equal(Number(types.unlockRequest.decode(unlock).card_id), cardId);

        const holders = types.holdersRequest.encode(types.holdersRequest.fromObject({ card_id: cardId })).finish();
        assert.equal(holders.length, 4);
        assert.equal(Number(types.holdersRequest.decode(holders).card_id), cardId);
    }
});

test('GetFriendCardCounts 回包（抓包原始 40B）解出 4 个好友，且只带可交易位', async () => {
    const types = await loadTypes();
    const reply = types.holdersReply.decode(hex(
        '120808c3cbd6e3031801'
        + '12080891edc39a041801'
        + '120808f9d6ffc5041801'
        + '120808f0e5b8ce041801',
    ));
    assert.equal(reply.counts.length, 4);
    // 每行的 1801 是 field 3（可交易位），field 2（持有张数）根本没下发。
    // 旧 proto 把 field 3 当 count，才得出「4 个好友各 1 张」的错误结论。
    assert.deepEqual(
        reply.counts.map((row) => [String(row.uid), Number(row.count), Number(row.valid)]),
        [
            ['1014343107', 0, 1],
            ['1129379473', 0, 1],
            ['1220537209', 0, 1],
            ['1238250224', 0, 1],
        ],
    );
    // 一旦真的下发张数（field 2），必须解成 count 而不是别位
    const withCount = types.holdersReply.decode(hex('120a08c3cbd6e30310031801'));
    assert.equal(Number(withCount.counts[0].count), 3);
    assert.equal(Number(withCount.counts[0].valid), 1);
});

/**
 * 四川图鉴进度奖励（抓包 gate-obt 15:06/15:08，2026-12-16 实测修正）：
 * 点第一档（门槛 5 种 → 点券 200）后发出 ClaimBookProgressReward。
 * 请求体 4B 密文用 cryptoWasm 还原为 `08001001`：field1=档位序号、field2=固定 1。
 * 第 1 档两种解读字节恰好相同，第 2 档起必须发 `08 02 10 01`，旧字节 `08 00 10 02`
 * 会被判 1000020 参数错误。回包是明文，album.claimed 同样是序号。
 */
test('ClaimBookProgressReward 请求体 field1=档位序号、field2=1（不是 field1 固定 0）', async () => {
    const protobufRoot = new protobuf.Root();
    await protobufRoot.load(path.join(__dirname, '../src/proto/cardbookpb.proto'), { keepCase: true });
    const type = protobufRoot.lookupType('gamepb.cardbookpb.ClaimBookProgressRewardRequest');

    // 抓包解密得到的 08001001：field2=1（field1=0 是第 1 档时的历史字节）。
    const captured = type.decode(hex('08001001'));
    assert.equal(Number(captured.field_2), 1);

    // 第 2 档正确字节是 08021001（field1=2）。
    const second = type.decode(hex('08021001'));
    assert.equal(Number(second.tier), 2);
    assert.equal(Number(second.field_2), 1);

    // 断言源码按字节拼的顺序是 [0x08, tier, 0x10, 0x01]
    const fs = require('node:fs');
    const src = fs.readFileSync(path.join(__dirname, '../src/services/activity-center/travel.ts'), 'utf8');
    assert.match(src, /Buffer\.from\(\[0x08, tier & 0x7f, 0x10, 0x01\]\)/,
        'claimProgressPayload 必须按 08 <tier> 10 01 拼字节');
});

test('ClaimBookProgressReward 回包 album.claimed 是档位序号（抓包实测领第一档后为 [1]）', async () => {
    const protobufRoot = new protobuf.Root();
    await protobufRoot.load(path.join(__dirname, '../src/proto/cardbookpb.proto'), { keepCase: true });
    const type = protobufRoot.lookupType('gamepb.cardbookpb.ClaimBookProgressRewardReply');
    // {items:[{id:1002,count:200,expire:-1}], album:{book:1, claimed:[1]}}
    const captured = hex('0a1108ea0710c801188092b8c398feffffff0112050801120101');
    const decoded = type.decode(captured);
    assert.equal(Number(decoded.album.book), 1);
    assert.deepEqual((decoded.album.claimed || []).map(Number), [1]);
    assert.equal(Number(decoded.items[0].id), 1002);
    assert.equal(Number(decoded.items[0].count), 200);
});

test('GetCardBook 回包 field 2 = albums，可解析 claimed 已领档位', async () => {
    const types = await loadTypes();
    // {1:[{1:1700001,2:1}], 2:[{1:1, 2:[5,10]}]}
    const bytes = hex('0a0608a1e1671001120608011202050a');
    const reply = types.bookReply.decode(bytes);
    assert.equal(reply.cards.length, 1);
    assert.equal(reply.albums.length, 1);
    assert.equal(Number(reply.albums[0].book), 1);
    assert.deepEqual((reply.albums[0].claimed || []).map(Number), [5, 10]);
});
