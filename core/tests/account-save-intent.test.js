const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
function readRepoFile(relative) {
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

// core/src/services/account-save-intent.ts
const {
    resolveAccountSaveIntent,
    resolveAccountIdentity,
    isSameAccountIdentity,
} = require('../dist/services/account-save-intent');

test('显式账号 id 才进入更新分支', () => {
    const intent = resolveAccountSaveIntent({
        requestedId: ' 2 ',
        requestedName: 'Mo_Rijiu',
        accounts: [{ id: '1', name: 'Mo_Rijiu', platform: 'qq', uin: '10001' }],
    });
    assert.equal(intent.isUpdate, true);
    assert.equal(intent.updateId, '2');
    assert.equal(intent.match, 'id');
    assert.equal(intent.duplicateName, true);
});

test('同名备注身份不同：一律新建账号，不静默覆盖', () => {
    const accounts = [
        { id: '1', name: 'Mo_Rijiu', platform: 'wx', openid: 'openid-A' },
        { id: '2', name: 'Mo_Rijiu', platform: 'qq', uin: '10002' },
    ];
    const intent = resolveAccountSaveIntent({
        requestedName: 'Mo_Rijiu',
        accounts,
        identity: { platform: 'wx', openid: 'openid-B' },
    });
    assert.equal(intent.isUpdate, false);
    assert.equal(intent.match, 'none');
    assert.equal(intent.duplicateName, true);
});

test('平台 + openid 命中已有账号时按重新登录更新凭据', () => {
    const accounts = [
        { id: '7', name: '大号', platform: 'wx', openid: 'openid-A' },
        { id: '8', name: '小号', platform: 'wx', openid: 'openid-B' },
    ];
    const intent = resolveAccountSaveIntent({
        requestedName: '扫码自动命名',
        accounts,
        identity: { platform: 'wx', openid: 'openid-B' },
    });
    assert.equal(intent.isUpdate, true);
    assert.equal(intent.updateId, '8');
    assert.equal(intent.match, 'identity');
});

test('平台不同即使 openid 相同也不匹配', () => {
    const accounts = [{ id: '7', name: '大号', platform: 'qq', openid: 'openid-A' }];
    const intent = resolveAccountSaveIntent({
        requestedName: '微信号',
        accounts,
        identity: { platform: 'wx', openid: 'openid-A' },
    });
    assert.equal(intent.isUpdate, false);
    assert.equal(intent.match, 'none');
});

test('gid 优先作为身份键，uin 仅在同一平台内比较', () => {
    const accounts = [
        { id: '3', name: '农场号', platform: 'qq', gid: '9001', uin: '10001' },
        { id: '4', name: '另一个', platform: 'wx', uin: '10001' },
    ];
    const byGid = resolveAccountSaveIntent({
        requestedName: '农场号',
        accounts,
        identity: { platform: 'qq', gid: '9001' },
    });
    assert.equal(byGid.match, 'identity');
    assert.equal(byGid.updateId, '3');

    const byUin = resolveAccountSaveIntent({
        requestedName: '农场号',
        accounts,
        identity: { platform: 'wx', uin: '10001' },
    });
    assert.equal(byUin.match, 'identity');
    assert.equal(byUin.updateId, '4');
});

test('身份可由存储层外部补充（微信凭据库里的 openid）', () => {
    const accounts = [
        { id: '5', name: '老账号', platform: 'wx' },
        { id: '6', name: '别的账号', platform: 'wx' },
    ];
    const credentialOpenid = { '5': 'openid-old', '6': 'openid-other' };
    const identityOf = account => ({
        platform: account.platform,
        openid: credentialOpenid[account.id] || '',
    });
    const intent = resolveAccountSaveIntent({
        requestedName: '老账号',
        accounts,
        identity: { platform: 'wx', openid: 'openid-old' },
        identityOf,
    });
    assert.equal(intent.match, 'identity');
    assert.equal(intent.updateId, '5');
});

test('没有稳定身份时即使备注同名也新建账号', () => {
    const accounts = [{ id: '1', name: 'Mo_Rijiu', platform: 'qq', uin: '10001' }];
    const intent = resolveAccountSaveIntent({
        requestedName: 'Mo_Rijiu',
        accounts,
        identity: { platform: 'qq' },
    });
    assert.equal(intent.isUpdate, false);
    assert.equal(intent.duplicateName, true);
    assert.equal(intent.identity.gid, '');
    assert.equal(intent.identity.openid, '');
});

test('身份归一化忽略空值与无效占位', () => {
    assert.equal(resolveAccountIdentity({ platform: 'WX', openid: '  ' }), null);
    assert.equal(resolveAccountIdentity({ platform: '', gid: '0' }), null);
    assert.equal(isSameAccountIdentity(
        { platform: 'wx', openid: 'a' },
        { platform: 'WX', openid: 'a' },
    ), true);
    assert.equal(isSameAccountIdentity(
        { platform: 'wx', openid: 'a' },
        { platform: 'wx', openid: 'b' },
    ), false);
});

test('账号路由使用身份判重，不再按备注名匹配账号', () => {
    const intentSource = readRepoFile('core/src/services/account-save-intent.ts');
    assert.match(intentSource, /备注名是用户可重复填写的展示字段/);
    assert.match(intentSource, /export function resolveAccountIdentity/);
    assert.match(intentSource, /export function isSameAccountIdentity/);
    const source = readRepoFile('core/src/controllers/admin/account-routes.ts');
    assert.match(source, /resolveAccountSaveIntent\(/);
    assert.match(source, /peekWxCredentialOpenid\(body\.code\)/);
    assert.match(source, /identityOf/);
    assert.match(source, /relogin: saveIntent\.match === 'identity'/);
    assert.doesNotMatch(source, /remarkMatchedAccount|isRemarkRelogin/);
});

test('QQ 扫码链路透传 uin，供后端按 platform + uin 判重', () => {
    const service = readRepoFile('core/src/services/qq-login/service.ts');
    assert.match(service, /uin\?: string/);
    assert.match(service, /data\?\.uin/);
    const routes = readRepoFile('core/src/controllers/admin/qq-login-routes.ts');
    assert.match(routes, /uin: result\.uin/);
});

test('账号存储持久化身份字段，旧账号保持原样', () => {
    const store = readRepoFile('core/src/models/store/accounts.ts');
    assert.match(store, /'openid', 'gid'/);
    assert.match(store, /if \(openid\) account\.openid = openid/);
    assert.match(store, /if \(gid\) account\.gid = gid/);
    const types = readRepoFile('core/src/types/account.ts');
    assert.match(types, /openid\?: string/);
    assert.match(types, /gid\?: string/);
});

test('前端扫码弹窗按后端身份匹配结果给出提示', () => {
    const modal = readRepoFile('web/src/components/AccountModal.vue');
    assert.match(modal, /res\.data\.relogin/);
    assert.match(modal, /已存在同名备注，已按新账号创建/);
    assert.match(modal, /uin/);
    const wxModal = readRepoFile('web/src/components/WxLoginModal.vue');
    assert.match(wxModal, /saved\?\.relogin/);
});
