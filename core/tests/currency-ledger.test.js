// 货币流水账本：覆盖 core/src/services/currency-ledger.ts 的归因推断（写操作优先、只读与心跳忽略）
// 与中文兜底（不再把 XxxService.Method 露给用户），对应 Issue #67。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

// 账本按 FARM_DATA_DIR 定位数据目录，必须在加载模块前指向临时目录
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'currency-ledger-test-'));
process.env.FARM_DATA_DIR = tmpDir;

const {
    ATTRIBUTION_LOGIN_SYNC,
    ATTRIBUTION_UNKNOWN_METHOD,
    accountKey,
    dateKeyOf,
    describeMethod,
    friendlyReason,
    isNonMonetaryMethod,
    observeBalance,
    observeDelta,
    pickAttribution,
    readLedger,
    resetLedgerWritersForTest,
} = require('../dist/services/currency-ledger');

const ACCOUNT = 'ledger-test';
const DAY_MS = 24 * 60 * 60 * 1000;
const BUY = { key: 'ShopService.BuyGoods', label: '商店购买', method: 'ShopService.BuyGoods' };
const SELL = { key: 'ItemService.Sell', label: '出售', method: 'ItemService.Sell' };

function accountDir() {
    return path.join(tmpDir, 'currency-ledger', ACCOUNT);
}

function reset() {
    resetLedgerWritersForTest();
    fs.rmSync(accountDir(), { recursive: true, force: true });
}

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

test('首次观测只建立基线，不产生流水', () => {
    reset();
    assert.equal(observeBalance(ACCOUNT, 'gold', 100000, BUY), null);
    assert.equal(readLedger(ACCOUNT).entries.length, 0);
});

test('余额变化按差值记账并带上原因', () => {
    reset();
    observeBalance(ACCOUNT, 'gold', 100000, null);
    const entry = observeBalance(ACCOUNT, 'gold', 98752, { ...BUY, candidates: ['PlantService.Plant'] });
    assert.equal(entry.delta, -1248);
    assert.equal(entry.balanceBefore, 100000);
    assert.equal(entry.balanceAfter, 98752);
    assert.equal(entry.reason, '商店购买');
    assert.equal(entry.method, 'ShopService.BuyGoods');
    assert.deepEqual(entry.candidates, ['PlantService.Plant']);
    assert.deepEqual(readLedger(ACCOUNT).entries.map(item => item.id), [entry.id]);
});

test('同一笔变化被多条推送重复报告时只记一次', () => {
    reset();
    observeBalance(ACCOUNT, 'gold', 100000, null);
    observeBalance(ACCOUNT, 'gold', 174400, SELL);
    assert.equal(observeBalance(ACCOUNT, 'gold', 174400, SELL), null);
    assert.equal(readLedger(ACCOUNT).entries.length, 1);
});

test('缺少原因时标为服务端推送', () => {
    reset();
    observeBalance(ACCOUNT, 'coupon', 10, null);
    assert.equal(observeBalance(ACCOUNT, 'coupon', 70, null).reasonKey, 'server_push');
});

test('只有增量的推送在本次进程建立可信余额前忽略', () => {
    reset();
    assert.equal(observeDelta(ACCOUNT, 'coupon', 60, BUY), null);
    observeBalance(ACCOUNT, 'coupon', 2000, null);
    const entry = observeDelta(ACCOUNT, 'coupon', -300, BUY);
    assert.equal(entry.delta, -300);
    assert.equal(entry.balanceAfter, 1700);
});

test('重启后首次观测与上次保存余额不同，记为登录校准', () => {
    reset();
    observeBalance(ACCOUNT, 'goldBean', 500, null);
    resetLedgerWritersForTest();
    assert.equal(observeDelta(ACCOUNT, 'goldBean', 10, BUY), null, '重启后未重新观测前不能用增量记账');
    const entry = observeBalance(ACCOUNT, 'goldBean', 800, BUY);
    assert.equal(entry.delta, 300);
    assert.equal(entry.reasonKey, ATTRIBUTION_LOGIN_SYNC.key);
    const next = observeBalance(ACCOUNT, 'goldBean', 780, BUY);
    assert.equal(next.reason, '商店购买');
});

test('非法余额与未知货币不记账', () => {
    reset();
    observeBalance(ACCOUNT, 'gold', 100, null);
    assert.equal(observeBalance(ACCOUNT, 'gold', -1, BUY), null);
    assert.equal(observeBalance(ACCOUNT, 'gold', Number.NaN, BUY), null);
    assert.equal(observeBalance(ACCOUNT, 'ticket', 5, BUY), null);
    assert.equal(observeBalance('', 'gold', 200, BUY), null);
    assert.equal(readLedger(ACCOUNT).entries.length, 0);
});

test('汇总按货币和原因统计收支，并支持货币筛选', () => {
    reset();
    observeBalance(ACCOUNT, 'gold', 100000, null);
    observeBalance(ACCOUNT, 'coupon', 100, null);
    observeBalance(ACCOUNT, 'gold', 98752, BUY);
    observeBalance(ACCOUNT, 'gold', 97504, BUY);
    observeBalance(ACCOUNT, 'gold', 171904, SELL);
    observeBalance(ACCOUNT, 'coupon', 160, null);

    const all = readLedger(ACCOUNT);
    assert.equal(all.summary.gold.income, 74400);
    assert.equal(all.summary.gold.expense, 2496);
    assert.equal(all.summary.gold.net, 71904);
    assert.equal(all.summary.gold.count, 3);
    assert.deepEqual(all.summary.gold.reasons.map(r => [r.reasonKey, r.income, r.expense, r.count]), [
        ['ItemService.Sell', 74400, 0, 1],
        ['ShopService.BuyGoods', 0, 2496, 2],
    ]);
    assert.equal(all.summary.coupon.income, 60);

    const couponOnly = readLedger(ACCOUNT, { currency: 'coupon' });
    assert.deepEqual(couponOnly.entries.map(e => e.currency), ['coupon']);
    assert.deepEqual(Object.keys(couponOnly.summary), ['coupon']);
});

