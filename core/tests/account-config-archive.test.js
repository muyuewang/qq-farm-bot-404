const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 必须在加载 store 与 routes 之前设置隔离的临时数据目录
const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-config-archive-test-'));
process.env.FARM_DATA_DIR = TEMP_DATA_DIR;

const store = require('../dist/models/store');
const {
    ACCOUNT_CONFIG_ARCHIVE_TTL_MS,
    archiveAccountConfig,
    restoreArchivedAccountConfig,
    listArchivedAccountConfigs,
} = store;
const { mountAccountRoutes } = require('../dist/controllers/admin/account-routes');
const { wxCredentialStore } = require('../dist/services/wx-login/credential-store');

test.after(() => {
    try {
        fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
    } catch {
        // ignore
    }
});

function archiveDir() {
    return path.join(TEMP_DATA_DIR, 'account-configs-archive');
}

function accountConfigFile(id) {
    return path.join(TEMP_DATA_DIR, 'account-configs', `${id}.json`);
}

function clearArchives() {
    const dir = archiveDir();
    if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function createFakeApp() {
    const routes = [];
    const register = method => (routePath, handler) => {
        routes.push({ method, path: routePath, handler });
    };
    const app = {
        get: register('GET'),
        post: register('POST'),
        delete: register('DELETE'),
    };
    async function invoke(method, routePath, { body = {}, params = {}, query = {}, headers = {} } = {}) {
        const route = routes.find(r => r.method === method && r.path === routePath);
        assert.ok(route, `Route not found: ${method} ${routePath}`);
        let statusCode = 200;
        let jsonBody = null;
        const req = { body, params, query, headers };
        const res = {
            status(code) {
                statusCode = code;
                return this;
            },
            json(payload) {
                jsonBody = payload;
                return this;
            },
            setHeader() {},
            send(payload) {
                jsonBody = payload;
                return this;
            },
        };
        await route.handler(req, res);
        return { statusCode, body: jsonBody };
    }
    return { app, invoke };
}

test('删除账号后自定义配置归档到 account-configs-archive/，且原配置文件被移除', () => {
    clearArchives();
    const added = store.addOrUpdateAccount({
        name: '测试归档号',
        platform: 'qq',
        code: 'code-1',
        uin: '1008611',
    });
    const acc = added.accounts.at(-1);
    assert.ok(acc && acc.id);

    // 写入自定义非默认配置（农场/牧场/餐厅开关）
    store.applyConfigSnapshot({
        plantingStrategy: 'max_profit',
        automation: {
            farm: false,
            ranch_own_enabled: true,
            restaurant_auto_enabled: true,
            fertilizer: 'organic',
        },
    }, { accountId: acc.id, persist: true });

    assert.equal(fs.existsSync(accountConfigFile(acc.id)), true);

    store.deleteAccount(acc.id);

    // 原配置文件被移除
    assert.equal(fs.existsSync(accountConfigFile(acc.id)), false);

    // 归档目录写入了归档文件，且保留自定义配置
    const archived = listArchivedAccountConfigs();
    assert.equal(archived.length, 1);
    assert.equal(archived[0].uin, '1008611');
    assert.equal(archived[0].platform, 'qq');
    assert.equal(archived[0].config.plantingStrategy, 'max_profit');
    assert.equal(archived[0].config.automation.farm, false);
    assert.equal(archived[0].config.automation.ranch_own_enabled, true);
    assert.equal(archived[0].config.automation.restaurant_auto_enabled, true);
    assert.equal(archived[0].config.automation.fertilizer, 'organic');
});

test('同一账号通过 openid（含仅存在于 wxCredentialStore 的路由场景）、gid、uin 重新添加时自动恢复配置并消费归档', async () => {
    clearArchives();
    const startedSnapshots = [];
    const logs = [];
    const runningMap = new Map();

    const { app, invoke } = createFakeApp();
    mountAccountRoutes(app, {
        provider: {
            getAccounts: () => {
                const data = store.getAccounts();
                return {
                    ...data,
                    accounts: data.accounts.map(a => ({ ...a, running: !!runningMap.get(a.id) })),
                };
            },
            isAccountRunning: id => !!runningMap.get(String(id)),
            startAccount: async (id) => {
                runningMap.set(String(id), true);
                startedSnapshots.push({ id: String(id), config: store.getAccountConfigSnapshot(id) });
                return true;
            },
            stopAccount: (id) => {
                runningMap.delete(String(id));
            },
            restartAccount: async () => true,
            onWxAccountDeleted: (id) => {
                wxCredentialStore.delete(String(id));
            },
            addAccountLog: (action, msg, id, name) => {
                logs.push({ action, msg, id, name });
            },
        },
    });

    // 场景 A：微信账号删除时账号表无 openid，openid 仅存于 wxCredentialStore
    const wxAdded = store.addOrUpdateAccount({
        name: '老微信大号',
        platform: 'wx',
        code: 'wx-code-old',
    });
    const wxAcc = wxAdded.accounts.at(-1);
    wxCredentialStore.set(wxAcc.id, {
        openid: 'wx-openid-only-in-cred-store',
        provider: 'appstore',
        loginBuffer: 'secret-buf',
    });
    store.applyConfigSnapshot({
        plantingStrategy: 'bag_smart',
        automation: {
            farm: false,
            restaurant_auto_enabled: true,
        },
    }, { accountId: wxAcc.id, persist: true });

    const delRes = await invoke('DELETE', '/api/accounts/:id', { params: { id: wxAcc.id } });
    assert.equal(delRes.statusCode, 200);
    assert.equal(wxCredentialStore.get(wxAcc.id), null, '删除后凭据库条目应被清理');

    // 重新扫码同微信 openid（即使换了备注名）
    const recreateWx = await invoke('POST', '/api/accounts', {
        body: {
            name: '新备注微信',
            platform: 'wx',
            code: 'wx-code-new',
            openid: 'wx-openid-only-in-cred-store',
        },
    });
    assert.equal(recreateWx.statusCode, 200);
    assert.equal(recreateWx.body.ok, true);
    assert.equal(recreateWx.body.configRestored, true);
    assert.equal(recreateWx.body.configRestoredBy, 'identity');
    // worker 启动时已生效恢复后的配置
    assert.equal(startedSnapshots.at(-1).config.plantingStrategy, 'bag_smart');
    assert.equal(startedSnapshots.at(-1).config.automation.farm, false);
    assert.equal(startedSnapshots.at(-1).config.automation.restaurant_auto_enabled, true);
    // 日志有记录
    assert.equal(logs.some(item => item.action === 'config_restore' && item.msg.includes('身份匹配')), true);
    // 归档已被消费移除
    assert.equal(listArchivedAccountConfigs().length, 0);

    // 场景 B：通过 gid 恢复
    const gidAcc = store.addOrUpdateAccount({
        name: 'GID号',
        platform: 'qq',
        code: 'qq-gid-1',
        gid: '778899',
    }).accounts.at(-1);
    store.applyConfigSnapshot({
        plantingStrategy: 'max_fert_exp',
        automation: { ranch_own_enabled: true },
    }, { accountId: gidAcc.id, persist: true });
    store.deleteAccount(gidAcc.id);

    const recreateGid = await invoke('POST', '/api/accounts', {
        body: { name: 'GID新名', platform: 'qq', code: 'qq-gid-2', gid: '778899' },
    });
    assert.equal(recreateGid.body.configRestored, true);
    assert.equal(recreateGid.body.configRestoredBy, 'identity');
    assert.equal(startedSnapshots.at(-1).config.plantingStrategy, 'max_fert_exp');
    assert.equal(startedSnapshots.at(-1).config.automation.ranch_own_enabled, true);
    assert.equal(listArchivedAccountConfigs().length, 0);

    // 场景 C：通过 uin 恢复
    const uinAcc = store.addOrUpdateAccount({
        name: 'UIN号',
        platform: 'qq',
        code: 'qq-uin-1',
        uin: '556677',
    }).accounts.at(-1);
    store.applyConfigSnapshot({
        plantingStrategy: 'preferred',
        preferredSeedId: 20010,
    }, { accountId: uinAcc.id, persist: true });
    store.deleteAccount(uinAcc.id);

    const recreateUin = await invoke('POST', '/api/accounts', {
        body: { name: 'UIN新名', platform: 'qq', code: 'qq-uin-2', uin: '556677' },
    });
    assert.equal(recreateUin.body.configRestored, true);
    assert.equal(recreateUin.body.configRestoredBy, 'identity');
    assert.equal(startedSnapshots.at(-1).config.plantingStrategy, 'preferred');
    assert.equal(startedSnapshots.at(-1).config.preferredSeedId, 20010);
    assert.equal(listArchivedAccountConfigs().length, 0);
});

test('同名回退：无身份冲突可按 platform + name 恢复；双方已知身份不同时绝不跨账号误恢复', () => {
    clearArchives();
    const now = 1_700_000_000_000;

    // 1. 无冲突身份：归档仅有 platform + name，新账号有同 platform + name
    archiveAccountConfig(
        { id: '10', name: '同名测试号', platform: 'wx' },
        { plantingStrategy: 'max_profit', automation: { farm: false } },
        now,
    );
    const restoredByName = restoreArchivedAccountConfig(
        { name: '  同名测试号  ', platform: 'WX', openid: 'new-openid-1' },
        now + 1000,
    );
    assert.ok(restoredByName);
    assert.equal(restoredByName.matchedBy, 'name');
    assert.equal(restoredByName.config.plantingStrategy, 'max_profit');
    assert.equal(restoredByName.config.automation.farm, false);

    // 2. 身份冲突：双方均存在已知且不同的 openid / gid / uin，绝不跨账号恢复
    archiveAccountConfig(
        { id: '11', name: '小号A', platform: 'wx', openid: 'openid-A' },
        { plantingStrategy: 'bag_priority' },
        now,
    );
    assert.equal(
        restoreArchivedAccountConfig({ name: '小号A', platform: 'wx', openid: 'openid-B' }, now + 1000),
        null,
    );

    archiveAccountConfig(
        { id: '12', name: '小号B', platform: 'qq', gid: '1001', uin: '2001' },
        { plantingStrategy: 'bag_smart' },
        now,
    );
    assert.equal(
        restoreArchivedAccountConfig({ name: '小号B', platform: 'qq', gid: '9999' }, now + 1000),
        null,
    );
    assert.equal(
        restoreArchivedAccountConfig({ name: '小号B', platform: 'qq', uin: '8888' }, now + 1000),
        null,
    );
    // 不同平台同名也不匹配
    assert.equal(
        restoreArchivedAccountConfig({ name: '小号B', platform: 'wx' }, now + 1000),
        null,
    );
});

test('超过 30 天 TTL 的归档会被自动清理且不再恢复', () => {
    clearArchives();
    const t0 = 1_700_000_000_000;
    archiveAccountConfig(
        { id: '20', name: '过期测试号', platform: 'qq', uin: '303030' },
        { plantingStrategy: 'max_profit' },
        t0,
    );
    assert.equal(listArchivedAccountConfigs(t0 + ACCOUNT_CONFIG_ARCHIVE_TTL_MS - 1).length, 1);

    // 到达/超过 30 天 TTL 后，查找与恢复应自动清理并返回 null
    const expired = restoreArchivedAccountConfig(
        { name: '过期测试号', platform: 'qq', uin: '303030' },
        t0 + ACCOUNT_CONFIG_ARCHIVE_TTL_MS,
    );
    assert.equal(expired, null);
    assert.equal(listArchivedAccountConfigs(t0 + ACCOUNT_CONFIG_ARCHIVE_TTL_MS).length, 0);
    // 磁盘上的过期文件已被清理
    const remainingFiles = fs.existsSync(archiveDir())
        ? fs.readdirSync(archiveDir()).filter(f => f.endsWith('.json'))
        : [];
    assert.equal(remainingFiles.length, 0);
});

test('GET /api/accounts/config-export 返回脱敏结构，不包含任何凭据或身份字段', async () => {
    const runningIds = new Set();
    const { app, invoke } = createFakeApp();

    const acc1 = store.addOrUpdateAccount({
        name: '导出运行号',
        platform: 'wx',
        code: 'SECRET_CODE_1',
        openid: 'SECRET_OPENID_1',
        gid: '999001',
        uin: '111222',
        qq: '111222',
    }).accounts.at(-1);
    const acc2 = store.addOrUpdateAccount({
        name: '导出停止号',
        platform: 'qq',
        code: 'SECRET_CODE_2',
        uin: '333444',
        qq: '333444',
    }).accounts.at(-1);
    runningIds.add(acc1.id);

    store.applyConfigSnapshot({
        plantingStrategy: 'max_profit',
        automation: { restaurant_auto_enabled: true },
    }, { accountId: acc2.id, persist: true });

    mountAccountRoutes(app, {
        provider: {
            getAccounts: () => {
                const data = store.getAccounts();
                return {
                    ...data,
                    accounts: data.accounts.map(a => ({
                        ...a,
                        loginBuffer: 'SECRET_LOGIN_BUFFER',
                        token: 'SECRET_TOKEN',
                        running: runningIds.has(a.id),
                    })),
                };
            },
        },
    });

    const allRes = await invoke('GET', '/api/accounts/config-export', { query: {} });
    assert.equal(allRes.statusCode, 200);
    assert.equal(allRes.body.ok, true);
    assert.equal(allRes.body.data.version, 1);
    assert.equal(typeof allRes.body.data.exportedAt, 'string');
    assert.ok(Array.isArray(allRes.body.data.accounts));

    const exportedAcc1 = allRes.body.data.accounts.find(a => a.id === acc1.id);
    const exportedAcc2 = allRes.body.data.accounts.find(a => a.id === acc2.id);
    assert.ok(exportedAcc1);
    assert.ok(exportedAcc2);
    assert.equal(exportedAcc1.running, true);
    assert.equal(exportedAcc2.running, false);
    assert.equal(exportedAcc2.config.plantingStrategy, 'max_profit');
    assert.equal(exportedAcc2.config.automation.restaurant_auto_enabled, true);

    // 严格脱敏校验：绝不包含 code / openid / uin / qq / gid / loginBuffer / token 字段或值
    const forbiddenKeys = ['code', 'openid', 'uin', 'qq', 'gid', 'loginBuffer', 'token'];
    for (const item of allRes.body.data.accounts) {
        assert.deepEqual(Object.keys(item).sort(), ['config', 'id', 'name', 'platform', 'running']);
        for (const key of forbiddenKeys) {
            assert.equal(Object.hasOwn(item, key), false);
        }
    }
    const serialized = JSON.stringify(allRes.body);
    assert.equal(serialized.includes('SECRET_CODE_1'), false);
    assert.equal(serialized.includes('SECRET_OPENID_1'), false);
    assert.equal(serialized.includes('SECRET_LOGIN_BUFFER'), false);
    assert.equal(serialized.includes('SECRET_TOKEN'), false);

    // scope=stopped 仅导出已停止账号
    const stoppedRes = await invoke('GET', '/api/accounts/config-export', { query: { scope: 'stopped' } });
    assert.equal(stoppedRes.statusCode, 200);
    assert.equal(stoppedRes.body.data.accounts.some(a => a.id === acc1.id), false);
    assert.equal(stoppedRes.body.data.accounts.some(a => a.id === acc2.id), true);
});

test('Issue #227 涉及的前后端源码契约完整', () => {
    const root = path.resolve(__dirname, '../..');
    const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

    assert.match(read('core/src/models/store/account-config-archive.ts'), /ACCOUNT_CONFIG_ARCHIVE_TTL_MS/);
    assert.match(read('core/src/models/store/index.ts'), /restoreArchivedAccountConfig/);
    assert.match(read('core/src/models/store/accounts.ts'), /archiveAccountConfig/);
    assert.match(read('core/src/controllers/admin/account-routes.ts'), /\/api\/accounts\/config-export/);
    assert.match(read('web/src/components/settings/AccountSettingsTab.vue'), /导出配置/);
    assert.match(read('web/src/composables/settings/useAccountSettings.ts'), /exportAccountConfigs/);
    assert.match(read('web/src/views/Settings.vue'), /export-configs/);
    assert.match(read('web/src/components/AccountModal.vue'), /configRestored/);
    assert.match(read('web/src/components/WxLoginModal.vue'), /configRestored/);
});
