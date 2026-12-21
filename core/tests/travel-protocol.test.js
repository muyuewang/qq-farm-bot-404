const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const { createTravelService } = require('../dist/services/activity-center/travel');
const { runWithLedgerSource } = require('../dist/utils/request-context');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/travel-capture.json'), 'utf8'));
const hex = (value) => Buffer.from(String(value || ''), 'hex');

const TYPE_NAMES = [
    'TravelData',
    'GetTravelInfoReply',
    'GetTravelRedDotReply',
    'ClaimInitialItemReply',
    'GetMapRequest',
    'GetMapReply',
    'GetDiariesRequest',
    'GetDiariesReply',
    'ListSentInvitesReply',
    'ListReceivedInvitesReply',
    'PlaceItemRequest',
    'PlaceItemReply',
    'SendInviteRequest',
    'SendInviteReply',
    'ClaimLetterRequest',
    'ClaimLetterReply',
    'ClaimSettleRequest',
    'ClaimSettleReply',
];

async function loadTypes() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/travelpb.proto'),
        path.join(__dirname, '../src/proto/dogpb.proto'),
        path.join(__dirname, '../src/proto/shoppb.proto'),
        path.join(__dirname, '../src/proto/cardbookpb.proto'),
    ], { keepCase: true });
    const types = {};
    for (const name of TYPE_NAMES) types[`Travel${name}`] = root.lookupType(`gamepb.travelpb.${name}`);
    // 收回守护宠物用的是 DogService 的类型，key 不加 Travel 前缀
    for (const name of [
        'GetDogInfoRequest', 'GetDogInfoReply',
        'WithdrawDogRequest', 'WithdrawDogReply',
        'DeployDogRequest', 'DeployDogReply',
    ])
        types[name] = root.lookupType(`gamepb.dogpb.${name}`);
    // 行囊购买复用 shoppb 的 BuyGoodsRequest/Reply，key 不加前缀
    for (const name of ['BuyGoodsRequest', 'BuyGoodsReply']) types[name] = root.lookupType(`gamepb.shoppb.${name}`);
    // 卡册刷新属于明信片分区，注册完全部 CardBookService 消息类型
    for (const name of [
        'GetCardBookRequest', 'GetCardBookReply',
        'GetDailyQuotaRequest', 'GetDailyQuotaReply',
        'GetFriendCardCountsRequest', 'GetFriendCardCountsReply',
        'UnlockCardByFragmentRequest', 'UnlockCardByFragmentReply',
        'GetCardInboxRequest', 'GetCardInboxReply',
        'CardOrderRequest', 'GiftCardReply', 'RequestCardReply',
        'ClaimCardGiftRequest', 'ClaimCardGiftReply',
        'AgreeCardRequestRequest', 'AgreeCardRequestReply',
        'RejectCardRequestRequest', 'RejectCardRequestReply',
        'ClearNewCardsRequest', 'ClearNewCardsReply',
        'ClaimBookProgressRewardRequest', 'ClaimBookProgressRewardReply',
    ])
        types[`CardBook${name}`] = root.lookupType(`gamepb.cardbookpb.${name}`);
    return types;
}

const decode = (types, name, body) => types[`Travel${name}`].toObject(
    types[`Travel${name}`].decode(body),
    { longs: String, arrays: true },
);

/** 把 DTO 从依赖里解耦：只需要 sendMsgAsync 回放 fixture，其余给最小实现。 */
function buildHarness(types, replies, errors = {}, overrides = {}) {
    const sent = [];
    /** 每个方法的调用次数，供 errors[method] 数组按次数注入失败（测重试/退避）。 */
    const callCounts = {};
    const service = createTravelService({
        types,
        // 测试免等待；生产走 400ms / 800ms 退避。
        invitesRetryDelays: [0, 0, 0],
        sendMsgAsync: async (serviceName, method, body, options) => {
            const count = callCounts[method] = (callCounts[method] || 0) + 1;
            sent.push({ serviceName, method, body: Buffer.from(body), options });
            const injected = errors[method];
            // 数组按调用次数注入（元素可为 undefined = 这次成功）；对象则保持旧的「每次都失败」语义。
            const failure = Array.isArray(injected) ? injected[count - 1] : injected;
            if (failure) return { body: Buffer.alloc(0), meta: { error_code: failure.code, error_message: failure.message || '' } };
            const body_ = replies[method];
            // 空字符串是合法的空 protobuf 回包（如 ListReceivedInvites），不能当「缺 fixture」。
            if (body_ === undefined) throw new Error(`fixture 缺少 ${method} 回包`);
            return { body: hex(body_), meta: { error_code: 0 } };
        },
        getBag: async () => ({ items: [] }),
        getBagItems: (bag) => bag.items || [],
        getServerTimeSec: () => 1796960000,
        int64String: (value) => (value == null ? '0' : String(value)),
        int64Number: (value) => Number(value || 0),
        itemDto: (item) => ({
            id: String(item?.id ?? '0'),
            count: String(item?.count ?? '0'),
            name: '',
            image: '',
            rarity: 0,
        }),
        businessError: (code, message) => Object.assign(new Error(message), { code }),
        serializeMutation: (operation) => operation(),
        ...overrides,
    });
    return { service, sent };
}

const replies = {
    GetTravelInfo: fixture.replies.GetTravelInfo,
    ListSentInvites: fixture.replies.ListSentInvites,
    ListReceivedInvites: '',
    PlaceItem: fixture.replies.PlaceItem,
    SendInvite: fixture.replies.SendInvite,
    ClaimInitialItem: fixture.replies.ClaimInitialItem,
    // GetMap 实测 22B：{1: [{1: 4010101(成都), 2: 到访时刻, 3: 1 次, 4: 1, 5: packed 卡牌}]}
    GetMap: '0a1408f5e0f40110b8c1eed806180120012a03a2e167',
    GetCardInbox: '',
};

test('TravelInfo 的字段号与抓包一致', async () => {
    const types = await loadTypes();
    const reply = decode(types, 'GetTravelInfoReply', hex(fixture.replies.GetTravelInfo));
    const data = reply.data;
    assert.equal((data.foods || []).length, 10, '食物图鉴应为 10 条');
    assert.equal(String(data.foods[0].food_id), '8010011');
    assert.equal(String(data.foods[0].entry_id), '30001');
    assert.equal(String(data.foods[0].tier.field_1), '4');
    assert.equal(String(data.foods[0].tier.field_2), '1');
    // 未设置时间 = DateTime.MinValue 折成 Unix 秒，解出来是负数
    assert.equal(String(data.foods[0].field_12), '-62135596800');
    assert.deepEqual(
        { title: data.foods[0].condition.title, value: data.foods[0].condition.value },
        { title: '最低等级', value: '30' },
    );
    // proto3 不写默认值：初始状态 status=0 时字段缺失
    assert.equal(Number(data.status || 0), 0);
});

test('出发后的 TravelInfo 带 status=1、行程时间与邀请码', async () => {
    const types = await loadTypes();
    const reply = decode(types, 'GetTravelInfoReply', hex(fixture.replies['GetTravelInfo#2']));
    const data = reply.data;
    assert.equal(Number(data.status), 1);
    // field 1/2 是 repeated：拥有列表 + 每只狗的状态（0 空闲 / 2 旅行中）
    assert.deepEqual((data.trip.owned_dogs || []).map(slot => String(slot.dog_id)), ['90031']);
    const travelingDog = (data.trip.dog_states || []).find(slot => Number(slot.state) === 2);
    assert.equal(String(travelingDog && travelingDog.dog_id), '90031');
    assert.equal(Number(data.trip.begin_time), 1796959048);
    assert.equal(Number(data.trip.end_time), 1796972728);
    assert.equal(data.invite_code, 'cc29ddc1-1aa5-4d6e-976c-7222cd9c790d');
});