test('按天数筛选，超出范围的历史不返回', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now - 3 * DAY_MS);
    observeBalance(ACCOUNT, 'gold', 900, BUY, now - 3 * DAY_MS);
    observeBalance(ACCOUNT, 'gold', 800, BUY, now);
    assert.equal(readLedger(ACCOUNT, { days: 1, now }).entries.length, 1);
    assert.equal(readLedger(ACCOUNT, { days: 7, now }).entries.length, 2);
    assert.equal(readLedger(ACCOUNT, { days: 999, now }).days, 30);
});

test('游标分页按时间倒序且不重复', () => {
    reset();
    const base = Date.now() - 60000;
    observeBalance(ACCOUNT, 'gold', 1000, null, base);
    for (let i = 1; i <= 7; i++) observeBalance(ACCOUNT, 'gold', 1000 + i, BUY, base + i * 1000);
    const page1 = readLedger(ACCOUNT, { limit: 3 });
    const page2 = readLedger(ACCOUNT, { limit: 3, before: page1.nextCursor });
    const page3 = readLedger(ACCOUNT, { limit: 3, before: page2.nextCursor });
    const balances = [...page1.entries, ...page2.entries, ...page3.entries].map(e => e.balanceAfter);
    assert.deepEqual(balances, [1007, 1006, 1005, 1004, 1003, 1002, 1001]);
    assert.equal(page1.hasMore, true);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.nextCursor, '');
    assert.equal(page2.cursorInvalid, false);
});

test('游标不在查询范围内时标记失效，而不是伪装成没有更多数据', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now - 2 * DAY_MS);
    observeBalance(ACCOUNT, 'gold', 900, BUY, now - 2 * DAY_MS);
    observeBalance(ACCOUNT, 'gold', 800, BUY, now);
    const oldCursor = readLedger(ACCOUNT, { days: 7, now }).entries[1].id;
    const today = readLedger(ACCOUNT, { days: 1, now, before: oldCursor });
    assert.equal(today.cursorInvalid, true);
    assert.deepEqual(today.entries, []);
    assert.equal(today.hasMore, false);
    assert.equal(readLedger(ACCOUNT, { days: 1, now }).cursorInvalid, false);
});

test('写入时清理超过 30 天的流水文件，损坏行被跳过', () => {
    reset();
    const now = Date.now();
    fs.mkdirSync(accountDir(), { recursive: true });
    const oldFile = path.join(accountDir(), `${dateKeyOf(now - 40 * DAY_MS)}.ndjson`);
    fs.writeFileSync(oldFile, '{}\n');
    fs.writeFileSync(path.join(accountDir(), `${dateKeyOf(now)}.ndjson`), '{"broken\n');
    observeBalance(ACCOUNT, 'gold', 10, null, now);
    observeBalance(ACCOUNT, 'gold', 20, SELL, now);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(readLedger(ACCOUNT, { now }).entries.length, 1);
});

test('推断原因：等待回包的写请求优先，其次 2 秒内完成的请求', () => {
    const pending = [
        { serviceName: 'gamepb.itempb.ItemService', methodName: 'Bag', at: 1001 },
        { serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000 },
        { serviceName: 'gamepb.shoppb.ShopService', methodName: 'BuyGoods', at: 900 },
    ];
    const fromPending = pickAttribution(pending, [], 1100);
    assert.equal(fromPending.key, 'PlantService.Harvest');
    assert.equal(fromPending.label, '收获');
    // 只读的 Bag 不进候选：候选只列同批写操作，避免页面上出现无关接口
    assert.deepEqual(fromPending.candidates, ['ShopService.BuyGoods']);

    const recent = [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'UpgradeLand', at: 1000 }];
    assert.equal(pickAttribution([], recent, 2900).label, '升级土地');
    assert.equal(pickAttribution([], recent, 3100).key, 'server_push');
});

test('后台巡检与心跳在 pending 时不能抢占刚完成的写操作', () => {
    // Issue #67：延迟到达的推送正好撞上巡检，旧逻辑「pending 非空就取 pending」会把它记成查询土地
    const pending = [
        { serviceName: 'gamepb.acepb.AceService', methodName: 'AntiData', at: 1060 },
        { serviceName: 'gamepb.plantpb.PlantService', methodName: 'AllLands', at: 1050 },
        { serviceName: 'gamepb.illustratedpb.IllustratedService', methodName: 'GetIllustratedListV2', at: 1040 },
        { serviceName: 'gamepb.homesteadpb.HomesteadService', methodName: 'AllCells', at: 1030 },
    ];
    const recent = [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000 }];
    const attribution = pickAttribution(pending, recent, 1100);
    assert.equal(attribution.key, 'PlantService.Harvest');
    assert.equal(attribution.label, '收获');
    assert.equal(attribution.candidates, undefined, '只剩唯一的写操作，不该再列只读候选');
});

test('只有只读请求与心跳时归为服务端推送，不暴露接口名', () => {
    const pending = [
        { serviceName: 'gamepb.acepb.AceService', methodName: 'AntiData', at: 1060 },
        { serviceName: 'gamepb.plantpb.PlantService', methodName: 'AllLands', at: 1050 },
    ];
    const attribution = pickAttribution(pending, [], 1100);
    assert.equal(attribution.key, 'server_push');
    assert.equal(attribution.label, '服务端推送（无对应请求）');
    assert.equal(attribution.method, undefined);
});

test('未登记的写方法给中文兜底，不再显示英文接口名', () => {
    assert.deepEqual(describeMethod('gamepb.ranchpb.RanchService', 'BuyAnimal'), {
        key: 'RanchService.BuyAnimal', label: '牧场操作', method: 'RanchService.BuyAnimal',
    });
    // 已登记的方法仍然使用精确名称
    assert.equal(describeMethod('gamepb.illustratedpb.IllustratedService', 'ClaimAllRewardsV2').label, '图鉴奖励');
    assert.equal(describeMethod('gamepb.collectionpb.CollectionService', 'UpgradeCollection').label, '藏品升星');
    // 连服务名都没映射的未知服务退回统一的「未登记」兜底，不再声称没匹配到请求
    assert.equal(describeMethod('gamepb.unknownpb.UnknownService', 'DoSomething').label, ATTRIBUTION_UNKNOWN_METHOD.label);
    assert.equal(ATTRIBUTION_UNKNOWN_METHOD.label, '其他变动（未登记的请求）');
    // 稀有商店购买是明确的写方法，不能被只读兜底吞掉
    assert.deepEqual(describeMethod('gamepb.shoppb.ShopService', 'RefreshShopBuy'), {
        key: 'ShopService.RefreshShopBuy', label: '稀有商店购买', method: 'ShopService.RefreshShopBuy',
    });
    // TravelService 已登记服务名：已知写方法给精确文案，未知方法给「宠物旅行操作」而不是英文
    assert.equal(describeMethod('gamepb.travelpb.TravelService', 'BuyGoods').label, '购买行囊食物');
    assert.equal(describeMethod('gamepb.travelpb.TravelService', 'ClaimLetter').label, '领取宠物来信');
    assert.equal(describeMethod('gamepb.travelpb.TravelService', 'UnknownWrite').label, '宠物旅行操作');
});

