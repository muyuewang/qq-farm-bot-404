const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { loadProto, types } = require('../dist/utils/proto');
const { CONFIG } = require('../dist/config/config');

async function harness(platform, { unlockedSceneIds = [1, 2] } = {}) {
    await loadProto();
    CONFIG.platform = platform;
    const file = path.resolve(__dirname, '../dist/utils/network.js');
    const realRequire = createRequire(file);
    const steps = [];
    const scenes = [];
    const overrides = {
        ws: { OPEN: 1 },
        '../services/scheduler': { createScheduler: () => ({ clear() {}, clearAll() {} }) },
        '../services/ace': { startAceRuntime: () => steps.push('ace') },
        '../services/status': { updateStatusFromLogin() {} },
        './crypto-wasm': { bindUser: async () => steps.push('bind'), getEncryptedInitInfo: () => '' },
        './utils': { toLong: Number, toNum: Number, log() {}, logWarn() {}, syncServerTime() {}, getServerTimeSec: () => 0, formatDateKeyInTimeZone: () => '1970-01-01' },
    };
    const sandbox = { require: name => overrides[name] || realRequire(name), module: { exports: {} }, exports: {}, Buffer, console: { warn() {} }, process, steps };
    vm.runInNewContext(`${fs.readFileSync(file, 'utf8')}
        module.exports.run = async (respond, scene) => {
            ws = { readyState: 1, terminate: () => steps.push('terminate') };
            const context = currentConnection = { socket: ws, phase: 'authenticating', finalized: false, loginInitialized: false };
            startHeartbeat = () => steps.push('heartbeat');
            fetchUserSettings = async () => steps.push('settings');
            finalizeConnection = () => steps.push('failed');
            sendMsg = async (_context, _service, method, body, options) => {
                steps.push(method);
                await options.callback(null, respond(method, body));
            };
            sendMsgAsync = async (service, method, body) => { steps.push(method); return scene(body); };
            await sendLogin(context, () => steps.push('ready'));
        };
        module.exports.replace = () => { currentConnection = null; };
    `, sandbox, { filename: file });
    const api = sandbox.module.exports;
    const run = api.run((method, body) => {
        const request = types[`${method}Request`].decode(body);
        assert.ok(request.device_info.client_version);
        return types[`${method}Reply`].encode({
            basic: { gid: 1, level: 1, open_id: 'synthetic' },
            ...(method === 'PlayerLogin' ? { unlocked_scene_ids: unlockedSceneIds } : {}),
        }).finish();
    }, body => {
        const sceneId = types.PlayerSceneLoginRequest.decode(body).global_scene_id;
        return new Promise(resolve => scenes.push({ sceneId, resolve, done: false }));
    });
    const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    await tick();
    const finishScene = (sceneId, data) => {
        const call = scenes.find(item => item.sceneId === sceneId && !item.done);
        assert.ok(call, `场景 ${sceneId} 尚未发起登录`);
        call.done = true;
        call.resolve({ body: types.PlayerSceneLoginReply.encode(data).finish() });
    };
    return {
        steps,
        run,
        tick,
        finishScene,
        sceneIds: () => scenes.map(item => item.sceneId),
        replace: api.replace,
        finish: data => finishScene(1, data),
    };
}

test('QQ and WeChat enter the farm scene before starting automation', async () => {
    const saved = CONFIG.platform;
    try {
        for (const platform of ['qq', 'wx', 'wechat']) {
            const h = await harness(platform);
            assert.deepEqual(h.steps, ['PlayerLogin', 'bind', 'ace', 'heartbeat', 'settings', 'PlayerSceneLogin']);
            assert.equal(h.steps.includes('ready'), false);
            h.finish({ global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) });
            await h.run;
            assert.equal(h.steps.at(-1), 'ready');
        }
    } finally { CONFIG.platform = saved; }
});

test('missing ranch scene in login reply is probed and farm scene is restored', async () => {
    const saved = CONFIG.platform;
    try {
        const h = await harness('qq', { unlockedSceneIds: [1] });
        assert.deepEqual(h.sceneIds(), [1], '登录仍先进入农场场景');
        h.finish({ global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) });
        await h.tick();
        assert.deepEqual(h.sceneIds(), [1, 2], '牧场不在回包时必须主动探测场景 2');
        h.finishScene(2, { global_scene_id: 2, big_farm_scene_ext_data: Buffer.from([8, 1]) });
        await h.tick();
        assert.deepEqual(h.sceneIds(), [1, 2, 1], '探测成功后必须切回农场场景');
        h.finishScene(1, { global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) });
        await h.run;
        assert.equal(h.steps.at(-1), 'ready');
    } finally { CONFIG.platform = saved; }
});

test('failed ranch probe keeps the account on the farm scene', async () => {
    const saved = CONFIG.platform;
    try {
        const h = await harness('qq', { unlockedSceneIds: [1] });
        h.finish({ global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) });
        await h.tick();
        assert.deepEqual(h.sceneIds(), [1, 2]);
        // 回包缺牧场数据等价于服务端拒绝进入：只记一次警告，不阻断农场登录。
        h.finishScene(2, { global_scene_id: 2 });
        await h.run;
        assert.deepEqual(h.sceneIds(), [1, 2], '探测失败时不应再切场景');
        assert.equal(h.steps.at(-1), 'ready');
    } finally { CONFIG.platform = saved; }
});

test('incomplete or stale QQ and WeChat scene replies cannot start farming', async () => {
    const saved = CONFIG.platform;
    try {
        for (const platform of ['qq', 'wx']) {
            const broken = await harness(platform);
            broken.finish({ global_scene_id: 1 });
            await broken.run;
            assert.deepEqual(broken.steps.slice(-2), ['failed', 'terminate']);
            assert.equal(broken.steps.includes('ready'), false);
            const stale = await harness(platform);
            stale.replace();
            stale.finish({ global_scene_id: 1, farm_scene_ext_data: Buffer.from([8, 1]) });
            await stale.run;
            assert.equal(stale.steps.includes('ready'), false);
        }
    } finally { CONFIG.platform = saved; }
});

test('explicit historical QQ and WeChat clients retain single-stage login', async () => {
    const saved = { platform: CONFIG.platform, clientVersion: CONFIG.clientVersion, wxClientVersion: CONFIG.wxClientVersion };
    try {
        CONFIG.clientVersion = '1.14.2.15_20260922';
        CONFIG.wxClientVersion = '1.14.2.13_20260922';
        for (const platform of ['qq', 'wx']) {
            const old = await harness(platform);
            await old.run;
            assert.equal(old.steps[0], 'Login');
            assert.equal(old.steps.includes('PlayerSceneLogin'), false);
            assert.equal(old.steps.at(-1), 'ready');
        }
    } finally { Object.assign(CONFIG, saved); }
});
