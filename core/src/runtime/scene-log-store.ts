import fs from 'node:fs';
import path from 'node:path';

const { ensureDataDir } = require('../config/runtime-paths');
const { accountKey } = require('../services/ledger-store');

/**
 * 低频场景（餐厅、牧场）的运行日志单独留存。
 * 共用的 globalLogs 只有 1000 条且由密集的农场日志主导，餐厅巡检 30 分钟一次，
 * 页面打开前产生的场景日志早已被挤出；globalLogs 也不落盘，重启即丢。
 */
export const SCENE_LOG_MODULES = ['restaurant', 'ranch'] as const;
export type SceneLogModule = typeof SCENE_LOG_MODULES[number];

/** 每账号每场景保留条数；按当前巡检频率可覆盖数天，文件只有几十 KB。 */
export const SCENE_LOG_LIMIT = 200;

/**
 * 页面每次读取餐厅都会记一条成功计时（restaurant_read），留着只会挤掉自动化记录；
 * 失败/超时仍算场景日志。web/src/utils/runtime-log.ts 的面板过滤与此保持一致。
 */
function isSceneNoise(entry: any): boolean {
    const meta = entry?.meta || {};
    return meta.event === 'restaurant_read' && meta.result === 'success';
}

/** worker 日志的 module/event 落在 meta 上；手工动作有时只写 event 前缀。 */
export function sceneOfLog(entry: any): SceneLogModule | '' {
    const meta = (entry && typeof entry.meta === 'object' && entry.meta) || {};
    const moduleName = String(meta.module || entry?.module || '');
    const event = String(meta.event || entry?.event || '');
    if (isSceneNoise(entry))
        return '';
    for (const scene of SCENE_LOG_MODULES) {
        if (moduleName === scene || event.startsWith(`${scene}_`))
            return scene;
    }
    return '';
}

function isSceneLogModule(value: unknown): value is SceneLogModule {
    return (SCENE_LOG_MODULES as readonly string[]).includes(String(value || ''));
}

interface SceneLogStoreOptions {
    /** 默认是数据目录下的 scene-logs/；测试传临时目录。 */
    dir?: string;
    limit?: number;
}

/** 与 runtime-state / worker-manager 的检索文本同一公式；仅用于从磁盘读回、尚未带该字段的条目。 */
function withSearchText(entry: any): any {
    if (typeof entry?._searchText === 'string')
        return entry;
    return { ...entry, _searchText: `${entry.msg || ''} ${entry.tag || ''} ${JSON.stringify(entry.meta || {})}`.toLowerCase() };
}

function persistable(entry: any): any {
    const { _searchText, ...rest } = entry || {};
    return rest;
}

export function createSceneLogStore(options: SceneLogStoreOptions = {}) {
    const limit = Math.max(1, Number(options.limit) || SCENE_LOG_LIMIT);
    // 文件只追加，行数超过 2N 时整体重写为最近 N 条，避免每条日志都重写文件；lines 记的是文件当前行数。
    const buffers = new Map<string, { list: any[], lines: number }>();
    let dir = options.dir || '';
    let dirReady = false;

    function resolveDir(): string {
        if (!dir)
            dir = path.join(ensureDataDir(), 'scene-logs');
        if (!dirReady) {
            fs.mkdirSync(dir, { recursive: true });
            dirReady = true;
        }
        return dir;
    }

    function keyOf(accountId: string, scene: string): string {
        return `${accountId}:${scene}`;
    }

    function fileOf(accountId: string, scene: string): string {
        // 账号 ID 来自配置，仍转成安全文件名，避免路径穿越。
        return path.join(resolveDir(), `${accountKey(accountId)}-${scene}.jsonl`);
    }

    function load(accountId: string, scene: string): { list: any[], lines: number } {
        const key = keyOf(accountId, scene);
        const cached = buffers.get(key);
        if (cached)
            return cached;
        const list: any[] = [];
        let lines = 0;
        try {
            const file = fileOf(accountId, scene);
            if (fs.existsSync(file)) {
                const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
                lines = rows.length;
                // 从末尾倒着解析，凑够 limit 条即停；文件最多 2N 行，前半段大多用不上。
                for (let i = rows.length - 1; i >= 0 && list.length < limit; i--) {
                    try {
                        const entry = JSON.parse(rows[i]!);
                        // 旧版本落盘的成功读取计时在加载时剔除，不占留存名额。
                        if (!isSceneNoise(entry))
                            list.push(withSearchText(entry));
                    }
                    catch {
                        // 进程被杀时可能留下半行，跳过即可。
                    }
                }
            }
        }
        catch {
            list.length = 0;
        }
        const buffer = { list: list.reverse(), lines };
        buffers.set(key, buffer);
        return buffer;
    }

    function add(entry: any): void {
        const accountId = String(entry?.accountId || '');
        const scene = sceneOfLog(entry);
        if (!accountId || !scene)
            return;
        const buffer = load(accountId, scene);
        buffer.list.push(withSearchText(entry));
        if (buffer.list.length > limit)
            buffer.list.splice(0, buffer.list.length - limit);
        // 写盘失败只影响重启后的历史，不能打断日志主流程。
        try {
            const file = fileOf(accountId, scene);
            if (buffer.lines + 1 > limit * 2) {
                const body = buffer.list.map(item => JSON.stringify(persistable(item))).join('\n');
                fs.writeFileSync(file, `${body}\n`);
                buffer.lines = buffer.list.length;
            }
            else {
                fs.appendFileSync(file, `${JSON.stringify(persistable(entry))}\n`);
                buffer.lines += 1;
            }
        }
        catch {
            // ignore persistence failures
        }
    }

    function list(accountId: string, scene: string): any[] {
        if (!accountId || !isSceneLogModule(scene))
            return [];
        return load(String(accountId), scene).list;
    }

    function clear(accountId = ''): void {
        const target = String(accountId || '');
        for (const key of [...buffers.keys()]) {
            if (!target || key.startsWith(`${target}:`))
                buffers.delete(key);
        }
        let files: string[];
        try {
            files = target
                ? SCENE_LOG_MODULES.map(scene => fileOf(target, scene))
                : fs.readdirSync(resolveDir())
                        .filter(name => SCENE_LOG_MODULES.some(scene => name.endsWith(`-${scene}.jsonl`)))
                        .map(name => path.join(resolveDir(), name));
        }
        catch {
            return;
        }
        for (const file of files) {
            try {
                fs.rmSync(file, { force: true });
            }
            catch {
                // ignore
            }
        }
    }

    return { add, list, clear };
}
