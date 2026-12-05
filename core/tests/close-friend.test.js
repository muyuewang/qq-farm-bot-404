const assert = require('node:assert/strict');
const test = require('node:test');

// 必须先在 network 上打好桩，再 require 被测服务：
// 服务模块在加载时就把 sendMsgAsync 解构走了。
const network = require('../dist/utils/network');
const captured = [];
const replies = new Map();
const failures = new Set();
const originalSend = network.sendMsgAsync;
network.sendMsgAsync = async (service, method, body) => {
    captured.push({ service, method, body: Buffer.from(body || Buffer.alloc(0)) });
    if (failures.has(method)) throw new Error(`mock failure: ${method}`);
    return { body: Buffer.from(replies.get(method) || Buffer.alloc(0), 'hex') };
};

const { types, loadProto } = require('../dist/utils/proto');
const closeFriend = require('../dist/services/close-friend');

test.before(async () => { await loadProto(); });

// ===== 抓包实采回包体（去掉 gate 帧头后的 body） =====
// 来源：gate-obt.nqf.qq.com_2026_12_05_10_40_37.har / _10_40_45.har
// 大号 沐月 1220537209，小号 非仙 1224669173，已建立「兄弟」关系。

/** 沐月 → 非仙（frame 475），对应截图「沐月视角的亲密详情」 */
const FRIENDS_MUYUE = '0a8c0108f5effbc70410031a06e99d9ee4bb99224e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f38413039343134343430383042413433413936414434333436453436413142452f3130303001386440900350015a09080110acb50818d0316092016a0708ed10100120116a0808ebbc18100220047a001801';
/** 非仙 → 沐月（frame 310，AcceptCloseFriend 回包） */
const FRIENDS_FEIXIAN = '0a8e0108f9d6ffc50410031a06e6b290e69c88224e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433335313044323139444538383436364135453833462f3130303001386440900350015a0b08011086d80918f72a200a609e016a0808eabc18100220036a0708ed10100120117a00';
/**
 * 同一密友涨到 230 / 270 之后的回包：服务端不再下发 f10（关系等级）。
 * 抓包里 100+400、230+270 都等于 500，说明等级没变，缺字段只是省略了默认值 1。
 */
const FRIENDS_FEIXIAN_NO_LEVEL = '0a8d0108f5effbc70410031a06e99d9ee4bb99224e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f38413039343134343430383042413433413936414434333436453436413142452f313030300138e601408e025a0b080110acb50818d031200a6092016a0708ed10100120116a0808ebbc18100220047a001801';
/** 沐月 申请 非仙 建立兄弟关系（frame 298） */
const APPLICATIONS = '0a800108f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433335313044323139444538383436364135453833462f3130302001280330f0f0cdd8063801409e014a0808eabc18100220034a0708ed1010012011';
/** 建立关系候选好友（frame 262） */
const CANDIDATES = '0a7608f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433335313044323139444538383436364135453833462f3130302064389e01420808eabc1810022003420708ed1010012011';
/** 互助记录：亲密度提升至 1 级（frame 396） */
const INTERACTIONS = '0a86010a7c08f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433531303544323139444538383436364135453833462f313030209e012a0808eabc18100220032a0708ed10100120113a060803100118641801208ef1cdd8062001';
/** 每周额度：490（已获 10）、480（已获 20） */
const WEEKLY_490 = '08d3a381d70410ea03188098b1d80620808dd6d8063001';
const WEEKLY_480 = '08d3a381d70410e003188098b1d80620808dd6d8063001';
/** 亲密度推送 */
const INTIMACY_NOTIFY = '08d3a381d7041014180a20f12e280130e003';

test('每周额度：490 / 480 两次回包互相印证「剩余额度」语义', () => {
    const first = types.CheckIntimacyWeeklyLimitReply.decode(Buffer.from(WEEKLY_490, 'hex'));
    assert.equal(Number(first.uid), 1256214995);
    assert.equal(Number(first.remaining), 490);
    assert.equal(Number(first.period_start), 1795968000);
    assert.equal(Number(first.period_end), 1796572800);
    const second = types.CheckIntimacyWeeklyLimitReply.decode(Buffer.from(WEEKLY_480, 'hex'));
    assert.equal(Number(second.remaining), 480);
    assert.equal(490 - 10, 480);
});

