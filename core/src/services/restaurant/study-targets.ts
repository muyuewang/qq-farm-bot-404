export {};

const catalog = require('./catalog');

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const validId = (value: unknown) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
    const text = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(text) && BigInt(text) <= 9223372036854775807n ? text : '';
};

const STUDY_DISH_NAMES = Object.entries(catalog.dishes || {})
    .map(([id, dish]: [string, any]) => [String(dish?.name || ''), Number(id)] as const)
    .filter(([name, id]) => name && positive(id))
    .sort((a, b) => b[0].length - a[0].length);

export interface StudyTaskTarget {
    gid: string;
    recipeId: number;
}

/** 识别好友列表中头像为系统机器人（img_botHead*）的机器人账号。 */
export function isBotAvatarUrl(url: unknown): boolean {
    return /(?:^|\/)img_botHead\d*(?:[/.?]|$)/i.test(String(url || ''));
}

/**
 * 餐厅任务会下发类似「在好友 29309 的餐厅偷师『糖醋里脊』」的定向目标。
 * 优先读取 Task.params 中的菜谱 ID，旧回包缺少结构化参数时再从描述识别。
 */
export function activeStudyTaskTargets(tasks: any[]): StudyTaskTarget[] {
    const targets: StudyTaskTarget[] = [];
    const seen = new Set<string>();
    for (const task of tasks || []) {
        if (!task || task.isClaimed || task.isUnlocked === false) continue;
        const target = Number(task.totalProgress ?? task.target ?? 0);
        const progress = Number(task.progress ?? 0);
        if (target > 0 && progress >= target) continue;
        const desc = String(task.desc || '');
        if (!desc.includes('偷师')) continue;
        const tokens = (Array.isArray(task.params) ? task.params : [])
            .flatMap((value: any) => String(value).match(/\d+/g) || []);
        const recipeId = Number(tokens.find(value => catalog.dishes?.[String(Number(value))]) || 0)
            || Number(STUDY_DISH_NAMES.find(([name]) => desc.includes(name))?.[1] || 0);
        if (!positive(recipeId)) continue;
        const fromDesc = desc.match(/好友\s*(?:GID|ID)?\s*[:：#]?\s*(\d{1,19})/i)?.[1] || '';
        const fromParams = tokens.find(value =>
            validId(value)
            && Number(value) !== recipeId
            && !catalog.dishes?.[String(Number(value))]) || '';
        const gid = validId(fromDesc || fromParams);
        if (!gid) continue;
        const key = `${gid}:${recipeId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ gid, recipeId });
    }
    return targets;
}
