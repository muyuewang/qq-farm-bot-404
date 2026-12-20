const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
    parseLoginCodeResponse,
    __test: t,
} = require('../dist/services/wx-login/appstore2/native-protocol');

function unsigned(value) {
    return BigInt.asUintN(64, BigInt(value));
}

function loginResponse({ business, result, code } = {}) {
    const inner = [];
    if (business !== undefined) {
        inner.push(t.encodeFieldBytes(1, t.encodeFieldVarint(1, unsigned(business))));
    }
    if (result !== undefined) {
        inner.push(t.encodeFieldBytes(2, t.encodeFieldVarint(1, unsigned(result))));
    }
    if (code !== undefined) inner.push(t.encodeFieldBytes(3, Buffer.from(code)));
    return t.encodeFieldBytes(2, Buffer.concat(inner));
}

function makeLoginBuffer(ticket, device, host) {
    const fields = [t.encodeFieldBytes(1, ticket), t.encodeFieldBytes(2, device)];
    if (host !== undefined) fields.push(t.encodeFieldBytes(3, host));
    return Buffer.concat(fields).toString('base64');
}

function buildEncryptedManualAuthResponse(temp, peer, manualPlain, credentialVersion = 1) {
    const secret = crypto.createHash('sha256').update(temp.e.computeSecret(peer)).digest();
    const aad = crypto.createHash('sha256').update(Buffer.concat([
        temp.okm.subarray(24),
        temp.comp,
        Buffer.from('415'),
        peer,
        Buffer.from(String(credentialVersion)),
    ])).digest();
    const ciphertext = t.sealBytes(
        secret.subarray(0, 24),
        t.lz4Literal(manualPlain),
        aad,
    );
    const hybridResponse = Buffer.concat([
        t.encodeFieldBytes(1, t.encodeFieldBytes(2, peer)),
        t.encodeFieldVarint(2, credentialVersion),
        t.encodeFieldBytes(3, ciphertext),
    ]);
    // 带协议包裹前缀的形态：readWpkg 返回偏移后紧跟 HybridEcdhResponse（0x0A 开头）。
    return Buffer.concat([t.encodeWpkg({}, {}), hybridResponse]);
}

function manualSuccessPlain() {
    const sessionFields = Buffer.concat([
        t.encodeFieldBytes(1, Buffer.from('send-key-bytes')),
        t.encodeFieldBytes(2, Buffer.from('recv-key-bytes')),
        t.encodeFieldBytes(9, Buffer.from('f-nine')),
    ]);
    const identityFields = t.encodeFieldVarint(1, 123_456_789n);
    return t.encodeFieldBytes(3, Buffer.concat([
        t.encodeFieldBytes(2, sessionFields),
        t.encodeFieldBytes(3, identityFields),
    ]));
}

test('应用宝2 wx.login 响应：ret 都为 0 时提取 code，缺失或空 code 返回 null', () => {
    assert.equal(
        parseLoginCodeResponse(loginResponse({ business: 0, result: 0, code: 'farm-code-123' })),
        'farm-code-123',
    );
    assert.equal(parseLoginCodeResponse(loginResponse({ business: 0, result: 0 })), null);
    assert.equal(parseLoginCodeResponse(loginResponse({ business: 0, result: 0, code: '' })), null);
});

test('应用宝2 wx.login 响应：允许省略 ret 分支，只要最终有 code', () => {
    assert.equal(
        parseLoginCodeResponse(loginResponse({ code: 'only-code-field' })),
        'only-code-field',
    );
    assert.equal(
        parseLoginCodeResponse(loginResponse({ business: 0, code: 'after-business' })),
        'after-business',
    );
    assert.equal(parseLoginCodeResponse(loginResponse({ result: 0, code: 'after-result' })), 'after-result');
});

test('应用宝2 wx.login 响应：BaseResponse.ret 非 0 优先于同时存在的 code', () => {
    const response = loginResponse({ business: -14, result: 0, code: 'must-not-be-returned' });
    assert.throws(
        () => parseLoginCodeResponse(response),
        error => {
            assert.equal(error.message, 'wx.login jslogin_business rejected: code=-14');
            assert.equal(t.isBusinessRejection(error), true);
            return true;
        },
    );
});

test('应用宝2 wx.login 响应：JSAPI Result.ret 非 0 同样优先于 code', () => {
    const response = loginResponse({ business: 0, result: -14, code: 'must-not-be-returned' });
    assert.throws(
        () => parseLoginCodeResponse(response),
        error => {
            assert.equal(error.message, 'wx.login jslogin_result rejected: code=-14');
            assert.equal(t.isBusinessRejection(error), true);
            return true;
        },
    );
    assert.throws(
        () => parseLoginCodeResponse(loginResponse({ business: 0, result: 42001, code: 'x' })),
        /wx\.login jslogin_result rejected: code=42001/,
        '较大的数字 code 按 int32 还原后保留',
    );
});

