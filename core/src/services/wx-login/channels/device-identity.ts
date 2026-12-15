export {};

/**
 * 官方客户端（应用宝 / 腾讯手游助手）的 qq.com 设备身份 Cookie。
 *
 * 2026-12-15 抓包验证：pcyyb_oauth / syzs_oauth 回调除了微信 code 外，还必须携带
 * 客户端在 qrconnect 前就已存在的整套 qq.com Cookie（yybClient-id / guid /
 * qimei36 / _qimei_* 等）。缺这套身份时同一 code 会被网关判 403 -107 RC_NO_AUTH_ERR；
 * 随机生成的 guid 同样通不过。
 *
 * 这些字段本身就是设备指纹，仓库里不内置任何真实值：
 * - 正常路径：用 tools/wx-import-identity.cjs 从本机自己抓的官方客户端 HAR 导入，
 *   落到数据目录（core/data/wx-device-identity.json，已在 .gitignore 中，不入库）；
 * - 没有导入时：为本机随机生成一份并落盘，保证同一安装始终复用同一身份。
 * 可用环境变量 WX_DEVICE_IDENTITY_FILE 指定其他路径。
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { getDataFile } = require('../../../config/runtime-paths');

export const QQ_COOKIE_DOMAIN = 'qq.com';

const IDENTITY_FILE_NAME = 'wx-device-identity.json';

export interface DeviceIdentity {
    /** 设备 guid（32 位小写十六进制）：同时是应用宝 OAuth 的 state 与 Cookie 里的 guid。 */
    guid: string;
    qimei36: string;
    qimeiUuid42: string;
    qimeiFingerprint: string;
    qimeiH38: string;
    /** 应用宝客户端实例 ID（UUID）。 */
    appstoreClientId: string;
    /** 手游助手客户端实例 ID（UUID）。 */
    gameassistClientId: string;
    /** 手游助手附带的设备实例标识。 */
    nuttyUuid: string;
    pgvPvid: string;
}

const HEX_RE = /^[0-9a-f]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function randomHex(length: number): string {
    return randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
}

function generateIdentity(): DeviceIdentity {
    return {
        guid: randomHex(32),
        qimei36: randomHex(36),
        qimeiUuid42: randomHex(42),
        qimeiFingerprint: randomHex(32),
        qimeiH38: randomHex(38),
        appstoreClientId: randomUUID(),
        gameassistClientId: randomUUID(),
        nuttyUuid: randomUUID(),
        pgvPvid: randomHex(16),
    };
}

function isValidIdentity(value: any): value is DeviceIdentity {
    if (!value || typeof value !== 'object') return false;
    return (
        typeof value.guid === 'string' && value.guid.length === 32 && HEX_RE.test(value.guid) &&
        typeof value.qimei36 === 'string' && value.qimei36.length === 36 && HEX_RE.test(value.qimei36) &&
        typeof value.qimeiUuid42 === 'string' && value.qimeiUuid42.length === 42 && HEX_RE.test(value.qimeiUuid42) &&
        typeof value.qimeiFingerprint === 'string' && value.qimeiFingerprint.length === 32 && HEX_RE.test(value.qimeiFingerprint) &&
        typeof value.qimeiH38 === 'string' && value.qimeiH38.length === 38 && HEX_RE.test(value.qimeiH38) &&
        typeof value.appstoreClientId === 'string' && UUID_RE.test(value.appstoreClientId) &&
        typeof value.gameassistClientId === 'string' && UUID_RE.test(value.gameassistClientId) &&
        typeof value.nuttyUuid === 'string' && UUID_RE.test(value.nuttyUuid) &&
        typeof value.pgvPvid === 'string' && value.pgvPvid.length === 16 && HEX_RE.test(value.pgvPvid)
    );
}

let cachedPath = '';
let cachedIdentity: DeviceIdentity | null = null;

function identityFilePath(): string {
    return process.env.WX_DEVICE_IDENTITY_FILE
        ? path.resolve(process.env.WX_DEVICE_IDENTITY_FILE)
        : getDataFile(IDENTITY_FILE_NAME);
}

