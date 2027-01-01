const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const test = require('node:test');
const { loadProto, types } = require('../dist/utils/proto');

function harness() {
    const filename = path.resolve(__dirname, '../dist/utils/network.js');
    const realRequire = createRequire(filename);
    const sockets = [];
    const tasks = new Map();
    let mono = 0;
    let wall = 100000;
    class Socket extends EventEmitter {
        static OPEN = 1;
        readyState = 1;
        sent = [];
        constructor(url, options) { super(); this.url = url; this.options = options; sockets.push(this); }
        send(buf) { this.sent.push(Buffer.from(buf)); }
        terminate() { this.terminated = true; this.emit('close', 1006); }
        close() { this.emit('close', 1000); }
    }
    const overrides = {
        ws: Socket,
        'node:perf_hooks': { performance: { now: () => mono } },
        '../services/scheduler': { createScheduler: () => ({
            setIntervalTask: (key, _ms, fn) => tasks.set(key, fn),
            setTimeoutTask: (key, _ms, fn) => tasks.set(key, fn),
            clear: key => tasks.delete(key), clearAll: () => tasks.clear(),
        }) },
        '../services/ace': { startAceRuntime() {}, stopAceRuntime() {}, getAceDiagnostics: () => ({}) },
        '../services/status': { updateStatusFromLogin() {} },
        './crypto-wasm': {
            bindUser() {}, getEncryptedInitInfo: () => '', getDiagnostics: () => ({}), destroyWasm() {},
            // 慢加密请求模拟较长的异步加密耗时；空包请求则几乎立即返回。
            async encryptBuffer(buf) {
                const delay = String(buf).includes('slow') ? 30 : 1;
                await new Promise(resolve => setTimeout(resolve, delay));
                return Buffer.from(buf);
            },
        },
        './utils': { toLong: Number, toNum: Number, log() {}, logWarn() {}, syncServerTime() {}, sleep: async () => {},
            getServerTimeSec: () => Math.floor(wall / 1000), formatDateKeyInTimeZone: realRequire('./utils').formatDateKeyInTimeZone },
    };
    const sandbox = {
        require: name => overrides[name] || realRequire(name), module: { exports: {} }, exports: {},
        Buffer, console: { warn() {} }, process, URL, URLSearchParams,
        Date: class extends Date { static now() { return wall; } }, setTimeout, clearTimeout,
    };
    vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}
        module.exports.__test = {
            connect: code => connect(code),
            send: (method, body, hooks) => sendMsg(currentConnection, 'testpb.TestService', method, body, undefined, hooks),
        };
    `, sandbox, { filename });
    return {
        api: sandbox.module.exports,
        sockets,
        advance: ms => { mono += ms; wall += ms; },
    };
}

test('并发请求按 client_seq 严格顺序发送，被拦截/取消的请求不会留下跳号', async () => {
    await loadProto();
    const h = harness();
    h.api.__test.connect('synthetic-code');
    const socket = h.sockets[0];
    const sentOrder = [];
    const onSent = method => () => sentOrder.push(method);

    const slow = h.api.__test.send('Slow', Buffer.from('slow-body'), { onSent: onSent('Slow') });
    // 空包请求原本会在慢加密请求完成前抢先发送。
    const empty = h.api.__test.send('Empty', Buffer.alloc(0), { onSent: onSent('Empty') });
    const blocked = h.api.__test.send('Blocked', Buffer.from('blocked-body'), {
        beforeSend: () => new Error('synthetic guard blocked'),
    });
    const next = h.api.__test.send('Next', Buffer.from('next-body'), { onSent: onSent('Next') });
    // 发送前已取消的请求不能占用序号。
    const cancelled = h.api.__test.send('Cancelled', Buffer.from('cancelled-body'), { settled: true });
    const tail = h.api.__test.send('Tail', Buffer.from('tail-body'), { onSent: onSent('Tail') });

    const results = await Promise.allSettled([slow, empty, blocked, next, cancelled, tail]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[0].value, true);
    assert.equal(results[1].value, true);
    assert.equal(results[2].status, 'rejected');
    assert.match(results[2].reason.message, /synthetic guard blocked/);
    assert.equal(results[3].value, true);
    assert.equal(results[4].value, false);
    assert.equal(results[5].value, true);
    assert.deepEqual(sentOrder, ['Slow', 'Empty', 'Next', 'Tail']);

    const seqs = socket.sent.map(raw => Number(types.GateMessage.decode(raw).meta.client_seq));
    assert.deepEqual(seqs, [1, 2, 3, 4]);
});