test('亲密度推送：总增量 20、计入额度 10、道具 6001', () => {
    const notify = types.CloseFriendIntimacyChangeNotify.decode(Buffer.from(INTIMACY_NOTIFY, 'hex'));
    assert.equal(Number(notify.uid), 1256214995);
    assert.equal(Number(notify.intimacy_gained), 20);
    assert.equal(Number(notify.weekly_gained), 10);
    assert.equal(Number(notify.item_id), 6001);
    assert.equal(Number(notify.item_count), 1);
    assert.equal(Number(notify.weekly_remaining), 480);
});

test('密友条目：两个视角的 stats 与截图四个数字完全一致', () => {
    const muyue = types.GetCloseFriendsReply.decode(Buffer.from(FRIENDS_MUYUE, 'hex')).friends[0];
    assert.equal(String(muyue.gid), '1224669173');
    assert.equal(muyue.name, '非仙');
    assert.equal(Number(muyue.relation_type), 3, '兄弟');
    assert.equal(Number(muyue.relation_level), 1);
    assert.equal(Number(muyue.intimacy), 100);
    assert.equal(Number(muyue.level), 146);
    // 截图：密友天数 1 / 摘取作物 137900 / 打理农场 6352 / 道具互动 0
    assert.equal(Number(muyue.stats.days), 1);
    assert.equal(Number(muyue.stats.stolen_crops), 137900);
    assert.equal(Number(muyue.stats.farm_tended), 6352);
    assert.equal(Number(muyue.stats.item_interactions), 0);

    const feixian = types.GetCloseFriendsReply.decode(Buffer.from(FRIENDS_FEIXIAN, 'hex')).friends[0];
    assert.equal(String(feixian.gid), '1220537209');
    assert.equal(feixian.name, '沐月');
    assert.equal(Number(feixian.level), 158);
    // 截图：密友天数 1 / 摘取作物 158726 / 打理农场 5495 / 道具互动 10
    assert.equal(Number(feixian.stats.days), 1);
    assert.equal(Number(feixian.stats.stolen_crops), 158726);
    assert.equal(Number(feixian.stats.farm_tended), 5495);
    assert.equal(Number(feixian.stats.item_interactions), 10);
});

test('密友条目：头像框数量与昵称 UTF-8 正确解码', () => {
    const friend = types.GetCloseFriendsReply.decode(Buffer.from(FRIENDS_FEIXIAN, 'hex')).friends[0];
    assert.equal(friend.equip_avatar_frames.length, 2);
    assert.equal(Number(friend.equip_avatar_frames[0].frame_id), 401002);
    assert.equal(Number(friend.equip_avatar_frames[1].frame_id), 2157);
    assert.ok(friend.avatar_url.startsWith('https://thirdqq.qlogo.cn/'));
    assert.equal(friend.remark, '');
});

test('申请条目：关系类型 3、未读标记、申请时间', () => {
    const reply = types.GetCloseFriendApplicationsReply.decode(Buffer.from(APPLICATIONS, 'hex'));
    assert.equal(reply.applications.length, 1);
    const app = reply.applications[0];
    assert.equal(String(app.gid), '1220537209');
    assert.equal(app.name, '沐月');
    assert.equal(Number(app.relation_type), 3, '想跟你成为兄弟的关系');
    assert.equal(Number(app.status), 1);
    assert.equal(Number(app.unread), 1);
    assert.equal(Number(app.level), 158);
    // 1796438128 = 2026-12-05 10:35:28 +08:00
    assert.equal(Number(app.created_at), 1796438128);
});

test('候选好友：亲密度 100、等级 158', () => {
    const reply = types.GetCloseFriendCandidatesReply.decode(Buffer.from(CANDIDATES, 'hex'));
    assert.equal(reply.candidates.length, 1);
    const cand = reply.candidates[0];
    assert.equal(String(cand.gid), '1220537209');
    assert.equal(cand.name, '沐月');
    assert.equal(Number(cand.intimacy), 100);
    assert.equal(Number(cand.level), 158);
});

