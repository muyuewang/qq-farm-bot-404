// 本测试文件覆盖以下源文件（供契约测试追踪）：
// core/src/services/solar-calendar.ts
// core/src/services/ranch/transport.ts
// core/src/services/ranch/actions.ts
// core/src/services/skin-shop.ts
// core/src/services/mall.ts
// core/src/services/commerce.ts
// core/src/services/farm/scheduler.ts
// core/src/services/warehouse.ts
// core/src/controllers/admin/account-routes.ts

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CORE = [
    'core/src/services/currency-ledger.ts',
    'core/src/services/ledger-export.ts',
    'core/src/services/friend/api.ts',
    'core/src/services/farm/api.ts',
    'core/src/services/farm/planting.ts',
    'core/src/services/farm/scheduler.ts',
    'core/src/services/activity-center/winter-wish.ts',
    'core/src/services/solar-calendar.ts',
    'core/src/services/skin-shop.ts',
    'core/src/services/mall.ts',
    'core/src/services/commerce.ts',
    'core/src/services/ranch/transport.ts',
    'core/src/services/ranch/actions.ts',
    'core/src/services/operation-ledger.ts',
    'core/src/services/warehouse.ts',
    'core/src/controllers/admin/account-routes.ts',
];

test('流水归因相关的写请求都在发出时显式声明 ledgerAttribution（不靠 2 秒窗口猜）', () => {
    // 偷取/帮收：与自家收获共用 PlantService.Harvest，必须显式区分
    const friendApi = read('core/src/services/friend/api.ts');
    assert.match(friendApi, /ledgerAttribution: buildLedgerAttribution\(\{\s+domain: 'steal',[\s\S]{0,220}summaryAction: '偷取好友作物',\s+method: 'PlantService\.Harvest'/);
    assert.match(friendApi, /ledgerAttribution: buildLedgerAttribution\(\{\s+domain: 'help',[\s\S]{0,220}method: 'PlantService\.Harvest'/);
    // 自家收获/升级土地/解锁土地
    const farmApi = read('core/src/services/farm/api.ts');
    assert.match(farmApi, /domain: 'farm',\s+defaultSource: '自家农场',\s+action: 'harvest'/);
    assert.match(farmApi, /action: 'upgrade_land'/);
    assert.match(farmApi, /action: 'unlock_land'/);
    // 买种子三处调用都带商品名归因
    const planting = read('core/src/services/farm/planting.ts');
    assert.equal((planting.match(/action: 'buy_seed'/g) || []).length, 3, 'purchaseSeed / 任务买种子 / 自动种植三处都传归因');
    assert.equal((planting.match(/method: 'ShopService\.BuyGoods'/g) || []).length, 3);
    assert.match(farmApi, /async function buyGoods\(goodsId: number, num: number, price: number, ledgerAttribution\?: any\)/);
    // 商城 / 道具商店 / 装扮商店 / 雪乡围炉 / 节令 / 牧场培育
    assert.match(read('core/src/services/mall.ts'), /domain: 'mall'[\s\S]{0,120}action: 'auto_buy_fertilizer'/);
    assert.match(read('core/src/services/mall.ts'), /action: 'free_gift'/);
    assert.match(read('core/src/services/commerce.ts'), /domain: 'mall',[\s\S]{0,120}action: 'purchase'/);
    assert.match(read('core/src/services/commerce.ts'), /道具商店 已购买/);
    assert.match(read('core/src/services/skin-shop.ts'), /domain: 'skin_shop'/);
    assert.match(read('core/src/services/activity-center/winter-wish.ts'), /domain: 'winter_wish'[\s\S]{0,80}action: 'draw'/);
    assert.match(read('core/src/services/activity-center/winter-wish.ts'), /domain: 'winter_wish'[\s\S]{0,80}action: 'exchange'/);
    assert.match(read('core/src/services/solar-calendar.ts'), /domain: 'solar_terms'/);
    assert.match(read('core/src/services/ranch/actions.ts'), /domain: 'ranch_lab'[\s\S]{0,80}action: 'research'/);
    assert.match(read('core/src/services/ranch/transport.ts'), /if \(attribution\) \{[\s\S]{0,160}options\.ledgerAttribution = \{ \.\.\.attribution, method:/);
});

test('显式归因声明余额变化方向：纯入账/纯扣款动作不让刚完成的归因抢走其它请求的余额变化', () => {
    const friendApi = read('core/src/services/friend/api.ts');
    // 偷取只会扣款（护主犬看护），帮收什么都不产生
    assert.match(friendApi, /domain: 'steal'[\s\S]{0,420}direction: 'out'/);
    assert.match(friendApi, /domain: 'help'[\s\S]{0,420}direction: 'none'/);
    const farmApi = read('core/src/services/farm/api.ts');
    // 自家收获不动四币（收获后紧接出售，收入不能被归到收获上）
    assert.match(farmApi, /action: 'harvest'[\s\S]{0,320}direction: 'none'/);
    assert.match(farmApi, /action: 'upgrade_land'[\s\S]{0,320}direction: 'out'/);
    assert.match(farmApi, /action: 'unlock_land'[\s\S]{0,320}direction: 'out'/);
    const planting = read('core/src/services/farm/planting.ts');
    assert.equal((planting.match(/direction: 'out'/g) || []).length, 3, '三处买种子都声明只扣款');
    assert.match(read('core/src/services/mall.ts'), /action: 'auto_buy_fertilizer'[\s\S]{0,340}direction: 'out'/);
    assert.match(read('core/src/services/mall.ts'), /action: 'free_gift'[\s\S]{0,360}direction: 'none'/);
    assert.match(read('core/src/services/commerce.ts'), /method: 'MallService\.Purchase',\s+direction: 'out'/);
    assert.match(read('core/src/services/commerce.ts'), /method: 'ShopService\.BuyGoods',\s+direction: 'out'/);
    assert.match(read('core/src/services/commerce.ts'), /method: 'ShopService\.RefreshShopBuy',\s+direction: 'out'/);
    assert.match(read('core/src/services/commerce.ts'), /method: 'MysteryShopService\.Buy',\s+direction: 'out'/);
    assert.match(read('core/src/services/skin-shop.ts'), /direction: 'out'/);
    assert.match(read('core/src/services/solar-calendar.ts'), /direction: 'in'/);
    assert.match(read('core/src/services/ranch/actions.ts'), /direction: 'out'/);
    // 网络层把推送自带的方向（delta 正负 / count 相对旧值）传给 pickAttribution
    const network = read('core/src/utils/network.ts');
    assert.match(network, /function currentLedgerAttribution\(direction\?: 'in' \| 'out'\)/);
    assert.match(network, /currencyLedger\.pickAttribution\(pending, recentCompletedRequests, performance\.now\(\), direction\)/);
    assert.match(network, /let direction: 'in' \| 'out' \| undefined = delta > 0 \? 'in' : delta < 0 \? 'out' : undefined/);
    assert.match(network, /recordLedgerItemChange\('gold', count, delta, previousGold\)/);
    assert.match(network, /recordLedgerBalance\('gold', nextGold, nextGold > previousGold \? 'in' : nextGold < previousGold \? 'out' : undefined\)/);
    // 服务端：direction 不相容的显式归因不参与；none 不算候选也不算写请求
    const ledger = read('core/src/services/currency-ledger.ts');
    assert.match(ledger, /function directionCompatible/);
    assert.match(ledger, /function isNonCausalTrace/);
    assert.match(ledger, /if \(hint\.direction === 'none'\) return null/);
    assert.match(ledger, /function pickAttribution\(pending: RequestTrace\[\], recent: RequestTrace\[\], now: number, direction\?: 'in' \| 'out'\)/);
    assert.match(ledger, /function buildSaleProceedsMatcher/);
    assert.match(ledger, /const HARVEST_EXPLICIT_KEY = \/\^\(farm\|steal\)\\\.\(auto\|manual\)\\\.harvest\$\/;/);
});

test('候选去噪与历史重解析在 currency-ledger.ts 中生效', () => {
    const src = read('core/src/services/currency-ledger.ts');
    assert.match(src, /const SCENE_ONLY_METHODS = new Set\(\[/);
    assert.match(src, /function isNonAttributableMethod/);
    // withCandidates / rank 用同一个过滤
    assert.equal((src.match(/isNonAttributableMethod\(/g) || []).length >= 4, true);
    assert.match(src, /reasonKey === 'PlantService\.Harvest' && entry\.currency === 'gold' && Number\(entry\.delta\) < 0/);
    assert.match(src, /reasonKey === 'PlantService\.Plant' && entry\.currency === 'gold' && Number\(entry\.delta\) < 0 && context\?\.legacySeedPurchase/);
    assert.match(src, /buildLegacySeedPurchaseMatcher/);
    assert.match(src, /'RanchLabService\.ResearchAnimal': '培育闪耀动物'/);
    assert.match(src, /'SolarTermsV2Service\.AnswerSolarTerms': '节气答题'/);
    assert.match(src, /RanchLabService: '牧场培育'/);
    assert.match(src, /SolarTermsV2Service: '节令'/);
    // 汇总拆分
    assert.match(src, /operating: MetricBucket/);
    assert.match(src, /unattributed: MetricBucket/);
    assert.match(src, /function isUnattributedReason/);
});

test('导出路由挂在 /api 下（受统一鉴权），只读账本、CSV 带文件名', () => {
    const routes = read('core/src/controllers/admin/account-routes.ts');
    assert.match(routes, /app\.get\('\/api\/currency-ledger\/export'/);
    assert.match(routes, /app\.get\('\/api\/operation-ledger\/export'/);
    assert.match(routes, /reason: req\.query\.reason \? String\(req\.query\.reason\) : ''/);
    assert.match(routes, /keyword: req\.query\.keyword \? String\(req\.query\.keyword\) : ''/);
    assert.match(routes, /'Content-Type', 'text\/csv; charset=utf-8'/);
    assert.match(routes, /attachment; filename="/);
    // 两个导出都只调用 readLedger / readFarmLedger / readRanchLedger，不触发任何写操作
    const exportBlocks = routes.split("/export', (req: Request, res: Response) => {").slice(1).map(block => block.slice(0, block.indexOf('\n    });')));
    assert.equal(exportBlocks.length, 2);
    assert.ok(exportBlocks.every(block => block.includes('readLedger') || block.includes('readFarmLedger')));
    for (const block of exportBlocks) {
        assert.equal(/sendMsgAsync|purchase|upgrade|unlock/i.test(block), false);
    }
});

test('农场/牧场流水补充字段：收获入包果实来自回包 items，出售单价来自结算配置，只在记录层旁路写入', () => {
    const scheduler = read('core/src/services/farm/scheduler.ts');
    assert.match(scheduler, /function harvestFruitGains\(reply: any\)/);
    assert.equal((scheduler.match(/fruitGains: harvestFruitGains\(harvestReply\)/g) || []).length >= 1, true);
    const warehouse = read('core/src/services/warehouse.ts');
    assert.match(warehouse, /unitPrice: row\.unitPrice/);
    assert.match(warehouse, /getEffectiveSellInfo\(info, \{ \.\.\.settleContext/);
    // 记账旁路失败不能影响出售主流程：单价读取包在 try/catch 里
    assert.match(warehouse, /catch \{ \/\* 单价只作参考，取不到就不写 \*\/ \}/);
    const ledgerTs = read('core/src/services/operation-ledger.ts');
    assert.match(ledgerTs, /export interface FarmEntryExtras/);
    assert.match(ledgerTs, /avgUnitPrice/);
    assert.match(ledgerTs, /harvestFruitCount/);
    assert.match(ledgerTs, /timeZone: String\(CONFIG\.timeZone \|\| ''\)/);
});

test('solar-calendar 归因在服务端判定分支之后才计算 eventName，且不改变原有写锁（tail 串行）', () => {
    const src = read('core/src/services/solar-calendar.ts');
    // eventName 在 else 分支内存入，避免在 action === 'season' 分支引用未定义的 event
    assert.match(src, /let eventName = '';\s+if \(action === 'season'\) \{[\s\S]{0,220}eventName = state\.seasons\.find/);
    assert.match(src, /eventName = event\?\.name \|\| `节令 \$\{id\}`/);
    assert.match(src, /const reply = await rpc\(method, params, attribution\)/);
    assert.match(src, /function operateSolarCalendar\(action: string, input: any = \{\}\) \{\s+const operation = tail\.then/);
});

test('所有修改文件路径存在（防重命名后测试引用失效）', () => {
    for (const rel of CORE) assert.ok(fs.existsSync(path.join(ROOT, rel)), `missing ${rel}`);
});