test('ListSentInvites 解出已完成邀请的好友', async () => {
    const types = await loadTypes();
    const reply = decode(types, 'ListSentInvitesReply', hex(fixture.replies.ListSentInvites));
    assert.equal((reply.invites || []).length, 5);
    assert.equal(String(reply.invites[0].friend.uid), '1006806548');
    assert.equal(reply.invites[0].friend.nickname, '风筝有风');
    assert.equal(Number(reply.total), 5);
});

test('SendInvite 的 uid 必须是 bytes 里的 varint，不是 int64 字段', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, replies);
    const result = await service.sendTravelInvite(undefined, '1006806548');
    assert.equal(result.status, 1);
    assert.equal(result.expireMinutes, 30);
    assert.equal(result.inviteCode, 'cc29ddc1-1aa5-4d6e-976c-7222cd9c790d');

    const call = sent.find(entry => entry.method === 'SendInvite');
    assert.ok(call, '应发出 SendInvite 请求');
    // 抓包实测请求体 7 字节：0A 05 94 CC 8A E0 03
    assert.equal(call.body.toString('hex'), '0a0594cc8ae003');
    assert.equal(call.body.toString('hex'), fixture.requests.SendInvite, '应与抓包请求体逐字节一致');
});

test('PlaceItem 用配置 id 出发并回传行程', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, replies);
    const trip = await service.placeTravelItem(undefined, {
        foodId: '8010011',
        toyId: '70110003',
        dogId: '90031',
    });
    const call = sent.find(entry => entry.method === 'PlaceItem');
    assert.equal(call.body.toString('hex'), fixture.requests.PlaceItem, '应与抓包 28B 请求体一致');
    assert.equal(trip.status, 1);
    assert.equal(trip.dogId, '90031');
    // PlaceItem 回包的 3/4 都是出发时刻，结束时间要等下一条 GetTravelInfo
    assert.equal(trip.beginTime, 1796959048);
    assert.equal(trip.endTime, 1796959048);
    assert.equal(trip.travelMinutes, 0);
    assert.equal(trip.remaining.length, 2, '回包带扣减后的剩余库存');
});

// TravelData.status 是行程序号：第 1 次出发=1、第 2 次出发=2、领完结算=0。
// 2026-12-12 真实踩坑：拿 status!==1 判成败，把一天内第 2 次出发
// （服务端已受理、狗已在路上）误报成「出发未被服务端接受」。
test('第 2 次出发：回包 status=2（行程序号）不得误判失败', async () => {
    const types = await loadTypes();
    const PlaceItemReply = types.TravelPlaceItemReply;
    const replyBody = PlaceItemReply.encode(PlaceItemReply.fromObject({
        data: {
            status: 2,
            trip: { field_3: '1797100000' },
            remaining: [{ id: '8010011', count: '0' }],
        },
    })).finish();
    const { service } = buildHarness(types, { PlaceItem: replyBody.toString('hex') });
    const trip = await service.placeTravelItem(undefined, {
        foodId: '8010011',
        dogId: '90031',
    });
    assert.equal(trip.status, 2, '行程序号原样透传给前端');
    assert.equal(trip.beginTime, 1797100000, '出发时刻来自 trip.field_3');
});

test('PlaceItem 回包没有行程时间也没有旅行中的狗时仍判失败', async () => {
    const types = await loadTypes();
    const PlaceItemReply = types.TravelPlaceItemReply;
    const replyBody = PlaceItemReply.encode(PlaceItemReply.fromObject({
        data: { status: 0 },
    })).finish();
    const { service } = buildHarness(types, { PlaceItem: replyBody.toString('hex') });
    await assert.rejects(
        () => service.placeTravelItem(undefined, { foodId: '8010011', dogId: '90031' }),
        /出发未被服务端接受/,
    );
});

test('旅行中的 GetTravelInfo 给出完整时间窗', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, {
        ...replies,
        GetTravelInfo: fixture.replies['GetTravelInfo#2'],
    });
    const activity = await harness.service.getTravelActivity(undefined);
    assert.equal(activity.trip.status, 1);
    assert.equal(activity.trip.beginTime, 1796959048);
    assert.equal(activity.trip.endTime, 1796972728);
    assert.equal(activity.trip.travelMinutes, 228);
    // 服务端时间 1796960000 落在行程内，剩余约 3.8 小时
    assert.equal(activity.trip.remainingSec, 12728);
    assert.equal(activity.trip.inviteCode, 'cc29ddc1-1aa5-4d6e-976c-7222cd9c790d');
});

test('活动 DTO 汇总配置表：11 城、10 食物、5 玩具、40 张明信片', async () => {
    const types = await loadTypes();
    const { service } = buildHarness(types, replies);
    const activity = await service.getTravelActivity(undefined);
    assert.equal(activity.activityId, '2026122501');
    assert.equal(activity.cities.length, 11);
    assert.equal(activity.cities.filter(city => city.hidden).length, 1, '熊猫基地是隐藏地点');
    assert.equal(activity.foods.length, 10);
    assert.equal(activity.toys.length, 5);
    assert.equal(activity.collection.total, 40);
    assert.equal(activity.collection.owned, 0);
    assert.deepEqual(
        activity.collection.rewards.map(row => row.target),
        [5, 10, 20, 30, 40],
    );
    // 卡片星级来自 ItemInfo.rarity：茶馆 1★
    const teahouse = activity.collection.cards.find(card => card.name === '茶馆');
    assert.equal(teahouse.rarity, 1);
    assert.equal(teahouse.city, '成都');
    assert.equal(teahouse.owned, false);
    // 信纸模板来自 catalog.letters；真正的游记日记走 GetDiaries（夹具里未提供，为空）
    assert.equal(activity.letterTemplates.length, 20);
    assert.ok(Array.isArray(activity.diaries));
    assert.equal(activity.invites.sent.length, 5);
});

// 路由 → provider → worker 是两段手写白名单，漏一处就只会在运行时炸
// `ctx.provider[providerMethod] is not a function`（2026-12-11 真实踩过）。
// 这条用例把三处方法名钉在一起，新增路由时不用靠记性。
test('旅行路由用到的每个方法在 provider 与 worker 都有实现', () => {
    const routeSrc = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'controllers', 'admin', 'activity-center', 'travel-routes.ts'),
        'utf8',
    );
    const providerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime', 'data-provider.ts'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'worker-api.ts'), 'utf8');

    const names = new Set();
    for (const match of routeSrc.matchAll(/mountGet\([^,]+,\s*'([A-Za-z0-9_]+)'/g)) names.add(match[1]);
    for (const match of routeSrc.matchAll(/ctx\.provider\.([A-Za-z0-9_]+)\(/g)) names.add(match[1]);

    assert.ok(names.size >= 10, `应解析出至少 10 个方法，实际 ${names.size}`);
    const missingProvider = [...names].filter(name => !new RegExp(`\\b${name}:`).test(providerSrc));
    const missingWorker = [...names].filter(name => !workerSrc.includes(`case '${name}':`));
    assert.deepEqual(missingProvider, [], 'data-provider 缺少这些方法');
    assert.deepEqual(missingWorker, [], 'worker 缺少这些 case');
});