test('互动记录：关系状态内嵌、事件类型 1、时间 1796438158', () => {
    const reply = types.GetCloseFriendInteractionsReply.decode(Buffer.from(INTERACTIONS, 'hex'));
    assert.equal(reply.interactions.length, 1);
    const item = reply.interactions[0];
    assert.equal(item.friend.name, '沐月');
    assert.equal(Number(item.friend.level), 158);
    assert.equal(Number(item.friend.relation.relation_type), 3);
    assert.equal(Number(item.friend.relation.relation_level), 1);
    assert.equal(Number(item.friend.relation.intimacy), 100);
    assert.equal(Number(item.event_type), 1);
    assert.equal(Number(item.created_at), 1796438158);
    assert.equal(Number(reply.unread), 1);
});

test('空请求编码为 0 字节（抓包请求体经 TSDK 加密，明文是空包）', () => {
    for (const name of ['CheckIntimacyWeeklyLimitRequest', 'GetCloseFriendsRequest', 'GetCloseFriendCandidatesRequest']) {
        const type = types[name];
        const body = type.encode(type.create({})).finish();
        assert.equal(body.length, 0, `${name} 应为空包`);
    }
});

test('服务层：密友列表映射成带中文关系名与统计的 DTO', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    failures.clear();
    replies.clear();
    replies.set('GetCloseFriends', FRIENDS_FEIXIAN);

    const data = await closeFriend.fetchFriends();
    assert.equal(captured[0].method, 'GetCloseFriends');
    assert.equal(captured[0].body.length, 0);
    assert.equal(data.count, 1);

    const friend = data.friends[0];
    assert.equal(friend.gid, '1220537209');
    assert.equal(friend.name, '沐月');
    assert.equal(friend.relationType, 3);
    assert.equal(friend.relationTypeName, '兄弟');
    assert.equal(friend.relationLevel, 1);
    assert.equal(friend.intimacy, 100);
    assert.deepEqual(friend.stats, { days: 1, stolenCrops: 158726, farmTended: 5495, itemInteractions: 10 });
    assert.equal(friend.avatarFrames.length, 2);
});

test('服务层：服务端省略 f10 时关系等级按默认 1 级处理', async () => {
    // 230 / 270 的回包里没有 f10，若当 0 处理，前端 v-if 会把「兄弟 1 级」整块藏掉。
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    failures.clear();
    replies.clear();
    replies.set('GetCloseFriends', FRIENDS_FEIXIAN_NO_LEVEL);

    const data = await closeFriend.fetchFriends();
    const friend = data.friends[0];
    assert.equal(friend.intimacy, 230);
    assert.equal(friend.intimacyNext, 270);
    assert.equal(friend.intimacy + friend.intimacyNext, 500);
    assert.equal(friend.relationLevel, 1);
    assert.equal(friend.relationTypeName, '兄弟');
});

