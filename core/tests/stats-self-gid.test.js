/**
 * 面板状态里的自身 gid：getStats 的 status.gid 是数字，未登录时为 0。
 * 设置页靠它识别「同游白名单里误填的自己」，所以必须来自登录态 userState.gid。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const stats = require('../dist/services/stats');

test('getStats 把登录后的自身 gid 透出到 status.gid（数字，未登录为 0）', () => {
    // connected=false：不触发在线统计累加 / 落盘，纯读结构
    const logged = stats.getStats({}, { gid: 1296431166, name: '谕', level: 64 }, false, {});
    assert.equal(logged.status.gid, 1296431166);
    assert.equal(typeof logged.status.gid, 'number');
    assert.equal(logged.status.name, '谕');

    const anonymous = stats.getStats({}, {}, false, {});
    assert.equal(anonymous.status.gid, 0, '未登录 / 没有 gid 时是 0，前端按「读不到」处理');

    // 字符串 gid 也归一成数字；非法值不产生 NaN
    const fromString = stats.getStats({ gid: '1003918116' }, {}, false, {});
    assert.equal(fromString.status.gid, 1003918116);
    const invalid = stats.getStats({ gid: 'not-a-number' }, {}, false, {});
    assert.equal(invalid.status.gid, 0);
});
