// 显式归因 helper 与网络层透传契约：请求入队时快照，推送到达时不再依赖环境上下文。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { buildLedgerAttribution } = require('../dist/utils/ledger-attribution');
const { runWithLedgerSource } = require('../dist/utils/request-context');

const ROOT = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('显式归因 helper：手工默认来源与自动来源前缀、动作+商品分组键', () => {
    const manual = buildLedgerAttribution({
        domain: 'travel',
        defaultSource: '宠物旅行',
        action: 'buy_food',
        detail: '已购买「宠物香肠」×1（金币 10000）',
        summaryAction: '购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
        goodsId: 8010011,
    });
    assert.deepEqual(manual, {
        key: 'travel.manual.buy_food:8010011',
        label: '宠物旅行 已购买「宠物香肠」×1（金币 10000）',
        summary: '宠物旅行 购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
    });

    const auto = runWithLedgerSource('宠物旅行自动', () => buildLedgerAttribution({
        domain: 'travel',
        defaultSource: '宠物旅行',
        action: 'buy_food',
        detail: '已购买「宠物香肠」×1（金币 10000）',
        summaryAction: '购买「宠物香肠」',
        method: 'TravelService.BuyGoods',
        goodsId: 8010011,
    }));
    assert.equal(auto.key, 'travel.auto.buy_food:8010011');
    assert.equal(auto.label, '宠物旅行自动 已购买「宠物香肠」×1（金币 10000）');
    assert.equal(auto.summary, '宠物旅行自动 购买「宠物香肠」');
    assert.equal(auto.label.startsWith('宠物旅行自动 '), true, '自动前缀与商品名之间只留一个空格');
});

test('归因来源随异步调用链传播，离开作用域后恢复手工默认', async () => {
    const inside = await runWithLedgerSource('稀有商店自动', async () => {
        await Promise.resolve();
        return buildLedgerAttribution({
            domain: 'rare_shop',
            defaultSource: '稀有商店',
            action: 'buy',
            detail: '已购买「紫薇种子」×1（金币 40000）',
            summaryAction: '购买「紫薇种子」',
            goodsId: 21353,
        });
    });
    assert.equal(inside.key, 'rare_shop.auto.buy:21353');
    assert.equal(inside.label, '稀有商店自动 已购买「紫薇种子」×1（金币 40000）');

    const outside = buildLedgerAttribution({
        domain: 'rare_shop',
        defaultSource: '稀有商店',
        action: 'buy',
        detail: '已购买「紫薇种子」×1（金币 40000）',
        summaryAction: '购买「紫薇种子」',
        goodsId: 21353,
    });
    assert.equal(outside.key, 'rare_shop.manual.buy:21353');
    assert.equal(outside.label, '稀有商店 已购买「紫薇种子」×1（金币 40000）');
});

test('网络层把显式归因快照进在途/最近完成/无回包请求，推送读取时不丢字段', () => {
    const source = read('core/src/utils/network.ts');
    assert.match(source, /ledgerAttribution\?: LedgerAttributionHint/);
    assert.match(source, /ledgerAttribution: request\.ledgerAttribution,/, '入队请求保存显式归因');
    assert.match(source, /ledgerAttribution: pending\.ledgerAttribution,/, '在途请求与最近完成请求保留显式归因');
    assert.match(source, /rememberNoReplyRequest\(request\);/, '无回包请求发送成功也要记入最近请求');
    assert.match(source, /ledgerAttribution: item\.ledgerAttribution,/, '推送归因快照带上在途显式归因');
    assert.match(source, /ledgerAttribution: options\.ledgerAttribution,/, 'sendMsgNoReply 透传显式归因');
});

test('所有 ActivityService.Operate 写入口都接入了显式归因 helper', () => {
    for (const file of [
        'core/src/services/activity-center/charity.ts',
        'core/src/services/activity-center/pet-diary.ts',
        'core/src/services/activity-center/qingmei.ts',
        'core/src/services/activity-center/qixi.ts',
        'core/src/services/activity-center/stellar.ts',
        'core/src/services/activity-center/travel.ts',
        'core/src/services/activity-center/yishuhuanfu.ts',
        'core/src/services/autumn-activities.ts',
        'core/src/services/milk-tea.ts',
        'core/src/services/muge-activity.ts',
        'core/src/services/share-reward-activity.ts',
        'core/src/services/weather-activity.ts',
    ]) {
        const source = read(file);
        assert.match(source, /ledgerAttribution/, `${file} 需要显式归因`);
    }
});

test('归因来源上下文与神秘商人无回包购买均已接线', () => {
    const contextSource = read('core/src/utils/request-context.ts');
    assert.match(contextSource, /function runWithLedgerSource/);
    assert.match(contextSource, /function getLedgerSource/);
    assert.match(contextSource, /ledgerSourceStorage\.run/);

    const helperSource = read('core/src/utils/ledger-attribution.ts');
    assert.match(helperSource, /function buildLedgerAttribution/);
    assert.match(helperSource, /domain: string/);
    assert.match(helperSource, /summaryAction: string/);

    const mysterySource = read('core/src/services/mystery-shop.ts');
    assert.match(mysterySource, /async function buy\(npcId: number, ledgerAttribution\?: any\)/);
    assert.match(mysterySource, /sendMsgNoReply\(MYSTERY_SHOP_SERVICE, 'Buy', body,[\s\S]*?ledgerAttribution/);
});
