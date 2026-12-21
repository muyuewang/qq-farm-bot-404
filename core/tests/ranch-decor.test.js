const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const hex = value => Buffer.from(String(value || ''), 'hex');

// 2026-12-20 闪耀礼包.har：领取 2 号装扮位，回包奖励 300001×2 并携带更新后的装扮面板。
const CLAIM_SLOT2_REPLY_HEX = '0a0608e1a71210021ad4030803126208011001180328e5dd7d30b3a296cba8344209080210022080f4ee0652440a4208e5dd7d100148015a1f121d08e5dd7d10e5d4033a0b08021207080110fd1c180240abc30248bd8b04a20616220708ef0710abc302320b0a090802120508d10f1064126608011001180228e2dd7d30caadd2caa834420e1002188097bda4a9342080f4ee0652430a4108e2dd7d100148015a1e121c08e2dd7d10e2d4033a0b08021207080110b835180340ee5e48ba8b04a20616220608ef0710ee5e320c0a0a0802120608d10f10c801125f08011001180128e2dd7d30dcf9cccaa8344209080210022080f4ee0652410a3f08e2dd7d100148015a1d121b08e2dd7d10e2d4033a0a080212060802104b180140ee5e48ba8b04a20615220608ef0710ee5e320b0a090802120508d20f10321261080120afa10228e5dd7d52550a5308e5dd7d1001188092b8c398feffffff0130afa102380148015a1f121d08e5dd7d10e5d4033a0b08021207080110bc1d1802408cc80248bd8b04a20616220708ef07108cc802320b0a090802120508d10f10641a12080110d10f1802200228c80130ac0238f4031a10080210d20f18012001286430323896011a05080310d30f1a05080410d40f1a05080510d50f3080a3ce9da934220408021002';

test('ClaimDecorRewards 抓包：请求 packed slot_index，回包奖励与装扮面板字段解析', async () => {
    const root = new protobuf.Root();
    await root.load(path.join(__dirname, '../src/proto/ranchdecorpb.proto'), { keepCase: true });
    const requestType = root.lookupType('gamepb.ranchdecorpb.ClaimDecorRewardsRequest');
    const replyType = root.lookupType('gamepb.ranchdecorpb.ClaimDecorRewardsReply');

    assert.equal(Buffer.from(requestType.encode(requestType.create({ slot_index: [2] })).finish()).toString('hex'), '0a0102');
    assert.deepEqual(requestType.decode(hex('0a0103')).slot_index, [3]);

    const reply = replyType.decode(hex(CLAIM_SLOT2_REPLY_HEX));
    assert.equal(reply.rewards.length, 1);
    assert.equal(Number(reply.rewards[0].id), 300001);
    assert.equal(Number(reply.rewards[0].count), 2);
    assert.equal(reply.updated_panel.panel_type, 3);
    assert.equal(Number(reply.claimed_slot.slot_index), 2);
    assert.equal(Number(reply.claimed_slot.count), 2);

    // 抓包中请求 2 号位后：2 号位待领取清零并写入下次掉落时间，1/3 号位仍各有 2 个待领取。
    const decor = require('../dist/services/ranch/decor');
    const panel = decor.parsePanel(reply.updated_panel);
    assert.equal(panel.placedCount, 3);
    assert.equal(panel.pendingGifts, 4);
    const slot2 = panel.placed.find(entry => entry.slot === 2);
    const slot1 = panel.placed.find(entry => entry.slot === 1);
    assert.equal(slot2.pendingGifts, 0);
    assert.equal(slot2.dropAmount, 2);
    assert.equal(slot2.nextDropAtMs, 1797788748672);
    assert.equal(slot2.dropIntervalMs, 14_400_000);
    assert.equal(slot1.pendingGifts, 2);
    assert.equal(slot1.dropIntervalMs, 14_400_000);

    const verified = decor.verifyClaimDecorRewardReply(reply, { slot: 2, pendingGifts: 2, itemId: 300001 });
    assert.equal(verified.count, 2);
    assert.deepEqual(verified.rewards.map(item => `${item.id}:${item.count}`), ['300001:2']);

    assert.throws(() => decor.verifyClaimDecorRewardReply({ rewards: [{ id: 300001, count: 1 }] }, { slot: 2, pendingGifts: 2, itemId: 300001 }), { code: 'RANCH_RESULT_UNKNOWN' });
});

// 2026-12-20 收回.har：收回 3 号装扮位的黄金火鸡（3709），回包回到仓库的闪耀成体与更新后的装扮面板。
const RECALL_SLOT3_REPLY_HEX = '0a5308e5dd7d1001188092b8c398feffffff0130c0a302380148015a1f121d08e5dd7d10e5d4033a0b08021207080110fd1c180240abc30248bd8b04a20616220708ef0710abc302320b0a090802120508d10f10641ad5030803126608011001180228e2dd7d30caadd2caa834420e1002188097bda4a9342080f4ee0652430a4108e2dd7d100148015a1e121c08e2dd7d10e2d4033a0b08021207080110b835180340ee5e48ba8b04a20616220608ef0710ee5e320c0a0a0802120608d10f10c801126408011001180128e2dd7d30dcf9cccaa834420e100218f6f9bda4a9342080f4ee0652410a3f08e2dd7d100148015a1d121b08e2dd7d10e2d4033a0a080212060802104b180140ee5e48ba8b04a20615220608ef0710ee5e320b0a090802120508d20f10321261080120c0a30228e5dd7d52550a5308e5dd7d1001188092b8c398feffffff0130c0a302380148015a1f121d08e5dd7d10e5d4033a0b08021207080110fd1c180240abc30248bd8b04a20616220708ef0710abc302320b0a090802120508d10f1064125f080120afa10228e5dd7d52530a5108e5dd7d1001188092b8c398feffffff0130afa10248015a1f121d08e5dd7d10e5d4033a0b08021207080110bc1d1802408cc80248bd8b04a20616220708ef07108cc802320b0a090802120508d10f10641a11080110d10f18012001286430c80138ac021a10080210d20f18012001286430323896011a05080310d30f1a05080410d40f1a05080510d50f30f8c2ab9ea934';

