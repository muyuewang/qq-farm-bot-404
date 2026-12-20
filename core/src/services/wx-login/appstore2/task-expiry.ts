/**
 * 为应用宝2扫码任务安排不阻塞进程退出的到期清理定时器。
 * 任务完成、取消或被淘汰时必须由持有者 clearTimeout。
 */
export function scheduleUnrefTimer(delayMs: number, callback: () => void): ReturnType<typeof setTimeout> {
  const timer = setTimeout(callback, delayMs);
  if (typeof (timer as any).unref === 'function') (timer as any).unref();
  return timer;
}

module.exports = { scheduleUnrefTimer };
