export interface OpeningTaskDayGroup {
  key: string
  day: number
  label: string
  complete: boolean
  total: number
  claimedCount: number
  claimableCount: number
  tasks: any[]
}

/** 按解锁天数整理开业大吉任务；全部已领取的天视为已完成。 */
export function groupOpeningTasksByDay(tasks: any[]): OpeningTaskDayGroup[] {
  const buckets = new Map<number, any[]>()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task)
      continue
    const rawDay = Number(task.unlockDay || 0)
    const day = Number.isFinite(rawDay) && rawDay > 0 ? Math.floor(rawDay) : 0
    const list = buckets.get(day) || []
    list.push(task)
    buckets.set(day, list)
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => {
      if (a === 0 && b === 0)
        return 0
      if (a === 0)
        return 1
      if (b === 0)
        return -1
      return a - b
    })
    .map(([day, list]) => {
      const dayTasks = [...list].sort((a, b) => Number(a.taskId || 0) - Number(b.taskId || 0))
      const claimedCount = dayTasks.filter(task => !!task.claimed).length
      return {
        key: String(day),
        day,
        label: day > 0 ? `第${day}天` : '其他任务',
        complete: dayTasks.length > 0 && claimedCount === dayTasks.length,
        total: dayTasks.length,
        claimedCount,
        claimableCount: dayTasks.filter(task => !!task.canClaim).length,
        tasks: dayTasks,
      }
    })
}
