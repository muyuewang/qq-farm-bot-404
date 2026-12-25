const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const pathToFile = relative => path.resolve(__dirname, '..', '..', relative);
const rootProtoDir = path.join(__dirname, '../src/proto');

test('闪耀图鉴与装扮协议：新消息字段可编解码且动作路由已接通', async () => {
    const protobuf = require('protobufjs');
    const root = new protobuf.Root();
    await root.load([
        path.join(rootProtoDir, 'corepb.proto'),
        path.join(rootProtoDir, 'illustratedpb.proto'),
        path.join(rootProtoDir, 'ranchdecorpb.proto'),
        path.join(rootProtoDir, 'ranchlabpb.proto'),
        path.join(rootProtoDir, 'ranchpb.proto'),
    ], { keepCase: true });

    const getDecor = root.lookupType('gamepb.ranchdecorpb.GetRanchDecorPanelRequest');
    assert.equal(Buffer.from(getDecor.encode(getDecor.create({ panel_type: 1 })).finish()).toString('hex'), '1001');
    const place = root.lookupType('gamepb.ranchdecorpb.PlaceDecorRequest');
    const placeBytes = Buffer.from(place.encode(place.create({ item_uid: 123456, panel_type: 1 })).finish());
    const placed = place.decode(placeBytes);
    assert.equal(Number(placed.item_uid), 123456);
    assert.equal(Number(placed.panel_type), 1);

    const protoSource = require('node:fs').readFileSync(pathToFile('core/src/utils/proto.ts'), 'utf8');
    assert.match(protoSource, /ranchdecorpb\.proto/);
    assert.match(protoSource, /'ranchdecorpb'/);
    const transport = require('node:fs').readFileSync(pathToFile('core/src/services/ranch/transport.ts'), 'utf8');
    assert.match(transport, /research: \['ranchlabpb\.RanchLabService'/);
    assert.match(transport, /decor: \['ranchdecorpb\.RanchDecorService'/);
    assert.match(transport, /placeDecor: \['ranchdecorpb\.RanchDecorService'/);
    const contract = require('node:fs').readFileSync(pathToFile('core/src/services/ranch/contract.ts'), 'utf8');
    assert.match(contract, /'research', 'placeDecor'/);
    const state = require('node:fs').readFileSync(pathToFile('core/src/services/ranch/state.ts'), 'utf8');
    assert.match(state, /require\('\.\/decor'\)\.getRanchDecorPanel/);
    const actions = require('node:fs').readFileSync(pathToFile('core/src/services/ranch/actions.ts'), 'utf8');
    assert.match(actions, /require\('\.\/decor'\)\.preparePlaceDecor/);
    assert.match(actions, /require\('\.\/lab'\)\.prepareResearch/);
    assert.match(actions, /shine_cub_item_id: animal\.shineCubItemId \|\| 0/);
});

test('牧场装扮解析：已放置与可放置条目、五色光环与放置结果校验', async () => {
    const transport = require(pathToFile('core/dist/services/ranch/transport'));
    const originalRpc = transport.rpc;
    const rawPanel = {
        panel_type: 3,
        updated_at: 1797600000000,
        slots: [
            { slot_id: 2001, color_index: 1, count: 1, total_value: 500 },
            { slot_id: 2003, color_index: 3, count: 1, total_value: 1200 },
        ],
        entries: [
            {
                item_uid: 1001,
                item_id: 49003,
                slot_index: 1,
                placed_at_ms: 1797500000000,
                data: { items: [{ id: 49003, detail: { animals: [{ animal_id: 1001, shine: { color: { color: 1, tier: 3, score: 88 } } }] } }] },
            },
            {
                item_uid: 1002,
                item_id: 49003,
                slot_index: 0,
                data: { items: [{ id: 49003, detail: { animals: [{ animal_id: 1001, shine: { color: { color: 3, tier: 2, score: 66 } } }] } }] },
            },
        ],
    };
    const rpcCalls = [];
    transport.rpc = async (route, payload) => {
        rpcCalls.push([route, payload]);
        if (route === 'decor') return { panels: [rawPanel] };
        if (route === 'placeDecor') {
            return {
                panels: [{
                    ...rawPanel,
                    entries: [
                        ...rawPanel.entries,
                        { item_uid: 1003, item_id: 49003, slot_index: 2, data: { items: [{ id: 49003, detail: { animals: [{ animal_id: 1001, shine: { color: { color: 4, tier: 1, score: 10 } } }] } }] } },
                    ],
                }],
            };
        }
        throw new Error(`unexpected route ${route}`);
    };
    delete require.cache[require.resolve(pathToFile('core/dist/services/ranch/decor'))];
    try {
        const decor = require(pathToFile('core/dist/services/ranch/decor'));
        const panel = await decor.getRanchDecorPanel({});
        assert.equal(panel.limit, 3);
        assert.equal(panel.placed.length, 1);
        assert.equal(panel.available.length, 1);
        assert.equal(panel.placed[0].colorName, '黄金');
        assert.equal(panel.placed[0].tierName, '耀光');
        assert.equal(panel.available[0].uid, 1002);
        assert.equal(panel.buffs.length, 5);
        assert.equal(panel.buffs[0].percent, 5);
        assert.equal(panel.hasBuff, true);
        assert.equal(panel.updatedAtMs, 1797600000000);

        const plan = await decor.preparePlaceDecor({}, 1002);
        assert.equal(plan.uid, 1002);
        assert.deepEqual(plan.payload, { item_uid: 1002, panel_type: 1 });
        assert.equal(plan.marker.beforePlaced, 1);
        await assert.rejects(() => decor.preparePlaceDecor({}, 9999), error => error.code === 'RANCH_DECOR_NOT_FOUND');
        const marker = { uid: 1003, beforePlaced: 2 };
        const verified = decor.verifyPlaceDecorReply({ entries: [{ item_uid: 1003, slot_index: 3 }] }, marker);
        assert.equal(verified.placedCount, 3);
        assert.equal(verified.slot, 3);
        assert.equal(rpcCalls[0][1].panel_type, 1);
    } finally {
        transport.rpc = originalRpc;
        delete require.cache[require.resolve(pathToFile('core/dist/services/ranch/decor'))];
    }
});

test('闪耀图鉴：解析成色条目、领取可领档位并核对奖励', async () => {
    const transport = require(pathToFile('core/dist/services/ranch/transport'));
    const originalRpc = transport.rpc;
    let claimable = true;
    const shinyReply = {
        type: 102,
        total_progress: 120,
        next_level_progress: 200,
        current_level: 2,
        has_claimable_reward: claimable,
        has_claimed_reward: false,
        total_rewards: [{ id: 1, count: 2, name: '奖励' }],
        buff_effects: [{ attr_id: 2003, attr_value: 500 }],
        next_buff_effect: { attr_id: 2004, attr_value: 300 },
        list: [
            {
                fruit_id: 49003,
                rarity: 5,
                layer: 0,
                unlocked: true,
                progress: 2,
                shine: {
                    is_new: true,
                    colors: [
                        { color: 1, count: 2, tier: 3, score: 88 },
                        { color: 4, count: 1, tier: 1, score: 10 },
                    ],
                },
            },
            { fruit_id: 49004, rarity: 4, unlocked: false, progress: 0 },
        ],
    };
    transport.rpc = async (route, payload, raw) => {
        if (route === 'book' && payload.type === 101) {
            return {
                type: 101,
                level: 1,
                progress: 10,
                next_level_progress: 20,
                has_claimable_reward: false,
                total_rewards: [],
                list: [],
            };
        }
        if (route === 'book' && payload.type === 102) return { ...shinyReply, has_claimable_reward: claimable };
        if (route === 'weightBook') {
            return { total_score: 0, calc_mode: 1, levels: [] };
        }
        if (route === 'bookLevels' && payload.type === 102) {
            return { level_list: claimable
                ? [{ level: 2, can_claim: true, claimed: false, rewards: [{ id: 1, count: 2 }] }]
                : [{ level: 2, can_claim: false, claimed: true, rewards: [] }] };
        }
        if (route === 'claimBook' && payload.type === 102) {
            assert.equal(raw, true);
            claimable = false;
            return { claimed_level_ids: [2], total_rewards: [{ id: 1, count: 2 }] };
        }
        throw new Error(`unexpected rpc ${route}`);
    };
    delete require.cache[require.resolve(pathToFile('core/dist/services/ranch/book'))];
    try {
        const book = require(pathToFile('core/dist/services/ranch/book'));
        const data = await book.getBook();
        assert.equal(data.shiny.totalProgress, 120);
        assert.equal(data.shiny.buffs[0].percent, 5);
        assert.equal(data.shiny.animals.length, 1);
        assert.equal(data.shiny.animals[0].collectedColors, 2);
        assert.equal(data.shiny.animals[0].colors[0].colorName, '黄金');
        assert.equal(data.shiny.animals[0].colors[0].tierName, '耀光');
        assert.equal(data.shiny.animals[0].hasShine, true);

        const plan = await book.prepareBookClaim('shiny');
        assert.equal(plan.kind, 'shiny');
        assert.deepEqual(plan.ids, [2]);
        const claimed = await book.claimBook(plan);
        assert.equal(claimed.completed, 1);
        assert.deepEqual(claimed.rewards, [{ id: 1, count: 2 }]);

        const emptyPlan = await book.prepareBookClaim('shiny');
        assert.equal(emptyPlan.count, 0);
        await assert.rejects(() => book.prepareBookClaim('unknown'), /请选择普通、巨大或闪耀图鉴/);
    } finally {
        transport.rpc = originalRpc;
        delete require.cache[require.resolve(pathToFile('core/dist/services/ranch/book'))];
    }
});

test('文创藏品激活状态与装扮/闪耀入口在仓库内接线', () => {
    const fs = require('node:fs');
    const travel = fs.readFileSync(pathToFile('core/src/services/activity-center/travel.ts'), 'utf8');
    assert.match(travel, /getCollectionsSnapshot\(\)/);
    assert.match(travel, /owned: Boolean\(live\?\.owned\) \|\| Number\(live\?\.starLevel \|\| 0\) > 0 \|\| held > 0/);
    assert.match(travel, /activated: Boolean\(live\?\.activated\) \|\| Number\(live\?\.starLevel \|\| 0\) > 0/);
    const personal = fs.readFileSync(pathToFile('web/src/views/Personal.vue'), 'utf8');
    assert.match(personal, /RanchDecorPanel/);
    assert.match(personal, /'decor'/);
    const decorPanel = fs.readFileSync(pathToFile('web/src/components/ranch/RanchDecorPanel.vue'), 'utf8');
    assert.match(decorPanel, /action: 'placeDecor'/);
    const labPanel = fs.readFileSync(pathToFile('web/src/components/ranch/RanchLabPanel.vue'), 'utf8');
    assert.match(labPanel, /action: 'research'/);
    const illustratedPanel = fs.readFileSync(pathToFile('web/src/components/ranch/RanchIllustratedPanel.vue'), 'utf8');
    assert.match(illustratedPanel, /kind: 'shiny'/);
    assert.match(illustratedPanel, /闪耀图鉴/);
    const center = fs.readFileSync(pathToFile('core/src/services/activity-center.ts'), 'utf8');
    assert.match(center, /getUserState: getNetworkUserState/);
    assert.match(center, /serializeMutation,\s*getActivityCenterSnapshot,\s*getUserState/);
    const qingmei = fs.readFileSync(pathToFile('web/src/stores/qingmei.ts'), 'utf8');
    assert.match(qingmei, /state\.value\.dailySeed\.claimed = true/);
    const ranchStore = fs.readFileSync(pathToFile('web/src/stores/ranch.ts'), 'utf8');
    assert.match(ranchStore, /decor: previous\.decor/);
});