// ===== 同游（2026-12-11 15:04 大小号实测，fixture.coop） =====

const coop = fixture.coop;

test('同游出发：PlaceItem 带邀请人 uid 与邀请码，报文与抓包 68B 逐字节一致', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, { PlaceItem: coop.replies.PlaceItem });
    const trip = await service.placeTravelItem(undefined, {
        foodId: '8010011',
        toyId: '70110003',
        dogId: '90031',
        companionUid: '1220537209',
        inviteCode: '9c5cdb1e-3f0c-483b-8b7a-035e1e84c03b',
    });
    const call = sent.find(entry => entry.method === 'PlaceItem');
    assert.equal(call.body.toString('hex'), coop.requests.PlaceItem, 'field 4/5/6 = 邀请人 uid / 1 / 邀请码');
    assert.equal(trip.status, 1);
});

test('同游出发缺少邀请码时直接拒绝，不发请求', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, { PlaceItem: coop.replies.PlaceItem });
    await assert.rejects(
        () => service.placeTravelItem(undefined, {
            foodId: '8010011', toyId: '70110003', dogId: '90031', companionUid: '1220537209',
        }),
        /缺少邀请码/,
    );
    assert.equal(sent.length, 0);
});

test('收到邀请是扁平结构：uid / 昵称 / 总时长 / 邀请码', async () => {
    const types = await loadTypes();
    const decoded = decode(types, 'ListReceivedInvitesReply', hex(coop.replies.ListReceivedInvites));
    const row = decoded.invites[0];
    assert.equal(String(row.uid), '1220537209');
    assert.equal(row.nickname, '沐月');
    assert.equal(String(row.duration_sec), '11952', '总秒数，界面显示「总时长 3.3时」');
    assert.equal(String(row.duration_min), '240', '与出发页「约 4 小时」一致');
    assert.equal(row.invite_code, '9c5cdb1e-3f0c-483b-8b7a-035e1e84c03b');
});

test('好友状态位：3=好友旅行中，带出发/归家时刻，顺序按可邀请优先', async () => {
    const types = await loadTypes();
    const { service } = buildHarness(types, {
        GetTravelInfo: coop.replies.PlaceItem,
        ListSentInvites: coop.replies.ListSentInvites,
        ListReceivedInvites: coop.replies.ListReceivedInvites,
    });
    const activity = await service.getTravelActivity(undefined);
    const rows = activity.invites.sent;
    assert.equal(rows.length, 4);

    const traveling = rows.filter(row => row.state === 3);
    assert.equal(traveling.length, 1);
    assert.equal(traveling[0].nickname, '沐月');
    assert.equal(traveling[0].beginTime, 1796972487);
    assert.equal(traveling[0].endTime, 1796984439);

    // 可邀请的必须排在旅行中的前面（与客户端列表一致）
    const firstTraveling = rows.findIndex(row => row.state === 3);
    const lastInvitable = rows.map(row => row.state).lastIndexOf(1);
    assert.ok(firstTraveling > lastInvitable, '可邀请的好友应排在旅行中的好友之前');

    assert.equal(activity.invites.received[0].uid, '1220537209');
    assert.equal(activity.invites.received[0].durationSec, 11952);
    assert.equal(activity.invites.inviteWindowSec, 3600, 'TravelBase.invite_minutes = 60');
    assert.equal(activity.invites.inviteDeadline, activity.trip.beginTime + 3600);
});

test('旅行归来 status=2 待结算，trip 的两份狗列表都是 repeated', async () => {
    const types = await loadTypes();
    const reply = decode(types, 'GetTravelInfoReply', hex(fixture.settle.replies.GetTravelInfo));
    const data = reply.data;
    assert.equal(Number(data.status), 2, '2 = 已归家待领取');
    assert.deepEqual((data.trip.owned_dogs || []).map(slot => String(slot.dog_id)), ['90002', '90031']);
    const traveling = (data.trip.dog_states || []).find(slot => Number(slot.state) === 2);
    assert.equal(String(traveling && traveling.dog_id), '90002', '旅行中的是牧羊犬，另一只空闲');
});


test('TravelData.basic = 宠物游历等级 + 当前等级内经验（结算 259 经验后 1→2、余 59）', async () => {
    // 2026-12-11 15:21 结算后的 GetTravelInfo：basic = {level:2, exp:59}
    //   0a 06            data
    //     0a 04          basic
    //       08 02        level 2
    //       10 3b        exp 59
    const types = await loadTypes();
    const reply = decode(types, 'GetTravelInfoReply', hex('0a060a040802103b'));
    assert.equal(Number(reply.data.basic.level), 2);
    assert.equal(Number(reply.data.basic.exp), 59);
    // 等级表：1 级升 2 级需 200 经验，259 - 200 = 59，与回包完全吻合
    assert.equal(259 - 200, Number(reply.data.basic.exp));
});

test('DTO：等级/经验、宠物特长与旅行加快百分比', async () => {
    const types = await loadTypes();
    const { service } = buildHarness(types, {
        ...replies,
        GetTravelInfo: '0a060a040802103b',
        GetDogInfo: '',
    });
    const dto = await service.getTravelActivity();
    assert.equal(dto.level, 2);
    assert.equal(dto.exp, 59);
    assert.ok(dto.nextLevelExp > 0);
    const bixiong = dto.dogs.find(dog => dog.id === '90031');
    assert.equal(bixiong.name, '比熊犬');
    assert.equal(bixiong.speedBonus, 5, '速度 500 → 旅行加快 +5%');
    assert.deepEqual(bixiong.skillList.map(skill => skill.name), ['长见识', '伴手礼']);
    const jianmei = dto.dogs.find(dog => dog.id === '90001');
    assert.deepEqual(jianmei.skillList.map(skill => skill.name), ['导航仪']);
});

test('出行宠物名用配置真名：90002 → 牧羊犬（不再拼「宠物犬 90002（速度 100）」）', async () => {
    const types = await loadTypes();
    const { service } = buildHarness(types, {
        ...replies,
        GetTravelInfo: fixture.settle.replies.GetTravelInfo,
        GetDogInfo: '',
    });
    const dto = await service.getTravelActivity();
    assert.equal(dto.trip.dogId, '90002');
    assert.equal(dto.trip.dogName, '牧羊犬');
    assert.ok(!dto.trip.dogName.includes('速度'), '界面顶部只显示狗名，速度在卡片上以百分比展示');
});

test('启用看护：DeployDog 请求 {dog_id} 逐字节对齐抓包，另一只狗在旅行中也能启用', async () => {
    // 2026-12-11「看护和收回.har」：请求 `08 af bf 05`（bodyLen 4），回包同值 90031。
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, {
        ...replies,
        GetTravelInfo: fixture.settle.replies.GetTravelInfo, // status=2，90002 在路上
        DeployDog: '08afbf05',
    });
    const result = await service.deployTravelDog('acc', '90031');
    const call = sent.find(item => item.method === 'DeployDog');
    assert.equal(call.serviceName, 'gamepb.dogpb.DogService');
    assert.equal(call.body.toString('hex'), '08afbf05');
    assert.equal(result.dogId, '90031');
    assert.equal(result.guardDogId, '90031');
    assert.equal(result.name, '比熊犬');
    await assert.rejects(() => service.deployTravelDog('acc', ''), /宠物犬 id 无效/);
    await assert.rejects(() => service.deployTravelDog('acc', '123456'), /宠物犬不存在/);
});

