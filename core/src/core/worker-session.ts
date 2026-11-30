export {};

/**
 * 单账号 Worker 的会话状态对象。
 *
 * 原来 isRunning / loginReady / shutdownStarted / runtimeGeneration 四个布尔与计数
 * 散落在 worker.ts 模块作用域，被数十处直接读写，启停转换规则无法集中校验。
 * 这里把它们收拢成一个对象，并把「启动」「静默退出」「API 是否可服务」三类转换
 * 内聚为方法，避免漏改其中一个标志造成旧会话任务继续运行。
 */
export class WorkerSession {
    isRunning: boolean = false;
    loginReady: boolean = false;
    shutdownStarted: boolean = false;
    runtimeGeneration: number = 0;

    /** 启动新会话：递增代次，清掉上一次的停止标记。 */
    beginStart(): void {
        this.isRunning = true;
        this.shutdownStarted = false;
        this.runtimeGeneration += 1;
    }

    /** 静默退出：递增代次使在途任务失效，并断开登录态。 */
    quiesce(): void {
        this.shutdownStarted = true;
        this.runtimeGeneration += 1;
        this.isRunning = false;
        this.loginReady = false;
    }

    /** 标记为已登录。代次校验由调用方用 generation 快照完成。 */
    markLoginReady(): void {
        this.loginReady = true;
    }

    /** Admin API 只有在运行、已登录且未进入停止流程时可用。 */
    isApiReady(): boolean {
        return this.isRunning && !this.shutdownStarted && this.loginReady;
    }
}
