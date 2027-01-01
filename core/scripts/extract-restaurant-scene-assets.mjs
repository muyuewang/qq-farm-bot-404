#!/usr/bin/env node
/**
 * 离线提取好友餐厅动态场景所需的 Spine 3.8 骨骼、静态场景贴图与气泡文案。
 *
 * 用法（默认离线模式，纯 Node.js 零外部依赖，不访问外网）：
 *   node core/scripts/extract-restaurant-scene-assets.mjs
 *   node core/scripts/extract-restaurant-scene-assets.mjs --refs-dir .gemini-task/refs --analysis-dir .gemini-task/analysis
 *   node core/scripts/extract-restaurant-scene-assets.mjs --format webp --python /path/to/python3
 *
 * 依赖：
 *   - Node.js 22+
 *   - web/src/vendor/spine3.8/spine38.esm.js（离线加载 .skel 读取真实 skins 与 animations）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
    const args = {
        refsDir: path.join(REPO_ROOT, '.gemini-task', 'refs'),
        analysisDir: path.join(REPO_ROOT, '.gemini-task', 'analysis'),
        assetsDir: path.join(REPO_ROOT, 'web', 'public', 'restaurant-assets'),
        bubbleOut: path.join(REPO_ROOT, 'web', 'src', 'data', 'restaurantBubbleLines.json'),
        format: 'png',
        pythonBin: '',
    };
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        const next = argv[i + 1];
        if ((key === '--refs-dir' || key === '--source') && next) {
            args.refsDir = path.resolve(REPO_ROOT, next);
            i++;
        } else if (key === '--analysis-dir' && next) {
            args.analysisDir = path.resolve(REPO_ROOT, next);
            i++;
        } else if (key === '--out-dir' && next) {
            args.assetsDir = path.resolve(REPO_ROOT, next);
            i++;
        } else if (key === '--format' && next) {
            args.format = next === 'webp' ? 'webp' : 'png';
            i++;
        } else if (key === '--python' && next) {
            args.pythonBin = next;
            i++;
        }
    }
    return args;
}

const CORE_SPINE_ROLES = [
    // 主角（男女）
    'main_characterM',
    'main_characterF',
    // 员工（厨师/炒锅前景/服务员/保安）
    'chefM_001',
    'chefM_002',
    'chef_onlywok',
    'waiterF_001',
    'waiterF_002',
    'guardM_001',
    // 顾客 12 套
    'customerF_001',
    'customerF_002',
    'customerF_003',
    'customerF_004',
    'customerF_005',
    'customerF_006',
    'customerM_001',
    'customerM_002',
    'customerM_003',
    'customerM_004',
    'customerM_005',
    'customerM_006',
    // 社交花篮
    'flowerbasket_20001',
    'flowerbasket_20002',
    'flowerbasket_effect',
];

const STATIC_SCENE_MAPPING = [
    { key: 'wallTop', cocosPath: 'map/deco/ceiling/wall_top_0001', baseName: 'wall-top' },
    { key: 'baseboardShang', cocosPath: 'map/deco/baseboard/shang_mubian', baseName: 'baseboard-shang' },
    { key: 'baseboardXia', cocosPath: 'map/deco/baseboard/xia_mubian', baseName: 'baseboard-xia' },
    { key: 'baseboardDeco', cocosPath: 'map/deco/baseboard/deco_0010', baseName: 'baseboard-deco' },
    { key: 'baseboardEndCap', cocosPath: 'map/deco/baseboard/baseboard_end_cap', baseName: 'baseboard-end-cap' },
    { key: 'doorHole', cocosPath: 'map/doorMask/door_hole', baseName: 'door-hole' },
    { key: 'doorHoleArch', cocosPath: 'map/doorMask/door_hole_arch', baseName: 'door-hole-arch' },
    { key: 'shadow1x1', cocosPath: 'map/furnitureShadow/1x1', baseName: 'shadow-1x1' },
    { key: 'shadow1x1Yuan', cocosPath: 'map/furnitureShadow/1x1_yuan', baseName: 'shadow-1x1-yuan' },
    { key: 'shadowDiban', cocosPath: 'map/furnitureShadow/diban', baseName: 'shadow-diban' },
    { key: 'shadowQiangmian', cocosPath: 'map/furnitureShadow/qiangmian', baseName: 'shadow-qiangmian' },
    { key: 'shadowPlate', cocosPath: 'map/furnitureShadow/plate_shadow', baseName: 'shadow-plate' },
];

function sha256Buffer(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function fileInfo(absPath, relPath) {
    const buf = fs.readFileSync(absPath);
    return {
        path: relPath,
        bytes: buf.length,
        sha256: sha256Buffer(buf),
    };
}

function readPngDimensions(filePath) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const header = Buffer.alloc(24);
        fs.readSync(fd, header, 0, 24, 0);
        // PNG signature + IHDR width/height at offset 16..24
        if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47) {
            return {
                width: header.readUInt32BE(16),
                height: header.readUInt32BE(20),
            };
        }
        return { width: 0, height: 0 };
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 从离线官方垃圾素材目录（refs/rst-trash-official/）核验并提取 6 种垃圾贴图 + 1 张扫把贴图。
 *
 * 官方 Cocos SpriteFrame 精确裁切公式（供将来从官方 bundle 的 rubbish-atlas.png + sf-pack.json 重提时复现）：
 *   1. 读取 sf-pack.json 的 pack[5] 中每项 item[0][0]（含 name, rect{x,y,width,height}, rotated, originalSize, offset）。
 *   2. 若 rotated === false：从 rubbish-atlas.png 裁切 (x, y, x + width, y + height)。
 *   3. 若 rotated === true：从 rubbish-atlas.png 裁切 (x, y, x + height, y + width)（宽高交换），
 *      然后逆时针旋转 90°（等价于 Pillow 的 Image.Transpose.ROTATE_90）。
 *   4. 新建尺寸为 (ow, oh) = (originalSize.width, originalSize.height) 的 RGBA 透明画布，
 *      将裁切后的小图贴到左上角 px = Math.round((ow - width) / 2 + offset.x)，
 *      py = Math.round((oh - height) / 2 - offset.y)，保持官方 pivot/offset。
 *
 * 本函数在纯 Node.js 离线环境下先校验 rubbish-atlas.png、sf-pack.json 与 pre-cropped/*.png 的 sha256 与尺寸，
 * 校验全部通过后再拷贝到 web/public/restaurant-assets/scene/。
 */