test('选项：关系类型与称谓由后端配置下发，前端不再写死', () => {
    // 服务端没有下发列表的接口，两组文案统一收在 config/closeFriendOptions，
    // 通过 GET /api/close-friend/options 给前端。
    // 映射已由解包得到的 FriendIntimacyRelation 配置表确证：1 恋人 / 2 姐妹 / 3 兄弟 / 4 农友。
    assert.equal(closeFriend.RELATION_TYPE_CONFIRMED[1], '恋人');
    assert.equal(closeFriend.RELATION_TYPE_CONFIRMED[2], '姐妹');
    assert.equal(closeFriend.RELATION_TYPE_CONFIRMED[3], '兄弟');
    assert.equal(closeFriend.RELATION_TYPE_CONFIRMED[4], '农友');

    const options = closeFriend.getCloseFriendOptions();
    assert.deepEqual(options.relations.map((item) => item.type), [1, 2, 3, 4]);
    assert.deepEqual(options.relations.map((item) => item.name), ['恋人', '姐妹', '兄弟', '农友']);
    assert.equal(options.relations.filter((item) => item.verified).length, 4);
    // 人数上限与门槛来自 FriendIntimacyRelation：恋人 1 人，其余各 5 人，全部满 100。
    assert.deepEqual(options.relations.map((item) => item.maxCount), [1, 5, 5, 5]);
    assert.deepEqual(options.relations.map((item) => item.minIntimacy), [100, 100, 100, 100]);

    // 称谓来自 FriendIntimacyRemark：4 种关系各 8 项，共 32 项。
    assert.equal(options.remarks.length, 4);
    assert.deepEqual(options.remarks.map((item) => item.options.length), [8, 8, 8, 8]);
    const brotherRemarks = options.remarks.find((item) => item.relationType === 3);
    assert.equal(brotherRemarks.relationName, '兄弟');
    assert.deepEqual(brotherRemarks.options, ['兄弟', '老弟', '好厚米', '义父', '逆子', '哥儿们', '老铁', '狐朋狗友']);
    // 等级表来自 FriendIntimacyLevel：100 / 400 / 700 / 1000，Lv4 解锁帮收帮种。
    assert.deepEqual(options.levels.map((item) => item.intimacyNeed), [100, 400, 700, 1000]);
    assert.ok(options.levels[3].unlockDesc.includes('帮收'));
});

test('服务层：互动记录事件文案', async () => {
    closeFriend.resetCloseFriendCache();
    replies.clear();
    replies.set('GetCloseFriendInteractions', INTERACTIONS);
    const data = await closeFriend.fetchInteractions();
    assert.equal(data.count, 1);
    assert.equal(data.interactions[0].eventType, 1);
    assert.equal(data.interactions[0].eventLabel, '亲密度等级提升');
    assert.equal(data.interactions[0].relationTypeName, '兄弟');
});

test('汇总：五个接口并行，单个失败不影响其他项', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    failures.clear();
    replies.clear();
    replies.set('CheckIntimacyWeeklyLimit', WEEKLY_480);
    replies.set('GetCloseFriends', FRIENDS_MUYUE);
    replies.set('GetCloseFriendApplications', APPLICATIONS);
    replies.set('GetCloseFriendCandidates', CANDIDATES);
    replies.set('GetCloseFriendInteractions', INTERACTIONS);
    failures.add('CheckIntimacyWeeklyLimit');

    const data = await closeFriend.getCloseFriendOverview({ force: true });

    assert.ok(data.weeklyError, '失败项要带错误信息');
    assert.equal(data.weekly, null);
    assert.equal(data.friends.count, 1);
    assert.equal(data.applications.count, 1);
    assert.equal(data.applications.unreadCount, 1);
    assert.equal(data.candidates.count, 1);
    assert.equal(data.interactions.count, 1);
    assert.equal(data.weeklyLimit, 500);
    assert.equal(captured.length, 5, '五个接口都要打一次');
    failures.clear();
});

test('汇总命中缓存后不再打网关', async () => {
    closeFriend.resetCloseFriendCache();
    captured.length = 0;
    replies.clear();
    replies.set('CheckIntimacyWeeklyLimit', WEEKLY_490);
    replies.set('GetCloseFriends', FRIENDS_MUYUE);
    replies.set('GetCloseFriendApplications', APPLICATIONS);
    replies.set('GetCloseFriendCandidates', CANDIDATES);
    replies.set('GetCloseFriendInteractions', INTERACTIONS);

    const first = await closeFriend.getCloseFriendOverview();
    assert.equal(first.cached, false);
    const countAfterFirst = captured.length;
    assert.equal(countAfterFirst, 5);

    const second = await closeFriend.getCloseFriendOverview();
    assert.equal(second.cached, true);
    assert.equal(captured.length, countAfterFirst, '缓存期内不重复请求');

    const forced = await closeFriend.getCloseFriendOverview({ force: true });
    assert.equal(forced.cached, false);
    assert.equal(captured.length, countAfterFirst * 2);
});

