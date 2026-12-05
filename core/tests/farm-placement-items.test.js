const assert = require('node:assert/strict');
const test = require('node:test');

// 2026-12-05 抓包 gate-obt.nqf.qq.com_2026_12_05_10_49_03.har（小号 非仙视角）
// AllLands 回包里带着大号放的小兔子：
//   social_event = {1: 6011, 2: 1220537209, 3: 1796393230, 4: 1796652430}
// 随后小号点一下，客户端发：
//   PlantService/Farming {2: 1224669173, 3: 0, 4: 0, 5: [6011], 9: 14769}
// 证明「烟花桶 / 小兔子 / 发疯大葱」走的是 social_events + FarmingRequest.field 5，
// 与本项目原先只处理 5005（青蛙）的通道完全一致。

const { getItemById } = require('../dist/config/gameConfig');

test('农场级放置道具判定：烟花/兔子/大葱/青蛙可清理，地块级道具不受影响', () => {
    const landAnalysis = require('../dist/services/farm/land-analysis');
    // 可清理：type=23、可使用、interaction_type 为空、描述含放置/放出
    for (const id of [5005, 6001, 6002, 6011, 6012]) {
        assert.equal(landAnalysis.isOwnerCleanableFarmSocialItem(String(id)), true, `${id} 应可清理`);
    }
    // 地块级（interaction_type=additemuseitem）必须继续走 interaction_uses，不在这里清理
    for (const id of [5006, 301101, 301102]) {
        assert.equal(landAnalysis.isOwnerCleanableFarmSocialItem(String(id)), false, `${id} 是地块级道具`);
    }
    // 自用 / 非放置类
    for (const id of [5003, 301103, 4002]) {
        assert.equal(landAnalysis.isOwnerCleanableFarmSocialItem(String(id)), false, `${id} 不是放置类道具`);
    }
});

test('社交事件清理列表：抓包里的 6011 能被识别', () => {
    const landAnalysis = require('../dist/services/farm/land-analysis');
    const reply = {
        social_events: [
            { item_id: 6011, visitor_gid: 1220537209, timestamp: 1796393230, expire_time: 1796652430 },
            { item_id: 5005, visitor_gid: 1220537209, timestamp: 1796393230, expire_time: 1796652430 },
            { item_id: 301101, visitor_gid: 1220537209, timestamp: 1796393230, expire_time: 1796652430 },
        ],
    };
    assert.deepEqual(landAnalysis.getCleanableFarmSocialEventItemIds(reply), [6011, 5005]);
});

test('社交事件详情：带出放置者、放置时间与过期时间', () => {
    const landAnalysis = require('../dist/services/farm/land-analysis');
    const details = landAnalysis.buildFarmSocialEventDetails({
        social_events: [{ item_id: 6011, visitor_gid: 1220537209, timestamp: 1796393230, expire_time: 1796652430 }],
    });
    assert.equal(details.length, 1);
    assert.equal(details[0].itemId, '6011');
    assert.equal(details[0].itemName, getItemById(6011).name);
    assert.equal(details[0].visitorGid, '1220537209');
    assert.equal(details[0].occurredAt, '1796393230');
    assert.equal(details[0].expiresAt, '1796652430');
    assert.equal(details[0].cleanable, true);
});

test('FarmSocialEvent proto：f4 解成 expire_time，f3 仍是放置时间', () => {
    // 直接从 AllLands 回包里截出来的那条 social_event 字节
    const raw = Buffer.from('08fb2e10f9d6ffc504188e92cbd806208efbdad806', 'hex');
    const { loadProto, types } = require('../dist/utils/proto');
    return loadProto().then(() => {
        const decoded = types.FarmSocialEvent.decode(raw);
        assert.equal(Number(decoded.item_id), 6011);
        assert.equal(String(decoded.visitor_gid), '1220537209');
        assert.equal(Number(decoded.timestamp), 1796393230);
        assert.equal(Number(decoded.expire_time), 1796652430);
    });
});

test('互动道具分类：农场级不要求选地块，地块级保持原样', () => {
    const items = require('../dist/services/friend-interaction-items');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(6011)), true, '小兔子是农场级');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(6001)), true, '烟花·玉兔望月是农场级');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(6012)), true, '发疯大葱是农场级');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(5005)), true, '青蛙是农场级');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(5006)), false, '乌云是地块级');
    assert.equal(items.isFarmPlacementItemMetadata(getItemById(301101)), false, '黄金虫是地块级');

    // 「自己农场也能放」只认描述里写明自己农场的：烟花桶、发疯大葱
    assert.equal(items.isSelfFarmPlacementItemMetadata(getItemById(6001)), true);
    assert.equal(items.isSelfFarmPlacementItemMetadata(getItemById(6012)), true);
    assert.equal(items.isSelfFarmPlacementItemMetadata(getItemById(6011)), false, '小兔子只能放好友农场');
    assert.equal(items.isSelfFarmPlacementItemMetadata(getItemById(5005)), false, '青蛙只能放好友农场');
});