test('同行名单只认实时下发：ListSentInvites 的 state=6 不再冒充本次同行者', async () => {
    const types = await loadTypes();
    const body = Buffer.from(types.TravelListSentInvitesReply.encode(
        types.TravelListSentInvitesReply.fromObject({
            invites: [
                // 已同行：服务端只给人数，名单靠这一行还原
                { friend: { uid: 1224669173, nickname: '非仙', avatar: 'https://example.test/a.png' }, state: 6 },
                { friend: { uid: 1256214995, nickname: '梦玩c' }, state: 1 },
            ],
        }),
    ).finish()).toString('hex');
    const { service } = buildHarness(types, {
        ...replies,
        GetTravelInfo: fixture.replies.GetTravelInfo,
        ListSentInvites: body,
    });
    const dto = await service.getTravelActivity();
    // state=6 是持久结伴标记，单人出行时把它显示成「同行中」会误导用户。
    assert.equal(dto.invites.companions.length, 0);
    assert.equal(dto.invites.companionCount, 0);
    assert.equal(dto.invites.sent.length, 2, '好友列表本身照常下发');
});

test('收回守护宠物：WithdrawDog 请求体为空，回包 dog_id = 刚刚收回的那只', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, { ...replies, WithdrawDog: '08afbf05' });
    const result = await service.withdrawTravelDog('acc');
    const call = sent.find(item => item.method === 'WithdrawDog');
    assert.equal(call.serviceName, 'gamepb.dogpb.DogService');
    assert.equal(call.body.length, 0, '抓包三例 WithdrawDog 请求体都是空');
    assert.equal(result.dogId, '90031');
});


test('好友状态：state 4 = 疲劳中，排在可邀请/已同行/旅行中之后', async () => {
    // 2026-12-11「疲劳中.har」实测：1006806548 的状态从 1 变成 4，界面按钮变灰「疲劳中」。
    // 客户端没有状态码枚举表，这里锁住我们的排序与透传行为。
    const types = await loadTypes();
    const encode = (invites) => Buffer.from(types.TravelListSentInvitesReply.encode(
        types.TravelListSentInvitesReply.fromObject({ invites }),
    ).finish()).toString('hex');
    const body = encode([
        { friend: { uid: 1006806548, nickname: '风筝有风' }, state: 4 },
        { friend: { uid: 1256214995, nickname: '梦玩c' }, state: 1 },
        { friend: { uid: 1114274209, nickname: 'Hello' }, state: 3, begin_time: 1796962309 },
    ]);
    const { service } = buildHarness(types, {
        ...replies,
        GetTravelInfo: fixture.replies.GetTravelInfo,
        ListSentInvites: body,
    });
    const dto = await service.getTravelActivity();
    const rows = dto.invites.sent;
    assert.deepEqual(rows.map(row => row.state), [1, 3, 4], '可邀请 → 旅行中 → 疲劳中');
    assert.equal(rows[2].nickname, '风筝有风');
});


test('信件：TravelData.field 9 解出 dog/奖励（抓包 20 金豆豆），ClaimLetter 请求 0801', async () => {
    // 2026-12-11「信.har」TravelData.field 9 =
    //   {1:1 待领取, 2:5, 3:1796978433, 4:[{1005,20}], 5:90003, 6:1796972487}
    const types = await loadTypes();
    const data = types.TravelTravelData.encode(types.TravelTravelData.fromObject({
        letters: [{
            state: 1,
            letter_id: 5,
            created_at: 1796978433,
            rewards: [{ id: 1005, count: 20 }],
            dog_id: 90003,
            begin_time: 1796972487,
        }],
    })).finish();
    // GetTravelInfoReply{ data = field 1 }
    const replyHex = Buffer.concat([Buffer.from([0x0a, data.length]), Buffer.from(data)]).toString('hex');

    const { service, sent } = buildHarness(types, {
        ...replies,
        GetTravelInfo: replyHex,
        ClaimLetter: '0a0508ed071014',
    });
    const dto = await service.getTravelActivity();
    assert.equal(dto.letters.length, 1);
    assert.equal(dto.letters[0].state, 1);
    assert.equal(dto.letters[0].letterId, '5');
    assert.equal(dto.letters[0].dogId, '90003');
    assert.equal(dto.letters[0].dogName, '斑点狗');
    assert.deepEqual(dto.letters[0].rewards, [{ id: '1005', count: 20, name: '金豆豆' }]);

    const result = await service.claimTravelLetter('acc');
    const call = sent.find(item => item.method === 'ClaimLetter');
    assert.equal(call.serviceName, 'gamepb.travelpb.TravelService');
    assert.equal(call.body.toString('hex'), '0801', '抓包请求 {letter_state:1}');
    assert.deepEqual(result.rewards, [{ id: '1005', count: 20 }]);
});

test('同行名单：TravelData.field 11 是 repeated 好友，人数 = 列表长度', async () => {
    const types = await loadTypes();
    const data = types.TravelTravelData.encode(types.TravelTravelData.fromObject({
        companions: [
            { uid: 1224669173, nickname: '非仙', avatar: 'https://example.test/f.png', flag: 1 },
        ],
    })).finish();
    const replyHex = Buffer.concat([Buffer.from([0x0a, data.length]), Buffer.from(data)]).toString('hex');
    const { service } = buildHarness(types, {
        ...replies,
        GetTravelInfo: replyHex,
    });
    const dto = await service.getTravelActivity();
    assert.equal(dto.invites.companions.length, 1);
    assert.equal(dto.invites.companions[0].nickname, '非仙');
    assert.equal(dto.invites.companionCount, 1);
    assert.equal(dto.invites.alreadyCompanion, true);
});

test('行囊购买：BuyGoodsRequest {goods_id:30001,num:1} 与抓包字节一致', async () => {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/shoppb.proto'),
        path.join(__dirname, '../src/proto/corepb.proto'),
    ], { keepCase: true });
    const request = root.lookupType('gamepb.shoppb.BuyGoodsRequest');
    const bytes = request.encode(request.fromObject({ goods_id: 30001, num: 1 })).finish();
    // 2026-12-11「购买行囊食物2.har」SEND 解密后的 6 字节真实请求体
    assert.equal(bytes.toString('hex'), '08b1ea011001');
    const decoded = request.decode(bytes);
    assert.equal(String(decoded.goods_id), '30001');
    assert.equal(String(decoded.num), '1');

    // 回包 get_items / cost_items 是 repeated corepb.Item，字段号与项目内其他奖励一致
    const reply = root.lookupType('gamepb.shoppb.BuyGoodsReply');
    const replyBytes = reply.encode(reply.fromObject({
        get_items: [{ id: 8010011, count: 1 }],
        cost_items: [{ id: 1001, count: 10000 }],
    })).finish();
    const replyDecoded = reply.decode(replyBytes);
    assert.equal(String(replyDecoded.get_items[0].id), '8010011');
    assert.equal(String(replyDecoded.cost_items[0].count), '10000');
});

// ===== 游历结算 / 不带玩具出发（2026-12-11 15:21 抓包 + 逐帧对照） =====

