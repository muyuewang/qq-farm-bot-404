const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../dist/services/restaurant/model');

test('mapSocial 透传 socialItems 的 useConfigId 与 placerAvatarUrl 并兼容缺省值', () => {
    const empty = model.mapSocial(null);
    assert.deepEqual(empty, { trashes: [], socialItems: [], canCleanTrash: false, moochStatus: null });

    const mapped = model.mapSocial({
        can_clean_trash: true,
        trashes: [{ trash_id: 11, placer_gid: '10086', appearance_id: 3, item: { id: 6020, count: 1 } }],
        social_items: [
            {
                instance_id: 101,
                item_id: 81001,
                placer_gid: '20001',
                expires_at: 1800000000,
                use_config_id: 20001,
                x: 8,
                y: 5,
                placer_avatar_url: 'https://example.invalid/avatar.png',
            },
            {
                instance_id: 102,
                item_id: 81002,
                placer_gid: '20002',
                expires_at: 0,
                x: 9,
                y: 6,
            },
        ],
    });

    assert.equal(mapped.canCleanTrash, true);
    assert.equal(mapped.trashes.length, 1);
    assert.equal(mapped.trashes[0].appearanceId, 3);
    assert.equal(mapped.socialItems.length, 2);
    assert.deepEqual(mapped.socialItems[0], {
        instanceId: 101,
        itemId: 81001,
        placerGid: '20001',
        expiresAt: 1800000000,
        useConfigId: 20001,
        x: 8,
        y: 5,
        placerAvatarUrl: 'https://example.invalid/avatar.png',
    });
    assert.deepEqual(mapped.socialItems[1], {
        instanceId: 102,
        itemId: 81002,
        placerGid: '20002',
        expiresAt: 0,
        useConfigId: 0,
        x: 9,
        y: 6,
        placerAvatarUrl: '',
    });
});

test('mapLearners 透传 characterId、source、exposeThreshold、exposerGids 并兼容空值边界', () => {
    assert.deepEqual(model.mapLearners(null), []);
    assert.deepEqual(model.mapLearners([]), []);

    const mapped = model.mapLearners([
        {
            profile: {
                gid: '30001',
                name: '阿汤',
                avatar_url: 'https://example.invalid/u1.png',
                source: 2,
                character_id: 2,
            },
            dispatch_id: 77,
            dish_id: 1901003,
            learned_sec: 120,
            plan_study_sec: 720,
            protection_end_at: 1800001000,
            expose_threshold: 3,
            exposer_gids: [1001, '1002', 0],
            expected_proficiency: 2,
            pending_proficiency: 1,
            can_expose: true,
        },
        {
            dispatch_id: 78,
            dish_id: 1901004,
        },
    ]);

    assert.equal(mapped.length, 2);
    assert.equal(mapped[0].gid, '30001');
    assert.equal(mapped[0].name, '阿汤');
    assert.equal(mapped[0].characterId, 2);
    assert.equal(mapped[0].source, 2);
    assert.equal(mapped[0].exposeThreshold, 3);
    assert.deepEqual(mapped[0].exposerGids, ['1001', '1002', '0']);
    assert.equal(mapped[0].canExpose, true);

    assert.equal(mapped[1].gid, '');
    assert.equal(mapped[1].name, '好友');
    assert.equal(mapped[1].characterId, 0);
    assert.equal(mapped[1].source, 0);
    assert.equal(mapped[1].exposeThreshold, 0);
    assert.deepEqual(mapped[1].exposerGids, []);
    assert.equal(mapped[1].canExpose, false);
});

test('mapVisitor 集成输出包含新增 socialItems 与 learners 字段', () => {
    const visit = model.mapVisitor({
        brief: {
            name: '云畔食肆',
            level: 12,
            cuisine_id: 2,
            character_id: 1,
            build_level: 3,
            build_score: 1250,
        },
        learners: [
            {
                profile: { gid: '5001', name: '小美', source: 2, character_id: 2 },
                dispatch_id: 9,
                dish_id: 1902001,
                expose_threshold: 2,
                exposer_gids: [9001],
            },
        ],
        social: {
            can_clean_trash: true,
            trashes: [{ trash_id: 1, appearance_id: 2, item: { id: 6020, count: 1 } }],
            social_items: [{
                instance_id: 1,
                item_id: 81001,
                placer_gid: '5002',
                expires_at: 1800002000,
                use_config_id: 10001,
                x: 7,
                y: 6,
                placer_avatar_url: 'https://example.invalid/p.png',
            }],
        },
    });

    assert.equal(visit.info.name, '云畔食肆');
    assert.equal(visit.info.characterId, 1);
    assert.equal(visit.learners.length, 1);
    assert.equal(visit.learners[0].characterId, 2);
    assert.equal(visit.learners[0].source, 2);
    assert.equal(visit.learners[0].exposeThreshold, 2);
    assert.deepEqual(visit.learners[0].exposerGids, ['9001']);
    assert.equal(visit.social.socialItems.length, 1);
    assert.equal(visit.social.socialItems[0].useConfigId, 10001);
    assert.equal(visit.social.socialItems[0].placerAvatarUrl, 'https://example.invalid/p.png');
});
