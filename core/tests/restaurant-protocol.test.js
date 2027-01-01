const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

async function loadRestaurant() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/restaurantpb.proto'),
        path.join(__dirname, '../src/proto/taskpb.proto'),
        path.join(__dirname, '../src/proto/mallpb.proto'),
        path.join(__dirname, '../src/proto/activitypb.proto'),
    ], { keepCase: true });
    return root.lookup('gamepb.restaurantpb');
}

function roundTrip(ns, name, value) {
    const Type = ns.lookupType(name);
    return Type.decode(Type.encode(Type.fromObject(value)).finish());
}

function hex(ns, name, value) {
    const Type = ns.lookupType(name);
    return Buffer.from(Type.encode(Type.fromObject(value)).finish()).toString('hex');
}

test('餐厅协议按本机客户端 schema 编码创建、补货、雇佣和清理请求', async () => {
    const ns = await loadRestaurant();
    const create = roundTrip(ns, 'CreateRestaurantRequest', { name: '泉畔食坊', cuisine_id: 2, character_id: 1 });
    assert.equal(create.name, '泉畔食坊');
    assert.equal(Number(create.cuisine_id), 2);
    assert.equal(Number(create.character_id), 1);

    const restock = roundTrip(ns, 'RestockDishRequest', { slot: { slot_id: 1, dish_id: 1902001, count: 40 } });
    assert.equal(Number(restock.slot.slot_id), 1);
    assert.equal(Number(restock.slot.dish_id), 1902001);
    assert.equal(Number(restock.slot.count), 40);
    assert.equal(hex(ns, 'RestockDishRequest', { all: true }), '1001');

    const replace = roundTrip(ns, 'ReplaceDishRequest', { slot_id: 1, dish_id: 1902002 });
    assert.equal(Number(replace.slot_id), 1);
    assert.equal(Number(replace.dish_id), 1902002);

    assert.equal(hex(ns, 'HireStaffRequest', { targets: [{ source: 1, tier_id: 1, job: 1, cfg_id: 19 }] }), '0a080801180120013013');
    const hireFriend = roundTrip(ns, 'HireStaffRequest', { targets: [{ source: 2, target_id: '1284555326', tier_id: 1, job: 3 }] });
    assert.equal(Number(hireFriend.targets[0].source), 2);
    assert.equal(String(hireFriend.targets[0].target_id), '1284555326');
    assert.equal(Number(hireFriend.targets[0].tier_id), 1);
    assert.equal(Number(hireFriend.targets[0].job), 3);
    assert.equal(Number(hireFriend.targets[0].cfg_id || 0), 0);
    const changeJob = roundTrip(ns, 'ChangeStaffJobRequest', { employment_id: '1284555326', job: 2 });
    assert.equal(String(changeJob.employment_id), '1284555326');
    assert.equal(Number(changeJob.job), 2);
    const changedStaff = roundTrip(ns, 'ChangeStaffJobResponse', {
        staff: { staff_id: '9007199254740993', employment_id: '1284555326', job: 2, can_change_job: true },
    });
    assert.equal(String(changedStaff.staff.employment_id), '1284555326');
    assert.equal(Number(changedStaff.staff.job), 2);
    assert.equal(changedStaff.staff.can_change_job, true);
    assert.equal(hex(ns, 'CleanTrashRequest', { trash_ids: Buffer.alloc(0) }), '1200');
    assert.equal(hex(ns, 'CleanTrashRequest', { host_gid: '1218027757' }).startsWith('08'), true);
});

test('MarkRecipeViewedRequest 的菜谱 ID 是 packed varint', async () => {
    const ns = await loadRestaurant();
    assert.equal(hex(ns, 'MarkRecipeViewedRequest', { dish_ids: [1902001] }), '0a03b18b74');
});

test('GetRestaurantReply 能解出餐厅资料、菜品槽位、装修布局和社交信息', async () => {
    const ns = await loadRestaurant();
    const decoded = roundTrip(ns, 'GetRestaurantReply', {
        restaurant: {
            profile: { name: '泉畔食坊', level: 2, exp: 1000, avatar_id: 1 },
            status: 1,
            dish_slots: { main_slot: [{ slot_id: 1, unlocked: true, slot_type: 1, dish_id: 1902001, remaining: 31, capacity: 60 }] },
            layout: {
                layout_id: 1,
                version: 6,
                furnitures: [{
                    instance_id: 2,
                    item_id: 18110001,
                    level: 1,
                    placement: { zone_id: 106, position_x: 9, position_y: 1, direction: 2 },
                    skin: { skin_id: 0 },
                }],
            },
            score: { total_score: 554, next_decor_level_score: 6200 },
            social: { can_clean_trash: true, trashes: [{ trash_id: 7, item: { id: 6020, count: 1 } }] },
        },
    });
    const r = decoded.restaurant;
    assert.equal(r.profile.name, '泉畔食坊');
    assert.equal(Number(r.profile.level), 2);
    assert.equal(Number(r.dish_slots.main_slot[0].remaining), 31);
    assert.equal(Number(r.layout.furnitures[0].placement.zone_id), 106);
    assert.equal(Number(r.layout.furnitures[0].placement.position_x), 9);
    assert.equal(Number(r.score.total_score), 554);
    assert.equal(Number(r.social.trashes[0].item.id), 6020);
});

