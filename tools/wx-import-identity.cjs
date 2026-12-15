#!/usr/bin/env node
/**
 * 从自己抓取的官方客户端 HAR 里提取 qq.com 设备身份 Cookie，写入本机身份文件
 * （默认数据目录/data/wx-device-identity.json，已被 .gitignore 忽略，不会入库）。
 *
 * 为什么要导入：pcyyb_oauth / syzs_oauth 回调要求携带官方客户端签发的设备身份
 * （guid / qimei36 / _qimei_* 等），随机生成的身份会被网关判 403 -107。
 * 仓库本身不内置任何人的设备指纹，每个部署实例导入自己的抓包即可。
 *
 * 用法：
 *   node tools/wx-import-identity.cjs <应用宝.har> [手游助手.har ...] [--out <文件>]
 *
 * 抓包方法：用官方应用宝 / 腾讯手游助手客户端打开一次扫码登录页，
 * 开发者工具/抓包工具导出 HAR（只需保留请求 Cookie，不需要登录成功）。
 * 至少提供一份包含该渠道二维码请求（qrconnect）或回调请求 Cookie 的 HAR；
 * 同一份 HAR 同时含两个渠道的 Cookie 时会一次写全。
 */

const fs = require('node:fs');
const path = require('node:path');

const { getDataFile } = require('../core/dist/config/runtime-paths');

const APPSTORE_APPID = 'wxd44977328b36e647';
const GAMEASSIST_APPID = 'wxef99873dbfab493c';

function usage(code = 1) {
    console.error('用法: node tools/wx-import-identity.cjs <官方抓包.har...> [--out <身份文件>]');
    process.exit(code);
}

function parseArgs(argv) {
    const hars = [];
    let out = '';
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--out') {
            out = argv[++i] || '';
        } else if (arg === '-h' || arg === '--help') {
            usage(0);
        } else if (arg.startsWith('--')) {
            console.error(`未知参数: ${arg}`);
            usage();
        } else {
            hars.push(arg);
        }
    }
    if (!hars.length) usage();
    return { hars, out };
}

/** 从请求的 cookies 数组和 Cookie 头里汇总 cookie（后者补齐前者）。 */
function entryCookies(entry) {
    const map = new Map();
    const req = entry.request || {};
    if (Array.isArray(req.cookies)) {
        for (const c of req.cookies) {
            if (c && c.name && c.value !== undefined && c.value !== null && String(c.value) !== '') {
                map.set(String(c.name).toLowerCase(), String(c.value));
            }
        }
    }
    if (Array.isArray(req.headers)) {
        for (const h of req.headers) {
            if (!h || String(h.name).toLowerCase() !== 'cookie') continue;
            for (const part of String(h.value || '').split(';')) {
                const idx = part.indexOf('=');
                if (idx <= 0) continue;
                const name = part.slice(0, idx).trim().toLowerCase();
                const value = part.slice(idx + 1).trim();
                if (name && value && !map.has(name)) map.set(name, value);
            }
        }
    }
    return map;
}

const SHARED_KEYS = {
    guid: 'guid',
    qimei36: 'qimei36',
    _qimei_uuid42: 'qimeiUuid42',
    _qimei_fingerprint: 'qimeiFingerprint',
    _qimei_h38: 'qimeiH38',
};