/** 构造一份 TravelData：settleClaimed=true 时带 0x65 已领标记。 */
function travelInfoHex(types, { settle = 'pending', status = 1, beginTime = 0, endTime = 0 } = {}) {
    const replyType = types.TravelGetTravelInfoReply;
    const settleData = settle === 'none' ? undefined : {
        field_1: settle === 'claimed' ? Buffer.from([0x65]) : Buffer.alloc(0),
        cities: [{ city_id: 4010101, end_time: 1796972728, field_3: 1, field_4: 1 }],
        field_3: Buffer.from([1]),
    };
    const bytes = replyType.encode(replyType.fromObject({
        data: {
            status,
            basic: { level: 2, exp: 59 },
            trip: {
                owned_dogs: [{ dog_id: 90031, state: 1796987128 }],
                dog_states: [{ dog_id: 90031, state: 3 }],
                ...(beginTime > 0 ? { begin_time: String(beginTime) } : {}),
                ...(endTime > 0 ? { end_time: String(endTime) } : {}),
            },
            settle: settleData,
        },
    })).finish();
    return Buffer.from(bytes).toString('hex');
}

test('游历结算待领判据：已领标记 / 行程序号 / 行程时间 / cities 缺失', async () => {
    const types = await loadTypes();
    const now = 1796960000; // harness 注入的 getServerTimeSec
    // status 不是状态枚举（归家待结算时仍保留上一次行程序号），不能拿来判「旅行中」；
    // status=0 表示这一程已结算完，是「绝不可能待领」的兜底。
    const pending = buildHarness(types, { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'pending', status: 1 }) });
    assert.equal((await pending.service.getTravelActivity(undefined)).settlePending, true);

    const claimed = buildHarness(types, { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'claimed', status: 0 }) });
    assert.equal((await claimed.service.getTravelActivity(undefined)).settlePending, false);

    const traveling = buildHarness(types, {
        ...replies,
        GetTravelInfo: travelInfoHex(types, { settle: 'none', status: 2, beginTime: now - 120, endTime: now + 3600 }),
    });
    assert.equal((await traveling.service.getTravelActivity(undefined)).settlePending, false, '还在路上不领结算');

    // 实网复现：归家待结算时 settle 整段不下发，只认 cities 会漏判，PlaceItem 必回 1049003。
    const noCities = buildHarness(types, {
        ...replies,
        GetTravelInfo: travelInfoHex(types, { settle: 'none', status: 4, beginTime: now - 7200, endTime: now - 3600 }),
    });
    assert.equal((await noCities.service.getTravelActivity(undefined)).settlePending, true,
        'status>0 且没有狗在路上 = 有一份待领结算');

    const settled = buildHarness(types, { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'none', status: 0 }) });
    assert.equal((await settled.service.getTravelActivity(undefined)).settlePending, false);
});

test('同游邀请窗口：第 2 次出发（status=2）且出发未超 1 小时可邀请', async () => {
    const types = await loadTypes();
    // harness 注入的 getServerTimeSec 固定值（见 buildHarness），时间锚点必须用它
    const now = 1796960000;
    // 刚出发 2 分钟（行程序号 2）：TravelData.status 不是状态枚举，判定只能看时间窗
    const fresh = buildHarness(types, {
        ...replies,
        GetTravelInfo: travelInfoHex(types, { settle: 'none', status: 2, beginTime: now - 120, endTime: now + 3600 }),
    });
    assert.equal((await fresh.service.getTravelActivity(undefined)).invites.inviteOpen, true, '窗口内可邀请');

    // 出发已超 1 小时：窗口关闭
    const stale = buildHarness(types, {
        ...replies,
        GetTravelInfo: travelInfoHex(types, { settle: 'none', status: 2, beginTime: now - 4000, endTime: now + 3600 }),
    });
    assert.equal((await stale.service.getTravelActivity(undefined)).invites.inviteOpen, false, '超时窗口关闭');
});

test('SendInvite 回 status=3 时回读邀请列表核实，不凭单字段判死', async () => {
    const types = await loadTypes();
    const SendReply = types.TravelSendInviteReply;
    const ListReply = types.TravelListSentInvitesReply;
    const sendHex = Buffer.from(SendReply.encode(SendReply.fromObject({ status: 3, expire_minutes: 30 })).finish()).toString('hex');
    const sentHex = (state, pending = 0) => Buffer.from(ListReply.encode(ListReply.fromObject({
        invites: [{ friend: { uid: '1006806548', nickname: '风筝有风' }, state, pending }],
        total: 1,
    })).finish()).toString('hex');

    // status=3 但列表带 pending 标记（state 仍是 1）→ 邀请实际已发出，放行并说明等响应
    const ok = buildHarness(types, { ...replies, SendInvite: sendHex, ListSentInvites: sentHex(1, 1) });
    const result = await ok.service.sendTravelInvite('acc1', '1006806548');
    assert.equal(result.status, 3);
    assert.match(result.note, /等待好友响应/);

    // state=6 是持久结伴标记，本活动内无需重复邀请
    const companion = buildHarness(types, { ...replies, SendInvite: sendHex, ListSentInvites: sentHex(6) });
    const mate = await companion.service.sendTravelInvite('acc1', '1006806548');
    assert.match(mate.note, /结伴好友/);

    // status=3 且列表仍是可邀请（state=1、无 pending）→ 真失败，报错带上好友状态便于定位
    const bad = buildHarness(types, { ...replies, SendInvite: sendHex, ListSentInvites: sentHex(1) });
    await assert.rejects(
        () => bad.service.sendTravelInvite('acc1', '1006806548'),
        err => /status=3/.test(err.message) && /状态 1/.test(err.message),
    );
});

test('ClaimSettle 请求体为空，回包是全量 TravelData（与 GetTravelInfo 同构）', async () => {
    const types = await loadTypes();
    const replyType = types.TravelClaimSettleReply;
    const bytes = replyType.encode(replyType.fromObject({
        data: {
            status: 0,
            basic: { level: 2, exp: 59 },
            trip: { dog_states: [{ dog_id: 90031, state: 0 }] },
            settle: {
                field_1: Buffer.from([0x65]),
                cities: [{ city_id: 4010101, end_time: 1796972728 }],
            },
        },
    })).finish();
    const harness = buildHarness(types, { ...replies, ClaimSettle: Buffer.from(bytes).toString('hex') });
    const result = await harness.service.claimTravelSettle(undefined);
    const call = harness.sent.find(entry => entry.method === 'ClaimSettle');
    assert.ok(call, '应发出 ClaimSettle');
    assert.equal(call.serviceName, 'gamepb.travelpb.TravelService');
    assert.equal(call.body.length, 0, '抓包实测请求体 0 字节');
    assert.equal(result.ok, true);
    assert.equal(result.trip.status, 0, '领完结算 status 回到 0');
});

/** 构造 ClaimSettle 回包：领成功时带 0x65 标记、status=0。 */
function claimSettleHex(types, { claimed = true, status = 0 } = {}) {
    const replyType = types.TravelClaimSettleReply;
    const bytes = replyType.encode(replyType.fromObject({
        data: {
            status,
            basic: { level: 2, exp: 59 },
            settle: {
                field_1: claimed ? Buffer.from([0x65]) : Buffer.alloc(0),
                cities: [{ city_id: 4010101, end_time: 1796972728, field_3: 1, field_4: 1 }],
                field_3: Buffer.from([1]),
            },
        },
    })).finish();
    return Buffer.from(bytes).toString('hex');
}