test('GetStaffCandidatesResponse 保留系统员工与好友候选的餐厅归属', async () => {
    const decoded = roundTrip(await loadRestaurant(), 'GetStaffCandidatesResponse', {
        candidates: [
            { target: { name: '乐呵呵', avatar_id: 113, source: 1 }, state: 1, working_job: 1, cfg_id: 16, hire_costs: [{ tier_id: 1, wage: 336, hire_sec: 21600 }] },
            { target: { gid: '1014343107', name: '山有木兮木有枝', source: 2 }, shop: { name: '川味食堂', level: 8 }, employer_shop: { name: '云菜小馆', level: 3 }, state: 2, working_job: 2 },
        ],
    });
    assert.equal(decoded.candidates[0].target.name, '乐呵呵');
    assert.equal(Number(decoded.candidates[0].cfg_id), 16);
    assert.equal(Number(decoded.candidates[0].hire_costs[0].wage), 336);
    assert.equal(Number(decoded.candidates[1].target.source), 2);
    assert.equal(decoded.candidates[1].shop.name, '川味食堂');
    assert.equal(decoded.candidates[1].employer_shop.name, '云菜小馆');
});

test('偷师、访客餐厅、装修与任务协议字段可编码/解码', async () => {
    const ns = await loadRestaurant();
    const candidates = roundTrip(ns, 'GetStudyCandidatesReply', {
        candidates: [{ dish_id: 1901003, total_proficiency: 1, proficiency_cap: 5, preview: { plan_study_sec: 720, expected_proficiency: 2, max_tuition: { id: 1034, count: 600 } } }],
    });
    assert.equal(Number(candidates.candidates[0].dish_id), 1901003);
    assert.equal(Number(candidates.candidates[0].preview.plan_study_sec), 720);
    assert.equal(Number(candidates.candidates[0].preview.max_tuition.count), 600);

    const dispatches = roundTrip(ns, 'GetStudyDispatchesReply', {
        records: [{ dispatch_id: 1, state: 1, host_gid: '1218027757', dish_id: 1901003, learned_sec: 15, plan_study_sec: 720, expected_proficiency: 2, host_type: 1 }],
    });
    assert.equal(Number(dispatches.records[0].dispatch_id), 1);
    assert.equal(String(dispatches.records[0].host_gid), '1218027757');
    assert.equal(Number(dispatches.records[0].plan_study_sec), 720);
    assert.equal(Number(dispatches.records[0].host_type), 1);

    const visitor = roundTrip(ns, 'GetRestaurantVisitorViewReply', {
        restaurant: {
            brief: { name: '巴蜀饭铺', level: 8 },
            layout: { furnitures: [{ instance_id: 1, item_id: 18050001, placement: { zone_id: 106, position_x: 3, position_y: 2, direction: 1 } }] },
            score: { total_score: 723, decor_level: 2 },
        },
    });
    assert.equal(visitor.restaurant.brief.name, '巴蜀饭铺');
    assert.equal(Number(visitor.restaurant.layout.furnitures[0].placement.position_x), 3);
    assert.equal(Number(visitor.restaurant.score.total_score), 723);

    const preview = roundTrip(ns, 'PreviewSaveLayoutRequest', {
        change: { added: [{ item_id: 18090003, placement: { zone_id: 102, position_x: 9, position_y: 7, direction: 1 } }] },
    });
    assert.equal(Number(preview.change.added[0].item_id), 18090003);
    assert.equal(Number(preview.change.added[0].placement.position_y), 7);

    const task = roundTrip(ns, 'TaskInfoReply', {
        task_info: { tasks: [{ id: 600002, progress: 5, is_claimed: true, is_unlocked: true, total_progress: 5, desc: '接待5名顾客', task_type: 8, rewards: [{ id: 1036, count: 20 }] }] },
    });
    assert.equal(Number(task.task_info.tasks[0].id), 600002);
    assert.equal(task.task_info.tasks[0].is_claimed, true);
    assert.equal(Number(task.task_info.tasks[0].rewards[0].id), 1036);
});

