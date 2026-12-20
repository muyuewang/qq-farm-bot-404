export {};
const { createModuleLogger } = require('./logger');
const { classForSchedulerNamespace, runWithRequestClass } = require('../utils/request-context');

const schedulerLogger = createModuleLogger('scheduler');

interface TaskMeta {
    kind: 'timeout' | 'interval';
    delayMs: number;
    createdAt: number;
    nextRunAt: number;
    lastRunAt: number;
    runCount: number;
    running: boolean;
    preventOverlap: boolean;
    handle: any;
    /** 带相位偏移的 interval 在首批延迟期间持有的是 timeout 句柄，清理时要按 timeout 释放。 */
    phasePending?: boolean;
}

interface NamespaceStore {
    namespace: string;
    createdAt: number;
    timers: Map<string, TaskMeta>;
}

/** 调度器的外部运行时依赖。默认使用真实定时器；测试可注入假时钟。 */
interface SchedulerRuntime {
    now: () => number;
    setTimeout: (fn: () => void, ms: number) => any;
    clearTimeout: (handle: any) => void;
    setInterval: (fn: () => void, ms: number) => any;
    clearInterval: (handle: any) => void;
    runWithRequestClass: typeof runWithRequestClass;
    classForSchedulerNamespace: typeof classForSchedulerNamespace;
    warn: (message: string, meta: Record<string, any>) => void;
}

const defaultSchedulerRuntime: SchedulerRuntime = {
    now: () => Date.now(),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    runWithRequestClass,
    classForSchedulerNamespace,
    warn: (message, meta) => schedulerLogger.warn(message, meta),
};

/** 命名空间注册表对象，替代散落的全局 Map 操作。 */
class SchedulerRegistry {
    private readonly stores = new Map<string, NamespaceStore>();

    get(namespace: string): NamespaceStore | undefined {
        return this.stores.get(String(namespace || 'default'));
    }

    values(): IterableIterator<[string, NamespaceStore]> {
        return this.stores.entries();
    }

    ensure(namespace: string, now: () => number): NamespaceStore {
        const key = String(namespace || 'default');
        const existing = this.stores.get(key);
        if (existing) return existing;
        const created: NamespaceStore = { namespace: key, createdAt: now(), timers: new Map() };
        this.stores.set(key, created);
        return created;
    }

    clear(): void {
        this.stores.clear();
    }
}

const schedulerRegistry = new SchedulerRegistry();

function toDelayMs(value: any, fallbackMs = 0): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return Math.max(0, fallbackMs | 0);
    return Math.max(0, Math.floor(n));
}

function ensureNamespaceStore(namespace: string, runtime: SchedulerRuntime): NamespaceStore {
    return schedulerRegistry.ensure(namespace, runtime.now);
}

interface TaskSnapshot {
    name: string;
    kind: string;
    delayMs: number;
    createdAt: number;
    nextRunAt: number;
    lastRunAt: number;
    runCount: number;
    running: boolean;
    preventOverlap: boolean;
}

function normalizeTaskSnapshot(taskName: string, meta: TaskMeta): TaskSnapshot {
    const item = meta || ({} as TaskMeta);
    return {
        name: String(taskName || ''),
        kind: item.kind || 'timeout',
        delayMs: Math.max(0, Number(item.delayMs) || 0),
        createdAt: Number(item.createdAt) || 0,
        nextRunAt: Number(item.nextRunAt) || 0,
        lastRunAt: Number(item.lastRunAt) || 0,
        runCount: Number(item.runCount) || 0,
        running: !!item.running,
        preventOverlap: item.preventOverlap !== false,
    };
}

interface SchedulerSnapshot {
    namespace: string;
    createdAt: number;
    taskCount: number;
    tasks: TaskSnapshot[];
}

interface RegistrySnapshot {
    generatedAt: number;
    schedulerCount: number;
    schedulers: SchedulerSnapshot[];
}

function getSchedulerRegistrySnapshot(namespace = '', runtime: SchedulerRuntime = defaultSchedulerRuntime): RegistrySnapshot {
    const ns = String(namespace || '').trim();
    const list: SchedulerSnapshot[] = [];
    for (const [name, store] of schedulerRegistry.values()) {
        if (ns && name !== ns) continue;
        const tasks: TaskSnapshot[] = [];
        for (const [taskName, meta] of store.timers.entries()) {
            tasks.push(normalizeTaskSnapshot(taskName, meta));
        }
        tasks.sort((a, b) => a.name.localeCompare(b.name));
        list.push({
            namespace: name,
            createdAt: Number(store.createdAt) || 0,
            taskCount: tasks.length,
            tasks,
        });
    }
    list.sort((a, b) => a.namespace.localeCompare(b.namespace));
    return {
        generatedAt: runtime.now(),
        schedulerCount: list.length,
        schedulers: list,
    };
}

interface Scheduler {
    setTimeoutTask: (taskName: string, delayMs: number, taskFn: () => Promise<void> | void) => any;
    setIntervalTask: (taskName: string, intervalMs: number, taskFn: () => Promise<void> | void, options?: any) => any;
    clear: (taskName: string) => boolean;
    clearAll: () => void;
    has: (taskName: string) => boolean;
    getTaskNames: () => string[];
    getSnapshot: () => SchedulerSnapshot;
}