test('只读与心跳判定覆盖 Issue 列出的接口', () => {
    for (const method of ['AllLands', 'GetIllustratedListV2', 'AllCells', 'AntiData',
        'MarkCloseFriendInteractionsViewed', 'SetCloseFriendRemark', 'ClientReportProgress', 'RequestAd']) {
        assert.equal(isNonMonetaryMethod(method), true, `${method} 不应作为货币变动原因`);
    }
    for (const method of ['Harvest', 'BuyGoods', 'Purchase', 'ClaimCollectionReward', 'RedeemGiftCode']) {
        assert.equal(isNonMonetaryMethod(method), false, `${method} 是写操作，应参与归因`);
    }
    // Refresh* 不能再按前缀一刀切：花钱购买是写操作，真正的只读刷新逐个登记
    assert.equal(isNonMonetaryMethod('RefreshShopBuy', 'gamepb.shoppb.ShopService'), false);
    assert.equal(isNonMonetaryMethod('RefreshShopInfo', 'gamepb.shoppb.ShopService'), true);
    assert.equal(isNonMonetaryMethod('RefreshVipInfo', 'gamepb.qqvippb.QQVipService'), true);
});

test('推断原因：RefreshShopBuy 在途或刚完成时应归到稀有商店购买', () => {
    const pending = [{ serviceName: 'gamepb.shoppb.ShopService', methodName: 'RefreshShopBuy', at: 1000 }];
    const fromPending = pickAttribution(pending, [], 1100);
    assert.equal(fromPending.key, 'ShopService.RefreshShopBuy');
    assert.equal(fromPending.label, '稀有商店购买');
    assert.equal(fromPending.method, 'ShopService.RefreshShopBuy');

    const recent = [{ serviceName: 'gamepb.shoppb.ShopService', methodName: 'RefreshShopBuy', at: 1000 }];
    assert.equal(pickAttribution([], recent, 2500).key, 'ShopService.RefreshShopBuy');
    assert.equal(pickAttribution([], recent, 3100).key, 'server_push');
});

test('显式归因：在途优先于最近完成，且压过其他写请求的启发式推断', () => {
    const hint = {
        key: 'travel.auto.buy_food:8010011',
        label: '宠物旅行自动 已购买「宠物香肠」×1（金币 10000）',
        summary: '宠物旅行自动 购买「宠物香肠」',
    };
    const pending = [
        { serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1500 },
        { serviceName: 'gamepb.travelpb.TravelService', methodName: 'BuyGoods', at: 1000, ledgerAttribution: hint },
    ];
    const chosen = pickAttribution(pending, [], 1600);
    assert.equal(chosen.key, hint.key);
    assert.equal(chosen.label, hint.label);
    assert.equal(chosen.summary, hint.summary);
    assert.equal(chosen.method, 'TravelService.BuyGoods', '显式归因缺 method 时用实际请求补齐');
    assert.deepEqual(chosen.candidates, ['PlantService.Harvest']);

    // 2 秒内刚完成的显式归因，也优先于在途的普通写请求
    const recent = [
        { serviceName: 'gamepb.travelpb.TravelService', methodName: 'BuyGoods', at: 1000, ledgerAttribution: hint },
    ];
    const fromRecent = pickAttribution(
        [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1800 }],
        recent,
        2600,
    );
    assert.equal(fromRecent.key, hint.key);
    assert.equal(fromRecent.label, hint.label);
    // 超过 2 秒的最近显式归因失效，回退到在途写请求
    assert.equal(pickAttribution(
        [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1800 }],
        recent,
        3600,
    ).key, 'PlantService.Harvest');
});

test('无回包请求的显式归因：最近记录里仍能被选中', () => {
    const hint = {
        key: 'mystery_shop.auto.buy:2001',
        label: '神秘商人自动 已购买「测试道具」×1（金币 5000）',
        summary: '神秘商人自动 购买「测试道具」',
        method: 'MysteryShopService.Buy',
    };
    const recent = [
        { serviceName: 'gamepb.mysteryshoppb.MysteryShopService', methodName: 'Buy', at: 1000, ledgerAttribution: hint },
    ];
    const chosen = pickAttribution([], recent, 1200);
    assert.equal(chosen.key, hint.key);
    assert.equal(chosen.label, hint.label);
    assert.equal(chosen.summary, hint.summary);
    assert.equal(chosen.method, 'MysteryShopService.Buy');
});