// ===== 写操作：请求体字节必须与抓包明文逐字节一致 =====
// 抓包请求体经 TSDK 解密后（gate 帧 f2 头 + f3 密文拼接 → transform(decrypt)）：
//   ApplyCloseFriend    frame465 → 08f5effbc7041003  {gid:1224669173, relation_type:3}
//   DissolveCloseFriend frame842 → 08f5effbc704      {gid:1224669173}
//   RejectCloseFriend   frame764 → 08f9d6ffc504      {gid:1220537209}
//   SetCloseFriendRemark frame345 → 08f9d6ffc5041206e4b989e788b6  {gid, '义父'}
//   （同一轮抓包还有 frame347 → e98086e5ad90 = '逆子'）
//   MarkCloseFriendApplicationsViewed frame? → 0a05f9d6ffc504       {gids:[1220537209]}

test('写操作：申请/解除/拒绝/改称谓/标记已读 的请求字节与抓包一致', async () => {
    captured.length = 0;

    replies.set('ApplyCloseFriend', '');
    await closeFriend.applyCloseFriend('1224669173', 3);
    assert.equal(captured.at(-1).method, 'ApplyCloseFriend');
    assert.equal(captured.at(-1).body.toString('hex'), '08f5effbc7041003');

    // 四种关系类型都只改 f2 的值：1 恋人 / 2 姐妹 / 3 兄弟 / 4 农友。
    for (const relationType of [1, 2, 4]) {
        await closeFriend.applyCloseFriend('1224669173', relationType);
        assert.equal(
            captured.at(-1).body.toString('hex'),
            `08f5effbc70410${relationType.toString(16).padStart(2, '0')}`,
        );
    }

    // 抓包回包 body = 1202 1001：f2 是 message，内含 code=1
    replies.set('DissolveCloseFriend', '12021001');
    await closeFriend.dissolveCloseFriend('1224669173');
    assert.equal(captured.at(-1).method, 'DissolveCloseFriend');
    assert.equal(captured.at(-1).body.toString('hex'), '08f5effbc704');

    replies.set('RejectCloseFriend', '');
    await closeFriend.rejectCloseFriend('1220537209');
    assert.equal(captured.at(-1).body.toString('hex'), '08f9d6ffc504');

    replies.set('SetCloseFriendRemark', '');
    await closeFriend.setCloseFriendRemark('1220537209', '义父');
    assert.equal(captured.at(-1).body.toString('hex'), '08f9d6ffc5041206e4b989e788b6');

    replies.set('MarkCloseFriendApplicationsViewed', '');
    await closeFriend.markApplicationsViewed(['1220537209']);
    assert.equal(captured.at(-1).body.toString('hex'), '0a05f9d6ffc504');

    // 领奖：与抓包明文逐字节一致（08f5effbc704 1000 1801 = gid + f2=0 + event_type=1）
    replies.set('ClaimCloseFriendReward', '');
    await closeFriend.claimCloseFriendReward('1224669173');
    assert.equal(captured.at(-1).method, 'ClaimCloseFriendReward');
    assert.equal(captured.at(-1).body.toString('hex'), '08f5effbc70410001801');

    replies.set('AcceptCloseFriend', FRIENDS_FEIXIAN);
    await closeFriend.acceptCloseFriend('1220537209');
    assert.equal(captured.at(-1).body.toString('hex'), '08f9d6ffc504');
});

test('领奖：请求体为 gid + 事件类型，f2 默认 0 被省略，非法 GID 本地拒绝', async () => {
    replies.set('ClaimCloseFriendReward', '');
    captured.length = 0;
    const result = await closeFriend.claimCloseFriendReward('1224669173', 1);
    const sent = captured.at(-1);
    assert.equal(sent.service, 'gamepb.closefriendpb.CloseFriendService');
    assert.equal(sent.method, 'ClaimCloseFriendReward');
    // 抓包两例：08f5effbc704 1000 1801 / 08f9d6ffc504 1000 1801，逐字节对齐。
    assert.equal(sent.body.toString('hex'), '08f5effbc70410001801');
    assert.equal(result.ok, true);
    assert.equal(result.gid, '1224669173');
    assert.equal(result.eventType, 1);
    // 不传事件类型时默认 1（等级提升）
    await closeFriend.claimCloseFriendReward('1220537209');
    assert.equal(captured.at(-1).body.toString('hex'), '08f9d6ffc50410001801');
    await assert.rejects(() => closeFriend.claimCloseFriendReward(''), /有效的 GID/);
});

