const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { loadProto, types } = require('../dist/utils/proto');
const {
    createGiftCodeService,
    normalizeCode,
    decodeRedeemReply,
    formatRewardSummary,
    GiftCodeError,
} = require('../dist/services/giftcode');

// proto 类型按需加载，测之前必须先装载一次。
test.before(async () => {
    await loadProto();
});

/** 网关错误桩：字段形状与 utils/network.ts 的 GatewayError 一致。 */
function gatewayError(code, errorMessage) {
    const error = new Error(`gamepb.giftcode.GiftCodeService.RedeemGiftCode 错误: code=${code} ${errorMessage}`);
    error.name = 'GatewayError';
    error.code = code;
    error.errorMessage = errorMessage;
    error.serviceName = 'gamepb.giftcode.GiftCodeService';
    error.methodName = 'RedeemGiftCode';
    return error;
}

function makeService(handler) {
    const calls = [];
    const service = createGiftCodeService({
        sendMsgAsync: async (serviceName, method, body, options) => {
            calls.push({ serviceName, method, body: Buffer.from(body), options });
            return handler({ serviceName, method, body: Buffer.from(body) });
        },
        GatewayError: undefined,
    });
    return { service, calls };
}

/** 编码一个 corepb.Item，再包成「field N = 该 Item」的 length-delimited 片段。 */
function encodeItemField(fieldNumber, id, count) {
    const item = types.CoreItem.encode(types.CoreItem.create({ id, count })).finish();
    const tag = (fieldNumber << 3) | 2;
    return Buffer.concat([Buffer.from([tag, item.length]), Buffer.from(item)]);
}

test('请求体编码与抓包一致：field 1 就是口令字符串本身', async () => {
    // 抓包证据（2026-12-01，无效码 qqqqqqqq）：
    //   0a 08 71 71 71 71 71 71 71 71
    const { service, calls } = makeService(() => ({ body: Buffer.alloc(0) }));
    await service.redeemGiftCode('qqqqqqqq');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].serviceName, 'gamepb.giftcode.GiftCodeService');
    assert.equal(calls[0].method, 'RedeemGiftCode');
    assert.equal(calls[0].body.toString('hex'), '0a08' + '71'.repeat(8));
});

test('口令码去首尾空白与全角空格后再发', async () => {
    const { service, calls } = makeService(() => ({ body: Buffer.alloc(0) }));
    await service.redeemGiftCode('　  农场2026  ');
    assert.equal(calls[0].body.toString('hex'), Buffer.from([0x0a, 0x0a, ...Buffer.from('农场2026', 'utf8')]).toString('hex'));
});

test('空口令码本地就拒绝，不发请求', async () => {
    const { service, calls } = makeService(() => ({ body: Buffer.alloc(0) }));
    await assert.rejects(() => service.redeemGiftCode('   '), (error) => {
        assert.equal(error.code, 'GIFT_CODE_EMPTY');
        return true;
    });
    assert.equal(calls.length, 0);
});

test('超长口令码本地拒绝', () => {
    assert.throws(() => normalizeCode('a'.repeat(65)), (error) => error.code === 'GIFT_CODE_TOO_LONG');
});

test('成功回包为空 body 也算兑换成功（奖励走游戏内邮件）', async () => {
    const { service } = makeService(() => ({ body: Buffer.alloc(0) }));
    const result = await service.redeemGiftCode('FARM2026');
    assert.equal(result.code, 'FARM2026');
    assert.equal(result.bodyBytes, 0);
    assert.deepEqual(result.items, []);
    assert.match(result.message, /兑换成功/);
});

test('回包按 items 解出奖励，并补上本地配置里的名字', async () => {
    const payload = Buffer.concat([
        encodeItemField(1, 1, 100),
        encodeItemField(1, 2, 2),
    ]);
    const { service } = makeService(() => ({ body: payload }));
    const result = await service.redeemGiftCode('FARM2026');
    assert.equal(result.bodyBytes, payload.length);
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].id, 1);
    assert.equal(result.items[0].count, 100);
    assert.equal(typeof result.items[0].name, 'string');
    assert.ok(result.items[0].name.length > 0);
    assert.match(result.message, /兑换成功/);
});

test('items 不是 field 1 时退回 wire 扫描，仍能解出物品', async () => {
    // 故意放在 field 2：结构化解码会忽略它，只能靠 wire 扫描兜底。
    const payload = encodeItemField(2, 20307, 5);
    const decoded = decodeRedeemReply(payload);
    assert.equal(decoded.items.length, 1);
    assert.equal(decoded.items[0].id, 20307);
    assert.equal(decoded.items[0].count, 5);
});

test('解不出物品的字段退回文本，作为服务端文案', async () => {
    const text = Buffer.from('兑换成功', 'utf8');
    const payload = Buffer.concat([Buffer.from([0x0a, text.length]), text]);
    const decoded = decodeRedeemReply(payload);
    assert.deepEqual(decoded.items, []);
    assert.equal(decoded.message, '兑换成功');
});

test('二进制内容不会被误当成文案', async () => {
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]);
    const payload = Buffer.concat([Buffer.from([0x0a, binary.length]), binary]);
    const decoded = decodeRedeemReply(payload);
    assert.equal(decoded.message, '');
});