test('餐厅商城场景入口、商城列表与购买协议', async () => {
    const ns = await loadRestaurant();
    const mall = ns.root.lookup('gamepb.mallpb');

    const profilesReq = roundTrip(mall, 'GetMallProfilesRequest', { global_scene_id: 3 });
    assert.equal(Number(profilesReq.global_scene_id), 3);
    const profiles = roundTrip(mall, 'GetMallProfilesReply', {
        mall_profiles: [
            { id: 1, mall_type: 8, show_name: '餐厅礼包' },
            { id: 2, mall_type: 9, show_name: '餐厅限时' },
        ],
    });
    assert.equal(Number(profiles.mall_profiles[0].mall_type), 8);
    assert.equal(profiles.mall_profiles[1].show_name, '餐厅限时');

    assert.equal(hex(mall, 'GetMallListBySlotTypeRequest', { slot_type: 8, is_manual_open: true, global_scene_id: 3 }), '080810011803');
    const list = roundTrip(mall, 'GetMallListBySlotTypeResponse', {
        goods_list: [{
            goods_id: 2026122801,
            name: '10份小份外卖',
            slot_type: 8,
            reward_items: [{ id: 80041, count: 10 }],
            price: { id: 1034, count: 84 },
            purchase_limit: { limit_type: 4, bought_count: 2, limit_count: 5 },
            is_available: true,
            discount_text: '8.4折',
            discount_price: 71,
            promotion_end_time: 1800000000,
        }],
        refresh_countdown: 300,
    });
    const goods = list.goods_list[0];
    assert.equal(Number(goods.goods_id), 2026122801);
    assert.equal(Number(goods.reward_items[0].count), 10);
    assert.equal(Number(goods.price.id), 1034);
    assert.equal(Number(goods.purchase_limit.limit_count), 5);
    assert.equal(Number(goods.discount_price), 71);

    const buyReq = roundTrip(mall, 'PurchaseRequest', { goods_id: 2026122801, count: 2 });
    assert.equal(Number(buyReq.goods_id), 2026122801);
    assert.equal(Number(buyReq.count), 2);
    const bought = roundTrip(mall, 'PurchaseResponse', {
        goods_id: 2026122801,
        success: true,
        reward_items: [{ id: 80041, count: 20 }],
        purchase_limit: { limit_type: 4, bought_count: 4, limit_count: 5 },
    });
    assert.equal(bought.success, true);
    assert.equal(Number(bought.reward_items[0].count), 20);
    assert.equal(Number(bought.purchase_limit.bought_count), 4);
});

test('餐厅开业大吉与爆单计划活动协议', async () => {
    const ns = await loadRestaurant();
    const activity = ns.root.lookup('gamepb.activitypb');

    const taskReq = roundTrip(activity, 'RestaurantActivityOperateRequest', {
        activity_id: 301,
        operate_type: 82,
        task_claim: { task_id: 1001 },
    });
    assert.equal(Number(taskReq.activity_id), 301);
    assert.equal(Number(taskReq.operate_type), 82);
    assert.equal(Number(taskReq.task_claim.task_id), 1001);

    const tierReq = roundTrip(activity, 'RestaurantActivityOperateRequest', {
        activity_id: 301,
        operate_type: 83,
        task_tier_claim: { tier_id: 3 },
    });
    assert.equal(Number(tierReq.task_tier_claim.tier_id), 3);

    const passReq = roundTrip(activity, 'RestaurantActivityOperateRequest', {
        activity_id: 222,
        operate_type: 76,
        growth_fund_claim: { tier_id: 4 },
    });
    assert.equal(Number(passReq.activity_id), 222);
    assert.equal(Number(passReq.growth_fund_claim.tier_id), 4);

    const body = roundTrip(activity, 'ActivityData', {
        task: {
            tier_points: 30,
            tasks: [{ task_id: 1001, progress: 4, target: 4, status: 2, desc: '累计摆放4套桌椅', unlock_day: 1, reward: [{ id: 1036, count: 10 }] }],
            tiers: [{ tier_id: 1, threshold: 10, status: 2, reward: [{ id: 80041, count: 1 }] }],
        },
    });
    assert.equal(Number(body.task.tier_points), 30);
    assert.equal(Number(body.task.tasks[0].task_id), 1001);
    assert.equal(body.task.tasks[0].desc, '累计摆放4套桌椅');
    assert.equal(Number(body.task.tiers[0].threshold), 10);

    const claimReply = roundTrip(activity, 'ActivityOperateReply', {
        task_claim: { claimed_task_ids: [1001], awards: [{ id: 1036, count: 10 }] },
        task_tier_claim: { claimed_tier_ids: [1], awards: [{ id: 80041, count: 1 }] },
        growth_fund_claim: { claimed_tier_ids: [4], awards: [{ id: 1036, count: 20 }], claimed_tiers: [{ group_id: 1, tier_id: 4 }] },
    });
    assert.equal(Number(claimReply.task_claim.claimed_task_ids[0]), 1001);
    assert.equal(Number(claimReply.task_tier_claim.awards[0].id), 80041);
    assert.equal(Number(claimReply.growth_fund_claim.claimed_tiers[0].group_id), 1);
    assert.equal(Number(claimReply.growth_fund_claim.awards[0].count), 20);

    const fund = roundTrip(activity, 'ActivityData', {
        growth_fund: {
            unlocked: false,
            score: 150,
            level: 4,
            groups: [{ group_id: 1, unlocked: true, level: 4, has_claimable_reward: true, tiers: [{ tier_id: 4, free_reward: [{ id: 1036, count: 20 }], reached: true, claimable: true }] }],
            tiers: [{ tier_id: 4, group_id: 1, free_reward: [{ id: 1036, count: 20 }], reached: true, claimable: true }],
        },
    });
    assert.equal(Number(fund.growth_fund.score), 150);
    assert.equal(Number(fund.growth_fund.level), 4);
    assert.equal(Number(fund.growth_fund.groups[0].tiers[0].tier_id), 4);
    assert.equal(Number(fund.growth_fund.tiers[0].free_reward[0].id), 1036);
});