function createScheduler(namespace = 'default', runtime: SchedulerRuntime = defaultSchedulerRuntime): Scheduler {
    const name = String(namespace || 'default');
    const store = ensureNamespaceStore(name, runtime);
    const timers = store.timers;
    // 定时任务默认属于哪个请求班次：任务体内部发的所有 Gateway 请求都会继承它，
    // 这样后台定时任务不会伪装成用户前台操作去抢连接。
    const defaultRequestClass = runtime.classForSchedulerNamespace(name);

    function runTask(taskFn: () => Promise<void> | void): Promise<void> | void {
        return runtime.runWithRequestClass(defaultRequestClass, taskFn);
    }

    function clear(taskName: string): boolean {
        const key = String(taskName || '');
        const entry = timers.get(key);
        if (!entry) return false;
        timers.delete(key);
        if (entry.kind === 'interval') {
            if (entry.phasePending) runtime.clearTimeout(entry.handle);
            else runtime.clearInterval(entry.handle);
        } else {
            runtime.clearTimeout(entry.handle);
        }
        return true;
    }

    function clearAll(): void {
        const keys = Array.from(timers.keys());
        for (const key of keys) clear(key);
    }

    function setTimeoutTask(taskName: string, delayMs: number, taskFn: () => Promise<void> | void): any {
        const key = String(taskName || '');
        if (!key) throw new Error('taskName 不能为空');
        if (typeof taskFn !== 'function') throw new Error(`timeout 任务 ${key} 缺少回调函数`);
        clear(key);
        const delay = toDelayMs(delayMs, 0);
        const entry: TaskMeta = {
            kind: 'timeout',
            delayMs: delay,
            createdAt: runtime.now(),
            nextRunAt: runtime.now() + delay,
            lastRunAt: 0,
            runCount: 0,
            running: false,
            preventOverlap: true,
            handle: null,
        };
        const handle = runtime.setTimeout(async () => {
            const current = timers.get(key);
            if (!current || current.handle !== handle) return;
            current.running = true;
            current.lastRunAt = runtime.now();
            current.runCount += 1;
            try {
                await runTask(taskFn);
            } catch (e: any) {
                runtime.warn(`[${name}] timeout 任务执行失败: ${key}`, {
                    module: 'scheduler',
                    scope: name,
                    task: key,
                    error: e && e.message ? e.message : String(e),
                });
            } finally {
                const after = timers.get(key);
                if (after && after.handle === handle) {
                    timers.delete(key);
                }
            }
        }, delay);
        entry.handle = handle;
        timers.set(key, entry);
        return handle;
    }

    function setIntervalTask(taskName: string, intervalMs: number, taskFn: () => Promise<void> | void, options: any = {}): any {
        const key = String(taskName || '');
        if (!key) throw new Error('taskName 不能为空');
        if (typeof taskFn !== 'function') throw new Error(`interval 任务 ${key} 缺少回调函数`);
        clear(key);

        const delay = Math.max(1, toDelayMs(intervalMs, 1000));
        const phaseMs = Math.max(0, toDelayMs(options.phaseMs, 0));
        const preventOverlap = options.preventOverlap !== false;
        const runImmediately = !!options.runImmediately;
        const entry: TaskMeta = {
            kind: 'interval',
            delayMs: delay,
            createdAt: runtime.now(),
            nextRunAt: runtime.now() + phaseMs + delay,
            lastRunAt: 0,
            runCount: 0,
            running: false,
            preventOverlap,
            handle: null,
            phasePending: phaseMs > 0,
        };

        const runner = async () => {
            const current = timers.get(key);
            if (!current) return;
            if (preventOverlap && current.running) return;
            current.running = true;
            current.lastRunAt = runtime.now();
            current.runCount += 1;
            try {
                await runTask(taskFn);
            } catch (e: any) {
                runtime.warn(`[${name}] interval 任务执行失败: ${key}`, {
                    module: 'scheduler',
                    scope: name,
                    task: key,
                    error: e && e.message ? e.message : String(e),
                });
            } finally {
                const updated = timers.get(key);
                if (updated) {
                    updated.running = false;
                    updated.nextRunAt = runtime.now() + delay;
                }
            }
        };

        if (runImmediately) {
            Promise.resolve().then(runner).catch(() => null);
        }

        if (phaseMs > 0) {
            // 相位偏移把整条节拍往后挪，周期本身不变：用来让多个整数倍周期（30min / 2h）
            // 的任务不再每次都在同一秒到期。
            const phaseHandle = runtime.setTimeout(() => {
                const current = timers.get(key);
                if (!current) return;
                current.phasePending = false;
                const handle = runtime.setInterval(runner, delay);
                current.handle = handle;
                current.nextRunAt = runtime.now() + delay;
            }, phaseMs);
            entry.handle = phaseHandle;
            timers.set(key, entry);
            return phaseHandle;
        }

        const handle = runtime.setInterval(runner, delay);
        entry.handle = handle;
        timers.set(key, entry);
        return handle;
    }

    function has(taskName: string): boolean {
        return timers.has(String(taskName || ''));
    }

    function getTaskNames(): string[] {
        return Array.from(timers.keys());
    }

    function getSnapshot(): SchedulerSnapshot {
        const one = getSchedulerRegistrySnapshot(name, runtime);
        return one.schedulers[0] || { namespace: name, createdAt: runtime.now(), taskCount: 0, tasks: [] };
    }

    return {
        setTimeoutTask,
        setIntervalTask,
        clear,
        clearAll,
        has,
        getTaskNames,
        getSnapshot,
    };
}

module.exports = {
    createScheduler,
    getSchedulerRegistrySnapshot,
    SchedulerRegistry,
    defaultSchedulerRuntime,
};
