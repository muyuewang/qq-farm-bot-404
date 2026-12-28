export {};

const { AsyncLocalStorage, AsyncResource } = require('node:async_hooks');

interface AutomationLockStore {
    exclusive: true;
    active: boolean;
}

interface QueueOptions {
    detached?: boolean;
    skipGap?: boolean;
    interactive?: boolean;
    deadline?: number;
    coalesce?: boolean;
}

interface PendingTask {
    name: string;
    options: QueueOptions;
    run: () => Promise<void>;
    expire: () => void;
    timer?: NodeJS.Timeout;
    promise: Promise<unknown>;
}

const storage: any = new AsyncLocalStorage();
const queue: PendingTask[] = [];
let running = false;
let gapTimer: NodeJS.Timeout | undefined;
let lastWasInteractive = false;
let lastTaskEndedAt = 0;

/**
 * 两个自动化任务之间至少留出的空隙。
 * 全局队列只保证串行，但同一秒到期的任务首尾相接时仍会在几毫秒内连续发两波请求；
 * 留出 1.5s 让网关把上一波请求和回包消化掉，再开始下一项任务。
 */
const MIN_TASK_GAP_MS = 1500;

function dispatch(): void {
    if (running) return;
    clearTimeout(gapTimer);
    if (!queue.length) {
        lastWasInteractive = false;
        return;
    }

    // 优先处理一次前台查询，随后让队首任务推进。已排队的面板写操作不能被后续查询越过。
    const firstPanel = queue.findIndex(item => item.options.interactive || item.name.startsWith('api:'));
    const index = !lastWasInteractive && firstPanel > 0 && queue[firstPanel].options.interactive ? firstPanel : 0;
    const task = queue[index];
    const now = Date.now();
    if (task.options.deadline !== undefined && now >= task.options.deadline) {
        task.expire();
        return;
    }
    const gap = lastTaskEndedAt + MIN_TASK_GAP_MS - now;
    if (!task.options.skipGap && gap > 0) {
        gapTimer = setTimeout(dispatch, gap);
        return;
    }
    queue.splice(index, 1);
    clearTimeout(task.timer);
    running = true;
    lastWasInteractive = !!task.options.interactive;
    void task.run();
}

function runExclusiveAutomationTask<T>(
    taskName: string,
    taskFn: () => T | PromiseLike<T>,
    options: QueueOptions = {},
): Promise<T> {
    const store: AutomationLockStore | undefined = storage.getStore();
    if (!options.detached && store && store.exclusive && store.active) return Promise.resolve(taskFn());

    // 只有无参数、执行时重新读配置的周期检查可以合并。不同账号操作、好友访问及购买不能按名称合并。
    if (options.coalesce) {
        const pending = queue.find(item => item.options.coalesce && item.name === taskName);
        if (pending) return pending.promise as Promise<T>;
    }
    let resolve!: (result: T | PromiseLike<T>) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
    // 调度可能由上一个任务触发，保留提交者的请求班次、流水来源等异步上下文。
    const run = AsyncResource.bind(async () => {
        const taskStore: AutomationLockStore = { exclusive: true, active: true };
        try {
            resolve(await storage.run(taskStore, taskFn));
        } catch (error) {
            reject(error);
        } finally {
            taskStore.active = false;
            running = false;
            lastTaskEndedAt = Date.now();
            queueMicrotask(dispatch);
        }
    });
    const expire = () => {
        const index = queue.indexOf(task);
        if (index < 0) return;
        queue.splice(index, 1);
        clearTimeout(task.timer);
        reject(Object.assign(new Error('后台任务繁忙，排队超时，请稍后重试'), { code: 'AUTOMATION_QUEUE_TIMEOUT' }));
        queueMicrotask(dispatch);
    };
    const task: PendingTask = { name: taskName, options, run, expire, promise };
    if (options.deadline !== undefined)
        task.timer = setTimeout(expire, Math.max(0, options.deadline - Date.now()));
    queue.push(task);
    queueMicrotask(dispatch);
    return promise;
}

function isAutomationTaskRunning(): boolean {
    return running;
}

function isAutomationTaskBusy(): boolean {
    return running || queue.length > 0;
}

module.exports = {
    MIN_TASK_GAP_MS,
    runExclusiveAutomationTask,
    isAutomationTaskRunning,
    isAutomationTaskBusy,
};