test('餐厅仓库同时解析实体道具与虚拟货币', () => {
    const model = require('../dist/services/restaurant/model');
    const bag = model.mapBag({
        physical_items: [{ id: 80041, count: 2, tab_id: 1 }],
        virtual_items: [
            { id: 1034, count: 23960 },
            { id: 1036, count: 476 },
            { id: 1004, count: 12 },
            { id: 1035, count: 3600 },
        ],
        max_grid_num: 210,
        curr_grid_num: 1,
        global_scene_id: 3,
    });
    assert.equal(bag.items.length, 1);
    assert.equal(bag.items[0].itemId, 80041);
    assert.equal(bag.capacity, 210);
    assert.equal(bag.usedSlots, 1);
    assert.equal(bag.virtualItems.length, 4);
    assert.equal(bag.allItems.find(item => item.itemId === 1034).count, 23960);
    assert.equal(bag.allItems.find(item => item.itemId === 1036).count, 476);
    assert.equal(bag.allItems.find(item => item.itemId === 1004).icon, '/restaurant-assets/items/1004.png');
    assert.equal(bag.allItems.find(item => item.itemId === 1035).count, 3600);
});

test('餐厅菜谱状态区分配餐可上架与主菜未掌握', () => {
    const model = require('../dist/services/restaurant/model');
    const side = model.mapRecipeProgress({ dish_id: 1900403, recipe_state: 0, proficiency: 0 });
    assert.equal(side.isSide, true);
    assert.equal(side.mastered, true);
    assert.equal(side.statusName, '可上架');
    assert.equal(side.canResearch, false);
    assert.equal(side.proficiencyMax, 0);
    const main = model.mapRecipeProgress({ dish_id: 1901004, recipe_state: 0, proficiency: 3 });
    assert.equal(main.isSide, false);
    assert.equal(main.mastered, false);
    assert.equal(main.notMastered, true);
    assert.equal(main.proficiencyMax, 4);
    const masteredMain = model.mapRecipeProgress({ dish_id: 1902004, recipe_state: 2 });
    assert.equal(masteredMain.mastered, true);
});

test('餐厅活动列表遇到无关槽位 wire type 冲突时降级解码仍可保留开业大吉与爆单计划', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    const network = require('../dist/utils/network');
    const transport = require('../dist/services/restaurant/transport');
    const model = require('../dist/services/restaurant/model');
    await loadProto();

    const ActivityContent = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityContent');
    const ActivityBodyTask = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityBodyTask');
    const ActivityBodyGrowthFund = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityBodyGrowthFund');

    const openingEntry = protobuf.Writer.create();
    openingEntry.uint32((1 << 3) | 2).bytes(ActivityContent.encode({ activity_id: 301, name: '开业大吉' }).finish());
    openingEntry.uint32((124 << 3) | 2).bytes(ActivityBodyTask.encode({ tier_points: 42 }).finish());
    // 模拟无关活动槽位 108 内出现未知字段 wire type 6，触发 strict decode 抛 invalid wire type 6
    openingEntry.uint32((108 << 3) | 2).bytes(Buffer.from([0x7e, 0x01]));

    const passEntry = protobuf.Writer.create();
    passEntry.uint32((1 << 3) | 2).bytes(ActivityContent.encode({ activity_id: 222, name: '爆单计划' }).finish());
    passEntry.uint32((122 << 3) | 2).bytes(ActivityBodyGrowthFund.encode({ level: 4, score: 150 }).finish());

    const replyWriter = protobuf.Writer.create();
    replyWriter.uint32((1 << 3) | 2).bytes(openingEntry.finish());
    replyWriter.uint32((1 << 3) | 2).bytes(passEntry.finish());
    const rawBody = replyWriter.finish();

    assert.throws(() => types.ActivityListReply.decode(rawBody), /invalid wire type 6/);

    const originalSend = network.sendMsgAsync;
    network.sendMsgAsync = async () => ({ body: rawBody });
    try {
        const decoded = await transport.rpc('activityList', { game_scene_id: 3 });
        const mapped = model.mapRestaurantActivities(decoded);
        assert.equal(mapped.opening?.activityId, 301);
        assert.equal(mapped.opening?.tierPoints, 42);
        assert.equal(mapped.battlePass?.activityId, 222);
        assert.equal(mapped.battlePass?.level, 4);
        assert.equal(mapped.battlePass?.score, 150);
    } finally {
        network.sendMsgAsync = originalSend;
    }
});