test('结算标记丢失不再误判待领：status=0 与已领结算单标识兜底', async () => {
    const types = await loadTypes();
    // 领完结算 status 归 0；即使结算单仍不带 0x65，也不能再领
    const settled = buildHarness(types, { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'pending', status: 0 }) });
    assert.equal((await settled.service.getTravelActivity(undefined)).settlePending, false);

    // 领成功后服务端又下发同一份结算单、却丢掉 0x65（运行日志里 1049013 的场景）
    const map = { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'pending', status: 1 }) };
    const h = buildHarness(types, map);
    assert.equal((await h.service.getTravelActivity(undefined)).settlePending, true);
    map.ClaimSettle = claimSettleHex(types);
    await h.service.claimTravelSettle(undefined);
    map.GetTravelInfo = travelInfoHex(types, { settle: 'pending', status: 1 });
    assert.equal((await h.service.getTravelActivity(undefined)).settlePending, false, '已领结算单标识生效');
    assert.equal((await h.service.getTravelActivity(undefined)).trip.settlePending, false);
});

test('ClaimSettle 返回 1049013 视为已领：alreadyClaimed 且清除待领状态', async () => {
    const types = await loadTypes();
    const map = { ...replies, GetTravelInfo: travelInfoHex(types, { settle: 'pending', status: 1 }) };
    const h = buildHarness(types, map, { ClaimSettle: { code: 1049013, message: '没有可领取的结算' } });
    const result = await h.service.claimTravelSettle(undefined);
    assert.equal(result.ok, true);
    assert.equal(result.alreadyClaimed, true);
    assert.equal((await h.service.getTravelActivity(undefined)).settlePending, false, '服务端已领后不再重复判待领');
});

test('ClaimInitialItem 返回 1049017 视为已领：alreadyClaimed 且不抛错', async () => {
    const types = await loadTypes();
    const h = buildHarness(types, replies, { ClaimInitialItem: { code: 1049017, message: '初始道具已领取' } });
    const result = await h.service.claimTravelInitialItem(undefined);
    assert.equal(result.ok, true);
    assert.equal(result.alreadyClaimed, true, '自动化据此永久置位，不再每轮重发空请求');
});

// ===== 实网复核后的兜底与降级（2026-12-12 / 12-13） =====

test('PlaceItem 撞 1049003 自动补领上一趟结算，用同一份行囊原样重发', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, {
        ...replies,
        ClaimSettle: claimSettleHex(types),
    }, { PlaceItem: [{ code: 1049003, message: '当前不能调整行囊' }] });
    const result = await service.placeTravelItem('acc', { foodId: '8010011', toyId: '70110003', dogId: '90031' });
    const calls = sent.filter(row => row.method === 'PlaceItem');
    assert.equal(calls.length, 2, '补领后重发一次');
    assert.equal(calls[0].body.toString('hex'), calls[1].body.toString('hex'), '同一份行囊原样重发');
    assert.equal(sent.filter(row => row.method === 'ClaimSettle').length, 1);
    assert.equal(result.autoSettled, true);
});

test('ClaimSettle 回 1049013 时出发不重发，抛原始错误', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, replies, {
        PlaceItem: { code: 1049003, message: '当前不能调整行囊' },
        ClaimSettle: { code: 1049013, message: '没有可领取的结算' },
    });
    await assert.rejects(
        () => service.placeTravelItem('acc', { foodId: '8010011', dogId: '90031' }),
        /1049003/,
    );
    assert.equal(sent.filter(row => row.method === 'PlaceItem').length, 1);
});

test('邀请列表撞网关限流：退避重试后读到，一直繁忙标 degraded', async () => {
    const types = await loadTypes();
    const busy = { code: 1000032, message: '网络繁忙，请稍候再试。' };
    const retry = buildHarness(types, replies, { ListSentInvites: [busy] });
    const dto = await retry.service.getTravelActivity();
    const retryCalls = retry.sent.filter(row => row.method === 'ListSentInvites');
    assert.equal(retryCalls.length, 2);
    assert.deepEqual(retryCalls[0].options?.expectedErrorCodes, [1000032], '限流尝试不该刷满 warn');
    assert.ok(dto.invites.sent.length > 0, '重试后名单照常读到');
    assert.equal(dto.invites.degraded, false);

    const allBusy = buildHarness(types, replies, { ListSentInvites: [busy, busy, busy] });
    const degraded = await allBusy.service.getTravelActivity();
    assert.equal(degraded.invites.degraded, true, '读不到要标记降级，前端沿用上次名单');
    assert.equal(degraded.invites.sent.length, 0);
    assert.equal(allBusy.sent.filter(row => row.method === 'ListSentInvites').length, 3);

    const hard = buildHarness(types, replies, { ListSentInvites: { code: 1049008, message: '参数错误' } });
    await hard.service.getTravelActivity();
    assert.equal(hard.sent.filter(row => row.method === 'ListSentInvites').length, 1, '非限流错误不重试');
});

test('邀请 pending 标记随 DTO 下发（state 仍是 1）', async () => {
    const types = await loadTypes();
    const ListReply = types.TravelListSentInvitesReply;
    const body = Buffer.from(ListReply.encode(ListReply.fromObject({
        invites: [{ friend: { uid: '1006806548', nickname: '风筝有风' }, state: 1, pending: 1 }],
    })).finish()).toString('hex');
    const { service } = buildHarness(types, { ...replies, ListSentInvites: body });
    const dto = await service.getTravelActivity();
    assert.equal(dto.invites.sent[0].state, 1);
    assert.equal(dto.invites.sent[0].pending, true);
});

test('BuyGoods 网关成功但回包越界：宽松解析，不当购买失败', async () => {
    const types = await loadTypes();
    const shopRoot = new protobuf.Root();
    await shopRoot.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/shoppb.proto'),
    ], { keepCase: true });
    types.BuyGoodsRequest = shopRoot.lookupType('gamepb.shoppb.BuyGoodsRequest');
    types.BuyGoodsReply = shopRoot.lookupType('gamepb.shoppb.BuyGoodsReply');
    // 线上回包 `42 0a`：field 8/wire 2 声明 10 字节却没有 payload，protobufjs 8 解码会抛越界。
    const { service, sent } = buildHarness(types, { ...replies, BuyGoods: '420a' });
    const result = await service.buyTravelFood('acc', '30001', 1);
    assert.equal(result.ok, true, '网关 error_code=0 就是已落账');
    assert.equal(sent.find(row => row.method === 'BuyGoods').body.toString('hex'), '08b1ea011001');
    // 宽松解析把越界的 unknown field 跳过，得到空 BuyGoodsReply，不再标 decodeFailed
    assert.equal(result.decodeFailed, false);
    assert.deepEqual(result.gained, []);
    assert.deepEqual(result.cost, []);
});

test('行囊购买：回包正常时仍解析获得的食物与消耗货币', async () => {
    const types = await loadTypes();
    const replyBytes = types.BuyGoodsReply.encode(types.BuyGoodsReply.fromObject({
        get_items: [{ id: 8010011, count: 1 }],
        cost_items: [{ id: 1001, count: 10000 }],
    })).finish();
    const { service } = buildHarness(types, { BuyGoods: Buffer.from(replyBytes).toString('hex') });
    const result = await service.buyTravelFood(undefined, '30001', 1);

    assert.equal(result.ok, true);
    assert.equal(result.decodeFailed, false);
    assert.equal(result.gained[0].id, '8010011');
    assert.equal(result.cost[0].id, '1001');
});