test('显式归因写账：明细保留完整文案，汇总按动作+商品分行且用汇总组名', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 500000, null, now);
    const sausage1 = {
        key: 'travel.auto.buy_food:8010011',
        label: '宠物旅行自动 已购买「宠物香肠」×1（金币 10000）',
        summary: '宠物旅行自动 购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
    };
    const sausage2 = { ...sausage1, label: '宠物旅行自动 已购买「宠物香肠」×2（金币 20000）' };
    const tofu = {
        key: 'travel.auto.buy_food:8010014',
        label: '宠物旅行自动 已购买「麻婆豆腐」×1（钻石 20）',
        summary: '宠物旅行自动 购买「麻婆豆腐」',
        method: 'TravelService.BuyGoods',
    };
    observeBalance(ACCOUNT, 'gold', 490000, sausage1, now);
    observeBalance(ACCOUNT, 'gold', 470000, sausage2, now);
    observeBalance(ACCOUNT, 'gold', 469000, {
        key: 'travel.auto.claim_letter',
        label: '宠物旅行自动 已领取宠物来信奖励',
        summary: '宠物旅行自动 领取宠物来信奖励',
        method: 'TravelService.ClaimLetter',
    }, now);

    const { entries, summary } = readLedger(ACCOUNT, { now });
    assert.equal(entries[0].reason, '宠物旅行自动 已领取宠物来信奖励');
    assert.equal(entries[1].reason, '宠物旅行自动 已购买「宠物香肠」×2（金币 20000）');
    assert.equal(entries[1].summaryLabel, '宠物旅行自动 购买「宠物香肠」');
    assert.equal(entries[2].reason, '宠物旅行自动 已购买「宠物香肠」×1（金币 10000）');
    assert.equal(entries[2].method, 'TravelService.BuyGoods');

    const reasons = summary.gold.reasons;
    const sausageRow = reasons.find(row => row.reasonKey === 'travel.auto.buy_food:8010011');
    assert.ok(sausageRow);
    assert.equal(sausageRow.reason, '宠物旅行自动 购买「宠物香肠」');
    assert.equal(sausageRow.count, 2);
    assert.equal(sausageRow.expense, 30000);
    assert.ok(reasons.some(row => row.reasonKey === 'travel.auto.claim_letter'));

    // 同方法的另一种食物必须单独成行，而不是合并进「宠物香肠」
    observeBalance(ACCOUNT, 'diamond', 100, null, now);
    observeBalance(ACCOUNT, 'diamond', 80, tofu, now);
    const diamondRow = readLedger(ACCOUNT, { now, currency: 'diamond' }).summary.diamond.reasons[0];
    assert.equal(diamondRow.reasonKey, 'travel.auto.buy_food:8010014');
    assert.equal(diamondRow.reason, '宠物旅行自动 购买「麻婆豆腐」');
});

test('历史 TravelService 兜底条目重解析为通用文案，其他服务旧兜底不动', () => {
    reset();
    const now = Date.now();
    const legacyFallback = method => ({
        key: method,
        label: '其他变动（未匹配到对应请求）',
        method,
    });
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    observeBalance(ACCOUNT, 'gold', 900, legacyFallback('TravelService.BuyGoods'), now + 1);
    observeBalance(ACCOUNT, 'gold', 800, legacyFallback('TravelService.ClaimLetter'), now + 2);
    const other = {
        key: 'OtherService.Unknown',
        label: '其他变动（未匹配到对应请求）',
        method: 'OtherService.Unknown',
    };
    observeBalance(ACCOUNT, 'gold', 700, other, now + 3);

    const { entries } = readLedger(ACCOUNT, { now: now + 10 });
    assert.equal(entries[0].reason, '其他变动（未匹配到对应请求）', '其他服务的旧兜底不猜文案');
    assert.equal(entries[1].reason, '领取宠物来信');
    assert.equal(entries[1].reasonKey, 'TravelService.ClaimLetter');
    assert.equal(entries[2].reason, '购买行囊食物');
    assert.equal(entries[2].reasonKey, 'TravelService.BuyGoods');
});

test('历史流水里的裸英文方法名读取时换成中文', () => {
    reset();
    const now = Date.now();
    const legacy = method => ({ key: method, label: method, method });
    observeBalance(ACCOUNT, 'gold', 1000, BUY, now);
    observeBalance(ACCOUNT, 'gold', 900, legacy('PlantService.AllLands'), now);
    observeBalance(ACCOUNT, 'gold', 800, legacy('AceService.AntiData'), now);
    observeBalance(ACCOUNT, 'gold', 700, legacy('RanchService.BuyAnimal'), now);

    const { entries, summary } = readLedger(ACCOUNT, { now });
    assert.equal(entries[0].reason, '牧场操作');
    assert.equal(entries[1].reason, '其他变动（未匹配到对应请求）');
    assert.equal(entries[2].reason, '其他变动（未匹配到对应请求）');

    // 多个只读接口要合并成一条汇总，而不是各占一行同名条目
    const reasons = summary.gold.reasons;
    assert.equal(reasons.filter(item => item.reason === '其他变动（未匹配到对应请求）').length, 1);
    assert.equal(reasons.find(item => item.reason === '其他变动（未匹配到对应请求）').count, 2);
    assert.ok(reasons.some(item => item.reason === '牧场操作'));

    // 已经是中文的条目原样返回，不做二次改写
    const modern = {
        id: 'x', ts: now, currency: 'gold', delta: 1, balanceBefore: 1, balanceAfter: 2,
        reasonKey: 'server_push', reason: '服务端推送（无对应请求）',
    };
    assert.equal(friendlyReason(modern), modern);
});

test('账号目录名只接受安全字符，其余哈希化', () => {
    assert.equal(accountKey('12'), '12');
    assert.match(accountKey('../escape'), /^[0-9a-f]{32}$/);
});

// ============ 2026-12-28：归因口径修正（流水优化阶段 0） ============

test('纯场景切换（VisitService.Enter/Leave、GlobalScene）不进候选，也不抢归因', () => {
    const pending = [
        { serviceName: 'gamepb.visitpb.VisitService', methodName: 'Enter', at: 1000 },
        { serviceName: 'gamepb.visitpb.VisitService', methodName: 'Leave', at: 1001 },
        { serviceName: 'gamepb.globalscenepb.GlobalSceneService', methodName: 'PlayerSceneLogin', at: 1002 },
        { serviceName: 'gamepb.shoppb.ShopService', methodName: 'BuyGoods', at: 1003 },
    ];
    const chosen = pickAttribution(pending, [], 1100);
    assert.equal(chosen.key, 'ShopService.BuyGoods', '只取真实写请求，不被场景切换顶掉');
    assert.equal(chosen.candidates, undefined, 'VisitService/GlobalScene 不再列为「同时进行」候选');

    // 只有场景切换在途时，归为服务端推送，而不是「访问好友农场」
    const sceneOnly = pending.slice(0, 3);
    assert.equal(pickAttribution(sceneOnly, [], 1100).key, 'server_push');
    // 2 秒内刚完成的场景切换同样不算写请求
    const recent = [{ serviceName: 'gamepb.visitpb.VisitService', methodName: 'Enter', at: 1000 }];
    assert.equal(pickAttribution([], recent, 1500).key, 'server_push');
});