test('餐厅活动子字段 122 内部子字段 wire type 冲突时按字段降级解码仍保留爆单计划', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    const network = require('../dist/utils/network');
    const transport = require('../dist/services/restaurant/transport');
    const model = require('../dist/services/restaurant/model');
    await loadProto();

    const ActivityContent = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityContent');
    const ActivityBodyGrowthFund = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityBodyGrowthFund');
    const GrowthFundGroupView = types.ActivityListReply.root.lookupType('gamepb.activitypb.GrowthFundGroupView');

    const groupBytes = GrowthFundGroupView.encode({
        group_id: 1,
        unlocked: true,
        level: 6,
        has_claimable_reward: true,
        tiers: [{
            tier_id: 6,
            group_id: 1,
            state: 2,
            reached: true,
            claimable: true,
            reward: [{ id: 1036, count: 30 }],
        }],
    }).finish();

    // 场景 A：field 9 (anim_played_tiers) 实际为 packed int32（首字节 6 -> wire type 6），且 field 11 (offers) 子字段 1 为 string（含 'f'=0x66 -> wire type 6）
    const fundWriter = protobuf.Writer.create();
    fundWriter.uint32((1 << 3) | 0).bool(true);
    fundWriter.uint32((4 << 3) | 0).int64(320);
    fundWriter.uint32((5 << 3) | 0).int32(6);
    fundWriter.uint32((8 << 3) | 0).int64(1036);
    fundWriter.uint32((9 << 3) | 2).bytes(Buffer.from([6, 7, 8]));
    fundWriter.uint32((10 << 3) | 2).bytes(groupBytes);
    const badOffer = protobuf.Writer.create().uint32((1 << 3) | 2).string('fund_offer_1').finish();
    fundWriter.uint32((11 << 3) | 2).bytes(badOffer);
    const fundBytes = fundWriter.finish();

    assert.throws(() => ActivityBodyGrowthFund.decode(fundBytes), /invalid wire type 6/);

    const passEntry = protobuf.Writer.create();
    passEntry.uint32((1 << 3) | 2).bytes(ActivityContent.encode({ activity_id: 222, name: '爆单计划' }).finish());
    passEntry.uint32((122 << 3) | 2).bytes(fundBytes);

    const replyWriter = protobuf.Writer.create();
    replyWriter.uint32((1 << 3) | 2).bytes(passEntry.finish());
    const rawBody = replyWriter.finish();

    assert.throws(() => types.ActivityListReply.decode(rawBody), /invalid wire type 6/);

    const originalSend = network.sendMsgAsync;
    network.sendMsgAsync = async () => ({ body: rawBody });
    try {
        const decoded = await transport.rpc('activityList', { game_scene_id: 3 });
        const mapped = model.mapRestaurantActivities(decoded);
        assert.equal(mapped.battlePass?.activityId, 222);
        assert.equal(mapped.battlePass?.unlocked, true);
        assert.equal(mapped.battlePass?.level, 6);
        assert.equal(mapped.battlePass?.score, 320);
        assert.equal(mapped.battlePass?.groups.length, 1);
        assert.equal(mapped.battlePass?.groups[0].groupId, 1);
        assert.equal(mapped.battlePass?.tiers.length, 1);
        assert.equal(mapped.battlePass?.tiers[0].tierId, 6);
        assert.equal(mapped.battlePass?.tiers[0].canClaim, true);
        assert.equal(mapped.battlePass?.tiers[0].freeRewards[0].amount, 30);
        assert.equal(mapped.battlePass?.claimableCount, 1);
    } finally {
        network.sendMsgAsync = originalSend;
    }

    // 场景 B：GrowthFundGroupView / GrowthFundTierView 内部字段类型漂移时，仍保留同组有效档位字段
    const driftedTier = protobuf.Writer.create()
        .uint32((1 << 3) | 0).int32(7)
        .uint32((4 << 3) | 0).int32(2)
        .uint32((8 << 3) | 0).int32(2)
        .uint32((9 << 3) | 0).bool(true)
        .uint32((10 << 3) | 0).bool(true)
        // 模拟字段 6 (free_claimed) 变成 length-delimited 含 'f'(0x66)
        .uint32((6 << 3) | 2).string('f')
        .finish();
    const driftedGroup = protobuf.Writer.create()
        .uint32((1 << 3) | 0).int32(2)
        .uint32((2 << 3) | 0).bool(false)
        .uint32((3 << 3) | 2).bytes(driftedTier)
        .uint32((4 << 3) | 0).int32(7)
        .finish();
    const driftedFund = protobuf.Writer.create()
        .uint32((5 << 3) | 0).int32(7)
        .uint32((10 << 3) | 2).bytes(driftedGroup)
        .finish();
    assert.throws(() => ActivityBodyGrowthFund.decode(driftedFund), /invalid wire type 6/);

    const driftedReply = protobuf.Writer.create()
        .uint32((1 << 3) | 2).bytes(
            protobuf.Writer.create()
                .uint32((1 << 3) | 2).bytes(ActivityContent.encode({ activity_id: 223, name: '爆单计划' }).finish())
                .uint32((122 << 3) | 2).bytes(driftedFund)
                .finish(),
        )
        .finish();
    network.sendMsgAsync = async () => ({ body: driftedReply });
    try {
        const decoded = await transport.rpc('activityList', { game_scene_id: 3 });
        const mapped = model.mapRestaurantActivities(decoded);
        assert.equal(mapped.battlePass?.activityId, 223);
        assert.equal(mapped.battlePass?.level, 7);
        assert.equal(mapped.battlePass?.tiers.length, 1);
        assert.equal(mapped.battlePass?.tiers[0].tierId, 7);
        assert.equal(mapped.battlePass?.tiers[0].groupId, 2);
        assert.equal(mapped.battlePass?.tiers[0].serverClaimable, true);
        assert.equal(mapped.battlePass?.tiers[0].canClaim, false, '未解锁的进阶组即使服务端标记可领也不能误判');
    } finally {
        network.sendMsgAsync = originalSend;
    }
});

