const assert = require('node:assert/strict');
const test = require('node:test');

const shareModulePath = require.resolve('../dist/services/share');
const networkPath = require.resolve('../dist/utils/network');
const protoPath = require.resolve('../dist/utils/proto');

function loadShareWithMocks({ sendMsgAsync, getDailyShareInfo }) {
    const origNetwork = require.cache[networkPath];
    const origProto = require.cache[protoPath];
    delete require.cache[shareModulePath];

    require.cache[networkPath] = {
        id: networkPath,
        filename: networkPath,
        loaded: true,
        exports: {
            sendMsgAsync,
            sendMsgNoReply: async () => {},
            getDailyShareInfo,
        },
    };
    const passthrough = {
        create: v => v,
        encode: () => ({ finish: () => Buffer.alloc(0) }),
        decode: v => v,
    };
    require.cache[protoPath] = {
        id: protoPath,
        filename: protoPath,
        loaded: true,
        exports: {
            types: {
                CheckCanShareRequest: passthrough,
                CheckCanShareReply: passthrough,
                ReportShareRequest: passthrough,
                ReportShareReply: passthrough,
                ClaimShareRewardRequest: passthrough,
                ClaimShareRewardReply: passthrough,
                GetInviteInfoRequest: passthrough,
                GetInviteInfoReply: passthrough,
            },
        },
    };

    const share = require('../dist/services/share');
    const restore = () => {
        delete require.cache[shareModulePath];
        if (origNetwork) require.cache[networkPath] = origNetwork;
        else delete require.cache[networkPath];
        if (origProto) require.cache[protoPath] = origProto;
        else delete require.cache[protoPath];
    };
    return { share, restore };
}

test('core/src/services/share.ts 登录快照 share_infos[1].claimed 为真时直接记为今日已领，不再重复发分享请求', async () => {
    const calls = [];
    const { share, restore } = loadShareWithMocks({
        sendMsgAsync: async (service, method) => {
            calls.push(`${service}.${method}`);
            return { body: {} };
        },
        getDailyShareInfo: id => ({ shareCount: '1', claimed: id === 1, dateKey: '2026-12-30' }),
    });
    try {
        const first = await share.checkDailyShareStatus(true);
        assert.equal(first, true);
        assert.deepEqual(calls, []);
        const state = share.getShareDailyState();
        assert.equal(state.doneToday, true);
        assert.equal(state.checkStatus, 'already_claimed');

        const second = await share.checkDailyShareStatus(true);
        assert.equal(second, false);
        assert.deepEqual(calls, []);
    } finally {
        restore();
    }
});

test('ClaimShareReward 携带 expectedErrorCodes=[1009001] 避免重复已领触发网关警告，并正确标记已领', async () => {
    const calls = [];
    const { share, restore } = loadShareWithMocks({
        sendMsgAsync: async (service, method, _body, options) => {
            calls.push({ service, method, options });
            if (method === 'CheckCanShare') return { body: { can_share: true } };
            if (method === 'ReportShare') return { body: {} };
            if (method === 'ClaimShareReward') {
                const err = new Error('gamepb.sharepb.ShareService.ClaimShareReward 错误: code=1009001 分享奖励已经领取');
                err.code = 1009001;
                throw err;
            }
            return { body: {} };
        },
        getDailyShareInfo: () => ({ shareCount: '0', claimed: false, dateKey: '2026-12-30' }),
    });
    try {
        const ok = await share.checkDailyShareStatus(true);
        assert.equal(ok, true);
        const claimCall = calls.find(c => c.method === 'ClaimShareReward');
        assert.ok(claimCall);
        assert.deepEqual(claimCall.options?.expectedErrorCodes, [1009001]);
        const state = share.getShareDailyState();
        assert.equal(state.doneToday, true);
        assert.equal(state.checkStatus, 'already_claimed');
    } finally {
        restore();
    }
});