test('应用宝2 wx.login 响应：缺少内层响应或截断报文会被拒绝', () => {
    const missing = t.encodeFieldBytes(1, t.encodeFieldVarint(1, 0n));
    assert.throws(() => parseLoginCodeResponse(missing), /wx\.login response field 2 is missing/);
    const truncated = Buffer.concat([Buffer.from([0x12, 0x10]), Buffer.from('short')]);
    assert.throws(() => parseLoginCodeResponse(truncated), /truncated protobuf/);
    assert.throws(
        () => parseLoginCodeResponse(loginResponse({ code: 'truncated-payload' }).subarray(0, -1)),
        /truncated (?:protobuf|varint)/,
    );
});

test('应用宝2 基础编码：varint、字段、wpkg、short 与握手封装往返', () => {
    for (const value of [0n, 1n, 127n, 128n, 300n, 16_384n, 2n ** 64n - 1n]) {
        const encoded = t.encodeVarint(value);
        assert.deepEqual(t.decodeVarint(encoded, 0), [value, encoded.length]);
    }
    assert.throws(() => t.encodeVarint(-1), RangeError);
    assert.throws(() => t.decodeVarint(Buffer.from([0x80]), 0), /truncated varint/);
    assert.throws(() => t.decodeVarint(Buffer.alloc(12, 0x80), 0), /varint too long/);

    const fields = t.decodeProtoFields(Buffer.concat([
        t.encodeFieldVarint(1, 1901),
        t.encodeFieldBytes(2, Buffer.from('hello')),
        t.encodeFieldBytes(3, Buffer.alloc(0)),
        t.encodeFieldVarint(4, unsigned(-14)),
    ]));
    assert.equal(fields.get(1), 1901n);
    assert.deepEqual(fields.get(2), Buffer.from('hello'));
    assert.deepEqual(fields.get(3), Buffer.alloc(0));
    assert.equal(Number(BigInt.asIntN(32, fields.get(4))), -14);
    assert.throws(
        () => t.decodeProtoFields(Buffer.from([0x12, 0x05, 1, 2])),
        /truncated protobuf/,
    );

    const pkg = t.encodeWpkg(
        { 5: 524545, 1: 1, 2: 123456789n },
        { 24: Buffer.from('device-id'), 14: Buffer.alloc(0) },
    );
    assert.equal(t.readWpkg(pkg), pkg.length);

    const shortBody = Buffer.from('short-body');
    const short = t.encodeShort(0x0B41, 7, shortBody);
    assert.deepEqual(t.decodeShort(short), { cmd: 0x0B41, seq: 7, body: shortBody });
    assert.throws(() => t.decodeShort(Buffer.alloc(15)), /invalid shortlink/);
    const badLength = t.encodeShort(1, 0, shortBody);
    badLength.writeUInt32BE(badLength.length + 1, 0);
    assert.throws(() => t.decodeShort(badLength), /invalid shortlink/);

    const hs = t.encodeHandshake(0x16, Buffer.from('hello'));
    assert.deepEqual(t.decodeHandshake(hs), { type: 0x16, body: Buffer.from('hello') });
    assert.throws(() => t.decodeHandshake(Buffer.from([0, 0, 0, 10, 1])), /invalid handshake/);
});

test('应用宝2 报文封装：LZ4 字面量编解码覆盖空值、边界长度和大报文', () => {
    for (const size of [0, 1, 14, 15, 16, 254, 269, 270, 271, 525, 1000, 4096]) {
        const plain = crypto.randomBytes(size);
        const compressed = t.lz4Literal(plain);
        assert.deepEqual(t.lz4Decompress(compressed), plain, `size=${size}`);
    }
});

test('应用宝2 记录封装：records 和 handshake 编解码与截断保护', () => {
    const first = t.encodeRecord(0x16, Buffer.from('server-hello'));
    const second = t.encodeRecord(0x17, crypto.randomBytes(300));
    const decoded = t.decodeRecords(Buffer.concat([first, second, Buffer.from([0x99, 0x88])]));
    assert.equal(decoded.length, 2);
    assert.equal(decoded[0].type, 0x16);
    assert.deepEqual(decoded[0].body, Buffer.from('server-hello'));
    assert.equal(decoded[1].type, 0x17);
    assert.equal(decoded[1].body.length, 300);
    assert.deepEqual(t.decodeRecords(Buffer.from([0, 0])), []);
});