test('core/src/proto/milk-tea.proto GrowthFundPendingGift.gift_id 为 string，子字段 122 含 f12 实机形态时直接正常解码不降级', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const ActivityBodyGrowthFund = types.ActivityListReply.root.lookupType('gamepb.activitypb.ActivityBodyGrowthFund');

    // 复现实机日志形态：f12:w2:msg(1:2,5:0,6:2,7:0,8:0,9:0,len=57)，其中 f1 含 'f'(0x66 -> wire type 6)
    const pendingGiftBytes = protobuf.Writer.create()
        .uint32((1 << 3) | 2).string('gift_6f1234567890abcdef1234567890')
        .uint32((5 << 3) | 0).int64(1798650000)
        .uint32((6 << 3) | 2).string('note')
        .uint32((7 << 3) | 0).int32(1)
        .uint32((8 << 3) | 0).int32(1)
        .uint32((9 << 3) | 0).int64(1220537209)
        .finish();
    const fundBytes = protobuf.Writer.create()
        .uint32((1 << 3) | 0).bool(true)
        .uint32((5 << 3) | 0).int32(8)
        .uint32((12 << 3) | 2).bytes(pendingGiftBytes)
        .finish();

    const decoded = ActivityBodyGrowthFund.decode(fundBytes);
    assert.equal(decoded.level, 8);
    assert.equal(decoded.pending_gifts.length, 1);
    assert.equal(decoded.pending_gifts[0].gift_id, 'gift_6f1234567890abcdef1234567890');
    assert.equal(Number(decoded.pending_gifts[0].confirm_deadline_at), 1798650000);
    assert.equal(decoded.pending_gifts[0].gift_rule_id, 1);
    assert.equal(decoded.pending_gifts[0].state, 1);
    assert.equal(Number(decoded.pending_gifts[0].receiver_gid), 1220537209);
});

test('MutantEffect 配置引用的雪乡图标资源 core/src/gameConfig/seed_images_named/mutant/snowSkin.png 存在', () => {
    const fs = require('node:fs');
    const mutantDir = path.join(__dirname, '../src/gameConfig/seed_images_named/mutant');
    assert.equal(fs.existsSync(path.join(mutantDir, 'snowSkin.png')), true);
});

test('餐厅活动只在新开的开业大吉与爆单计划页签读取', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const stateSource = fs.readFileSync(path.join(__dirname, '../src/services/restaurant/state.ts'), 'utf8');
    assert.match(stateSource, /const needActivities = view === 'activity' \|\| view === 'opening' \|\| view === 'battlePass'/);
    assert.match(stateSource, /virtualItems: \[\], allItems: \[\]/);
});
test('core/src/proto/restaurantpb.proto 与 core/src/proto/itempb.proto 包含餐厅外卖道具与服务协议', () => {
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const restaurant = fs.readFileSync(path.join(__dirname, '../src/proto/restaurantpb.proto'), 'utf8');
    const item = fs.readFileSync(path.join(__dirname, '../src/proto/itempb.proto'), 'utf8');
    assert.match(restaurant, /RestaurantItemUseResult/);
    assert.match(item, /UseTakeoutReply/);
});

test('core/src/services/restaurant/transport.ts activityOperate 回包 data 含 122 冲突时降级解码仍保留领取奖励', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    const network = require('../dist/utils/network');
    const transport = require('../dist/services/restaurant/transport');
    await loadProto();

    const ClaimGrowthFundRsp = types.ActivityOperateReply.root.lookupType('gamepb.activitypb.ClaimGrowthFundRsp');
    const badFund = protobuf.Writer.create()
        .uint32((5 << 3) | 0).int32(6)
        .uint32((9 << 3) | 2).bytes(Buffer.from([6, 7, 8]))
        .finish();
    const badActivityData = protobuf.Writer.create()
        .uint32((122 << 3) | 2).bytes(badFund)
        .finish();
    const rawOperateReply = protobuf.Writer.create()
        .uint32((1 << 3) | 0).int64(222)
        .uint32((2 << 3) | 0).int64(76)
        .uint32((3 << 3) | 2).bytes(badActivityData)
        .uint32((176 << 3) | 2).bytes(ClaimGrowthFundRsp.encode({
            claimed_tier_ids: [4],
            awards: [{ id: 1036, count: 50 }],
        }).finish())
        .finish();

    assert.throws(() => types.ActivityOperateReply.decode(rawOperateReply), /invalid wire type 6/);

    const originalSend = network.sendMsgAsync;
    network.sendMsgAsync = async () => ({ body: rawOperateReply });
    try {
        const decoded = await transport.rpc('activityOperate', { activity_id: 222, operate_type: 76 });
        assert.equal(Number(decoded.activity_id), 222);
        assert.equal(Number(decoded.growth_fund_claim?.awards?.[0]?.id), 1036);
        assert.equal(Number(decoded.growth_fund_claim?.awards?.[0]?.count), 50);
        assert.equal(Number(decoded.data?.growth_fund?.level), 6);
    } finally {
        network.sendMsgAsync = originalSend;
    }
});

