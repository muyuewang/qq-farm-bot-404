// 对应源码：core/src/utils/gateway-pacing.ts
const assert = require('node:assert/strict');
const test = require('node:test');

const {
    NORMAL_SEND_INTERVAL_MS,
    PRESSURE_SEND_INTERVAL_MS,
    GatewayPacer,
    isGatewayPacingPressure,
    selectGatewaySendIntervalMs,
} = require('../dist/utils/gateway-pacing');

function createFakeClock() {
    let now = 1000;
    const waits = [];
    return {
        clock: {
            now: () => now,
            sleep: async (ms) => { waits.push(ms); now += ms; },
        },
        waits,
        advance(ms) { now += ms; },
        get now() { return now; },
    };
}

test('网关节流阈值：常态 800ms，压力期 1400ms', () => {
    assert.equal(NORMAL_SEND_INTERVAL_MS, 800);
    assert.equal(PRESSURE_SEND_INTERVAL_MS, 1400);
    assert.equal(selectGatewaySendIntervalMs({}), NORMAL_SEND_INTERVAL_MS);
    assert.equal(isGatewayPacingPressure({ businessPending: 1, queued: 0 }), false);
    assert.equal(isGatewayPacingPressure({ businessPending: 3 }), true);
    assert.equal(isGatewayPacingPressure({ queued: 1 }), true);
    assert.equal(isGatewayPacingPressure({ blockingQueued: 1 }), true);
    assert.equal(isGatewayPacingPressure({ heartbeatMisses: 1 }), true);
    assert.equal(isGatewayPacingPressure({ oldestPendingAgeMs: 4000 }), true);
    assert.equal(selectGatewaySendIntervalMs({ heartbeatMisses: 1 }), PRESSURE_SEND_INTERVAL_MS);
});

test('连续发送按节流间隔占位，首条立即发送', async () => {
    const fake = createFakeClock();
    const pacer = new GatewayPacer({ clock: fake.clock });
    const first = await pacer.waitTurn({});
    assert.equal(first.waitedMs, 0);
    assert.equal(first.intervalMs, NORMAL_SEND_INTERVAL_MS);
    const second = await pacer.waitTurn({});
    assert.equal(second.waitedMs, NORMAL_SEND_INTERVAL_MS);
    const third = await pacer.waitTurn({});
    assert.equal(third.waitedMs, NORMAL_SEND_INTERVAL_MS);
    assert.deepEqual(fake.waits, [800, 800]);
});

test('压力期放宽到 1400ms，恢复后回到 800ms', async () => {
    const fake = createFakeClock();
    const pacer = new GatewayPacer({ clock: fake.clock });
    await pacer.waitTurn({});
    const pressure = await pacer.waitTurn({ heartbeatMisses: 1 });
    assert.equal(pressure.pressure, true);
    assert.equal(pressure.waitedMs, 800);
    assert.equal(pressure.intervalMs, PRESSURE_SEND_INTERVAL_MS);
    const resumed = await pacer.waitTurn({});
    assert.equal(resumed.pressure, false);
    assert.equal(resumed.waitedMs, PRESSURE_SEND_INTERVAL_MS);
    // 下一槽位从压力期 1400ms 的间隔继续推进
    const after = await pacer.waitTurn({});
    assert.equal(after.waitedMs, NORMAL_SEND_INTERVAL_MS);
});

test('critical 心跳/ACE 不进入节流等待', async () => {
    const fake = createFakeClock();
    const pacer = new GatewayPacer({ clock: fake.clock });
    await pacer.waitTurn({});
    const skipped = await pacer.waitTurn({}, { critical: true });
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.waitedMs, 0);
    assert.deepEqual(fake.waits, []);
});

test('空闲超过一个间隔后下一条立即发送，重连 reset 可重新计时', async () => {
    const fake = createFakeClock();
    const pacer = new GatewayPacer({ clock: fake.clock });
    await pacer.waitTurn({});
    fake.advance(5000);
    const immediate = await pacer.waitTurn({});
    assert.equal(immediate.waitedMs, 0);
    pacer.reset();
    assert.equal(pacer.getNextSendAt(), 0);
});

// 对应源码：core/src/utils/gateway-pacing.ts、core/src/utils/network.ts
test('network 按非 critical 班次接入 GatewayPacer，critical 跳过', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.resolve(__dirname, '../src/utils/network.ts'), 'utf8');
    assert.match(source, /require\('\.\/gateway-pacing'\)/);
    assert.match(source, /pacer:\s*new GatewayPacer\(\)/);
    assert.match(source, /pacingClass !== 'critical'/);
    assert.match(source, /context\.pacer\.waitTurn\(getGatewayLoad\(\)\)/);
});