// 2026-12-05 11_32_56.har（自己农场放烟花）实测：
//   放置成功 → 再放第 2 个 → RECV meta.error_code=1033011 / 「互动道具同时存在数量已达上限」
//   农场主发 Farming{2:host_gid, 5:[6001]} 点燃后，下一次放置立刻成功。
// 结论：这是「同类道具同时在场上限」，不是物品失效；必须先清理/点燃。
test('抓包：自己农场连放烟花的上限错误码是 1033011', () => {
    const items = require('../dist/services/friend-interaction-items');
    assert.equal(items.INTERACTION_LIMIT_ERROR_CODE, 1033011);
    assert.equal(items.isInteractionLimitError({ code: '1033011', errorMessage: '互动道具同时存在数量已达上限' }), true);
    assert.equal(items.isInteractionLimitError({ errorMessage: '互动道具同时存在数量已达上限' }), true);
    assert.equal(items.isInteractionLimitError({ code: '1001065', errorMessage: '地块状态不符' }), false);
    assert.equal(items.isInteractionLimitError({ code: '1003008' }), true);
});

test('抓包：自己农场放烟花的 UseRequest 只有 item + target.host_gid', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const raw = Buffer.from('0a0908f12e10013098a501120808f9d6ffc5041800', 'hex');
    const decoded = types.UseRequest.decode(raw);
    assert.equal(Number(decoded.item.id), 6001);
    assert.equal(Number(decoded.item.count), 1);
    assert.equal(Number(decoded.item.uid), 21144);
    assert.equal(String(decoded.target.host_gid), '1220537209');
    assert.equal(Number(decoded.target.use_config_id), 0);
    assert.equal(Number(decoded.target.land_ids?.length || 0), 0);
});

test('抓包：点燃烟花 = Farming 只带 social_event_item_ids', async () => {
    const { loadProto, types } = require('../dist/utils/proto');
    await loadProto();
    const raw = Buffer.from('10f5effbc704180020002a02f12e', 'hex');
    const decoded = types.FarmingRequest.decode(raw);
    // 小号 1224669173 点燃大号放在自己农场的烟花，随后大号就能继续放。
    assert.equal(String(decoded.host_gid), '1224669173');
    assert.deepEqual((decoded.social_event_item_ids || []).map(String), ['6001']);
    assert.equal(Number(decoded.land_ids?.length || 0), 0);
});

test('互动道具：小兔子 / 烟花 会出现在「可对好友农场使用」列表', async () => {
    const items = require('../dist/services/friend-interaction-items');
    // 直接跑判定链路，不依赖真实背包：模拟 items 的过滤语义
    const candidates = [6001, 6002, 6011, 6012, 5005, 5006, 301101];
    const farmLevel = candidates.filter(id => items.isFarmPlacementItemMetadata(getItemById(id)));
    assert.deepEqual(farmLevel, [6001, 6002, 6011, 6012, 5005]);
});

test('配置：巡田不清理互动道具的开关在自动化白名单内，默认关闭', () => {
    const { DEFAULT_ACCOUNT_CONFIG, ALLOWED_AUTOMATION_KEYS } = require('../dist/models/store/shared-state');
    // 默认 false = 跟随一键务农清理（点燃烟花还能拿经验）；打开后自动模式才跳过。
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.skip_auto_social_cleanup, false);
    assert.ok(ALLOWED_AUTOMATION_KEYS.has('skip_auto_social_cleanup'));
});

// ===== 接线静态契约 =====
test('道具放置接线：路由 / worker / provider / 开关默认值全部到位', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '../..');
    const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

    const proto = read('core/src/proto/plantpb.proto');
    assert.match(proto, /int64 expire_time = 4;/);

    const routes = read('core/src/controllers/admin/farm-routes.ts');
    assert.match(routes, /\/api\/farm\/interaction-items\/use-farm/);
    assert.match(routes, /\/api\/farm\/interaction-items\/clean-farm/);

    const workerApi = read('core/src/core/worker-api.ts');
    assert.ok(workerApi.includes("'useSelfFarmPlacementItem'"));
    assert.ok(workerApi.includes("'cleanOwnFarmPlacementItems'"));

    const provider = read('core/src/runtime/data-provider.ts');
    assert.ok(provider.includes('useSelfFarmPlacementItem:'));
    assert.ok(provider.includes('cleanOwnFarmPlacementItems:'));

    const service = read('core/src/services/friend-interaction-items.ts');
    assert.match(service, /function isFarmPlacementItemMetadata/);
    assert.match(service, /function isSelfFarmPlacementItemMetadata/);
    assert.match(service, /async function performSelfFarmPlacementItem/);
    assert.match(service, /async function cleanOwnFarmPlacementItems/);

    const landAnalysis = read('core/src/services/farm/land-analysis.ts');
    assert.match(landAnalysis, /function isOwnerCleanableFarmSocialItem/);

    const rules = read('core/src/config/account-config-rules.ts');
    assert.match(rules, /skip_auto_social_cleanup: false/);

    const types = read('core/src/types/config.ts');
    assert.match(types, /skip_auto_social_cleanup: boolean;/);

    const scheduler = read('core/src/services/farm/scheduler.ts');
    assert.match(scheduler, /skipAutoSocialCleanup/);
});