test('core/src/services/restaurant/model.ts mapOfflineSettlement 与 mapRestaurant 正确映射非空与全零离线结算', () => {
    const model = require('../dist/services/restaurant/model');

    assert.equal(model.mapOfflineSettlement(null), null);
    assert.equal(model.mapOfflineSettlement(undefined), null);
    assert.equal(model.mapOfflineSettlement({
        offline_seconds: 0,
        started_at_ms: 0,
        main_sold_count: 0,
        side_sold_count: 0,
        coin: 0,
        exp: 0,
    }), null);

    const mapped = model.mapOfflineSettlement({
        offline_seconds: 1800,
        started_at_ms: 1735600000000,
        main_sold_count: 12,
        side_sold_count: 8,
        coin: 3450,
        exp: 220,
    });
    assert.deepEqual(mapped, {
        offlineSeconds: 1800,
        startedAtMs: 1735600000000,
        mainSoldCount: 12,
        sideSoldCount: 8,
        coin: 3450,
        exp: 220,
    });

    const restWithSettlement = model.mapRestaurant({
        profile: { name: '测试餐厅', level: 5 },
        offline_settlement: {
            offline_seconds: 600,
            started_at_ms: 1735601000000,
            main_sold_count: 3,
            side_sold_count: 2,
            coin: 800,
            exp: 50,
        },
    });
    assert.deepEqual(restWithSettlement.offlineSettlement, {
        offlineSeconds: 600,
        startedAtMs: 1735601000000,
        mainSoldCount: 3,
        sideSoldCount: 2,
        coin: 800,
        exp: 50,
    });

    const restEmpty = model.mapRestaurant({ profile: { name: '测试餐厅', level: 5 } });
    assert.equal(restEmpty.offlineSettlement, null);
});

test('core/src/services/restaurant/state.ts 按账号内存缓存最近一次离线结算且换号不串号', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    const network = require('../dist/utils/network');
    const state = require('../dist/services/restaurant/state');
    const transport = require('../dist/services/restaurant/transport');
    await loadProto();

    const originalSend = network.sendMsgAsync;
    const originalGetUserState = network.getUserState;
    const originalAccountId = process.env.FARM_ACCOUNT_ID;

    let currentGid = 10001;
    let currentSettlement = {
        offline_seconds: 900,
        started_at_ms: 1735602000000,
        main_sold_count: 6,
        side_sold_count: 4,
        coin: 1200,
        exp: 90,
    };

    transport.resetOfflineSettlementCache();
    process.env.FARM_ACCOUNT_ID = 'acc-a';
    network.getUserState = () => ({ gid: currentGid, globalSceneId: 3, unlockedSceneIds: [1, 3] });
    network.sendMsgAsync = async (service, method) => {
        if (method === 'GetRestaurant') {
            const payload = {
                restaurant: {
                    profile: { name: '我的餐厅', level: 10 },
                    business_forecast: { orders_per_hour: 24, coin_per_hour: 4000, exp_per_hour: 200 },
                    ...(currentSettlement ? { offline_settlement: currentSettlement } : {}),
                },
            };
            return { body: types.RestaurantGetRestaurantReply.encode(types.RestaurantGetRestaurantReply.fromObject(payload)).finish() };
        }
        return { body: Buffer.alloc(0) };
    };

    try {
        // 第 1 次拉取含非空离线结算
        const first = await state.readSnapshot('personal');
        assert.equal(first.offlineSettlement.coin, 1200);
        assert.equal(first.lastOfflineSettlement.coin, 1200);
        assert.equal(first.lastOfflineSettlement.mainSoldCount, 6);
        assert.ok(first.lastOfflineSettlement.settledAtMs > 0);
        const firstSettledAt = first.lastOfflineSettlement.settledAtMs;

        // 第 2 次连续刷新 offline_settlement 为空，仍保留最近一次非空结算
        currentSettlement = null;
        const second = await state.readSnapshot('personal');
        assert.equal(second.offlineSettlement, null);
        assert.equal(second.lastOfflineSettlement.coin, 1200);
        assert.equal(second.lastOfflineSettlement.settledAtMs, firstSettledAt);

        // 第 3 次收到新的非空离线结算，缓存更新
        currentSettlement = {
            offline_seconds: 1200,
            started_at_ms: 1735605000000,
            main_sold_count: 9,
            side_sold_count: 5,
            coin: 2100,
            exp: 150,
        };
        const third = await state.readSnapshot('personal');
        assert.equal(third.offlineSettlement.coin, 2100);
        assert.equal(third.lastOfflineSettlement.coin, 2100);
        assert.equal(third.lastOfflineSettlement.mainSoldCount, 9);

        // 切换账号后不串号，新账号无结算记录返回 null
        process.env.FARM_ACCOUNT_ID = 'acc-b';
        currentGid = 20002;
        currentSettlement = null;
        const otherAccount = await state.readSnapshot('personal');
        assert.equal(otherAccount.offlineSettlement, null);
        assert.equal(otherAccount.lastOfflineSettlement, null);

        // 重置缓存后原账号也清空
        transport.resetOfflineSettlementCache();
        process.env.FARM_ACCOUNT_ID = 'acc-a';
        currentGid = 10001;
        const afterReset = await state.readSnapshot('personal');
        assert.equal(afterReset.lastOfflineSettlement, null);
    } finally {
        transport.resetOfflineSettlementCache();
        network.sendMsgAsync = originalSend;
        network.getUserState = originalGetUserState;
        if (originalAccountId === undefined) delete process.env.FARM_ACCOUNT_ID;
        else process.env.FARM_ACCOUNT_ID = originalAccountId;
    }
});

