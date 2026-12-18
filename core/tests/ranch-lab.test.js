const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

const hex = (value) => Buffer.from(String(value || ''), 'hex');

test('GetLabInfo 回包解析 2026-12-18 抓包：剩余次数 3+3，重置时间戳与等级标记', async () => {
    const root = new protobuf.Root();
    await root.load(path.join(__dirname, '../src/proto/ranchlabpb.proto'), { keepCase: true });
    const replyType = root.lookupType('gamepb.ranchlabpb.GetLabInfoReply');
    const reply = replyType.decode(hex('0a0d100320033080d8b9a1a9344801'));
    assert.equal(reply.info.length, 1);
    const info = reply.info[0];
    assert.equal(Number(info.field_2), 3);
    assert.equal(Number(info.field_4), 3);
    assert.equal(Number(info.reset_time_ms), 1797782400000);
    assert.equal(Number(info.field_9), 1);
    // 界面显示剩余培育次数 6/6：field_2 + field_4 = 6
    assert.equal(Number(info.field_2) + Number(info.field_4), 6);

    // 同步验证资源目录中的 proto 已包含 ranchlabpb
    const fs = require('node:fs');
    const source = fs.readFileSync(path.join(__dirname, '../src/utils/proto.ts'), 'utf8');
    assert.match(source, /ranchlabpb\.proto/);
    assert.match(source, /'ranchlabpb'/);
    assert.equal(root.lookupType('gamepb.ranchlabpb.GetLabInfoRequest').fieldsArray.length, 0);
});
