const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const protobuf = require('protobufjs');

const protoDir = path.resolve(__dirname, '../src/proto');

test('friendpb and restaurantpb expose MoochDish and FriendRestaurantInteract.can_mooch', async () => {
    const root = new protobuf.Root();
    await root.load([
        path.join(protoDir, 'friendpb.proto'),
        path.join(protoDir, 'restaurantpb.proto'),
        path.join(protoDir, 'corepb.proto'),
    ], { keepCase: true });

    const Interact = root.lookupType('gamepb.friendpb.FriendRestaurantInteract');
    assert.equal(Interact.fields.can_mooch.id, 1);
    assert.equal(Interact.fields.can_mooch.type, 'bool');
    assert.equal(Interact.fields.can_clean_trash.id, 2);

    const reqType = root.lookupType('gamepb.restaurantpb.MoochDishRequest');
    const replyType = root.lookupType('gamepb.restaurantpb.MoochDishReply');
    const encodedReq = reqType.encode({ host_gid: 123456789 }).finish();
    assert.equal(String(reqType.decode(encodedReq).host_gid), '123456789');

    const encodedReply = replyType.encode({
        dishes: [{ dish_id: 20001, count: 5 }],
        coin: 3200,
        exp: 120,
        guard_catch: { is_moocher_guard: true, guard_tier_id: 2 },
    }).finish();
    const decoded = replyType.decode(encodedReply);
    assert.equal(Number(decoded.dishes[0].count), 5);
    assert.equal(Number(decoded.coin), 3200);
    assert.equal(decoded.guard_catch.is_moocher_guard, true);
});

test('transport, actions, friend-roster, and patrol wire MoochDish cleanly', () => {
    const transport = fs.readFileSync(path.resolve(__dirname, '../src/services/restaurant/transport.ts'), 'utf8');
    const actions = fs.readFileSync(path.resolve(__dirname, '../src/services/restaurant/actions.ts'), 'utf8');
    const roster = fs.readFileSync(path.resolve(__dirname, '../src/services/restaurant/friend-roster.ts'), 'utf8');
    const social = fs.readFileSync(path.resolve(__dirname, '../src/services/restaurant/auto-social.ts'), 'utf8');
    assert.match(transport, /moochDish:\s*\['restaurantpb\.RestaurantSocialService',\s*'MoochDish'/);
    assert.match(actions, /case 'moochDish':/);
    assert.match(roster, /const canMooch = Boolean\(row\?\.restaurant\?\.interact\?\.can_mooch\)/);
    assert.match(social, /moochQuotaBlockedDay/);
    assert.match(social, /f\?\.canMooch === true/);
    assert.match(social, /rpc\('moochDish', \{ host_gid: gid \}/);
});