test('core/src/proto/friendpb.proto 支持场景 3 餐厅好友的 host_type(11) 与 restaurant.brief(101.1) 解码', async () => {
    const protoDir = path.join(__dirname, '../src/proto');
    const root = new protobuf.Root();
    await root.load([
        path.join(protoDir, 'avatarframepb.proto'),
        path.join(protoDir, 'weatherpb.proto'),
        path.join(protoDir, 'corepb.proto'),
        path.join(protoDir, 'restaurantpb.proto'),
        path.join(protoDir, 'friendpb.proto'),
    ], { keepCase: true });
    const GetAllReply = root.lookupType('gamepb.friendpb.GetAllReply');
    const encoded = GetAllReply.encode(GetAllReply.create({
        game_friends: [
            {
                gid: 29309,
                name: '小汤',
                avatar_url: 'gui/texture/common/img_botHead2/spriteFrame',
                level: 38,
                host_type: 1,
                restaurant: {
                    brief: {
                        name: '小汤',
                        level: 38,
                        exp: 23304900,
                        cuisine_id: 2,
                        character_id: 2,
                        build_level: 1,
                        build_score: 3283,
                        coin: 25179,
                    },
                },
            },
            {
                gid: 1035529339,
                name: '阿伟',
                avatar_url: 'https://example.invalid/avatar',
                restaurant: {
                    brief: {
                        name: '新和联社',
                        level: 41,
                        cuisine_id: 3,
                    },
                },
            },
        ],
    })).finish();
    const decoded = GetAllReply.toObject(GetAllReply.decode(encoded), { longs: Number });
    assert.equal(decoded.game_friends.length, 2);
    assert.equal(decoded.game_friends[0].gid, 29309);
    assert.equal(decoded.game_friends[0].host_type, 1);
    assert.equal(decoded.game_friends[0].restaurant.brief.level, 38);
    assert.equal(decoded.game_friends[0].restaurant.brief.cuisine_id, 2);
    assert.equal(decoded.game_friends[1].gid, 1035529339);
    assert.equal(decoded.game_friends[1].host_type || 0, 0);
    assert.equal(decoded.game_friends[1].restaurant.brief.level, 41);
    assert.equal(decoded.game_friends[1].restaurant.brief.cuisine_id, 3);
});

test('BuildRedDot 的皮肤 ID 是 64 位（11 位十进制），uint32 会抛 index out of range', async () => {
    const ns = await loadRestaurant();
    const skinIds = ['180100010011', '180200010017', '180300010011', '180600010003', '180700010008'];
    const furnitureIds = ['18080008', '18080014', '18090005', '18090017', '18100020', '18100028'];
    const raw = Buffer.from(
        `1a1888c2cf088ec2cf089590d008a190d008b4ded008bcded008` +
        `221e9ba0b0f69e05a1e287a69f059ba4dfd59f0593eae5e4a00598acbd94a105`,
        'hex',
    );
    const dot = ns.lookupType('BuildRedDot').decode(raw);
    assert.deepEqual(dot.unlocked_furniture_ids.map(String), furnitureIds);
    assert.deepEqual(dot.unlocked_skin_ids.map(String), skinIds);

    const replyWriter = protobuf.Writer.create();
    replyWriter.uint32((7 << 3) | 2).bytes(raw);
    const reply = ns.lookupType('GetBuildInventoryReply').decode(replyWriter.finish());
    assert.deepEqual(reply.red_dot.unlocked_furniture_ids.map(String), furnitureIds);
    assert.deepEqual(reply.red_dot.unlocked_skin_ids.map(String), skinIds);
});