/** 是否已有本机导入 / 生成的身份文件（界面与诊断用，不读取内容）。 */
export function hasDeviceIdentity(): boolean {
    try {
        return isValidIdentity(JSON.parse(fs.readFileSync(identityFilePath(), 'utf8')));
    } catch {
        return false;
    }
}

/** 只暴露身份文件的来源与是否存在，绝不返回指纹内容。 */
export function describeDeviceIdentity(): { file: string; present: boolean } {
    return { file: identityFilePath(), present: hasDeviceIdentity() };
}

/**
 * 读取（或首次生成并落盘）本安装的设备身份。
 * 文件损坏 / 字段缺失时重新生成，避免把不完整身份发到网关。
 */
export function getDeviceIdentity(): DeviceIdentity {
    const file = identityFilePath();
    if (cachedIdentity && cachedPath === file) return cachedIdentity;

    let identity: DeviceIdentity | null = null;
    try {
        if (fs.existsSync(file)) {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (isValidIdentity(parsed)) identity = parsed;
        }
    } catch {
        identity = null;
    }

    if (!identity) {
        identity = generateIdentity();
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
        } catch (error: any) {
            console.warn('[wx-login-diag] device_identity persist failed', String(error?.message || error).slice(0, 160));
        }
    }

    cachedPath = file;
    cachedIdentity = identity;
    return identity;
}

/** 清空进程内缓存：测试或替换身份文件后重新加载。 */
export function resetDeviceIdentityCache(): void {
    cachedPath = '';
    cachedIdentity = null;
}

export function getDeviceGuid(): string {
    return getDeviceIdentity().guid;
}

/** 应用宝桌面客户端 Cookie（值来自本机身份文件，不随仓库分发）。 */
export function getAppstoreDeviceCookies(): Record<string, string> {
    const identity = getDeviceIdentity();
    return {
        'yybClient-id': identity.appstoreClientId,
        guid: identity.guid,
        qimei36: identity.qimei36,
        _qimei_uuid42: identity.qimeiUuid42,
        _qimei_fingerprint: identity.qimeiFingerprint,
        _qimei_q36: '',
        _qimei_h38: identity.qimeiH38,
        pkgname: '',
        from_channel: '',
        appid: 'wxd44977328b36e647',
        login_from: 'platform_login',
        login_method: 'fast_login',
        channel: '2700200113',
        wx_sdk_version: '1.0.0.0',
        androws_version: '5.10.8100.6910',
        logintype: '',
        openid: '',
        refreshtoken: '',
        nickname: '',
        head_img_url: '',
        scope: '',
    };
}

/** 腾讯手游助手客户端 Cookie（值来自本机身份文件，不随仓库分发）。 */
export function getGameassistDeviceCookies(): Record<string, string> {
    const identity = getDeviceIdentity();
    return {
        'yybClient-id': identity.gameassistClientId,
        guid: identity.guid,
        qimei36: identity.qimei36,
        nutty_uuid: identity.nuttyUuid,
        pgv_pvid: identity.pgvPvid,
        appid: 'wxef99873dbfab493c',
        syzs_prefix: '',
        login_from: 'platform_login',
        login_method: 'fast_login',
        pkgname: '',
        from_channel: '',
        channel: '700207455',
        wx_sdk_version: '1.0.0.0',
        androws_version: '6.10.7110.578',
        logintype: '',
        openid: '',
        refreshtoken: '',
        nickname: '',
        head_img_url: '',
        scope: '',
    };
}

/**
 * 把设备身份 Cookie 写进扫码会话的 CookieJar（.qq.com 作用域）。
 * open.weixin.qq.com 与 yybadaccess.3g.qq.com 都会自动带上，和官方客户端一致。
 */
export function seedDeviceCookies(
    jar: { set(host: string, name: string, value: string, domain?: string | null): void },
    cookies: Record<string, string>,
): void {
    for (const [name, value] of Object.entries(cookies)) {
        jar.set(QQ_COOKIE_DOMAIN, name, value, QQ_COOKIE_DOMAIN);
    }
}