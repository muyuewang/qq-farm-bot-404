/*
 * 从 CDN 的 extraRes bundle 里下载宠物旅行（川蜀纪行）用到的图片素材，
 * 落到 web/public/activity-assets/chuanshu/ 下，供前端直接按路径引用。
 *
 * Usage: node tools/download-travel-assets.js [--bundleVers 50183] [--dry]
 *
 * 背景：ItemInfo / TravelCity / DogCfg 里的 icon_res 都是 cocos 资源路径
 * （gui/texture/petdog/petTravel/...），图片实体在 extraRes 的 native 目录里。
 * 路径 → uuid 用 manifest.paths 的索引对应 manifest.uuids，hash 在 versions.native
 * 的「index/hash 成对」扁平数组里 —— 不是按索引直接取值，这点和在线的 config 下载工具一致。
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const SERVER = 'https://cdn-resource.nqf.qq.com/release/';
const BUNDLE = 'extraRes';
const BUNDLE_VERS = process.env.EXTRA_RES_VERS || '50183';
const OUT_DIR = path.resolve(__dirname, '../web/public/activity-assets/chuanshu');

/** 只下这些目录下的图；/texture、/spriteFrame 之类的子资源跳过。 */
const WANTED_DIRS = [
    'petTravelIcon',
    'petTravelDogIcon',
    'petTravelMap',
    'petTravelCards',
    'petTravelLv',
    'petTravelCityDetail',
    'petTravelLetter',
    'petTravelRecord',
    // 旅行纪念 · 文创藏品（ItemInfo type35，730011~730016）
    'collectIcon',
];

/** 不在 WANTED_DIRS 里、但要单独补的名字（gui/texture/icon/... 太杂，按名字白名单）。 */
const EXTRA_NAMES = ['icon_petTravel_cardChip'];

const dry = process.argv.includes('--dry');

function decodeCocosUuid(value) {
    const uuid = String(value || '');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) return uuid.toLowerCase();
    if (!/^[A-Za-z0-9+/]{22}$/.test(uuid)) throw new Error(`不支持的 Cocos UUID: ${uuid}`);
    let hex = uuid.slice(0, 2);
    for (let i = 2; i < 22; i += 2) {
        const left = BASE64_ALPHABET.indexOf(uuid[i]);
        const right = BASE64_ALPHABET.indexOf(uuid[i + 1]);
        hex += (left >> 2).toString(16);
        hex += (((left & 3) << 2) | (right >> 4)).toString(16);
        hex += (right & 15).toString(16);
    }
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function pairMap(values) {
    const map = new Map();
    if (!Array.isArray(values)) return map;
    for (let i = 0; i < values.length; i += 2) map.set(Number(values[i]), String(values[i + 1] || ''));
    return map;
}

function fetchBuffer(url) {
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`HTTP ${res.statusCode} ${url}`));
                return;
            }
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks)));
        }).on('error', reject);
    });
}

async function main() {
    const manifest = JSON.parse((await fetchBuffer(`${SERVER}remote/${BUNDLE}/config.${BUNDLE_VERS}.json`)).toString());
    const nativeVersions = pairMap(manifest.versions && manifest.versions.native);

    const targets = [];
    for (const [rawIndex, entry] of Object.entries(manifest.paths || {})) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const resourcePath = entry[0];
        const segments = resourcePath.split('/');
        // .../<dir>/<name>，只要叶子资源本身
        const dir = segments[segments.length - 2];
        const name = segments[segments.length - 1];
        if (!WANTED_DIRS.includes(dir) && !EXTRA_NAMES.includes(name)) continue;
        // collectIcon / icon 这类公共图集只留本次用到的几组，避免把整套 gui 图都拉下来：
        // 川蜀纪行文创藏品 = gui/texture/collectIcon/icon_collect_6_1 … 6_6（ItemInfo 730011~730016）
        if (dir === 'collectIcon' && !/^icon_collect_6_[1-6]$/.test(name)) continue;
        if (segments.length < 3) continue;
        const index = Number(rawIndex);
        const compressed = manifest.uuids[index];
        const hash = nativeVersions.get(index);
        if (!compressed || !hash) continue;
        targets.push({
            dir,
            name: segments[segments.length - 1],
            url: `${SERVER}remote/${BUNDLE}/native/${decodeCocosUuid(compressed).slice(0, 2)}/${decodeCocosUuid(compressed)}.${hash}.png`,
        });
    }

    console.log(`命中 ${targets.length} 张图片（${BUNDLE}.${BUNDLE_VERS}）`);
    if (dry) {
        for (const target of targets.slice(0, 10)) console.log(`  ${target.dir}/${target.name}`);
        return;
    }

    let saved = 0;
    let skipped = 0;
    let bytes = 0;
    const index = [];
    for (const target of targets) {
        const dirPath = path.join(OUT_DIR, target.dir);
        const filePath = path.join(dirPath, `${target.name}.png`);
        index.push({ dir: target.dir, name: target.name, file: `${target.dir}/${target.name}.png` });
        if (fs.existsSync(filePath)) {
            skipped += 1;
            continue;
        }
        fs.mkdirSync(dirPath, { recursive: true });
        try {
            const buffer = await fetchBuffer(target.url);
            fs.writeFileSync(filePath, buffer);
            saved += 1;
            bytes += buffer.length;
        }
        catch (error) {
            console.error(`  失败 ${target.dir}/${target.name}: ${error.message}`);
        }
    }
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(index.sort((a, b) => a.file.localeCompare(b.file)), null, 1)}\n`);
    console.log(`下载 ${saved} 张，跳过 ${skipped} 张，新增 ${(bytes / 1024).toFixed(0)} KB → ${path.relative(process.cwd(), OUT_DIR)}`);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