function extractOfficialRubbishAssets(refsDir, sceneOutDir, trashConfigPath, dimById) {
    const officialDir = path.join(refsDir, 'rst-trash-official');
    const metaPath = path.join(officialDir, 'trash-source-meta.json');
    if (!fs.existsSync(metaPath)) {
        throw new Error(`Missing official trash metadata at ${metaPath}`);
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

    // 1. 校验官方图集 rubbish-atlas.png
    const atlasPath = path.join(officialDir, meta.atlas.file);
    if (!fs.existsSync(atlasPath)) {
        throw new Error(`Missing official rubbish atlas at ${atlasPath}`);
    }
    const atlasBuf = fs.readFileSync(atlasPath);
    if (atlasBuf.length !== meta.atlas.bytes) {
        throw new Error(`Atlas bytes mismatch: expected ${meta.atlas.bytes}, got ${atlasBuf.length}`);
    }
    const atlasSha = sha256Buffer(atlasBuf);
    if (atlasSha !== meta.atlas.sha256) {
        throw new Error(`Atlas sha256 mismatch: expected ${meta.atlas.sha256}, got ${atlasSha}`);
    }
    const atlasDims = readPngDimensions(atlasPath);
    if (atlasDims.width !== meta.atlas.width || atlasDims.height !== meta.atlas.height) {
        throw new Error(`Atlas dimensions mismatch: expected ${meta.atlas.width}x${meta.atlas.height}, got ${atlasDims.width}x${atlasDims.height}`);
    }

    // 2. 校验官方 SpriteFrame pack sf-pack.json
    const sfPackPath = path.join(officialDir, meta.sfPack.file);
    if (!fs.existsSync(sfPackPath)) {
        throw new Error(`Missing official sf-pack.json at ${sfPackPath}`);
    }
    const sfPackBuf = fs.readFileSync(sfPackPath);
    const sfPackSha = sha256Buffer(sfPackBuf);
    if (sfPackSha !== meta.sfPack.sha256) {
        throw new Error(`sf-pack.json sha256 mismatch: expected ${meta.sfPack.sha256}, got ${sfPackSha}`);
    }
    const sfPackJson = JSON.parse(sfPackBuf.toString('utf8'));
    const sfNames = new Set(
        (Array.isArray(sfPackJson?.[5]) ? sfPackJson[5] : [])
            .map(entry => entry?.[0]?.[0]?.name)
            .filter(Boolean),
    );

    // 读取 RSTRestaurantTrash.json 交叉校验 trashId -> icon_res
    const trashIconById = new Map();
    if (fs.existsSync(trashConfigPath)) {
        const rows = JSON.parse(fs.readFileSync(trashConfigPath, 'utf8'));
        for (const row of rows) {
            trashIconById.set(Number(row.id), String(row.icon_res || ''));
        }
    }

    // 3. 校验每张 pre-cropped PNG 并拷贝到输出目录
    const results = [];
    for (const sprite of meta.sprites) {
        if (!sfNames.has(sprite.name)) {
            throw new Error(`SpriteFrame "${sprite.name}" not found in sf-pack.json`);
        }
        const srcFile = path.join(officialDir, sprite.file);
        if (!fs.existsSync(srcFile)) {
            throw new Error(`Missing pre-cropped official sprite at ${srcFile}`);
        }
        const buf = fs.readFileSync(srcFile);
        if (buf.length !== sprite.bytes) {
            throw new Error(`Sprite ${sprite.file} bytes mismatch: expected ${sprite.bytes}, got ${buf.length}`);
        }
        const actualSha = sha256Buffer(buf);
        if (actualSha !== sprite.sha256) {
            throw new Error(`Sprite ${sprite.file} sha256 mismatch: expected ${sprite.sha256}, got ${actualSha}`);
        }
        const dims = readPngDimensions(srcFile);
        if (dims.width !== sprite.width || dims.height !== sprite.height) {
            throw new Error(`Sprite ${sprite.file} dimensions mismatch: expected ${sprite.width}x${sprite.height}, got ${dims.width}x${dims.height}`);
        }

        const isTrash = sprite.trashId !== null && sprite.trashId !== undefined;
        const key = isTrash ? `trash:${sprite.trashId}` : 'broom';
        if (isTrash && trashIconById.has(Number(sprite.trashId))) {
            const expectedPath = trashIconById.get(Number(sprite.trashId));
            if (expectedPath && expectedPath !== sprite.cocosPath) {
                throw new Error(`Trash #${sprite.trashId} cocosPath mismatch: config="${expectedPath}" vs meta="${sprite.cocosPath}"`);
            }
        }

        const outName = path.basename(sprite.file);
        const dstFile = path.join(sceneOutDir, outName);
        fs.copyFileSync(srcFile, dstFile);
        dimById.set(key, dims);

        results.push({
            key,
            ...(isTrash ? { trashId: Number(sprite.trashId) } : {}),
            cocosPath: String(sprite.cocosPath || ''),
            sourceUrl: String(sprite.sourceUrl || meta.atlas.url || ''),
            packUrl: String(sprite.packUrl || meta.sfPack.url || ''),
            outName,
            dstFile,
        });
    }
    return results;
}

function convertPngToWebpWithPython(pythonBin, jobs) {
    const pyScript = `
import json, sys
from PIL import Image
jobs = json.loads(sys.stdin.read())
res = []
for j in jobs:
    im = Image.open(j["src"]).convert("RGBA")
    w, h = im.size
    im.save(j["dst"], "WEBP", quality=j.get("quality", 85), method=6)
    chk = Image.open(j["dst"])
    assert chk.size == (w, h)
    res.append({"id": j["id"], "width": w, "height": h})
print(json.dumps(res))
`;
    const out = execFileSync(pythonBin, ['-c', pyScript], {
        input: JSON.stringify(jobs),
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
    });
    return JSON.parse(out);
}

async function inspectSpineBinary(spine, skelPath, atlasPath) {
    class StubTexture extends spine.Texture {
        constructor() { super({}); }
        setFilters() {}
        setWraps() {}
        dispose() {}
    }
    class LenientAtlasAttachmentLoader extends spine.AtlasAttachmentLoader {
        constructor(atlas) {
            super(atlas);
            this._atlas = atlas;
        }
        newRegionAttachment(skin, name, regionPath) {
            const region = this._atlas.findRegion(regionPath);
            if (!region) {
                const dummy = new spine.RegionAttachment(name);
                const page = this._atlas.pages[0];
                const fallbackRegion = new spine.TextureAtlasRegion();
                fallbackRegion.page = page;
                fallbackRegion.texture = page?.texture;
                fallbackRegion.width = 0;
                fallbackRegion.height = 0;
                fallbackRegion.originalWidth = 0;
                fallbackRegion.originalHeight = 0;
                dummy.setRegion(fallbackRegion);
                return dummy;
            }
            return super.newRegionAttachment(skin, name, regionPath);
        }
        newMeshAttachment(skin, name, regionPath) {
            const region = this._atlas.findRegion(regionPath);
            if (!region) {
                const dummy = new spine.MeshAttachment(name);
                const page = this._atlas.pages[0];
                const fallbackRegion = new spine.TextureAtlasRegion();
                fallbackRegion.page = page;
                fallbackRegion.texture = page?.texture;
                fallbackRegion.width = 0;
                fallbackRegion.height = 0;
                fallbackRegion.originalWidth = 0;
                fallbackRegion.originalHeight = 0;
                dummy.region = fallbackRegion;
                return dummy;
            }
            return super.newMeshAttachment(skin, name, regionPath);
        }
    }
    const atlasText = fs.readFileSync(atlasPath, 'utf8');
    const atlas = new spine.TextureAtlas(atlasText, () => new StubTexture());
    const loader = new LenientAtlasAttachmentLoader(atlas);
    const binary = new spine.SkeletonBinary(loader);
    const skelBuf = fs.readFileSync(skelPath);
    // Node.js 小文件 Buffer 共享内存池（byteOffset 可能非 0），必须拷贝出独立 ArrayBuffer
    const skelBytes = new Uint8Array(skelBuf.length);
    skelBytes.set(skelBuf);
    const skeletonData = binary.readSkeletonData(skelBytes);
    return {
        version: String(skeletonData.version || '3.8.99'),
        skins: skeletonData.skins.map(s => s.name),
        animations: skeletonData.animations.map(a => a.name),
    };
}

function buildBubbleLines(analysisDir, outPath) {
    const srcPath = path.join(analysisDir, 'rstconfig_decoded', 'RSTBubbleText.json');
    if (!fs.existsSync(srcPath)) {
        throw new Error(`Missing RSTBubbleText.json at ${srcPath}`);
    }
    const rows = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
    const groups = {
        owner: [],
        chef: [],
        waiter: [],
        guard: [],
        learner: [],
        customer: [],
        passerby: [],
        common: [],
    };
    const seen = Object.fromEntries(Object.keys(groups).map(k => [k, new Set()]));
    const pushLine = (group, text) => {
        const clean = String(text || '').trim();
        if (!clean || clean.startsWith('[RST_icon_bubble')) return;
        if (seen[group].has(clean)) return;
        seen[group].add(clean);
        groups[group].push(clean);
    };

    for (const row of rows) {
        if (row.enabled === false) continue;
        const roleType = String(row.role_type || '');
        const scene = String(row.scene || '');
        const text = String(row.text || '');
        if (roleType === '店主') {
            if (scene === '待机' || scene === '好友来访' || scene === '打扫卫生' || scene === '大量金币进帐') {
                pushLine('owner', text);
            }
        } else if (roleType === '厨师') {
            if (scene === '做菜中' || scene === '菜品出锅' || scene === '待机') {
                pushLine('chef', text);
            }
        } else if (roleType === '服务员') {
            if (scene === '上菜' || scene === '欢迎光临' || scene === '忙碌' || scene === '待机') {
                pushLine('waiter', text);
            }
        } else if (roleType === '保安') {
            pushLine('guard', text);
        } else if (roleType === '偷师者') {
            if (scene === '偷学中') pushLine('learner', text);
        } else if (roleType === '顾客') {
            if (scene === '店外经过') {
                pushLine('passerby', text);
            } else if (scene === '进店' || scene === '进餐中' || scene === '等上菜' || scene === '离店') {
                pushLine('customer', text);
            }
        } else {
            pushLine('common', text);
        }
    }

    const MAX_PER_GROUP = {
        owner: 18,
        chef: 24,
        waiter: 24,
        guard: 10,
        learner: 10,
        customer: 40,
        passerby: 24,
        common: 12,
    };
    const trimmed = {};
    for (const [k, list] of Object.entries(groups)) {
        trimmed[k] = list.slice(0, MAX_PER_GROUP[k] || 20);
    }
    if (trimmed.common.length === 0) {
        trimmed.common = ['今天生意真不错~', '好香的味道！', '欢迎光临~'];
    }

    const payload = {
        version: 1,
        source: 'RSTBubbleText.json',
        config: {
            cooldownMinSec: 5,
            cooldownMaxSec: 12,
            durationMinSec: 2.8,
            durationMaxSec: 4.0,
            maxConcurrent: 3,
        },
        groups: trimmed,
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return payload;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const useWebp = args.format === 'webp' && Boolean(args.pythonBin);
    const imgExt = useWebp ? 'webp' : 'png';

    const spinePreloadDir = path.join(args.refsDir, 'rst-spine-preload');
    const spinePreloadManifestPath = path.join(spinePreloadDir, 'preload_manifest.json');
    const staticPreloadDir = path.join(args.refsDir, 'rst-static-preload');
    const staticPreloadManifestPath = path.join(staticPreloadDir, 'manifest.json');
    const trashConfigPath = path.join(args.analysisDir, 'rstconfig_decoded', 'RSTRestaurantTrash.json');

    const preloadList = JSON.parse(fs.readFileSync(spinePreloadManifestPath, 'utf8'));
    const preloadByRole = new Map(preloadList.map(item => [path.basename(String(item.cocosPath || item.dir || '')), item]));

    const spinesOutDir = path.join(args.assetsDir, 'spines');
    const sceneOutDir = path.join(args.assetsDir, 'scene');
    fs.mkdirSync(spinesOutDir, { recursive: true });
    fs.mkdirSync(sceneOutDir, { recursive: true });

    const webpJobs = [];
    const dimById = new Map();
    const rolePrep = [];

    for (const role of CORE_SPINE_ROLES) {
        const meta = preloadByRole.get(role);
        if (!meta) throw new Error(`Core spine role not found in preload_manifest.json: ${role}`);
        const srcDir = path.join(spinePreloadDir, role);
        const dstDir = path.join(spinesOutDir, role);
        fs.mkdirSync(dstDir, { recursive: true });

        const skelSrc = path.join(srcDir, `${role}.skel`);
        const atlasSrc = path.join(srcDir, `${role}.atlas`);
        const pngSrc = path.join(srcDir, `${role}.png`);
        if (!fs.existsSync(skelSrc) || !fs.existsSync(atlasSrc) || !fs.existsSync(pngSrc)) {
            throw new Error(`Missing spine source files for ${role} in ${srcDir}`);
        }

        const skelDst = path.join(dstDir, `${role}.skel`);
        const atlasDst = path.join(dstDir, `${role}.atlas`);
        const texDst = path.join(dstDir, `${role}.${imgExt}`);

        fs.copyFileSync(skelSrc, skelDst);

        const rawAtlas = fs.readFileSync(atlasSrc, 'utf8');
        const updatedAtlas = useWebp
            ? rawAtlas.replace(/^([^\r\n]+)\.png$/gm, '$1.webp')
            : rawAtlas;
        fs.writeFileSync(atlasDst, updatedAtlas, 'utf8');

        if (useWebp) {
            webpJobs.push({ id: `spine:${role}`, src: pngSrc, dst: texDst, quality: 85 });
        } else {
            fs.copyFileSync(pngSrc, texDst);
            dimById.set(`spine:${role}`, readPngDimensions(texDst));
        }
        rolePrep.push({ role, meta, skelDst, atlasDst, texDst });
    }

    const staticManifest = JSON.parse(fs.readFileSync(staticPreloadManifestPath, 'utf8'));
    const staticByPath = new Map(staticManifest.map(item => [item.cocosPath, item]));
    const staticPrep = [];
    for (const spec of STATIC_SCENE_MAPPING) {
        const srcMeta = staticByPath.get(spec.cocosPath);
        if (!srcMeta) throw new Error(`Static scene asset missing from rst-static-preload: ${spec.cocosPath}`);
        const srcFile = path.join(staticPreloadDir, srcMeta.file);
        const outName = `${spec.baseName}.${imgExt}`;
        const dstFile = path.join(sceneOutDir, outName);
        if (useWebp) {
            webpJobs.push({ id: `scene:${spec.key}`, src: srcFile, dst: dstFile, quality: 90 });
        } else {
            fs.copyFileSync(srcFile, dstFile);
            dimById.set(`scene:${spec.key}`, readPngDimensions(dstFile));
        }
        staticPrep.push({ ...spec, outName, srcMeta, dstFile });
    }

    const rubbishPrep = extractOfficialRubbishAssets(args.refsDir, sceneOutDir, trashConfigPath, dimById);

    if (useWebp && webpJobs.length) {
        const res = convertPngToWebpWithPython(args.pythonBin, webpJobs);
        for (const r of res) dimById.set(r.id, { width: r.width, height: r.height });
    }

    const vendorSpineUrl = pathToFileURL(path.join(REPO_ROOT, 'web', 'src', 'vendor', 'spine3.8', 'spine38.esm.js')).href;
    const { spine } = await import(vendorSpineUrl);

    const spineEntries = [];
    for (const item of rolePrep) {
        const parsed = await inspectSpineBinary(spine, item.skelDst, item.atlasDst);
        const dims = dimById.get(`spine:${item.role}`) || { width: 0, height: 0 };
        spineEntries.push({
            role: item.role,
            cocosPath: item.meta.cocosPath,
            skelUuid: item.meta.skelUuid,
            imgUuid: item.meta.imgUuid,
            spineVersion: parsed.version,
            skins: parsed.skins,
            animations: parsed.animations,
            skelSourceUrl: item.meta.urls?.skel || '',
            atlasSourceUrl: item.meta.urls?.atlasJson || '',
            files: {
                skel: fileInfo(item.skelDst, `spines/${item.role}/${item.role}.skel`),
                atlas: fileInfo(item.atlasDst, `spines/${item.role}/${item.role}.atlas`),
                textures: [
                    {
                        ...fileInfo(item.texDst, `spines/${item.role}/${item.role}.${imgExt}`),
                        sourceUrl: item.meta.urls?.png || '',
                        width: dims.width,
                        height: dims.height,
                    },
                ],
            },
        });
    }

    const spineManifest = {
        version: 1,
        runtime: 'spine-3.8',
        textureFormat: imgExt,
        count: spineEntries.length,
        roles: spineEntries,
    };
    fs.writeFileSync(path.join(args.assetsDir, 'spine-manifest.json'), `${JSON.stringify(spineManifest, null, 2)}\n`, 'utf8');

    const sceneEntries = [];
    for (const item of staticPrep) {
        const info = fileInfo(item.dstFile, `scene/${item.outName}`);
        const dims = dimById.get(`scene:${item.key}`) || { width: 0, height: 0 };
        sceneEntries.push({
            key: item.key,
            cocosPath: item.cocosPath,
            sourceUrl: item.srcMeta.url,
            path: info.path,
            bytes: info.bytes,
            sha256: info.sha256,
            width: dims.width,
            height: dims.height,
        });
    }
    for (const item of rubbishPrep) {
        const info = fileInfo(item.dstFile, `scene/${item.outName}`);
        const dims = dimById.get(item.key) || { width: 0, height: 0 };
        sceneEntries.push({
            key: item.key,
            ...(item.trashId !== undefined ? { trashId: item.trashId } : {}),
            cocosPath: item.cocosPath,
            sourceUrl: item.sourceUrl,
            packUrl: item.packUrl,
            path: info.path,
            bytes: info.bytes,
            sha256: info.sha256,
            width: dims.width,
            height: dims.height,
        });
    }

    const sceneManifest = {
        version: 1,
        count: sceneEntries.length,
        entries: sceneEntries,
    };
    fs.writeFileSync(path.join(args.assetsDir, 'scene-manifest.json'), `${JSON.stringify(sceneManifest, null, 2)}\n`, 'utf8');

    const bubbleData = buildBubbleLines(args.analysisDir, args.bubbleOut);
    const totalBubbles = Object.values(bubbleData.groups).reduce((s, a) => s + a.length, 0);

    console.log(`[extract] Done! format=${imgExt}, Spines=${spineEntries.length}, Scene=${sceneEntries.length}, Bubbles=${totalBubbles}`);
    for (const e of spineEntries) {
        console.log(`  - ${e.role}: v=${e.spineVersion}, skins=[${e.skins.join(',')}], anims(${e.animations.length})=[${e.animations.slice(0, 8).join(',')}${e.animations.length > 8 ? ',...' : ''}]`);
    }
}

main().catch((err) => {
    console.error('[extract] Failed:', err);
    process.exit(1);
});