test('行囊购买带显式流水归因：手工与自动化前缀、数量总价正确', async () => {
    const types = await loadTypes();
    const replyBytes = types.BuyGoodsReply.encode(types.BuyGoodsReply.fromObject({
        get_items: [{ id: 8010011, count: 1 }],
        cost_items: [{ id: 1001, count: 10000 }],
    })).finish();

    const manual = buildHarness(types, { BuyGoods: Buffer.from(replyBytes).toString('hex') });
    await manual.service.buyTravelFood('acc', '30001', 1);
    const manualAttr = manual.sent.find(row => row.method === 'BuyGoods').options.ledgerAttribution;
    assert.deepEqual(manualAttr, {
        key: 'travel.manual.buy_food:8010011',
        label: '宠物旅行 已购买「宠物香肠」×1（金币 10000）',
        summary: '宠物旅行 购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
    });

    const auto = buildHarness(types, { BuyGoods: Buffer.from(replyBytes).toString('hex') });
    await runWithLedgerSource('宠物旅行自动', () => auto.service.buyTravelFood(undefined, '30001', 2));
    const autoAttr = auto.sent.find(row => row.method === 'BuyGoods').options.ledgerAttribution;
    assert.deepEqual(autoAttr, {
        key: 'travel.auto.buy_food:8010011',
        label: '宠物旅行自动 已购买「宠物香肠」×2（金币 20000）',
        summary: '宠物旅行自动 购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
    });
});

test('金豆来源的宠物来信领取也带显式归因，不再显示其他变动', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, { ...replies, ClaimLetter: '' });
    await runWithLedgerSource('宠物旅行自动', () => harness.service.claimTravelLetter());
    const attr = harness.sent.find(row => row.method === 'ClaimLetter').options.ledgerAttribution;
    assert.equal(attr.key, 'travel.auto.claim_letter');
    assert.equal(attr.label, '宠物旅行自动 已领取宠物来信奖励');
    assert.equal(attr.summary, '宠物旅行自动 领取宠物来信奖励');
    assert.equal(attr.method, 'TravelService.ClaimLetter');
});

test('玩具没库存时出发请求省略 toy 子消息', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, replies);
    await harness.service.placeTravelItem(undefined, { foodId: '8010011', toyId: '', dogId: '90031' });
    const call = harness.sent.find(entry => entry.method === 'PlaceItem');
    const decoded = types.TravelPlaceItemRequest.toObject(
        types.TravelPlaceItemRequest.decode(call.body), { longs: String },
    );
    assert.equal(String(decoded.food.id), '8010011');
    assert.equal(String(decoded.dog_id), '90031');
    assert.equal(decoded.toy, undefined, '没玩具就不发 field 2');
    assert.ok(!call.body.includes(0x12), '请求体里不应有 toy 的字段键');
});

test('getTravelInvites 只读两份邀请列表，不触发全量面板请求', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, {
        ListSentInvites: fixture.replies.ListSentInvites,
        ListReceivedInvites: '',
    });
    const result = await service.getTravelInvites();

    assert.deepEqual(sent.map(row => row.method), ['ListSentInvites', 'ListReceivedInvites']);
    assert.equal(result.degraded, false);
    assert.ok(Array.isArray(result.sent));
    assert.ok(Array.isArray(result.received));
});

test('分区刷新：行程与明信片各自只发当前 tab 需要的 RPC', async () => {
    const types = await loadTypes();
    const tripHarness = buildHarness(types, replies);
    const trip = await tripHarness.service.getTravelTrip(undefined);
    const tripMethods = tripHarness.sent.map(row => row.method);
    assert.deepEqual(tripMethods, ['GetTravelInfo', 'GetDogInfo', 'ListSentInvites', 'ListReceivedInvites']);
    assert.equal(trip.dogs.length > 0, true);
    assert.equal(trip.invites.degraded, false);

    const memoryHarness = buildHarness(types, replies);
    const memory = await memoryHarness.service.getTravelMemory(undefined);
    const memoryMethods = memoryHarness.sent.map(row => row.method);
    assert.deepEqual(memoryMethods, ['GetTravelInfo', 'GetDailyQuota', 'GetDiaries', 'GetCardBook', 'GetMap', 'GetCardInbox']);
    assert.equal(memory.collection.total, 40);
    assert.equal(memory.diaries.length >= 0, true);
});

test('地图：GetMap 的到访记录点亮对应城市并带出到访次数', async () => {
    const types = await loadTypes();
    const { service } = buildHarness(types, replies);
    const memory = await service.getTravelMemory(undefined);
    // 4010101 = 成都；回包里 visits=1，地图应点亮并记 1 次
    const chengdu = memory.cities.find(city => city.id === '4010101');
    assert.ok(chengdu, '配置表里应有成都');
    assert.equal(chengdu.discovered, true);
    assert.equal(chengdu.visits, 1);

    const map = await service.getTravelMap();
    assert.equal(map.ok, true);
    assert.deepEqual(map.cities.map(row => row.id), ['4010101']);
    assert.equal(map.cities[0].visits, 1);
});

test('行囊购买：宽松解析保留越界字段之前的合法字段', async () => {
    const types = await loadTypes();
    // 合法 get_items（field 2）+ 尾部越界 unknown field：合法字段不能被丢掉。
    const good = types.BuyGoodsReply.encode(types.BuyGoodsReply.fromObject({
        get_items: [{ id: 8010011, count: 1 }],
    })).finish();
    const mixed = Buffer.concat([Buffer.from(good), Buffer.from('420a', 'hex')]).toString('hex');
    const { service } = buildHarness(types, { BuyGoods: mixed });
    const result = await service.buyTravelFood(undefined, '30001', 1);

    assert.equal(result.ok, true);
    assert.equal(result.decodeFailed, false);
    assert.equal(result.gained[0].id, '8010011');
});

test('待结算只下发 field 5（pending）时仍判为待领', async () => {
    const types = await loadTypes();
    // 2026-12-12 那次「settle.cities 整段缺失」的待领结算：内容落在 TravelData.field 5。
    const body = types.TravelGetTravelInfoReply.encode({
        data: {
            status: 4,
            trip: { dog_states: [{ dog_id: 90002, state: 0 }] },
            pending: {
                cities: Buffer.from('f5e0f401', 'hex'),
                rewards: [{ kind: 5, parts: [{ item: { id: 1103, count: 259 } }] }],
            },
        },
    }).finish();
    const { service } = buildHarness(types, { ...replies, GetTravelInfo: body.toString('hex') });
    const trip = await service.getTravelTrip(undefined);
    assert.equal(trip.settlePending, true);
    assert.equal(trip.trip.pendingRewards, 1);
});

test('赠送 / 索要明信片：请求带随机串、好友 uid 与卡 id', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, { GiftCard: '', RequestCard: '0801' });
    await service.giftTravelCard(undefined, '1224669173', '1700002');
    await service.requestTravelCard(undefined, '1224669173', '1700003');

    assert.deepEqual(sent.map(row => row.method), ['GiftCard', 'RequestCard']);
    for (const call of sent) {
        assert.equal(call.serviceName, 'gamepb.cardbookpb.CardBookService');
        const decoded = types.CardBookCardOrderRequest.toObject(
            types.CardBookCardOrderRequest.decode(call.body), { longs: String, arrays: true },
        );
        assert.match(decoded.request, /^[0-9a-f-]{36}$/);
        assert.equal(decoded.uid, '1224669173');
    }
    assert.equal(String(types.CardBookCardOrderRequest.toObject(types.CardBookCardOrderRequest.decode(sent[0].body), { longs: String }).card_id), '1700002');
});