test('显式归因优先于启发式：偷取时 PlantService.Harvest 在途，仍归到偷取扣款', () => {
    const hint = {
        key: 'steal.auto.harvest',
        label: '好友农场 偷取好友作物（被护主犬看护扣款）',
        summary: '好友农场 偷取好友作物',
        method: 'PlantService.Harvest',
    };
    const pending = [
        { serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000, ledgerAttribution: hint },
        { serviceName: 'gamepb.visitpb.VisitService', methodName: 'Enter', at: 1001 },
    ];
    const chosen = pickAttribution(pending, [], 1100);
    assert.equal(chosen.key, hint.key);
    assert.equal(chosen.label, hint.label);
    assert.equal(chosen.summary, hint.summary);
    assert.equal(chosen.method, 'PlantService.Harvest');
    assert.equal(chosen.candidates, undefined, '同方法名或场景切换都不该重复进候选');
});

test('补齐未登记服务/方法的文案：牧场培育、节令 V2、明信片图鉴奖励', () => {
    assert.equal(describeMethod('gamepb.ranchlabpb.RanchLabService', 'ResearchAnimal').label, '培育闪耀动物');
    assert.equal(describeMethod('gamepb.solartermspb.SolarTermsV2Service', 'AnswerSolarTerms').label, '节气答题');
    assert.equal(describeMethod('gamepb.solartermspb.SolarTermsV2Service', 'ClaimSolarTermsV2').label, '领取节气奖励');
    assert.equal(describeMethod('gamepb.ranchlabpb.RanchLabService', 'UnknownWrite').label, '牧场培育操作');
    assert.equal(describeMethod('gamepb.solartermspb.SolarTermsV2Service', 'UnknownWrite').label, '节令操作');
});

test('历史旧兜底重解析：已登记的具体写方法恢复业务文案，未知服务/只读兜底保持原样', () => {
    reset();
    const now = Date.now();
    const legacy = (key, method) => ({ key, label: '其他变动（未匹配到对应请求）', method });
    observeBalance(ACCOUNT, 'coupon', 1000, null, now);
    observeBalance(ACCOUNT, 'coupon', 1100, legacy('RanchLabService.ResearchAnimal', 'RanchLabService.ResearchAnimal'), now + 1);
    observeBalance(ACCOUNT, 'coupon', 1200, legacy('CardBookService.ClaimBookProgressReward', 'CardBookService.ClaimBookProgressReward'), now + 2);
    observeBalance(ACCOUNT, 'coupon', 1300, { key: 'OtherService.Unknown', label: '其他变动（未登记的请求）', method: 'OtherService.Unknown' }, now + 3);
    const { entries } = readLedger(ACCOUNT, { now: now + 10 });
    assert.equal(entries[0].reason, '其他变动（未登记的请求）', '未知服务仍不猜');
    assert.equal(entries[1].reason, '领取明信片图鉴奖励');
    assert.equal(entries[2].reason, '培育闪耀动物');
});

test('历史「收获」金币负数重解析为偷取扣款；正数或其它币种保持收获', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    observeBalance(ACCOUNT, 'gold', 880, { key: 'PlantService.Harvest', label: '收获', method: 'PlantService.Harvest' }, now + 1);
    observeBalance(ACCOUNT, 'gold', 990, { key: 'PlantService.Harvest', label: '收获', method: 'PlantService.Harvest' }, now + 2);
    observeBalance(ACCOUNT, 'coupon', 100, null, now);
    observeBalance(ACCOUNT, 'coupon', 90, { key: 'PlantService.Harvest', label: '收获', method: 'PlantService.Harvest' }, now + 3);
    const { entries, summary } = readLedger(ACCOUNT, { now: now + 10 });
    const stealRow = entries.find(e => e.currency === 'gold' && e.delta === -120);
    assert.equal(stealRow.reasonKey, 'steal.harvest');
    assert.equal(stealRow.reason, '偷取好友作物（被护主犬看护扣款）');
    assert.equal(stealRow.summaryLabel, '偷取好友作物');
    assert.equal(stealRow.method, 'PlantService.Harvest');
    assert.equal(entries.find(e => e.currency === 'gold' && e.delta === 110).reason, '收获', '正数不改');
    assert.equal(entries.find(e => e.currency === 'coupon' && e.delta === -10).reason, '收获', '非金币不改');
    const harvestGroup = summary.gold.reasons.find(r => r.reasonKey === 'PlantService.Harvest');
    assert.equal(harvestGroup.expense, 0, '「收获」分组不再带任何金币支出（只有正数那条 +110）');
    assert.equal(harvestGroup.income, 110);
    assert.equal(summary.gold.reasons.find(r => r.reasonKey === 'steal.harvest').expense, 120);
});

test('历史「种植」金币负数：能从农场流水匹配到同额 buy_seed 才改名为购买种子', () => {
    reset();
    const now = Date.now();
    // 农场流水（同账号）与货币流水同在临时数据目录
    const { appendEntry } = require('../dist/services/ledger-store');
    const plantHint = { key: 'PlantService.Plant', label: '种植', method: 'PlantService.Plant' };
    appendEntry('farm-ledger', ACCOUNT, now + 1, { id: 'f1', ts: now + 1, op: 'buy_seed', seedId: 20100, seedName: '竹笋', count: 1, totalCost: 1560, unitPrice: 1560 });
    observeBalance(ACCOUNT, 'gold', 10000, null, now);
    observeBalance(ACCOUNT, 'gold', 8440, plantHint, now + 1);        // 匹配 farm-ledger
    observeBalance(ACCOUNT, 'gold', 7430, plantHint, now + 100000);   // 无匹配：保持「种植」
    const { entries, summary } = readLedger(ACCOUNT, { now: now + 200000 });
    const matched = entries.find(e => e.delta === -1560);
    assert.equal(matched.reasonKey, 'farm.buy_seed:20100');
    assert.equal(matched.reason, '农场 购买种子「竹笋」×1（金币 1560）');
    assert.equal(matched.summaryLabel, '农场 购买种子「竹笋」');
    assert.equal(matched.method, 'ShopService.BuyGoods');
    const unmatched = entries.find(e => e.delta === -1010);
    assert.equal(unmatched.reasonKey, 'PlantService.Plant');
    assert.equal(unmatched.reason, '种植');
    const seedGroup = summary.gold.reasons.find(r => r.reasonKey === 'farm.buy_seed:20100');
    assert.equal(seedGroup.expense, 1560);
});

