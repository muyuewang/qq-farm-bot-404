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
        records: [{ dispatch_id: 1, state: 1, host_gid: '1218027757', dish_id: 1901003, learned_sec: 15, plan_study_sec: 720, expected_proficiency: 2 }],
    });
    assert.equal(Number(dispatches.records[0].dispatch_id), 1);
    assert.equal(String(dispatches.records[0].host_gid), '1218027757');
    assert.equal(Number(dispatches.records[0].plan_study_sec), 720);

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