test('wire 扫描遇到非法 wire type 立即停手，不死循环', () => {
    // tag = field 1, wire 3（已废弃的 group）→ 直接停
    const decoded = decodeRedeemReply(Buffer.from([0x0b, 0x08, 0x01]));
    assert.deepEqual(decoded.items, []);
    assert.equal(decoded.message, '');
});

test('奖励摘要按「名字x数量」拼接', () => {
    assert.equal(
        formatRewardSummary([{ id: 1, count: 100, name: '金币', image: '' }, { id: 20307, count: 2, name: '红薯种子', image: '' }]),
        '金币x100、红薯种子x2',
    );
    assert.equal(formatRewardSummary([]), '');
});

test('服务端 1048002 映射成 GIFT_CODE_REJECTED 并保留中文文案', async () => {
    const { service } = makeService(() => {
        throw gatewayError(1048002, '礼包码无效或不存在');
    });
    await assert.rejects(() => service.redeemGiftCode('qqqqqqqq'), (error) => {
        assert.ok(error instanceof GiftCodeError);
        assert.equal(error.code, 'GIFT_CODE_REJECTED');
        assert.equal(error.serverCode, 1048002);
        assert.equal(error.message, '礼包码无效或不存在');
        assert.equal(error.outcomeUnknown, false);
        return true;
    });
});

test('无文案的未知业务码回落成通用提示，不自造原因', async () => {
    const { service } = makeService(() => {
        throw gatewayError(1048999, '');
    });
    await assert.rejects(() => service.redeemGiftCode('FARM2026'), (error) => {
        assert.equal(error.code, 'GIFT_CODE_REJECTED');
        assert.equal(error.serverCode, 1048999);
        assert.equal(error.message, '兑换失败');
        return true;
    });
});

test('请求超时且状态未知时标 outcomeUnknown，提示去背包确认', async () => {
    const { service } = makeService(() => {
        throw new Error('请求超时: RedeemGiftCode (stage=pending)');
    });
    await assert.rejects(() => service.redeemGiftCode('FARM2026'), (error) => {
        assert.equal(error.code, 'GIFT_CODE_OUTCOME_UNKNOWN');
        assert.equal(error.outcomeUnknown, true);
        assert.match(error.message, /背包|邮件/);
        return true;
    });
});

test('其它网络类错误原样上抛，不伪装成业务拒绝', async () => {
    const { service } = makeService(() => {
        throw new Error('请求超时: RedeemGiftCode');
    });
    await assert.rejects(() => service.redeemGiftCode('FARM2026'), (error) => {
        assert.equal(error.code, undefined);
        assert.match(error.message, /请求超时/);
        return true;
    });
});

test('proto 类型已注册：请求可解码回原文，Reply 可解 items', async () => {
    const body = types.GiftCodeRedeemRequest.encode({ code: 'FARM2026' }).finish();
    const decoded = types.GiftCodeRedeemRequest.decode(body);
    assert.equal(decoded.code, 'FARM2026');
    // 空 Reply 也要能安全解码（成功时 body 可能为空）
    assert.doesNotThrow(() => types.GiftCodeRedeemReply.decode(Buffer.alloc(0)));
});

test('口令兑换链路从 worker API 到 admin 路由完整接线', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const touchedPaths = [
        'core/src/proto/giftcode.proto',
        'core/src/services/giftcode.ts',
        'core/src/utils/proto.ts',
        'core/src/core/worker-api.ts',
        'core/src/runtime/data-provider.ts',
        'core/src/controllers/admin/index.ts',
        'core/src/controllers/admin/giftcode-routes.ts',
        'web/src/components/GiftCodeRedeemPanel.vue',
        'web/src/views/Personal.vue',
        'docs/giftcode-20261201.md',
        'docs/tsdk-runtime.md',
        'docs/README.md',
        'README.md',
    ];
    for (const relative of touchedPaths) {
        assert.ok(fs.existsSync(path.resolve(repoRoot, relative)), `${relative} 必须存在`);
    }
    const src = relative => fs.readFileSync(path.resolve(__dirname, '..', relative), 'utf8');
    const proto = src('src/proto/giftcode.proto');
    assert.match(proto, /service GiftCodeService/);
    assert.match(proto, /RedeemGiftCodeRequest/);

    const protoLoader = src('src/utils/proto.ts');
    assert.match(protoLoader, /getResourcePath\('proto', 'giftcode\.proto'\)/);
    assert.match(protoLoader, /types\.GiftCodeRedeemRequest/);
    assert.match(protoLoader, /types\.CoreItem/);

    const workerApi = src('src/core/worker-api.ts');
    assert.match(workerApi, /case 'redeemGiftCode'/);
    assert.match(workerApi, /services\/giftcode'\)\.redeemGiftCode/);

    const provider = src('src/runtime/data-provider.ts');
    assert.match(provider, /redeemGiftCode: \(accountRef: string, code: unknown\)/);

    const adminIndex = src('src/controllers/admin/index.ts');
    assert.match(adminIndex, /mountGiftCodeRoutes\(app, ctx\)/);

    const routes = src('src/controllers/admin/giftcode-routes.ts');
    assert.match(routes, /app\.post\('\/api\/giftcode\/redeem'/);
    assert.match(routes, /MAX_ACCOUNTS_PER_REQUEST = 20/);
    assert.match(routes, /ACCOUNT_GAP_MS = 400/);
});