test('应用宝2 GCM：记录加解密使用 seq/type/AAD，篡改或错误序号会失败', () => {
    for (const length of [16, 24, 32]) {
        const key = crypto.randomBytes(length);
        const iv = crypto.randomBytes(12);
        const plain = crypto.randomBytes(137);
        const encrypted = t.sealGcm(key, iv, 2, 0x17, plain);
        assert.notDeepEqual(encrypted, plain);
        assert.deepEqual(t.openGcm(key, iv, 2, 0x17, encrypted), plain);
        assert.throws(() => t.openGcm(key, iv, 3, 0x17, encrypted), '错误序号必须校验失败');
        assert.throws(() => t.openGcm(key, iv, 2, 0x16, encrypted), '错误记录类型必须校验失败');
        const tampered = Buffer.from(encrypted);
        tampered[0] ^= 1;
        assert.throws(() => t.openGcm(key, iv, 2, 0x17, tampered), '密文被篡改必须校验失败');
        assert.throws(() => t.openGcm(key, iv, 2, 0x17, Buffer.alloc(4)), /invalid gcm payload/);
    }
});

test('应用宝2 GCM：通用密文布局带 12 字节 IV 和 16 字节 tag，并校验附加数据', () => {
    const key = crypto.randomBytes(24);
    const aad = Buffer.from('additional-data');
    const plain = Buffer.from('payload-not-empty');
    const sealed = t.sealBytes(key, plain, aad);
    assert.equal(sealed.length, plain.length + 12 + 16);
    assert.deepEqual(t.unsealBytes(key, sealed, aad), plain);
    assert.throws(() => t.unsealBytes(key, sealed, Buffer.from('wrong-aad')));
    assert.throws(() => t.unsealBytes(key, sealed.subarray(1), aad));
    assert.throws(() => t.unsealBytes(key, Buffer.alloc(27), aad), /invalid encrypted payload/);
});

test('应用宝2 manualRequest：从 loginBuffer 读取 ticket/device/host 并构造宿主请求', () => {
    const ticket = Buffer.from('ticket-bytes');
    const device = crypto.randomBytes(6);
    const host = Buffer.from('wx-host-app');
    const app = Buffer.alloc(32, 0x11);
    const request = t.buildManualRequest(makeLoginBuffer(ticket, device, host), app);
    assert.deepEqual(request.device, device);
    assert.deepEqual(request.host, host);

    const outer = t.decodeProtoFields(request.req);
    assert.equal(outer.get(4), 4n);
    assert.deepEqual(outer.get(6), Buffer.alloc(0));
    assert.equal(outer.get(7), 0n);
    assert.equal(outer.get(8), 6n);
    const base = t.decodeProtoFields(outer.get(1));
    assert.deepEqual(base.get(1), app);
    assert.equal(base.get(2), 1901n);
    assert.deepEqual(t.decodeProtoFields(outer.get(3)).get(1), ticket);

    const fallback = t.buildManualRequest(makeLoginBuffer(ticket, device), app);
    assert.equal(fallback.host.toString(), 'wxd44977328b36e647');
    assert.throws(
        () => t.buildManualRequest(makeLoginBuffer(ticket, Buffer.alloc(0), host), app),
        /invalid login buffer/,
    );
    assert.throws(() => t.buildManualRequest('not-base64!', app), /truncated|invalid|varint/);
});

test('应用宝2 jsPlain 与 PSK ClientHello：平台字段、路径、AppID 与票据扩展结构', () => {
    const appId = 'wx5306c5978fdb76e4';
    const msg = t.buildJsPlain(0x12345678n, appId, Buffer.from('host.example'));
    const top = t.decodeProtoFields(msg);
    assert.equal(top.get(2).toString(), '/cgi-bin/mmbiz-bin/js-login');
    assert.equal(top.get(3).toString(), 'host.example');
    assert.equal(top.get(4), 5n);
    assert.equal(top.get(6).toString(), appId);
    assert.equal(top.get(7), 1029n);
    assert.equal(top.get(8), 1610627409n);
    assert.equal(top.get(9).toString(), 'WindowsxWebPlugin');
    assert.equal(top.get(10), 573651281n);
    const outerInfo = t.decodeProtoFields(top.get(1));
    assert.equal(outerInfo.get(1).toString(), 'sessionkey');
    assert.equal(outerInfo.get(2), 0x12345678n);
    assert.equal(outerInfo.get(3).length, 17);
    assert.equal(outerInfo.get(5).toString(), 'Windows');
    const innerRequest = t.decodeProtoFields(top.get(5));
    assert.equal(innerRequest.get(2).toString(), appId);
    assert.equal(innerRequest.get(7), 1n);
    assert.equal(
        t.decodeProtoFields(innerRequest.get(1)).get(5).toString(),
        'UnifiedPCWindows',
    );

    const ticket = Buffer.from('ticket-in-hello');
    const hello = t.buildPskClientHello(ticket, 1_700_000_000);
    const decoded = t.decodeHandshake(hello);
    assert.equal(decoded.type, 1);
    assert.equal(decoded.body.includes(ticket), true);
    assert.equal(decoded.body.readUInt32BE(37), 1_700_000_000, '类型/版本前缀 5 字节后是 32 字节随机数，再是时间戳');
});