function collectFromHar(file, found) {
    let har;
    try {
        har = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(`无法读取 HAR: ${file} (${error.message})`);
    }
    const entries = har?.log?.entries;
    if (!Array.isArray(entries)) throw new Error(`HAR 格式异常（缺少 log.entries）: ${file}`);

    for (const entry of entries) {
        const cookies = entryCookies(entry);
        if (!cookies.size) continue;
        const url = String(entry?.request?.url || '');
        const appid = cookies.get('appid') || '';
        const isAppstore = appid === APPSTORE_APPID || /pcyyb_oauth|pc_yyb/.test(url);
        const isGameassist = appid === GAMEASSIST_APPID || /syzs_oauth|syzslogin/.test(url);
        if (!isAppstore && !isGameassist) continue;
        if (!cookies.has('guid') && !cookies.has('qimei36')) continue;

        for (const [cookieName, field] of Object.entries(SHARED_KEYS)) {
            const value = cookies.get(cookieName);
            if (value) found.shared[field] = value;
        }
        if (isAppstore) {
            const clientId = cookies.get('yybclient-id');
            if (clientId) found.appstoreClientId = clientId;
        }
        if (isGameassist) {
            const clientId = cookies.get('yybclient-id');
            if (clientId) found.gameassistClientId = clientId;
            const nutty = cookies.get('nutty_uuid');
            if (nutty) found.nuttyUuid = nutty;
            const pvid = cookies.get('pgv_pvid');
            if (pvid) found.pgvPvid = pvid;
        }
    }
}

const HEX_RE = /^[0-9a-f]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RULES = {
    guid: (v) => v.length === 32 && HEX_RE.test(v),
    qimei36: (v) => v.length === 36 && HEX_RE.test(v),
    qimeiUuid42: (v) => v.length === 42 && HEX_RE.test(v),
    qimeiFingerprint: (v) => v.length === 32 && HEX_RE.test(v),
    qimeiH38: (v) => v.length === 38 && HEX_RE.test(v),
    appstoreClientId: (v) => UUID_RE.test(v),
    gameassistClientId: (v) => UUID_RE.test(v),
    nuttyUuid: (v) => UUID_RE.test(v),
    pgvPvid: (v) => v.length === 16 && HEX_RE.test(v),
};

function main() {
    const { hars, out } = parseArgs(process.argv.slice(2));
    const outFile = out
        ? path.resolve(out)
        : process.env.WX_DEVICE_IDENTITY_FILE
            ? path.resolve(process.env.WX_DEVICE_IDENTITY_FILE)
            : getDataFile('wx-device-identity.json');

    const found = { shared: {}, appstoreClientId: '', gameassistClientId: '', nuttyUuid: '', pgvPvid: '' };
    for (const file of hars) collectFromHar(file, found);

    // 以现有身份为底（保留本次 HAR 未覆盖的字段），否则用随机身份兜底后覆盖。
    let base = {};
    try {
        if (fs.existsSync(outFile)) base = JSON.parse(fs.readFileSync(outFile, 'utf8')) || {};
    } catch {
        base = {};
    }
    if (!Object.keys(base).length) {
        const { getDeviceIdentity, resetDeviceIdentityCache } = require('../core/dist/services/wx-login/channels/device-identity');
        process.env.WX_DEVICE_IDENTITY_FILE = outFile;
        resetDeviceIdentityCache();
        base = { ...getDeviceIdentity() };
    }

    const next = {
        ...base,
        ...found.shared,
        appstoreClientId: found.appstoreClientId || base.appstoreClientId || '',
        gameassistClientId: found.gameassistClientId || base.gameassistClientId || '',
        nuttyUuid: found.nuttyUuid || base.nuttyUuid || '',
        pgvPvid: found.pgvPvid || base.pgvPvid || '',
    };

    const missing = [];
    for (const [field, check] of Object.entries(RULES)) {
        if (typeof next[field] !== 'string' || !check(next[field])) missing.push(field);
    }
    if (missing.length) {
        console.error(`设备身份不完整，缺少或格式不符字段: ${missing.join(', ')}`);
        console.error('请补充包含对应渠道扫码请求的 HAR（应用宝与手游助手各一份），或检查抓包是否带完整 Cookie。');
        process.exit(1);
    }

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    console.log('已写入设备身份文件:', outFile);
    console.log('字段: 已导入 guid/qimei 指纹与两个渠道客户端标识（值不在此处打印）');
    if (!found.appstoreClientId) console.warn('注意：未发现应用宝客户端标识（yyb-client-id），应用宝渠道可能不可用。');
    if (!found.gameassistClientId) console.warn('注意：未发现手游助手客户端标识（yyb-client-id），手游助手渠道可能不可用。');
}

main();