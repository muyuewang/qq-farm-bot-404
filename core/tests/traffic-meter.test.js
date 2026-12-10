const assert = require('node:assert/strict');
const test = require('node:test');

const {
    TRAFFIC_RETENTION_MS,
    createTrafficMeter,
} = require('../dist/utils/traffic-meter');

test('速率按秒分桶：峰值和均值分开，能看出突发', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    // 同一个 1s 桶里发 24 个请求，然后停手
    for (let i = 0; i < 24; i++) m.recordOutbound('farm', 'Enter', t0);
    for (let i = 0; i < 6; i++) m.recordOutbound('friend', 'Leave', t0 + 3000);

    const s = m.snapshot(5000, t0 + 3000);
    assert.equal(s.outbound, 30);
    assert.equal(s.avgRps, 6);
    assert.equal(s.peakRps, 24, '单秒突发必须单独可见，不能被均值抹平');
    assert.equal(s.peakSec, Math.floor(t0 / 1000));
    assert.deepEqual(Object.fromEntries(s.byClass), { farm: 24, friend: 6 });
    assert.equal(s.topMethods[0][0], 'Enter');
});

test('入站区分回包和主动推送：链路是慢还是死要能看出来', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    m.recordOutbound('critical', 'Heartbeat', t0);
    m.recordInbound('response', t0 + 50);
    m.recordInbound('push', t0 + 100);
    m.recordInbound('push', t0 + 200);

    const s = m.snapshot(1000, t0 + 200);
    assert.equal(s.outbound, 1);
    assert.equal(s.responseIn, 1);
    assert.equal(s.pushIn, 2, '只剩推送、回包为 0，就是服务端冻结 session 的形状');
});

test('窗口只统计请求的秒数，不吞掉环形缓冲区之外的历史', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    m.recordOutbound('farm', 'AllLands', t0);
    m.recordOutbound('farm', 'AllLands', t0 + 60_000);

    assert.equal(m.snapshot(10_000, t0 + 60_000).outbound, 1, '60 秒前的请求不该算进 10 秒窗口');
    assert.equal(m.snapshot(120_000, t0 + 60_000).outbound, 2);

    // 超过保留时长后旧桶被覆盖：t0 那一秒的请求已经查不到了，只剩 t0+60s 和新的一条
    m.recordOutbound('farm', 'Bag', t0 + TRAFFIC_RETENTION_MS + 5000);
    assert.equal(m.snapshot(TRAFFIC_RETENTION_MS, t0 + TRAFFIC_RETENTION_MS + 5000).outbound, 2);
});

test('reset 清空记账，新连接不从上一条连接继承速率', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 5; i++) m.recordOutbound('farm', 'Enter', t0);
    m.reset(t0 + 1000);
    assert.equal(m.snapshot(60_000, t0 + 1000).outbound, 0);
    assert.equal(m.formatWindow(60_000, t0 + 1000).startsWith('速率 0/s · 峰值 0/s · 发 0 收 0'), true);
});

test('formatWindow 一行带齐取证字段', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 12; i++) m.recordOutbound('farm', 'SellGoods', t0);
    m.recordInbound('push', t0 + 10);

    const line = m.formatWindow(10_000, t0 + 10);
    // 主指标在前，归因在后；收发合起来看失衡，回包/推送分开看服务端是完全不回还是只回推送。
    assert.match(line, /速率 1\.2\/s · 峰值 12\/s\(0s前\) · 发 12 收 1（回包 0 推送 1）/);
    assert.match(line, /班次 农场12/);
    assert.match(line, /方法 SellGoods×12/);
});

test('formatWindow 带出峰值那一秒距现在几秒：突发和静默是否同秒要能直接读出来', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) m.recordOutbound('farm', 'Bag', t0);
    m.recordOutbound('critical', 'Heartbeat', t0 + 5000);

    assert.match(m.formatWindow(10_000, t0 + 5000), /峰值 10\/s\(5s前\)/);
    assert.equal(createTrafficMeter().formatWindow(10_000, t0).includes('前)'), false, '没有出站就不该有峰值时刻');
});

test('formatSummary 只给主指标，不带班次与方法：常规每分钟一条不能写成两百字', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 12; i++) m.recordOutbound('farm', 'SellGoods', t0);
    m.recordInbound('response', t0 + 10);

    const line = m.formatSummary(10_000, t0 + 10);
    assert.match(line, /^速率 1\.2\/s · 峰值 12\/s\(0s前\) · 发 12 收 1（回包 1 推送 0）$/);
    assert.doesNotMatch(line, /班次|方法/, '摘要不该带归因，异常时才用 formatWindow');
});

test('班次代号在日志里换成中文，单次调用不写 ×1', () => {
    const m = createTrafficMeter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 3; i++) m.recordOutbound('friend', 'Visit', t0);
    m.recordOutbound('farm', 'Bag', t0);
    m.recordOutbound('critical', 'Heartbeat', t0);

    const line = m.formatWindow(10_000, t0 + 10);
    assert.match(line, /班次 好友3 农场1 关键1/);
    assert.match(line, /方法 Visit×3 Bag Heartbeat/, '只调用一次的方法不该出现 ×1');
    assert.doesNotMatch(line, /farm:|friend:/, '不得再输出英文班次代号');
});