test('汇总拆分经营口径与未归因：登录校准/服务端推送不计入经营净收益', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now); // 基线，不产生流水
    // 写一条 login_sync 与一条 server_push，再写正常买卖
    observeBalance(ACCOUNT, 'gold', 5000, ATTRIBUTION_LOGIN_SYNC, now + 1);
    observeBalance(ACCOUNT, 'gold', 4800, null, now + 2);               // server_push -200
    observeBalance(ACCOUNT, 'gold', 5300, SELL, now + 3);                // +500
    observeBalance(ACCOUNT, 'gold', 5100, BUY, now + 4);                 // -200
    const { summary } = readLedger(ACCOUNT, { now: now + 10 });
    const gold = summary.gold;
    assert.equal(gold.income - gold.expense, gold.net, '旧字段 net 仍等于 income - expense');
    assert.equal(gold.operating.income, 500);
    assert.equal(gold.operating.expense, 200);
    assert.equal(gold.operating.net, 300, '经营净收益不含离线校准与服务端推送');
    assert.equal(gold.unattributed.income, 4000);
    assert.equal(gold.unattributed.expense, 200);
    assert.equal(gold.unattributed.net, 3800);
    assert.deepEqual(gold.unattributed.reasons.map(r => r.reasonKey).sort(), ['login_sync', 'server_push']);
    assert.equal(gold.operating.reasons.some(r => r.reasonKey === 'login_sync' || r.reasonKey === 'server_push'), false);
    assert.equal(gold.operating.income - gold.operating.expense + gold.unattributed.income - gold.unattributed.expense, gold.net, '两桶相加等于总净额');
});

test('原因筛选与关键字搜索：只收窄明细，不动汇总；返回 reasonOptions 与匹配数', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    observeBalance(ACCOUNT, 'gold', 900, BUY, now + 1);
    observeBalance(ACCOUNT, 'gold', 1400, SELL, now + 2);
    observeBalance(ACCOUNT, 'gold', 3700, {
        key: 'travel.auto.buy_food:8010011', label: '宠物旅行自动 已购买「宠物香肠」×1（金币 10000）',
        summary: '宠物旅行自动 购买「宠物香肠」', method: 'TravelService.BuyGoods',
    }, now + 3);
    observeBalance(ACCOUNT, 'gold', 3600, null, now + 4); // 无归因：server_push
    const byReason = readLedger(ACCOUNT, { now: now + 10, reason: 'ShopService.BuyGoods' });
    assert.equal(byReason.entries.length, 1);
    assert.equal(byReason.matched, 1);
    assert.equal(byReason.summary.gold.count, 4, '汇总仍覆盖整个时间范围（基线不记流水：买、卖、旅行购买、server_push）');
    assert.ok(byReason.reasonOptions.some(o => o.reasonKey === 'ShopService.BuyGoods' && o.count === 1));
    assert.ok(byReason.reasonOptions.some(o => o.reasonKey === 'travel.auto.buy_food:8010011' && o.unattributed === false));
    assert.ok(byReason.reasonOptions.some(o => o.reasonKey === 'server_push' && o.unattributed === true), '未归因项在分组选项里被标成 unattributed');

    const byKeyword = readLedger(ACCOUNT, { now: now + 10, keyword: '香肠' });
    assert.equal(byKeyword.entries.length, 1);
    assert.equal(byKeyword.entries[0].reasonKey, 'travel.auto.buy_food:8010011');
    assert.equal(byKeyword.summary.gold.count, 4);

    const bySummaryKeyword = readLedger(ACCOUNT, { now: now + 10, keyword: '宠物旅行自动 购买' });
    assert.equal(bySummaryKeyword.entries.length, 1, '关键字也匹配汇总组名');

    const none = readLedger(ACCOUNT, { now: now + 10, keyword: '不存在的词' });
    assert.equal(none.entries.length, 0);
    assert.equal(none.hasMore, false);
    assert.equal(none.summary.gold.count, 4, '空结果不影响汇总');
    assert.equal(typeof byReason.timeZone, 'string');
});

test('历史「收获」合并筛选：prefix:PlantService.Harvest 同时覆盖正数收获与已重解析的偷取扣款', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    observeBalance(ACCOUNT, 'gold', 990, { key: 'steal.harvest', label: '偷取好友作物（被护主犬看护扣款）', summary: '偷取好友作物', method: 'PlantService.Harvest' }, now + 1);
    observeBalance(ACCOUNT, 'gold', 1100, { key: 'PlantService.Harvest', label: '收获', method: 'PlantService.Harvest' }, now + 2);
    observeBalance(ACCOUNT, 'gold', 1000, BUY, now + 3);
    const merged = readLedger(ACCOUNT, { days: 1, now: now + 10 });
    const harvestOption = merged.reasonOptions.find(o => o.reasonKey === 'prefix:PlantService.Harvest');
    assert.ok(harvestOption, '有正数收获且存在偷取扣款时提供历史合并选项');
    assert.equal(harvestOption.count, 2);
    const byPrefix = readLedger(ACCOUNT, { days: 1, now: now + 10, reason: 'prefix:PlantService.Harvest' });
    assert.deepEqual(byPrefix.entries.map(e => e.reasonKey).sort(), ['PlantService.Harvest', 'steal.harvest']);
    assert.equal(byPrefix.matched, 2);
    // 精确筛 steal.harvest 只出偷取扣款
    const onlySteal = readLedger(ACCOUNT, { days: 1, now: now + 10, reason: 'steal.harvest' });
    assert.deepEqual(onlySteal.entries.map(e => e.delta), [-10]);
    // 业务前缀 farm.buy_seed:* 合并所有重解析出的种子行
    const { appendEntry } = require('../dist/services/ledger-store');
    appendEntry('farm-ledger', ACCOUNT, now + 4, { id: 'f1', ts: now + 4, op: 'buy_seed', seedId: 20100, seedName: '竹笋', count: 1, totalCost: 1560, unitPrice: 1560 });
    appendEntry('farm-ledger', ACCOUNT, now + 5, { id: 'f2', ts: now + 5, op: 'buy_seed', seedId: 20050, seedName: '蘑菇', count: 1, totalCost: 3168, unitPrice: 3168 });
    // 时间与 farm-ledger 的对齐由调用方保证：这里把两笔种子扣款塞进同一秒内（间隔 < 20s 即可）
    observeBalance(ACCOUNT, 'gold', 1000 + 5000, null, now + 3);
    observeBalance(ACCOUNT, 'gold', 6000 - 1560, { key: 'PlantService.Plant', label: '种植', method: 'PlantService.Plant' }, now + 4);
    observeBalance(ACCOUNT, 'gold', 6000 - 1560 - 3168, { key: 'PlantService.Plant', label: '种植', method: 'PlantService.Plant' }, now + 5);
    const byBusiness = readLedger(ACCOUNT, { days: 1, now: now + 10, reason: 'farm.buy_seed:*' });
    assert.deepEqual(byBusiness.entries.map(e => e.reasonKey).sort(), ['farm.buy_seed:20050', 'farm.buy_seed:20100']);
});