test('互动记录已读：请求体按页标记（抓包 08 01），页码非法时兜底为 1', async () => {
    replies.set('MarkCloseFriendInteractionsViewed', '');
    captured.length = 0;
    const result = await closeFriend.markInteractionsViewed(1);
    assert.equal(captured.at(-1).service, 'gamepb.closefriendpb.CloseFriendService');
    assert.equal(captured.at(-1).method, 'MarkCloseFriendInteractionsViewed');
    assert.equal(captured.at(-1).body.toString('hex'), '0801');
    assert.equal(result.ok, true);
    assert.equal(result.page, 1);
    // 不传 / 传 0 时兜底为第 1 页，与抓包一致
    await closeFriend.markInteractionsViewed();
    assert.equal(captured.at(-1).body.toString('hex'), '0801');
    await closeFriend.markInteractionsViewed(0);
    assert.equal(captured.at(-1).body.toString('hex'), '0801');
});

test('写操作：非法 GID 与关系类型在本地就被拒绝，不发请求', async () => {    captured.length = 0;
    await assert.rejects(() => closeFriend.applyCloseFriend('abc', 3), /有效的 GID/);
    await assert.rejects(() => closeFriend.applyCloseFriend('1224669173', 9), /关系类型/);
    await assert.rejects(() => closeFriend.rejectCloseFriend('0'), /有效的 GID/);
    assert.equal(captured.length, 0, '本地校验失败不应产生任何请求');
});

test('写操作：成功后清空概览缓存', async () => {
    replies.set('CheckIntimacyWeeklyLimit', '08d3a381d70410ea03188098b1d80620808dd6d8063001');
    replies.set('GetCloseFriends', '');
    replies.set('GetCloseFriendApplications', '');
    replies.set('GetCloseFriendCandidates', '');
    replies.set('GetCloseFriendInteractions', '');
    replies.set('DissolveCloseFriend', '');

    await closeFriend.getCloseFriendOverview({ force: true });
    captured.length = 0;
    await closeFriend.dissolveCloseFriend('1224669173');
    // 写操作内部不会自动重读；缓存失效由 resetCloseFriendCache 完成，
    // 这里验证下一次读会真正发请求（而不是命中 30s 缓存）。
    await closeFriend.getCloseFriendOverview();
    assert.ok(captured.some(entry => entry.method === 'GetCloseFriends'), '写操作后读接口应重新请求');
});

test('每周额度请求体：抓包 {1: 密友gid, 2: 道具id} = 08f5effbc70410fb2e', async () => {
    captured.length = 0;
    replies.set('CheckIntimacyWeeklyLimit', WEEKLY_490);
    const result = await closeFriend.fetchWeeklyIntimacy('1224669173', 6011);
    const sent = captured.find(entry => entry.method === 'CheckIntimacyWeeklyLimit');
    assert.ok(sent, '应发出 CheckIntimacyWeeklyLimit');
    // 11_32_49.har 原始明文：f1 = 目标密友 gid，f2 = 互动道具 6011。
    assert.equal(sent.body.toString('hex'), '08f5effbc70410fb2e');
    assert.equal(result.remaining, 490);
    assert.equal(result.gained, 10);
});

test('每周额度：没有密友时不发请求，也不再产出「非法的密友目标」', async () => {
    replies.set('GetCloseFriends', '');
    replies.set('GetCloseFriendApplications', '');
    replies.set('GetCloseFriendCandidates', '');
    replies.set('GetCloseFriendInteractions', '');
    captured.length = 0;
    const overview = await closeFriend.getCloseFriendOverview({ force: true });
    assert.equal(overview.friends.friends.length, 0);
    assert.equal(overview.weekly, null);
    assert.equal(overview.weeklyError, null);
    assert.equal(overview.weeklyGid, '');
    assert.ok(!captured.some(entry => entry.method === 'CheckIntimacyWeeklyLimit'), '无密友时不应发额度请求');
});

