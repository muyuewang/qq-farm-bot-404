const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
    SESSION_REGISTRY_URL,
    registerQrSession,
    assertRegistration,
} = require('../dist/services/wx-login/appstore2/qr-registration');

const GUID = '0123456789abcdef0123456789abcdef';

class FakeSocket extends EventEmitter {
    constructor() {
        super();
        this.readyState = 0;
        this.pings = [];
        this.terminateCalls = 0;
        this.unrefCalls = 0;
        this.throwOnPing = false;
        this._socket = {
            unref: () => { this.unrefCalls += 1; },
        };
    }

    open() {
        this.readyState = 1;
        this.emit('open');
    }

    pong() {
        this.emit('pong', Buffer.alloc(0));
    }

    closeFromServer() {
        this.readyState = 3;
        this.emit('close');
    }

    fail(error) {
        this.emit('error', error);
    }

    ping(payload) {
        if (this.throwOnPing) throw new Error('ping failed');
        this.pings.push(payload);
        return true;
    }

    terminate() {
        this.terminateCalls += 1;
        this.readyState = 3;
    }
}

function startRegistration(socket, overrides = {}) {
    return registerQrSession({
        connect: url => {
            assert.equal(url, SESSION_REGISTRY_URL);
            assert.equal(url, 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe');
            return socket;
        },
        timeoutMs: 120,
        createGuid: () => GUID,
        ...overrides,
    });
}

test('应用宝2注册：PONG 后连接保持存活，显式 release 才断开', async () => {
    const socket = new FakeSocket();
    const pending = startRegistration(socket);
    let settled = false;
    pending.then(() => { settled = true; }, () => { settled = true; });
    socket.open();
    assert.deepEqual(JSON.parse(socket.pings[0]), { guid: GUID, type: 2 });
    assert.equal(socket.unrefCalls, 1, '底层连接应 unref，不能独立拖住进程退出');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(settled, false, '收到 PONG 前不能拿到注册会话');

    socket.pong();
    const registration = await pending;
    assert.equal(registration.guid, GUID);
    assert.equal(registration.active(), true);
    assert.equal(socket.terminateCalls, 0, '收到 PONG 后不能立刻断开注册连接');
    assert.doesNotThrow(() => assertRegistration({ registration }));

    registration.release();
    registration.release();
    assert.equal(socket.terminateCalls, 1, 'release 幂等且只终止一次');
    assert.equal(registration.active(), false);
    assert.throws(
        () => assertRegistration({ registration }),
        error => {
            assert.match(error.message, /微信扫码连接已断开/);
            assert.equal(error.wxStage, 'qr_registration');
            return true;
        },
    );
});

test('应用宝2注册：PONG 后服务端关闭会使 active 变为 false，并提示重新扫码', async () => {
    const socket = new FakeSocket();
    const pending = startRegistration(socket);
    socket.open();
    socket.pong();
    const registration = await pending;
    assert.equal(registration.active(), true);
    socket.closeFromServer();
    assert.equal(registration.active(), false);
    assert.throws(() => assertRegistration({ registration }), /微信扫码连接已断开/);
    registration.release();
    assert.equal(socket.terminateCalls, 0, '服务端已关闭时不再重复 terminate');
});

test('应用宝2注册：连接、关闭、错误或超时在 ready 前发生均 reject', async () => {
    {
        const socket = new FakeSocket();
        const pending = startRegistration(socket);
        socket.open();
        socket.closeFromServer();
        await assert.rejects(pending, error => error.wxStage === 'qr_registration' && /注册失败/.test(error.message));
    }
    {
        const socket = new FakeSocket();
        const pending = startRegistration(socket);
        socket.open();
        socket.fail(new Error('network down'));
        await assert.rejects(pending, /微信扫码会话注册失败/);
        assert.equal(socket.terminateCalls, 1);
    }
    {
        const socket = new FakeSocket();
        const pending = startRegistration(socket, { timeoutMs: 20 });
        socket.open();
        // 注册超时定时器被 unref 时依赖其他句柄保活，测试里用普通定时器撑住等待窗口。
        const keepAlive = setTimeout(() => {}, 200);
        try {
            await assert.rejects(pending, /微信扫码会话注册失败/);
        }
        finally {
            clearTimeout(keepAlive);
        }
        assert.equal(socket.terminateCalls, 1);
        assert.doesNotThrow(() => socket.pong(), '超时后的迟到 PONG 不得造成异常');
    }
    {
        const pending = registerQrSession({
            connect: () => { throw new Error('connect failed'); },
            timeoutMs: 30,
        });
        await assert.rejects(pending, /微信扫码会话注册失败/);
    }
});

test('应用宝2注册：PING 发送失败或未 open 前收到 PONG 都按失败释放', async () => {
    {
        const socket = new FakeSocket();
        socket.throwOnPing = true;
        const pending = startRegistration(socket);
        socket.open();
        await assert.rejects(pending, /微信扫码会话注册失败/);
        assert.equal(socket.terminateCalls, 1);
    }
    {
        const socket = new FakeSocket();
        const pending = startRegistration(socket);
        socket.pong();
        await assert.rejects(pending, /微信扫码会话注册失败/);
        assert.equal(socket.terminateCalls, 1);
    }
});

test('应用宝2注册：无注册对象的旧会话通过 assertRegistration，且每次生成独立 guid', async () => {
    assert.doesNotThrow(() => assertRegistration({}));
    const guids = ['a'.repeat(32), 'b'.repeat(32)];
    const seen = [];
    for (const guid of guids) {
        const socket = new FakeSocket();
        const pending = registerQrSession({
            connect: () => socket,
            timeoutMs: 80,
            createGuid: () => guid,
        });
        socket.open();
        socket.pong();
        const registration = await pending;
        seen.push(registration.guid);
        registration.release();
    }
    assert.deepEqual(seen, guids);
    assert.match(guids[0], /^[0-9a-f]{32}$/);
});