test('新写入的显式归因与旧账同组：自动/手工来源收拢到同一业务键，汇总与筛选不分裂', () => {
    reset();
    const now = Date.now();
    observeBalance(ACCOUNT, 'gold', 5000, null, now);
    // 新代码写入的显式归因（经 buildLedgerAttribution）：steal.auto.harvest / steal.manual.harvest
    const manualSteal = { key: 'steal.manual.harvest', label: '好友农场 偷取好友作物（被护主犬看护扣款）', summary: '好友农场 偷取好友作物', method: 'PlantService.Harvest' };
    const autoSteal = { key: 'steal.auto.harvest', label: '好友农场自动 偷取好友作物（被护主犬看护扣款）', summary: '好友农场自动 偷取好友作物', method: 'PlantService.Harvest' };
    observeBalance(ACCOUNT, 'gold', 4880, manualSteal, now + 1);
    observeBalance(ACCOUNT, 'gold', 4700, autoSteal, now + 2);
    // 帮收不产生金币；即使产生也不并进偷取分组
    observeBalance(ACCOUNT, 'gold', 4750, { key: 'help.manual.harvest', label: '好友农场 帮好友收获作物', summary: '好友农场 帮好友收获作物', method: 'PlantService.Harvest' }, now + 3);
    // 自动买种子：farm.auto.buy_seed:<seedId>
    observeBalance(ACCOUNT, 'gold', 2990, { key: 'farm.auto.buy_seed:20100', label: '自家农场自动 已购买「竹笋」种子 ×1（金币 1760）', summary: '自家农场自动 购买种子「竹笋」', method: 'ShopService.BuyGoods' }, now + 4);
    const { entries, summary } = readLedger(ACCOUNT, { days: 1, now: now + 10 });
    const keys = entries.map(e => e.reasonKey).sort();
    assert.deepEqual(keys, ['farm.buy_seed:20100', 'help.harvest', 'steal.harvest', 'steal.harvest'], '自动/手工来源合并到同一业务键，help 独立');
    // 汇总里偷取扣款不再拆成两组
    const stealGroups = summary.gold.reasons.filter(r => r.reasonKey === 'steal.harvest');
    assert.equal(stealGroups.length, 1);
    assert.equal(stealGroups[0].expense, 300);
    assert.equal(stealGroups[0].count, 2);
    assert.equal(summary.gold.reasons.find(r => r.reasonKey === 'farm.buy_seed:20100').expense, 1760);
    // 筛选：精确 steal.harvest 命中两条；farm.buy_seed:* 命中自动买种子
    const onlySteal = readLedger(ACCOUNT, { days: 1, now: now + 10, reason: 'steal.harvest' });
    assert.equal(onlySteal.matched, 2);
    const onlySeed = readLedger(ACCOUNT, { days: 1, now: now + 10, reason: 'farm.buy_seed:*' });
    assert.equal(onlySeed.matched, 1);
    assert.equal(onlySeed.entries[0].delta, -1760);
});

// ============ 2026-12-28 下午：方向过滤 + 凌晨错账修复 ============

test('方向过滤：刚完成的偷取扣款（out）不能解释随后的出售入账（+），回退到在途 Sell', () => {
    const steal = { key: 'steal.manual.harvest', label: '好友农场 偷取好友作物（被护主犬看护扣款）', summary: '好友农场 偷取好友作物', method: 'PlantService.Harvest', direction: 'out' };
    const recent = [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000, ledgerAttribution: steal }];
    const pendingSell = [{ serviceName: 'gamepb.itempb.ItemService', methodName: 'Sell', at: 1300 }];
    const income = pickAttribution(pendingSell, recent, 1500, 'in');
    assert.notEqual(income.key, steal.key, '负数扣款的显式归因不能拿去解释正数入账');
    assert.equal(income.key, 'ItemService.Sell');
    // 同一批请求下负数（看护扣款）仍选显式偷取
    const expense = pickAttribution(pendingSell, recent, 1500, 'out');
    assert.equal(expense.key, steal.key);
    assert.equal(expense.direction, 'out');
    // 不传方向时行为与旧版一致（显式归因优先）
    assert.equal(pickAttribution(pendingSell, recent, 1500).key, steal.key);
});

test('方向过滤：纯扣款显式归因不会抢走其它非 Sell 类入账（如领奖/神秘商人）；领奖类 in 归因不会抢走扣款', () => {
    const buy = { key: 'mall.auto.purchase:9001', label: '商城自动 已购买道具', summary: '商城自动 购买道具', method: 'MallService.Purchase', direction: 'out' };
    const claim = { key: 'solar_terms.auto.claim_event:101', label: '节气自动 领取节气奖励', summary: '节气 领取节气奖励', method: 'SolarTermsV2Service.ClaimSolarTermsV2', direction: 'in' };
    // 买完立即领奖：在途的是领奖（显式 in），入账应归领奖
    assert.equal(pickAttribution([{ serviceName: 'gamepb.solartermspb.SolarTermsV2Service', methodName: 'ClaimSolarTermsV2', at: 2000, ledgerAttribution: claim }], [{ serviceName: 'gamepb.mallpb.MallService', methodName: 'Purchase', at: 1000, ledgerAttribution: buy }], 2100, 'in').key, claim.key);
    // 买完立即领奖但入账的推送晚到、领奖已不在 pending 而在 recent：buy 声明 out，不能解释入账 → 落到写请求推断的领奖
    const fromRecentBoth = pickAttribution([], [
        { serviceName: 'gamepb.solartermspb.SolarTermsV2Service', methodName: 'ClaimSolarTermsV2', at: 2000, ledgerAttribution: claim },
        { serviceName: 'gamepb.mallpb.MallService', methodName: 'Purchase', at: 1000, ledgerAttribution: buy },
    ], 2100, 'in');
    assert.equal(fromRecentBoth.key, claim.key);
    // 领奖类 in 归因不会抢走正在进行的购买的扣款
    const spend = pickAttribution([{ serviceName: 'gamepb.mallpb.MallService', methodName: 'Purchase', at: 3000, ledgerAttribution: buy }], [
        { serviceName: 'gamepb.solartermspb.SolarTermsV2Service', methodName: 'ClaimSolarTermsV2', at: 2000, ledgerAttribution: claim },
    ], 3100, 'out');
    assert.equal(spend.key, buy.key);
});

