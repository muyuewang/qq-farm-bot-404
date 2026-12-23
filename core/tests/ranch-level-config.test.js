const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('牧场等级配置覆盖到90级，65级之后可继续升级', () => {
    const configPath = path.join(__dirname, '../../core/src/gameConfig/ranch/BigFarmLevel.json');
    const rows = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(rows.length, 90);
    assert.deepEqual(rows[0], { level: 1, exp: 0 });
    assert.deepEqual(rows[64], { level: 65, exp: 5222000 });
    assert.deepEqual(rows[65], { level: 66, exp: 5514700 });
    assert.deepEqual(rows[89], { level: 90, exp: 13023100 });
    for (let i = 1; i < rows.length; i++) {
        assert.equal(rows[i].level, i + 1);
        assert.ok(rows[i].exp > rows[i - 1].exp, '等级经验应严格递增');
    }

    const { levelInfo } = require('../dist/services/ranch/model');
    assert.equal(levelInfo(5221999).level, 64);
    assert.equal(levelInfo(5222000).level, 65);
    assert.equal(levelInfo(5222000).neededExp, 5514700 - 5222000);
    assert.equal(levelInfo(5514700).level, 66);
    assert.equal(levelInfo(13023100).level, 90);
    assert.equal(levelInfo(13023100).neededExp, null);
});