test('收取赠卡：重复卡折成碎片时标记 fragments', async () => {
    const types = await loadTypes();
    const body = types.CardBookClaimCardGiftReply.encode({
        card: { card_id: 1700002, count: 2 },
        rewards: [{ id: 1010, count: 5 }],
    }).finish();
    const { service, sent } = buildHarness(types, { ClaimCardGift: body.toString('hex') });
    const result = await service.claimTravelCardGift(undefined, '6f1d9c2a-1111-4d4d-8a8a-1b2c3d4e5f60');

    assert.equal(result.ok, true);
    assert.equal(result.fragments, true);
    assert.equal(result.count, 2);
    const decoded = types.CardBookClaimCardGiftRequest.decode(sent[0].body);
    assert.equal(decoded.message, '6f1d9c2a-1111-4d4d-8a8a-1b2c3d4e5f60');
});

test('同意 / 谢绝求卡与标为已读：请求体字段正确', async () => {
    const types = await loadTypes();
    const { service, sent } = buildHarness(types, { AgreeCardRequest: '', RejectCardRequest: '', ClearNewCards: '08011002' });
    await service.agreeTravelCardRequest(undefined, '11111111-2222-3333-4444-555555555555');
    await service.declineTravelCardRequest(undefined, '11111111-2222-3333-4444-555555555555');
    await service.markTravelCardsRead(undefined, ['1700002', '1700003']);

    assert.deepEqual(sent.map(row => row.method), ['AgreeCardRequest', 'RejectCardRequest', 'ClearNewCards']);
    const clear = types.CardBookClearNewCardsRequest.decode(sent[2].body);
    assert.deepEqual(clear.card_ids.map(String), ['1700002', '1700003']);
});

/**
 * 持卡回包（GetFriendCardCounts）只有 uid，没有昵称，但选人面板要显示名字。
 * 名字来源：同游名单 / 同行好友 / 收件箱里见过的昵称，缺的才回退好友列表（带 TTL）。
 */
function holdersFixtureHex(types, rows) {
    return types.CardBookGetFriendCardCountsReply
        .encode(types.CardBookGetFriendCardCountsReply.fromObject({ counts: rows }))
        .finish()
        .toString('hex');
}

test('持卡回包用同游名单补昵称：不再额外拉好友列表', async () => {
    const types = await loadTypes();
    const holders = holdersFixtureHex(types, [
        { uid: 1006806548, count: 2, valid: 1 },
        { uid: 1256214995, valid: 1 },
    ]);
    let friendListCalls = 0;
    const { service } = buildHarness(types, { ...replies, GetFriendCardCounts: holders }, {}, {
        getFriendList: async () => {
            friendListCalls++;
            return { game_friends: [] };
        },
    });

    // fixture 的 ListSentInvites：1006806548 风筝有风 / 1256214995 梦玩c
    await service.getTravelInvites();
    const rows = await service.getTravelCardHolders('1700002');

    assert.deepEqual(rows, [
        { uid: '1006806548', count: 2, tradeable: true, name: '风筝有风' },
        { uid: '1256214995', count: 0, tradeable: true, name: '梦玩c' },
    ]);
    assert.equal(friendListCalls, 0, '名单里已有名字就不该再发好友列表请求');
});

test('名单里没有的 uid 才回退好友列表，且十分钟内只拉一次', async () => {
    const types = await loadTypes();
    const holders = holdersFixtureHex(types, [
        { uid: 1220537209, count: 1, valid: 1 },
        { uid: 1000000001, valid: 1 },
    ]);
    let friendListCalls = 0;
    const { service } = buildHarness(types, { ...replies, GetFriendCardCounts: holders }, {}, {
        getFriendList: async () => {
            friendListCalls++;
            return { game_friends: [{ gid: 1220537209, name: '沐月' }] };
        },
    });

    const first = await service.getTravelCardHolders('1700002');
    assert.deepEqual(first, [
        { uid: '1220537209', count: 1, tradeable: true, name: '沐月' },
        // 好友列表里也没有这个人：回空串，前端退化成 uid 尾号
        { uid: '1000000001', count: 0, tradeable: true, name: '' },
    ]);
    assert.equal(friendListCalls, 1);

    await service.getTravelCardHolders('1700003');
    assert.equal(friendListCalls, 1, 'TTL 内的第二次查询不该再拉好友列表');
});

/**
 * 四川图鉴进度奖励（抓包 gate-obt 15:06/15:08，2026-12-16 实测修正）：
 * 请求体 4B 密文解密成 `08001001`——field1 是档位序号、field2 固定 1。
 * 第 1 档两种解读字节恰好相同，第 2 档起必须发 `08 02 10 01`，旧字节 `08 00 10 02`
 * 会被判 1000020 参数错误。
 */
test('领取图鉴进度奖励固定发 08001001，claimed 序号映射回门槛', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, {
        ...replies,
        // 抓包原文：{items:[{id:1002,count:200,...}], album:{book:1, claimed:[1]}}
        ClaimBookProgressReward: '0a1108ea0710c801188092b8c398feffffff0112050801120101',
    });
    const result = await harness.service.claimBookProgressReward(undefined, 5);

    const sent = harness.sent.filter(row => row.method === 'ClaimBookProgressReward');
    assert.equal(sent.length, 1);
    // 抓包解密是 08001001：官方客户端固定发送 08 00 10 01，不传档位序号
    assert.equal(sent[0].body.toString('hex'), '08001001');
    assert.equal(result.alreadyClaimed, false);
    assert.equal(result.tier, 1);
    // 回包 claimed 是序号 1 → 对外仍按门槛 5 表达
    assert.deepEqual(result.claimed, [5]);
    assert.equal(result.items[0].id, '1002');
    assert.equal(Number(result.items[0].count), 200);
});

test('第二档/第三档仍固定发送 08001001（官方客户端 3333.har 实测）', async () => {
    const types = await loadTypes();
    for (const [target, claimedTier] of [[10, 2], [20, 3]]) {
        const replyHex = `0a1108ea0710c801188092b8c398feffffff011205080112010${claimedTier}`;
        const harness = buildHarness(types, {
            ...replies,
            ClaimBookProgressReward: replyHex,
        });
        await harness.service.claimBookProgressReward(undefined, target);
        const sent = harness.sent.filter(row => row.method === 'ClaimBookProgressReward');
        assert.equal(sent[0].body.toString('hex'), '08001001');
    }
});

test('领取图鉴进度奖励：服务端回「已领取」按幂等终态处理，不当失败', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, replies, {
        ClaimBookProgressReward: { code: 1000032, message: '该档位已经领取' },
    });
    const result = await harness.service.claimBookProgressReward(undefined, 5);
    assert.equal(result.alreadyClaimed, true);
    assert.deepEqual(result.claimed, [5]);
});

test('领取图鉴进度奖励：非「已领取」的拒绝要继续抛错，方便界面显示原因', async () => {
    const types = await loadTypes();
    const harness = buildHarness(types, replies, {
        ClaimBookProgressReward: { code: 1000020, message: '请求参数错误' },
    });
    await assert.rejects(harness.service.claimBookProgressReward(undefined, 5), /请求参数错误/);
});