test('投放候选按品阶、成色、uid 排序', () => {
    const decor = require('../dist/services/ranch/decor');
    const sorted = decor.sortPlaceCandidates([
        { uid: 1, tier: 1, score: 900 },
        { uid: 2, tier: 3, score: 100 },
        { uid: 3, tier: 2, score: 500 },
        { uid: 4, tier: 2, score: 700 },
    ]);
    assert.deepEqual(sorted.map(entry => entry.uid), [2, 4, 3, 1]);
});

test('RecallDecor 抓包：请求收回装扮位，回包返回仓库物品和更新后的面板', async () => {
    const root = new protobuf.Root();
    await root.load(path.join(__dirname, '../src/proto/ranchdecorpb.proto'), { keepCase: true });
    const requestType = root.lookupType('gamepb.ranchdecorpb.RecallDecorRequest');
    const replyType = root.lookupType('gamepb.ranchdecorpb.RecallDecorReply');

    assert.equal(Buffer.from(requestType.encode(requestType.create({ slot_index: 3 })).finish()).toString('hex'), '0803');
    assert.equal(requestType.decode(hex('0803')).slot_index, 3);

    const reply = replyType.decode(hex(RECALL_SLOT3_REPLY_HEX));
    assert.deepEqual(reply.recalled.map(item => [Number(item.id), Number(item.count), Number(item.uid)]), [[2060005, 1, 37312]]);
    assert.equal(reply.updated_panel.panel_type, 3);
    assert.equal(reply.updated_panel.entries.length, 4);

    const decor = require('../dist/services/ranch/decor');
    const panel = decor.parsePanel(reply.updated_panel);
    assert.equal(panel.placedCount, 2);
    assert.deepEqual(panel.placed.map(entry => entry.slot), [1, 2]);
    assert.deepEqual(panel.available.map(entry => [entry.uid, entry.score]), [[37312, 3709], [37039, 3772]]);
    const gold = panel.buffs.find(buff => buff.colorId === 1);
    assert.equal(gold.count, 1);
    assert.equal(gold.percent, 3);

    const verified = decor.verifyRecallDecorReply(reply, { slot: 3, itemId: 2060005, beforePlaced: 3 });
    assert.equal(verified.placedCount, 2);
    assert.throws(() => decor.verifyRecallDecorReply(reply, { slot: 2, itemId: 2060005, beforePlaced: 3 }), { code: 'RANCH_DECOR_FAILED' });
    assert.throws(() => decor.verifyRecallDecorReply(reply, { slot: 3, itemId: 2060005, beforePlaced: 4 }), { code: 'RANCH_RESULT_UNKNOWN' });
});

test('收回确认文案按同色动物数量生成，与游戏内提示一致', () => {
    const decor = require('../dist/services/ranch/decor');
    const placed = [
        { colorId: 1, colorName: '黄金', slot: 1 },
        { colorId: 1, colorName: '黄金', slot: 2 },
        { colorId: 2, colorName: '紫晶', slot: 3 },
    ];
    assert.equal(decor.recallDecorMessage(placed[1], placed), '收回后，黄金光环将从 2 只档降至 1 只档，此后新入栏动物按新档位结算，是否继续？');
    assert.equal(decor.recallDecorMessage(placed[2], placed), '收回后，紫晶光环将从 1 只档降至 0 只档（光环失效），此后新入栏动物按新档位结算，是否继续？');
});
test('牧场 transport 路由表引用的 proto 类型全部已注册（ClaimDecorRewards 复数名回归）', async () => {
    const fs = require('node:fs');
    const src = fs.readFileSync(path.join(__dirname, '../src/services/ranch/transport.ts'), 'utf8');
    const re = /^\s*(\w+): \['([^']+)', '([^']+)', '([^']+)'(?:, '([^']+)')?\],/gm;
    const routes = [];
    let m;
    while ((m = re.exec(src))) routes.push({ route: m[1], type: m[4], reply: m[5] });
    assert.ok(routes.length > 30, '路由表解析失败');
    const proto = require('../dist/utils/proto');
    await proto.loadProto();
    const missing = [];
    for (const r of routes) {
        if (!proto.types[`${r.type}Request`]) missing.push(`${r.route} → ${r.type}Request`);
        if (!proto.types[r.reply || `${r.type}Reply`]) missing.push(`${r.route} → ${r.reply || `${r.type}Reply`}`);
    }
    assert.deepEqual(missing, []);
    // 2026-12-20 抓包确认的方法名与消息名：ClaimDecorRewards（复数），旧代码写成单数导致 encode 抛错。
    assert.equal(routes.find(r => r.route === 'claimDecorReward').type, 'RanchClaimDecorRewards');
    assert.equal(routes.find(r => r.route === 'recallDecor').type, 'RanchRecallDecor');
});