test('teardown: 还原 sendMsgAsync', () => {
    network.sendMsgAsync = originalSend;
    assert.equal(typeof network.sendMsgAsync, 'function');
});

// ===== 接线静态契约 =====
// 密友是新模块，必须确认 proto 已加载、类型已注册、路由已挂载、worker 与 provider 已转发，
// 否则页面能打开但所有按钮都会报「协议类型未加载」。
test('密友接线：proto / 类型 / 路由 / worker / provider 全部到位', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '../..');
    const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

    const protoSource = read('core/src/proto/closefriendpb.proto');
    assert.match(protoSource, /package gamepb\.closefriendpb;/);
    // 领奖 3 字段（抓包 08f5effbc704 1000 1801）、互动已读按页（08 01）
    assert.match(protoSource, /int64 page_index = 2;/);
    assert.match(protoSource, /int64 event_type = 3;/);
    assert.match(protoSource, /message MarkCloseFriendInteractionsViewedRequest \{\s*int64 page = 1;\s*\}/);

    const protoLoader = read('core/src/utils/proto.ts');
    assert.match(protoLoader, /'closefriendpb\.proto'/);
    assert.match(protoLoader, /gamepb\.closefriendpb\.\$\{name\}/);
    assert.match(protoLoader, /'MarkCloseFriendInteractionsViewedRequest'/);
    assert.match(protoLoader, /'ClaimCloseFriendRewardRequest'/);

    const routes = read('core/src/controllers/admin/close-friend-routes.ts');
    for (const endpoint of ['/api/close-friend/options', '/api/close-friend/apply', '/api/close-friend/accept', '/api/close-friend/reject', '/api/close-friend/dissolve', '/api/close-friend/remark', '/api/close-friend/claim-reward', '/api/close-friend/interactions/viewed', '/api/close-friend/applications/viewed']) {
        assert.ok(routes.includes(endpoint), `缺少路由 ${endpoint}`);
    }

    const adminIndex = read('core/src/controllers/admin/index.ts');
    assert.match(adminIndex, /mountCloseFriendRoutes\(app, ctx\)/);

    const workerApi = read('core/src/core/worker-api.ts');
    for (const command of ['getCloseFriendOverview', 'applyCloseFriend', 'acceptCloseFriend', 'rejectCloseFriend', 'dissolveCloseFriend', 'setCloseFriendRemark', 'claimCloseFriendReward', 'markCloseFriendInteractionsViewed', 'markCloseFriendApplicationsViewed']) {
        assert.ok(workerApi.includes(`'${command}'`), `worker 缺少命令 ${command}`);
    }

    const provider = read('core/src/runtime/data-provider.ts');
    for (const method of ['getCloseFriendOverview', 'applyCloseFriend', 'acceptCloseFriend', 'rejectCloseFriend', 'dissolveCloseFriend', 'setCloseFriendRemark', 'claimCloseFriendReward', 'markCloseFriendInteractionsViewed', 'markCloseFriendApplicationsViewed']) {
        assert.ok(provider.includes(`${method}:`), `provider 缺少 ${method}`);
    }

    const options = read('core/src/config/closeFriendOptions.ts');
    assert.match(options, /RELATION_CATALOG/);
    assert.match(options, /REMARK_CATALOG/);
    assert.match(options, /maxCount/);
    assert.match(options, /minIntimacy/);
    assert.match(options, /levels/);

    const service = read('core/src/services/close-friend.ts');
    for (const fn of ['getCloseFriendOverview', 'applyCloseFriend', 'acceptCloseFriend', 'rejectCloseFriend', 'dissolveCloseFriend', 'setCloseFriendRemark', 'claimCloseFriendReward', 'markInteractionsViewed', 'markApplicationsViewed']) {
        assert.match(service, new RegExp(`function ${fn}`), `服务缺少 ${fn}`);
    }
    assert.match(service, /networkEvents\.on\('disconnected', resetCloseFriendCache\)/);
});