test('应用宝2 ManualAuth：正确解出会话密钥、f9 与 uin', () => {
    const hybrid = t.buildHybridRequest(Buffer.from('manual-request-plain'));
    const server = crypto.createECDH('prime256v1');
    const peer = server.generateKeys();
    const envelope = buildEncryptedManualAuthResponse(hybrid.temp, peer, manualSuccessPlain());
    const session = t.parseManualAuthResponse(envelope, hybrid.temp);
    assert.deepEqual(session.sendKey, Buffer.from('send-key-bytes'));
    assert.deepEqual(session.recvKey, Buffer.from('recv-key-bytes'));
    assert.deepEqual(session.f9, Buffer.from('f-nine'));
    assert.equal(session.uin, 123_456_789n);
});

test('应用宝2 ManualAuth：拒绝响应保留有符号业务码，不误当普通解密失败', () => {
    const hybrid = t.buildHybridRequest(Buffer.from('manual-request-plain'));
    const server = crypto.createECDH('prime256v1');
    const peer = server.generateKeys();
    const rejectedPlain = t.encodeFieldBytes(3, Buffer.concat([
        t.encodeFieldVarint(4, unsigned(-10)),
        t.encodeFieldBytes(5, Buffer.from('ticket expired')),
    ]));
    const envelope = buildEncryptedManualAuthResponse(hybrid.temp, peer, rejectedPlain);
    assert.throws(
        () => t.parseManualAuthResponse(envelope, hybrid.temp),
        error => {
            assert.equal(error.message, 'ManualAuth rejected: code=-10 message=ticket expired');
            assert.equal(t.isBusinessRejection(error), true);
            return true;
        },
    );

    const noCodePlain = t.encodeFieldBytes(3, t.encodeFieldBytes(5, Buffer.from('unknown rejection')));
    const noCodeEnvelope = buildEncryptedManualAuthResponse(hybrid.temp, peer, noCodePlain);
    assert.throws(
        () => t.parseManualAuthResponse(noCodeEnvelope, hybrid.temp),
        /ManualAuth rejected: code=unknown message=unknown rejection/,
    );
});

test('应用宝2 ManualAuth：缺少混合响应或会话块时报协议结构错误', () => {
    const hybrid = t.buildHybridRequest(Buffer.from('manual-request-plain'));
    assert.throws(() => t.parseManualAuthResponse(Buffer.from('no-marker'), hybrid.temp), /HybridEcdhResponse not found/);
    const server = crypto.createECDH('prime256v1');
    const peer = server.generateKeys();
    const missingSendKey = t.encodeFieldBytes(3, Buffer.concat([
        t.encodeFieldBytes(2, t.encodeFieldBytes(3, t.encodeFieldVarint(1, 1n))),
        t.encodeFieldBytes(3, t.encodeFieldVarint(1, 1n)),
    ]));
    const envelope = buildEncryptedManualAuthResponse(hybrid.temp, peer, missingSendKey);
    assert.throws(
        () => t.parseManualAuthResponse(envelope, hybrid.temp),
        /ManualAuthResponse send key is missing/,
    );
});

test('应用宝2 业务拒绝识别：只匹配带 code 的 rejected 错误', () => {
    assert.equal(t.isBusinessRejection(new Error('wx.login jslogin_business rejected: code=-14')), true);
    assert.equal(t.isBusinessRejection(new Error('ManualAuth rejected: code=-10 message=x')), true);
    assert.equal(t.isBusinessRejection(new Error('ShortLink AppData decrypt/parse failed')), false);
    assert.equal(t.isBusinessRejection(new Error('socket read timeout')), false);
    assert.equal(t.isBusinessRejection('wx.login jslogin_business rejected: code=-14'), true);
    assert.equal(t.isBusinessRejection(null), false);
});