test('direction:none 的动作（自家收获、帮收、免费礼包）不进入候选也不作为归因原因', () => {
    const harvest = { key: 'farm.manual.harvest', label: '自家农场 收获 2 块地', summary: '自家农场 收获作物', method: 'PlantService.Harvest', direction: 'none' };
    // 收获刚完成、出售在途 → 入账归出售，收获不进候选
    const fromSell = pickAttribution([{ serviceName: 'gamepb.itempb.ItemService', methodName: 'Sell', at: 1000 }], [{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 900, ledgerAttribution: harvest }], 1100, 'in');
    assert.equal(fromSell.key, 'ItemService.Sell');
    assert.equal(fromSell.candidates, undefined, '收获不产生四币变动，不应列为候选');
    // 只有收获在途/刚完成 → 不归收获，落到服务端推送
    const alone = pickAttribution([{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000, ledgerAttribution: harvest }], [], 1100);
    assert.equal(alone.key, 'server_push');
    // 帮收 direction:none 同理
    const help = { key: 'help.manual.harvest', label: '好友农场 帮好友收获作物', method: 'PlantService.Harvest', direction: 'none' };
    assert.equal(pickAttribution([{ serviceName: 'gamepb.plantpb.PlantService', methodName: 'Harvest', at: 1000, ledgerAttribution: help }], [], 1100).key, 'server_push');
});

test('凌晨错账修复：带显式收获/偷取键的正数金币/金豆，候选含 Sell 或 ±1.5s 有同额出售记录 → 改回出售；无证据不动', () => {
    reset();
    const now = Date.parse('2026-12-28T10:00:00+08:00');
    const { appendEntry } = require('../dist/services/ledger-store');
    const stealIn = { key: 'steal.manual.harvest', label: '好友农场 偷取好友作物（被护主犬看护扣款）', summary: '好友农场 偷取好友作物', method: 'PlantService.Harvest', direction: 'out' };
    const farmHarvest = { key: 'farm.manual.harvest', label: '自家农场 收获 2 块地', summary: '自家农场 收获作物', method: 'PlantService.Harvest', direction: 'none' };
    // 农场流水：一笔 203760 的出售在 +206ms
    appendEntry('farm-ledger', ACCOUNT, now + 1, { id: 's1', ts: now + 207, op: 'sell', goldEarned: 203760, items: [{ id: 1, name: '蘑菇', count: 1 }] });
    observeBalance(ACCOUNT, 'gold', 1000, null, now);
    // ① 偷取行被写成正数 203760，候选含 ItemService.Sell → 改回出售
    observeBalance(ACCOUNT, 'gold', 204760, { ...stealIn, candidates: ['ItemService.Sell'] }, now + 1);
    // ② 自家收获行 +46800 无候选，但 ±1.5s 有同额 sell → 改回出售（即使 farm-ledger 还没写，也会因候选缺失落入下一判据）
    appendEntry('farm-ledger', ACCOUNT, now + 2, { id: 's2', ts: now + 3002, op: 'sell', goldEarned: 46800 });
    observeBalance(ACCOUNT, 'gold', 204760 + 46800, { ...farmHarvest, candidates: ['ItemService.Sell'] }, now + 3001);
    // ③ 金豆行 +21（出售附带入账），候选没有 Sell 但 ±1.5s 有 sell → 改回出售
    observeBalance(ACCOUNT, 'goldBean', 100, null, now);
    observeBalance(ACCOUNT, 'goldBean', 121, stealIn, now + 2);
    // ④ 正数但找不到任何出售证据：保持原归因，不凭空改
    observeBalance(ACCOUNT, 'gold', 204760 + 46800 + 7777, { ...farmHarvest, candidates: ['PlantService.Fertilize'] }, now + 60000);
    // ⑤ 负数偷取扣款不受影响
    observeBalance(ACCOUNT, 'gold', 204760 + 46800 + 7777 - 568, { ...stealIn }, now + 90000);
    const { entries, summary } = readLedger(ACCOUNT, { days: 1, now: now + 120000 });
    const soldGold = entries.filter(e => e.reasonKey === 'ItemService.Sell' && e.currency === 'gold');
    assert.equal(soldGold.length, 2, '① ②两笔改回出售');
    assert.equal(soldGold.find(e => e.delta === 203760).reason, '出售');
    assert.equal(soldGold.find(e => e.delta === 46800).candidates, undefined, '改回后不再展示错位候选');
    assert.equal(entries.find(e => e.currency === 'goldBean' && e.delta === 21).reasonKey, 'ItemService.Sell');
    assert.equal(entries.find(e => e.currency === 'gold' && e.delta === 7777).reasonKey, 'farm.manual.harvest', '无证据的不猜（明面上的 7777 不是出售）');
    assert.equal(entries.find(e => e.delta === -568).reasonKey, 'steal.harvest', '负数偷取扣款保持');
    // 无证据那条 7777 仍留在 farm.manual.harvest 组里（income 7777），其余真的出售已回到 ItemService.Sell
    const harvestGroup = summary.gold.reasons.find(r => r.reasonKey === 'farm.manual.harvest');
    assert.equal(harvestGroup.income, 7777);
    assert.equal(summary.gold.reasons.find(r => r.reasonKey === 'ItemService.Sell').income, 203760 + 46800);
});
